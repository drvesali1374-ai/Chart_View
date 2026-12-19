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
  computeBhFdrQValues,
  computeEffectiveSampleSize,
  computeSpearmanRankIc,
  runEventStudy,
  twoSidedNormalPValue,
} from './eventStudy';
import { runInteractionExplorer } from './discovery';
import { summarizeCrossDatasetResults } from './crossDataset';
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

test('BH-FDR q-values are monotonic, bounded [0,1], and preserve nulls', () => {
  assert.equal(twoSidedNormalPValue(0), 1);
  const p196 = twoSidedNormalPValue(1.96);
  assert.ok(p196 !== null && p196 > 0.045 && p196 < 0.055);
  assert.equal(twoSidedNormalPValue(Number.NaN), null);

  const raw = [0.005, null, 0.02, 0.04, 0.5];
  const qs = computeBhFdrQValues(raw);
  assert.equal(qs[1], null);
  assert.ok(qs[0] !== null && qs[2] !== null && qs[3] !== null && qs[4] !== null);
  assert.ok(qs[0]! <= qs[2]! && qs[2]! <= qs[3]! && qs[3]! <= qs[4]!);
  assert.ok(qs[0]! >= raw[0]! && qs[4]! <= 1);
});

test('Interaction Explorer freezes Discovery bins, blocks missing native takerImbalance, and never promotes synthetic data', () => {
  const full = generateNullMarketCandles({
    seed: 2026,
    mode: 'volatility_clustered_rw',
    bars: 1200,
    timeframe: '15m',
  });
  const disc = full.slice(0, 800);
  const val = full.slice(824, 1200);

  // Strict guard: missing takerBuyQuoteVolume blocks takerImbalance (never substitutes CLV)
  const blocked = runInteractionExplorer({
    discoveryCandles: disc.map((c) => ({ ...c, takerBuyQuoteVolume: null })),
    validationCandles: val.map((c) => ({ ...c, takerBuyQuoteVolume: null })),
    timeframe: '15m',
    dataTier: 'ohlcv_only',
    featureA: 'takerImbalance',
    featureB: 'volTermRatio',
    horizonBars: 12,
  });
  assert.equal(blocked.decision, 'BLOCKED');
  assert.ok(blocked.failureReasons.includes('missing_orderflow_fields'));
  assert.equal(blocked.cells.length, 0);

  // Anti-lookahead: mutating Validation MUST NOT change Discovery bin thresholds or Discovery cell means
  const resBase = runInteractionExplorer({
    discoveryCandles: disc,
    validationCandles: val,
    timeframe: '15m',
    dataTier: 'synthetic_test',
    featureA: 'clv',
    featureB: 'volTermRatio',
    horizonBars: 12,
  });
  const resMutVal = runInteractionExplorer({
    discoveryCandles: disc,
    validationCandles: val.map((c) => ({
      ...c,
      open: c.open * 3,
      high: c.high * 3.5,
      low: c.low * 2.5,
      close: c.close * 3.2,
    })),
    timeframe: '15m',
    dataTier: 'synthetic_test',
    featureA: 'clv',
    featureB: 'volTermRatio',
    horizonBars: 12,
  });
  assert.deepEqual(resBase.binsA, resMutVal.binsA);
  assert.deepEqual(resBase.binsB, resMutVal.binsB);
  assert.equal(resBase.cells.length, 9);
  for (let i = 0; i < resBase.cells.length; i++) {
    assert.equal(resBase.cells[i].meanReturnPct, resMutVal.cells[i].meanReturnPct);
    assert.equal(resBase.cells[i].nEvents, resMutVal.cells[i].nEvents);
  }
  assert.notEqual(resBase.decision, 'PASS');
  assert.ok(resBase.candidatesCount === 0, 'Synthetic data must not yield validated candidate cells');
  assert.ok(resBase.narrative.headlineFa.length > 0);
});

