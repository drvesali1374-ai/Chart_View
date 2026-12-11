import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle } from '../types/market';
import {
  aggregateCandles,
  computeQualitySummary,
  detectDataGaps,
  getBucketBounds,
  getCompatibleTimeframes,
  isTimeframeCompatible,
  normalizeAndValidateCandles,
} from './timeframes';

function make5mCandle(openTime: number, o: number, h: number, l: number, c: number, v: number): Candle {
  return {
    openTime,
    closeTime: openTime + 5 * 60_000 - 1,
    open: o,
    high: h,
    low: l,
    close: c,
    volume: v,
    quoteVolume: v * c,
    tradesCount: 10,
    status: 'complete',
    sourceBarsCount: 1,
    expectedBarsCount: 1,
    coverageRatio: 1,
  };
}

test('timeframe compatibility enforces divisibility and rejects smaller/incompatible targets', () => {
  assert.equal(isTimeframeCompatible('5m', '1m'), false);
  assert.equal(isTimeframeCompatible('5m', '3m'), false);
  assert.equal(isTimeframeCompatible('5m', '15m'), true);
  assert.equal(isTimeframeCompatible('5m', '1h'), true);
  assert.equal(isTimeframeCompatible('5m', '1D'), true);
  assert.equal(isTimeframeCompatible('15m', '5m'), false);
  assert.equal(isTimeframeCompatible('45m', '1h'), false);
  assert.equal(isTimeframeCompatible('1h', '4h'), true);

  const compatFrom15m = getCompatibleTimeframes('15m');
  assert.ok(!compatFrom15m.includes('5m'));
  assert.ok(compatFrom15m.includes('15m'));
  assert.ok(compatFrom15m.includes('1h'));
  assert.ok(compatFrom15m.includes('1D'));
});

test('calendar bucket boundaries align to UTC hours, days, Monday weeks, and 1st of month', () => {
  // 2026-03-18 (Wednesday) 14:23 UTC
  const wed = Date.UTC(2026, 2, 18, 14, 23, 0);
  const h1 = getBucketBounds(wed, '1h');
  assert.equal(h1.bucketStart, Date.UTC(2026, 2, 18, 14, 0, 0));
  assert.equal(h1.bucketEnd, Date.UTC(2026, 2, 18, 15, 0, 0));

  const d1 = getBucketBounds(wed, '1D');
  assert.equal(d1.bucketStart, Date.UTC(2026, 2, 18, 0, 0, 0));

  const w1 = getBucketBounds(wed, '1W');
  // Monday of that week is 2026-03-16
  assert.equal(w1.bucketStart, Date.UTC(2026, 2, 16, 0, 0, 0));

  const m1 = getBucketBounds(wed, '1M');
  assert.equal(m1.bucketStart, Date.UTC(2026, 2, 1, 0, 0, 0));
  assert.equal(m1.bucketEnd, Date.UTC(2026, 3, 1, 0, 0, 0));
});

test('aggregateCandles produces exact OHLCV, respects bucket boundaries, and marks incomplete vs complete', () => {
  const baseStart = Date.UTC(2026, 0, 10, 10, 0, 0); // 10:00 UTC
  // Full 1h bucket: 12 candles from 10:00 to 10:55
  const fullHour: Candle[] = [];
  for (let i = 0; i < 12; i++) {
    fullHour.push(
      make5mCandle(
        baseStart + i * 5 * 60_000,
        100 + i,
        120 + i,
        90 - i,
        105 + i,
        10
      )
    );
  }
  // Partial next 1h bucket: only 3 candles at 12:00..12:10 (note 11:00 hour is skipped intentionally!)
  const partialHourStart = Date.UTC(2026, 0, 10, 12, 0, 0);
  const partialHour: Candle[] = [
    make5mCandle(partialHourStart, 200, 210, 195, 205, 5),
    make5mCandle(partialHourStart + 5 * 60_000, 205, 225, 200, 220, 7),
    make5mCandle(partialHourStart + 10 * 60_000, 220, 222, 190, 198, 8),
  ];

  const nowMs = Date.UTC(2026, 0, 10, 15, 0, 0);
  const agg = aggregateCandles([...fullHour, ...partialHour], '5m', '1h', nowMs);

  // Must NOT fabricate a fake 11:00 candle!
  assert.equal(agg.length, 2);

  assert.equal(agg[0].openTime, baseStart);
  assert.equal(agg[0].open, 100);
  assert.equal(agg[0].high, 131);
  assert.equal(agg[0].low, 79);
  assert.equal(agg[0].close, 116);
  assert.equal(agg[0].volume, 120);
  assert.equal(agg[0].tradesCount, 120);
  assert.equal(agg[0].status, 'complete');
  assert.equal(agg[0].sourceBarsCount, 12);

  assert.equal(agg[1].openTime, partialHourStart);
  assert.equal(agg[1].open, 200);
  assert.equal(agg[1].high, 225);
  assert.equal(agg[1].low, 190);
  assert.equal(agg[1].close, 198);
  assert.equal(agg[1].volume, 20);
  assert.equal(agg[1].status, 'incomplete');
  assert.equal(agg[1].sourceBarsCount, 3);
  assert.equal(agg[1].expectedBarsCount, 12);
});

