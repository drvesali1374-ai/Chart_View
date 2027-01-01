import type { Candle, TimeframeId } from '../../../types/market';
import type { DataTier } from '../../../types/trendForensics';
import type {
  TrendCompatibilityReport,
  TrendDecisionTreeNode,
  TrendDirection,
  TrendEvent,
  TrendGenome,
  TrendModelAlgorithmId,
  TrendModelArtifact,
  TrendModelCalibration,
  TrendModelMatchingPolicy,
  TrendModelVersion,
  TrendPrediction,
  TrendRuleCondition,
  TrendTransferMode,
} from '../../../types/trendForensics';
import {
  TREND_FORENSICS_SCHEMA_VERSION,
  clamp,
  stableFingerprint,
} from '../defaults';
import {
  applyScaler,
  distanceToSimilarity,
  dtwDistanceSakoeChiba,
  extractCausalCloseSequence,
  fitDiscoveryScaler,
  missingAwareDistance,
} from '../clustering/genomeEngine';

const ORDERFLOW_NATIVE_IDS = new Set(['takerImbalance1', 'takerImbalance3', 'orderflowAbsorption']);

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-clamp(x, -20, 20)));
}

/** Train a lightweight L2-regularized Logistic Regression purely in TypeScript. */
function trainRegularizedLogisticRegression(
  xs: Array<Record<string, number | null>>,
  ys: number[],
  featureIds: string[],
  lambda = 0.25,
  epochs = 120
): { weights: Record<string, number>; bias: number } {
  const weights: Record<string, number> = {};
  for (const fid of featureIds) weights[fid] = 0;
  let bias = 0;
  const n = Math.max(1, xs.length);
  const lr = 0.12;

  for (let ep = 0; ep < epochs; ep++) {
    let gBias = 0;
    const gW: Record<string, number> = {};
    for (const fid of featureIds) gW[fid] = 0;

    for (let i = 0; i < xs.length; i++) {
      let z = bias;
      const row = xs[i];
      for (const fid of featureIds) {
        const v = row[fid];
        if (v !== null && v !== undefined && Number.isFinite(v)) z += weights[fid] * v;
      }
      const err = sigmoid(z) - ys[i];
      gBias += err;
      for (const fid of featureIds) {
        const v = row[fid];
        if (v !== null && v !== undefined && Number.isFinite(v)) gW[fid] += err * v;
      }
    }

    bias -= lr * (gBias / n);
    for (const fid of featureIds) {
      weights[fid] -= lr * (gW[fid] / n + lambda * weights[fid]);
    }
  }
  return { weights, bias: Number(bias.toFixed(5)) };
}

/** Train a shallow (maxDepth=2) interpretable decision tree using Gini gain. */
function trainShallowDecisionTree(
  xs: Array<Record<string, number | null>>,
  ys: number[],
  featureIds: string[],
  depth = 0,
  maxDepth = 2
): TrendDecisionTreeNode {
  const pos = ys.reduce((a, b) => a + b, 0);
  const baseScore = ys.length > 0 ? pos / ys.length : 0.5;
  if (depth >= maxDepth || ys.length < 8 || pos === 0 || pos === ys.length) {
    return { kind: 'leaf', score: Number(baseScore.toFixed(4)), count: ys.length };
  }

  const gini = (arr: number[]): number => {
    if (arr.length === 0) return 0;
    const p = arr.reduce((a, b) => a + b, 0) / arr.length;
    return 1 - (p * p + (1 - p) * (1 - p));
  };
  const parentGini = gini(ys);
  let bestGain = 0;
  let bestFeat: string | null = null;
  let bestThr = 0;

  for (const fid of featureIds) {
    const vals = xs
      .map((r) => r[fid])
      .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v))
      .sort((a, b) => a - b);
    if (vals.length < 6) continue;
    const candidates = [
      vals[Math.floor(vals.length * 0.25)],
      vals[Math.floor(vals.length * 0.5)],
      vals[Math.floor(vals.length * 0.75)],
    ];
    for (const thr of candidates) {
      const leftY: number[] = [];
      const rightY: number[] = [];
      for (let i = 0; i < xs.length; i++) {
        const v = xs[i][fid];
        if (v === null || v === undefined || !Number.isFinite(v)) continue;
        if (v <= thr) leftY.push(ys[i]);
        else rightY.push(ys[i]);
      }
      if (leftY.length < 3 || rightY.length < 3) continue;
      const tot = leftY.length + rightY.length;
      const gain = parentGini - ((leftY.length / tot) * gini(leftY) + (rightY.length / tot) * gini(rightY));
      if (gain > bestGain) {
        bestGain = gain;
        bestFeat = fid;
        bestThr = thr;
      }
    }
  }

  if (!bestFeat || bestGain < 0.015) {
    return { kind: 'leaf', score: Number(baseScore.toFixed(4)), count: ys.length };
  }

  const leftX: Array<Record<string, number | null>> = [];
  const leftY: number[] = [];
  const rightX: Array<Record<string, number | null>> = [];
  const rightY: number[] = [];
  for (let i = 0; i < xs.length; i++) {
    const v = xs[i][bestFeat];
    if (v === null || v === undefined || !Number.isFinite(v)) continue;
    if (v <= bestThr) {
      leftX.push(xs[i]);
      leftY.push(ys[i]);
    } else {
      rightX.push(xs[i]);
      rightY.push(ys[i]);
    }
  }

  return {
    kind: 'split',
    featureId: bestFeat,
    threshold: Number(bestThr.toFixed(4)),
    left: trainShallowDecisionTree(leftX, leftY, featureIds, depth + 1, maxDepth),
    right: trainShallowDecisionTree(rightX, rightY, featureIds, depth + 1, maxDepth),
  };
}

