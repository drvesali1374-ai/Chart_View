import type {
  AdaptiveOptimizationResult,
  AdaptiveOptimizerCandidate,
  AdaptiveOptimizerScope,
  AdaptiveSystemConfig,
  EarlyWarningConfig,
  HealthMonitorConfig,
  RouterConfig,
} from '../../../types/adaptive';
import { ADAPTIVE_ALGORITHM_VERSION } from '../../../types/adaptive';
import type { PromotedStrategy } from '../../../types/discovery';
import type { Candle, ExchangeId, MarketType, TimeframeId } from '../../../types/market';
import { computeEarlyWarningSeries } from '../earlyWarning/engine';
import { evaluateEarlyWarningDetectors } from '../earlyWarning/evaluator';
import { buildAdaptiveFeatureSeries, type AuxAssetSeriesInput } from '../features/adaptiveFeatures';
import { runStrategyHealthMonitor } from '../health/healthMonitor';
import { simulateSharedPortfolio } from '../portfolio/portfolioSimulator';
import { runShadowExecutionPool } from '../portfolio/shadowEngine';
import { resolveAdaptivePoolMetas } from '../strategies/benchmarkStrategies';

/** Seeded Mulberry32 PRNG for 100% reproducible optimizer runs */
function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round(v: number, decimals = 3): number {
  const f = Math.pow(10, decimals);
  return Math.round(v * f) / f;
}

interface TrialParams {
  earlyWarning: EarlyWarningConfig;
  router: RouterConfig;
  healthMonitor: HealthMonitorConfig;
  ewDelta: Partial<EarlyWarningConfig>;
  routerDelta: Partial<RouterConfig>;
  healthDelta: Partial<HealthMonitorConfig>;
}

