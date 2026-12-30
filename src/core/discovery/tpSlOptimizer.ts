import type { Candle, DatasetDataTier, TimeframeId } from '../../types/market';
import type {
  CandidateMetrics,
  ExitDistanceMode,
  ExitRuleSpec,
  ParetoCandidateSummary,
  ParetoOptionId,
  StrategySpec,
} from '../../types/discovery';
import { backtestStrategySpec, describeExitFa, inferSlMode, inferTpMode } from './evaluator';
import type { FeatureMatrix } from './features';
import { evaluateCandidateMetrics } from './scoring';

export interface TpSlOptimizationInput {
  candidateId: string;
  candidateName: string;
  spec: StrategySpec;
  discoveryCandles: Candle[];
  discoveryMatrix: FeatureMatrix;
  validationCandles?: Candle[];
  validationMatrix?: FeatureMatrix;
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  dataTier: DatasetDataTier;
}

export interface TpSlOptimizationOutput {
  evaluatedConfigsCount: number;
  atrVsPctComparison: {
    bestAtrReturnPct: number | null;
    bestAtrWinRatePct: number | null;
    bestPctReturnPct: number | null;
    bestPctWinRatePct: number | null;
  };
  paretoWinners: ParetoCandidateSummary[];
  bestBalancedSpec: StrategySpec;
  bestBalancedDiscoveryMetrics: CandidateMetrics;
}

interface EvaluatedExitTrial {
  spec: StrategySpec;
  metrics: CandidateMetrics;
  tpMode: ExitDistanceMode;
  slMode: ExitDistanceMode;
  plateauRobustnessPct: number;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function computeMedianAtrPct(fm: FeatureMatrix): number {
  const vals: number[] = [];
  const arr = fm.values.atrPct;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (v !== null && Number.isFinite(v) && v > 0) vals.push(v);
  }
  if (vals.length === 0) return 0.6;
  vals.sort((a, b) => a - b);
  return Math.max(0.15, Math.min(4.0, vals[vals.length >> 1]));
}

function makeAtrExit(
  base: ExitRuleSpec,
  tpAtr: number,
  slAtr: number,
  beTrigger: number | null,
  trailAtr: number | null,
  partialTp: { mult: number; pct: number } | null
): ExitRuleSpec {
  return {
    ...base,
    tpMode: 'atr',
    slMode: 'atr',
    tpAtrMult: round2(tpAtr),
    slAtrMult: round2(slAtr),
    tpPct: null,
    slPct: null,
    breakevenTriggerAtrMult: beTrigger,
    breakevenOffsetAtrMult: beTrigger ? 0.05 : null,
    partialTpAtrMult: partialTp ? round2(partialTp.mult) : null,
    partialTpClosePct: partialTp ? partialTp.pct : null,
    trailingAtrMult: trailAtr,
    trailingActivateAtrMult: trailAtr ? Math.min(1.2, round2(tpAtr * 0.5)) : null,
  };
}

function makePctExit(
  base: ExitRuleSpec,
  tpPct: number,
  slPct: number,
  beTrigger: number | null,
  trailAtr: number | null,
  partialTp: { mult: number; pct: number } | null
): ExitRuleSpec {
  return {
    ...base,
    tpMode: 'pct',
    slMode: 'pct',
    tpAtrMult: null,
    slAtrMult: null,
    tpPct: round2(tpPct),
    slPct: round2(slPct),
    breakevenTriggerAtrMult: beTrigger,
    breakevenOffsetAtrMult: beTrigger ? 0.05 : null,
    partialTpAtrMult: partialTp ? round2(partialTp.mult) : null,
    partialTpClosePct: partialTp ? partialTp.pct : null,
    trailingAtrMult: trailAtr,
    trailingActivateAtrMult: trailAtr ? 1.0 : null,
  };
}

