import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Candle } from '../../types/market';
import type { ShadowStrategySeries, StrategyBenchmarkMetrics } from '../../types/adaptive';
import { createDefaultAdaptiveConfig } from './defaults';
import { buildAdaptiveFeatureSeries } from './features/adaptiveFeatures';
import { runStrategyHealthMonitor } from './health/healthMonitor';
import { applyRiskGovernorToWeights } from './portfolio/riskGovernor';
import {
  buildAdaptiveChartOverlayData,
  executeAdaptivePipeline,
  runSyntheticControlledHealthTest,
} from './orchestrator';
import { buildDecisionReplaySnapshot } from './replay/decisionReplay';
import { runAdaptiveSystemOptimizer } from './optimizer/adaptiveOptimizer';
import {
  closeDatabase,
  getDb,
  setBackupsDirForTests,
  setStorageDataDirForTests,
} from '../../../server/db';
import {
  exportFullBackup,
  importFullBackup,
} from '../../../server/storage';
import {
  listAdaptiveOptimizations,
  listAdaptiveRuns,
  saveAdaptiveOptimization,
  saveAdaptiveRun,
} from '../../../server/adaptiveStore';

const TF_MS = 15 * 60_000;

function makeDeterministicCandles(
  count: number,
  options?: {
    withOrderflow?: boolean;
    gapsAt?: number[];
    regimeFn?: (i: number) => { drift: number; vol: number; fakeBreak?: boolean; volScale?: number };
    startOpenMs?: number;
  }
): Candle[] {
  const startMs = options?.startOpenMs ?? 1_700_000_000_000;
  const gaps = new Set(options?.gapsAt ?? []);
  const out: Candle[] = [];
  let price = 42_000;
  let stepCounter = 0;

  for (let i = 0; i < count; i++) {
    if (gaps.has(i)) stepCounter += 3;
    const openTime = startMs + stepCounter * TF_MS;
    const closeTime = openTime + TF_MS - 1;
    stepCounter++;

    const spec = options?.regimeFn
      ? options.regimeFn(i)
      : { drift: 0.0002 * Math.sin(i / 25), vol: 0.0035 };

    const noise = Math.sin(i * 1.37) * 0.65 + Math.cos(i * 0.43) * 0.35;
    let ret = spec.drift + noise * spec.vol;
    if (spec.fakeBreak) {
      // Sharp intra-bar wick up followed by weak close
      ret = -Math.abs(spec.vol * 0.9);
    }

    const open = price;
    const close = Math.max(100, open * (1 + ret));
    const wickSpread = Math.abs(Math.cos(i * 0.91)) * spec.vol * open * (spec.fakeBreak ? 3.2 : 1.1);
    const high = Math.max(open, close) + wickSpread;
    const low = Math.max(50, Math.min(open, close) - wickSpread * 0.85);
    const baseVol = (120 + Math.abs(Math.sin(i * 0.71)) * 180) * (spec.volScale ?? 1);

    const candle: Candle = {
      openTime,
      closeTime,
      open: Number(open.toFixed(2)),
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: Number(baseVol.toFixed(3)),
      status: 'complete',
    };

    if (options?.withOrderflow) {
      const qv = baseVol * ((open + close) / 2);
      const buyRatio = ret >= 0 ? 0.56 : 0.43;
      candle.quoteVolume = Number(qv.toFixed(2));
      candle.tradesCount = Math.round(140 + Math.abs(noise) * 80);
      candle.takerBuyBaseVolume = Number((baseVol * buyRatio).toFixed(3));
      candle.takerBuyQuoteVolume = Number((qv * buyRatio).toFixed(2));
    }

    out.push(candle);
    price = close;
  }
  return out;
}

function makeMultiRegimeMarket(totalBars = 360, withOrderflow = true): Candle[] {
  return makeDeterministicCandles(totalBars, {
    withOrderflow,
    regimeFn: (i) => {
      if (i < 70) return { drift: 0.0018, vol: 0.0022, volScale: 1.0 }; // Bull quiet trend
      if (i < 130) return { drift: -0.0001, vol: 0.0018, volScale: 0.75 }; // Calm range
      if (i < 185) return { drift: -0.0024, vol: 0.0068, volScale: 2.3 }; // Sudden vol jump + bear
      if (i < 245) return { drift: 0.0004 - (i - 185) * 0.00004, vol: 0.0032, volScale: 1.2 }; // Gradual drift
      if (i < 290) return { drift: 0.0001, vol: 0.0042, fakeBreak: i % 5 === 0, volScale: 1.5 }; // Fake breakouts
      return { drift: i % 16 < 8 ? 0.0022 : -0.0021, vol: 0.0052, volScale: 1.7 }; // Frequent switches
    },
  });
}

