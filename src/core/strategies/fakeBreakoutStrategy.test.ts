import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle } from '../../types/market';
import type { BacktestAccountConfig, FakeBreakoutParams } from '../../types/strategy';
import { DEFAULT_ACCOUNT_CONFIG } from './trendStagedStrategy';
import {
  calculateAlignedWilderRSI,
  calculateTehranPreviousDailyLevels,
  calculateVolumeSMA,
  calculateWilderATR,
  computeSignalTargets,
  DEFAULT_FAKE_BREAKOUT_PARAMS,
  fakeBreakoutStrategyDefinition,
  getTehranDayKey,
  mergeFakeBreakoutParams,
  runFakeBreakoutBacktest,
  validateAuxTimeframeCompatibility,
} from './fakeBreakoutStrategy';

function makeBarAtTime(
  openTimeMs: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 1000,
  status: Candle['status'] = 'complete',
  stepMs = 3_600_000
): Candle {
  return {
    openTime: openTimeMs,
    closeTime: openTimeMs + stepMs - 1,
    open,
    high,
    low,
    close,
    volume,
    status,
  };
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

function makeParams(overrides: Partial<FakeBreakoutParams> = {}): FakeBreakoutParams {
  return {
    ...DEFAULT_FAKE_BREAKOUT_PARAMS,
    ...overrides,
  };
}

test('Tehran UTC+3:30 daily boundary splits 20:29 UTC vs 20:30 UTC strictly without same-day lookahead', () => {
  // 2026-01-01 20:00 UTC = 2026-01-01 23:30 Tehran (Day D)
  // 2026-01-01 20:30 UTC = 2026-01-02 00:00 Tehran (Day D+1)
  const t1 = Date.UTC(2026, 0, 1, 18, 0, 0);
  const t2 = Date.UTC(2026, 0, 1, 20, 0, 0); // 23:30 Tehran -> still Day D
  const t3 = Date.UTC(2026, 0, 1, 20, 30, 0); // 00:00 Tehran -> Day D+1
  const t4 = Date.UTC(2026, 0, 2, 10, 0, 0); // Day D+1, spike high should NOT leak to bars on Day D+1
  const t5 = Date.UTC(2026, 0, 2, 21, 0, 0); // 00:30 Tehran -> Day D+2

  assert.equal(getTehranDayKey(t2) + 1, getTehranDayKey(t3));

  const candles: Candle[] = [
    makeBarAtTime(t1, 100, 105, 95, 101, 100, 'complete', 1_800_000),
    makeBarAtTime(t2, 101, 108, 92, 104, 100, 'complete', 1_800_000),
    makeBarAtTime(t3, 104, 150, 80, 110, 100, 'complete', 1_800_000),
    makeBarAtTime(t4, 110, 200, 70, 120, 100, 'complete', 1_800_000),
    makeBarAtTime(t5, 120, 125, 115, 122, 100, 'forming', 1_800_000),
  ];

  const series = calculateTehranPreviousDailyLevels(candles);
  // Day D bars have null prev levels
  assert.equal(series.prevDailyHigh[0], null);
  assert.equal(series.prevDailyHigh[1], null);
  // Day D+1 bars receive Day D's high=108, low=92, close=104 (NEVER t3/t4's 200/70)
  assert.equal(series.prevDailyHigh[2], 108);
  assert.equal(series.prevDailyLow[2], 92);
  assert.equal(series.prevDayClose[2], 104);
  assert.equal(series.prevDailyHigh[3], 108);
  assert.equal(series.prevDailyLow[3], 92);
  assert.equal(series.prevDayClose[3], 104);
  // Day D+2 bar gets Day D+1 completed levels (high=200, low=70, close=120)
  assert.equal(series.prevDailyHigh[4], 200);
  assert.equal(series.prevDailyLow[4], 70);
  assert.equal(series.prevDayClose[4], 120);
});

test('Aligned Wilder RSI matches hand calculation 1:1 at candle index i without 1-bar shift', () => {
  const base = Date.UTC(2026, 0, 1, 0, 0, 0);
  // period = 3 -> indices 0,1,2 are null; index 3 uses changes at bars 1,2,3
  const closes = [10, 12, 11, 14, 13];
  const candles = closes.map((c, idx) => makeBarAtTime(base + idx * 3_600_000, c, c, c, c));

  const rsi = calculateAlignedWilderRSI(candles, 3);
  assert.equal(rsi.length, candles.length);
  assert.equal(rsi[0], null);
  assert.equal(rsi[1], null);
  assert.equal(rsi[2], null);

  // Changes 1..3: +2, -1, +3 => gainSum=5, lossSum=1 => avgGain=5/3, avgLoss=1/3 => rs=5 => rsi=100 - 100/6 = 83.3333...
  assert.ok(rsi[3] !== null);
  assert.ok(Math.abs(rsi[3]! - (100 - 100 / 6)) < 1e-9);

  // Bar 4: change = -1 => avgGain = (2*(5/3) + 0)/3 = 10/9, avgLoss = (2*(1/3) + 1)/3 = 5/9 => rs=2 => rsi=66.6666...
  assert.ok(rsi[4] !== null);
  assert.ok(Math.abs(rsi[4]! - (100 - 100 / 3)) < 1e-9);

  // Anti-lookahead check: changing future bar 4 cannot change rsi[3]
  const candlesTruncated = candles.slice(0, 4);
  const rsiTruncated = calculateAlignedWilderRSI(candlesTruncated, 3);
  assert.equal(rsiTruncated[3], rsi[3]);
});

test('ATR and Volume SMA calculations align causally with candle indices', () => {
  const base = Date.UTC(2026, 0, 1, 0, 0, 0);
  const candles: Candle[] = [
    makeBarAtTime(base, 100, 104, 96, 102, 10),
    makeBarAtTime(base + 3_600_000, 102, 106, 100, 105, 20),
    makeBarAtTime(base + 7_200_000, 105, 108, 101, 103, 30),
  ];

  const atr = calculateWilderATR(candles, 2);
  assert.equal(atr[0], 8); // 104 - 96
  // Bar 1 TR = max(6, |106-102|=4, |100-102|=2) = 6; atr[1] = (1*8 + 6)/2 = 7
  assert.equal(atr[1], 7);
  // Bar 2 TR = max(7, |108-105|=3, |101-105|=4) = 7; atr[2] = (1*7 + 7)/2 = 7
  assert.equal(atr[2], 7);

  const volSma = calculateVolumeSMA(candles, 2);
  assert.equal(volSma[0], null);
  assert.equal(volSma[1], 15);
  assert.equal(volSma[2], 25);
});

test('Break Lifecycle: same-bar wick break + close recovery generates signal and fills on next bar open', () => {
  const day1Start = Date.UTC(2026, 0, 1, 0, 0, 0);
  const day2Start = Date.UTC(2026, 0, 2, 0, 0, 0);

  // Day 1: 6 bars to warm up ATR/Vol/RSI (periods = 3). Day 1 low = 100, high = 120, close = 110.
  const candles: Candle[] = [
    makeBarAtTime(day1Start + 0 * 3_600_000, 115, 120, 108, 114, 100),
    makeBarAtTime(day1Start + 1 * 3_600_000, 114, 116, 104, 112, 100),
    makeBarAtTime(day1Start + 2 * 3_600_000, 112, 115, 103, 111, 100),
    makeBarAtTime(day1Start + 3 * 3_600_000, 111, 113, 102, 109, 100),
    makeBarAtTime(day1Start + 4 * 3_600_000, 109, 111, 100, 105, 100),
    makeBarAtTime(day1Start + 5 * 3_600_000, 105, 112, 101, 110, 100),
    // Day 2 Bar 6: drops low to 94 (well below prevLow 100 - 0.2*ATR) -> RSI drops (<50), volume=500 (>0.2*avg), closes at 101 (> prevLow 100)!
    makeBarAtTime(day2Start + 0 * 3_600_000, 104, 105, 94, 101, 500),
    // Day 2 Bar 7: fills Long at open=102, then hits TP!
    makeBarAtTime(day2Start + 1 * 3_600_000, 102, 130, 101, 125, 100),
  ];

  const res = runFakeBreakoutBacktest({
    datasetId: 'ds_test',
    symbol: 'TESTUSDT',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles,
    params: makeParams({
      atrPeriod: 3,
      rsiPeriod: 3,
      avgVolPeriod: 3,
      lookback: 20,
      rsiLongThreshold: 45,
      volMultLong: 0.5,
      breakAtrMultiplierLong: 0.2,
      breakDetectionMethod: 'Wick',
      enableBreakLifecycleManagement: true,
      htfConfirmationSource: 'signalCandleClose',
      longFixedTp: 10,
      longFixedSl: 5,
    }),
    account: makeAccount(),
  });

  assert.equal(res.trades.length, 1);
  const tr = res.trades[0];
  assert.equal(tr.direction, 'long');
  assert.equal(tr.signalBarIdx, 6);
  assert.equal(tr.signalPrice, 101);
  assert.equal(tr.entryBarIdx, 7);
  assert.equal(tr.entryPrice, 102); // strictly filled on bar 7 open, NOT bar 6 close
  assert.equal(tr.exitReason, 'tp');
  assert.ok(Math.abs(tr.tpPrice - 101 * 1.1) < 1e-9);
  assert.ok(Math.abs(tr.slPrice - 101 * 0.95) < 1e-9);
  assert.equal(res.summary.fakeBreakoutStats?.signalsGenerated, 1);
  assert.equal(res.breakLifecycles?.[0].recoveryBars, 0);
});

test('Break Lifecycle: expiry, opposite replacement, and single-attempt consumption on failed filters', () => {
  const day1 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const day2 = Date.UTC(2026, 0, 2, 0, 0, 0);
  const day3 = Date.UTC(2026, 0, 3, 0, 0, 0);

  // Day 1: prevLow=100, prevHigh=110
  const candles: Candle[] = [
    makeBarAtTime(day1 + 0 * 3_600_000, 105, 110, 100, 106, 100),
    makeBarAtTime(day1 + 1 * 3_600_000, 106, 109, 101, 105, 100),
    makeBarAtTime(day1 + 2 * 3_600_000, 105, 108, 101, 104, 100),
    makeBarAtTime(day1 + 3 * 3_600_000, 104, 107, 101, 105, 100),
    // Day 2:
    // Bar 4: meaningful break BELOW prevLow (low=90, close=95) -> starts Long break
    makeBarAtTime(day2 + 0 * 3_600_000, 101, 102, 90, 95, 100),
    // Bar 5: stays below 100
    makeBarAtTime(day2 + 1 * 3_600_000, 95, 97, 94, 96, 100),
    // Bar 6: stays below 100
    makeBarAtTime(day2 + 2 * 3_600_000, 96, 98, 95, 97, 100),
    // Bar 7: i - breakBarIdx = 3 > lifetime=2 => Bar 4 expires! Then Bar 7 breaks ABOVE prevHigh=110 (high=120, low=105, close=115) -> starts Short break
    makeBarAtTime(day2 + 3 * 3_600_000, 106, 120, 105, 115, 100),
    // Bar 8: while Short break (bar 7) is active, Bar 8 breaks BELOW prevLow=100 (low=85, close=92) -> replaces Short with Long!
    makeBarAtTime(day2 + 4 * 3_600_000, 115, 115, 85, 92, 100),
    // Bar 9: Bar 8 recovers (close=102 > 100) BUT volume=1 is too low -> REJECTED AND CONSUMED!
    makeBarAtTime(day2 + 5 * 3_600_000, 92, 103, 91, 102, 1),
    // Bar 10: another bar closing above 100 with huge volume should NOT reuse Bar 8's consumed break
    makeBarAtTime(day3 + 0 * 3_600_000, 102, 106, 101, 105, 5000),
  ];

  const res = runFakeBreakoutBacktest({
    datasetId: 'ds_lifecycle',
    symbol: 'TESTUSDT',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles,
    params: makeParams({
      atrPeriod: 3,
      rsiPeriod: 3,
      avgVolPeriod: 3,
      lookback: 10,
      breakSequenceLifetime: 2,
      rsiLongThreshold: 99,
      rsiShortThreshold: 1,
      volMultLong: 0.5,
      volMultShort: 0.5,
      breakAtrMultiplierLong: 0.2,
      breakAtrMultiplierShort: 0.2,
      breakDetectionMethod: 'Wick',
      enableBreakLifecycleManagement: true,
    }),
    account: makeAccount(),
  });

  const brks = res.breakLifecycles ?? [];
  assert.equal(brks.length, 3);
  assert.equal(brks[0].status, 'waiting_expired');
  assert.equal(brks[1].status, 'replaced_opposite');
  assert.equal(brks[2].status, 'rejected_filters');
  assert.equal(brks[2].volumePassed, false);
  assert.equal(res.trades.length, 0, 'Consumed failed break cannot trigger on bar 10');
});

test('Close method vs Wick method and previousDayClose HTF confirmation behave accurately', () => {
  const day1 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const day2 = Date.UTC(2026, 0, 2, 0, 0, 0);

  // Day 1: low=100, high=120, prevDayClose=99 (WAIT: Day 1 last close=101, or let's make last close=105 vs 100)
  // Actually for prevDayClose test: if Day 1 low=100 and Day 1 close=100 (equal to low, NOT > prevLow!),
  // previousDayClose HTF check `prevDayClose > prevLow` will be FALSE while `signalCandleClose` is TRUE.
  const candles: Candle[] = [
    makeBarAtTime(day1 + 0 * 3_600_000, 110, 120, 105, 112, 100),
    makeBarAtTime(day1 + 1 * 3_600_000, 112, 114, 104, 110, 100),
    makeBarAtTime(day1 + 2 * 3_600_000, 110, 112, 102, 108, 100),
    makeBarAtTime(day1 + 3 * 3_600_000, 108, 109, 100, 100, 100), // close === prevLow (100)
    // Day 2 Bar 4: wick touches 94, close = 103 (> 100)
    makeBarAtTime(day2 + 0 * 3_600_000, 101, 104, 94, 103, 500),
    makeBarAtTime(day2 + 1 * 3_600_000, 103, 105, 102, 104, 100),
  ];

  // With Close detection method: bar 4 close=103 did NOT break below 100 -> 0 breaks
  const closeRes = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles,
    params: makeParams({
      atrPeriod: 3,
      rsiPeriod: 3,
      avgVolPeriod: 3,
      rsiLongThreshold: 80,
      volMultLong: 0.2,
      breakDetectionMethod: 'Close',
    }),
    account: makeAccount(),
  });
  assert.equal(closeRes.breakLifecycles?.length, 0);

  // With Wick + previousDayClose HTF: bar 4 breaks & recovers, but prevDayClose (100) is NOT > prevLow (100) -> rejected by HTF!
  const prevDayCloseRes = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles,
    params: makeParams({
      atrPeriod: 3,
      rsiPeriod: 3,
      avgVolPeriod: 3,
      rsiLongThreshold: 80,
      volMultLong: 0.2,
      breakDetectionMethod: 'Wick',
      htfConfirmationSource: 'previousDayClose',
    }),
    account: makeAccount(),
  });
  assert.equal(prevDayCloseRes.breakLifecycles?.length, 1);
  assert.equal(prevDayCloseRes.breakLifecycles?.[0].status, 'rejected_filters');
  assert.equal(prevDayCloseRes.breakLifecycles?.[0].htfPassed, false);
  assert.equal(prevDayCloseRes.trades.length, 0);
});

