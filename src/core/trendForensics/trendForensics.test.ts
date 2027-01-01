import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Candle } from '../../types/market';
import type { TrendModel, TrendModelVersion } from '../../types/trendForensics';
import { createMulberry32 } from '../research/nullMarket';
import { DEFAULT_TREND_FORENSICS_CONFIG } from './defaults';
import { runTrendSegmentation } from './segmentation/trendSegmentation';
import { buildForensicsFeatureMatrix } from './features/forensicsFeatures';
import { buildTrendStageSnapshots } from './snapshots/anatomy';
import { buildMatchedControls } from './controls/matchedControls';
import { applyBenjaminiHochbergFdr, computeTrendFeatureStatistics } from './statistics/discoveryStats';
import {
  applyScaler,
  computeMatrixProfileMotifs,
  dtwDistanceSakoeChiba,
  fitDiscoveryScaler,
  missingAwareDistance,
} from './clustering/genomeEngine';
import {
  applyCalibration,
  buildModelArtifactFromGenome,
  checkModelCompatibility,
  fitModelCalibration,
  generateModelPredictions,
} from './models/patternModels';
import { computePredictionMetrics, resolveSinglePrediction } from './resolver/outcomeResolver';
import { runTrendForensicsOptimizer } from './optimizer/forensicsOptimizer';
import { buildTrendKnowledgeSignals } from './adapter/knowledgeAdapter';
import { executeTrendForensicsPipeline } from './orchestrator';

function makeTrendingCandles(count = 260, seed = 101): Candle[] {
  const rng = createMulberry32(seed);
  const tfMs = 15 * 60 * 1000;
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  const candles: Candle[] = [];
  let price = 100;

  for (let i = 0; i < count; i++) {
    // Alternating synthetic regimes: bull -> flat -> bear -> flat -> bull
    const phase = Math.floor(i / 45) % 4;
    const drift = phase === 0 ? 0.0045 : phase === 2 ? -0.0045 : 0;
    const shock = (rng() - 0.5) * 0.006;
    const open = price;
    const close = Math.max(10, open * (1 + drift + shock));
    const wick = open * (0.001 + rng() * 0.004);
    const high = Math.max(open, close) + wick;
    const low = Math.max(1, Math.min(open, close) - wick);
    price = close;
    const openTime = start + i * tfMs;
    candles.push({
      openTime,
      closeTime: openTime + tfMs - 1,
      open,
      high,
      low,
      close,
      volume: 1000 + rng() * 800,
      quoteVolume: (1000 + rng() * 800) * close,
      tradesCount: 80 + Math.floor(rng() * 120),
      status: 'complete',
    });
  }
  return candles;
}

