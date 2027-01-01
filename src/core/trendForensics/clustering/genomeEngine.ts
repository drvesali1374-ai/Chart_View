import type { Candle } from '../../../types/market';
import type {
  MatrixProfileCoverage,
  TrendClusteringMethodId,
  TrendDirection,
  TrendEvent,
  TrendFeatureSnapshot,
  TrendFeatureStat,
  TrendGenome,
  TrendGenomeInstance,
  TrendMotifOrDiscord,
  TrendScalerParams,
  TrendShapelet,
  TrendStageId,
} from '../../../types/trendForensics';
import { computeEffectiveSampleSize } from '../../research/eventStudy';
import { createMulberry32 } from '../../research/nullMarket';
import {
  TREND_FORENSICS_SCHEMA_VERSION,
  TREND_SCALER_VERSION,
  clamp,
  finiteMean,
  finiteStd,
  medianOf,
  quantileSorted,
  stableFingerprint,
} from '../defaults';

/**
 * Fit missing-aware robust scaler STRICTLY on Discovery samples.
 * Never zero-imputes missing values — records exact missing rates instead.
 */
export function fitDiscoveryScaler(
  featureIds: string[],
  discoveryVectors: Array<Record<string, number | null>>,
  method: 'robust_iqr' | 'zscore' = 'robust_iqr'
): TrendScalerParams {
  const centers: Record<string, number> = {};
  const scales: Record<string, number> = {};
  const missingRatePct: Record<string, number> = {};

  for (const fid of featureIds) {
    const vals: number[] = [];
    for (const row of discoveryVectors) {
      const v = row[fid];
      if (v !== null && v !== undefined && Number.isFinite(v)) vals.push(v);
    }
    const nTotal = Math.max(1, discoveryVectors.length);
    missingRatePct[fid] = Number((((nTotal - vals.length) / nTotal) * 100).toFixed(1));
    if (vals.length < 3) {
      centers[fid] = 0;
      scales[fid] = 1;
      continue;
    }
    if (method === 'robust_iqr') {
      const sorted = [...vals].sort((a, b) => a - b);
      const med = quantileSorted(sorted, 0.5) ?? 0;
      const p25 = quantileSorted(sorted, 0.25) ?? med;
      const p75 = quantileSorted(sorted, 0.75) ?? med;
      const iqr = p75 - p25;
      const stdFallback = finiteStd(vals) ?? 1;
      centers[fid] = med;
      scales[fid] = iqr > 1e-6 ? iqr / 1.349 : stdFallback > 1e-6 ? stdFallback : 1;
    } else {
      const mean = finiteMean(vals) ?? 0;
      const std = finiteStd(vals, mean) ?? 1;
      centers[fid] = mean;
      scales[fid] = std > 1e-6 ? std : 1;
    }
  }

  return {
    method,
    scalerVersion: TREND_SCALER_VERSION,
    featureIds: [...featureIds],
    featureOrdering: [...featureIds],
    missingValueHandling: 'preserve_null_missing_aware',
    centers,
    scales,
    missingRatePct,
    fitOnSegment: 'discovery',
    fitSampleCount: discoveryVectors.length,
  };
}

/** Validate scaler schema & feature ordering lock (throws instead of silent mismatch). */
export function assertScalerCompatible(scaler: TrendScalerParams, expectedFeatureIds?: string[]): void {
  if (!scaler || !Array.isArray(scaler.featureIds)) {
    throw new Error('اسکیلر مدل نامعتبر است (featureIds یافت نشد).');
  }
  if (scaler.scalerVersion !== undefined && scaler.scalerVersion !== TREND_SCALER_VERSION) {
    throw new Error(`عدم تطابق نسخه اسکیلر (${scaler.scalerVersion} ≠ ${TREND_SCALER_VERSION}).`);
  }
  const ordering = scaler.featureOrdering ?? scaler.featureIds;
  if (expectedFeatureIds) {
    if (ordering.length !== expectedFeatureIds.length) {
      throw new Error(`عدم تطابق تعداد ویژگی‌های اسکیلر (${ordering.length} در برابر ${expectedFeatureIds.length}).`);
    }
    for (let i = 0; i < ordering.length; i++) {
      if (ordering[i] !== expectedFeatureIds[i]) {
        throw new Error(`عدم تطابق ترتیب ویژگی‌های اسکیلر در اندیس ${i}: ${ordering[i]} ≠ ${expectedFeatureIds[i]}`);
      }
    }
  }
}

/** Transform a single feature vector using a pre-fit scaler (NO refitting, preserves nulls). */
export function applyScaler(
  row: Record<string, number | null>,
  scaler: TrendScalerParams
): Record<string, number | null> {
  const ordering = scaler.featureOrdering ?? scaler.featureIds;
  const out: Record<string, number | null> = {};
  for (const fid of ordering) {
    const v = row[fid];
    if (v === null || v === undefined || !Number.isFinite(v)) {
      out[fid] = null;
    } else {
      out[fid] = clamp((v - (scaler.centers[fid] ?? 0)) / Math.max(1e-6, scaler.scales[fid] ?? 1), -6, 6);
    }
  }
  return out;
}

