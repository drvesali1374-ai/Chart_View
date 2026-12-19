import type { Candle, DatasetDataTier, ExchangeId, TimeframeId } from '../../types/market';
import type {
  BlockSignEntry,
  CostAssumption,
  EventStudyGroupResult,
  EventStudyResult,
  HorizonMetrics,
  ResearchDecisionLabel,
  ResearchEventFamilyId,
  ResearchFailureReason,
  SensitivityCheckResult,
  SlippageStressEntry,
  SplitSegment,
} from '../../types/research';
import { DEFAULT_COST_ASSUMPTION } from '../../types/research';
import {
  computeDatasetDataTier,
  computeSupplementaryFieldsSummary,
  getTimeframeMs,
} from '../timeframes';
import {
  computeCausalAtrTertiles,
  computeClv,
  computeCompressionStreak,
  computeDeceleration,
  computePathEfficiency,
  computePriorWindowMedian,
  computePriorWindowQuantile,
  computeTakerImbalance,
  computeTrailingMean3,
  computeWilderAtr,
  getUtcSessionBlock,
  quantileSorted,
  type UsableFloatArray,
  type UtcSessionBlock,
  type VolatilityTertile,
} from './features';

export interface EventStudyRunParams {
  familyId: ResearchEventFamilyId;
  candles: Candle[];
  timeframe: TimeframeId;
  splitSegment: SplitSegment;
  exchange?: ExchangeId;
  dataTier?: DatasetDataTier;
  costAssumption?: CostAssumption;
  includeSensitivity?: boolean;
  /** Internal flag used ONLY by Null-Market calibration so synthetic checks aren't skipped */
  allowSyntheticDiagnostic?: boolean;
  options?: {
    r1QuantileWindow?: number;
    r1HighQuantile?: number;
    r2RatioThreshold?: number;
    r2DurationSplitBars?: number;
    r3Window?: number;
    r3ImpulseAtrMult?: number;
    r3ErThreshold?: number;
    r4ShockAtrMult?: number;
    r4StrongClvThreshold?: number;
  };
}

interface CandidateObservation {
  index: number;
  openTimeMs: number;
  stratum: string;
  featureValue: number;
  signedReturnPct: number;
  absReturnPct: number;
  mfePct: number;
  maePct: number;
}

export function getResearchHorizons(timeframe: TimeframeId): number[] {
  if (timeframe === '1h') return [1, 3, 6];
  // 15m default and other intraday timeframes
  return [4, 12, 24];
}

export function formatHorizonLabel(timeframe: TimeframeId, hBars: number): string {
  const mins = Math.round((getTimeframeMs(timeframe) * hBars) / 60_000);
  if (mins >= 60 && mins % 60 === 0) {
    return `${hBars} کندل (${mins / 60}h)`;
  }
  return `${hBars} کندل (${mins}m)`;
}

/**
 * Greedy forward cooldown effective sample size:
 * Accepts event index `i` only when `i >= lastAccepted + horizonBars`.
 * Strictly causal and deterministic.
 */
export function computeEffectiveSampleSize(sortedIndices: number[], horizonBars: number): number {
  if (sortedIndices.length === 0) return 0;
  const h = Math.max(1, Math.trunc(horizonBars));
  let count = 0;
  let nextAllowed = -Infinity;
  for (const idx of sortedIndices) {
    if (idx >= nextAllowed) {
      count++;
      nextAllowed = idx + h;
    }
  }
  return count;
}

function mean(arr: number[]): number {
  if (arr.length === 0) return 0;
  let s = 0;
  for (const v of arr) s += v;
  return s / arr.length;
}

function median(arr: number[]): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  return quantileSorted(sorted, 0.5);
}

function sampleStd(arr: number[]): number | null {
  if (arr.length < 2) return null;
  const m = mean(arr);
  let ss = 0;
  for (const v of arr) {
    const d = v - m;
    ss += d * d;
  }
  return Math.sqrt(ss / (arr.length - 1));
}

function averageRanks(values: number[]): number[] {
  const indexed = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(values.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1].v === indexed[i].v) {
      j++;
    }
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) {
      ranks[indexed[k].i] = avgRank;
    }
    i = j + 1;
  }
  return ranks;
}

export function computeSpearmanRankIc(xs: number[], ys: number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 10) return null;
  const xSub = xs.slice(0, n);
  const ySub = ys.slice(0, n);
  const rx = averageRanks(xSub);
  const ry = averageRanks(ySub);
  const mx = mean(rx);
  const my = mean(ry);
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = rx[i] - mx;
    const dy = ry[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const denom = Math.sqrt(dx2 * dy2);
  if (!Number.isFinite(denom) || denom <= 0) return null;
  return Number((num / denom).toFixed(4));
}

function roundNum(val: number, digits = 4): number {
  if (!Number.isFinite(val)) return 0;
  return Number(val.toFixed(digits));
}

/**
 * Checks if `[t .. t + h]` is strictly complete and free of timestamp gaps.
 */
function hasCleanFutureWindow(
  candles: Candle[],
  t: number,
  h: number,
  tfMs: number
): boolean {
  if (t < 0 || t + h >= candles.length) return false;
  if (candles[t].status !== 'complete') return false;
  if (candles[t].close <= 0) return false;
  for (let k = 1; k <= h; k++) {
    const bar = candles[t + k];
    if (bar.status !== 'complete') return false;
    if (bar.openTime - candles[t + k - 1].openTime > tfMs * 1.15) return false;
  }
  return true;
}