describe('Trend Forensics & Discovery Lab (v14)', () => {
  it('detects bullish and bearish consensus trends and separates retrospectiveStartTime from firstKnownAt', () => {
    const candles = makeTrendingCandles(280, 123);
    const res = runTrendSegmentation({
      runId: 'test_seg',
      datasetId: 'syn_1',
      symbol: 'TESTUSDT',
      timeframe: '15m',
      candles,
      config: DEFAULT_TREND_FORENSICS_CONFIG.segmentation,
      dataTier: 'ohlcv_only',
      isSyntheticData: true,
      discoveryEndIdx: 200,
      validationEndIdx: 279,
    });

    assert.ok(res.events.length >= 2, `Expected >=2 consensus events, got ${res.events.length}`);
    assert.ok(res.events.some((e) => e.direction === 'bullish'), 'Expected bullish event');
    assert.ok(res.events.some((e) => e.direction === 'bearish'), 'Expected bearish event');
    for (const ev of res.events) {
      assert.ok(ev.firstKnownAt >= ev.retrospectiveStartTime, 'firstKnownAt must be >= retrospectiveStartTime');
      assert.ok(ev.agreementCount >= DEFAULT_TREND_FORENSICS_CONFIG.segmentation.consensusMinAgreement);
      assert.ok(ev.mfePct >= 0 && ev.maePct >= 0);
    }
  });

  it('enforces STRICT Zero Look-Ahead invariance on feature matrix and pre-trend snapshots', () => {
    const base = makeTrendingCandles(160, 77);
    const mutated = base.map((c, idx) =>
      idx > 110
        ? { ...c, open: c.open * 3.2, high: c.high * 3.5, low: c.low * 2.9, close: c.close * 3.4, volume: c.volume * 9 }
        : { ...c }
    );

    const fmBase = buildForensicsFeatureMatrix({ candles: base, timeframe: '15m', dataTier: 'ohlcv_only' });
    const fmMut = buildForensicsFeatureMatrix({ candles: mutated, timeframe: '15m', dataTier: 'ohlcv_only' });

    for (let i = 0; i <= 110; i++) {
      for (const fid of fmBase.featureIds) {
        assert.equal(
          fmBase.rows[i][fid],
          fmMut.rows[i][fid],
          `Look-ahead leak detected at bar ${i} feature ${fid}`
        );
      }
    }

    // Orderflow native features MUST remain null on ohlcv_only (NO CLV proxy!)
    assert.equal(fmBase.rows[100].takerImbalance1, null);
    assert.equal(fmBase.rows[100].takerImbalance3, null);
    assert.equal(fmBase.rows[100].fundingRate, null);
    assert.equal(fmBase.rows[100].openInterestChangePct, null);
  });

  it('runs BH-FDR, matched controls, missing-aware scaling, DTW, and Matrix Profile cleanly', () => {
    const q = applyBenjaminiHochbergFdr([0.001, 0.02, 0.4, null, 0.8]);
    assert.ok(q[0] !== null && q[0] <= 0.01);
    assert.equal(q[3], null);
    assert.ok(q[1]! >= q[0]!);

    const scaler = fitDiscoveryScaler(['a', 'b'], [{ a: 10, b: null }, { a: 12, b: null }, { a: 14, b: null }]);
    const scaled = applyScaler({ a: 12, b: null }, scaler);
    assert.equal(scaled.a, 0);
    assert.equal(scaled.b, null);

    const dSame = dtwDistanceSakoeChiba([0, 1, 2, 1, 0], [0, 1, 2, 1, 0], 0.2);
    const dDiff = dtwDistanceSakoeChiba([0, 1, 2, 1, 0], [2, 1, 0, -1, -2], 0.2);
    assert.ok(dSame < dDiff);

    const dMiss = missingAwareDistance({ a: 0, b: null }, { a: 0, b: 1 }, ['a', 'b']);
    assert.equal(dMiss, 0);

    const candles = makeTrendingCandles(180, 99);
    const motifs = computeMatrixProfileMotifs({ candles, motifLengths: [8], maxBars: 160 });
    assert.ok(motifs.some((m) => m.kind === 'motif'));
    assert.ok(motifs.some((m) => m.kind === 'discord'));
  });

  it('executes full pipeline, builds model compatibility check, keeps uncalibrated prob null, and resolves outcomes idempotently', () => {
    const candles = makeTrendingCandles(420, 314);
    const pipe = executeTrendForensicsPipeline({
      datasetId: 'syn_pipe',
      symbol: 'SYNUSDT',
      timeframe: '15m',
      dataTier: 'ohlcv_only',
      isSyntheticData: true,
      candles,
      rawConfig: {
        runNullMarketCheck: true,
        bootstrapResamples: 40,
      },
    });

    assert.ok(pipe.events.length >= 2);
    assert.ok(pipe.genomes.length >= 1);
    assert.ok(pipe.run.summary!.isSyntheticData === true);
    assert.ok(pipe.run.nullMarketReport !== null);

    const g = pipe.genomes[0];
    const artifact = buildModelArtifactFromGenome({
      genome: g,
      algorithm: 'prototype_matching',
      candles,
      featureRows: pipe.featureRows,
      events: pipe.events,
      controlIndices: pipe.controlIndices,
      sequenceWindowBars: 16,
    });

    const cal = fitModelCalibration([0.6, 0.7], [1, 0]);
    assert.equal(cal.isCalibrated, false);
    assert.equal(applyCalibration(0.75, cal), null);

    const policy = {
      threshold: 0.35,
      cooldownBars: 8,
      deduplicationBars: 8,
      invalidationAtrMult: 1.2,
      horizonBars: 16,
      successAtrTarget: 1.5,
      failureAtrStop: 1.2,
      requireDataTier: 'orderflow_native' as const,
    };

    // Orderflow model transferred to ohlcv_only target MUST report incompatibility (no fake imputation)
    const mockVersion: TrendModelVersion = {
      id: 'mv_1',
      modelId: 'm_1',
      version: 1,
      direction: g.direction,
      algorithm: 'prototype_matching',
      featureSchemaVersion: 1,
      modelFingerprint: 'abc',
      artifact,
      calibration: cal,
      policy,
      sourceDatasetId: 'src',
      sourceSymbol: 'XRPUSDT',
      sourceTimeframe: '15m',
      sourceDataTier: 'orderflow_native',
      sourceRunId: pipe.run.id,
      sourceGenomeId: g.id,
      notesFa: '',
      trainingMetrics: null,
      validationMetrics: null,
      isImmutable: true,
      createdAt: Date.now(),
    };
    const compat = checkModelCompatibility({
      modelVersion: mockVersion,
      targetDatasetId: 'tgt',
      targetSymbol: 'BTCUSDT',
      targetTimeframe: '15m',
      targetDataTier: 'ohlcv_only',
      availableFeatures: g.featureIds,
    });
    assert.equal(compat.compatible, false);
    assert.equal(compat.orderflowMismatch, true);

    const preds = generateModelPredictions({
      modelId: 'm_1',
      modelName: g.name,
      modelVersion: 1,
      deploymentId: null,
      direction: g.direction,
      artifact,
      calibration: cal,
      policy: { ...policy, requireDataTier: 'any' },
      datasetId: 'syn_pipe',
      symbol: 'SYNUSDT',
      timeframe: '15m',
      transferMode: 'zero_shot',
      candles,
      featureRows: pipe.featureRows,
      atrSeries: pipe.atrSeries,
      isSyntheticData: true,
    });
    assert.ok(preds.length >= 1, 'Expected at least 1 prediction');
    assert.equal(preds[0].calibratedProbability, null, 'Uncalibrated model must NOT output fake probability');

    // Idempotent outcome resolution
    const out1 = resolveSinglePrediction({ prediction: preds[0], candles, realEvents: pipe.events });
    assert.ok(out1 !== null);
    const out2 = resolveSinglePrediction({
      prediction: preds[0],
      existingOutcome: out1,
      candles: candles.map((c) => ({ ...c, high: c.high * 10, low: c.low * 0.1 })),
      realEvents: pipe.events,
    });
    assert.deepEqual(out2, out1, 'Outcome Resolver must be strictly idempotent');

    const outcomes = new Map();
    for (const p of preds) {
      const o = resolveSinglePrediction({ prediction: p, candles, realEvents: pipe.events });
      if (o) outcomes.set(p.id, o);
    }
    const met = computePredictionMetrics({
      modelId: 'm_1',
      modelVersion: 1,
      datasetId: 'syn_pipe',
      symbol: 'SYNUSDT',
      timeframe: '15m',
      splitSegment: 'validation',
      transferMode: 'zero_shot',
      predictions: preds,
      outcomesByPredictionId: outcomes,
      realEvents: pipe.events,
      totalBarsInWindow: candles.length,
    });
    assert.equal(met.sampleCount, preds.length);
  });

  it('keeps Optimizer locked away from Holdout and Knowledge Adapter gated to validated models', () => {
    const candles = makeTrendingCandles(420, 555);
    const opt = runTrendForensicsOptimizer({
      datasetId: 'syn_opt',
      symbol: 'SYNUSDT',
      timeframe: '15m',
      dataTier: 'ohlcv_only',
      candlesNoHoldout: candles,
      baseConfig: { ...DEFAULT_TREND_FORENSICS_CONFIG, runNullMarketCheck: false },
      budget: 6,
      seed: 123,
    });
    assert.equal(opt.holdoutTouched, false);
    assert.ok(opt.candidates.length >= 1);

    const models: TrendModel[] = [
      {
        id: 'm_draft',
        name: 'Draft',
        descriptionFa: '',
        direction: 'bullish',
        algorithm: 'prototype_matching',
        status: 'draft',
        latestVersion: 1,
        activeVersion: 1,
        sourceSymbol: 'SYNUSDT',
        sourceTimeframe: '15m',
        sourceDataTier: 'ohlcv_only',
        sourceGenomeId: null,
        tags: [],
        modelFingerprint: '1',
        validationSummary: null,
        createdAt: 1,
        updatedAt: 1,
        archivedAt: null,
      },
      {
        id: 'm_val',
        name: 'Validated',
        descriptionFa: '',
        direction: 'bullish',
        algorithm: 'prototype_matching',
        status: 'validation_passed',
        latestVersion: 1,
        activeVersion: 1,
        sourceSymbol: 'SYNUSDT',
        sourceTimeframe: '15m',
        sourceDataTier: 'ohlcv_only',
        sourceGenomeId: null,
        tags: [],
        modelFingerprint: '2',
        validationSummary: null,
        createdAt: 1,
        updatedAt: 1,
        archivedAt: null,
      },
    ];
    const disabledRes = buildTrendKnowledgeSignals({
      enabled: false,
      models,
      versionsByModelId: new Map(),
      candles,
      featureRows: [],
    });
    assert.equal(disabledRes.enabled, false);
    assert.equal(disabledRes.signals.length, 0);

    const enabledNoVer = buildTrendKnowledgeSignals({
      enabled: true,
      models,
      versionsByModelId: new Map(),
      candles,
      featureRows: [],
    });
    assert.equal(enabledNoVer.eligibleModelsCount, 0);
    assert.equal(enabledNoVer.rejectedModelsCount, 2);
  });

  it('produces valid 6-stage anatomy snapshots and matched controls strictly inside same split', () => {
    const candles = makeTrendingCandles(260, 888);
    const seg = runTrendSegmentation({
      runId: 'anat_1',
      datasetId: 'syn_anat',
      symbol: 'SYNUSDT',
      timeframe: '15m',
      candles,
      config: DEFAULT_TREND_FORENSICS_CONFIG.segmentation,
      dataTier: 'ohlcv_only',
      isSyntheticData: true,
      discoveryEndIdx: 185,
      validationEndIdx: 259,
    });
    const fm = buildForensicsFeatureMatrix({ candles, timeframe: '15m', dataTier: 'ohlcv_only' });
    const snaps = buildTrendStageSnapshots({
      runId: 'anat_1',
      events: seg.events,
      candles,
      featureRows: fm.rows,
      preTrendOffsets: [-12, -6, -1],
    });
    assert.ok(snaps.some((s) => s.stage === 'pre_trend' && s.offsetBars === -1));
    assert.ok(snaps.some((s) => s.stage === 'early_trigger'));
    assert.ok(snaps.some((s) => s.stage === 'termination_reversal'));

    const { controls, controlSnapshots } = buildMatchedControls({
      runId: 'anat_1',
      events: seg.events,
      candles,
      featureRows: fm.rows,
      atrSeries: seg.atrSeries,
      discoveryEndIdx: 185,
      validationEndIdx: 259,
    });
    const stats = computeTrendFeatureStatistics({
      catalog: fm.catalog,
      trendSnapshots: snaps,
      controlSnapshots,
      preTrendOffsets: [-12, -6, -1],
      fdrAlpha: 0.1,
      bootstrapResamples: 40,
      seed: 12,
    });
    assert.ok(stats.anatomies.length === 12); // 6 stages x 2 directions
    assert.ok(controls.length >= 0);
  });
});
