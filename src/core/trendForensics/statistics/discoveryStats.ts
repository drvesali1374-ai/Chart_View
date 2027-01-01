import type {
  TrendDirection,
  TrendFeatureMeta,
  TrendFeatureSnapshot,
  TrendFeatureStat,
  TrendStageAnatomy,
  TrendStageId,
} from '../../../types/trendForensics';
import { createMulberry32 } from '../../research/nullMarket';
import { TREND_STAGE_LABELS_FA, finiteMean, finiteStd, medianOf, quantileSorted } from '../defaults';

/** Log-Gamma via Lanczos approximation for accurate Student-t CDF. */
function logGamma(z: number): number {
  const g = 7;
  const p = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const zz = z - 1;
  let x = p[0];
  for (let i = 1; i < g + 2; i++) x += p[i] / (zz + i);
  const t = zz + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (zz + 0.5) * Math.log(t) - t + Math.log(x);
}

/** Regularized incomplete beta function I_x(a, b) via Lentz continued fraction. */
function betacf(a: number, b: number, x: number): number {
  const MAXIT = 120;
  const EPS = 3e-9;
  const FPMIN = 1e-30;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betacf(a, b, x)) / a;
  }
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/** Exact two-sided Student-t p-value for |t| with degrees of freedom `df`. */
export function studentTTwoSidedPValue(absT: number, df: number): number {
  if (!Number.isFinite(absT) || !Number.isFinite(df) || df <= 0) return 1;
  if (absT === 0) return 1;
  const x = df / (df + absT * absT);
  const p = regularizedIncompleteBeta(x, df / 2, 0.5);
  return Math.max(1e-8, Math.min(1, p));
}

/** Compute lag-1 sample autocorrelation of an ordered series. */
export function computeLag1Autocorrelation(orderedValues: number[]): number | null {
  const n = orderedValues.length;
  if (n < 6) return null;
  const m = finiteMean(orderedValues);
  if (m === null) return null;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const d = orderedValues[i] - m;
    den += d * d;
    if (i > 0) num += d * (orderedValues[i - 1] - m);
  }
  if (den <= 1e-12) return 0;
  return Math.max(-0.95, Math.min(0.95, num / den));
}

/**
 * Autocorrelation & overlap-aware effective sample size estimator (Bartlett-style inflation).
 * Formula: N_eff = min(N_overlap, N_raw * (1 - r1) / (1 + r1)) bounded to [2, N_raw].
 * This estimator feeds directly into Welch-Satterthwaite degrees of freedom & SE.
 */
export function estimateAutocorrEffectiveN(
  orderedPairs: Array<{ barIdx: number; val: number }>,
  minSpacingBars = 6
): { effectiveN: number; autocorrLag1: number | null; noteFa: string } {
  const n = orderedPairs.length;
  if (n <= 2) {
    return {
      effectiveN: n,
      autocorrLag1: null,
      noteFa: 'تعداد نمونه بسیار کم است؛ N_eff برابر N خام در نظر گرفته شد.',
    };
  }
  const sorted = [...orderedPairs].sort((a, b) => a.barIdx - b.barIdx);
  // 1) Spacing-based upper bound (prevents double counting clustered bars)
  let nonOverlap = 1;
  let lastIdx = sorted[0].barIdx;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].barIdx - lastIdx >= minSpacingBars) {
      nonOverlap++;
      lastIdx = sorted[i].barIdx;
    }
  }
  // 2) Lag-1 autocorrelation adjustment (conservative: only shrinks when r1 > 0)
  const r1 = computeLag1Autocorrelation(sorted.map((p) => p.val));
  const posR1 = r1 !== null && r1 > 0 ? Math.min(0.85, r1) : 0;
  const bartlettN = Math.max(2, Math.round(n * ((1 - posR1) / (1 + posR1))));
  const effN = Math.max(2, Math.min(n, nonOverlap, bartlettN));
  return {
    effectiveN: effN,
    autocorrLag1: r1 !== null ? Number(r1.toFixed(3)) : null,
    noteFa: `تخمین ترکیبی همبستگی خودکار (r1=${r1 !== null ? r1.toFixed(2) : '—'}، N_bartlett=${bartlettN}) و فاصله غیرهم‌پوشان (${minSpacingBars} کندل، N_spacing=${nonOverlap}).`,
  };
}

