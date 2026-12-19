import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle } from '../../types/market';
import { buildFeatureMatrix } from './features';
import {
  backtestStrategySpec,
  buildCandidateChartOverlay,
  describeStrategySpecFa,
  validateStrategySpec,
} from './evaluator';
import { classifyCandidateStatus, evaluateCandidateMetrics } from './scoring';
import { diagnoseCandidate } from './diagnostics';
import {
  computeSpecFingerprint,
  createPrng,
  generateArchetypeCandidate,
  generateDiversePopulation,
} from './generator';
import { crossoverSpecs, mutateCandidateSpec } from './evolver';

function makeSyntheticCandles(count: number, withOrderflow = true, seed = 42): Candle[] {
  const rng = createPrng(seed);
  const candles: Candle[] = [];
  let price = 60_000;
  const startMs = Date.UTC(2025, 0, 1, 0, 0, 0);
  const stepMs = 15 * 60_000;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 28) * 0.0022;
    const ret = wave + (rng() - 0.5) * 0.011;
    const open = price;
    const close = Math.max(100, open * (1 + ret));
    const wickUp = Math.abs(rng() * 0.004) * open;
    const wickDn = Math.abs(rng() * 0.004) * open;
    const high = Math.max(open, close) + wickUp;
    const low = Math.min(open, close) - wickDn;
    const volume = 100 + rng() * 250;
    const quoteVolume = volume * close;
    const takerBuyQuoteVolume = quoteVolume * (0.35 + rng() * 0.3 + (close > open ? 0.08 : -0.08));
    candles.push({
      openTime: startMs + i * stepMs,
      closeTime: startMs + (i + 1) * stepMs - 1,
      open,
      high,
      low,
      close,
      volume,
      quoteVolume: withOrderflow ? quoteVolume : null,
      tradesCount: withOrderflow ? Math.round(50 + rng() * 200) : null,
      takerBuyBaseVolume: withOrderflow ? takerBuyQuoteVolume / close : null,
      takerBuyQuoteVolume: withOrderflow ? Math.max(0, Math.min(quoteVolume, takerBuyQuoteVolume)) : null,
      status: 'complete',
    });
    price = close;
  }
  return candles;
}

test('feature matrix is strictly causal (future mutation invariance)', () => {
  const base = makeSyntheticCandles(260, true, 77);
  const mutated = base.map((c, idx) =>
    idx >= 180
      ? { ...c, open: c.open * 1.4, high: c.high * 1.6, low: c.low * 0.7, close: c.close * 1.5, volume: c.volume * 9 }
      : { ...c }
  );
  const fmA = buildFeatureMatrix(base, { dataTier: 'orderflow_native' });
  const fmB = buildFeatureMatrix(mutated, { dataTier: 'orderflow_native' });

  for (let t = 0; t < 180; t++) {
    assert.equal(fmA.values.emaFastSlowPct[t], fmB.values.emaFastSlowPct[t]);
    assert.equal(fmA.values.rsi14[t], fmB.values.rsi14[t]);
    assert.equal(fmA.values.zScoreClose20[t], fmB.values.zScoreClose20[t]);
    assert.equal(fmA.values.atrPercentile[t], fmB.values.atrPercentile[t]);
    assert.equal(fmA.values.pathEfficiency24[t], fmB.values.pathEfficiency24[t]);
    assert.equal(fmA.values.takerImbalanceZ20[t], fmB.values.takerImbalanceZ20[t]);
    assert.equal(fmA.volRegime[t], fmB.volRegime[t]);
  }
});

test('orderflow_imbalance spec is strictly blocked on ohlcv_only (never substitutes CLV)', () => {
  const ohlcvCandles = makeSyntheticCandles(260, false, 19);
  const draft = generateArchetypeCandidate({
    archetype: 'orderflow_imbalance',
    seed: 101,
    feeBpsPerSide: 4,
    slippageBpsPerSide: 2,
    allowOrderflow: true,
  });
  const res = backtestStrategySpec({
    candles: ohlcvCandles,
    spec: draft.spec,
    dataTier: 'ohlcv_only',
  });
  assert.ok(res.blockedReason !== null && res.blockedReason.length > 10);
  assert.equal(res.trades.length, 0);
});

test('validateStrategySpec rejects unsafe or malformed specs', () => {
  const bad1 = validateStrategySpec({ schemaVersion: 1, name: 'x', unknown: true });
  assert.equal(bad1.valid, false);

  const good = generateArchetypeCandidate({
    archetype: 'trend_continuation',
    seed: 12,
    feeBpsPerSide: 4,
    slippageBpsPerSide: 2,
    allowOrderflow: false,
  });
  assert.equal(validateStrategySpec(good.spec).valid, true);

  const badFeature = JSON.parse(JSON.stringify(good.spec));
  badFeature.longEntry = { type: 'leaf', feature: 'eval("hack")', op: 'gt', value: 1 };
  assert.equal(validateStrategySpec(badFeature).valid, false);

  const badExit = JSON.parse(JSON.stringify(good.spec));
  badExit.longExit = {
    tpAtrMult: null,
    slAtrMult: null,
    tpPct: null,
    slPct: null,
    trailingAtrMult: null,
    trailingActivateAtrMult: null,
    maxHoldBars: null,
    conditionalExit: null,
  };
  assert.equal(validateStrategySpec(badExit).valid, false);
});

