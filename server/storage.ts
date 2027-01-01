import fs from 'fs';
import path from 'path';
import type {
  Candle,
  DatasetMetadata,
  DrawingObject,
  IngestionJob,
} from '../src/types/market';
import type {
  BacktestAccountConfig,
  GeneralOptimizationRun,
  PersistedOptimizerConfig,
  PinnedStrategyRun,
  StrategyActiveConfig,
  StrategyPreset,
  WorkspacePersistedState,
} from '../src/types/strategy';
import type {
  HoldoutAccessLog,
  ResearchHypothesis,
  ResearchRunRecord,
  ResearchSplit,
} from '../src/types/research';
import type {
  DiscoveryEvent,
  DiscoverySession,
  PromotedStrategy,
  StrategyCandidate,
} from '../src/types/discovery';
import type { AdaptiveOptimizationResult, AdaptiveRunResult } from '../src/types/adaptive';
import {
  listAdaptiveOptimizations,
  listAdaptiveRuns,
} from './adaptiveStore';
import {
  clearTrendForensicsTablesForReplace,
  exportTrendForensicsBackupSlice,
  restoreTrendForensicsBackupSlice,
  type TrendForensicsBackupSlice,
} from './trendForensicsStore';
import {
  computeQualitySummary,
  detectDataGaps,
  normalizeAndValidateCandles,
} from '../src/core/timeframes';
import { mergeFakeBreakoutParams } from '../src/core/strategies/fakeBreakoutStrategy';
import {
  DEFAULT_ACCOUNT_CONFIG,
  mergeTrendStagedParams,
} from '../src/core/strategies/trendStagedStrategy';
import {
  StorageError,
  checkpointDatabase,
  closeDatabase,
  ensureDir,
  getAppMeta,
  getBackupsDir,
  getDataDir,
  getDatabasePath,
  getDb,
  getDbEpoch,
  getMigrationWarnings,
  parseJsonColumn,
  resolveSafeBackupPath,
  runInTransaction,
  setAppMeta,
  setBackupsDirForTests,
  setStorageDataDirForTests as setDbDataDirForTests,
} from './db';

export {
  StorageError,
  checkpointDatabase,
  closeDatabase,
  getAppMeta,
  getBackupsDir,
  getDataDir,
  getDatabasePath,
  getDbEpoch,
  getMigrationWarnings,
  setAppMeta,
  setBackupsDirForTests,
};

const MAX_PINNED_RUNS = 100;
const MAX_CANDLE_CACHE_ENTRIES = 16;

// In-memory LRU-like cache of loaded candle series to avoid repeated SQLite scans
const candlesCache = new Map<string, Candle[]>();

// Per-key async serialization locks to prevent overlapping read-modify-write races
const keyLocks = new Map<string, Promise<unknown>>();

export function setStorageDataDirForTests(dir: string | null): void {
  candlesCache.clear();
  setDbDataDirForTests(dir);
}

export function clearStorageCacheForTests(): void {
  candlesCache.clear();
}

export async function withStorageLock<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
  const prev = keyLocks.get(key) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(() => fn());
  keyLocks.set(key, next);
  try {
    return await next;
  } finally {
    if (keyLocks.get(key) === next) {
      keyLocks.delete(key);
    }
  }
}

function normalizeDatasetRecord(d: DatasetMetadata): DatasetMetadata {
  return {
    ...d,
    marketType: d.marketType ?? 'spot',
  };
}

function normalizeJobRecord(j: IngestionJob): IngestionJob {
  return {
    ...j,
    marketType: j.marketType ?? 'spot',
  };
}

interface DatasetRow {
  id: string;
  exchange: string;
  market_type: string;
  symbol: string;
  base_timeframe: string;
  requested_start_time: number;
  requested_end_time: number;
  first_candle_time: number | null;
  last_candle_time: number | null;
  candle_count: number;
  created_at: number;
  updated_at: number;
  version: number;
  status: string;
  last_error: string | null;
  quality_json: string;
  gaps_json: string;
}

function rowToDataset(row: DatasetRow): DatasetMetadata {
  return normalizeDatasetRecord({
    id: row.id,
    exchange: row.exchange as DatasetMetadata['exchange'],
    marketType: (row.market_type || 'spot') as DatasetMetadata['marketType'],
    symbol: row.symbol,
    baseTimeframe: row.base_timeframe as DatasetMetadata['baseTimeframe'],
    requestedStartTime: Number(row.requested_start_time),
    requestedEndTime: Number(row.requested_end_time),
    firstCandleTime: row.first_candle_time === null ? null : Number(row.first_candle_time),
    lastCandleTime: row.last_candle_time === null ? null : Number(row.last_candle_time),
    candleCount: Number(row.candle_count),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    version: Number(row.version),
    status: row.status as DatasetMetadata['status'],
    lastError: row.last_error ?? undefined,
    quality: parseJsonColumn(row.quality_json, `datasets(${row.id}).quality`),
    gaps: parseJsonColumn(row.gaps_json, `datasets(${row.id}).gaps`),
  });
}

interface JobRow {
  id: string;
  dataset_id: string;
  exchange: string;
  market_type: string;
  symbol: string;
  timeframe: string;
  requested_start_time: number;
  requested_end_time: number;
  cursor_time: number;
  status: string;
  total_estimated_bars: number;
  fetched_bars: number;
  saved_bars: number;
  requests_succeeded: number;
  requests_failed: number;
  retries_count: number;
  batch_limit: number;
  progress_percent: number;
  started_at: number;
  updated_at: number;
  finished_at: number | null;
  last_error: string | null;
  logs_json: string;
}

function rowToJob(row: JobRow): IngestionJob {
  return normalizeJobRecord({
    id: row.id,
    datasetId: row.dataset_id,
    exchange: row.exchange as IngestionJob['exchange'],
    marketType: (row.market_type || 'spot') as IngestionJob['marketType'],
    symbol: row.symbol,
    timeframe: row.timeframe as IngestionJob['timeframe'],
    requestedStartTime: Number(row.requested_start_time),
    requestedEndTime: Number(row.requested_end_time),
    cursorTime: Number(row.cursor_time),
    status: row.status as IngestionJob['status'],
    totalEstimatedBars: Number(row.total_estimated_bars),
    fetchedBars: Number(row.fetched_bars),
    savedBars: Number(row.saved_bars),
    requestsSucceeded: Number(row.requests_succeeded),
    requestsFailed: Number(row.requests_failed),
    retriesCount: Number(row.retries_count),
    batchLimit: Number(row.batch_limit),
    progressPercent: Number(row.progress_percent),
    startedAt: Number(row.started_at),
    updatedAt: Number(row.updated_at),
    finishedAt: row.finished_at === null ? undefined : Number(row.finished_at),
    lastError: row.last_error ?? undefined,
    logs: parseJsonColumn(row.logs_json, `ingestion_jobs(${row.id}).logs`),
  });
}

function setCandlesCache(datasetId: string, candles: Candle[]): void {
  if (!candlesCache.has(datasetId) && candlesCache.size >= MAX_CANDLE_CACHE_ENTRIES) {
    const oldestKey = candlesCache.keys().next().value;
    if (oldestKey) candlesCache.delete(oldestKey);
  }
  candlesCache.set(
    datasetId,
    candles.map((c) => ({ ...c }))
  );
}

function toNullableNumber(val: number | null | undefined): number | null {
  return val !== undefined && val !== null && Number.isFinite(val) ? Number(val) : null;
}

function candlesEqual(a: Candle, b: Candle): boolean {
  return (
    a.openTime === b.openTime &&
    a.closeTime === b.closeTime &&
    a.open === b.open &&
    a.high === b.high &&
    a.low === b.low &&
    a.close === b.close &&
    a.volume === b.volume &&
    toNullableNumber(a.quoteVolume) === toNullableNumber(b.quoteVolume) &&
    toNullableNumber(a.tradesCount) === toNullableNumber(b.tradesCount) &&
    toNullableNumber(a.takerBuyBaseVolume) === toNullableNumber(b.takerBuyBaseVolume) &&
    toNullableNumber(a.takerBuyQuoteVolume) === toNullableNumber(b.takerBuyQuoteVolume) &&
    (a.status ?? 'complete') === (b.status ?? 'complete') &&
    (a.sourceBarsCount ?? 1) === (b.sourceBarsCount ?? 1) &&
    (a.expectedBarsCount ?? 1) === (b.expectedBarsCount ?? 1) &&
    (a.coverageRatio ?? 1) === (b.coverageRatio ?? 1)
  );
}

export function hasAnyPersistentMarketData(): boolean {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT (
        EXISTS(SELECT 1 FROM datasets)
        OR EXISTS(SELECT 1 FROM ingestion_jobs)
        OR EXISTS(SELECT 1 FROM candles)
      ) AS has_data`
    )
    .get() as { has_data: number } | undefined;
  return Boolean(row?.has_data);
}

export function listDatasets(): DatasetMetadata[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM datasets ORDER BY updated_at DESC, created_at DESC')
    .all() as unknown as DatasetRow[];
  return rows.map(rowToDataset);
}

export function getDataset(id: string): DatasetMetadata | undefined {
  const db = getDb();
  const row = db.prepare('SELECT * FROM datasets WHERE id = ?').get(id) as
    | DatasetRow
    | undefined;
  return row ? rowToDataset(row) : undefined;
}

export function upsertDataset(dataset: DatasetMetadata): void {
  const d = normalizeDatasetRecord(dataset);
  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO datasets (
        id, exchange, market_type, symbol, base_timeframe,
        requested_start_time, requested_end_time, first_candle_time, last_candle_time,
        candle_count, created_at, updated_at, version, status, last_error,
        quality_json, gaps_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        exchange = excluded.exchange,
        market_type = excluded.market_type,
        symbol = excluded.symbol,
        base_timeframe = excluded.base_timeframe,
        requested_start_time = excluded.requested_start_time,
        requested_end_time = excluded.requested_end_time,
        first_candle_time = excluded.first_candle_time,
        last_candle_time = excluded.last_candle_time,
        candle_count = excluded.candle_count,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        version = excluded.version,
        status = excluded.status,
        last_error = excluded.last_error,
        quality_json = excluded.quality_json,
        gaps_json = excluded.gaps_json`
    ).run(
      d.id,
      d.exchange,
      d.marketType ?? 'spot',
      d.symbol,
      d.baseTimeframe,
      d.requestedStartTime,
      d.requestedEndTime,
      d.firstCandleTime ?? null,
      d.lastCandleTime ?? null,
      d.candleCount ?? 0,
      d.createdAt,
      d.updatedAt,
      d.version,
      d.status,
      d.lastError ?? null,
      JSON.stringify(d.quality),
      JSON.stringify(d.gaps)
    );
  });
}

