import type { TimeframeId } from '../src/types/market';
import type { TrendForensicsConfig, TrendForensicsRun } from '../src/types/trendForensics';
import {
  aggregateCandles,
  computeDatasetDataTier,
  computeSupplementaryFieldsSummary,
} from '../src/core/timeframes';
import { normalizeConfig, stableFingerprint } from '../src/core/trendForensics/defaults';
import { executeTrendForensicsPipeline } from '../src/core/trendForensics/orchestrator';
import { getDataset, loadCandles } from './storage';
import { createOrResetResearchSplit, sliceCandlesForSplit } from './researchStore';
import {
  countTotalTrendExperiments,
  getTrendForensicsRun,
  saveTrendForensicsRunArtifacts,
  upsertTrendForensicsRun,
} from './trendForensicsStore';

interface ActiveJobSignal {
  pauseRequested: boolean;
  cancelRequested: boolean;
}

const activeJobs = new Map<string, ActiveJobSignal>();

export function isTrendForensicsRunActive(runId: string): boolean {
  return activeJobs.has(runId);
}

export function requestPauseTrendForensicsRun(runId: string): TrendForensicsRun | null {
  const sig = activeJobs.get(runId);
  if (sig) sig.pauseRequested = true;
  const run = getTrendForensicsRun(runId);
  if (!run) return null;
  if (run.status === 'running' || run.status === 'queued') {
    const next: TrendForensicsRun = {
      ...run,
      status: 'paused',
      currentStepFa: 'درخواست توقف موقت ثبت شد',
      updatedAt: Date.now(),
    };
    upsertTrendForensicsRun(next);
    return next;
  }
  return run;
}

export function requestCancelTrendForensicsRun(runId: string): TrendForensicsRun | null {
  const sig = activeJobs.get(runId);
  if (sig) sig.cancelRequested = true;
  const run = getTrendForensicsRun(runId);
  if (!run) return null;
  if (run.status === 'running' || run.status === 'queued' || run.status === 'paused') {
    const next: TrendForensicsRun = {
      ...run,
      status: 'cancelled',
      currentStepFa: 'تحلیل توسط کاربر لغو شد',
      updatedAt: Date.now(),
    };
    upsertTrendForensicsRun(next);
    return next;
  }
  return run;
}