test('backtest & evaluation are 100% deterministic', () => {
  const candles = makeSyntheticCandles(400, true, 99);
  const draft = generateArchetypeCandidate({
    archetype: 'breakout_expansion',
    seed: 55,
    feeBpsPerSide: 4,
    slippageBpsPerSide: 2,
    allowOrderflow: true,
  });
  const m1 = evaluateCandidateMetrics({
    candles,
    spec: draft.spec,
    datasetId: 'ds_test',
    symbol: 'BTCUSDT',
    timeframe: '15m',
    dataTier: 'orderflow_native',
    splitSegment: 'discovery',
    includeStressAndSensitivity: true,
  });
  const m2 = evaluateCandidateMetrics({
    candles,
    spec: draft.spec,
    datasetId: 'ds_test',
    symbol: 'BTCUSDT',
    timeframe: '15m',
    dataTier: 'orderflow_native',
    splitSegment: 'discovery',
    includeStressAndSensitivity: true,
  });
  assert.equal(m1.finalEquity, m2.finalEquity);
  assert.equal(m1.tradeCount, m2.tradeCount);
  assert.equal(m1.compositeScore, m2.compositeScore);
  assert.equal(m1.costStress.length, 3);
  assert.ok(m1.paramSensitivity && m1.paramSensitivity.testedVariants === 4);
});

test('synthetic_test datasets can NEVER be classified as validated', () => {
  const candles = makeSyntheticCandles(400, true, 33);
  const draft = generateArchetypeCandidate({
    archetype: 'mean_reversion_zscore',
    seed: 33,
    feeBpsPerSide: 1,
    slippageBpsPerSide: 0,
    allowOrderflow: true,
  });
  const metrics = evaluateCandidateMetrics({
    candles,
    spec: draft.spec,
    datasetId: 'sim',
    symbol: 'BTCUSDT',
    timeframe: '15m',
    dataTier: 'synthetic_test',
    splitSegment: 'discovery',
  });
  const fakeStrong = {
    ...metrics,
    tradeCount: 40,
    netReturnPct: 18,
    profitFactor: 1.8,
    expectancyR: 0.35,
    maxDrawdownPct: 6,
    blockStabilityPct: 100,
  };
  const cls = classifyCandidateStatus({
    dataTier: 'synthetic_test',
    discovery: fakeStrong,
    validation: { ...fakeStrong, splitSegment: 'validation', netReturnPct: 12 },
    crossDataset: [],
  });
  assert.notEqual(cls.status, 'validated');
  assert.equal(cls.status, 'needs_more_testing');
});

test('generator produces diverse distinct archetypes with valid schemas', () => {
  const pop = generateDiversePopulation({
    count: 6,
    seed: 2026,
    feeBpsPerSide: 4,
    slippageBpsPerSide: 2,
    allowOrderflow: true,
  });
  assert.equal(pop.length, 6);
  const distinctArchetypes = new Set(pop.map((p) => p.archetype));
  const distinctFps = new Set(pop.map((p) => computeSpecFingerprint(p.spec)));
  assert.equal(distinctArchetypes.size, 6);
  assert.equal(distinctFps.size, 6);
  for (const item of pop) {
    assert.equal(validateStrategySpec(item.spec).valid, true);
  }
});

test('evolver applies targeted structural mutations and valid crossover', () => {
  const pop = generateDiversePopulation({
    count: 2,
    seed: 88,
    feeBpsPerSide: 4,
    slippageBpsPerSide: 2,
    allowOrderflow: true,
  });
  const parent = pop[0];
  const mutLong = mutateCandidateSpec({
    parentSpec: parent.spec,
    parentName: parent.name,
    generation: 2,
    seed: 91,
    allowOrderflow: true,
    diagnosis: {
      strengths: [],
      weaknesses: [
        {
          code: 'long_underperforming',
          severity: 'medium',
          label: 'Long weak',
          evidence: 'test',
          suggestedMutation: 'short_only',
        },
      ],
      summary: 'test',
      recommendedAction: 'evolve',
    },
  });
  assert.equal(mutLong.spec.directionMode, 'short_only');
  assert.equal(validateStrategySpec(mutLong.spec).valid, true);
  assert.ok(mutLong.diffSummary.includes('short_only'));

  const child = crossoverSpecs({
    parentA: pop[0].spec,
    parentB: pop[1].spec,
    generation: 2,
    seed: 95,
  });
  assert.equal(child.origin, 'local_crossover');
  assert.equal(validateStrategySpec(child.spec).valid, true);

  const faDesc = describeStrategySpecFa(child.spec);
  assert.ok(faDesc.longEntryText.length > 0);
  assert.ok(faDesc.sizingText.length > 0);

  const overlay = buildCandidateChartOverlay({
    candidateId: 'cand_1',
    candidateName: child.name,
    symbol: 'BTCUSDT',
    timeframe: '15m',
    trades: [],
  });
  assert.equal(overlay.strategyId, 'discovery_cand_1');
  assert.equal(overlay.visible, true);

  const diag = diagnoseCandidate({
    discovery: evaluateCandidateMetrics({
      candles: makeSyntheticCandles(200, true, 12),
      spec: pop[0].spec,
      datasetId: 'ds',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      dataTier: 'orderflow_native',
      splitSegment: 'discovery',
    }),
  });
  assert.ok(diag.summary.length > 0);
});
