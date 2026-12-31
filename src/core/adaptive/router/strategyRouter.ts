import type { Candle } from '../../../types/market';
import type {
  AdaptiveRegimeId,
  EarlyWarningPoint,
  RiskGovernorConfig,
  RouterConfig,
  RouterPoint,
  ShadowStrategySeries,
  ShadowTradeRecord,
  StrategyHealthSnapshot,
} from '../../../types/adaptive';
import { applyRiskGovernorToWeights } from '../portfolio/riskGovernor';

const REGIMES: AdaptiveRegimeId[] = [
  'quiet_trend',
  'strong_volatile_trend',
  'calm_range',
  'choppy_high_vol',
  'transition_uncertainty',
];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function causalPairwiseCorrelation(
  seriesA: number[],
  seriesB: number[],
  endIdxInclusive: number,
  window = 72
): number {
  const start = Math.max(0, endIdxInclusive - window + 1);
  const len = endIdxInclusive - start + 1;
  if (len < 20) return 0;
  let sa = 0;
  let sb = 0;
  for (let i = start; i <= endIdxInclusive; i++) {
    sa += seriesA[i] ?? 0;
    sb += seriesB[i] ?? 0;
  }
  const ma = sa / len;
  const mb = sb / len;
  let cov = 0;
  let va = 0;
  let vb = 0;
  for (let i = start; i <= endIdxInclusive; i++) {
    const da = (seriesA[i] ?? 0) - ma;
    const db = (seriesB[i] ?? 0) - mb;
    cov += da * db;
    va += da * da;
    vb += db * db;
  }
  const denom = Math.sqrt(va * vb);
  return denom > 1e-12 ? clamp(cov / denom, -1, 1) : 0;
}

export interface RouterSimulationContext {
  candles: Candle[];
  earlyWarning: EarlyWarningPoint[];
  shadowPool: ShadowStrategySeries[];
  healthByStrategy: Record<string, StrategyHealthSnapshot[]>;
  config: RouterConfig;
  riskGovernor: RiskGovernorConfig;
  bypassHealthMonitor?: boolean;
  /** Optional external portfolio drawdown provider callback per bar when run inside feedback loop */
  getPortfolioDrawdownAtBar?: (
    barIdx: number,
    prevWeights: Record<string, number>,
    prevRebalanceCostPct: number
  ) => number;
}

/**
 * Computes strictly causal bar-by-bar allocation decisions for any selected RouterMethodId.
 * Also supports `bypassHealthMonitor: true` for exact portfolio ablation audit.
 */