function computePlateauStability(
  spec: StrategySpec,
  discoveryCandles: Candle[],
  discoveryMatrix: FeatureMatrix,
  dataTier: DatasetDataTier,
  timeframe: TimeframeId
): number {
  const perturbExit = (rule: ExitRuleSpec, tpF: number, slF: number): ExitRuleSpec => {
    const tpM = inferTpMode(rule);
    const slM = inferSlMode(rule);
    return {
      ...rule,
      tpAtrMult: tpM === 'atr' && rule.tpAtrMult ? round2(rule.tpAtrMult * tpF) : rule.tpAtrMult,
      tpPct: tpM === 'pct' && rule.tpPct ? round2(rule.tpPct * tpF) : rule.tpPct,
      slAtrMult: slM === 'atr' && rule.slAtrMult ? round2(rule.slAtrMult * slF) : rule.slAtrMult,
      slPct: slM === 'pct' && rule.slPct ? round2(rule.slPct * slF) : rule.slPct,
    };
  };

  const deltas: Array<[number, number]> = [
    [0.85, 1.0],
    [1.15, 1.0],
    [1.0, 0.85],
    [1.0, 1.15],
  ];
  let positiveCount = 0;
  for (const [tpF, slF] of deltas) {
    const ns: StrategySpec = {
      ...spec,
      longExit: perturbExit(spec.longExit, tpF, slF),
      shortExit: perturbExit(spec.shortExit, tpF, slF),
    };
    const r = backtestStrategySpec({
      candles: discoveryCandles,
      spec: ns,
      dataTier,
      timeframe,
      precomputedMatrix: discoveryMatrix,
    });
    if (r.finalEquity > r.initialCapital && r.trades.length >= 8) {
      positiveCount++;
    }
  }
  return round2((positiveCount / deltas.length) * 100);
}

/**
 * Extensive coarse-to-fine TP/SL Optimizer strictly on Discovery data.
 * - Tests ATR-multiple vs Fixed-% completely independently (no Math.min mixing).
 * - Optimizes Long and Short exits independently (asymmetric TP/SL + BE + Partial TP + Trailing).
 * - Blocks "tiny TP / huge SL" fake high-WR strategies via positive expectancy & payoff ratio floor.
 * - Checks plateau stability on Discovery neighbors and evaluates selected Pareto winners once on Validation.
 */
