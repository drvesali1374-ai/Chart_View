import type { Candle, StrategyKeyLevelSegment, TimeframeId } from '../../types/market';
import type { FeatureId } from '../../types/discovery';
import { aggregateCandles, getTimeframeMs, isTimeframeCompatible } from '../timeframes';

export interface HtfLevelConfig {
  timeframes: TimeframeId[];
  lookbackBars: number;
  minTouches: number;
  clusterTolerancePct: number;
  maxLevels: number;
}

export const DEFAULT_HTF_LEVEL_CONFIG: HtfLevelConfig = {
  timeframes: ['1h', '4h', '1D'],
  lookbackBars: 96,
  minTouches: 2,
  clusterTolerancePct: 0.45,
  maxLevels: 5,
};

export interface HtfClusterLevel {
  id: string;
  timeframe: TimeframeId;
  role: 'support' | 'resistance' | 'mixed';
  price: number;
  minPrice: number;
  maxPrice: number;
  touchCount: number;
  supportTouches: number;
  resistanceTouches: number;
  importanceScore: number;
  lastTouchBarIdx: number;
  windowStartTimeMs: number;
  windowEndTimeMs: number;
}

export type HtfFeatureId = Extract<
  FeatureId,
  | 'htfDistToResAtr'
  | 'htfDistToSupAtr'
  | 'htfRoomToLongAtr'
  | 'htfRoomToShortAtr'
  | 'htfNearestResStrength'
  | 'htfNearestSupStrength'
  | 'htfNearestResTouches'
  | 'htfNearestSupTouches'
  | 'htfBarsSinceTouch'
  | 'htfAtSupport'
  | 'htfAtResistance'
  | 'htfBreakoutRetestBull'
  | 'htfBreakoutRetestBear'
  | 'htfTrend1h'
  | 'htfTrend4h'
>;

export interface HtfFeatureSeries {
  values: Record<HtfFeatureId, Array<number | null>>;
  segments: StrategyKeyLevelSegment[];
  activeSupportPrice: Array<number | null>;
  activeResistancePrice: Array<number | null>;
}

interface HtfBarState {
  candles: Candle[];
  emaFast: Array<number | null>;
  emaSlow: Array<number | null>;
  atr14: Array<number | null>;
  lowPivot: Uint8Array;
  highPivot: Uint8Array;
  lowRej: Uint8Array;
  highRej: Uint8Array;
  lowWickRatio: Float64Array;
  highWickRatio: Float64Array;
  ptr: number;
  currentClusters: HtfClusterLevel[];
}

