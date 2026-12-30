import crypto from 'crypto';
import type { Express, Response } from 'express';
import type { TimeframeId } from '../src/types/market';
import type {
  CandidateStatus,
  DiscoveryEngineMode,
  DiscoverySession,
  DiscoverySessionConfig,
  PromotedStrategy,
  StrategyArchetype,
  StrategyCandidate,
} from '../src/types/discovery';
import {
  buildCandidateChartOverlay,
  describeStrategySpecFa,
  validateStrategySpec,
} from '../src/core/discovery/evaluator';
import { buildFeatureMatrix } from '../src/core/discovery/features';
import { ALL_ARCHETYPES } from '../src/core/discovery/generator';
import {
  deleteDiscoverySession,
  deletePromotedStrategy,
  deleteStrategyCandidate,
  getDiscoverySession,
  getPromotedStrategy,
  getStrategyCandidate,
  listDiscoveryEvents,
  listDiscoverySessions,
  listPromotedStrategies,
  listStrategyCandidates,
  upsertDiscoverySession,
  upsertPromotedStrategy,
  upsertStrategyCandidate,
} from './discoveryStore';
import {
  evaluateCandidateFinalHoldoutOnce,
  evaluateCandidateNow,
  loadPreparedDatasetSplit,
  optimizeCandidateTpSlParetoNow,
  pauseDiscoverySession,
  startDiscoverySessionLoop,
  stopDiscoverySession,
} from './discoveryRunner';
import {
  GeminiResearcherError,
  generateStrategiesWithGemini,
  getGeminiAiStatus,
  mutateStrategyWithGemini,
} from './geminiResearcher';
import { getDataset, StorageError } from './storage';

const VALID_ARCH_SET = new Set<StrategyArchetype>(ALL_ARCHETYPES);

