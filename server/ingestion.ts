import type {
  Candle,
  DatasetMetadata,
  ExchangeId,
  IngestionJob,
  MarketType,
  TimeframeId,
} from '../src/types/market';
import {
  addTimeframeStep,
  computeQualitySummary,
  detectDataGaps,
  diffInTimeframeBars,
  getBucketBounds,
  getTimeframeMs,
  normalizeAndValidateCandles,
} from '../src/core/timeframes';
import {
  fetchBatchWithRetry,
  getExchangeAdapter,
  type ExchangeAdapter,
} from './exchanges';
import {
  getAppMeta,
  getDataset,
  getJob,
  hasAnyPersistentMarketData,
  listJobs,
  loadCandles,
  saveCandles,
  setAppMeta,
  upsertDataset,
  upsertJob,
  withStorageLock,
} from './storage';

const activeRunners = new Map<string, { pauseRequested: boolean; cancelRequested: boolean }>();
const activeDatasetJobs = new Map<string, string>();

let customAdapterResolver: ((id: ExchangeId) => ExchangeAdapter) | null = null;

export function setExchangeAdapterResolverForTests(
  resolver: ((id: ExchangeId) => ExchangeAdapter) | null
) {
  customAdapterResolver = resolver;
}

function resolveAdapter(id: ExchangeId): ExchangeAdapter {
  return customAdapterResolver ? customAdapterResolver(id) : getExchangeAdapter(id);
}

export function isDatasetIngestionActive(datasetId: string): boolean {
  return activeDatasetJobs.has(datasetId);
}

export function makeDatasetId(
  exchange: ExchangeId,
  symbol: string,
  timeframe: TimeframeId,
  marketType: MarketType = 'spot'
): string {
  const clean = symbol.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  if (marketType === 'spot') {
    const legacyId = `${exchange}_${clean}_${timeframe}`;
    if (getDataset(legacyId)) {
      return legacyId;
    }
  }
  return `${exchange}_${marketType}_${clean}_${timeframe}`;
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
  marketType?: MarketType;
  symbol: string;
  timeframe: TimeframeId;
  startTime: number;
  endTime: number;
  autoStart?: boolean;
}