test('Cross-Dataset summary detects sign agreement and mixed-sign failures honestly', () => {
  const passSummary = summarizeCrossDatasetResults({
    sourceFamilyId: 'R4_post_shock',
    familyLabel: 'R4',
    targetGroupId: 'shock_up_strong',
    targetGroupLabel: 'شوک صعودی قوی',
    splitSegment: 'validation',
    entries: [
      {
        datasetId: 'ds_btc',
        symbol: 'BTCUSDT',
        exchange: 'binance',
        marketType: 'futures',
        timeframe: '15m',
        splitSegment: 'validation',
        dataTier: 'orderflow_native',
        decision: 'PASS',
        groupId: 'shock_up_strong',
        groupLabel: 'شوک صعودی قوی',
        directionBias: 'long',
        primaryHorizonBars: 12,
        nEvents: 40,
        nEff: 32,
        diffVsControlPct: 0.25,
        netAfter1xCostPct: 0.13,
        blockStabilityPct: 80,
        note: null,
      },
      {
        datasetId: 'ds_eth',
        symbol: 'ETHUSDT',
        exchange: 'binance',
        marketType: 'futures',
        timeframe: '15m',
        splitSegment: 'validation',
        dataTier: 'orderflow_native',
        decision: 'INCONCLUSIVE',
        groupId: 'shock_up_strong',
        groupLabel: 'شوک صعودی قوی',
        directionBias: 'long',
        primaryHorizonBars: 12,
        nEvents: 35,
        nEff: 28,
        diffVsControlPct: 0.14,
        netAfter1xCostPct: 0.02,
        blockStabilityPct: 67,
        note: null,
      },
    ],
  });
  assert.equal(passSummary.decision, 'PASS');
  assert.equal(passSummary.signAgreementPct, 100);
  assert.equal(passSummary.totalNEff, 60);

  const mixedSummary = summarizeCrossDatasetResults({
    sourceFamilyId: 'R4_post_shock',
    familyLabel: 'R4',
    targetGroupId: 'shock_up_strong',
    targetGroupLabel: 'شوک صعودی قوی',
    splitSegment: 'validation',
    entries: [
      {
        datasetId: 'ds_btc',
        symbol: 'BTCUSDT',
        exchange: 'binance',
        marketType: 'futures',
        timeframe: '15m',
        splitSegment: 'validation',
        dataTier: 'orderflow_native',
        decision: 'PASS',
        groupId: 'shock_up_strong',
        groupLabel: 'شوک صعودی قوی',
        directionBias: 'long',
        primaryHorizonBars: 12,
        nEvents: 40,
        nEff: 30,
        diffVsControlPct: 0.22,
        netAfter1xCostPct: 0.1,
        blockStabilityPct: 80,
        note: null,
      },
      {
        datasetId: 'ds_sol',
        symbol: 'SOLUSDT',
        exchange: 'binance',
        marketType: 'futures',
        timeframe: '15m',
        splitSegment: 'validation',
        dataTier: 'orderflow_native',
        decision: 'KILL',
        groupId: 'shock_up_strong',
        groupLabel: 'شوک صعودی قوی',
        directionBias: 'long',
        primaryHorizonBars: 12,
        nEvents: 42,
        nEff: 31,
        diffVsControlPct: -0.18,
        netAfter1xCostPct: -0.3,
        blockStabilityPct: 33,
        note: null,
      },
    ],
  });
  assert.equal(mixedSummary.decision, 'KILL');
  assert.ok(mixedSummary.failureReasons.includes('mixed_cross_dataset_sign'));
});

test('R7-A blocks takerImbalance on missing native fields and supports pathEfficiency/clv/shockBodyAtr; R7-B accepts custom exits', () => {
  const candles = generateNullMarketCandles({
    seed: 99,
    mode: 'volatility_clustered_rw',
    bars: 1200,
    timeframe: '15m',
  });

  const blocked = runR7ANoTradeFilter({
    strategyId: 'trend_staged_v1',
    datasetId: 'ohlcv_ds',
    symbol: 'BTCUSDT',
    exchange: 'bybit',
    marketType: 'futures',
    timeframe: '15m',
    splitSegment: 'discovery',
    dataTier: 'ohlcv_only',
    candles: candles.map((c) => ({ ...c, takerBuyQuoteVolume: null })),
    feature: 'takerImbalance',
    operator: 'gte',
    threshold: 0.1,
  });
  assert.equal(blocked.decision, 'BLOCKED');
  assert.ok(blocked.failureReasons.includes('missing_orderflow_fields'));

  for (const feat of ['pathEfficiency', 'clv', 'shockBodyAtr'] as const) {
    const res = runR7ANoTradeFilter({
      strategyId: 'fake_breakout_v1',
      datasetId: 'syn_ds',
      symbol: 'BTCUSDT',
      exchange: 'simulator',
      marketType: 'futures',
      timeframe: '15m',
      splitSegment: 'discovery',
      dataTier: 'synthetic_test',
      candles,
      feature: feat,
      operator: 'lte',
      threshold: 0.5,
    });
    assert.equal(res.initialTradesCount, res.keptTradesCount + res.removedTradesCount);
  }

  const r7bCustom = runR7BExitDiagnostic({
    strategyId: 'trend_staged_v1',
    datasetId: 'syn_ds',
    symbol: 'BTCUSDT',
    exchange: 'simulator',
    marketType: 'futures',
    timeframe: '15m',
    splitSegment: 'discovery',
    dataTier: 'synthetic_test',
    candles,
    customExits: [
      { id: 'c1', label: 'تست زمانی ۱۸', kind: 'time_stop', maxHoldBars: 18 },
      { id: 'c2', label: 'ATR 2.2/1.1', kind: 'atr_brackets', tpAtrMult: 2.2, slAtrMult: 1.1 },
    ],
  });
  assert.equal(r7bCustom.banner, 'ارزیابی تشخیصی خلاف‌واقع خروج — نه بک‌تست کامل');
  assert.equal(r7bCustom.variants.length, 6);
  assert.ok(r7bCustom.variants.some((v) => v.label === 'تست زمانی ۱۸'));
  assert.ok(r7bCustom.variants.some((v) => v.label === 'ATR 2.2/1.1'));
});

