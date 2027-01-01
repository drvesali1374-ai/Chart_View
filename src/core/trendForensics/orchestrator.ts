import type { Candle, ExchangeId, MarketType, TimeframeId } from '../../types/market';
import type {
  DataTier,
  NullMarketStatus,
  TrendEvent,
  TrendFeatureSnapshot,
  TrendFeatureStat,
  TrendForecastChartMarker,
  TrendForecastOverlayData,
  TrendForensicsConfig,
  TrendForensicsRun,
  TrendForensicsSummary,
  TrendGenome,
  TrendHypothesis,
  TrendNullMarketReport,
  TrendPatternRecord,
  TrendPrediction,
  TrendPredictionOutcome,
  TrendRuleCondition,
  TrendShapelet,
} from '../../types/trendForensics';
import { generateNullMarketCandles } from '../research/nullMarket';
import { finiteMean, finiteStd, normalizeConfig, stableFingerprint } from './defaults';
import { buildForensicsFeatureMatrix, type ForensicsAuxSeries } from './features/forensicsFeatures';
import { runTrendSegmentation } from './segmentation/trendSegmentation';
import { buildTrendStageSnapshots } from './snapshots/anatomy';
import { buildMatchedControls } from './controls/matchedControls';
import { computeTrendFeatureStatistics } from './statistics/discoveryStats';
import {
  computeMatrixProfileMotifsWithCoverage,
  discoverTrendGenomes,
  extractDiscriminativeShapelets,
} from './clustering/genomeEngine';
import type { SplitTimeline } from './timeline/splitTimeline';

export interface ForensicsPipelineOutput {
  run: TrendForensicsRun;
  events: TrendEvent[];
  snapshots: TrendFeatureSnapshot[];
  genomes: TrendGenome[];
  patterns: TrendPatternRecord[];
  hypotheses: TrendHypothesis[];
  featureRows: Array<Record<string, number | null>>;
  atrSeries: Array<number | null>;
  controlIndices: number[];
}

export interface ForensicsProgressCallback {
  (progressPct: number, stepFa: string): void;
}

/**
 * Deterministic multi-seed Null-Market sanity check with honest 3-state verdict:
 * - `PASS`: realFdrSurvivors > 0 AND real beats upper bound of null false discoveries meaningfully
 * - `FAIL`: null false discoveries rival or exceed real discoveries
 * - `INCONCLUSIVE`: real == 0 AND null == 0 (or too few succeeded seeds / insufficient signal!) — NEVER faked as PASS!
 */