test('Legacy mode (enableBreakLifecycleManagement = false) respects enableMeaningfulBreakFilter', () => {
  const day1 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const day2 = Date.UTC(2026, 0, 2, 0, 0, 0);

  // Day 1: high=120, low=100, close=105
  // Day 2: bar 4 closes at 99.8 (tiny cross below 100, NOT meaningful relative to ATR * 1.5!)
  //        bar 5 closes at 102 (cross over prevLow 100!)
  const candles: Candle[] = [
    makeBarAtTime(day1 + 0 * 3_600_000, 110, 120, 105, 112, 100),
    makeBarAtTime(day1 + 1 * 3_600_000, 112, 114, 103, 109, 100),
    makeBarAtTime(day1 + 2 * 3_600_000, 109, 111, 100, 106, 100),
    makeBarAtTime(day1 + 3 * 3_600_000, 106, 108, 101, 105, 100),
    makeBarAtTime(day2 + 0 * 3_600_000, 104, 105, 99.8, 99.8, 100),
    makeBarAtTime(day2 + 1 * 3_600_000, 99.8, 103, 99.5, 102, 500),
    makeBarAtTime(day2 + 2 * 3_600_000, 102, 104, 101, 103, 100),
  ];

  // With meaningful break filter ON (mult=1.5): tiny cross 99.8 is ignored -> 0 signals
  const filteredRes = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles,
    params: makeParams({
      atrPeriod: 3,
      rsiPeriod: 3,
      avgVolPeriod: 3,
      lookback: 10,
      rsiLongThreshold: 80,
      volMultLong: 0.2,
      breakAtrMultiplierLong: 1.5,
      enableBreakLifecycleManagement: false,
      enableMeaningfulBreakFilter: true,
    }),
    account: makeAccount(),
  });
  assert.equal(filteredRes.trades.length, 0);

  // With meaningful break filter OFF: plain crossover triggers Long signal on bar 5 -> fills bar 6!
  const plainRes = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles,
    params: makeParams({
      atrPeriod: 3,
      rsiPeriod: 3,
      avgVolPeriod: 3,
      lookback: 10,
      rsiLongThreshold: 80,
      volMultLong: 0.2,
      breakAtrMultiplierLong: 1.5,
      enableBreakLifecycleManagement: false,
      enableMeaningfulBreakFilter: false,
    }),
    account: makeAccount(),
  });
  assert.equal(plainRes.trades.length, 1);
  assert.equal(plainRes.trades[0].signalBarIdx, 5);
  assert.equal(plainRes.trades[0].entryBarIdx, 6);
});