function buildObservation(
  candles: Candle[],
  t: number,
  h: number,
  directionBias: 'long' | 'short' | 'magnitude',
  stratum: string,
  featureValue: number
): CandidateObservation {
  const entryClose = candles[t].close;
  const exitClose = candles[t + h].close;
  const rawRetPct = ((exitClose - entryClose) / entryClose) * 100;
  const dirSign = directionBias === 'short' ? -1 : 1;
  const signedReturnPct = directionBias === 'magnitude' ? Math.abs(rawRetPct) : rawRetPct * dirSign;

  let maxHigh = entryClose;
  let minLow = entryClose;
  for (let k = 1; k <= h; k++) {
    if (candles[t + k].high > maxHigh) maxHigh = candles[t + k].high;
    if (candles[t + k].low < minLow) minLow = candles[t + k].low;
  }

  const upExcursion = ((maxHigh - entryClose) / entryClose) * 100;
  const downExcursion = ((minLow - entryClose) / entryClose) * 100;

  let mfePct = 0;
  let maePct = 0;
  if (directionBias === 'short') {
    mfePct = Math.max(0, -downExcursion);
    maePct = Math.min(0, -upExcursion);
  } else if (directionBias === 'long') {
    mfePct = Math.max(0, upExcursion);
    maePct = Math.min(0, downExcursion);
  } else {
    mfePct = Math.max(upExcursion, -downExcursion);
    maePct = Math.min(downExcursion, -upExcursion);
  }

  return {
    index: t,
    openTimeMs: candles[t].openTime,
    stratum,
    featureValue,
    signedReturnPct,
    absReturnPct: Math.abs(rawRetPct),
    mfePct,
    maePct,
  };
}