/** Execute a Trend Forensics run asynchronously with persistent SQLite progress checkpoints. */
export function startTrendForensicsRun(params: {
  datasetId: string;
  timeframe: TimeframeId;
  name?: string;
  rawConfig?: Partial<TrendForensicsConfig>;
  existingRunId?: string;
}): TrendForensicsRun {
  const ds = getDataset(params.datasetId);
  if (!ds) throw new Error('مجموعه داده مورد نظر یافت نشد.');

  const config = normalizeConfig(params.rawConfig);
  const runId =
    params.existingRunId ??
    `tfr_${Date.now()}_${stableFingerprint(`${params.datasetId}_${params.timeframe}_${Date.now()}`).slice(0, 6)}`;
  const now = Date.now();

  const initialRun: TrendForensicsRun = {
    id: runId,
    name: params.name?.trim() || `تحلیل روند ${ds.symbol} (${params.timeframe})`,
    datasetId: ds.id,
    symbol: ds.symbol,
    timeframe: params.timeframe,
    status: 'running',
    progressPct: 3,
    currentStepFa: 'در حال آماده‌سازی داده‌ها...',
    config,
    summary: null,
    anatomies: [],
    featureStats: [],
    motifsAndDiscords: [],
    shapelets: [],
    nullMarketReport: null,
    errorMessage: null,
    startedAt: now,
    updatedAt: now,
    completedAt: null,
  };
  upsertTrendForensicsRun(initialRun);

  const signal: ActiveJobSignal = { pauseRequested: false, cancelRequested: false };
  activeJobs.set(runId, signal);

  setImmediate(() => {
    try {
      const baseCandles = loadCandles(ds.id);
      const tfCandles =
        params.timeframe === ds.baseTimeframe
          ? baseCandles
          : aggregateCandles(baseCandles, ds.baseTimeframe, params.timeframe);

      const dataTier = computeDatasetDataTier(ds.exchange, computeSupplementaryFieldsSummary(baseCandles));
      const isSyntheticData = ds.exchange === 'simulator';

      // Strictly respect Frozen Holdout split locks (Holdout is locked out of Discovery/Validation runs!)
      const split = createOrResetResearchSplit(ds.id, params.timeframe, tfCandles);
      const segToUse = config.splitSegment === 'full' ? 'discovery_plus_validation' : config.splitSegment;
      const slicedCandles =
        segToUse === 'discovery'
          ? sliceCandlesForSplit(tfCandles, split, 'discovery')
          : segToUse === 'validation'
            ? sliceCandlesForSplit(tfCandles, split, 'validation')
            : [
                ...sliceCandlesForSplit(tfCandles, split, 'discovery'),
                ...sliceCandlesForSplit(tfCandles, split, 'validation'),
              ];
      const holdoutLockedBars = tfCandles.filter((c) => c.openTime >= split.holdoutStartMs).length;

      // Load optional causal auxiliary datasets matching timeframe
      const auxSeries = [];
      for (const auxId of config.auxDatasetIds.slice(0, 5)) {
        if (auxId === ds.id) continue;
        const auxDs = getDataset(auxId);
        if (!auxDs) continue;
        const auxBase = loadCandles(auxId);
        const auxTf =
          params.timeframe === auxDs.baseTimeframe
            ? auxBase
            : aggregateCandles(auxBase, auxDs.baseTimeframe, params.timeframe);
        if (auxTf.length >= 25) {
          auxSeries.push({ symbol: auxDs.symbol, timeframe: params.timeframe, candles: auxTf });
        }
      }

      const priorTrialsCount = countTotalTrendExperiments();

      const output = executeTrendForensicsPipeline({
        runId,
        name: initialRun.name,
        datasetId: ds.id,
        symbol: ds.symbol,
        exchange: ds.exchange,
        marketType: ds.marketType,
        timeframe: params.timeframe,
        dataTier,
        isSyntheticData,
        candles: slicedCandles,
        holdoutLockedBars,
        auxSeries,
        rawConfig: { ...config, splitSegment: segToUse },
        priorTrialsCount,
        onProgress: (pct, stepFa) => {
          if (signal.cancelRequested || signal.pauseRequested) return;
          upsertTrendForensicsRun({
            ...initialRun,
            status: 'running',
            progressPct: pct,
            currentStepFa: stepFa,
            updatedAt: Date.now(),
          });
        },
      });

      if (signal.cancelRequested) {
        upsertTrendForensicsRun({
          ...initialRun,
          status: 'cancelled',
          currentStepFa: 'لغو شد',
          updatedAt: Date.now(),
        });
        return;
      }
      if (signal.pauseRequested) {
        upsertTrendForensicsRun({
          ...initialRun,
          status: 'paused',
          currentStepFa: 'متوقف شد',
          updatedAt: Date.now(),
        });
        return;
      }

      const experiments = output.run.featureStats
        .filter((fs) => fs.stage === 'pre_trend' && fs.pValue !== null)
        .slice(0, 20)
        .map((fs, idx) => ({
          id: `texp_${runId}_${idx + 1}`,
          runId,
          hypothesisId: null,
          trialIndex: priorTrialsCount + idx + 1,
          nameFa: `${fs.direction === 'bullish' ? 'صعودی' : 'نزولی'} · ${fs.labelFa}`,
          datasetId: ds.id,
          symbol: ds.symbol,
          timeframe: params.timeframe,
          configHash: stableFingerprint(config),
          testedFeaturesCount: output.run.featureStats.length,
          rawPValue: fs.pValue,
          fdrQValue: fs.fdrQValue,
          effectSize: fs.cohensD,
          outcome: (fs.fdrSignificant ? 'supported' : 'inconclusive') as 'supported' | 'rejected' | 'inconclusive',
          notesFa: `Cohen's d=${fs.cohensD}, پایداری بلوکی=${fs.blockStabilityPct}%`,
          createdAt: Date.now(),
        }));

      saveTrendForensicsRunArtifacts({
        run: output.run,
        events: output.events,
        snapshots: output.snapshots,
        genomes: output.genomes,
        patterns: output.patterns,
        hypotheses: output.hypotheses,
        experiments,
      });
    } catch (err) {
      upsertTrendForensicsRun({
        ...initialRun,
        status: 'failed',
        progressPct: 0,
        currentStepFa: 'خطا در اجرا',
        errorMessage: err instanceof Error ? err.message : String(err),
        updatedAt: Date.now(),
      });
    } finally {
      activeJobs.delete(runId);
    }
  });

  return initialRun;
}