test('normalizeAndValidateCandles sorts descending inputs, deduplicates boundaries, and drops corrupted OHLC', () => {
  const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const t1 = t0 + 5 * 60_000;
  const t2 = t0 + 10 * 60_000;

  const raw: Candle[] = [
    make5mCandle(t2, 10, 12, 9, 11, 5),
    make5mCandle(t0, 10, 12, 9, 11, 5),
    // Duplicate t1
    make5mCandle(t1, 10, 12, 9, 11, 5),
    make5mCandle(t1, 10, 13, 9, 12, 8),
    // Invalid high < low
    make5mCandle(t2 + 5 * 60_000, 10, 8, 9, 10, 5),
  ];

  const res = normalizeAndValidateCandles(raw, '5m');
  assert.equal(res.invalidDropped, 1);
  assert.equal(res.duplicatesRemoved, 1);
  assert.equal(res.candles.length, 3);
  assert.equal(res.candles[0].openTime, t0);
  assert.equal(res.candles[1].openTime, t1);
  assert.equal(res.candles[1].close, 12);
  assert.equal(res.candles[2].openTime, t2);
});

test('detectDataGaps distinguishes short gaps from multi-bar API gaps', () => {
  const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const tfMs = 5 * 60_000;
  const candles = [
    make5mCandle(t0, 10, 11, 9, 10.5, 1),
    // 1 missing bar (t0 + 1*tfMs)
    make5mCandle(t0 + 2 * tfMs, 10.5, 11, 10, 10.8, 1),
    // 6 missing bars (t0 + 3..8*tfMs)
    make5mCandle(t0 + 9 * tfMs, 11, 12, 10.5, 11.5, 1),
  ];

  const gaps = detectDataGaps(candles, '5m');
  assert.equal(gaps.length, 2);
  assert.equal(gaps[0].missingBars, 1);
  assert.equal(gaps[0].classification, 'market_closed_or_illiquid');
  assert.equal(gaps[1].missingBars, 6);
  assert.equal(gaps[1].classification, 'api_gap');

  const summary = computeQualitySummary(candles, '5m', gaps);
  assert.equal(summary.totalMissingBars, 7);
  assert.equal(summary.totalCandles, 3);
});

test('multi-batch pagination across (maxBatchSize - 1) * tfMs produces zero boundary gaps and zero duplicates', async () => {
  const { simulatorAdapter } = await import('../../server/exchanges');
  const tf = '5m';
  const tfMs = 5 * 60_000;
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  const end = start + 1100 * tfMs;

  const collected: Candle[] = [];
  let cursor = start;
  while (cursor <= end) {
    const batchEnd = Math.min(end, cursor + (simulatorAdapter.maxBatchSize - 1) * tfMs);
    const res = await simulatorAdapter.fetchBatch({
      symbol: 'BTCUSDT',
      timeframe: tf,
      startTime: cursor,
      endTime: batchEnd,
    });
    collected.push(...res.candles);
    cursor = batchEnd + tfMs;
  }

  const normalized = normalizeAndValidateCandles(collected, tf);
  const gaps = detectDataGaps(normalized.candles, tf, start, end);
  assert.equal(normalized.candles.length, 1101);
  assert.equal(normalized.duplicatesRemoved, 0);
  assert.equal(gaps.length, 0);
});