test('TP/SL computation switches cleanly between fixed % override and ATR multipliers', () => {
  const targetsDefault = computeSignalTargets({
    direction: 'short',
    signalPrice: 100,
    atr: 2,
    params: DEFAULT_FAKE_BREAKOUT_PARAMS, // shortFixedSl = 6, shortFixedTp = null (uses 24 * ATR)
  });
  assert.equal(targetsDefault.tpSource, 'atr_mult');
  assert.equal(targetsDefault.slSource, 'fixed_pct');
  assert.equal(targetsDefault.tpPrice, 100 - 2 * 24);
  assert.equal(targetsDefault.slPrice, 100 * 1.06);

  const targetsAtrSl = computeSignalTargets({
    direction: 'short',
    signalPrice: 100,
    atr: 2,
    params: makeParams({ shortFixedSl: null, shortFixedTp: 5 }),
  });
  assert.equal(targetsAtrSl.tpSource, 'fixed_pct');
  assert.equal(targetsAtrSl.slSource, 'atr_mult');
  assert.equal(targetsAtrSl.tpPrice, 95);
  assert.equal(targetsAtrSl.slPrice, 100 + 2 * 4);
});

test('Anti-lookahead invariant: mutating future candles after bar K never alters signals <= K', () => {
  const day1 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const day2 = Date.UTC(2026, 0, 2, 0, 0, 0);
  const baseBars: Candle[] = [];
  for (let i = 0; i < 20; i++) {
    const t = i < 8 ? day1 + i * 3_600_000 : day2 + (i - 8) * 3_600_000;
    const low = i === 10 ? 90 : 100;
    const high = i === 15 ? 130 : 112;
    const close = i === 10 ? 102 : 106;
    baseBars.push(makeBarAtTime(t, 105, high, low, close, i === 10 ? 900 : 100));
  }

  const params = makeParams({
    atrPeriod: 3,
    rsiPeriod: 3,
    avgVolPeriod: 3,
    rsiLongThreshold: 90,
    rsiShortThreshold: 10,
    volMultLong: 0.2,
    volMultShort: 0.2,
  });

  const fullRes = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: baseBars,
    params,
    account: makeAccount(),
  });

  const mutatedBars = baseBars.map((c, idx) =>
    idx > 11 ? makeBarAtTime(c.openTime, 500, 900, 10, 400, 99999) : c
  );
  const mutatedRes = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: mutatedBars,
    params,
    account: makeAccount(),
  });

  const stripFutureTradeExit = (arr: typeof fullRes.breakLifecycles) =>
    (arr ?? [])
      .filter((b) => b.endBarIdx <= 11)
      .map(({ tradeExitReason: _ex, tradeNetPnl: _pnl, ...causal }) => causal);

  assert.deepEqual(stripFutureTradeExit(mutatedRes.breakLifecycles), stripFutureTradeExit(fullRes.breakLifecycles));
});

test('Key Price Levels mode triggers Fake Breakout trade on causal cluster without lookahead', () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  const bars: Candle[] = [
    makeBarAtTime(start + 0 * 3_600_000, 105, 107, 103, 105, 100),
    makeBarAtTime(start + 1 * 3_600_000, 105, 106, 100.0, 104, 100), // touch 1 near 100
    makeBarAtTime(start + 2 * 3_600_000, 104, 107, 102.5, 105, 100),
    makeBarAtTime(start + 3 * 3_600_000, 105, 106.5, 100.2, 103.5, 100), // touch 2 near 100
    makeBarAtTime(start + 4 * 3_600_000, 103.5, 106, 102.5, 104, 100),
    makeBarAtTime(start + 5 * 3_600_000, 104, 105.5, 99.9, 103, 100), // touch 3 near 100
    makeBarAtTime(start + 6 * 3_600_000, 103, 104.5, 101.5, 102.5, 100),
    // Bar 7: breaks significantly below ~100.03 support AND recovers above it (same-bar wick fake breakout!)
    makeBarAtTime(start + 7 * 3_600_000, 102.5, 103, 95.0, 101.8, 900),
    // Bar 8: fills Long entry at open=101.8
    makeBarAtTime(start + 8 * 3_600_000, 101.8, 104.0, 101.2, 103.5, 150),
    makeBarAtTime(start + 9 * 3_600_000, 103.5, 105.0, 102.8, 104.2, 150),
  ];

  const res = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: bars,
    params: makeParams({
      levelSourceMode: 'key_price_levels',
      keyLevelLookbackBars: 20,
      keyLevelMinTouches: 3,
      keyLevelClusterTolerancePct: 0.5,
      keyLevelMaxCount: 4,
      atrPeriod: 3,
      rsiPeriod: 3,
      avgVolPeriod: 3,
      lookback: 10,
      rsiLongThreshold: 90,
      volMultLong: 0.5,
      breakAtrMultiplierLong: 0.2,
    }),
    account: makeAccount(),
  });

  assert.equal(res.trades.length, 1);
  assert.equal(res.trades[0].direction, 'long');
  assert.equal(res.trades[0].signalBarIdx, 7);
  assert.equal(res.trades[0].entryBarIdx, 8);
  assert.equal(res.trades[0].entryPrice, 101.8);
  assert.ok((res.keyLevels?.length ?? 0) >= 1);
  assert.equal(res.summary.fakeBreakoutStats?.levelSourceMode, 'key_price_levels');
});