/** Missing-aware Euclidean distance scaled by observed dimension overlap. */
export function missingAwareDistance(
  a: Record<string, number | null>,
  b: Record<string, number | null>,
  featureIds: string[]
): number {
  let sq = 0;
  let count = 0;
  for (const fid of featureIds) {
    const av = a[fid];
    const bv = b[fid];
    if (av !== null && av !== undefined && bv !== null && bv !== undefined && Number.isFinite(av) && Number.isFinite(bv)) {
      const d = av - bv;
      sq += d * d;
      count++;
    }
  }
  if (count === 0) return 9.99;
  return Math.sqrt(sq / count);
}

/** Missing-aware Cosine similarity (-1..1). */
export function missingAwareCosine(
  a: Record<string, number | null>,
  b: Record<string, number | null>,
  featureIds: string[]
): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const fid of featureIds) {
    const av = a[fid];
    const bv = b[fid];
    if (av !== null && av !== undefined && bv !== null && bv !== undefined && Number.isFinite(av) && Number.isFinite(bv)) {
      dot += av * bv;
      na += av * av;
      nb += bv * bv;
    }
  }
  if (na <= 1e-12 || nb <= 1e-12) return 0;
  return clamp(dot / Math.sqrt(na * nb), -1, 1);
}

export function distanceToSimilarity(dist: number): number {
  return clamp(1 / (1 + Math.max(0, dist)), 0, 1);
}

/** Sakoe-Chiba constrained Dynamic Time Warping (DTW) distance between z-normalized sequences. */
export function dtwDistanceSakoeChiba(a: number[], b: number[], bandFrac = 0.2): number {
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0) return 9.99;
  const w = Math.max(1, Math.round(Math.max(n, m) * bandFrac), Math.abs(n - m));
  const INF = 1e12;
  const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(INF));
  dp[0][0] = 0;
  for (let i = 1; i <= n; i++) {
    const jStart = Math.max(1, i - w);
    const jEnd = Math.min(m, i + w);
    for (let j = jStart; j <= jEnd; j++) {
      const cost = (a[i - 1] - b[j - 1]) ** 2;
      const bestPrev = Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
      dp[i][j] = cost + bestPrev;
    }
  }
  return Math.sqrt(dp[n][m] / Math.max(n, m));
}

export function zNormalizeSequence(seq: number[]): number[] {
  if (seq.length === 0) return [];
  const mean = finiteMean(seq) ?? 0;
  const std = finiteStd(seq, mean) ?? 0;
  if (std <= 1e-9) return seq.map(() => 0);
  return seq.map((v) => clamp((v - mean) / std, -4, 4));
}

export function extractCausalCloseSequence(candles: Candle[], endIdxInclusive: number, length: number): number[] {
  const start = Math.max(0, endIdxInclusive - length + 1);
  const raw: number[] = [];
  for (let i = start; i <= endIdxInclusive; i++) raw.push(candles[i].close);
  while (raw.length < length) raw.unshift(raw[0] ?? 1);
  return zNormalizeSequence(raw);
}

/**
 * Chunked full-history sliding-window Matrix Profile with overlap matching subsequence length
 * so boundary motifs/discords are NOT missed, with explicit coverage metadata.
 */
