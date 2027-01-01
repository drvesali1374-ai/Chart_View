import type { TimeframeId } from '../src/types/market';
import type {
  TrendEvent,
  TrendFeatureSnapshot,
  TrendForensicsConfig,
  TrendForensicsRun,
  TrendForensicsSummary,
  TrendGenome,
  TrendJobCheckpoint,
  TrendMatchedControlsQuality,
  TrendMotifOrDiscord,
  TrendNullMarketReport,
  TrendPatternRecord,
  TrendShapelet,
  TrendStageAnatomy,
  TrendFeatureStat,
  MatrixProfileCoverage,
} from '../src/types/trendForensics';
import {
  aggregateCandles,
  computeDatasetDataTier,
  computeSupplementaryFieldsSummary,
} from '../src/core/timeframes';
import { normalizeConfig, stableFingerprint } from '../src/core/trendForensics/defaults';
import { buildForensicsFeatureMatrix } from '../src/core/trendForensics/features/forensicsFeatures';
import { runTrendSegmentation } from '../src/core/trendForensics/segmentation/trendSegmentation';
import { buildTrendStageSnapshots } from '../src/core/trendForensics/snapshots/anatomy';
import { buildMatchedControls } from '../src/core/trendForensics/controls/matchedControls';
import { computeTrendFeatureStatistics } from '../src/core/trendForensics/statistics/discoveryStats';
import {
  computeMatrixProfileMotifsWithCoverage,
  discoverTrendGenomes,
  extractDiscriminativeShapelets,
} from '../src/core/trendForensics/clustering/genomeEngine';
import {
  generateOfflineHypotheses,
  runTrendNullMarketSanityCheck,
} from '../src/core/trendForensics/orchestrator';
import { buildSplitTimeline } from '../src/core/trendForensics/timeline/splitTimeline';
import { getDataset, loadCandles } from './storage';
import { guardResearchCandlesAccess } from './researchDataAccessGuard';
import {
  countTotalTrendExperiments,
  getJobCheckpointPayload,
  getTrendForensicsRun,
  listJobCheckpoints,
  saveTrendForensicsRunArtifacts,
  upsertJobCheckpoint,
  upsertTrendForensicsRun,
} from './trendForensicsStore';

interface ActiveJobSignal {
  pauseRequested: boolean;
  cancelRequested: boolean;
}

const activeJobs = new Map<string, ActiveJobSignal>();

const PIPELINE_STAGES: Array<{ name: string; labelFa: string; progressPct: number }> = [
  { name: 'data_validation_and_timeline', labelFa: 'اعتبارسنجی داده و ساخت SplitTimeline', progressPct: 10 },
  { name: 'feature_generation', labelFa: 'ساخت ماتریس ویژگی‌های علّی', progressPct: 24 },
  { name: 'trend_segmentation', labelFa: 'تشخیص چندروشی روندها (علّی / Label-Only)', progressPct: 38 },
  { name: 'matched_controls', labelFa: 'استخراج تصاویر ۶ مرحله‌ای و کنترل‌های هم‌تراز', progressPct: 52 },
  { name: 'statistical_discovery', labelFa: 'آزمون آماری Welch-t + N_eff + Block Bootstrap + BH-FDR', progressPct: 66 },
  { name: 'genome_generation', labelFa: 'کشف ژنوم‌های روند و بررسی پایداری زمانی', progressPct: 78 },
  { name: 'matrix_profile_and_shapelets', labelFa: 'اسکن کامل Matrix Profile و استخراج Shapelets', progressPct: 86 },
  { name: 'null_market_sanity_check', labelFa: 'آزمون چندبذر بازار تصادفی (Null-Market)', progressPct: 93 },
  { name: 'artifacts_and_report', labelFa: 'تولید فرضیه‌ها و ثبت نهایی نتایج', progressPct: 100 },
];

const TOTAL_STAGES = PIPELINE_STAGES.length;

function yieldTick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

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
      currentStepFa: 'توقف موقت درخواست شد — مراحل تکمیل‌شده ذخیره شده‌اند',
      checkpoints: listJobCheckpoints(runId),
      updatedAt: Date.now(),
    };
    upsertTrendForensicsRun(next);
    return next;
  }
  return { ...run, checkpoints: listJobCheckpoints(runId) };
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
      currentStepFa: 'تحلیل توسط کاربر لغو شد (خروجی ناقص ثبت نشد)',
      checkpoints: listJobCheckpoints(runId),
      updatedAt: Date.now(),
    };
    upsertTrendForensicsRun(next);
    return next;
  }
  return { ...run, checkpoints: listJobCheckpoints(runId) };
}

