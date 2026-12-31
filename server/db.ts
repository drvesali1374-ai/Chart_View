import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import type {
  Candle,
  DatasetMetadata,
  DrawingObject,
  IngestionJob,
} from '../src/types/market';
import type {
  BacktestAccountConfig,
  PinnedStrategyRun,
  StrategyActiveConfig,
  StrategyPreset,
  WorkspacePersistedState,
} from '../src/types/strategy';

export class StorageError extends Error {
  code: string;
  constructor(message: string, code = 'STORAGE_ERROR', cause?: unknown) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
    if (cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = cause;
    }
  }
}

export const CURRENT_SCHEMA_VERSION = 5;

let overrideDataDir: string | null = null;
let overrideBackupsDir: string | null = null;
let dbInstance: DatabaseSync | null = null;
let dbPathInUse: string | null = null;
let migrationWarnings: string[] = [];

export function getDataDir(): string {
  if (overrideDataDir && overrideDataDir !== ':memory:') {
    return path.resolve(overrideDataDir);
  }
  const envDir = process.env.CHART_VIEW_DATA_DIR?.trim();
  if (envDir) {
    return path.resolve(envDir);
  }
  return path.resolve(process.cwd(), 'data');
}

export function getBackupsDir(): string {
  if (overrideBackupsDir) {
    return path.resolve(overrideBackupsDir);
  }
  const envDir = process.env.CHART_VIEW_BACKUPS_DIR?.trim();
  if (envDir) {
    return path.resolve(envDir);
  }
  if (overrideDataDir && overrideDataDir !== ':memory:') {
    return path.resolve(overrideDataDir, 'backups');
  }
  return path.resolve(getDataDir(), 'backups');
}

export function setBackupsDirForTests(dir: string | null): void {
  overrideBackupsDir = dir;
}

export function getDatabasePath(): string {
  if (overrideDataDir === ':memory:') return ':memory:';
  return path.join(getDataDir(), 'chart_view.db');
}

export function setStorageDataDirForTests(dir: string | null): void {
  closeDatabase();
  overrideDataDir = dir;
  migrationWarnings = [];
}

export function checkpointDatabase(): void {
  if (!dbInstance) return;
  try {
    dbInstance.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // Ignore checkpoint errors for in-memory or closing handles
  }
}

export function closeDatabase(): void {
  if (dbInstance) {
    checkpointDatabase();
    try {
      dbInstance.close();
    } catch {
      // Ignore close errors during shutdown/test teardown
    }
    dbInstance = null;
    dbPathInUse = null;
  }
}

export function getMigrationWarnings(): string[] {
  return [...migrationWarnings];
}

export function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

export function resolveInsideBase(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new StorageError('مسیر فایل خارج از دایرکتوری مجاز داده‌ها است', 'PATH_TRAVERSAL');
  }
  return resolvedTarget;
}

export function resolveSafeBackupPath(fileName: string): string {
  const clean = path.basename(String(fileName || '').trim());
  if (!clean || clean !== fileName || !/^[a-zA-Z0-9._-]+\.json$/i.test(clean)) {
    throw new StorageError('نام فایل پشتیبان نامعتبر یا ناامن است', 'PATH_TRAVERSAL');
  }
  const backupsDir = getBackupsDir();
  ensureDir(backupsDir);
  return resolveInsideBase(backupsDir, clean);
}

function safeReadLegacyJson<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback;
  let raw = '';
  try {
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch (err) {
    const msg = `خطا در خواندن فایل قدیمی ${path.basename(filePath)}: ${err instanceof Error ? err.message : String(err)}`;
    migrationWarnings.push(msg);
    console.error(msg);
    return fallback;
  }
  if (!raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    const backupPath = `${filePath}.corrupt.${Date.now()}.bak`;
    try {
      fs.copyFileSync(filePath, backupPath);
    } catch {
      // Ignore backup write error
    }
    const msg = `فایل قدیمی ${path.basename(filePath)} ساختار JSON معتبری نداشت و برای جلوگیری از حذف اطلاعات در ${path.basename(backupPath)} پشتیبان‌گیری شد.`;
    migrationWarnings.push(msg);
    console.error(msg, err);
    return fallback;
  }
}

