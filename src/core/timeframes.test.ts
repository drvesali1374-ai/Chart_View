import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle } from '../types/market';
import {
  addTimeframeStep,
  aggregateCandles,
  computeQualitySummary,
  detectDataGaps,
  diffInTimeframeBars,
  getBucketBounds,
  getCompatibleTimeframes,
  isTimeframeCompatible,
  normalizeAndValidateCandles,
} from './timeframes';

function make5mCandle(
  openTime: number,
  o: number,
  h: number,
  l: number,
  c: number,
  v: number,
  status: Candle['status'] = 'complete'
): Candle {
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
    takerBuyBaseVolume: v * 0.6,
    takerBuyQuoteVolume: v * c * 0.6,
    status,
    sourceBarsCount: 1,
    expectedBarsCount: 1,
    coverageRatio: 1,
  };
}

function make1DCandle(openTime: number, price = 100, status: Candle['status'] = 'complete'): Candle {
  return {
    openTime,
    closeTime: openTime + 86_400_000 - 1,
    open: price,
    high: price + 5,
    low: price - 5,
    close: price + 1,
    volume: 100,
    quoteVolume: 100 * (price + 1),
    tradesCount: 25,
    status,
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

test('calendar bucket boundaries & 1M math handle 28/29/30/31-day months and leap years accurately', () => {
  // 2024 leap Feb (29 days) vs 2025 non-leap Feb (28 days)
  const leapFeb = Date.UTC(2024, 1, 15, 10, 0, 0);
  const leapBounds = getBucketBounds(leapFeb, '1M');
  assert.equal(leapBounds.bucketStart, Date.UTC(2024, 1, 1, 0, 0, 0));
  assert.equal(leapBounds.bucketEnd, Date.UTC(2024, 2, 1, 0, 0, 0));

  const jan1 = Date.UTC(2024, 0, 1, 0, 0, 0);
  const feb1 = addTimeframeStep(jan1, '1M', 1);
  const mar1 = addTimeframeStep(jan1, '1M', 2);
  const apr1 = addTimeframeStep(jan1, '1M', 3);

  assert.equal(feb1, Date.UTC(2024, 1, 1, 0, 0, 0));
  assert.equal(mar1, Date.UTC(2024, 2, 1, 0, 0, 0));
  assert.equal(apr1, Date.UTC(2024, 3, 1, 0, 0, 0));

  assert.equal(diffInTimeframeBars(jan1, mar1, '1M'), 2);
  assert.equal(diffInTimeframeBars(feb1, mar1, '1M'), 1);
  assert.equal(diffInTimeframeBars(jan1, apr1, '1M'), 3);
  assert.equal(diffInTimeframeBars(mar1, feb1, '1M'), -1);

  // Non-leap 2025 Feb -> Mar
  const feb2025 = Date.UTC(2025, 1, 1, 0, 0, 0);
  const mar2025 = Date.UTC(2025, 2, 1, 0, 0, 0);
  assert.equal(addTimeframeStep(feb2025, '1M', 1), mar2025);
  assert.equal(diffInTimeframeBars(feb2025, mar2025, '1M'), 1);
});

test('aggregateCandles distinguishes complete, forming, and incomplete closed buckets properly', () => {
  const baseStart = Date.UTC(2026, 0, 10, 10, 0, 0); // 10:00 UTC
  // 1) Full 1h bucket at 10:00 (12 complete bars)
  const fullHour: Candle[] = [];
  for (let i = 0; i < 12; i++) {
    fullHour.push(make5mCandle(baseStart + i * 5 * 60_000, 100 + i, 120 + i, 90 - i, 105 + i, 10));
  }

  // 2) Full 12 bars at 11:00 EXCEPT one source bar is 'incomplete' (closed historical bucket -> MUST be 'incomplete', NOT 'forming')
  const hour11Start = Date.UTC(2026, 0, 10, 11, 0, 0);
  const incompleteSourceHour: Candle[] = [];
  for (let i = 0; i < 12; i++) {
    incompleteSourceHour.push(
      make5mCandle(
        hour11Start + i * 5 * 60_000,
        150,
        160,
        140,
        155,
        5,
        i === 5 ? 'incomplete' : 'complete'
      )
    );
  }

  // 3) Closed partial 1h bucket at 13:00 (only 3 bars, 12:00 skipped intentionally)
  const partialHourStart = Date.UTC(2026, 0, 10, 13, 0, 0);
  const partialHour: Candle[] = [
    make5mCandle(partialHourStart, 200, 210, 195, 205, 5),
    make5mCandle(partialHourStart + 5 * 60_000, 205, 225, 200, 220, 7),
    make5mCandle(partialHourStart + 10 * 60_000, 220, 222, 190, 198, 8),
  ];

  // 4) Currently open 1h bucket at 15:00 when nowMs = 15:12 UTC -> MUST be 'forming'
  const formingHourStart = Date.UTC(2026, 0, 10, 15, 0, 0);
  const formingHour: Candle[] = [
    make5mCandle(formingHourStart, 300, 310, 295, 305, 3),
    make5mCandle(formingHourStart + 5 * 60_000, 305, 315, 302, 312, 4, 'forming'),
  ];

  const nowMs = Date.UTC(2026, 0, 10, 15, 12, 0);
  const agg = aggregateCandles(
    [...fullHour, ...incompleteSourceHour, ...partialHour, ...formingHour],
    '5m',
    '1h',
    nowMs
  );

  // Must NOT fabricate a fake 12:00 or 14:00 candle
  assert.equal(agg.length, 4);

  assert.equal(agg[0].status, 'complete');
  assert.equal(agg[0].open, 100);
  assert.equal(agg[0].high, 131);
  assert.equal(agg[0].low, 79);
  assert.equal(agg[0].close, 116);
  assert.equal(agg[0].volume, 120);
  assert.equal(agg[0].takerBuyBaseVolume, 72);

  // Historical closed bucket containing an incomplete source bar MUST be 'incomplete'
  assert.equal(agg[1].openTime, hour11Start);
  assert.equal(agg[1].status, 'incomplete');
  assert.equal(agg[1].sourceBarsCount, 12);

  // Historical closed partial bucket
  assert.equal(agg[2].openTime, partialHourStart);
  assert.equal(agg[2].status, 'incomplete');
  assert.equal(agg[2].sourceBarsCount, 3);
  assert.equal(agg[2].expectedBarsCount, 12);

  // Open live bucket
  assert.equal(agg[3].openTime, formingHourStart);
  assert.equal(agg[3].status, 'forming');
  assert.equal(agg[3].sourceBarsCount, 2);
});

test('1D -> 1M calendar aggregation computes exact expectedBarsCount (29 in leap Feb, 31 in Mar)', () => {
  const days: Candle[] = [];
  // All 29 days of Feb 2024 (leap year)
  for (let d = 1; d <= 29; d++) {
    days.push(make1DCandle(Date.UTC(2024, 1, d, 0, 0, 0), 100 + d));
  }
  // Only 20 days of Mar 2024 (out of 31)
  for (let d = 1; d <= 20; d++) {
    days.push(make1DCandle(Date.UTC(2024, 2, d, 0, 0, 0), 200 + d));
  }

  const nowMs = Date.UTC(2024, 5, 1, 0, 0, 0);
  const monthly = aggregateCandles(days, '1D', '1M', nowMs);

  assert.equal(monthly.length, 2);
  assert.equal(monthly[0].expectedBarsCount, 29);
  assert.equal(monthly[0].sourceBarsCount, 29);
  assert.equal(monthly[0].status, 'complete');

  assert.equal(monthly[1].expectedBarsCount, 31);
  assert.equal(monthly[1].sourceBarsCount, 20);
  assert.equal(monthly[1].status, 'incomplete');
});

test('normalizeAndValidateCandles sorts descending inputs, deduplicates boundaries, and drops corrupted OHLC', () => {
  const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const t1 = t0 + 5 * 60_000;
  const t2 = t0 + 10 * 60_000;

  const raw: Candle[] = [
    make5mCandle(t2, 10, 12, 9, 11, 5),
    make5mCandle(t0, 10, 12, 9, 11, 5),
    make5mCandle(t1, 10, 12, 9, 11, 5),
    make5mCandle(t1, 10, 13, 9, 12, 8),
    make5mCandle(t2 + 5 * 60_000, 10, 8, 9, 10, 5),
  ];

  const res = normalizeAndValidateCandles(raw, '5m');
  assert.equal(res.invalidDropped, 1);
  assert.equal(res.duplicatesRemoved, 1);
  assert.equal(res.candles.length, 3);
  assert.equal(res.candles[0].openTime, t0);
  assert.equal(res.candles[1].close, 12);
  assert.equal(res.candles[2].openTime, t2);
});

test('detectDataGaps detects regular and 1M calendar gaps accurately', () => {
  const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const tfMs = 5 * 60_000;
  const candles = [
    make5mCandle(t0, 10, 11, 9, 10.5, 1),
    make5mCandle(t0 + 2 * tfMs, 10.5, 11, 10, 10.8, 1),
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

  // Calendar 1M gap: Jan 1 -> Feb 1 -> May 1 (missing Mar & Apr = 2 months)
  const monthlyCandles: Candle[] = [
    { ...make1DCandle(Date.UTC(2024, 0, 1)), closeTime: Date.UTC(2024, 1, 1) - 1 },
    { ...make1DCandle(Date.UTC(2024, 1, 1)), closeTime: Date.UTC(2024, 2, 1) - 1 },
    { ...make1DCandle(Date.UTC(2024, 4, 1)), closeTime: Date.UTC(2024, 5, 1) - 1 },
  ];
  const mGaps = detectDataGaps(monthlyCandles, '1M');
  assert.equal(mGaps.length, 1);
  assert.equal(mGaps[0].missingBars, 2);
});

test('aggregateCandles emits explicit null when ANY sub-bar misses a supplementary field and preserves real zeros', () => {
  const start = Date.UTC(2026, 2, 1, 0, 0, 0);
  // Bucket 1: 4x 15m bars -> 1h where 1 bar is missing takerBuyQuoteVolume -> MUST emit null (never partial sum!)
  const mixedBars: Candle[] = [0, 1, 2, 3].map((i) => ({
    openTime: start + i * 15 * 60_000,
    closeTime: start + (i + 1) * 15 * 60_000 - 1,
    open: 100,
    high: 102,
    low: 99,
    close: 101,
    volume: 10,
    quoteVolume: 1000,
    tradesCount: 5,
    takerBuyBaseVolume: 6,
    takerBuyQuoteVolume: i === 2 ? null : 600,
    status: 'complete',
    sourceBarsCount: 1,
    expectedBarsCount: 1,
    coverageRatio: 1,
  }));

  // Bucket 2: 4x 15m bars -> 1h where all bars have REAL 0 takerBuyQuoteVolume -> MUST emit 0 (not null!)
  const hour2 = start + 3_600_000;
  const zeroBars: Candle[] = [0, 1, 2, 3].map((i) => ({
    openTime: hour2 + i * 15 * 60_000,
    closeTime: hour2 + (i + 1) * 15 * 60_000 - 1,
    open: 101,
    high: 103,
    low: 100,
    close: 102,
    volume: 10,
    quoteVolume: 1000,
    tradesCount: 0,
    takerBuyBaseVolume: 0,
    takerBuyQuoteVolume: 0,
    status: 'complete',
    sourceBarsCount: 1,
    expectedBarsCount: 1,
    coverageRatio: 1,
  }));

  const agg = aggregateCandles([...mixedBars, ...zeroBars], '15m', '1h', hour2 + 7_200_000);
  assert.equal(agg.length, 2);

  // Mixed bucket
  assert.equal(agg[0].quoteVolume, 4000);
  assert.equal(agg[0].tradesCount, 20);
  assert.equal(agg[0].takerBuyBaseVolume, 24);
  assert.equal(agg[0].takerBuyQuoteVolume, null, 'Partial supplementary field MUST emit explicit null');

  // All-zero bucket
  assert.equal(agg[1].quoteVolume, 4000);
  assert.equal(agg[1].tradesCount, 0);
  assert.equal(agg[1].takerBuyBaseVolume, 0);
  assert.equal(agg[1].takerBuyQuoteVolume, 0, 'Real zero MUST remain 0');

  const qNative = computeQualitySummary(zeroBars, '15m', [], 0, 0, 'binance');
  assert.equal(qNative.dataTier, 'orderflow_native');
  assert.equal(qNative.supplementaryFields?.takerBuyQuoteVolume.status, 'native');
  assert.equal(qNative.supplementaryFields?.takerBuyQuoteVolume.zeroCount, 4);
  assert.equal(qNative.supplementaryFields?.takerBuyQuoteVolume.nullCount, 0);

  const qPartial = computeQualitySummary(mixedBars, '15m', [], 0, 0, 'binance');
  assert.equal(qPartial.dataTier, 'ohlcv_only');
  assert.equal(qPartial.supplementaryFields?.takerBuyQuoteVolume.status, 'partial');
  assert.equal(qPartial.supplementaryFields?.takerBuyQuoteVolume.nullCount, 1);

  const qSim = computeQualitySummary(zeroBars, '15m', [], 0, 0, 'simulator');
  assert.equal(qSim.dataTier, 'synthetic_test');
});

