import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle, DrawingObject } from '../types/market';
import { aggregateCandles } from './timeframes';
import {
  barIndexToTime,
  barIndexToX,
  calculateRulerMetrics,
  computeAutoPriceBounds,
  computeCrosshairPosition,
  getVisibleCandleRange,
  hitTestDrawing,
  jumpToLatestViewport,
  normalizeDrawingStyle,
  priceToY,
  timeToBarIndex,
  timeToX,
  xToTime,
  yToPrice,
  zoomViewportAtX,
  type ChartViewport,
} from './coordinates';

function make5mSeries(startMs: number, count: number): Candle[] {
  const arr: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const t = startMs + i * 5 * 60_000;
    const p = 100 + Math.sin(i * 0.2) * 10;
    arr.push({
      openTime: t,
      closeTime: t + 5 * 60_000 - 1,
      open: p,
      high: p + 2,
      low: p - 2,
      close: p + 0.5,
      volume: 10,
      status: 'complete',
    });
  }
  return arr;
}

test('computeCrosshairPosition snaps vertical line strictly to nearest candle center and keeps horizontal free', () => {
  const vp: ChartViewport = {
    width: 1000,
    height: 600,
    priceAxisWidth: 78,
    timeAxisHeight: 30,
    barSpacing: 20,
    rightOffsetBar: 20,
    autoScale: false,
    minPrice: 80,
    maxPrice: 120,
  };
  const candles = make5mSeries(Date.UTC(2026, 0, 1, 0, 0, 0), 15);

  const bar5X = barIndexToX(5, vp);
  const bar6X = barIndexToX(6, vp);
  // Pointer placed 35% between bar 5 and bar 6 -> closer to bar 5!
  const midCloser5 = bar5X + (bar6X - bar5X) * 0.35;
  const pointerY = 217;

  const snap1 = computeCrosshairPosition(midCloser5, pointerY, candles, '5m', vp);
  assert.equal(snap1.barIndex, 5);
  assert.equal(snap1.snappedX, bar5X);
  assert.equal(snap1.candle?.openTime, candles[5].openTime);
  assert.equal(snap1.timeMs, candles[5].openTime);
  assert.equal(snap1.y, pointerY);
  assert.ok(Math.abs(snap1.price - yToPrice(pointerY, vp)) < 1e-6);

  // Pointer placed 75% between bar 5 and bar 6 -> closer to bar 6!
  const midCloser6 = bar5X + (bar6X - bar5X) * 0.75;
  const snap2 = computeCrosshairPosition(midCloser6, pointerY, candles, '5m', vp);
  assert.equal(snap2.barIndex, 6);
  assert.equal(snap2.snappedX, bar6X);
  assert.equal(snap2.timeMs, candles[6].openTime);

  // Pointer in empty margin to the right of the last candle -> clamps to last candle center
  const beyondLastX = barIndexToX(18, vp);
  const snapRight = computeCrosshairPosition(beyondLastX, 150, candles, '5m', vp);
  assert.equal(snapRight.barIndex, 14);
  assert.equal(snapRight.snappedX, barIndexToX(14, vp));
  assert.equal(snapRight.candle?.openTime, candles[14].openTime);

  // Pointer in empty margin to the left of first candle -> clamps to first candle center
  const beforeFirstX = barIndexToX(-4, vp);
  const snapLeft = computeCrosshairPosition(beforeFirstX, 150, candles, '5m', vp);
  assert.equal(snapLeft.barIndex, 0);
  assert.equal(snapLeft.snappedX, barIndexToX(0, vp));
  assert.equal(snapLeft.candle?.openTime, candles[0].openTime);
});

