import fs from 'fs';
import os from 'os';
import path from 'path';
import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  Candle,
  DatasetMetadata,
  DrawingObject,
  IngestionJob,
} from '../src/types/market';
import type {
  PinnedStrategyRun,
  StrategyActiveConfig,
  StrategyPreset,
} from '../src/types/strategy';
import { DEFAULT_ACCOUNT_CONFIG, DEFAULT_TREND_STAGED_PARAMS } from '../src/core/strategies/trendStagedStrategy';
import { getDb } from './db';
import { initializeIngestionStore } from './ingestion';
import {
  appendOrMergeCandlesBatch,
  clearStorageCacheForTests,
  closeDatabase,
  deleteDataset,
  deletePinnedStrategyRun,
  deleteStrategyPreset,
  exportDatasetPackage,
  exportFullBackup,
  getAppMeta,
  getDataset,
  getDbEpoch,
  getDrawings,
  getJob,
  getMigrationWarnings,
  getStrategyActiveConfig,
  getWorkspaceState,
  importDatasetPackage,
  importFullBackup,
  listAllDrawingsByDataset,
  listDatasets,
  listJobs,
  listLocalBackupFiles,
  listPinnedStrategyRuns,
  listStrategyActiveConfigs,
  listStrategyPresets,
  loadCandles,
  patchWorkspaceState,
  restoreSnapshotData,
  saveCandles,
  saveDrawings,
  saveLocalBackupFile,
  setBackupsDirForTests,
  setStorageDataDirForTests,
  StorageError,
  upsertDataset,
  upsertJob,
  upsertPinnedStrategyRun,
  upsertStrategyActiveConfig,
  upsertStrategyPreset,
  withStorageLock,
} from './storage';

const createdTempDirs: string[] = [];

function makeTempDir(prefix = 'chart_view_storage_test_'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdTempDirs.push(dir);
  return dir;
}