export function runTrendNullMarketSanityCheck(params: {
  timeframe: TimeframeId;
  bars: number;
  config: TrendForensicsConfig;
  realFdrSurvivorsCount: number;
  seedsPerMode?: number;
}): TrendNullMarketReport {
  const { timeframe, config, realFdrSurvivorsCount } = params;
  const bars = Math.max(220, Math.min(700, params.bars));
  const modes: Array<'random_walk' | 'volatility_clustered_rw'> = ['random_walk', 'volatility_clustered_rw'];
  const seedsPerMode = Math.max(1, Math.min(5, params.seedsPerMode ?? 3));
  const nullCounts: number[] = [];
  let succeededSeeds = 0;
  let failedSeeds = 0;

  for (let mIdx = 0; mIdx < modes.length; mIdx++) {
    for (let sIdx = 0; sIdx < seedsPerMode; sIdx++) {
      try {
        const seed = config.seed + 5000 + mIdx * 97 + sIdx * 313;
        const nullCandles = generateNullMarketCandles({
          seed,
          mode: modes[mIdx],
          bars,
          timeframe,
        });
        const dEnd = Math.floor(nullCandles.length * 0.72);
        const seg = runTrendSegmentation({
          runId: `null_${mIdx}_${sIdx}`,
          datasetId: `null_${modes[mIdx]}`,
          symbol: `NULL_${modes[mIdx].toUpperCase()}`,
          timeframe,
          candles: nullCandles,
          config: { ...config.segmentation, consensusMinAgreement: Math.min(2, config.segmentation.enabledMethods.length) },
          dataTier: 'ohlcv_only',
          isSyntheticData: true,
          discoveryEndIdx: dEnd,
          validationEndIdx: nullCandles.length - 1,
        });
        if (seg.events.length < 4) {
          nullCounts.push(0);
          succeededSeeds++;
          continue;
        }
        const fm = buildForensicsFeatureMatrix({
          candles: nullCandles,
          timeframe,
          dataTier: 'ohlcv_only',
        });
        const snaps = buildTrendStageSnapshots({
          runId: `null_${mIdx}_${sIdx}`,
          events: seg.events,
          candles: nullCandles,
          featureRows: fm.rows,
          preTrendOffsets: [-1],
        });
        const { controlSnapshots } = buildMatchedControls({
          runId: `null_${mIdx}_${sIdx}`,
          events: seg.events,
          candles: nullCandles,
          featureRows: fm.rows,
          atrSeries: seg.atrSeries,
          discoveryEndIdx: dEnd,
          validationEndIdx: nullCandles.length - 1,
        });
        const st = computeTrendFeatureStatistics({
          catalog: fm.catalog,
          trendSnapshots: snaps,
          controlSnapshots,
          preTrendOffsets: [-1],
          fdrAlpha: config.fdrAlpha,
          bootstrapResamples: 60,
          seed: seed + 700,
        });
        nullCounts.push(st.fdrSurvivorsCount);
        succeededSeeds++;
      } catch {
        failedSeeds++;
      }
    }
  }

  const totalSeeds = modes.length * seedsPerMode;
  const avgNull = finiteMean(nullCounts) ?? 0;
  const stdNull = finiteStd(nullCounts, avgNull);
  const se = stdNull !== null && succeededSeeds > 1 ? stdNull / Math.sqrt(succeededSeeds) : 0;
  const ciLow = Number(Math.max(0, avgNull - 1.96 * se).toFixed(2));
  const ciHigh = Number((avgNull + 1.96 * se).toFixed(2));
  const fdrPct =
    realFdrSurvivorsCount > 0 ? Number(((avgNull / Math.max(1, realFdrSurvivorsCount + avgNull)) * 100).toFixed(1)) : 0;

  let status: NullMarketStatus;
  let reasonFa: string;
  if (succeededSeeds < 2) {
    status = 'INCONCLUSIVE';
    reasonFa = `تعداد اجراهای موفق Null-Market (${succeededSeeds}/${totalSeeds}) برای تصمیم‌گیری کافی نیست.`;
  } else if (realFdrSurvivorsCount === 0 && avgNull === 0) {
    status = 'INCONCLUSIVE';
    reasonFa = 'هم داده واقعی و هم بازار تصادفی هر دو ۰ یافته FDR داشتند؛ آزمون قدرت تفکیک ندارد و نامشخص (INCONCLUSIVE) گزارش می‌شود.';
  } else if (realFdrSurvivorsCount === 0 && avgNull > 0) {
    status = 'FAIL';
    reasonFa = `داده واقعی ۰ یافته FDR داشت ولی بازار تصادفی به‌طور میانگین ${avgNull.toFixed(1)} یافته تولید کرد.`;
  } else if (realFdrSurvivorsCount > 0 && realFdrSurvivorsCount > Math.max(ciHigh, avgNull * 1.5)) {
    status = 'PASS';
    reasonFa = `تعداد یافته‌های واقعی (${realFdrSurvivorsCount}) به‌طور معناداری بیشتر از کران بالای کشف کاذب تصادفی (CI بالا=${ciHigh}) است.`;
  } else {
    status = 'FAIL';
    reasonFa = `تعداد یافته‌های تصادفی (میانگین ${avgNull.toFixed(1)}، CI بالا=${ciHigh}) نزدیک یا بیشتر از یافته‌های واقعی (${realFdrSurvivorsCount}) است.`;
  }

  return {
    status,
    runsCount: totalSeeds,
    seedsCount: totalSeeds,
    succeededSeeds,
    failedSeeds,
    models: modes,
    nullCountsPerSeed: nullCounts,
    realFdrSurvivorsCount,
    nullAvgFdrSurvivorsCount: Number(avgNull.toFixed(2)),
    nullStdDev: stdNull !== null ? Number(stdNull.toFixed(2)) : null,
    nullCiLow: ciLow,
    nullCiHigh: ciHigh,
    nullFalseDiscoveryRatePct: fdrPct,
    passedSanityCheck: status === 'PASS',
    comparisonMethodFa: 'مقایسه تعداد بازماندگان BH-FDR واقعی با میانگین و بازه اطمینان ۹۵٪ شبیه‌سازی چندبذر (RW + Volatility-Clustered RW)',
    reasonFa,
    summaryFa:
      status === 'PASS'
        ? `آزمون Null-Market موفق (PASS): ${reasonFa}`
        : status === 'INCONCLUSIVE'
          ? `آزمون Null-Market نامشخص (INCONCLUSIVE): ${reasonFa}`
          : `آزمون Null-Market ناموفق (FAIL): ${reasonFa}`,
  };
}

