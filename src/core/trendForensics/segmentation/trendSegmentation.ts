import type { Candle, TimeframeId } from '../../../types/market';
import type { DataTier } from '../../../types/trendForensics';
import type {
  TrendDirection,
  TrendEvent,
  TrendMethodDetection,
  TrendSegmentationConfig,
  TrendSegmentationMethodId,
} from '../../../types/trendForensics';
import { computePathEfficiency, computeWilderAtr } from '../../research/features';
import { SEGMENTATION_METHOD_META, clamp, finiteMean } from '../defaults';
import type { SplitTimeline } from '../timeline/splitTimeline';

/** Compute OLS slope and t-statistic of log-closes across [startIdx..endIdx]. */
export function computeOlsSlopeTStat(closes: number[], startIdx: number, endIdx: number): {
  slopePctPerBar: number;
  tStat: number;
} {
  const n = endIdx - startIdx + 1;
  if (n < 3) return { slopePctPerBar: 0, tStat: 0 };
  const xMean = (n - 1) / 2;
  let ySum = 0;
  const ys: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const c = closes[startIdx + i];
    const y = c > 0 ? Math.log(c) : 0;
    ys[i] = y;
    ySum += y;
  }
  const yMean = ySum / n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const dx = i - xMean;
    sxx += dx * dx;
    sxy += dx * (ys[i] - yMean);
  }
  if (sxx <= 1e-12) return { slopePctPerBar: 0, tStat: 0 };
  const beta = sxy / sxx;
  let rss = 0;
  for (let i = 0; i < n; i++) {
    const pred = yMean + beta * (i - xMean);
    const err = ys[i] - pred;
    rss += err * err;
  }
  const df = Math.max(1, n - 2);
  const seBeta = Math.sqrt(Math.max(1e-16, rss / df) / sxx);
  const tStat = seBeta > 1e-12 ? beta / seBeta : 0;
  return { slopePctPerBar: beta * 100, tStat };
}

/**
 * 1. Trend Scanning (Lopez de Prado style OLS slope t-stat across multi-horizons).
 * STRICTLY LABEL-ONLY:
 * - `labelKnownAt` MUST wait until ALL effective horizons evaluated for selecting the best |t-stat| are closed.
 * - Incomplete tail events are marked `censored: true` with `labelKnownAt: null`.
 * - NEVER sets `firstKnownAt` / `firstDetectionAt` / `firstTradableAt` (strictly `null`).
 */
export function detectTrendScanning(
  candles: Candle[],
  cfg: TrendSegmentationConfig
): TrendMethodDetection[] {
  const n = candles.length;
  if (n < 15) return [];
  const closes = candles.map((c) => c.close);
  const horizons = cfg.trendScanningHorizons.filter((h) => h >= 4);
  if (horizons.length === 0) return [];
  const minT = cfg.trendScanningMinTStat;
  const maxH = Math.max(...horizons);
  const minH = Math.min(...horizons);
  const meta = SEGMENTATION_METHOD_META.trend_scanning;

  const detections: TrendMethodDetection[] = [];
  let i = 0;
  while (i < n - minH) {
    let bestT = 0;
    let bestAbsT = 0;
    let bestEnd = i;
    let maxEffectiveEnd = i;
    let censored = false;

    for (const h of horizons) {
      if (i + h >= n) {
        censored = true;
      }
      const end = Math.min(n - 1, i + h);
      if (end - i + 1 < 4) continue;
      if (end > maxEffectiveEnd) maxEffectiveEnd = end;
      const { tStat } = computeOlsSlopeTStat(closes, i, end);
      if (Math.abs(tStat) > bestAbsT) {
        bestAbsT = Math.abs(tStat);
        bestT = tStat;
        bestEnd = end;
      }
    }

    if (bestAbsT >= minT && bestEnd - i >= Math.max(3, Math.floor(cfg.minSegmentBars * 0.75))) {
      const direction: TrendDirection = bestT > 0 ? 'bullish' : 'bearish';
      // Label is ONLY known once ALL evaluated horizons (maxEffectiveEnd) are complete
      const labelKnownAt = censored ? null : candles[maxEffectiveEnd].closeTime;
      detections.push({
        method: 'trend_scanning',
        direction,
        retrospectiveStartIdx: i,
        retrospectiveStartTime: candles[i].openTime,
        eventStartAt: candles[i].openTime,
        eventEndAt: candles[bestEnd].closeTime,
        labelKnownAt,
        firstKnownIdx: null,
        firstKnownAt: null,
        firstDetectionAt: null,
        firstTradableAt: null,
        retrospectiveEndIdx: bestEnd,
        retrospectiveEndTime: candles[bestEnd].closeTime,
        endConfirmedAt: candles[maxEffectiveEnd].closeTime,
        isLabelOnly: true,
        censored,
        methodMeta: meta,
        strengthScore: clamp(bestAbsT / 5, 0, 1),
        tStat: Number(bestT.toFixed(3)),
        exitReason: censored ? 'ols_horizon_censored' : 'ols_horizon_end',
      });
      i = Math.max(i + Math.max(3, Math.floor(cfg.minSegmentBars / 2)), bestEnd - Math.floor(maxH * 0.25));
    } else {
      i += 2;
    }
  }
  return detections;
}