export function startOrAppendIngestionJob(params: StartIngestionParams): {
  job: IngestionJob;
  dataset: DatasetMetadata;
} {
  const adapter = resolveAdapter(params.exchange);
  const marketType: MarketType = params.marketType ?? 'spot';
  if (!adapter.supportedMarketTypes.includes(marketType)) {
    throw new Error(`صرافی ${adapter.name} از نوع بازار ${marketType} پشتیبانی نمی‌کند`);
  }

  const normalizedSymbol = adapter.normalizeSymbol(params.symbol, marketType);
  if (!normalizedSymbol) {
    throw new Error('نماد معاملاتی نامعتبر است');
  }
  if (!adapter.supportedTimeframes.includes(params.timeframe)) {
    throw new Error(`صرافی ${adapter.name} از تایم‌فریم ${params.timeframe} پشتیبانی نمی‌کند`);
  }

  const startAligned = getBucketBounds(params.startTime, params.timeframe).bucketStart;
  const endAligned = Math.min(Date.now(), params.endTime);

  if (endAligned <= startAligned) {
    throw new Error('زمان پایان باید بزرگ‌تر از زمان شروع باشد');
  }

  const datasetId = makeDatasetId(params.exchange, normalizedSymbol, params.timeframe, marketType);

  if (activeDatasetJobs.has(datasetId)) {
    throw new Error('یک عملیات دریافت فعال برای این مجموعه داده هم‌اکنون در حال اجراست');
  }

  let dataset = getDataset(datasetId);

  if (!dataset) {
    dataset = {
      id: datasetId,
      exchange: params.exchange,
      marketType,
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
      marketType,
      requestedStartTime: Math.min(dataset.requestedStartTime, startAligned),
      requestedEndTime: Math.max(dataset.requestedEndTime, endAligned),
      status: 'fetching',
      updatedAt: Date.now(),
      lastError: undefined,
    };
    upsertDataset(dataset);
  }

  const totalEstimatedBars = Math.max(
    1,
    Math.ceil(diffInTimeframeBars(startAligned, endAligned, params.timeframe))
  );
  const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const job: IngestionJob = {
    id: jobId,
    datasetId,
    exchange: params.exchange,
    marketType,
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
    `شروع دریافت ${normalizedSymbol} (${marketType} · ${params.timeframe}) از ${adapter.name} | تخمین: ${totalEstimatedBars.toLocaleString()} کندل`
  );
  upsertJob(job);
  setAppMeta('simulator_seeded', '1');

  if (params.autoStart !== false) {
    void runJobLoop(job.id);
  }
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

export function resumeIngestionJob(jobId: string, autoStart = true): IngestionJob {
  const job = getJob(jobId);
  if (!job) throw new Error('عملیات یافت نشد');
  if (job.status === 'running') return job;
  if (job.status === 'completed' || job.status === 'cancelled') {
    throw new Error('این عملیات قبلاً پایان یافته است');
  }
  if (activeDatasetJobs.has(job.datasetId)) {
    throw new Error('یک عملیات دریافت دیگر برای این مجموعه داده در حال اجراست');
  }

  job.status = 'running';
  job.lastError = undefined;
  job.updatedAt = Date.now();
  appendJobLog(job, 'info', `ادامه دریافت از نقطه ${new Date(job.cursorTime).toISOString()}`);
  upsertJob(job);

  const ds = getDataset(job.datasetId);
  if (ds) upsertDataset({ ...ds, status: 'fetching', lastError: undefined, updatedAt: Date.now() });

  if (autoStart) {
    void runJobLoop(jobId);
  }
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

export interface RunJobOptions {
  maxConsecutiveEmpty?: number;
  maxRetries?: number;
  rateLimitOverrideMs?: number;
}

export async function runJobLoop(jobId: string, options: RunJobOptions = {}): Promise<void> {
  if (activeRunners.has(jobId)) return;

  const initialJob = getJob(jobId);
  if (!initialJob) return;

  if (activeDatasetJobs.has(initialJob.datasetId)) {
    const busyJob = {
      ...initialJob,
      status: 'failed' as const,
      lastError: 'تداخل همزمانی: عملیات دیگری روی این مجموعه داده در حال اجراست',
      updatedAt: Date.now(),
    };
    appendJobLog(busyJob, 'error', busyJob.lastError);
    upsertJob(busyJob);
    return;
  }

  const control = { pauseRequested: false, cancelRequested: false };
  activeRunners.set(jobId, control);
  activeDatasetJobs.set(initialJob.datasetId, jobId);

  const maxConsecutiveEmpty = options.maxConsecutiveEmpty ?? 120;
  const maxRetries = options.maxRetries ?? 3;

  try {
    const job = getJob(jobId);
    if (!job) return;
    const adapter = resolveAdapter(job.exchange);
    const tfMs = getTimeframeMs(job.timeframe);
    const rateDelayMs = options.rateLimitOverrideMs ?? adapter.rateLimitMs;

    let existingCandles = loadCandles(job.datasetId);
    let dataset = getDataset(job.datasetId);
    if (!dataset) return;

    let currentStart = job.cursorTime;
    const finalEnd = job.requestedEndTime;
    let consecutiveEmpty = 0;
    let stoppedDueToEmptyBatches = false;

    while (currentStart <= finalEnd) {
      if (control.cancelRequested) {
        job.status = 'cancelled';
        job.finishedAt = Date.now();
        appendJobLog(job, 'warn', 'عملیات توسط کاربر لغو شد؛ کندل‌های ذخیره‌شده دست‌نخورده باقی ماندند.');
        upsertJob(job);
        await withStorageLock(`dataset:${dataset.id}`, () => {
          dataset = updateDatasetFromCandles(dataset!, existingCandles);
          upsertDataset({ ...dataset, status: dataset.gaps.length > 0 ? 'partial' : 'complete' });
        });
        return;
      }

      if (control.pauseRequested) {
        job.status = 'paused';
        appendJobLog(job, 'warn', `توقف موقت در زمان ${new Date(currentStart).toISOString()}`);
        upsertJob(job);
        await withStorageLock(`dataset:${dataset.id}`, () => {
          dataset = updateDatasetFromCandles(dataset!, existingCandles);
          upsertDataset({ ...dataset, status: 'paused' });
        });
        return;
      }

      const nominalBatchEnd = addTimeframeStep(
        currentStart,
        job.timeframe,
        Math.max(0, adapter.maxBatchSize - 1)
      );
      const batchEnd = Math.min(finalEnd, nominalBatchEnd);

      try {
        const { result, retriesUsed } = await fetchBatchWithRetry(
          adapter,
          {
            symbol: job.symbol,
            marketType: job.marketType ?? dataset.marketType ?? 'spot',
            timeframe: job.timeframe,
            startTime: currentStart,
            endTime: batchEnd,
          },
          maxRetries
        );

        job.requestsSucceeded += 1;
        job.retriesCount += retriesUsed;

        // Validate and filter returned candles against requested bounds & ascending order
        const minAcceptTime = currentStart - tfMs;
        const maxAcceptTime = addTimeframeStep(finalEnd, job.timeframe, 1);
        const boundedRaw = result.candles
          .filter((c) => Number.isFinite(c.openTime) && c.openTime >= minAcceptTime && c.openTime <= maxAcceptTime)
          .sort((a, b) => a.openTime - b.openTime);

        if (boundedRaw.length === 0) {
          consecutiveEmpty++;
          const nextStart = addTimeframeStep(batchEnd, job.timeframe, 1);
          appendJobLog(
            job,
            'warn',
            `بازه ${new Date(currentStart).toISOString()} بدون کندل معتبر بود (توالی خالی: ${consecutiveEmpty}/${maxConsecutiveEmpty})`
          );
          currentStart = Math.max(currentStart + 1, nextStart);
          job.cursorTime = currentStart;
        } else {
          consecutiveEmpty = 0;
          await withStorageLock(`dataset:${dataset.id}`, () => {
            const latestDiskCandles = loadCandles(job.datasetId);
            const merged = normalizeAndValidateCandles(
              [...latestDiskCandles, ...boundedRaw],
              job.timeframe
            );
            existingCandles = merged.candles;
            saveCandles(job.datasetId, existingCandles);

            dataset = updateDatasetFromCandles(
              getDataset(job.datasetId) ?? dataset!,
              existingCandles,
              merged.invalidDropped,
              merged.duplicatesRemoved
            );
          });

          const lastBatchOpen = boundedRaw[boundedRaw.length - 1].openTime;
          const stepAfterBatch = addTimeframeStep(batchEnd, job.timeframe, 1);
          const stepAfterLast = addTimeframeStep(lastBatchOpen, job.timeframe, 1);
          const nextStart =
            boundedRaw.length >= adapter.maxBatchSize && lastBatchOpen < batchEnd
              ? stepAfterLast
              : Math.max(stepAfterBatch, stepAfterLast);

          job.fetchedBars += boundedRaw.length;
          job.savedBars = existingCandles.length;
          currentStart = Math.max(currentStart + 1, nextStart);
          job.cursorTime = currentStart;
        }

        const totalSpan = Math.max(1, finalEnd - job.requestedStartTime);
        const coveredSpan = Math.min(totalSpan, Math.max(0, currentStart - job.requestedStartTime));
        job.progressPercent = Math.min(99, Math.round((coveredSpan / totalSpan) * 100));
        job.updatedAt = Date.now();
        upsertJob(job);

        if (consecutiveEmpty >= maxConsecutiveEmpty) {
          stoppedDueToEmptyBatches = true;
          break;
        }

        if (currentStart <= finalEnd && rateDelayMs > 0) {
          await new Promise((r) => setTimeout(r, rateDelayMs));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        job.requestsFailed += 1;
        job.status = 'failed';
        job.lastError = msg;
        job.updatedAt = Date.now();
        appendJobLog(
          job,
          'error',
          `خطا در درخواست API: ${msg} — داده‌های قبلی ذخیره شده‌اند و قابل ادامه است.`
        );
        upsertJob(job);

        await withStorageLock(`dataset:${dataset.id}`, () => {
          dataset = updateDatasetFromCandles(getDataset(job.datasetId) ?? dataset!, existingCandles);
          upsertDataset({
            ...dataset,
            status: existingCandles.length > 0 ? 'partial' : 'error',
            lastError: msg,
          });
        });
        return;
      }
    }

    // Check if loop stopped prematurely due to consecutive empty pages without covering the requested range
    if (stoppedDueToEmptyBatches && currentStart <= finalEnd) {
      const msg = `توقف زودهنگام پس از ${consecutiveEmpty} صفحه پیاپی بدون داده (تا ${new Date(
        currentStart
      ).toISOString()} پیشروی شد و به انتهای بازه نرسید).`;
      job.status = 'failed';
      job.lastError = msg;
      job.updatedAt = Date.now();
      appendJobLog(job, 'error', msg);
      upsertJob(job);

      await withStorageLock(`dataset:${dataset.id}`, () => {
        dataset = updateDatasetFromCandles(getDataset(job.datasetId) ?? dataset!, existingCandles);
        upsertDataset({
          ...dataset,
          status: existingCandles.length > 0 ? 'partial' : 'error',
          lastError: msg,
        });
      });
      return;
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

    await withStorageLock(`dataset:${dataset.id}`, () => {
      dataset = updateDatasetFromCandles(getDataset(job.datasetId) ?? dataset!, existingCandles);
      const hasSignificantGaps =
        existingCandles.length === 0 ||
        dataset.gaps.some((g) => g.classification !== 'market_closed_or_illiquid');
      upsertDataset({
        ...dataset,
        status: existingCandles.length === 0 ? 'error' : hasSignificantGaps ? 'partial' : 'complete',
        lastError:
          existingCandles.length === 0 ? 'هیچ کندلی در کل بازه زمانی یافت نشد' : undefined,
      });
    });
  } finally {
    activeRunners.delete(jobId);
    activeDatasetJobs.delete(initialJob.datasetId);
  }
}

/**
 * Re-checks stale jobs on server boot, and seeds a deterministic 7-day 5m BTCUSDT
 * spot dataset ONCE on a truly brand-new database. Never re-seeds on subsequent
 * boots, when datasets are deleted by the user, or when legacy data already exists.
 */
export async function initializeIngestionStore() {
  const jobs = listJobs();
  for (const job of jobs) {
    if (job.status === 'running' || job.status === 'queued') {
      job.status = 'paused';
      appendJobLog(job, 'warn', 'فرایند در اجرای قبلی متوقف شده بود؛ آماده ادامه دریافت.');
      upsertJob(job);
    }
  }

  const alreadySeeded = getAppMeta('simulator_seeded') === '1';
  if (alreadySeeded) {
    return;
  }

  const hasData = hasAnyPersistentMarketData();
  if (hasData) {
    setAppMeta('simulator_seeded', '1');
    return;
  }

  const tf: TimeframeId = '5m';
  const tfMs = getTimeframeMs(tf);
  const nowAligned = getBucketBounds(Date.now(), tf).bucketStart - tfMs;
  const sevenDaysAgo = nowAligned - 7 * 86_400_000;
  const adapter = resolveAdapter('simulator');
  const datasetId = makeDatasetId('simulator', 'BTCUSDT', tf, 'spot');

  const collected: Candle[] = [];
  let cursor = sevenDaysAgo;
  while (cursor <= nowAligned) {
    const batchEnd = Math.min(nowAligned, cursor + (adapter.maxBatchSize - 1) * tfMs);
    const { candles } = await adapter.fetchBatch({
      symbol: 'BTCUSDT',
      marketType: 'spot',
      timeframe: tf,
      startTime: cursor,
      endTime: batchEnd,
    });
    collected.push(...candles);
    cursor = batchEnd + tfMs;
  }

  const normalized = normalizeAndValidateCandles(collected, tf);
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
    marketType: 'spot',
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

  saveCandles(datasetId, normalized.candles);
  setAppMeta('simulator_seeded', '1');
}