function getMetaRaw(db: DatabaseSync, key: string): string | null {
  const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row ? row.value : null;
}

function setMetaRaw(db: DatabaseSync, key: string, value: string): void {
  const now = Date.now();
  db.prepare(
    `INSERT INTO app_meta (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, value, now);
}

function applySchemaMigrations(db: DatabaseSync): void {
  const versionRow = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  const currentVersion = Number(versionRow?.user_version ?? 0);

  if (currentVersion >= CURRENT_SCHEMA_VERSION) {
    return;
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    if (currentVersion < 1) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS app_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS datasets (
          id TEXT PRIMARY KEY,
          exchange TEXT NOT NULL,
          market_type TEXT NOT NULL DEFAULT 'spot',
          symbol TEXT NOT NULL,
          base_timeframe TEXT NOT NULL,
          requested_start_time INTEGER NOT NULL,
          requested_end_time INTEGER NOT NULL,
          first_candle_time INTEGER,
          last_candle_time INTEGER,
          candle_count INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL,
          last_error TEXT,
          quality_json TEXT NOT NULL,
          gaps_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS candles (
          dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
          open_time INTEGER NOT NULL,
          close_time INTEGER NOT NULL,
          open REAL NOT NULL,
          high REAL NOT NULL,
          low REAL NOT NULL,
          close REAL NOT NULL,
          volume REAL NOT NULL,
          quote_volume REAL,
          trades_count INTEGER,
          taker_buy_base_volume REAL,
          taker_buy_quote_volume REAL,
          status TEXT NOT NULL,
          source_bars_count INTEGER,
          expected_bars_count INTEGER,
          coverage_ratio REAL,
          PRIMARY KEY (dataset_id, open_time)
        ) WITHOUT ROWID;

        CREATE TABLE IF NOT EXISTS ingestion_jobs (
          id TEXT PRIMARY KEY,
          dataset_id TEXT NOT NULL,
          exchange TEXT NOT NULL,
          market_type TEXT NOT NULL DEFAULT 'spot',
          symbol TEXT NOT NULL,
          timeframe TEXT NOT NULL,
          requested_start_time INTEGER NOT NULL,
          requested_end_time INTEGER NOT NULL,
          cursor_time INTEGER NOT NULL,
          status TEXT NOT NULL,
          total_estimated_bars INTEGER NOT NULL,
          fetched_bars INTEGER NOT NULL,
          saved_bars INTEGER NOT NULL,
          requests_succeeded INTEGER NOT NULL,
          requests_failed INTEGER NOT NULL,
          retries_count INTEGER NOT NULL,
          batch_limit INTEGER NOT NULL,
          progress_percent INTEGER NOT NULL,
          started_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          finished_at INTEGER,
          last_error TEXT,
          logs_json TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_jobs_dataset ON ingestion_jobs(dataset_id, started_at DESC);

        CREATE TABLE IF NOT EXISTS drawings (
          id TEXT PRIMARY KEY,
          dataset_id TEXT NOT NULL,
          sort_order INTEGER NOT NULL,
          type TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_drawings_dataset ON drawings(dataset_id, sort_order);

        CREATE TABLE IF NOT EXISTS strategy_presets (
          id TEXT PRIMARY KEY,
          strategy_id TEXT NOT NULL,
          name TEXT NOT NULL,
          params_json TEXT NOT NULL,
          account_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_presets_strategy ON strategy_presets(strategy_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS pinned_runs (
          id TEXT PRIMARY KEY,
          strategy_id TEXT NOT NULL,
          dataset_id TEXT NOT NULL,
          label TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_pinned_runs_strategy ON pinned_runs(strategy_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS strategy_configs (
          strategy_id TEXT PRIMARY KEY,
          params_json TEXT NOT NULL,
          account_json TEXT NOT NULL,
          selected_preset_id TEXT,
          optimizer_json TEXT,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS workspace_state (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);

      const existingEpoch = getMetaRaw(db, 'db_epoch');
      if (!existingEpoch) {
        const epoch = `ep_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        setMetaRaw(db, 'db_epoch', epoch);
      }
      setMetaRaw(db, 'schema_version', '1');
      db.exec('PRAGMA user_version = 1');
    }

    if (currentVersion < 2) {
      const candleCols = db.prepare('PRAGMA table_info(candles)').all() as Array<{ name: string }>;
      const colNames = new Set(candleCols.map((c) => c.name));
      // Explicit NULL (no DEFAULT 0) so legacy missing values are never mistaken for real zeros.
      if (!colNames.has('quote_volume')) {
        db.exec('ALTER TABLE candles ADD COLUMN quote_volume REAL');
      }
      if (!colNames.has('taker_buy_base_volume')) {
        db.exec('ALTER TABLE candles ADD COLUMN taker_buy_base_volume REAL');
      }
      if (!colNames.has('taker_buy_quote_volume')) {
        db.exec('ALTER TABLE candles ADD COLUMN taker_buy_quote_volume REAL');
      }

      db.exec(`
        CREATE TABLE IF NOT EXISTS research_splits (
          id TEXT PRIMARY KEY,
          dataset_id TEXT NOT NULL,
          timeframe TEXT NOT NULL,
          purge_bars INTEGER NOT NULL,
          discovery_start_ms INTEGER NOT NULL,
          discovery_end_ms INTEGER NOT NULL,
          validation_start_ms INTEGER NOT NULL,
          validation_end_ms INTEGER NOT NULL,
          holdout_start_ms INTEGER NOT NULL,
          holdout_end_ms INTEGER NOT NULL,
          discovery_bars INTEGER NOT NULL,
          validation_bars INTEGER NOT NULL,
          holdout_bars INTEGER NOT NULL,
          holdout_consumed INTEGER NOT NULL DEFAULT 0,
          consumed_at INTEGER,
          created_at INTEGER NOT NULL,
          UNIQUE(dataset_id, timeframe)
        );

        CREATE TABLE IF NOT EXISTS holdout_access_logs (
          id TEXT PRIMARY KEY,
          split_id TEXT NOT NULL,
          dataset_id TEXT NOT NULL,
          timeframe TEXT NOT NULL,
          hypothesis_id TEXT,
          run_id TEXT,
          candidate_summary TEXT NOT NULL,
          accessed_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_holdout_logs_split ON holdout_access_logs(split_id, accessed_at DESC);

        CREATE TABLE IF NOT EXISTS research_hypotheses (
          id TEXT PRIMARY KEY,
          family_id TEXT NOT NULL,
          parent_hypothesis_id TEXT,
          title TEXT NOT NULL,
          direction_expectation TEXT NOT NULL,
          horizon_bars_json TEXT NOT NULL,
          invalidation_rule TEXT NOT NULL,
          cost_assumption_json TEXT NOT NULL,
          notes TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_research_hypotheses_family ON research_hypotheses(family_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS research_runs (
          id TEXT PRIMARY KEY,
          hypothesis_id TEXT,
          family_id TEXT NOT NULL,
          dataset_id TEXT NOT NULL,
          split_id TEXT,
          split_segment TEXT NOT NULL,
          timeframe TEXT NOT NULL,
          data_tier TEXT NOT NULL,
          decision_label TEXT NOT NULL,
          failure_reasons_json TEXT NOT NULL,
          summary_json TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_research_runs_created ON research_runs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_research_runs_hypothesis ON research_runs(hypothesis_id, created_at DESC);
      `);

      setMetaRaw(db, 'schema_version', '2');
      db.exec('PRAGMA user_version = 2');
    }

    if (currentVersion < 3) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS discovery_sessions (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          status TEXT NOT NULL,
          mode TEXT NOT NULL,
          dataset_id TEXT NOT NULL,
          cross_dataset_ids_json TEXT NOT NULL,
          timeframe TEXT NOT NULL,
          config_json TEXT NOT NULL,
          progress_json TEXT NOT NULL,
          last_error TEXT,
          started_at INTEGER,
          updated_at INTEGER NOT NULL,
          finished_at INTEGER,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_discovery_sessions_created ON discovery_sessions(created_at DESC);

        CREATE TABLE IF NOT EXISTS strategy_candidates (
          id TEXT PRIMARY KEY,
          session_id TEXT,
          parent_id TEXT,
          secondary_parent_id TEXT,
          root_archetype TEXT NOT NULL,
          generation INTEGER NOT NULL,
          name TEXT NOT NULL,
          hypothesis TEXT NOT NULL,
          rationale TEXT NOT NULL,
          diff_summary TEXT NOT NULL,
          origin TEXT NOT NULL,
          spec_json TEXT NOT NULL,
          dataset_id TEXT NOT NULL,
          timeframe TEXT NOT NULL,
          data_tier TEXT NOT NULL,
          status TEXT NOT NULL,
          status_reasons_json TEXT NOT NULL,
          discovery_metrics_json TEXT,
          validation_metrics_json TEXT,
          holdout_metrics_json TEXT,
          cross_dataset_json TEXT NOT NULL,
          diagnosis_json TEXT,
          score REAL NOT NULL DEFAULT -100,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_strategy_candidates_session ON strategy_candidates(session_id, generation ASC, score DESC);
        CREATE INDEX IF NOT EXISTS idx_strategy_candidates_status ON strategy_candidates(status, score DESC);

        CREATE TABLE IF NOT EXISTS discovery_events (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          level TEXT NOT NULL,
          phase TEXT NOT NULL,
          message TEXT NOT NULL,
          candidate_id TEXT,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_discovery_events_session ON discovery_events(session_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS promoted_strategies (
          id TEXT PRIMARY KEY,
          candidate_id TEXT NOT NULL,
          name TEXT NOT NULL,
          description TEXT NOT NULL,
          archetype TEXT NOT NULL,
          spec_json TEXT NOT NULL,
          source_dataset_id TEXT NOT NULL,
          source_timeframe TEXT NOT NULL,
          source_data_tier TEXT NOT NULL,
          validation_snapshot_json TEXT,
          promoted_at INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'active'
        );

        CREATE INDEX IF NOT EXISTS idx_promoted_strategies_promoted ON promoted_strategies(promoted_at DESC);
      `);

      setMetaRaw(db, 'schema_version', '3');
      db.exec('PRAGMA user_version = 3');
    }

    if (currentVersion < 4) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS optimization_runs (
          id TEXT PRIMARY KEY,
          strategy_id TEXT NOT NULL,
          dataset_id TEXT NOT NULL,
          timeframe TEXT NOT NULL,
          objective TEXT NOT NULL,
          summary_json TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_optimization_runs_strategy ON optimization_runs(strategy_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS gemini_cache (
          cache_key TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          response_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
      `);

      setMetaRaw(db, 'schema_version', '4');
      db.exec('PRAGMA user_version = 4');
    }

    if (currentVersion < 5) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS adaptive_runs (
          id TEXT PRIMARY KEY,
          run_name TEXT NOT NULL,
          dataset_id TEXT NOT NULL,
          symbol TEXT NOT NULL,
          timeframe TEXT NOT NULL,
          split_segment TEXT NOT NULL,
          algorithm_version TEXT NOT NULL,
          summary_json TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_adaptive_runs_created ON adaptive_runs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_adaptive_runs_dataset ON adaptive_runs(dataset_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS adaptive_optimizations (
          id TEXT PRIMARY KEY,
          scope TEXT NOT NULL,
          dataset_id TEXT NOT NULL,
          symbol TEXT NOT NULL,
          timeframe TEXT NOT NULL,
          algorithm_version TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_adaptive_opts_created ON adaptive_optimizations(created_at DESC);
      `);

      setMetaRaw(db, 'schema_version', String(CURRENT_SCHEMA_VERSION));
      db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION}`);
    }

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback failure
    }
    throw new StorageError('خطا در اجرای مهاجرت ساختار پایگاه داده', 'MIGRATION_FAILED', err);
  }
}