/**
 * 2. Directional Change (DC) with ATR & min-pct thresholds.
 * Explicitly separates retrospectiveStartIdx (extreme pivot) from firstKnownIdx
 * (the exact closed candle where the reversal threshold was crossed causally).
 */
export function detectDirectionalChange(
  candles: Candle[],
  atr: Array<number | null>,
  cfg: TrendSegmentationConfig
): TrendMethodDetection[] {
  const n = candles.length;
  if (n < 10) return [];
  const detections: TrendMethodDetection[] = [];

  const getThreshold = (idx: number, refPrice: number): number => {
    const a = atr[idx];
    const atrFrac = a !== null && refPrice > 0 ? (a * cfg.directionalChangeAtrMult) / refPrice : 0;
    const minFrac = cfg.directionalChangeMinPct / 100;
    return Math.max(minFrac, atrFrac);
  };

  let mode: TrendDirection | 'init' = 'init';
  let extPrice = candles[0].close;
  let extIdx = 0;
  let activeStartIdx = 0;
  let activeConfirmIdx = 0;

  for (let i = 1; i < n; i++) {
    const c = candles[i];
    const thr = getThreshold(i, extPrice);
    if (mode === 'init') {
      if (c.high >= extPrice * (1 + thr)) {
        mode = 'bullish';
        activeStartIdx = extIdx;
        activeConfirmIdx = i;
        extPrice = c.high;
        extIdx = i;
      } else if (c.low <= extPrice * (1 - thr)) {
        mode = 'bearish';
        activeStartIdx = extIdx;
        activeConfirmIdx = i;
        extPrice = c.low;
        extIdx = i;
      } else if (c.high > extPrice) {
        extPrice = c.high;
        extIdx = i;
      } else if (c.low < extPrice) {
        extPrice = c.low;
        extIdx = i;
      }
      continue;
    }

    if (mode === 'bullish') {
      if (c.high >= extPrice) {
        extPrice = c.high;
        extIdx = i;
      } else if (c.low <= extPrice * (1 - thr)) {
        if (extIdx - activeStartIdx >= cfg.minSegmentBars) {
          const move = Math.abs(candles[extIdx].high - candles[activeStartIdx].low) / Math.max(1e-9, candles[activeStartIdx].low);
          detections.push({
            method: 'directional_change',
            direction: 'bullish',
            retrospectiveStartIdx: activeStartIdx,
            retrospectiveStartTime: candles[activeStartIdx].openTime,
            eventStartAt: candles[activeStartIdx].openTime,
            eventEndAt: candles[extIdx].closeTime,
            labelKnownAt: c.closeTime,
            firstKnownIdx: activeConfirmIdx,
            firstKnownAt: candles[activeConfirmIdx].closeTime,
            firstDetectionAt: candles[activeConfirmIdx].closeTime,
            firstTradableAt: candles[activeConfirmIdx].closeTime,
            retrospectiveEndIdx: extIdx,
            retrospectiveEndTime: candles[extIdx].closeTime,
            endConfirmedAt: c.closeTime,
            isLabelOnly: false,
            censored: false,
            methodMeta: SEGMENTATION_METHOD_META.directional_change,
            strengthScore: clamp(move / (thr * 2.5), 0, 1),
            tStat: null,
            exitReason: 'dc_reversal',
          });
        }
        mode = 'bearish';
        activeStartIdx = extIdx;
        activeConfirmIdx = i;
        extPrice = c.low;
        extIdx = i;
      }
    } else {
      if (c.low <= extPrice) {
        extPrice = c.low;
        extIdx = i;
      } else if (c.high >= extPrice * (1 + thr)) {
        if (extIdx - activeStartIdx >= cfg.minSegmentBars) {
          const move = Math.abs(candles[activeStartIdx].high - candles[extIdx].low) / Math.max(1e-9, candles[activeStartIdx].high);
          detections.push({
            method: 'directional_change',
            direction: 'bearish',
            retrospectiveStartIdx: activeStartIdx,
            retrospectiveStartTime: candles[activeStartIdx].openTime,
            eventStartAt: candles[activeStartIdx].openTime,
            eventEndAt: candles[extIdx].closeTime,
            labelKnownAt: c.closeTime,
            firstKnownIdx: activeConfirmIdx,
            firstKnownAt: candles[activeConfirmIdx].closeTime,
            firstDetectionAt: candles[activeConfirmIdx].closeTime,
            firstTradableAt: candles[activeConfirmIdx].closeTime,
            retrospectiveEndIdx: extIdx,
            retrospectiveEndTime: candles[extIdx].closeTime,
            endConfirmedAt: c.closeTime,
            isLabelOnly: false,
            censored: false,
            methodMeta: SEGMENTATION_METHOD_META.directional_change,
            strengthScore: clamp(move / (thr * 2.5), 0, 1),
            tStat: null,
            exitReason: 'dc_reversal',
          });
        }
        mode = 'bullish';
        activeStartIdx = extIdx;
        activeConfirmIdx = i;
        extPrice = c.high;
        extIdx = i;
      }
    }
  }

  // Final open/latest leg marked censored (no reversal confirmed yet)
  if (mode !== 'init' && extIdx - activeStartIdx >= cfg.minSegmentBars) {
    detections.push({
      method: 'directional_change',
      direction: mode,
      retrospectiveStartIdx: activeStartIdx,
      retrospectiveStartTime: candles[activeStartIdx].openTime,
      eventStartAt: candles[activeStartIdx].openTime,
      eventEndAt: candles[extIdx].closeTime,
      labelKnownAt: null,
      firstKnownIdx: activeConfirmIdx,
      firstKnownAt: candles[activeConfirmIdx].closeTime,
      firstDetectionAt: candles[activeConfirmIdx].closeTime,
      firstTradableAt: candles[activeConfirmIdx].closeTime,
      retrospectiveEndIdx: extIdx,
      retrospectiveEndTime: candles[extIdx].closeTime,
      endConfirmedAt: candles[n - 1].closeTime,
      isLabelOnly: false,
      censored: true,
      methodMeta: SEGMENTATION_METHOD_META.directional_change,
      strengthScore: 0.5,
      tStat: null,
      exitReason: 'series_end_censored',
    });
  }
  return detections;
}