export function deleteDataset(id: string): void {
  runInTransaction((db) => {
    db.prepare('DELETE FROM drawings WHERE dataset_id = ?').run(id);
    db.prepare('DELETE FROM ingestion_jobs WHERE dataset_id = ?').run(id);
    db.prepare('DELETE FROM datasets WHERE id = ?').run(id);
  });
  candlesCache.delete(id);
}

export function loadCandles(datasetId: string): Candle[] {
  const cached = candlesCache.get(datasetId);
  if (cached) {
    return cached.map((c) => ({ ...c }));
  }

  const db = getDb();
  const rows = db
    .prepare(
      `SELECT open_time, close_time, open, high, low, close, volume,
              quote_volume, trades_count, taker_buy_base_volume, taker_buy_quote_volume,
              status, source_bars_count, expected_bars_count, coverage_ratio
       FROM candles
       WHERE dataset_id = ?
       ORDER BY open_time ASC`
    )
    .all(datasetId) as Array<{
    open_time: number;
    close_time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    quote_volume: number | null;
    trades_count: number | null;
    taker_buy_base_volume: number | null;
    taker_buy_quote_volume: number | null;
    status: string;
    source_bars_count: number | null;
    expected_bars_count: number | null;
    coverage_ratio: number | null;
  }>;

  const parsed: Candle[] = rows.map((r) => ({
    openTime: Number(r.open_time),
    closeTime: Number(r.close_time),
    open: Number(r.open),
    high: Number(r.high),
    low: Number(r.low),
    close: Number(r.close),
    volume: Number(r.volume),
    quoteVolume: r.quote_volume === null || r.quote_volume === undefined ? null : Number(r.quote_volume),
    tradesCount: r.trades_count === null || r.trades_count === undefined ? null : Number(r.trades_count),
    takerBuyBaseVolume:
      r.taker_buy_base_volume === null || r.taker_buy_base_volume === undefined
        ? null
        : Number(r.taker_buy_base_volume),
    takerBuyQuoteVolume:
      r.taker_buy_quote_volume === null || r.taker_buy_quote_volume === undefined
        ? null
        : Number(r.taker_buy_quote_volume),
    status: (r.status || 'complete') as Candle['status'],
    ...(r.source_bars_count !== null ? { sourceBarsCount: Number(r.source_bars_count) } : {}),
    ...(r.expected_bars_count !== null ? { expectedBarsCount: Number(r.expected_bars_count) } : {}),
    ...(r.coverage_ratio !== null ? { coverageRatio: Number(r.coverage_ratio) } : {}),
  }));

  setCandlesCache(datasetId, parsed);
  return parsed.map((c) => ({ ...c }));
}

export function saveCandles(datasetId: string, candles: Candle[]): void {
  const prev = candlesCache.get(datasetId);

  runInTransaction((db) => {
    const upsertStmt = db.prepare(
      `INSERT INTO candles (
        dataset_id, open_time, close_time, open, high, low, close, volume,
        quote_volume, trades_count, taker_buy_base_volume, taker_buy_quote_volume,
        status, source_bars_count, expected_bars_count, coverage_ratio
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(dataset_id, open_time) DO UPDATE SET
        close_time = excluded.close_time,
        open = excluded.open,
        high = excluded.high,
        low = excluded.low,
        close = excluded.close,
        volume = excluded.volume,
        quote_volume = excluded.quote_volume,
        trades_count = excluded.trades_count,
        taker_buy_base_volume = excluded.taker_buy_base_volume,
        taker_buy_quote_volume = excluded.taker_buy_quote_volume,
        status = excluded.status,
        source_bars_count = excluded.source_bars_count,
        expected_bars_count = excluded.expected_bars_count,
        coverage_ratio = excluded.coverage_ratio`
    );

    if (candles.length === 0) {
      db.prepare('DELETE FROM candles WHERE dataset_id = ?').run(datasetId);
      return;
    }

    if (prev && prev.length > 0) {
      const prevByOpen = new Map<number, Candle>();
      for (const c of prev) prevByOpen.set(c.openTime, c);
      const nextOpenSet = new Set<number>();
      for (const c of candles) {
        nextOpenSet.add(c.openTime);
        const old = prevByOpen.get(c.openTime);
        if (!old || !candlesEqual(old, c)) {
          upsertStmt.run(
            datasetId,
            c.openTime,
            c.closeTime,
            c.open,
            c.high,
            c.low,
            c.close,
            c.volume,
            toNullableNumber(c.quoteVolume),
            toNullableNumber(c.tradesCount),
            toNullableNumber(c.takerBuyBaseVolume),
            toNullableNumber(c.takerBuyQuoteVolume),
            c.status ?? 'complete',
            c.sourceBarsCount ?? 1,
            c.expectedBarsCount ?? 1,
            c.coverageRatio ?? 1
          );
        }
      }
      const delStmt = db.prepare('DELETE FROM candles WHERE dataset_id = ? AND open_time = ?');
      for (const old of prev) {
        if (!nextOpenSet.has(old.openTime)) {
          delStmt.run(datasetId, old.openTime);
        }
      }
      return;
    }

    // Cold cache path: check existing open_times once to prune removed bars if any
    const existingRows = db
      .prepare('SELECT open_time FROM candles WHERE dataset_id = ?')
      .all(datasetId) as Array<{ open_time: number }>;

    if (existingRows.length > 0) {
      const nextOpenSet = new Set<number>(candles.map((c) => c.openTime));
      const delStmt = db.prepare('DELETE FROM candles WHERE dataset_id = ? AND open_time = ?');
      for (const row of existingRows) {
        if (!nextOpenSet.has(Number(row.open_time))) {
          delStmt.run(datasetId, row.open_time);
        }
      }
    }

    for (const c of candles) {
      upsertStmt.run(
        datasetId,
        c.openTime,
        c.closeTime,
        c.open,
        c.high,
        c.low,
        c.close,
        c.volume,
        toNullableNumber(c.quoteVolume),
        toNullableNumber(c.tradesCount),
        toNullableNumber(c.takerBuyBaseVolume),
        toNullableNumber(c.takerBuyQuoteVolume),
        c.status ?? 'complete',
        c.sourceBarsCount ?? 1,
        c.expectedBarsCount ?? 1,
        c.coverageRatio ?? 1
      );
    }
  });

  setCandlesCache(datasetId, candles);
}

export function appendOrMergeCandlesBatch(datasetId: string, candles: Candle[]): number {
  if (!getDataset(datasetId)) {
    throw new StorageError(`مجموعه داده ${datasetId} یافت نشد`, 'NOT_FOUND');
  }
  if (candles.length === 0) return 0;

  runInTransaction((db) => {
    const upsertStmt = db.prepare(
      `INSERT INTO candles (
        dataset_id, open_time, close_time, open, high, low, close, volume,
        quote_volume, trades_count, taker_buy_base_volume, taker_buy_quote_volume,
        status, source_bars_count, expected_bars_count, coverage_ratio
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(dataset_id, open_time) DO UPDATE SET
        close_time = excluded.close_time,
        open = excluded.open,
        high = excluded.high,
        low = excluded.low,
        close = excluded.close,
        volume = excluded.volume,
        quote_volume = excluded.quote_volume,
        trades_count = excluded.trades_count,
        taker_buy_base_volume = excluded.taker_buy_base_volume,
        taker_buy_quote_volume = excluded.taker_buy_quote_volume,
        status = excluded.status,
        source_bars_count = excluded.source_bars_count,
        expected_bars_count = excluded.expected_bars_count,
        coverage_ratio = excluded.coverage_ratio`
    );

    for (const c of candles) {
      if (!c || !Number.isFinite(c.openTime)) continue;
      upsertStmt.run(
        datasetId,
        c.openTime,
        c.closeTime,
        c.open,
        c.high,
        c.low,
        c.close,
        c.volume,
        toNullableNumber(c.quoteVolume),
        toNullableNumber(c.tradesCount),
        toNullableNumber(c.takerBuyBaseVolume),
        toNullableNumber(c.takerBuyQuoteVolume),
        c.status ?? 'complete',
        c.sourceBarsCount ?? 1,
        c.expectedBarsCount ?? 1,
        c.coverageRatio ?? 1
      );
    }
  });

  candlesCache.delete(datasetId);
  return candles.length;
}

export function listJobs(): IngestionJob[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM ingestion_jobs ORDER BY started_at DESC')
    .all() as unknown as JobRow[];
  return rows.map(rowToJob);
}

export function getJob(jobId: string): IngestionJob | undefined {
  const db = getDb();
  const row = db.prepare('SELECT * FROM ingestion_jobs WHERE id = ?').get(jobId) as
    | JobRow
    | undefined;
  return row ? rowToJob(row) : undefined;
}

