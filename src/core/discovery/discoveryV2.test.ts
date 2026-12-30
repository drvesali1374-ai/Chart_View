import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Candle } from '../../types/market';
import type { ExitRuleSpec, StrategySpec } from '../../types/discovery';
import { buildCausalHtfFeatureSeries } from './htfLevels';
import { buildFeatureMatrix } from './features';
import {
  backtestStrategySpec,
  inferSlMode,
  inferTpMode,
  validateStrategySpec,
} from './evaluator';
import { optimizeCandidateTpSlPareto } from './tpSlOptimizer';
import { createPrng, generateArchetypeCandidate } from './generator';
import { CURRENT_SCHEMA_VERSION, closeDatabase, getDb } from '../../../server/db';
import {
  clearStorageCacheForTests,
  deleteOptimizationRun,
  exportFullBackup,
  importFullBackup,
  listOptimizationRuns,
  saveOptimizationRun,
  setStorageDataDirForTests,
} from '../../../server/storage';

function makeBase15mCandles(count: number, withOrderflow = true, seed = 101): Candle[] {
  const rng = createPrng(seed);
  const candles: Candle[] = [];
  let price = 2.2;
  const startMs = Date.UTC(2025, 2, 1, 0, 0, 0);
  const stepMs = 15 * 60_000;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 24) * 0.004 + Math.cos(i / 67) * 0.0025;
    const ret = wave + (rng() - 0.5) * 0.013;
    const open = price;
    const close = Math.max(0.1, open * (1 + ret));
    const wickUp = Math.abs(rng() * 0.005) * open;
    const wickDn = Math.abs(rng() * 0.005) * open;
    const high = Math.max(open, close) + wickUp;
    const low = Math.min(open, close) - wickDn;
    const volume = 500 + rng() * 1200 + (Math.abs(ret) > 0.007 ? 900 : 0);
    const quoteVolume = volume * close;
    const buyShare = Math.max(0.1, Math.min(0.9, 0.45 + (close - open) / Math.max(1e-9, high - low) * 0.25 + (rng() - 0.5) * 0.2));
    candles.push({
      openTime: startMs + i * stepMs,
      closeTime: startMs + (i + 1) * stepMs - 1,
      open,
      high,
      low,
      close,
      volume,
      quoteVolume: withOrderflow ? quoteVolume : null,
      tradesCount: withOrderflow ? Math.round(100 + rng() * 250) : null,
      takerBuyBaseVolume: withOrderflow ? volume * buyShare : null,
      takerBuyQuoteVolume: withOrderflow ? quoteVolume * buyShare : null,
      status: 'complete',
    });
    price = close;
  }
  return candles;
}

test('HTF S/R & Trend are strictly causal (prefix & forming-bar invariance)', () => {
  const base = makeBase15mCandles(480, true, 17);
  // Mutate future bars strictly after index 300 and append a forming bar inside index 301..
  const mutatedFuture = base.map((c, idx) =>
    idx >= 300
      ? {
          ...c,
          open: c.open * 1.9,
          high: c.high * 2.2,
          low: c.low * 0.4,
          close: c.close * 1.85,
          volume: c.volume * 12,
        }
      : { ...c }
  );

  const atrA = base.map((c) => Math.max(1e-6, (c.high - c.low) * 1.1));
  const atrB = mutatedFuture.map((c) => Math.max(1e-6, (c.high - c.low) * 1.1));
  const resA = buildCausalHtfFeatureSeries(base, '15m', atrA);
  const resB = buildCausalHtfFeatureSeries(mutatedFuture, '15m', atrB);

  for (let i = 0; i < 300; i++) {
    assert.equal(resA.values.htfTrend1h[i], resB.values.htfTrend1h[i]);
    assert.equal(resA.values.htfTrend4h[i], resB.values.htfTrend4h[i]);
    assert.equal(resA.values.htfDistToResAtr[i], resB.values.htfDistToResAtr[i]);
    assert.equal(resA.values.htfDistToSupAtr[i], resB.values.htfDistToSupAtr[i]);
    assert.equal(resA.values.htfRoomToLongAtr[i], resB.values.htfRoomToLongAtr[i]);
    assert.equal(resA.values.htfRoomToShortAtr[i], resB.values.htfRoomToShortAtr[i]);
    assert.equal(resA.values.htfNearestResTouches[i], resB.values.htfNearestResTouches[i]);
    assert.equal(resA.values.htfBreakoutRetestBull[i], resB.values.htfBreakoutRetestBull[i]);
  }

  // Also ensure a trailing forming bar does not populate features for that forming bar
  const withForming = [...base.slice(0, 320), { ...base[320], status: 'forming' as const }];
  const fmForming = buildFeatureMatrix(withForming, { timeframe: '15m', dataTier: 'orderflow_native' });
  assert.equal(fmForming.values.panicSellIntensity[320], null);
  assert.equal(fmForming.values.htfTrend1h[320], null);
});