/**
 * 3. Change Point Detection (Binary Segmentation on standardized log-returns).
 * Splits series recursively wherever mean-shift SSE reduction beats penalty.
 */
export function detectChangePoints(
  candles: Candle[],
  cfg: TrendSegmentationConfig
): TrendMethodDetection[] {
  const n = candles.length;
  if (n < cfg.minSegmentBars * 2 + 2) return [];
  const rets: number[] = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const prev = candles[i - 1].close;
    const curr = candles[i].close;
    rets[i] = prev > 0 && curr > 0 ? Math.log(curr / prev) : 0;
  }

  // Prefix sums for O(1) SSE evaluation
  const pref = new Array<number>(n + 1).fill(0);
  const prefSq = new Array<number>(n + 1).fill(0);
  for (let i = 0; i < n; i++) {
    pref[i + 1] = pref[i] + rets[i];
    prefSq[i + 1] = prefSq[i] + rets[i] * rets[i];
  }
  const segCost = (lo: number, hi: number): number => {
    const len = hi - lo;
    if (len <= 1) return 0;
    const sum = pref[hi] - pref[lo];
    const sq = prefSq[hi] - prefSq[lo];
    return Math.max(0, sq - (sum * sum) / len);
  };

  const globalVar = Math.max(1e-10, segCost(1, n) / Math.max(1, n - 1));
  const penalty = globalVar * Math.log(Math.max(4, n)) * cfg.changePointPenalty;
  const minSeg = Math.max(4, cfg.minSegmentBars);

  const breakpoints = new Set<number>([0, n - 1]);
  const stack: Array<[number, number]> = [[0, n]];
  let splits = 0;
  const maxSplits = Math.min(80, Math.floor(n / minSeg));

  while (stack.length > 0 && splits < maxSplits) {
    const [lo, hi] = stack.pop()!;
    if (hi - lo < minSeg * 2) continue;
    const baseCost = segCost(lo, hi);
    let bestGain = 0;
    let bestIdx = -1;
    const step = hi - lo > 400 ? 2 : 1;
    for (let k = lo + minSeg; k <= hi - minSeg; k += step) {
      const gain = baseCost - (segCost(lo, k) + segCost(k, hi));
      if (gain > bestGain) {
        bestGain = gain;
        bestIdx = k;
      }
    }
    if (bestIdx > 0 && bestGain > penalty) {
      breakpoints.add(bestIdx);
      stack.push([lo, bestIdx], [bestIdx, hi]);
      splits++;
    }
  }

  const sortedBp = Array.from(breakpoints).sort((a, b) => a - b);
  const closes = candles.map((c) => c.close);
  const detections: TrendMethodDetection[] = [];

  for (let b = 0; b < sortedBp.length - 1; b++) {
    const s = sortedBp[b];
    const e = sortedBp[b + 1];
    if (e - s < minSeg) continue;
    const netRet = candles[s].close > 0 ? (candles[e].close - candles[s].close) / candles[s].close : 0;
    if (Math.abs(netRet) * 100 < cfg.minEventMovePct * 0.7) continue;
    const { tStat } = computeOlsSlopeTStat(closes, s, e);
    const direction: TrendDirection = netRet >= 0 ? 'bullish' : 'bearish';
    // Offline Binary Segmentation observes the entire series — strictly label-only!
    detections.push({
      method: 'change_point',
      direction,
      retrospectiveStartIdx: s,
      retrospectiveStartTime: candles[s].openTime,
      eventStartAt: candles[s].openTime,
      eventEndAt: candles[e].closeTime,
      labelKnownAt: candles[n - 1].closeTime,
      firstKnownIdx: null,
      firstKnownAt: null,
      firstDetectionAt: null,
      firstTradableAt: null,
      retrospectiveEndIdx: e,
      retrospectiveEndTime: candles[e].closeTime,
      endConfirmedAt: candles[n - 1].closeTime,
      isLabelOnly: true,
      censored: e >= n - 1,
      methodMeta: SEGMENTATION_METHOD_META.change_point,
      strengthScore: clamp(Math.abs(tStat) / 4.5, 0, 1),
      tStat: Number(tStat.toFixed(3)),
      exitReason: 'binary_seg_shift',
    });
  }
  return detections;
}