function evalDecisionTree(node: TrendDecisionTreeNode | undefined, row: Record<string, number | null>): number {
  if (!node) return 0.5;
  if (node.kind === 'leaf') return clamp(node.score ?? 0.5, 0, 1);
  const v = node.featureId ? row[node.featureId] : null;
  if (v === null || v === undefined || !Number.isFinite(v)) {
    const l = evalDecisionTree(node.left, row);
    const r = evalDecisionTree(node.right, row);
    return (l + r) / 2;
  }
  return v <= (node.threshold ?? 0) ? evalDecisionTree(node.left, row) : evalDecisionTree(node.right, row);
}

/** Score a single causal bar row with a declarative TrendModelArtifact (NO eval / NO code exec). */
export function scoreModelAtBar(params: {
  artifact: TrendModelArtifact;
  rawFeatures: Record<string, number | null>;
  candles: Candle[];
  barIdx: number;
}): number {
  const { artifact, rawFeatures, candles, barIdx } = params;
  const scaled = applyScaler(rawFeatures, artifact.scaler);

  switch (artifact.algorithm) {
    case 'prototype_matching': {
      if (!artifact.prototypeVector) return 0;
      const d = missingAwareDistance(scaled, artifact.prototypeVector, artifact.featureIds);
      return distanceToSimilarity(d);
    }
    case 'sequence_dtw': {
      const tmpl = artifact.sequenceTemplate;
      if (!tmpl || tmpl.length < 4) return 0;
      const seq = extractCausalCloseSequence(candles, barIdx, artifact.sequenceLength ?? tmpl.length);
      const d = dtwDistanceSakoeChiba(seq, tmpl, artifact.dtwSakoeChibaBand ?? 0.2);
      return distanceToSimilarity(d * 0.9);
    }
    case 'rule_based': {
      const rules = artifact.rules ?? [];
      if (rules.length === 0) return 0;
      let totalW = 0;
      let passedW = 0;
      for (const r of rules) {
        const w = Math.max(0.1, r.weight ?? 1);
        const v = rawFeatures[r.featureId];
        if (v === null || v === undefined || !Number.isFinite(v)) continue;
        totalW += w;
        const ok =
          r.op === '>'
            ? v > r.threshold
            : r.op === '>='
              ? v >= r.threshold
              : r.op === '<'
                ? v < r.threshold
                : v <= r.threshold;
        if (ok) passedW += w;
      }
      return totalW > 0 ? clamp(passedW / totalW, 0, 1) : 0;
    }
    case 'logistic_regression': {
      const weights = artifact.weights ?? {};
      let z = artifact.bias ?? 0;
      for (const fid of artifact.featureIds) {
        const v = scaled[fid];
        if (v !== null && v !== undefined && Number.isFinite(v)) z += (weights[fid] ?? 0) * v;
      }
      return clamp(sigmoid(z), 0, 1);
    }
    case 'shallow_decision_tree':
      return evalDecisionTree(artifact.tree, scaled);
    default:
      return 0;
  }
}

