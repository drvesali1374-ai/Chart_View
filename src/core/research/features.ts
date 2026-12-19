import type { Candle } from '../../types/market';

export type UsableFloatArray = Array<number | null>;

/**
 * Strictly causal Wilder ATR.
 * Output `atr[t]` uses only candles `[0 .. t]`.
 * Returns `null` while fewer than `period` true ranges are available.
 */
export function computeWilderAtr(candles: Candle[], period: number): UsableFloatArray {
  const n = candles.length;
  const out: UsableFloatArray = new Array(n).fill(null);
  if (n === 0 || period <= 0) return out;

  const tr = new Array<number>(n);
  tr[0] = Math.max(0, candles[0].high - candles[0].low);
  for (let i = 1; i < n; i++) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    tr[i] = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose)
    );
  }

  if (n < period) return out;

  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += tr[i];
  }
  let prevAtr = sum / period;
  out[period - 1] = prevAtr;

  for (let i = period; i < n; i++) {
    prevAtr = (prevAtr * (period - 1) + tr[i]) / period;
    out[i] = prevAtr;
  }
  return out;
}

/**
 * Close Location Value in [-1, +1].
 * Returns `null` when high === low (flat bar) to avoid divide-by-zero fabrication.
 */
export function computeClv(c: Candle): number | null {
  const range = c.high - c.low;
  if (!Number.isFinite(range) || range <= 0) return null;
  const val = (2 * c.close - c.high - c.low) / range;
  return Number.isFinite(val) ? Math.max(-1, Math.min(1, val)) : null;
}

/**
 * Taker-Flow Proxy imbalance in [-1, +1]:
 * (2 * takerBuyQuoteVolume - quoteVolume) / quoteVolume.
 * Strictly returns `null` when either field is missing/null or quoteVolume <= 0.
 * Never falls back to CLV.
 */
export function computeTakerImbalance(c: Candle): number | null {
  const qv = c.quoteVolume;
  const tbq = c.takerBuyQuoteVolume;
  if (
    qv === undefined ||
    qv === null ||
    tbq === undefined ||
    tbq === null ||
    !Number.isFinite(qv) ||
    !Number.isFinite(tbq) ||
    qv <= 0
  ) {
    return null;
  }
  const imb = (2 * tbq - qv) / qv;
  return Number.isFinite(imb) ? Math.max(-1, Math.min(1, imb)) : null;
}

/**
 * Strictly causal rolling median using PRIOR window `[t - window .. t - 1]`.
 * Never includes index `t` or any bar `> t`.
 */
export function computePriorWindowMedian(
  values: UsableFloatArray,
  t: number,
  window: number,
  minSamples = Math.max(10, Math.floor(window * 0.6))
): number | null {
  const start = Math.max(0, t - window);
  const sample: number[] = [];
  for (let i = start; i < t; i++) {
    const v = values[i];
    if (v !== null && Number.isFinite(v)) {
      sample.push(v);
    }
  }
  if (sample.length < minSamples) return null;
  sample.sort((a, b) => a - b);
  const mid = sample.length >> 1;
  return sample.length % 2 === 1 ? sample[mid] : (sample[mid - 1] + sample[mid]) / 2;
}

/**
 * Linear-interpolated quantile on a sorted ascending array.
 */
export function quantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN;
  if (sorted.length === 1) return sorted[0];
  const clamped = Math.max(0, Math.min(1, q));
  const pos = clamped * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  const frac = pos - lo;
  return sorted[lo] + frac * (sorted[hi] - sorted[lo]);
}

/**
 * Strictly causal quantile of PRIOR window `[t - window .. t - 1]`.
 */
export function computePriorWindowQuantile(
  values: UsableFloatArray,
  t: number,
  window: number,
  q: number,
  minSamples = Math.max(16, Math.floor(window * 0.6))
): number | null {
  const start = Math.max(0, t - window);
  const sample: number[] = [];
  for (let i = start; i < t; i++) {
    const v = values[i];
    if (v !== null && Number.isFinite(v)) {
      sample.push(v);
    }
  }
  if (sample.length < minSamples) return null;
  sample.sort((a, b) => a - b);
  return quantileSorted(sample, q);
}

/**
 * Strictly causal percentile rank (0..1) of `currentValue` against PRIOR window `[t - window .. t - 1]`.
 */