test('Strict Zero Look-Ahead Invariance: future mutation (> t) does not alter <= t signals, weights, health, or Replay', () => {
  const baseCandles = makeMultiRegimeMarket(340, true);
  const mutatedCandles = baseCandles.map((c) => ({ ...c }));
  const cutoffT = 210; // Well inside discovery_plus_validation slice (0..271)

  for (let i = cutoffT + 1; i < mutatedCandles.length; i++) {
    mutatedCandles[i] = {
      ...mutatedCandles[i],
      open: mutatedCandles[i].open * 0.65,
      high: mutatedCandles[i].high * 1.45,
      low: mutatedCandles[i].low * 0.52,
      close: mutatedCandles[i].close * (i % 2 === 0 ? 1.28 : 0.74),
      volume: mutatedCandles[i].volume * 9.5,
      quoteVolume: (mutatedCandles[i].quoteVolume ?? 1000) * 9.5,
      takerBuyBaseVolume: (mutatedCandles[i].takerBuyBaseVolume ?? 50) * 0.1,
      takerBuyQuoteVolume: (mutatedCandles[i].takerBuyQuoteVolume ?? 500) * 0.1,
    };
  }

  const cfg = createDefaultAdaptiveConfig('ds_invariance');
  cfg.timeframe = '15m';
  cfg.splitSegment = 'discovery_plus_validation';

  const runA = executeAdaptivePipeline({
    datasetId: 'ds_invariance',
    symbol: 'BTCUSDT',
    exchange: 'binance',
    marketType: 'futures',
    timeframe: '15m',
    rawCandles: baseCandles,
    config: cfg,
  });

  const runB = executeAdaptivePipeline({
    datasetId: 'ds_invariance',
    symbol: 'BTCUSDT',
    exchange: 'binance',
    marketType: 'futures',
    timeframe: '15m',
    rawCandles: mutatedCandles,
    config: cfg,
  });

  assert.equal(runA.earlyWarningSeries.length, runB.earlyWarningSeries.length);
  for (let t = 0; t <= cutoffT; t++) {
    assert.deepEqual(runA.earlyWarningSeries[t], runB.earlyWarningSeries[t], `EW diverged at bar ${t}`);
    assert.deepEqual(runA.routerSeries[t], runB.routerSeries[t], `Router diverged at bar ${t}`);
    assert.deepEqual(runA.portfolioEquityCurve[t], runB.portfolioEquityCurve[t], `Equity diverged at bar ${t}`);
    for (const meta of runA.strategyPool) {
      assert.deepEqual(
        runA.healthTimeline[meta.strategyId]?.[t],
        runB.healthTimeline[meta.strategyId]?.[t],
        `Health diverged for ${meta.strategyId} at bar ${t}`
      );
    }
  }

  const replayA = buildDecisionReplaySnapshot({ run: runA, candles: baseCandles, barIndex: cutoffT });
  const replayB = buildDecisionReplaySnapshot({ run: runB, candles: mutatedCandles, barIndex: cutoffT });

  assert.deepEqual(replayA.causalFeaturesSnapshot, replayB.causalFeaturesSnapshot);
  assert.deepEqual(replayA.earlyWarning, replayB.earlyWarning);
  assert.deepEqual(replayA.routerDecision, replayB.routerDecision);
  assert.deepEqual(replayA.healthStates, replayB.healthStates);
  assert.deepEqual(replayA.portfolioState, replayB.portfolioState);
  // Offline future audit reflects future difference cleanly
  assert.notEqual(
    replayA.offlineFutureAuditOnly.nextBarReturnPct,
    replayB.offlineFutureAuditOnly.nextBarReturnPct
  );
});

