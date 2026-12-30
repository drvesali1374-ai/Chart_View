import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle } from '../../types/market';
import type { PromotedStrategy } from '../../types/discovery';
import { DEFAULT_ACCOUNT_CONFIG } from './trendStagedStrategy';
import { createPrng, generateArchetypeCandidate } from '../discovery/generator';
import {
  executeRegisteredStrategy,
  getStrategyDefinition,
  listRegisteredStrategies,
  syncPromotedStrategies,
} from './registry';
import { runGeneralMultiStageOptimizationAsync } from './optimizer';
import { getPromotedStrategyId } from './promotedAdapter';

function makeCandles(count: number, seed = 21): Candle[] {
  const rng = createPrng(seed);
  const out: Candle[] = [];
  let price = 100;
  const startMs = Date.UTC(2025, 4, 1, 0, 0, 0);
  const stepMs = 15 * 60_000;
  for (let i = 0; i < count; i++) {
    const drift = Math.sin(i / 20) * 0.005 + (rng() - 0.5) * 0.015;
    const open = price;
    const close = Math.max(10, open * (1 + drift));
    const high = Math.max(open, close) * (1 + rng() * 0.005);
    const low = Math.min(open, close) * (1 - rng() * 0.005);
    const volume = 300 + rng() * 800;
    const qv = volume * close;
    const buy = qv * (0.4 + rng() * 0.25);
    out.push({
      openTime: startMs + i * stepMs,
      closeTime: startMs + (i + 1) * stepMs - 1,
      open,
      high,
      low,
      close,
      volume,
      quoteVolume: qv,
      tradesCount: 80,
      takerBuyBaseVolume: buy / close,
      takerBuyQuoteVolume: buy,
      status: 'complete',
    });
    price = close;
  }
  return out;
}

function makeFakePromoted(): PromotedStrategy {
  const draft = generateArchetypeCandidate({
    archetype: 'failed_breakout_reversion',
    seed: 99,
    feeBpsPerSide: 4,
    slippageBpsPerSide: 2,
    allowOrderflow: false,
  });
  return {
    id: 'prom_test_v2',
    candidateId: 'cand_test_v2',
    name: 'HTF Reclaim Test',
    archetype: draft.archetype,
    description: draft.hypothesis,
    spec: draft.spec,
    sourceDatasetId: 'ds_test',
    sourceTimeframe: '15m',
    sourceDataTier: 'orderflow_native',
    validationSnapshot: null,
    status: 'active',
    promotedAt: Date.now(),
  };
}

test('Promoted strategies register into Strategy Registry without modifying built-in strategies', () => {
  const promoted = makeFakePromoted();
  syncPromotedStrategies([promoted]);

  const list = listRegisteredStrategies();
  const promotedId = getPromotedStrategyId(promoted.id);
  assert.ok(list.some((s) => s.id === 'trend_staged_v1'));
  assert.ok(list.some((s) => s.id === 'fake_breakout_v1'));
  assert.ok(list.some((s) => s.id === promotedId));

  const def = getStrategyDefinition(promotedId);
  assert.equal(def.isPromoted, true);
  assert.ok(def.parameterSchema.some((p) => p.key === 'longTpMode'));
  assert.ok(def.parameterSchema.some((p) => p.key === 'longBreakevenAtr'));

  const candles = makeCandles(360, 12);
  const bt = executeRegisteredStrategy({
    strategyId: promotedId,
    datasetId: 'ds_test',
    symbol: 'TESTUSDT',
    exchange: 'binance',
    marketType: 'futures',
    timeframe: '15m',
    candles,
    params: def.defaultParams,
    account: DEFAULT_ACCOUNT_CONFIG,
  });
  assert.equal(bt.strategyId, promotedId);
  assert.equal(bt.candlesCount, candles.length);

  syncPromotedStrategies([]);
});

test('General Multi-Stage Optimizer supports trend_staged_v1, fake_breakout_v1, and promoted strategies', async () => {
  const candles = makeCandles(420, 77);
  const promoted = makeFakePromoted();
  syncPromotedStrategies([promoted]);
  const promotedId = getPromotedStrategyId(promoted.id);

  for (const strategyId of ['trend_staged_v1', 'fake_breakout_v1', promotedId]) {
    const def = getStrategyDefinition(strategyId);
    const groups = Array.from(new Set(def.parameterSchema.map((f) => f.group))).slice(0, 3);
    const run = await runGeneralMultiStageOptimizationAsync({
      strategyId,
      datasetId: 'ds_test',
      symbol: 'TESTUSDT',
      exchange: 'binance',
      marketType: 'futures',
      timeframe: '15m',
      candles,
      baseParams: def.defaultParams,
      account: DEFAULT_ACCOUNT_CONFIG,
      selectedGroups: groups,
      objective: 'balanced_stability',
      maxEvaluationsBudget: 35,
    });

    assert.equal(run.strategyId, strategyId);
    assert.ok(run.evaluationsCount >= 1);
    assert.equal(run.paretoHighlights.length, 3);
    assert.ok(run.topCandidates.length >= 1);
    assert.ok(run.topCandidates[0].validationSummary !== null);
  }

  syncPromotedStrategies([]);
});
