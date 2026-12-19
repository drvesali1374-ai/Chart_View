import crypto from 'crypto';
import type { Express, Response } from 'express';
import type { Candle, TimeframeId } from '../src/types/market';
import type {
  CostAssumption,
  CrossDatasetEntry,
  DirectionExpectation,
  ExecuteResearchRunRequest,
  HypothesisStatus,
  InteractionFeatureId,
  R7AFilterFeature,
  R7BCustomExitSpec,
  ResearchDatasetProvenance,
  ResearchEventFamilyId,
  ResearchFamilyId,
  ResearchHypothesis,
  ResearchRunConfig,
  ResearchRunRecord,
  ResearchRunSummary,
} from '../src/types/research';
import { DEFAULT_COST_ASSUMPTION } from '../src/types/research';
import {
  aggregateCandles,
  computeDatasetDataTier,
  computeQualitySummary,
  computeSupplementaryFieldsSummary,
  detectDataGaps,
  isTimeframeCompatible,
} from '../src/core/timeframes';
import { summarizeCrossDatasetResults } from '../src/core/research/crossDataset';
import { runInteractionExplorer } from '../src/core/research/discovery';
import { getResearchHorizons, runEventStudy } from '../src/core/research/eventStudy';
import { runNullMarketSuite } from '../src/core/research/nullMarket';
import { runR7ANoTradeFilter, runR7BExitDiagnostic } from '../src/core/research/r7Diagnostics';
import {
  createOrResetResearchSplit,
  deleteResearchHypothesis,
  deleteResearchRun,
  getResearchHypothesis,
  getResearchLedgerStats,
  getResearchRun,
  getResearchSplit,
  listHoldoutAccessLogs,
  listResearchHypotheses,
  listResearchRuns,
  recordHoldoutAccessAndConsume,
  saveResearchRun,
  sliceCandlesForSplit,
  updateResearchHypothesisPartial,
  upsertResearchHypothesis,
} from './researchStore';
import { getDataset, loadCandles, StorageError } from './storage';

const VALID_EVENT_FAMILIES = new Set<ResearchEventFamilyId>([
  'R1_taker_flow',
  'R2_compression',
  'R3_path_efficiency',
  'R4_post_shock',
]);

const VALID_ALL_FAMILIES = new Set<ResearchFamilyId>([
  'R1_taker_flow',
  'R2_compression',
  'R3_path_efficiency',
  'R4_post_shock',
  'R7A_notrade_filter',
  'R7B_exit_diagnostic',
  'null_market',
  'interaction_discovery',
  'cross_dataset_validation',
]);

const VALID_INTERACTION_FEATURES = new Set<InteractionFeatureId>([
  'volTermRatio',
  'atrPercentile',
  'activityRatio',
  'pathEfficiency',
  'clv',
  'absBodyAtr',
  'takerImbalance',
  'utcSession',
]);

const VALID_R7A_FEATURES = new Set<R7AFilterFeature>([
  'volTermRatio',
  'atrPercentile',
  'activityRatio',
  'takerImbalance',
  'pathEfficiency',
  'clv',
  'shockBodyAtr',
]);

function mapError(res: Response, err: unknown, fallback: string): void {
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
  const msg = err instanceof Error ? err.message : fallback;
  res.status(400).json({ error: msg || fallback });
}

function getSeriesForTimeframe(datasetId: string, targetTf: TimeframeId): {
  dataset: NonNullable<ReturnType<typeof getDataset>>;
  candles: Candle[];
} {
  const dataset = getDataset(datasetId);
  if (!dataset) {
    throw new StorageError('مجموعه داده مورد نظر یافت نشد', 'NOT_FOUND');
  }
  if (!isTimeframeCompatible(dataset.baseTimeframe, targetTf)) {
    throw new StorageError(
      `تبدیل تایم‌فریم از ${dataset.baseTimeframe} به ${targetTf} مجاز نیست`,
      'INCOMPATIBLE_TIMEFRAME'
    );
  }
  const baseCandles = loadCandles(dataset.id);
  const candles =
    dataset.baseTimeframe === targetTf
      ? baseCandles
      : aggregateCandles(baseCandles, dataset.baseTimeframe, targetTf);
  return { dataset, candles };
}