function mapErr(res: Response, err: unknown, fallback: string): void {
  if (err instanceof GeminiResearcherError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  if (err instanceof StorageError) {
    const status =
      err.code === 'NOT_FOUND'
        ? 404
        : err.code === 'HOLDOUT_BLOCKED' || err.code === 'HOLDOUT_ALREADY_CONSUMED'
        ? 403
        : 400;
    res.status(status).json({ error: err.message, code: err.code });
    return;
  }
  res.status(400).json({ error: err instanceof Error ? err.message : fallback });
}

export function registerDiscoveryRoutes(app: Express): void {
  app.get('/api/discovery/ai-status', (_req, res) => {
    res.json({ status: getGeminiAiStatus() });
  });

  app.get('/api/discovery/sessions', (_req, res) => {
    try {
      res.json({ sessions: listDiscoverySessions() });
    } catch (err) {
      mapErr(res, err, 'خطا در خواندن فهرست جلسات کشف');
    }
  });

  app.get('/api/discovery/sessions/:id', (req, res) => {
    try {
      const session = getDiscoverySession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'جلسه کشف یافت نشد' });
        return;
      }
      const events = listDiscoveryEvents(session.id, 180);
      const candidates = listStrategyCandidates({ sessionId: session.id, limit: 300 });
      res.json({ session, events, candidates });
    } catch (err) {
      mapErr(res, err, 'خطا در خواندن جزئیات جلسه کشف');
    }
  });

  app.post('/api/discovery/sessions', (req, res) => {
    try {
      const body = (req.body ?? {}) as Partial<DiscoverySessionConfig> & { name?: string };
      const datasetId = String(body.datasetId ?? '').trim();
      const ds = getDataset(datasetId);
      if (!ds) {
        res.status(404).json({ error: 'مجموعه داده اصلی یافت نشد' });
        return;
      }
      const mode: DiscoveryEngineMode =
        body.mode === 'gemini_researcher' ? 'gemini_researcher' : 'local_engine';

      // Honest check: fail fast if user picked Gemini mode with no API key
      if (mode === 'gemini_researcher') {
        const aiStatus = getGeminiAiStatus();
        if (!aiStatus.configured) {
          res.status(503).json({
            error: aiStatus.message,
            code: 'GEMINI_KEY_MISSING',
          });
          return;
        }
      }

      const timeframe = String(body.timeframe ?? ds.baseTimeframe).trim() as TimeframeId;
      const maxGenerations = Math.max(1, Math.min(8, Math.round(Number(body.maxGenerations ?? 3))));
      const initialPopulation = Math.max(2, Math.min(10, Math.round(Number(body.initialPopulation ?? 6))));
      const mutationsPerGeneration = Math.max(1, Math.min(6, Math.round(Number(body.mutationsPerGeneration ?? 4))));
      const feeBpsPerSide = Math.max(0, Math.min(50, Number(body.feeBpsPerSide ?? 4)));
      const slippageBpsPerSide = Math.max(0, Math.min(50, Number(body.slippageBpsPerSide ?? 2)));
      const seed = Number.isFinite(Number(body.seed)) ? Math.round(Number(body.seed)) : Math.floor(Date.now() % 1_000_000);
      const crossDatasetIds = Array.isArray(body.crossDatasetIds)
        ? [...new Set(body.crossDatasetIds.map((x) => String(x).trim()).filter((x) => x && x !== datasetId))].slice(0, 4)
        : [];
      const focusArchetypes = Array.isArray(body.focusArchetypes)
        ? body.focusArchetypes.filter((a): a is StrategyArchetype => VALID_ARCH_SET.has(a))
        : undefined;

      const config: DiscoverySessionConfig = {
        mode,
        datasetId,
        crossDatasetIds,
        timeframe,
        maxGenerations,
        initialPopulation,
        mutationsPerGeneration,
        feeBpsPerSide,
        slippageBpsPerSide,
        seed,
        focusArchetypes: focusArchetypes && focusArchetypes.length > 0 ? focusArchetypes : undefined,
        allowOrderflowFeatures: body.allowOrderflowFeatures !== false,
      };

      const now = Date.now();
      const session: DiscoverySession = {
        id: `disc_${crypto.randomBytes(5).toString('hex')}`,
        name:
          String(body.name ?? '').trim().slice(0, 90) ||
          `کشف ${ds.symbol} (${timeframe}) · ${new Date(now).toISOString().slice(11, 16)}`,
        status: 'idle',
        mode,
        datasetId,
        crossDatasetIds,
        timeframe,
        config,
        progress: {
          currentGeneration: 0,
          totalGenerations: maxGenerations,
          phase: 'idle',
          candidatesCreated: 0,
          candidatesEvaluated: 0,
          validatedCount: 0,
          needsMoreTestingCount: 0,
          rejectedCount: 0,
          bestScore: null,
          bestCandidateId: null,
        },
        lastError: null,
        startedAt: null,
        updatedAt: now,
        finishedAt: null,
        createdAt: now,
      };
      upsertDiscoverySession(session);
      res.status(201).json({ session });
    } catch (err) {
      mapErr(res, err, 'خطا در ایجاد جلسه کشف استراتژی');
    }
  });

  app.post('/api/discovery/sessions/:id/start', (req, res) => {
    try {
      const session = startDiscoverySessionLoop(req.params.id);
      res.json({ session });
    } catch (err) {
      mapErr(res, err, 'خطا در آغاز اجرای جلسه کشف');
    }
  });

  app.post('/api/discovery/sessions/:id/resume', (req, res) => {
    try {
      const session = startDiscoverySessionLoop(req.params.id);
      res.json({ session });
    } catch (err) {
      mapErr(res, err, 'خطا در ادامه اجرای جلسه کشف');
    }
  });

  app.post('/api/discovery/sessions/:id/pause', (req, res) => {
    try {
      const session = pauseDiscoverySession(req.params.id);
      res.json({ session });
    } catch (err) {
      mapErr(res, err, 'خطا در مکث جلسه کشف');
    }
  });

  app.post('/api/discovery/sessions/:id/stop', (req, res) => {
    try {
      const session = stopDiscoverySession(req.params.id);
      res.json({ session });
    } catch (err) {
      mapErr(res, err, 'خطا در توقف جلسه کشف');
    }
  });

  app.delete('/api/discovery/sessions/:id', (req, res) => {
    try {
      stopDiscoverySession(req.params.id);
      deleteDiscoverySession(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      mapErr(res, err, 'خطا در حذف جلسه کشف');
    }
  });

  // Candidates
  app.get('/api/discovery/candidates', (req, res) => {
    try {
      const sessionId = typeof req.query.sessionId === 'string' && req.query.sessionId.trim() ? req.query.sessionId.trim() : undefined;
      const status = typeof req.query.status === 'string' && req.query.status.trim() ? (req.query.status.trim() as CandidateStatus) : undefined;
      const limit = Number(req.query.limit ?? 200);
      res.json({
        candidates: listStrategyCandidates({
          sessionId,
          status,
          limit: Number.isFinite(limit) ? limit : 200,
        }),
      });
    } catch (err) {
      mapErr(res, err, 'خطا در خواندن فهرست کاندیدها');
    }
  });

  app.get('/api/discovery/candidates/:id', (req, res) => {
    try {
      const candidate = getStrategyCandidate(req.params.id);
      if (!candidate) {
        res.status(404).json({ error: 'کاندید یافت نشد' });
        return;
      }
      res.json({
        candidate,
        explanationFa: describeStrategySpecFa(candidate.spec),
      });
    } catch (err) {
      mapErr(res, err, 'خطا در خواندن جزئیات کاندید');
    }
  });

  app.delete('/api/discovery/candidates/:id', (req, res) => {
    try {
      deleteStrategyCandidate(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      mapErr(res, err, 'خطا در حذف کاندید');
    }
  });

  app.post('/api/discovery/candidates/:id/evaluate', (req, res) => {
    try {
      const body = (req.body ?? {}) as { splitSegment?: string; crossDatasetIds?: string[] };
      if (body.splitSegment === 'holdout') {
        res.status(403).json({
          error: 'ارزیابی مکرر روی بازه Frozen Holdout مسدود است. فقط از درگاه یک‌بارمصرف /holdout استفاده کنید.',
          code: 'HOLDOUT_BLOCKED',
        });
        return;
      }
      const cand = getStrategyCandidate(req.params.id);
      if (!cand) {
        res.status(404).json({ error: 'کاندید یافت نشد' });
        return;
      }
      const session = cand.sessionId ? getDiscoverySession(cand.sessionId) : null;
      const crossIds = Array.isArray(body.crossDatasetIds)
        ? body.crossDatasetIds
        : session?.crossDatasetIds ?? [];

      const evalRes = evaluateCandidateNow({
        spec: cand.spec,
        datasetId: cand.datasetId,
        crossDatasetIds: crossIds,
        timeframe: cand.timeframe,
      });

      const updated: StrategyCandidate = {
        ...cand,
        dataTier: evalRes.dataTier,
        status: cand.status === 'promoted' ? 'promoted' : evalRes.status,
        statusReasons: evalRes.statusReasons,
        discoveryMetrics: evalRes.discoveryMetrics,
        validationMetrics: evalRes.validationMetrics,
        crossDatasetResults: evalRes.crossDatasetResults,
        diagnosis: evalRes.diagnosis,
        score: evalRes.score,
        updatedAt: Date.now(),
      };
      upsertStrategyCandidate(updated);
      res.json({ candidate: updated });
    } catch (err) {
      mapErr(res, err, 'خطا در اعتبارسنجی مجدد کاندید');
    }
  });

  app.post('/api/discovery/candidates/:id/optimize-tp-sl', (req, res) => {
    try {
      const saveBalancedVariant = req.body?.saveBalancedVariant !== false;
      const out = optimizeCandidateTpSlParetoNow(req.params.id, { saveBalancedVariant });
      res.json({
        candidate: out.candidate,
        evaluatedConfigsCount: out.result.evaluatedConfigsCount,
        atrVsPctComparison: out.result.atrVsPctComparison,
        paretoWinners: out.result.paretoWinners,
        savedVariant: out.savedVariant,
      });
    } catch (err) {
      mapErr(res, err, 'خطا در بهینه‌سازی مستقل TP/SL کاندید');
    }
  });

  app.post('/api/discovery/candidates/:id/holdout', (req, res) => {
    try {
      const confirmConsume = Boolean(req.body?.confirmConsume);
      const updated = evaluateCandidateFinalHoldoutOnce({
        candidateId: req.params.id,
        confirmConsume,
      });
      res.json({ candidate: updated });
    } catch (err) {
      mapErr(res, err, 'خطا در ارزیابی نهایی Holdout کاندید');
    }
  });

  app.post('/api/discovery/candidates/:id/overlay', (req, res) => {
    try {
      const cand = getStrategyCandidate(req.params.id);
      if (!cand) {
        res.status(404).json({ error: 'کاندید یافت نشد' });
        return;
      }
      const segment = req.body?.segment === 'validation' ? 'validation' : 'discovery';
      const metrics = segment === 'validation' ? cand.validationMetrics : cand.discoveryMetrics;
      const primary = loadPreparedDatasetSplit(cand.datasetId, cand.timeframe);
      const segCandles = segment === 'validation' ? primary.validationCandles : primary.discoveryCandles;
      const fm = buildFeatureMatrix(segCandles, {
        emaFastPeriod: cand.spec.emaFastPeriod,
        emaSlowPeriod: cand.spec.emaSlowPeriod,
        donchianPeriod: cand.spec.donchianPeriod,
        atrPeriod: cand.spec.atrPeriod,
        dataTier: primary.dataTier,
        timeframe: cand.timeframe,
        htfConfig: cand.spec.htfConfig,
      });
      const overlay = buildCandidateChartOverlay({
        candidateId: cand.id,
        candidateName: cand.name,
        symbol: primary.dataset.symbol,
        timeframe: cand.timeframe,
        trades: metrics?.tradesSample ?? [],
        htfSegments: fm.htfSegments,
      });
      res.json({
        datasetId: cand.datasetId,
        timeframe: cand.timeframe,
        overlay,
      });
    } catch (err) {
      mapErr(res, err, 'خطا در آماده‌سازی لایه نمودار کاندید');
    }
  });

  // Promotion (explicit user confirmation only; leaves trend_staged_v1 & fake_breakout_v1 untouched)
  app.post('/api/discovery/candidates/:id/promote', (req, res) => {
    try {
      const cand = getStrategyCandidate(req.params.id);
      if (!cand) {
        res.status(404).json({ error: 'کاندید یافت نشد' });
        return;
      }
      const allowOverride = Boolean(req.body?.allowOverride);
      if (cand.status !== 'validated' && cand.status !== 'promoted' && !allowOverride) {
        res.status(400).json({
          error: 'این کاندید هنوز برچسب «اعتبارسنجی‌شده» نگرفته است. برای افزودن دستی، تأیید آگاهانه (override) لازم است.',
          code: 'NOT_VALIDATED',
        });
        return;
      }
      const customName = String(req.body?.name ?? '').trim().slice(0, 80);
      const promo: PromotedStrategy = {
        id: `promo_${crypto.randomBytes(5).toString('hex')}`,
        candidateId: cand.id,
        name: customName || cand.name,
        description: cand.hypothesis,
        archetype: cand.rootArchetype,
        spec: cand.spec,
        sourceDatasetId: cand.datasetId,
        sourceTimeframe: cand.timeframe,
        sourceDataTier: cand.dataTier,
        validationSnapshot: cand.validationMetrics
          ? {
              netReturnPct: cand.validationMetrics.netReturnPct,
              profitFactor: cand.validationMetrics.profitFactor,
              expectancyR: cand.validationMetrics.expectancyR,
              maxDrawdownPct: cand.validationMetrics.maxDrawdownPct,
              tradeCount: cand.validationMetrics.tradeCount,
              status: cand.status,
            }
          : null,
        promotedAt: Date.now(),
        status: 'active',
      };
      upsertPromotedStrategy(promo);
      upsertStrategyCandidate({
        ...cand,
        status: 'promoted',
        updatedAt: Date.now(),
      });
      res.status(201).json({ promoted: promo });
    } catch (err) {
      mapErr(res, err, 'خطا در تأیید و ثبت استراتژی مستقل');
    }
  });

  app.get('/api/discovery/promoted', (_req, res) => {
    try {
      res.json({ strategies: listPromotedStrategies() });
    } catch (err) {
      mapErr(res, err, 'خطا در خواندن استراتژی‌های تأییدشده');
    }
  });

  app.post('/api/discovery/promoted/:id/run', (req, res) => {
    try {
      const promo = getPromotedStrategy(req.params.id);
      if (!promo) {
        res.status(404).json({ error: 'استراتژی تأییدشده یافت نشد' });
        return;
      }
      const datasetId = String(req.body?.datasetId ?? promo.sourceDatasetId).trim();
      const timeframe = String(req.body?.timeframe ?? promo.sourceTimeframe).trim() as TimeframeId;
      const evalRes = evaluateCandidateNow({
        spec: promo.spec,
        datasetId,
        crossDatasetIds: [],
        timeframe,
      });
      const primary = loadPreparedDatasetSplit(datasetId, evalRes.timeframe);
      const valFm = buildFeatureMatrix(primary.validationCandles, {
        emaFastPeriod: promo.spec.emaFastPeriod,
        emaSlowPeriod: promo.spec.emaSlowPeriod,
        donchianPeriod: promo.spec.donchianPeriod,
        atrPeriod: promo.spec.atrPeriod,
        dataTier: primary.dataTier,
        timeframe: evalRes.timeframe,
        htfConfig: promo.spec.htfConfig,
      });
      const overlay = buildCandidateChartOverlay({
        candidateId: promo.id,
        candidateName: promo.name,
        symbol: primary.dataset.symbol ?? 'SYMBOL',
        timeframe: evalRes.timeframe,
        trades: evalRes.validationMetrics.tradesSample,
        htfSegments: valFm.htfSegments,
      });
      res.json({
        promoted: promo,
        discoveryMetrics: evalRes.discoveryMetrics,
        validationMetrics: evalRes.validationMetrics,
        overlay,
      });
    } catch (err) {
      mapErr(res, err, 'خطا در اجرای استراتژی مستقل');
    }
  });

  app.delete('/api/discovery/promoted/:id', (req, res) => {
    try {
      deletePromotedStrategy(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      mapErr(res, err, 'خطا در حذف استراتژی تأییدشده');
    }
  });

  // Explicit on-demand AI ideation / mutation endpoints
  app.post('/api/discovery/ai/ideate', async (req, res) => {
    try {
      const datasetId = String(req.body?.datasetId ?? '').trim();
      const timeframe = String(req.body?.timeframe ?? '15m').trim() as TimeframeId;
      const count = Math.max(1, Math.min(4, Number(req.body?.count ?? 2)));
      const primary = loadPreparedDatasetSplit(datasetId, timeframe);
      const proposals = await generateStrategiesWithGemini({
        count,
        symbol: primary.dataset.symbol,
        timeframe: primary.timeframe,
        allowOrderflow: primary.dataTier === 'orderflow_native',
        feeBpsPerSide: Number(req.body?.feeBpsPerSide ?? 4),
        slippageBpsPerSide: Number(req.body?.slippageBpsPerSide ?? 2),
        memorySummary: String(req.body?.memorySummary ?? ''),
      });
      res.json({ proposals });
    } catch (err) {
      mapErr(res, err, 'خطا در ایده‌پردازی هوشمند با Gemini');
    }
  });

  app.post('/api/discovery/ai/critique-mutate', async (req, res) => {
    try {
      const cand = getStrategyCandidate(String(req.body?.candidateId ?? ''));
      if (!cand || !cand.discoveryMetrics || !cand.diagnosis) {
        res.status(404).json({ error: 'کاندید ارزیابی‌شده برای جهش هوشمند یافت نشد' });
        return;
      }
      const proposal = await mutateStrategyWithGemini({
        parentName: cand.name,
        parentSpec: cand.spec,
        metrics: cand.discoveryMetrics,
        diagnosis: cand.diagnosis,
        allowOrderflow: cand.dataTier === 'orderflow_native',
        feeBpsPerSide: cand.spec.feeBpsPerSide,
        slippageBpsPerSide: cand.spec.slippageBpsPerSide,
        generation: cand.generation + 1,
      });
      const check = validateStrategySpec(proposal.spec);
      if (!check.valid) {
        res.status(400).json({ error: check.errors.join(' | ') });
        return;
      }
      res.json({ proposal });
    } catch (err) {
      mapErr(res, err, 'خطا در تحلیل و جهش هوشمند با Gemini');
    }
  });
}