test('Orderflow absence never fabricates CLV proxy & misaligned multi-asset uses strictly causal closeTime <= primary.closeTime', () => {
  const ohlcvOnly = makeMultiRegimeMarket(260, false);
  // Append forming candle that must be excluded
  ohlcvOnly.push({
    ...ohlcvOnly[ohlcvOnly.length - 1],
    openTime: ohlcvOnly[ohlcvOnly.length - 1].openTime + TF_MS,
    closeTime: ohlcvOnly[ohlcvOnly.length - 1].closeTime + TF_MS,
    status: 'forming',
  });

  // Misaligned aux asset shifted +20 minutes into future relative to primary bar 0
  const futureShiftedAux = makeDeterministicCandles(260, {
    withOrderflow: false,
    startOpenMs: ohlcvOnly[0].openTime + 20 * 60_000,
  });

  const feats = buildAdaptiveFeatureSeries({
    datasetId: 'ds_ohlcv',
    symbol: 'ETHUSDT',
    exchange: 'bybit',
    marketType: 'spot',
    timeframe: '15m',
    rawCandles: ohlcvOnly,
    auxAssets: [
      { datasetId: 'aux_btc', symbol: 'BTCUSDT', timeframe: '15m', candles: futureShiftedAux },
    ],
    useOrderflowIfAvailable: true,
    useMultiAssetIfAvailable: true,
  });

  assert.equal(feats.dataQuality.formingExcludedBars, 1);
  assert.equal(feats.dataQuality.orderflowAvailable, false);
  assert.equal(feats.dataQuality.dataTier, 'ohlcv_only');
  assert.ok(feats.dataQuality.orderflowBlockReason?.includes('CLV'));
  assert.equal(feats.cvdZ20.every((v) => v === null), true);
  assert.equal(feats.cvdSlope12.every((v) => v === null), true);

  // At bar 0 and bar 1, aux candle closeTime > primary closeTime -> no aux value leaked at bar 0
  assert.equal(feats.crossAssetCorrShift[0], null);
  assert.equal(feats.marketBreadthUpRatio[0], null);
});

test('All 10 market/data conditions & 7 router benchmarks + chart overlay build cleanly', () => {
  const gappedMarket = makeDeterministicCandles(320, {
    withOrderflow: true,
    gapsAt: [45, 46, 150, 210],
    regimeFn: (i) => {
      if (i < 55) return { drift: 0.0021, vol: 0.002 }; // Strong bull
      if (i < 110) return { drift: -0.0022, vol: 0.0024 }; // Strong bear
      if (i < 165) return { drift: 0, vol: 0.0014 }; // Tight range
      if (i < 220) return { drift: 0, vol: 0.0095, volScale: 3.1 }; // Vol spike
      if (i < 270) return { drift: -0.0005, vol: 0.0028, fakeBreak: i % 4 === 0 }; // Fake break
      return { drift: i % 10 < 5 ? 0.002 : -0.002, vol: 0.005 }; // Rapid switches
    },
  });

  const cfg = createDefaultAdaptiveConfig('ds_10conds');
  cfg.splitSegment = 'discovery_plus_validation';
  const run = executeAdaptivePipeline({
    datasetId: 'ds_10conds',
    symbol: 'BTCUSDT',
    exchange: 'binance',
    marketType: 'futures',
    timeframe: '15m',
    rawCandles: gappedMarket,
    config: cfg,
  });

  assert.ok(run.dataQuality.gapCount >= 3);
  assert.equal(run.dataQuality.orderflowAvailable, true);
  // Early calibration bars must be labeled warmup, later bars calibrated
  assert.equal(run.earlyWarningSeries[10].calibrationStatus, 'uncalibrated_warmup');
  assert.equal(run.earlyWarningSeries[run.earlyWarningSeries.length - 1].calibrationStatus, 'causal_empirical');

  // Verify 7 router methods + ablation + standalone benchmarks
  const ids = new Set(run.benchmarkComparisons.map((b) => b.id));
  assert.ok(ids.has('router_hybrid_transition_aware'));
  assert.ok(ids.has('router_probability_based'));
  assert.ok(ids.has('router_softmax_edge'));
  assert.ok(ids.has('router_online_hedge'));
  assert.ok(ids.has('router_health_weighted'));
  assert.ok(ids.has('router_simple_regime_switch'));
  assert.ok(ids.has('router_equal_fixed_weight'));
  assert.ok(ids.has('ablation_no_health_monitor'));

  const overlay = buildAdaptiveChartOverlayData(run);
  assert.ok(overlay.regimeSpans.length >= 1);
});