function buildHorizonMetrics(
  candles: Candle[],
  tfMs: number,
  timeframe: TimeframeId,
  eventIndices: number[],
  featureSeries: UsableFloatArray,
  strata: Array<string | null>,
  h: number,
  directionBias: 'long' | 'short' | 'magnitude',
  costAssumption: CostAssumption
): HorizonMetrics {
  const sortedEventIndices = [...new Set(eventIndices)].sort((a, b) => a - b);

  const eventObs: CandidateObservation[] = [];
  const excludedForControl = new Uint8Array(candles.length);

  for (const idx of sortedEventIndices) {
    const stratum = strata[idx];
    const fv = featureSeries[idx];
    if (!stratum || fv === null || !Number.isFinite(fv)) continue;
    if (!hasCleanFutureWindow(candles, idx, h, tfMs)) continue;

    eventObs.push(buildObservation(candles, idx, h, directionBias, stratum, fv));
    // Exclude any control whose future window `[c, c + h]` could overlap `[idx, idx + h]`
    const lo = Math.max(0, idx - h);
    const hi = Math.min(candles.length - 1, idx + h);
    for (let k = lo; k <= hi; k++) {
      excludedForControl[k] = 1;
    }
  }

  const eventStratumCounts = new Map<string, number>();
  for (const obs of eventObs) {
    eventStratumCounts.set(obs.stratum, (eventStratumCounts.get(obs.stratum) ?? 0) + 1);
  }

  // Gather eligible non-overlapping controls grouped by stratum
  const controlPoolByStratum = new Map<string, CandidateObservation[]>();
  for (let t = 0; t < candles.length - h; t++) {
    if (excludedForControl[t]) continue;
    const stratum = strata[t];
    if (!stratum || !eventStratumCounts.has(stratum)) continue;
    const fv = featureSeries[t];
    if (fv === null || !Number.isFinite(fv)) continue;
    if (!hasCleanFutureWindow(candles, t, h, tfMs)) continue;

    let pool = controlPoolByStratum.get(stratum);
    if (!pool) {
      pool = [];
      controlPoolByStratum.set(stratum, pool);
    }
    pool.push(buildObservation(candles, t, h, directionBias, stratum, fv));
  }

  // Stratified weighted control returns matching event stratum proportions
  const controlWeightedReturns: number[] = [];
  const controlWeightedAbsReturns: number[] = [];
  const controlByStratumMean = new Map<string, number>();
  let totalControlCount = 0;

  for (const [stratum, eCount] of eventStratumCounts.entries()) {
    const pool = controlPoolByStratum.get(stratum) ?? [];
    totalControlCount += pool.length;
    if (pool.length === 0) continue;
    const sMean = mean(pool.map((p) => p.signedReturnPct));
    const sAbsMean = mean(pool.map((p) => p.absReturnPct));
    controlByStratumMean.set(stratum, sMean);
    // Weight each stratum in proportion to event count for fair stratified baseline
    for (let k = 0; k < eCount; k++) {
      controlWeightedReturns.push(sMean);
      controlWeightedAbsReturns.push(sAbsMean);
    }
  }

  const nEvents = eventObs.length;
  const nEff = computeEffectiveSampleSize(
    eventObs.map((e) => e.index),
    h
  );

  const eventReturns = eventObs.map((e) => e.signedReturnPct);
  const eventAbsReturns = eventObs.map((e) => e.absReturnPct);
  const mfeSorted = eventObs.map((e) => e.mfePct).sort((a, b) => a - b);
  const maeSorted = eventObs.map((e) => e.maePct).sort((a, b) => a - b);

  const meanReturnPct = mean(eventReturns);
  const medianReturnPct = median(eventReturns);
  const absMeanReturnPct = mean(eventAbsReturns);
  const absMedianReturnPct = median(eventAbsReturns);

  const controlMeanReturnPct = controlWeightedReturns.length > 0 ? mean(controlWeightedReturns) : 0;
  const controlMedianReturnPct = controlWeightedReturns.length > 0 ? median(controlWeightedReturns) : 0;
  const controlAbsMeanReturnPct = controlWeightedAbsReturns.length > 0 ? mean(controlWeightedAbsReturns) : 0;

  const diffVsControlPct =
    controlWeightedReturns.length > 0 ? meanReturnPct - controlMeanReturnPct : meanReturnPct;
  const absDiffVsControlPct =
    controlWeightedAbsReturns.length > 0 ? absMeanReturnPct - controlAbsMeanReturnPct : 0;

  const sd = sampleStd(eventReturns);
  const simpleSePct =
    sd !== null && nEff > 1 ? roundNum(sd / Math.sqrt(nEff), 4) : null;

  // Compute Spearman Rank IC across events + sampled controls (max 3000 controls for speed)
  const icX: number[] = [];
  const icY: number[] = [];
  for (const obs of eventObs) {
    icX.push(obs.featureValue);
    icY.push(obs.signedReturnPct);
  }
  const allControls = Array.from(controlPoolByStratum.values()).flat();
  const stride = Math.max(1, Math.floor(allControls.length / 2500));
  for (let i = 0; i < allControls.length; i += stride) {
    icX.push(allControls[i].featureValue);
    icY.push(allControls[i].signedReturnPct);
  }
  const rankIc = computeSpearmanRankIc(icX, icY);

  const winRatePct =
    nEvents > 0
      ? roundNum((eventReturns.filter((r) => r > 0).length / nEvents) * 100, 2)
      : 0;

  // Block sign stability (3-month blocks if span >= 180d, else 4 chronological blocks)
  const blockSigns: BlockSignEntry[] = [];
  if (nEvents > 0) {
    const firstT = eventObs[0].openTimeMs;
    const lastT = eventObs[eventObs.length - 1].openTimeMs;
    const spanMs = Math.max(1, lastT - firstT);
    const ninetyDaysMs = 90 * 86_400_000;
    const blockCount = spanMs >= 180 * 86_400_000 ? Math.max(2, Math.round(spanMs / ninetyDaysMs)) : 4;
    const blockMs = spanMs / blockCount;

    for (let b = 0; b < blockCount; b++) {
      const bStart = firstT + b * blockMs;
      const bEnd = b === blockCount - 1 ? lastT + 1 : firstT + (b + 1) * blockMs;
      const inBlock = eventObs.filter((e) => e.openTimeMs >= bStart && e.openTimeMs < bEnd);
      if (inBlock.length === 0) continue;
      const diffs = inBlock.map(
        (e) => e.signedReturnPct - (controlByStratumMean.get(e.stratum) ?? controlMeanReturnPct)
      );
      const bDiff = mean(diffs);
      const sign: 1 | -1 | 0 = bDiff > 0 ? 1 : bDiff < 0 ? -1 : 0;
      blockSigns.push({
        blockIndex: b + 1,
        startTimeMs: Math.round(bStart),
        endTimeMs: Math.round(bEnd),
        nEvents: inBlock.length,
        diffVsControlPct: roundNum(bDiff, 4),
        sign,
      });
    }
  }

  const nonZeroBlocks = blockSigns.filter((b) => b.sign !== 0);
  const overallSign = diffVsControlPct > 0 ? 1 : diffVsControlPct < 0 ? -1 : 0;
  const matchingBlocks = nonZeroBlocks.filter((b) => b.sign === overallSign).length;
  const blockStabilityPct =
    nonZeroBlocks.length > 0 ? roundNum((matchingBlocks / nonZeroBlocks.length) * 100, 1) : 0;

  // Slippage stress: 1x / 2x / 3x slippage + fixed fee per side (round trip = 2 sides)
  const slippageStress: SlippageStressEntry[] = ([1, 2, 3] as const).map((mult) => {
    const rtCostPct = (2 * (costAssumption.feeBpsPerSide + costAssumption.slippageBpsPerSide * mult)) / 100;
    return {
      multiplier: mult,
      roundTripCostPct: roundNum(rtCostPct, 4),
      netMeanAfterCostPct: roundNum(meanReturnPct - rtCostPct, 4),
      netMedianAfterCostPct: roundNum(medianReturnPct - rtCostPct, 4),
    };
  });

  return {
    horizonBars: h,
    horizonLabel: formatHorizonLabel(timeframe, h),
    nEvents,
    nEff,
    nControls: totalControlCount,
    meanReturnPct: roundNum(meanReturnPct, 4),
    medianReturnPct: roundNum(medianReturnPct, 4),
    absMeanReturnPct: roundNum(absMeanReturnPct, 4),
    absMedianReturnPct: roundNum(absMedianReturnPct, 4),
    controlMeanReturnPct: roundNum(controlMeanReturnPct, 4),
    controlMedianReturnPct: roundNum(controlMedianReturnPct, 4),
    controlAbsMeanReturnPct: roundNum(controlAbsMeanReturnPct, 4),
    diffVsControlPct: roundNum(diffVsControlPct, 4),
    absDiffVsControlPct: roundNum(absDiffVsControlPct, 4),
    simpleSePct,
    rankIc,
    mfeMedianPct: roundNum(quantileSorted(mfeSorted, 0.5) || 0, 4),
    mfeP25Pct: roundNum(quantileSorted(mfeSorted, 0.25) || 0, 4),
    mfeP75Pct: roundNum(quantileSorted(mfeSorted, 0.75) || 0, 4),
    maeMedianPct: roundNum(quantileSorted(maeSorted, 0.5) || 0, 4),
    maeP25Pct: roundNum(quantileSorted(maeSorted, 0.25) || 0, 4),
    maeP75Pct: roundNum(quantileSorted(maeSorted, 0.75) || 0, 4),
    winRatePct,
    blockSigns,
    blockStabilityPct,
    slippageStress,
  };
}

