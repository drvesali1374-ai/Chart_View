import fs from 'fs';
import os from 'os';
import path from 'path';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle, ExchangeId } from '../src/types/market';
import {
  getExchangeAdapter,
  parseOptionalNum,
  setForceOfflineForTests,
  type ExchangeAdapter,
} from './exchanges';
import {
  computeMissingIngestionRanges,
  initializeIngestionStore,
  inspectIngestionPlan,
  isDatasetIngestionActive,
  makeDatasetId,
  resumeIngestionJob,
  runJobLoop,
  setExchangeAdapterResolverForTests,
  startOrAppendIngestionJob,
} from './ingestion';
import {
  clearStorageCacheForTests,
  closeDatabase,
  deleteDataset,
  getAppMeta,
  getDataset,
  getJob,
  listDatasets,
  loadCandles,
  saveCandles,
  setStorageDataDirForTests,
  upsertDataset,
} from './storage';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chart_view_ing_test_'));
setStorageDataDirForTests(tempDir);

const createdDatasetIds: string[] = [];

function trackDataset(id: string) {
  if (!createdDatasetIds.includes(id)) {
    createdDatasetIds.push(id);
  }
}

test.after(() => {
  setExchangeAdapterResolverForTests(null);
  for (const id of createdDatasetIds) {
    deleteDataset(id);
  }
  clearStorageCacheForTests();
  closeDatabase();
  setStorageDataDirForTests(null);
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function makeHourlyBar(openTime: number, close = 100): Candle {
  return {
    openTime,
    closeTime: openTime + 3_600_000 - 1,
    open: close - 1,
    high: close + 2,
    low: close - 2,
    close,
    volume: 50,
    status: 'complete',
    sourceBarsCount: 1,
    expectedBarsCount: 1,
    coverageRatio: 1,
  };
}

test('makeDatasetId separates marketTypes for identical exchange/symbol/timeframe', () => {
  const spotId = makeDatasetId('simulator', 'TESTSYM1', '1h', 'spot');
  const futuresId = makeDatasetId('simulator', 'TESTSYM1', '1h', 'futures');
  const forexId = makeDatasetId('simulator', 'TESTSYM1', '1h', 'forex');

  assert.notEqual(spotId, futuresId);
  assert.notEqual(futuresId, forexId);
  assert.ok(spotId.includes('_spot_'));
  assert.ok(futuresId.includes('_futures_'));
  assert.ok(forexId.includes('_forex_'));
});

test('multi-page ingestion handles descending/unsorted mock data, filters out-of-bounds candles, and deduplicates cleanly', async () => {
  const start = Date.UTC(2025, 0, 1, 0, 0, 0);
  const end = start + 11 * 3_600_000; // 12 bars total

  const mockAdapter: ExchangeAdapter = {
    ...getExchangeAdapter('simulator'),
    id: 'simulator',
    maxBatchSize: 4,
    paginationOrder: 'desc',
    rateLimitMs: 0,
    async fetchBatch({ startTime, endTime }) {
      const bars: Candle[] = [];
      for (let t = endTime; t >= startTime; t -= 3_600_000) {
        bars.push(makeHourlyBar(t, 200));
      }
      // Inject an out-of-bounds historical candle far before requested range!
      bars.push(makeHourlyBar(start - 30 * 86_400_000, 999));
      return { candles: bars, rawCount: bars.length };
    },
  };

  setExchangeAdapterResolverForTests(() => mockAdapter);

  const { job, dataset } = startOrAppendIngestionJob({
    exchange: 'simulator',
    marketType: 'spot',
    symbol: 'UNITTEST_DESC',
    timeframe: '1h',
    startTime: start,
    endTime: end,
    autoStart: false,
  });
  trackDataset(dataset.id);

  await runJobLoop(job.id, { rateLimitOverrideMs: 0 });

  const doneJob = getJob(job.id)!;
  const saved = loadCandles(dataset.id);
  assert.equal(doneJob.status, 'completed');
  assert.equal(doneJob.progressPercent, 100);
  assert.equal(saved.length, 12);
  assert.equal(saved[0].openTime, start);
  assert.equal(saved[11].openTime, end);

  setExchangeAdapterResolverForTests(null);
});

test('1M calendar pagination traverses 28/29/30/31-day months without drift or skipping', async () => {
  const start = Date.UTC(2024, 0, 1, 0, 0, 0); // Jan 1, 2024
  const end = Date.UTC(2024, 5, 1, 0, 0, 0);   // Jun 1, 2024 (6 monthly bars)

  const adapter = getExchangeAdapter('simulator');
  setExchangeAdapterResolverForTests(() => ({
    ...adapter,
    maxBatchSize: 2, // force multiple calendar monthly batches
    rateLimitMs: 0,
  }));

  const { job, dataset } = startOrAppendIngestionJob({
    exchange: 'simulator',
    marketType: 'futures',
    symbol: 'UNITTEST_1M',
    timeframe: '1M',
    startTime: start,
    endTime: end,
    autoStart: false,
  });
  trackDataset(dataset.id);

  await runJobLoop(job.id, { rateLimitOverrideMs: 0 });

  const doneJob = getJob(job.id)!;
  const saved = loadCandles(dataset.id);
  const storedDs = getDataset(dataset.id)!;

  assert.equal(doneJob.status, 'completed');
  assert.equal(storedDs.marketType, 'futures');
  assert.equal(saved.length, 6);
  assert.deepEqual(
    saved.map((c) => new Date(c.openTime).toISOString().slice(0, 10)),
    ['2024-01-01', '2024-02-01', '2024-03-01', '2024-04-01', '2024-05-01', '2024-06-01']
  );

  setExchangeAdapterResolverForTests(null);
});

test('early exit on consecutive empty batches marks job failed/partial instead of completed 100%', async () => {
  const start = Date.UTC(2025, 0, 1, 0, 0, 0);
  const end = start + 20 * 3_600_000;

  let callNum = 0;
  const emptyAdapter: ExchangeAdapter = {
    ...getExchangeAdapter('simulator'),
    maxBatchSize: 2,
    rateLimitMs: 0,
    async fetchBatch({ startTime }) {
      callNum++;
      if (callNum === 1) {
        return { candles: [makeHourlyBar(startTime, 150)], rawCount: 1 };
      }
      return { candles: [], rawCount: 0 };
    },
  };

  setExchangeAdapterResolverForTests(() => emptyAdapter);

  const { job, dataset } = startOrAppendIngestionJob({
    exchange: 'simulator',
    marketType: 'spot',
    symbol: 'UNITTEST_EMPTY',
    timeframe: '1h',
    startTime: start,
    endTime: end,
    autoStart: false,
  });
  trackDataset(dataset.id);

  await runJobLoop(job.id, { maxConsecutiveEmpty: 3, rateLimitOverrideMs: 0 });

  const finalJob = getJob(job.id)!;
  const finalDs = getDataset(dataset.id)!;
  assert.equal(finalJob.status, 'failed');
  assert.ok(finalJob.progressPercent < 100);
  assert.ok(finalJob.lastError);
  assert.equal(finalDs.status, 'partial');
  assert.equal(loadCandles(dataset.id).length, 1);

  setExchangeAdapterResolverForTests(null);
});

test('transient API error retries cleanly, and hard failure preserves partial candles for resume', async () => {
  const start = Date.UTC(2025, 2, 1, 0, 0, 0);
  const end = start + 5 * 3_600_000; // 6 hourly bars
  let batch2FailsRemaining = 2;

  const flakyAdapter: ExchangeAdapter = {
    ...getExchangeAdapter('simulator'),
    maxBatchSize: 2,
    rateLimitMs: 0,
    async fetchBatch({ startTime, endTime }) {
      if (startTime > start && batch2FailsRemaining > 0) {
        batch2FailsRemaining--;
        throw new Error('HTTP 503 temporary upstream error');
      }
      const bars: Candle[] = [];
      for (let t = startTime; t <= endTime; t += 3_600_000) {
        bars.push(makeHourlyBar(t, 300));
      }
      return { candles: bars, rawCount: bars.length };
    },
  };

  setExchangeAdapterResolverForTests(() => flakyAdapter);

  const { job, dataset } = startOrAppendIngestionJob({
    exchange: 'simulator',
    marketType: 'spot',
    symbol: 'UNITTEST_RETRY',
    timeframe: '1h',
    startTime: start,
    endTime: end,
    autoStart: false,
  });
  trackDataset(dataset.id);

  // Max retries = 0 forces first failure on batch 2 while saving batch 1!
  await runJobLoop(job.id, { maxRetries: 0, rateLimitOverrideMs: 0 });

  const failedJob = getJob(job.id)!;
  assert.equal(failedJob.status, 'failed');
  assert.equal(loadCandles(dataset.id).length, 2);

  // Resume should continue from cursor and complete remaining bars
  resumeIngestionJob(job.id, false);
  await runJobLoop(job.id, { maxRetries: 2, rateLimitOverrideMs: 0 });

  const completedJob = getJob(job.id)!;
  assert.equal(completedJob.status, 'completed');
  assert.equal(completedJob.progressPercent, 100);
  assert.equal(loadCandles(dataset.id).length, 6);

  setExchangeAdapterResolverForTests(null);
});

test('concurrent ingestion job for the same datasetId is rejected cleanly without corrupting data', async () => {
  const start = Date.UTC(2025, 4, 1, 0, 0, 0);
  const end = start + 3 * 3_600_000;

  let releaseSlowBatch!: () => void;
  const batchGate = new Promise<void>((resolve) => {
    releaseSlowBatch = resolve;
  });

  const slowAdapter: ExchangeAdapter = {
    ...getExchangeAdapter('simulator'),
    maxBatchSize: 10,
    rateLimitMs: 0,
    async fetchBatch({ startTime, endTime }) {
      await batchGate;
      const bars: Candle[] = [];
      for (let t = startTime; t <= endTime; t += 3_600_000) {
        bars.push(makeHourlyBar(t, 500));
      }
      return { candles: bars, rawCount: bars.length };
    },
  };

  setExchangeAdapterResolverForTests((_id: ExchangeId) => slowAdapter);

  const { job, dataset } = startOrAppendIngestionJob({
    exchange: 'simulator',
    marketType: 'spot',
    symbol: 'UNITTEST_LOCK',
    timeframe: '1h',
    startTime: start,
    endTime: end,
    autoStart: false,
  });
  trackDataset(dataset.id);

  const runningPromise = runJobLoop(job.id, { rateLimitOverrideMs: 0 });
  // Yield a tick so runJobLoop registers activeDatasetJobs lock before fetching
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(isDatasetIngestionActive(dataset.id), true);

  assert.throws(() => {
    startOrAppendIngestionJob({
      exchange: 'simulator',
      marketType: 'spot',
      symbol: 'UNITTEST_LOCK',
      timeframe: '1h',
      startTime: start,
      endTime: end,
      autoStart: false,
    });
  });

  releaseSlowBatch();
  await runningPromise;

  assert.equal(isDatasetIngestionActive(dataset.id), false);
  assert.equal(loadCandles(dataset.id).length, 4);

  setExchangeAdapterResolverForTests(null);
});

test('initializeIngestionStore does not overwrite or re-seed Simulator when DB is already marked seeded even after dataset deletion', async () => {
  // User jobs above already marked simulator_seeded = '1'
  assert.equal(getAppMeta('simulator_seeded'), '1');

  for (const ds of listDatasets()) {
    deleteDataset(ds.id);
  }
  assert.equal(listDatasets().length, 0);

  await initializeIngestionStore();
  assert.equal(
    listDatasets().length,
    0,
    'Bootstrapping an already initialized empty DB must NOT auto-reseed Simulator'
  );
});

test('incremental missing-range planner reuses stored candles and skips redundant API requests', async () => {
  const start = Date.UTC(2025, 5, 1, 0, 0, 0);
  const end = start + 7 * 3_600_000; // 8 hourly bars (0..7)
  const existing = [
    makeHourlyBar(start + 2 * 3_600_000, 102),
    makeHourlyBar(start + 3 * 3_600_000, 103),
    makeHourlyBar(start + 5 * 3_600_000, 105),
  ];

  const diff = computeMissingIngestionRanges(existing, '1h', start, end);
  assert.equal(diff.reusedBarsCount, 3);
  assert.equal(diff.missingBarsCount, 5);
  assert.equal(diff.missingRanges.length, 3);
  assert.deepEqual(diff.missingRanges[0], { startTime: start, endTime: start + 1 * 3_600_000 });
  assert.deepEqual(diff.missingRanges[1], {
    startTime: start + 4 * 3_600_000,
    endTime: start + 4 * 3_600_000,
  });
  assert.deepEqual(diff.missingRanges[2], {
    startTime: start + 6 * 3_600_000,
    endTime: start + 7 * 3_600_000,
  });

  // Seed partial dataset first so runJobLoop reuses 3 candles and only requests uncovered segments
  let fetchCalls = 0;
  const fetchedRanges: Array<[number, number]> = [];
  const gapFillAdapter: ExchangeAdapter = {
    ...getExchangeAdapter('simulator'),
    id: 'simulator',
    maxBatchSize: 10,
    rateLimitMs: 0,
    async fetchBatch({ startTime, endTime }) {
      fetchCalls++;
      fetchedRanges.push([startTime, endTime]);
      const out: Candle[] = [];
      for (let t = startTime; t <= endTime; t += 3_600_000) {
        out.push(makeHourlyBar(t, 333));
      }
      return { candles: out, rawCount: out.length };
    },
  };
  setExchangeAdapterResolverForTests(() => gapFillAdapter);

  const initial = startOrAppendIngestionJob({
    exchange: 'simulator',
    marketType: 'spot',
    symbol: 'UNITTEST_INCR',
    timeframe: '1h',
    startTime: start,
    endTime: end,
    autoStart: false,
  });
  trackDataset(initial.dataset.id);
  saveCandles(initial.dataset.id, existing);

  await runJobLoop(initial.job.id, { rateLimitOverrideMs: 0 });
  assert.equal(fetchCalls, 3);
  assert.equal(loadCandles(initial.dataset.id).length, 8);

  // Re-running exact same range now uses 0 API calls because all 8 bars are already cached!
  const second = startOrAppendIngestionJob({
    exchange: 'simulator',
    marketType: 'spot',
    symbol: 'UNITTEST_INCR',
    timeframe: '1h',
    startTime: start,
    endTime: end,
    autoStart: false,
  });
  fetchCalls = 0;
  await runJobLoop(second.job.id, { rateLimitOverrideMs: 0 });
  assert.equal(fetchCalls, 0);
  assert.equal(getJob(second.job.id)?.status, 'completed');

  setExchangeAdapterResolverForTests(null);
});

test('inspectIngestionPlan suggests compatible smaller local TF and offline network failure preserves existing data', async () => {
  const start = Date.UTC(2025, 6, 1, 0, 0, 0);
  const end = start + 3 * 3_600_000;

  // Save a 5m base dataset for BTCUSDT so requesting 1h suggests local aggregation instead of redownloading
  const baseDsId = 'simulator_spot_BTCUSDT_5m_PLAN';
  trackDataset(baseDsId);
  upsertDataset({
    id: baseDsId,
    exchange: 'simulator',
    marketType: 'spot',
    symbol: 'BTCUSDT',
    baseTimeframe: '5m',
    requestedStartTime: start,
    requestedEndTime: end,
    firstCandleTime: start,
    lastCandleTime: end,
    candleCount: 12,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    version: 1,
    status: 'complete',
    quality: {
      totalCandles: 12,
      completeCandles: 12,
      incompleteCandles: 0,
      formingCandles: 0,
      invalidCandlesDropped: 0,
      duplicateCandlesRemoved: 0,
      gapCount: 0,
      totalMissingBars: 0,
      coveragePercent: 100,
    },
    gaps: [],
  });

  const plan = inspectIngestionPlan({
    exchange: 'binance',
    marketType: 'spot',
    symbol: 'BTCUSDT',
    timeframe: '1h',
    startTime: start,
    endTime: end,
  });
  assert.equal(plan.compatibleLocalBaseDataset?.datasetId, baseDsId);
  assert.ok(plan.alternativeSources.some((a) => a.exchangeId === 'bybit'));

  // Simulate offline failure while partial candles exist
  setForceOfflineForTests(true);
  const { job, dataset } = startOrAppendIngestionJob({
    exchange: 'binance',
    marketType: 'spot',
    symbol: 'OFFLINE_PRESERVE',
    timeframe: '1h',
    startTime: start,
    endTime: end,
    autoStart: false,
  });
  trackDataset(dataset.id);
  saveCandles(dataset.id, [makeHourlyBar(start, 900)]);

  await runJobLoop(job.id, { maxRetries: 2, rateLimitOverrideMs: 0 });
  setForceOfflineForTests(false);

  const failedJob = getJob(job.id)!;
  assert.equal(failedJob.status, 'failed');
  assert.ok(failedJob.lastError?.includes('اینترنت'));
  assert.equal(loadCandles(dataset.id).length, 1, 'Offline failure must never delete existing candles');
});

test('parseOptionalNum preserves genuine 0 and emits explicit null for empty/missing/invalid fields', () => {
  assert.equal(parseOptionalNum('0'), 0);
  assert.equal(parseOptionalNum(0), 0);
  assert.equal(parseOptionalNum('12.5'), 12.5);
  assert.equal(parseOptionalNum(''), null);
  assert.equal(parseOptionalNum('   '), null);
  assert.equal(parseOptionalNum(null), null);
  assert.equal(parseOptionalNum(undefined), null);
  assert.equal(parseOptionalNum('abc'), null);
  assert.equal(parseOptionalNum(Number.NaN), null);
  assert.equal(parseOptionalNum(Number.POSITIVE_INFINITY), null);
});