test('RiskGovernor enforces caps, turnover limit, and hard DD circuit breaker', () => {
  const cfg = createDefaultAdaptiveConfig('ds_rg');
  const dummyEw = {
    barIndex: 50,
    openTimeMs: 0,
    closeTimeMs: 1,
    availableAtMs: 1,
    changeProbability: 0.91,
    rawChangeScore: 0.88,
    calibrationStatus: 'causal_empirical' as const,
    changeIntensity: 2.1,
    regime: 'transition_uncertainty' as const,
    regimeProbabilities: {
      quiet_trend: 0.1,
      strong_volatile_trend: 0.1,
      calm_range: 0.1,
      choppy_high_vol: 0.1,
      transition_uncertainty: 0.6,
    },
    regimeConfidence: 0.6,
    volatilityAxisScore: 1.4,
    directionAxisScore: 0,
    volatilityExpansionProbability: 0.75,
    directionalProbs: { bull: 0.3, bear: 0.3, neutral: 0.4 },
    detectorContributions: {
      cusumScore: 0.8,
      cusumRawMax: 4.5,
      bocpdChangeProb: 0.7,
      bocpdExpectedRunLength: 6,
      pageHinkleyScore: 0.5,
      hmmTransitionEntropy: 0.82,
      ewmaVolShiftScore: 0.7,
      triggeringDetector: 'bocpd' as const,
    },
    warningLevel: 'critical' as const,
    warningJustTriggered: true,
    algorithmVersion: 'adaptive-intelligence-v13.1',
  };

  const adj = applyRiskGovernorToWeights({
    weights: { s1: 0.85, s2: 0.45 },
    prevWeights: { s1: 0.25, s2: 0.25 },
    directionsByStrategy: { s1: 1, s2: -1 },
    earlyWarning: dummyEw,
    currentPortfolioDrawdownPct: 24.5, // >= hardStopDrawdownPct (22%)
    config: { ...cfg.riskGovernor, conflictResolutionMode: 'dampen_conflicts' },
  });

  assert.equal(adj.clamped, true);
  assert.ok(adj.adjustedWeights.s1 + adj.adjustedWeights.s2 < 0.3, 'Hard DD + transition cash protection must slash exposure');
  assert.ok(adj.reasonFa?.includes('توقف اضطراری'));
});

test('Health Monitor ignores normal 4-loss streak and catches controlled structural decay + recovery', () => {
  const cfg = createDefaultAdaptiveConfig('ds_health');
  const synth = runSyntheticControlledHealthTest(cfg.healthMonitor);
  assert.equal(synth.testMode, 'synthetic_controlled');
  assert.equal(synth.normalStreakFalsePauses, 0);
  assert.equal(synth.degradationDetected, true);
  assert.ok((synth.tradesToPauseAfterDecayStart ?? 99) >= 2 && (synth.tradesToPauseAfterDecayStart ?? 99) <= 14);
  assert.equal(synth.recoveredAfterPositivePhase, true);

  // Additional direct verification: 4 consecutive -1R losses after 8 wins NEVER trigger paused
  const bars = 120;
  const candles = makeDeterministicCandles(bars);
  const rs = [1.2, 1.4, -1.0, 1.5, 1.1, 1.3, -0.8, 1.2, -1.0, -1.0, -1.0, -1.0];
  const eqCurve = new Array<number>(bars).fill(10_000);
  const fakeShadow: ShadowStrategySeries = {
    meta: {
      strategyId: 'streak_test',
      strategyName: 'Streak Test',
      family: 'trend_staged',
      archetypeLabelFa: 'تست',
      regimeAffinity: {
        quiet_trend: 0.8,
        strong_volatile_trend: 0.7,
        calm_range: 0.2,
        choppy_high_vol: 0.2,
        transition_uncertainty: 0.3,
      },
      transitionVulnerability: 0.4,
      feeBpsPerSide: 4,
      slippageBpsPerSide: 2,
    },
    barDirection: new Int8Array(bars),
    barNotionalRatio: new Array(bars).fill(0.4),
    barNetReturnPct: new Array(bars).fill(0),
    equityCurve: eqCurve,
    trades: rs.map((r, idx) => ({
      id: `st_${idx}`,
      strategyId: 'streak_test',
      direction: 'long',
      signalBarIndex: idx * 8 + 1,
      entryBarIndex: idx * 8 + 2,
      exitBarIndex: idx * 8 + 5,
      signalTimeMs: candles[idx * 8 + 1].closeTime,
      entryTimeMs: candles[idx * 8 + 2].openTime,
      exitTimeMs: candles[idx * 8 + 5].closeTime,
      entryPrice: 100,
      exitPrice: 100 + r,
      tpPrice: 102,
      slPrice: 99,
      exitReason: r > 0 ? 'tp' : 'sl',
      grossPnlPct: r,
      costPct: 0.05,
      netPnlPct: r,
      rMultiple: r,
      notionalRatio: 0.4,
    })),
    summary: {} as StrategyBenchmarkMetrics,
  };

  const hmRes = runStrategyHealthMonitor([fakeShadow], candles, cfg.healthMonitor);
  assert.equal(
    hmRes.events.filter((e) => e.toStatus === 'paused').length,
    0,
    'Normal 4-loss streak should not trigger false pause'
  );
});