/** Deterministic offline hypothesis generator producing the exact shared schema used by Gemini AI. */
export function generateOfflineHypotheses(params: {
  runId: string;
  featureStats: TrendFeatureStat[];
  genomes: TrendGenome[];
}): TrendHypothesis[] {
  const { runId, featureStats, genomes } = params;
  const hyps: TrendHypothesis[] = [];
  const now = Date.now();

  for (const dir of ['bullish', 'bearish'] as const) {
    const top = featureStats
      .filter((f) => f.direction === dir && f.stage === 'pre_trend' && f.unavailableReason === null && f.cohensD !== null)
      .sort((a, b) => Math.abs(b.cohensD ?? 0) - Math.abs(a.cohensD ?? 0))
      .slice(0, 2);

    for (const fs of top) {
      const above = (fs.cohensD ?? 0) >= 0;
      const cond: TrendRuleCondition[] = fs.trendMedian !== null
        ? [{ featureId: fs.featureId, op: above ? '>=' : '<=', threshold: fs.trendMedian }]
        : [];
      hyps.push({
        id: `hyp_off_${runId}_${dir[0]}_${fs.featureId}`,
        runId,
        source: 'offline_engine',
        titleFa: `پیش‌نشانه ${dir === 'bullish' ? 'صعودی' : 'نزولی'}: ${fs.labelFa}`,
        statementFa: `وقتی ${fs.labelFa} در آستانه آغاز روند ${above ? 'بالاتر' : 'پایین‌تر'} از کنترل هم‌تراز (${fs.controlMedian ?? '—'}) باشد، احتمال شکل‌گیری روند ${dir === 'bullish' ? 'صعودی' : 'نزولی'} مرتبط‌تر دیده می‌شود.`,
        direction: dir,
        stage: 'pre_trend',
        featureIds: [fs.featureId],
        suggestedConditions: cond,
        rationaleFa: `Cohen's d = ${fs.cohensD} | Cliff's Δ = ${fs.cliffsDelta} | q-value (BH-FDR) = ${fs.fdrQValue ?? '—'} | پایداری بلوک‌های زمانی = ${fs.blockStabilityPct}%`,
        expectedMechanismFa: 'همبستگی مشاهده‌شده پیش از شروع روند (Association) — نیازمند اعتبارسنجی برون‌نمونه و بدون ادعای علیّت قطعی.',
        status: fs.fdrSignificant && fs.blockStabilityPct >= 60 ? 'supported' : 'inconclusive',
        testResultSummary: {
          rawN: fs.rawN,
          effectiveN: fs.effectiveN,
          cohensD: fs.cohensD,
          fdrQValue: fs.fdrQValue,
          blockStabilityPct: fs.blockStabilityPct,
          inferenceLevel: 'association',
          noteFa: fs.fdrSignificant ? 'از فیلتر چندآزمونی BH-FDR عبور کرد (همبستگی پیش‌روند).' : 'هنوز از آستانه FDR عبور نکرده است.',
        },
        createdAt: now,
      });
    }
  }

  if (genomes.length > 0 && hyps.length < 6) {
    const g = genomes[0];
    hyps.push({
      id: `hyp_off_${runId}_gen_${g.id}`,
      runId,
      source: 'offline_engine',
      titleFa: `فرضیه ساختاری ژنوم: ${g.name}`,
      statementFa: `${g.name} به‌عنوان یک خانواده تکرارشونده از روندهای ${g.direction === 'bullish' ? 'صعودی' : 'نزولی'} با ${g.memberCount} نمونه شناسایی شده است.`,
      direction: g.direction,
      stage: 'pre_trend',
      featureIds: g.featureIds.slice(0, 5),
      suggestedConditions: [],
      rationaleFa: `میانگین حرکت ${g.discoveryStats.avgMovePct}% (${g.discoveryStats.avgMoveAtr} ATR) در Discovery.`,
      expectedMechanismFa: 'تست‌پذیر به‌صورت Zero-Shot روی سایر نمادها یا ذخیره به‌عنوان مدل الگو.',
      status: g.validityStatus === 'validated' ? 'supported' : 'not_tested',
      testResultSummary: null,
      createdAt: now,
    });
  }

  return hyps;
}

