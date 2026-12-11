import type { Candle, DisplayTimezone, DrawingObject, TimeframeId } from '../types/market';
import { getTimeframeMs } from './timeframes';

export interface ChartViewport {
  width: number;
  height: number;
  priceAxisWidth: number;
  timeAxisHeight: number;
  /** Number of logical bar slots visible across plotWidth */
  barSpacing: number;
  /** Logical bar index aligned to the right edge of the plot area (can be > candles.length - 1 for future whitespace) */
  rightOffsetBar: number;
  /** Auto-fit vertical price bounds from visible candles */
  autoScale: boolean;
  /** Active manual or computed price bounds */
  minPrice: number;
  maxPrice: number;
}

export function getPlotDimensions(vp: ChartViewport) {
  const plotWidth = Math.max(80, vp.width - vp.priceAxisWidth);
  const plotHeight = Math.max(80, vp.height - vp.timeAxisHeight);
  return { plotWidth, plotHeight };
}

/**
 * Converts a logical bar index (can be fractional or negative/beyond end) to screen X pixel.
 */
export function barIndexToX(barIndex: number, vp: ChartViewport): number {
  const { plotWidth } = getPlotDimensions(vp);
  const barsFromRight = vp.rightOffsetBar - barIndex;
  return plotWidth - barsFromRight * vp.barSpacing;
}

/**
 * Converts a screen X pixel to a logical bar index (fractional).
 */
export function xToBarIndex(x: number, vp: ChartViewport): number {
  const { plotWidth } = getPlotDimensions(vp);
  const barsFromRight = (plotWidth - x) / vp.barSpacing;
  return vp.rightOffsetBar - barsFromRight;
}

/**
 * Binary search for candle index nearest or containing timeMs.
 * Allows O(log N) mapping for 100k+ candles.
 */
export function findCandleIndexAtOrBefore(candles: Candle[], timeMs: number): number {
  let lo = 0;
  let hi = candles.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].openTime <= timeMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Unified domain-to-screen time mapping shared by candles, drawings, crosshair, and strategy overlays.
 * Maps any UTC timestamp (ms) to a fractional logical bar index so objects stay anchored across
 * pan, zoom, gaps, and timeframe switches (e.g. a 15m signal inside a 1h bar!).
 */
export function timeToBarIndex(
  timeMs: number,
  candles: Candle[],
  timeframe: TimeframeId
): number {
  const tfMs = getTimeframeMs(timeframe);
  if (candles.length === 0) {
    return 0;
  }

  const first = candles[0];
  const last = candles[candles.length - 1];

  if (timeMs < first.openTime) {
    return (timeMs - first.openTime) / tfMs;
  }

  if (timeMs > last.closeTime) {
    const extraMs = timeMs - last.openTime;
    return candles.length - 1 + extraMs / tfMs;
  }

  const idx = findCandleIndexAtOrBefore(candles, timeMs);
  if (idx < 0) return 0;

  const c = candles[idx];
  const barDuration = Math.max(1, c.closeTime - c.openTime + 1);

  if (timeMs <= c.closeTime) {
    // Inside candle idx: offset smoothly from center (-0.45..+0.45 around idx, or 0 at openTime)
    const frac = (timeMs - c.openTime) / barDuration;
    return idx + (frac - 0.5) * 0.85;
  }

  // Inside a time gap between candle[idx] and candle[idx + 1]
  const next = candles[idx + 1];
  if (!next) return idx;
  const gapSpan = Math.max(1, next.openTime - c.openTime);
  return idx + (timeMs - c.openTime) / gapSpan;
}

export function barIndexToTime(
  barIndex: number,
  candles: Candle[],
  timeframe: TimeframeId
): number {
  const tfMs = getTimeframeMs(timeframe);
  if (candles.length === 0) {
    return Date.now() + Math.round(barIndex) * tfMs;
  }

  if (barIndex < 0) {
    return candles[0].openTime + Math.round(barIndex * tfMs);
  }

  if (barIndex >= candles.length - 1) {
    const extra = barIndex - (candles.length - 1);
    return candles[candles.length - 1].openTime + Math.round(extra * tfMs);
  }

  const lo = Math.floor(barIndex);
  const hi = Math.min(candles.length - 1, lo + 1);
  const frac = barIndex - lo;
  const cLo = candles[lo];
  const cHi = candles[hi];
  return Math.round(cLo.openTime + frac * (cHi.openTime - cLo.openTime));
}

