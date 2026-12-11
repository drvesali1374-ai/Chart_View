import type {
  Candle,
  DatasetMetadata,
  ExchangeId,
  IngestionJob,
  TimeframeId,
} from '../src/types/market';
import {
  computeQualitySummary,
  detectDataGaps,
  getBucketBounds,
  getTimeframeMs,
  normalizeAndValidateCandles,
} from '../src/core/timeframes';
import { fetchBatchWithRetry, getExchangeAdapter } from './exchanges';
import {
  getDataset,
  getJob,
  listDatasets,
  listJobs,
  loadCandles,
  saveCandles,
  upsertDataset,
  upsertJob,
} from './storage';

const activeRunners = new Map<string, { pauseRequested: boolean; cancelRequested: boolean }>();

function makeDatasetId(exchange: ExchangeId, symbol: string, timeframe: TimeframeId): string {
  const clean = symbol.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  return `${exchange}_${clean}_${timeframe}`;
}

function appendJobLog(
  job: IngestionJob,
  level: 'info' | 'warn' | 'error',
  message: string
) {
  job.logs.push({ time: Date.now(), level, message });
  if (job.logs.length > 80) {
    job.logs = job.logs.slice(-80);
  }
}

function updateDatasetFromCandles(
  dataset: DatasetMetadata,
  candles: Candle[],
  invalidDroppedIncrement = 0,
  duplicatesRemovedIncrement = 0
): DatasetMetadata {
  const gaps = detectDataGaps(
    candles,
    dataset.baseTimeframe,
    dataset.requestedStartTime,
    dataset.requestedEndTime
  );
  const quality = computeQualitySummary(
    candles,
    dataset.baseTimeframe,
    gaps,
    dataset.quality.invalidCandlesDropped + invalidDroppedIncrement,
    dataset.quality.duplicateCandlesRemoved + duplicatesRemovedIncrement
  );

  const updated: DatasetMetadata = {
    ...dataset,
    firstCandleTime: candles.length > 0 ? candles[0].openTime : null,
    lastCandleTime: candles.length > 0 ? candles[candles.length - 1].openTime : null,
    candleCount: candles.length,
    updatedAt: Date.now(),
    version: dataset.version + 1,
    quality,
    gaps,
  };
  upsertDataset(updated);
  return updated;
}

export interface StartIngestionParams {
  exchange: ExchangeId;
  symbol: string;
  timeframe: TimeframeId;
  startTime: number;
  endTime: number;
}

export function startOrAppendIngestionJob(params: StartIngestionParams): {
  job: IngestionJob;
  dataset: DatasetMetadata;
} {
  const adapter = getExchangeAdapter(params.exchange);
  const normalizedSymbol = adapter.normalizeSymbol(params.symbol);
  if (!normalizedSymbol) {
    throw new Error('نماد معاملاتی نامعتبر است');
  }
  if (!adapter.supportedTimeframes.includes(params.timeframe)) {
    throw new Error(`صرافی ${adapter.name} از تایم‌فریم ${params.timeframe} پشتیبانی نمی‌کند`);
  }

  const tfMs = getTimeframeMs(params.timeframe);
  const startAligned = getBucketBounds(params.startTime, params.timeframe).bucketStart;
  const endAligned = Math.min(Date.now(), params.endTime);

  if (endAligned <= startAligned) {
    throw new Error('زمان پایان باید بزرگ‌تر از زمان شروع باشد');
  }

  const datasetId = makeDatasetId(params.exchange, normalizedSymbol, params.timeframe);
  let dataset = getDataset(datasetId);

  if (!dataset) {
    dataset = {
      id: datasetId,
      exchange: params.exchange,
      symbol: normalizedSymbol,
      baseTimeframe: params.timeframe,
      requestedStartTime: startAligned,
      requestedEndTime: endAligned,
      firstCandleTime: null,
      lastCandleTime: null,
      candleCount: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      version: 1,
      status: 'fetching',
      quality: {
        totalCandles: 0,
        completeCandles: 0,
        incompleteCandles: 0,
        formingCandles: 0,
        invalidCandlesDropped: 0,
        duplicateCandlesRemoved: 0,
        gapCount: 0,
        totalMissingBars: 0,
        coveragePercent: 0,
      },
      gaps: [],
    };
    upsertDataset(dataset);
  } else {
    dataset = {
      ...dataset,
      requestedStartTime: Math.min(dataset.requestedStartTime, startAligned),
      requestedEndTime: Math.max(dataset.requestedEndTime, endAligned),
      status: 'fetching',
      updatedAt: Date.now(),
      lastError: undefined,
    };
    upsertDataset(dataset);
  }

  const totalEstimatedBars = Math.max(1, Math.ceil((endAligned - startAligned) / tfMs));
  const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const job: IngestionJob = {
    id: jobId,
    datasetId,
    exchange: params.exchange,
    symbol: normalizedSymbol,
    timeframe: params.timeframe,
    requestedStartTime: startAligned,
    requestedEndTime: endAligned,
    cursorTime: startAligned,
    status: 'running',
    totalEstimatedBars,
    fetchedBars: 0,
    savedBars: dataset.candleCount,
    requestsSucceeded: 0,
    requestsFailed: 0,
    retriesCount: 0,
    batchLimit: adapter.maxBatchSize,
    progressPercent: 0,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    logs: [],
  };

  appendJobLog(
    job,
    'info',
    `شروع دریافت ${normalizedSymbol} (${params.timeframe}) از ${adapter.name} | تخمین: ${totalEstimatedBars.toLocaleString()} کندل`
  );
  upsertJob(job);

  void runJobLoop(job.id);
  return { job, dataset };
}