function buildMultiTfScenario() {
  // Day 1 (1h candles) builds Primary PDH=110, PDL=100
  // Day 2 00:00..03:00 (1h) Primary Long breaks PDL=100 at 00:00, recovers at close=102, enters at 01:00 open=102
  const day1 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const day2 = Date.UTC(2026, 0, 2, 0, 0, 0);

  const primary1h: Candle[] = [];
  const aux15m: Candle[] = [];

  // Helper to push 4x 15m sub-bars matching a 1h bar
  const push1hWithAux = (
    openMs: number,
    subs: Array<[number, number, number, number, number]>
  ) => {
    const o = subs[0][0];
    const c = subs[3][3];
    let h = -Infinity;
    let l = Infinity;
    let v = 0;
    subs.forEach((s, idx) => {
      if (s[1] > h) h = s[1];
      if (s[2] < l) l = s[2];
      v += s[4];
      aux15m.push(
        makeBarAtTime(openMs + idx * 900_000, s[0], s[1], s[2], s[3], s[4], 'complete', 900_000)
      );
    });
    primary1h.push(makeBarAtTime(openMs, o, h, l, c, v, 'complete', 3_600_000));
  };

  // Day 1: 6 hours establishing PDH=110, PDL=100
  for (let h = 0; h < 6; h++) {
    const t = day1 + h * 3_600_000;
    const high = h === 2 ? 110 : 106;
    const low = h === 4 ? 100 : 102;
    push1hWithAux(t, [
      [104, high, 102, 104, 100],
      [104, 105, low, 104, 100],
      [104, 105, 103, 104, 100],
      [104, 105, 103, 104, 100],
    ]);
  }

  // Day 2 Hour 0 (00:00..01:00): Primary Long signal (breaks below 100 to 94, closes 102)
  push1hWithAux(day2 + 0 * 3_600_000, [
    [104, 104.5, 99, 101, 100],
    [101, 102, 94, 98, 120],
    [98, 100, 97, 99.5, 120],
    [99.5, 102.5, 99, 102, 900],
  ]);

  // Day 2 Hour 1 (01:00..02:00): Primary Long enters at 01:00 open=102!
  // Inside Hour 1:
  //   01:00..01:15 (sub 0): mild dip -> calm
  //   01:15..01:30 (sub 1): price rallies above Aux PDH=110 (high=112.0) and closes back BELOW 110 at 109! -> Aux SHORT signal at 01:29:59!
  //   01:30..01:45 (sub 2): open=108.5 -> Aux Exit executes HERE at 01:30:00 open=108.5!
  push1hWithAux(day2 + 1 * 3_600_000, [
    [102, 105, 101.5, 104.5, 100],
    [104.5, 112.0, 104, 109.0, 950], // Aux SHORT fake breakout at close=01:29:59
    [108.5, 109, 106, 107, 120], // Next 15m open = 108.5 -> exit execution!
    [107, 108, 105, 106, 100],
  ]);

  // Day 2 Hour 2 (02:00..03:00): no open primary trade, Aux fires a LONG fake breakout (02:15..02:30)
  // -> must NOT open any position (strict exit-only)!
  push1hWithAux(day2 + 2 * 3_600_000, [
    [106, 107, 105, 105.5, 100],
    [105.5, 106, 98.5, 102, 950], // Aux LONG fake breakout when NO primary trade open (shallow for 1h Primary ATR filter)
    [102, 103, 101, 102.5, 100],
    [102.5, 104, 102, 103.5, 100],
  ]);

  return { primary1h, aux15m, day2 };
}

test('Auxiliary Fake Breakout (15m) closes Primary (1h) trade at next real 15m open and remains exit-only', () => {
  const { primary1h, aux15m, day2 } = buildMultiTfScenario();

  const res = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'BTCUSDT',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: primary1h,
    auxCandles: aux15m,
    params: makeParams({
      atrPeriod: 3,
      rsiPeriod: 3,
      avgVolPeriod: 3,
      rsiLongThreshold: 90,
      rsiShortThreshold: 10,
      volMultLong: 0.2,
      volMultShort: 0.2,
      breakAtrMultiplierLong: 0.8,
      breakAtrMultiplierShort: 1.2,
      tpLongMult: 30, // huge TP so only aux closes it
      slLongMult: 30,
      enableAuxExit: true,
      auxTimeframe: '15m',
      auxExitPolicy: 'opposite_only',
      auxLevelSourceMode: 'prev_day_hl',
      auxAtrPeriod: 3,
      auxRsiPeriod: 3,
      auxAvgVolPeriod: 3,
      auxRsiLongThreshold: 95,
      auxRsiShortThreshold: 5,
      auxVolMultLong: 0.2,
      auxVolMultShort: 0.2,
      auxBreakAtrMultiplierLong: 0.1,
      auxBreakAtrMultiplierShort: 0.1,
    }),
    account: makeAccount({ commissionPct: 0.1, slippagePct: 0.05 }),
  });

  // Strict exit-only: ONLY 1 Primary Long trade was ever opened (Hour 2 aux signal did NOT open a trade!)
  assert.equal(res.trades.length, 1);
  const tr = res.trades[0];
  assert.equal(tr.direction, 'long');
  assert.equal(tr.exitReason, 'aux_fake_breakout');
  // Entered at 01:00:00 open=102 (+0.05% slippage)
  assert.equal(tr.entryTimeMs, day2 + 1 * 3_600_000);
  // Exited at exact 01:30:00 15m open=108.5 (-0.05% slippage)!
  assert.equal(tr.exitTimeMs, day2 + 1 * 3_600_000 + 2 * 900_000);
  assert.ok(Math.abs((tr.exitPrice ?? 0) - 108.5 * (1 - 0.0005)) < 1e-6);
  assert.ok(tr.auxExitDetails !== undefined);
  assert.equal(tr.auxExitDetails.auxTimeframe, '15m');
  assert.equal(tr.auxExitDetails.auxSignalDirection, 'short');
  assert.equal(tr.auxExitDetails.auxExecutionTimeMs, day2 + 1 * 3_600_000 + 2 * 900_000);

  // Hour 2 Long Aux signal had no open trade -> logged as ignored_no_open_trade
  assert.ok((res.summary.fakeBreakoutStats?.auxExitsTriggered ?? 0) >= 1);
  assert.ok((res.summary.fakeBreakoutStats?.auxSignalsIgnoredNoOpenTrade ?? 0) >= 1);
});