/** Out-of-sample binned calibration checker — refuses to claim probability when sample is too small. */
export function fitModelCalibration(
  valScores: number[],
  valLabels: number[]
): TrendModelCalibration {
  const n = Math.min(valScores.length, valLabels.length);
  if (n < 20) {
    return {
      isCalibrated: false,
      method: 'none',
      validationEce: null,
      validationBrier: null,
      sampleCount: n,
      noteFa: 'نمونه اعتبارسنجی برای کالیبراسیون احتمال کافی نیست (حداقل ۲۰ نمونه). فقط امتیاز خام شباهت نمایش داده می‌شود.',
    };
  }
  const bins: Array<{ scoreMin: number; scoreMax: number; empProb: number; count: number }> = [];
  const edges = [0, 0.35, 0.5, 0.65, 0.8, 1.01];
  let ece = 0;
  let brier = 0;
  for (let b = 0; b < edges.length - 1; b++) {
    const lo = edges[b];
    const hi = edges[b + 1];
    let cnt = 0;
    let sumP = 0;
    let sumY = 0;
    for (let i = 0; i < n; i++) {
      if (valScores[i] >= lo && valScores[i] < hi) {
        cnt++;
        sumP += valScores[i];
        sumY += valLabels[i];
      }
    }
    if (cnt > 0) {
      const avgP = sumP / cnt;
      const emp = sumY / cnt;
      ece += (cnt / n) * Math.abs(avgP - emp);
      bins.push({
        scoreMin: Number(lo.toFixed(2)),
        scoreMax: Number(Math.min(1, hi).toFixed(2)),
        empProb: Number(emp.toFixed(4)),
        count: cnt,
      });
    }
  }
  for (let i = 0; i < n; i++) {
    const e = valScores[i] - valLabels[i];
    brier += e * e;
  }
  brier /= n;
  const calibrated = bins.length >= 2 && ece <= 0.25;
  return {
    isCalibrated: calibrated,
    method: calibrated ? 'isotonic_binned' : 'none',
    bins: calibrated ? bins : undefined,
    validationEce: Number(ece.toFixed(4)),
    validationBrier: Number(brier.toFixed(4)),
    sampleCount: n,
    noteFa: calibrated
      ? `کالیبراسیون اعتبارسنجی‌شده (ECE=${ece.toFixed(3)}, Brier=${brier.toFixed(3)})`
      : `خطای کالیبراسیون بالا است (ECE=${ece.toFixed(3)})؛ فقط امتیاز خام نمایش داده می‌شود.`,
  };
}

export function applyCalibration(rawScore: number, cal: TrendModelCalibration): number | null {
  if (!cal.isCalibrated || !cal.bins || cal.bins.length === 0) return null;
  for (const b of cal.bins) {
    if (rawScore >= b.scoreMin && rawScore <= b.scoreMax) {
      return Number(clamp(b.empProb, 0.01, 0.99).toFixed(4));
    }
  }
  return null;
}

