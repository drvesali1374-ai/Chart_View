import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle } from '../../types/market';
import {
  computeCausalAtrTertiles,
  computeClv,
  computePathEfficiency,
  computePriorWindowMedian,
  computePriorWindowQuantile,
  computeTakerImbalance,
  computeWilderAtr,
} from './features';
import {
  computeEffectiveSampleSize,
  computeSpearmanRankIc,
  runEventStudy,
} from './eventStudy';
import { generateNullMarketCandles, runNullMarketSuite } from './nullMarket';
import { runR7ANoTradeFilter, runR7BExitDiagnostic } from './r7Diagnostics';

test('Anti-Lookahead Proof: mutating candles > K causes ZERO changes to causal features <= K', () => {
  const base = generateNullMarketCandles({
    seed: 777,
    mode: 'volatility_clustered_rw',
    bars: 400,
    timeframe: '15m',
  });
  const k = 220;
  const mutated: Candle[] = base.map((c, idx) =>
    idx <= k
      ? { ...c }
      : {
          ...c,
          open: c.open * 4.5,
          high: c.high * 6.0,
          low: c.low * 0.2,
          close: c.close * 3.8,
          volume: c.volume * 50,
          quoteVolume: (c.quoteVolume ?? 1) * 50,
          tradesCount: (c.tradesCount ?? 1) * 20,
          takerBuyQuoteVolume: (c.quoteVolume ?? 1) * 49,
        }
  );

  const atrBase = computeWilderAtr(base, 48);
  const atrMut = computeWilderAtr(mutated, 48);
  const tertBase = computeCausalAtrTertiles(atrBase, 96);
  const tertMut = computeCausalAtrTertiles(atrMut, 96);

  const imbBase = base.map(computeTakerImbalance);
  const imbMut = mutated.map(computeTakerImbalance);

  for (let i = 0; i <= k; i++) {
    assert.equal(atrBase[i], atrMut[i], `ATR(48) leaked future at index ${i}`);
    assert.equal(tertBase[i], tertMut[i], `Volatility tertile leaked future at index ${i}`);
    assert.equal(computeClv(base[i]), computeClv(mutated[i]));
    assert.equal(imbBase[i], imbMut[i]);
    if (i >= 96) {
      assert.equal(
        computePriorWindowMedian(imbBase, i, 96),
        computePriorWindowMedian(imbMut, i, 96)
      );
      assert.equal(
        computePriorWindowQuantile(imbBase, i, 96, 0.8),
        computePriorWindowQuantile(imbMut, i, 96, 0.8)
      );
      assert.equal(computePathEfficiency(base, i, 12), computePathEfficiency(mutated, i, 12));
    }
  }
});

test('N_eff cooldown and Spearman Rank IC calculate accurately', () => {
  // Overlapping cluster [10, 11, 12, 13, 22, 23, 35] with h = 12 -> accepts 10, 22, 35
  assert.equal(computeEffectiveSampleSize([10, 11, 12, 13, 22, 23, 35], 12), 3);
  assert.equal(computeEffectiveSampleSize([], 12), 0);

  const xs = Array.from({ length: 30 }, (_, i) => i);
  const ys = Array.from({ length: 30 }, (_, i) => i * 2 + 5);
  assert.equal(computeSpearmanRankIc(xs, ys), 1);

  const ysInv = Array.from({ length: 30 }, (_, i) => -i * 3);
  assert.equal(computeSpearmanRankIc(xs, ysInv), -1);
});

test('R1 strictly refuses missing or partial takerBuyQuoteVolume and NEVER substitutes CLV', () => {
  const full = generateNullMarketCandles({
    seed: 12,
    mode: 'random_walk',
    bars: 500,
    timeframe: '15m',
  });

  // Missing completely
  const missing = full.map((c) => ({ ...c, takerBuyQuoteVolume: null }));
  const resMissing = runEventStudy({
    familyId: 'R1_taker_flow',
    candles: missing,
    timeframe: '15m',
    splitSegment: 'discovery',
    exchange: 'bybit',
  });
  assert.equal(resMissing.decision, 'BLOCKED');
  assert.ok(resMissing.failureReasons.includes('missing_orderflow_fields'));
  assert.equal(resMissing.groups.length, 0);

  // Partial (1 null bar)
  const partial = full.map((c, idx) => (idx === 100 ? { ...c, takerBuyQuoteVolume: null } : c));
  const resPartial = runEventStudy({
    familyId: 'R1_taker_flow',
    candles: partial,
    timeframe: '15m',
    splitSegment: 'discovery',
    exchange: 'binance',
  });
  assert.equal(resPartial.decision, 'BLOCKED');
  assert.ok(resPartial.failureReasons.includes('partial_orderflow_fields'));
});