test('Auxiliary exitPolicy opposite_only ignores same-direction aux signal while any_signal closes it', () => {
  const day1 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const day2 = Date.UTC(2026, 0, 2, 0, 0, 0);
  const bars: Candle[] = [];
  for (let h = 0; h < 6; h++) {
    bars.push(
      makeBarAtTime(day1 + h * 3_600_000, 104, h === 2 ? 110 : 106, h === 4 ? 100 : 102, 104, 100)
    );
  }
  // Hour 0 day2: Long signal (breaks below 100 to 94, closes 102)
  bars.push(makeBarAtTime(day2 + 0 * 3_600_000, 104, 105, 94, 102, 900));
  // Hour 1 day2: enters Long at 102, then on this same hour triggers a SAME-direction Long fake breakout at close=101
  bars.push(makeBarAtTime(day2 + 1 * 3_600_000, 102, 103, 95, 101, 950));
  // Hour 2 day2: next open=103
  bars.push(makeBarAtTime(day2 + 2 * 3_600_000, 103, 105, 102, 104, 100));

  const shared = makeParams({
    atrPeriod: 3,
    rsiPeriod: 3,
    avgVolPeriod: 3,
    rsiLongThreshold: 95,
    rsiShortThreshold: 5,
    volMultLong: 0.2,
    volMultShort: 0.2,
    tpLongMult: 30,
    slLongMult: 30,
    enableAuxExit: true,
    auxTimeframe: '1h',
    auxAtrPeriod: 3,
    auxRsiPeriod: 3,
    auxAvgVolPeriod: 3,
    auxRsiLongThreshold: 95,
    auxRsiShortThreshold: 5,
    auxVolMultLong: 0.2,
    auxVolMultShort: 0.2,
    auxBreakAtrMultiplierLong: 0.1,
    auxBreakAtrMultiplierShort: 0.1,
  });

  // With opposite_only: same-direction Long aux on Hour 1 MUST NOT close Long trade -> stays open
  const oppRes = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: bars,
    auxCandles: bars,
    params: { ...shared, auxExitPolicy: 'opposite_only' },
    account: makeAccount(),
  });
  assert.equal(oppRes.trades[0].exitReason, 'open');
  assert.equal(oppRes.summary.fakeBreakoutStats?.auxSignalsIgnoredPolicyMismatch, 1);

  // With any_signal: same-direction Long aux on Hour 1 CLOSES Long trade at Hour 2 open=103
  const anyRes = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: bars,
    auxCandles: bars,
    params: { ...shared, auxExitPolicy: 'any_signal' },
    account: makeAccount(),
  });
  assert.equal(anyRes.trades[0].exitReason, 'aux_fake_breakout');
  assert.equal(anyRes.trades[0].exitPrice, 103);

  // With opposite_or_in_profit_any: on Hour 1 close=101 < entry=102 (in loss!), MUST NOT close!
  const profitOnlyRes = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: bars,
    auxCandles: bars,
    params: { ...shared, auxExitPolicy: 'opposite_or_in_profit_any' },
    account: makeAccount(),
  });
  assert.equal(profitOnlyRes.trades[0].exitReason, 'open');
});

test('Intrabar SL takes precedence before bar-close Aux signal and prevents double exit', () => {
  const { primary1h, aux15m } = buildMultiTfScenario();

  const res = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'BTCUSDT',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: primary1h,
    auxCandles: aux15m,
    params: makeParams({
      atrPeriod: 3,
      rsiPeriod: 3,
      avgVolPeriod: 3,
      rsiLongThreshold: 90,
      volMultLong: 0.2,
      breakAtrMultiplierLong: 0.8,
      breakAtrMultiplierShort: 1.2,
      // Tight fixed SL 0.4% -> entry=102, SL=101.592 -> touched intrabar at 01:00..01:15 (low=101.5)!
      longFixedSl: 0.4,
      tpLongMult: 30,
      enableAuxExit: true,
      auxTimeframe: '15m',
      auxExitPolicy: 'opposite_only',
      auxAtrPeriod: 3,
      auxRsiPeriod: 3,
      auxAvgVolPeriod: 3,
      auxRsiShortThreshold: 5,
      auxVolMultShort: 0.2,
      auxBreakAtrMultiplierLong: 0.1,
      auxBreakAtrMultiplierShort: 0.1,
    }),
    account: makeAccount(),
  });

  assert.equal(res.trades.length, 1);
  assert.equal(res.trades[0].exitReason, 'sl');
  assert.equal(res.summary.fakeBreakoutStats?.auxExitsTriggered, 0);
});

test('Missing next contiguous auxiliary bar refuses synthetic exit price and marks unfilled_insufficient_data', () => {
  const day1 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const day2 = Date.UTC(2026, 0, 2, 0, 0, 0);
  const bars: Candle[] = [];
  for (let h = 0; h < 6; h++) {
    bars.push(
      makeBarAtTime(day1 + h * 3_600_000, 104, h === 2 ? 110 : 106, h === 4 ? 100 : 102, 104, 100)
    );
  }
  bars.push(makeBarAtTime(day2 + 0 * 3_600_000, 104, 105, 94, 102, 900)); // Long signal
  // Last bar: enters Long at 102 AND emits Short Aux signal at close=109, with NO subsequent bar!
  bars.push(makeBarAtTime(day2 + 1 * 3_600_000, 102, 115, 101, 109, 950));

  const res = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: bars,
    auxCandles: bars,
    params: makeParams({
      atrPeriod: 3,
      rsiPeriod: 3,
      avgVolPeriod: 3,
      rsiLongThreshold: 95,
      volMultLong: 0.2,
      tpLongMult: 30,
      slLongMult: 30,
      enableAuxExit: true,
      auxTimeframe: '1h',
      auxExitPolicy: 'opposite_only',
      auxAtrPeriod: 3,
      auxRsiPeriod: 3,
      auxAvgVolPeriod: 3,
      auxRsiShortThreshold: 5,
      auxVolMultShort: 0.2,
    }),
    account: makeAccount(),
  });

  assert.equal(res.trades.length, 1);
  assert.equal(res.trades[0].exitReason, 'open');
  assert.equal(res.summary.fakeBreakoutStats?.auxUnfilledInsufficientData, 1);
  assert.ok(res.warnings.some((w) => w.includes('مصنوعی')));
});

test('validateAuxTimeframeCompatibility rejects incompatible lower timeframes than dataset base', () => {
  assert.ok(validateAuxTimeframeCompatibility('1h', '15m') !== null);
  assert.equal(validateAuxTimeframeCompatibility('5m', '15m'), null);
  assert.equal(validateAuxTimeframeCompatibility('5m', '1h'), null);
});

function buildP1EntrySetup(): {
  bars: Candle[];
  baseParams: FakeBreakoutParams;
  day2: number;
} {
  const day1 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const day2 = Date.UTC(2026, 0, 2, 0, 0, 0);
  const bars: Candle[] = [];
  for (let h = 0; h < 6; h++) {
    bars.push(
      makeBarAtTime(day1 + h * 3_600_000, 104, h === 2 ? 110 : 106, h === 4 ? 100 : 102, 104, 100)
    );
  }
  // Day 2 Bar 6: breaks below PDL=100 (low=94) and recovers to close=101 -> Long signal
  bars.push(makeBarAtTime(day2 + 0 * 3_600_000, 104, 105, 94, 101, 900));
  return {
    bars,
    day2,
    baseParams: makeParams({
      atrPeriod: 3,
      rsiPeriod: 3,
      avgVolPeriod: 3,
      lookback: 20,
      rsiLongThreshold: 95,
      volMultLong: 0.2,
      breakAtrMultiplierLong: 0.2,
      breakDetectionMethod: 'Wick',
      enableBreakLifecycleManagement: true,
      htfConfirmationSource: 'signalCandleClose',
      tpLongMult: null,
      slLongMult: null,
      longFixedTp: 10,
      longFixedSl: 5,
      tpShortMult: null,
      slShortMult: null,
      shortFixedTp: 10,
      shortFixedSl: 5,
    }),
  };
}