export function computeMatrixProfileMotifsWithCoverage(params: {
  candles: Candle[];
  motifLengths: number[];
  chunkSize?: number;
  maxChunks?: number;
}): { items: TrendMotifOrDiscord[]; coverage: MatrixProfileCoverage } {
  const { candles, motifLengths } = params;
  const totalBars = candles.length;
  const maxLen = motifLengths.length > 0 ? Math.max(...motifLengths) : 16;
  const chunkSize = Math.max(180, Math.min(480, params.chunkSize ?? 320));
  const overlapBars = Math.max(maxLen, 16);
  const maxChunks = Math.max(1, params.maxChunks ?? 24);
  const items: TrendMotifOrDiscord[] = [];

  if (totalBars < 30 || motifLengths.length === 0) {
    return {
      items,
      coverage: {
        totalBars,
        processedBars: 0,
        processedTimeRange: null,
        chunkCount: 0,
        chunkSize,
        overlapBars,
        motifsCount: 0,
        discordsCount: 0,
        skippedDueToLimits: false,
        noteFa: 'تعداد کندل‌ها برای محاسبه Matrix Profile کافی نیست.',
      },
    };
  }

  const step = Math.max(chunkSize - overlapBars, overlapBars * 2);
  let start = 0;
  let chunkCount = 0;
  let skippedDueToLimits = false;
  let lastCoveredEnd = 0;

  // Keep globally best motif (min distance) & best discord (max nearest-neighbor distance) per length
  const bestMotifByLen = new Map<number, { dist: number; item: TrendMotifOrDiscord }>();
  const bestDiscordByLen = new Map<number, { dist: number; item: TrendMotifOrDiscord }>();

  while (start < totalBars) {
    if (chunkCount >= maxChunks) {
      skippedDueToLimits = true;
      break;
    }
    const end = Math.min(totalBars, start + chunkSize);
    const sub = candles.slice(start, end);
    chunkCount++;
    lastCoveredEnd = Math.max(lastCoveredEnd, end);

    for (const len of motifLengths) {
      if (sub.length < len * 3) continue;
      const stride = sub.length > 260 ? 2 : 1;
      const seqs: Array<{ idx: number; norm: number[] }> = [];
      for (let i = 0; i <= sub.length - len; i += stride) {
        const raw = new Array<number>(len);
        for (let k = 0; k < len; k++) raw[k] = sub[i + k].close;
        seqs.push({ idx: i, norm: zNormalizeSequence(raw) });
      }
      if (seqs.length < 6) continue;

      let chunkMotifDist = Infinity;
      let chunkMotifPair: [number, number] = [0, 1];
      let chunkDiscordDist = -1;
      let chunkDiscordIdx = 0;

      for (let i = 0; i < seqs.length; i++) {
        let nearest = Infinity;
        let nearestJ = -1;
        for (let j = 0; j < seqs.length; j++) {
          if (Math.abs(seqs[i].idx - seqs[j].idx) < len) continue;
          let sq = 0;
          for (let k = 0; k < len; k++) {
            const d = seqs[i].norm[k] - seqs[j].norm[k];
            sq += d * d;
          }
          const dist = Math.sqrt(sq / len);
          if (dist < nearest) {
            nearest = dist;
            nearestJ = j;
          }
        }
        if (nearestJ >= 0) {
          if (nearest < chunkMotifDist) {
            chunkMotifDist = nearest;
            chunkMotifPair = [i, nearestJ];
          }
          if (nearest > chunkDiscordDist) {
            chunkDiscordDist = nearest;
            chunkDiscordIdx = i;
          }
        }
      }

      const mA = seqs[chunkMotifPair[0]];
      const mB = seqs[chunkMotifPair[1]];
      if (mA && mB && Number.isFinite(chunkMotifDist)) {
        const prev = bestMotifByLen.get(len);
        if (!prev || chunkMotifDist < prev.dist) {
          const delta = mA.norm[len - 1] - mA.norm[0];
          bestMotifByLen.set(len, {
            dist: chunkMotifDist,
            item: {
              id: `motif_${len}_${start + mA.idx}`,
              kind: 'motif',
              lengthBars: len,
              primaryStartIdx: start + mA.idx,
              primaryStartTimeMs: candles[start + mA.idx].openTime,
              matchStartIdx: start + mB.idx,
              matchStartTimeMs: candles[start + mB.idx].openTime,
              distance: Number(chunkMotifDist.toFixed(4)),
              directionHint: delta > 0.4 ? 'bullish' : delta < -0.4 ? 'bearish' : 'neutral',
              normalizedPattern: mA.norm.map((v) => Number(v.toFixed(3))),
              descriptionFa: `موتیف تکرارشونده ${len} کندلی (فاصله نرمال‌شده ${chunkMotifDist.toFixed(2)}، پوشش کل تاریخچه)`,
            },
          });
        }
      }

      const disc = seqs[chunkDiscordIdx];
      if (disc && chunkDiscordDist > 0) {
        const prev = bestDiscordByLen.get(len);
        if (!prev || chunkDiscordDist > prev.dist) {
          const delta = disc.norm[len - 1] - disc.norm[0];
          bestDiscordByLen.set(len, {
            dist: chunkDiscordDist,
            item: {
              id: `discord_${len}_${start + disc.idx}`,
              kind: 'discord',
              lengthBars: len,
              primaryStartIdx: start + disc.idx,
              primaryStartTimeMs: candles[start + disc.idx].openTime,
              matchStartIdx: null,
              matchStartTimeMs: null,
              distance: Number(chunkDiscordDist.toFixed(4)),
              directionHint: delta > 0.4 ? 'bullish' : delta < -0.4 ? 'bearish' : 'neutral',
              normalizedPattern: disc.norm.map((v) => Number(v.toFixed(3))),
              descriptionFa: `الگوی نادر/دیسکورد ${len} کندلی (بیشترین فاصله تا همسایه نزدیک در چانک: ${chunkDiscordDist.toFixed(2)})`,
            },
          });
        }
      }
    }

    if (end >= totalBars) break;
    start += step;
  }

  for (const m of bestMotifByLen.values()) items.push(m.item);
  for (const d of bestDiscordByLen.values()) items.push(d.item);

  return {
    items,
    coverage: {
      totalBars,
      processedBars: lastCoveredEnd,
      processedTimeRange:
        lastCoveredEnd > 0 ? [candles[0].openTime, candles[Math.min(totalBars - 1, lastCoveredEnd - 1)].closeTime] : null,
      chunkCount,
      chunkSize,
      overlapBars,
      motifsCount: bestMotifByLen.size,
      discordsCount: bestDiscordByLen.size,
      skippedDueToLimits,
      noteFa: skippedDueToLimits
        ? `به دلیل سقف تعداد چانک‌ها (${maxChunks})، ${lastCoveredEnd} از ${totalBars} کندل پردازش شد.`
        : `تمام ${totalBars} کندل در ${chunkCount} چانک با هم‌پوشانی ${overlapBars} کندلی پردازش شد.`,
    },
  };
}