export function computePriorWindowPercentileRank(
  values: UsableFloatArray,
  t: number,
  window: number,
  currentValue: number | null,
  minSamples = Math.max(16, Math.floor(window * 0.6))
): number | null {
  if (currentValue === null || !Number.isFinite(currentValue)) return null;
  const start = Math.max(0, t - window);
  let valid = 0;
  let lessOrEq = 0;
  for (let i = start; i < t; i++) {
    const v = values[i];
    if (v !== null && Number.isFinite(v)) {
      valid++;
      if (v <= currentValue) lessOrEq++;
    }
  }
  if (valid < minSamples) return null;
  return lessOrEq / valid;
}

export type VolatilityTertile = 'low' | 'mid' | 'high';

/**
 * Strictly causal ATR(48)[t-1] tertile classification against `[t-1-window .. t-2]`.
 */
export function computeCausalAtrTertiles(
  atr48: UsableFloatArray,
  window = 192
): Array<VolatilityTertile | null> {
  const n = atr48.length;
  const out: Array<VolatilityTertile | null> = new Array(n).fill(null);
  for (let t = 2; t < n; t++) {
    const refAtr = atr48[t - 1];
    if (refAtr === null || !Number.isFinite(refAtr)) continue;
    const rank = computePriorWindowPercentileRank(atr48, t - 1, window, refAtr, 24);
    if (rank === null) continue;
    if (rank <= 1 / 3) out[t] = 'low';
    else if (rank <= 2 / 3) out[t] = 'mid';
    else out[t] = 'high';
  }
  return out;
}

export type UtcSessionBlock = '00-08' | '08-16' | '16-24';

export function getUtcSessionBlock(openTimeMs: number): UtcSessionBlock {
  const hour = new Date(openTimeMs).getUTCHours();
  if (hour < 8) return '00-08';
  if (hour < 16) return '08-16';
  return '16-24';
}

/**
 * Strictly causal Kaufman Efficiency Ratio over window `w`:
 * |close[t] - close[t-w]| / sum_{i=t-w+1..t}(|close[i] - close[i-1]|).
 */
export function computePathEfficiency(candles: Candle[], t: number, w: number): number | null {
  if (t < w || w <= 0) return null;
  const net = Math.abs(candles[t].close - candles[t - w].close);
  let path = 0;
  for (let i = t - w + 1; i <= t; i++) {
    path += Math.abs(candles[i].close - candles[i - 1].close);
  }
  if (!Number.isFinite(path) || path <= 0) return 0;
  return Math.max(0, Math.min(1, net / path));
}

/**
 * Strictly causal deceleration diagnostic:
 * ((close[t] - close[t - half]) - (close[t - half] - close[t - w])) / ATR(48)[t-1].
 */
export function computeDeceleration(
  candles: Candle[],
  atr48: UsableFloatArray,
  t: number,
  w: number
): number | null {
  const half = Math.floor(w / 2);
  if (t < w || t < 1 || half <= 0) return null;
  const atrPrev = atr48[t - 1];
  if (atrPrev === null || !Number.isFinite(atrPrev) || atrPrev <= 0) return null;
  const secondHalf = candles[t].close - candles[t - half].close;
  const firstHalf = candles[t - half].close - candles[t - w].close;
  return (secondHalf - firstHalf) / atrPrev;
}

/**
 * Computes how many consecutive complete bars (ending at `t`) stayed compressed
 * (`volTermRatio <= threshold`).
 */
export function computeCompressionStreak(
  volTermRatio: UsableFloatArray,
  threshold: number
): number[] {
  const out = new Array<number>(volTermRatio.length).fill(0);
  let streak = 0;
  for (let t = 0; t < volTermRatio.length; t++) {
    const r = volTermRatio[t];
    if (r !== null && Number.isFinite(r) && r <= threshold) {
      streak++;
    } else {
      streak = 0;
    }
    out[t] = streak;
  }
  return out;
}

/**
 * Computes causal 3-bar trailing mean ending at `t` (`[t-2..t]`).
 * Returns `null` if any of the 3 values is null.
 */
export function computeTrailingMean3(values: UsableFloatArray, t: number): number | null {
  if (t < 2) return null;
  const a = values[t - 2];
  const b = values[t - 1];
  const c = values[t];
  if (a === null || b === null || c === null) return null;
  return (a + b + c) / 3;
}