test('timeToBarIndex aligns candle.openTime directly to candle center and preserves sub-bar precision', () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  const candles5m = make5mSeries(start, 48);
  const candles1h = aggregateCandles(candles5m, '5m', '1h', start + 10 * 3_600_000);

  // Every candle's openTime MUST map to exact integer index i (candle horizontal center)
  for (let i = 0; i < candles1h.length; i++) {
    assert.equal(timeToBarIndex(candles1h[i].openTime, candles1h, '1h'), i);
    assert.equal(barIndexToTime(i, candles1h, '1h'), candles1h[i].openTime);
  }

  // Sub-bar timestamp 01:15 inside 01:00..01:59 candle (idx=1) maps to 1.25
  const t0115 = Date.UTC(2026, 0, 1, 1, 15, 0);
  const idx0115 = timeToBarIndex(t0115, candles1h, '1h');
  assert.equal(idx0115, 1.25);
  assert.equal(barIndexToTime(idx0115, candles1h, '1h'), t0115);

  // 1M calendar extrapolation left & right
  const monthlyCandles: Candle[] = [
    {
      openTime: Date.UTC(2024, 1, 1),
      closeTime: Date.UTC(2024, 2, 1) - 1,
      open: 10,
      high: 12,
      low: 9,
      close: 11,
      volume: 100,
      status: 'complete',
    },
    {
      openTime: Date.UTC(2024, 2, 1),
      closeTime: Date.UTC(2024, 3, 1) - 1,
      open: 11,
      high: 13,
      low: 10,
      close: 12,
      volume: 100,
      status: 'complete',
    },
  ];
  assert.equal(timeToBarIndex(Date.UTC(2024, 0, 1), monthlyCandles, '1M'), -1);
  assert.equal(timeToBarIndex(Date.UTC(2024, 4, 1), monthlyCandles, '1M'), 3);
  assert.equal(barIndexToTime(-1, monthlyCandles, '1M'), Date.UTC(2024, 0, 1));
  assert.equal(barIndexToTime(3, monthlyCandles, '1M'), Date.UTC(2024, 4, 1));
});

test('zoomViewportAtX keeps focal X time/bar anchored while zooming', () => {
  const vp: ChartViewport = {
    width: 1000,
    height: 600,
    priceAxisWidth: 72,
    timeAxisHeight: 28,
    barSpacing: 10,
    rightOffsetBar: 100,
    autoScale: true,
    minPrice: 80,
    maxPrice: 120,
  };

  const candles = make5mSeries(Date.UTC(2026, 0, 1, 0, 0, 0), 120);
  const focalX = 480;
  const timeBefore = xToTime(focalX, candles, '5m', vp);

  const zoomed = zoomViewportAtX(vp, focalX, 1.5);
  const timeAfter = xToTime(focalX, candles, '5m', zoomed);

  assert.ok(Math.abs(timeAfter - timeBefore) <= 60_000);
});

test('priceToY and yToPrice are exact inverses', () => {
  const vp: ChartViewport = {
    width: 1000,
    height: 600,
    priceAxisWidth: 72,
    timeAxisHeight: 28,
    barSpacing: 10,
    rightOffsetBar: 50,
    autoScale: false,
    minPrice: 50000,
    maxPrice: 70000,
  };
  const y = priceToY(62500, vp);
  const p = yToPrice(y, vp);
  assert.ok(Math.abs(p - 62500) < 1e-6);
});

test('drawings anchored in domain (timeMs, price) map accurately across 5m and 1h timeframes', () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  const candles5m = make5mSeries(start, 48);
  const candles1h = aggregateCandles(candles5m, '5m', '1h', start + 10 * 3_600_000);

  const anchorTime = Date.UTC(2026, 0, 1, 1, 30, 0);
  const anchorPrice = 104;

  const vp5m: ChartViewport = {
    width: 1000,
    height: 600,
    priceAxisWidth: 72,
    timeAxisHeight: 28,
    barSpacing: 12,
    rightOffsetBar: 48,
    autoScale: false,
    minPrice: 80,
    maxPrice: 120,
  };

  const vp1h: ChartViewport = {
    ...vp5m,
    rightOffsetBar: 4,
  };

  const xOn5m = timeToX(anchorTime, candles5m, '5m', vp5m);
  const xOn1h = timeToX(anchorTime, candles1h, '1h', vp1h);
  assert.ok(Number.isFinite(xOn5m));
  assert.ok(Number.isFinite(xOn1h));

  const hline: DrawingObject = {
    id: 'd1',
    datasetId: 'ds1',
    symbol: 'BTCUSDT',
    type: 'hline',
    anchors: [{ timeMs: anchorTime, price: anchorPrice }],
    style: { color: '#38bdf8', lineWidth: 1.5, lineStyle: 'solid', fillOpacity: 0.15 },
    locked: false,
    visible: true,
    visibleTimeframes: 'all',
    createdAt: start,
    updatedAt: start,
  };

  const yTarget = priceToY(anchorPrice, vp1h);
  assert.equal(hitTestDrawing(hline, xOn1h, yTarget, candles1h, '1h', vp1h).hit, true);

  const scopedHline: DrawingObject = { ...hline, visibleTimeframes: ['5m'] };
  assert.equal(hitTestDrawing(scopedHline, xOn1h, yTarget, candles1h, '1h', vp1h).hit, false);
  assert.equal(hitTestDrawing(scopedHline, xOn5m, priceToY(anchorPrice, vp5m), candles5m, '5m', vp5m).hit, true);
});