export function runStrategyRouterDecisions(ctx: RouterSimulationContext): {
  points: RouterPoint[];
  finalReturnCorrelation: Record<string, Record<string, number>>;
} {
  const n = ctx.candles.length;
  const m = ctx.shadowPool.length;
  const points: RouterPoint[] = new Array(n);
  let lastRebalanceCostPct = 0;

  // Conditional regime x strategy causal Bayesian empirical edge tracker
  const regimeCondSumR = new Map<string, Record<AdaptiveRegimeId, number>>();
  const regimeCondCount = new Map<string, Record<AdaptiveRegimeId, number>>();
  const exitsByBar = new Map<number, ShadowTradeRecord[]>();

  for (const s of ctx.shadowPool) {
    const sumRec = {} as Record<AdaptiveRegimeId, number>;
    const cntRec = {} as Record<AdaptiveRegimeId, number>;
    for (const r of REGIMES) {
      sumRec[r] = s.meta.regimeAffinity[r] * 0.45 - 0.1; // weak structural prior
      cntRec[r] = 2.0; // pseudo-count prior weight = 2 trades
    }
    regimeCondSumR.set(s.meta.strategyId, sumRec);
    regimeCondCount.set(s.meta.strategyId, cntRec);

    for (const tr of s.trades) {
      const arr = exitsByBar.get(tr.exitBarIndex) ?? [];
      arr.push(tr);
      exitsByBar.set(tr.exitBarIndex, arr);
    }
  }

  // Initial uniform equal weights within reserve floor
  const initActive = Math.max(0.1, 1 - ctx.config.minCashReservePct);
  let prevWeights: Record<string, number> = {};
  const hedgeWeights: Record<string, number> = {};
  for (const s of ctx.shadowPool) {
    prevWeights[s.meta.strategyId] = m > 0 ? initActive / m : 0;
    hedgeWeights[s.meta.strategyId] = m > 0 ? 1 / m : 0;
  }

  let runningDdPct = 0;

  for (let t = 0; t < n; t++) {
    const ew = ctx.earlyWarning[t];
    const closedAtT = exitsByBar.get(t);

    // Causal posterior update from trades closing at bar t (using regime at their entryBarIndex)
    if (closedAtT) {
      for (const tr of closedAtT) {
        const entryRegime = ctx.earlyWarning[Math.max(0, Math.min(n - 1, tr.entryBarIndex))]?.regime ?? 'calm_range';
        const sumRec = regimeCondSumR.get(tr.strategyId);
        const cntRec = regimeCondCount.get(tr.strategyId);
        if (sumRec && cntRec) {
          sumRec[entryRegime] += clamp(tr.rMultiple, -3, 4);
          cntRec[entryRegime] += 1;
        }
      }
    }

    // Online Hedge multiplicative update using strictly prior bar return
    if (t > 0 && m > 0) {
      const eta = clamp(ctx.config.hedgeLearningRate, 0.02, 0.6);
      let hSum = 0;
      for (const s of ctx.shadowPool) {
        const sid = s.meta.strategyId;
        const rPrev = clamp(s.barNetReturnPct[t - 1] ?? 0, -4, 4) / 100;
        const mult = Math.exp(eta * rPrev * 18);
        hedgeWeights[sid] = Math.max(1e-4, hedgeWeights[sid] * mult);
        hSum += hedgeWeights[sid];
      }
      if (hSum > 0) {
        for (const s of ctx.shadowPool) {
          hedgeWeights[s.meta.strategyId] /= hSum;
        }
      }
    }

    const expectedEdgeByStrategy: Record<string, number> = {};
    const healthMultiplierByStrategy: Record<string, number> = {};
    const regimeContributionByStrategy: Record<string, number> = {};

    // Compute causal pairwise correlation penalty multiplier per strategy
    const corrPenaltyMult: Record<string, number> = {};
    if (ctx.config.correlationPenalty > 0 && m >= 2 && t >= 40) {
      for (let i = 0; i < m; i++) {
        const si = ctx.shadowPool[i];
        let maxPosCorr = 0;
        for (let j = 0; j < m; j++) {
          if (i === j) continue;
          const sj = ctx.shadowPool[j];
          const c = causalPairwiseCorrelation(si.barNetReturnPct, sj.barNetReturnPct, t - 1, 72);
          if (c > 0.55) {
            const wj = prevWeights[sj.meta.strategyId] ?? 0;
            maxPosCorr = Math.max(maxPosCorr, (c - 0.55) * wj * 2.2);
          }
        }
        corrPenaltyMult[si.meta.strategyId] = clamp(1 - ctx.config.correlationPenalty * maxPosCorr, 0.55, 1);
      }
    } else {
      for (const s of ctx.shadowPool) corrPenaltyMult[s.meta.strategyId] = 1;
    }

    for (const s of ctx.shadowPool) {
      const sid = s.meta.strategyId;
      const sumRec = regimeCondSumR.get(sid)!;
      const cntRec = regimeCondCount.get(sid)!;

      // Expected R edge across causal regime probability vector E[edge | probs_t]
      let expEdgeR = 0;
      let regAff = 0;
      for (const r of REGIMES) {
        const pR = ew.regimeProbabilities[r] ?? 0;
        const postMeanR = sumRec[r] / Math.max(1, cntRec[r]);
        expEdgeR += pR * postMeanR;
        regAff += pR * s.meta.regimeAffinity[r];
      }
      expectedEdgeByStrategy[sid] = Number(expEdgeR.toFixed(4));
      regimeContributionByStrategy[sid] = Number(regAff.toFixed(4));

      const hSnap = ctx.healthByStrategy[sid]?.[t];
      healthMultiplierByStrategy[sid] = ctx.bypassHealthMonitor ? 1.0 : (hSnap?.weightMultiplier ?? 1.0);
    }

    // Check rebalance cadence (bar 0 always initializes; afterwards every rebalanceEveryBars)
    const shouldEvaluateRebalance =
      t === 0 || t % Math.max(1, Math.round(ctx.config.rebalanceEveryBars)) === 0;

    let candidateWeights: Record<string, number> = { ...prevWeights };
    let reasonFa = 'نگهداری ترکیب فعلی در پنجره تثبیت';

    if (shouldEvaluateRebalance && m > 0) {
      const rawTarget: Record<string, number> = {};
      const method = ctx.config.method;
      const cashFloor = clamp(ctx.config.minCashReservePct, 0, 0.6);
      const unc = ew.changeProbability;
      const transitionScale = clamp(1 - ctx.config.transitionSensitivity * Math.max(0, unc - 0.35), 0.15, 1.05);

      if (method === 'equal_fixed_weight') {
        const each = (1 - cashFloor) / m;
        for (const s of ctx.shadowPool) rawTarget[s.meta.strategyId] = each;
        reasonFa = 'تخصیص یکسان ثابت بین استراتژی‌ها';
      } else if (method === 'simple_regime_switch') {
        let bestSid = ctx.shadowPool[0].meta.strategyId;
        let bestAff = -Infinity;
        for (const s of ctx.shadowPool) {
          const aff = s.meta.regimeAffinity[ew.regime] * healthMultiplierByStrategy[s.meta.strategyId];
          if (aff > bestAff) {
            bestAff = aff;
            bestSid = s.meta.strategyId;
          }
        }
        for (const s of ctx.shadowPool) {
          rawTarget[s.meta.strategyId] = s.meta.strategyId === bestSid ? 1 - cashFloor : 0;
        }
        reasonFa = `سوئیچ گسسته به استراتژی غالب رژیم ${ew.regime}`;
      } else if (method === 'health_weighted') {
        for (const s of ctx.shadowPool) {
          const sid = s.meta.strategyId;
          const hScore = ctx.healthByStrategy[sid]?.[t]?.healthScore ?? 70;
          rawTarget[sid] = Math.max(0.02, hScore / 100) * healthMultiplierByStrategy[sid];
        }
        reasonFa = 'وزن‌دهی متناسب با امتیاز سلامت استراتژی‌ها';
      } else if (method === 'probability_based') {
        for (const s of ctx.shadowPool) {
          const sid = s.meta.strategyId;
          rawTarget[sid] = Math.max(0.02, regimeContributionByStrategy[sid]);
        }
        reasonFa = 'تخصیص احتمالاتی بر اساس توزیع رژیم HMM';
      } else if (method === 'softmax_edge') {
        const temp = Math.max(0.2, ctx.config.softmaxTemperature);
        for (const s of ctx.shadowPool) {
          const sid = s.meta.strategyId;
          const edge = expectedEdgeByStrategy[sid];
          rawTarget[sid] = Math.exp(clamp(edge / temp, -4, 4)) * healthMultiplierByStrategy[sid];
        }
        reasonFa = 'تخصیص Softmax بر پایه امیدریاضی شرطی R';
      } else if (method === 'online_hedge') {
        for (const s of ctx.shadowPool) {
          const sid = s.meta.strategyId;
          rawTarget[sid] = hedgeWeights[sid] * healthMultiplierByStrategy[sid];
        }
        reasonFa = 'ترکیب ضرایب آنلاین Hedge بر مبنای بازده اخیر';
      } else {
        // hybrid_transition_aware (Proposed Architecture)
        for (const s of ctx.shadowPool) {
          const sid = s.meta.strategyId;
          const edgePos = Math.max(0.05, 0.45 + expectedEdgeByStrategy[sid] - ctx.config.minEdgeThresholdR);
          const regScore = Math.max(0.08, regimeContributionByStrategy[sid]);
          const hMult = healthMultiplierByStrategy[sid];
          const hedgeMix = 0.72 + 0.56 * hedgeWeights[sid] * m;
          const vulnDamp = clamp(
            1 - ctx.config.transitionSensitivity * unc * s.meta.transitionVulnerability,
            0.20,
            1.0
          );
          const corrM = corrPenaltyMult[sid] ?? 1;
          rawTarget[sid] = edgePos * regScore * hMult * hedgeMix * vulnDamp * corrM;
        }
        reasonFa =
          unc >= 0.62
            ? `کاهش تدریجی مواجهه به‌دلیل هشدار گذار (${Math.round(unc * 100)}%) و تعدیل با سلامت/همبستگی`
            : `تخصیص ترکیبی بر اساس امیدریاضی شرطی رژیم، سلامت و جریمه همبستگی`;
      }

      // Normalize active budget considering transition defensive cash expansion for hybrid method
      const extraTransitionCash =
        method === 'hybrid_transition_aware'
          ? clamp((1 - transitionScale) * 0.35, 0, 0.42)
          : 0;
      const targetActiveBudget = clamp(1 - cashFloor - extraTransitionCash, 0.15, 1.0);

      // Apply min/max strategy caps BEFORE smoothing
      let rawSum = 0;
      for (const sid of Object.keys(rawTarget)) rawSum += Math.max(0, rawTarget[sid]);
      const normalizedTarget: Record<string, number> = {};
      if (rawSum > 1e-8) {
        for (const sid of Object.keys(rawTarget)) {
          const pausedZero =
            method !== 'equal_fixed_weight' &&
            healthMultiplierByStrategy[sid] === 0 &&
            !ctx.bypassHealthMonitor;
          const w = pausedZero
            ? 0
            : clamp(
                (Math.max(0, rawTarget[sid]) / rawSum) * targetActiveBudget,
                method === 'simple_regime_switch' ? 0 : ctx.config.minStrategyWeight * (healthMultiplierByStrategy[sid] < 1 ? 0.5 : 1),
                ctx.config.maxStrategyWeight
              );
          normalizedTarget[sid] = w;
        }
      } else {
        for (const sid of Object.keys(rawTarget)) normalizedTarget[sid] = 0;
      }

      // Re-normalize if capped sum exceeded targetActiveBudget
      const capSum = Object.values(normalizedTarget).reduce((a, b) => a + b, 0);
      if (capSum > targetActiveBudget && capSum > 1e-8) {
        const k = targetActiveBudget / capSum;
        for (const sid of Object.keys(normalizedTarget)) normalizedTarget[sid] *= k;
      }

      // EMA Allocation Smoothing (bypass smoothing for discrete equal_fixed_weight)
      const alpha =
        method === 'equal_fixed_weight'
          ? 1.0
          : method === 'simple_regime_switch'
            ? Math.max(0.65, ctx.config.allocationSmoothingAlpha)
            : clamp(ctx.config.allocationSmoothingAlpha, 0.05, 1.0);

      const smoothed: Record<string, number> = {};
      let rawTurnover = 0;
      for (const s of ctx.shadowPool) {
        const sid = s.meta.strategyId;
        const wNext = t === 0 ? normalizedTarget[sid] : prevWeights[sid] * (1 - alpha) + normalizedTarget[sid] * alpha;
        smoothed[sid] = wNext;
        rawTurnover += Math.abs(wNext - prevWeights[sid]);
      }

      // Rebalance deadband hysteresis (always rebalance on t===0 or if RiskGovernor forces throttle)
      const deltaPct = rawTurnover * 100;
      if (t === 0 || method === 'equal_fixed_weight' || deltaPct >= ctx.config.minRebalanceDeltaPct) {
        candidateWeights = smoothed;
      } else {
        candidateWeights = { ...prevWeights };
        reasonFa = `در باند هیسترزیس تغییر وزن (${deltaPct.toFixed(1)}% < ${ctx.config.minRebalanceDeltaPct}%)؛ بدون جابجایی پرهزینه`;
      }
    }

    if (ctx.getPortfolioDrawdownAtBar) {
      runningDdPct = ctx.getPortfolioDrawdownAtBar(t, prevWeights, lastRebalanceCostPct);
    } else if (t > 0) {
      // Causal equity proxy for router when run standalone
      let weightedRet = 0;
      for (const s of ctx.shadowPool) {
        weightedRet += (prevWeights[s.meta.strategyId] ?? 0) * ((s.barNetReturnPct[t - 1] ?? 0) / 100);
      }
      runningDdPct = weightedRet < 0 ? Math.min(25, runningDdPct + Math.abs(weightedRet) * 100) : Math.max(0, runningDdPct - weightedRet * 100);
    }

    // Apply Portfolio RiskGovernor constraints cleanly on rebalance steps or emergency drawdown breaches
    // (avoiding bar-by-bar ping-pong churn between transition spikes and rebalance windows)
    const emergencyDd = runningDdPct >= ctx.riskGovernor.maxPortfolioDrawdownPct;
    const isPassiveEqual = ctx.config.method === 'equal_fixed_weight';
    let finalWeights = candidateWeights;
    let governorClamped = false;
    let governorReasonFa: string | null = null;

    if (shouldEvaluateRebalance || emergencyDd) {
      const directionsByStrategy: Record<string, number> = {};
      for (const s of ctx.shadowPool) {
        directionsByStrategy[s.meta.strategyId] = s.barDirection[t] ?? 0;
      }

      const govConfig = isPassiveEqual
        ? { ...ctx.riskGovernor, noTradeTransitionThreshold: 99, maxPortfolioDrawdownPct: 99, hardStopDrawdownPct: 99 }
        : ctx.riskGovernor;

      const gov = applyRiskGovernorToWeights({
        weights: candidateWeights,
        prevWeights,
        directionsByStrategy,
        earlyWarning: ew,
        currentPortfolioDrawdownPct: runningDdPct,
        config: govConfig,
      });
      finalWeights = gov.adjustedWeights;
      governorClamped = gov.clamped;
      governorReasonFa = gov.reasonFa;
    }
    let totalUsed = 0;
    let grossDir = 0;
    let netDir = 0;
    let turnover = 0;
    for (const s of ctx.shadowPool) {
      const sid = s.meta.strategyId;
      const w = finalWeights[sid] ?? 0;
      totalUsed += w;
      const dir = s.barDirection[t] ?? 0;
      grossDir += w * Math.abs(dir);
      netDir += w * dir;
      turnover += t === 0 ? 0 : Math.abs(w - (prevWeights[sid] ?? 0));
    }

    const turnoverPct = Number((turnover * 100).toFixed(2));
    const rebalanceCostPct = Number(((turnover * ctx.config.turnoverCostBps) / 100).toFixed(5));
    lastRebalanceCostPct = rebalanceCostPct;
    const cashWeight = Number(Math.max(0, 1 - totalUsed).toFixed(4));

    points[t] = {
      barIndex: t,
      timeMs: ctx.candles[t].closeTime,
      weights: finalWeights,
      cashWeight,
      expectedEdgeByStrategy,
      healthMultiplierByStrategy,
      regimeContributionByStrategy,
      grossExposurePct: Number((grossDir * 100).toFixed(2)),
      netExposurePct: Number((netDir * 100).toFixed(2)),
      turnoverPct,
      rebalanceCostPct,
      riskUtilizationPct: Number(
        clamp((totalUsed / Math.max(0.01, ctx.riskGovernor.maxPortfolioExposurePct / 100)) * 100, 0, 100).toFixed(1)
      ),
      governorClamped,
      governorReasonFa,
      reasonForAllocationChangeFa: governorClamped && governorReasonFa ? governorReasonFa : reasonFa,
    };

    prevWeights = finalWeights;
  }

  // Final causal pairwise return correlation matrix across full evaluated series
  const finalReturnCorrelation: Record<string, Record<string, number>> = {};
  for (let i = 0; i < m; i++) {
    const si = ctx.shadowPool[i];
    finalReturnCorrelation[si.meta.strategyId] = {};
    for (let j = 0; j < m; j++) {
      const sj = ctx.shadowPool[j];
      finalReturnCorrelation[si.meta.strategyId][sj.meta.strategyId] =
        i === j
          ? 1
          : Number(causalPairwiseCorrelation(si.barNetReturnPct, sj.barNetReturnPct, Math.max(0, n - 1), n).toFixed(3));
    }
  }

  return { points, finalReturnCorrelation };
}