test('Nullable TP/SL priority matrix & validation across P1/P2/P3 preserve explicit nulls', () => {
  const merged = mergeFakeBreakoutParams({
    tpLongMult: null,
    slLongMult: null,
    longFixedTp: 8,
    longFixedSl: 4,
    enableP2: true,
    p2TpLongMult: null,
    p2LongFixedTp: 6,
    p2SlLongMult: 3,
    p2LongFixedSl: null,
  });
  assert.equal(merged.tpLongMult, null);
  assert.equal(merged.slLongMult, null);
  assert.equal(merged.longFixedTp, 8);
  assert.equal(merged.p2TpLongMult, null);
  assert.equal(merged.p2LongFixedTp, 6);

  assert.equal(fakeBreakoutStrategyDefinition.validateParams(merged).valid, true);

  const fixedOnly = computeSignalTargets({
    direction: 'long',
    signalPrice: 100,
    atr: 5,
    params: { ...merged, tpLongMult: null, longFixedTp: 8, slLongMult: null, longFixedSl: 4 },
  });
  assert.ok(Math.abs(fixedOnly.tpPrice - 108) < 1e-9);
  assert.ok(Math.abs(fixedOnly.slPrice - 96) < 1e-9);
  assert.equal(fixedOnly.tpSource, 'fixed_pct');
  assert.equal(fixedOnly.slSource, 'fixed_pct');

  const bothFilled = computeSignalTargets({
    direction: 'long',
    signalPrice: 100,
    atr: 5,
    params: { ...merged, tpLongMult: 10, longFixedTp: 8, slLongMult: 2, longFixedSl: 4 },
  });
  assert.ok(Math.abs(bothFilled.tpPrice - 108) < 1e-9);
  assert.equal(bothFilled.tpSource, 'fixed_pct');

  const atrOnly = computeSignalTargets({
    direction: 'short',
    signalPrice: 100,
    atr: 2,
    params: { ...merged, tpShortMult: 5, shortFixedTp: null, slShortMult: 3, shortFixedSl: null },
  });
  assert.ok(Math.abs(atrOnly.tpPrice - 90) < 1e-9);
  assert.ok(Math.abs(atrOnly.slPrice - 106) < 1e-9);
  assert.equal(atrOnly.tpSource, 'atr_mult');
  assert.equal(atrOnly.slSource, 'atr_mult');

  // Stage-specific P2 & P3 target evaluation independence
  const p2Atr = computeSignalTargets({
    direction: 'long',
    signalPrice: 200,
    atr: 4,
    stage: 2,
    params: { ...merged, p2TpLongMult: 3, p2LongFixedTp: null, p2SlLongMult: 1, p2LongFixedSl: null },
  });
  assert.ok(Math.abs(p2Atr.tpPrice - 212) < 1e-9);
  assert.ok(Math.abs(p2Atr.slPrice - 196) < 1e-9);
  assert.equal(p2Atr.tpSource, 'atr_mult');

  // Validation error when both ATR and Fixed null in active P1
  const invalidP1 = fakeBreakoutStrategyDefinition.validateParams({
    ...merged,
    tpLongMult: null,
    longFixedTp: null,
  });
  assert.equal(invalidP1.valid, false);
  assert.ok(invalidP1.errors.some((e) => e.includes('P1') && e.includes('حد سود لانگ')));

  // Missing P2 target rejected ONLY when enableP2=true
  const invalidP2 = fakeBreakoutStrategyDefinition.validateParams({
    ...merged,
    enableP2: true,
    p2TpShortMult: null,
    p2ShortFixedTp: null,
  });
  assert.equal(invalidP2.valid, false);
  assert.ok(invalidP2.errors.some((e) => e.includes('P2') && e.includes('حد سود شورت')));

  const validWhenP2Off = fakeBreakoutStrategyDefinition.validateParams({
    ...merged,
    enableP2: false,
    p2TpShortMult: null,
    p2ShortFixedTp: null,
    p3TpLongMult: null,
    p3LongFixedTp: null,
  });
  assert.equal(validWhenP2Off.valid, true);

  // enableP3 without enableP2 rejected
  const p3WithoutP2 = fakeBreakoutStrategyDefinition.validateParams({
    ...merged,
    enableP2: false,
    enableP3: true,
  });
  assert.equal(p3WithoutP2.valid, false);
  assert.ok(p3WithoutP2.errors.some((e) => e.includes('P3') && e.includes('P2')));
});

test('Multi-stage P1->P2->P3: P1 TP stops immediately; P1 SL triggers P2; P2 SL triggers P3 with P2-relative direction', () => {
  const { bars, day2, baseParams } = buildP1EntrySetup();

  // Case A: P1 hits TP -> P2 and P3 NEVER open even when enabled
  const tpBars = [
    ...bars,
    makeBarAtTime(day2 + 1 * 3_600_000, 100, 115, 99, 112, 100),
  ];
  const tpRes = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: tpBars,
    params: { ...baseParams, enableP2: true, enableP3: true },
    account: makeAccount(),
  });
  assert.equal(tpRes.trades.length, 1);
  assert.equal(tpRes.trades[0].positionNumber, 1);
  assert.equal(tpRes.trades[0].exitReason, 'tp');
  assert.equal(tpRes.cycles.length, 1);
  assert.equal(tpRes.cycles[0].endReason, 'tp_hit');

  // Case B: P1 SL with enableP2=false stops immediately (backward parity)
  const p1SlBars = [
    ...bars,
    makeBarAtTime(day2 + 1 * 3_600_000, 100, 101, 94, 96, 100),
  ];
  const legacyRes = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: p1SlBars,
    params: { ...baseParams, enableP2: false, enableP3: false },
    account: makeAccount(),
  });
  assert.equal(legacyRes.trades.length, 1);
  assert.equal(legacyRes.trades[0].exitReason, 'sl');
  assert.equal(legacyRes.summary.fakeBreakoutStats?.multiStageEnabled, false);

  // Case C: P1 Long -> SL -> P2 opposite (Short) -> SL -> P3 same (Short, copies P2!) -> TP
  const slChainBars = [
    ...bars,
    makeBarAtTime(day2 + 1 * 3_600_000, 100, 101, 94, 96, 10),
    makeBarAtTime(day2 + 2 * 3_600_000, 96, 102, 95, 98, 10),
    makeBarAtTime(day2 + 3 * 3_600_000, 98, 99, 88, 89, 10),
  ];

  const chainRes = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: slChainBars,
    params: {
      ...baseParams,
      enableP2: true,
      p2DirectionMode: 'opposite',
      p2EntryTiming: 'immediate_on_sl',
      p2TpShortMult: null,
      p2SlShortMult: null,
      p2ShortFixedTp: 10,
      p2ShortFixedSl: 5,
      enableP3: true,
      p3DirectionMode: 'same',
      p3EntryTiming: 'immediate_on_sl',
      p3TpShortMult: null,
      p3SlShortMult: null,
      p3ShortFixedTp: 10,
      p3ShortFixedSl: 5,
    },
    account: makeAccount({ commissionPct: 0.1, slippagePct: 0.1 }),
  });

  assert.equal(chainRes.cycles.length, 1);
  assert.equal(chainRes.cycles[0].positionsOpened, 3);
  assert.equal(chainRes.cycles[0].endReason, 'tp_hit');
  assert.equal(chainRes.trades.length, 3);

  const [p1, p2, p3] = chainRes.trades;
  assert.equal(p1.positionNumber, 1);
  assert.equal(p1.direction, 'long');
  assert.equal(p1.exitReason, 'sl');
  assert.equal(p1.entryTriggerReason, 'initial_signal');

  assert.equal(p2.positionNumber, 2);
  assert.equal(p2.direction, 'short');
  assert.equal(p2.cycleId, p1.cycleId);
  assert.equal(p2.entryBarIdx, 7);
  assert.equal(p2.entryTriggerReason, 'sl_followup_immediate');
  assert.equal(p2.triggeredByTradeId, p1.id);
  assert.equal(p2.exitReason, 'sl');

  assert.equal(p3.positionNumber, 3);
  assert.equal(p3.direction, 'short');
  assert.equal(p3.cycleId, p1.cycleId);
  assert.equal(p3.entryBarIdx, 8);
  assert.equal(p3.entryTriggerReason, 'sl_followup_immediate');
  assert.equal(p3.triggeredByTradeId, p2.id);
  assert.equal(p3.exitReason, 'tp');

  assert.ok(p2.equityAtDecision < p1.equityAtDecision);
  assert.ok(p3.equityAtDecision < p2.equityAtDecision);
  assert.equal(chainRes.summary.fakeBreakoutStats?.multiStageEnabled, true);
  assert.equal(chainRes.summary.fakeBreakoutStats?.p1Count, 1);
  assert.equal(chainRes.summary.fakeBreakoutStats?.p2Count, 1);
  assert.equal(chainRes.summary.fakeBreakoutStats?.p3Count, 1);
  assert.equal(chainRes.summary.fakeBreakoutStats?.p3TpCount, 1);
});