test('normalizeDrawingStyle provides backward-compatible defaults and independent stroke/fill opacity', () => {
  // Legacy drawing missing strokeOpacity
  const legacy = normalizeDrawingStyle({
    color: '#f43f5e',
    lineWidth: 3,
    lineStyle: 'dashed',
    fillOpacity: 0.25,
  });
  assert.equal(legacy.strokeOpacity, 1);
  assert.equal(legacy.fillOpacity, 0.25);
  assert.equal(legacy.lineWidth, 3);

  // Explicit 0 strokeOpacity vs non-zero fillOpacity
  const independent = normalizeDrawingStyle({
    color: '#10b981',
    lineWidth: 4,
    lineStyle: 'solid',
    strokeOpacity: 0,
    fillOpacity: 0.5,
  });
  assert.equal(independent.strokeOpacity, 0);
  assert.equal(independent.fillOpacity, 0.5);
});

test('calculateRulerMetrics computes exact counts across intraday and calendar 1M months', () => {
  const t1 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const t2 = t1 + 4 * 3_600_000;
  const metrics15m = calculateRulerMetrics({ timeMs: t1, price: 100 }, { timeMs: t2, price: 115 }, '15m');
  const metrics1h = calculateRulerMetrics({ timeMs: t1, price: 100 }, { timeMs: t2, price: 115 }, '1h');

  assert.equal(metrics15m.priceDiff, 15);
  assert.equal(metrics15m.percentDiff, 15);
  assert.equal(metrics15m.barCount, 16);
  assert.equal(metrics1h.barCount, 4);

  // 2024 Jan 1 -> Apr 1 across leap Feb (91 days) MUST equal 3 monthly bars
  const m1 = calculateRulerMetrics(
    { timeMs: Date.UTC(2024, 0, 1), price: 100 },
    { timeMs: Date.UTC(2024, 3, 1), price: 120 },
    '1M'
  );
  assert.equal(m1.barCount, 3);
});

test('100,000+ candle operations stay fast (< 50ms)', () => {
  const start = Date.UTC(2024, 0, 1, 0, 0, 0);
  const largeSeries = make5mSeries(start, 110_000);
  const vp: ChartViewport = {
    width: 1400,
    height: 800,
    priceAxisWidth: 78,
    timeAxisHeight: 30,
    barSpacing: 8,
    rightOffsetBar: 109_500,
    autoScale: true,
    minPrice: 80,
    maxPrice: 120,
  };

  const tStart = performance.now();
  const barIdx = timeToBarIndex(largeSeries[54_321].openTime, largeSeries, '5m');
  const range = getVisibleCandleRange(largeSeries, vp);
  const bounds = computeAutoPriceBounds(largeSeries, range.startIdx, range.endIdx);
  const elapsed = performance.now() - tStart;

  assert.equal(barIdx, 54_321);
  assert.ok(bounds.maxPrice > bounds.minPrice);
  assert.ok(elapsed < 50, `Expected <50ms, took ${elapsed.toFixed(2)}ms`);
});

test('jumpToLatestViewport centers latest candle horizontally without resetting manual autoScale=false bounds', () => {
  const manualVp: ChartViewport = {
    width: 1200,
    height: 700,
    priceAxisWidth: 78,
    timeAxisHeight: 30,
    barSpacing: 12,
    rightOffsetBar: 20,
    autoScale: false,
    minPrice: 41234.5,
    maxPrice: 45678.9,
  };

  const candles = make5mSeries(Date.UTC(2026, 0, 1, 0, 0, 0), 250);
  const jumped = jumpToLatestViewport(candles, manualVp);
  assert.equal(jumped.autoScale, false);
  assert.equal(jumped.minPrice, 41234.5);
  assert.equal(jumped.maxPrice, 45678.9);
  assert.ok(jumped.rightOffsetBar > 249);
});