/**
 * 4. Triple Barrier Labeling (ATR-scaled upper/lower + vertical time barrier).
 * STRICTLY LABEL-ONLY (uses future path to evaluate directional outcome).
 * NEVER sets firstDetectionAt / firstKnownAt. Same-bar both-barrier hits are flagged ambiguous (no close tiebreak guess).
 */
export function detectTripleBarrierEvents(
  candles: Candle[],
  atr: Array<number | null>,
  cfg: TrendSegmentationConfig
): TrendMethodDetection[] {
  const n = candles.length;
  if (n < 12) return [];
  const detections: TrendMethodDetection[] = [];
  const step = Math.max(2, Math.floor(cfg.minSegmentBars * 0.75));
  let i = 0;

  while (i < n - cfg.minSegmentBars) {
    const entry = candles[i].close;
    const a = atr[i];
    if (!Number.isFinite(entry) || entry <= 0 || a === null || a <= 0) {
      i += step;
      continue;
    }
    const upper = entry + a * cfg.tripleBarrierAtrMult;
    const lower = entry - a * cfg.tripleBarrierAtrMult;
    const censored = i + cfg.tripleBarrierMaxBars >= n;
    const maxEnd = Math.min(n - 1, i + cfg.tripleBarrierMaxBars);
    let hitDir: TrendDirection | null = null;
    let hitIdx = maxEnd;
    let exitReason = 'vertical_barrier';
    let isAmbiguous = false;

    for (let j = i + 1; j <= maxEnd; j++) {
      const hitUp = candles[j].high >= upper;
      const hitDn = candles[j].low <= lower;
      if (hitUp && hitDn) {
        // Do NOT guess direction by close vs entry — skip emitting ambiguous label
        isAmbiguous = true;
        hitIdx = j;
        exitReason = 'both_barriers_ambiguous';
        break;
      }
      if (hitUp) {
        hitDir = 'bullish';
        hitIdx = j;
        exitReason = 'upper_barrier';
        break;
      }
      if (hitDn) {
        hitDir = 'bearish';
        hitIdx = j;
        exitReason = 'lower_barrier';
        break;
      }
    }

    if (!isAmbiguous && hitDir && hitIdx - i >= Math.max(2, Math.floor(cfg.minSegmentBars * 0.5))) {
      detections.push({
        method: 'triple_barrier',
        direction: hitDir,
        retrospectiveStartIdx: i,
        retrospectiveStartTime: candles[i].openTime,
        eventStartAt: candles[i].openTime,
        eventEndAt: candles[hitIdx].closeTime,
        labelKnownAt: candles[hitIdx].closeTime,
        firstKnownIdx: null,
        firstKnownAt: null,
        firstDetectionAt: null,
        firstTradableAt: null,
        retrospectiveEndIdx: hitIdx,
        retrospectiveEndTime: candles[hitIdx].closeTime,
        endConfirmedAt: candles[hitIdx].closeTime,
        isLabelOnly: true,
        censored: false,
        methodMeta: SEGMENTATION_METHOD_META.triple_barrier,
        strengthScore: clamp((cfg.tripleBarrierMaxBars - (hitIdx - i)) / cfg.tripleBarrierMaxBars + 0.3, 0, 1),
        tStat: null,
        exitReason,
      });
      i = Math.max(i + step, hitIdx);
    } else if (censored && !hitDir && !isAmbiguous) {
      i += step;
    } else {
      i += isAmbiguous ? Math.max(step, hitIdx - i) : step;
    }
  }
  return detections;
}