test('R2 explicitly degrades activityProxy to volume when tradesCount is missing', () => {
  const candles = generateNullMarketCandles({
    seed: 33,
    mode: 'volatility_clustered_rw',
    bars: 900,
    timeframe: '15m',
  }).map((c) => ({ ...c, tradesCount: null }));

  const res = runEventStudy({
    familyId: 'R2_compression',
    candles,
    timeframe: '15m',
    splitSegment: 'discovery',
    exchange: 'bybit',
    includeSensitivity: true,
  });
  assert.equal(res.diagnostics.activityProxy, 'volume');
  assert.ok(res.warnings.some((w) => w.includes('volume')));
  assert.ok(res.sensitivityChecks.length >= 2);
});

test('Synthetic test data tier is strictly capped and never receives research PASS', () => {
  const candles = generateNullMarketCandles({
    seed: 44,
    mode: 'random_walk',
    bars: 800,
    timeframe: '15m',
  });
  const res = runEventStudy({
    familyId: 'R3_path_efficiency',
    candles,
    timeframe: '15m',
    splitSegment: 'discovery',
    exchange: 'simulator',
  });
  assert.equal(res.dataTier, 'synthetic_test');
  assert.notEqual(res.decision, 'PASS');
  assert.ok(res.failureReasons.includes('synthetic_data_only'));
});

test('Null-Market two-mode calibration keeps directional false-PASS rate low and separates magnitude checks', () => {
  const report = runNullMarketSuite({
    timeframe: '15m',
    barsPerSeed: 1000,
    seeds: [101, 202, 303],
  });
  assert.equal(report.modes.length, 2);
  assert.equal(report.modes[0].mode, 'random_walk');
  assert.equal(report.modes[1].mode, 'volatility_clustered_rw');
  for (const mode of report.modes) {
    assert.ok(mode.directionalTotalChecks > 0);
    assert.ok(mode.magnitudeTotalChecks > 0);
    const rate = mode.directionalFalsePasses / mode.directionalTotalChecks;
    assert.ok(rate <= 0.15, `Unexpectedly high directional false-pass rate on ${mode.mode}: ${rate}`);
  }
});

test('R7-A tracks missed winners and R7-B displays counterfactual disclaimer + Funding sensitivity', () => {
  const candles = generateNullMarketCandles({
    seed: 55,
    mode: 'volatility_clustered_rw',
    bars: 1500,
    timeframe: '15m',
  });

  const r7a = runR7ANoTradeFilter({
    strategyId: 'trend_staged_v1',
    datasetId: 'syn_test',
    symbol: 'BTCUSDT',
    exchange: 'simulator',
    marketType: 'futures',
    timeframe: '15m',
    splitSegment: 'discovery',
    dataTier: 'synthetic_test',
    candles,
    feature: 'volTermRatio',
    operator: 'lte',
    threshold: 0.9,
  });
  assert.equal(r7a.initialTradesCount, r7a.keptTradesCount + r7a.removedTradesCount);
  assert.equal(r7a.fundingSensitivity.length, 4);
  assert.ok(r7a.warnings.some((w) => w.includes('Funding')));

  const r7b = runR7BExitDiagnostic({
    strategyId: 'fake_breakout_v1',
    datasetId: 'syn_test',
    symbol: 'BTCUSDT',
    exchange: 'simulator',
    marketType: 'futures',
    timeframe: '15m',
    splitSegment: 'discovery',
    dataTier: 'synthetic_test',
    candles,
  });
  assert.equal(r7b.banner, 'ارزیابی تشخیصی خلاف‌واقع خروج — نه بک‌تست کامل');
  assert.equal(r7b.variants.length, 4);
  assert.equal(r7b.variants[0].fundingSensitivity.length, 4);
});
