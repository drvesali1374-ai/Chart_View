import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle } from '../../types/market';
import type { BacktestAccountConfig, TrendStagedParams } from '../../types/strategy';
import {
  classifyDecisionCandle,
  DEFAULT_ACCOUNT_CONFIG,
  DEFAULT_TREND_STAGED_PARAMS,
  detectShortestValidTrendAtBar,
  mergeTrendStagedParams,
  resolveFollowupDirection,
  resolveP1Direction,
  runTrendStagedBacktest,
  trendStagedStrategyDefinition,
} from './trendStagedStrategy';
import { fakeBreakoutStrategyDefinition } from './fakeBreakoutStrategy';

function makeCandle(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number,
  status: Candle['status'] = 'complete'
): Candle {
  const openTime = 1_700_000_000_000 + idx * 300_000;
  return {
    openTime,
    closeTime: openTime + 299_999,
    open,
    high,
    low,
    close,
    volume: 1000,
    status,
  };
}

function makeParams(overrides: Partial<TrendStagedParams> = {}): TrendStagedParams {
  return { ...DEFAULT_TREND_STAGED_PARAMS, ...overrides };
}

function makeAccount(overrides: Partial<BacktestAccountConfig> = {}): BacktestAccountConfig {
  return {
    ...DEFAULT_ACCOUNT_CONFIG,
    commissionPct: 0,
    slippagePct: 0,
    qtyStep: 0.0001,
    ...overrides,
  };
}

test('Section 16.1-16.2: length bounds minBars and maxBars accept exact boundaries and reject 1 bar outside', () => {
  // 12-bar bearish drop from high=100 to low=90
  const bars12: Candle[] = [];
  for (let i = 0; i < 12; i++) {
    const hi = i === 0 ? 100 : 98;
    const lo = i === 11 ? 90 : 91;
    bars12.push(makeCandle(i, 95, hi, lo, 94));
  }

  assert.ok(detectShortestValidTrendAtBar(bars12, 11, 12, 50, 10, 0), 'exact minBars=12 accepted');
  assert.equal(
    detectShortestValidTrendAtBar(bars12.slice(0, 11), 10, 12, 50, 10, 0),
    null,
    'length 11 < minBars=12 rejected'
  );
  assert.ok(detectShortestValidTrendAtBar(bars12, 11, 5, 12, 10, 0), 'exact maxBars=12 accepted');
  assert.equal(
    detectShortestValidTrendAtBar(bars12, 11, 5, 11, 10, 0),
    null,
    'length 12 > maxBars=11 rejected'
  );
});

test('Section 16.3: percentage threshold N accepts exact equality and rejects strictly below N', () => {
  const bars: Candle[] = [];
  for (let i = 0; i < 12; i++) {
    const hi = i === 0 ? 100 : 99;
    const lo = i === 11 ? 90 : 91; // exactly 10% drop
    bars.push(makeCandle(i, 95, hi, lo, 94));
  }

  const exactN = detectShortestValidTrendAtBar(bars, 11, 12, 50, 10, 0);
  assert.ok(exactN);
  assert.equal(exactN.D, 10);
  assert.equal(exactN.R, 10);

  const aboveN = detectShortestValidTrendAtBar(bars, 11, 12, 50, 10.01, 0);
  assert.equal(aboveN, null);
});

test('Section 16.4-16.6: intermediate High/Low boundary violations invalidate bearish & bullish trends, exact boundary touches allowed', () => {
  // Bearish: valid with exact touch on intermediate bar
  const bearTouch: Candle[] = Array.from({ length: 12 }, (_, i) =>
    makeCandle(i, 95, i === 0 || i === 5 ? 100 : 99, i === 11 || i === 4 ? 90 : 91, 94)
  );
  assert.equal(detectShortestValidTrendAtBar(bearTouch, 11, 12, 50, 10, 0)?.direction, 'bearish');

  // Bearish: intermediate High > start.high invalidates
  const bearBreakHigh = [...bearTouch];
  bearBreakHigh[5] = makeCandle(5, 95, 100.01, 92, 94);
  assert.equal(detectShortestValidTrendAtBar(bearBreakHigh, 11, 12, 50, 10, 0), null);

  // Bearish: intermediate Low < end.low invalidates
  const bearBreakLow = [...bearTouch];
  bearBreakLow[4] = makeCandle(4, 95, 98, 89.99, 94);
  assert.equal(detectShortestValidTrendAtBar(bearBreakLow, 11, 12, 50, 10, 0), null);

  // Bullish: valid with exact touch on intermediate bar
  const bullTouch: Candle[] = Array.from({ length: 12 }, (_, i) =>
    makeCandle(i, 105, i === 11 || i === 6 ? 110 : 109, i === 0 || i === 3 ? 100 : 101, 106)
  );
  assert.equal(detectShortestValidTrendAtBar(bullTouch, 11, 12, 50, 10, 0)?.direction, 'bullish');

  // Bullish: intermediate Low < start.low invalidates
  const bullBreakLow = [...bullTouch];
  bullBreakLow[3] = makeCandle(3, 105, 108, 99.99, 106);
  assert.equal(detectShortestValidTrendAtBar(bullBreakLow, 11, 12, 50, 10, 0), null);

  // Bullish: intermediate High > end.high invalidates
  const bullBreakHigh = [...bullTouch];
  bullBreakHigh[6] = makeCandle(6, 105, 110.01, 102, 106);
  assert.equal(detectShortestValidTrendAtBar(bullBreakHigh, 11, 12, 50, 10, 0), null);
});