export function pauseIngestionJob(jobId: string): IngestionJob {
  const job = getJob(jobId);
  if (!job) throw new Error('عملیات یافت نشد');
  const signal = activeRunners.get(jobId);
  if (signal) {
    signal.pauseRequested = true;
  } else if (job.status === 'running' || job.status === 'queued') {
    job.status = 'paused';
    job.updatedAt = Date.now();
    appendJobLog(job, 'warn', 'دریافت توسط کاربر متوقف موقت (Pause) شد');
    upsertJob(job);
    const ds = getDataset(job.datasetId);
    if (ds) upsertDataset({ ...ds, status: 'paused', updatedAt: Date.now() });
  }
  return getJob(jobId)!;
}

export function resumeIngestionJob(jobId: string): IngestionJob {
  const job = getJob(jobId);
  if (!job) throw new Error('عملیات یافت نشد');
  if (job.status === 'running') return job;
  if (job.status === 'completed' || job.status === 'cancelled') {
    throw new Error('این عملیات قبلاً پایان یافته است');
  }

  job.status = 'running';
  job.lastError = undefined;
  job.updatedAt = Date.now();
  appendJobLog(job, 'info', `ادامه دریافت از نقطه ${new Date(job.cursorTime).toISOString()}`);
  upsertJob(job);

  const ds = getDataset(job.datasetId);
  if (ds) upsertDataset({ ...ds, status: 'fetching', lastError: undefined, updatedAt: Date.now() });

  void runJobLoop(jobId);
  return job;
}

export function cancelIngestionJob(jobId: string): IngestionJob {
  const job = getJob(jobId);
  if (!job) throw new Error('عملیات یافت نشد');
  const signal = activeRunners.get(jobId);
  if (signal) {
    signal.cancelRequested = true;
  } else {
    job.status = 'cancelled';
    job.finishedAt = Date.now();
    job.updatedAt = Date.now();
    appendJobLog(job, 'warn', 'عملیات لغو شد (داده‌های دریافت‌شده قبلی حفظ شدند)');
    upsertJob(job);
  }
  return getJob(jobId)!;
}