export function upsertJob(job: IngestionJob): void {
  const j = normalizeJobRecord(job);
  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO ingestion_jobs (
        id, dataset_id, exchange, market_type, symbol, timeframe,
        requested_start_time, requested_end_time, cursor_time, status,
        total_estimated_bars, fetched_bars, saved_bars, requests_succeeded,
        requests_failed, retries_count, batch_limit, progress_percent,
        started_at, updated_at, finished_at, last_error, logs_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        dataset_id = excluded.dataset_id,
        exchange = excluded.exchange,
        market_type = excluded.market_type,
        symbol = excluded.symbol,
        timeframe = excluded.timeframe,
        requested_start_time = excluded.requested_start_time,
        requested_end_time = excluded.requested_end_time,
        cursor_time = excluded.cursor_time,
        status = excluded.status,
        total_estimated_bars = excluded.total_estimated_bars,
        fetched_bars = excluded.fetched_bars,
        saved_bars = excluded.saved_bars,
        requests_succeeded = excluded.requests_succeeded,
        requests_failed = excluded.requests_failed,
        retries_count = excluded.retries_count,
        batch_limit = excluded.batch_limit,
        progress_percent = excluded.progress_percent,
        started_at = excluded.started_at,
        updated_at = excluded.updated_at,
        finished_at = excluded.finished_at,
        last_error = excluded.last_error,
        logs_json = excluded.logs_json`
    ).run(
      j.id,
      j.datasetId,
      j.exchange,
      j.marketType ?? 'spot',
      j.symbol,
      j.timeframe,
      j.requestedStartTime,
      j.requestedEndTime,
      j.cursorTime,
      j.status,
      j.totalEstimatedBars,
      j.fetchedBars,
      j.savedBars,
      j.requestsSucceeded,
      j.requestsFailed,
      j.retriesCount,
      j.batchLimit,
      j.progressPercent,
      j.startedAt,
      j.updatedAt,
      j.finishedAt ?? null,
      j.lastError ?? null,
      JSON.stringify(j.logs ?? [])
    );
  });
}

export function getDrawings(datasetId: string): DrawingObject[] {
  const db = getDb();
  const rows = db
    .prepare(
      'SELECT id, payload_json FROM drawings WHERE dataset_id = ? ORDER BY sort_order ASC, created_at ASC'
    )
    .all(datasetId) as Array<{ id: string; payload_json: string }>;
  return rows.map((r) =>
    parseJsonColumn<DrawingObject>(r.payload_json, `drawings(${datasetId}:${r.id})`)
  );
}

export function listAllDrawingsByDataset(): Record<string, DrawingObject[]> {
  const db = getDb();
  const rows = db
    .prepare(
      'SELECT id, dataset_id, payload_json FROM drawings ORDER BY dataset_id ASC, sort_order ASC, created_at ASC'
    )
    .all() as Array<{ id: string; dataset_id: string; payload_json: string }>;
  const out: Record<string, DrawingObject[]> = {};
  for (const r of rows) {
    const parsed = parseJsonColumn<DrawingObject>(
      r.payload_json,
      `drawings(${r.dataset_id}:${r.id})`
    );
    if (!out[r.dataset_id]) out[r.dataset_id] = [];
    out[r.dataset_id].push(parsed);
  }
  return out;
}

export function saveDrawings(datasetId: string, drawings: DrawingObject[]): void {
  runInTransaction((db) => {
    db.prepare('DELETE FROM drawings WHERE dataset_id = ?').run(datasetId);
    const insertStmt = db.prepare(
      `INSERT INTO drawings (id, dataset_id, sort_order, type, payload_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    drawings.forEach((drw, idx) => {
      if (!drw || !drw.id) return;
      insertStmt.run(
        drw.id,
        datasetId,
        idx,
        drw.type ?? 'trendline',
        JSON.stringify(drw),
        drw.createdAt ?? Date.now(),
        drw.updatedAt ?? Date.now()
      );
    });
  });
}

export function listStrategyPresets(strategyId?: string): StrategyPreset[] {
  const db = getDb();
  const rows = (
    strategyId
      ? db
          .prepare(
            'SELECT id, strategy_id, name, params_json, account_json, created_at, updated_at FROM strategy_presets WHERE strategy_id = ? ORDER BY updated_at DESC, created_at DESC'
          )
          .all(strategyId)
      : db
          .prepare(
            'SELECT id, strategy_id, name, params_json, account_json, created_at, updated_at FROM strategy_presets ORDER BY updated_at DESC, created_at DESC'
          )
          .all()
  ) as Array<{
    id: string;
    strategy_id: string;
    name: string;
    params_json: string;
    account_json: string;
    created_at: number;
    updated_at: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    strategyId: r.strategy_id,
    name: r.name,
    params: parseJsonColumn<Record<string, unknown>>(r.params_json, `strategy_presets(${r.id}).params`),
    account: parseJsonColumn<BacktestAccountConfig>(
      r.account_json,
      `strategy_presets(${r.id}).account`
    ),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  }));
}

export function upsertStrategyPreset(preset: StrategyPreset): void {
  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO strategy_presets (id, strategy_id, name, params_json, account_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         strategy_id = excluded.strategy_id,
         name = excluded.name,
         params_json = excluded.params_json,
         account_json = excluded.account_json,
         created_at = excluded.created_at,
         updated_at = excluded.updated_at`
    ).run(
      preset.id,
      preset.strategyId,
      preset.name,
      JSON.stringify(preset.params ?? {}),
      JSON.stringify(preset.account ?? {}),
      preset.createdAt ?? Date.now(),
      preset.updatedAt ?? Date.now()
    );
  });
}

export function deleteStrategyPreset(id: string): void {
  runInTransaction((db) => {
    db.prepare('DELETE FROM strategy_presets WHERE id = ?').run(id);
  });
}

export function listPinnedStrategyRuns(strategyId?: string): PinnedStrategyRun[] {
  const db = getDb();
  const rows = (
    strategyId
      ? db
          .prepare(
            'SELECT id, payload_json FROM pinned_runs WHERE strategy_id = ? ORDER BY created_at DESC'
          )
          .all(strategyId)
      : db.prepare('SELECT id, payload_json FROM pinned_runs ORDER BY created_at DESC').all()
  ) as Array<{ id: string; payload_json: string }>;

  return rows.map((r) => parseJsonColumn<PinnedStrategyRun>(r.payload_json, `pinned_runs(${r.id})`));
}

export function upsertPinnedStrategyRun(run: PinnedStrategyRun): void {
  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO pinned_runs (id, strategy_id, dataset_id, label, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         strategy_id = excluded.strategy_id,
         dataset_id = excluded.dataset_id,
         label = excluded.label,
         payload_json = excluded.payload_json,
         created_at = excluded.created_at`
    ).run(
      run.id,
      run.strategyId,
      run.datasetId,
      run.label ?? run.id,
      JSON.stringify(run),
      run.createdAt ?? Date.now()
    );

    db.prepare(
      `DELETE FROM pinned_runs
       WHERE id NOT IN (
         SELECT id FROM pinned_runs ORDER BY created_at DESC LIMIT ?
       )`
    ).run(MAX_PINNED_RUNS);
  });
}

export function deletePinnedStrategyRun(id: string): void {
  runInTransaction((db) => {
    db.prepare('DELETE FROM pinned_runs WHERE id = ?').run(id);
  });
}

const MAX_OPTIMIZATION_RUNS = 80;

export function listOptimizationRuns(strategyId?: string, limit = 40): GeneralOptimizationRun[] {
  const db = getDb();
  const safeLimit = Math.max(1, Math.min(200, limit));
  const rows = (
    strategyId
      ? db
          .prepare('SELECT id, payload_json FROM optimization_runs WHERE strategy_id = ? ORDER BY created_at DESC LIMIT ?')
          .all(strategyId, safeLimit)
      : db
          .prepare('SELECT id, payload_json FROM optimization_runs ORDER BY created_at DESC LIMIT ?')
          .all(safeLimit)
  ) as Array<{ id: string; payload_json: string }>;
  return rows.map((r) => parseJsonColumn<GeneralOptimizationRun>(r.payload_json, `optimization_runs(${r.id})`));
}

export function saveOptimizationRun(run: GeneralOptimizationRun): void {
  runInTransaction((db) => {
    const summaryJson = JSON.stringify({
      strategyName: run.strategyName,
      symbol: run.symbol,
      evaluationsCount: run.evaluationsCount,
      bestScore: run.bestCandidate?.discoveryScore ?? null,
    });
    db.prepare(
      `INSERT INTO optimization_runs (
        id, strategy_id, dataset_id, timeframe, objective, summary_json, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        summary_json = excluded.summary_json,
        payload_json = excluded.payload_json,
        created_at = excluded.created_at`
    ).run(
      run.id,
      run.strategyId,
      run.datasetId,
      run.timeframe,
      run.objective,
      summaryJson,
      JSON.stringify(run),
      run.createdAt ?? Date.now()
    );

    db.prepare(
      `DELETE FROM optimization_runs
       WHERE id NOT IN (
         SELECT id FROM optimization_runs ORDER BY created_at DESC LIMIT ?
       )`
    ).run(MAX_OPTIMIZATION_RUNS);
  });
}

export function deleteOptimizationRun(id: string): void {
  runInTransaction((db) => {
    db.prepare('DELETE FROM optimization_runs WHERE id = ?').run(id);
  });
}

export function listStrategyActiveConfigs(): Record<string, StrategyActiveConfig> {
  const db = getDb();
  const rows = db
    .prepare(
      'SELECT strategy_id, params_json, account_json, selected_preset_id, optimizer_json, updated_at FROM strategy_configs'
    )
    .all() as Array<{
    strategy_id: string;
    params_json: string;
    account_json: string;
    selected_preset_id: string | null;
    optimizer_json: string | null;
    updated_at: number;
  }>;

  const out: Record<string, StrategyActiveConfig> = {};
  for (const r of rows) {
    out[r.strategy_id] = {
      strategyId: r.strategy_id,
      params: parseJsonColumn<Record<string, unknown>>(
        r.params_json,
        `strategy_configs(${r.strategy_id}).params`
      ),
      account: parseJsonColumn<BacktestAccountConfig>(
        r.account_json,
        `strategy_configs(${r.strategy_id}).account`
      ),
      selectedPresetId: r.selected_preset_id ?? null,
      optimizerConfig: r.optimizer_json
        ? parseJsonColumn<PersistedOptimizerConfig>(
            r.optimizer_json,
            `strategy_configs(${r.strategy_id}).optimizer`
          )
        : null,
      updatedAt: Number(r.updated_at),
    };
  }
  return out;
}