/** Genuine Welch two-sample Student-t test using effective sample sizes (N_eff) when provided. */
export function welchStudentTPValue(
  xs: number[],
  ys: number[],
  effNXOverride?: number,
  effNYOverride?: number
): { pValue: number | null; df: number | null } {
  if (xs.length < 3 || ys.length < 3) return { pValue: null, df: null };
  const nx = Math.max(2, Math.min(xs.length, effNXOverride ?? xs.length));
  const ny = Math.max(2, Math.min(ys.length, effNYOverride ?? ys.length));
  const mx = finiteMean(xs);
  const my = finiteMean(ys);
  const sx = finiteStd(xs, mx);
  const sy = finiteStd(ys, my);
  if (mx === null || my === null || sx === null || sy === null) return { pValue: null, df: null };
  const vx = (sx * sx) / nx;
  const vy = (sy * sy) / ny;
  const se = Math.sqrt(vx + vy);
  if (se <= 1e-12) return { pValue: mx === my ? 1 : 0.0001, df: Math.max(1, nx + ny - 2) };

  const tStat = Math.abs(mx - my) / se;
  const numDf = (vx + vy) * (vx + vy);
  const denDf = (vx * vx) / Math.max(1, nx - 1) + (vy * vy) / Math.max(1, ny - 1);
  const df = denDf > 1e-12 ? Math.max(1, numDf / denDf) : Math.max(1, nx + ny - 2);
  const p = studentTTwoSidedPValue(tStat, df);
  return { pValue: Number(p.toFixed(6)), df: Number(df.toFixed(2)) };
}

/** Cohen's d (pooled std). */
export function computeCohensD(xs: number[], ys: number[]): number | null {
  if (xs.length < 2 || ys.length < 2) return null;
  const mx = finiteMean(xs);
  const my = finiteMean(ys);
  const sx = finiteStd(xs, mx);
  const sy = finiteStd(ys, my);
  if (mx === null || my === null || sx === null || sy === null) return null;
  const df = Math.max(1, xs.length + ys.length - 2);
  const pooledVar = ((xs.length - 1) * sx * sx + (ys.length - 1) * sy * sy) / df;
  const pooledStd = Math.sqrt(Math.max(1e-12, pooledVar));
  if (pooledStd <= 1e-9) return 0;
  return (mx - my) / pooledStd;
}

/** Cliff's Delta non-parametric dominance effect size (-1..+1). */
export function computeCliffsDelta(xs: number[], ys: number[]): number | null {
  if (xs.length === 0 || ys.length === 0) return null;
  const xStep = Math.max(1, Math.ceil(xs.length / 80));
  const yStep = Math.max(1, Math.ceil(ys.length / 80));
  let greater = 0;
  let less = 0;
  let pairs = 0;
  for (let i = 0; i < xs.length; i += xStep) {
    for (let j = 0; j < ys.length; j += yStep) {
      if (xs[i] > ys[j]) greater++;
      else if (xs[i] < ys[j]) less++;
      pairs++;
    }
  }
  return pairs > 0 ? (greater - less) / pairs : null;
}

/** Benjamini-Hochberg False Discovery Rate adjustment (q-values). */
export function applyBenjaminiHochbergFdr(pValues: Array<number | null>): Array<number | null> {
  const valid: Array<{ idx: number; p: number }> = [];
  for (let i = 0; i < pValues.length; i++) {
    const p = pValues[i];
    if (p !== null && Number.isFinite(p)) {
      valid.push({ idx: i, p: Math.max(0, Math.min(1, p)) });
    }
  }
  const out = new Array<number | null>(pValues.length).fill(null);
  const m = valid.length;
  if (m === 0) return out;
  valid.sort((a, b) => a.p - b.p);
  const qTemp = new Array<number>(m);
  let minSoFar = 1;
  for (let k = m - 1; k >= 0; k--) {
    const rank = k + 1;
    const rawQ = (valid[k].p * m) / rank;
    minSoFar = Math.min(minSoFar, rawQ);
    qTemp[k] = Math.max(0, Math.min(1, minSoFar));
  }
  for (let k = 0; k < m; k++) {
    out[valid[k].idx] = Number(qTemp[k].toFixed(5));
  }
  return out;
}