function migrateLegacyJsonIntoDb(db: DatabaseSync, dataDir: string): void {
  if (overrideDataDir === ':memory:') {
    setMetaRaw(db, 'legacy_json_migrated', '1');
    return;
  }

  if (getMetaRaw(db, 'legacy_json_migrated') === '1') {
    return;
  }

  const datasetsFile = resolveInsideBase(dataDir, 'datasets.json');
  const jobsFile = resolveInsideBase(dataDir, 'jobs.json');
  const drawingsFile = resolveInsideBase(dataDir, 'drawings.json');
  const presetsFile = resolveInsideBase(dataDir, 'strategy_presets.json');
  const runsFile = resolveInsideBase(dataDir, 'strategy_runs.json');
  const candlesDir = resolveInsideBase(dataDir, 'candles');

  const legacyDatasets = safeReadLegacyJson<DatasetMetadata[]>(datasetsFile, []);
  const legacyJobs = safeReadLegacyJson<IngestionJob[]>(jobsFile, []);
  const legacyDrawings = safeReadLegacyJson<Record<string, DrawingObject[]>>(drawingsFile, {});
  const legacyPresets = safeReadLegacyJson<StrategyPreset[]>(presetsFile, []);
  const legacyRuns = safeReadLegacyJson<PinnedStrategyRun[]>(runsFile, []);

  db.exec('BEGIN IMMEDIATE');
  try {
    const insertDs = db.prepare(`
      INSERT OR IGNORE INTO datasets (
        id, exchange, market_type, symbol, base_timeframe,
        requested_start_time, requested_end_time, first_candle_time, last_candle_time,
        candle_count, created_at, updated_at, version, status, last_error,
        quality_json, gaps_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertCandle = db.prepare(`
      INSERT OR IGNORE INTO candles (
        dataset_id, open_time, close_time, open, high, low, close, volume,
        quote_volume, trades_count, taker_buy_base_volume, taker_buy_quote_volume,
        status, source_bars_count, expected_bars_count, coverage_ratio
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const d of legacyDatasets) {
      if (!d || !d.id) continue;
      insertDs.run(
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

      const safeId = d.id.replace(/[^a-zA-Z0-9._-]/g, '');
      if (safeId === d.id && fs.existsSync(candlesDir)) {
        const candleFile = resolveInsideBase(candlesDir, `${safeId}.json`);
        if (fs.existsSync(candleFile)) {
          const candles = safeReadLegacyJson<Candle[]>(candleFile, []);
          for (const c of candles) {
            if (!c || !Number.isFinite(c.openTime)) continue;
            insertCandle.run(
              d.id,
              c.openTime,
              c.closeTime,
              c.open,
              c.high,
              c.low,
              c.close,
              c.volume,
              c.quoteVolume ?? null,
              c.tradesCount ?? null,
              c.takerBuyBaseVolume ?? null,
              c.takerBuyQuoteVolume ?? null,
              c.status ?? 'complete',
              c.sourceBarsCount ?? 1,
              c.expectedBarsCount ?? 1,
              c.coverageRatio ?? 1
            );
          }
        }
      }
    }

    const insertJob = db.prepare(`
      INSERT OR IGNORE INTO ingestion_jobs (
        id, dataset_id, exchange, market_type, symbol, timeframe,
        requested_start_time, requested_end_time, cursor_time, status,
        total_estimated_bars, fetched_bars, saved_bars, requests_succeeded,
        requests_failed, retries_count, batch_limit, progress_percent,
        started_at, updated_at, finished_at, last_error, logs_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const j of legacyJobs) {
      if (!j || !j.id) continue;
      insertJob.run(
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
    }

    const insertDrawing = db.prepare(`
      INSERT OR IGNORE INTO drawings (id, dataset_id, sort_order, type, payload_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const [dsId, list] of Object.entries(legacyDrawings)) {
      if (!Array.isArray(list)) continue;
      list.forEach((drw, idx) => {
        if (!drw || !drw.id) return;
        insertDrawing.run(
          drw.id,
          dsId,
          idx,
          drw.type ?? 'trendline',
          JSON.stringify(drw),
          drw.createdAt ?? Date.now(),
          drw.updatedAt ?? Date.now()
        );
      });
    }

    const insertPreset = db.prepare(`
      INSERT OR IGNORE INTO strategy_presets (id, strategy_id, name, params_json, account_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const p of legacyPresets) {
      if (!p || !p.id || !p.strategyId) continue;
      insertPreset.run(
        p.id,
        p.strategyId,
        p.name,
        JSON.stringify(p.params ?? {}),
        JSON.stringify(p.account ?? {}),
        p.createdAt ?? Date.now(),
        p.updatedAt ?? Date.now()
      );
    }

    const insertRun = db.prepare(`
      INSERT OR IGNORE INTO pinned_runs (id, strategy_id, dataset_id, label, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const r of legacyRuns) {
      if (!r || !r.id || !r.strategyId) continue;
      insertRun.run(
        r.id,
        r.strategyId,
        r.datasetId,
        r.label ?? r.id,
        JSON.stringify(r),
        r.createdAt ?? Date.now()
      );
    }

    // If legacy datasets or candles existed, do NOT re-seed Simulator later even if non-simulator
    if (legacyDatasets.length > 0 || legacyJobs.length > 0) {
      setMetaRaw(db, 'simulator_seeded', '1');
    }
    setMetaRaw(db, 'legacy_json_migrated', '1');
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback failure
    }
    throw new StorageError('خطا در انتقال داده‌های قدیمی به پایگاه داده SQLite', 'LEGACY_MIGRATION_FAILED', err);
  }
}

export function getDb(): DatabaseSync {
  const targetPath = getDatabasePath();
  if (dbInstance && dbPathInUse === targetPath) {
    return dbInstance;
  }

  closeDatabase();

  try {
    const dataDir = getDataDir();
    if (targetPath !== ':memory:') {
      ensureDir(dataDir);
    }
    const db = new DatabaseSync(targetPath);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');

    applySchemaMigrations(db);
    migrateLegacyJsonIntoDb(db, dataDir);

    dbInstance = db;
    dbPathInUse = targetPath;
    return db;
  } catch (err) {
    if (err instanceof StorageError) throw err;
    throw new StorageError(
      `خطا در باز کردن پایگاه داده (${err instanceof Error ? err.message : String(err)})`,
      'DB_OPEN_FAILED',
      err
    );
  }
}

export function runInTransaction<T>(fn: (db: DatabaseSync) => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback error
    }
    if (err instanceof StorageError) throw err;
    throw new StorageError(
      `خطا در تراکنش پایگاه داده: ${err instanceof Error ? err.message : String(err)}`,
      'TX_FAILED',
      err
    );
  }
}

export function getAppMeta(key: string): string | null {
  const db = getDb();
  return getMetaRaw(db, key);
}

export function setAppMeta(key: string, value: string): void {
  runInTransaction((db) => {
    setMetaRaw(db, key, value);
  });
}

export function getDbEpoch(): string {
  const existing = getAppMeta('db_epoch');
  if (existing) return existing;
  const created = `ep_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  setAppMeta('db_epoch', created);
  return created;
}

export function parseJsonColumn<T>(raw: string | null | undefined, context: string): T {
  if (raw === null || raw === undefined) {
    throw new StorageError(`فیلد JSON در بخش ${context} خالی است`, 'CORRUPT_RECORD');
  }
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new StorageError(`ساختار داده در بخش ${context} نامعتبر است`, 'CORRUPT_RECORD', err);
  }
}

export type { BacktestAccountConfig, StrategyActiveConfig, WorkspacePersistedState };