export function timeToX(
  timeMs: number,
  candles: Candle[],
  timeframe: TimeframeId,
  vp: ChartViewport
): number {
  const barIdx = timeToBarIndex(timeMs, candles, timeframe);
  return barIndexToX(barIdx, vp);
}

export function xToTime(
  x: number,
  candles: Candle[],
  timeframe: TimeframeId,
  vp: ChartViewport
): number {
  const barIdx = xToBarIndex(x, vp);
  return barIndexToTime(barIdx, candles, timeframe);
}

export function priceToY(price: number, vp: ChartViewport): number {
  const { plotHeight } = getPlotDimensions(vp);
  const span = vp.maxPrice - vp.minPrice;
  if (span <= 0) return plotHeight / 2;
  const ratio = (vp.maxPrice - price) / span;
  return ratio * plotHeight;
}

export function yToPrice(y: number, vp: ChartViewport): number {
  const { plotHeight } = getPlotDimensions(vp);
  const span = vp.maxPrice - vp.minPrice;
  if (plotHeight <= 0) return vp.minPrice;
  const ratio = y / plotHeight;
  return vp.maxPrice - ratio * span;
}

export function getVisibleCandleRange(candles: Candle[], vp: ChartViewport): {
  startIdx: number;
  endIdx: number;
} {
  if (candles.length === 0) return { startIdx: 0, endIdx: -1 };
  const { plotWidth } = getPlotDimensions(vp);
  const leftBar = xToBarIndex(0, vp);
  const rightBar = xToBarIndex(plotWidth, vp);

  const startIdx = Math.max(0, Math.floor(leftBar) - 2);
  const endIdx = Math.min(candles.length - 1, Math.ceil(rightBar) + 2);
  return { startIdx, endIdx };
}

export function computeAutoPriceBounds(
  candles: Candle[],
  startIdx: number,
  endIdx: number
): { minPrice: number; maxPrice: number } {
  if (candles.length === 0 || endIdx < startIdx) {
    return { minPrice: 0, maxPrice: 100 };
  }

  let minP = Infinity;
  let maxP = -Infinity;
  const clampedStart = Math.max(0, startIdx);
  const clampedEnd = Math.min(candles.length - 1, endIdx);

  for (let i = clampedStart; i <= clampedEnd; i++) {
    const c = candles[i];
    if (c.low < minP) minP = c.low;
    if (c.high > maxP) maxP = c.high;
  }

  if (!Number.isFinite(minP) || !Number.isFinite(maxP)) {
    return { minPrice: 0, maxPrice: 100 };
  }

  if (maxP === minP) {
    const pad = Math.max(1e-6, maxP * 0.02);
    return { minPrice: minP - pad, maxPrice: maxP + pad };
  }

  const padding = (maxP - minP) * 0.1;
  return {
    minPrice: Math.max(0, minP - padding),
    maxPrice: maxP + padding,
  };
}

/**
 * Zooms horizontally around a focal X coordinate so the candle/time under the cursor
 * stays anchored visually under the pointer.
 */
export function zoomViewportAtX(
  vp: ChartViewport,
  anchorX: number,
  zoomFactor: number
): ChartViewport {
  const { plotWidth } = getPlotDimensions(vp);
  const anchorBar = xToBarIndex(anchorX, vp);
  const nextSpacing = Math.max(1.2, Math.min(64, vp.barSpacing * zoomFactor));
  const barsFromRight = (plotWidth - anchorX) / nextSpacing;
  return {
    ...vp,
    barSpacing: nextSpacing,
    rightOffsetBar: anchorBar + barsFromRight,
  };
}

/**
 * Scales the vertical price bounds around the center price.
 */