function buildProvenanceReport(datasetId: string, timeframe?: TimeframeId): ResearchDatasetProvenance {
  const dataset = getDataset(datasetId);
  if (!dataset) {
    throw new StorageError('مجموعه داده مورد نظر یافت نشد', 'NOT_FOUND');
  }
  const tf = timeframe && isTimeframeCompatible(dataset.baseTimeframe, timeframe)
    ? timeframe
    : dataset.baseTimeframe;
  const baseCandles = loadCandles(dataset.id);
  const candles =
    dataset.baseTimeframe === tf
      ? baseCandles
      : aggregateCandles(baseCandles, dataset.baseTimeframe, tf);

  const gaps = detectDataGaps(candles, tf, dataset.requestedStartTime, dataset.requestedEndTime);
  const quality = computeQualitySummary(candles, tf, gaps, 0, 0, dataset.exchange);
  const supp = quality.supplementaryFields ?? computeSupplementaryFieldsSummary(candles);
  const dataTier = quality.dataTier ?? computeDatasetDataTier(dataset.exchange, supp);

  const r1Eligible =
    supp.quoteVolume.status === 'native' && supp.takerBuyQuoteVolume.status === 'native';
  let r1BlockReason: string | null = null;
  if (!r1Eligible) {
    r1BlockReason =
      supp.takerBuyQuoteVolume.status === 'missing'
        ? 'فیلد takerBuyQuoteVolume در این منبع داده وجود ندارد (جایگزینی با CLV مسدود است).'
        : `پوشش فیلدهای بومی سفارش ناقص است (quoteVolume: ${supp.quoteVolume.coveragePercent}%, takerBuyQuoteVolume: ${supp.takerBuyQuoteVolume.coveragePercent}%).`;
  }

  const tradesNative = supp.tradesCount.status === 'native';

  return {
    datasetId: dataset.id,
    exchange: dataset.exchange,
    marketType: dataset.marketType ?? 'spot',
    symbol: dataset.symbol,
    baseTimeframe: tf,
    candleCount: candles.length,
    completeCount: quality.completeCandles,
    incompleteCount: quality.incompleteCandles,
    formingCount: quality.formingCandles,
    firstCandleTime: candles.length > 0 ? candles[0].openTime : null,
    lastCandleTime: candles.length > 0 ? candles[candles.length - 1].openTime : null,
    gapCount: gaps.length,
    coveragePercent: quality.coveragePercent,
    dataTier,
    supplementaryFields: supp,
    r1Eligible,
    r1BlockReason,
    r2ActivityProxy: tradesNative ? 'tradesCount' : 'volume',
    r2DegradationNote: tradesNative
      ? null
      : 'فیلد tradesCount کامل نیست؛ نسبت فعالیت در R2 به‌طور شفاف به volume تنزل داده می‌شود.',
    isSyntheticWarning: dataset.exchange === 'simulator',
  };
}

function summarizeEventStudy(result: ReturnType<typeof runEventStudy>): ResearchRunSummary {
  const bestGroup =
    result.groups.find((g) => g.decision === 'PASS') ?? result.groups[0];
  const primary = bestGroup?.horizons[Math.min(1, (bestGroup?.horizons.length ?? 1) - 1)];
  const isMag = bestGroup?.directionBias === 'magnitude';
  const metricVal = primary
    ? `${(isMag ? primary.absDiffVsControlPct : primary.diffVsControlPct) >= 0 ? '+' : ''}${(
        isMag ? primary.absDiffVsControlPct : primary.diffVsControlPct
      ).toFixed(3)}%`
    : '—';

  return {
    headline: bestGroup ? bestGroup.groupLabel : result.familyLabel,
    primaryMetricLabel: isMag ? 'Δ|Ret| vs Ctrl' : 'ΔRet vs Ctrl',
    primaryMetricValue: metricVal,
    nEvents: primary?.nEvents ?? 0,
    nEff: primary?.nEff ?? 0,
    familyLabel: result.familyLabel,
  };
}

function sanitizeCostAssumption(raw: unknown): CostAssumption {
  if (!raw || typeof raw !== 'object') return DEFAULT_COST_ASSUMPTION;
  const obj = raw as Record<string, unknown>;
  const fee = Number(obj.feeBpsPerSide);
  const slip = Number(obj.slippageBpsPerSide);
  return {
    feeBpsPerSide: Number.isFinite(fee) && fee >= 0 && fee <= 100 ? fee : DEFAULT_COST_ASSUMPTION.feeBpsPerSide,
    slippageBpsPerSide:
      Number.isFinite(slip) && slip >= 0 && slip <= 100 ? slip : DEFAULT_COST_ASSUMPTION.slippageBpsPerSide,
  };
}

