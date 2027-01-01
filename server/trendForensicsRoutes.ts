import type express from 'express';
import type { TimeframeId } from '../src/types/market';
import type {
  TrendModel,
  TrendModelAlgorithmId,
  TrendModelStatus,
  TrendModelVersion,
  TrendTransferMode,
} from '../src/types/trendForensics';
import {
  aggregateCandles,
  computeDatasetDataTier,
  computeSupplementaryFieldsSummary,
} from '../src/core/timeframes';
import { computeWilderAtr } from '../src/core/research/features';
import {
  DEFAULT_TREND_FORENSICS_CONFIG,
  TREND_FORENSICS_SCHEMA_VERSION,
  normalizeConfig,
  stableFingerprint,
} from '../src/core/trendForensics/defaults';
import { buildForensicsFeatureMatrix } from '../src/core/trendForensics/features/forensicsFeatures';
import {
  buildModelArtifactFromGenome,
  checkModelCompatibility,
  computeModelFingerprint,
  fitModelCalibration,
  generateModelPredictions,
  scoreModelAtBar,
} from '../src/core/trendForensics/models/patternModels';
import {
  computePredictionMetrics,
  resolveSinglePrediction,
} from '../src/core/trendForensics/resolver/outcomeResolver';
import { runTrendForensicsOptimizer } from '../src/core/trendForensics/optimizer/forensicsOptimizer';
import { buildTrendKnowledgeSignals } from '../src/core/trendForensics/adapter/knowledgeAdapter';
import {
  buildTrendForecastOverlayData,
  generateOfflineHypotheses,
  runTrendNullMarketSanityCheck,
} from '../src/core/trendForensics/orchestrator';
import { getDataset, loadCandles } from './storage';
import { createOrResetResearchSplit, sliceCandlesForSplit } from './researchStore';
import { getGeminiAiStatus, proposeTrendForensicsHypothesesWithGemini } from './geminiResearcher';
import {
  deleteTrendForensicsRun,
  deleteTrendModel,
  getTrendForensicsRun,
  getTrendGenome,
  getTrendModel,
  getTrendModelVersion,
  insertTrendPredictions,
  listTrendDeployments,
  listTrendEvents,
  listTrendExperiments,
  listTrendForensicsRuns,
  listTrendGenomes,
  listTrendHypotheses,
  listTrendModelMetrics,
  listTrendModelVersions,
  listTrendModels,
  listTrendOutcomes,
  listTrendPatterns,
  listTrendPredictions,
  saveTrendModelMetrics,
  updateTrendModelMeta,
  upsertTrendDeployment,
  upsertTrendHypotheses,
  upsertTrendModelWithVersion,
} from './trendForensicsStore';
import {
  requestCancelTrendForensicsRun,
  requestPauseTrendForensicsRun,
  startTrendForensicsRun,
} from './trendForensicsRunner';
import { resolvePendingTrendPredictionsForDataset } from './trendForensicsResolver';

const ALLOWED_ALGORITHMS = new Set<TrendModelAlgorithmId>([
  'prototype_matching',
  'sequence_dtw',
  'rule_based',
  'logistic_regression',
  'shallow_decision_tree',
]);

const ALLOWED_STATUSES = new Set<TrendModelStatus>([
  'draft',
  'research_candidate',
  'validation_passed',
  'frozen_ready',
  'deployed',
  'retired',
  'rejected',
]);

function badReq(res: express.Response, message: string, status = 400): void {
  res.status(status).json({ error: message });
}