test('Multi-stage timing next_candle_open vs immediate_on_sl + no_next_bar safety at series end', () => {
  const { bars, day2, baseParams } = buildP1EntrySetup();

  const mixedTimingBars = [
    ...bars,
    makeBarAtTime(day2 + 1 * 3_600_000, 100, 101, 94, 95.5, 100),
    makeBarAtTime(day2 + 2 * 3_600_000, 96, 97, 90, 92, 100),
    makeBarAtTime(day2 + 3 * 3_600_000, 92, 93, 81, 83, 100),
  ];

  const mixedRes = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: mixedTimingBars,
    params: {
      ...baseParams,
      enableP2: true,
      p2DirectionMode: 'same',
      p2EntryTiming: 'next_candle_open',
      p2TpLongMult: null,
      p2SlLongMult: null,
      p2LongFixedTp: 10,
      p2LongFixedSl: 5,
      enableP3: true,
      p3DirectionMode: 'opposite',
      p3EntryTiming: 'immediate_on_sl',
      p3TpShortMult: null,
      p3SlShortMult: null,
      p3ShortFixedTp: 10,
      p3ShortFixedSl: 5,
    },
    account: makeAccount(),
  });

  assert.equal(mixedRes.trades.length, 3);
  const [t1, t2, t3] = mixedRes.trades;
  assert.equal(t1.exitBarIdx, 7);
  assert.equal(t2.entryBarIdx, 8);
  assert.equal(t2.entryPrice, 96);
  assert.equal(t2.entryTriggerReason, 'sl_followup_next_candle');
  assert.ok(Math.abs(t2.tpPrice - 96 * 1.1) < 1e-9);
  assert.ok(Math.abs(t2.slPrice - 96 * 0.95) < 1e-9);
  assert.equal(t2.exitBarIdx, 8);

  assert.equal(t3.entryBarIdx, 8);
  assert.equal(t3.direction, 'short');
  assert.ok(Math.abs(t3.entryPrice - 96 * 0.95) < 1e-9);
  assert.equal(t3.entryTriggerReason, 'sl_followup_immediate');
  assert.equal(t3.exitBarIdx, 9);
  assert.equal(t3.exitReason, 'tp');

  // If P1 hits SL on last candle with p2EntryTiming='next_candle_open', refuses synthetic candle
  const endSlBars = [
    ...bars,
    makeBarAtTime(day2 + 1 * 3_600_000, 100, 101, 94, 95.5, 100),
  ];
  const endRes = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: endSlBars,
    params: {
      ...baseParams,
      enableP2: true,
      p2EntryTiming: 'next_candle_open',
      p2TpLongMult: null,
      p2SlLongMult: null,
      p2LongFixedTp: 10,
      p2LongFixedSl: 5,
    },
    account: makeAccount(),
  });
  assert.equal(endRes.trades.length, 1);
  assert.equal(endRes.cycles[0].endReason, 'no_next_bar');
});

test('Auxiliary Fake Breakout exit and net_tv cycle reversal NEVER trigger next stage (P2/P3)', () => {
  const { primary1h, aux15m } = buildMultiTfScenario();

  const auxExitRes = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'BTCUSDT',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: primary1h,
    auxCandles: aux15m,
    params: makeParams({
      atrPeriod: 3,
      rsiPeriod: 3,
      avgVolPeriod: 3,
      rsiLongThreshold: 90,
      volMultLong: 0.2,
      breakAtrMultiplierLong: 0.8,
      breakAtrMultiplierShort: 1.2,
      tpLongMult: 30,
      slLongMult: 30,
      enableP2: true,
      p2DirectionMode: 'opposite',
      p2EntryTiming: 'immediate_on_sl',
      enableP3: true,
      enableAuxExit: true,
      auxTimeframe: '15m',
      auxExitPolicy: 'opposite_only',
      auxAtrPeriod: 3,
      auxRsiPeriod: 3,
      auxAvgVolPeriod: 3,
      auxRsiShortThreshold: 5,
      auxVolMultShort: 0.2,
      auxBreakAtrMultiplierLong: 0.1,
      auxBreakAtrMultiplierShort: 0.1,
    }),
    account: makeAccount(),
  });

  assert.equal(auxExitRes.trades.length, 1);
  assert.equal(auxExitRes.trades[0].exitReason, 'aux_fake_breakout');
  assert.equal(auxExitRes.cycles.length, 1);
  assert.equal(auxExitRes.cycles[0].endReason, 'aux_fake_breakout');

  // Reversal under net_tv also NEVER opens P2
  const { bars, day2, baseParams } = buildP1EntrySetup();
  const reversalBars = [
    ...bars,
    // Bar 7: enters Long @ 100 (TP=150, SL=50), then spikes above PDH=110 (high=114) and closes <= 110 (109) -> Short primary signal!
    makeBarAtTime(day2 + 1 * 3_600_000, 100, 114, 99, 109, 950),
    // Bar 8: opens @ 109 -> reverses Long P1 as reversed_by_cycle and opens new Short P1 cycle!
    makeBarAtTime(day2 + 2 * 3_600_000, 109, 110, 95, 96, 100),
  ];
  const revRes = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: reversalBars,
    params: {
      ...baseParams,
      rsiShortThreshold: 5,
      volMultShort: 0.2,
      breakAtrMultiplierShort: 0.2,
      longFixedTp: 50,
      longFixedSl: 50,
      shortFixedTp: 10,
      shortFixedSl: 5,
      enableP2: true,
      enableP3: true,
    },
    account: makeAccount({ executionMode: 'net_tv' }),
  });
  assert.equal(revRes.trades.length, 2);
  assert.equal(revRes.trades[0].exitReason, 'reversed_by_cycle');
  assert.equal(revRes.trades[1].positionNumber, 1);
  assert.equal(revRes.trades[1].direction, 'short');
});