test('Adaptive Optimizer is deterministic with seed, stays off Holdout, and returns 3 Pareto candidates', () => {
  const candles = makeMultiRegimeMarket(360, true);
  const cfg = createDefaultAdaptiveConfig('ds_opt');

  const opt1 = runAdaptiveSystemOptimizer({
    datasetId: 'ds_opt',
    symbol: 'BTCUSDT',
    exchange: 'binance',
    marketType: 'futures',
    timeframe: '15m',
    rawCandles: candles,
    baseConfig: cfg,
    scope: 'joint',
    trialsCount: 8,
    seed: 777123,
  });

  const opt2 = runAdaptiveSystemOptimizer({
    datasetId: 'ds_opt',
    symbol: 'BTCUSDT',
    exchange: 'binance',
    marketType: 'futures',
    timeframe: '15m',
    rawCandles: candles,
    baseConfig: cfg,
    scope: 'joint',
    trialsCount: 8,
    seed: 777123,
  });

  assert.equal(opt1.trialsEvaluated, 8);
  assert.equal(opt1.paretoCandidates.length, 3);
  assert.equal(opt1.baselineDiscoveryScore, opt2.baselineDiscoveryScore);
  assert.deepEqual(
    opt1.paretoCandidates.map((c) => c.discoveryScore),
    opt2.paretoCandidates.map((c) => c.discoveryScore)
  );
});

test('SQLite v5 adaptive_runs & adaptive_optimizations persist and survive full backup roundtrip', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chartview-adp-test-'));
  const bkpDir = path.join(tmpDir, 'backups');
  try {
    setStorageDataDirForTests(tmpDir);
    setBackupsDirForTests(bkpDir);
    getDb();

    const candles = makeMultiRegimeMarket(280, true);
    const cfg = createDefaultAdaptiveConfig('ds_sqlite');
    const run = executeAdaptivePipeline({
      datasetId: 'ds_sqlite',
      symbol: 'BTCUSDT',
      exchange: 'binance',
      marketType: 'futures',
      timeframe: '15m',
      rawCandles: candles,
      config: cfg,
    });
    const opt = runAdaptiveSystemOptimizer({
      datasetId: 'ds_sqlite',
      symbol: 'BTCUSDT',
      exchange: 'binance',
      marketType: 'futures',
      timeframe: '15m',
      rawCandles: candles,
      baseConfig: cfg,
      scope: 'early_warning',
      trialsCount: 8,
      seed: 42,
    });

    saveAdaptiveRun(run);
    saveAdaptiveOptimization(opt);

    const backup = exportFullBackup();
    assert.equal(backup.schemaVersion, 5);
    assert.equal(backup.adaptiveRuns?.length, 1);
    assert.equal(backup.adaptiveOptimizations?.length, 1);

    // Simulate restore into fresh database
    closeDatabase();
    const tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'chartview-adp-test2-'));
    setStorageDataDirForTests(tmpDir2);
    setBackupsDirForTests(path.join(tmpDir2, 'backups'));
    getDb();
    importFullBackup(backup, 'replace');

    const restoredRuns = listAdaptiveRuns();
    const restoredOpts = listAdaptiveOptimizations();
    assert.equal(restoredRuns.length, 1);
    assert.equal(restoredRuns[0].id, run.id);
    assert.equal(restoredOpts.length, 1);
    assert.equal(restoredOpts[0].id, opt.id);

    closeDatabase();
    fs.rmSync(tmpDir2, { recursive: true, force: true });
  } finally {
    setStorageDataDirForTests(null);
    setBackupsDirForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