export function getStrategyActiveConfig(strategyId: string): StrategyActiveConfig | undefined {
  const db = getDb();
  const r = db
    .prepare(
      'SELECT strategy_id, params_json, account_json, selected_preset_id, optimizer_json, updated_at FROM strategy_configs WHERE strategy_id = ?'
    )
    .get(strategyId) as
    | {
        strategy_id: string;
        params_json: string;
        account_json: string;
        selected_preset_id: string | null;
        optimizer_json: string | null;
        updated_at: number;
      }
    | undefined;
  if (!r) return undefined;
  return {
    strategyId: r.strategy_id,
    params: parseJsonColumn<Record<string, unknown>>(
      r.params_json,
      `strategy_configs(${r.strategy_id}).params`
    ),
    account: parseJsonColumn<BacktestAccountConfig>(
      r.account_json,
      `strategy_configs(${r.strategy_id}).account`
    ),
    selectedPresetId: r.selected_preset_id ?? null,
    optimizerConfig: r.optimizer_json
      ? parseJsonColumn<PersistedOptimizerConfig>(
          r.optimizer_json,
          `strategy_configs(${r.strategy_id}).optimizer`
        )
      : null,
    updatedAt: Number(r.updated_at),
  };
}

export function upsertStrategyActiveConfig(config: StrategyActiveConfig): StrategyActiveConfig {
  const next: StrategyActiveConfig = {
    strategyId: config.strategyId,
    params: config.params ?? {},
    account: config.account,
    selectedPresetId: config.selectedPresetId ?? null,
    optimizerConfig: config.optimizerConfig ?? null,
    updatedAt: config.updatedAt || Date.now(),
  };

  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO strategy_configs (
        strategy_id, params_json, account_json, selected_preset_id, optimizer_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(strategy_id) DO UPDATE SET
        params_json = excluded.params_json,
        account_json = excluded.account_json,
        selected_preset_id = excluded.selected_preset_id,
        optimizer_json = excluded.optimizer_json,
        updated_at = excluded.updated_at`
    ).run(
      next.strategyId,
      JSON.stringify(next.params),
      JSON.stringify(next.account),
      next.selectedPresetId ?? null,
      next.optimizerConfig ? JSON.stringify(next.optimizerConfig) : null,
      next.updatedAt
    );
  });

  return next;
}

const WORKSPACE_STATE_KEYS = [
  'activeSection',
  'selectedDatasetId',
  'selectedStrategyId',
  'strategyWorkspace',
  'chartWorkspace',
  'dataManager',
  'adaptiveWorkspace',
  'trendForensicsWorkspace',
] as const;

export function getWorkspaceState(): WorkspacePersistedState {
  const db = getDb();
  const rows = db
    .prepare('SELECT key, value_json FROM workspace_state')
    .all() as Array<{ key: string; value_json: string }>;

  const state: WorkspacePersistedState = {};
  for (const r of rows) {
    if (!WORKSPACE_STATE_KEYS.includes(r.key as (typeof WORKSPACE_STATE_KEYS)[number])) {
      continue;
    }
    const parsed = parseJsonColumn<unknown>(r.value_json, `workspace_state(${r.key})`);
    (state as Record<string, unknown>)[r.key] = parsed;
  }
  return state;
}

export function patchWorkspaceState(patch: WorkspacePersistedState): WorkspacePersistedState {
  const now = Date.now();
  runInTransaction((db) => {
    const upsertStmt = db.prepare(
      `INSERT INTO workspace_state (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value_json = excluded.value_json,
         updated_at = excluded.updated_at`
    );

    const existingRows = db
      .prepare('SELECT key, value_json FROM workspace_state')
      .all() as Array<{ key: string; value_json: string }>;
    const currentMap = new Map<string, unknown>();
    for (const r of existingRows) {
      currentMap.set(r.key, parseJsonColumn<unknown>(r.value_json, `workspace_state(${r.key})`));
    }

    const entries = Object.entries(patch) as Array<[keyof WorkspacePersistedState, unknown]>;
    for (const [key, val] of entries) {
      if (val === undefined) continue;
      if (!WORKSPACE_STATE_KEYS.includes(key)) continue;

      let valueToStore = val;
      if (
        (key === 'strategyWorkspace' ||
          key === 'chartWorkspace' ||
          key === 'dataManager' ||
          key === 'adaptiveWorkspace' ||
          key === 'trendForensicsWorkspace') &&
        val &&
        typeof val === 'object'
      ) {
        const existingObj = currentMap.get(key);
        if (existingObj && typeof existingObj === 'object') {
          valueToStore = { ...(existingObj as Record<string, unknown>), ...(val as Record<string, unknown>) };
        }
      }

      upsertStmt.run(key, JSON.stringify(valueToStore), now);
    }
  });

  return getWorkspaceState();
}

export function restoreSnapshotData(payload: {
  datasets?: DatasetMetadata[];
  drawingsByDataset?: Record<string, DrawingObject[]>;
  presets?: StrategyPreset[];
  pinnedRuns?: PinnedStrategyRun[];
  strategyConfigs?: StrategyActiveConfig[];
  workspaceState?: WorkspacePersistedState;
}): {
  restoredDatasets: number;
  restoredDrawings: number;
  restoredPresets: number;
  restoredRuns: number;
  restoredConfigs: number;
} {
  let restoredDatasets = 0;
  let restoredDrawings = 0;
  let restoredPresets = 0;
  let restoredRuns = 0;
  let restoredConfigs = 0;

  runInTransaction((db) => {
    if (Array.isArray(payload.datasets)) {
      const dsStmt = db.prepare(
        `INSERT INTO datasets (
          id, exchange, market_type, symbol, base_timeframe,
          requested_start_time, requested_end_time, first_candle_time, last_candle_time,
          candle_count, created_at, updated_at, version, status, last_error,
          quality_json, gaps_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          exchange = excluded.exchange,
          market_type = excluded.market_type,
          symbol = excluded.symbol,
          base_timeframe = excluded.base_timeframe,
          requested_start_time = excluded.requested_start_time,
          requested_end_time = excluded.requested_end_time,
          first_candle_time = excluded.first_candle_time,
          last_candle_time = excluded.last_candle_time,
          candle_count = excluded.candle_count,
          updated_at = excluded.updated_at,
          version = excluded.version,
          status = excluded.status,
          last_error = excluded.last_error,
          quality_json = excluded.quality_json,
          gaps_json = excluded.gaps_json`
      );
      for (const raw of payload.datasets) {
        if (!raw || !raw.id) continue;
        const d = normalizeDatasetRecord(raw);
        dsStmt.run(
          d.id,
          d.exchange,
          d.marketType ?? 'spot',
          d.symbol,
          d.baseTimeframe,
          d.requestedStartTime,
          d.requestedEndTime,
          d.firstCandleTime ?? null,
          d.lastCandleTime ?? null,
          d.candleCount ?? 0,
          d.createdAt ?? Date.now(),
          d.updatedAt ?? Date.now(),
          d.version ?? 1,
          d.status ?? 'complete',
          d.lastError ?? null,
          JSON.stringify(d.quality ?? {}),
          JSON.stringify(d.gaps ?? [])
        );
        restoredDatasets++;
      }
      if (restoredDatasets > 0) {
        const now = Date.now();
        db.prepare(
          `INSERT INTO app_meta (key, value, updated_at) VALUES ('simulator_seeded', '1', ?)
           ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at`
        ).run(now);
      }
    }

    if (payload.drawingsByDataset && typeof payload.drawingsByDataset === 'object') {
      const delStmt = db.prepare('DELETE FROM drawings WHERE dataset_id = ?');
      const insStmt = db.prepare(
        `INSERT INTO drawings (id, dataset_id, sort_order, type, payload_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      for (const [dsId, list] of Object.entries(payload.drawingsByDataset)) {
        if (!Array.isArray(list)) continue;
        delStmt.run(dsId);
        list.forEach((drw, idx) => {
          if (!drw || !drw.id) return;
          insStmt.run(
            drw.id,
            dsId,
            idx,
            drw.type ?? 'trendline',
            JSON.stringify(drw),
            drw.createdAt ?? Date.now(),
            drw.updatedAt ?? Date.now()
          );
          restoredDrawings++;
        });
      }
    }

    if (Array.isArray(payload.presets)) {
      const presetStmt = db.prepare(
        `INSERT INTO strategy_presets (id, strategy_id, name, params_json, account_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           strategy_id = excluded.strategy_id,
           name = excluded.name,
           params_json = excluded.params_json,
           account_json = excluded.account_json,
           updated_at = excluded.updated_at`
      );
      for (const p of payload.presets) {
        if (!p || !p.id || !p.strategyId) continue;
        presetStmt.run(
          p.id,
          p.strategyId,
          p.name,
          JSON.stringify(p.params ?? {}),
          JSON.stringify(p.account ?? {}),
          p.createdAt ?? Date.now(),
          p.updatedAt ?? Date.now()
        );
        restoredPresets++;
      }
    }

    if (Array.isArray(payload.pinnedRuns)) {
      const runStmt = db.prepare(
        `INSERT INTO pinned_runs (id, strategy_id, dataset_id, label, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           strategy_id = excluded.strategy_id,
           dataset_id = excluded.dataset_id,
           label = excluded.label,
           payload_json = excluded.payload_json,
           created_at = excluded.created_at`
      );
      for (const r of payload.pinnedRuns) {
        if (!r || !r.id || !r.strategyId) continue;
        runStmt.run(
          r.id,
          r.strategyId,
          r.datasetId,
          r.label ?? r.id,
          JSON.stringify(r),
          r.createdAt ?? Date.now()
        );
        restoredRuns++;
      }
    }

    if (Array.isArray(payload.strategyConfigs)) {
      const cfgStmt = db.prepare(
        `INSERT INTO strategy_configs (
          strategy_id, params_json, account_json, selected_preset_id, optimizer_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(strategy_id) DO UPDATE SET
          params_json = excluded.params_json,
          account_json = excluded.account_json,
          selected_preset_id = excluded.selected_preset_id,
          optimizer_json = excluded.optimizer_json,
          updated_at = excluded.updated_at`
      );
      for (const c of payload.strategyConfigs) {
        if (!c || !c.strategyId) continue;
        cfgStmt.run(
          c.strategyId,
          JSON.stringify(c.params ?? {}),
          JSON.stringify(c.account ?? {}),
          c.selectedPresetId ?? null,
          c.optimizerConfig ? JSON.stringify(c.optimizerConfig) : null,
          c.updatedAt ?? Date.now()
        );
        restoredConfigs++;
      }
    }
  });

  if (payload.workspaceState) {
    patchWorkspaceState(payload.workspaceState);
  }

  return {
    restoredDatasets,
    restoredDrawings,
    restoredPresets,
    restoredRuns,
    restoredConfigs,
  };
}

export interface DatasetTransferPackage {
  format: 'chart-view-dataset-v1';
  exportedAt: number;
  dataset: DatasetMetadata;
  candles: Candle[];
  drawings: DrawingObject[];
}

export interface FullBackupPackage {
  format: 'chart-view-backup-v1';
  schemaVersion: number;
  exportedAt: number;
  dbEpoch: string;
  datasets: DatasetMetadata[];
  candlesByDataset: Record<string, Candle[]>;
  drawingsByDataset: Record<string, DrawingObject[]>;
  presets: StrategyPreset[];
  pinnedRuns: PinnedStrategyRun[];
  strategyConfigs: StrategyActiveConfig[];
  workspaceState: WorkspacePersistedState;
  researchSplits?: ResearchSplit[];
  holdoutAccessLogs?: HoldoutAccessLog[];
  researchHypotheses?: ResearchHypothesis[];
  researchRuns?: ResearchRunRecord[];
  discoverySessions?: DiscoverySession[];
  strategyCandidates?: StrategyCandidate[];
  discoveryEvents?: DiscoveryEvent[];
  promotedStrategies?: PromotedStrategy[];
  optimizationRuns?: GeneralOptimizationRun[];
  adaptiveRuns?: AdaptiveRunResult[];
  adaptiveOptimizations?: AdaptiveOptimizationResult[];
  trendForensics?: TrendForensicsBackupSlice;
}

export interface LocalBackupFileEntry {
  fileName: string;
  sizeBytes: number;
  updatedAt: number;
}

function normalizeStrategyParamsCompat(
  strategyId: string,
  rawParams: Record<string, unknown> | undefined
): Record<string, unknown> {
  if (strategyId === 'trend_staged_v1') {
    return mergeTrendStagedParams(rawParams);
  }
  if (strategyId === 'fake_breakout_v1') {
    return mergeFakeBreakoutParams(rawParams);
  }
  return { ...(rawParams ?? {}) };
}

function rebuildDatasetMetadataFromCandles(
  base: DatasetMetadata,
  candles: Candle[],
  invalidDroppedIncrement = 0,
  duplicatesRemovedIncrement = 0
): DatasetMetadata {
  const firstOpen = candles[0]?.openTime ?? base.firstCandleTime ?? base.requestedStartTime;
  const lastOpen = candles[candles.length - 1]?.openTime ?? base.lastCandleTime ?? base.requestedEndTime;
  const reqStart = Math.min(base.requestedStartTime ?? firstOpen, firstOpen);
  const reqEnd = Math.max(base.requestedEndTime ?? lastOpen, lastOpen);
  const gaps = detectDataGaps(candles, base.baseTimeframe, reqStart, reqEnd);
  const quality = computeQualitySummary(
    candles,
    base.baseTimeframe,
    gaps,
    (base.quality?.invalidCandlesDropped ?? 0) + invalidDroppedIncrement,
    (base.quality?.duplicateCandlesRemoved ?? 0) + duplicatesRemovedIncrement,
    base.exchange
  );
  return {
    ...normalizeDatasetRecord(base),
    requestedStartTime: reqStart,
    requestedEndTime: reqEnd,
    firstCandleTime: candles.length > 0 ? candles[0].openTime : null,
    lastCandleTime: candles.length > 0 ? candles[candles.length - 1].openTime : null,
    candleCount: candles.length,
    updatedAt: Date.now(),
    version: (base.version ?? 1) + 1,
    status: candles.length === 0 ? 'error' : gaps.length > 0 ? 'partial' : 'complete',
    quality,
    gaps,
  };
}

export function exportDatasetPackage(datasetId: string): DatasetTransferPackage {
  const dataset = getDataset(datasetId);
  if (!dataset) {
    throw new StorageError(`مجموعه داده ${datasetId} یافت نشد`, 'NOT_FOUND');
  }
  return {
    format: 'chart-view-dataset-v1',
    exportedAt: Date.now(),
    dataset,
    candles: loadCandles(datasetId),
    drawings: getDrawings(datasetId),
  };
}

export function importDatasetPackage(
  rawPkg: unknown,
  mode: 'merge' | 'overwrite' | 'skip' = 'merge'
): {
  dataset: DatasetMetadata;
  importedCandles: number;
  totalCandles: number;
  importedDrawings: number;
  warnings: string[];
  action: 'created' | 'merged' | 'overwritten' | 'skipped';
} {
  if (!rawPkg || typeof rawPkg !== 'object' || Array.isArray(rawPkg)) {
    throw new StorageError('ساختار فایل بسته داده نامعتبر است', 'INVALID_PACKAGE');
  }
  const pkg = rawPkg as Partial<DatasetTransferPackage>;
  if (pkg.format !== 'chart-view-dataset-v1' || !pkg.dataset || !pkg.dataset.id) {
    throw new StorageError(
      'فرمت بسته داده پشتیبانی نمی‌شود (فایل باید دارای شناسه معتبر chart-view-dataset-v1 باشد)',
      'INVALID_PACKAGE'
    );
  }
  if (!Array.isArray(pkg.candles)) {
    throw new StorageError('آرایه کندل‌ها در فایل بسته داده نامعتبر است', 'INVALID_PACKAGE');
  }

  const incomingDs = normalizeDatasetRecord(pkg.dataset);
  const existing = getDataset(incomingDs.id);
  const warnings: string[] = [];

  if (existing && mode === 'skip') {
    return {
      dataset: existing,
      importedCandles: 0,
      totalCandles: existing.candleCount,
      importedDrawings: getDrawings(existing.id).length,
      warnings: ['مجموعه داده قبلاً وجود داشت و بر اساس انتخاب کاربر بدون تغییر باقی ماند.'],
      action: 'skipped',
    };
  }

  if (existing && existing.baseTimeframe !== incomingDs.baseTimeframe && mode === 'merge') {
    throw new StorageError(
      `تایم‌فریم پایه فایل (${incomingDs.baseTimeframe}) با مجموعه داده موجود (${existing.baseTimeframe}) یکسان نیست؛ برای جایگزینی کامل حالت overwrite را انتخاب کنید.`,
      'INVALID_PACKAGE'
    );
  }

  const incomingValidated = normalizeAndValidateCandles(pkg.candles, incomingDs.baseTimeframe);
  if (incomingValidated.invalidDropped > 0) {
    warnings.push(`${incomingValidated.invalidDropped} کندل نامعتبر حین اعتبارسنجی کنار گذاشته شد.`);
  }

  const baseCandles = existing && mode === 'merge' ? loadCandles(existing.id) : [];
  const combinedValidated = normalizeAndValidateCandles(
    [...baseCandles, ...incomingValidated.candles],
    incomingDs.baseTimeframe
  );

  const finalDataset = rebuildDatasetMetadataFromCandles(
    existing && mode === 'merge' ? existing : incomingDs,
    combinedValidated.candles,
    incomingValidated.invalidDropped,
    combinedValidated.duplicatesRemoved
  );

  upsertDataset(finalDataset);
  saveCandles(finalDataset.id, combinedValidated.candles);
  setAppMeta('simulator_seeded', '1');

  let finalDrawings: DrawingObject[] = [];
  if (Array.isArray(pkg.drawings)) {
    const validIncomingDrawings = pkg.drawings.filter((d) => d && typeof d.id === 'string');
    if (existing && mode === 'merge') {
      const existingDrawings = getDrawings(existing.id);
      const map = new Map<string, DrawingObject>();
      for (const d of existingDrawings) map.set(d.id, d);
      for (const d of validIncomingDrawings) map.set(d.id, d);
      finalDrawings = Array.from(map.values());
    } else {
      finalDrawings = validIncomingDrawings;
    }
    saveDrawings(finalDataset.id, finalDrawings);
  } else if (existing && mode === 'merge') {
    finalDrawings = getDrawings(existing.id);
  }

  return {
    dataset: finalDataset,
    importedCandles: incomingValidated.candles.length,
    totalCandles: combinedValidated.candles.length,
    importedDrawings: finalDrawings.length,
    warnings,
    action: !existing ? 'created' : mode === 'overwrite' ? 'overwritten' : 'merged',
  };
}

export function exportFullBackup(): FullBackupPackage {
  const datasets = listDatasets();
  const candlesByDataset: Record<string, Candle[]> = {};
  for (const ds of datasets) {
    candlesByDataset[ds.id] = loadCandles(ds.id);
  }
  const configsMap = listStrategyActiveConfigs();
  const db = getDb();

  const splitRows = db.prepare('SELECT * FROM research_splits ORDER BY created_at DESC').all() as Array<{
    id: string;
    dataset_id: string;
    timeframe: string;
    purge_bars: number;
    discovery_start_ms: number;
    discovery_end_ms: number;
    validation_start_ms: number;
    validation_end_ms: number;
    holdout_start_ms: number;
    holdout_end_ms: number;
    discovery_bars: number;
    validation_bars: number;
    holdout_bars: number;
    holdout_consumed: number;
    consumed_at: number | null;
    created_at: number;
  }>;

  const researchSplits: ResearchSplit[] = splitRows.map((row) => ({
    id: row.id,
    datasetId: row.dataset_id,
    timeframe: row.timeframe as ResearchSplit['timeframe'],
    purgeBars: Number(row.purge_bars),
    discoveryStartMs: Number(row.discovery_start_ms),
    discoveryEndMs: Number(row.discovery_end_ms),
    validationStartMs: Number(row.validation_start_ms),
    validationEndMs: Number(row.validation_end_ms),
    holdoutStartMs: Number(row.holdout_start_ms),
    holdoutEndMs: Number(row.holdout_end_ms),
    discoveryBars: Number(row.discovery_bars),
    validationBars: Number(row.validation_bars),
    holdoutBars: Number(row.holdout_bars),
    holdoutConsumed: Boolean(row.holdout_consumed),
    consumedAt: row.consumed_at === null ? null : Number(row.consumed_at),
    createdAt: Number(row.created_at),
  }));

  const holdoutRows = db.prepare('SELECT * FROM holdout_access_logs ORDER BY accessed_at DESC').all() as Array<{
    id: string;
    split_id: string;
    dataset_id: string;
    timeframe: string;
    hypothesis_id: string | null;
    run_id: string | null;
    candidate_summary: string;
    accessed_at: number;
  }>;

  const holdoutAccessLogs: HoldoutAccessLog[] = holdoutRows.map((r) => ({
    id: r.id,
    splitId: r.split_id,
    datasetId: r.dataset_id,
    timeframe: r.timeframe as HoldoutAccessLog['timeframe'],
    hypothesisId: r.hypothesis_id,
    runId: r.run_id,
    candidateSummary: r.candidate_summary,
    accessedAt: Number(r.accessed_at),
  }));

  const hypRows = db
    .prepare('SELECT * FROM research_hypotheses ORDER BY updated_at DESC, created_at DESC')
    .all() as Array<{
    id: string;
    family_id: string;
    parent_hypothesis_id: string | null;
    title: string;
    direction_expectation: string;
    horizon_bars_json: string;
    invalidation_rule: string;
    cost_assumption_json: string;
    notes: string;
    status: string;
    created_at: number;
    updated_at: number;
  }>;

  const researchHypotheses: ResearchHypothesis[] = hypRows.map((r) => ({
    id: r.id,
    familyId: r.family_id as ResearchHypothesis['familyId'],
    parentHypothesisId: r.parent_hypothesis_id,
    title: r.title,
    directionExpectation: r.direction_expectation as ResearchHypothesis['directionExpectation'],
    horizonBars: parseJsonColumn<number[]>(r.horizon_bars_json, `research_hypotheses(${r.id}).horizon_bars`),
    invalidationRule: r.invalidation_rule,
    costAssumption: parseJsonColumn<ResearchHypothesis['costAssumption']>(
      r.cost_assumption_json,
      `research_hypotheses(${r.id}).cost_assumption`
    ),
    notes: r.notes,
    status: r.status as ResearchHypothesis['status'],
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  }));

  const runRows = db.prepare('SELECT * FROM research_runs ORDER BY created_at DESC').all() as Array<{
    id: string;
    hypothesis_id: string | null;
    family_id: string;
    dataset_id: string;
    split_id: string | null;
    split_segment: string;
    timeframe: string;
    data_tier: string;
    decision_label: string;
    failure_reasons_json: string;
    summary_json: string;
    payload_json: string;
    created_at: number;
  }>;

  const researchRuns: ResearchRunRecord[] = runRows.map((r) => {
    const summary = parseJsonColumn<ResearchRunRecord['summary']>(
      r.summary_json,
      `research_runs(${r.id}).summary`
    );
    return {
      id: r.id,
      hypothesisId: r.hypothesis_id,
      familyId: r.family_id as ResearchRunRecord['familyId'],
      datasetId: r.dataset_id,
      splitId: r.split_id,
      splitSegment: r.split_segment as ResearchRunRecord['splitSegment'],
      timeframe: r.timeframe as ResearchRunRecord['timeframe'],
      dataTier: r.data_tier as ResearchRunRecord['dataTier'],
      decisionLabel: r.decision_label as ResearchRunRecord['decisionLabel'],
      failureReasons: parseJsonColumn<ResearchRunRecord['failureReasons']>(
        r.failure_reasons_json,
        `research_runs(${r.id}).failure_reasons`
      ),
      summary,
      config: summary.runConfig,
      payload: parseJsonColumn<ResearchRunRecord['payload']>(r.payload_json, `research_runs(${r.id}).payload`),
      createdAt: Number(r.created_at),
    };
  });

  const discSessionRows = db.prepare('SELECT * FROM discovery_sessions ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
  const discoverySessions: DiscoverySession[] = discSessionRows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    status: String(r.status) as DiscoverySession['status'],
    mode: String(r.mode) as DiscoverySession['mode'],
    datasetId: String(r.dataset_id),
    crossDatasetIds: parseJsonColumn<string[]>(String(r.cross_dataset_ids_json), `discovery_sessions(${r.id}).cross_dataset_ids`),
    timeframe: String(r.timeframe) as DiscoverySession['timeframe'],
    config: parseJsonColumn<DiscoverySession['config']>(String(r.config_json), `discovery_sessions(${r.id}).config`),
    progress: parseJsonColumn<DiscoverySession['progress']>(String(r.progress_json), `discovery_sessions(${r.id}).progress`),
    lastError: r.last_error === null || r.last_error === undefined ? null : String(r.last_error),
    startedAt: r.started_at === null || r.started_at === undefined ? null : Number(r.started_at),
    updatedAt: Number(r.updated_at),
    finishedAt: r.finished_at === null || r.finished_at === undefined ? null : Number(r.finished_at),
    createdAt: Number(r.created_at),
  }));

  const candRows = db.prepare('SELECT * FROM strategy_candidates ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
  const strategyCandidates: StrategyCandidate[] = candRows.map((r) => ({
    id: String(r.id),
    sessionId: r.session_id ? String(r.session_id) : null,
    parentId: r.parent_id ? String(r.parent_id) : null,
    secondaryParentId: r.secondary_parent_id ? String(r.secondary_parent_id) : null,
    rootArchetype: String(r.root_archetype) as StrategyCandidate['rootArchetype'],
    generation: Number(r.generation),
    name: String(r.name),
    hypothesis: String(r.hypothesis),
    rationale: String(r.rationale),
    diffSummary: String(r.diff_summary),
    origin: String(r.origin) as StrategyCandidate['origin'],
    spec: parseJsonColumn<StrategyCandidate['spec']>(String(r.spec_json), `strategy_candidates(${r.id}).spec`),
    datasetId: String(r.dataset_id),
    timeframe: String(r.timeframe) as StrategyCandidate['timeframe'],
    dataTier: String(r.data_tier) as StrategyCandidate['dataTier'],
    status: String(r.status) as StrategyCandidate['status'],
    statusReasons: parseJsonColumn<string[]>(String(r.status_reasons_json), `strategy_candidates(${r.id}).status_reasons`),
    discoveryMetrics: r.discovery_metrics_json ? parseJsonColumn<StrategyCandidate['discoveryMetrics']>(String(r.discovery_metrics_json), `strategy_candidates(${r.id}).discovery_metrics`) : null,
    validationMetrics: r.validation_metrics_json ? parseJsonColumn<StrategyCandidate['validationMetrics']>(String(r.validation_metrics_json), `strategy_candidates(${r.id}).validation_metrics`) : null,
    holdoutMetrics: r.holdout_metrics_json ? parseJsonColumn<StrategyCandidate['holdoutMetrics']>(String(r.holdout_metrics_json), `strategy_candidates(${r.id}).holdout_metrics`) : null,
    crossDatasetResults: parseJsonColumn<StrategyCandidate['crossDatasetResults']>(String(r.cross_dataset_json), `strategy_candidates(${r.id}).cross_dataset`),
    diagnosis: r.diagnosis_json ? parseJsonColumn<StrategyCandidate['diagnosis']>(String(r.diagnosis_json), `strategy_candidates(${r.id}).diagnosis`) : null,
    score: Number(r.score),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  }));

  const eventRows = db.prepare('SELECT * FROM discovery_events ORDER BY created_at DESC LIMIT 2000').all() as Array<Record<string, unknown>>;
  const discoveryEvents: DiscoveryEvent[] = eventRows.map((r) => ({
    id: String(r.id),
    sessionId: String(r.session_id),
    level: String(r.level) as DiscoveryEvent['level'],
    phase: String(r.phase) as DiscoveryEvent['phase'],
    message: String(r.message),
    candidateId: r.candidate_id ? String(r.candidate_id) : null,
    createdAt: Number(r.created_at),
  }));

  const promoRows = db.prepare('SELECT * FROM promoted_strategies ORDER BY promoted_at DESC').all() as Array<Record<string, unknown>>;
  const promotedStrategies: PromotedStrategy[] = promoRows.map((r) => ({
    id: String(r.id),
    candidateId: String(r.candidate_id),
    name: String(r.name),
    description: String(r.description),
    archetype: String(r.archetype) as PromotedStrategy['archetype'],
    spec: parseJsonColumn<PromotedStrategy['spec']>(String(r.spec_json), `promoted_strategies(${r.id}).spec`),
    sourceDatasetId: String(r.source_dataset_id),
    sourceTimeframe: String(r.source_timeframe) as PromotedStrategy['sourceTimeframe'],
    sourceDataTier: String(r.source_data_tier) as PromotedStrategy['sourceDataTier'],
    validationSnapshot: r.validation_snapshot_json ? parseJsonColumn<PromotedStrategy['validationSnapshot']>(String(r.validation_snapshot_json), `promoted_strategies(${r.id}).validation_snapshot`) : null,
    promotedAt: Number(r.promoted_at),
    status: String(r.status) as PromotedStrategy['status'],
  }));

  return {
    format: 'chart-view-backup-v1',
    schemaVersion: 5,
    exportedAt: Date.now(),
    dbEpoch: getDbEpoch(),
    datasets,
    candlesByDataset,
    drawingsByDataset: listAllDrawingsByDataset(),
    presets: listStrategyPresets(),
    pinnedRuns: listPinnedStrategyRuns(),
    strategyConfigs: Object.values(configsMap),
    workspaceState: getWorkspaceState(),
    researchSplits,
    holdoutAccessLogs,
    researchHypotheses,
    researchRuns,
    discoverySessions,
    strategyCandidates,
    discoveryEvents,
    promotedStrategies,
    optimizationRuns: listOptimizationRuns(undefined, 150),
    adaptiveRuns: listAdaptiveRuns(100),
    adaptiveOptimizations: listAdaptiveOptimizations(100),
    trendForensics: exportTrendForensicsBackupSlice(),
  };
}