/** Check whether a saved model can be transferred to a target dataset without fake imputation. */
export function checkModelCompatibility(params: {
  modelVersion: TrendModelVersion;
  targetDatasetId: string;
  targetSymbol: string;
  targetTimeframe: TimeframeId;
  targetDataTier: DataTier;
  availableFeatures: string[];
}): TrendCompatibilityReport {
  const { modelVersion, targetDatasetId, targetSymbol, targetTimeframe, targetDataTier, availableFeatures } = params;
  const req = modelVersion.artifact.featureIds;
  const availSet = new Set(availableFeatures);
  const missing = req.filter((f) => !availSet.has(f));
  const needsOrderflow =
    modelVersion.policy.requireDataTier === 'orderflow_native' ||
    req.some((f) => ORDERFLOW_NATIVE_IDS.has(f));
  const orderflowMismatch = needsOrderflow && targetDataTier !== 'orderflow_native';
  const timeframeMismatch = modelVersion.sourceTimeframe !== targetTimeframe;

  const warnings: string[] = [];
  if (orderflowMismatch) {
    warnings.push('مدل از ویژگی‌های Orderflow واقعی استفاده می‌کند اما دیتاست مقصد فاقد آن است (عدم جایگزینی جعلی).');
  }
  if (missing.length > 0) {
    warnings.push(`ویژگی‌های مفقود در مقصد: ${missing.slice(0, 6).join(', ')}`);
  }
  if (timeframeMismatch) {
    warnings.push(`تفاوت تایم‌فریم: مدل روی ${modelVersion.sourceTimeframe} ساخته شده ولی روی ${targetTimeframe} اجرا می‌شود.`);
  }

  const missingFrac = req.length > 0 ? missing.length / req.length : 0;
  const compatible = !orderflowMismatch && missingFrac <= 0.35;
  return {
    compatible,
    transferMode: 'zero_shot',
    targetDatasetId,
    targetSymbol,
    targetTimeframe,
    targetDataTier,
    requiredFeatures: req,
    availableFeatures: req.filter((f) => availSet.has(f)),
    missingFeatures: missing,
    orderflowMismatch,
    timeframeMismatch,
    warnings,
    canRunZeroShot: compatible,
    canRunTargetCalibrated: !orderflowMismatch && missingFrac <= 0.5,
  };
}

/** Build a ready-to-save TrendModelArtifact from a discovered TrendGenome. */
export function buildModelArtifactFromGenome(params: {
  genome: TrendGenome;
  algorithm: TrendModelAlgorithmId;
  candles: Candle[];
  featureRows: Array<Record<string, number | null>>;
  events: TrendEvent[];
  controlIndices: number[];
  sequenceWindowBars: number;
}): TrendModelArtifact {
  const { genome, algorithm, candles, featureRows, events, controlIndices, sequenceWindowBars } = params;
  const featureIds = genome.featureIds;
  const dirDiscEvents = events.filter(
    (e) => e.direction === genome.direction && e.splitSegment === 'discovery' && e.retrospectiveStartIdx > 1
  );
  const posRaw = dirDiscEvents.map((e) => featureRows[e.retrospectiveStartIdx - 1] ?? {});
  const negRaw = controlIndices.slice(0, Math.max(12, posRaw.length * 2)).map((idx) => featureRows[idx] ?? {});
  const allDiscRaw = [...posRaw, ...negRaw];
  const scaler = fitDiscoveryScaler(featureIds, allDiscRaw, 'robust_iqr');

  if (algorithm === 'rule_based') {
    const rules: TrendRuleCondition[] = [];
    for (const fid of featureIds.slice(0, 5)) {
      const range = genome.featureRanges[fid];
      if (!range) continue;
      rules.push({
        featureId: fid,
        op: (genome.representativeVector[fid] ?? 0) >= 0 ? '>=' : '<=',
        threshold: range.median,
        weight: 1,
      });
    }
    return { algorithm, scaler, featureIds, rules };
  }

  if (algorithm === 'sequence_dtw') {
    return {
      algorithm,
      scaler,
      featureIds,
      sequenceTemplate: genome.representativeSequence,
      sequenceLength: genome.representativeSequence.length || sequenceWindowBars,
      dtwSakoeChibaBand: 0.2,
    };
  }

  if (algorithm === 'logistic_regression') {
    const xs = allDiscRaw.map((r) => applyScaler(r, scaler));
    const ys = [...posRaw.map(() => 1), ...negRaw.map(() => 0)];
    const { weights, bias } = trainRegularizedLogisticRegression(xs, ys, featureIds);
    return { algorithm, scaler, featureIds, weights, bias };
  }

  if (algorithm === 'shallow_decision_tree') {
    const xs = allDiscRaw.map((r) => applyScaler(r, scaler));
    const ys = [...posRaw.map(() => 1), ...negRaw.map(() => 0)];
    const tree = trainShallowDecisionTree(xs, ys, featureIds, 0, 2);
    return { algorithm, scaler, featureIds, tree };
  }

  return {
    algorithm: 'prototype_matching',
    scaler,
    featureIds,
    prototypeVector: genome.representativeVector,
  };
}

/** Generate immutable version fingerprint. */
export function computeModelFingerprint(artifact: TrendModelArtifact, policy: TrendModelMatchingPolicy): string {
  return stableFingerprint({
    schema: TREND_FORENSICS_SCHEMA_VERSION,
    algorithm: artifact.algorithm,
    featureIds: artifact.featureIds,
    scaler: artifact.scaler,
    policy,
  });
}

