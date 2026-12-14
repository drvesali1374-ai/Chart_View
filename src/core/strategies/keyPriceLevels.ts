import type { Candle, StrategyKeyLevelSegment } from '../../types/market';

export interface KeyPriceLevelConfig {
  lookbackBars: number;
  minTouches: number;
  clusterTolerancePct: number;
  maxLevels: number;
}

export interface DetectedKeyLevel {
  id: string;
  role: 'support' | 'resistance' | 'mixed';
  price: number;
  minPrice: number;
  maxPrice: number;
  touchCount: number;
  supportTouches: number;
  resistanceTouches: number;
  importanceScore: number;
  firstTouchTimeMs: number;
  lastTouchTimeMs: number;
  lastTouchBarIdx: number;
  windowStartTimeMs: number;
  windowEndTimeMs: number;
}

export interface KeyPriceLevelSeries {
  supportByBar: Array<DetectedKeyLevel | null>;
  resistanceByBar: Array<DetectedKeyLevel | null>;
  levelsCountByBar: number[];
  avgTouchesByBar: number[];
  segments: StrategyKeyLevelSegment[];
  uniqueLevelsDetectedCount: number;
  avgLevelTouches: number;
}

interface TouchPoint {
  price: number;
  barIdx: number;
  timeMs: number;
  side: 'low' | 'high';
  weight: number;
  isPivot: boolean;
}

interface PrecomputedCandidates {
  n: number;
  candles: Candle[];
  closed: Uint8Array;
  lowRej: Uint8Array;
  highRej: Uint8Array;
  fullLowPivot: Uint8Array;
  fullHighPivot: Uint8Array;
  lowWickRatio: Float64Array;
  highWickRatio: Float64Array;
  seenStamp: Int32Array;
  seenMask: Uint8Array;
  stampSeq: number;
}

function precomputeCandidates(candles: Candle[]): PrecomputedCandidates {
  const n = candles.length;
  const closed = new Uint8Array(n);
  const lowRej = new Uint8Array(n);
  const highRej = new Uint8Array(n);
  const fullLowPivot = new Uint8Array(n);
  const fullHighPivot = new Uint8Array(n);
  const lowWickRatio = new Float64Array(n);
  const highWickRatio = new Float64Array(n);

  for (let j = 0; j < n; j++) {
    const c = candles[j];
    if (!c || c.status === 'forming') continue;
    closed[j] = 1;
    const range = Math.max(1e-12, c.high - c.low);
    const bodyLow = Math.min(c.open, c.close);
    const bodyHigh = Math.max(c.open, c.close);
    const lw = Math.max(0, (bodyLow - c.low) / range);
    const uw = Math.max(0, (c.high - bodyHigh) / range);
    lowWickRatio[j] = lw;
    highWickRatio[j] = uw;
    if (lw >= 0.6) lowRej[j] = 1;
    if (uw >= 0.6) highRej[j] = 1;
  }

  for (let j = 1; j < n - 1; j++) {
    if (!closed[j] || !closed[j - 1] || !closed[j + 1]) continue;
    if (candles[j].low <= candles[j - 1].low && candles[j].low <= candles[j + 1].low) {
      fullLowPivot[j] = 1;
    }
    if (candles[j].high >= candles[j - 1].high && candles[j].high >= candles[j + 1].high) {
      fullHighPivot[j] = 1;
    }
  }

  return {
    n,
    candles,
    closed,
    lowRej,
    highRej,
    fullLowPivot,
    fullHighPivot,
    lowWickRatio,
    highWickRatio,
    seenStamp: new Int32Array(n),
    seenMask: new Uint8Array(n),
    stampSeq: 0,
  };
}