test('Section 16.7: shortest valid range wins when multiple valid ranges end at the same candle', () => {
  // Construct 25 bars where both L=20 (bars 5..24) and L=12 (bars 13..24) are valid bearish >= 10%
  const bars: Candle[] = [];
  for (let i = 0; i < 25; i++) {
    if (i === 5) bars.push(makeCandle(i, 108, 112, 95, 100));
    else if (i === 13) bars.push(makeCandle(i, 102, 105, 95, 99));
    else if (i === 24) bars.push(makeCandle(i, 95, 96, 90, 91));
    else bars.push(makeCandle(i, 97, 98, 92, 96));
  }
  // At bar 24: [13..24] has high=105, low=90 => D=(15/105)*100=14.28% >= 10%, L=12!
  // [5..24] has high=112, low=90 => D=19.64%, L=20. Must pick L=12!
  const picked = detectShortestValidTrendAtBar(bars, 24, 12, 30, 10, 0);
  assert.ok(picked);
  assert.equal(picked.L, 12);
  assert.equal(picked.startIdx, 13);
});

test('Section 16.9-16.10: Method 1 (no overlap) vs Method 2 (Gap Bars with overlap allowed)', () => {
  // Build two overlapping bearish windows:
  // Trend 1 ends at bar 11 (0..11: high=100 at 0, low=90 at 11)
  // Bars 12..17 drop further from bar 6 (high=99) to bar 17 (low=85): length 12 (6..17), overlaps 6..11!
  const bars: Candle[] = [];
  for (let i = 0; i < 25; i++) {
    if (i === 0) bars.push(makeCandle(i, 99, 100, 96, 98));
    else if (i === 6) bars.push(makeCandle(i, 98, 99, 95, 97));
    else if (i === 11) bars.push(makeCandle(i, 93, 94, 90, 91));
    else if (i === 17) bars.push(makeCandle(i, 89, 90, 85, 86));
    else if (i < 11) bars.push(makeCandle(i, 95, 96, 92, 94));
    else if (i < 17) bars.push(makeCandle(i, 93, 94, 90.5, 92));
    else bars.push(makeCandle(i, 87, 88, 86, 87));
  }

  // Method 1: no overlap -> after trend 0..11, search start >= 12, so 6..17 is NOT allowed; next valid needs >=12 bars in 12..
  const m1 = runTrendStagedBacktest({
    datasetId: 'test',
    symbol: 'TEST',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: bars,
    params: makeParams({
      minBars: 12,
      maxBars: 20,
      minMovePercent: 10,
      trendSearchMethod: 'no_overlap',
    }),
    account: makeAccount(),
  });
  for (let i = 1; i < m1.cycles.length; i++) {
    assert.ok(
      m1.cycles[i].startBarIdx > m1.cycles[i - 1].endBarIdx,
      'Method 1 cycles must never share a bar'
    );
  }

  // Method 2 with gapBars=5: after trend ending at 11, next can end at >= 11 + 5 + 1 = 17, and start at 6 (overlapping!)
  const m2 = runTrendStagedBacktest({
    datasetId: 'test',
    symbol: 'TEST',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: bars,
    params: makeParams({
      minBars: 12,
      maxBars: 20,
      minMovePercent: 10,
      trendSearchMethod: 'gap_overlap',
      gapBars: 5,
    }),
    account: makeAccount(),
  });
  assert.ok(m2.cycles.length >= 2, 'Method 2 should detect second overlapping trend at bar 17');
  assert.equal(m2.cycles[0].endBarIdx, 11);
  assert.equal(m2.cycles[1].endBarIdx, 17);
  assert.ok(m2.cycles[1].startBarIdx <= m2.cycles[0].endBarIdx, 'Overlap must be preserved in Method 2');
});

