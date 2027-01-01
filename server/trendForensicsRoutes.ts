import type express from 'express';
import type { TimeframeId } from '../src/types/market';
import type {
  ResearchJourneyState,
  ResearchJourneyStep,
  TrendFinalHoldoutEvaluation,
  TrendHypothesis,
  TrendModel,
  TrendModelAlgorithmId,
  TrendModelStatus,
  TrendModelVersion,
  TrendPredictionOutcome,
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
  normalizeTransferMode,
  stableFingerprint,
} from '../src/core/trendForensics/defaults';
import { buildForensicsFeatureMatrix } from '../src/core/trendForensics/features/forensicsFeatures';
import { buildMatchedControls } from '../src/core/trendForensics/controls/matchedControls';
import { buildSplitTimeline } from '../src/core/trendForensics/timeline/splitTimeline';
import {
  buildModelArtifactFromGenome,
  checkModelCompatibility,
  computeModelFingerprint,
  fitModelCalibration,
  generateModelPredictions,
  scoreModelAtBar,
  validateModelArtifact,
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
import { getDataset, listDatasets, loadCandles } from './storage';
import { getGeminiAiStatus, proposeTrendForensicsHypothesesWithGemini } from './geminiResearcher';
import {
  guardResearchCandlesAccess,
  listTrendHoldoutAuditLogs,
} from './researchDataAccessGuard';
import {
  appendTrendExperiments,
  countTotalTrendExperiments,
  countTrendPredictions,
  deleteTrendForensicsRun,
  deleteTrendModel,
  getFinalHoldoutEvaluation,
  getTrendForensicsRun,
  getTrendGenome,
  getTrendHypothesis,
  getTrendModel,
  getTrendModelVersion,
  insertTrendPredictions,
  listFinalHoldoutEvaluations,
  listJobCheckpoints,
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
  listTrendPredictionsPaginated,
  saveFinalHoldoutEvaluation,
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

const ORDERFLOW_NATIVE_FEATURES = new Set<string>([
  'takerImbalance1',
  'takerImbalance3',
  'orderflowAbsorption',
]);

function badReq(res: express.Response, message: string, status = 400): void {
  res.status(status).json({ error: message });
}

function enrichRun(run: ReturnType<typeof getTrendForensicsRun>) {
  if (!run) return null;
  return { ...run, checkpoints: listJobCheckpoints(run.id) };
}

function computeHasSecondRealSymbol(primaryDatasetId?: string): boolean {
  const realDatasets = listDatasets().filter((d) => d.exchange !== 'simulator');
  if (realDatasets.length < 2) return false;
  if (!primaryDatasetId) {
    return new Set(realDatasets.map((d) => d.symbol)).size >= 2;
  }
  const primary = realDatasets.find((d) => d.id === primaryDatasetId);
  if (!primary) return new Set(realDatasets.map((d) => d.symbol)).size >= 2;
  return realDatasets.some((d) => d.id !== primary.id && d.symbol !== primary.symbol);
}

export function registerTrendForensicsRoutes(app: express.Application): void {
  // ── Status & AI availability ─────────────────────────────────────────────
  app.get('/api/trend-forensics/status', (_req, res) => {
    try {
      res.json({
        aiStatus: getGeminiAiStatus(),
        runsCount: listTrendForensicsRuns(undefined, 200).length,
        modelsCount: listTrendModels(false).length,
        pendingPredictionsCount: countTrendPredictions({ status: 'PENDING' }),
        finalHoldoutEvaluationsCount: listFinalHoldoutEvaluations().length,
        holdoutAuditLogsCount: listTrendHoldoutAuditLogs(undefined, 500).length,
        hasSecondRealSymbol: computeHasSecondRealSymbol(),
      });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در وضعیت تحلیل روند', 500);
    }
  });

  // ── Guided 11-Step Research Journey State ────────────────────────────────
  app.get('/api/trend-forensics/journey', (req, res) => {
    try {
      const datasetId = typeof req.query.datasetId === 'string' && req.query.datasetId.trim()
        ? req.query.datasetId.trim()
        : null;
      const timeframeRaw = typeof req.query.timeframe === 'string' && req.query.timeframe.trim()
        ? (req.query.timeframe.trim() as TimeframeId)
        : null;

      const datasets = listDatasets();
      const realDatasets = datasets.filter((d) => d.exchange !== 'simulator');
      const selectedDs = datasetId ? datasets.find((d) => d.id === datasetId) ?? null : realDatasets[0] ?? datasets[0] ?? null;
      const hasSecondRealSymbol = computeHasSecondRealSymbol(selectedDs?.id);

      const closedCount = selectedDs ? loadCandles(selectedDs.id).filter((c) => c.status !== 'forming').length : 0;
      const runs = selectedDs
        ? listTrendForensicsRuns(selectedDs.id, 30)
        : listTrendForensicsRuns(undefined, 30);
      const latestRun = runs[0] ?? null;
      const completedRun = runs.find((r) => r.status === 'completed') ?? null;
      const activeRun = runs.find((r) => r.status === 'running') ?? null;
      const pausedRun = runs.find((r) => r.status === 'paused') ?? null;

      const genomes = completedRun ? listTrendGenomes({ runId: completedRun.id }) : [];
      const models = listTrendModels(false);
      const deployments = listTrendDeployments();
      const totalPreds = countTrendPredictions();
      const pendingPreds = countTrendPredictions({ status: 'PENDING' });
      const resolvedPreds = totalPreds - pendingPreds;
      const finalHoldouts = listFinalHoldoutEvaluations();
      const hasNullPass = completedRun?.summary?.nullMarketStatus === 'PASS';
      const hasNullInconclusive = completedRun?.summary?.nullMarketStatus === 'INCONCLUSIVE';

      const prerequisites: ResearchJourneyState['prerequisites'] = [
        {
          key: 'dataset_closed_bars',
          labelFa: 'کندل‌های بسته‌شده واقعی',
          status: !selectedDs
            ? 'not_done'
            : selectedDs.exchange === 'simulator'
              ? 'needs_review'
              : closedCount >= 120
                ? 'ready'
                : 'insufficient',
          detailFa: !selectedDs
            ? 'هیچ دیتاستی انتخاب نشده است.'
            : `${selectedDs.symbol} (${selectedDs.exchange}) · ${closedCount} کندل بسته‌شده واقعی`,
        },
        {
          key: 'second_real_symbol',
          labelFa: 'نماد واقعی دوم (تست انتقال)',
          status: hasSecondRealSymbol ? 'ready' : 'not_done',
          detailFa: hasSecondRealSymbol
            ? 'حداقل دو نماد واقعی برای ارزیابی Cross-Symbol موجود است.'
            : 'تنها یک نماد واقعی موجود است؛ تست انتقال فعلاً بازتولید همان نماد یا شبیه‌ساز خواهد بود.',
        },
        {
          key: 'discovery_run',
          labelFa: 'اجرای کشف روند (Discovery)',
          status: completedRun
            ? 'ready'
            : activeRun
              ? 'needs_review'
              : 'not_done',
          detailFa: completedRun
            ? `${completedRun.summary?.totalConsensusEvents ?? 0} رویداد اجماعی · ${completedRun.summary?.fdrSurvivorsCount ?? 0} بازمانده BH-FDR`
            : 'هنوز اجرای تکمیل‌شده‌ای ثبت نشده است.',
        },
        {
          key: 'null_market_check',
          labelFa: 'آزمون Null-Market',
          status: !completedRun
            ? 'not_done'
            : hasNullPass
              ? 'ready'
              : hasNullInconclusive
                ? 'needs_review'
                : 'invalid',
          detailFa: !completedRun
            ? 'پس از Discovery اجرا می‌شود.'
            : completedRun.summary?.nullMarketStatus === 'PASS'
              ? 'بازماندگان واقعی از بازه تصادفی فراتر رفتند.'
              : completedRun.summary?.nullMarketStatus === 'INCONCLUSIVE'
                ? 'نامشخص (۰ در برابر ۰ یا تعداد نمونه ناکافی).'
                : completedRun.summary?.nullMarketStatus === 'FAIL'
                  ? 'هشدار: نرخ کشف کاذب در بازار تصادفی بالاست.'
                  : 'اجرا نشده است.',
        },
      ];

      const mapRunStatus = (): ResearchJourneyStep['status'] => {
        if (activeRun) return 'running';
        if (pausedRun && !completedRun) return 'paused';
        if (completedRun) return 'completed';
        if (latestRun?.status === 'failed') return 'failed';
        if (latestRun?.status === 'cancelled') return 'cancelled';
        return closedCount >= 40 ? 'ready' : 'insufficient_data';
      };

      const steps: ResearchJourneyStep[] = [
        {
          id: 'step_data',
          order: 1,
          titleFa: 'بررسی داده‌ها',
          tab: 'overview',
          status: !selectedDs ? 'insufficient_data' : closedCount >= 120 ? 'completed' : 'ready',
          detailFa: selectedDs ? `${selectedDs.symbol} · ${closedCount} کندل بسته‌شده` : 'دیتاست انتخاب کنید',
          prerequisiteOk: Boolean(selectedDs && closedCount >= 40),
          disabledReasonFa: !selectedDs ? 'ابتدا یک دیتاست دریافت یا انتخاب کنید.' : null,
        },
        {
          id: 'step_discovery',
          order: 2,
          titleFa: 'Discovery',
          tab: 'overview',
          status: mapRunStatus(),
          detailFa: completedRun ? `${completedRun.summary?.totalConsensusEvents ?? 0} رویداد` : 'آماده اجرا',
          prerequisiteOk: Boolean(selectedDs && closedCount >= 40),
          disabledReasonFa: closedCount < 40 ? 'حداقل ۴۰ کندل بسته‌شده لازم است.' : null,
        },
        {
          id: 'step_features',
          order: 3,
          titleFa: 'نتایج و ویژگی‌ها',
          tab: 'anatomy',
          status: completedRun
            ? (completedRun.summary?.fdrSurvivorsCount ?? 0) > 0
              ? 'completed'
              : 'inconclusive'
            : 'not_tested',
          detailFa: completedRun ? `${completedRun.summary?.fdrSurvivorsCount ?? 0} بازمانده BH-FDR` : 'پس از Discovery',
          prerequisiteOk: Boolean(completedRun),
          disabledReasonFa: !completedRun ? 'ابتدا Discovery را کامل کنید.' : null,
        },
        {
          id: 'step_genome',
          order: 4,
          titleFa: 'Genome و اعتبارسنجی',
          tab: 'genomes',
          status: genomes.some((g) => g.validityStatus === 'validated')
            ? 'validated'
            : genomes.length > 0
              ? 'completed'
              : 'not_tested',
          detailFa: genomes.length > 0 ? `${genomes.length} ژنوم شناسایی شد` : 'پس از Discovery',
          prerequisiteOk: genomes.length > 0,
          disabledReasonFa: genomes.length === 0 ? 'ژنومی برای بررسی یافت نشد.' : null,
        },
        {
          id: 'step_model',
          order: 5,
          titleFa: 'ساخت Model',
          tab: 'library',
          status: models.some((m) => m.status === 'validation_passed' || m.status === 'frozen_ready')
            ? 'validated'
            : models.length > 0
              ? 'completed'
              : genomes.length > 0
                ? 'ready'
                : 'not_tested',
          detailFa: models.length > 0 ? `${models.length} مدل ثبت‌شده` : 'مدل را از یک Genome بسازید',
          prerequisiteOk: genomes.length > 0 || models.length > 0,
          disabledReasonFa: genomes.length === 0 && models.length === 0 ? 'ابتدا یک Genome معتبر تولید کنید.' : null,
        },
        {
          id: 'step_compatibility',
          order: 6,
          titleFa: 'سازگاری و انتخاب مقصد',
          tab: 'forecast',
          status: models.length > 0 ? (hasSecondRealSymbol ? 'ready' : 'inconclusive') : 'not_tested',
          detailFa: hasSecondRealSymbol ? 'نماد واقعی دوم موجود است' : 'فقط بازتولید همان نماد / شبیه‌ساز',
          prerequisiteOk: models.length > 0,
          disabledReasonFa: models.length === 0 ? 'ابتدا یک مدل بسازید.' : null,
        },
        {
          id: 'step_apply',
          order: 7,
          titleFa: 'Zero-Shot / Target Adaptation',
          tab: 'forecast',
          status: deployments.length > 0 ? 'completed' : models.length > 0 ? 'ready' : 'not_tested',
          detailFa: deployments.length > 0 ? `${deployments.length} استقرار فعال` : 'اجرا روی نماد مقصد',
          prerequisiteOk: models.length > 0,
          disabledReasonFa: models.length === 0 ? 'ابتدا مدل را ایجاد کنید.' : null,
        },
        {
          id: 'step_ledger',
          order: 8,
          titleFa: 'Prediction Ledger',
          tab: 'forecast',
          status: totalPreds > 0 ? 'completed' : 'not_tested',
          detailFa: `${totalPreds} پیش‌بینی (${pendingPreds} در انتظار)`,
          prerequisiteOk: totalPreds > 0,
          disabledReasonFa: totalPreds === 0 ? 'هنوز پیش‌بینی ثبت نشده است.' : null,
        },
        {
          id: 'step_resolve',
          order: 9,
          titleFa: 'حل‌وفصل Outcome',
          tab: 'forecast',
          status: resolvedPreds > 0 ? 'completed' : pendingPreds > 0 ? 'pending_eval' : 'not_tested',
          detailFa: `${resolvedPreds} حل‌وفصل‌شده`,
          prerequisiteOk: totalPreds > 0,
          disabledReasonFa: totalPreds === 0 ? 'ابتدا پیش‌بینی بسازید.' : null,
        },
        {
          id: 'step_holdout',
          order: 10,
          titleFa: 'Final Holdout Evaluation',
          tab: 'forecast',
          status: finalHoldouts.length > 0 ? 'validated' : models.length > 0 ? 'blocked_holdout' : 'not_tested',
          detailFa: finalHoldouts.length > 0 ? `${finalHoldouts.length} ارزیابی تغییرناپذیر` : 'قفل‌شده (نیازمند تأیید صریح)',
          prerequisiteOk: models.length > 0,
          disabledReasonFa: models.length === 0 ? 'ابتدا مدل منجمد داشته باشید.' : null,
        },
        {
          id: 'step_report',
          order: 11,
          titleFa: 'گزارش نهایی',
          tab: 'overview',
          status: finalHoldouts.length > 0 ? 'validated' : completedRun ? 'ready' : 'not_tested',
          detailFa: finalHoldouts.length > 0 ? 'آماده جمع‌بندی علمی' : 'پس از ارزیابی نهایی',
          prerequisiteOk: Boolean(completedRun),
          disabledReasonFa: !completedRun ? 'ابتدا یک چرخه تحلیل را کامل کنید.' : null,
        },
      ];

      let nextAction: ResearchJourneyState['nextAction'] = {
        stepId: 'step_discovery',
        labelFa: 'اجرای کشف روند (Discovery)',
        tab: 'overview',
        reasonFa: 'با داده‌های بسته‌شده موجود یک اجرای Discovery جدید آغاز کنید.',
      };
      if (activeRun) {
        nextAction = {
          stepId: 'step_discovery',
          labelFa: 'پایش اجرای در حال انجام',
          tab: 'overview',
          reasonFa: `اجرای «${activeRun.name}» اکنون در حال پردازش است.`,
        };
      } else if (pausedRun && !completedRun) {
        nextAction = {
          stepId: 'step_discovery',
          labelFa: 'ادامه اجرای متوقف‌شده',
          tab: 'overview',
          reasonFa: 'چک‌پوینت مراحل قبلی ذخیره شده و می‌توانید اجرا را ادامه دهید.',
        };
      } else if (completedRun && genomes.length === 0) {
        nextAction = {
          stepId: 'step_features',
          labelFa: 'بررسی نتایج و ویژگی‌های کشف‌شده',
          tab: 'anatomy',
          reasonFa: 'آماده تحلیل یافته‌های آماری و بازماندگان BH-FDR هستید.',
        };
      } else if (completedRun && genomes.length > 0 && models.length === 0) {
        nextAction = {
          stepId: 'step_genome',
          labelFa: 'بررسی Genome و ساخت اولین Model',
          tab: 'genomes',
          reasonFa: `${genomes.length} ژنوم روند آماده تبدیل به مدل الگو است.`,
        };
      } else if (models.length > 0 && deployments.length === 0) {
        nextAction = {
          stepId: 'step_apply',
          labelFa: 'بررسی سازگاری و اجرای مدل روی نماد مقصد',
          tab: 'forecast',
          reasonFa: 'مدل آماده بررسی سازگاری و ثبت پیش‌بینی در Prediction Ledger است.',
        };
      } else if (pendingPreds > 0) {
        nextAction = {
          stepId: 'step_resolve',
          labelFa: 'حل‌وفصل پیش‌بینی‌های در انتظار',
          tab: 'forecast',
          reasonFa: `${pendingPreds} پیش‌بینی در انتظار تعیین وضعیت Outcome هستند.`,
        };
      } else if (models.length > 0 && finalHoldouts.length === 0) {
        nextAction = {
          stepId: 'step_holdout',
          labelFa: 'بازبینی و اجرای Final Holdout Evaluation',
          tab: 'forecast',
          reasonFa: 'مدل را در صورت آمادگی یک‌بار روی Frozen Holdout بسنجید.',
        };
      } else if (finalHoldouts.length > 0) {
        nextAction = {
          stepId: 'step_report',
          labelFa: 'مرور گزارش نهایی و شواهد تغییرناپذیر',
          tab: 'overview',
          reasonFa: 'ارزیابی نهایی Holdout ثبت شده و قابل بازبینی است.',
        };
      }

      const payload: ResearchJourneyState = {
        datasetId: selectedDs?.id ?? null,
        timeframe: timeframeRaw ?? selectedDs?.baseTimeframe ?? null,
        steps,
        nextAction,
        prerequisites,
        holdoutConsumed: finalHoldouts.length > 0,
        finalHoldoutCount: finalHoldouts.length,
        hasSecondRealSymbol,
        updatedAt: Date.now(),
      };
      res.json(payload);
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در محاسبه مسیر پژوهش', 500);
    }
  });

  // ── Runs CRUD / Execute / Pause / Resume / Cancel ────────────────────────
  app.get('/api/trend-forensics/runs', (req, res) => {
    try {
      const datasetId = typeof req.query.datasetId === 'string' ? req.query.datasetId : undefined;
      const runs = listTrendForensicsRuns(datasetId, 50).map((r) => ({
        ...r,
        checkpoints: listJobCheckpoints(r.id),
      }));
      res.json({ runs });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در دریافت لیست اجراها', 500);
    }
  });

  app.get('/api/trend-forensics/runs/:id', (req, res) => {
    const run = enrichRun(getTrendForensicsRun(req.params.id));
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

  // ── Hypotheses, Offline & Gemini AI Researcher, Deterministic Test, Null ─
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

      const rawAiHyps = await proposeTrendForensicsHypothesesWithGemini({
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
      // Enforce strictly unverified status until user runs deterministic test
      const aiHyps: TrendHypothesis[] = rawAiHyps.map((h) => ({
        ...h,
        status: 'not_tested',
        testResultSummary: null,
      }));
      upsertTrendHypotheses(aiHyps);
      res.json({ source: 'gemini_ai', hypotheses: aiHyps });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در تولید فرضیه', 400);
    }
  });

  app.post('/api/trend-forensics/hypotheses/:id/test', (req, res) => {
    try {
      const hyp = getTrendHypothesis(req.params.id);
      if (!hyp) return badReq(res, 'فرضیه یافت نشد', 404);
      const run = hyp.runId ? getTrendForensicsRun(hyp.runId) : listTrendForensicsRuns(undefined, 1)[0];
      if (!run) return badReq(res, 'اجرای مبنای فرضیه یافت نشد', 404);
      const ds = getDataset(run.datasetId);
      if (!ds) return badReq(res, 'دیتاست مبنای فرضیه یافت نشد', 404);

      // Mark test running first
      upsertTrendHypotheses([{ ...hyp, status: 'test_running' }]);

      // Enforce Holdout isolation via Guard
      const base = loadCandles(ds.id);
      const tfCandles = run.timeframe === ds.baseTimeframe ? base : aggregateCandles(base, ds.baseTimeframe, run.timeframe);
      const guarded = guardResearchCandlesAccess({
        datasetId: ds.id,
        timeframe: run.timeframe,
        allCandles: tfCandles,
        scope: 'discovery_and_validation',
        action: 'hypothesis_deterministic_test',
        runId: run.id,
      });
      const events = listTrendEvents({ runId: run.id, direction: hyp.direction, limit: 300 });
      const relevantStats = run.featureStats.filter(
        (fs) => fs.direction === hyp.direction && fs.stage === hyp.stage && hyp.featureIds.includes(fs.featureId)
      );

      let nextStatus: TrendHypothesis['status'] = 'inconclusive';
      let noteFa = 'شواهد آماری کافی در این اجرا یافت نشد.';
      let rawN = 0;
      let effectiveN = 0;
      let cohensD: number | null = null;
      let fdrQValue: number | null = null;
      let blockStabilityPct = 0;

      if (relevantStats.length > 0) {
        const best = [...relevantStats].sort((a, b) => (a.fdrQValue ?? 1) - (b.fdrQValue ?? 1))[0];
        rawN = best.rawN;
        effectiveN = best.effectiveN;
        cohensD = best.cohensD;
        fdrQValue = best.fdrQValue;
        blockStabilityPct = best.blockStabilityPct;
        if (best.unavailableReason || best.rawN < 5) {
          nextStatus = 'inconclusive';
          noteFa = best.unavailableReason ?? 'تعداد نمونه برای آزمون قطعی ناکافی است.';
        } else if (best.fdrSignificant && best.blockStabilityPct >= 55 && Math.abs(best.cohensD ?? 0) >= 0.35) {
          nextStatus = 'supported';
          noteFa = `پشتیبانی‌شده در Discovery/Validation (${guarded.candles.length} کندل بدون Holdout) · BH-FDR q=${best.fdrQValue}`;
        } else if ((best.fdrQValue ?? 1) > 0.25 && Math.abs(best.cohensD ?? 0) < 0.25) {
          nextStatus = 'rejected';
          noteFa = `ردشده: اندازه اثر ناچیز (d=${best.cohensD}) و عدم عبور از BH-FDR (q=${best.fdrQValue}).`;
        } else {
          nextStatus = 'inconclusive';
          noteFa = `نامشخص: اندازه اثر یا پایداری بلوکی (${best.blockStabilityPct}%) به آستانه قاطع نرسید.`;
        }
      } else {
        noteFa = 'هیچ ویژگی قابل‌اندازه‌گیری منطبق با این فرضیه در اجرای مبنا وجود ندارد.';
      }

      const tested: TrendHypothesis = {
        ...hyp,
        status: nextStatus,
        testResultSummary: {
          rawN,
          effectiveN,
          cohensD,
          fdrQValue,
          blockStabilityPct,
          inferenceLevel: 'association',
          noteFa: `${noteFa} · پیوند به ${events.length} رویداد روند`,
        },
      };
      upsertTrendHypotheses([tested]);

      const priorCount = countTotalTrendExperiments();
      appendTrendExperiments([
        {
          id: `texp_hyp_${hyp.id}_${Date.now()}`,
          runId: run.id,
          hypothesisId: hyp.id,
          trialIndex: priorCount + 1,
          nameFa: `آزمون فرضیه: ${hyp.titleFa}`.slice(0, 120),
          datasetId: ds.id,
          symbol: ds.symbol,
          timeframe: run.timeframe,
          configHash: stableFingerprint({ hypId: hyp.id, features: hyp.featureIds, runId: run.id }),
          testedFeaturesCount: Math.max(1, relevantStats.length),
          rawPValue: relevantStats[0]?.pValue ?? null,
          fdrQValue,
          effectSize: cohensD,
          outcome: nextStatus === 'supported' ? 'supported' : nextStatus === 'rejected' ? 'rejected' : 'inconclusive',
          notesFa: noteFa,
          createdAt: Date.now(),
        },
      ]);

      res.json({
        hypothesis: tested,
        linkedEventIds: events.map((e) => e.id).slice(0, 50),
        holdoutProtectedBars: guarded.holdoutLockedBars,
      });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در اجرای آزمون قطعی فرضیه');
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
        seedsPerMode: 3,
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

      const guarded = guardResearchCandlesAccess({
        datasetId: ds.id,
        timeframe: run.timeframe,
        allCandles: tfCandles,
        scope: 'discovery_and_validation',
        action: 'build_model_from_genome',
        runId: run.id,
      });

      const labelHorizonBars = Math.max(...run.config.segmentation.trendScanningHorizons, run.config.forecastHorizonBars);
      const timeline = buildSplitTimeline({
        allCandles: guarded.candles,
        split: guarded.split,
        labelHorizonBars,
        featureWindowBars: 50,
        sequenceWindowBars: run.config.sequenceWindowBars,
        includeHoldout: false,
      });

      const timelineCandles = timeline.bars.map((b) => b.candle);
      const fm = buildForensicsFeatureMatrix({
        candles: timelineCandles,
        timeframe: run.timeframe,
        dataTier,
        datasetId: ds.id,
        symbol: ds.symbol,
        exchange: ds.exchange,
        marketType: ds.marketType,
      });
      const events = listTrendEvents({ runId: run.id, limit: 500 });
      const atrSeries = computeWilderAtr(timelineCandles, 14);

      // Build REAL matched negative controls strictly on Discovery timeline (NO fixed i += 8 stride!)
      const builtControls = buildMatchedControls({
        runId: run.id,
        events,
        candles: timelineCandles,
        featureRows: fm.rows,
        atrSeries,
        discoveryEndIdx: timeline.meta.discoveryRange[1],
        validationEndIdx: timeline.meta.validationRange[1],
        timeline,
        labelHorizonBars,
        cooldownBars: Math.max(5, run.config.cooldownBars),
      });
      const controlIndices = builtControls.controls
        .filter((c) => timeline.roles[c.controlBarIdx] === 'discovery')
        .map((c) => c.controlBarIdx);

      if (controlIndices.length < 2) {
        return res.status(400).json({
          error: 'تعداد کنترل‌های هم‌تراز (Matched Controls) در Discovery برای آموزش مدل کافی نیست (insufficient_controls).',
          code: 'insufficient_controls',
        });
      }

      const artifact = buildModelArtifactFromGenome({
        genome,
        algorithm,
        candles: timelineCandles,
        featureRows: fm.rows,
        events,
        controlIndices,
        sequenceWindowBars: run.config.sequenceWindowBars,
      });
      validateModelArtifact(artifact);

      const policy = {
        threshold: Math.max(0.25, Math.min(0.95, Number(body.threshold ?? run.config.matchingThreshold))),
        cooldownBars: run.config.cooldownBars,
        deduplicationBars: run.config.cooldownBars,
        invalidationAtrMult: run.config.failureAtrStop,
        horizonBars: run.config.forecastHorizonBars,
        successAtrTarget: run.config.successAtrTarget,
        failureAtrStop: run.config.failureAtrStop,
        requireDataTier: (artifact.featureIds.some((f) => ORDERFLOW_NATIVE_FEATURES.has(f))
          ? 'orderflow_native'
          : 'any') as 'any' | 'orderflow_native',
      };

      const modelId = `tm_${Date.now()}_${stableFingerprint(genome.id + algorithm).slice(0, 6)}`;
      const modelName = String(body.name ?? `${genome.name} (${algorithm})`).trim().slice(0, 120);

      // Evaluate strictly inside Validation range (never touching Purge/Embargo/Holdout!)
      const valStart = timeline.meta.validationRange[0];
      const valEnd = timeline.meta.validationRange[1];
      const rawPreds =
        valStart >= 0 && valEnd > valStart
          ? generateModelPredictions({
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
                noteFa: 'پیش از کالیبراسیون OOF',
              },
              policy,
              datasetId: ds.id,
              symbol: ds.symbol,
              timeframe: run.timeframe,
              transferMode: 'zero_shot',
              evaluationScope: 'validation',
              isSameSymbolReproduction: true,
              ambiguousPolicy: run.config.ambiguousBarPolicy,
              candles: timelineCandles,
              featureRows: fm.rows,
              atrSeries,
              isSyntheticData: ds.exchange === 'simulator',
              startBarIdx: valStart,
              endBarIdx: valEnd,
              similarSource: genome,
            })
          : [];

      const valOutcomes = new Map<string, TrendPredictionOutcome>();
      const valScores: number[] = [];
      const valLabels: number[] = [];
      for (const p of rawPreds) {
        const o = resolveSinglePrediction({
          prediction: p,
          candles: timelineCandles,
          realEvents: events,
          ambiguousPolicy: run.config.ambiguousBarPolicy,
        });
        if (o) {
          valOutcomes.set(p.id, o);
          if (o.resolvedStatus === 'SUCCESS' || o.resolvedStatus === 'FAILED') {
            valScores.push(p.rawScore);
            valLabels.push(o.resolvedStatus === 'SUCCESS' ? 1 : 0);
          }
        }
      }

      // Chronological OOF 50/50 split calibration inside Validation (Platt Scaling / PAV Isotonic)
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
        totalBarsInWindow: Math.max(1, timeline.validationIndices.length),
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
        notesFa: String(body.notesFa ?? 'ایجادشده از اعضای واقعی ژنوم روند و کنترل‌های هم‌تراز').slice(0, 400),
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

  // ── Apply Model to Target Symbol (Zero-Shot / Target Threshold Adaptation) ─
  app.post('/api/trend-forensics/apply', (req, res) => {
    try {
      const body = req.body ?? {};
      const modelId = String(body.modelId ?? '').trim();
      const datasetId = String(body.datasetId ?? '').trim();
      const timeframe = String(body.timeframe ?? '15m').trim() as TimeframeId;
      const transferMode = normalizeTransferMode(typeof body.transferMode === 'string' ? body.transferMode : undefined);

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
      const isSameSymbol = ds.symbol === model.sourceSymbol && timeframe === model.sourceTimeframe;

      // Guard strictly excludes Frozen Holdout!
      const guarded = guardResearchCandlesAccess({
        datasetId: ds.id,
        timeframe,
        allCandles: tfCandles,
        scope: 'discovery_and_validation',
        action: `apply_model_${transferMode}`,
        modelId,
        modelVersion: version.version,
        modelFingerprint: version.modelFingerprint,
      });
      const timeline = buildSplitTimeline({
        allCandles: guarded.candles,
        split: guarded.split,
        labelHorizonBars: version.policy.horizonBars,
        featureWindowBars: 50,
        sequenceWindowBars: version.artifact.sequenceLength ?? 12,
        includeHoldout: false,
      });

      const timelineCandles = timeline.bars.map((b) => b.candle);
      const evalFm = buildForensicsFeatureMatrix({
        candles: timelineCandles,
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
        availableFeatures: evalFm.featureIds,
        targetFeatureRows: evalFm.rows,
        historyBarsCount: timelineCandles.length,
        targetExchange: ds.exchange,
      });
      compat.transferMode = transferMode;
      compat.isSameSymbolReproduction = isSameSymbol;

      if (!compat.compatible && transferMode === 'zero_shot') {
        return res.status(409).json({
          error: compat.blockReasonFa ?? 'ناسازگاری داده مقصد با مدل (بدون جایگزینی جعلی).',
          compatibility: compat,
        });
      }

      const atrSeries = computeWilderAtr(timelineCandles, 14);
      const policyToUse = { ...version.policy };

      // Target Threshold Adaptation uses STRICTLY Target Discovery bars (NEVER Target Validation or Holdout!)
      if (transferMode === 'target_threshold_adaptation' || transferMode === 'target_calibrated') {
        const scores: number[] = [];
        for (const i of timeline.discoveryIndices) {
          if (i < 25) continue;
          const sc = scoreModelAtBar({
            artifact: version.artifact,
            rawFeatures: evalFm.rows[i],
            candles: timelineCandles,
            barIdx: i,
          });
          if (Number.isFinite(sc)) scores.push(sc);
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

      const valStart = timeline.meta.validationRange[0];
      const valEnd = timeline.meta.validationRange[1];
      if (valStart < 0 || valEnd <= valStart) {
        return res.status(400).json({
          error: 'بازه Validation مقصد برای ارزیابی بدون نشت داده کافی نیست.',
          compatibility: compat,
        });
      }

      const evaluationScope = isSameSymbol
        ? 'validation'
        : transferMode === 'zero_shot'
          ? 'cross_symbol'
          : 'target_validation';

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
        evaluationScope,
        isSameSymbolReproduction: isSameSymbol,
        candles: timelineCandles,
        featureRows: evalFm.rows,
        atrSeries,
        isSyntheticData,
        startBarIdx: valStart,
        endBarIdx: valEnd,
        similarSource: genome,
      });

      const insertedCount = insertTrendPredictions(preds);
      const resolveStats = resolvePendingTrendPredictionsForDataset({
        datasetId: ds.id,
        scope: 'discovery_and_validation',
      });

      const allPreds = listTrendPredictions({ datasetId: ds.id, modelId, limit: 2000 }).filter(
        (p) => p.modelVersion === version.version && p.evaluationScope !== 'final_holdout'
      );
      const outs = new Map(listTrendOutcomes(allPreds.map((p) => p.id)).map((o) => [o.predictionId, o]));
      const events = listTrendEvents({ datasetId: ds.id, limit: 400 });
      const metrics = computePredictionMetrics({
        modelId,
        modelVersion: version.version,
        datasetId: ds.id,
        symbol: ds.symbol,
        timeframe,
        splitSegment: isSameSymbol ? 'validation' : 'cross_symbol',
        transferMode,
        predictions: allPreds,
        outcomesByPredictionId: outs,
        realEvents: events,
        totalBarsInWindow: Math.max(1, timeline.validationIndices.length),
      });
      saveTrendModelMetrics(metrics);

      const overlay = buildTrendForecastOverlayData({
        labelFa: `${model.name} (${ds.symbol} ${timeframe}${isSameSymbol ? ' · بازتولید همان نماد' : ''})`,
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
        skippedByHoldoutCount: resolveStats.skippedByHoldoutCount,
        appliedThreshold: policyToUse.threshold,
        evaluationScope,
        isSameSymbolReproduction: isSameSymbol,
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

  // ── Final Frozen Holdout Evaluation Gate (Audited & Immutable) ───────────
  app.post('/api/trend-forensics/final-holdout-evaluate', (req, res) => {
    try {
      const body = req.body ?? {};
      const modelId = String(body.modelId ?? '').trim();
      const datasetId = String(body.datasetId ?? '').trim();
      const timeframe = String(body.timeframe ?? '15m').trim() as TimeframeId;
      const confirmHoldoutGate = body.confirmHoldoutGate === true;

      const model = getTrendModel(modelId);
      if (!model) return badReq(res, 'مدل یافت نشد', 404);
      const version = getTrendModelVersion(modelId, body.modelVersion ? Number(body.modelVersion) : model.activeVersion);
      if (!version) return badReq(res, 'نسخه مدل یافت نشد', 404);
      const ds = getDataset(datasetId);
      if (!ds) return badReq(res, 'دیتاست مقصد یافت نشد', 404);

      const base = loadCandles(ds.id);
      const tfCandles = timeframe === ds.baseTimeframe ? base : aggregateCandles(base, ds.baseTimeframe, timeframe);
      const targetDataTier = computeDatasetDataTier(ds.exchange, computeSupplementaryFieldsSummary(base));

      if (!confirmHoldoutGate) {
        try {
          guardResearchCandlesAccess({
            datasetId: ds.id,
            timeframe,
            allCandles: tfCandles,
            scope: 'final_holdout_evaluation',
            action: 'final_holdout_evaluate_unconfirmed',
            allowHoldoutGate: false,
            modelId,
            modelVersion: version.version,
            modelFingerprint: version.modelFingerprint,
          });
        } catch (err) {
          return res.status(403).json({
            error: err instanceof Error ? err.message : 'تأیید صریح درگاه Final Holdout الزامی است.',
            code: 'HOLDOUT_BLOCKED',
          });
        }
      }

      // Authorized gate with immutable uniqueness check BEFORE executing again!
      const guarded = guardResearchCandlesAccess({
        datasetId: ds.id,
        timeframe,
        allCandles: tfCandles,
        scope: 'final_holdout_evaluation',
        action: 'final_holdout_evaluate',
        allowHoldoutGate: true,
        modelId,
        modelVersion: version.version,
        modelFingerprint: version.modelFingerprint,
      });

      const existing = getFinalHoldoutEvaluation(guarded.split.id, modelId, version.version);
      if (existing) {
        return res.json({
          alreadyEvaluated: true,
          evaluation: existing,
          messageFa: 'این نسخه مدل قبلاً روی این Frozen Holdout ارزیابی شده است؛ رکورد تغییرناپذیر قبلی بازگردانده شد.',
        });
      }

      const timeline = buildSplitTimeline({
        allCandles: guarded.candles,
        split: guarded.split,
        labelHorizonBars: version.policy.horizonBars,
        featureWindowBars: 50,
        sequenceWindowBars: version.artifact.sequenceLength ?? 12,
        includeHoldout: true,
      });

      const holdStart = timeline.meta.holdoutRange[0];
      const holdEnd = timeline.meta.holdoutRange[1];
      if (holdStart < 0 || holdEnd <= holdStart) {
        return res.status(400).json({ error: 'بازه Holdout در این دیتاست برای ارزیابی نهایی کافی نیست.' });
      }

      const timelineCandles = timeline.bars.map((b) => b.candle);
      const fm = buildForensicsFeatureMatrix({
        candles: timelineCandles,
        timeframe,
        dataTier: targetDataTier,
        datasetId: ds.id,
        symbol: ds.symbol,
        exchange: ds.exchange,
        marketType: ds.marketType,
      });
      const atrSeries = computeWilderAtr(timelineCandles, 14);
      const genome = model.sourceGenomeId ? getTrendGenome(model.sourceGenomeId) : null;

      const preds = generateModelPredictions({
        modelId,
        modelName: model.name,
        modelVersion: version.version,
        deploymentId: `final_holdout_${modelId}_v${version.version}_${ds.id}_${timeframe}`,
        direction: model.direction,
        artifact: version.artifact,
        calibration: version.calibration,
        policy: version.policy,
        datasetId: ds.id,
        symbol: ds.symbol,
        timeframe,
        transferMode: 'zero_shot',
        evaluationScope: 'final_holdout',
        isSameSymbolReproduction: ds.symbol === model.sourceSymbol,
        candles: timelineCandles,
        featureRows: fm.rows,
        atrSeries,
        isSyntheticData: ds.exchange === 'simulator',
        startBarIdx: holdStart,
        endBarIdx: holdEnd,
        similarSource: genome,
      });

      const outcomesMap = new Map<string, TrendPredictionOutcome>();
      for (const p of preds) {
        const o = resolveSinglePrediction({
          prediction: p,
          candles: timelineCandles,
          realEvents: [],
          ambiguousPolicy: 'AMBIGUOUS',
        });
        if (o) outcomesMap.set(p.id, o);
      }

      const metrics = computePredictionMetrics({
        modelId,
        modelVersion: version.version,
        datasetId: ds.id,
        symbol: ds.symbol,
        timeframe,
        splitSegment: 'holdout_audit',
        transferMode: 'zero_shot',
        predictions: preds,
        outcomesByPredictionId: outcomesMap,
        realEvents: [],
        totalBarsInWindow: Math.max(1, timeline.holdoutIndices.length),
      });

      const now = Date.now();
      const record: TrendFinalHoldoutEvaluation = {
        id: `fhe_${modelId}_v${version.version}_${guarded.split.id}`,
        splitId: guarded.split.id,
        datasetId: ds.id,
        symbol: ds.symbol,
        timeframe,
        modelId,
        modelVersion: version.version,
        modelFingerprint: version.modelFingerprint,
        configHash: stableFingerprint({
          modelFingerprint: version.modelFingerprint,
          threshold: version.policy.threshold,
          horizonBars: version.policy.horizonBars,
        }),
        threshold: version.policy.threshold,
        calibrationMethod: version.calibration.method,
        predictionsCount: preds.length,
        resolvedCount: outcomesMap.size,
        metrics,
        auditLogId: guarded.auditLogId ?? 'missing',
        isImmutable: true,
        evaluatedAt: now,
      };

      const saved = saveFinalHoldoutEvaluation(record);
      res.status(saved.inserted ? 201 : 200).json({
        alreadyEvaluated: !saved.inserted,
        evaluation: saved.record,
      });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در ارزیابی نهایی Frozen Holdout');
    }
  });

  app.get('/api/trend-forensics/final-holdout-evaluations', (req, res) => {
    const modelId = typeof req.query.modelId === 'string' ? req.query.modelId : undefined;
    const datasetId = typeof req.query.datasetId === 'string' ? req.query.datasetId : undefined;
    res.json({ evaluations: listFinalHoldoutEvaluations({ modelId, datasetId }) });
  });

  app.get('/api/trend-forensics/holdout-audit-logs', (req, res) => {
    const datasetId = typeof req.query.datasetId === 'string' ? req.query.datasetId : undefined;
    res.json({ logs: listTrendHoldoutAuditLogs(datasetId, 150) });
  });

  // ── Prediction Ledger (True Server-Side Pagination) & Outcome Resolver ──
  app.get('/api/trend-forensics/predictions', (req, res) => {
    const datasetId = typeof req.query.datasetId === 'string' && req.query.datasetId ? req.query.datasetId : undefined;
    const modelId = typeof req.query.modelId === 'string' && req.query.modelId ? req.query.modelId : undefined;
    const status = typeof req.query.status === 'string' && req.query.status !== 'ALL' ? req.query.status : undefined;
    const direction = typeof req.query.direction === 'string' && req.query.direction !== 'ALL' ? req.query.direction : undefined;
    const evaluationScope = typeof req.query.evaluationScope === 'string' && req.query.evaluationScope !== 'ALL' ? req.query.evaluationScope : undefined;
    const transferMode = typeof req.query.transferMode === 'string' && req.query.transferMode !== 'ALL' ? req.query.transferMode : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const page = Number(req.query.page ?? 1);
    const pageSize = Number(req.query.pageSize ?? 50);

    const paginated = listTrendPredictionsPaginated({
      datasetId,
      modelId,
      status,
      direction,
      evaluationScope,
      transferMode,
      search,
      page: Number.isFinite(page) ? page : 1,
      pageSize: Number.isFinite(pageSize) ? pageSize : 50,
    });
    const outcomes = listTrendOutcomes(paginated.predictions.map((p) => p.id));
    const outcomesByPredictionId = Object.fromEntries(outcomes.map((o) => [o.predictionId, o]));
    res.json({
      ...paginated,
      outcomesByPredictionId,
    });
  });

  app.post('/api/trend-forensics/resolve', (req, res) => {
    try {
      const datasetId = typeof req.body?.datasetId === 'string' ? req.body.datasetId : undefined;
      // Never allow direct resolve endpoint to read Frozen Holdout!
      const requestedScope = req.body?.scope === 'live_forward' ? 'live_forward' : 'discovery_and_validation';
      const stats = resolvePendingTrendPredictionsForDataset({
        datasetId,
        scope: requestedScope,
      });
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
      const runId = typeof req.query.runId === 'string' && req.query.runId ? req.query.runId : undefined;
      const focusedMarkerId = typeof req.query.focusedMarkerId === 'string' ? req.query.focusedMarkerId : null;
      const focusedGenomeId = typeof req.query.focusedGenomeId === 'string' ? req.query.focusedGenomeId : null;
      const ds = getDataset(datasetId);
      if (!ds) return badReq(res, 'دیتاست یافت نشد', 404);

      const predictions = listTrendPredictions({ datasetId, modelId, limit: 500 });
      const outcomes = new Map(listTrendOutcomes(predictions.map((p) => p.id)).map((o) => [o.predictionId, o]));
      const events = listTrendEvents({ datasetId, runId, limit: 350 });
      const genomes = listTrendGenomes({ runId });
      const overlay = buildTrendForecastOverlayData({
        runId: runId ?? null,
        labelFa: `پیش‌بینی روند ${ds.symbol} (${timeframe})`,
        symbol: ds.symbol,
        timeframe,
        isSyntheticData: ds.exchange === 'simulator',
        predictions,
        outcomesByPredictionId: outcomes,
        events,
        genomes,
        focusedMarkerId,
        focusedGenomeId,
      });
      res.json({ overlay });
    } catch (err) {
      badReq(res, err instanceof Error ? err.message : 'خطا در ساخت لایه نمودار');
    }
  });

  // ── Dedicated Multi-Objective Pareto Optimizer (Holdout locked via Guard) ─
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
      const guarded = guardResearchCandlesAccess({
        datasetId: ds.id,
        timeframe,
        allCandles: tfCandles,
        scope: 'discovery_and_validation',
        action: 'trend_forensics_optimizer',
      });
      const cfg = normalizeConfig(body.config);
      const timeline = buildSplitTimeline({
        allCandles: guarded.candles,
        split: guarded.split,
        labelHorizonBars: Math.max(...cfg.segmentation.trendScanningHorizons, cfg.forecastHorizonBars),
        featureWindowBars: 50,
        sequenceWindowBars: cfg.sequenceWindowBars,
        includeHoldout: false,
      });

      const result = runTrendForensicsOptimizer({
        datasetId: ds.id,
        symbol: ds.symbol,
        timeframe,
        dataTier,
        candlesNoHoldout: timeline.bars.map((b) => b.candle),
        baseConfig: cfg,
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