function computeSwingCountsAndPullbacks(
  candles: Candle[],
  startIdx: number,
  endIdx: number,
  direction: TrendDirection
): {
  hhCount: number;
  hlCount: number;
  lhCount: number;
  llCount: number;
  maxPullbackPct: number;
  pullbackCount: number;
  avgPullbackDepthPct: number;
} {
  let hhCount = 0;
  let hlCount = 0;
  let lhCount = 0;
  let llCount = 0;

  let prevSwingHigh: number | null = null;
  let prevSwingLow: number | null = null;
  for (let i = startIdx + 1; i < endIdx; i++) {
    const isHigh = candles[i].high >= candles[i - 1].high && candles[i].high >= candles[i + 1].high;
    const isLow = candles[i].low <= candles[i - 1].low && candles[i].low <= candles[i + 1].low;
    if (isHigh) {
      if (prevSwingHigh !== null) {
        if (candles[i].high > prevSwingHigh) hhCount++;
        else if (candles[i].high < prevSwingHigh) lhCount++;
      }
      prevSwingHigh = candles[i].high;
    }
    if (isLow) {
      if (prevSwingLow !== null) {
        if (candles[i].low > prevSwingLow) hlCount++;
        else if (candles[i].low < prevSwingLow) llCount++;
      }
      prevSwingLow = candles[i].low;
    }
  }

  let runningExt = direction === 'bullish' ? candles[startIdx].low : candles[startIdx].high;
  let maxPullbackPct = 0;
  let inPullback = false;
  let currentPbMax = 0;
  const pullbacks: number[] = [];

  for (let i = startIdx + 1; i <= endIdx; i++) {
    if (direction === 'bullish') {
      if (candles[i].high >= runningExt) {
        if (inPullback && currentPbMax > 0.1) pullbacks.push(currentPbMax);
        runningExt = candles[i].high;
        inPullback = false;
        currentPbMax = 0;
      } else {
        const dd = ((runningExt - candles[i].low) / Math.max(1e-9, runningExt)) * 100;
        if (dd > 0.08) {
          inPullback = true;
          currentPbMax = Math.max(currentPbMax, dd);
          maxPullbackPct = Math.max(maxPullbackPct, dd);
        }
      }
    } else {
      if (candles[i].low <= runningExt) {
        if (inPullback && currentPbMax > 0.1) pullbacks.push(currentPbMax);
        runningExt = candles[i].low;
        inPullback = false;
        currentPbMax = 0;
      } else {
        const dd = ((candles[i].high - runningExt) / Math.max(1e-9, runningExt)) * 100;
        if (dd > 0.08) {
          inPullback = true;
          currentPbMax = Math.max(currentPbMax, dd);
          maxPullbackPct = Math.max(maxPullbackPct, dd);
        }
      }
    }
  }
  if (inPullback && currentPbMax > 0.1) pullbacks.push(currentPbMax);

  return {
    hhCount,
    hlCount,
    lhCount,
    llCount,
    maxPullbackPct: Number(maxPullbackPct.toFixed(3)),
    pullbackCount: pullbacks.length,
    avgPullbackDepthPct: Number((finiteMean(pullbacks) ?? 0).toFixed(3)),
  };
}

