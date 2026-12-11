import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle, DrawingObject } from '../types/market';
import { aggregateCandles } from './timeframes';
import {
  calculateRulerMetrics,
  hitTestDrawing,
  priceToY,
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

  // Should remain anchored within 1 minute under 5m bar resolution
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
  const candles5m = make5mSeries(start, 48); // 4 hours of 5m data
  const candles1h = aggregateCandles(candles5m, '5m', '1h', start + 10 * 3_600_000);

  // Anchor at 01:30 UTC (halfway through second 1h candle!)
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

  // Timeframe-scoped drawing should not hit when viewing another timeframe
  const scopedHline: DrawingObject = { ...hline, visibleTimeframes: ['5m'] };
  assert.equal(hitTestDrawing(scopedHline, xOn1h, yTarget, candles1h, '1h', vp1h).hit, false);
  assert.equal(hitTestDrawing(scopedHline, xOn5m, priceToY(anchorPrice, vp5m), candles5m, '5m', vp5m).hit, true);
});

test('calculateRulerMetrics returns consistent price delta, percent, duration, and timeframe bar count', () => {
  const t1 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const t2 = t1 + 4 * 3_600_000; // 4 hours later
  const metrics15m = calculateRulerMetrics({ timeMs: t1, price: 100 }, { timeMs: t2, price: 115 }, '15m');
  const metrics1h = calculateRulerMetrics({ timeMs: t1, price: 100 }, { timeMs: t2, price: 115 }, '1h');

  assert.equal(metrics15m.priceDiff, 15);
  assert.equal(metrics15m.percentDiff, 15);
  assert.equal(metrics15m.barCount, 16);
  assert.equal(metrics1h.barCount, 4);
});
