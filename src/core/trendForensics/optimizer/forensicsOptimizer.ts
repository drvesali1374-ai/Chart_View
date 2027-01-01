import type { Candle, TimeframeId } from '../../../types/market';
import type { DataTier } from '../../../types/trendForensics';
import type {
  TrendForensicsConfig,
  TrendForensicsOptimizerCandidate,
  TrendForensicsOptimizerResult,
} from '../../../types/trendForensics';
import { createMulberry32 } from '../../research/nullMarket';
import { clamp } from '../defaults';
import { buildForensicsFeatureMatrix } from '../features/forensicsFeatures';
import { runTrendSegmentation } from '../segmentation/trendSegmentation';
import { buildTrendStageSnapshots } from '../snapshots/anatomy';
import { buildMatchedControls } from '../controls/matchedControls';
import { computeTrendFeatureStatistics } from '../statistics/discoveryStats';
import { discoverTrendGenomes } from '../clustering/genomeEngine';
import { buildModelArtifactFromGenome, generateModelPredictions } from '../models/patternModels';
import { computePredictionMetrics, resolveSinglePrediction } from '../resolver/outcomeResolver';

/**
 * Dedicated Multi-Objective Pareto Optimizer for Trend Forensics.
 * STRICT RULE: NEVER touches Frozen Holdout — caller MUST pass only Discovery + Validation candles!
 */