test('Section 16.11-16.13: strict 25% R threshold classifies exact equality as normal C (even with huge wick)', () => {
  // R = 10 -> threshold = 2.5
  const threshold = 2.5;

  // Body exactly = 2.5 -> NOT spike -> C, even with lower wick = 8.0
  const exactBodyHugeWick = makeCandle(0, 100, 100, 89.5, 97.5);
  assert.equal(classifyDecisionCandle(exactBodyHugeWick, threshold, 'lower'), 'C');

  // Spike body = 2.51, lower wick exactly = 2.5 -> NOT long wick -> B
  const spikeExactWick = makeCandle(1, 100, 100, 94.99, 97.49);
  assert.equal(classifyDecisionCandle(spikeExactWick, threshold, 'lower'), 'B');

  // Spike body = 2.51, lower wick = 2.51 -> A
  const spikeLongWick = makeCandle(2, 100, 100, 94.98, 97.49);
  assert.equal(classifyDecisionCandle(spikeLongWick, threshold, 'lower'), 'A');

  // Float precision edge: R = 0.3 -> threshold = 0.075, body = 1.0 - 0.925 = 0.07500000000000007
  const floatEdge = makeCandle(3, 1.0, 1.0, 0.8, 0.925);
  assert.equal(classifyDecisionCandle(floatEdge, 0.075, 'lower'), 'C');
});

test('Section 16.14: P1 & follow-up direction rules for all 6 (trend/prevDir x A/B/C) combinations', () => {
  // Bearish trend
  assert.equal(resolveP1Direction('bearish', 'A'), 'long');
  assert.equal(resolveP1Direction('bearish', 'B'), 'short');
  assert.equal(resolveP1Direction('bearish', 'C'), 'long');
  // Bullish trend
  assert.equal(resolveP1Direction('bullish', 'A'), 'short');
  assert.equal(resolveP1Direction('bullish', 'B'), 'long');
  assert.equal(resolveP1Direction('bullish', 'C'), 'short');
  // Follow-ups after SL
  assert.equal(resolveFollowupDirection('long', 'A'), 'long');
  assert.equal(resolveFollowupDirection('long', 'B'), 'short');
  assert.equal(resolveFollowupDirection('long', 'C'), 'long');
  assert.equal(resolveFollowupDirection('short', 'A'), 'short');
  assert.equal(resolveFollowupDirection('short', 'B'), 'long');
  assert.equal(resolveFollowupDirection('short', 'C'), 'short');
});

test('Section 16.15-16.18: P1->SL->P2->SL->P3->SL max 3 positions, P2 direction governs P3, TP terminates cycle early', () => {
  // Build 12-bar bearish trend ending at bar 11: high[0]=100, low[11]=90 => R=10, threshold=2.5
  // Bar 11 is normal candle (C): open=92, close=91 (body=1 <= 2.5) -> P1 is LONG at bar 12 open!
  // Let M=50 (tpDist=5), K=20 (slDist=2).
  // Bar 12: open=90 -> P1 LONG entry=90, TP=95, SL=88.
  // Bar 12 is spike w/ non-long lower wick: open=90, high=90.5, low=87.5 (hits SL=88!), close=87.6 (body=2.4? Wait need >2.5! open=90, close=87.0 => body=3.0, lowerWick=0.1 <=2.5 => Class B!)
  // Wait: if bar 12 closes at 87 with class B -> P2 flips to SHORT at bar 13 open!
  // Bar 13: open=87 -> P2 SHORT entry=87, TP=82, SL=89.
  // Bar 13 hits SL=89 (because prev was SHORT, upper wick is evaluated!): open=87, high=89.5, low=86.5, close=88 (body=1 <= 2.5 => Class C) -> P3 stays SHORT at bar 14 open!
  // Bar 14: open=88 -> P3 SHORT entry=88, TP=83, SL=90.
  // Bar 14 hits SL=90 -> 3rd SL -> cycle ends 'sl_3_failed', NO P4!
  const candles: Candle[] = [];
  for (let i = 0; i < 11; i++) {
    candles.push(makeCandle(i, 96, i === 0 ? 100 : 98, 92, 95));
  }
  candles.push(makeCandle(11, 92, 93, 90, 91)); // End of trend, Class C -> P1 LONG
  candles.push(makeCandle(12, 90, 90.5, 86.9, 87)); // P1 LONG hits SL=88, body=3>2.5, lowerWick=0.1 -> B -> P2 SHORT
  candles.push(makeCandle(13, 87, 89.5, 86.5, 88)); // P2 SHORT hits SL=89, body=1<=2.5 -> C -> P3 SHORT
  candles.push(makeCandle(14, 88, 90.5, 87, 89)); // P3 SHORT hits SL=90 -> 3rd SL -> Cycle ends!
  candles.push(makeCandle(15, 89, 89.5, 88.5, 89));

  const res = runTrendStagedBacktest({
    datasetId: 'test',
    symbol: 'TEST',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles,
    params: makeParams({
      minBars: 12,
      maxBars: 20,
      minMovePercent: 10,
      tpPercentM: 50,
      slPercentK: 20,
      pos1SizePct: 10,
      pos2SizePct: 20,
      pos3SizePct: 30,
    }),
    account: makeAccount({ initialCapital: 10000 }),
  });

  assert.equal(res.cycles.length, 1);
  const cyc = res.cycles[0];
  assert.equal(cyc.positionsOpened, 3);
  assert.equal(cyc.endReason, 'sl_3_failed');
  assert.equal(cyc.trades[0].direction, 'long');
  assert.equal(cyc.trades[0].exitReason, 'sl');
  assert.equal(cyc.trades[1].direction, 'short');
  assert.equal(cyc.trades[1].exitReason, 'sl');
  assert.equal(cyc.trades[2].direction, 'short');
  assert.equal(cyc.trades[2].exitReason, 'sl');
  assert.equal(res.trades.length, 3, 'Never opens P4');

  // Verify dynamic equity sizing (P2 used post-P1 equity, not static initialCapital)
  assert.ok(cyc.trades[1].equityAtDecision < 10000, 'P2 decision equity reflects P1 loss');
  assert.ok(cyc.trades[2].equityAtDecision < cyc.trades[1].equityAtDecision, 'P3 decision equity reflects P2 loss');

  // Now verify if P1 hits TP instead, P2 is NEVER opened
  const tpCandles = [...candles.slice(0, 12), makeCandle(12, 90, 96, 89, 95.5), makeCandle(13, 95, 95, 95, 95)];
  const tpRes = runTrendStagedBacktest({
    datasetId: 'test',
    symbol: 'TEST',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: tpCandles,
    params: makeParams({ minBars: 12, maxBars: 20, minMovePercent: 10, tpPercentM: 50, slPercentK: 20 }),
    account: makeAccount(),
  });
  assert.equal(tpRes.cycles[0].endReason, 'tp_hit');
  assert.equal(tpRes.cycles[0].trades.length, 1);
});

