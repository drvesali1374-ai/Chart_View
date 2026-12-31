import type {
  AdaptiveRunResult,
  AdaptiveSystemConfig,
  HealthMonitorConfig,
  MultiSymbolValidationEntry,
  StrategyBenchmarkMetrics,
} from '../../types/adaptive';
import type { PromotedStrategy } from '../../types/discovery';
import type { AdaptiveChartMarker, AdaptiveChartOverlayData, Candle, ExchangeId, MarketType, TimeframeId } from '../../types/market';
import { DETECTOR_LABELS_FA, HEALTH_STATUS_LABELS_FA, REGIME_LABELS_FA, WARNING_LABELS_FA } from './defaults';
import { runEarlyWarningDetectors } from './earlyWarning/detectors';
import { computeEarlyWarningSeries } from './earlyWarning/engine';
import { evaluateEarlyWarningDetectors } from './earlyWarning/evaluator';
import { buildAdaptiveFeatureSeries, type AuxAssetSeriesInput } from './features/adaptiveFeatures';
import { runStrategyHealthMonitor } from './health/healthMonitor';
import { runAllRouterBenchmarkMethods } from './portfolio/portfolioSimulator';
import { runShadowExecutionPool } from './portfolio/shadowEngine';
import { resolveAdaptivePoolMetas } from './strategies/benchmarkStrategies';

export interface SplitSliceResult {
  candles: Candle[];
  discoveryEndIdx: number;
  validationStartIdx: number;
  holdoutStartIdx: number;
  sliceNoteFa: string;
}

/**
 * Slices closed candles consistently with Research Lab 60% / 20% / 20% boundaries + strict Purge gaps.
 */
export function sliceCandlesForAdaptiveSplit(
  rawCandles: Candle[],
  splitSegment: AdaptiveSystemConfig['splitSegment'],
  purgeBars = 8
): SplitSliceResult {
  const closed = [...rawCandles]
    .filter((c) => c.status !== 'forming' && Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.openTime - b.openTime);

  const n = closed.length;
  const p = Math.max(0, Math.min(48, Math.round(purgeBars)));
  const discEnd = Math.floor(n * 0.6);
  const valStart = Math.min(n, discEnd + p);
  const valEnd = Math.floor(n * 0.8);
  const holdStart = Math.min(n, valEnd + p);

  let candles = closed;
  let sliceNoteFa = 'کل Discovery + Validation با رعایت گپ Purge';

  if (splitSegment === 'discovery') {
    candles = closed.slice(0, discEnd);
    sliceNoteFa = `بخش Discovery (${candles.length} کندل؛ گپ Purge=${p})`;
  } else if (splitSegment === 'validation') {
    candles = closed.slice(valStart, valEnd);
    sliceNoteFa = `بخش Validation خارج از نمونه (${candles.length} کندل؛ Purge=${p})`;
  } else if (splitSegment === 'holdout') {
    candles = closed.slice(holdStart);
    sliceNoteFa = `بخش Frozen Holdout (${candles.length} کندل؛ قفل‌شده از بهینه‌سازی)`;
  } else {
    // discovery_plus_validation strictly excludes Frozen Holdout!
    candles = closed.slice(0, valEnd);
    sliceNoteFa = `Discovery + Validation (${candles.length} کندل؛ Holdout قفل‌شده کنار گذاشته شد)`;
  }

  return {
    candles,
    discoveryEndIdx: discEnd,
    validationStartIdx: valStart,
    holdoutStartIdx: holdStart,
    sliceNoteFa,
  };
}

export interface AdaptivePipelineInput {
  datasetId: string;
  symbol: string;
  exchange: ExchangeId;
  marketType: MarketType;
  timeframe: TimeframeId;
  rawCandles: Candle[];
  auxAssets?: AuxAssetSeriesInput[];
  promotedStrategies?: PromotedStrategy[];
  config: AdaptiveSystemConfig;
  runName?: string;
}