test('Market psychology features are causal and orderflow features never use CLV proxy', () => {
  const base = makeBase15mCandles(280, false, 88);
  const mutated = base.map((c, idx) =>
    idx >= 200 ? { ...c, close: c.close * 1.6, high: c.high * 1.7, low: c.low * 0.6 } : { ...c }
  );

  const fmA = buildFeatureMatrix(base, { timeframe: '15m', dataTier: 'ohlcv_only' });
  const fmB = buildFeatureMatrix(mutated, { timeframe: '15m', dataTier: 'ohlcv_only' });

  for (let i = 0; i < 200; i++) {
    assert.equal(fmA.values.panicSellIntensity[i], fmB.values.panicSellIntensity[i]);
    assert.equal(fmA.values.greedChaseZ[i], fmB.values.greedChaseZ[i]);
    assert.equal(fmA.values.trappedBuyersScore[i], fmB.values.trappedBuyersScore[i]);
    assert.equal(fmA.values.trappedSellersScore[i], fmB.values.trappedSellersScore[i]);
    assert.equal(fmA.values.exhaustionCapitulationScore[i], fmB.values.exhaustionCapitulationScore[i]);
    assert.equal(fmA.values.indecisionChurnScore[i], fmB.values.indecisionChurnScore[i]);
    // Strict orderflow guard on ohlcv_only
    assert.equal(fmA.values.orderflowAbsorption[i], null);
    assert.equal(fmA.values.takerImbalance[i], null);
    assert.equal(fmA.values.takerImbalanceZ20[i], null);
  }
});

test('Exit method separation honors tpMode/slMode independently without Math.min bug', () => {
  const baseExit: ExitRuleSpec = {
    tpMode: 'atr',
    slMode: 'pct',
    tpAtrMult: 2.0,
    slAtrMult: 9.0, // Must NOT be used when slMode === 'pct'
    tpPct: 0.1,     // Must NOT be used when tpMode === 'atr'
    slPct: 1.5,
    trailingAtrMult: null,
    trailingActivateAtrMult: null,
    breakevenTriggerAtrMult: null,
    breakevenOffsetAtrMult: null,
    partialTpAtrMult: null,
    partialTpClosePct: null,
    maxHoldBars: 30,
    conditionalExit: null,
  };
  assert.equal(inferTpMode(baseExit), 'atr');
  assert.equal(inferSlMode(baseExit), 'pct');

  const draft = generateArchetypeCandidate({
    archetype: 'trend_continuation',
    seed: 11,
    feeBpsPerSide: 4,
    slippageBpsPerSide: 2,
    allowOrderflow: false,
  });
  const spec: StrategySpec = {
    ...draft.spec,
    schemaVersion: 2,
    longExit: { ...baseExit },
    shortExit: { ...baseExit },
  };
  assert.equal(validateStrategySpec(spec).valid, true);

  const candles = makeBase15mCandles(400, true, 55);
  const bt = backtestStrategySpec({ candles, spec, dataTier: 'orderflow_native', timeframe: '15m' });
  assert.equal(bt.blockedReason, null);
  for (const tr of bt.trades) {
    // If tpMode === 'atr' with 2.0*ATR, TP distance should NOT collapse to 0.1%
    if (tr.tpPrice !== null) {
      const tpDistPct = Math.abs(tr.tpPrice - tr.entryPrice) / tr.entryPrice * 100;
      assert.ok(tpDistPct > 0.25, `Expected ATR TP distance > 0.25%, got ${tpDistPct.toFixed(4)}%`);
    }
    if (tr.slPrice !== null) {
      const slDistPct = Math.abs(tr.slPrice - tr.entryPrice) / tr.entryPrice * 100;
      assert.ok(Math.abs(slDistPct - 1.5) < 0.05, `Expected fixed 1.5% SL, got ${slDistPct.toFixed(4)}%`);
    }
  }
});