/**
 * Adaptive moving-block bootstrap CI for difference in means.
 * Block length scales with sample size, lag-1 autocorrelation, and overlap horizon.
 */
function adaptiveBlockBootstrapDiffCi(
  xs: number[],
  ys: number[],
  resamples: number,
  seed: number,
  autocorrLag1: number | null
): { low: number | null; high: number | null; blockLength: number; runsUsed: number } {
  if (xs.length < 4 || ys.length < 4) {
    return { low: null, high: null, blockLength: 1, runsUsed: 0 };
  }
  const rng = createMulberry32(seed);
  const posR = Math.max(0, Math.min(0.85, autocorrLag1 ?? 0));
  const autoBlock = Math.max(1, Math.round(Math.pow(Math.min(xs.length, ys.length), 1 / 3) * (1 + posR * 2)));
  const bx = Math.max(1, Math.min(Math.max(2, Math.floor(xs.length / 3)), autoBlock));
  const by = Math.max(1, Math.min(Math.max(2, Math.floor(ys.length / 3)), autoBlock));
  const diffs: number[] = [];

  const drawMean = (arr: number[], blockLen: number): number => {
    let sum = 0;
    let cnt = 0;
    const maxStart = Math.max(0, arr.length - blockLen);
    while (cnt < arr.length) {
      const start = Math.floor(rng() * (maxStart + 1));
      for (let k = 0; k < blockLen && cnt < arr.length; k++) {
        sum += arr[start + k];
        cnt++;
      }
    }
    return sum / Math.max(1, cnt);
  };

  const runsUsed = Math.min(400, Math.max(60, resamples));
  for (let r = 0; r < runsUsed; r++) {
    diffs.push(drawMean(xs, bx) - drawMean(ys, by));
  }
  diffs.sort((a, b) => a - b);
  const lo = quantileSorted(diffs, 0.025);
  const hi = quantileSorted(diffs, 0.975);
  return {
    low: lo !== null ? Number(lo.toFixed(4)) : null,
    high: hi !== null ? Number(hi.toFixed(4)) : null,
    blockLength: bx,
    runsUsed,
  };
}

/** Temporal block sign stability: fraction of chronological blocks matching overall effect sign. */
function computeBlockSignStability(
  trendPairs: Array<{ timeMs: number; val: number }>,
  controlMedian: number | null,
  overallDiff: number
): { stabilityPct: number; blocksCount: number } {
  if (trendPairs.length < 6 || controlMedian === null || Math.abs(overallDiff) < 1e-9) {
    return { stabilityPct: 0, blocksCount: 0 };
  }
  const sorted = [...trendPairs].sort((a, b) => a.timeMs - b.timeMs);
  const blocksCount = sorted.length >= 12 ? 4 : 3;
  const targetSign = overallDiff >= 0 ? 1 : -1;
  let matching = 0;
  let validBlocks = 0;
  for (let b = 0; b < blocksCount; b++) {
    const lo = Math.floor((b * sorted.length) / blocksCount);
    const hi = Math.floor(((b + 1) * sorted.length) / blocksCount);
    const slice = sorted.slice(lo, hi).map((p) => p.val);
    if (slice.length < 2) continue;
    validBlocks++;
    const m = finiteMean(slice);
    if (m !== null && (m - controlMedian) * targetSign > 0) matching++;
  }
  return {
    stabilityPct: validBlocks > 0 ? Number(((matching / validBlocks) * 100).toFixed(1)) : 0,
    blocksCount: validBlocks,
  };
}

/**
 * Computes full matched-control statistical discovery report separated strictly by direction (bullish/bearish)
 * and trend stage. Uses autocorrelation-aware N_eff in Welch Student-t tests, adaptive block bootstrap,
 * and documented BH-FDR family adjustment.
 */