export function runTrendForensicsOptimizer(params: {
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  dataTier: DataTier;
  /** Strictly Discovery + Validation candles ONLY (Holdout physically excluded). */
  candlesNoHoldout: Candle[];
  baseConfig: TrendForensicsConfig;
  budget?: number;
  seed?: number;
}): TrendForensicsOptimizerResult {
  const started = Date.now();
  const { datasetId, symbol, timeframe, dataTier, candlesNoHoldout, baseConfig } = params;
  const closed = candlesNoHoldout.filter((c) => c.status !== 'forming');
  const n = closed.length;
  const discoveryEndIdx = Math.floor(n * 0.72);
  const validationEndIdx = n - 1;
  const rng = createMulberry32(params.seed ?? baseConfig.seed + 911);
  const budget = Math.max(6, Math.min(18, Math.round(params.budget ?? 10)));

  const featMatrix = buildForensicsFeatureMatrix({
    candles: closed,
    timeframe,
    dataTier,
    symbol,
    datasetId,
  });

  const dcGrid = [1.8, 2.2, 2.8, 3.3];
  const agreeGrid = [2, 3];
  const thrGrid = [0.54, 0.62, 0.70, 0.78];
  const horizonGrid = [12, 18, 24, 32];
  const clusterGrid = [2, 3, 4];

  const evaluated: TrendForensicsOptimizerCandidate[] = [];
  const seenKeys = new Set<string>();

  for (let i = 0; i < budget * 2 && evaluated.length < budget; i++) {
    const patch = {
      directionalChangeAtrMult: dcGrid[Math.floor(rng() * dcGrid.length)],
      consensusMinAgreement: agreeGrid[Math.floor(rng() * agreeGrid.length)],
      matchingThreshold: thrGrid[Math.floor(rng() * thrGrid.length)],
      forecastHorizonBars: horizonGrid[Math.floor(rng() * horizonGrid.length)],
      clusterCount: clusterGrid[Math.floor(rng() * clusterGrid.length)],
      sequenceWindowBars: baseConfig.sequenceWindowBars,
    };
    const key = JSON.stringify(patch);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const seg = runTrendSegmentation({
      runId: `opt_${i}`,
      datasetId,
      symbol,
      timeframe,
      candles: closed,
      config: {
        ...baseConfig.segmentation,
        directionalChangeAtrMult: patch.directionalChangeAtrMult,
        consensusMinAgreement: Math.min(patch.consensusMinAgreement, baseConfig.segmentation.enabledMethods.length),
      },
      dataTier,
      isSyntheticData: false,
      discoveryEndIdx,
      validationEndIdx,
    });

    if (seg.events.length < 4) continue;

    const snaps = buildTrendStageSnapshots({
      runId: `opt_${i}`,
      events: seg.events,
      candles: closed,
      featureRows: featMatrix.rows,
      preTrendOffsets: [-1],
    });
    const { controls, controlSnapshots } = buildMatchedControls({
      runId: `opt_${i}`,
      events: seg.events,
      candles: closed,
      featureRows: featMatrix.rows,
      atrSeries: seg.atrSeries,
      discoveryEndIdx,
      validationEndIdx,
    });
    const stats = computeTrendFeatureStatistics({
      catalog: featMatrix.catalog,
      trendSnapshots: snaps,
      controlSnapshots,
      preTrendOffsets: [-1],
      fdrAlpha: baseConfig.fdrAlpha,
      bootstrapResamples: 40,
      seed: baseConfig.seed + i,
    });
    const genRes = discoverTrendGenomes({
      runId: `opt_${i}`,
      candles: closed,
      events: seg.events,
      trendSnapshots: snaps,
      featureStats: stats.featureStats,
      clusteringMethod: baseConfig.clusteringMethod,
      clusterCount: patch.clusterCount,
      sequenceWindowBars: patch.sequenceWindowBars,
      seed: baseConfig.seed + i,
    });
    if (genRes.genomes.length === 0) continue;

    const topGenome = [...genRes.genomes].sort((a, b) => b.memberCount - a.memberCount)[0];
    const artifact = buildModelArtifactFromGenome({
      genome: topGenome,
      algorithm: 'prototype_matching',
      candles: closed,
      featureRows: featMatrix.rows,
      events: seg.events,
      controlIndices: controls.map((c) => c.controlBarIdx),
      sequenceWindowBars: patch.sequenceWindowBars,
    });

    const preds = generateModelPredictions({
      modelId: `opt_m_${i}`,
      modelName: topGenome.name,
      modelVersion: 1,
      deploymentId: null,
      direction: topGenome.direction,
      artifact,
      calibration: {
        isCalibrated: false,
        method: 'none',
        validationEce: null,
        validationBrier: null,
        sampleCount: 0,
        noteFa: '',
      },
      policy: {
        threshold: patch.matchingThreshold,
        cooldownBars: baseConfig.cooldownBars,
        deduplicationBars: baseConfig.cooldownBars,
        invalidationAtrMult: baseConfig.failureAtrStop,
        horizonBars: patch.forecastHorizonBars,
        successAtrTarget: baseConfig.successAtrTarget,
        failureAtrStop: baseConfig.failureAtrStop,
        requireDataTier: 'any',
      },
      datasetId,
      symbol,
      timeframe,
      transferMode: 'zero_shot',
      candles: closed,
      featureRows: featMatrix.rows,
      atrSeries: seg.atrSeries,
      isSyntheticData: false,
    });

    const outcomes = new Map();
    for (const p of preds) {
      const o = resolveSinglePrediction({ prediction: p, candles: closed, realEvents: seg.events });
      if (o) outcomes.set(p.id, o);
    }

    const discPreds = preds.filter((p) => p.triggerBarIdx <= discoveryEndIdx);
    const valPreds = preds.filter((p) => p.triggerBarIdx > discoveryEndIdx);
    const discEvents = seg.events.filter((e) => e.splitSegment === 'discovery');
    const valEvents = seg.events.filter((e) => e.splitSegment === 'validation');

    const discMet = computePredictionMetrics({
      modelId: `opt_m_${i}`,
      modelVersion: 1,
      datasetId,
      symbol,
      timeframe,
      splitSegment: 'discovery',
      transferMode: 'in_sample',
      predictions: discPreds,
      outcomesByPredictionId: outcomes,
      realEvents: discEvents,
      totalBarsInWindow: Math.max(1, discoveryEndIdx),
    });
    const valMet = computePredictionMetrics({
      modelId: `opt_m_${i}`,
      modelVersion: 1,
      datasetId,
      symbol,
      timeframe,
      splitSegment: 'validation',
      transferMode: 'in_sample',
      predictions: valPreds,
      outcomesByPredictionId: outcomes,
      realEvents: valEvents,
      totalBarsInWindow: Math.max(1, n - discoveryEndIdx),
    });

    const f1 = valMet.predictionMetrics.f1 ?? discMet.predictionMetrics.f1 ?? 0;
    const recall = valMet.predictionMetrics.recall ?? discMet.predictionMetrics.recall ?? 0;
    const falseAlarm = valMet.predictionMetrics.falseAlarmsPer1000Bars ?? 25;
    const stability = valMet.predictionMetrics.blockStabilityPct ?? discMet.predictionMetrics.blockStabilityPct ?? 0;
    const discF1 = discMet.predictionMetrics.f1 ?? 0;
    const valF1 = valMet.predictionMetrics.f1 ?? 0;
    const overfitGap = Number((discF1 - valF1).toFixed(3));
    const samplePenalty = valPreds.length < 3 ? 0.25 : 0;

    const valScore = Number(
      clamp(f1 * 0.5 + (stability / 100) * 0.3 + clamp(1 - falseAlarm / 30, 0, 1) * 0.2 - samplePenalty - Math.max(0, overfitGap) * 0.25, 0, 1).toFixed(4)
    );

    evaluated.push({
      id: `tf_opt_cand_${i + 1}`,
      labelFa: `کاندید #${evaluated.length + 1}`,
      profile: 'balanced_robust',
      configPatch: patch,
      discoveryScore: Number(discF1.toFixed(4)),
      validationScore: valScore,
      f1Score: Number(f1.toFixed(4)),
      recallScore: Number(recall.toFixed(4)),
      falseAlarmsPer1000Bars: Number(falseAlarm.toFixed(2)),
      blockStabilityPct: stability,
      sampleCount: preds.length,
      paretoRank: 1,
      overfitGap,
    });
  }

  // Compute Pareto dominance ranks
  for (let i = 0; i < evaluated.length; i++) {
    let dominated = 0;
    for (let j = 0; j < evaluated.length; j++) {
      if (i === j) continue;
      const a = evaluated[i];
      const b = evaluated[j];
      const bBetterOrEq =
        b.validationScore >= a.validationScore &&
        b.recallScore >= a.recallScore &&
        b.falseAlarmsPer1000Bars <= a.falseAlarmsPer1000Bars;
      const bStrict =
        b.validationScore > a.validationScore ||
        b.recallScore > a.recallScore ||
        b.falseAlarmsPer1000Bars < a.falseAlarmsPer1000Bars;
      if (bBetterOrEq && bStrict) dominated++;
    }
    evaluated[i].paretoRank = dominated + 1;
  }

  const pickBest = (
    list: TrendForensicsOptimizerCandidate[],
    scoreFn: (c: TrendForensicsOptimizerCandidate) => number
  ): TrendForensicsOptimizerCandidate | null => {
    if (list.length === 0) return null;
    return [...list].sort((a, b) => scoreFn(b) - scoreFn(a))[0];
  };

  const balanced = pickBest(evaluated, (c) => c.validationScore - Math.max(0, c.overfitGap) * 0.3);
  const highRecall = pickBest(evaluated, (c) => c.recallScore * 0.7 + c.f1Score * 0.3);
  const lowFalse = pickBest(evaluated, (c) => -c.falseAlarmsPer1000Bars + c.validationScore * 20);

  const selected: TrendForensicsOptimizerCandidate[] = [];
  if (balanced) selected.push({ ...balanced, profile: 'balanced_robust', labelFa: 'متعادل و مقاوم' });
  if (highRecall) selected.push({ ...highRecall, profile: 'high_recall', labelFa: 'قدرت تشخیص بیشتر' });
  if (lowFalse) selected.push({ ...lowFalse, profile: 'low_false_alarm', labelFa: 'محافظه‌کارانه با هشدار کاذب کمتر' });

  const warningsFa: string[] = [
    'این بهینه‌ساز هرگز به بخش Holdout قفل‌شده دسترسی ندارد.',
  ];
  if (n < 400) {
    warningsFa.push('تعداد کندل‌ها کم است؛ نتایج بهینه‌سازی باید با احتیاط زیاد تفسیر شوند.');
  }
  if (evaluated.length === 0) {
    warningsFa.push('هیچ ترکیب پارامتری حداقل تعداد رویداد لازم را تولید نکرد.');
  }

  return {
    id: `tf_opt_${Date.now()}`,
    datasetId,
    symbol,
    timeframe,
    evaluationsCount: evaluated.length,
    holdoutTouched: false,
    candidates: selected,
    allEvaluated: evaluated.sort((a, b) => b.validationScore - a.validationScore),
    warningsFa,
    durationMs: Date.now() - started,
    createdAt: Date.now(),
  };
}