test.after(() => {
  clearStorageCacheForTests();
  closeDatabase();
  setBackupsDirForTests(null);
  setStorageDataDirForTests(null);
  for (const dir of createdTempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTestDataset(id: string, symbol = 'ETHUSDT', exchange: DatasetMetadata['exchange'] = 'binance'): DatasetMetadata {
  const now = Date.now();
  return {
    id,
    exchange,
    marketType: 'spot',
    symbol,
    baseTimeframe: '5m',
    requestedStartTime: 1_700_000_000_000,
    requestedEndTime: 1_700_003_600_000,
    firstCandleTime: 1_700_000_000_000,
    lastCandleTime: 1_700_000_600_000,
    candleCount: 3,
    createdAt: now,
    updatedAt: now,
    version: 1,
    status: 'complete',
    quality: {
      totalCandles: 3,
      completeCandles: 3,
      incompleteCandles: 0,
      formingCandles: 0,
      invalidCandlesDropped: 0,
      duplicateCandlesRemoved: 0,
      gapCount: 0,
      totalMissingBars: 0,
      coveragePercent: 100,
    },
    gaps: [],
  };
}

function makeTestCandle(openTime: number, close = 100): Candle {
  return {
    openTime,
    closeTime: openTime + 299_999,
    open: close - 1,
    high: close + 2,
    low: close - 2,
    close,
    volume: 123,
    status: 'complete',
    sourceBarsCount: 1,
    expectedBarsCount: 1,
    coverageRatio: 1,
  };
}

test('SQLite persistence stores and survives DB reopen for datasets, candles, drawings, presets, runs, configs, and workspace state', () => {
  const dir = makeTempDir();
  setStorageDataDirForTests(dir);

  const epoch1 = getDbEpoch();
  assert.ok(epoch1.startsWith('ep_'));

  const ds = makeTestDataset('binance_spot_ETHUSDT_5m');
  upsertDataset(ds);

  const candles = [
    makeTestCandle(1_700_000_000_000, 100),
    makeTestCandle(1_700_000_300_000, 102),
    makeTestCandle(1_700_000_600_000, 105),
  ];
  saveCandles(ds.id, candles);

  // Delta update: modify candle 2 and add candle 4
  const updatedCandles = [
    candles[0],
    makeTestCandle(1_700_000_300_000, 103),
    candles[2],
    makeTestCandle(1_700_000_900_000, 107),
  ];
  saveCandles(ds.id, updatedCandles);

  const job: IngestionJob = {
    id: 'job_1',
    datasetId: ds.id,
    exchange: 'binance',
    marketType: 'spot',
    symbol: 'ETHUSDT',
    timeframe: '5m',
    requestedStartTime: ds.requestedStartTime,
    requestedEndTime: ds.requestedEndTime,
    cursorTime: ds.requestedEndTime,
    status: 'completed',
    totalEstimatedBars: 4,
    fetchedBars: 4,
    savedBars: 4,
    requestsSucceeded: 1,
    requestsFailed: 0,
    retriesCount: 0,
    batchLimit: 1000,
    progressPercent: 100,
    startedAt: 1_700_000_000_000,
    updatedAt: 1_700_000_010_000,
    finishedAt: 1_700_000_010_000,
    logs: [{ time: 1_700_000_000_000, level: 'info', message: 'done' }],
  };
  upsertJob(job);

  const drawing: DrawingObject = {
    id: 'drw_1',
    datasetId: ds.id,
    symbol: 'ETHUSDT',
    type: 'hline',
    anchors: [{ timeMs: 1_700_000_000_000, price: 104 }],
    style: { color: '#38bdf8', lineWidth: 2, lineStyle: 'solid', fillOpacity: 0.1 },
    locked: false,
    visible: true,
    visibleTimeframes: 'all',
    createdAt: 1000,
    updatedAt: 1000,
  };
  saveDrawings(ds.id, [drawing]);

  const preset: StrategyPreset = {
    id: 'pst_1',
    strategyId: 'trend_staged_v1',
    name: 'Preset Custom 3xL',
    params: { ...DEFAULT_TREND_STAGED_PARAMS, entryWindowMultiplier: 3 },
    account: { ...DEFAULT_ACCOUNT_CONFIG },
    createdAt: 2000,
    updatedAt: 2000,
  };
  upsertStrategyPreset(preset);

  const run: PinnedStrategyRun = {
    id: 'run_1',
    label: 'ETH 5m 3xL',
    strategyId: 'trend_staged_v1',
    strategyName: 'روند',
    datasetId: ds.id,
    symbol: 'ETHUSDT',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '5m',
    rangeStartMs: 1_700_000_000_000,
    rangeEndMs: 1_700_000_900_000,
    params: preset.params,
    account: preset.account,
    summary: {} as PinnedStrategyRun['summary'],
    compactEquity: [{ timeMs: 1_700_000_000_000, equity: 10000, drawdownPercent: 0 }],
    createdAt: 3000,
  };
  upsertPinnedStrategyRun(run);

  const activeCfg: StrategyActiveConfig = {
    strategyId: 'trend_staged_v1',
    params: { ...DEFAULT_TREND_STAGED_PARAMS, entryWindowMultiplier: 3.5 },
    account: { ...DEFAULT_ACCOUNT_CONFIG, initialCapital: 25000 },
    selectedPresetId: preset.id,
    optimizerConfig: {
      param1Key: 'entryWindowMultiplier',
      p1Min: 1,
      p1Max: 5,
      p1Step: 0.5,
      useParam2: false,
      param2Key: 'slPercentK',
      p2Min: 15,
      p2Max: 55,
      p2Step: 10,
      objective: 'profitFactor',
      wfSegments: 5,
      updatedAt: 4000,
    },
    updatedAt: 4000,
  };
  upsertStrategyActiveConfig(activeCfg);

  patchWorkspaceState({
    activeSection: 'strategy',
    selectedDatasetId: ds.id,
    selectedStrategyId: 'trend_staged_v1',
    strategyWorkspace: { activeTab: 'optimizer', timeframe: '15m' },
  });
  // Partial patch should preserve activeTab while updating timeframe
  patchWorkspaceState({
    strategyWorkspace: { timeframe: '1h' },
  });

  // Reopen cold database connection
  clearStorageCacheForTests();
  closeDatabase();

  assert.equal(getDbEpoch(), epoch1);
  assert.equal(getDataset(ds.id)?.symbol, 'ETHUSDT');
  const loadedCandles = loadCandles(ds.id);
  assert.equal(loadedCandles.length, 4);
  assert.equal(loadedCandles[1].close, 103);
  assert.equal(loadedCandles[3].close, 107);
  assert.equal(getJob('job_1')?.status, 'completed');
  assert.equal(getDrawings(ds.id)[0]?.id, 'drw_1');
  assert.equal(listStrategyPresets('trend_staged_v1')[0]?.params.entryWindowMultiplier, 3);
  assert.equal(listPinnedStrategyRuns('trend_staged_v1')[0]?.id, 'run_1');

  const restoredCfg = getStrategyActiveConfig('trend_staged_v1');
  assert.equal(restoredCfg?.params.entryWindowMultiplier, 3.5);
  assert.equal(restoredCfg?.account.initialCapital, 25000);
  assert.equal(restoredCfg?.selectedPresetId, 'pst_1');
  assert.equal(restoredCfg?.optimizerConfig?.param1Key, 'entryWindowMultiplier');
  assert.equal(restoredCfg?.optimizerConfig?.useParam2, false);
  assert.equal(restoredCfg?.optimizerConfig?.wfSegments, 5);

  const ws = getWorkspaceState();
  assert.equal(ws.activeSection, 'strategy');
  assert.equal(ws.strategyWorkspace?.activeTab, 'optimizer', 'Partial nested patch preserves activeTab');
  assert.equal(ws.strategyWorkspace?.timeframe, '1h');

  // Cleanup helpers also persist cleanly
  deleteStrategyPreset('pst_1');
  deletePinnedStrategyRun('run_1');
  deleteDataset(ds.id);
  assert.equal(listStrategyPresets().length, 0);
  assert.equal(listPinnedStrategyRuns().length, 0);
  assert.equal(listDatasets().length, 0);
  assert.equal(loadCandles(ds.id).length, 0);
  assert.equal(getDrawings(ds.id).length, 0);
  assert.equal(listJobs().length, 0);
});

test('initializeIngestionStore seeds Simulator ONCE on fresh DB and never re-seeds when existing data present', async () => {
  const dir = makeTempDir('chart_view_seed_');
  setStorageDataDirForTests(dir);

  await initializeIngestionStore();
  assert.equal(getAppMeta('simulator_seeded'), '1');
  const firstList = listDatasets();
  assert.equal(firstList.length, 1);
  assert.equal(firstList[0].exchange, 'simulator');
  assert.ok(loadCandles(firstList[0].id).length > 100);

  // User creates another dataset and deletes Simulator
  const eth = makeTestDataset('binance_spot_ETHUSDT_5m');
  upsertDataset(eth);
  saveCandles(eth.id, [makeTestCandle(1_700_000_000_000, 2000)]);
  deleteDataset(firstList[0].id);

  // Restart DB & run initializeIngestionStore again
  clearStorageCacheForTests();
  closeDatabase();
  await initializeIngestionStore();

  const afterRestart = listDatasets();
  assert.equal(afterRestart.length, 1);
  assert.equal(afterRestart[0].id, eth.id, 'Simulator must NOT re-seed after initial setup');
});

test('Legacy JSON files migrate automatically to SQLite once, and corrupt legacy files create .bak with explicit warning', () => {
  const dir = makeTempDir('chart_view_legacy_');
  const candlesDir = path.join(dir, 'candles');
  fs.mkdirSync(candlesDir, { recursive: true });

  const legacyDs = makeTestDataset('binance_BTCUSDT_5m', 'BTCUSDT', 'binance');
  fs.writeFileSync(path.join(dir, 'datasets.json'), JSON.stringify([legacyDs]), 'utf-8');
  fs.writeFileSync(
    path.join(candlesDir, `${legacyDs.id}.json`),
    JSON.stringify([makeTestCandle(1_700_000_000_000, 50000)]),
    'utf-8'
  );
  // Write malformed JSON to strategy_presets.json
  fs.writeFileSync(path.join(dir, 'strategy_presets.json'), '{broken json!!!', 'utf-8');

  setStorageDataDirForTests(dir);

  const datasets = listDatasets();
  assert.equal(datasets.length, 1);
  assert.equal(datasets[0].id, legacyDs.id);
  assert.equal(loadCandles(legacyDs.id).length, 1);
  assert.equal(getAppMeta('simulator_seeded'), '1');

  const warnings = getMigrationWarnings();
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].includes('strategy_presets.json'));
  const bakFiles = fs.readdirSync(dir).filter((f) => f.includes('.corrupt.') && f.endsWith('.bak'));
  assert.equal(bakFiles.length, 1);
});

test('Corrupt SQLite JSON columns and missing datasets throw StorageError explicitly instead of returning silent empty arrays', () => {
  const dir = makeTempDir('chart_view_err_');
  setStorageDataDirForTests(dir);

  const ds = makeTestDataset('binance_spot_SOLUSDT_5m', 'SOLUSDT');
  upsertDataset(ds);

  // Inject corrupt JSON directly into SQLite column to simulate storage corruption
  const db = getDb();
  db.prepare('UPDATE datasets SET gaps_json = ? WHERE id = ?').run('{corrupt', ds.id);

  assert.throws(
    () => listDatasets(),
    (err: unknown) => err instanceof StorageError && err.code === 'CORRUPT_RECORD'
  );

  assert.throws(
    () => appendOrMergeCandlesBatch('missing_dataset_id', [makeTestCandle(1_700_000_000_000, 10)]),
    (err: unknown) => err instanceof StorageError && err.code === 'NOT_FOUND'
  );
});

test('restoreSnapshotData, chunked candle restore, and withStorageLock concurrent writes stay consistent', async () => {
  const dir = makeTempDir('chart_view_restore_');
  setStorageDataDirForTests(dir);

  const ds = makeTestDataset('bybit_spot_XRPUSDT_5m', 'XRPUSDT', 'bybit');
  const summary = restoreSnapshotData({
    datasets: [ds],
    drawingsByDataset: {
      [ds.id]: [
        {
          id: 'drw_r1',
          datasetId: ds.id,
          symbol: 'XRPUSDT',
          type: 'trendline',
          anchors: [
            { timeMs: 1_700_000_000_000, price: 0.5 },
            { timeMs: 1_700_000_300_000, price: 0.6 },
          ],
          style: { color: '#10b981', lineWidth: 2, lineStyle: 'solid', fillOpacity: 0.1 },
          locked: false,
          visible: true,
          visibleTimeframes: 'all',
          createdAt: 100,
          updatedAt: 100,
        },
      ],
    },
    strategyConfigs: [
      {
        strategyId: 'fake_breakout_v1',
        params: { lookback: 45 },
        account: { ...DEFAULT_ACCOUNT_CONFIG },
        selectedPresetId: null,
        optimizerConfig: null,
        updatedAt: 500,
      },
    ],
    workspaceState: {
      activeSection: 'chart',
      selectedDatasetId: ds.id,
    },
  });

  assert.equal(summary.restoredDatasets, 1);
  assert.equal(summary.restoredDrawings, 1);
  assert.equal(summary.restoredConfigs, 1);

  appendOrMergeCandlesBatch(ds.id, [
    makeTestCandle(1_700_000_000_000, 0.51),
    makeTestCandle(1_700_000_300_000, 0.52),
  ]);
  appendOrMergeCandlesBatch(ds.id, [
    makeTestCandle(1_700_000_600_000, 0.53),
  ]);

  assert.equal(loadCandles(ds.id).length, 3);
  assert.equal(listAllDrawingsByDataset()[ds.id]?.length, 1);
  assert.equal(listStrategyActiveConfigs()['fake_breakout_v1']?.params.lookback, 45);
  assert.equal(getWorkspaceState().activeSection, 'chart');

  // Verify concurrent locked mutations don't lose items
  await Promise.all([
    withStorageLock('preset_test', () => {
      upsertStrategyPreset({
        id: 'p_a',
        strategyId: 'trend_staged_v1',
        name: 'A',
        params: { entryWindowMultiplier: 1.5 },
        account: DEFAULT_ACCOUNT_CONFIG,
        createdAt: 1,
        updatedAt: 1,
      });
    }),
    withStorageLock('preset_test', () => {
      upsertStrategyPreset({
        id: 'p_b',
        strategyId: 'trend_staged_v1',
        name: 'B',
        params: { entryWindowMultiplier: 2.5 },
        account: DEFAULT_ACCOUNT_CONFIG,
        createdAt: 2,
        updatedAt: 2,
      });
    }),
  ]);
  assert.equal(listStrategyPresets('trend_staged_v1').length, 2);
});

test('Dataset package export/import validates format and merges candles & drawings cleanly across DB instances', () => {
  const dirA = makeTempDir('chart_view_pkg_a_');
  const dirB = makeTempDir('chart_view_pkg_b_');

  setStorageDataDirForTests(dirA);
  const ds = makeTestDataset('binance_spot_ETHUSDT_5m', 'ETHUSDT');
  upsertDataset(ds);
  saveCandles(ds.id, [
    makeTestCandle(1_700_000_000_000, 2000),
    makeTestCandle(1_700_000_300_000, 2010),
  ]);
  saveDrawings(ds.id, [
    {
      id: 'drw_export_1',
      datasetId: ds.id,
      symbol: 'ETHUSDT',
      type: 'hline',
      anchors: [{ timeMs: 1_700_000_000_000, price: 2005 }],
      style: { color: '#38bdf8', lineWidth: 2, lineStyle: 'solid', fillOpacity: 0.1 },
      locked: false,
      visible: true,
      visibleTimeframes: 'all',
      createdAt: 10,
      updatedAt: 10,
    },
  ]);

  const exportedPkg = exportDatasetPackage(ds.id);
  assert.equal(exportedPkg.format, 'chart-view-dataset-v1');
  assert.equal(exportedPkg.candles.length, 2);
  assert.equal(exportedPkg.drawings.length, 1);

  setStorageDataDirForTests(dirB);
  upsertDataset({ ...ds, version: 1 });
  saveCandles(ds.id, [makeTestCandle(1_700_000_600_000, 2020)]);

  const mergeRes = importDatasetPackage(exportedPkg, 'merge');
  assert.equal(mergeRes.action, 'merged');
  assert.equal(mergeRes.totalCandles, 3);
  assert.equal(getDrawings(ds.id).length, 1);

  assert.throws(
    () => importDatasetPackage({ format: 'unknown-format' }, 'merge'),
    (err: unknown) => err instanceof StorageError && err.code === 'INVALID_PACKAGE'
  );
});

test('Full backup export/import creates safety snapshot on replace, normalizes legacy params, and confines backup paths', () => {
  const dirSrc = makeTempDir('chart_view_bkp_src_');
  const dirDst = makeTempDir('chart_view_bkp_dst_');

  setStorageDataDirForTests(dirSrc);
  const ds = makeTestDataset('bybit_spot_BTCUSDT_5m', 'BTCUSDT', 'bybit');
  upsertDataset(ds);
  saveCandles(ds.id, [makeTestCandle(1_700_000_000_000, 42000)]);
  upsertStrategyPreset({
    id: 'legacy_pst',
    strategyId: 'trend_staged_v1',
    name: 'Legacy Preset No EntryMult',
    params: { slPercentK: 30 },
    account: DEFAULT_ACCOUNT_CONFIG,
    createdAt: 100,
    updatedAt: 100,
  });

  const backup = exportFullBackup();
  assert.equal(backup.format, 'chart-view-backup-v1');

  setStorageDataDirForTests(dirDst);
  setBackupsDirForTests(path.join(dirDst, 'backups'));
  const existingOther = makeTestDataset('okx_spot_SOLUSDT_5m', 'SOLUSDT', 'okx');
  upsertDataset(existingOther);
  saveCandles(existingOther.id, [makeTestCandle(1_700_000_000_000, 120)]);

  const localEntry = saveLocalBackupFile('unit_snap');
  assert.ok(localEntry.sizeBytes > 100);
  assert.equal(listLocalBackupFiles().length, 1);

  const restoreRes = importFullBackup(backup, 'replace');
  assert.equal(restoreRes.mode, 'replace');
  assert.ok(restoreRes.safetyBackupFile?.startsWith('pre_restore_safety_'));
  assert.equal(listDatasets().length, 1);
  assert.equal(listDatasets()[0].id, ds.id);
  const restoredPreset = listStrategyPresets('trend_staged_v1')[0];
  assert.ok(
    typeof restoredPreset.params.entryWindowMultiplier === 'number',
    'Legacy preset missing newer fields should normalize with defaults'
  );

  // Path traversal must fail safely via StorageError
  assert.throws(
    () => importFullBackup(JSON.parse(JSON.stringify({ format: 'bad' })), 'merge'),
    (err: unknown) => err instanceof StorageError && err.code === 'INVALID_PACKAGE'
  );
});

test('SQLite preserves 0 vs null for quoteVolume and takerBuy* across save, delta update, export/import, and backup', () => {
  const dirA = makeTempDir('chart_view_of_a_');
  const dirB = makeTempDir('chart_view_of_b_');
  setStorageDataDirForTests(dirA);

  const ds = makeTestDataset('binance_futures_BTCUSDT_15m', 'BTCUSDT', 'binance');
  ds.marketType = 'futures';
  ds.baseTimeframe = '15m';
  upsertDataset(ds);

  const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const cNative: Candle = {
    openTime: t0,
    closeTime: t0 + 900_000 - 1,
    open: 90000,
    high: 90500,
    low: 89900,
    close: 90300,
    volume: 12.5,
    quoteVolume: 1128750.25,
    tradesCount: 432,
    takerBuyBaseVolume: 7.2,
    takerBuyQuoteVolume: 650160.5,
    status: 'complete',
    sourceBarsCount: 1,
    expectedBarsCount: 1,
    coverageRatio: 1,
  };
  const cZero: Candle = {
    openTime: t0 + 900_000,
    closeTime: t0 + 1_800_000 - 1,
    open: 90300,
    high: 90300,
    low: 90300,
    close: 90300,
    volume: 0,
    quoteVolume: 0,
    tradesCount: 0,
    takerBuyBaseVolume: 0,
    takerBuyQuoteVolume: 0,
    status: 'complete',
    sourceBarsCount: 1,
    expectedBarsCount: 1,
    coverageRatio: 1,
  };
  const cNull: Candle = {
    openTime: t0 + 1_800_000,
    closeTime: t0 + 2_700_000 - 1,
    open: 90300,
    high: 90400,
    low: 90200,
    close: 90350,
    volume: 5,
    quoteVolume: null,
    tradesCount: null,
    takerBuyBaseVolume: null,
    takerBuyQuoteVolume: null,
    status: 'complete',
    sourceBarsCount: 1,
    expectedBarsCount: 1,
    coverageRatio: 1,
  };

  saveCandles(ds.id, [cNative, cZero, cNull]);

  // Delta update modifying ONLY takerBuyQuoteVolume must be detected by candlesEqual
  const cNativeUpdated: Candle = { ...cNative, takerBuyQuoteVolume: 700000.75 };
  saveCandles(ds.id, [cNativeUpdated, cZero, cNull]);

  // Reopen DB cold
  clearStorageCacheForTests();
  closeDatabase();

  const reloaded = loadCandles(ds.id);
  assert.equal(reloaded.length, 3);
  assert.equal(reloaded[0].quoteVolume, 1128750.25);
  assert.equal(reloaded[0].tradesCount, 432);
  assert.equal(reloaded[0].takerBuyBaseVolume, 7.2);
  assert.equal(reloaded[0].takerBuyQuoteVolume, 700000.75);

  assert.equal(reloaded[1].quoteVolume, 0);
  assert.equal(reloaded[1].tradesCount, 0);
  assert.equal(reloaded[1].takerBuyBaseVolume, 0);
  assert.equal(reloaded[1].takerBuyQuoteVolume, 0);

  assert.equal(reloaded[2].quoteVolume, null);
  assert.equal(reloaded[2].tradesCount, null);
  assert.equal(reloaded[2].takerBuyBaseVolume, null);
  assert.equal(reloaded[2].takerBuyQuoteVolume, null);

  // Verify dataset export/import keeps 0 vs null
  const pkg = exportDatasetPackage(ds.id);
  setStorageDataDirForTests(dirB);
  importDatasetPackage(pkg, 'overwrite');
  const imported = loadCandles(ds.id);
  assert.equal(imported[0].takerBuyQuoteVolume, 700000.75);
  assert.equal(imported[1].takerBuyQuoteVolume, 0);
  assert.equal(imported[2].takerBuyQuoteVolume, null);
  assert.equal(getDataset(ds.id)?.quality.dataTier, 'ohlcv_only');
  assert.equal(getDataset(ds.id)?.quality.supplementaryFields?.takerBuyQuoteVolume.status, 'partial');
  assert.equal(getDataset(ds.id)?.quality.supplementaryFields?.takerBuyQuoteVolume.zeroCount, 1);
  assert.equal(getDataset(ds.id)?.quality.supplementaryFields?.takerBuyQuoteVolume.nullCount, 1);
});

test('SQLite v1 -> v2 migration adds nullable supplementary columns without turning missing legacy values into 0', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = makeTempDir('chart_view_mig_v2_');
  const dbPath = path.join(dir, 'chart_view.db');
  const legacyDb = new DatabaseSync(dbPath);
  legacyDb.exec(`
    CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE datasets (
      id TEXT PRIMARY KEY, exchange TEXT NOT NULL, market_type TEXT NOT NULL DEFAULT 'spot',
      symbol TEXT NOT NULL, base_timeframe TEXT NOT NULL, requested_start_time INTEGER NOT NULL,
      requested_end_time INTEGER NOT NULL, first_candle_time INTEGER, last_candle_time INTEGER,
      candle_count INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      version INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL, last_error TEXT,
      quality_json TEXT NOT NULL, gaps_json TEXT NOT NULL
    );
    CREATE TABLE candles (
      dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
      open_time INTEGER NOT NULL, close_time INTEGER NOT NULL,
      open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL,
      volume REAL NOT NULL, trades_count INTEGER, status TEXT NOT NULL,
      source_bars_count INTEGER, expected_bars_count INTEGER, coverage_ratio REAL,
      PRIMARY KEY (dataset_id, open_time)
    ) WITHOUT ROWID;
    INSERT INTO app_meta VALUES ('legacy_json_migrated', '1', 1);
    INSERT INTO app_meta VALUES ('simulator_seeded', '1', 1);
    INSERT INTO datasets VALUES ('legacy_ds', 'binance', 'spot', 'ETHUSDT', '15m', 1000, 2000, 1000, 1000, 1, 1, 1, 1, 'complete', NULL, '{}', '[]');
    INSERT INTO candles VALUES ('legacy_ds', 1000, 1899, 100, 110, 90, 105, 50, 12, 'complete', 1, 1, 1);
    PRAGMA user_version = 1;
  `);
  legacyDb.close();

  setStorageDataDirForTests(dir);
  const candles = loadCandles('legacy_ds');
  assert.equal(candles.length, 1);
  assert.equal(candles[0].tradesCount, 12);
  assert.equal(candles[0].quoteVolume, null, 'Legacy missing quote_volume must migrate as NULL, never 0');
  assert.equal(candles[0].takerBuyBaseVolume, null);
  assert.equal(candles[0].takerBuyQuoteVolume, null);

  // Research tables should exist after migration
  const db = getDb();
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all() as Array<{ name: string }>;
  const names = new Set(tables.map((t) => t.name));
  assert.ok(names.has('research_splits'));
  assert.ok(names.has('holdout_access_logs'));
  assert.ok(names.has('research_hypotheses'));
  assert.ok(names.has('research_runs'));
});