export function scalePriceBounds(
  vp: ChartViewport,
  scaleFactor: number
): ChartViewport {
  const mid = (vp.minPrice + vp.maxPrice) / 2;
  const halfSpan = ((vp.maxPrice - vp.minPrice) / 2) * scaleFactor;
  const clampedHalf = Math.max(1e-8, halfSpan);
  return {
    ...vp,
    autoScale: false,
    minPrice: mid - clampedHalf,
    maxPrice: mid + clampedHalf,
  };
}

export function fitAllCandlesViewport(
  candles: Candle[],
  vp: ChartViewport
): ChartViewport {
  if (candles.length === 0) return vp;
  const { plotWidth } = getPlotDimensions(vp);
  const targetBars = Math.max(10, candles.length * 1.04);
  const barSpacing = Math.max(0.5, Math.min(48, plotWidth / targetBars));
  const rightOffsetBar = candles.length - 1 + Math.max(2, candles.length * 0.02);
  const bounds = computeAutoPriceBounds(candles, 0, candles.length - 1);
  return {
    ...vp,
    barSpacing,
    rightOffsetBar,
    autoScale: true,
    minPrice: bounds.minPrice,
    maxPrice: bounds.maxPrice,
  };
}

export function jumpToLatestViewport(
  candles: Candle[],
  vp: ChartViewport,
  visibleBars = 110
): ChartViewport {
  if (candles.length === 0) return vp;
  const { plotWidth } = getPlotDimensions(vp);
  const count = Math.min(candles.length, visibleBars);
  const barSpacing = Math.max(4, Math.min(28, plotWidth / Math.max(20, count + 6)));
  const rightOffsetBar = candles.length - 1 + 4;
  const startIdx = Math.max(0, candles.length - count);
  const bounds = computeAutoPriceBounds(candles, startIdx, candles.length - 1);
  return {
    ...vp,
    barSpacing,
    rightOffsetBar,
    autoScale: true,
    minPrice: bounds.minPrice,
    maxPrice: bounds.maxPrice,
  };
}

/**
 * Computes Ruler measurement metrics cleanly in domain space across any timeframe.
 */
export function calculateRulerMetrics(
  p1: { timeMs: number; price: number },
  p2: { timeMs: number; price: number },
  timeframe: TimeframeId
) {
  const tfMs = getTimeframeMs(timeframe);
  const priceDiff = p2.price - p1.price;
  const percentDiff = p1.price !== 0 ? (priceDiff / p1.price) * 100 : 0;
  const timeDiffMs = Math.abs(p2.timeMs - p1.timeMs);
  const barCount = Math.round(timeDiffMs / tfMs);

  return {
    priceDiff,
    percentDiff,
    timeDiffMs,
    barCount,
  };
}

export function formatDurationMs(ms: number): string {
  const totalMinutes = Math.round(ms / 60_000);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const totalHours = Math.floor(totalMinutes / 60);
  const remMin = totalMinutes % 60;
  if (totalHours < 24) return remMin > 0 ? `${totalHours}h ${remMin}m` : `${totalHours}h`;
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function formatPrice(price: number): string {
  if (!Number.isFinite(price)) return '—';
  const abs = Math.abs(price);
  if (abs >= 1000) return price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (abs >= 1) return price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  if (abs >= 0.01) return price.toFixed(5);
  return price.toFixed(8);
}

export function formatTimestamp(
  ms: number,
  tz: DisplayTimezone,
  includeSeconds = false
): string {
  const options: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...(includeSeconds ? { second: '2-digit' } : {}),
  };

  if (tz === 'UTC') {
    options.timeZone = 'UTC';
  } else if (tz === 'Asia/Tehran') {
    options.timeZone = 'Asia/Tehran';
  }

  return new Intl.DateTimeFormat('en-CA', options).format(new Date(ms)).replace(',', '');
}