export interface SegmentationPipelineResult {
  events: TrendEvent[];
  methodCounts: Record<TrendSegmentationMethodId, number>;
  atrSeries: Array<number | null>;
}

/**
 * Multi-method trend segmentation + consensus builder.
 * Always keeps closed candles only (`status !== 'forming'`) and separates
 * retrospectiveStartTime (label-only) from firstKnownAt (causal).
 */
export function runTrendSegmentation(params: {
  runId: string;
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  candles: Candle[];
  config: TrendSegmentationConfig;
  dataTier: DataTier;
  isSyntheticData: boolean;
  discoveryEndIdx: number;
  validationEndIdx: number;
  timeline?: SplitTimeline;
}): SegmentationPipelineResult {
  const { candles, config, timeline } = params;
  const n = candles.length;
  const atrSeries = computeWilderAtr(candles, 14);
  const closes = candles.map((c) => c.close);

  const methodCounts: Record<TrendSegmentationMethodId, number> = {
    trend_scanning: 0,
    directional_change: 0,
    change_point: 0,
    triple_barrier: 0,
  };

  const allDetections: TrendMethodDetection[] = [];
  const enabled = new Set(config.enabledMethods);

  if (enabled.has('trend_scanning')) {
    const res = detectTrendScanning(candles, config);
    methodCounts.trend_scanning = res.length;
    allDetections.push(...res);
  }
  if (enabled.has('directional_change')) {
    const res = detectDirectionalChange(candles, atrSeries, config);
    methodCounts.directional_change = res.length;
    allDetections.push(...res);
  }
  if (enabled.has('change_point')) {
    const res = detectChangePoints(candles, config);
    methodCounts.change_point = res.length;
    allDetections.push(...res);
  }
  if (enabled.has('triple_barrier')) {
    const res = detectTripleBarrierEvents(candles, atrSeries, config);
    methodCounts.triple_barrier = res.length;
    allDetections.push(...res);
  }

  allDetections.sort((a, b) => a.retrospectiveStartIdx - b.retrospectiveStartIdx);

  const used = new Array<boolean>(allDetections.length).fill(false);
  const events: TrendEvent[] = [];
  const totalMethodsEvaluated = Math.max(1, enabled.size);

  const segmentForIdx = (idx: number): 'discovery' | 'validation' | 'holdout' | null => {
    if (timeline) {
      const role = timeline.roles[idx];
      if (role === 'discovery' || role === 'validation' || role === 'holdout') return role;
      return null; // Drop events sitting inside Purged or Embargo gap!
    }
    if (idx <= params.discoveryEndIdx) return 'discovery';
    if (idx <= params.validationEndIdx) return 'validation';
    return 'holdout';
  };

  // Prefer causal directional_change anchors first
  const anchorOrder = allDetections
    .map((d, idx) => ({ d, idx }))
    .sort((a, b) => {
      const aScore = a.d.isLabelOnly ? 1 : 0;
      const bScore = b.d.isLabelOnly ? 1 : 0;
      if (aScore !== bScore) return aScore - bScore;
      return a.d.retrospectiveStartIdx - b.d.retrospectiveStartIdx;
    });

  for (const { d: anchor, idx: anchorIdx } of anchorOrder) {
    if (used[anchorIdx]) continue;
    used[anchorIdx] = true;
    const group: TrendMethodDetection[] = [anchor];
    const methodsSeen = new Set<TrendSegmentationMethodId>([anchor.method]);
    let oppositeVotes = 0;

    for (let j = 0; j < allDetections.length; j++) {
      if (used[j]) continue;
      const cand = allDetections[j];
      const startClose = Math.abs(cand.retrospectiveStartIdx - anchor.retrospectiveStartIdx) <= config.consensusToleranceBars;
      const overlapStart = Math.max(cand.retrospectiveStartIdx, anchor.retrospectiveStartIdx);
      const overlapEnd = Math.min(cand.retrospectiveEndIdx, anchor.retrospectiveEndIdx);
      const minDur = Math.max(1, Math.min(anchor.retrospectiveEndIdx - anchor.retrospectiveStartIdx, cand.retrospectiveEndIdx - cand.retrospectiveStartIdx));
      const strongOverlap = (overlapEnd - overlapStart) / minDur >= 0.4;
      if (!startClose && !strongOverlap) continue;

      if (cand.direction === anchor.direction) {
        if (!methodsSeen.has(cand.method)) {
          group.push(cand);
          methodsSeen.add(cand.method);
          used[j] = true;
        }
      } else {
        oppositeVotes++;
      }
    }

    const agreementCount = methodsSeen.size;
    if (agreementCount < config.consensusMinAgreement) continue;

    // Causal detectors ONLY may populate firstKnownIdx / firstDetectionAt / firstTradableAt!
    const causalGroup = group.filter((g) => !g.isLabelOnly && g.firstKnownIdx !== null && g.firstKnownAt !== null);
    const dc = causalGroup.find((g) => g.method === 'directional_change') ?? causalGroup[0] ?? null;

    const starts = group.map((g) => g.retrospectiveStartIdx).sort((a, b) => a - b);
    const ends = group.map((g) => g.retrospectiveEndIdx).sort((a, b) => a - b);
    const causalFirstKnowns = causalGroup.map((g) => g.firstKnownIdx!).sort((a, b) => a - b);

    const startIdx = clamp(Math.round(dc ? dc.retrospectiveStartIdx : starts[Math.floor(starts.length / 2)]), 0, n - 1);
    const endIdx = clamp(Math.round(dc ? dc.retrospectiveEndIdx : ends[Math.floor(ends.length / 2)]), startIdx + 1, n - 1);
    const splitSeg = segmentForIdx(startIdx);
    if (splitSeg === null) continue; // Do not emit events rooted inside Purged or Embargo zones!
    if (timeline && timeline.roles[endIdx] && timeline.roles[endIdx] !== splitSeg && splitSeg !== 'discovery') {
      // Allow discovery label check to fail cleanly below if it leaks
    }

    const firstKnownIdx = dc ? clamp(dc.firstKnownIdx!, startIdx, n - 1) : null;
    const firstKnownAt = firstKnownIdx !== null ? candles[firstKnownIdx].closeTime : null;
    const firstKnownPrice = firstKnownIdx !== null ? candles[firstKnownIdx].close : null;

    const anyCensored = group.some((g) => g.censored === true);
    const labelTimes = group.map((g) => g.labelKnownAt).filter((t): t is number => typeof t === 'number' && Number.isFinite(t));
    const labelKnownAt = anyCensored || labelTimes.length === 0 ? null : Math.max(...labelTimes);

    const startPrice = anchor.direction === 'bullish' ? candles[startIdx].low : candles[startIdx].high;
    const endPrice = anchor.direction === 'bullish' ? candles[endIdx].high : candles[endIdx].low;
    const moveAbs = Math.abs(endPrice - startPrice);
    const movePct = startPrice > 0 ? (moveAbs / startPrice) * 100 : 0;
    const atrRefIdx = firstKnownIdx ?? startIdx;
    const atrStart = atrSeries[startIdx] ?? atrSeries[atrRefIdx] ?? (startPrice * 0.005);
    const moveAtr = atrStart > 0 ? moveAbs / atrStart : 0;

    if (movePct < config.minEventMovePct || moveAtr < config.minEventMoveAtr) continue;

    const duplicate = events.some(
      (ev) =>
        ev.direction === anchor.direction &&
        Math.abs(ev.retrospectiveStartIdx - startIdx) <= Math.max(3, Math.floor(config.minSegmentBars * 0.8))
    );
    if (duplicate) continue;

    let mfeAbs = 0;
    let maeAbs = 0;
    for (let k = startIdx; k <= endIdx; k++) {
      if (anchor.direction === 'bullish') {
        mfeAbs = Math.max(mfeAbs, candles[k].high - candles[startIdx].close);
        maeAbs = Math.max(maeAbs, candles[startIdx].close - candles[k].low);
      } else {
        mfeAbs = Math.max(mfeAbs, candles[startIdx].close - candles[k].low);
        maeAbs = Math.max(maeAbs, candles[k].high - candles[startIdx].close);
      }
    }
    const baseC = Math.max(1e-9, candles[startIdx].close);
    const { slopePctPerBar, tStat } = computeOlsSlopeTStat(closes, startIdx, endIdx);
    const er = computePathEfficiency(candles, endIdx, Math.max(2, endIdx - startIdx)) ?? 0;
    const structure = computeSwingCountsAndPullbacks(candles, startIdx, endIdx, anchor.direction);

    const startDeltaBars = starts[starts.length - 1] - starts[0];
    const confirmationDeltaBars =
      causalFirstKnowns.length > 0 ? causalFirstKnowns[causalFirstKnowns.length - 1] - causalFirstKnowns[0] : null;
    const directionAgreementPct = Number(
      ((agreementCount / Math.max(1, agreementCount + oppositeVotes)) * 100).toFixed(1)
    );
    const avgStrength = finiteMean(group.map((g) => g.strengthScore)) ?? 0.5;
    const consensusConfidence = Number(
      clamp(
        0.55 * (agreementCount / totalMethodsEvaluated) +
          0.25 * (directionAgreementPct / 100) +
          0.2 * avgStrength,
        0,
        1
      ).toFixed(3)
    );

    const eventId = `te_${params.runId}_${events.length + 1}_${anchor.direction[0]}`;
    events.push({
      id: eventId,
      runId: params.runId,
      datasetId: params.datasetId,
      symbol: params.symbol,
      timeframe: params.timeframe,
      direction: anchor.direction,
      retrospectiveStartIdx: startIdx,
      retrospectiveStartTime: candles[startIdx].openTime,
      eventStartAt: candles[startIdx].openTime,
      eventEndAt: candles[endIdx].closeTime,
      labelKnownAt,
      firstKnownIdx,
      firstKnownAt,
      firstDetectionAt: firstKnownAt,
      firstTradableAt: firstKnownAt,
      retrospectiveEndIdx: endIdx,
      retrospectiveEndTime: candles[endIdx].closeTime,
      endConfirmedAt: Math.max(...group.map((g) => g.endConfirmedAt)),
      originalStartBarIdx: timeline ? timeline.bars[startIdx]?.originalBarIndex ?? startIdx : startIdx,
      originalEndBarIdx: timeline ? timeline.bars[endIdx]?.originalBarIndex ?? endIdx : endIdx,
      hasCausalDetection: firstKnownAt !== null,
      censored: anyCensored,
      startPrice,
      endPrice,
      firstKnownPrice,
      durationBars: endIdx - startIdx,
      confirmationLagBars: firstKnownIdx !== null ? firstKnownIdx - startIdx : null,
      movePct: Number(movePct.toFixed(3)),
      moveAtr: Number(moveAtr.toFixed(3)),
      slopePerBarPct: Number(slopePctPerBar.toFixed(4)),
      tStat: Number.isFinite(tStat) ? Number(tStat.toFixed(3)) : null,
      pathEfficiency: Number(er.toFixed(3)),
      mfePct: Number(((mfeAbs / baseC) * 100).toFixed(3)),
      maePct: Number(((maeAbs / baseC) * 100).toFixed(3)),
      mfeAtr: Number((atrStart > 0 ? mfeAbs / atrStart : 0).toFixed(3)),
      maeAtr: Number((atrStart > 0 ? maeAbs / atrStart : 0).toFixed(3)),
      maxPullbackPct: structure.maxPullbackPct,
      pullbackCount: structure.pullbackCount,
      avgPullbackDepthPct: structure.avgPullbackDepthPct,
      hhCount: structure.hhCount,
      hlCount: structure.hlCount,
      lhCount: structure.lhCount,
      llCount: structure.llCount,
      volatilityAtrPct: Number(((atrStart / baseC) * 100).toFixed(3)),
      exitReason: dc?.exitReason ?? anchor.exitReason,
      agreementCount,
      totalMethodsEvaluated,
      agreedMethods: Array.from(methodsSeen),
      directionAgreementPct,
      startDeltaBars,
      confirmationDeltaBars,
      consensusConfidence,
      splitSegment: splitSeg,
      dataTier: params.dataTier,
      isSyntheticData: params.isSyntheticData,
      genomeId: null,
      methodDetections: group,
    });
  }

  events.sort((a, b) => a.retrospectiveStartIdx - b.retrospectiveStartIdx);
  return { events, methodCounts, atrSeries };
}
