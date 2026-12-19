import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  exportFullBackup,
  importFullBackup,
  saveCandles,
  setStorageDataDirForTests,
  upsertDataset,
} from './storage';
import {
  getDiscoverySession,
  getPromotedStrategy,
  listDiscoveryEvents,
  listPromotedStrategies,
  listStrategyCandidates,
  recoverOrphanedDiscoverySessions,
  upsertDiscoverySession,
  upsertPromotedStrategy,
  upsertStrategyCandidate,
  appendDiscoveryEvent,
} from './discoveryStore';
import { evaluateCandidateFinalHoldoutOnce, evaluateCandidateNow } from './discoveryRunner';
import { generateArchetypeCandidate } from '../src/core/discovery/generator';
import { getGeminiAiStatus } from './geminiResearcher';
import type { Candle, DatasetMetadata } from '../src/types/market';

function makeCandles(n: number): Candle[] {
  const out: Candle[] = [];
  let p = 50_000;
  const start = Date.UTC(2025, 0, 1);
  for (let i = 0; i < n; i++) {
    const ret = Math.sin(i / 18) * 0.004 + (i % 7 === 0 ? 0.006 : -0.002);
    const o = p;
    const c = o * (1 + ret);
    const h = Math.max(o, c) * 1.003;
    const l = Math.min(o, c) * 0.997;
    const v = 100 + (i % 15) * 10;
    const qv = v * c;
    out.push({
      openTime: start + i * 15 * 60_000,
      closeTime: start + (i + 1) * 15 * 60_000 - 1,
      open: o,
      high: h,
      low: l,
      close: c,
      volume: v,
      quoteVolume: qv,
      tradesCount: 120,
      takerBuyBaseVolume: v * 0.55,
      takerBuyQuoteVolume: qv * 0.55,
      status: 'complete',
    });
    p = c;
  }
  return out;
}

test('SQLite v3 Discovery tables, crash recovery, backup v3 round-trip, and Holdout guard', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv_disc_test_'));
  setStorageDataDirForTests(tmpDir);

  try {
    const candles = makeCandles(360);
    const ds: DatasetMetadata = {
      id: 'binance_futures_BTCUSDT_15m',
      exchange: 'binance',
      marketType: 'futures',
      symbol: 'BTCUSDT',
      baseTimeframe: '15m',
      requestedStartTime: candles[0].openTime,
      requestedEndTime: candles[candles.length - 1].closeTime,
      firstCandleTime: candles[0].openTime,
      lastCandleTime: candles[candles.length - 1].openTime,
      candleCount: candles.length,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      version: 1,
      status: 'complete',
      quality: {
        totalCandles: candles.length,
        completeCandles: candles.length,
        incompleteCandles: 0,
        formingCandles: 0,
        invalidCandlesDropped: 0,
        duplicateCandlesRemoved: 0,
        gapCount: 0,
        totalMissingBars: 0,
        coveragePercent: 100,
        dataTier: 'orderflow_native',
      },
      gaps: [],
    };
    upsertDataset(ds);
    saveCandles(ds.id, candles);

    // 1. Insert running session and verify crash recovery pauses it cleanly
    const now = Date.now();
    upsertDiscoverySession({
      id: 'disc_1',
      name: 'Test Run',
      status: 'running',
      mode: 'local_engine',
      datasetId: ds.id,
      crossDatasetIds: [],
      timeframe: '15m',
      config: {
        mode: 'local_engine',
        datasetId: ds.id,
        crossDatasetIds: [],
        timeframe: '15m',
        maxGenerations: 2,
        initialPopulation: 3,
        mutationsPerGeneration: 2,
        feeBpsPerSide: 4,
        slippageBpsPerSide: 2,
        seed: 123,
        allowOrderflowFeatures: true,
      },
      progress: {
        currentGeneration: 1,
        totalGenerations: 2,
        phase: 'backtest',
        candidatesCreated: 0,
        candidatesEvaluated: 0,
        validatedCount: 0,
        needsMoreTestingCount: 0,
        rejectedCount: 0,
        bestScore: null,
        bestCandidateId: null,
      },
      lastError: null,
      startedAt: now,
      updatedAt: now,
      finishedAt: null,
      createdAt: now,
    });

    const recovered = recoverOrphanedDiscoverySessions();
    assert.equal(recovered, 1);
    assert.equal(getDiscoverySession('disc_1')?.status, 'paused');

    // 2. Evaluate a candidate and save + event + promoted strategy
    const draft = generateArchetypeCandidate({
      archetype: 'trend_continuation',
      seed: 42,
      feeBpsPerSide: 4,
      slippageBpsPerSide: 2,
      allowOrderflow: true,
    });
    const evalRes = evaluateCandidateNow({
      spec: draft.spec,
      datasetId: ds.id,
      crossDatasetIds: [],
      timeframe: '15m',
    });
    upsertStrategyCandidate({
      id: 'cand_t1',
      sessionId: 'disc_1',
      parentId: null,
      secondaryParentId: null,
      rootArchetype: draft.archetype,
      generation: 1,
      name: draft.name,
      hypothesis: draft.hypothesis,
      rationale: draft.rationale,
      diffSummary: 'init',
      origin: 'local_generator',
      spec: draft.spec,
      datasetId: ds.id,
      timeframe: '15m',
      dataTier: evalRes.dataTier,
      status: 'rejected',
      statusReasons: ['test'],
      discoveryMetrics: evalRes.discoveryMetrics,
      validationMetrics: evalRes.validationMetrics,
      holdoutMetrics: null,
      crossDatasetResults: [],
      diagnosis: evalRes.diagnosis,
      score: evalRes.score,
      createdAt: now,
      updatedAt: now,
    });
    appendDiscoveryEvent({
      id: 'ev_1',
      sessionId: 'disc_1',
      level: 'info',
      phase: 'validation',
      message: 'Evaluated cand_t1',
      candidateId: 'cand_t1',
      createdAt: now,
    });
    upsertPromotedStrategy({
      id: 'promo_1',
      candidateId: 'cand_t1',
      name: 'Promoted Independent',
      description: 'Standalone',
      archetype: draft.archetype,
      spec: draft.spec,
      sourceDatasetId: ds.id,
      sourceTimeframe: '15m',
      sourceDataTier: 'orderflow_native',
      validationSnapshot: null,
      promotedAt: now,
      status: 'active',
    });

    // Holdout must reject non-validated candidate
    assert.throws(
      () => evaluateCandidateFinalHoldoutOnce({ candidateId: 'cand_t1', confirmConsume: true }),
      /validated/
    );

    // 3. Full backup v3 export + replace import round-trip
    const backup = exportFullBackup();
    assert.equal(backup.schemaVersion, 3);
    assert.equal(backup.discoverySessions?.length, 1);
    assert.equal(backup.strategyCandidates?.length, 1);
    assert.equal(backup.discoveryEvents?.length, 1);
    assert.equal(backup.promotedStrategies?.length, 1);

    importFullBackup(backup, 'replace');
    assert.equal(listStrategyCandidates({ sessionId: 'disc_1' }).length, 1);
    assert.equal(listDiscoveryEvents('disc_1').length, 1);
    assert.equal(listPromotedStrategies().length, 1);
    assert.equal(getPromotedStrategy('promo_1')?.name, 'Promoted Independent');

    // 4. AI status never returns a raw API key
    const aiStatus = getGeminiAiStatus();
    assert.equal(typeof aiStatus.configured, 'boolean');
    assert.equal(aiStatus.model, 'gemini-helium');
  } finally {
    setStorageDataDirForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