export function registerTrendForensicsRoutes(app: express.Application): void {
  // ── Status & AI availability ─────────────────────────────────────────────
  app.get('/api/trend-forensics/status', (_req, res) => {
    try {
      res.json({
        aiStatus: getGeminiAiStatus(),
        runsCount: listTrendForensicsRuns(undefined, 100).length,
        modelsCount: listTrendModels(false).length,
        pendingPredictionsCount: listTrendPredictions({ status: 'PENDING', limit: 500 }).length,
      });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در وضعیت تحلیل روند', 500);
    }
  });

  // ── Runs CRUD / Execute / Pause / Resume / Cancel ────────────────────────
  app.get('/api/trend-forensics/runs', (req, res) => {
    try {
      const datasetId = typeof req.query.datasetId === 'string' ? req.query.datasetId : undefined;
      res.json({ runs: listTrendForensicsRuns(datasetId, 50) });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در دریافت لیست اجراها', 500);
    }
  });

  app.get('/api/trend-forensics/runs/:id', (req, res) => {
    const run = getTrendForensicsRun(req.params.id);
    if (!run) return badReq(res, 'اجرای تحلیل روند یافت نشد', 404);
    res.json({ run });
  });

  app.post('/api/trend-forensics/runs', (req, res) => {
    try {
      const body = req.body ?? {};
      const datasetId = String(body.datasetId ?? '').trim();
      const timeframe = String(body.timeframe ?? '15m').trim() as TimeframeId;
      if (!datasetId) return badReq(res, 'شناسه دیتاست الزامی است');
      const run = startTrendForensicsRun({
        datasetId,
        timeframe,
        name: typeof body.name === 'string' ? body.name : undefined,
        rawConfig: body.config,
      });
      res.status(202).json({ run });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در شروع تحلیل روند');
    }
  });

  app.post('/api/trend-forensics/runs/:id/pause', (req, res) => {
    const run = requestPauseTrendForensicsRun(req.params.id);
    if (!run) return badReq(res, 'اجرا یافت نشد', 404);
    res.json({ run });
  });

  app.post('/api/trend-forensics/runs/:id/resume', (req, res) => {
    try {
      const prev = getTrendForensicsRun(req.params.id);
      if (!prev) return badReq(res, 'اجرا یافت نشد', 404);
      const run = startTrendForensicsRun({
        datasetId: prev.datasetId,
        timeframe: prev.timeframe,
        name: prev.name,
        rawConfig: prev.config,
        existingRunId: prev.id,
      });
      res.status(202).json({ run });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در ازسرگیری اجرا');
    }
  });

  app.post('/api/trend-forensics/runs/:id/cancel', (req, res) => {
    const run = requestCancelTrendForensicsRun(req.params.id);
    if (!run) return badReq(res, 'اجرا یافت نشد', 404);
    res.json({ run });
  });

  app.delete('/api/trend-forensics/runs/:id', (req, res) => {
    const ok = deleteTrendForensicsRun(req.params.id);
    if (!ok) return badReq(res, 'اجرا یافت نشد', 404);
    res.json({ ok: true });
  });

  // ── Trend Events & Genomes & Patterns ────────────────────────────────────
  app.get('/api/trend-forensics/events', (req, res) => {
    try {
      const runId = typeof req.query.runId === 'string' ? req.query.runId : undefined;
      const datasetId = typeof req.query.datasetId === 'string' ? req.query.datasetId : undefined;
      const dirRaw = typeof req.query.direction === 'string' ? req.query.direction : undefined;
      const direction = dirRaw === 'bullish' || dirRaw === 'bearish' ? dirRaw : undefined;
      res.json({ events: listTrendEvents({ runId, datasetId, direction, limit: 300 }) });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در دریافت رویدادهای روند', 500);
    }
  });

  app.get('/api/trend-forensics/genomes', (req, res) => {
    try {
      const runId = typeof req.query.runId === 'string' ? req.query.runId : undefined;
      const dirRaw = typeof req.query.direction === 'string' ? req.query.direction : undefined;
      const direction = dirRaw === 'bullish' || dirRaw === 'bearish' ? dirRaw : undefined;
      res.json({ genomes: listTrendGenomes({ runId, direction }) });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در دریافت ژنوم‌های روند', 500);
    }
  });

  app.get('/api/trend-forensics/genomes/:id', (req, res) => {
    const genome = getTrendGenome(req.params.id);
    if (!genome) return badReq(res, 'ژنوم روند یافت نشد', 404);
    res.json({ genome });
  });

  app.get('/api/trend-forensics/patterns', (req, res) => {
    const runId = typeof req.query.runId === 'string' ? req.query.runId : undefined;
    res.json({ patterns: listTrendPatterns(runId) });
  });

  // ── Hypotheses, Offline & Gemini AI Researcher, Null-Market ──────────────
  app.get('/api/trend-forensics/hypotheses', (_req, res) => {
    res.json({
      hypotheses: listTrendHypotheses(120),
      experiments: listTrendExperiments(120),
    });
  });

  app.post('/api/trend-forensics/research/propose', async (req, res) => {
    try {
      const runId = String(req.body?.runId ?? '').trim();
      const mode = req.body?.mode === 'gemini' ? 'gemini' : 'offline';
      const run = runId ? getTrendForensicsRun(runId) : listTrendForensicsRuns(undefined, 1)[0];
      if (!run) return badReq(res, 'ابتدا یک تحلیل تاریخچه اجرا کنید.');

      if (mode === 'offline') {
        const genomes = listTrendGenomes({ runId: run.id });
        const proposed = generateOfflineHypotheses({
          runId: run.id,
          featureStats: run.featureStats,
          genomes,
        });
        upsertTrendHypotheses(proposed);
        return res.json({ source: 'offline_engine', hypotheses: proposed });
      }

      // Compact structured JSON Evidence Packet — NO raw candle dumps!
      const topBull = run.featureStats
        .filter((f) => f.direction === 'bullish' && f.stage === 'pre_trend' && f.unavailableReason === null)
        .sort((a, b) => Math.abs(b.cohensD ?? 0) - Math.abs(a.cohensD ?? 0))
        .slice(0, 6)
        .map((f) => ({ id: f.featureId, label: f.labelFa, cohensD: f.cohensD, q: f.fdrQValue, stab: f.blockStabilityPct }));
      const topBear = run.featureStats
        .filter((f) => f.direction === 'bearish' && f.stage === 'pre_trend' && f.unavailableReason === null)
        .sort((a, b) => Math.abs(b.cohensD ?? 0) - Math.abs(a.cohensD ?? 0))
        .slice(0, 6)
        .map((f) => ({ id: f.featureId, label: f.labelFa, cohensD: f.cohensD, q: f.fdrQValue, stab: f.blockStabilityPct }));

      const aiHyps = await proposeTrendForensicsHypothesesWithGemini({
        runId: run.id,
        symbol: run.symbol,
        timeframe: run.timeframe,
        dataTier: run.summary?.dataTier ?? 'ohlcv_only',
        isSyntheticData: run.summary?.isSyntheticData ?? false,
        bullishEventsCount: run.summary?.bullishEventsCount ?? 0,
        bearishEventsCount: run.summary?.bearishEventsCount ?? 0,
        topBullishFeatures: topBull,
        topBearishFeatures: topBear,
        genomesSummary: listTrendGenomes({ runId: run.id }).slice(0, 4).map((g) => ({
          name: g.name,
          direction: g.direction,
          members: g.memberCount,
          avgMovePct: g.discoveryStats.avgMovePct,
        })),
      });
      upsertTrendHypotheses(aiHyps);
      res.json({ source: 'gemini_ai', hypotheses: aiHyps });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در تولید فرضیه', 400);
    }
  });

  app.post('/api/trend-forensics/null-market', (req, res) => {
    try {
      const runId = typeof req.body?.runId === 'string' ? req.body.runId : undefined;
      const run = runId ? getTrendForensicsRun(runId) : listTrendForensicsRuns(undefined, 1)[0];
      const cfg = run ? run.config : normalizeConfig(DEFAULT_TREND_FORENSICS_CONFIG);
      const report = runTrendNullMarketSanityCheck({
        timeframe: run?.timeframe ?? '15m',
        bars: 400,
        config: cfg,
        realFdrSurvivorsCount: run?.summary?.fdrSurvivorsCount ?? 0,
      });
      res.json({ report });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در اجرای آزمون Null-Market');
    }
  });

  // ── Trend Models & Immutable Versions CRUD ───────────────────────────────
  app.get('/api/trend-forensics/models', (req, res) => {
    const includeArchived = req.query.includeArchived === 'true';
    res.json({ models: listTrendModels(includeArchived) });
  });

  app.get('/api/trend-forensics/models/:id', (req, res) => {
    const model = getTrendModel(req.params.id);
    if (!model) return badReq(res, 'مدل یافت نشد', 404);
    res.json({
      model,
      versions: listTrendModelVersions(model.id),
      metrics: listTrendModelMetrics(model.id),
    });
  });

  app.post('/api/trend-forensics/models/from-genome', (req, res) => {
    try {
      const body = req.body ?? {};
      const genomeId = String(body.genomeId ?? '').trim();
      const genome = getTrendGenome(genomeId);
      if (!genome) return badReq(res, 'ژنوم منبع یافت نشد', 404);

      const run = getTrendForensicsRun(genome.runId);
      if (!run) return badReq(res, 'اجرای منبع یافت نشد', 404);

      const ds = getDataset(run.datasetId);
      if (!ds) return badReq(res, 'دیتاست منبع یافت نشد', 404);

      const algorithmRaw = String(body.algorithm ?? 'prototype_matching') as TrendModelAlgorithmId;
      const algorithm: TrendModelAlgorithmId = ALLOWED_ALGORITHMS.has(algorithmRaw) ? algorithmRaw : 'prototype_matching';
      const base = loadCandles(ds.id);
      const tfCandles = run.timeframe === ds.baseTimeframe ? base : aggregateCandles(base, ds.baseTimeframe, run.timeframe);
      const dataTier = computeDatasetDataTier(ds.exchange, computeSupplementaryFieldsSummary(base));
      const split = createOrResetResearchSplit(ds.id, run.timeframe, tfCandles);
      const discCandles = sliceCandlesForSplit(tfCandles, split, 'discovery');
      const valCandles = sliceCandlesForSplit(tfCandles, split, 'validation');
      const noHoldout = [...discCandles, ...valCandles];
      const fm = buildForensicsFeatureMatrix({
        candles: noHoldout,
        timeframe: run.timeframe,
        dataTier,
        datasetId: ds.id,
        symbol: ds.symbol,
        exchange: ds.exchange,
        marketType: ds.marketType,
      });
      const events = listTrendEvents({ runId: run.id, limit: 300 });
      const atrSeries = computeWilderAtr(noHoldout, 14);
      const discEnd = Math.max(25, discCandles.length);
      const controlIndices: number[] = [];
      for (let i = 24; i < discEnd; i += 8) controlIndices.push(i);

      const artifact = buildModelArtifactFromGenome({
        genome,
        algorithm,
        candles: noHoldout,
        featureRows: fm.rows,
        events,
        controlIndices,
        sequenceWindowBars: run.config.sequenceWindowBars,
      });

      const policy = {
        threshold: Math.max(0.25, Math.min(0.95, Number(body.threshold ?? run.config.matchingThreshold))),
        cooldownBars: run.config.cooldownBars,
        deduplicationBars: run.config.cooldownBars,
        invalidationAtrMult: run.config.failureAtrStop,
        horizonBars: run.config.forecastHorizonBars,
        successAtrTarget: run.config.successAtrTarget,
        failureAtrStop: run.config.failureAtrStop,
        requireDataTier: (artifact.featureIds.some((f) => f === 'takerImbalance1' || f === 'takerImbalance3' || f === 'orderflowAbsorption')
          ? 'orderflow_native'
          : 'any') as 'any' | 'orderflow_native',
      };

      // Quick out-of-sample Validation evaluation for honest calibration & status assignment
      const modelId = `tm_${Date.now()}_${stableFingerprint(genome.id + algorithm).slice(0, 6)}`;
      const modelName = String(body.name ?? `${genome.name} (${algorithm})`).trim().slice(0, 120);
      const rawPreds = generateModelPredictions({
        modelId,
        modelName,
        modelVersion: 1,
        deploymentId: null,
        direction: genome.direction,
        artifact,
        calibration: {
          isCalibrated: false,
          method: 'none',
          validationEce: null,
          validationBrier: null,
          sampleCount: 0,
          noteFa: 'ارزیابی اولیه',
        },
        policy,
        datasetId: ds.id,
        symbol: ds.symbol,
        timeframe: run.timeframe,
        transferMode: 'zero_shot',
        candles: noHoldout,
        featureRows: fm.rows,
        atrSeries,
        isSyntheticData: ds.exchange === 'simulator',
        startBarIdx: Math.max(25, discEnd),
        endBarIdx: noHoldout.length - 1,
        similarSource: genome,
      });

      const valOutcomes = new Map();
      const valScores: number[] = [];
      const valLabels: number[] = [];
      for (const p of rawPreds) {
        const o = resolveSinglePrediction({ prediction: p, candles: noHoldout, realEvents: events });
        if (o) {
          valOutcomes.set(p.id, o);
          if (o.resolvedStatus === 'SUCCESS' || o.resolvedStatus === 'FAILED') {
            valScores.push(p.rawScore);
            valLabels.push(o.resolvedStatus === 'SUCCESS' ? 1 : 0);
          }
        }
      }

      const calibration = fitModelCalibration(valScores, valLabels);
      const valEvents = events.filter((e) => e.splitSegment === 'validation');
      const valMetrics = computePredictionMetrics({
        modelId,
        modelVersion: 1,
        datasetId: ds.id,
        symbol: ds.symbol,
        timeframe: run.timeframe,
        splitSegment: 'validation',
        transferMode: 'in_sample',
        predictions: rawPreds,
        outcomesByPredictionId: valOutcomes,
        realEvents: valEvents,
        totalBarsInWindow: Math.max(1, valCandles.length),
      });

      const passedVal =
        valMetrics.sampleCount >= 4 &&
        (valMetrics.predictionMetrics.precision ?? 0) >= 0.5 &&
        (valMetrics.predictionMetrics.blockStabilityPct ?? 0) >= 50;

      const fingerprint = computeModelFingerprint(artifact, policy);
      const now = Date.now();
      const model: TrendModel = {
        id: modelId,
        name: modelName,
        descriptionFa: String(body.descriptionFa ?? genome.descriptionFa).slice(0, 400),
        direction: genome.direction,
        algorithm,
        status: passedVal ? 'validation_passed' : 'research_candidate',
        latestVersion: 1,
        activeVersion: 1,
        sourceSymbol: ds.symbol,
        sourceTimeframe: run.timeframe,
        sourceDataTier: dataTier,
        sourceGenomeId: genome.id,
        tags: [genome.direction, algorithm, ds.symbol],
        modelFingerprint: fingerprint,
        validationSummary: {
          precision: valMetrics.predictionMetrics.precision,
          recall: valMetrics.predictionMetrics.recall,
          f1: valMetrics.predictionMetrics.f1,
          falseAlarmsPer1000Bars: valMetrics.predictionMetrics.falseAlarmsPer1000Bars,
          sampleCount: valMetrics.sampleCount,
          effectiveSampleSize: valMetrics.effectiveSampleSize,
          blockStabilityPct: valMetrics.predictionMetrics.blockStabilityPct,
          isCalibrated: calibration.isCalibrated,
        },
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      };

      const version: TrendModelVersion = {
        id: `tmv_${modelId}_v1`,
        modelId,
        version: 1,
        direction: genome.direction,
        algorithm,
        featureSchemaVersion: TREND_FORENSICS_SCHEMA_VERSION,
        modelFingerprint: fingerprint,
        artifact,
        calibration,
        policy,
        sourceDatasetId: ds.id,
        sourceSymbol: ds.symbol,
        sourceTimeframe: run.timeframe,
        sourceDataTier: dataTier,
        sourceRunId: run.id,
        sourceGenomeId: genome.id,
        notesFa: String(body.notesFa ?? 'ایجادشده از ژنوم روند').slice(0, 400),
        trainingMetrics: null,
        validationMetrics: valMetrics,
        isImmutable: true,
        createdAt: now,
      };

      upsertTrendModelWithVersion(model, version);
      saveTrendModelMetrics(valMetrics);
      res.status(201).json({ model, version });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در ذخیره مدل الگو');
    }
  });

  app.patch('/api/trend-forensics/models/:id', (req, res) => {
    const model = getTrendModel(req.params.id);
    if (!model) return badReq(res, 'مدل یافت نشد', 404);
    const body = req.body ?? {};
    const nextStatus = typeof body.status === 'string' && ALLOWED_STATUSES.has(body.status as TrendModelStatus)
      ? (body.status as TrendModelStatus)
      : model.status;
    const updated: TrendModel = {
      ...model,
      name: typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 120) : model.name,
      descriptionFa: typeof body.descriptionFa === 'string' ? body.descriptionFa.slice(0, 400) : model.descriptionFa,
      status: nextStatus,
      archivedAt: body.archived === true ? Date.now() : body.archived === false ? null : model.archivedAt,
      updatedAt: Date.now(),
    };
    updateTrendModelMeta(updated);
    res.json({ model: updated });
  });

  app.delete('/api/trend-forensics/models/:id', (req, res) => {
    const ok = deleteTrendModel(req.params.id);
    if (!ok) return badReq(res, 'مدل یافت نشد', 404);
    res.json({ ok: true });
  });

  // ── Apply Model to Target Symbol (Zero-Shot / Target-Calibrated) & Ledger ─
  app.post('/api/trend-forensics/apply', (req, res) => {
    try {
      const body = req.body ?? {};
      const modelId = String(body.modelId ?? '').trim();
      const datasetId = String(body.datasetId ?? '').trim();
      const timeframe = String(body.timeframe ?? '15m').trim() as TimeframeId;
      const transferMode: TrendTransferMode =
        body.transferMode === 'target_calibrated' ? 'target_calibrated' : 'zero_shot';

      const model = getTrendModel(modelId);
      if (!model) return badReq(res, 'مدل یافت نشد', 404);
      const version = getTrendModelVersion(modelId, body.modelVersion ? Number(body.modelVersion) : model.activeVersion);
      if (!version) return badReq(res, 'نسخه مدل یافت نشد', 404);

      const ds = getDataset(datasetId);
      if (!ds) return badReq(res, 'دیتاست مقصد یافت نشد', 404);

      const base = loadCandles(ds.id);
      const tfCandles = timeframe === ds.baseTimeframe ? base : aggregateCandles(base, ds.baseTimeframe, timeframe);
      const targetDataTier = computeDatasetDataTier(ds.exchange, computeSupplementaryFieldsSummary(base));
      const isSyntheticData = ds.exchange === 'simulator';

      const fm = buildForensicsFeatureMatrix({
        candles: tfCandles,
        timeframe,
        dataTier: targetDataTier,
        datasetId: ds.id,
        symbol: ds.symbol,
        exchange: ds.exchange,
        marketType: ds.marketType,
      });

      const compat = checkModelCompatibility({
        modelVersion: version,
        targetDatasetId: ds.id,
        targetSymbol: ds.symbol,
        targetTimeframe: timeframe,
        targetDataTier,
        availableFeatures: fm.featureIds,
      });
      compat.transferMode = transferMode;

      if (!compat.compatible && transferMode === 'zero_shot') {
        return res.status(409).json({
          error: 'ناسازگاری داده مقصد با مدل (بدون جایگزینی جعلی).',
          compatibility: compat,
        });
      }

      // Holdout stays protected unless explicitly checking live ledger tail
      const split = createOrResetResearchSplit(ds.id, timeframe, tfCandles);
      const evalCandles = [
        ...sliceCandlesForSplit(tfCandles, split, 'discovery'),
        ...sliceCandlesForSplit(tfCandles, split, 'validation'),
      ];
      const evalFm = buildForensicsFeatureMatrix({
        candles: evalCandles,
        timeframe,
        dataTier: targetDataTier,
        datasetId: ds.id,
        symbol: ds.symbol,
        exchange: ds.exchange,
        marketType: ds.marketType,
      });
      const evalFmRows = evalFm.rows;
      const atrSeries = computeWilderAtr(evalCandles, 14);

      // Optional target calibration uses strictly Discovery scores only
      let policyToUse = { ...version.policy };
      if (transferMode === 'target_calibrated') {
        const discLimit = Math.floor(evalCandles.length * 0.65);
        const scores: number[] = [];
        for (let i = 25; i < discLimit; i++) {
          scores.push(
            scoreModelAtBar({
              artifact: version.artifact,
              rawFeatures: evalFmRows[i],
              candles: evalCandles,
              barIdx: i,
            })
          );
        }
        scores.sort((a, b) => a - b);
        if (scores.length > 20) {
          const q92 = scores[Math.floor(scores.length * 0.92)];
          policyToUse.threshold = Number(Math.max(0.3, Math.min(0.95, q92)).toFixed(3));
        }
      }

      const depId = `dep_${modelId}_v${version.version}_${ds.id}_${timeframe}_${transferMode}`;
      upsertTrendDeployment({
        id: depId,
        modelId,
        modelVersion: version.version,
        datasetId: ds.id,
        symbol: ds.symbol,
        timeframe,
        transferMode,
        compatibility: compat,
        active: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      const genome = model.sourceGenomeId ? getTrendGenome(model.sourceGenomeId) : null;
      const preds = generateModelPredictions({
        modelId,
        modelName: model.name,
        modelVersion: version.version,
        deploymentId: depId,
        direction: model.direction,
        artifact: version.artifact,
        calibration: version.calibration,
        policy: policyToUse,
        datasetId: ds.id,
        symbol: ds.symbol,
        timeframe,
        transferMode,
        candles: evalCandles,
        featureRows: evalFmRows,
        atrSeries,
        isSyntheticData,
        similarSource: genome,
      });

      const insertedCount = insertTrendPredictions(preds);
      const resolveStats = resolvePendingTrendPredictionsForDataset(ds.id);

      const allPreds = listTrendPredictions({ datasetId: ds.id, modelId, limit: 400 }).filter(
        (p) => p.modelVersion === version.version
      );
      const outs = new Map(listTrendOutcomes(allPreds.map((p) => p.id)).map((o) => [o.predictionId, o]));
      const events = listTrendEvents({ datasetId: ds.id, limit: 300 });
      const metrics = computePredictionMetrics({
        modelId,
        modelVersion: version.version,
        datasetId: ds.id,
        symbol: ds.symbol,
        timeframe,
        splitSegment: ds.symbol === model.sourceSymbol ? 'validation' : 'cross_symbol',
        transferMode,
        predictions: allPreds,
        outcomesByPredictionId: outs,
        realEvents: events,
        totalBarsInWindow: evalCandles.length,
      });
      saveTrendModelMetrics(metrics);

      const overlay = buildTrendForecastOverlayData({
        labelFa: `${model.name} (${ds.symbol} ${timeframe})`,
        symbol: ds.symbol,
        timeframe,
        isSyntheticData,
        predictions: allPreds,
        outcomesByPredictionId: outs,
        events,
        genomes: genome ? [genome] : [],
      });

      res.json({
        compatibility: compat,
        insertedPredictions: insertedCount,
        resolvedCount: resolveStats.resolvedCount,
        metrics,
        overlay,
      });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در اجرای مدل روی نماد مقصد');
    }
  });

  app.get('/api/trend-forensics/deployments', (req, res) => {
    const datasetId = typeof req.query.datasetId === 'string' ? req.query.datasetId : undefined;
    res.json({ deployments: listTrendDeployments(datasetId) });
  });

  // ── Prediction Ledger & Idempotent Outcome Resolver ──────────────────────
  app.get('/api/trend-forensics/predictions', (req, res) => {
    const datasetId = typeof req.query.datasetId === 'string' ? req.query.datasetId : undefined;
    const modelId = typeof req.query.modelId === 'string' ? req.query.modelId : undefined;
    const status = typeof req.query.status === 'string' && req.query.status !== 'ALL' ? req.query.status : undefined;
    const predictions = listTrendPredictions({ datasetId, modelId, status, limit: 300 });
    const outcomes = listTrendOutcomes(predictions.map((p) => p.id));
    const outcomesByPredictionId = Object.fromEntries(outcomes.map((o) => [o.predictionId, o]));
    res.json({ predictions, outcomesByPredictionId });
  });

  app.post('/api/trend-forensics/resolve', (req, res) => {
    try {
      const datasetId = typeof req.body?.datasetId === 'string' ? req.body.datasetId : undefined;
      const stats = resolvePendingTrendPredictionsForDataset(datasetId);
      res.json(stats);
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در حل‌وفصل نتایج پیش‌بینی');
    }
  });

  app.get('/api/trend-forensics/metrics', (req, res) => {
    const modelId = typeof req.query.modelId === 'string' ? req.query.modelId : undefined;
    res.json({ metrics: listTrendModelMetrics(modelId) });
  });

  app.get('/api/trend-forensics/overlay', (req, res) => {
    try {
      const datasetId = String(req.query.datasetId ?? '').trim();
      const timeframe = String(req.query.timeframe ?? '15m').trim() as TimeframeId;
      const modelId = typeof req.query.modelId === 'string' && req.query.modelId !== 'all' ? req.query.modelId : undefined;
      const ds = getDataset(datasetId);
      if (!ds) return badReq(res, 'دیتاست یافت نشد', 404);

      const predictions = listTrendPredictions({ datasetId, modelId, limit: 300 });
      const outcomes = new Map(listTrendOutcomes(predictions.map((p) => p.id)).map((o) => [o.predictionId, o]));
      const events = listTrendEvents({ datasetId, limit: 250 });
      const genomes = listTrendGenomes({});
      const overlay = buildTrendForecastOverlayData({
        labelFa: `پیش‌بینی روند ${ds.symbol} (${timeframe})`,
        symbol: ds.symbol,
        timeframe,
        isSyntheticData: ds.exchange === 'simulator',
        predictions,
        outcomesByPredictionId: outcomes,
        events,
        genomes,
      });
      res.json({ overlay });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در ساخت لایه نمودار');
    }
  });

  // ── Dedicated Multi-Objective Pareto Optimizer (Holdout locked) ──────────
  app.post('/api/trend-forensics/optimizer', (req, res) => {
    try {
      const body = req.body ?? {};
      const datasetId = String(body.datasetId ?? '').trim();
      const timeframe = String(body.timeframe ?? '15m').trim() as TimeframeId;
      const ds = getDataset(datasetId);
      if (!ds) return badReq(res, 'دیتاست یافت نشد', 404);

      const base = loadCandles(ds.id);
      const tfCandles = timeframe === ds.baseTimeframe ? base : aggregateCandles(base, ds.baseTimeframe, timeframe);
      const dataTier = computeDatasetDataTier(ds.exchange, computeSupplementaryFieldsSummary(base));
      const split = createOrResetResearchSplit(ds.id, timeframe, tfCandles);
      // Physically exclude Holdout!
      const noHoldout = [
        ...sliceCandlesForSplit(tfCandles, split, 'discovery'),
        ...sliceCandlesForSplit(tfCandles, split, 'validation'),
      ];

      const result = runTrendForensicsOptimizer({
        datasetId: ds.id,
        symbol: ds.symbol,
        timeframe,
        dataTier,
        candlesNoHoldout: noHoldout,
        baseConfig: normalizeConfig(body.config),
        budget: Number(body.budget ?? 10),
      });
      res.json({ result });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در اجرای بهینه‌ساز روند');
    }
  });

  // ── Controlled Read-Only Adaptive v13 Knowledge Adapter ──────────────────
  app.post('/api/trend-forensics/knowledge-adapter', (req, res) => {
    try {
      const enabled = req.body?.enabled === true;
      const datasetId = typeof req.body?.datasetId === 'string' ? req.body.datasetId : '';
      const timeframe = (typeof req.body?.timeframe === 'string' ? req.body.timeframe : '15m') as TimeframeId;
      const models = listTrendModels(false);
      const versionsByModelId = new Map<string, TrendModelVersion>();
      for (const m of models) {
        const v = getTrendModelVersion(m.id, m.activeVersion);
        if (v) versionsByModelId.set(m.id, v);
      }

      if (!enabled || !datasetId) {
        return res.json(
          buildTrendKnowledgeSignals({
            enabled: false,
            models,
            versionsByModelId,
            candles: [],
            featureRows: [],
          })
        );
      }

      const ds = getDataset(datasetId);
      if (!ds) return badReq(res, 'دیتاست یافت نشد', 404);
      const base = loadCandles(ds.id);
      const tfCandles = timeframe === ds.baseTimeframe ? base : aggregateCandles(base, ds.baseTimeframe, timeframe);
      const fm = buildForensicsFeatureMatrix({
        candles: tfCandles,
        timeframe,
        dataTier: computeDatasetDataTier(ds.exchange, computeSupplementaryFieldsSummary(base)),
        datasetId: ds.id,
        symbol: ds.symbol,
        exchange: ds.exchange,
        marketType: ds.marketType,
      });

      const lastIndices = tfCandles.length > 0 ? [tfCandles.length - 1] : [];
      res.json(
        buildTrendKnowledgeSignals({
          enabled: true,
          models,
          versionsByModelId,
          candles: tfCandles,
          featureRows: fm.rows,
          barIndices: lastIndices,
        })
      );
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در آداپتور دانش روند');
    }
  });
}