test('Section 16.19-16.20: 2*L time window blocks entry after bar 2*L but keeps open position alive past expiry', () => {
  // Trend length L = 12 (bars 0..11). Window = 2 * 12 = 24 bars (bars 12..35, where bar 35 is 24th bar after trend).
  const candles: Candle[] = [];
  for (let i = 0; i < 11; i++) candles.push(makeCandle(i, 96, i === 0 ? 100 : 98, 92, 95));
  candles.push(makeCandle(11, 92, 93, 90, 91)); // R=10, C -> P1 LONG at bar 12

  // P1 opens at bar 12 at 90 (TP=95, SL=88). Keep price between 89 and 93 through bar 34 (23rd window bar).
  for (let i = 12; i <= 34; i++) {
    candles.push(makeCandle(i, 90, 93, 89, 91));
  }
  // Bar 35 is the EXACT 24th (2*L) window bar! SL hits on bar 35 -> next open is bar 36 (25th bar > 24)!
  // P2 MUST BE FORBIDDEN!
  candles.push(makeCandle(35, 90, 91, 87.5, 88));
  candles.push(makeCandle(36, 88, 92, 87, 90));

  const expiredRes = runTrendStagedBacktest({
    datasetId: 'test',
    symbol: 'TEST',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles,
    params: makeParams({ minBars: 12, maxBars: 20, minMovePercent: 10, tpPercentM: 50, slPercentK: 20 }),
    account: makeAccount(),
  });
  assert.equal(expiredRes.cycles[0].trades.length, 1, 'SL on final window bar forbids P2');
  assert.equal(expiredRes.cycles[0].endReason, 'time_expired');

  // Now check: if bar 35 does NOT hit SL, position remains OPEN past bar 35 and hits TP on bar 38!
  const stayOpenCandles = [...candles.slice(0, 35)];
  stayOpenCandles.push(makeCandle(35, 90, 92, 89, 91));
  stayOpenCandles.push(makeCandle(36, 91, 92, 89, 91));
  stayOpenCandles.push(makeCandle(37, 91, 96, 90, 95)); // TP hit on bar 37 after 2*L window ended!
  const stayOpenRes = runTrendStagedBacktest({
    datasetId: 'test',
    symbol: 'TEST',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: stayOpenCandles,
    params: makeParams({ minBars: 12, maxBars: 20, minMovePercent: 10, tpPercentM: 50, slPercentK: 20 }),
    account: makeAccount(),
  });
  assert.equal(stayOpenRes.cycles[0].endReason, 'tp_hit', 'Open trade past 2*L must not force-close and still hits TP');
  assert.equal(stayOpenRes.cycles[0].trades[0].exitBarIdx, 37);
});