function detectCausalClustersAtBar(
  pre: PrecomputedCandidates,
  barIdx: number,
  config: KeyPriceLevelConfig
): {
  clusters: DetectedKeyLevel[];
  windowStartTimeMs: number;
  windowEndTimeMs: number;
} {
  const { candles, closed, lowRej, highRej, fullLowPivot, fullHighPivot, lowWickRatio, highWickRatio } =
    pre;
  const lookback = Math.max(5, Math.floor(config.lookbackBars));
  const minTouches = Math.max(2, Math.floor(config.minTouches));
  const tolPct = Math.max(0.02, Math.min(10, config.clusterTolerancePct));
  const tolRatio = tolPct / 100;
  const maxLevels = Math.max(1, Math.min(20, Math.floor(config.maxLevels)));

  // Strictly causal window: ONLY bars strictly before barIdx ([winStart .. barIdx - 1])
  const winEnd = barIdx - 1;
  const winStart = Math.max(0, barIdx - lookback);
  if (winEnd < winStart) {
    return { clusters: [], windowStartTimeMs: 0, windowEndTimeMs: 0 };
  }

  const points: TouchPoint[] = [];
  let firstClosedTime = 0;
  let lastClosedTime = 0;

  for (let j = winStart; j <= winEnd; j++) {
    if (!closed[j]) continue;
    const c = candles[j];
    if (firstClosedTime === 0) firstClosedTime = c.openTime;
    lastClosedTime = c.closeTime;

    const isLowPivot = j > winStart && j < winEnd && fullLowPivot[j] === 1;
    const isLowRejection = lowRej[j] === 1;

    if (isLowPivot || isLowRejection) {
      points.push({
        price: c.low,
        barIdx: j,
        timeMs: c.openTime,
        side: 'low',
        weight: 1 + lowWickRatio[j] * 0.8 + (isLowPivot ? 0.65 : 0),
        isPivot: isLowPivot,
      });
    }

    const isHighPivot = j > winStart && j < winEnd && fullHighPivot[j] === 1;
    const isHighRejection = highRej[j] === 1;

    if (isHighPivot || isHighRejection) {
      points.push({
        price: c.high,
        barIdx: j,
        timeMs: c.openTime,
        side: 'high',
        weight: 1 + highWickRatio[j] * 0.8 + (isHighPivot ? 0.65 : 0),
        isPivot: isHighPivot,
      });
    }
  }

  if (points.length < minTouches) {
    return { clusters: [], windowStartTimeMs: firstClosedTime, windowEndTimeMs: lastClosedTime };
  }

  points.sort((a, b) => a.price - b.price || a.barIdx - b.barIdx);

  const rawClusters: DetectedKeyLevel[] = [];
  let start = 0;
  const spanBars = Math.max(1, winEnd - winStart + 1);
  const scoreTouchDenom = Math.max(minTouches + 3, 6);

  while (start < points.length) {
    const anchorMin = points[start].price;
    const maxAllowed = anchorMin * (1 + tolRatio);
    let end = start;
    while (end + 1 < points.length && points[end + 1].price <= maxAllowed) {
      end++;
    }

    const len = end - start + 1;
    if (len >= minTouches) {
      pre.stampSeq++;
      const stamp = pre.stampSeq;

      let uniqueBars = 0;
      let totalWeightedPrice = 0;
      let totalWeight = 0;
      let supportTouches = 0;
      let resistanceTouches = 0;
      let pivotTouches = 0;
      let minP = Infinity;
      let maxP = -Infinity;
      let firstTouchTimeMs = Infinity;
      let lastTouchTimeMs = -Infinity;
      let lastTouchBarIdx = -1;

      for (let k = start; k <= end; k++) {
        const pt = points[k];
        const bIdx = pt.barIdx;
        if (pt.price < minP) minP = pt.price;
        if (pt.price > maxP) maxP = pt.price;
        if (pt.timeMs < firstTouchTimeMs) firstTouchTimeMs = pt.timeMs;
        if (pt.timeMs > lastTouchTimeMs) lastTouchTimeMs = pt.timeMs;
        if (bIdx > lastTouchBarIdx) lastTouchBarIdx = bIdx;
        totalWeightedPrice += pt.price * pt.weight;
        totalWeight += pt.weight;

        if (pre.seenStamp[bIdx] !== stamp) {
          pre.seenStamp[bIdx] = stamp;
          pre.seenMask[bIdx] = 0;
          uniqueBars++;
        }
        const mask = pre.seenMask[bIdx];
        if (pt.side === 'low' && (mask & 1) === 0) {
          pre.seenMask[bIdx] |= 1;
          supportTouches++;
        } else if (pt.side === 'high' && (mask & 2) === 0) {
          pre.seenMask[bIdx] |= 2;
          resistanceTouches++;
        }
        if (pt.isPivot && (pre.seenMask[bIdx] & 4) === 0) {
          pre.seenMask[bIdx] |= 4;
          pivotTouches++;
        }
      }

      if (uniqueBars >= minTouches) {
        const centerPrice =
          totalWeight > 0 ? totalWeightedPrice / totalWeight : (minP + maxP) / 2;
        const role: 'support' | 'resistance' | 'mixed' =
          supportTouches > resistanceTouches * 1.35
            ? 'support'
            : resistanceTouches > supportTouches * 1.35
              ? 'resistance'
              : 'mixed';

        const touchScore = Math.min(1, uniqueBars / scoreTouchDenom) * 50;
        const pivotScore = (pivotTouches / uniqueBars) * 30;
        const recencyRatio = Math.max(
          0,
          Math.min(1, (lastTouchBarIdx - winStart + 1) / spanBars)
        );
        const recencyScore = recencyRatio * 20;
        const importanceScore = Number(
          Math.max(1, Math.min(100, touchScore + pivotScore + recencyScore)).toFixed(1)
        );

        rawClusters.push({
          id: `kl_${barIdx}_${rawClusters.length + 1}`,
          role,
          price: centerPrice,
          minPrice: minP,
          maxPrice: maxP,
          touchCount: uniqueBars,
          supportTouches,
          resistanceTouches,
          importanceScore,
          firstTouchTimeMs,
          lastTouchTimeMs,
          lastTouchBarIdx,
          windowStartTimeMs: firstClosedTime,
          windowEndTimeMs: lastClosedTime,
        });
      }
    }

    start = end + 1;
  }

  rawClusters.sort(
    (a, b) =>
      b.importanceScore - a.importanceScore ||
      b.touchCount - a.touchCount ||
      b.lastTouchBarIdx - a.lastTouchBarIdx ||
      a.price - b.price
  );

  const kept: DetectedKeyLevel[] = [];
  const suppressionRatio = tolRatio * 1.4;
  for (const c of rawClusters) {
    const overlapsStronger = kept.some(
      (k) => Math.abs(c.price - k.price) / Math.max(1e-12, k.price) < suppressionRatio
    );
    if (overlapsStronger) continue;
    kept.push(c);
    if (kept.length >= maxLevels) break;
  }

  return {
    clusters: kept,
    windowStartTimeMs: firstClosedTime,
    windowEndTimeMs: lastClosedTime,
  };
}