function pointToSegmentDistance(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function hitTestDrawing(
  drawing: DrawingObject,
  mouseX: number,
  mouseY: number,
  candles: Candle[],
  timeframe: TimeframeId,
  vp: ChartViewport,
  tolerancePx = 8
): { hit: boolean; anchorIndex: number | null } {
  if (!drawing.visible) return { hit: false, anchorIndex: null };
  if (
    drawing.visibleTimeframes !== 'all' &&
    !drawing.visibleTimeframes.includes(timeframe)
  ) {
    return { hit: false, anchorIndex: null };
  }

  const pts = drawing.anchors.map((a) => ({
    x: timeToX(a.timeMs, candles, timeframe, vp),
    y: priceToY(a.price, vp),
  }));

  // First check anchor handles
  for (let i = 0; i < pts.length; i++) {
    if (Math.hypot(mouseX - pts[i].x, mouseY - pts[i].y) <= tolerancePx + 3) {
      return { hit: true, anchorIndex: i };
    }
  }

  const { plotWidth, plotHeight } = getPlotDimensions(vp);

  if (drawing.type === 'hline' && pts[0]) {
    return { hit: Math.abs(mouseY - pts[0].y) <= tolerancePx, anchorIndex: null };
  }

  if (drawing.type === 'vline' && pts[0]) {
    return { hit: Math.abs(mouseX - pts[0].x) <= tolerancePx, anchorIndex: null };
  }

  if (drawing.type === 'price_segment' && pts.length >= 2) {
    const minX = Math.min(pts[0].x, pts[1].x);
    const maxX = Math.max(pts[0].x, pts[1].x);
    const hit =
      mouseX >= minX - tolerancePx &&
      mouseX <= maxX + tolerancePx &&
      Math.abs(mouseY - pts[0].y) <= tolerancePx;
    return { hit, anchorIndex: null };
  }

  if (drawing.type === 'trendline' && pts.length >= 2) {
    const dist = pointToSegmentDistance(mouseX, mouseY, pts[0].x, pts[0].y, pts[1].x, pts[1].y);
    return { hit: dist <= tolerancePx, anchorIndex: null };
  }

  if (drawing.type === 'ray' && pts.length >= 2) {
    const dx = pts[1].x - pts[0].x;
    const dy = pts[1].y - pts[0].y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-3) return { hit: false, anchorIndex: null };
    const ext = Math.max(plotWidth, plotHeight) * 4;
    const ex = pts[0].x + (dx / len) * ext;
    const ey = pts[0].y + (dy / len) * ext;
    const dist = pointToSegmentDistance(mouseX, mouseY, pts[0].x, pts[0].y, ex, ey);
    return { hit: dist <= tolerancePx, anchorIndex: null };
  }

  if (drawing.type === 'rectangle' && pts.length >= 2) {
    const minX = Math.min(pts[0].x, pts[1].x);
    const maxX = Math.max(pts[0].x, pts[1].x);
    const minY = Math.min(pts[0].y, pts[1].y);
    const maxY = Math.max(pts[0].y, pts[1].y);
    const nearEdge =
      (mouseX >= minX - tolerancePx &&
        mouseX <= maxX + tolerancePx &&
        (Math.abs(mouseY - minY) <= tolerancePx || Math.abs(mouseY - maxY) <= tolerancePx)) ||
      (mouseY >= minY - tolerancePx &&
        mouseY <= maxY + tolerancePx &&
        (Math.abs(mouseX - minX) <= tolerancePx || Math.abs(mouseX - maxX) <= tolerancePx));
    const inside = mouseX >= minX && mouseX <= maxX && mouseY >= minY && mouseY <= maxY;
    return { hit: nearEdge || inside, anchorIndex: null };
  }

  if (drawing.type === 'ruler' && pts.length >= 2) {
    const minX = Math.min(pts[0].x, pts[1].x);
    const maxX = Math.max(pts[0].x, pts[1].x);
    const minY = Math.min(pts[0].y, pts[1].y);
    const maxY = Math.max(pts[0].y, pts[1].y);
    const inside = mouseX >= minX && mouseX <= maxX && mouseY >= minY && mouseY <= maxY;
    return { hit: inside, anchorIndex: null };
  }

  return { hit: false, anchorIndex: null };
}