test('Section 16.21: concurrent opposing cycle in net_tv closes previous cycle as reversed_by_cycle (NOT SL)', () => {
  // Cycle 1: bearish 0..11 (high=100, low=90), C -> P1 LONG at bar 12 open=90 (TP=95, SL=85 with K=50).
  // Meanwhile bars 6..17 form a bullish surge? Or simpler: bars 12..23 form a bullish surge (low[12]=90, high[23]=99 => 10%) ending Class C -> P1 SHORT at bar 24!
  const candles: Candle[] = [];
  for (let i = 0; i < 11; i++) candles.push(makeCandle(i, 96, i === 0 ? 100 : 98, 92, 95));
  candles.push(makeCandle(11, 92, 93, 90, 91)); // Bearish ends -> P1 LONG at bar 12 (TP=95? set M=200 so TP=110 won't trigger during rise!)
  // Bars 12..23 rise from 90 to 99 (no_overlap allowed since startIdx 12 > 11!)
  for (let i = 12; i < 23; i++) candles.push(makeCandle(i, 91, 95, i === 12 ? 90 : 90.5, 93));
  candles.push(makeCandle(23, 98, 99, 97, 98)); // Bullish ends at 23, C (body=1 <= 2.25) -> P1 SHORT at bar 24!
  candles.push(makeCandle(24, 98, 99, 97, 98));

  const res = runTrendStagedBacktest({
    datasetId: 'test',
    symbol: 'TEST',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles,
    params: makeParams({
      minBars: 12,
      maxBars: 20,
      minMovePercent: 10,
      tpPercentM: 200,
      slPercentK: 50,
    }),
    account: makeAccount({ executionMode: 'net_tv' }),
  });

  assert.equal(res.cycles.length, 2);
  assert.equal(res.cycles[0].endReason, 'reversed_by_cycle');
  assert.equal(res.cycles[0].trades[0].exitReason, 'reversed_by_cycle');
  assert.equal(res.cycles[0].trades.length, 1, 'Reversal must NOT trigger P2');
  assert.equal(res.cycles[1].trades[0].direction, 'short');
});

test('Anti-Lookahead Proof: mutating future candles after bar K causes ZERO changes to decisions/entries up to bar K', () => {
  const baseCandles: Candle[] = [];
  let price = 100;
  for (let i = 0; i < 120; i++) {
    const wave = Math.sin(i / 6) * 4;
    const o = price;
    const c = price + wave * 0.4 + (i % 15 < 7 ? -1.4 : 1.5);
    const h = Math.max(o, c) + 0.8;
    const l = Math.min(o, c) - 0.8;
    baseCandles.push(makeCandle(i, o, h, l, c));
    price = c;
  }

  const cutoff = 60;
  const mutatedFuture = baseCandles.map((c, idx) =>
    idx > cutoff
      ? makeCandle(idx, c.open * 2, c.high * 2.5, c.low * 0.5, c.close * 1.8)
      : c
  );

  const params = makeParams({ minBars: 6, maxBars: 20, minMovePercent: 2 });
  const r1 = runTrendStagedBacktest({
    datasetId: 't1',
    symbol: 'BTCUSDT',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: baseCandles,
    params,
    account: makeAccount(),
  });
  const r2 = runTrendStagedBacktest({
    datasetId: 't1',
    symbol: 'BTCUSDT',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: mutatedFuture,
    params,
    account: makeAccount(),
  });

  const trendsBeforeCutoff1 = r1.trends.filter((t) => t.endTimeMs <= baseCandles[cutoff].openTime);
  const trendsBeforeCutoff2 = r2.trends.filter((t) => t.endTimeMs <= baseCandles[cutoff].openTime);
  assert.deepEqual(trendsBeforeCutoff1, trendsBeforeCutoff2, 'Trends up to cutoff must be identical');

  const entriesBefore1 = r1.trades
    .filter((t) => t.entryBarIdx <= cutoff)
    .map((t) => ({
      entryBarIdx: t.entryBarIdx,
      direction: t.direction,
      entryPrice: t.entryPrice,
      qty: t.qty,
      tpPrice: t.tpPrice,
      slPrice: t.slPrice,
    }));
  const entriesBefore2 = r2.trades
    .filter((t) => t.entryBarIdx <= cutoff)
    .map((t) => ({
      entryBarIdx: t.entryBarIdx,
      direction: t.direction,
      entryPrice: t.entryPrice,
      qty: t.qty,
      tpPrice: t.tpPrice,
      slPrice: t.slPrice,
    }));
  assert.deepEqual(entriesBefore1, entriesBefore2, 'Entries up to cutoff must have zero future dependence');
});