export function registerResearchRoutes(app: Express): void {
  // Provenance report for a dataset (optionally aggregated to target timeframe)
  app.get('/api/research/datasets/:id/provenance', (req, res) => {
    try {
      const tf = typeof req.query.timeframe === 'string' ? (req.query.timeframe as TimeframeId) : undefined;
      const provenance = buildProvenanceReport(req.params.id, tf);
      res.json({ provenance });
    } catch (err) {
      mapError(res, err, 'خطا در بررسی منشأ و کیفیت فیلدهای مجموعه داده');
    }
  });

  // Get or create fixed 60/20/20 temporal split
  app.get('/api/research/datasets/:id/split', (req, res) => {
    try {
      const dataset = getDataset(req.params.id);
      if (!dataset) {
        res.status(404).json({ error: 'مجموعه داده یافت نشد' });
        return;
      }
      const tf =
        typeof req.query.timeframe === 'string' && req.query.timeframe.trim()
          ? (req.query.timeframe.trim() as TimeframeId)
          : dataset.baseTimeframe;
      const split = getResearchSplit(dataset.id, tf);
      const holdoutLogs = listHoldoutAccessLogs(dataset.id).filter((l) => l.timeframe === tf);
      res.json({ split, holdoutLogs });
    } catch (err) {
      mapError(res, err, 'خطا در دریافت تقسیم‌بندی زمانی');
    }
  });

  app.post('/api/research/datasets/:id/split', (req, res) => {
    try {
      const tf = typeof req.body?.timeframe === 'string' ? (req.body.timeframe as TimeframeId) : undefined;
      const forceReset = Boolean(req.body?.forceReset);
      const dataset = getDataset(req.params.id);
      if (!dataset) {
        res.status(404).json({ error: 'مجموعه داده یافت نشد' });
        return;
      }
      const targetTf = tf ?? dataset.baseTimeframe;
      const { candles } = getSeriesForTimeframe(dataset.id, targetTf);
      const split = createOrResetResearchSplit(dataset.id, targetTf, candles, forceReset);
      const holdoutLogs = listHoldoutAccessLogs(dataset.id).filter((l) => l.timeframe === targetTf);
      res.status(201).json({ split, holdoutLogs });
    } catch (err) {
      mapError(res, err, 'خطا در ایجاد تقسیم‌بندی زمانی ۶۰/۲۰/۲۰');
    }
  });

  // Hypotheses CRUD
  app.get('/api/research/hypotheses', (_req, res) => {
    try {
      res.json({ hypotheses: listResearchHypotheses() });
    } catch (err) {
      mapError(res, err, 'خطا در خواندن فهرست فرضیه‌ها');
    }
  });

  app.post('/api/research/hypotheses', (req, res) => {
    try {
      const body = req.body as Partial<ResearchHypothesis> | undefined;
      if (!body || typeof body !== 'object') {
        res.status(400).json({ error: 'اطلاعات فرضیه نامعتبر است' });
        return;
      }
      const familyId = body.familyId as ResearchFamilyId;
      if (!VALID_ALL_FAMILIES.has(familyId)) {
        res.status(400).json({ error: 'خانواده فرضیه نامعتبر است' });
        return;
      }
      const title = String(body.title ?? '').trim().slice(0, 160);
      if (!title) {
        res.status(400).json({ error: 'عنوان فرضیه الزامی است' });
        return;
      }
      const now = Date.now();
      const existing = body.id ? getResearchHypothesis(String(body.id)) : null;
      const validDir = new Set<DirectionExpectation>([
        'continuation',
        'mean_reversion',
        'volatility_expansion',
        'diagnostic',
      ]);
      const validStatus = new Set<HypothesisStatus>([
        'draft',
        'active',
        'passed',
        'killed',
        'inconclusive',
      ]);
      const horizons = Array.isArray(body.horizonBars)
        ? body.horizonBars.map(Number).filter((n) => Number.isFinite(n) && n >= 1 && n <= 200).slice(0, 6)
        : [4, 12, 24];

      const hypothesis: ResearchHypothesis = {
        id: existing?.id ?? `hyp_${crypto.randomBytes(5).toString('hex')}`,
        familyId,
        parentHypothesisId: body.parentHypothesisId ? String(body.parentHypothesisId) : null,
        title,
        directionExpectation: validDir.has(body.directionExpectation as DirectionExpectation)
          ? (body.directionExpectation as DirectionExpectation)
          : 'diagnostic',
        horizonBars: horizons.length > 0 ? horizons : [4, 12, 24],
        invalidationRule: String(body.invalidationRule ?? '').trim().slice(0, 500),
        costAssumption: sanitizeCostAssumption(body.costAssumption),
        notes: String(body.notes ?? '').trim().slice(0, 1200),
        status: validStatus.has(body.status as HypothesisStatus)
          ? (body.status as HypothesisStatus)
          : 'active',
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      upsertResearchHypothesis(hypothesis);
      res.status(existing ? 200 : 201).json({ hypothesis });
    } catch (err) {
      mapError(res, err, 'خطا در ثبت فرضیه پژوهشی');
    }
  });

  app.patch('/api/research/hypotheses/:id', (req, res) => {
    try {
      const validStatus = new Set<HypothesisStatus>([
        'draft',
        'active',
        'passed',
        'killed',
        'inconclusive',
      ]);
      const body = (req.body ?? {}) as {
        status?: string;
        notes?: string;
        invalidationRule?: string;
        title?: string;
      };
      const updated = updateResearchHypothesisPartial(req.params.id, {
        status: validStatus.has(body.status as HypothesisStatus)
          ? (body.status as HypothesisStatus)
          : undefined,
        notes: typeof body.notes === 'string' ? body.notes : undefined,
        invalidationRule: typeof body.invalidationRule === 'string' ? body.invalidationRule : undefined,
        title: typeof body.title === 'string' ? body.title : undefined,
      });
      if (!updated) {
        res.status(404).json({ error: 'فرضیه یافت نشد' });
        return;
      }
      res.json({ hypothesis: updated });
    } catch (err) {
      mapError(res, err, 'خطا در به‌روزرسانی وضعیت فرضیه');
    }
  });

  app.delete('/api/research/hypotheses/:id', (req, res) => {
    try {
      deleteResearchHypothesis(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      mapError(res, err, 'خطا در حذف فرضیه');
    }
  });

  // Ledger stats (multiple-testing & trial count awareness)
  app.get('/api/research/ledger/stats', (req, res) => {
    try {
      const datasetId =
        typeof req.query.datasetId === 'string' && req.query.datasetId.trim()
          ? req.query.datasetId.trim()
          : undefined;
      res.json({ stats: getResearchLedgerStats(datasetId) });
    } catch (err) {
      mapError(res, err, 'خطا در محاسبه آمار دفتر پژوهش');
    }
  });

  // Runs Ledger
  app.get('/api/research/runs', (req, res) => {
    try {
      const limit = Number(req.query.limit ?? 100);
      res.json({ runs: listResearchRuns(Number.isFinite(limit) ? limit : 100) });
    } catch (err) {
      mapError(res, err, 'خطا در خواندن دفتر ثبت آزمایش‌ها');
    }
  });

  app.get('/api/research/runs/:id', (req, res) => {
    try {
      const run = getResearchRun(req.params.id);
      if (!run) {
        res.status(404).json({ error: 'گزارش آزمایش یافت نشد' });
        return;
      }
      res.json({ run });
    } catch (err) {
      mapError(res, err, 'خطا در خواندن جزئیات گزارش آزمایش');
    }
  });

  app.delete('/api/research/runs/:id', (req, res) => {
    try {
      deleteResearchRun(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      mapError(res, err, 'خطا در حذف گزارش آزمایش');
    }
  });

  // Execute R1-R4 on Discovery or Validation ONLY (Holdout is strictly blocked!)
  app.post('/api/research/runs/execute', (req, res) => {
    try {
      const body = req.body as Partial<Omit<ExecuteResearchRunRequest, 'splitSegment'>> & {
        splitSegment?: string;
      };
      if (!body || typeof body !== 'object') {
        res.status(400).json({ error: 'بدنه درخواست اجرای پژوهش نامعتبر است' });
        return;
      }
      if (body.splitSegment === 'holdout') {
        res.status(403).json({
          error:
            'اجرای اکتشافی روی بازه Frozen Holdout مسدود است. برای بررسی نهایی فقط از درگاه /api/research/holdout/evaluate استفاده کنید.',
          code: 'HOLDOUT_BLOCKED',
        });
        return;
      }
      const splitSegment = body.splitSegment === 'validation' ? 'validation' : 'discovery';
      const familyId = body.familyId as ResearchEventFamilyId;
      if (!VALID_EVENT_FAMILIES.has(familyId)) {
        res.status(400).json({ error: 'خانواده آزمایش R1–R4 نامعتبر است' });
        return;
      }
      const datasetId = String(body.datasetId ?? '').trim();
      const timeframe = String(body.timeframe ?? '').trim() as TimeframeId;
      const { dataset, candles } = getSeriesForTimeframe(datasetId, timeframe);
      const split = createOrResetResearchSplit(dataset.id, timeframe, candles, false);
      const sliced = sliceCandlesForSplit(candles, split, splitSegment);

      const provenance = buildProvenanceReport(dataset.id, timeframe);
      const costAssumption = sanitizeCostAssumption(body.costAssumption);
      const runConfig: ResearchRunConfig = {
        costAssumption,
        options: body.options,
        includeSensitivity: Boolean(body.includeSensitivity),
      };
      const result = runEventStudy({
        familyId,
        candles: sliced,
        timeframe,
        splitSegment,
        exchange: dataset.exchange,
        dataTier: provenance.dataTier,
        costAssumption,
        includeSensitivity: Boolean(body.includeSensitivity),
        options: body.options,
      });

      const run: ResearchRunRecord = {
        id: `rr_${crypto.randomBytes(6).toString('hex')}`,
        hypothesisId: body.hypothesisId ? String(body.hypothesisId) : null,
        familyId,
        datasetId: dataset.id,
        splitId: split.id,
        splitSegment,
        timeframe,
        dataTier: result.dataTier,
        decisionLabel: result.decision,
        failureReasons: result.failureReasons,
        summary: summarizeEventStudy(result),
        config: runConfig,
        payload: result,
        createdAt: Date.now(),
      };
      saveResearchRun(run);
      res.status(201).json({ run, result, split });
    } catch (err) {
      mapError(res, err, 'خطا در اجرای مطالعه رویداد (Event Study)');
    }
  });

  // Guarded Final Holdout Evaluation (irreversibly logs & marks split consumed!)
  app.post('/api/research/holdout/evaluate', (req, res) => {
    try {
      const body = req.body as {
        sourceRunId?: string;
        confirmConsume?: boolean;
        candidateSummary?: string;
      };
      if (!body?.confirmConsume) {
        res.status(400).json({ error: 'تأیید آگاهانه مصرف یک‌باره Holdout الزامی است.' });
        return;
      }
      const sourceRun = body.sourceRunId ? getResearchRun(body.sourceRunId) : null;
      if (!sourceRun) {
        res.status(404).json({ error: 'گزارش آزمایش مبنا یافت نشد' });
        return;
      }
      if (!VALID_EVENT_FAMILIES.has(sourceRun.familyId as ResearchEventFamilyId)) {
        res.status(400).json({ error: 'درگاه نهایی Holdout در نسخه ۱ برای خانواده‌های R1–R4 تعریف شده است.' });
        return;
      }
      const { dataset, candles } = getSeriesForTimeframe(sourceRun.datasetId, sourceRun.timeframe);
      const split = getResearchSplit(dataset.id, sourceRun.timeframe);
      if (!split) {
        res.status(404).json({ error: 'تقسیم‌بندی زمانی برای این مجموعه داده یافت نشد' });
        return;
      }
      if (split.holdoutConsumed) {
        res.status(403).json({
          error: 'بازه Holdout این مجموعه داده قبلاً مصرف شده است و امکان اجرای مجدد آن وجود ندارد.',
          code: 'HOLDOUT_ALREADY_CONSUMED',
        });
        return;
      }
      const provenance = buildProvenanceReport(dataset.id, sourceRun.timeframe);
      if (provenance.dataTier === 'synthetic_test') {
        res.status(400).json({
          error: 'مصرف یک‌باره Final Holdout روی داده مصنوعی (Simulator) غیرضروری و مسدود است.',
          code: 'SYNTHETIC_DATA_ONLY',
        });
        return;
      }
      const holdoutCandles = sliceCandlesForSplit(candles, split, 'holdout', {
        allowFinalHoldoutGate: true,
      });
      const replayedCost = sanitizeCostAssumption(sourceRun.config?.costAssumption);
      const replayedOptions = sourceRun.config?.options;
      const result = runEventStudy({
        familyId: sourceRun.familyId as ResearchEventFamilyId,
        candles: holdoutCandles,
        timeframe: sourceRun.timeframe,
        splitSegment: 'holdout',
        exchange: dataset.exchange,
        dataTier: provenance.dataTier,
        costAssumption: replayedCost,
        includeSensitivity: false,
        options: replayedOptions,
      });

      const runId = `rr_hold_${crypto.randomBytes(5).toString('hex')}`;
      const run: ResearchRunRecord = {
        id: runId,
        hypothesisId: sourceRun.hypothesisId,
        familyId: sourceRun.familyId,
        datasetId: dataset.id,
        splitId: split.id,
        splitSegment: 'holdout',
        timeframe: sourceRun.timeframe,
        dataTier: result.dataTier,
        decisionLabel: result.decision,
        failureReasons: result.failureReasons,
        summary: summarizeEventStudy(result),
        config: { costAssumption: replayedCost, options: replayedOptions },
        payload: result,
        createdAt: Date.now(),
      };
      saveResearchRun(run);
      const accessLog = recordHoldoutAccessAndConsume({
        splitId: split.id,
        datasetId: dataset.id,
        timeframe: sourceRun.timeframe,
        hypothesisId: sourceRun.hypothesisId,
        runId,
        candidateSummary:
          String(body.candidateSummary ?? '').trim() ||
          `Final Holdout check for ${sourceRun.id} (${sourceRun.familyId})`,
      });
      res.status(201).json({
        run,
        result,
        accessLog,
        split: getResearchSplit(dataset.id, sourceRun.timeframe),
      });
    } catch (err) {
      mapError(res, err, 'خطا در ارزیابی نهایی Holdout');
    }
  });

  // Feature Interaction Discovery (Discovery -> Validation ONLY, Holdout strictly blocked!)
  app.post('/api/research/discover/interactions', (req, res) => {
    try {
      const body = req.body as {
        datasetId?: string;
        timeframe?: TimeframeId;
        splitSegment?: string;
        featureA?: InteractionFeatureId;
        featureB?: InteractionFeatureId;
        horizonBars?: number;
        directionMode?: 'signed_long' | 'magnitude';
        hypothesisId?: string | null;
      };
      if (body?.splitSegment === 'holdout') {
        res.status(403).json({
          error: 'کاوش تعامل ویژگی‌ها روی بازه Frozen Holdout مسدود است.',
          code: 'HOLDOUT_BLOCKED',
        });
        return;
      }
      const datasetId = String(body?.datasetId ?? '').trim();
      const timeframe = String(body?.timeframe ?? '').trim() as TimeframeId;
      const featureA = body?.featureA as InteractionFeatureId;
      const featureB = body?.featureB as InteractionFeatureId;
      if (!VALID_INTERACTION_FEATURES.has(featureA) || !VALID_INTERACTION_FEATURES.has(featureB)) {
        res.status(400).json({ error: 'ویژگی‌های انتخاب‌شده برای کاوش تعامل نامعتبر هستند.' });
        return;
      }
      if (featureA === featureB) {
        res.status(400).json({ error: 'لطفاً دو ویژگی متفاوت برای مقایسه دو‌به‌دو انتخاب کنید.' });
        return;
      }

      const { dataset, candles } = getSeriesForTimeframe(datasetId, timeframe);
      const split = createOrResetResearchSplit(dataset.id, timeframe, candles, false);
      const discoveryCandles = sliceCandlesForSplit(candles, split, 'discovery');
      const validationCandles = sliceCandlesForSplit(candles, split, 'validation');
      const provenance = buildProvenanceReport(dataset.id, timeframe);

      const defaultHorizons = getResearchHorizons(timeframe);
      const horizonBars = Number.isFinite(Number(body?.horizonBars))
        ? Number(body.horizonBars)
        : defaultHorizons[Math.min(1, defaultHorizons.length - 1)];

      const result = runInteractionExplorer({
        discoveryCandles,
        validationCandles,
        timeframe,
        dataTier: provenance.dataTier,
        featureA,
        featureB,
        horizonBars,
        directionMode: body?.directionMode === 'magnitude' ? 'magnitude' : 'signed_long',
      });

      const run: ResearchRunRecord = {
        id: `rr_disc_${crypto.randomBytes(5).toString('hex')}`,
        hypothesisId: body?.hypothesisId ?? null,
        familyId: 'interaction_discovery',
        datasetId: dataset.id,
        splitId: split.id,
        splitSegment: 'discovery',
        timeframe,
        dataTier: provenance.dataTier,
        decisionLabel: result.decision,
        failureReasons: result.failureReasons,
        summary: {
          headline: `تعامل ${featureA} × ${featureB}`,
          primaryMetricLabel: 'Candidates',
          primaryMetricValue: `${result.candidatesCount}/${result.totalTrialsCount}`,
          nEvents: result.totalTrialsCount,
          nEff: result.candidatesCount,
          familyLabel: 'Interaction Discovery',
        },
        config: { featureA, featureB, horizonBars },
        payload: result,
        createdAt: Date.now(),
      };
      saveResearchRun(run);
      res.status(201).json({ run, result, split });
    } catch (err) {
      mapError(res, err, 'خطا در اجرای کاوش تعامل ویژگی‌ها');
    }
  });

  // Cross-Dataset / Multi-Symbol Validation (Discovery or Validation ONLY, Holdout strictly blocked!)
  app.post('/api/research/cross-validate', (req, res) => {
    try {
      const body = req.body as {
        familyId?: ResearchEventFamilyId;
        datasetIds?: string[];
        timeframe?: TimeframeId;
        splitSegment?: string;
        targetGroupId?: string;
        costAssumption?: CostAssumption;
        options?: ExecuteResearchRunRequest['options'];
      };
      if (body?.splitSegment === 'holdout') {
        res.status(403).json({
          error: 'راستی‌آزمایی میان‌نمادی روی بازه Frozen Holdout مسدود است.',
          code: 'HOLDOUT_BLOCKED',
        });
        return;
      }
      const familyId = body?.familyId as ResearchEventFamilyId;
      if (!VALID_EVENT_FAMILIES.has(familyId)) {
        res.status(400).json({ error: 'خانواده آزمایش R1–R4 نامعتبر است.' });
        return;
      }
      const datasetIds = Array.isArray(body?.datasetIds)
        ? [...new Set(body.datasetIds.map((id) => String(id).trim()).filter(Boolean))].slice(0, 8)
        : [];
      if (datasetIds.length === 0) {
        res.status(400).json({ error: 'حداقل یک مجموعه داده انتخاب کنید.' });
        return;
      }
      const splitSegment = body?.splitSegment === 'validation' ? 'validation' : 'discovery';
      const costAssumption = sanitizeCostAssumption(body?.costAssumption);

      const entries: CrossDatasetEntry[] = [];
      let familyLabel = String(familyId);
      let resolvedGroupId = body?.targetGroupId ? String(body.targetGroupId) : '';
      let resolvedGroupLabel = '';

      for (const dsId of datasetIds) {
        const ds = getDataset(dsId);
        if (!ds) continue;
        const targetTf =
          body?.timeframe && isTimeframeCompatible(ds.baseTimeframe, body.timeframe)
            ? body.timeframe
            : ds.baseTimeframe;
        try {
          const { dataset, candles } = getSeriesForTimeframe(ds.id, targetTf);
          const split = createOrResetResearchSplit(dataset.id, targetTf, candles, false);
          const sliced = sliceCandlesForSplit(candles, split, splitSegment);
          const provenance = buildProvenanceReport(dataset.id, targetTf);
          const study = runEventStudy({
            familyId,
            candles: sliced,
            timeframe: targetTf,
            splitSegment,
            exchange: dataset.exchange,
            dataTier: provenance.dataTier,
            costAssumption,
            includeSensitivity: false,
            options: body?.options,
          });
          familyLabel = study.familyLabel;
          const chosenGroup =
            (resolvedGroupId && study.groups.find((g) => g.groupId === resolvedGroupId)) ||
            study.groups[0];

          if (chosenGroup && !resolvedGroupId) {
            resolvedGroupId = chosenGroup.groupId;
          }
          if (chosenGroup && !resolvedGroupLabel) {
            resolvedGroupLabel = chosenGroup.groupLabel;
          }

          const primary = chosenGroup?.horizons[Math.min(1, (chosenGroup?.horizons.length ?? 1) - 1)];
          const isMag = chosenGroup?.directionBias === 'magnitude';
          entries.push({
            datasetId: dataset.id,
            symbol: dataset.symbol,
            exchange: dataset.exchange,
            marketType: dataset.marketType ?? 'spot',
            timeframe: targetTf,
            splitSegment,
            dataTier: provenance.dataTier,
            decision: chosenGroup ? chosenGroup.decision : study.decision,
            groupId: chosenGroup?.groupId ?? resolvedGroupId,
            groupLabel: chosenGroup?.groupLabel ?? 'مسدود',
            directionBias: chosenGroup?.directionBias ?? 'long',
            primaryHorizonBars: primary?.horizonBars ?? 0,
            nEvents: primary?.nEvents ?? 0,
            nEff: primary?.nEff ?? 0,
            diffVsControlPct: primary
              ? isMag
                ? primary.absDiffVsControlPct
                : primary.diffVsControlPct
              : 0,
            netAfter1xCostPct: primary?.slippageStress[0]?.netMeanAfterCostPct ?? 0,
            blockStabilityPct: primary?.blockStabilityPct ?? 0,
            note: study.decision === 'BLOCKED' ? study.warnings[0] ?? 'مسدود' : null,
          });
        } catch (innerErr) {
          entries.push({
            datasetId: ds.id,
            symbol: ds.symbol,
            exchange: ds.exchange,
            marketType: ds.marketType ?? 'spot',
            timeframe: targetTf,
            splitSegment,
            dataTier: 'ohlcv_only',
            decision: 'INCONCLUSIVE',
            groupId: resolvedGroupId,
            groupLabel: resolvedGroupLabel || familyId,
            directionBias: 'long',
            primaryHorizonBars: 0,
            nEvents: 0,
            nEff: 0,
            diffVsControlPct: 0,
            netAfter1xCostPct: 0,
            blockStabilityPct: 0,
            note: innerErr instanceof Error ? innerErr.message : 'خطا در ارزیابی نماد',
          });
        }
      }

      const result = summarizeCrossDatasetResults({
        sourceFamilyId: familyId,
        familyLabel,
        targetGroupId: resolvedGroupId || 'default',
        targetGroupLabel: resolvedGroupLabel || familyLabel,
        splitSegment,
        entries,
      });

      const run: ResearchRunRecord = {
        id: `rr_xds_${crypto.randomBytes(5).toString('hex')}`,
        hypothesisId: null,
        familyId: 'cross_dataset_validation',
        datasetId: datasetIds.join(',').slice(0, 120),
        splitId: null,
        splitSegment,
        timeframe: body?.timeframe ?? (entries[0]?.timeframe ?? '15m'),
        dataTier: entries.some((e) => e.dataTier === 'orderflow_native')
          ? 'orderflow_native'
          : entries.some((e) => e.dataTier === 'ohlcv_only')
          ? 'ohlcv_only'
          : 'synthetic_test',
        decisionLabel: result.decision,
        failureReasons: result.failureReasons,
        summary: {
          headline: `میان‌نمادی ${familyId} (${entries.length} نماد)`,
          primaryMetricLabel: 'Sign Agree',
          primaryMetricValue: `${result.signAgreementPct}%`,
          nEvents: result.evaluatedCount,
          nEff: result.totalNEff,
          familyLabel: 'Cross-Dataset Validation',
        },
        config: { datasetIds, costAssumption, options: body?.options },
        payload: result,
        createdAt: Date.now(),
      };
      saveResearchRun(run);
      res.status(201).json({ run, result });
    } catch (err) {
      mapError(res, err, 'خطا در راستی‌آزمایی میان‌نمادی');
    }
  });

  // Null-Market 2-mode calibration suite
  app.post('/api/research/null-market/run', (req, res) => {
    try {
      const requestedTf = String(req.body?.timeframe ?? '15m').trim() as TimeframeId;
      const supportedNullTfs = new Set<TimeframeId>(['5m', '15m', '30m', '1h', '4h']);
      const timeframe: TimeframeId = supportedNullTfs.has(requestedTf) ? requestedTf : '15m';
      const barsPerSeed = Number(req.body?.barsPerSeed ?? 1400);
      const seeds = Array.isArray(req.body?.seeds)
        ? req.body.seeds.map(Number).filter((s: number) => Number.isFinite(s)).slice(0, 10)
        : undefined;

      const report = runNullMarketSuite({ timeframe, barsPerSeed, seeds });
      const run: ResearchRunRecord = {
        id: `rr_null_${crypto.randomBytes(5).toString('hex')}`,
        hypothesisId: null,
        familyId: 'null_market',
        datasetId: 'synthetic_null_market',
        splitId: null,
        splitSegment: 'synthetic',
        timeframe,
        dataTier: 'synthetic_test',
        decisionLabel: report.overallVerdict === 'clean' ? 'PASS' : 'INCONCLUSIVE',
        failureReasons: report.overallVerdict === 'clean' ? [] : ['weak_edge_vs_control'],
        summary: {
          headline: report.overallVerdict === 'clean' ? 'کالیبراسیون بازار پوچ سالم' : 'هشدار PASS کاذب',
          primaryMetricLabel: 'False PASS',
          primaryMetricValue: `${report.modes.reduce((a, m) => a + m.directionalFalsePasses, 0)}/${report.modes.reduce(
            (a, m) => a + m.directionalTotalChecks,
            0
          )}`,
          nEvents: report.modes.reduce((a, m) => a + m.directionalTotalChecks + m.magnitudeTotalChecks, 0),
          nEff: report.modes[0]?.seedsUsed.length ?? 0,
          familyLabel: 'Null-Market Calibration',
        },
        payload: report,
        createdAt: Date.now(),
      };
      saveResearchRun(run);
      res.status(201).json({ run, report });
    } catch (err) {
      mapError(res, err, 'خطا در اجرای آزمون بازار پوچ (Null-Market)');
    }
  });

  // R7-A & R7-B Diagnostics against existing baseline strategies (read-only!)
  app.post('/api/research/r7/run', (req, res) => {
    try {
      const body = req.body as {
        mode?: 'R7A' | 'R7B';
        strategyId?: 'trend_staged_v1' | 'fake_breakout_v1';
        datasetId?: string;
        timeframe?: TimeframeId;
        splitSegment?: string;
        hypothesisId?: string | null;
        feature?: R7AFilterFeature;
        operator?: 'lte' | 'gte';
        threshold?: number;
        compareValidation?: boolean;
        customExits?: R7BCustomExitSpec[];
        strategyParams?: Record<string, unknown>;
      };
      if (body?.splitSegment === 'holdout') {
        res.status(403).json({
          error: 'اجرای تشخیصی R7 روی بازه Frozen Holdout مسدود است.',
          code: 'HOLDOUT_BLOCKED',
        });
        return;
      }
      const mode = body?.mode === 'R7B' ? 'R7B' : 'R7A';
      const strategyId = body?.strategyId === 'fake_breakout_v1' ? 'fake_breakout_v1' : 'trend_staged_v1';
      const splitSegment = body?.splitSegment === 'validation' ? 'validation' : 'discovery';
      const datasetId = String(body?.datasetId ?? '').trim();
      const timeframe = String(body?.timeframe ?? '').trim() as TimeframeId;

      const { dataset, candles } = getSeriesForTimeframe(datasetId, timeframe);
      const split = createOrResetResearchSplit(dataset.id, timeframe, candles, false);
      const sliced = sliceCandlesForSplit(candles, split, splitSegment);
      const provenance = buildProvenanceReport(dataset.id, timeframe);

      if (mode === 'R7A') {
        const feature: R7AFilterFeature = VALID_R7A_FEATURES.has(body.feature as R7AFilterFeature)
          ? (body.feature as R7AFilterFeature)
          : 'volTermRatio';
        const op = body.operator === 'gte' ? 'gte' : 'lte';
        const thr = Number.isFinite(Number(body.threshold)) ? Number(body.threshold) : undefined;
        const result = runR7ANoTradeFilter({
          strategyId,
          datasetId: dataset.id,
          symbol: dataset.symbol,
          exchange: dataset.exchange,
          marketType: dataset.marketType ?? 'spot',
          timeframe,
          splitSegment,
          dataTier: provenance.dataTier,
          candles: sliced,
          feature,
          operator: op,
          threshold: thr,
          strategyParams: body.strategyParams,
        });

        if (body.compareValidation && splitSegment === 'discovery' && result.decision !== 'BLOCKED') {
          const valCandles = sliceCandlesForSplit(candles, split, 'validation');
          result.validationComparison = runR7ANoTradeFilter({
            strategyId,
            datasetId: dataset.id,
            symbol: dataset.symbol,
            exchange: dataset.exchange,
            marketType: dataset.marketType ?? 'spot',
            timeframe,
            splitSegment: 'validation',
            dataTier: provenance.dataTier,
            candles: valCandles,
            feature,
            operator: result.operator,
            threshold: result.threshold,
            strategyParams: body.strategyParams,
          });
        }

        const run: ResearchRunRecord = {
          id: `rr_r7a_${crypto.randomBytes(5).toString('hex')}`,
          hypothesisId: body.hypothesisId ?? null,
          familyId: 'R7A_notrade_filter',
          datasetId: dataset.id,
          splitId: split.id,
          splitSegment,
          timeframe,
          dataTier: provenance.dataTier,
          decisionLabel: result.decision,
          failureReasons: result.failureReasons,
          summary: {
            headline: `R7-A فیلتر ${feature} روی ${strategyId}`,
            primaryMetricLabel: 'ΔNet PnL',
            primaryMetricValue: `${result.netImprovementValue >= 0 ? '+' : ''}${result.netImprovementValue.toFixed(2)}`,
            nEvents: result.initialTradesCount,
            nEff: result.keptTradesCount,
            familyLabel: 'R7-A No-Trade Filter',
          },
          config: { strategyId, feature, operator: result.operator, threshold: result.threshold },
          payload: result,
          createdAt: Date.now(),
        };
        saveResearchRun(run);
        res.status(201).json({ run, result, split });
        return;
      }

      const customExits = Array.isArray(body.customExits) ? body.customExits : undefined;
      const result = runR7BExitDiagnostic({
        strategyId,
        datasetId: dataset.id,
        symbol: dataset.symbol,
        exchange: dataset.exchange,
        marketType: dataset.marketType ?? 'spot',
        timeframe,
        splitSegment,
        dataTier: provenance.dataTier,
        candles: sliced,
        strategyParams: body.strategyParams,
        customExits,
      });

      const bestVariant = [...result.variants].sort((a, b) => b.deltaNetPnlValue - a.deltaNetPnlValue)[0];
      const run: ResearchRunRecord = {
        id: `rr_r7b_${crypto.randomBytes(5).toString('hex')}`,
        hypothesisId: body.hypothesisId ?? null,
        familyId: 'R7B_exit_diagnostic',
        datasetId: dataset.id,
        splitId: split.id,
        splitSegment,
        timeframe,
        dataTier: provenance.dataTier,
        decisionLabel: result.decision,
        failureReasons: result.failureReasons,
        summary: {
          headline: `R7-B ارزیابی تشخیصی خروج روی ${strategyId}`,
          primaryMetricLabel: 'Best ΔPnL',
          primaryMetricValue: bestVariant
            ? `${bestVariant.deltaNetPnlValue >= 0 ? '+' : ''}${bestVariant.deltaNetPnlValue.toFixed(2)}`
            : '—',
          nEvents: result.totalTradesEvaluated,
          nEff: result.totalAmbiguousBarsResolvedSl,
          familyLabel: 'R7-B Exit Diagnostic',
        },
        payload: result,
        createdAt: Date.now(),
      };
      saveResearchRun(run);
      res.status(201).json({ run, result, split });
    } catch (err) {
      mapError(res, err, 'خطا در اجرای تحلیل تشخیصی R7');
    }
  });
}