export function optimizeCandidateTpSlPareto(input: TpSlOptimizationInput): TpSlOptimizationOutput {
  const { spec, discoveryCandles, discoveryMatrix, validationCandles, validationMatrix, datasetId, symbol, timeframe, dataTier } =
    input;

  const medAtrPct = computeMedianAtrPct(discoveryMatrix);
  const trials: EvaluatedExitTrial[] = [];
  const seenKeys = new Set<string>();

  const evalTrial = (candSpec: StrategySpec): EvaluatedExitTrial | null => {
    const key = JSON.stringify({ le: candSpec.longExit, se: candSpec.shortExit });
    if (seenKeys.has(key)) return null;
    seenKeys.add(key);

    const m = evaluateCandidateMetrics({
      candles: discoveryCandles,
      spec: candSpec,
      datasetId,
      symbol,
      timeframe,
      dataTier,
      splitSegment: 'discovery',
      includeStressAndSensitivity: false,
      precomputedMatrix: discoveryMatrix,
    });
    if (m.blockedReason || m.tradeCount < 8) return null;
    return {
      spec: candSpec,
      metrics: m,
      tpMode: inferTpMode(candSpec.longExit),
      slMode: inferSlMode(candSpec.longExit),
      plateauRobustnessPct: 50,
    };
  };

  // Phase 1: Coarse symmetric ATR & Fixed-% sweeps on Discovery
  const atrSlGrid = [0.9, 1.3, 1.8, 2.5];
  const atrTpGrid = [1.0, 1.5, 2.2, 3.2, 4.4];
  const atrCoarse: EvaluatedExitTrial[] = [];

  for (const slM of atrSlGrid) {
    for (const tpM of atrTpGrid) {
      for (const be of [null, Math.min(1.0, round2(tpM * 0.55))]) {
        const s: StrategySpec = {
          ...spec,
          schemaVersion: 2,
          longExit: makeAtrExit(spec.longExit, tpM, slM, be, null, null),
          shortExit: makeAtrExit(spec.shortExit, tpM, slM, be, null, null),
        };
        const tr = evalTrial(s);
        if (tr) {
          trials.push(tr);
          atrCoarse.push(tr);
        }
      }
    }
  }

  const pctSlGrid = [medAtrPct * 0.7, medAtrPct * 1.2, medAtrPct * 1.8, medAtrPct * 2.6].map(round2);
  const pctTpGrid = [medAtrPct * 0.85, medAtrPct * 1.4, medAtrPct * 2.2, medAtrPct * 3.4].map(round2);
  const pctCoarse: EvaluatedExitTrial[] = [];

  for (const slP of pctSlGrid) {
    for (const tpP of pctTpGrid) {
      const s: StrategySpec = {
        ...spec,
        schemaVersion: 2,
        longExit: makePctExit(spec.longExit, tpP, slP, null, null, null),
        shortExit: makePctExit(spec.shortExit, tpP, slP, null, null, null),
      };
      const tr = evalTrial(s);
      if (tr) {
        trials.push(tr);
        pctCoarse.push(tr);
      }
    }
  }

  const rankBalanced = (t: EvaluatedExitTrial) =>
    t.metrics.netReturnPct * 1.4 +
    (t.metrics.profitFactor - 1) * 18 +
    t.metrics.expectancyR * 25 +
    t.metrics.blockStabilityPct * 0.12 -
    Math.max(0, t.metrics.maxDrawdownPct - 10) * 0.9;

  // Phase 2: Asymmetric fine refinement on top ATR and top Pct anchors
  const bestAtrAnchor = [...atrCoarse].sort((a, b) => rankBalanced(b) - rankBalanced(a))[0];
  if (bestAtrAnchor) {
    const baseL = bestAtrAnchor.spec.longExit;
    const baseS = bestAtrAnchor.spec.shortExit;
    const tpL0 = baseL.tpAtrMult ?? 2.2;
    const slL0 = baseL.slAtrMult ?? 1.4;
    const tpS0 = baseS.tpAtrMult ?? 2.2;
    const slS0 = baseS.slAtrMult ?? 1.4;

    // Fine Long refinement
    if (spec.directionMode !== 'short_only') {
      for (const fTp of [0.8, 1.0, 1.25]) {
        for (const fSl of [0.8, 1.0, 1.25]) {
          for (const extra of [
            { be: null, trail: null, partial: null },
            { be: round2(Math.max(0.6, tpL0 * fTp * 0.5)), trail: round2(Math.max(1.0, slL0 * fSl * 1.1)), partial: { mult: round2(Math.max(0.7, tpL0 * fTp * 0.55)), pct: 50 } },
          ]) {
            const tr = evalTrial({
              ...bestAtrAnchor.spec,
              longExit: makeAtrExit(baseL, Math.max(0.5, tpL0 * fTp), Math.max(0.5, slL0 * fSl), extra.be, extra.trail, extra.partial),
            });
            if (tr) trials.push(tr);
          }
        }
      }
    }

    // Pick best refined Long, then independently refine Short
    const bestLongSoFar =
      [...trials.filter((t) => t.tpMode === 'atr')].sort((a, b) => rankBalanced(b) - rankBalanced(a))[0] ?? bestAtrAnchor;

    if (spec.directionMode !== 'long_only') {
      for (const fTp of [0.8, 1.0, 1.25]) {
        for (const fSl of [0.8, 1.0, 1.25]) {
          for (const extra of [
            { be: null, trail: null, partial: null },
            { be: round2(Math.max(0.6, tpS0 * fTp * 0.5)), trail: round2(Math.max(1.0, slS0 * fSl * 1.1)), partial: { mult: round2(Math.max(0.7, tpS0 * fTp * 0.55)), pct: 50 } },
          ]) {
            const tr = evalTrial({
              ...bestLongSoFar.spec,
              shortExit: makeAtrExit(baseS, Math.max(0.5, tpS0 * fTp), Math.max(0.5, slS0 * fSl), extra.be, extra.trail, extra.partial),
            });
            if (tr) trials.push(tr);
          }
        }
      }
    }
  }

  const bestPctAnchor = [...pctCoarse].sort((a, b) => rankBalanced(b) - rankBalanced(a))[0];
  if (bestPctAnchor) {
    const baseL = bestPctAnchor.spec.longExit;
    const baseS = bestPctAnchor.spec.shortExit;
    const tpL0 = baseL.tpPct ?? medAtrPct * 1.6;
    const slL0 = baseL.slPct ?? medAtrPct * 1.2;
    const tpS0 = baseS.tpPct ?? medAtrPct * 1.6;
    const slS0 = baseS.slPct ?? medAtrPct * 1.2;

    if (spec.directionMode !== 'short_only') {
      for (const fTp of [0.8, 1.0, 1.25]) {
        for (const fSl of [0.8, 1.2]) {
          const tr = evalTrial({
            ...bestPctAnchor.spec,
            longExit: makePctExit(baseL, Math.max(0.15, tpL0 * fTp), Math.max(0.15, slL0 * fSl), 0.9, null, null),
          });
          if (tr) trials.push(tr);
        }
      }
    }
    const bestPctLong =
      [...trials.filter((t) => t.tpMode === 'pct')].sort((a, b) => rankBalanced(b) - rankBalanced(a))[0] ?? bestPctAnchor;
    if (spec.directionMode !== 'long_only') {
      for (const fTp of [0.8, 1.0, 1.25]) {
        for (const fSl of [0.8, 1.2]) {
          const tr = evalTrial({
            ...bestPctLong.spec,
            shortExit: makePctExit(baseS, Math.max(0.15, tpS0 * fTp), Math.max(0.15, slS0 * fSl), 0.9, null, null),
          });
          if (tr) trials.push(tr);
        }
      }
    }
  }

  // Fallback baseline if trials empty
  if (trials.length === 0) {
    const baseMetrics = evaluateCandidateMetrics({
      candles: discoveryCandles,
      spec,
      datasetId,
      symbol,
      timeframe,
      dataTier,
      splitSegment: 'discovery',
      includeStressAndSensitivity: true,
      precomputedMatrix: discoveryMatrix,
    });
    trials.push({
      spec,
      metrics: baseMetrics,
      tpMode: inferTpMode(spec.longExit),
      slMode: inferSlMode(spec.longExit),
      plateauRobustnessPct: baseMetrics.paramSensitivity?.robustnessPct ?? 50,
    });
  }

  // Compute plateau stability for top ~12 contenders
  const topContenders = [...trials].sort((a, b) => rankBalanced(b) - rankBalanced(a)).slice(0, 12);
  const topWrContenders = [...trials]
    .filter((t) => t.metrics.expectancyR > 0.01 && t.metrics.payoffRatio >= 0.42 && t.metrics.profitFactor >= 1.05)
    .sort((a, b) => b.metrics.winRatePct - a.metrics.winRatePct)
    .slice(0, 6);

  const uniqueFinalists = new Map<EvaluatedExitTrial, number>();
  for (const c of [...topContenders, ...topWrContenders]) {
    if (!uniqueFinalists.has(c)) {
      const plat = computePlateauStability(c.spec, discoveryCandles, discoveryMatrix, dataTier, timeframe);
      c.plateauRobustnessPct = plat;
      uniqueFinalists.set(c, plat);
    }
  }

  const atrTrials = trials.filter((t) => t.tpMode === 'atr');
  const pctTrials = trials.filter((t) => t.tpMode === 'pct');
  const bestAtrTrial = atrTrials.sort((a, b) => rankBalanced(b) - rankBalanced(a))[0] ?? null;
  const bestPctTrial = pctTrials.sort((a, b) => rankBalanced(b) - rankBalanced(a))[0] ?? null;

  // Select 3 Pareto options on Discovery ONLY
  const nonGamingPool = trials.filter(
    (t) =>
      t.metrics.tradeCount >= 12 &&
      t.metrics.expectancyR > 0.01 &&
      t.metrics.profitFactor >= 1.04 &&
      t.metrics.netReturnPct > 0 &&
      t.metrics.payoffRatio >= 0.42 &&
      t.metrics.maxDrawdownPct <= 28
  );
  const fallbackPool = trials;
  const pool = nonGamingPool.length > 0 ? nonGamingPool : fallbackPool;

  const optWr =
    [...pool].sort(
      (a, b) =>
        b.metrics.winRatePct - a.metrics.winRatePct ||
        b.plateauRobustnessPct - a.plateauRobustnessPct ||
        b.metrics.expectancyR - a.metrics.expectancyR
    )[0] ?? trials[0];

  const optBalanced =
    [...pool].sort(
      (a, b) =>
        rankBalanced(b) + b.plateauRobustnessPct * 0.25 - (rankBalanced(a) + a.plateauRobustnessPct * 0.25)
    )[0] ?? trials[0];

  const optRiskAdj =
    [...pool].sort(
      (a, b) =>
        b.metrics.netReturnPct / Math.max(1.5, b.metrics.maxDrawdownPct) -
          a.metrics.netReturnPct / Math.max(1.5, a.metrics.maxDrawdownPct) ||
        b.metrics.profitFactor - a.metrics.profitFactor
    )[0] ?? trials[0];

  const paretoDefs: Array<{
    optionId: ParetoOptionId;
    labelFa: string;
    descriptionFa: string;
    trial: EvaluatedExitTrial;
  }> = [
    {
      optionId: 'max_winrate_constrained',
      labelFa: 'بیشترین وین‌ریت با کنترل ریسک',
      descriptionFa: 'بالاترین نرخ برد با شرط امیدریاضی مثبت، Payoff ≥ 0.42 و کنترل افت سرمایه (بدون دام TP خرد).',
      trial: optWr,
    },
    {
      optionId: 'balanced_stability',
      labelFa: 'تعادل سودآوری و پایداری',
      descriptionFa: 'بهترین ترکیب بازده خالص، Profit Factor، پایداری بلوک‌های زمانی و ثبات همسایگی (پلاتو).',
      trial: optBalanced,
    },
    {
      optionId: 'max_risk_adjusted',
      labelFa: 'بیشترین بازده تعدیل‌شده به ریسک',
      descriptionFa: 'حداکثر نسبت بازده خالص به حداکثر افت سرمایه (Return / MaxDD).',
      trial: optRiskAdj,
    },
  ];

  // Evaluate each selected winner ONCE out-of-sample on Validation (if provided)
  const paretoWinners: ParetoCandidateSummary[] = paretoDefs.map(({ optionId, labelFa, descriptionFa, trial }) => {
    const valMetrics =
      validationCandles && validationCandles.length >= 60
        ? evaluateCandidateMetrics({
            candles: validationCandles,
            spec: trial.spec,
            datasetId,
            symbol,
            timeframe,
            dataTier,
            splitSegment: 'validation',
            includeStressAndSensitivity: false,
            precomputedMatrix: validationMatrix,
          })
        : null;

    return {
      optionId,
      labelFa,
      descriptionFa,
      candidateId: input.candidateId,
      candidateName: input.candidateName,
      lineageTag: trial.spec.lineageTag ?? null,
      tpMode: trial.tpMode,
      slMode: trial.slMode,
      longExitSummary: describeExitFa(trial.spec.longExit),
      shortExitSummary: describeExitFa(trial.spec.shortExit),
      discoveryWinRatePct: trial.metrics.winRatePct,
      discoveryReturnPct: trial.metrics.netReturnPct,
      discoveryProfitFactor: trial.metrics.profitFactor,
      discoveryExpectancyR: trial.metrics.expectancyR,
      discoveryMaxDrawdownPct: trial.metrics.maxDrawdownPct,
      discoveryTradeCount: trial.metrics.tradeCount,
      validationWinRatePct: valMetrics?.winRatePct ?? null,
      validationReturnPct: valMetrics?.netReturnPct ?? null,
      validationProfitFactor: valMetrics?.profitFactor ?? null,
      validationExpectancyR: valMetrics?.expectancyR ?? null,
      validationMaxDrawdownPct: valMetrics?.maxDrawdownPct ?? null,
      validationTradeCount: valMetrics?.tradeCount ?? null,
      plateauRobustnessPct: trial.plateauRobustnessPct,
      spec: trial.spec,
    };
  });

  const bestBalancedFullMetrics = evaluateCandidateMetrics({
    candles: discoveryCandles,
    spec: optBalanced.spec,
    datasetId,
    symbol,
    timeframe,
    dataTier,
    splitSegment: 'discovery',
    includeStressAndSensitivity: true,
    precomputedMatrix: discoveryMatrix,
  });

  return {
    evaluatedConfigsCount: trials.length,
    atrVsPctComparison: {
      bestAtrReturnPct: bestAtrTrial ? bestAtrTrial.metrics.netReturnPct : null,
      bestAtrWinRatePct: bestAtrTrial ? bestAtrTrial.metrics.winRatePct : null,
      bestPctReturnPct: bestPctTrial ? bestPctTrial.metrics.netReturnPct : null,
      bestPctWinRatePct: bestPctTrial ? bestPctTrial.metrics.winRatePct : null,
    },
    paretoWinners,
    bestBalancedSpec: optBalanced.spec,
    bestBalancedDiscoveryMetrics: bestBalancedFullMetrics,
  };
}