function evaluateGroupDecision(
  groupId: string,
  groupLabel: string,
  directionBias: 'long' | 'short' | 'magnitude',
  horizons: HorizonMetrics[],
  dataTier: DatasetDataTier,
  allowSyntheticDiagnostic: boolean
): EventStudyGroupResult {
  const failureReasons: ResearchFailureReason[] = [];
  const notes: string[] = [];

  if (horizons.length === 0) {
    return {
      groupId,
      groupLabel,
      directionBias,
      horizons,
      decision: 'INCONCLUSIVE',
      failureReasons: ['insufficient_n'],
      notes: ['افق زمانی معتبری برای ارزیابی موجود نیست.'],
    };
  }

  // Primary horizon = middle horizon (e.g. 12 bars on 15m = 3h, 3 bars on 1h = 3h)
  const primary = horizons[Math.min(1, horizons.length - 1)];

  if (primary.nEvents < 30) {
    failureReasons.push('insufficient_n');
    notes.push(`تعداد رخدادها (${primary.nEvents}) کمتر از حداقل ۳۰ است.`);
  }
  if (primary.nEff < 15) {
    failureReasons.push('insufficient_neff');
    notes.push(`حجم نمونه مؤثر N_eff (${primary.nEff}) کمتر از حداقل ۱۵ است.`);
  }

  const isSyntheticBlocked = dataTier === 'synthetic_test' && !allowSyntheticDiagnostic;
  if (isSyntheticBlocked) {
    failureReasons.push('synthetic_data_only');
    notes.push('داده مصنوعی (Simulator) صرفاً برای تست مهندسی مجاز است و هرگز PASS پژوهشی نمی‌گیرد.');
  }

  if (directionBias === 'magnitude') {
    if (primary.absDiffVsControlPct <= 0.05) {
      failureReasons.push('weak_edge_vs_control');
    }
    if (primary.blockStabilityPct < 60 && primary.blockSigns.length >= 2) {
      failureReasons.push('unstable_across_blocks');
    }
  } else {
    if (primary.diffVsControlPct <= 0) {
      failureReasons.push('weak_edge_vs_control');
    } else if (primary.simpleSePct !== null && primary.diffVsControlPct < 2.0 * primary.simpleSePct) {
      failureReasons.push('weak_edge_vs_control');
      notes.push('اختلاف با گروه کنترل نسبت به خطای استاندارد ساده (Simple SE) کوچک‌تر از 2.0× است.');
    }

    if (primary.blockStabilityPct < 60 && primary.blockSigns.length >= 2) {
      failureReasons.push('unstable_across_blocks');
    }

    const stress1x = primary.slippageStress.find((s) => s.multiplier === 1);
    if (stress1x && stress1x.netMeanAfterCostPct <= 0) {
      failureReasons.push('failed_cost_stress');
    }
  }

  let decision: ResearchDecisionLabel = 'PASS';
  if (isSyntheticBlocked) {
    decision = 'INCONCLUSIVE';
  } else if (failureReasons.includes('insufficient_n') || failureReasons.includes('insufficient_neff')) {
    decision = 'INCONCLUSIVE';
  } else if (failureReasons.length > 0) {
    decision =
      failureReasons.includes('weak_edge_vs_control') &&
      primary.diffVsControlPct <= 0 &&
      directionBias !== 'magnitude'
        ? 'KILL'
        : failureReasons.includes('failed_cost_stress') && failureReasons.includes('unstable_across_blocks')
        ? 'KILL'
        : 'INCONCLUSIVE';
  }

  return {
    groupId,
    groupLabel,
    directionBias,
    horizons,
    decision,
    failureReasons: [...new Set(failureReasons)],
    notes,
  };
}

function summarizeOverallDecision(
  groups: EventStudyGroupResult[],
  dataTier: DatasetDataTier,
  allowSyntheticDiagnostic: boolean
): { decision: ResearchDecisionLabel; failureReasons: ResearchFailureReason[] } {
  const allReasons = [...new Set(groups.flatMap((g) => g.failureReasons))];
  if (dataTier === 'synthetic_test' && !allowSyntheticDiagnostic) {
    return { decision: 'INCONCLUSIVE', failureReasons: allReasons };
  }
  if (groups.some((g) => g.decision === 'PASS')) {
    return { decision: 'PASS', failureReasons: allReasons };
  }
  if (groups.length > 0 && groups.every((g) => g.decision === 'KILL')) {
    return { decision: 'KILL', failureReasons: allReasons };
  }
  return { decision: 'INCONCLUSIVE', failureReasons: allReasons };
}

function buildStrata(
  candles: Candle[],
  atr48: UsableFloatArray
): Array<string | null> {
  const tertiles: Array<VolatilityTertile | null> = computeCausalAtrTertiles(atr48, 192);
  return candles.map((c, t) => {
    const tert = tertiles[t];
    if (!tert) return null;
    const sess: UtcSessionBlock = getUtcSessionBlock(c.openTime);
    return `${tert}_${sess}`;
  });
}

function makeFamilyLabel(familyId: ResearchEventFamilyId): string {
  switch (familyId) {
    case 'R1_taker_flow':
      return 'R1 · شاخص‌های جانشین جریان سفارش (Taker-Flow Proxies)';
    case 'R2_compression':
      return 'R2 · فشردگی نوسان و مدت‌زمان (Compression & Duration)';
    case 'R3_path_efficiency':
      return 'R3 · کارایی مسیر و کاهش شتاب (Path Efficiency & Decel)';
    case 'R4_post_shock':
      return 'R4 · رفتار پس از شوک قیمتی (Post-Shock Dynamics)';
  }
}

