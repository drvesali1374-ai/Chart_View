import type { Candle, DatasetDataTier, TimeframeId } from '../../types/market';
import type {
  CandidateMetrics,
  CandidateStatus,
  ConditionNode,
  CostStressEntry,
  CrossDatasetCandidateEntry,
  DiscoveryTrade,
  ParameterSensitivitySummary,
  RegimeBreakdownEntry,
  SessionBreakdownEntry,
  SideBreakdownStats,
  StrategySpec,
} from '../../types/discovery';
import { backtestStrategySpec, inferSlMode, inferTpMode, type BacktestSpecResult } from './evaluator';
import type { FeatureMatrix } from './features';

function round2(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function round3(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
}

function summarizeSide(trades: DiscoveryTrade[]): SideBreakdownStats {
  if (trades.length === 0) {
    return {
      tradeCount: 0,
      winCount: 0,
      lossCount: 0,
      winRatePct: 0,
      netProfitPct: 0,
      expectancyR: 0,
      profitFactor: 0,
      avgHoldingBars: 0,
    };
  }
  let wins = 0;
  let losses = 0;
  let grossP = 0;
  let grossL = 0;
  let netPct = 0;
  let rSum = 0;
  let rCnt = 0;
  let barsSum = 0;
  for (const t of trades) {
    netPct += t.netReturnPctOnEquity;
    barsSum += t.holdingBars;
    if (t.netPnl > 0) {
      wins++;
      grossP += t.netPnl;
    } else if (t.netPnl < 0) {
      losses++;
      grossL += Math.abs(t.netPnl);
    }
    if (t.rMultiple !== null && Number.isFinite(t.rMultiple)) {
      rSum += t.rMultiple;
      rCnt++;
    }
  }
  const pf = grossL > 0 ? grossP / grossL : grossP > 0 ? 5 : 0;
  return {
    tradeCount: trades.length,
    winCount: wins,
    lossCount: losses,
    winRatePct: round2((wins / trades.length) * 100),
    netProfitPct: round2(netPct),
    expectancyR: rCnt > 0 ? round3(rSum / rCnt) : 0,
    profitFactor: round2(Math.min(10, pf)),
    avgHoldingBars: round2(barsSum / trades.length),
  };
}

function computeEquityQualityR2(curve: BacktestSpecResult['equityCurve']): number {
  const m = curve.length;
  if (m < 5) return 0;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumX2 = 0;
  for (let i = 0; i < m; i++) {
    const x = i;
    const y = curve[i].equity;
    sumX += x;
    sumY += y;
    sumXY += x * y;
    sumX2 += x * x;
  }
  const denom = m * sumX2 - sumX * sumX;
  if (denom === 0) return 0;
  const slope = (m * sumXY - sumX * sumY) / denom;
  const meanY = sumY / m;
  let ssTot = 0;
  let ssRes = 0;
  const intercept = (sumY - slope * sumX) / m;
  for (let i = 0; i < m; i++) {
    const y = curve[i].equity;
    const yHat = intercept + slope * i;
    ssTot += (y - meanY) * (y - meanY);
    ssRes += (y - yHat) * (y - yHat);
  }
  if (ssTot === 0) return 0;
  const r2 = Math.max(0, Math.min(1, 1 - ssRes / ssTot));
  return round3(slope >= 0 ? r2 : -r2);
}

const BINARY_OR_ENUM_FEATURES = new Set([
  'sweepHighRejection',
  'sweepLowRejection',
  'utcHour',
  'htfAtSupport',
  'htfAtResistance',
  'htfBreakoutRetestBull',
  'htfBreakoutRetestBear',
]);

function perturbConditionValues(node: ConditionNode | null | undefined, scale: number): ConditionNode | null {
  if (!node) return null;
  if (node.type === 'leaf') {
    if (BINARY_OR_ENUM_FEATURES.has(node.feature)) {
      return { ...node };
    }
    const delta = Math.abs(node.value) < 0.05 ? 0.05 * (scale - 1) : node.value * (scale - 1);
    return { ...node, value: Number((node.value + delta).toFixed(4)) };
  }
  return {
    ...node,
    conditions: node.conditions.map((c) => perturbConditionValues(c, scale)!) as ConditionNode[],
  };
}

function scaleExitRule(exit: StrategySpec['longExit'], tpScale: number, slScale: number): StrategySpec['longExit'] {
  const tpMode = inferTpMode(exit);
  const slMode = inferSlMode(exit);
  return {
    ...exit,
    tpAtrMult: tpMode === 'atr' && exit.tpAtrMult ? round2(exit.tpAtrMult * tpScale) : exit.tpAtrMult,
    tpPct: tpMode === 'pct' && exit.tpPct ? round2(exit.tpPct * tpScale) : exit.tpPct,
    slAtrMult: slMode === 'atr' && exit.slAtrMult ? round2(exit.slAtrMult * slScale) : exit.slAtrMult,
    slPct: slMode === 'pct' && exit.slPct ? round2(exit.slPct * slScale) : exit.slPct,
  };
}

export function computeCompositeScore(m: Omit<CandidateMetrics, 'compositeScore'>): number {
  if (m.blockedReason) return -100;
  if (m.tradeCount < 10) return round2(-35 + m.tradeCount * 1.2);
  const pfTerm = Math.max(-25, Math.min(25, (m.profitFactor - 1.0) * 28));
  const retTerm = Math.max(-25, Math.min(25, m.netReturnPct * 1.6));
  const expTerm = Math.max(-20, Math.min(25, m.expectancyR * 40));
  const ddPenalty = Math.min(35, Math.max(0, m.maxDrawdownPct - 8) * 1.2);
  const stabTerm = ((m.blockStabilityPct - 50) / 50) * 12;
  const eqTerm = m.equityQualityR2 * 10;
  const tradeBonus = Math.min(8, Math.log10(m.tradeCount + 1) * 4);

  // Reward realistic win rate ONLY when expectancy is genuinely positive & payoff isn't pathological
  const healthyWrBonus =
    m.expectancyR > 0.02 && m.payoffRatio >= 0.45 && m.winRatePct >= 45
      ? Math.min(6, (m.winRatePct - 45) * 0.25)
      : m.winRatePct < 30 && m.tradeCount >= 15
      ? -4
      : 0;

  const cost2x = m.costStress.find((c) => c.multiplier === 2);
  const stressBonus = cost2x && cost2x.netReturnPct > 0 ? 6 : cost2x && cost2x.netReturnPct < -5 ? -8 : 0;
  const sensPenalty = m.paramSensitivity?.fragile
    ? -10
    : m.paramSensitivity && m.paramSensitivity.robustnessPct >= 75
    ? 5
    : 0;
  return round2(
    pfTerm + retTerm + expTerm + stabTerm + eqTerm + tradeBonus + healthyWrBonus + stressBonus + sensPenalty - ddPenalty
  );
}

export function evaluateCandidateMetrics(input: {
  candles: Candle[];
  spec: StrategySpec;
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  dataTier: DatasetDataTier;
  splitSegment: 'discovery' | 'validation' | 'holdout';
  includeStressAndSensitivity?: boolean;
  precomputedMatrix?: FeatureMatrix;
}): CandidateMetrics {
  const { candles, spec, datasetId, symbol, timeframe, dataTier, splitSegment } = input;
  const baseRun = backtestStrategySpec({
    candles,
    spec,
    dataTier,
    timeframe,
    costMultiplier: 1,
    precomputedMatrix: input.precomputedMatrix,
  });

  if (baseRun.blockedReason) {
    return {
      splitSegment,
      datasetId,
      symbol,
      timeframe,
      dataTier,
      candlesCount: candles.length,
      blockedReason: baseRun.blockedReason,
      initialCapital: baseRun.initialCapital,
      finalEquity: baseRun.initialCapital,
      netProfit: 0,
      netReturnPct: 0,
      grossProfit: 0,
      grossLoss: 0,
      totalCostsPaid: 0,
      feeDragPctOfGross: 0,
      tradeCount: 0,
      winCount: 0,
      lossCount: 0,
      winRatePct: 0,
      profitFactor: 0,
      expectancyR: 0,
      expectancyPct: 0,
      avgWinPct: 0,
      avgLossPct: 0,
      payoffRatio: 0,
      maxDrawdownPct: 0,
      returnOverDrawdown: 0,
      equityQualityR2: 0,
      avgHoldingBars: 0,
      maxConsecutiveLosses: 0,
      ambiguousBarsCount: 0,
      blockStabilityPct: 0,
      blockReturnsPct: [],
      longStats: summarizeSide([]),
      shortStats: summarizeSide([]),
      regimeStats: [],
      sessionStats: [],
      costStress: [],
      equityCurve: [],
      tradesSample: [],
      compositeScore: -100,
    };
  }

  const trades = baseRun.trades;
  let grossProfit = 0;
  let grossLoss = 0;
  let wins = 0;
  let losses = 0;
  let winPctSum = 0;
  let lossPctSum = 0;
  let rSum = 0;
  let rCount = 0;
  let holdingSum = 0;
  let maxConsecLoss = 0;
  let curConsecLoss = 0;

  for (const t of trades) {
    holdingSum += t.holdingBars;
    if (t.netPnl > 0) {
      wins++;
      grossProfit += t.netPnl;
      winPctSum += t.netReturnPctOnEquity;
      curConsecLoss = 0;
    } else if (t.netPnl < 0) {
      losses++;
      grossLoss += Math.abs(t.netPnl);
      lossPctSum += Math.abs(t.netReturnPctOnEquity);
      curConsecLoss++;
      if (curConsecLoss > maxConsecLoss) maxConsecLoss = curConsecLoss;
    }
    if (t.rMultiple !== null && Number.isFinite(t.rMultiple)) {
      rSum += t.rMultiple;
      rCount++;
    }
  }

  const netProfit = baseRun.finalEquity - baseRun.initialCapital;
  const netReturnPct = (netProfit / baseRun.initialCapital) * 100;
  const pf = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 5 : 0;
  const maxDrawdownPct = baseRun.equityCurve.reduce((acc, p) => Math.max(acc, p.drawdownPct), 0);
  const avgWinPct = wins > 0 ? winPctSum / wins : 0;
  const avgLossPct = losses > 0 ? lossPctSum / losses : 0;
  const payoffRatio = avgLossPct > 0 ? avgWinPct / avgLossPct : 0;
  const feeDragPctOfGross =
    grossProfit + grossLoss > 0 ? (baseRun.totalCostsPaid / (grossProfit + grossLoss)) * 100 : 0;

  // Chronological 4-block stability
  const blockReturnsPct: number[] = [0, 0, 0, 0];
  if (candles.length > 0 && trades.length > 0) {
    const t0 = candles[0].openTime;
    const tSpan = Math.max(1, candles[candles.length - 1].closeTime - t0);
    for (const tr of trades) {
      const b = Math.min(3, Math.max(0, Math.floor(((tr.entryTimeMs - t0) / tSpan) * 4)));
      blockReturnsPct[b] += tr.netReturnPctOnEquity;
    }
  }
  const activeBlocks = blockReturnsPct.filter((_, i) => {
    const t0 = candles[0]?.openTime ?? 0;
    const tSpan = Math.max(1, (candles[candles.length - 1]?.closeTime ?? 1) - t0);
    return trades.some((tr) => Math.min(3, Math.max(0, Math.floor(((tr.entryTimeMs - t0) / tSpan) * 4))) === i);
  });
  const blockStabilityPct =
    activeBlocks.length > 0
      ? (activeBlocks.filter((v) => v > 0).length / activeBlocks.length) * 100
      : 0;

  const longStats = summarizeSide(trades.filter((t) => t.direction === 'long'));
  const shortStats = summarizeSide(trades.filter((t) => t.direction === 'short'));

  const regimes: Array<'low_vol' | 'mid_vol' | 'high_vol'> = ['low_vol', 'mid_vol', 'high_vol'];
  const regimeStats: RegimeBreakdownEntry[] = regimes.map((reg) => {
    const sub = summarizeSide(trades.filter((t) => t.entryRegime === reg));
    return {
      regime: reg,
      tradeCount: sub.tradeCount,
      netProfitPct: sub.netProfitPct,
      winRatePct: sub.winRatePct,
      expectancyR: sub.expectancyR,
    };
  });

  const sessions: Array<'00-08' | '08-16' | '16-24'> = ['00-08', '08-16', '16-24'];
  const sessionStats: SessionBreakdownEntry[] = sessions.map((ses) => {
    const sub = summarizeSide(trades.filter((t) => t.entrySession === ses));
    return {
      session: ses,
      tradeCount: sub.tradeCount,
      netProfitPct: sub.netProfitPct,
      winRatePct: sub.winRatePct,
      expectancyR: sub.expectancyR,
    };
  });

  const costStress: CostStressEntry[] = [
    {
      multiplier: 1,
      feeBpsPerSide: round2(spec.feeBpsPerSide),
      slippageBpsPerSide: round2(spec.slippageBpsPerSide),
      netReturnPct: round2(netReturnPct),
      profitFactor: round2(Math.min(10, pf)),
      expectancyR: rCount > 0 ? round3(rSum / rCount) : 0,
      maxDrawdownPct: round2(maxDrawdownPct),
    },
  ];

  let paramSensitivity: ParameterSensitivitySummary | undefined;
  if (input.includeStressAndSensitivity) {
    for (const mult of [2, 3] as const) {
      const sRun = backtestStrategySpec({
        candles,
        spec,
        dataTier,
        timeframe,
        costMultiplier: mult,
        precomputedMatrix: input.precomputedMatrix,
      });
      const sProfit = sRun.trades.filter((t) => t.netPnl > 0).reduce((a, b) => a + b.netPnl, 0);
      const sLoss = sRun.trades.filter((t) => t.netPnl < 0).reduce((a, b) => a + Math.abs(b.netPnl), 0);
      const sRSum = sRun.trades.reduce((a, b) => a + (b.rMultiple ?? 0), 0);
      const sRCnt = sRun.trades.filter((t) => t.rMultiple !== null).length;
      const sMaxDd = sRun.equityCurve.reduce((a, p) => Math.max(a, p.drawdownPct), 0);
      costStress.push({
        multiplier: mult,
        feeBpsPerSide: round2(spec.feeBpsPerSide * mult),
        slippageBpsPerSide: round2(spec.slippageBpsPerSide * mult),
        netReturnPct: round2(((sRun.finalEquity - sRun.initialCapital) / sRun.initialCapital) * 100),
        profitFactor: round2(sLoss > 0 ? Math.min(10, sProfit / sLoss) : sProfit > 0 ? 5 : 0),
        expectancyR: sRCnt > 0 ? round3(sRSum / sRCnt) : 0,
        maxDrawdownPct: round2(sMaxDd),
      });
    }

    const variants: number[] = [];
    const specsToTry: StrategySpec[] = [
      {
        ...spec,
        longSetup: perturbConditionValues(spec.longSetup, 0.9),
        shortSetup: perturbConditionValues(spec.shortSetup, 0.9),
        longEntry: perturbConditionValues(spec.longEntry, 0.9),
        shortEntry: perturbConditionValues(spec.shortEntry, 0.9),
      },
      {
        ...spec,
        longSetup: perturbConditionValues(spec.longSetup, 1.1),
        shortSetup: perturbConditionValues(spec.shortSetup, 1.1),
        longEntry: perturbConditionValues(spec.longEntry, 1.1),
        shortEntry: perturbConditionValues(spec.shortEntry, 1.1),
      },
      {
        ...spec,
        longExit: scaleExitRule(spec.longExit, 0.85, 0.9),
        shortExit: scaleExitRule(spec.shortExit, 0.85, 0.9),
      },
      {
        ...spec,
        longExit: scaleExitRule(spec.longExit, 1.15, 1.1),
        shortExit: scaleExitRule(spec.shortExit, 1.15, 1.1),
      },
    ];
    for (const vs of specsToTry) {
      const vr = backtestStrategySpec({
        candles,
        spec: vs,
        dataTier,
        timeframe,
        costMultiplier: 1,
        precomputedMatrix: input.precomputedMatrix,
      });
      variants.push(((vr.finalEquity - vr.initialCapital) / vr.initialCapital) * 100);
    }
    const sorted = [...variants].sort((a, b) => a - b);
    const profitable = variants.filter((v) => v > 0).length;
    const robustnessPct = round2((profitable / variants.length) * 100);
    paramSensitivity = {
      testedVariants: variants.length,
      profitableVariants: profitable,
      medianReturnPct: round2((sorted[1] + sorted[2]) / 2),
      minReturnPct: round2(sorted[0]),
      maxReturnPct: round2(sorted[sorted.length - 1]),
      robustnessPct,
      fragile: netReturnPct > 0 && robustnessPct < 50,
    };
  }

  const baseObj: Omit<CandidateMetrics, 'compositeScore'> = {
    splitSegment,
    datasetId,
    symbol,
    timeframe,
    dataTier,
    candlesCount: candles.length,
    blockedReason: null,
    initialCapital: baseRun.initialCapital,
    finalEquity: round2(baseRun.finalEquity),
    netProfit: round2(netProfit),
    netReturnPct: round2(netReturnPct),
    grossProfit: round2(grossProfit),
    grossLoss: round2(grossLoss),
    totalCostsPaid: round2(baseRun.totalCostsPaid),
    feeDragPctOfGross: round2(feeDragPctOfGross),
    tradeCount: trades.length,
    winCount: wins,
    lossCount: losses,
    winRatePct: trades.length > 0 ? round2((wins / trades.length) * 100) : 0,
    profitFactor: round2(Math.min(10, pf)),
    expectancyR: rCount > 0 ? round3(rSum / rCount) : 0,
    expectancyPct: trades.length > 0 ? round3(netReturnPct / trades.length) : 0,
    avgWinPct: round2(avgWinPct),
    avgLossPct: round2(avgLossPct),
    payoffRatio: round2(payoffRatio),
    maxDrawdownPct: round2(maxDrawdownPct),
    returnOverDrawdown: maxDrawdownPct > 0 ? round2(netReturnPct / maxDrawdownPct) : 0,
    equityQualityR2: computeEquityQualityR2(baseRun.equityCurve),
    avgHoldingBars: trades.length > 0 ? round2(holdingSum / trades.length) : 0,
    maxConsecutiveLosses: maxConsecLoss,
    ambiguousBarsCount: baseRun.ambiguousBarsCount,
    blockStabilityPct: round2(blockStabilityPct),
    blockReturnsPct: blockReturnsPct.map(round2),
    longStats,
    shortStats,
    regimeStats,
    sessionStats,
    costStress,
    paramSensitivity,
    equityCurve: baseRun.equityCurve,
    tradesSample: trades.slice(0, 120),
  };

  return {
    ...baseObj,
    compositeScore: computeCompositeScore(baseObj),
  };
}

/**
 * Honest anti-overfitting classification across Discovery, Validation, and Cross-Dataset checks.
 * Synthetic data (`synthetic_test`) is strictly capped and NEVER marked `validated`.
 */
export function classifyCandidateStatus(input: {
  dataTier: DatasetDataTier;
  discovery: CandidateMetrics;
  validation: CandidateMetrics | null;
  crossDataset: CrossDatasetCandidateEntry[];
}): { status: CandidateStatus; reasons: string[] } {
  const { dataTier, discovery, validation, crossDataset } = input;
  const reasons: string[] = [];

  if (discovery.blockedReason) {
    return {
      status: 'rejected',
      reasons: [discovery.blockedReason],
    };
  }

  if (discovery.tradeCount < 15) {
    reasons.push(`تعداد معاملات Discovery ناکافی است (${discovery.tradeCount} معامله؛ حداقل ۱۵ مورد).`);
    return { status: 'needs_more_testing', reasons };
  }

  if (discovery.netReturnPct <= -3 || discovery.profitFactor < 0.85 || discovery.maxDrawdownPct > 35) {
    if (discovery.netReturnPct <= -3) reasons.push(`زیان خالص در Discovery (${discovery.netReturnPct}%)`);
    if (discovery.profitFactor < 0.85) reasons.push(`Profit Factor ضعیف (${discovery.profitFactor})`);
    if (discovery.maxDrawdownPct > 35) reasons.push(`افت سرمایه شدید (${discovery.maxDrawdownPct}%)`);
    return { status: 'rejected', reasons };
  }

  if (!validation || validation.blockedReason) {
    reasons.push('اعتبارسنجی خارج از نمونه (Validation) انجام نشده است.');
    return { status: 'needs_more_testing', reasons };
  }

  if (validation.tradeCount < 8) {
    reasons.push(`تعداد معاملات Validation کم است (${validation.tradeCount} معامله).`);
    return { status: 'needs_more_testing', reasons };
  }

  const discPass =
    discovery.netReturnPct > 0 &&
    discovery.profitFactor >= 1.12 &&
    discovery.expectancyR > 0.04 &&
    discovery.maxDrawdownPct <= 25;
  const valPass =
    validation.netReturnPct > 0 &&
    validation.profitFactor >= 1.08 &&
    validation.expectancyR > 0.02 &&
    validation.maxDrawdownPct <= 25;

  const cost2x = discovery.costStress.find((c) => c.multiplier === 2);
  const cost2xPass = !cost2x || cost2x.netReturnPct > -1.0;
  const stabPass = discovery.blockStabilityPct >= 50;
  const sensPass = !discovery.paramSensitivity?.fragile;
  const crossEvaluated = crossDataset.filter((c) => !c.blockedReason && c.tradeCount >= 5);
  const crossPass =
    crossEvaluated.length === 0 || crossEvaluated.some((c) => c.netReturnPct > 0 && c.profitFactor >= 1.0);

  if (dataTier === 'synthetic_test') {
    reasons.push('داده مصنوعی (Simulator) است و هرگز برچسب اعتبارسنجی‌شده نهایی نمی‌گیرد.');
    return { status: 'needs_more_testing', reasons };
  }

  if (discPass && valPass && cost2xPass && stabPass && sensPass && crossPass) {
    reasons.push(
      `عملکرد مثبت در Discovery (${discovery.netReturnPct}%, PF=${discovery.profitFactor}) و Validation (${validation.netReturnPct}%, PF=${validation.profitFactor}) با پایداری زمانی و تحمل کارمزد.`
    );
    return { status: 'validated', reasons };
  }

  if (validation.netReturnPct < -3 || validation.profitFactor < 0.8) {
    reasons.push(
      `افت شدید در داده خارج از نمونه Validation (${validation.netReturnPct}%, PF=${validation.profitFactor}).`
    );
    return { status: 'rejected', reasons };
  }

  if (!discPass) reasons.push(`نتیجه Discovery هنوز به حد آستانه نرسیده (${discovery.netReturnPct}%, PF=${discovery.profitFactor}).`);
  if (!valPass) reasons.push(`عملکرد Validation ضعیف یا مرزی است (${validation.netReturnPct}%, PF=${validation.profitFactor}).`);
  if (!cost2xPass) reasons.push(`حساسیت بالا به کارمزد و اسلیپیج ۲ برابری (${cost2x?.netReturnPct}%).`);
  if (!stabPass) reasons.push(`ناپایداری در بلوک‌های زمانی (${discovery.blockStabilityPct}% بلوک مثبت).`);
  if (!sensPass) reasons.push(`شکنندگی پارامتری در همسایگی (${discovery.paramSensitivity?.robustnessPct}%).`);
  if (!crossPass) reasons.push('عملکرد نامناسب در نماد/داده کمکی (Cross-Dataset).');

  return { status: 'needs_more_testing', reasons };
}