/**
 * Scan closed candles strictly causally to emit TrendPrediction records.
 * Enforces cooldown & deduplication and keeps calibratedProbability = null unless calibrated.
 */
export function generateModelPredictions(params: {
  modelId: string;
  modelName: string;
  modelVersion: number;
  deploymentId: string | null;
  direction: TrendDirection;
  artifact: TrendModelArtifact;
  calibration: TrendModelCalibration;
  policy: TrendModelMatchingPolicy;
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  transferMode: TrendTransferMode;
  candles: Candle[];
  featureRows: Array<Record<string, number | null>>;
  atrSeries: Array<number | null>;
  isSyntheticData: boolean;
  startBarIdx?: number;
  endBarIdx?: number;
  similarSource?: TrendGenome | null;
}): TrendPrediction[] {
  const {
    modelId,
    modelName,
    modelVersion,
    deploymentId,
    direction,
    artifact,
    calibration,
    policy,
    datasetId,
    symbol,
    timeframe,
    transferMode,
    candles,
    featureRows,
    atrSeries,
    isSyntheticData,
    similarSource,
  } = params;

  const preds: TrendPrediction[] = [];
  const start = Math.max(25, params.startBarIdx ?? 25);
  const end = Math.min(candles.length - 1, params.endBarIdx ?? candles.length - 1);
  let lastTriggerIdx = -9999;

  for (let i = start; i <= end; i++) {
    const c = candles[i];
    if (c.status === 'forming') continue;
    if (i - lastTriggerIdx < Math.max(policy.cooldownBars, policy.deduplicationBars)) continue;

    const rawFeats = featureRows[i];
    if (!rawFeats) continue;

    const rawScore = Number(
      scoreModelAtBar({ artifact, rawFeatures: rawFeats, candles, barIdx: i }).toFixed(4)
    );
    if (rawScore < policy.threshold) continue;

    const atr = atrSeries[i] ?? c.close * 0.008;
    const sign = direction === 'bullish' ? 1 : -1;
    const targetAtrPrice = Number((c.close + sign * atr * policy.successAtrTarget).toFixed(6));
    const invalidationPrice = Number((c.close - sign * atr * policy.failureAtrStop).toFixed(6));
    const barMs = i > 0 ? Math.max(60_000, c.openTime - candles[i - 1].openTime) : 300_000;
    const expiresAtMs = c.closeTime + barMs * policy.horizonBars;
    const calibratedProb = applyCalibration(rawScore, calibration);

    const snapshot: Record<string, number | null> = {};
    for (const fid of artifact.featureIds) {
      snapshot[fid] = rawFeats[fid] ?? null;
    }

    const similarInstances = similarSource
      ? similarSource.instances.slice(0, 4).map((inst) => ({
          eventId: inst.eventId,
          symbol: inst.symbol,
          timeMs: inst.firstKnownAt,
          movePct: inst.movePct,
          similarity: inst.similarityToMedoid,
        }))
      : [];

    lastTriggerIdx = i;
    preds.push({
      id: `pred_${modelId}_v${modelVersion}_${datasetId}_${c.closeTime}_${direction[0]}`,
      deploymentId,
      modelId,
      modelVersion,
      modelName,
      datasetId,
      symbol,
      timeframe,
      direction,
      transferMode,
      triggerBarIdx: i,
      triggerTimeMs: c.closeTime,
      triggerPrice: c.close,
      atrAtTrigger: Number(atr.toFixed(6)),
      rawScore,
      calibratedProbability: calibratedProb,
      horizonBars: policy.horizonBars,
      targetAtrPrice,
      invalidationPrice,
      expiresAtMs,
      status: 'PENDING',
      featureSnapshot: snapshot,
      matchedGenomeId: similarSource?.id ?? null,
      similarInstances,
      triggerReasonFa: `امتیاز شباهت ${rawScore.toFixed(2)} ≥ آستانه ${policy.threshold.toFixed(2)} (${transferMode === 'zero_shot' ? 'انتقال مستقیم Zero-Shot' : 'کالیبره‌شده در مقصد'})`,
      isSyntheticData,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  }

  return preds;
}