function computeSimpleEma(values: number[], period: number): Array<number | null> {
  const n = values.length;
  const out = new Array<number | null>(n).fill(null);
  if (n < period || period <= 0) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  const k = 2 / (period + 1);
  for (let i = period; i < n; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function computeHtfAtr(candles: Candle[], period = 14): Array<number | null> {
  const n = candles.length;
  const out = new Array<number | null>(n).fill(null);
  if (n < period || period <= 0) return out;
  const tr = new Float64Array(n);
  tr[0] = Math.max(0, candles[0].high - candles[0].low);
  for (let i = 1; i < n; i++) {
    const c = candles[i];
    const pc = candles[i - 1].close;
    tr[i] = Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  }
  let sum = 0;
  for (let i = 0; i < period; i++) sum += tr[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < n; i++) {
    prev = (prev * (period - 1) + tr[i]) / period;
    out[i] = prev;
  }
  return out;
}

function prepareHtfState(candles: Candle[]): HtfBarState {
  const n = candles.length;
  const closes = candles.map((c) => c.close);
  const lowPivot = new Uint8Array(n);
  const highPivot = new Uint8Array(n);
  const lowRej = new Uint8Array(n);
  const highRej = new Uint8Array(n);
  const lowWickRatio = new Float64Array(n);
  const highWickRatio = new Float64Array(n);

  for (let j = 0; j < n; j++) {
    const c = candles[j];
    const range = Math.max(1e-12, c.high - c.low);
    const lw = Math.max(0, (Math.min(c.open, c.close) - c.low) / range);
    const uw = Math.max(0, (c.high - Math.max(c.open, c.close)) / range);
    lowWickRatio[j] = lw;
    highWickRatio[j] = uw;
    if (lw >= 0.55) lowRej[j] = 1;
    if (uw >= 0.55) highRej[j] = 1;
  }

  for (let j = 1; j < n - 1; j++) {
    if (candles[j].low <= candles[j - 1].low && candles[j].low <= candles[j + 1].low) {
      lowPivot[j] = 1;
    }
    if (candles[j].high >= candles[j - 1].high && candles[j].high >= candles[j + 1].high) {
      highPivot[j] = 1;
    }
  }

  return {
    candles,
    emaFast: computeSimpleEma(closes, 9),
    emaSlow: computeSimpleEma(closes, 21),
    atr14: computeHtfAtr(candles, 14),
    lowPivot,
    highPivot,
    lowRej,
    highRej,
    lowWickRatio,
    highWickRatio,
    ptr: -1,
    currentClusters: [],
  };
}

/**
 * Strictly causal HTF cluster detection using closed HTF bars [0 .. closedEndIdx].
 * A swing pivot at bar `j` requires bar `j + 1 <= closedEndIdx` (already closed!).
 * Bars > closedEndIdx are NEVER read.
 */
function detectClustersUpToClosedIdx(
  state: HtfBarState,
  tf: TimeframeId,
  closedEndIdx: number,
  config: HtfLevelConfig
): HtfClusterLevel[] {
  if (closedEndIdx < 3) return [];
  const winEnd = closedEndIdx;
  const winStart = Math.max(0, closedEndIdx - config.lookbackBars + 1);
  const tolRatio = Math.max(0.05, Math.min(8, config.clusterTolerancePct)) / 100;
  const minTouches = Math.max(2, config.minTouches);

  interface TouchPt {
    price: number;
    barIdx: number;
    side: 'low' | 'high';
    weight: number;
    isPivot: boolean;
  }
  const points: TouchPt[] = [];

  for (let j = winStart; j <= winEnd; j++) {
    const c = state.candles[j];
    // Pivot requires j+1 <= winEnd (strictly closed right neighbor)
    const isLowPivot = j > winStart && j < winEnd && state.lowPivot[j] === 1;
    const isHighPivot = j > winStart && j < winEnd && state.highPivot[j] === 1;

    if (isLowPivot || state.lowRej[j] === 1) {
      points.push({
        price: c.low,
        barIdx: j,
        side: 'low',
        weight: 1 + state.lowWickRatio[j] * 0.75 + (isLowPivot ? 0.85 : 0),
        isPivot: isLowPivot,
      });
    }
    if (isHighPivot || state.highRej[j] === 1) {
      points.push({
        price: c.high,
        barIdx: j,
        side: 'high',
        weight: 1 + state.highWickRatio[j] * 0.75 + (isHighPivot ? 0.85 : 0),
        isPivot: isHighPivot,
      });
    }
  }

  if (points.length < minTouches) return [];
  points.sort((a, b) => a.price - b.price || a.barIdx - b.barIdx);

  const clusters: HtfClusterLevel[] = [];
  const span = Math.max(1, winEnd - winStart + 1);
  const tfBonus = tf === '1D' ? 14 : tf === '4h' ? 8 : 0;

  let start = 0;
  while (start < points.length) {
    const maxAllowed = points[start].price * (1 + tolRatio);
    let end = start;
    while (end + 1 < points.length && points[end + 1].price <= maxAllowed) end++;

    const count = end - start + 1;
    if (count >= minTouches) {
      const seenBarMask = new Map<number, number>();
      let wSum = 0;
      let pWSum = 0;
      let supT = 0;
      let resT = 0;
      let pivT = 0;
      let minP = Infinity;
      let maxP = -Infinity;
      let lastBar = -1;

      for (let k = start; k <= end; k++) {
        const pt = points[k];
        if (pt.price < minP) minP = pt.price;
        if (pt.price > maxP) maxP = pt.price;
        if (pt.barIdx > lastBar) lastBar = pt.barIdx;
        pWSum += pt.price * pt.weight;
        wSum += pt.weight;

        const prevMask = seenBarMask.get(pt.barIdx) ?? 0;
        let nextMask = prevMask;
        if (pt.side === 'low' && (prevMask & 1) === 0) {
          nextMask |= 1;
          supT++;
        } else if (pt.side === 'high' && (prevMask & 2) === 0) {
          nextMask |= 2;
          resT++;
        }
        if (pt.isPivot && (prevMask & 4) === 0) {
          nextMask |= 4;
          pivT++;
        }
        seenBarMask.set(pt.barIdx, nextMask);
      }

      const uniqueBars = seenBarMask.size;
      if (uniqueBars >= minTouches) {
        const center = wSum > 0 ? pWSum / wSum : (minP + maxP) / 2;
        const role: HtfClusterLevel['role'] =
          supT > resT * 1.35 ? 'support' : resT > supT * 1.35 ? 'resistance' : 'mixed';
        const touchScore = Math.min(1, uniqueBars / 6) * 46;
        const pivotScore = (pivT / uniqueBars) * 28;
        const recencyScore = Math.max(0, Math.min(1, (lastBar - winStart + 1) / span)) * 18;
        const importanceScore = Number(
          Math.max(1, Math.min(100, touchScore + pivotScore + recencyScore + tfBonus)).toFixed(1)
        );
        clusters.push({
          id: `htf_${tf}_${closedEndIdx}_${clusters.length + 1}`,
          timeframe: tf,
          role,
          price: center,
          minPrice: minP,
          maxPrice: maxP,
          touchCount: uniqueBars,
          supportTouches: supT,
          resistanceTouches: resT,
          importanceScore,
          lastTouchBarIdx: lastBar,
          windowStartTimeMs: state.candles[winStart].openTime,
          windowEndTimeMs: state.candles[winEnd].closeTime,
        });
      }
    }
    start = end + 1;
  }

  clusters.sort(
    (a, b) =>
      b.importanceScore - a.importanceScore ||
      b.touchCount - a.touchCount ||
      b.lastTouchBarIdx - a.lastTouchBarIdx
  );

  const kept: HtfClusterLevel[] = [];
  const suppressRatio = tolRatio * 1.35;
  for (const c of clusters) {
    if (kept.some((k) => Math.abs(c.price - k.price) / Math.max(1e-12, k.price) < suppressRatio)) {
      continue;
    }
    kept.push(c);
    if (kept.length >= config.maxLevels) break;
  }

  return kept;
}

/**
 * Computes strictly causal higher-timeframe S/R levels, room-to-run, breakout-retest,
 * and HTF trends mapped onto base bars using `htfCandle.closeTime <= baseCandle.closeTime`.
 */
export function buildCausalHtfFeatureSeries(
  baseCandles: Candle[],
  baseTimeframe: TimeframeId,
  atr: Array<number | null>,
  rawConfig?: Partial<HtfLevelConfig>
): HtfFeatureSeries {
  const n = baseCandles.length;
  const config: HtfLevelConfig = {
    timeframes: rawConfig?.timeframes?.length ? rawConfig.timeframes : DEFAULT_HTF_LEVEL_CONFIG.timeframes,
    lookbackBars: Math.max(12, Math.round(rawConfig?.lookbackBars ?? DEFAULT_HTF_LEVEL_CONFIG.lookbackBars)),
    minTouches: Math.max(2, Math.round(rawConfig?.minTouches ?? DEFAULT_HTF_LEVEL_CONFIG.minTouches)),
    clusterTolerancePct: rawConfig?.clusterTolerancePct ?? DEFAULT_HTF_LEVEL_CONFIG.clusterTolerancePct,
    maxLevels: Math.max(2, Math.round(rawConfig?.maxLevels ?? DEFAULT_HTF_LEVEL_CONFIG.maxLevels)),
  };

  const values: Record<HtfFeatureId, Array<number | null>> = {
    htfDistToResAtr: new Array<number | null>(n).fill(null),
    htfDistToSupAtr: new Array<number | null>(n).fill(null),
    htfRoomToLongAtr: new Array<number | null>(n).fill(null),
    htfRoomToShortAtr: new Array<number | null>(n).fill(null),
    htfNearestResStrength: new Array<number | null>(n).fill(null),
    htfNearestSupStrength: new Array<number | null>(n).fill(null),
    htfNearestResTouches: new Array<number | null>(n).fill(null),
    htfNearestSupTouches: new Array<number | null>(n).fill(null),
    htfBarsSinceTouch: new Array<number | null>(n).fill(null),
    htfAtSupport: new Array<number | null>(n).fill(null),
    htfAtResistance: new Array<number | null>(n).fill(null),
    htfBreakoutRetestBull: new Array<number | null>(n).fill(null),
    htfBreakoutRetestBear: new Array<number | null>(n).fill(null),
    htfTrend1h: new Array<number | null>(n).fill(null),
    htfTrend4h: new Array<number | null>(n).fill(null),
  };
  const activeSupportPrice = new Array<number | null>(n).fill(null);
  const activeResistancePrice = new Array<number | null>(n).fill(null);
  const segments: StrategyKeyLevelSegment[] = [];

  if (n === 0) {
    return { values, segments, activeSupportPrice, activeResistancePrice };
  }

  const baseMs = getTimeframeMs(baseTimeframe);
  const closedBase = baseCandles.filter((c) => c.status !== 'forming');
  const maxCloseMs = closedBase.length > 0 ? closedBase[closedBase.length - 1].closeTime : 0;

  const htfMap = new Map<TimeframeId, HtfBarState>();
  const activeTfs: TimeframeId[] = [];
  for (const tf of config.timeframes) {
    if (getTimeframeMs(tf) > baseMs && isTimeframeCompatible(baseTimeframe, tf)) {
      const agg = aggregateCandles(closedBase, baseTimeframe, tf, maxCloseMs + 1).filter(
        (c) => c.status !== 'forming'
      );
      if (agg.length >= 4) {
        htfMap.set(tf, prepareHtfState(agg));
        activeTfs.push(tf);
      }
    }
  }

  // Ensure we also compute 1h / 4h trends if compatible even when not primary S/R tf
  const trendTfs: TimeframeId[] = ['1h', '4h'];
  for (const tf of trendTfs) {
    if (!htfMap.has(tf) && getTimeframeMs(tf) > baseMs && isTimeframeCompatible(baseTimeframe, tf)) {
      const agg = aggregateCandles(closedBase, baseTimeframe, tf, maxCloseMs + 1).filter(
        (c) => c.status !== 'forming'
      );
      if (agg.length >= 4) {
        htfMap.set(tf, prepareHtfState(agg));
      }
    }
  }

  let openSupSeg: StrategyKeyLevelSegment | null = null;
  let openResSeg: StrategyKeyLevelSegment | null = null;
  let segSeq = 0;
  let lastTouchBaseIdx = -1;

  for (let i = 0; i < n; i++) {
    const bar = baseCandles[i];
    if (bar.status === 'forming') continue;
    const baseCloseMs = bar.closeTime;

    // Advance each HTF cursor strictly up to closed HTF bars whose closeTime <= current base closeTime
    for (const [tf, state] of htfMap.entries()) {
      let advanced = false;
      while (
        state.ptr + 1 < state.candles.length &&
        state.candles[state.ptr + 1].closeTime <= baseCloseMs
      ) {
        state.ptr++;
        advanced = true;
      }
      if (advanced && activeTfs.includes(tf)) {
        state.currentClusters = detectClustersUpToClosedIdx(state, tf, state.ptr, config);
      }
    }

    // Causal HTF Trends
    for (const [tf, featId] of [
      ['1h', 'htfTrend1h'],
      ['4h', 'htfTrend4h'],
    ] as const) {
      const st = htfMap.get(tf);
      if (st && st.ptr >= 0) {
        const ef = st.emaFast[st.ptr];
        const es = st.emaSlow[st.ptr];
        const ha = st.atr14[st.ptr];
        if (ef !== null && es !== null && ha !== null && ha > 0) {
          values[featId][i] = Math.tanh(((ef - es) / ha) * 0.85);
        } else if (st.ptr >= 6) {
          const chg = (st.candles[st.ptr].close - st.candles[st.ptr - 6].close) / Math.max(1e-12, st.candles[st.ptr - 6].close);
          values[featId][i] = Math.tanh(chg * 40);
        }
      } else if (getTimeframeMs(tf) <= baseMs) {
        // Fallback only when chart timeframe >= HTF: strictly causal local EMA relation
        values[featId][i] = 0;
      }
    }

    const a = atr[i];
    if (a === null || a <= 0) continue;

    // Gather all closed HTF clusters, keeping strongest non-overlapping
    const allClusters: HtfClusterLevel[] = [];
    for (const tf of activeTfs) {
      const st = htfMap.get(tf);
      if (st && st.currentClusters.length > 0) {
        allClusters.push(...st.currentClusters);
      }
    }

    // Fallback when base timeframe >= all configured HTF (e.g., running on 1D chart):
    // still never fabricate future bars; yield null levels unless a higher TF (e.g. 1W) is applicable.
    if (allClusters.length === 0) {
      values.htfAtSupport[i] = 0;
      values.htfAtResistance[i] = 0;
      values.htfBreakoutRetestBull[i] = 0;
      values.htfBreakoutRetestBear[i] = 0;
      values.htfBarsSinceTouch[i] = lastTouchBaseIdx >= 0 ? Math.min(200, i - lastTouchBaseIdx) : 200;
      continue;
    }

    // Find nearest overhead resistance & nearest underlying support
    let nearestRes: HtfClusterLevel | null = null;
    let nearestResDist = Infinity;
    let overheadRoomRes: HtfClusterLevel | null = null;
    let overheadRoomDist = Infinity;

    let nearestSup: HtfClusterLevel | null = null;
    let nearestSupDist = Infinity;
    let belowRoomSup: HtfClusterLevel | null = null;
    let belowRoomDist = Infinity;

    for (const c of allClusters) {
      const diffRes = c.price - bar.close;
      if (diffRes >= -0.2 * a) {
        const d = Math.abs(diffRes);
        if (d < nearestResDist || (diffRes > 0 && nearestRes && nearestRes.price < bar.close)) {
          nearestRes = c;
          nearestResDist = d;
        }
      }
      if (c.price > bar.close + 0.1 * a) {
        const d = c.price - bar.close;
        if (d < overheadRoomDist) {
          overheadRoomDist = d;
          overheadRoomRes = c;
        }
      }

      const diffSup = bar.close - c.price;
      if (diffSup >= -0.2 * a) {
        const d = Math.abs(diffSup);
        if (d < nearestSupDist || (diffSup > 0 && nearestSup && nearestSup.price > bar.close)) {
          nearestSup = c;
          nearestSupDist = d;
        }
      }
      if (c.price < bar.close - 0.1 * a) {
        const d = bar.close - c.price;
        if (d < belowRoomDist) {
          belowRoomDist = d;
          belowRoomSup = c;
        }
      }
    }

    // Avoid choosing the exact same cluster as both support and resistance
    if (nearestRes && nearestSup && nearestRes.id === nearestSup.id) {
      if (bar.close >= nearestSup.price) {
        nearestRes = overheadRoomRes;
      } else {
        nearestSup = belowRoomSup;
      }
    }

    if (nearestRes) {
      activeResistancePrice[i] = nearestRes.price;
      values.htfDistToResAtr[i] = (nearestRes.price - bar.close) / a;
      values.htfNearestResStrength[i] = nearestRes.importanceScore;
      values.htfNearestResTouches[i] = nearestRes.touchCount;
    }
    if (nearestSup) {
      activeSupportPrice[i] = nearestSup.price;
      values.htfDistToSupAtr[i] = (bar.close - nearestSup.price) / a;
      values.htfNearestSupStrength[i] = nearestSup.importanceScore;
      values.htfNearestSupTouches[i] = nearestSup.touchCount;
    }

    values.htfRoomToLongAtr[i] = overheadRoomRes ? Math.min(12, (overheadRoomRes.price - bar.close) / a) : 12;
    values.htfRoomToShortAtr[i] = belowRoomSup ? Math.min(12, (bar.close - belowRoomSup.price) / a) : 12;

    const atSup =
      nearestSup !== null &&
      bar.low <= nearestSup.price + 0.45 * a &&
      bar.close >= nearestSup.price - 0.4 * a
        ? 1
        : 0;
    const atRes =
      nearestRes !== null &&
      bar.high >= nearestRes.price - 0.45 * a &&
      bar.close <= nearestRes.price + 0.4 * a
        ? 1
        : 0;

    values.htfAtSupport[i] = atSup;
    values.htfAtResistance[i] = atRes;
    if (atSup === 1 || atRes === 1) {
      lastTouchBaseIdx = i;
    }
    values.htfBarsSinceTouch[i] = lastTouchBaseIdx >= 0 ? Math.min(200, i - lastTouchBaseIdx) : 200;

    // Causal Breakout-Retest detection against prior closed base bars & active level
    let retestBull = 0;
    if (
      nearestSup &&
      bar.low <= nearestSup.price + 0.45 * a &&
      bar.close >= nearestSup.price - 0.1 * a &&
      bar.close > bar.open
    ) {
      let hadBelow = false;
      let hadBreakAbove = false;
      const startLook = Math.max(0, i - 16);
      for (let k = startLook; k < i; k++) {
        if (baseCandles[k].close < nearestSup.price - 0.15 * a) hadBelow = true;
        else if (hadBelow && baseCandles[k].close > nearestSup.price + 0.15 * a) hadBreakAbove = true;
      }
      if (hadBreakAbove) retestBull = 1;
    }

    let retestBear = 0;
    if (
      nearestRes &&
      bar.high >= nearestRes.price - 0.45 * a &&
      bar.close <= nearestRes.price + 0.1 * a &&
      bar.close < bar.open
    ) {
      let hadAbove = false;
      let hadBreakBelow = false;
      const startLook = Math.max(0, i - 16);
      for (let k = startLook; k < i; k++) {
        if (baseCandles[k].close > nearestRes.price + 0.15 * a) hadAbove = true;
        else if (hadAbove && baseCandles[k].close < nearestRes.price - 0.15 * a) hadBreakBelow = true;
      }
      if (hadBreakBelow) retestBear = 1;
    }

    values.htfBreakoutRetestBull[i] = retestBull;
    values.htfBreakoutRetestBear[i] = retestBear;

    // Maintain chart segments cleanly (coalesce when price stays within cluster tolerance)
    const segMergeTol = (config.clusterTolerancePct / 100) * 0.8;
    if (nearestSup) {
      if (
        openSupSeg &&
        Math.abs(openSupSeg.price - nearestSup.price) / Math.max(1e-12, openSupSeg.price) <= segMergeTol
      ) {
        openSupSeg.endTimeMs = bar.closeTime;
        openSupSeg.price = nearestSup.price;
        openSupSeg.minPrice = nearestSup.minPrice;
        openSupSeg.maxPrice = nearestSup.maxPrice;
        openSupSeg.touchCount = nearestSup.touchCount;
        openSupSeg.importanceScore = nearestSup.importanceScore;
      } else {
        segSeq++;
        openSupSeg = {
          id: `htf_seg_${segSeq}`,
          role: 'support',
          price: nearestSup.price,
          minPrice: nearestSup.minPrice,
          maxPrice: nearestSup.maxPrice,
          startTimeMs: bar.openTime,
          endTimeMs: bar.closeTime,
          touchCount: nearestSup.touchCount,
          supportTouches: nearestSup.supportTouches,
          resistanceTouches: nearestSup.resistanceTouches,
          importanceScore: nearestSup.importanceScore,
          windowStartTimeMs: nearestSup.windowStartTimeMs,
          windowEndTimeMs: nearestSup.windowEndTimeMs,
        };
        segments.push(openSupSeg);
      }
    } else {
      openSupSeg = null;
    }

    if (nearestRes) {
      if (
        openResSeg &&
        Math.abs(openResSeg.price - nearestRes.price) / Math.max(1e-12, openResSeg.price) <= segMergeTol
      ) {
        openResSeg.endTimeMs = bar.closeTime;
        openResSeg.price = nearestRes.price;
        openResSeg.minPrice = nearestRes.minPrice;
        openResSeg.maxPrice = nearestRes.maxPrice;
        openResSeg.touchCount = nearestRes.touchCount;
        openResSeg.importanceScore = nearestRes.importanceScore;
      } else {
        segSeq++;
        openResSeg = {
          id: `htf_seg_${segSeq}`,
          role: 'resistance',
          price: nearestRes.price,
          minPrice: nearestRes.minPrice,
          maxPrice: nearestRes.maxPrice,
          startTimeMs: bar.openTime,
          endTimeMs: bar.closeTime,
          touchCount: nearestRes.touchCount,
          supportTouches: nearestRes.supportTouches,
          resistanceTouches: nearestRes.resistanceTouches,
          importanceScore: nearestRes.importanceScore,
          windowStartTimeMs: nearestRes.windowStartTimeMs,
          windowEndTimeMs: nearestRes.windowEndTimeMs,
        };
        segments.push(openResSeg);
      }
    } else {
      openResSeg = null;
    }
  }

  return {
    values,
    segments,
    activeSupportPrice,
    activeResistancePrice,
  };
}
