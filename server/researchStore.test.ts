import fs from 'fs';
import os from 'os';
import path from 'path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateNullMarketCandles } from '../src/core/research/nullMarket';
import { closeDatabase, setStorageDataDirForTests, StorageError } from './storage';
import {
  createOrResetResearchSplit,
  deleteResearchHypothesis,
  deleteResearchRun,
  getPurgeBarsForTimeframe,
  getResearchLedgerStats,
  getResearchRun,
  getResearchSplit,
  listHoldoutAccessLogs,
  listResearchHypotheses,
  listResearchRuns,
  recordHoldoutAccessAndConsume,
  saveResearchRun,
  sliceCandlesForSplit,
  updateResearchHypothesisPartial,
  upsertResearchHypothesis,
} from './researchStore';

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chart_view_rstore_'));
  dirs.push(dir);
  return dir;
}

test.after(() => {
  closeDatabase();
  setStorageDataDirForTests(null);
  for (const d of dirs) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('Temporal Split Guard enforces 60/20/20 with purge buffer, blocks Holdout in exploratory mode, and permanently logs consumption', () => {
  const dir = makeTempDir();
  setStorageDataDirForTests(dir);

  const candles = generateNullMarketCandles({
    seed: 901,
    mode: 'random_walk',
    bars: 500,
    timeframe: '15m',
  });

  const split = createOrResetResearchSplit('binance_futures_BTCUSDT_15m', '15m', candles);
  assert.equal(split.purgeBars, getPurgeBarsForTimeframe('15m'));
  assert.equal(split.purgeBars, 24);
  assert.equal(getPurgeBarsForTimeframe('30m'), 12);
  assert.equal(getPurgeBarsForTimeframe('1h'), 6);
  assert.equal(getPurgeBarsForTimeframe('4h'), 6);
  assert.equal(getPurgeBarsForTimeframe('1D'), 6);
  assert.equal(split.holdoutConsumed, false);
  assert.ok(split.discoveryEndMs < split.validationStartMs, 'Purge gap required between Discovery and Validation');
  assert.ok(split.validationEndMs < split.holdoutStartMs, 'Purge gap required between Validation and Holdout');

  // Verify exact purge distance in bars
  const tfMs = 15 * 60_000;
  assert.equal(Math.round((split.validationStartMs - split.discoveryEndMs) / tfMs), split.purgeBars);
  assert.equal(Math.round((split.holdoutStartMs - split.validationEndMs) / tfMs), split.purgeBars);

  const discSlice = sliceCandlesForSplit(candles, split, 'discovery');
  const valSlice = sliceCandlesForSplit(candles, split, 'validation');
  assert.equal(discSlice.length, split.discoveryBars);
  assert.equal(valSlice.length, split.validationBars);

  // Normal/exploratory access to Holdout MUST throw HOLDOUT_BLOCKED
  assert.throws(
    () => sliceCandlesForSplit(candles, split, 'holdout'),
    (err: unknown) => err instanceof StorageError && err.code === 'HOLDOUT_BLOCKED'
  );

  // Final gate access works and permanently consumes holdout
  const holdSlice = sliceCandlesForSplit(candles, split, 'holdout', { allowFinalHoldoutGate: true });
  assert.equal(holdSlice.length, split.holdoutBars);

  const log = recordHoldoutAccessAndConsume({
    splitId: split.id,
    datasetId: split.datasetId,
    timeframe: '15m',
    hypothesisId: 'hyp_final_1',
    runId: 'run_final_1',
    candidateSummary: 'R3 high ER candidate',
  });
  assert.ok(log.id.startsWith('hlog_'));

  // Reopen DB cold -> consumed status & log must persist permanently
  closeDatabase();
  const reloaded = getResearchSplit('binance_futures_BTCUSDT_15m', '15m');
  assert.equal(reloaded?.holdoutConsumed, true);
  assert.ok(reloaded?.consumedAt !== null);
  assert.equal(listHoldoutAccessLogs(split.datasetId).length, 1);

  // Overwriting a consumed split MUST be refused
  assert.throws(
    () => createOrResetResearchSplit(split.datasetId, '15m', candles, true),
    (err: unknown) => err instanceof StorageError && err.code === 'HOLDOUT_ALREADY_CONSUMED'
  );
});

test('Hypothesis & Research Run ledger persists config, supports partial status update, and tracks trial counts', () => {
  const dir = makeTempDir();
  setStorageDataDirForTests(dir);

  const now = Date.now();
  upsertResearchHypothesis({
    id: 'hyp_1',
    familyId: 'R2_compression',
    parentHypothesisId: null,
    title: 'تست فشردگی کم‌فعالیت',
    directionExpectation: 'volatility_expansion',
    horizonBars: [4, 12, 24],
    invalidationRule: 'عدم اختلاف معنادار با کنترل یا بی‌ثباتی بلوک‌ها',
    costAssumption: { feeBpsPerSide: 4, slippageBpsPerSide: 2 },
    notes: 'فرضیه پیش‌ثبت‌شده',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  });

  const updated = updateResearchHypothesisPartial('hyp_1', {
    status: 'passed',
    notes: 'ارتقا پس از بررسی اولیه',
  });
  assert.equal(updated?.status, 'passed');
  assert.equal(updated?.notes, 'ارتقا پس از بررسی اولیه');

  saveResearchRun({
    id: 'rr_1',
    hypothesisId: 'hyp_1',
    familyId: 'R2_compression',
    datasetId: 'ds_1',
    splitId: null,
    splitSegment: 'discovery',
    timeframe: '15m',
    dataTier: 'ohlcv_only',
    decisionLabel: 'INCONCLUSIVE',
    failureReasons: ['insufficient_n'],
    summary: {
      headline: 'تست فشردگی',
      primaryMetricLabel: 'Δ|Ret|',
      primaryMetricValue: '+0.12%',
      nEvents: 22,
      nEff: 14,
      familyLabel: 'R2',
    },
    config: {
      costAssumption: { feeBpsPerSide: 6, slippageBpsPerSide: 2.5 },
      includeSensitivity: true,
    },
    payload: {
      executedAt: now,
      timeframe: '15m',
      modes: [],
      overallVerdict: 'clean',
      explanation: 'stub payload for storage round-trip',
    },
    createdAt: now,
  });

  closeDatabase();
  assert.equal(listResearchHypotheses().length, 1);
  assert.equal(listResearchRuns().length, 1);
  assert.equal(listResearchRuns()[0].failureReasons[0], 'insufficient_n');
  assert.equal(getResearchRun('rr_1')?.config?.costAssumption?.feeBpsPerSide, 6);
  assert.equal(getResearchRun('rr_1')?.config?.costAssumption?.slippageBpsPerSide, 2.5);

  const stats = getResearchLedgerStats('ds_1');
  assert.equal(stats.totalRuns, 1);
  assert.equal(stats.exploratoryTrialsCount, 1);
  assert.equal(stats.holdoutRunsCount, 0);

  deleteResearchRun('rr_1');
  deleteResearchHypothesis('hyp_1');
  assert.equal(listResearchRuns().length, 0);
  assert.equal(listResearchHypotheses().length, 0);
});