/**
 * Full deterministic Trend Forensics & Discovery pipeline.
 * Consumes SplitTimeline (NO hidden 72/28 split or concatenation across Purge Gap!).
 */
export function executeTrendForensicsPipeline(params: {
  runId?: string;
  name?: string;
  datasetId: string;
  symbol: string;
  exchange?: ExchangeId;
  marketType?: MarketType;
  timeframe: TimeframeId;
  dataTier: DataTier;
  isSyntheticData: boolean;
  candles: Candle[];
  timeline?: SplitTimeline;
  holdoutLockedBars?: number;
  auxSeries?: ForensicsAuxSeries[];
  rawConfig?: Partial<TrendForensicsConfig>;
  priorTrialsCount?: number;
  onProgress?: ForensicsProgressCallback;
}): ForensicsPipelineOutput {
  const startedAt = Date.now();
  const config = normalizeConfig(params.rawConfig);
  const runId = params.runId ?? `tfr_${Date.now()}_${stableFingerprint(params.datasetId + startedAt).slice(0, 6)}`;
  const report = (pct: number, step: string) => params.onProgress?.(pct, step);

  report(8, 'پالایش کندل‌های بسته‌شده و آماده‌سازی SplitTimeline...');
  const closedCandles = params.timeline
    ? params.timeline.bars.map((b) => b.candle)
    : params.candles
        .filter((c) => c.status !== 'forming' && Number.isFinite(c.close) && c.close > 0)
        .sort((a, b) => a.openTime - b.openTime);
  const formingExcluded = Math.max(0, params.candles.length - closedCandles.length);

  if (closedCandles.length < 40) {
    throw new Error('حداقل ۴۰ کندل بسته‌شده برای تحلیل روند لازم است.');
  }

  const discoveryEndIdx = params.timeline
    ? params.timeline.meta.discoveryRange[1]
    : Math.floor(closedCandles.length * 0.72);
  const validationEndIdx = params.timeline
    ? params.timeline.meta.validationRange[1]
    : closedCandles.length - 1;

  report(20, 'تشخیص چندروشی روندها (تفکیک روش علّی DC از روش‌های Label-Only)...');
  const seg = runTrendSegmentation({
    runId,
    datasetId: params.datasetId,
    symbol: params.symbol,
    timeframe: params.timeframe,
    candles: closedCandles,
    config: config.segmentation,
    dataTier: params.dataTier,
    isSyntheticData: params.isSyntheticData,
    discoveryEndIdx,
    validationEndIdx,
    timeline: params.timeline,
  });

  report(36, 'ساخت ماتریس جامع ویژگی‌های علّی (بدون نگاه به آینده)...');
  const featMatrix = buildForensicsFeatureMatrix({
    candles: closedCandles,
    timeframe: params.timeframe,
    dataTier: params.dataTier,
    datasetId: params.datasetId,
    symbol: params.symbol,
    exchange: params.exchange,
    marketType: params.marketType,
    auxSeries: params.auxSeries,
  });

  report(50, 'استخراج تصاویر ۶ مرحله‌ای و کنترل‌های هم‌تراز غیرهم‌پوشان...');
  const trendSnapshots = buildTrendStageSnapshots({
    runId,
    events: seg.events,
    candles: closedCandles,
    featureRows: featMatrix.rows,
    preTrendOffsets: config.preTrendOffsets,
  });
  const { controls, controlSnapshots, quality: controlsQuality } = buildMatchedControls({
    runId,
    events: seg.events,
    candles: closedCandles,
    featureRows: featMatrix.rows,
    atrSeries: seg.atrSeries,
    discoveryEndIdx,
    validationEndIdx,
    timeline: params.timeline,
    labelHorizonBars: Math.max(...config.segmentation.trendScanningHorizons),
    cooldownBars: Math.max(5, config.cooldownBars),
  });

  report(64, 'تحلیل آماری، Welch Student-t با N_eff، Block Bootstrap و BH-FDR...');
  const stats = computeTrendFeatureStatistics({
    catalog: featMatrix.catalog,
    trendSnapshots,
    controlSnapshots,
    preTrendOffsets: config.preTrendOffsets,
    fdrAlpha: config.fdrAlpha,
    bootstrapResamples: config.bootstrapResamples,
    seed: config.seed,
  });

  report(76, 'کشف ژنوم‌های روند و اسکن کامل تاریخچه Matrix Profile...');
  const genomeRes = discoverTrendGenomes({
    runId,
    candles: closedCandles,
    events: seg.events,
    trendSnapshots,
    featureStats: stats.featureStats,
    clusteringMethod: config.clusteringMethod,
    clusterCount: config.clusterCount,
    sequenceWindowBars: config.sequenceWindowBars,
    seed: config.seed,
  });

  for (const ev of seg.events) {
    ev.genomeId = genomeRes.assignedGenomeByEventId[ev.id] ?? null;
  }

  const mpRes = computeMatrixProfileMotifsWithCoverage({
    candles: closedCandles,
    motifLengths: config.motifLengths,
    chunkSize: 320,
    maxChunks: 24,
  });
  const shapelets: TrendShapelet[] = extractDiscriminativeShapelets({
    candles: closedCandles,
    events: seg.events,
    controlBarIndices: controls.map((c) => c.controlBarIdx),
    windowBars: config.sequenceWindowBars,
  });

  let nullMarketReport: TrendNullMarketReport | null = null;
  if (config.runNullMarketCheck) {
    report(88, 'اجرای آزمون چندبذر بازار تصادفی (Null-Market)...');
    nullMarketReport = runTrendNullMarketSanityCheck({
      timeframe: params.timeframe,
      bars: Math.min(480, closedCandles.length),
      config,
      realFdrSurvivorsCount: stats.fdrSurvivorsCount,
      seedsPerMode: 3,
    });
  }

  report(95, 'تولید فرضیه‌های قطعی آفلاین و ذخیره‌سازی الگوهای کشف‌شده...');
  const patterns: TrendPatternRecord[] = genomeRes.genomes.map((g) => ({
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
    featureStats: stats.featureStats,
    genomes: genomeRes.genomes,
  });

  const bullCount = seg.events.filter((e) => e.direction === 'bullish').length;
  const bearCount = seg.events.filter((e) => e.direction === 'bearish').length;
  const avgAgree =
    seg.events.length > 0
      ? Number((seg.events.reduce((a, e) => a + e.agreementCount, 0) / seg.events.length).toFixed(2))
      : 0;
  const totalTrialsLogged = (params.priorTrialsCount ?? 0) + stats.hypothesesTestedInFamily;

  const warningsFa: string[] = [];
  if (params.isSyntheticData) {
    warningsFa.push('هشدار: این داده مصنوعی/شبیه‌سازی‌شده (Synthetic) است و نتایج آن بازتاب بازار واقعی نیست.');
  }
  if (params.dataTier !== 'orderflow_native') {
    warningsFa.push('داده فاقد Orderflow بومی است؛ ویژگی‌های taker_buy به‌صورت null باقی ماندند و با CLV جایگزین نشدند.');
  }
  if (!featMatrix.hasCrossAsset) {
    warningsFa.push('نماد کمکی هم‌زمان انتخاب نشده است؛ ویژگی‌های Cross-Asset به‌صورت null گزارش شدند.');
  }
  warningsFa.push('داده واقعی Derivatives (Funding/OI) موجود نیست و با صفر یا تخمین پر نشده است.');
  if (seg.events.length < 10) {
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

  const summary: TrendForensicsSummary = {
    datasetId: params.datasetId,
    symbol: params.symbol,
    timeframe: params.timeframe,
    dataTier: params.dataTier,
    isSyntheticData: params.isSyntheticData,
    splitSegment: config.splitSegment,
    totalBarsAnalyzed: params.candles.length,
    closedBarsUsed: closedCandles.length,
    formingBarsExcluded: formingExcluded,
    bullishEventsCount: bullCount,
    bearishEventsCount: bearCount,
    totalConsensusEvents: seg.events.length,
    censoredEventsCount: seg.events.filter((e) => e.censored).length,
    causalEventsCount: seg.events.filter((e) => e.hasCausalDetection).length,
    avgAgreementCount: avgAgree,
    discoveryEventsCount: seg.events.filter((e) => e.splitSegment === 'discovery').length,
    validationEventsCount: seg.events.filter((e) => e.splitSegment === 'validation').length,
    holdoutLockedBars: params.holdoutLockedBars ?? 0,
    purgedBarsCount: params.timeline?.purgedIndices.length ?? 0,
    embargoBarsCount: params.timeline?.embargoIndices.length ?? 0,
    splitTimeline: params.timeline?.meta,
    matchedControlsQuality: controlsQuality,
    featuresEvaluatedCount: featMatrix.catalog.length,
    fdrFamily: stats.fdrFamily,
    hypothesesTestedInFamily: stats.hypothesesTestedInFamily,
    preFdrSignificantCount: stats.preFdrSignificantCount,
    fdrSurvivorsCount: stats.fdrSurvivorsCount,
    totalTrialsLogged,
    multipleTestingWarning: totalTrialsLogged > 120,
    genomesCount: genomeRes.genomes.length,
    motifsCount: mpRes.coverage.motifsCount,
    discordsCount: mpRes.coverage.discordsCount,
    shapeletsCount: shapelets.length,
    matrixProfileCoverage: mpRes.coverage,
    nullMarketStatus: nullMarketReport ? nullMarketReport.status ?? null : null,
    nullMarketPassed: nullMarketReport ? (nullMarketReport.status === 'PASS' ? true : nullMarketReport.status === 'INCONCLUSIVE' ? null : false) : null,
    durationMs: Date.now() - startedAt,
    warningsFa,
  };

  const completedAt = Date.now();
  const run: TrendForensicsRun = {
    id: runId,
    name: params.name ?? `تحلیل روند ${params.symbol} (${params.timeframe})`,
    datasetId: params.datasetId,
    symbol: params.symbol,
    timeframe: params.timeframe,
    status: 'completed',
    progressPct: 100,
    currentStepFa: 'تکمیل شد',
    config,
    summary,
    anatomies: stats.anatomies,
    featureStats: stats.featureStats,
    motifsAndDiscords: mpRes.items,
    shapelets,
    nullMarketReport,
    errorMessage: null,
    startedAt,
    updatedAt: completedAt,
    completedAt,
  };

  report(100, 'تحلیل با موفقیت تکمیل شد.');
  return {
    run,
    events: seg.events,
    snapshots: [...trendSnapshots, ...controlSnapshots],
    genomes: genomeRes.genomes,
    patterns,
    hypotheses,
    featureRows: featMatrix.rows,
    atrSeries: seg.atrSeries,
    controlIndices: controls.map((c) => c.controlBarIdx),
  };
}

/** Build independent Chart Forecast Overlay Data distinguishing event, detection, prediction, target/stop, outcome, and scope. */
export function buildTrendForecastOverlayData(params: {
  runId?: string | null;
  labelFa: string;
  symbol: string;
  timeframe: TimeframeId;
  isSyntheticData: boolean;
  predictions: TrendPrediction[];
  outcomesByPredictionId: Map<string, TrendPredictionOutcome>;
  events?: TrendEvent[];
  genomes?: TrendGenome[];
  focusedMarkerId?: string | null;
  focusedGenomeId?: string | null;
}): TrendForecastOverlayData {
  const markers: TrendForecastChartMarker[] = [];
  const modelsMap = new Map<string, string>();

  for (const p of params.predictions) {
    modelsMap.set(p.modelId, p.modelName);
    const out = params.outcomesByPredictionId.get(p.id);
    const status = out ? out.resolvedStatus : p.status;
    markers.push({
      id: `mk_pred_${p.id}`,
      predictionId: p.id,
      genomeId: p.matchedGenomeId,
      kind: 'prediction',
      direction: p.direction,
      status,
      evaluationScope: p.evaluationScope,
      firstKnownAtMs: p.triggerTimeMs,
      retrospectiveStartTimeMs: out?.retrospectiveStartTime ?? null,
      endTimeMs: out?.resolvedTimeMs ?? p.expiresAtMs,
      price: p.triggerPrice,
      targetPrice: p.targetAtrPrice,
      stopPrice: p.invalidationPrice,
      modelId: p.modelId,
      modelName: p.modelName,
      modelVersion: p.modelVersion,
      rawScore: p.rawScore,
      calibratedProbability: p.calibratedProbability,
      titleFa: `${p.direction === 'bullish' ? 'پیش‌بینی صعودی' : 'پیش‌بینی نزولی'} · ${p.modelName} v${p.modelVersion}`,
      detailFa: out ? out.resolutionReasonFa : p.triggerReasonFa,
      leadTimeBars: out?.leadTimeFromFirstKnownBars ?? null,
      mfeAtr: out?.mfeAtr ?? null,
      maeAtr: out?.maeAtr ?? null,
    });
  }

  for (const ev of params.events ?? []) {
    const markerTime = ev.firstKnownAt ?? ev.retrospectiveStartTime;
    markers.push({
      id: `mk_ev_${ev.id}`,
      eventId: ev.id,
      genomeId: ev.genomeId ?? null,
      kind: ev.firstKnownAt !== null ? 'detection' : 'trend_event',
      direction: ev.direction,
      status: 'real_trend',
      firstKnownAtMs: markerTime,
      retrospectiveStartTimeMs: ev.retrospectiveStartTime,
      labelKnownAtMs: ev.labelKnownAt ?? null,
      endTimeMs: ev.retrospectiveEndTime,
      price: ev.firstKnownPrice ?? ev.startPrice,
      rawScore: ev.consensusConfidence,
      calibratedProbability: null,
      titleFa: `${ev.firstKnownAt !== null ? 'تشخیص علّی روند' : 'رویداد تاریخی (Label-Only)'} ${ev.direction === 'bullish' ? 'صعودی' : 'نزولی'} (${ev.movePct}%)`,
      detailFa:
        ev.firstKnownAt !== null
          ? `اجماع ${ev.agreementCount}/${ev.totalMethodsEvaluated} روش · تاخیر تایید علّی: ${ev.confirmationLagBars} کندل`
          : `اجماع ${ev.agreementCount}/${ev.totalMethodsEvaluated} روش · بدون تشخیص زنده علّی (Label-Only)`,
      leadTimeBars: ev.confirmationLagBars !== null ? -ev.confirmationLagBars : null,
      mfeAtr: ev.mfeAtr,
      maeAtr: ev.maeAtr,
    });
  }

  const genomeNameById = new Map<string, string>();
  for (const g of params.genomes ?? []) genomeNameById.set(g.id, g.name);
  const genomeSpans = (params.events ?? [])
    .filter((ev) => ev.genomeId && genomeNameById.has(ev.genomeId))
    .map((ev) => ({
      eventId: ev.id,
      genomeId: ev.genomeId!,
      genomeName: genomeNameById.get(ev.genomeId!)!,
      direction: ev.direction,
      startTimeMs: ev.retrospectiveStartTime,
      endTimeMs: ev.retrospectiveEndTime,
    }));

  return {
    runId: params.runId ?? null,
    labelFa: params.labelFa,
    symbol: params.symbol,
    timeframe: params.timeframe,
    isSyntheticData: params.isSyntheticData,
    focusedMarkerId: params.focusedMarkerId ?? null,
    focusedGenomeId: params.focusedGenomeId ?? null,
    markers: markers.sort((a, b) => a.firstKnownAtMs - b.firstKnownAtMs),
    genomeSpans,
    availableModels: Array.from(modelsMap.entries()).map(([id, name]) => ({ id, name })),
  };
}