function sampleTrial(
  scope: AdaptiveOptimizerScope,
  base: AdaptiveSystemConfig,
  rng: () => number,
  guideBest?: TrialParams | null
): TrialParams {
  const perturbOrUniform = (center: number, lo: number, hi: number, decimals = 2) => {
    if (guideBest && rng() < 0.55) {
      const span = (hi - lo) * 0.22;
      return round(clamp(center + (rng() * 2 - 1) * span, lo, hi), decimals);
    }
    return round(lo + rng() * (hi - lo), decimals);
  };

  const ew: EarlyWarningConfig = {
    ...base.earlyWarning,
    featureWeights: { ...base.earlyWarning.featureWeights },
  };
  const ewDelta: Partial<EarlyWarningConfig> = {};

  if (scope === 'early_warning' || scope === 'joint') {
    const src = guideBest?.earlyWarning ?? base.earlyWarning;
    ew.cusumThreshold = perturbOrUniform(src.cusumThreshold, 2.8, 6.2, 2);
    ew.bocpdHazardRate = perturbOrUniform(src.bocpdHazardRate, 0.01, 0.07, 3);
    ew.pageHinkleyThreshold = perturbOrUniform(src.pageHinkleyThreshold, 3.5, 8.0, 2);
    ew.hmmStayProb = perturbOrUniform(src.hmmStayProb, 0.78, 0.94, 2);
    ew.alertThresholdElevated = perturbOrUniform(src.alertThresholdElevated, 0.44, 0.70, 2);
    ew.hysteresisExitMargin = perturbOrUniform(src.hysteresisExitMargin, 0.06, 0.16, 2);
    ew.alertThresholdWatch = round(Math.max(0.28, ew.alertThresholdElevated - 0.14), 2);
    ew.alertThresholdCritical = round(Math.min(0.88, ew.alertThresholdElevated + 0.16), 2);

    ewDelta.cusumThreshold = ew.cusumThreshold;
    ewDelta.bocpdHazardRate = ew.bocpdHazardRate;
    ewDelta.pageHinkleyThreshold = ew.pageHinkleyThreshold;
    ewDelta.hmmStayProb = ew.hmmStayProb;
    ewDelta.alertThresholdWatch = ew.alertThresholdWatch;
    ewDelta.alertThresholdElevated = ew.alertThresholdElevated;
    ewDelta.alertThresholdCritical = ew.alertThresholdCritical;
    ewDelta.hysteresisExitMargin = ew.hysteresisExitMargin;
  }

  const rt: RouterConfig = { ...base.router };
  const routerDelta: Partial<RouterConfig> = {};
  if (scope === 'router' || scope === 'joint') {
    const src = guideBest?.router ?? base.router;
    rt.allocationSmoothingAlpha = perturbOrUniform(src.allocationSmoothingAlpha, 0.10, 0.48, 2);
    rt.rebalanceEveryBars = Math.round(perturbOrUniform(src.rebalanceEveryBars, 1, 8, 0));
    rt.minRebalanceDeltaPct = perturbOrUniform(src.minRebalanceDeltaPct, 2.0, 10.0, 1);
    rt.transitionSensitivity = perturbOrUniform(src.transitionSensitivity, 0.25, 1.30, 2);
    rt.correlationPenalty = perturbOrUniform(src.correlationPenalty, 0.0, 0.75, 2);
    rt.minCashReservePct = perturbOrUniform(src.minCashReservePct, 0.04, 0.28, 2);
    rt.maxStrategyWeight = perturbOrUniform(src.maxStrategyWeight, 0.40, 0.75, 2);

    routerDelta.allocationSmoothingAlpha = rt.allocationSmoothingAlpha;
    routerDelta.rebalanceEveryBars = rt.rebalanceEveryBars;
    routerDelta.minRebalanceDeltaPct = rt.minRebalanceDeltaPct;
    routerDelta.transitionSensitivity = rt.transitionSensitivity;
    routerDelta.correlationPenalty = rt.correlationPenalty;
    routerDelta.minCashReservePct = rt.minCashReservePct;
    routerDelta.maxStrategyWeight = rt.maxStrategyWeight;
  }

  const hm: HealthMonitorConfig = { ...base.healthMonitor };
  const healthDelta: Partial<HealthMonitorConfig> = {};
  if (scope === 'health_monitor' || scope === 'joint') {
    const src = guideBest?.healthMonitor ?? base.healthMonitor;
    hm.rollingTradeWindow = Math.round(perturbOrUniform(src.rollingTradeWindow, 10, 28, 0));
    hm.minTradesForPause = Math.round(perturbOrUniform(src.minTradesForPause, 7, 16, 0));
    hm.cusumLossThreshold = perturbOrUniform(src.cusumLossThreshold, 2.8, 6.2, 2);
    hm.adwinSensitivityZ = perturbOrUniform(src.adwinSensitivityZ, 1.7, 3.0, 2);
    hm.pauseHealthThreshold = Math.round(perturbOrUniform(src.pauseHealthThreshold, 16, 36, 0));
    hm.cooldownBars = Math.round(perturbOrUniform(src.cooldownBars, 8, 36, 0));

    healthDelta.rollingTradeWindow = hm.rollingTradeWindow;
    healthDelta.minTradesForPause = hm.minTradesForPause;
    healthDelta.cusumLossThreshold = hm.cusumLossThreshold;
    healthDelta.adwinSensitivityZ = hm.adwinSensitivityZ;
    healthDelta.pauseHealthThreshold = hm.pauseHealthThreshold;
    healthDelta.cooldownBars = hm.cooldownBars;
  }

  return {
    earlyWarning: ew,
    router: rt,
    healthMonitor: hm,
    ewDelta,
    routerDelta,
    healthDelta,
  };
}