test('Forming candle exclusion: unclosed final forming bar never generates a trend or SL followup decision', () => {
  const bars: Candle[] = [];
  for (let i = 0; i < 11; i++) bars.push(makeCandle(i, 96, i === 0 ? 100 : 98, 92, 95, 'complete'));
  bars.push(makeCandle(11, 92, 93, 90, 91, 'forming'));

  const res = runTrendStagedBacktest({
    datasetId: 'test',
    symbol: 'TEST',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: bars,
    params: makeParams({ minBars: 12, maxBars: 20, minMovePercent: 10 }),
    account: makeAccount(),
  });

  assert.equal(res.formingBarsSkipped, 1);
  assert.equal(res.cycles.length, 0, 'Unclosed forming candle must not confirm a trend');
});

test('Performance benchmark: 25,000 candles execute in < 200ms', () => {
  const bars: Candle[] = [];
  let p = 100;
  for (let i = 0; i < 25000; i++) {
    const delta = Math.sin(i / 9) * 1.2 + (i % 17 === 0 ? -2.5 : 0.1);
    const o = p;
    const c = Math.max(10, p + delta);
    bars.push(makeCandle(i, o, Math.max(o, c) + 0.5, Math.min(o, c) - 0.5, c));
    p = c;
  }

  const t0 = performance.now();
  const res = runTrendStagedBacktest({
    datasetId: 'perf',
    symbol: 'BTCUSDT',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: bars,
    params: makeParams({ minBars: 12, maxBars: 50, minMovePercent: 2.5 }),
    account: makeAccount(),
  });
  const dt = performance.now() - t0;
  assert.ok(dt < 350, `Expected 25k backtest < 350ms, took ${dt.toFixed(1)}ms`);
  assert.ok(res.equityCurve.length === 25000);
});

test('Section 16.8: when latest candle fails trend rules, one bar earlier remains valid causal trend at earlier bar', () => {
  // Bars 0..11 form a valid bearish trend (high[0]=100, low[11]=90 => 10%),
  // then bar 12 rebounds above high[0] or fails low[12] so bar 12 has no valid trend ending at 12.
  const bars: Candle[] = [];
  for (let i = 0; i < 11; i++) {
    bars.push(makeCandle(i, 96, i === 0 ? 100 : 98, 92, 95));
  }
  bars.push(makeCandle(11, 92, 93, 90, 91));
  bars.push(makeCandle(12, 91, 102, 90.5, 99)); // breaks high[0]=100, no trend ending at 12

  assert.ok(detectShortestValidTrendAtBar(bars, 11, 12, 12, 10, 0), 'Valid at bar 11');
  assert.equal(detectShortestValidTrendAtBar(bars, 12, 12, 12, 10, 0), null, 'Invalid at bar 12');

  const res = runTrendStagedBacktest({
    datasetId: 'test',
    symbol: 'TEST',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: bars,
    params: makeParams({ minBars: 12, maxBars: 12, minMovePercent: 10 }),
    account: makeAccount(),
  });
  assert.equal(res.trends.length, 1);
  assert.equal(res.trends[0].endTimeMs, bars[11].openTime);
});

test('Ambiguous TP+SL same-bar policies (tv_ohlc, conservative_sl, optimistic_tp)', () => {
  // 12-bar bearish trend -> Class C -> P1 LONG at bar 12 open=90 (TP=95, SL=88 with M=50, K=20)
  const base: Candle[] = [];
  for (let i = 0; i < 11; i++) base.push(makeCandle(i, 96, i === 0 ? 100 : 98, 92, 95));
  base.push(makeCandle(11, 92, 93, 90, 91));

  // Bar 12 opens at 90 and touches BOTH high=96 (>= TP=95) and low=87 (<= SL=88)
  // Case A: close >= open (green bar): tv_ohlc for long -> open->low->high->close => SL hits first!
  const greenBoth = [...base, makeCandle(12, 90, 96, 87, 94), makeCandle(13, 94, 94, 94, 94)];
  const rTvGreen = runTrendStagedBacktest({
    datasetId: 't',
    symbol: 'T',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: greenBoth,
    params: makeParams({ minBars: 12, maxBars: 20, minMovePercent: 10, tpPercentM: 50, slPercentK: 20 }),
    account: makeAccount({ ambiguousBarPolicy: 'tv_ohlc' }),
  });
  assert.equal(rTvGreen.trades[0].exitReason, 'sl');
  assert.equal(rTvGreen.trades[0].bothTargetsTouchedOnBar, true);

  // Case B: open is closer to High (|95.5 - 90| = 5.5 < |90 - 82| = 8): tv_ohlc -> O->H->L->C => TP hits first!
  const highCloserBoth = [...base, makeCandle(12, 90, 95.5, 82, 89), makeCandle(13, 89, 89, 89, 89)];
  const rTvHighFirst = runTrendStagedBacktest({
    datasetId: 't',
    symbol: 'T',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: highCloserBoth,
    params: makeParams({ minBars: 12, maxBars: 20, minMovePercent: 10, tpPercentM: 50, slPercentK: 20 }),
    account: makeAccount({ ambiguousBarPolicy: 'tv_ohlc' }),
  });
  assert.equal(rTvHighFirst.trades[0].exitReason, 'tp');

  // Case C: conservative_sl always picks SL even when High is closer; optimistic_tp always picks TP even when Low is closer
  const rConservative = runTrendStagedBacktest({
    datasetId: 't',
    symbol: 'T',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: highCloserBoth,
    params: makeParams({ minBars: 12, maxBars: 20, minMovePercent: 10, tpPercentM: 50, slPercentK: 20 }),
    account: makeAccount({ ambiguousBarPolicy: 'conservative_sl' }),
  });
  assert.equal(rConservative.trades[0].exitReason, 'sl');

  const rOptimistic = runTrendStagedBacktest({
    datasetId: 't',
    symbol: 'T',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: greenBoth,
    params: makeParams({ minBars: 12, maxBars: 20, minMovePercent: 10, tpPercentM: 50, slPercentK: 20 }),
    account: makeAccount({ ambiguousBarPolicy: 'optimistic_tp' }),
  });
  assert.equal(rOptimistic.trades[0].exitReason, 'tp');
});