export function runEventStudy(params: EventStudyRunParams): EventStudyResult {
  const {
    familyId,
    candles,
    timeframe,
    splitSegment,
    exchange,
    costAssumption = DEFAULT_COST_ASSUMPTION,
    includeSensitivity = false,
    allowSyntheticDiagnostic = false,
    options = {},
  } = params;

  const tfMs = getTimeframeMs(timeframe);
  const horizons = getResearchHorizons(timeframe);
  const supplementary = computeSupplementaryFieldsSummary(candles);
  const dataTier = params.dataTier ?? computeDatasetDataTier(exchange, supplementary);
  const usableCompleteBars = candles.filter((c) => c.status === 'complete').length;

  const warnings: string[] = [];
  if (dataTier === 'synthetic_test' && !allowSyntheticDiagnostic) {
    warnings.push(
      'این مجموعه داده مصنوعی (Simulator) است و صرفاً برای بررسی مهندسی و تست نبود Lookahead کاربرد دارد؛ نتیجه آن هرگز به‌عنوان مزیت معاملاتی واقعی معتبر نیست.'
    );
  }

  const methodologyNote =
    'گروه‌های کنترل بر اساس ATR(48)[t-1] (سه‌ک چرخشی علّی) و بازه زمانی ۸ ساعته UTC بدون همپوشانی پنجره آینده هم‌تراز شده‌اند. خطای استاندارد ساده (Simple SE) با فرض استقلال تقریبی محاسبه شده و در نسخه ۱ از Block Bootstrap استفاده نمی‌شود.';

  const atr8 = computeWilderAtr(candles, 8);
  const atr48 = computeWilderAtr(candles, 48);
  const strata = buildStrata(candles, atr48);

  // R1 — Taker-Flow Proxies (STRICT gate: refuse missing/partial takerBuy*!)
  if (familyId === 'R1_taker_flow') {
    const qvStatus = supplementary.quoteVolume.status;
    const tbqStatus = supplementary.takerBuyQuoteVolume.status;
    if (qvStatus !== 'native' || tbqStatus !== 'native') {
      const missingBoth = qvStatus === 'missing' || tbqStatus === 'missing';
      const reason: ResearchFailureReason = missingBoth
        ? 'missing_orderflow_fields'
        : 'partial_orderflow_fields';
      warnings.push(
        'اجرای R1 مسدود شد: فیلدهای بومی quoteVolume و takerBuyQuoteVolume به‌صورت کامل (native) در این مجموعه داده موجود نیستند. جایگزینی با CLV در این آزمایشگاه مجاز نیست.'
      );
      return {
        familyId,
        familyLabel: makeFamilyLabel(familyId),
        timeframe,
        splitSegment,
        dataTier,
        totalBarsEvaluated: candles.length,
        usableCompleteBars,
        decision: 'BLOCKED',
        failureReasons: [reason],
        primaryHorizons: horizons,
        groups: [],
        sensitivityChecks: [],
        warnings,
        methodologyNote,
        diagnostics: {
          quoteVolumeStatus: qvStatus,
          takerBuyQuoteVolumeStatus: tbqStatus,
          clvSubstitutionUsed: 'NO (Blocked by design)',
        },
      };
    }

    const qWindow = Math.max(24, Math.min(300, Math.trunc(options.r1QuantileWindow ?? 96)));
    const hiQ = Math.max(0.6, Math.min(0.95, options.r1HighQuantile ?? 0.8));
    const loQ = 1 - hiQ;

    const takerImb: UsableFloatArray = candles.map((c) => computeTakerImbalance(c));
    const clvSeries: UsableFloatArray = candles.map((c) => computeClv(c));
    const clvDiv: UsableFloatArray = takerImb.map((v, i) =>
      v !== null && clvSeries[i] !== null ? v - (clvSeries[i] as number) : null
    );
    const validDivs = clvDiv.filter((v): v is number => v !== null);
    const meanAbsClvDiv = validDivs.length > 0 ? roundNum(mean(validDivs.map(Math.abs)), 4) : null;

    const bullishIdx: number[] = [];
    const bearishIdx: number[] = [];
    for (let t = qWindow; t < candles.length; t++) {
      if (candles[t].status !== 'complete') continue;
      const val = takerImb[t];
      if (val === null) continue;
      const pHi = computePriorWindowQuantile(takerImb, t, qWindow, hiQ);
      const pLo = computePriorWindowQuantile(takerImb, t, qWindow, loQ);
      if (pHi === null || pLo === null) continue;
      if (val >= pHi) bullishIdx.push(t);
      else if (val <= pLo) bearishIdx.push(t);
    }

    const bullGroup = evaluateGroupDecision(
      'r1_bullish_imbalance',
      `عدم‌تعادل خرید تیکر بالا (>= P${Math.round(hiQ * 100)})`,
      'long',
      horizons.map((h) =>
        buildHorizonMetrics(candles, tfMs, timeframe, bullishIdx, takerImb, strata, h, 'long', costAssumption)
      ),
      dataTier,
      allowSyntheticDiagnostic
    );

    const bearGroup = evaluateGroupDecision(
      'r1_bearish_imbalance',
      `عدم‌تعادل فروش تیکر بالا (<= P${Math.round(loQ * 100)})`,
      'short',
      horizons.map((h) =>
        buildHorizonMetrics(candles, tfMs, timeframe, bearishIdx, takerImb, strata, h, 'short', costAssumption)
      ),
      dataTier,
      allowSyntheticDiagnostic
    );

    const sensitivityChecks: SensitivityCheckResult[] = [];
    if (includeSensitivity) {
      const mean3Series: UsableFloatArray = takerImb.map((_, t) => computeTrailingMean3(takerImb, t));
      const b3Idx: number[] = [];
      for (let t = qWindow + 2; t < candles.length; t++) {
        if (candles[t].status !== 'complete') continue;
        const v = mean3Series[t];
        if (v === null) continue;
        const pHi = computePriorWindowQuantile(mean3Series, t, qWindow, hiQ);
        if (pHi !== null && v >= pHi) b3Idx.push(t);
      }
      const pH = horizons[Math.min(1, horizons.length - 1)];
      const m = buildHorizonMetrics(candles, tfMs, timeframe, b3Idx, mean3Series, strata, pH, 'long', costAssumption);
      const grp = evaluateGroupDecision('r1_sens_mean3', 'میانگین ۳ کندله', 'long', [m], dataTier, allowSyntheticDiagnostic);
      sensitivityChecks.push({
        label: 'میانگین ۳ کندلی Taker Imbalance (Bullish)',
        paramSummary: `window=${qWindow}, P${Math.round(hiQ * 100)}, smooth=3`,
        primaryHorizonBars: pH,
        groupId: 'r1_bullish_imbalance',
        nEvents: m.nEvents,
        nEff: m.nEff,
        diffVsControlPct: m.diffVsControlPct,
        netAfter1xCostPct: m.slippageStress[0]?.netMeanAfterCostPct ?? 0,
        decision: grp.decision,
      });
    }

    const overall = summarizeOverallDecision([bullGroup, bearGroup], dataTier, allowSyntheticDiagnostic);
    return {
      familyId,
      familyLabel: makeFamilyLabel(familyId),
      timeframe,
      splitSegment,
      dataTier,
      totalBarsEvaluated: candles.length,
      usableCompleteBars,
      decision: overall.decision,
      failureReasons: overall.failureReasons,
      primaryHorizons: horizons,
      groups: [bullGroup, bearGroup],
      sensitivityChecks,
      warnings,
      methodologyNote,
      diagnostics: {
        quantileWindow: qWindow,
        highQuantile: hiQ,
        meanAbsClvDivergence: meanAbsClvDiv,
        clvSubstitutionUsed: 'NO',
      },
    };
  }

  // R2 — Compression & Duration
  if (familyId === 'R2_compression') {
    const ratioThreshold = options.r2RatioThreshold ?? 0.75;
    const durSplit = Math.max(2, Math.trunc(options.r2DurationSplitBars ?? 6));

    const volTermRatio: UsableFloatArray = candles.map((_, t) => {
      const a8 = atr8[t];
      const a48 = atr48[t];
      if (a8 === null || a48 === null || a48 <= 0) return null;
      return a8 / a48;
    });

    const hasNativeTrades = supplementary.tradesCount.status === 'native';
    const activityProxy: 'tradesCount' | 'volume' = hasNativeTrades ? 'tradesCount' : 'volume';
    if (!hasNativeTrades) {
      warnings.push(
        'فیلد tradesCount به‌صورت کامل موجود نیست؛ نسبت فعالیت در R2 به‌طور شفاف با volume جایگزین (degraded) شده است.'
      );
    }

    const activitySeries: UsableFloatArray = candles.map((c) =>
      hasNativeTrades
        ? c.tradesCount !== undefined && c.tradesCount !== null && Number.isFinite(c.tradesCount)
          ? c.tradesCount
          : null
        : c.volume
    );

    const streak = computeCompressionStreak(volTermRatio, ratioThreshold);

    const runR2Groups = (threshold: number): EventStudyGroupResult[] => {
      const st = threshold === ratioThreshold ? streak : computeCompressionStreak(volTermRatio, threshold);
      const lowActIdx: number[] = [];
      const highActIdx: number[] = [];
      const shortCompIdx: number[] = [];
      const longCompIdx: number[] = [];

      for (let t = 96; t < candles.length; t++) {
        if (candles[t].status !== 'complete') continue;
        const vr = volTermRatio[t];
        if (vr === null || vr > threshold) continue;
        const act = activitySeries[t];
        const actMed = computePriorWindowMedian(activitySeries, t, 96);
        if (act === null || actMed === null || actMed <= 0) continue;
        const ratio = act / actMed;
        if (ratio <= 1.0) lowActIdx.push(t);
        else highActIdx.push(t);

        if (st[t] <= durSplit) shortCompIdx.push(t);
        else longCompIdx.push(t);
      }

      return [
        evaluateGroupDecision(
          'r2_low_activity',
          `فشردگی کم‌فعالیت (${activityProxy} Ratio <= 1.0)`,
          'magnitude',
          horizons.map((h) =>
            buildHorizonMetrics(candles, tfMs, timeframe, lowActIdx, volTermRatio, strata, h, 'magnitude', costAssumption)
          ),
          dataTier,
          allowSyntheticDiagnostic
        ),
        evaluateGroupDecision(
          'r2_high_activity',
          `فشردگی پرفعالیت (${activityProxy} Ratio > 1.0)`,
          'magnitude',
          horizons.map((h) =>
            buildHorizonMetrics(candles, tfMs, timeframe, highActIdx, volTermRatio, strata, h, 'magnitude', costAssumption)
          ),
          dataTier,
          allowSyntheticDiagnostic
        ),
        evaluateGroupDecision(
          'r2_short_duration',
          `فشردگی کوتاه (<= ${durSplit} کندل)`,
          'magnitude',
          horizons.map((h) =>
            buildHorizonMetrics(candles, tfMs, timeframe, shortCompIdx, volTermRatio, strata, h, 'magnitude', costAssumption)
          ),
          dataTier,
          allowSyntheticDiagnostic
        ),
        evaluateGroupDecision(
          'r2_long_duration',
          `فشردگی طولانی (> ${durSplit} کندل)`,
          'magnitude',
          horizons.map((h) =>
            buildHorizonMetrics(candles, tfMs, timeframe, longCompIdx, volTermRatio, strata, h, 'magnitude', costAssumption)
          ),
          dataTier,
          allowSyntheticDiagnostic
        ),
      ];
    };

    const groups = runR2Groups(ratioThreshold);
    const sensitivityChecks: SensitivityCheckResult[] = [];
    if (includeSensitivity) {
      const pH = horizons[Math.min(1, horizons.length - 1)];
      for (const altThr of [0.65, 0.85]) {
        const altGroups = runR2Groups(altThr);
        const lowGrp = altGroups[0];
        const m = lowGrp.horizons[Math.min(1, lowGrp.horizons.length - 1)];
        sensitivityChecks.push({
          label: `آستانه فشردگی ATR(8)/ATR(48) <= ${altThr} (کم‌فعالیت)`,
          paramSummary: `ratio <= ${altThr}`,
          primaryHorizonBars: pH,
          groupId: 'r2_low_activity',
          nEvents: m.nEvents,
          nEff: m.nEff,
          diffVsControlPct: m.absDiffVsControlPct,
          netAfter1xCostPct: m.slippageStress[0]?.netMeanAfterCostPct ?? 0,
          decision: lowGrp.decision,
        });
      }
    }

    const overall = summarizeOverallDecision(groups, dataTier, allowSyntheticDiagnostic);
    return {
      familyId,
      familyLabel: makeFamilyLabel(familyId),
      timeframe,
      splitSegment,
      dataTier,
      totalBarsEvaluated: candles.length,
      usableCompleteBars,
      decision: overall.decision,
      failureReasons: overall.failureReasons,
      primaryHorizons: horizons,
      groups,
      sensitivityChecks,
      warnings,
      methodologyNote,
      diagnostics: {
        volTermRatioThreshold: ratioThreshold,
        durationSplitBars: durSplit,
        activityProxy,
      },
    };
  }

  // R3 — Path Efficiency & Deceleration
  if (familyId === 'R3_path_efficiency') {
    const w = Math.max(4, Math.min(32, Math.trunc(options.r3Window ?? 12)));
    const impMult = options.r3ImpulseAtrMult ?? 2.0;
    const erThr = options.r3ErThreshold ?? 0.5;

    const runR3 = (win: number) => {
      const erSeries: UsableFloatArray = candles.map((_, t) => computePathEfficiency(candles, t, win));
      const decelSeries: UsableFloatArray = candles.map((_, t) => computeDeceleration(candles, atr48, t, win));
      const upHighEr: number[] = [];
      const upLowEr: number[] = [];
      const dnHighEr: number[] = [];
      const dnLowEr: number[] = [];
      const decelSamples: number[] = [];

      for (let t = win + 1; t < candles.length; t++) {
        if (candles[t].status !== 'complete') continue;
        const atrBase = atr48[t - win - 1];
        if (atrBase === null || atrBase <= 0) continue;
        const move = candles[t].close - candles[t - win].close;
        const normMove = Math.abs(move) / atrBase;
        if (normMove < impMult) continue;
        const er = erSeries[t];
        if (er === null) continue;
        const dec = decelSeries[t];
        if (dec !== null) decelSamples.push(dec);

        if (move > 0) {
          if (er >= erThr) upHighEr.push(t);
          else upLowEr.push(t);
        } else {
          if (er >= erThr) dnHighEr.push(t);
          else dnLowEr.push(t);
        }
      }

      const groups: EventStudyGroupResult[] = [
        evaluateGroupDecision(
          'r3_up_high_er',
          `حرکت صعودی با کارایی بالا (ER >= ${erThr})`,
          'long',
          horizons.map((h) =>
            buildHorizonMetrics(candles, tfMs, timeframe, upHighEr, erSeries, strata, h, 'long', costAssumption)
          ),
          dataTier,
          allowSyntheticDiagnostic
        ),
        evaluateGroupDecision(
          'r3_up_low_er',
          `حرکت صعودی پُرنوسان (ER < ${erThr})`,
          'long',
          horizons.map((h) =>
            buildHorizonMetrics(candles, tfMs, timeframe, upLowEr, erSeries, strata, h, 'long', costAssumption)
          ),
          dataTier,
          allowSyntheticDiagnostic
        ),
        evaluateGroupDecision(
          'r3_dn_high_er',
          `حرکت نزولی با کارایی بالا (ER >= ${erThr})`,
          'short',
          horizons.map((h) =>
            buildHorizonMetrics(candles, tfMs, timeframe, dnHighEr, erSeries, strata, h, 'short', costAssumption)
          ),
          dataTier,
          allowSyntheticDiagnostic
        ),
        evaluateGroupDecision(
          'r3_dn_low_er',
          `حرکت نزولی پُرنوسان (ER < ${erThr})`,
          'short',
          horizons.map((h) =>
            buildHorizonMetrics(candles, tfMs, timeframe, dnLowEr, erSeries, strata, h, 'short', costAssumption)
          ),
          dataTier,
          allowSyntheticDiagnostic
        ),
      ];

      return {
        groups,
        meanDecel: decelSamples.length > 0 ? roundNum(mean(decelSamples), 4) : null,
      };
    };

    const primaryRun = runR3(w);
    const sensitivityChecks: SensitivityCheckResult[] = [];
    if (includeSensitivity) {
      const pH = horizons[Math.min(1, horizons.length - 1)];
      for (const altW of [8, 16]) {
        if (altW === w) continue;
        const alt = runR3(altW);
        const grp = alt.groups[0];
        const m = grp.horizons[Math.min(1, grp.horizons.length - 1)];
        sensitivityChecks.push({
          label: `پنجره W=${altW} (صعودی با ER >= ${erThr})`,
          paramSummary: `W=${altW}, impulse >= ${impMult} ATR`,
          primaryHorizonBars: pH,
          groupId: 'r3_up_high_er',
          nEvents: m.nEvents,
          nEff: m.nEff,
          diffVsControlPct: m.diffVsControlPct,
          netAfter1xCostPct: m.slippageStress[0]?.netMeanAfterCostPct ?? 0,
          decision: grp.decision,
        });
      }
    }

    const overall = summarizeOverallDecision(primaryRun.groups, dataTier, allowSyntheticDiagnostic);
    return {
      familyId,
      familyLabel: makeFamilyLabel(familyId),
      timeframe,
      splitSegment,
      dataTier,
      totalBarsEvaluated: candles.length,
      usableCompleteBars,
      decision: overall.decision,
      failureReasons: overall.failureReasons,
      primaryHorizons: horizons,
      groups: primaryRun.groups,
      sensitivityChecks,
      warnings,
      methodologyNote,
      diagnostics: {
        windowW: w,
        impulseAtrMult: impMult,
        erThreshold: erThr,
        meanDecelerationDiagnostic: primaryRun.meanDecel,
      },
    };
  }

  // R4 — Post-Shock Dynamics
  const shockMult = options.r4ShockAtrMult ?? 2.5;
  const strongClvThr = options.r4StrongClvThreshold ?? 0.4;
  const clvSeries: UsableFloatArray = candles.map((c) => computeClv(c));
  const volSeries: UsableFloatArray = candles.map((c) => c.volume);

  const runR4 = (mult: number) => {
    const signedClvSeries: UsableFloatArray = new Array(candles.length).fill(null);
    const upStrong: number[] = [];
    const upReject: number[] = [];
    const dnStrong: number[] = [];
    const dnReject: number[] = [];
    const relVolSamples: number[] = [];

    for (let t = 96; t < candles.length; t++) {
      if (candles[t].status !== 'complete') continue;
      const atrPrev = atr48[t - 1];
      if (atrPrev === null || atrPrev <= 0) continue;
      const body = candles[t].close - candles[t].open;
      if (Math.abs(body) / atrPrev < mult) continue;
      const clv = clvSeries[t];
      if (clv === null) continue;
      const dir = body >= 0 ? 1 : -1;
      const sClv = dir * clv;
      signedClvSeries[t] = sClv;

      const vMed = computePriorWindowMedian(volSeries, t, 96);
      if (vMed !== null && vMed > 0) {
        relVolSamples.push(candles[t].volume / vMed);
      }

      if (dir > 0) {
        if (sClv >= strongClvThr) upStrong.push(t);
        else upReject.push(t);
      } else {
        if (sClv >= strongClvThr) dnStrong.push(t);
        else dnReject.push(t);
      }
    }

    const groups: EventStudyGroupResult[] = [
      evaluateGroupDecision(
        'r4_up_strong',
        `شوک صعودی با کلوز قوی (signedCLV >= ${strongClvThr})`,
        'long',
        horizons.map((h) =>
          buildHorizonMetrics(candles, tfMs, timeframe, upStrong, signedClvSeries, strata, h, 'long', costAssumption)
        ),
        dataTier,
        allowSyntheticDiagnostic
      ),
      evaluateGroupDecision(
        'r4_up_reject',
        `شوک صعودی با رد شدن قیمت (signedCLV < ${strongClvThr})`,
        'short',
        horizons.map((h) =>
          buildHorizonMetrics(candles, tfMs, timeframe, upReject, signedClvSeries, strata, h, 'short', costAssumption)
        ),
        dataTier,
        allowSyntheticDiagnostic
      ),
      evaluateGroupDecision(
        'r4_dn_strong',
        `شوک نزولی با کلوز قوی (signedCLV >= ${strongClvThr})`,
        'short',
        horizons.map((h) =>
          buildHorizonMetrics(candles, tfMs, timeframe, dnStrong, signedClvSeries, strata, h, 'short', costAssumption)
        ),
        dataTier,
        allowSyntheticDiagnostic
      ),
      evaluateGroupDecision(
        'r4_dn_reject',
        `شوک نزولی با رد شدن قیمت (signedCLV < ${strongClvThr})`,
        'long',
        horizons.map((h) =>
          buildHorizonMetrics(candles, tfMs, timeframe, dnReject, signedClvSeries, strata, h, 'long', costAssumption)
        ),
        dataTier,
        allowSyntheticDiagnostic
      ),
    ];

    return {
      groups,
      meanRelVol: relVolSamples.length > 0 ? roundNum(mean(relVolSamples), 3) : null,
    };
  };

  const primaryRun = runR4(shockMult);
  const sensitivityChecks: SensitivityCheckResult[] = [];
  if (includeSensitivity) {
    const pH = horizons[Math.min(1, horizons.length - 1)];
    for (const altMult of [2.0, 3.0]) {
      if (altMult === shockMult) continue;
      const alt = runR4(altMult);
      const grp = alt.groups[0];
      const m = grp.horizons[Math.min(1, grp.horizons.length - 1)];
      sensitivityChecks.push({
        label: `آستانه شوک ${altMult}× ATR(48) (صعودی با کلوز قوی)`,
        paramSummary: `body >= ${altMult} ATR`,
        primaryHorizonBars: pH,
        groupId: 'r4_up_strong',
        nEvents: m.nEvents,
        nEff: m.nEff,
        diffVsControlPct: m.diffVsControlPct,
        netAfter1xCostPct: m.slippageStress[0]?.netMeanAfterCostPct ?? 0,
        decision: grp.decision,
      });
    }
  }

  const overall = summarizeOverallDecision(primaryRun.groups, dataTier, allowSyntheticDiagnostic);
  return {
    familyId,
    familyLabel: makeFamilyLabel(familyId),
    timeframe,
    splitSegment,
    dataTier,
    totalBarsEvaluated: candles.length,
    usableCompleteBars,
    decision: overall.decision,
    failureReasons: overall.failureReasons,
    primaryHorizons: horizons,
    groups: primaryRun.groups,
    sensitivityChecks,
    warnings,
    methodologyNote,
    diagnostics: {
      shockAtrMult: shockMult,
      strongClvThreshold: strongClvThr,
      meanRelativeVolume: primaryRun.meanRelVol,
    },
  };
}