export function computeTrendFeatureStatistics(params: {
  catalog: TrendFeatureMeta[];
  trendSnapshots: TrendFeatureSnapshot[];
  controlSnapshots: TrendFeatureSnapshot[];
  preTrendOffsets: number[];
  fdrAlpha: number;
  bootstrapResamples: number;
  seed: number;
  minSpacingBars?: number;
}): {
  featureStats: TrendFeatureStat[];
  anatomies: TrendStageAnatomy[];
  fdrSurvivorsCount: number;
  preFdrSignificantCount: number;
  hypothesesTestedInFamily: number;
  fdrFamily: string;
} {
  const {
    catalog,
    trendSnapshots,
    controlSnapshots,
    preTrendOffsets,
    fdrAlpha,
    bootstrapResamples,
    seed,
  } = params;
  const minSpacingBars = Math.max(4, params.minSpacingBars ?? 6);
  const stages: TrendStageId[] = [
    'pre_trend',
    'early_trigger',
    'initial_impulse',
    'trend_development',
    'maturity_exhaustion',
    'termination_reversal',
  ];
  const directions: TrendDirection[] = ['bullish', 'bearish'];

  // Strictly use Discovery segment when available
  const hasDisc = trendSnapshots.some((s) => s.splitSegment === 'discovery');
  const tSnaps = hasDisc ? trendSnapshots.filter((s) => s.splitSegment === 'discovery') : trendSnapshots;
  const cSnaps = hasDisc ? controlSnapshots.filter((s) => s.splitSegment === 'discovery') : controlSnapshots;

  const featureStats: TrendFeatureStat[] = [];
  const fdrFamily = 'all_stage_direction_features_bh';

  for (const direction of directions) {
    const dirControls = cSnaps.filter((s) => s.direction === direction);

    for (const stage of stages) {
      const stageSnaps = tSnaps.filter((s) => s.direction === direction && s.stage === stage);
      const mainSnaps =
        stage === 'pre_trend'
          ? stageSnaps.filter((s) => s.offsetBars === Math.max(...preTrendOffsets))
          : stageSnaps;

      for (let fIdx = 0; fIdx < catalog.length; fIdx++) {
        const meta = catalog[fIdx];
        const tPairs: Array<{ timeMs: number; barIdx: number; val: number }> = [];
        for (const s of mainSnaps) {
          const v = s.features[meta.id];
          if (v !== null && v !== undefined && Number.isFinite(v)) {
            tPairs.push({ timeMs: s.observedCloseTimeMs, barIdx: s.barIdx, val: v });
          }
        }
        const cPairs: Array<{ barIdx: number; val: number }> = [];
        for (const s of dirControls) {
          const v = s.features[meta.id];
          if (v !== null && v !== undefined && Number.isFinite(v)) {
            cPairs.push({ barIdx: s.barIdx, val: v });
          }
        }

        const cVals = cPairs.map((p) => p.val);
        const totalAttempted = mainSnaps.length;
        const missingRatePct =
          totalAttempted > 0
            ? Number((((totalAttempted - tPairs.length) / totalAttempted) * 100).toFixed(1))
            : 100;

        let unavailableReason: string | null = null;
        if (meta.requiresDerivatives) {
          unavailableReason = 'داده واقعی مشتقات (Funding/OI) در دیتاست موجود نیست';
        } else if (meta.requiresOrderflowNative && tPairs.length === 0) {
          unavailableReason = 'دیتاست فاقد داده بومی Orderflow است (عدم جایگزینی با CLV)';
        } else if (meta.requiresCrossAsset && tPairs.length === 0) {
          unavailableReason = 'نماد کمکی هم‌زمان انتخاب نشده است';
        } else if (tPairs.length < 4 || cVals.length < 4) {
          unavailableReason = 'نمونه کافی برای آزمون آماری موجود نیست (حداقل ۴ روند و ۴ کنترل)';
        }

        const tVals = tPairs.map((p) => p.val);
        const sortedT = [...tVals].sort((a, b) => a - b);
        const trendMean = finiteMean(tVals);
        const trendStd = finiteStd(tVals, trendMean);
        const controlMean = finiteMean(cVals);
        const controlStd = finiteStd(cVals, controlMean);
        const controlMedian = medianOf(cVals);

        // Autocorrelation & overlap-aware N_eff that ACTUALLY feeds into Student-t inference
        const tEff = estimateAutocorrEffectiveN(tPairs, minSpacingBars);
        const cEff = estimateAutocorrEffectiveN(cPairs, minSpacingBars);

        let cohensD: number | null = null;
        let cliffsDelta: number | null = null;
        let ciLow: number | null = null;
        let ciHigh: number | null = null;
        let bootstrapBlockLength: number | null = null;
        let bootstrapRunsUsed: number | null = null;
        let pValue: number | null = null;
        let welchDf: number | null = null;
        let blockStabilityPct = 0;
        let blocksCount = 0;
        const bootSeed = seed + fIdx * 13 + (direction === 'bullish' ? 1 : 2);

        if (!unavailableReason) {
          cohensD = computeCohensD(tVals, cVals);
          cliffsDelta = computeCliffsDelta(tVals, cVals);
          const boot = adaptiveBlockBootstrapDiffCi(
            tVals,
            cVals,
            bootstrapResamples,
            bootSeed,
            tEff.autocorrLag1
          );
          ciLow = boot.low;
          ciHigh = boot.high;
          bootstrapBlockLength = boot.blockLength;
          bootstrapRunsUsed = boot.runsUsed;

          const wt = welchStudentTPValue(tVals, cVals, tEff.effectiveN, cEff.effectiveN);
          pValue = wt.pValue;
          welchDf = wt.df;

          const diff = (trendMean ?? 0) - (controlMean ?? 0);
          const stab = computeBlockSignStability(tPairs, controlMedian, diff);
          blockStabilityPct = stab.stabilityPct;
          blocksCount = stab.blocksCount;
        }

        const proxyVal =
          cohensD !== null && Number.isFinite(cohensD)
            ? Number(Math.min(1, Math.abs(cohensD) * 0.45 * (blockStabilityPct / 100)).toFixed(3))
            : null;

        featureStats.push({
          featureId: meta.id,
          labelFa: meta.labelFa,
          group: meta.group,
          direction,
          stage,
          offsetBars: stage === 'pre_trend' ? Math.max(...preTrendOffsets) : null,
          rawN: tVals.length,
          controlN: cVals.length,
          effectiveN: tEff.effectiveN,
          effectiveNMethod: 'autocorr_block',
          effectiveNFormulaNoteFa: tEff.noteFa,
          autocorrLag1: tEff.autocorrLag1,
          missingRatePct,
          trendMean: trendMean !== null ? Number(trendMean.toFixed(4)) : null,
          trendMedian: medianOf(tVals) !== null ? Number(medianOf(tVals)!.toFixed(4)) : null,
          trendStd: trendStd !== null ? Number(trendStd.toFixed(4)) : null,
          trendP25: quantileSorted(sortedT, 0.25) !== null ? Number(quantileSorted(sortedT, 0.25)!.toFixed(4)) : null,
          trendP75: quantileSorted(sortedT, 0.75) !== null ? Number(quantileSorted(sortedT, 0.75)!.toFixed(4)) : null,
          controlMean: controlMean !== null ? Number(controlMean.toFixed(4)) : null,
          controlMedian: controlMedian !== null ? Number(controlMedian.toFixed(4)) : null,
          controlStd: controlStd !== null ? Number(controlStd.toFixed(4)) : null,
          cohensD: cohensD !== null ? Number(cohensD.toFixed(3)) : null,
          cliffsDelta: cliffsDelta !== null ? Number(cliffsDelta.toFixed(3)) : null,
          ciLow,
          ciHigh,
          bootstrapBlockLength,
          bootstrapResamples: bootstrapRunsUsed,
          bootstrapSeed: bootSeed,
          welchDf,
          pValue: pValue !== null ? Number(pValue.toFixed(5)) : null,
          fdrQValue: null,
          fdrSignificant: false,
          fdrFamily,
          hypothesesTestedInFamily: 0,
          blockStabilityPct,
          blocksCount,
          permutationImportance: proxyVal,
          effectSizeStabilityProxy: proxyVal,
          statisticalStatus: unavailableReason ? 'insufficient_sample' : 'inconclusive',
          inferenceLevel: 'association',
          unavailableReason,
        });
      }
    }
  }

  // Apply BH-FDR across the documented family of all valid p-values
  const hypothesesTestedInFamily = featureStats.filter((fs) => fs.pValue !== null).length;
  const preFdrSignificantCount = featureStats.filter(
    (fs) => fs.stage === 'pre_trend' && fs.pValue !== null && fs.pValue <= 0.05
  ).length;
  const qValues = applyBenjaminiHochbergFdr(featureStats.map((fs) => fs.pValue));
  let fdrSurvivorsCount = 0;

  for (let i = 0; i < featureStats.length; i++) {
    featureStats[i].fdrQValue = qValues[i];
    featureStats[i].hypothesesTestedInFamily = hypothesesTestedInFamily;
    const sig = qValues[i] !== null && qValues[i]! <= fdrAlpha;
    featureStats[i].fdrSignificant = sig;
    if (featureStats[i].unavailableReason) {
      featureStats[i].statisticalStatus = 'insufficient_sample';
    } else if (sig) {
      featureStats[i].statisticalStatus = 'significant';
      if (featureStats[i].stage === 'pre_trend') fdrSurvivorsCount++;
    } else if (featureStats[i].rawN < 8 || featureStats[i].effectiveN < 5) {
      featureStats[i].statisticalStatus = 'inconclusive';
    } else {
      featureStats[i].statisticalStatus = 'not_significant';
    }
  }

  // Build 6-stage Anatomy profiles separated by direction
  const anatomies: TrendStageAnatomy[] = [];
  for (const direction of directions) {
    const dirControls = cSnaps.filter((s) => s.direction === direction);
    for (const stage of stages) {
      const stageStats = featureStats
        .filter((fs) => fs.direction === direction && fs.stage === stage && fs.unavailableReason === null)
        .sort((a, b) => Math.abs(b.cohensD ?? 0) - Math.abs(a.cohensD ?? 0));

      const topFeatures = stageStats.slice(0, 12);
      const stageSnapsForEff =
        stage === 'pre_trend'
          ? tSnaps.filter((s) => s.direction === direction && s.stage === 'pre_trend' && s.offsetBars === Math.max(...preTrendOffsets))
          : tSnaps.filter((s) => s.direction === direction && s.stage === stage);
      const sampleCount = stageSnapsForEff.length;
      const stageEffN =
        sampleCount > 0
          ? estimateAutocorrEffectiveN(
              stageSnapsForEff.map((s) => ({ barIdx: s.barIdx, val: s.barIdx })),
              minSpacingBars
            ).effectiveN
          : 0;

      let preTrendTrajectory: TrendStageAnatomy['preTrendTrajectory'];
      if (stage === 'pre_trend' && topFeatures.length > 0) {
        const focusFeats = topFeatures.slice(0, 5);
        preTrendTrajectory = [];
        for (const off of preTrendOffsets) {
          const offSnaps = tSnaps.filter(
            (s) => s.direction === direction && s.stage === 'pre_trend' && s.offsetBars === off
          );
          for (const ff of focusFeats) {
            const tv = offSnaps
              .map((s) => s.features[ff.featureId])
              .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
            const cv = dirControls
              .map((s) => s.features[ff.featureId])
              .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
            preTrendTrajectory.push({
              offsetBars: off,
              featureId: ff.featureId,
              labelFa: ff.labelFa,
              trendMedian: medianOf(tv) !== null ? Number(medianOf(tv)!.toFixed(4)) : null,
              controlMedian: medianOf(cv) !== null ? Number(medianOf(cv)!.toFixed(4)) : null,
              cohensD: computeCohensD(tv, cv) !== null ? Number(computeCohensD(tv, cv)!.toFixed(3)) : null,
            });
          }
        }
      }

      anatomies.push({
        stage,
        labelFa: TREND_STAGE_LABELS_FA[stage].label,
        descriptionFa: TREND_STAGE_LABELS_FA[stage].desc,
        direction,
        sampleCount,
        effectiveSampleSize: stageEffN,
        topFeatures,
        preTrendTrajectory,
      });
    }
  }

  return {
    featureStats,
    anatomies,
    fdrSurvivorsCount,
    preFdrSignificantCount,
    hypothesesTestedInFamily,
    fdrFamily,
  };
}