test('TP/SL Pareto optimizer stays strictly on Discovery and produces 3 distinct valid Pareto winners', () => {
  const all = makeBase15mCandles(720, true, 303);
  const disc = all.slice(0, 480);
  const val = all.slice(480);

  const draft = generateArchetypeCandidate({
    archetype: 'volatility_squeeze_release',
    seed: 7,
    feeBpsPerSide: 4,
    slippageBpsPerSide: 2,
    allowOrderflow: true,
  });

  const fmDisc = buildFeatureMatrix(disc, { timeframe: '15m', dataTier: 'orderflow_native' });
  const fmVal = buildFeatureMatrix(val, { timeframe: '15m', dataTier: 'orderflow_native' });

  const out = optimizeCandidateTpSlPareto({
    candidateId: 'test_cand_1',
    candidateName: draft.name,
    spec: draft.spec,
    discoveryCandles: disc,
    discoveryMatrix: fmDisc,
    validationCandles: val,
    validationMatrix: fmVal,
    datasetId: 'ds_test',
    symbol: 'XRPUSDT',
    timeframe: '15m',
    dataTier: 'orderflow_native',
  });

  assert.ok(out.evaluatedConfigsCount >= 18, `Expected >= 18 TP/SL sweeps, got ${out.evaluatedConfigsCount}`);
  assert.equal(out.paretoWinners.length, 3);
  const optionIds = new Set(out.paretoWinners.map((w) => w.optionId));
  assert.deepEqual(optionIds, new Set(['max_winrate_constrained', 'balanced_stability', 'max_risk_adjusted']));
  for (const w of out.paretoWinners) {
    assert.ok(w.longExitSummary.length > 0);
    assert.ok(w.validationTradeCount !== null);
  }
});

test('SQLite Schema v4 supports optimization_runs, gemini_cache, and backward-compatible backup restore', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-v4-test-'));
  try {
    setStorageDataDirForTests(tmpDir);
    clearStorageCacheForTests();
    const db = getDb();
    assert.equal(CURRENT_SCHEMA_VERSION, 4);

    // Check v4 tables exist
    const optTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='optimization_runs'")
      .get();
    const cacheTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='gemini_cache'")
      .get();
    assert.ok(optTable);
    assert.ok(cacheTable);

    // Save & read an optimization run
    saveOptimizationRun({
      id: 'gopt_test_1',
      strategyId: 'trend_staged_v1',
      strategyName: 'Trend Staged',
      datasetId: 'ds_1',
      symbol: 'XRPUSDT',
      timeframe: '5m',
      objective: 'balanced_stability',
      selectedGroups: ['risk', 'trend'],
      evaluationsCount: 42,
      durationMs: 120,
      baselineDiscovery: {
        netProfitPercent: 1.5,
        profitFactor: 1.12,
        winRate: 48,
        maxDrawdownPercent: 4.2,
        returnOverMaxDrawdown: 0.36,
        totalClosedTrades: 25,
        expectancyPerTrade: 5,
      },
      baselineValidation: null,
      bestCandidate: null,
      topCandidates: [],
      paretoHighlights: [],
      attribution: [],
      warnings: [],
      createdAt: Date.now(),
    });
    const list = listOptimizationRuns('trend_staged_v1');
    assert.equal(list.length, 1);
    assert.equal(list[0].evaluationsCount, 42);

    // Export full backup v4, clear & restore
    const backup = exportFullBackup();
    assert.equal(backup.schemaVersion, 4);
    assert.equal(backup.optimizationRuns?.length, 1);

    deleteOptimizationRun('gopt_test_1');
    assert.equal(listOptimizationRuns('trend_staged_v1').length, 0);

    importFullBackup(backup, 'replace');
    assert.equal(listOptimizationRuns('trend_staged_v1').length, 1);
  } finally {
    closeDatabase();
    setStorageDataDirForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