function evaluateSplitSlice(input: {
  scope: AdaptiveOptimizerScope;
  config: AdaptiveSystemConfig;
  features: ReturnType<typeof buildAdaptiveFeatureSeries>;
  shadowPool: ReturnType<typeof runShadowExecutionPool>;
  trial: TrialParams;
}) {
  const ewSeries = computeEarlyWarningSeries(input.features, input.trial.earlyWarning);
  const evals = evaluateEarlyWarningDetectors(
    input.features,
    ewSeries,
    input.trial.earlyWarning,
    input.config.changeDefinitionForEval
  );
  const ensEval = evals.find((d) => d.detectorId === 'ensemble') ?? evals[0];
  const healthRes = runStrategyHealthMonitor(
    input.shadowPool,
    input.features.candles,
    input.trial.healthMonitor
  );
  const port = simulateSharedPortfolio({
    id: 'opt_trial',
    labelFa: 'Trial',
    kind: 'proposed_router',
    candles: input.features.candles,
    timeframe: input.config.timeframe,
    initialCapital: input.config.initialCapital,
    earlyWarning: ewSeries,
    shadowPool: input.shadowPool,
    healthByStrategy: healthRes.snapshotsByStrategy,
    routerConfig: input.trial.router,
    riskGovernor: input.config.riskGovernor,
  });

  const falsePauseCount = healthRes.events.filter((e) => e.toStatus === 'paused').length;
  const ret = port.metrics.netReturnPct;
  const dd = Math.max(0.5, port.metrics.maxDrawdownPct);
  const sharpe = port.metrics.sharpeRatio;
  const turn = port.metrics.avgTurnoverPctPerDay;
  const f1 = ensEval?.f1Score ?? 0;
  const prAuc = ensEval?.prAuc ?? 0;
  const far = ensEval?.falseAlarmRatePer100Bars ?? 0;
  const delay = ensEval?.meanDetectionDelayBars ?? 10;

  let score = 0;
  if (input.scope === 'early_warning') {
    score = f1 * 55 + prAuc * 35 - far * 1.6 - delay * 0.8;
  } else if (input.scope === 'health_monitor') {
    score = ret * 1.4 + sharpe * 5.0 - dd * 1.3 - Math.max(0, falsePauseCount - 3) * 2.5;
  } else if (input.scope === 'router') {
    score = ret * 1.5 + sharpe * 6.5 - dd * 1.4 - turn * 0.08;
  } else {
    // joint objective balancing portfolio quality + detector F1 + turnover discipline
    score = ret * 1.3 + sharpe * 5.5 - dd * 1.3 + f1 * 22 - far * 0.7 - turn * 0.06;
  }

  return {
    score: Number(score.toFixed(3)),
    stats: {
      netReturnPct: port.metrics.netReturnPct,
      profitFactor: port.metrics.profitFactor,
      maxDrawdownPct: port.metrics.maxDrawdownPct,
      sharpeRatio: port.metrics.sharpeRatio,
      turnoverPctPerDay: port.metrics.avgTurnoverPctPerDay,
      ewF1: f1,
      ewPrAuc: prAuc,
      ewDelayBars: ensEval?.meanDetectionDelayBars ?? null,
      falsePauseCount,
    },
    equityCurve: port.equityCurve,
  };
}

/**
 * Multi-Scope Seeded Optimizer (A: Early Warning, B: Router, C: Health Monitor, Joint):
 * - Searches strictly on Discovery slice with Purge + Embargo boundary
 * - Evaluates Validation slice + 3-fold Walk-Forward consistency + Neighborhood Plateau Sensitivity
 * - Never touches Frozen Holdout
 * - Returns 3 distinct Pareto frontier proposals for explicit human selection (zero auto-apply!)
 */