/** Backwards-compatible helper returning motif/discord items directly. */
export function computeMatrixProfileMotifs(params: {
  candles: Candle[];
  motifLengths: number[];
  maxBars?: number;
}): TrendMotifOrDiscord[] {
  return computeMatrixProfileMotifsWithCoverage({
    candles: params.candles,
    motifLengths: params.motifLengths,
    chunkSize: params.maxBars ? Math.max(180, Math.min(480, params.maxBars)) : 320,
  }).items;
}

/** Discriminative Shapelet extractor separating pre-trend sequences from matched controls. */
export function extractDiscriminativeShapelets(params: {
  candles: Candle[];
  events: TrendEvent[];
  controlBarIndices: number[];
  windowBars: number;
}): TrendShapelet[] {
  const { candles, events, controlBarIndices, windowBars } = params;
  const len = Math.max(6, Math.min(16, Math.floor(windowBars * 0.75)));
  const ctrlSeqs = controlBarIndices
    .filter((idx) => idx >= len)
    .slice(0, 60)
    .map((idx) => extractCausalCloseSequence(candles, idx, len));
  if (ctrlSeqs.length < 4) return [];

  const shapelets: TrendShapelet[] = [];
  for (const dir of ['bullish', 'bearish'] as TrendDirection[]) {
    const dirEvents = events.filter((e) => e.direction === dir && e.splitSegment === 'discovery' && e.retrospectiveStartIdx > len);
    if (dirEvents.length < 4) continue;
    const trendSeqs = dirEvents.slice(0, 40).map((e) => extractCausalCloseSequence(candles, e.retrospectiveStartIdx - 1, len));

    let bestSep = -Infinity;
    let bestSeq: number[] | null = null;
    let bestThr = 0.8;

    for (let i = 0; i < Math.min(18, trendSeqs.length); i++) {
      const cand = trendSeqs[i];
      const tDists = trendSeqs.map((s) => dtwDistanceSakoeChiba(cand, s, 0.2));
      const cDists = ctrlSeqs.map((s) => dtwDistanceSakoeChiba(cand, s, 0.2));
      const tm = finiteMean(tDists) ?? 1;
      const cm = finiteMean(cDists) ?? 1;
      const sep = cm - tm;
      if (sep > bestSep) {
        bestSep = sep;
        bestSeq = cand;
        bestThr = (tm + cm) / 2;
      }
    }

    if (bestSeq && bestSep > 0.04) {
      shapelets.push({
        id: `shp_${dir}_${len}`,
        featureId: 'close_zscore_seq',
        direction: dir,
        lengthBars: len,
        values: bestSeq.map((v) => Number(v.toFixed(3))),
        distanceThreshold: Number(bestThr.toFixed(3)),
        infoGain: Number(clamp(bestSep * 0.8, 0, 1).toFixed(3)),
        separationScore: Number(bestSep.toFixed(3)),
        descriptionFa:
          dir === 'bullish'
            ? `شپلت تمایزگر صعودی ${len} کندلی (امتیاز جدایش ${bestSep.toFixed(2)})`
            : `شپلت تمایزگر نزولی ${len} کندلی (امتیاز جدایش ${bestSep.toFixed(2)})`,
      });
    }
  }
  return shapelets;
}

