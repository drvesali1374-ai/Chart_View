import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Candle } from '../src/types/market';
import type { TrendFinalHoldoutEvaluation, TrendForensicsRun, TrendPrediction } from '../src/types/trendForensics';
import { DEFAULT_TREND_FORENSICS_CONFIG } from '../src/core/trendForensics/defaults';
import { closeDatabase, getDb, CURRENT_SCHEMA_VERSION } from './db';
import { saveCandles, upsertDataset } from './storage';
import { guardResearchCandlesAccess, listTrendHoldoutAuditLogs } from './researchDataAccessGuard';
import {
  clearTrendForensicsTablesForReplace,
  exportTrendForensicsBackupSlice,
  getFinalHoldoutEvaluation,
  getJobCheckpointPayload,
  insertTrendPredictions,
  listAllPendingTrendPredictions,
  listJobCheckpoints,
  listTrendPredictionsPaginated,
  recoverOrphanedTrendForensicsRuns,
  restoreTrendForensicsBackupSlice,
  saveFinalHoldoutEvaluation,
  upsertJobCheckpoint,
  upsertTrendForensicsRun,
} from './trendForensicsStore';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-tf-int-'));

function makeCandles(count = 200): Candle[] {
  const tfMs = 5 * 60 * 1000;
  const start = Date.UTC(2026, 5, 1, 0, 0, 0);
  return Array.from({ length: count }, (_, i) => {
    const p = 100 + Math.sin(i / 8) * 3;
    return {
      openTime: start + i * tfMs,
      closeTime: start + (i + 1) * tfMs - 1,
      open: p,
      high: p + 1,
      low: p - 1,
      close: p + 0.2,
      volume: 500 + i,
      status: 'complete' as const,
    };
  });
}