async function runJobLoop(jobId: string) {
  if (activeRunners.has(jobId)) return;
  const control = { pauseRequested: false, cancelRequested: false };
  activeRunners.set(jobId, control);

  try {
    let job = getJob(jobId);
    if (!job) return;
    const adapter = getExchangeAdapter(job.exchange);
    const tfMs = getTimeframeMs(job.timeframe);

    let existingCandles = loadCandles(job.datasetId);
    let dataset = getDataset(job.datasetId);
    if (!dataset) return;

    let currentStart = job.cursorTime;
    const finalEnd = job.requestedEndTime;
    let consecutiveEmpty = 0;

    while (currentStart <= finalEnd) {
      if (control.cancelRequested) {
        job.status = 'cancelled';
        job.finishedAt = Date.now();
        appendJobLog(job, 'warn', 'عملیات توسط کاربر لغو شد؛ کندل‌های ذخیره‌شده دست‌نخورده باقی ماندند.');
        upsertJob(job);
        dataset = updateDatasetFromCandles(dataset, existingCandles);
        upsertDataset({ ...dataset, status: dataset.gaps.length > 0 ? 'partial' : 'complete' });
        return;
      }

      if (control.pauseRequested) {
        job.status = 'paused';
        appendJobLog(job, 'warn', `توقف موقت در زمان ${new Date(currentStart).toISOString()}`);
        upsertJob(job);
        dataset = updateDatasetFromCandles(dataset, existingCandles);
        upsertDataset({ ...dataset, status: 'paused' });
        return;
      }

      const batchEnd = Math.min(finalEnd, currentStart + (adapter.maxBatchSize - 1) * tfMs);

      try {
        const { result, retriesUsed } = await fetchBatchWithRetry(adapter, {
          symbol: job.symbol,
          timeframe: job.timeframe,
          startTime: currentStart,
          endTime: batchEnd,
        });

        job.requestsSucceeded += 1;
        job.retriesCount += retriesUsed;

        if (result.candles.length === 0) {
          consecutiveEmpty++;
          // Advance window cleanly so empty market windows don't infinite loop
          const nextStart = batchEnd + tfMs;
          appendJobLog(
            job,
            'info',
            `بازه ${new Date(currentStart).toISOString()} بدون کندل جدید بود؛ حرکت به بازه بعدی`
          );
          currentStart = nextStart;
          job.cursorTime = currentStart;
        } else {
          consecutiveEmpty = 0;
          const merged = normalizeAndValidateCandles(
            [...existingCandles, ...result.candles],
            job.timeframe
          );
          existingCandles = merged.candles;
          saveCandles(job.datasetId, existingCandles);

          const lastBatchOpen = result.candles[result.candles.length - 1].openTime;
          const nextStart = Math.max(batchEnd + tfMs, lastBatchOpen + tfMs);

          job.fetchedBars += result.candles.length;
          job.savedBars = existingCandles.length;
          currentStart = nextStart;
          job.cursorTime = currentStart;

          dataset = updateDatasetFromCandles(
            dataset,
            existingCandles,
            merged.invalidDropped,
            merged.duplicatesRemoved
          );
        }

        const totalSpan = Math.max(1, finalEnd - job.requestedStartTime);
        const coveredSpan = Math.min(totalSpan, Math.max(0, currentStart - job.requestedStartTime));
        job.progressPercent = Math.min(99, Math.round((coveredSpan / totalSpan) * 100));
        job.updatedAt = Date.now();
        upsertJob(job);

        if (consecutiveEmpty >= 120) {
          break;
        }

        if (currentStart <= finalEnd) {
          await new Promise((r) => setTimeout(r, adapter.rateLimitMs));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        job.requestsFailed += 1;
        job.status = 'failed';
        job.lastError = msg;
        job.updatedAt = Date.now();
        appendJobLog(job, 'error', `خطا در درخواست API: ${msg} — داده‌های قبلی ذخیره شده‌اند و قابل ادامه است.`);
        upsertJob(job);

        dataset = updateDatasetFromCandles(dataset, existingCandles);
        upsertDataset({ ...dataset, status: 'error', lastError: msg });
        return;
      }
    }

    job.status = 'completed';
    job.progressPercent = 100;
    job.finishedAt = Date.now();
    job.updatedAt = Date.now();
    appendJobLog(
      job,
      'info',
      `دریافت کامل شد. مجموع کندل‌های ذخیره‌شده: ${existingCandles.length.toLocaleString()}`
    );
    upsertJob(job);

    dataset = updateDatasetFromCandles(dataset, existingCandles);
    const hasSignificantGaps = dataset.gaps.some((g) => g.classification !== 'market_closed_or_illiquid');
    upsertDataset({
      ...dataset,
      status: hasSignificantGaps ? 'partial' : 'complete',
      lastError: undefined,
    });
  } finally {
    activeRunners.delete(jobId);
  }
}

/**
 * Re-checks and repairs incomplete/paused datasets on server boot, and seeds a
 * realistic 7-day 5m BTCUSDT dataset on first startup so the workspace is immediately operational.
 */
export async function initializeIngestionStore() {
  // Mark any stale "running" jobs from an interrupted process as "paused" so user can resume cleanly
  const jobs = listJobs();
  for (const job of jobs) {
    if (job.status === 'running' || job.status === 'queued') {
      job.status = 'paused';
      appendJobLog(job, 'warn', 'فرایند در اجرای قبلی متوقف شده بود؛ آماده ادامه دریافت.');
      upsertJob(job);
    }
  }

  const datasets = listDatasets();
  if (datasets.length === 0) {
    const tf: TimeframeId = '5m';
    const tfMs = getTimeframeMs(tf);
    const nowAligned = getBucketBounds(Date.now(), tf).bucketStart - tfMs;
    const sevenDaysAgo = nowAligned - 7 * 86_400_000;
    const adapter = getExchangeAdapter('simulator');
    const datasetId = makeDatasetId('simulator', 'BTCUSDT', tf);

    const collected: Candle[] = [];
    let cursor = sevenDaysAgo;
    while (cursor <= nowAligned) {
      const batchEnd = Math.min(nowAligned, cursor + (adapter.maxBatchSize - 1) * tfMs);
      const { candles } = await adapter.fetchBatch({
        symbol: 'BTCUSDT',
        timeframe: tf,
        startTime: cursor,
        endTime: batchEnd,
      });
      collected.push(...candles);
      cursor = batchEnd + tfMs;
    }

    const normalized = normalizeAndValidateCandles(collected, tf);
    saveCandles(datasetId, normalized.candles);

    const gaps = detectDataGaps(normalized.candles, tf, sevenDaysAgo, nowAligned);
    const quality = computeQualitySummary(
      normalized.candles,
      tf,
      gaps,
      normalized.invalidDropped,
      normalized.duplicatesRemoved
    );

    upsertDataset({
      id: datasetId,
      exchange: 'simulator',
      symbol: 'BTCUSDT',
      baseTimeframe: tf,
      requestedStartTime: sevenDaysAgo,
      requestedEndTime: nowAligned,
      firstCandleTime: normalized.candles[0]?.openTime ?? null,
      lastCandleTime: normalized.candles[normalized.candles.length - 1]?.openTime ?? null,
      candleCount: normalized.candles.length,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      version: 1,
      status: 'complete',
      quality,
      gaps,
    });
  }
}