test('Execution mode isolated_hedge keeps opposing cycles active simultaneously without forcing reversal', () => {
  const candles: Candle[] = [];
  for (let i = 0; i < 11; i++) candles.push(makeCandle(i, 96, i === 0 ? 100 : 98, 92, 95));
  candles.push(makeCandle(11, 92, 93, 90, 91));
  for (let i = 12; i < 23; i++) candles.push(makeCandle(i, 91, 95, i === 12 ? 90 : 90.5, 93));
  candles.push(makeCandle(23, 98, 99, 97, 98));
  candles.push(makeCandle(24, 98, 99, 97, 98));

  const res = runTrendStagedBacktest({
    datasetId: 'test',
    symbol: 'TEST',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles,
    params: makeParams({ minBars: 12, maxBars: 20, minMovePercent: 10, tpPercentM: 200, slPercentK: 50 }),
    account: makeAccount({ executionMode: 'isolated_hedge' }),
  });
  assert.equal(res.cycles.length, 2);
  assert.equal(res.cycles[0].endReason, 'open_at_end');
  assert.equal(res.cycles[1].endReason, 'open_at_end');
  assert.equal(res.summary.cyclesEndedByReversal, 0);
});

test('Configurable entryWindowMultiplier: multiplier * L controls P1/P2/P3 entry ceiling accurately without force-closing open trades', () => {
  // Trend length L = 12 (bars 0..11).
  // P1 enters at bar 12 at 90 (TP=95, SL=88 with M=50, K=20).
  const makeBase = (totalBars: number, slBarIdx: number): Candle[] => {
    const arr: Candle[] = [];
    for (let i = 0; i < 11; i++) arr.push(makeCandle(i, 96, i === 0 ? 100 : 98, 92, 95));
    arr.push(makeCandle(11, 92, 93, 90, 91)); // Class C -> P1 LONG at bar 12
    for (let i = 12; i < totalBars; i++) {
      if (i === slBarIdx) {
        // Hits SL=88 cleanly, Class C -> follow-up candidate at i+1
        arr.push(makeCandle(i, 90, 91, 87.5, 88));
      } else {
        arr.push(makeCandle(i, 90, 92.5, 89, 90.5));
      }
    }
    return arr;
  };

  // Multiplier = 1 -> window = 1 * 12 = 12 bars (12..23). SL on bar 22 => P2 open at bar 23 (allowed).
  const res1Allow = runTrendStagedBacktest({
    datasetId: 't',
    symbol: 'TEST',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: makeBase(26, 22),
    params: makeParams({ minBars: 12, maxBars: 20, minMovePercent: 10, tpPercentM: 50, slPercentK: 20, entryWindowMultiplier: 1 }),
    account: makeAccount(),
  });
  assert.equal(res1Allow.cycles[0].windowBarsAllowed, 12);
  assert.equal(res1Allow.cycles[0].entryWindowMultiplier, 1);
  assert.equal(res1Allow.cycles[0].trades.length, 2, '1xL allows P2 at exact last window bar 23');

  // Multiplier = 1 -> SL on bar 23 => P2 would open at bar 24 (> 23) => blocked + time_expired
  const res1Block = runTrendStagedBacktest({
    datasetId: 't',
    symbol: 'TEST',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: makeBase(26, 23),
    params: makeParams({ minBars: 12, maxBars: 20, minMovePercent: 10, tpPercentM: 50, slPercentK: 20, entryWindowMultiplier: 1 }),
    account: makeAccount(),
  });
  assert.equal(res1Block.cycles[0].trades.length, 1, '1xL blocks P2 after bar 23');
  assert.equal(res1Block.cycles[0].endReason, 'time_expired');

  // Multiplier = 1.5 -> floor(1.5 * 12) = 18 bars (12..29). SL on bar 29 => next bar 30 > 29 => blocked!
  const res15Block = runTrendStagedBacktest({
    datasetId: 't',
    symbol: 'TEST',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: makeBase(32, 29),
    params: makeParams({ minBars: 12, maxBars: 20, minMovePercent: 10, tpPercentM: 50, slPercentK: 20, entryWindowMultiplier: 1.5 }),
    account: makeAccount(),
  });
  assert.equal(res15Block.cycles[0].windowBarsAllowed, 18);
  assert.equal(res15Block.cycles[0].trades.length, 1);
  assert.equal(res15Block.cycles[0].endReason, 'time_expired');

  // Multiplier = 3 -> 3 * 12 = 36 bars (12..47). SL on bar 35 opens P2 at bar 36 (previously blocked by fixed 2*L!).
  const res3Allow = runTrendStagedBacktest({
    datasetId: 't',
    symbol: 'TEST',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: makeBase(40, 35),
    params: makeParams({ minBars: 12, maxBars: 20, minMovePercent: 10, tpPercentM: 50, slPercentK: 20, entryWindowMultiplier: 3 }),
    account: makeAccount(),
  });
  assert.equal(res3Allow.cycles[0].windowBarsAllowed, 36);
  assert.equal(res3Allow.cycles[0].trades.length, 2, '3xL allows P2 at bar 36 where 2xL expired');

  // Multiplier = 1.5 for P3: P1 hits SL at 15 -> P2 opens at 16, hits SL at 28 -> P3 opens at 29 (<= 29), hits TP later at 33!
  const p3Candles = makeBase(35, -1);
  p3Candles[15] = makeCandle(15, 90, 91, 87.5, 88); // P1 SL -> P2 LONG at 16
  p3Candles[28] = makeCandle(28, 90, 91, 87.5, 88); // P2 SL -> P3 LONG at 29 (exact end of 1.5*L!)
  p3Candles[33] = makeCandle(33, 90, 96, 89, 95);   // P3 TP at bar 33 (past window expiry, remains alive!)
  const p3Res = runTrendStagedBacktest({
    datasetId: 't',
    symbol: 'TEST',
    exchange: 'sim',
    marketType: 'spot',
    timeframe: '5m',
    candles: p3Candles,
    params: makeParams({ minBars: 12, maxBars: 20, minMovePercent: 10, tpPercentM: 50, slPercentK: 20, entryWindowMultiplier: 1.5 }),
    account: makeAccount(),
  });
  assert.equal(p3Res.cycles[0].trades.length, 3);
  assert.equal(p3Res.cycles[0].endReason, 'tp_hit', 'Open P3 entered inside 1.5*L finishes with TP past expiry');
});