export function saveLocalBackupFile(prefix = 'manual_backup'): LocalBackupFileEntry {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '_') || 'backup';
  const backup = exportFullBackup();
  const stamp = new Date(backup.exportedAt).toISOString().replace(/[:.]/g, '-');
  const fileName = `${safePrefix}_${stamp}.cvbackup.json`;
  const targetPath = resolveSafeBackupPath(fileName);
  fs.writeFileSync(targetPath, JSON.stringify(backup, null, 2), 'utf-8');
  const st = fs.statSync(targetPath);
  return {
    fileName,
    sizeBytes: st.size,
    updatedAt: st.mtimeMs,
  };
}

export function listLocalBackupFiles(): LocalBackupFileEntry[] {
  const dir = getBackupsDir();
  ensureDir(dir);
  const files: LocalBackupFileEntry[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.toLowerCase().endsWith('.json')) continue;
    try {
      const safePath = resolveSafeBackupPath(name);
      const st = fs.statSync(safePath);
      if (st.isFile()) {
        files.push({
          fileName: name,
          sizeBytes: st.size,
          updatedAt: st.mtimeMs,
        });
      }
    } catch {
      // Ignore unsafe filenames
    }
  }
  return files.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function readLocalBackupFile(fileName: string): FullBackupPackage {
  const targetPath = resolveSafeBackupPath(fileName);
  if (!fs.existsSync(targetPath)) {
    throw new StorageError(`فایل پشتیبان ${fileName} یافت نشد`, 'NOT_FOUND');
  }
  const raw = fs.readFileSync(targetPath, 'utf-8');
  try {
    return JSON.parse(raw) as FullBackupPackage;
  } catch (err) {
    throw new StorageError('ساختار JSON فایل پشتیبان آسیب دیده یا نامعتبر است', 'INVALID_PACKAGE', err);
  }
}