function assignClusters(
  vectors: Array<Record<string, number | null>>,
  featureIds: string[],
  kTarget: number,
  method: TrendClusteringMethodId,
  seed: number
): number[] {
  const n = vectors.length;
  const k = Math.max(1, Math.min(kTarget, Math.max(1, Math.floor(n / 3))));
  if (n <= k || k === 1) return vectors.map((_, i) => i % k);

  const distFn = (a: Record<string, number | null>, b: Record<string, number | null>): number =>
    method === 'cosine'
      ? 1 - missingAwareCosine(a, b, featureIds)
      : missingAwareDistance(a, b, featureIds);

  if (method === 'hierarchical') {
    // Bottom-up agglomerative (average-linkage approximation)
    const clusters: number[][] = Array.from({ length: n }, (_, i) => [i]);
    while (clusters.length > k) {
      let bestA = 0;
      let bestB = 1;
      let bestD = Infinity;
      for (let i = 0; i < clusters.length; i++) {
        for (let j = i + 1; j < clusters.length; j++) {
          let sum = 0;
          let cnt = 0;
          for (const a of clusters[i].slice(0, 8)) {
            for (const b of clusters[j].slice(0, 8)) {
              sum += distFn(vectors[a], vectors[b]);
              cnt++;
            }
          }
          const avg = cnt > 0 ? sum / cnt : 9.99;
          if (avg < bestD) {
            bestD = avg;
            bestA = i;
            bestB = j;
          }
        }
      }
      clusters[bestA] = [...clusters[bestA], ...clusters[bestB]];
      clusters.splice(bestB, 1);
    }
    const labels = new Array<number>(n).fill(0);
    clusters.forEach((c, cid) => c.forEach((idx) => (labels[idx] = cid)));
    return labels;
  }

  // Deterministic K-Means++ / K-Medoids initialization
  const rng = createMulberry32(seed);
  const centers: Array<Record<string, number | null>> = [{ ...vectors[Math.floor(rng() * n)] }];
  const centerIdx: number[] = [];
  while (centers.length < k) {
    let bestIdx = 0;
    let bestDist = -1;
    for (let i = 0; i < n; i++) {
      let minD = Infinity;
      for (const c of centers) minD = Math.min(minD, distFn(vectors[i], c));
      if (minD > bestDist) {
        bestDist = minD;
        bestIdx = i;
      }
    }
    centers.push({ ...vectors[bestIdx] });
    centerIdx.push(bestIdx);
  }

  const labels = new Array<number>(n).fill(0);
  for (let iter = 0; iter < 14; iter++) {
    let changed = false;
    for (let i = 0; i < n; i++) {
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < k; c++) {
        const d = distFn(vectors[i], centers[c]);
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      if (labels[i] !== bestC) {
        labels[i] = bestC;
        changed = true;
      }
    }
    if (!changed) break;

    for (let c = 0; c < k; c++) {
      const members = labels.map((l, idx) => (l === c ? idx : -1)).filter((idx) => idx >= 0);
      if (members.length === 0) continue;
      if (method === 'kmedoids') {
        let bestM = members[0];
        let bestCost = Infinity;
        for (const m of members.slice(0, 20)) {
          let cost = 0;
          for (const other of members.slice(0, 20)) cost += distFn(vectors[m], vectors[other]);
          if (cost < bestCost) {
            bestCost = cost;
            bestM = m;
          }
        }
        centers[c] = { ...vectors[bestM] };
      } else {
        const nextC: Record<string, number | null> = {};
        for (const fid of featureIds) {
          const vals = members
            .map((m) => vectors[m][fid])
            .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
          nextC[fid] = vals.length > 0 ? (finiteMean(vals) ?? null) : null;
        }
        centers[c] = nextC;
      }
    }
  }
  return labels;
}

/**
 * Discovers Trend Genomes (separate bullish & bearish families) using Discovery-only scaling.
 * Validation events are assigned to the nearest Discovery Genome without refitting!
 */
