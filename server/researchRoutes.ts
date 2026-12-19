import crypto from 'crypto';
import type { Express, Response } from 'express';
import type { Candle, TimeframeId } from '../src/types/market';
import type {
  CostAssumption,
  DirectionExpectation,
  ExecuteResearchRunRequest,
  HypothesisStatus,
  R7AFilterFeature,
  ResearchDatasetProvenance,
  ResearchEventFamilyId,
  ResearchFamilyId,
  ResearchHypothesis,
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
import { runEventStudy } from '../src/core/research/eventStudy';
import { runNullMarketSuite } from '../src/core/research/nullMarket';
import { runR7ANoTradeFilter, runR7BExitDiagnostic } from '../src/core/research/r7Diagnostics';
import {
  createOrResetResearchSplit,
  deleteResearchHypothesis,
  deleteResearchRun,
  getResearchHypothesis,
  getResearchRun,
  getResearchSplit,
  listHoldoutAccessLogs,
  listResearchHypotheses,
  listResearchRuns,
  recordHoldoutAccessAndConsume,
  saveResearchRun,
  sliceCandlesForSplit,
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

  app.delete('/api/research/hypotheses/:id', (req, res) => {
    try {
      deleteResearchHypothesis(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      mapError(res, err, 'خطا در حذف فرضیه');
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
      const result = runEventStudy({
        familyId,
        candles: sliced,
        timeframe,
        splitSegment,
        exchange: dataset.exchange,
        dataTier: provenance.dataTier,
        costAssumption: sanitizeCostAssumption(body.costAssumption),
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
      const holdoutCandles = sliceCandlesForSplit(candles, split, 'holdout', {
        allowFinalHoldoutGate: true,
      });
      const provenance = buildProvenanceReport(dataset.id, sourceRun.timeframe);
      const result = runEventStudy({
        familyId: sourceRun.familyId as ResearchEventFamilyId,
        candles: holdoutCandles,
        timeframe: sourceRun.timeframe,
        splitSegment: 'holdout',
        exchange: dataset.exchange,
        dataTier: provenance.dataTier,
        includeSensitivity: false,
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

  // Null-Market 2-mode calibration suite
  app.post('/api/research/null-market/run', (req, res) => {
    try {
      const timeframe = (req.body?.timeframe === '1h' ? '1h' : '15m') as TimeframeId;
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
        const allowedFeatures = new Set<R7AFilterFeature>([
          'volTermRatio',
          'atrPercentile',
          'activityRatio',
        ]);
        const feature: R7AFilterFeature = allowedFeatures.has(body.feature as R7AFilterFeature)
          ? (body.feature as R7AFilterFeature)
          : 'volTermRatio';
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
          operator: body.operator === 'gte' ? 'gte' : 'lte',
          threshold: Number.isFinite(Number(body.threshold)) ? Number(body.threshold) : undefined,
          strategyParams: body.strategyParams,
        });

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
          payload: result,
          createdAt: Date.now(),
        };
        saveResearchRun(run);
        res.status(201).json({ run, result, split });
        return;
      }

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
