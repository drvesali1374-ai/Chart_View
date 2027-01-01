import type {
  TrendDirection,
  TrendFeatureMeta,
  TrendFeatureSnapshot,
  TrendFeatureStat,
  TrendStageAnatomy,
  TrendStageId,
} from '../../../types/trendForensics';
import { computeEffectiveSampleSize } from '../../research/eventStudy';
import { createMulberry32 } from '../../research/nullMarket';
import { TREND_STAGE_LABELS_FA, finiteMean, finiteStd, medianOf, quantileSorted } from '../defaults';

function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-ax * ax);
  return sign * y;
}

/** Two-sided approximate Welch p-value using normal CDF via erf (for conservative reporting). */
function welchApproxPValue(xs: number[], ys: number[]): number | null {
  if (xs.length < 3 || ys.length < 3) return null;
  const mx = finiteMean(xs);
  const my = finiteMean(ys);
  const sx = finiteStd(xs, mx);
  const sy = finiteStd(ys, my);
  if (mx === null || my === null || sx === null || sy === null) return null;
  const se = Math.sqrt((sx * sx) / xs.length + (sy * sy) / ys.length);
  if (se <= 1e-12) return mx === my ? 1 : 0.0001;
  const z = Math.abs(mx - my) / se;
  const p = 1 - erf(z / Math.SQRT2);
  return Math.max(1e-6, Math.min(1, p));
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
  // Subsample deterministically if very large to keep O(N*M) bounded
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

/** Moving-block bootstrap CI for difference in means (preserves autocorrelation structure). */
function blockBootstrapDiffCi(
  xs: number[],
  ys: number[],
  resamples: number,
  seed: number
): { low: number | null; high: number | null } {
  if (xs.length < 4 || ys.length < 4) return { low: null, high: null };
  const rng = createMulberry32(seed);
  const bx = Math.max(1, Math.min(4, Math.floor(xs.length / 4)));
  const by = Math.max(1, Math.min(4, Math.floor(ys.length / 4)));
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

  const runs = Math.min(240, Math.max(40, resamples));
  for (let r = 0; r < runs; r++) {
    diffs.push(drawMean(xs, bx) - drawMean(ys, by));
  }
  diffs.sort((a, b) => a - b);
  const lo = quantileSorted(diffs, 0.025);
  const hi = quantileSorted(diffs, 0.975);
  return {
    low: lo !== null ? Number(lo.toFixed(4)) : null,
    high: hi !== null ? Number(hi.toFixed(4)) : null,
  };
}

/** Temporal block sign stability: fraction of 3 chronological blocks matching overall effect sign. */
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
 * and trend stage. Applies Benjamini-Hochberg FDR across all evaluated tests.
 */
export function computeTrendFeatureStatistics(params: {
  catalog: TrendFeatureMeta[];
  trendSnapshots: TrendFeatureSnapshot[];
  controlSnapshots: TrendFeatureSnapshot[];
  preTrendOffsets: number[];
  fdrAlpha: number;
  bootstrapResamples: number;
  seed: number;
}): {
  featureStats: TrendFeatureStat[];
  anatomies: TrendStageAnatomy[];
  fdrSurvivorsCount: number;
} {
  const { catalog, trendSnapshots, controlSnapshots, preTrendOffsets, fdrAlpha, bootstrapResamples, seed } = params;
  const stages: TrendStageId[] = [
    'pre_trend',
    'early_trigger',
    'initial_impulse',
    'trend_development',
    'maturity_exhaustion',
    'termination_reversal',
  ];
  const directions: TrendDirection[] = ['bullish', 'bearish'];

  // Filter Discovery segment when available, otherwise use all provided snapshots
  const hasDisc = trendSnapshots.some((s) => s.splitSegment === 'discovery');
  const tSnaps = hasDisc ? trendSnapshots.filter((s) => s.splitSegment === 'discovery') : trendSnapshots;
  const cSnaps = hasDisc ? controlSnapshots.filter((s) => s.splitSegment === 'discovery') : controlSnapshots;

  const featureStats: TrendFeatureStat[] = [];

  for (const direction of directions) {
    const dirControls = cSnaps.filter((s) => s.direction === direction);

    for (const stage of stages) {
      const stageSnaps = tSnaps.filter((s) => s.direction === direction && s.stage === stage);
      // For pre_trend, focus main table on the latest pre-trend snapshot (-1 or closest)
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
        const cVals: number[] = [];
        for (const s of dirControls) {
          const v = s.features[meta.id];
          if (v !== null && v !== undefined && Number.isFinite(v)) {
            cVals.push(v);
          }
        }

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
          unavailableReason = 'نمونه کافی برای آزمون آماری موجود نیست';
        }

        const tVals = tPairs.map((p) => p.val);
        const sortedT = [...tVals].sort((a, b) => a - b);
        const trendMean = finiteMean(tVals);
        const trendStd = finiteStd(tVals, trendMean);
        const controlMean = finiteMean(cVals);
        const controlStd = finiteStd(cVals, controlMean);
        const controlMedian = medianOf(cVals);

        // Compute genuine non-overlapping effective sample size from sorted bar indices
        const effN = tPairs.length > 0
          ? computeEffectiveSampleSize(
              tPairs.map((p) => p.barIdx).sort((a, b) => a - b),
              6
            )
          : 0;

        let cohensD: number | null = null;
        let cliffsDelta: number | null = null;
        let ciLow: number | null = null;
        let ciHigh: number | null = null;
        let pValue: number | null = null;
        let blockStabilityPct = 0;
        let blocksCount = 0;

        if (!unavailableReason) {
          cohensD = computeCohensD(tVals, cVals);
          cliffsDelta = computeCliffsDelta(tVals, cVals);
          const boot = blockBootstrapDiffCi(tVals, cVals, bootstrapResamples, seed + fIdx * 13);
          ciLow = boot.low;
          ciHigh = boot.high;
          pValue = welchApproxPValue(tVals, cVals);
          const diff = (trendMean ?? 0) - (controlMean ?? 0);
          const stab = computeBlockSignStability(tPairs, controlMedian, diff);
          blockStabilityPct = stab.stabilityPct;
          blocksCount = stab.blocksCount;
        }

        // Permutation importance proxy scaled conservatively by |cohensD| * stability
        const permutationImportance =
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
          effectiveN: effN,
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
          pValue: pValue !== null ? Number(pValue.toFixed(5)) : null,
          fdrQValue: null,
          fdrSignificant: false,
          blockStabilityPct,
          blocksCount,
          permutationImportance,
          // Honest inference labeling: descriptive association only (never falsely claim causality)
          inferenceLevel: stage === 'pre_trend' ? 'association' : 'association',
          unavailableReason,
        });
      }
    }
  }

  // Apply BH-FDR across all valid pre_trend tests (and all stage tests globally)
  const qValues = applyBenjaminiHochbergFdr(featureStats.map((fs) => fs.pValue));
  let fdrSurvivorsCount = 0;
  for (let i = 0; i < featureStats.length; i++) {
    featureStats[i].fdrQValue = qValues[i];
    const sig = qValues[i] !== null && qValues[i]! <= fdrAlpha;
    featureStats[i].fdrSignificant = sig;
    if (sig && featureStats[i].stage === 'pre_trend') {
      fdrSurvivorsCount++;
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
          ? computeEffectiveSampleSize(
              stageSnapsForEff.map((s) => s.barIdx).sort((a, b) => a - b),
              6
            )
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

  return { featureStats, anatomies, fdrSurvivorsCount };
}