export function executeAdaptivePipeline(input: AdaptivePipelineInput): AdaptiveRunResult {
  const split = sliceCandlesForAdaptiveSplit(
    input.rawCandles,
    input.config.splitSegment,
    input.config.purgeBars
  );

  if (split.candles.length < 120) {
    throw new Error(
      `داده کافی برای اجرای سیستم تطبیقی وجود ندارد (تعداد کندل بسته در بخش انتخابی: ${split.candles.length}؛ حداقل ۱۲۰ کندل لازم است).`
    );
  }

  // 1. Strictly Causal Feature & Quality Audit Pipeline
  const features = buildAdaptiveFeatureSeries({
    datasetId: input.datasetId,
    symbol: input.symbol,
    exchange: input.exchange,
    marketType: input.marketType,
    timeframe: input.timeframe,
    rawCandles: split.candles,
    auxAssets: input.auxAssets,
    useOrderflowIfAvailable: input.config.earlyWarning.useOrderflowIfAvailable,
    useMultiAssetIfAvailable: input.config.earlyWarning.useMultiAssetIfAvailable,
  });

  // 2. Engine 1: Early Warning & Causal 5-State HMM
  const earlyWarningSeries = computeEarlyWarningSeries(features, input.config.earlyWarning);
  const detectorEvaluations = evaluateEarlyWarningDetectors(
    features,
    earlyWarningSeries,
    input.config.earlyWarning,
    input.config.changeDefinitionForEval
  );

  // 3. Shadow Strategy Pool (100% Independent Execution)
  const poolMetas = resolveAdaptivePoolMetas(
    input.config.enabledStrategyIds,
    input.promotedStrategies ?? [],
    input.config.feeBpsPerSide,
    input.config.slippageBpsPerSide
  );

  const shadowPool = runShadowExecutionPool({
    pool: poolMetas,
    datasetId: input.datasetId,
    symbol: input.symbol,
    exchange: input.exchange,
    marketType: input.marketType,
    timeframe: input.timeframe,
    candles: features.candles,
    initialCapital: input.config.initialCapital,
    feeBpsPerSide: input.config.feeBpsPerSide,
    slippageBpsPerSide: input.config.slippageBpsPerSide,
  });

  // 4. Engine 3: Strategy Health Monitor
  const healthRes = runStrategyHealthMonitor(
    shadowPool,
    features.candles,
    input.config.healthMonitor
  );

  // 5. Engine 2 + Risk Governor + 7-Method Router Benchmark & Health Ablation
  const routerBench = runAllRouterBenchmarkMethods({
    candles: features.candles,
    timeframe: input.timeframe,
    initialCapital: input.config.initialCapital,
    earlyWarning: earlyWarningSeries,
    shadowPool,
    healthByStrategy: healthRes.snapshotsByStrategy,
    baseRouterConfig: input.config.router,
    riskGovernor: input.config.riskGovernor,
  });

  const n = features.candles.length;
  const selOut = routerBench.selectedOutput;
  const eqOut = routerBench.equalWeightOutput;

  const portfolioEquityCurve = features.candles.map((c, t) => ({
    barIndex: t,
    timeMs: c.closeTime,
    equity: selOut.equityCurve[t] ?? input.config.initialCapital,
    drawdownPct: selOut.drawdownCurvePct[t] ?? 0,
    equalWeightEquity: eqOut.equityCurve[t] ?? input.config.initialCapital,
  }));

  const shadowSummaries = shadowPool.map((s) => s.summary);
  const sortedStandalone = [...shadowSummaries].sort((a, b) => b.netReturnPct - a.netReturnPct);
  const bestStandaloneMetrics: StrategyBenchmarkMetrics =
    sortedStandalone[0] ?? selOut.metrics;

  const benchmarkComparisons: StrategyBenchmarkMetrics[] = [
    ...routerBench.allMethodMetrics,
    routerBench.withoutHealthOutput.metrics,
    ...shadowSummaries,
  ];

  // Count structural events cleanly
  let warningAlertsCount = 0;
  let regimeShiftsCount = 0;
  for (let t = 0; t < earlyWarningSeries.length; t++) {
    if (earlyWarningSeries[t].warningJustTriggered) warningAlertsCount++;
    if (t > 0 && earlyWarningSeries[t].regime !== earlyWarningSeries[t - 1].regime) {
      regimeShiftsCount++;
    }
  }

  const lastEw = earlyWarningSeries[n - 1];
  const ensembleEval = detectorEvaluations.find((d) => d.detectorId === 'ensemble') ?? detectorEvaluations[0];

  const notesFa: string[] = [
    split.sliceNoteFa,
    features.dataQuality.orderflowAvailable
      ? 'جریان سفارش بومی (Taker Buy + Quote Volume) فعال و تأیید شد.'
      : features.dataQuality.orderflowBlockReason ?? 'فقط OHLCV بدون جایگزینی جعلی جریان سفارش.',
    healthRes.falsePauseDiagnosticNoteFa,
  ];
  if (features.dataQuality.isSyntheticData) {
    notesFa.unshift('هشدار: داده این اجرا مصنوعی (Synthetic Test) است و عملکرد واقعی بازار تلقی نمی‌شود.');
  }

  return {
    id: `adp_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
    engineId: 'adaptive-intelligence-engine',
    algorithmVersion: lastEw.algorithmVersion,
    runName: input.runName ?? `تحلیل تطبیقی ${input.symbol} (${input.timeframe})`,
    createdAt: Date.now(),
    config: input.config,
    dataQuality: features.dataQuality,
    summary: {
      datasetId: input.datasetId,
      symbol: input.symbol,
      timeframe: input.timeframe,
      dataTier: features.dataQuality.dataTier,
      isSyntheticData: features.dataQuality.isSyntheticData,
      splitSegment: input.config.splitSegment,
      barsAnalyzed: n,
      startTimeMs: features.candles[0]?.openTime ?? 0,
      endTimeMs: features.candles[n - 1]?.closeTime ?? 0,
      finalRegime: lastEw.regime,
      finalRegimeConfidence: lastEw.regimeConfidence,
      finalWarningLevel: lastEw.warningLevel,
      finalChangeProbability: lastEw.changeProbability,
      portfolioMetrics: selOut.metrics,
      bestStandaloneMetrics,
      equalWeightMetrics: eqOut.metrics,
      withoutHealthMetrics: routerBench.withoutHealthOutput.metrics,
      warningAlertsCount,
      regimeShiftsCount,
      healthTransitionsCount: healthRes.events.length,
      bestDetectorF1: ensembleEval?.f1Score ?? 0,
      bestDetectorPrAuc: ensembleEval?.prAuc ?? 0,
    },
    strategyPool: poolMetas,
    earlyWarningSeries,
    detectorEvaluations,
    routerSeries: selOut.routerPoints,
    portfolioEquityCurve,
    healthTimeline: healthRes.snapshotsByStrategy,
    healthEvents: healthRes.events,
    shadowSummaries,
    benchmarkComparisons,
    strategyReturnCorrelation: selOut.correlationMatrix,
    notesFa,
  };
}

/**
 * Generates uncluttered Chart Overlay markers (`T` Transition Alert, `R` Regime Shift, `H` Health Transition)
 * and contiguous regime background spans strictly respecting user toggles.
 */
export function buildAdaptiveChartOverlayData(run: AdaptiveRunResult): AdaptiveChartOverlayData {
  const markers: AdaptiveChartMarker[] = [];
  const regimeSpans: AdaptiveChartOverlayData['regimeSpans'] = [];

  const ew = run.earlyWarningSeries;
  const priceByTime = new Map<number, number>();
  // Use router + portfolio timestamps aligned with ew closeTimeMs; we can estimate placement via close/open
  // Since AdaptiveRunResult stores EW points with barIndex & closeTimeMs, exact candle price lookup happens cleanly in ChartCanvas or fallback Y via closest candle!
  let spanStart = ew[0]?.openTimeMs ?? 0;
  let spanRegime = ew[0]?.regime ?? 'calm_range';

  for (let i = 0; i < ew.length; i++) {
    const p = ew[i];
    priceByTime.set(p.closeTimeMs, 0);

    // 1. Transition / Early Warning alert triggers (elevated or critical only to avoid visual spam)
    if (p.warningJustTriggered || (i > 0 && p.warningLevel === 'critical' && ew[i - 1].warningLevel !== 'critical')) {
      markers.push({
        id: `adm_t_${p.barIndex}`,
        kind: 'transition_alert',
        timeMs: p.closeTimeMs,
        barIndex: p.barIndex,
        code: 'T',
        severity: p.warningLevel === 'critical' ? 'critical' : 'warning',
        titleFa: `هشدار گذار (${WARNING_LABELS_FA[p.warningLevel]})`,
        detailFa: `احتمال تغییر: ${(p.changeProbability * 100).toFixed(0)}% | آشکارساز غالب: ${DETECTOR_LABELS_FA[p.detectorContributions.triggeringDetector]}`,
      });
    }

    // 2. Regime shifts (require min 6-bar separation so rapid chatter doesn't clutter)
    if (i > 0 && p.regime !== spanRegime) {
      regimeSpans.push({
        startTimeMs: spanStart,
        endTimeMs: p.openTimeMs,
        regime: spanRegime,
        labelFa: REGIME_LABELS_FA[spanRegime],
      });
      if (i - (markers.filter((m) => m.kind === 'regime_shift').slice(-1)[0]?.barIndex ?? -10) >= 6) {
        markers.push({
          id: `adm_r_${p.barIndex}`,
          kind: 'regime_shift',
          timeMs: p.closeTimeMs,
          barIndex: p.barIndex,
          code: 'R',
          severity: 'info',
          titleFa: `تغییر رژیم به ${REGIME_LABELS_FA[p.regime]}`,
          detailFa: `اطمینان HMM: ${(p.regimeConfidence * 100).toFixed(0)}% | آنتروپی: ${(p.detectorContributions.hmmTransitionEntropy * 100).toFixed(0)}%`,
        });
      }
      spanStart = p.openTimeMs;
      spanRegime = p.regime;
    }
  }

  if (ew.length > 0) {
    regimeSpans.push({
      startTimeMs: spanStart,
      endTimeMs: ew[ew.length - 1].closeTimeMs,
      regime: spanRegime,
      labelFa: REGIME_LABELS_FA[spanRegime],
    });
  }

  // 3. Health Status Transitions (`H`)
  for (const he of run.healthEvents) {
    markers.push({
      id: `adm_h_${he.id}`,
      kind: 'health_transition',
      timeMs: he.timeMs,
      barIndex: he.barIndex,
      code: 'H',
      severity: he.toStatus === 'paused' ? 'critical' : he.toStatus === 'degraded' ? 'warning' : 'info',
      titleFa: `${he.strategyName}: ${HEALTH_STATUS_LABELS_FA[he.toStatus]}`,
      detailFa: he.reasonFa,
    });
  }

  return {
    runId: run.id,
    runName: run.runName,
    symbol: run.summary.symbol,
    timeframe: run.summary.timeframe,
    markers: markers.sort((a, b) => a.timeMs - b.timeMs),
    regimeSpans,
  };
}

export interface SyntheticControlledHealthReport {
  testMode: 'synthetic_controlled';
  disclaimerFa: string;
  normalStreakFalsePauses: number;
  degradationDetected: boolean;
  tradesToPauseAfterDecayStart: number | null;
  recoveredAfterPositivePhase: boolean;
  tradesToRecover: number | null;
  events: AdaptiveRunResult['healthEvents'];
}

/**
 * Isolated Synthetic-Controlled Strategy Health Monitor Stress Lab:
 * Strictly quarantined from real market benchmarks! Verifies:
 * 1) Normal random loss streak (4 consecutive -0.8R) triggers ZERO false pause
 * 2) Structural alpha decay (16 trades averaging -0.65R) triggers `paused` cleanly
 * 3) Subsequent healthy positive phase restores `recovery` -> `healthy`.
 */
export function runSyntheticControlledHealthTest(
  config: HealthMonitorConfig
): SyntheticControlledHealthReport {
  // Deterministic 240-bar synthetic candle & shadow stream
  const bars = 240;
  const baseTs = 1700000000000;
  const candles: Candle[] = [];
  for (let i = 0; i < bars; i++) {
    const openTime = baseTs + i * 900_000;
    candles.push({
      openTime,
      closeTime: openTime + 899_999,
      open: 100,
      high: 100.5,
      low: 99.5,
      close: 100,
      volume: 1000,
      status: 'complete',
    });
  }

  // Construct deterministic trade sequence across bars
  // Bars 10..60: Healthy baseline (10 trades: +1.2R, +0.9R, ...)
  // Bars 64..78: Normal 4-loss streak (-0.8R x4) — must NOT trigger pause!
  // Bars 90..150: Genuine structural degradation (14 trades mostly -0.75R to -1.1R) -> must PAUSE!
  // Bars 175..230: Recovery phase (10 positive trades +1.1R) -> must RECOVER!
  const tradeRs: Array<{ exitBar: number; r: number }> = [
    { exitBar: 12, r: 1.3 }, { exitBar: 17, r: 0.9 }, { exitBar: 22, r: -0.7 }, { exitBar: 27, r: 1.4 },
    { exitBar: 32, r: 1.1 }, { exitBar: 37, r: -0.6 }, { exitBar: 42, r: 1.2 }, { exitBar: 48, r: 0.8 },
    // Short normal streak (4 losses)
    { exitBar: 64, r: -0.85 }, { exitBar: 68, r: -0.75 }, { exitBar: 72, r: -0.80 }, { exitBar: 76, r: -0.70 },
    { exitBar: 82, r: 1.1 },
    // Genuine structural decay starts at bar 90 (trade index 13)
    { exitBar: 92, r: -0.95 }, { exitBar: 96, r: -0.85 }, { exitBar: 100, r: -1.1 }, { exitBar: 104, r: -0.8 },
    { exitBar: 108, r: -0.9 }, { exitBar: 112, r: -1.0 }, { exitBar: 116, r: 0.25 }, { exitBar: 120, r: -0.95 },
    { exitBar: 124, r: -1.05 }, { exitBar: 128, r: -0.85 }, { exitBar: 132, r: -0.9 }, { exitBar: 136, r: -1.1 },
    { exitBar: 140, r: -0.8 }, { exitBar: 144, r: -0.95 },
    // Recovery positive trades starting after cooldown at bar 175
    { exitBar: 175, r: 1.1 }, { exitBar: 181, r: 1.3 }, { exitBar: 187, r: 0.9 }, { exitBar: 193, r: 1.25 },
    { exitBar: 199, r: 1.4 }, { exitBar: 205, r: 1.0 }, { exitBar: 211, r: 1.2 }, { exitBar: 217, r: 1.35 },
  ];

  const eqCurve = new Array<number>(bars).fill(10_000);
  const barRet = new Array<number>(bars).fill(0);
  let eq = 10_000;
  const tradeByBar = new Map<number, number>();
  tradeRs.forEach((tr) => tradeByBar.set(tr.exitBar, tr.r));
  for (let i = 0; i < bars; i++) {
    const r = tradeByBar.get(i);
    if (r !== undefined) {
      const pct = r * 1.25;
      barRet[i] = pct;
      eq *= 1 + pct / 100;
    }
    eqCurve[i] = eq;
  }

  const fakeShadow = {
    meta: {
      strategyId: 'synthetic_test_strategy',
      strategyName: 'استراتژی آزمایش کنترل‌شده (Synthetic)',
      family: 'trend_staged' as const,
      archetypeLabelFa: 'آزمایشگاه زوال مصنوعی',
      regimeAffinity: {
        quiet_trend: 0.5,
        strong_volatile_trend: 0.5,
        calm_range: 0.5,
        choppy_high_vol: 0.5,
        transition_uncertainty: 0.5,
      },
      transitionVulnerability: 0.5,
      feeBpsPerSide: 4,
      slippageBpsPerSide: 2,
    },
    barDirection: new Int8Array(bars),
    barNotionalRatio: new Array(bars).fill(0.4),
    barNetReturnPct: barRet,
    equityCurve: eqCurve,
    trades: tradeRs.map((tr, idx) => ({
      id: `syn_${idx}`,
      strategyId: 'synthetic_test_strategy',
      direction: 'long' as const,
      signalBarIndex: tr.exitBar - 3,
      entryBarIndex: tr.exitBar - 2,
      exitBarIndex: tr.exitBar,
      signalTimeMs: candles[tr.exitBar - 3].closeTime,
      entryTimeMs: candles[tr.exitBar - 2].openTime,
      exitTimeMs: candles[tr.exitBar].closeTime,
      entryPrice: 100,
      exitPrice: 100 + tr.r,
      tpPrice: 102,
      slPrice: 99,
      exitReason: tr.r > 0 ? 'tp' : 'sl',
      grossPnlPct: tr.r * 1.3,
      costPct: 0.05,
      netPnlPct: tr.r * 1.25,
      rMultiple: tr.r,
      notionalRatio: 0.4,
    })),
    summary: {} as StrategyBenchmarkMetrics,
  };

  const res = runStrategyHealthMonitor([fakeShadow], candles, config);
  const evs = res.events;
  const normalStreakFalsePauses = evs.filter(
    (e) => e.toStatus === 'paused' && e.barIndex < 90
  ).length;
  const pauseEvent = evs.find((e) => e.toStatus === 'paused' && e.barIndex >= 90);
  const tradesToPauseAfterDecayStart = pauseEvent
    ? tradeRs.filter((tr) => tr.exitBar >= 90 && tr.exitBar <= pauseEvent.barIndex).length
    : null;
  const recoverEvent = evs.find((e) => e.toStatus === 'healthy' && e.barIndex >= 175);
  const tradesToRecover = recoverEvent
    ? tradeRs.filter((tr) => tr.exitBar >= 175 && tr.exitBar <= recoverEvent.barIndex).length
    : null;

  return {
    testMode: 'synthetic_controlled',
    disclaimerFa: 'آزمایش آزمایشگاهی کنترل‌شده (Synthetic Controlled) — صرفاً برای اعتبارسنجی واکنش Health Monitor و کاملاً مجزا از نتایج واقعی بازار.',
    normalStreakFalsePauses,
    degradationDetected: Boolean(pauseEvent),
    tradesToPauseAfterDecayStart,
    recoveredAfterPositivePhase: Boolean(recoverEvent),
    tradesToRecover,
    events: evs,
  };
}

export function summarizeRunForMultiSymbol(
  run: AdaptiveRunResult
): MultiSymbolValidationEntry {
  const ewEval = run.detectorEvaluations.find((d) => d.detectorId === 'ensemble');
  return {
    datasetId: run.summary.datasetId,
    symbol: run.summary.symbol,
    timeframe: run.summary.timeframe,
    dataTier: run.summary.dataTier,
    barsCount: run.summary.barsAnalyzed,
    hybridReturnPct: run.summary.portfolioMetrics.netReturnPct,
    hybridSharpe: run.summary.portfolioMetrics.sharpeRatio,
    hybridMaxDdPct: run.summary.portfolioMetrics.maxDrawdownPct,
    equalWeightReturnPct: run.summary.equalWeightMetrics.netReturnPct,
    bestStandaloneReturnPct: run.summary.bestStandaloneMetrics.netReturnPct,
    ewBestF1: ewEval?.f1Score ?? 0,
    ewMeanDelayBars: ewEval?.meanDetectionDelayBars ?? null,
    healthFalsePauseCount: run.healthEvents.filter((e) => e.toStatus === 'paused').length,
  };
}

export function makeAuxiliaryFeaturesForPipeline(
  auxDatasets: Array<{ datasetId: string; symbol: string; timeframe: TimeframeId; candles: Candle[] }>
): AuxAssetSeriesInput[] {
  return auxDatasets.map((d) => ({
    datasetId: d.datasetId,
    symbol: d.symbol,
    timeframe: d.timeframe,
    candles: d.candles,
  }));
}

export function inspectRawDetectorSeriesForReplay(
  features: ReturnType<typeof buildAdaptiveFeatureSeries>,
  config: AdaptiveSystemConfig['earlyWarning']
) {
  return runEarlyWarningDetectors(features, config);
}