export function importFullBackup(
  rawBackup: unknown,
  mode: 'merge' | 'replace' = 'merge'
): {
  mode: 'merge' | 'replace';
  safetyBackupFile: string | null;
  restoredDatasets: number;
  restoredCandles: number;
  restoredDrawings: number;
  restoredPresets: number;
  restoredRuns: number;
  restoredConfigs: number;
  restoredSplits: number;
  restoredHoldoutLogs: number;
  restoredHypotheses: number;
  restoredResearchRuns: number;
  warnings: string[];
} {
  if (!rawBackup || typeof rawBackup !== 'object' || Array.isArray(rawBackup)) {
    throw new StorageError('فایل پشتیبان ساختار معتبر ندارد', 'INVALID_PACKAGE');
  }
  const bkp = rawBackup as Partial<FullBackupPackage>;
  if (bkp.format !== 'chart-view-backup-v1' || !Array.isArray(bkp.datasets)) {
    throw new StorageError(
      'فرمت فایل پشتیبان نامعتبر است (نیازمند chart-view-backup-v1)',
      'INVALID_PACKAGE'
    );
  }

  let safetyBackupFile: string | null = null;
  // Snapshot Holdout consumption flags BEFORE replace wipe so restoring an older backup
  // can NEVER silently erase Holdout consumption or access logs.
  const preExistingConsumed = new Map<string, number | null>();
  {
    const db = getDb();
    const consumedRows = db
      .prepare('SELECT dataset_id, timeframe, consumed_at FROM research_splits WHERE holdout_consumed = 1')
      .all() as Array<{ dataset_id: string; timeframe: string; consumed_at: number | null }>;
    for (const r of consumedRows) {
      preExistingConsumed.set(`${r.dataset_id}::${r.timeframe}`, r.consumed_at === null ? Date.now() : Number(r.consumed_at));
    }
  }

  if (mode === 'replace') {
    const entry = saveLocalBackupFile('pre_restore_safety');
    safetyBackupFile = entry.fileName;

    runInTransaction((db) => {
      db.prepare('DELETE FROM drawings').run();
      db.prepare('DELETE FROM candles').run();
      db.prepare('DELETE FROM ingestion_jobs').run();
      db.prepare('DELETE FROM datasets').run();
      db.prepare('DELETE FROM strategy_presets').run();
      db.prepare('DELETE FROM pinned_runs').run();
      db.prepare('DELETE FROM strategy_configs').run();
      db.prepare('DELETE FROM workspace_state').run();
      db.prepare('DELETE FROM research_hypotheses').run();
      db.prepare('DELETE FROM research_runs').run();
      db.prepare('DELETE FROM discovery_events').run();
      db.prepare('DELETE FROM strategy_candidates').run();
      db.prepare('DELETE FROM discovery_sessions').run();
      db.prepare('DELETE FROM promoted_strategies').run();
      db.prepare('DELETE FROM optimization_runs').run();
      db.prepare('DELETE FROM adaptive_runs').run();
      db.prepare('DELETE FROM adaptive_optimizations').run();
      // Preserve holdout_access_logs monotonically — NEVER erase audit logs on restore!
    });
    candlesCache.clear();
    clearTrendForensicsTablesForReplace();
  }

  const normalizedPresets: StrategyPreset[] = (Array.isArray(bkp.presets) ? bkp.presets : [])
    .filter((p) => p && p.id && p.strategyId)
    .map((p) => ({
      ...p,
      params: normalizeStrategyParamsCompat(p.strategyId, p.params),
      account: { ...DEFAULT_ACCOUNT_CONFIG, ...(p.account ?? {}) },
    }));

  const normalizedConfigs: StrategyActiveConfig[] = (
    Array.isArray(bkp.strategyConfigs) ? bkp.strategyConfigs : []
  )
    .filter((c) => c && c.strategyId)
    .map((c) => ({
      ...c,
      params: normalizeStrategyParamsCompat(c.strategyId, c.params),
      account: { ...DEFAULT_ACCOUNT_CONFIG, ...(c.account ?? {}) },
    }));

  const warnings: string[] = [];
  const candlesMap = bkp.candlesByDataset && typeof bkp.candlesByDataset === 'object'
    ? bkp.candlesByDataset
    : {};

  let restoredCandles = 0;
  const processedDatasets: DatasetMetadata[] = [];

  for (const rawDs of bkp.datasets) {
    if (!rawDs || !rawDs.id) continue;
    const incomingDs = normalizeDatasetRecord(rawDs);
    const rawCandles = Array.isArray(candlesMap[incomingDs.id]) ? candlesMap[incomingDs.id] : [];
    const validatedIncoming = normalizeAndValidateCandles(rawCandles, incomingDs.baseTimeframe);
    if (validatedIncoming.invalidDropped > 0) {
      warnings.push(`در ${incomingDs.symbol} تعداد ${validatedIncoming.invalidDropped} کندل نامعتبر حذف شد.`);
    }
    const existingDs = mode === 'merge' ? getDataset(incomingDs.id) : undefined;
    const mergedCandles = existingDs
      ? normalizeAndValidateCandles(
          [...loadCandles(existingDs.id), ...validatedIncoming.candles],
          incomingDs.baseTimeframe
        ).candles
      : validatedIncoming.candles;

    const finalDs = rebuildDatasetMetadataFromCandles(
      existingDs ?? incomingDs,
      mergedCandles,
      validatedIncoming.invalidDropped,
      validatedIncoming.duplicatesRemoved
    );
    processedDatasets.push(finalDs);
    upsertDataset(finalDs);
    saveCandles(finalDs.id, mergedCandles);
    restoredCandles += mergedCandles.length;
  }

  const metaSummary = restoreSnapshotData({
    datasets: processedDatasets,
    drawingsByDataset: bkp.drawingsByDataset,
    presets: normalizedPresets,
    pinnedRuns: Array.isArray(bkp.pinnedRuns) ? bkp.pinnedRuns : [],
    strategyConfigs: normalizedConfigs,
    workspaceState: bkp.workspaceState,
  });

  // Restore Research Lab state with monotonic Holdout protection
  let restoredSplits = 0;
  let restoredHoldoutLogs = 0;
  let restoredHypotheses = 0;
  let restoredResearchRuns = 0;
  let preservedConsumedCount = 0;

  runInTransaction((db) => {
    if (Array.isArray(bkp.researchSplits)) {
      const stmt = db.prepare(
        `INSERT INTO research_splits (
          id, dataset_id, timeframe, purge_bars,
          discovery_start_ms, discovery_end_ms,
          validation_start_ms, validation_end_ms,
          holdout_start_ms, holdout_end_ms,
          discovery_bars, validation_bars, holdout_bars,
          holdout_consumed, consumed_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(dataset_id, timeframe) DO UPDATE SET
          purge_bars = excluded.purge_bars,
          discovery_start_ms = excluded.discovery_start_ms,
          discovery_end_ms = excluded.discovery_end_ms,
          validation_start_ms = excluded.validation_start_ms,
          validation_end_ms = excluded.validation_end_ms,
          holdout_start_ms = excluded.holdout_start_ms,
          holdout_end_ms = excluded.holdout_end_ms,
          discovery_bars = excluded.discovery_bars,
          validation_bars = excluded.validation_bars,
          holdout_bars = excluded.holdout_bars,
          holdout_consumed = MAX(research_splits.holdout_consumed, excluded.holdout_consumed),
          consumed_at = COALESCE(research_splits.consumed_at, excluded.consumed_at)`
      );
      for (const s of bkp.researchSplits) {
        if (!s || !s.id || !s.datasetId || !s.timeframe) continue;
        const priorConsumedAt = preExistingConsumed.get(`${s.datasetId}::${s.timeframe}`);
        const consumedFlag = s.holdoutConsumed || priorConsumedAt !== undefined ? 1 : 0;
        if (!s.holdoutConsumed && priorConsumedAt !== undefined) {
          preservedConsumedCount++;
        }
        stmt.run(
          s.id,
          s.datasetId,
          s.timeframe,
          s.purgeBars,
          s.discoveryStartMs,
          s.discoveryEndMs,
          s.validationStartMs,
          s.validationEndMs,
          s.holdoutStartMs,
          s.holdoutEndMs,
          s.discoveryBars,
          s.validationBars,
          s.holdoutBars,
          consumedFlag,
          s.consumedAt ?? priorConsumedAt ?? null,
          s.createdAt ?? Date.now()
        );
        restoredSplits++;
      }
    }

    if (Array.isArray(bkp.holdoutAccessLogs)) {
      const stmt = db.prepare(
        `INSERT OR IGNORE INTO holdout_access_logs (
          id, split_id, dataset_id, timeframe, hypothesis_id, run_id, candidate_summary, accessed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const l of bkp.holdoutAccessLogs) {
        if (!l || !l.id || !l.splitId || !l.datasetId) continue;
        stmt.run(
          l.id,
          l.splitId,
          l.datasetId,
          l.timeframe,
          l.hypothesisId ?? null,
          l.runId ?? null,
          l.candidateSummary ?? '',
          l.accessedAt ?? Date.now()
        );
        restoredHoldoutLogs++;
      }
    }

    if (Array.isArray(bkp.researchHypotheses)) {
      const stmt = db.prepare(
        `INSERT INTO research_hypotheses (
          id, family_id, parent_hypothesis_id, title, direction_expectation,
          horizon_bars_json, invalidation_rule, cost_assumption_json,
          notes, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          family_id = excluded.family_id,
          parent_hypothesis_id = excluded.parent_hypothesis_id,
          title = excluded.title,
          direction_expectation = excluded.direction_expectation,
          horizon_bars_json = excluded.horizon_bars_json,
          invalidation_rule = excluded.invalidation_rule,
          cost_assumption_json = excluded.cost_assumption_json,
          notes = excluded.notes,
          status = excluded.status,
          updated_at = excluded.updated_at`
      );
      for (const h of bkp.researchHypotheses) {
        if (!h || !h.id || !h.familyId) continue;
        stmt.run(
          h.id,
          h.familyId,
          h.parentHypothesisId ?? null,
          h.title,
          h.directionExpectation,
          JSON.stringify(h.horizonBars ?? [4, 12, 24]),
          h.invalidationRule ?? '',
          JSON.stringify(h.costAssumption ?? { feeBpsPerSide: 4, slippageBpsPerSide: 2 }),
          h.notes ?? '',
          h.status ?? 'active',
          h.createdAt ?? Date.now(),
          h.updatedAt ?? Date.now()
        );
        restoredHypotheses++;
      }
    }

    if (Array.isArray(bkp.researchRuns)) {
      const stmt = db.prepare(
        `INSERT OR IGNORE INTO research_runs (
          id, hypothesis_id, family_id, dataset_id, split_id, split_segment,
          timeframe, data_tier, decision_label, failure_reasons_json,
          summary_json, payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of bkp.researchRuns) {
        if (!r || !r.id || !r.familyId) continue;
        const summaryToStore = r.config ? { ...r.summary, runConfig: r.config } : r.summary;
        stmt.run(
          r.id,
          r.hypothesisId ?? null,
          r.familyId,
          r.datasetId,
          r.splitId ?? null,
          r.splitSegment,
          r.timeframe,
          r.dataTier,
          r.decisionLabel,
          JSON.stringify(r.failureReasons ?? []),
          JSON.stringify(summaryToStore ?? {}),
          JSON.stringify(r.payload ?? {}),
          r.createdAt ?? Date.now()
        );
        restoredResearchRuns++;
      }
    }

    if (Array.isArray(bkp.discoverySessions)) {
      const stmt = db.prepare(
        `INSERT OR REPLACE INTO discovery_sessions (
          id, name, status, mode, dataset_id, cross_dataset_ids_json, timeframe,
          config_json, progress_json, last_error, started_at, updated_at, finished_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const s of bkp.discoverySessions) {
        if (!s || !s.id) continue;
        stmt.run(
          s.id,
          s.name,
          s.status === 'running' ? 'paused' : s.status,
          s.mode,
          s.datasetId,
          JSON.stringify(s.crossDatasetIds ?? []),
          s.timeframe,
          JSON.stringify(s.config ?? {}),
          JSON.stringify(s.progress ?? {}),
          s.lastError ?? null,
          s.startedAt ?? null,
          s.updatedAt ?? Date.now(),
          s.finishedAt ?? null,
          s.createdAt ?? Date.now()
        );
      }
    }

    if (Array.isArray(bkp.strategyCandidates)) {
      const stmt = db.prepare(
        `INSERT OR REPLACE INTO strategy_candidates (
          id, session_id, parent_id, secondary_parent_id, root_archetype, generation,
          name, hypothesis, rationale, diff_summary, origin, spec_json,
          dataset_id, timeframe, data_tier, status, status_reasons_json,
          discovery_metrics_json, validation_metrics_json, holdout_metrics_json,
          cross_dataset_json, diagnosis_json, score, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const c of bkp.strategyCandidates) {
        if (!c || !c.id || !c.spec) continue;
        stmt.run(
          c.id,
          c.sessionId ?? null,
          c.parentId ?? null,
          c.secondaryParentId ?? null,
          c.rootArchetype,
          c.generation ?? 1,
          c.name,
          c.hypothesis ?? '',
          c.rationale ?? '',
          c.diffSummary ?? '',
          c.origin ?? 'manual',
          JSON.stringify(c.spec),
          c.datasetId,
          c.timeframe,
          c.dataTier,
          c.status,
          JSON.stringify(c.statusReasons ?? []),
          c.discoveryMetrics ? JSON.stringify(c.discoveryMetrics) : null,
          c.validationMetrics ? JSON.stringify(c.validationMetrics) : null,
          c.holdoutMetrics ? JSON.stringify(c.holdoutMetrics) : null,
          JSON.stringify(c.crossDatasetResults ?? []),
          c.diagnosis ? JSON.stringify(c.diagnosis) : null,
          Number.isFinite(c.score) ? c.score : -100,
          c.createdAt ?? Date.now(),
          c.updatedAt ?? Date.now()
        );
      }
    }

    if (Array.isArray(bkp.discoveryEvents)) {
      const stmt = db.prepare(
        `INSERT OR IGNORE INTO discovery_events (
          id, session_id, level, phase, message, candidate_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      for (const e of bkp.discoveryEvents) {
        if (!e || !e.id || !e.sessionId) continue;
        stmt.run(e.id, e.sessionId, e.level, e.phase, e.message, e.candidateId ?? null, e.createdAt ?? Date.now());
      }
    }

    if (Array.isArray(bkp.promotedStrategies)) {
      const stmt = db.prepare(
        `INSERT OR REPLACE INTO promoted_strategies (
          id, candidate_id, name, description, archetype, spec_json,
          source_dataset_id, source_timeframe, source_data_tier,
          validation_snapshot_json, promoted_at, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const p of bkp.promotedStrategies) {
        if (!p || !p.id || !p.spec) continue;
        stmt.run(
          p.id,
          p.candidateId,
          p.name,
          p.description ?? '',
          p.archetype,
          JSON.stringify(p.spec),
          p.sourceDatasetId,
          p.sourceTimeframe,
          p.sourceDataTier,
          p.validationSnapshot ? JSON.stringify(p.validationSnapshot) : null,
          p.promotedAt ?? Date.now(),
          p.status ?? 'active'
        );
      }
    }

    if (Array.isArray(bkp.optimizationRuns)) {
      const stmt = db.prepare(
        `INSERT OR IGNORE INTO optimization_runs (
          id, strategy_id, dataset_id, timeframe, objective, summary_json, payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of bkp.optimizationRuns) {
        if (!r || !r.id || !r.strategyId) continue;
        stmt.run(
          r.id,
          r.strategyId,
          r.datasetId,
          r.timeframe,
          r.objective ?? 'balanced_stability',
          JSON.stringify({
            strategyName: r.strategyName,
            symbol: r.symbol,
            evaluationsCount: r.evaluationsCount,
            bestScore: r.bestCandidate?.discoveryScore ?? null,
          }),
          JSON.stringify(r),
          r.createdAt ?? Date.now()
        );
      }
    }

    if (Array.isArray(bkp.adaptiveRuns)) {
      const stmt = db.prepare(
        `INSERT OR REPLACE INTO adaptive_runs (
          id, run_name, dataset_id, symbol, timeframe, split_segment,
          algorithm_version, summary_json, payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of bkp.adaptiveRuns) {
        if (!r || !r.id || !r.summary) continue;
        stmt.run(
          r.id,
          r.runName ?? r.id,
          r.summary.datasetId,
          r.summary.symbol,
          r.summary.timeframe,
          r.summary.splitSegment ?? 'discovery_plus_validation',
          r.algorithmVersion ?? 'adaptive-intelligence-v13',
          JSON.stringify(r.summary),
          JSON.stringify(r),
          r.createdAt ?? Date.now()
        );
      }
    }

    if (Array.isArray(bkp.adaptiveOptimizations)) {
      const stmt = db.prepare(
        `INSERT OR REPLACE INTO adaptive_optimizations (
          id, scope, dataset_id, symbol, timeframe, algorithm_version, payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const opt of bkp.adaptiveOptimizations) {
        if (!opt || !opt.id || !opt.scope) continue;
        stmt.run(
          opt.id,
          opt.scope,
          opt.datasetId,
          opt.symbol,
          opt.timeframe,
          opt.algorithmVersion ?? 'adaptive-intelligence-v13',
          JSON.stringify(opt),
          opt.createdAt ?? Date.now()
        );
      }
    }
  });

  if (preservedConsumedCount > 0) {
    warnings.push(
      `برای حفظ اعتبار علمی، وضعیت مصرف‌شده (CONSUMED) در ${preservedConsumedCount} تقسیم‌بندی Holdout حفظ شد.`
    );
  }

  if (bkp.trendForensics) {
    restoreTrendForensicsBackupSlice(bkp.trendForensics);
  }

  if (processedDatasets.length > 0) {
    setAppMeta('simulator_seeded', '1');
  }

  return {
    mode,
    safetyBackupFile,
    restoredDatasets: processedDatasets.length,
    restoredCandles,
    restoredDrawings: metaSummary.restoredDrawings,
    restoredPresets: metaSummary.restoredPresets,
    restoredRuns: metaSummary.restoredRuns,
    restoredConfigs: metaSummary.restoredConfigs,
    restoredSplits,
    restoredHoldoutLogs,
    restoredHypotheses,
    restoredResearchRuns,
    warnings,
  };
}