function recordCheckpoint(params: {
  runId: string;
  stageIndex: number;
  status: TrendJobCheckpoint['status'];
  fingerprint: string;
  startedAt: number;
  completedAt?: number | null;
  errorMessage?: string | null;
  stagePayload?: unknown;
}): void {
  const meta = PIPELINE_STAGES[params.stageIndex];
  upsertJobCheckpoint({
    id: `cp_${params.runId}_${meta.name}`,
    runId: params.runId,
    stageName: meta.name,
    stageIndex: params.stageIndex,
    totalStages: TOTAL_STAGES,
    status: params.status,
    fingerprint: params.fingerprint,
    startedAt: params.startedAt,
    completedAt: params.completedAt ?? null,
    errorMessage: params.errorMessage ?? null,
    stagePayload: params.stagePayload,
  });
}

function updateRunProgress(baseRun: TrendForensicsRun, progressPct: number, stepFa: string): void {
  upsertTrendForensicsRun({
    ...baseRun,
    status: 'running',
    progressPct,
    currentStepFa: stepFa,
    checkpoints: listJobCheckpoints(baseRun.id),
    updatedAt: Date.now(),
  });
}

/**
 * True 9-stage cooperative async Trend Forensics runner with:
 * - ResearchDataAccessGuard Holdout isolation
 * - Single-source-of-truth SplitTimeline (NO concatenation across Purge Gap!)
 * - Persistent SQLite stage checkpoints for real pause / resume / cancel
 * - setImmediate yields between stages to keep the event loop responsive (online & offline bundles)
 */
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
  const configFingerprint = stableFingerprint({
    datasetId: ds.id,
    timeframe: params.timeframe,
    config,
    schema: 'v14.1',
  });
  const now = Date.now();
  const prevRun = params.existingRunId ? getTrendForensicsRun(params.existingRunId) : null;
  const existingCps = params.existingRunId ? listJobCheckpoints(params.existingRunId) : [];

  const initialRun: TrendForensicsRun = {
    id: runId,
    name: params.name?.trim() || prevRun?.name || `تحلیل روند ${ds.symbol} (${params.timeframe})`,
    datasetId: ds.id,
    symbol: ds.symbol,
    timeframe: params.timeframe,
    status: 'running',
    progressPct: prevRun?.progressPct && prevRun.progressPct < 100 ? Math.max(3, prevRun.progressPct) : 3,
    currentStepFa: prevRun ? 'در حال ازسرگیری از آخرین مرحله ذخیره‌شده...' : 'در حال آماده‌سازی داده‌ها و SplitTimeline...',
    checkpoints: existingCps,
    config,
    summary: prevRun?.summary ?? null,
    anatomies: prevRun?.anatomies ?? [],
    featureStats: prevRun?.featureStats ?? [],
    motifsAndDiscords: prevRun?.motifsAndDiscords ?? [],
    shapelets: prevRun?.shapelets ?? [],
    nullMarketReport: prevRun?.nullMarketReport ?? null,
    errorMessage: null,
    startedAt: prevRun?.startedAt ?? now,
    updatedAt: now,
    completedAt: null,
  };
  upsertTrendForensicsRun(initialRun);

  const signal: ActiveJobSignal = { pauseRequested: false, cancelRequested: false };
  activeJobs.set(runId, signal);

  const checkControl = (): 'ok' | 'paused' | 'cancelled' => {
    if (signal.cancelRequested) {
      upsertTrendForensicsRun({
        ...initialRun,
        status: 'cancelled',
        currentStepFa: 'تحلیل توسط کاربر لغو شد (خروجی ناقص ثبت نشد)',
        checkpoints: listJobCheckpoints(runId),
        updatedAt: Date.now(),
      });
      return 'cancelled';
    }
    if (signal.pauseRequested) {
      upsertTrendForensicsRun({
        ...initialRun,
        status: 'paused',
        currentStepFa: 'متوقف شد — مراحل تکمیل‌شده برای ازسرگیری ذخیره شدند',
        checkpoints: listJobCheckpoints(runId),
        updatedAt: Date.now(),
      });
      return 'paused';
    }
    return 'ok';
  };

  void (async () => {
    const startedAt = initialRun.startedAt;
    try {
      // ── Stage 0: Data Validation & SplitTimeline ─────────────────────────
      await yieldTick();
      if (checkControl() !== 'ok') return;

      const s0Start = Date.now();
      updateRunProgress(initialRun, 6, PIPELINE_STAGES[0].labelFa);

      const baseCandles = loadCandles(ds.id);
      const tfCandles =
        params.timeframe === ds.baseTimeframe
          ? baseCandles
          : aggregateCandles(baseCandles, ds.baseTimeframe, params.timeframe);
      const dataTier = computeDatasetDataTier(ds.exchange, computeSupplementaryFieldsSummary(baseCandles));
      const isSyntheticData = ds.exchange === 'simulator';

      // Strictly lock out Frozen Holdout via ResearchDataAccessGuard
      const guarded = guardResearchCandlesAccess({
        datasetId: ds.id,
        timeframe: params.timeframe,
        allCandles: tfCandles,
        scope: 'discovery_and_validation',
        action: 'trend_forensics_discovery_run',
        runId,
      });

      const labelHorizonBars = Math.max(...config.segmentation.trendScanningHorizons, config.forecastHorizonBars);
      const timeline = buildSplitTimeline({
        allCandles: guarded.candles,
        split: guarded.split,
        labelHorizonBars,
        featureWindowBars: 50,
        sequenceWindowBars: config.sequenceWindowBars,
        includeHoldout: false,
      });

      const closedCandles = timeline.bars.map((b) => b.candle);
      const formingExcluded = Math.max(0, tfCandles.length - guarded.holdoutLockedBars - closedCandles.length);
      if (closedCandles.length < 40) {
        throw new Error('حداقل ۴۰ کندل بسته‌شده (خارج از Holdout) برای تحلیل روند لازم است.');
      }

      const discoveryEndIdx = timeline.meta.discoveryRange[1];
      const validationEndIdx = timeline.meta.validationRange[1];

      // Optional causal auxiliary series (strictly truncated before Holdout cutoff!)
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
        const filteredAux = auxTf.filter((c) => c.status !== 'forming' && c.openTime < guarded.holdoutCutoffMs);
        if (filteredAux.length >= 25) {
          auxSeries.push({ symbol: auxDs.symbol, timeframe: params.timeframe, candles: filteredAux });
        }
      }

      recordCheckpoint({
        runId,
        stageIndex: 0,
        status: 'completed',
        fingerprint: configFingerprint,
        startedAt: s0Start,
        completedAt: Date.now(),
        stagePayload: {
          closedBarsUsed: closedCandles.length,
          holdoutLockedBars: guarded.holdoutLockedBars,
          purgedBarsCount: timeline.purgedIndices.length,
          embargoBarsCount: timeline.embargoIndices.length,
        },
      });

      // ── Stage 1: Causal Feature Matrix ───────────────────────────────────
      await yieldTick();
      if (checkControl() !== 'ok') return;

      const s1Start = Date.now();
      updateRunProgress(initialRun, PIPELINE_STAGES[1].progressPct, PIPELINE_STAGES[1].labelFa);
      const featMatrix = buildForensicsFeatureMatrix({
        candles: closedCandles,
        timeframe: params.timeframe,
        dataTier,
        datasetId: ds.id,
        symbol: ds.symbol,
        exchange: ds.exchange,
        marketType: ds.marketType,
        auxSeries,
      });
      recordCheckpoint({
        runId,
        stageIndex: 1,
        status: 'completed',
        fingerprint: configFingerprint,
        startedAt: s1Start,
        completedAt: Date.now(),
        stagePayload: { featuresCount: featMatrix.catalog.length, hasCrossAsset: featMatrix.hasCrossAsset },
      });

      // ── Stage 2: Trend Segmentation (resumable!) ─────────────────────────
      await yieldTick();
      if (checkControl() !== 'ok') return;

      const s2Start = Date.now();
      updateRunProgress(initialRun, PIPELINE_STAGES[2].progressPct, PIPELINE_STAGES[2].labelFa);
      let segEvents: TrendEvent[];
      let atrSeries: Array<number | null>;
      const cachedSeg = getJobCheckpointPayload<{ events: TrendEvent[]; atrSeries: Array<number | null> }>(
        runId,
        PIPELINE_STAGES[2].name,
        configFingerprint
      );
      if (cachedSeg) {
        segEvents = cachedSeg.events;
        atrSeries = cachedSeg.atrSeries;
      } else {
        const seg = runTrendSegmentation({
          runId,
          datasetId: ds.id,
          symbol: ds.symbol,
          timeframe: params.timeframe,
          candles: closedCandles,
          config: config.segmentation,
          dataTier,
          isSyntheticData,
          discoveryEndIdx,
          validationEndIdx,
          timeline,
        });
        segEvents = seg.events;
        atrSeries = seg.atrSeries;
        recordCheckpoint({
          runId,
          stageIndex: 2,
          status: 'completed',
          fingerprint: configFingerprint,
          startedAt: s2Start,
          completedAt: Date.now(),
          stagePayload: { events: segEvents, atrSeries },
        });
      }

      // ── Stage 3: Stage Snapshots & Matched Controls (resumable!) ─────────
      await yieldTick();
      if (checkControl() !== 'ok') return;

      const s3Start = Date.now();
      updateRunProgress(initialRun, PIPELINE_STAGES[3].progressPct, PIPELINE_STAGES[3].labelFa);
      let trendSnapshots: TrendFeatureSnapshot[];
      let controlSnapshots: TrendFeatureSnapshot[];
      let controlIndices: number[];
      let controlsQuality: TrendMatchedControlsQuality;
      const cachedControls = getJobCheckpointPayload<{
        trendSnapshots: TrendFeatureSnapshot[];
        controlSnapshots: TrendFeatureSnapshot[];
        controlIndices: number[];
        controlsQuality: TrendMatchedControlsQuality;
      }>(runId, PIPELINE_STAGES[3].name, configFingerprint);
      if (cachedControls) {
        trendSnapshots = cachedControls.trendSnapshots;
        controlSnapshots = cachedControls.controlSnapshots;
        controlIndices = cachedControls.controlIndices;
        controlsQuality = cachedControls.controlsQuality;
      } else {
        trendSnapshots = buildTrendStageSnapshots({
          runId,
          events: segEvents,
          candles: closedCandles,
          featureRows: featMatrix.rows,
          preTrendOffsets: config.preTrendOffsets,
        });
        const built = buildMatchedControls({
          runId,
          events: segEvents,
          candles: closedCandles,
          featureRows: featMatrix.rows,
          atrSeries,
          discoveryEndIdx,
          validationEndIdx,
          timeline,
          labelHorizonBars,
          cooldownBars: Math.max(5, config.cooldownBars),
        });
        controlSnapshots = built.controlSnapshots;
        controlIndices = built.controls.map((c) => c.controlBarIdx);
        controlsQuality = built.quality;
        recordCheckpoint({
          runId,
          stageIndex: 3,
          status: 'completed',
          fingerprint: configFingerprint,
          startedAt: s3Start,
          completedAt: Date.now(),
          stagePayload: { trendSnapshots, controlSnapshots, controlIndices, controlsQuality },
        });
      }

      // ── Stage 4: Statistical Discovery (resumable!) ──────────────────────
      await yieldTick();
      if (checkControl() !== 'ok') return;

      const s4Start = Date.now();
      updateRunProgress(initialRun, PIPELINE_STAGES[4].progressPct, PIPELINE_STAGES[4].labelFa);
      let statsResult: {
        featureStats: TrendFeatureStat[];
        anatomies: TrendStageAnatomy[];
        fdrFamily: string;
        hypothesesTestedInFamily: number;
        preFdrSignificantCount: number;
        fdrSurvivorsCount: number;
      };
      const cachedStats = getJobCheckpointPayload<typeof statsResult>(
        runId,
        PIPELINE_STAGES[4].name,
        configFingerprint
      );
      if (cachedStats) {
        statsResult = cachedStats;
      } else {
        statsResult = computeTrendFeatureStatistics({
          catalog: featMatrix.catalog,
          trendSnapshots,
          controlSnapshots,
          preTrendOffsets: config.preTrendOffsets,
          fdrAlpha: config.fdrAlpha,
          bootstrapResamples: config.bootstrapResamples,
          seed: config.seed,
        });
        recordCheckpoint({
          runId,
          stageIndex: 4,
          status: 'completed',
          fingerprint: configFingerprint,
          startedAt: s4Start,
          completedAt: Date.now(),
          stagePayload: statsResult,
        });
      }

      // ── Stage 5: Genome Generation (resumable!) ──────────────────────────
      await yieldTick();
      if (checkControl() !== 'ok') return;

      const s5Start = Date.now();
      updateRunProgress(initialRun, PIPELINE_STAGES[5].progressPct, PIPELINE_STAGES[5].labelFa);
      let genomes: TrendGenome[];
      let assignedGenomeByEventId: Record<string, string>;
      const cachedGenomes = getJobCheckpointPayload<{
        genomes: TrendGenome[];
        assignedGenomeByEventId: Record<string, string>;
      }>(runId, PIPELINE_STAGES[5].name, configFingerprint);
      if (cachedGenomes) {
        genomes = cachedGenomes.genomes;
        assignedGenomeByEventId = cachedGenomes.assignedGenomeByEventId;
      } else {
        const gRes = discoverTrendGenomes({
          runId,
          candles: closedCandles,
          events: segEvents,
          trendSnapshots,
          featureStats: statsResult.featureStats,
          clusteringMethod: config.clusteringMethod,
          clusterCount: config.clusterCount,
          sequenceWindowBars: config.sequenceWindowBars,
          seed: config.seed,
        });
        genomes = gRes.genomes;
        assignedGenomeByEventId = gRes.assignedGenomeByEventId;
        recordCheckpoint({
          runId,
          stageIndex: 5,
          status: 'completed',
          fingerprint: configFingerprint,
          startedAt: s5Start,
          completedAt: Date.now(),
          stagePayload: { genomes, assignedGenomeByEventId },
        });
      }
      for (const ev of segEvents) {
        ev.genomeId = assignedGenomeByEventId[ev.id] ?? null;
      }

      // ── Stage 6: Matrix Profile & Shapelets (resumable!) ─────────────────
      await yieldTick();
      if (checkControl() !== 'ok') return;

      const s6Start = Date.now();
      updateRunProgress(initialRun, PIPELINE_STAGES[6].progressPct, PIPELINE_STAGES[6].labelFa);
      let motifsAndDiscords: TrendMotifOrDiscord[];
      let mpCoverage: MatrixProfileCoverage;
      let shapelets: TrendShapelet[];
      const cachedMp = getJobCheckpointPayload<{
        motifsAndDiscords: TrendMotifOrDiscord[];
        mpCoverage: MatrixProfileCoverage;
        shapelets: TrendShapelet[];
      }>(runId, PIPELINE_STAGES[6].name, configFingerprint);
      if (cachedMp) {
        motifsAndDiscords = cachedMp.motifsAndDiscords;
        mpCoverage = cachedMp.mpCoverage;
        shapelets = cachedMp.shapelets;
      } else {
        const mpRes = computeMatrixProfileMotifsWithCoverage({
          candles: closedCandles,
          motifLengths: config.motifLengths,
          chunkSize: 320,
          maxChunks: 24,
        });
        motifsAndDiscords = mpRes.items;
        mpCoverage = mpRes.coverage;
        shapelets = extractDiscriminativeShapelets({
          candles: closedCandles,
          events: segEvents,
          controlBarIndices: controlIndices,
          windowBars: config.sequenceWindowBars,
        });
        recordCheckpoint({
          runId,
          stageIndex: 6,
          status: 'completed',
          fingerprint: configFingerprint,
          startedAt: s6Start,
          completedAt: Date.now(),
          stagePayload: { motifsAndDiscords, mpCoverage, shapelets },
        });
      }

      // ── Stage 7: Null-Market Sanity Check (resumable!) ───────────────────
      await yieldTick();
      if (checkControl() !== 'ok') return;

      const s7Start = Date.now();
      let nullMarketReport: TrendNullMarketReport | null = null;
      if (config.runNullMarketCheck) {
        updateRunProgress(initialRun, PIPELINE_STAGES[7].progressPct, PIPELINE_STAGES[7].labelFa);
        const cachedNull = getJobCheckpointPayload<TrendNullMarketReport>(
          runId,
          PIPELINE_STAGES[7].name,
          configFingerprint
        );
        if (cachedNull) {
          nullMarketReport = cachedNull;
        } else {
          nullMarketReport = runTrendNullMarketSanityCheck({
            timeframe: params.timeframe,
            bars: Math.min(480, closedCandles.length),
            config,
            realFdrSurvivorsCount: statsResult.fdrSurvivorsCount,
            seedsPerMode: 3,
          });
          recordCheckpoint({
            runId,
            stageIndex: 7,
            status: 'completed',
            fingerprint: configFingerprint,
            startedAt: s7Start,
            completedAt: Date.now(),
            stagePayload: nullMarketReport,
          });
        }
      } else {
        recordCheckpoint({
          runId,
          stageIndex: 7,
          status: 'skipped',
          fingerprint: configFingerprint,
          startedAt: s7Start,
          completedAt: Date.now(),
        });
      }

      // ── Stage 8: Artifacts & Atomic Commit ───────────────────────────────
      await yieldTick();
      if (checkControl() !== 'ok') return;

      const s8Start = Date.now();
      updateRunProgress(initialRun, 97, PIPELINE_STAGES[8].labelFa);

      const patterns: TrendPatternRecord[] = genomes.map((g) => ({
        id: `pat_${g.id}`,
        runId,
        name: g.name,
        descriptionFa: g.descriptionFa,
        direction: g.direction,
        kind: 'genome',
        sourceGenomeId: g.id,
        featureIds: g.featureIds,
        conditions: g.featureIds.slice(0, 4).map((fid) => ({
          featureId: fid,
          op: (g.representativeVector[fid] ?? 0) >= 0 ? '>=' : '<=',
          threshold: g.featureRanges[fid]?.median ?? 0,
        })),
        supportCount: g.memberCount,
        effectiveSampleSize: g.effectiveSampleSize,
        effectSizeCohensD: g.discoveryStats.controlSeparationScore,
        fdrQValue: g.discoveryStats.bestFdrQValue,
        validationConsistent: g.validityStatus === 'validated',
        createdAt: Date.now(),
      }));

      const hypotheses = generateOfflineHypotheses({
        runId,
        featureStats: statsResult.featureStats,
        genomes,
      });

      const priorTrialsCount = countTotalTrendExperiments();
      const experiments = statsResult.featureStats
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
          configHash: configFingerprint,
          testedFeaturesCount: statsResult.featureStats.length,
          rawPValue: fs.pValue,
          fdrQValue: fs.fdrQValue,
          effectSize: fs.cohensD,
          outcome: (fs.fdrSignificant ? 'supported' : 'inconclusive') as 'supported' | 'rejected' | 'inconclusive',
          notesFa: `Cohen's d=${fs.cohensD}, پایداری بلوکی=${fs.blockStabilityPct}%`,
          createdAt: Date.now(),
        }));

      const bullCount = segEvents.filter((e) => e.direction === 'bullish').length;
      const bearCount = segEvents.filter((e) => e.direction === 'bearish').length;
      const avgAgree =
        segEvents.length > 0
          ? Number((segEvents.reduce((a, e) => a + e.agreementCount, 0) / segEvents.length).toFixed(2))
          : 0;
      const totalTrialsLogged = priorTrialsCount + statsResult.hypothesesTestedInFamily;

      const warningsFa: string[] = [];
      if (isSyntheticData) {
        warningsFa.push('هشدار: این داده مصنوعی/شبیه‌سازی‌شده (Synthetic) است و نتایج آن بازتاب بازار واقعی نیست.');
      }
      if (dataTier !== 'orderflow_native') {
        warningsFa.push('داده فاقد Orderflow بومی است؛ ویژگی‌های taker_buy به‌صورت null باقی ماندند و با CLV جایگزین نشدند.');
      }
      if (!featMatrix.hasCrossAsset) {
        warningsFa.push('نماد کمکی هم‌زمان انتخاب نشده است؛ ویژگی‌های Cross-Asset به‌صورت null گزارش شدند.');
      }
      warningsFa.push('داده واقعی Derivatives (Funding/OI) موجود نیست و با صفر یا تخمین پر نشده است.');
      if (segEvents.length < 10) {
        warningsFa.push('تعداد روندهای اجماعی کم است؛ برای اعتبار آماری بالاتر بازه تاریخی طولانی‌تر دریافت کنید.');
      }
      if (controlsQuality.droppedCount > 0 && controlsQuality.reasonDroppedFa) {
        warningsFa.push(controlsQuality.reasonDroppedFa);
      }
      if (totalTrialsLogged > 120) {
        warningsFa.push('هشدار آزمون‌های متعدد (Multiple Testing): تعداد کل آزمون‌ها بالا است؛ تنها یافته‌های تاییدشده در FDR و Validation قابل تکیه‌اند.');
      }
      if (nullMarketReport && nullMarketReport.status !== 'PASS') {
        warningsFa.push(nullMarketReport.summaryFa);
      }

      const completedAt = Date.now();
      const summary: TrendForensicsSummary = {
        datasetId: ds.id,
        symbol: ds.symbol,
        timeframe: params.timeframe,
        dataTier,
        isSyntheticData,
        splitSegment: config.splitSegment === 'full' ? 'discovery_plus_validation' : config.splitSegment,
        totalBarsAnalyzed: closedCandles.length + formingExcluded,
        closedBarsUsed: closedCandles.length,
        formingBarsExcluded: formingExcluded,
        bullishEventsCount: bullCount,
        bearishEventsCount: bearCount,
        totalConsensusEvents: segEvents.length,
        censoredEventsCount: segEvents.filter((e) => e.censored).length,
        causalEventsCount: segEvents.filter((e) => e.hasCausalDetection).length,
        avgAgreementCount: avgAgree,
        discoveryEventsCount: segEvents.filter((e) => e.splitSegment === 'discovery').length,
        validationEventsCount: segEvents.filter((e) => e.splitSegment === 'validation').length,
        holdoutLockedBars: guarded.holdoutLockedBars,
        purgedBarsCount: timeline.purgedIndices.length,
        embargoBarsCount: timeline.embargoIndices.length,
        splitTimeline: timeline.meta,
        matchedControlsQuality: controlsQuality,
        featuresEvaluatedCount: featMatrix.catalog.length,
        fdrFamily: statsResult.fdrFamily,
        hypothesesTestedInFamily: statsResult.hypothesesTestedInFamily,
        preFdrSignificantCount: statsResult.preFdrSignificantCount,
        fdrSurvivorsCount: statsResult.fdrSurvivorsCount,
        totalTrialsLogged,
        multipleTestingWarning: totalTrialsLogged > 120,
        genomesCount: genomes.length,
        motifsCount: mpCoverage.motifsCount,
        discordsCount: mpCoverage.discordsCount,
        shapeletsCount: shapelets.length,
        matrixProfileCoverage: mpCoverage,
        nullMarketStatus: nullMarketReport ? nullMarketReport.status ?? null : null,
        nullMarketPassed: nullMarketReport
          ? nullMarketReport.status === 'PASS'
            ? true
            : nullMarketReport.status === 'INCONCLUSIVE'
              ? null
              : false
          : null,
        durationMs: completedAt - startedAt,
        warningsFa,
      };

      recordCheckpoint({
        runId,
        stageIndex: 8,
        status: 'completed',
        fingerprint: configFingerprint,
        startedAt: s8Start,
        completedAt,
      });

      const finalRun: TrendForensicsRun = {
        ...initialRun,
        status: 'completed',
        progressPct: 100,
        currentStepFa: 'تحلیل با موفقیت تکمیل شد.',
        checkpoints: listJobCheckpoints(runId),
        summary,
        anatomies: statsResult.anatomies,
        featureStats: statsResult.featureStats,
        motifsAndDiscords,
        shapelets,
        nullMarketReport,
        errorMessage: null,
        updatedAt: completedAt,
        completedAt,
      };

      if (checkControl() !== 'ok') return;

      saveTrendForensicsRunArtifacts({
        run: finalRun,
        events: segEvents,
        snapshots: [...trendSnapshots, ...controlSnapshots],
        genomes,
        patterns,
        hypotheses,
        experiments,
      });
    } catch (err) {
      upsertTrendForensicsRun({
        ...initialRun,
        status: 'failed',
        currentStepFa: 'خطا در اجرا',
        checkpoints: listJobCheckpoints(runId),
        errorMessage: err instanceof Error ? err.message : String(err),
        updatedAt: Date.now(),
      });
    } finally {
      activeJobs.delete(runId);
    }
  })();

  return initialRun;
}