test('Zero-lookahead on immediate_on_sl: P2 opens on sub-bar k SL and starts checking causally from sub-bar k+1 only', () => {
  const day1 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const day2 = Date.UTC(2026, 0, 2, 0, 0, 0);
  const step1h = 3_600_000;
  const step15m = 900_000;

  const primary: Candle[] = [];
  const subBars: Candle[] = [];
  for (let h = 0; h < 6; h++) {
    const o = 104;
    const hi = h === 2 ? 110 : 106;
    const lo = h === 4 ? 100 : 102;
    const c = 104;
    primary.push(makeBarAtTime(day1 + h * step1h, o, hi, lo, c, 100, 'complete', step1h));
    for (let q = 0; q < 4; q++) {
      subBars.push(
        makeBarAtTime(
          day1 + h * step1h + q * step15m,
          o,
          q === 1 ? hi : 105,
          q === 2 ? lo : 103,
          c,
          25,
          'complete',
          step15m
        )
      );
    }
  }
  primary.push(makeBarAtTime(day2, 104, 105, 94, 101, 900, 'complete', step1h));
  for (let q = 0; q < 4; q++) {
    subBars.push(
      makeBarAtTime(
        day2 + q * step15m,
        104,
        105,
        q === 1 ? 94 : 100,
        101,
        225,
        'complete',
        step15m
      )
    );
  }
  // Hour 1 of Day 2: P1 enters Long @ 100 (SL=95).
  // Sub-bar 0 hits P1 SL=95 (with high=105 on the SAME sub-bar 0 -> must NOT hit P2 SL on sub-bar 0).
  // Sub-bar 1 drops to 89 -> hits P2 Short TP=90.25 causally!
  primary.push(makeBarAtTime(day2 + step1h, 100, 105, 89, 90, 200, 'complete', step1h));
  subBars.push(makeBarAtTime(day2 + step1h + 0 * step15m, 100, 105, 93, 94, 50, 'complete', step15m));
  subBars.push(makeBarAtTime(day2 + step1h + 1 * step15m, 94, 94.5, 89, 90, 50, 'complete', step15m));
  subBars.push(makeBarAtTime(day2 + step1h + 2 * step15m, 90, 91, 89.5, 90.5, 50, 'complete', step15m));
  subBars.push(makeBarAtTime(day2 + step1h + 3 * step15m, 90.5, 91, 90, 90.2, 50, 'complete', step15m));

  // Case A (OHLC-only): P2 opens immediately at Bar 7 closeTime and CANNOT close on the same OHLC Bar 7
  // even though Bar 7 high=105/low=89 exceeds P2's TP/SL; it closes causally on Bar 8.
  const ohlcBars = [
    ...primary,
    makeBarAtTime(day2 + 2 * step1h, 90, 91, 88, 89, 10, 'complete', step1h),
  ];
  const ohlcRes = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: ohlcBars,
    params: makeParams({
      atrPeriod: 3,
      rsiPeriod: 3,
      avgVolPeriod: 3,
      rsiLongThreshold: 95,
      volMultLong: 0.2,
      tpLongMult: null,
      slLongMult: null,
      longFixedTp: 10,
      longFixedSl: 5,
      enableP2: true,
      p2DirectionMode: 'opposite',
      p2EntryTiming: 'immediate_on_sl',
      p2TpShortMult: null,
      p2SlShortMult: null,
      p2ShortFixedTp: 5,
      p2ShortFixedSl: 5,
      enableAuxExit: false,
    }),
    account: makeAccount(),
  });
  assert.equal(ohlcRes.trades.length, 2);
  assert.equal(ohlcRes.trades[1].entryBarIdx, 7);
  assert.equal(ohlcRes.trades[1].exitBarIdx, 8);
  assert.equal(ohlcRes.trades[1].exitReason, 'tp');

  // Case B (Causal sub-bars): Sub-bar 0 hits P1 SL=95 (with high=105 on sub-bar 0 -> ignored for P2!),
  // and Sub-bar 1 drops to 89 -> hits P2 Short TP=90.25 causally at sub-bar 1 close!
  const res = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: primary,
    auxCandles: subBars,
    params: makeParams({
      atrPeriod: 3,
      rsiPeriod: 3,
      avgVolPeriod: 3,
      rsiLongThreshold: 95,
      volMultLong: 0.2,
      tpLongMult: null,
      slLongMult: null,
      longFixedTp: 10,
      longFixedSl: 5,
      enableP2: true,
      p2DirectionMode: 'opposite',
      p2EntryTiming: 'immediate_on_sl',
      p2TpShortMult: null,
      p2SlShortMult: null,
      p2ShortFixedTp: 5,
      p2ShortFixedSl: 5,
      enableAuxExit: true,
      auxTimeframe: '15m',
      auxAtrPeriod: 3,
      auxRsiPeriod: 3,
      auxAvgVolPeriod: 3,
      auxBreakAtrMultiplierLong: 50,
      auxBreakAtrMultiplierShort: 50,
    }),
    account: makeAccount(),
  });

  assert.equal(res.trades.length, 2);
  const [p1, p2] = res.trades;
  assert.equal(p1.exitReason, 'sl');
  assert.equal(p1.exitTimeMs, subBars[subBars.length - 4].closeTime);
  assert.equal(p2.direction, 'short');
  assert.equal(p2.entryTimeMs, subBars[subBars.length - 4].closeTime);
  assert.equal(p2.exitReason, 'tp');
  assert.equal(p2.exitTimeMs, subBars[subBars.length - 3].closeTime);
});

test('Ambiguous TP+SL bar resolution on P1 triggers P2 only under conservative_sl', () => {
  const { bars, day2, baseParams } = buildP1EntrySetup();
  // Low volume (10) on Bar 7 ensures Bar 7 does not open a second Primary break signal
  const ambigBars = [
    ...bars,
    makeBarAtTime(day2 + 1 * 3_600_000, 100, 112, 93, 105, 10),
    makeBarAtTime(day2 + 2 * 3_600_000, 95, 95.5, 84, 85, 10),
  ];

  const slFirst = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: ambigBars,
    params: {
      ...baseParams,
      enableP2: true,
      p2DirectionMode: 'opposite',
      p2EntryTiming: 'immediate_on_sl',
      p2TpShortMult: null,
      p2SlShortMult: null,
      p2ShortFixedTp: 10,
      p2ShortFixedSl: 5,
    },
    account: makeAccount({ ambiguousBarPolicy: 'conservative_sl' }),
  });
  assert.equal(slFirst.trades.length, 2);
  assert.equal(slFirst.trades[0].exitReason, 'sl');
  assert.equal(slFirst.trades[1].positionNumber, 2);
  assert.equal(slFirst.trades[1].exitReason, 'tp');

  const tpFirst = runFakeBreakoutBacktest({
    datasetId: 'ds',
    symbol: 'TEST',
    exchange: 'binance',
    marketType: 'spot',
    timeframe: '1h',
    candles: ambigBars,
    params: {
      ...baseParams,
      enableP2: true,
      p2DirectionMode: 'opposite',
      p2EntryTiming: 'immediate_on_sl',
    },
    account: makeAccount({ ambiguousBarPolicy: 'optimistic_tp' }),
  });
  assert.equal(tpFirst.trades.length, 1);
  assert.equal(tpFirst.trades[0].exitReason, 'tp');
});


