import type {
  Candle,
  DatasetMetadata,
  DrawingObject,
  IngestionJob,
} from '../src/types/market';
import type {
  BacktestAccountConfig,
  PersistedOptimizerConfig,
  PinnedStrategyRun,
  StrategyActiveConfig,
  StrategyPreset,
  WorkspacePersistedState,
} from '../src/types/strategy';
import {
  StorageError,
  closeDatabase,
  getAppMeta,
  getDataDir,
  getDb,
  getDbEpoch,
  getMigrationWarnings,
  parseJsonColumn,
  runInTransaction,
  setAppMeta,
  setStorageDataDirForTests as setDbDataDirForTests,
} from './db';

export {
  StorageError,
  closeDatabase,
  getAppMeta,
  getDataDir,
  getDbEpoch,
  getMigrationWarnings,
  setAppMeta,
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

function candlesEqual(a: Candle, b: Candle): boolean {
  return (
    a.openTime === b.openTime &&
    a.closeTime === b.closeTime &&
    a.open === b.open &&
    a.high === b.high &&
    a.low === b.low &&
    a.close === b.close &&
    a.volume === b.volume &&
    (a.tradesCount ?? null) === (b.tradesCount ?? null) &&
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
              trades_count, status, source_bars_count, expected_bars_count, coverage_ratio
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
    trades_count: number | null;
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
    ...(r.trades_count !== null ? { tradesCount: Number(r.trades_count) } : {}),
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
        trades_count, status, source_bars_count, expected_bars_count, coverage_ratio
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(dataset_id, open_time) DO UPDATE SET
        close_time = excluded.close_time,
        open = excluded.open,
        high = excluded.high,
        low = excluded.low,
        close = excluded.close,
        volume = excluded.volume,
        trades_count = excluded.trades_count,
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
            c.tradesCount ?? null,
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
        c.tradesCount ?? null,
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
        trades_count, status, source_bars_count, expected_bars_count, coverage_ratio
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(dataset_id, open_time) DO UPDATE SET
        close_time = excluded.close_time,
        open = excluded.open,
        high = excluded.high,
        low = excluded.low,
        close = excluded.close,
        volume = excluded.volume,
        trades_count = excluded.trades_count,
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
        c.tradesCount ?? null,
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
        (key === 'strategyWorkspace' || key === 'chartWorkspace' || key === 'dataManager') &&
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