export function discoverTrendGenomes(params: {
  runId: string;
  candles: Candle[];
  events: TrendEvent[];
  trendSnapshots: TrendFeatureSnapshot[];
  featureStats: TrendFeatureStat[];
  clusteringMethod: TrendClusteringMethodId;
  clusterCount: number;
  sequenceWindowBars: number;
  seed: number;
}): {
  genomes: TrendGenome[];
  scalerByDirection: Record<TrendDirection, TrendScalerParams>;
  assignedGenomeByEventId: Record<string, string>;
} {
  const { runId, candles, events, trendSnapshots, featureStats, clusteringMethod, clusterCount, sequenceWindowBars, seed } = params;
  const genomes: TrendGenome[] = [];
  const assignedGenomeByEventId: Record<string, string> = {};
  const scalerByDirection: Record<TrendDirection, TrendScalerParams> = {
    bullish: fitDiscoveryScaler([], []),
    bearish: fitDiscoveryScaler([], []),
  };

  // Pick the latest pre_trend snapshot for each event
  const latestPreSnap = new Map<string, TrendFeatureSnapshot>();
  for (const s of trendSnapshots) {
    if (s.stage !== 'pre_trend' || !s.eventId) continue;
    const prev = latestPreSnap.get(s.eventId);
    if (!prev || s.offsetBars > prev.offsetBars) latestPreSnap.set(s.eventId, s);
  }

  for (const direction of ['bullish', 'bearish'] as TrendDirection[]) {
    // Select top available pre_trend features ranked by |cohensD| (strictly excluding high-missing or unavailable)
    let candidateFeats = featureStats
      .filter(
        (fs) =>
          fs.direction === direction &&
          fs.stage === 'pre_trend' &&
          fs.unavailableReason === null &&
          fs.missingRatePct < 55
      )
      .sort((a, b) => Math.abs(b.cohensD ?? 0) - Math.abs(a.cohensD ?? 0))
      .slice(0, 12);

    // Fallback when sample is very small (keeps missing-aware & orderflow-honest filtering intact)
    if (candidateFeats.length < 2) {
      candidateFeats = featureStats
        .filter(
          (fs) =>
            fs.direction === direction &&
            fs.stage === 'pre_trend' &&
            fs.missingRatePct < 55 &&
            fs.rawN >= 2
        )
        .sort((a, b) => a.missingRatePct - b.missingRatePct)
        .slice(0, 10);
    }

    const featureIds = candidateFeats.map((f) => f.featureId);
    const dirEvents = events.filter((e) => e.direction === direction && latestPreSnap.has(e.id));
    const discEvents = dirEvents.filter((e) => e.splitSegment === 'discovery');
    const valEvents = dirEvents.filter((e) => e.splitSegment === 'validation');

    if (discEvents.length < 2 || featureIds.length < 2) {
      scalerByDirection[direction] = fitDiscoveryScaler(featureIds, []);
      continue;
    }

    const discRaw = discEvents.map((e) => latestPreSnap.get(e.id)!.features);
    const scaler = fitDiscoveryScaler(featureIds, discRaw, 'robust_iqr');
    scalerByDirection[direction] = scaler;

    const discScaled = discRaw.map((r) => applyScaler(r, scaler));
    const labels = assignClusters(discScaled, featureIds, clusterCount, clusteringMethod, seed + (direction === 'bullish' ? 7 : 19));
    const uniqueClusters = Array.from(new Set(labels)).sort((a, b) => a - b);

    const bestFdr = candidateFeats
      .map((f) => f.fdrQValue)
      .filter((q): q is number => q !== null)
      .sort((a, b) => a - b)[0] ?? null;

    const dirGenomes: TrendGenome[] = [];

    for (let cIdx = 0; cIdx < uniqueClusters.length; cIdx++) {
      const cid = uniqueClusters[cIdx];
      const memberPositions = labels.map((l, i) => (l === cid ? i : -1)).filter((i) => i >= 0);
      if (memberPositions.length === 0) continue;

      const memberEvents = memberPositions.map((i) => discEvents[i]);
      const memberScaled = memberPositions.map((i) => discScaled[i]);
      const memberRaw = memberPositions.map((i) => discRaw[i]);

      // Representative centroid vector (scaled)
      const repVector: Record<string, number | null> = {};
      const featRanges: Record<string, { p25: number; median: number; p75: number }> = {};
      for (const fid of featureIds) {
        const sv = memberScaled.map((r) => r[fid]).filter((v): v is number => v !== null && Number.isFinite(v));
        repVector[fid] = sv.length > 0 ? Number((medianOf(sv) ?? 0).toFixed(4)) : null;

        const rv = memberRaw
          .map((r) => r[fid])
          .filter((v): v is number => v !== null && Number.isFinite(v))
          .sort((a, b) => a - b);
        if (rv.length > 0) {
          featRanges[fid] = {
            p25: Number((quantileSorted(rv, 0.25) ?? rv[0]).toFixed(4)),
            median: Number((quantileSorted(rv, 0.5) ?? rv[0]).toFixed(4)),
            p75: Number((quantileSorted(rv, 0.75) ?? rv[rv.length - 1]).toFixed(4)),
          };
        }
      }

      // Medoid = real member closest to centroid
      let medoidPos = 0;
      let bestMedDist = Infinity;
      const sims: number[] = [];
      for (let i = 0; i < memberScaled.length; i++) {
        const d = missingAwareDistance(memberScaled[i], repVector, featureIds);
        sims.push(distanceToSimilarity(d));
        if (d < bestMedDist) {
          bestMedDist = d;
          medoidPos = i;
        }
      }
      const medoidEv = memberEvents[medoidPos];
      const repSeq = extractCausalCloseSequence(
        candles,
        Math.max(0, medoidEv.retrospectiveStartIdx - 1),
        sequenceWindowBars
      ).map((v) => Number(v.toFixed(3)));

      const instances: TrendGenomeInstance[] = memberEvents.map((ev, i) => ({
        eventId: ev.id,
        symbol: ev.symbol,
        timeframe: ev.timeframe,
        retrospectiveStartTime: ev.retrospectiveStartTime,
        firstKnownAt: ev.firstKnownAt,
        retrospectiveEndTime: ev.retrospectiveEndTime,
        movePct: ev.movePct,
        moveAtr: ev.moveAtr,
        durationBars: ev.durationBars,
        similarityToMedoid: Number(sims[i].toFixed(3)),
        splitSegment: ev.splitSegment,
      }));

      const gid = `gen_${runId}_${direction}_${cIdx + 1}`;
      for (const ev of memberEvents) assignedGenomeByEventId[ev.id] = gid;

      const avgMovePct = Number((finiteMean(memberEvents.map((e) => e.movePct)) ?? 0).toFixed(3));
      const avgMoveAtr = Number((finiteMean(memberEvents.map((e) => e.moveAtr)) ?? 0).toFixed(3));
      const avgDur = Number((finiteMean(memberEvents.map((e) => e.durationBars)) ?? 0).toFixed(1));
      const avgSim = Number((finiteMean(sims) ?? 0).toFixed(3));
      const effN = computeEffectiveSampleSize(
        memberEvents.map((e) => e.retrospectiveStartIdx).sort((a, b) => a - b),
        6
      );

      const topLabel = candidateFeats[0]?.labelFa ?? 'ساختار بازار';
      const fingerprint = stableFingerprint({ direction, featureIds, repVector, repSeq });

      // Compute REAL lifecycle distribution strictly from existing snapshots of member events (NO equal/dummy fill!)
      const memberIdSet = new Set(memberEvents.map((e) => e.id));
      const lifecycleDistribution: Record<TrendStageId, number> = {
        pre_trend: 0,
        early_trigger: 0,
        initial_impulse: 0,
        trend_development: 0,
        maturity_exhaustion: 0,
        termination_reversal: 0,
      };
      const stageSeenEvent = new Map<TrendStageId, Set<string>>();
      for (const snap of trendSnapshots) {
        if (!snap.eventId || !memberIdSet.has(snap.eventId)) continue;
        let set = stageSeenEvent.get(snap.stage);
        if (!set) {
          set = new Set<string>();
          stageSeenEvent.set(snap.stage, set);
        }
        set.add(snap.eventId);
      }
      for (const [st, set] of stageSeenEvent.entries()) {
        lifecycleDistribution[st] = set.size;
      }

      dirGenomes.push({
        id: gid,
        runId,
        name: `خانواده ${direction === 'bullish' ? 'صعودی' : 'نزولی'} #${cIdx + 1}`,
        direction,
        descriptionFa: `الگوی پیش‌روند ${direction === 'bullish' ? 'صعودی' : 'نزولی'} مبتنی بر ${topLabel} و ${featureIds.length} ویژگی علّی (${memberEvents.length} نمونه عضو در Discovery)`,
        clusteringMethod,
        memberCount: memberEvents.length,
        memberEventIds: memberEvents.map((e) => e.id),
        effectiveSampleSize: effN,
        medoidEventId: medoidEv.id,
        featureIds,
        representativeVector: repVector,
        representativeSequence: repSeq,
        featureRanges: featRanges,
        avgInternalSimilarity: avgSim,
        clusterCohesion: avgSim,
        directionConsistencyPct: 100, // Discovery cluster members are grouped by direction
        outcomeConsistencyPct: 0,
        blockStabilityPct: 0,
        structurallyConsistent: avgSim >= 0.4 && memberEvents.length >= 4,
        validationEvidenceSummaryFa: 'هنوز شواهد مستقل Validation ارزیابی نشده است.',
        symbols: Array.from(new Set(memberEvents.map((e) => e.symbol))),
        timeframes: Array.from(new Set(memberEvents.map((e) => e.timeframe))),
        lifecycleDistribution,
        discoveryStats: {
          eventCount: memberEvents.length,
          avgMovePct,
          avgMoveAtr,
          avgDurationBars: avgDur,
          controlSeparationScore: Number(Math.abs(candidateFeats[0]?.cohensD ?? 0).toFixed(3)),
          bestFdrQValue: bestFdr,
        },
        validationStats: null,
        schemaVersion: TREND_FORENSICS_SCHEMA_VERSION,
        fingerprint,
        validityStatus: memberEvents.length < 4 ? 'insufficient_data' : 'exploratory',
        instances,
        createdAt: Date.now(),
      });
    }

    // Assign validation events to closest Discovery Genome WITHOUT refitting!
    const valAssign = new Map<string, TrendGenomeInstance[]>();
    for (const ev of valEvents) {
      const scaled = applyScaler(latestPreSnap.get(ev.id)!.features, scaler);
      let bestG: TrendGenome | null = null;
      let bestD = Infinity;
      for (const g of dirGenomes) {
        const d = missingAwareDistance(scaled, g.representativeVector, g.featureIds);
        if (d < bestD) {
          bestD = d;
          bestG = g;
        }
      }
      if (bestG) {
        assignedGenomeByEventId[ev.id] = bestG.id;
        const inst: TrendGenomeInstance = {
          eventId: ev.id,
          symbol: ev.symbol,
          timeframe: ev.timeframe,
          retrospectiveStartTime: ev.retrospectiveStartTime,
          firstKnownAt: ev.firstKnownAt,
          retrospectiveEndTime: ev.retrospectiveEndTime,
          movePct: ev.movePct,
          moveAtr: ev.moveAtr,
          durationBars: ev.durationBars,
          similarityToMedoid: Number(distanceToSimilarity(bestD).toFixed(3)),
          splitSegment: ev.splitSegment,
        };
        bestG.instances.push(inst);
        const list = valAssign.get(bestG.id) ?? [];
        list.push(inst);
        valAssign.set(bestG.id, list);
      }
    }

    for (const g of dirGenomes) {
      const vList = valAssign.get(g.id) ?? [];
      if (vList.length > 0) {
        const vMove = finiteMean(vList.map((v) => v.movePct)) ?? 0;
        const vAtr = finiteMean(vList.map((v) => v.moveAtr)) ?? 0;
        const clusterCohesion = Number((finiteMean(vList.map((v) => v.similarityToMedoid)) ?? 0).toFixed(3));
        const directionConsistency = Math.min(
          100,
          Math.round((vList.filter((v) => v.similarityToMedoid >= 0.38).length / vList.length) * 100)
        );
        // Outcome consistency: fraction of Validation instances reaching meaningful move (>= 1.0 ATR)
        const outcomeConsistency = Math.min(
          100,
          Math.round((vList.filter((v) => v.moveAtr >= 1.0).length / vList.length) * 100)
        );

        // REAL independent temporal block stability over chronologically ordered validation instances
        const ordered = [...vList].sort((a, b) => a.retrospectiveStartTime - b.retrospectiveStartTime);
        let blocksCount = 0;
        let stableBlocks = 0;
        if (ordered.length >= 4) {
          blocksCount = ordered.length >= 9 ? 3 : 2;
          for (let b = 0; b < blocksCount; b++) {
            const lo = Math.floor((b * ordered.length) / blocksCount);
            const hi = Math.floor(((b + 1) * ordered.length) / blocksCount);
            const sl = ordered.slice(lo, hi);
            if (sl.length === 0) continue;
            const blockMeanAtr = finiteMean(sl.map((x) => x.moveAtr)) ?? 0;
            const blockMeanSim = finiteMean(sl.map((x) => x.similarityToMedoid)) ?? 0;
            if (blockMeanAtr >= 1.0 && blockMeanSim >= 0.35) stableBlocks++;
          }
        }
        const blockStabilityPct =
          blocksCount > 0 ? Number(((stableBlocks / blocksCount) * 100).toFixed(1)) : 0;
        const hasIndependentEvidence =
          vList.length >= 5 &&
          blocksCount >= 2 &&
          blockStabilityPct >= 66 &&
          outcomeConsistency >= 60 &&
          (g.discoveryStats.bestFdrQValue ?? 1) <= 0.1;

        g.clusterCohesion = clusterCohesion;
        g.directionConsistencyPct = directionConsistency;
        g.outcomeConsistencyPct = outcomeConsistency;
        g.blockStabilityPct = blockStabilityPct;
        g.structurallyConsistent = directionConsistency >= 55 && clusterCohesion >= 0.4;
        g.validationStats = {
          eventCount: vList.length,
          avgMovePct: Number(vMove.toFixed(3)),
          avgMoveAtr: Number(vAtr.toFixed(3)),
          directionConsistencyPct: directionConsistency,
          outcomeConsistencyPct: outcomeConsistency,
          clusterCohesion,
          blockStabilityPct,
          blocksCount,
          hasIndependentEvidence,
        };

        if (hasIndependentEvidence) {
          g.validityStatus = 'validated';
          g.validationEvidenceSummaryFa = `تاییدشده با شواهد مستقل Validation: ${vList.length} نمونه در ${blocksCount} بلوک زمانی (پایداری بلوکی ${blockStabilityPct}%، سازگاری پیامد ${outcomeConsistency}%).`;
        } else if (g.structurallyConsistent && vList.length >= 2) {
          g.validityStatus = 'structurally_consistent';
          g.validationEvidenceSummaryFa = `از نظر ساختاری سازگار است (همبستگی خوشه ${clusterCohesion})، اما هنوز شواهد آماری/بلوکی کافی برای وضعیت Validated ندارد.`;
        } else if (vList.length >= 2 && directionConsistency >= 40) {
          g.validityStatus = 'candidate';
          g.validationEvidenceSummaryFa = `کاندید اولیه با ${vList.length} نمونه Validation؛ نیازمند داده بیشتر یا آزمون پایداری.`;
        } else {
          g.validityStatus = 'weak';
          g.validationEvidenceSummaryFa = `شواهد Validation ضعیف است (${vList.length} نمونه، پایداری بلوکی ${blockStabilityPct}%).`;
        }
      }
      genomes.push(g);
    }
  }

  return { genomes, scalerByDirection, assignedGenomeByEventId };
}