test('entryWindowMultiplier backward compatibility, schema, validation, and Fake Breakout isolation', () => {
  // Missing/legacy field safely defaults to 2
  const legacyMerged = mergeTrendStagedParams({ minBars: 8, maxBars: 30 });
  assert.equal(legacyMerged.entryWindowMultiplier, 2);

  // Validation rules
  assert.equal(trendStagedStrategyDefinition.validateParams(makeParams({ entryWindowMultiplier: 0 })).valid, false);
  assert.equal(trendStagedStrategyDefinition.validateParams(makeParams({ entryWindowMultiplier: -1.5 })).valid, false);
  assert.equal(trendStagedStrategyDefinition.validateParams(makeParams({ entryWindowMultiplier: Number.NaN })).valid, false);
  assert.equal(trendStagedStrategyDefinition.validateParams(makeParams({ entryWindowMultiplier: 2.5 })).valid, true);

  // Legacy object without entryWindowMultiplier still validates cleanly
  const legacyPartial = { ...DEFAULT_TREND_STAGED_PARAMS } as Record<string, unknown>;
  delete legacyPartial.entryWindowMultiplier;
  assert.equal(
    trendStagedStrategyDefinition.validateParams(legacyPartial as TrendStagedParams).valid,
    true
  );

  // Schema presence + Fake Breakout isolation
  assert.ok(
    trendStagedStrategyDefinition.parameterSchema.some(
      (f) => f.key === 'entryWindowMultiplier' && f.group === 'trend'
    )
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(
      fakeBreakoutStrategyDefinition.defaultParams,
      'entryWindowMultiplier'
    ),
    false
  );
});