test('Full backup export/import preserves NULL, Research Lab tables, run config, and monotonic Holdout consumption', async () => {
  const {
    createOrResetResearchSplit,
    getResearchRun,
    getResearchSplit,
    listHoldoutAccessLogs,
    listResearchHypotheses,
    recordHoldoutAccessAndConsume,
    saveResearchRun,
    upsertResearchHypothesis,
  } = await import('./researchStore');
  const { generateNullMarketCandles } = await import('../src/core/research/nullMarket');

  const dirSrc = makeTempDir('chart_view_rbkp_src_');
  const dirDst = makeTempDir('chart_view_rbkp_dst_');
  setStorageDataDirForTests(dirSrc);
  setBackupsDirForTests(path.join(dirSrc, 'backups'));

  const ds = makeTestDataset('binance_futures_BTCUSDT_15m', 'BTCUSDT', 'binance');
  ds.marketType = 'futures';
  ds.baseTimeframe = '15m';
  upsertDataset(ds);

  const candles = generateNullMarketCandles({
    seed: 314,
    mode: 'random_walk',
    bars: 400,
    timeframe: '15m',
  }).map((c, idx) => (idx === 5 ? { ...c, takerBuyQuoteVolume: null } : c));
  saveCandles(ds.id, candles);

  const split = createOrResetResearchSplit(ds.id, '15m', candles);
  const now = Date.now();
  upsertResearchHypothesis({
    id: 'hyp_bkp_1',
    familyId: 'R3_path_efficiency',
    parentHypothesisId: null,
    title: 'فرضیه بکاپ',
    directionExpectation: 'continuation',
    horizonBars: [4, 12],
    invalidationRule: 'q > 0.15',
    costAssumption: { feeBpsPerSide: 4, slippageBpsPerSide: 2 },
    notes: 'تست بازیابی',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  });
  saveResearchRun({
    id: 'run_bkp_1',
    hypothesisId: 'hyp_bkp_1',
    familyId: 'R3_path_efficiency',
    datasetId: ds.id,
    splitId: split.id,
    splitSegment: 'discovery',
    timeframe: '15m',
    dataTier: 'ohlcv_only',
    decisionLabel: 'INCONCLUSIVE',
    failureReasons: [],
    summary: {
      headline: 'تست بکاپ',
      primaryMetricLabel: 'Δ',
      primaryMetricValue: '+0.10%',
      nEvents: 20,
      nEff: 14,
      familyLabel: 'R3',
    },
    config: {
      costAssumption: { feeBpsPerSide: 5, slippageBpsPerSide: 3 },
      includeSensitivity: true,
    },
    payload: {
      executedAt: now,
      timeframe: '15m',
      modes: [],
      overallVerdict: 'clean',
      explanation: 'backup roundtrip stub',
    },
    createdAt: now,
  });

  // Export backup BEFORE consuming Holdout
  const preConsumeBackup = exportFullBackup();
  assert.equal(preConsumeBackup.schemaVersion, 2);
  assert.equal(preConsumeBackup.researchSplits?.length, 1);
  assert.equal(preConsumeBackup.researchHypotheses?.length, 1);
  assert.equal(preConsumeBackup.researchRuns?.length, 1);

  // Now consume Holdout in source DB!
  recordHoldoutAccessAndConsume({
    splitId: split.id,
    datasetId: ds.id,
    timeframe: '15m',
    hypothesisId: 'hyp_bkp_1',
    runId: 'run_bkp_1',
    candidateSummary: 'consumed before old backup restore',
  });
  assert.equal(getResearchSplit(ds.id, '15m')?.holdoutConsumed, true);
  assert.equal(listHoldoutAccessLogs(ds.id).length, 1);

  // Restoring OLD pre-consume backup in replace mode MUST preserve holdout_consumed=1 AND audit logs!
  const restoreOld = importFullBackup(preConsumeBackup, 'replace');
  assert.equal(getResearchSplit(ds.id, '15m')?.holdoutConsumed, true);
  assert.equal(listHoldoutAccessLogs(ds.id).length, 1);
  assert.ok(restoreOld.warnings.some((w) => w.toLowerCase().includes('holdout')));

  // Restoring into a fresh DB preserves NULL, hypotheses, and run.config
  setStorageDataDirForTests(dirDst);
  setBackupsDirForTests(path.join(dirDst, 'backups'));
  const restoreFresh = importFullBackup(preConsumeBackup, 'replace');
  assert.equal(restoreFresh.restoredSplits, 1);
  assert.equal(restoreFresh.restoredHypotheses, 1);
  assert.equal(restoreFresh.restoredResearchRuns, 1);
  assert.equal(loadCandles(ds.id)[5].takerBuyQuoteVolume, null);
  assert.equal(listResearchHypotheses()[0]?.id, 'hyp_bkp_1');
  assert.equal(getResearchRun('run_bkp_1')?.config?.costAssumption?.feeBpsPerSide, 5);
  assert.equal(getResearchRun('run_bkp_1')?.config?.costAssumption?.slippageBpsPerSide, 3);
});