/**
 * Strictly causal historical Key Price Levels detector.
 * At bar i, ONLY candles with index in [max(0, i - lookbackBars), i - 1]
 * are used to extract support/resistance clusters and select active levels.
 * Current bar i NEVER influences bar i's levels (zero lookahead).
 */
export function buildCausalKeyLevelSeries(
  candles: Candle[],
  config: KeyPriceLevelConfig
): KeyPriceLevelSeries {
  const n = candles.length;
  const supportByBar: Array<DetectedKeyLevel | null> = new Array(n).fill(null);
  const resistanceByBar: Array<DetectedKeyLevel | null> = new Array(n).fill(null);
  const levelsCountByBar: number[] = new Array(n).fill(0);
  const avgTouchesByBar: number[] = new Array(n).fill(0);
  const segments: StrategyKeyLevelSegment[] = [];

  if (n === 0) {
    return {
      supportByBar,
      resistanceByBar,
      levelsCountByBar,
      avgTouchesByBar,
      segments,
      uniqueLevelsDetectedCount: 0,
      avgLevelTouches: 0,
    };
  }

  const pre = precomputeCandidates(candles);
  const tolRatio = Math.max(0.02, Math.min(10, config.clusterTolerancePct)) / 100;
  let openSegs: Array<{ role: 'support' | 'resistance' | 'mixed'; seg: StrategyKeyLevelSegment }> = [];
  let segSeq = 0;

  for (let i = 0; i < n; i++) {
    const bar = candles[i];
    if (i === 0) {
      continue;
    }

    const { clusters } = detectCausalClustersAtBar(pre, i, config);
    levelsCountByBar[i] = clusters.length;
    if (clusters.length > 0) {
      let tSum = 0;
      for (const c of clusters) tSum += c.touchCount;
      avgTouchesByBar[i] = tSum / clusters.length;
    }

    const refClose = candles[i - 1].close;
    const nearTol = tolRatio * 0.25;

    let bestSupport: DetectedKeyLevel | null = null;
    let bestSupportDist = Infinity;
    let bestResistance: DetectedKeyLevel | null = null;
    let bestResistanceDist = Infinity;

    for (const c of clusters) {
      if (c.price <= refClose * (1 + nearTol)) {
        const dist = Math.abs(refClose - c.price);
        if (
          !bestSupport ||
          (c.price < refClose && bestSupport.price >= refClose) ||
          dist < bestSupportDist
        ) {
          bestSupport = c;
          bestSupportDist = dist;
        }
      }
      if (c.price >= refClose * (1 - nearTol)) {
        const dist = Math.abs(c.price - refClose);
        if (
          !bestResistance ||
          (c.price > refClose && bestResistance.price <= refClose) ||
          dist < bestResistanceDist
        ) {
          bestResistance = c;
          bestResistanceDist = dist;
        }
      }
    }

    if (bestSupport && bestResistance && bestSupport.id === bestResistance.id) {
      if (refClose >= bestSupport.price) {
        bestResistance =
          clusters
            .filter((c) => c.id !== bestSupport!.id && c.price > refClose)
            .sort((a, b) => a.price - b.price)[0] ?? null;
      } else {
        bestSupport =
          clusters
            .filter((c) => c.id !== bestResistance!.id && c.price < refClose)
            .sort((a, b) => b.price - a.price)[0] ?? null;
      }
    }

    supportByBar[i] = bestSupport;
    resistanceByBar[i] = bestResistance;

    const desired: Array<{ role: 'support' | 'resistance'; lvl: DetectedKeyLevel }> = [];
    if (bestSupport) desired.push({ role: 'support', lvl: bestSupport });
    if (bestResistance) desired.push({ role: 'resistance', lvl: bestResistance });

    const nextOpenSegs: typeof openSegs = [];
    const matchedOld = new Set<number>();

    for (const d of desired) {
      let matchIdx = -1;
      for (let sIdx = 0; sIdx < openSegs.length; sIdx++) {
        if (matchedOld.has(sIdx)) continue;
        const candidate = openSegs[sIdx];
        if (candidate.role !== d.role) continue;
        const relDiff =
          Math.abs(candidate.seg.price - d.lvl.price) / Math.max(1e-12, candidate.seg.price);
        if (relDiff <= tolRatio * 0.75) {
          matchIdx = sIdx;
          break;
        }
      }

      if (matchIdx >= 0) {
        matchedOld.add(matchIdx);
        const existing = openSegs[matchIdx];
        existing.seg.endTimeMs = bar.closeTime;
        existing.seg.price = d.lvl.price;
        existing.seg.minPrice = d.lvl.minPrice;
        existing.seg.maxPrice = d.lvl.maxPrice;
        existing.seg.touchCount = d.lvl.touchCount;
        existing.seg.supportTouches = d.lvl.supportTouches;
        existing.seg.resistanceTouches = d.lvl.resistanceTouches;
        existing.seg.importanceScore = d.lvl.importanceScore;
        existing.seg.windowStartTimeMs = d.lvl.windowStartTimeMs;
        existing.seg.windowEndTimeMs = d.lvl.windowEndTimeMs;
        nextOpenSegs.push(existing);
      } else {
        segSeq++;
        const newSeg: StrategyKeyLevelSegment = {
          id: `kl_seg_${segSeq}`,
          role: d.role,
          price: d.lvl.price,
          minPrice: d.lvl.minPrice,
          maxPrice: d.lvl.maxPrice,
          startTimeMs: bar.openTime,
          endTimeMs: bar.closeTime,
          touchCount: d.lvl.touchCount,
          supportTouches: d.lvl.supportTouches,
          resistanceTouches: d.lvl.resistanceTouches,
          importanceScore: d.lvl.importanceScore,
          windowStartTimeMs: d.lvl.windowStartTimeMs,
          windowEndTimeMs: d.lvl.windowEndTimeMs,
        };
        segments.push(newSeg);
        nextOpenSegs.push({ role: d.role, seg: newSeg });
      }
    }

    openSegs = nextOpenSegs;
  }

  let segTouchSum = 0;
  for (const s of segments) segTouchSum += s.touchCount;

  return {
    supportByBar,
    resistanceByBar,
    levelsCountByBar,
    avgTouchesByBar,
    segments,
    uniqueLevelsDetectedCount: segments.length,
    avgLevelTouches: segments.length > 0 ? segTouchSum / segments.length : 0,
  };
}