export function runAdaptiveSystemOptimizer(input: {
  datasetId: string;
  symbol: string;
  exchange: ExchangeId;
  marketType: MarketType;
  timeframe: TimeframeId;
  rawCandles: Candle[];
  auxAssets?: AuxAssetSeriesInput[];
  promotedStrategies?: PromotedStrategy[];
  baseConfig: AdaptiveSystemConfig;
  scope: AdaptiveOptimizerScope;
  trialsCount?: number;
  seed?: number;
}): AdaptiveOptimizationResult {
  const t0 = performance.now();
  const seed = input.seed ?? input.baseConfig.randomSeed;
  const rng = createSeededRng(seed);
  const trialsRequested = Math.max(8, Math.min(36, input.trialsCount ?? 16));

  const closed = [...input.rawCandles]
    .filter((c) => c.status !== 'forming' && Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.openTime - b.openTime);

  const n = closed.length;
  const purge = Math.max(4, Math.round(input.baseConfig.purgeBars));
  const embargo = Math.max(4, Math.round(purge * 0.75));
  const discEnd = Math.floor(n * 0.6);
  const valStart = Math.min(n, discEnd + purge + embargo);
  const valEnd = Math.floor(n * 0.8);

  const discCandles = closed.slice(0, discEnd);
  const valCandles = closed.slice(valStart, valEnd);
  if (discCandles.length < 120) {
    throw new Error('داده Discovery برای اجرای بهینه‌ساز تطبیقی کافی نیست (حداقل ۱۲۰ کندل لازم است).');
  }

  // Precompute Features & Shadow Pool ONCE per split (massive speedup + identical base executions)
  const discFeatures = buildAdaptiveFeatureSeries({
    datasetId: input.datasetId,
    symbol: input.symbol,
    exchange: input.exchange,
    marketType: input.marketType,
    timeframe: input.timeframe,
    rawCandles: discCandles,
    auxAssets: input.auxAssets,
    useOrderflowIfAvailable: input.baseConfig.earlyWarning.useOrderflowIfAvailable,
    useMultiAssetIfAvailable: input.baseConfig.earlyWarning.useMultiAssetIfAvailable,
  });

  const poolMetas = resolveAdaptivePoolMetas(
    input.baseConfig.enabledStrategyIds,
    input.promotedStrategies ?? [],
    input.baseConfig.feeBpsPerSide,
    input.baseConfig.slippageBpsPerSide
  );

  const discShadow = runShadowExecutionPool({
    pool: poolMetas,
    datasetId: input.datasetId,
    symbol: input.symbol,
    exchange: input.exchange,
    marketType: input.marketType,
    timeframe: input.timeframe,
    candles: discCandles,
    initialCapital: input.baseConfig.initialCapital,
    feeBpsPerSide: input.baseConfig.feeBpsPerSide,
    slippageBpsPerSide: input.baseConfig.slippageBpsPerSide,
  });

  const hasValidation = valCandles.length >= 120;
  const valFeatures = hasValidation
    ? buildAdaptiveFeatureSeries({
        datasetId: input.datasetId,
        symbol: input.symbol,
        exchange: input.exchange,
        marketType: input.marketType,
        timeframe: input.timeframe,
        rawCandles: valCandles,
        auxAssets: input.auxAssets,
        useOrderflowIfAvailable: input.baseConfig.earlyWarning.useOrderflowIfAvailable,
        useMultiAssetIfAvailable: input.baseConfig.earlyWarning.useMultiAssetIfAvailable,
      })
    : null;
  const valShadow = hasValidation
    ? runShadowExecutionPool({
        pool: poolMetas,
        datasetId: input.datasetId,
        symbol: input.symbol,
        exchange: input.exchange,
        marketType: input.marketType,
        timeframe: input.timeframe,
        candles: valCandles,
        initialCapital: input.baseConfig.initialCapital,
        feeBpsPerSide: input.baseConfig.feeBpsPerSide,
        slippageBpsPerSide: input.baseConfig.slippageBpsPerSide,
      })
    : null;

  // Baseline score
  const baselineTrial: TrialParams = {
    earlyWarning: input.baseConfig.earlyWarning,
    router: input.baseConfig.router,
    healthMonitor: input.baseConfig.healthMonitor,
    ewDelta: {},
    routerDelta: {},
    healthDelta: {},
  };
  const baseDisc = evaluateSplitSlice({
    scope: input.scope,
    config: input.baseConfig,
    features: discFeatures,
    shadowPool: discShadow,
    trial: baselineTrial,
  });
  const baseVal =
    valFeatures && valShadow
      ? evaluateSplitSlice({
          scope: input.scope,
          config: input.baseConfig,
          features: valFeatures,
          shadowPool: valShadow,
          trial: baselineTrial,
        })
      : null;

  // Search Trials on Discovery
  let currentBestTrial: TrialParams | null = null;
  let currentBestScore = -Infinity;
  const evaluated: Array<{
    trial: TrialParams;
    disc: ReturnType<typeof evaluateSplitSlice>;
  }> = [];

  for (let i = 0; i < trialsRequested; i++) {
    const trial = sampleTrial(input.scope, input.baseConfig, rng, i >= 6 ? currentBestTrial : null);
    const disc = evaluateSplitSlice({
      scope: input.scope,
      config: input.baseConfig,
      features: discFeatures,
      shadowPool: discShadow,
      trial,
    });
    evaluated.push({ trial, disc });
    if (disc.score > currentBestScore) {
      currentBestScore = disc.score;
      currentBestTrial = trial;
    }
  }

  // Sort top Discovery trials & evaluate Validation + Plateau Sensitivity + Walk-Forward on top 6
  evaluated.sort((a, b) => b.disc.score - a.disc.score);
  const topSubset = evaluated.slice(0, Math.min(6, evaluated.length));

  const enriched: AdaptiveOptimizerCandidate[] = topSubset.map((item, idx) => {
    const val =
      valFeatures && valShadow
        ? evaluateSplitSlice({
            scope: input.scope,
            config: input.baseConfig,
            features: valFeatures,
            shadowPool: valShadow,
            trial: item.trial,
          })
        : null;

    // 3-segment chronological walk-forward consistency across Discovery equity curve
    const eq = item.disc.equityCurve;
    let wfPos = 0;
    const segLen = Math.max(10, Math.floor(eq.length / 3));
    for (let f = 0; f < 3; f++) {
      const sIdx = f * segLen;
      const eIdx = Math.min(eq.length - 1, (f + 1) * segLen - 1);
      if ((eq[eIdx] ?? eq[0]) >= (eq[sIdx] ?? eq[0])) wfPos++;
    }
    const walkForwardConsistencyPct = Math.round((wfPos / 3) * 100);

    // Neighborhood Plateau Sensitivity (+8% and -8% parameter perturbation on Discovery)
    const neighbors: TrialParams[] = [-0.08, 0.08].map((pct) => {
      const ewN = { ...item.trial.earlyWarning };
      const rtN = { ...item.trial.router };
      const hmN = { ...item.trial.healthMonitor };
      if (input.scope === 'early_warning' || input.scope === 'joint') {
        ewN.cusumThreshold = round(clamp(ewN.cusumThreshold * (1 + pct), 2.5, 6.8), 2);
      }
      if (input.scope === 'router' || input.scope === 'joint') {
        rtN.allocationSmoothingAlpha = round(clamp(rtN.allocationSmoothingAlpha * (1 + pct), 0.08, 0.55), 2);
      }
      if (input.scope === 'health_monitor' || input.scope === 'joint') {
        hmN.cusumLossThreshold = round(clamp(hmN.cusumLossThreshold * (1 + pct), 2.5, 6.8), 2);
      }
      return {
        ...item.trial,
        earlyWarning: ewN,
        router: rtN,
        healthMonitor: hmN,
      };
    });

    let passingNeighbors = 0;
    for (const nb of neighbors) {
      const nbRes = evaluateSplitSlice({
        scope: input.scope,
        config: input.baseConfig,
        features: discFeatures,
        shadowPool: discShadow,
        trial: nb,
      });
      if (nbRes.score >= item.disc.score * 0.80) passingNeighbors++;
    }
    const plateauRobustnessPct = Math.round((passingNeighbors / neighbors.length) * 100);

    return {
      trialId: `opt_${input.scope}_${idx + 1}`,
      rank: idx + 1,
      paretoRole: 'balanced_robust',
      paretoLabelFa: 'متوازن و پایدار',
      strengthsFa: `عملکرد متوازن روی Discovery (بازده ${item.disc.stats.netReturnPct}%، F1=${item.disc.stats.ewF1})`,
      tradeoffsFa: `نیازمند بررسی انطباق با Validation`,
      earlyWarningParams: item.trial.ewDelta,
      routerParams: item.trial.routerDelta,
      healthParams: item.trial.healthDelta,
      discoveryScore: item.disc.score,
      validationScore: val?.score ?? null,
      plateauRobustnessPct,
      walkForwardConsistencyPct,
      discoveryStats: item.disc.stats,
      validationStats: val
        ? {
            netReturnPct: val.stats.netReturnPct,
            profitFactor: val.stats.profitFactor,
            maxDrawdownPct: val.stats.maxDrawdownPct,
            sharpeRatio: val.stats.sharpeRatio,
            turnoverPctPerDay: val.stats.turnoverPctPerDay,
            ewF1: val.stats.ewF1,
            ewPrAuc: val.stats.ewPrAuc,
            ewDelayBars: val.stats.ewDelayBars,
          }
        : null,
    };
  });

  // Select 3 distinct Pareto options cleanly
  const pickUnique = (
    sorter: (c: AdaptiveOptimizerCandidate) => number,
    usedIds: Set<string>,
    role: AdaptiveOptimizerCandidate['paretoRole'],
    labelFa: string,
    tradeoff: string
  ): AdaptiveOptimizerCandidate => {
    const ordered = [...enriched].sort((a, b) => sorter(b) - sorter(a));
    const chosen = ordered.find((c) => !usedIds.has(c.trialId)) ?? ordered[0];
    usedIds.add(chosen.trialId);
    return {
      ...chosen,
      paretoRole: role,
      paretoLabelFa: labelFa,
      strengthsFa: `امتیاز Discovery=${chosen.discoveryScore} | پایداری فلات ${chosen.plateauRobustnessPct}% | Walk-Forward=${chosen.walkForwardConsistencyPct}%`,
      tradeoffsFa: tradeoff,
    };
  };

  const used = new Set<string>();
  const paretoCandidates: AdaptiveOptimizerCandidate[] = [];
  if (enriched.length > 0) {
    paretoCandidates.push(
      pickUnique(
        (c) => (c.validationScore ?? c.discoveryScore) * 0.6 + c.discoveryScore * 0.4 + c.plateauRobustnessPct * 0.25,
        used,
        'balanced_robust',
        'گزینه ۱: متعادل و مقاوم (Balanced Robust)',
        'بهترین تعادل بین پایداری خارج از نمونه و فلات پارامتری بدون بیش‌برازش.'
      )
    );
    paretoCandidates.push(
      pickUnique(
        (c) =>
          input.scope === 'early_warning'
            ? c.discoveryStats.ewF1 * 100 - (c.discoveryStats.ewDelayBars ?? 12) * 3
            : c.discoveryStats.netReturnPct * 2 + c.discoveryStats.sharpeRatio * 5,
        used,
        'fast_or_high_return',
        input.scope === 'early_warning' ? 'گزینه ۲: کشف سریع تغییر (Fast Detection)' : 'گزینه ۲: بیشترین بازده / شتاب',
        input.scope === 'early_warning'
          ? 'تاخیر تشخیص کمتر ولی احتمال هشدار کاذب اندکی بالاتر.'
          : 'پتانسیل بازده بالاتر در ازای نوسان یا گردش بیشتر.'
      )
    );
    paretoCandidates.push(
      pickUnique(
        (c) => -c.discoveryStats.maxDrawdownPct * 3 - c.discoveryStats.turnoverPctPerDay * 0.2 + c.discoveryStats.ewPrAuc * 20,
        used,
        'low_risk_low_false_alarm',
        'گزینه ۳: کم‌ریسک و کم‌خطا (Conservative Low-DD)',
        'کمترین افت سرمایه و گردش وزن، مناسب حفظ سرمایه در بازارهای پرآشوب.'
      )
    );
  }

  const warnings: string[] = [
    `بخش Frozen Holdout در تمام مراحل بهینه‌سازی قفل و دست‌نخورده باقی مانده است (Purge=${purge}, Embargo=${embargo}).`,
  ];
  if (!hasValidation) {
    warnings.push('بخش Validation کمتر از ۱۲۰ کندل داشت و امتیاز Validation محاسبه نشد.');
  }

  return {
    id: `aopt_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
    algorithmVersion: ADAPTIVE_ALGORITHM_VERSION,
    scope: input.scope,
    datasetId: input.datasetId,
    symbol: input.symbol,
    timeframe: input.timeframe,
    seed,
    trialsEvaluated: trialsRequested,
    purgeBars: purge,
    embargoBars: embargo,
    durationMs: Math.round(performance.now() - t0),
    baselineDiscoveryScore: baseDisc.score,
    baselineValidationScore: baseVal?.score ?? null,
    paretoCandidates,
    topTrials: enriched,
    warnings,
    createdAt: Date.now(),
  };
}