describe('Trend Forensics v14.1 Server Integration Tests', () => {
  before(() => {
    process.env.CHART_VIEW_DATA_DIR = tmpDir;
    process.env.CHART_VIEW_DB_PATH = path.join(tmpDir, 'test.db');
    closeDatabase();
    const db = getDb();
    assert.ok(db);
  });

  after(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('migrates cleanly to schema version 7 with v14.1 tables & columns', () => {
    const db = getDb();
    const ver = db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get() as { value: string };
    assert.equal(Number(ver.value), CURRENT_SCHEMA_VERSION);
    assert.equal(CURRENT_SCHEMA_VERSION, 7);

    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(
      (r) => r.name
    );
    assert.ok(tables.includes('trend_final_holdout_evaluations'));
    assert.ok(tables.includes('trend_job_checkpoints'));
    assert.ok(tables.includes('holdout_access_logs'));
  });

  it('enforces ResearchDataAccessGuard Holdout blocking and append-only audit logging', () => {
    const candles = makeCandles(200);
    upsertDataset({
      id: 'ds_guard',
      exchange: 'binance',
      marketType: 'futures',
      symbol: 'XRPUSDT',
      baseTimeframe: '5m',
      requestedStartTime: candles[0].openTime,
      requestedEndTime: candles[candles.length - 1].closeTime,
      firstCandleTime: candles[0].openTime,
      lastCandleTime: candles[candles.length - 1].openTime,
      candleCount: candles.length,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      version: 1,
      status: 'complete',
      lastError: undefined,
      quality: {
        totalCandles: candles.length,
        completeCandles: candles.length,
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
    saveCandles('ds_guard', candles);

    const dv = guardResearchCandlesAccess({
      datasetId: 'ds_guard',
      timeframe: '5m',
      allCandles: candles,
      scope: 'discovery_and_validation',
      action: 'test_dv',
    });
    assert.ok(dv.holdoutLockedBars > 0);
    assert.ok(dv.candles.every((c) => c.openTime < dv.holdoutCutoffMs));

    // Unconfirmed final holdout MUST throw and record allowed=false in holdout_access_logs!
    assert.throws(() =>
      guardResearchCandlesAccess({
        datasetId: 'ds_guard',
        timeframe: '5m',
        allCandles: candles,
        scope: 'final_holdout_evaluation',
        action: 'test_blocked',
        allowHoldoutGate: false,
      })
    );

    // Authorized final holdout with frozen model fingerprint succeeds and logs allowed=true
    const auth = guardResearchCandlesAccess({
      datasetId: 'ds_guard',
      timeframe: '5m',
      allCandles: candles,
      scope: 'final_holdout_evaluation',
      action: 'test_allowed',
      allowHoldoutGate: true,
      modelId: 'tm_test',
      modelVersion: 1,
      modelFingerprint: 'fp_frozen_1',
    });
    assert.ok(auth.auditLogId !== null);

    const logs = listTrendHoldoutAuditLogs('ds_guard');
    assert.ok(logs.some((l) => l.action === 'test_blocked' && l.allowed === false));
    assert.ok(logs.some((l) => l.action === 'test_allowed' && l.allowed === true));
  });

  it('persists stage checkpoints, recovers orphaned running jobs, and preserves immutable Final Holdout across backup/replace', () => {
    const run: TrendForensicsRun = {
      id: 'run_cp_1',
      name: 'Checkpoint Run',
      datasetId: 'ds_guard',
      symbol: 'XRPUSDT',
      timeframe: '5m',
      status: 'running',
      progressPct: 40,
      currentStepFa: 'running',
      config: DEFAULT_TREND_FORENSICS_CONFIG,
      summary: null,
      anatomies: [],
      featureStats: [],
      motifsAndDiscords: [],
      shapelets: [],
      nullMarketReport: null,
      errorMessage: null,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      completedAt: null,
    };
    upsertTrendForensicsRun(run);
    upsertJobCheckpoint({
      id: 'cp_1',
      runId: run.id,
      stageName: 'trend_segmentation',
      stageIndex: 2,
      totalStages: 9,
      status: 'completed',
      fingerprint: 'cfg_fp_1',
      startedAt: Date.now(),
      completedAt: Date.now(),
      errorMessage: null,
      stagePayload: { events: [1, 2, 3] },
    });

    assert.equal(recoverOrphanedTrendForensicsRuns(), 1);
    const cps = listJobCheckpoints(run.id);
    assert.equal(cps.length, 1);
    const payload = getJobCheckpointPayload<{ events: number[] }>(run.id, 'trend_segmentation', 'cfg_fp_1');
    assert.deepEqual(payload?.events, [1, 2, 3]);
    assert.equal(getJobCheckpointPayload(run.id, 'trend_segmentation', 'wrong_fp'), null);

    // Immutable final holdout evaluation
    const fh: TrendFinalHoldoutEvaluation = {
      id: 'fhe_1',
      splitId: 'sp_1',
      datasetId: 'ds_guard',
      symbol: 'XRPUSDT',
      timeframe: '5m',
      modelId: 'tm_test',
      modelVersion: 1,
      modelFingerprint: 'fp_1',
      configHash: 'cfg_1',
      threshold: 0.6,
      calibrationMethod: 'platt_oof',
      predictionsCount: 5,
      resolvedCount: 5,
      metrics: {
        id: 'mm_1',
        modelId: 'tm_test',
        modelVersion: 1,
        datasetId: 'ds_guard',
        symbol: 'XRPUSDT',
        timeframe: '5m',
        splitSegment: 'holdout_audit',
        transferMode: 'zero_shot',
        sampleCount: 5,
        effectiveSampleSize: 4,
        statusBreakdown: { PENDING: 0, SUCCESS: 3, FAILED: 2, NEUTRAL: 0, EXPIRED: 0, INVALIDATED: 0, AMBIGUOUS: 0 },
        predictionMetrics: {
          precision: 0.6,
          recall: null,
          trueTrendRecall: null,
          f1: null,
          falsePositiveRate: null,
          falseAlarmsPer1000Bars: 10,
          meanLeadTimeBars: null,
          medianLeadTimeBars: null,
          meanRetroLeadTimeBars: null,
          avgMfeAtr: 1.5,
          avgMaeAtr: 0.8,
          brierScore: null,
          logLoss: null,
          calibrationErrorEce: null,
          blockStabilityPct: 50,
          rocAuc: null,
          prAuc: null,
        },
        directionalProxyNoteFa: 'test proxy note',
        avgDirectedMovePct: null,
        hasFullConfusionMatrix: false,
        evaluatedAt: Date.now(),
      },
      auditLogId: 'hlog_1',
      isImmutable: true,
      evaluatedAt: Date.now(),
    };
    const first = saveFinalHoldoutEvaluation(fh);
    assert.equal(first.inserted, true);
    const second = saveFinalHoldoutEvaluation({ ...fh, predictionsCount: 999 });
    assert.equal(second.inserted, false);
    assert.equal(second.record.predictionsCount, 5);

    // Backup/Replace must preserve immutable final holdout evaluations monotonically
    const slice = exportTrendForensicsBackupSlice();
    clearTrendForensicsTablesForReplace();
    assert.ok(getFinalHoldoutEvaluation('sp_1', 'tm_test', 1) !== null, 'Final holdout must survive replace clear');
    restoreTrendForensicsBackupSlice(slice);
    assert.equal(listJobCheckpoints(run.id).length, 1);
  });

  it('handles server-side pagination and batched pending scan beyond 500 rows', () => {
    const now = Date.now();
    const preds: TrendPrediction[] = Array.from({ length: 620 }, (_, i) => ({
      id: `pred_bulk_${i}`,
      deploymentId: null,
      modelId: 'tm_bulk',
      modelName: 'Bulk Model',
      modelVersion: 1,
      datasetId: 'ds_guard',
      symbol: 'XRPUSDT',
      timeframe: '5m',
      direction: i % 2 === 0 ? 'bullish' : 'bearish',
      transferMode: 'zero_shot',
      evaluationScope: 'validation',
      isSameSymbolReproduction: true,
      triggerBarIdx: i,
      triggerTimeMs: now - (700 - i) * 60_000,
      observedCloseTimeMs: now - (700 - i) * 60_000 + 300_000,
      horizonBars: 12,
      expiresAtMs: now + 3_600_000,
      triggerPrice: 1.5,
      atrAtTrigger: 0.02,
      targetAtrPrice: 1.54,
      invalidationPrice: 1.48,
      rawScore: 0.7,
      calibratedProbability: null,
      status: 'PENDING',
      matchedGenomeId: null,
      triggerReasonFa: 'bulk test',
      featureSnapshot: {},
      similarInstances: [],
      dataTier: 'orderflow_native',
      isSyntheticData: false,
      createdAt: now,
      updatedAt: now,
    }));
    const inserted = insertTrendPredictions(preds);
    assert.equal(inserted, 620);

    const allPending = listAllPendingTrendPredictions('ds_guard', 150);
    assert.equal(allPending.length, 620, 'Must scan beyond legacy 500-row cap');

    const p1 = listTrendPredictionsPaginated({
      datasetId: 'ds_guard',
      direction: 'bullish',
      page: 1,
      pageSize: 25,
    });
    assert.equal(p1.total, 310);
    assert.equal(p1.predictions.length, 25);
    assert.equal(p1.totalPages, 13);
    assert.ok(p1.predictions.every((x) => x.direction === 'bullish'));
  });
});
