import type { Candle, TimeframeId } from '../../../types/market';
import type { DataTier } from '../../../types/trendForensics';
import type {
  TrendAmbiguousBarPolicy,
  TrendCompatibilityReport,
  TrendDecisionTreeNode,
  TrendDirection,
  TrendEvent,
  TrendGenome,
  TrendMatchedControlsQuality,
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
  TREND_SCALER_VERSION,
  clamp,
  finiteMean,
  stableFingerprint,
} from '../defaults';
import {
  applyScaler,
  assertScalerCompatible,
  distanceToSimilarity,
  dtwDistanceSakoeChiba,
  extractCausalCloseSequence,
  fitDiscoveryScaler,
  missingAwareDistance,
} from '../clustering/genomeEngine';

const ORDERFLOW_NATIVE_IDS = new Set(['takerImbalance1', 'takerImbalance3', 'orderflowAbsorption']);
const DERIVATIVES_IDS = new Set(['fundingRate', 'openInterestChangePct']);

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

/** Validate model artifact completeness & scaler schema before saving or scoring. */
export function validateModelArtifact(artifact: TrendModelArtifact): void {
  if (!artifact || !Array.isArray(artifact.featureIds) || artifact.featureIds.length === 0) {
    throw new Error('آرتیفکت مدل فاقد لیست ویژگی‌ها است (invalid_training_set).');
  }
  assertScalerCompatible(artifact.scaler, artifact.featureOrdering ?? artifact.featureIds);
  if (artifact.algorithm === 'prototype_matching' && !artifact.prototypeVector) {
    throw new Error('مدل Prototype فاقد بردار نماینده است (invalid_training_set).');
  }
  if (artifact.algorithm === 'logistic_regression' && !artifact.weights) {
    throw new Error('مدل Logistic Regression فاقد وزن‌ها است (invalid_training_set).');
  }
  if (artifact.algorithm === 'shallow_decision_tree' && !artifact.tree) {
    throw new Error('مدل Decision Tree فاقد ساختار درخت است (invalid_training_set).');
  }
  if (artifact.algorithm === 'sequence_dtw' && (!artifact.sequenceTemplate || artifact.sequenceTemplate.length < 4)) {
    throw new Error('مدل Sequence DTW فاقد الگوی توالی معتبر است (invalid_training_set).');
  }
}

/** Score a single causal bar row with a declarative TrendModelArtifact (NO refitting, strict schema check). */
export function scoreModelAtBar(params: {
  artifact: TrendModelArtifact;
  rawFeatures: Record<string, number | null>;
  candles: Candle[];
  barIdx: number;
}): number {
  const { artifact, rawFeatures, candles, barIdx } = params;
  // Enforce locked feature ordering & scaler schema (never silently ignore mismatch)
  if (artifact.featureOrdering) {
    assertScalerCompatible(artifact.scaler, artifact.featureOrdering);
  }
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

/** Genuine Pool-Adjacent-Violators (PAV) Isotonic Regression returning monotone knots. */
export function fitIsotonicPav(scores: number[], labels: number[]): Array<{ x: number; y: number }> {
  const pairs = scores
    .map((s, i) => ({ x: s, y: labels[i] }))
    .filter((p) => Number.isFinite(p.x) && (p.y === 0 || p.y === 1))
    .sort((a, b) => a.x - b.x);
  if (pairs.length === 0) return [];

  interface Block { sumY: number; count: number; minX: number; maxX: number }
  const blocks: Block[] = [];
  for (const p of pairs) {
    blocks.push({ sumY: p.y, count: 1, minX: p.x, maxX: p.x });
    while (blocks.length >= 2) {
      const b2 = blocks[blocks.length - 1];
      const b1 = blocks[blocks.length - 2];
      if (b1.sumY / b1.count > b2.sumY / b2.count) {
        b1.sumY += b2.sumY;
        b1.count += b2.count;
        b1.maxX = b2.maxX;
        blocks.pop();
      } else {
        break;
      }
    }
  }
  return blocks.map((b) => ({
    x: Number(((b.minX + b.maxX) / 2).toFixed(4)),
    y: Number(clamp(b.sumY / b.count, 0.01, 0.99).toFixed(4)),
  }));
}

/** Genuine Platt Scaling (1D logistic calibration on log-loss). */
export function fitPlattScaling(scores: number[], labels: number[]): { a: number; b: number } {
  let a = 1;
  let b = 0;
  const n = Math.max(1, scores.length);
  const lr = 0.2;
  for (let ep = 0; ep < 250; ep++) {
    let gA = 0;
    let gB = 0;
    for (let i = 0; i < scores.length; i++) {
      const p = sigmoid(a * scores[i] + b);
      const err = p - labels[i];
      gA += err * scores[i];
      gB += err;
    }
    a -= lr * (gA / n + 0.01 * a);
    b -= lr * (gB / n);
  }
  return { a: Number(a.toFixed(4)), b: Number(b.toFixed(4)) };
}

function evalProbMetrics(probs: number[], labels: number[]): { brier: number; logLoss: number; ece: number } {
  const n = Math.max(1, probs.length);
  let bSum = 0;
  let llSum = 0;
  for (let i = 0; i < probs.length; i++) {
    const p = clamp(probs[i], 0.005, 0.995);
    const y = labels[i];
    bSum += (p - y) * (p - y);
    llSum += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
  }
  const edges = [0, 0.25, 0.5, 0.75, 1.01];
  let ece = 0;
  for (let k = 0; k < edges.length - 1; k++) {
    const idx = probs
      .map((v, i) => (v >= edges[k] && v < edges[k + 1] ? i : -1))
      .filter((i) => i >= 0);
    if (idx.length === 0) continue;
    const avgP = idx.reduce((a, i) => a + probs[i], 0) / idx.length;
    const avgY = idx.reduce((a, i) => a + labels[i], 0) / idx.length;
    ece += (idx.length / n) * Math.abs(avgP - avgY);
  }
  return { brier: bSum / n, logLoss: llSum / n, ece };
}

function evalIsotonicKnot(rawScore: number, knots: Array<{ x: number; y: number }>): number {
  if (knots.length === 0) return clamp(rawScore, 0.01, 0.99);
  if (rawScore <= knots[0].x) return knots[0].y;
  if (rawScore >= knots[knots.length - 1].x) return knots[knots.length - 1].y;
  for (let i = 0; i < knots.length - 1; i++) {
    const k1 = knots[i];
    const k2 = knots[i + 1];
    if (rawScore >= k1.x && rawScore <= k2.x) {
      const span = Math.max(1e-9, k2.x - k1.x);
      const t = (rawScore - k1.x) / span;
      return clamp(k1.y + t * (k2.y - k1.y), 0.01, 0.99);
    }
  }
  return knots[knots.length - 1].y;
}

/**
 * Valid out-of-sample probability calibration using Platt Scaling or PAV Isotonic Regression.
 * Uses chronological 50/50 split inside Validation to measure OOF calibration metrics honestly.
 * Refuses to claim calibrated probability when sample < 20 or calibration degrades Brier/ECE.
 */
export function fitModelCalibration(
  valScores: number[],
  valLabels: number[]
): TrendModelCalibration {
  const n = Math.min(valScores.length, valLabels.length);
  const pos = valLabels.slice(0, n).filter((y) => y === 1).length;
  const neg = n - pos;
  if (n < 20 || pos < 4 || neg < 4) {
    return {
      isCalibrated: false,
      method: 'none',
      calibrationSplit: 'none',
      rawScoreNeverMixed: true,
      validationEce: null,
      validationBrier: null,
      validationLogLoss: null,
      sampleCount: n,
      noteFa: 'نمونه اعتبارسنجی برای کالیبراسیون احتمال کافی نیست (حداقل ۲۰ نمونه با حداقل ۴ موفق و ۴ ناموفق). فقط امتیاز خام نمایش داده می‌شود.',
    };
  }

  // Chronological split: fit calibrator on first half, evaluate strictly on second half (OOF)
  const mid = Math.floor(n / 2);
  const fitS = valScores.slice(0, mid);
  const fitY = valLabels.slice(0, mid);
  const evalS = valScores.slice(mid, n);
  const evalY = valLabels.slice(mid, n);

  const platt = fitPlattScaling(fitS, fitY);
  const plattEvalP = evalS.map((s) => sigmoid(platt.a * s + platt.b));
  const plattMet = evalProbMetrics(plattEvalP, evalY);

  const knots = fitIsotonicPav(fitS, fitY);
  const isoEvalP = evalS.map((s) => evalIsotonicKnot(s, knots));
  const isoMet = evalProbMetrics(isoEvalP, evalY);

  const useIso = isoMet.brier < plattMet.brier && knots.length >= 2;
  const best = useIso ? isoMet : plattMet;
  const isCal = best.ece <= 0.22 && best.brier <= 0.30;

  if (!isCal) {
    return {
      isCalibrated: false,
      method: 'none',
      calibrationSplit: 'validation_oof',
      rawScoreNeverMixed: true,
      validationEce: Number(best.ece.toFixed(4)),
      validationBrier: Number(best.brier.toFixed(4)),
      validationLogLoss: Number(best.logLoss.toFixed(4)),
      sampleCount: n,
      noteFa: `کالیبراسیون OOF پذیرفته نشد (ECE=${best.ece.toFixed(3)}، Brier=${best.brier.toFixed(3)}). فقط امتیاز خام نمایش داده می‌شود.`,
    };
  }

  if (useIso) {
    const finalKnots = fitIsotonicPav(valScores.slice(0, n), valLabels.slice(0, n));
    return {
      isCalibrated: true,
      method: 'isotonic_pav',
      calibrationSplit: 'validation_oof',
      rawScoreNeverMixed: true,
      isotonicKnots: finalKnots,
      validationEce: Number(best.ece.toFixed(4)),
      validationBrier: Number(best.brier.toFixed(4)),
      validationLogLoss: Number(best.logLoss.toFixed(4)),
      sampleCount: n,
      noteFa: `کالیبراسیون PAV Isotonic برون‌نمونه (OOF ECE=${best.ece.toFixed(3)}، Brier=${best.brier.toFixed(3)})`,
    };
  }

  const finalPlatt = fitPlattScaling(valScores.slice(0, n), valLabels.slice(0, n));
  return {
    isCalibrated: true,
    method: 'platt_oof',
    calibrationSplit: 'validation_oof',
    rawScoreNeverMixed: true,
    slope: finalPlatt.a,
    intercept: finalPlatt.b,
    validationEce: Number(best.ece.toFixed(4)),
    validationBrier: Number(best.brier.toFixed(4)),
    validationLogLoss: Number(best.logLoss.toFixed(4)),
    sampleCount: n,
    noteFa: `کالیبراسیون Platt Scaling برون‌نمونه (OOF ECE=${best.ece.toFixed(3)}، Brier=${best.brier.toFixed(3)})`,
  };
}

export function applyCalibration(rawScore: number, cal: TrendModelCalibration): number | null {
  if (!cal.isCalibrated || cal.method === 'none') return null;
  if (cal.method === 'platt_oof' && typeof cal.slope === 'number' && typeof cal.intercept === 'number') {
    return Number(clamp(sigmoid(cal.slope * rawScore + cal.intercept), 0.01, 0.99).toFixed(4));
  }
  if (cal.method === 'isotonic_pav' && cal.isotonicKnots && cal.isotonicKnots.length > 0) {
    return Number(evalIsotonicKnot(rawScore, cal.isotonicKnots).toFixed(4));
  }
  if (cal.method === 'isotonic_binned' && cal.bins && cal.bins.length > 0) {
    for (const b of cal.bins) {
      if (rawScore >= b.scoreMin && rawScore <= b.scoreMax) {
        return Number(clamp(b.empProb, 0.01, 0.99).toFixed(4));
      }
    }
  }
  return null;
}

/** Deep compatibility checker inspecting coverage, missing %, data tier, schema version, volume, derivatives, and range shift. */
export function checkModelCompatibility(params: {
  modelVersion: TrendModelVersion;
  targetDatasetId: string;
  targetSymbol: string;
  targetTimeframe: TimeframeId;
  targetDataTier: DataTier;
  availableFeatures: string[];
  targetFeatureRows?: Array<Record<string, number | null>>;
  historyBarsCount?: number;
  targetExchange?: string;
}): TrendCompatibilityReport {
  const {
    modelVersion,
    targetDatasetId,
    targetSymbol,
    targetTimeframe,
    targetDataTier,
    availableFeatures,
    targetFeatureRows,
    historyBarsCount = 0,
  } = params;

  const req = modelVersion.artifact.featureOrdering ?? modelVersion.artifact.featureIds;
  const availSet = new Set(availableFeatures);
  const missing: string[] = [];
  const missingRateByFeature: Record<string, number> = {};

  for (const f of req) {
    if (!availSet.has(f)) {
      missing.push(f);
      missingRateByFeature[f] = 100;
      continue;
    }
    if (targetFeatureRows && targetFeatureRows.length > 0) {
      let miss = 0;
      for (const r of targetFeatureRows) {
        const v = r[f];
        if (v === null || v === undefined || !Number.isFinite(v)) miss++;
      }
      const pct = Number(((miss / targetFeatureRows.length) * 100).toFixed(1));
      missingRateByFeature[f] = pct;
      if (pct >= 85) missing.push(f);
    } else {
      missingRateByFeature[f] = 0;
    }
  }

  const needsOrderflow =
    modelVersion.policy.requireDataTier === 'orderflow_native' ||
    req.some((f) => ORDERFLOW_NATIVE_IDS.has(f));
  const orderflowMismatch = needsOrderflow && targetDataTier !== 'orderflow_native';

  const derivativesRequired = req.some((f) => DERIVATIVES_IDS.has(f));
  const derivativesAvailable = false;
  const timeframeMismatch = modelVersion.sourceTimeframe !== targetTimeframe;
  const schemaVersionMatch = modelVersion.featureSchemaVersion === TREND_FORENSICS_SCHEMA_VERSION;
  const isSameSymbolReproduction = modelVersion.sourceSymbol === targetSymbol;
  const minRequiredBars = Math.max(80, modelVersion.policy.horizonBars * 4);
  const insufficientHistory = historyBarsCount > 0 && historyBarsCount < minRequiredBars;

  // Approximate statistical range shift vs source scaler
  let rangeShiftSum = 0;
  let rangeShiftCnt = 0;
  if (targetFeatureRows && targetFeatureRows.length >= 20) {
    for (const f of req) {
      if (missing.includes(f)) continue;
      const vals = targetFeatureRows
        .map((r) => r[f])
        .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
      if (vals.length < 10) continue;
      const tm = finiteMean(vals) ?? 0;
      const sc = modelVersion.artifact.scaler.scales[f] ?? 1;
      const ct = modelVersion.artifact.scaler.centers[f] ?? 0;
      rangeShiftSum += Math.min(5, Math.abs(tm - ct) / Math.max(1e-6, sc));
      rangeShiftCnt++;
    }
  }
  const statisticalRangeShiftScore =
    rangeShiftCnt > 0 ? Number((rangeShiftSum / rangeShiftCnt).toFixed(3)) : null;

  const warnings: string[] = [];
  let blockReasonFa: string | null = null;
  if (orderflowMismatch) {
    blockReasonFa = 'مدل از ویژگی‌های Orderflow بومی استفاده می‌کند اما دیتاست مقصد فاقد آن است (مسدود — بدون جایگزینی جعلی).';
    warnings.push(blockReasonFa);
  }
  if (derivativesRequired && !derivativesAvailable) {
    warnings.push('مدل به داده مشتقات (Funding/OI) نیاز دارد که در مقصد موجود نیست.');
  }
  if (!schemaVersionMatch) {
    warnings.push(`نسخه اسکیما مدل (v${modelVersion.featureSchemaVersion}) با نسخه فعلی (v${TREND_FORENSICS_SCHEMA_VERSION}) متفاوت است.`);
  }
  if (missing.length > 0) {
    warnings.push(`ویژگی‌های مفقود یا بیش از ۸۵٪ خالی در مقصد: ${missing.slice(0, 6).join(', ')}`);
  }
  if (timeframeMismatch) {
    warnings.push(`تفاوت تایم‌فریم: مدل روی ${modelVersion.sourceTimeframe} ساخته شده ولی روی ${targetTimeframe} اجرا می‌شود.`);
  }
  if (insufficientHistory) {
    warnings.push(`طول تاریخچه مقصد (${historyBarsCount} کندل) کمتر از حداقل پیشنهادی (${minRequiredBars} کندل) است.`);
  }
  if (statisticalRangeShiftScore !== null && statisticalRangeShiftScore > 1.8) {
    warnings.push(`تغییر توزیع آماری قابل‌توجه در مقصد (میانگین انحراف ${statisticalRangeShiftScore}σ از اسکیلر مبدأ).`);
  }
  if (isSameSymbolReproduction) {
    warnings.push('این اجرا روی همان نماد مبدأ است و صرفاً بازتولید (Reproduction) محسوب می‌شود، نه اعتبارسنجی بین‌نمادی.');
  }

  const featureCoveragePct =
    req.length > 0 ? Number((((req.length - missing.length) / req.length) * 100).toFixed(1)) : 0;
  const compatible = !orderflowMismatch && featureCoveragePct >= 65 && !insufficientHistory;
  const canAdapt = !orderflowMismatch && featureCoveragePct >= 50 && !insufficientHistory;

  return {
    compatible,
    transferMode: 'zero_shot',
    targetDatasetId,
    targetSymbol,
    targetTimeframe,
    targetDataTier,
    requiredFeatures: req,
    availableFeatures: req.filter((f) => !missing.includes(f)),
    missingFeatures: missing,
    featureCoveragePct,
    missingRateByFeature,
    historyBarsCount,
    minRequiredBars,
    dataSourceComparable: params.targetExchange !== 'simulator',
    volumeComparable: targetDataTier === modelVersion.sourceDataTier,
    derivativesRequired,
    derivativesAvailable,
    schemaVersionMatch,
    statisticalRangeShiftScore,
    regimeNoteFa:
      statisticalRangeShiftScore === null
        ? 'رژیم توزیع ارزیابی نشد'
        : statisticalRangeShiftScore > 1.8
          ? 'احتمال تغییر رژیم آماری بالا (توصیه به بررسی احتیاطی)'
          : 'توزیع ویژگی‌ها در محدوده قابل مقایسه با مبدأ است',
    blockReasonFa,
    orderflowMismatch,
    timeframeMismatch,
    isSameSymbolReproduction,
    warnings,
    canRunZeroShot: compatible,
    canRunTargetCalibrated: canAdapt,
    canRunTargetThresholdAdaptation: canAdapt,
  };
}

/**
 * Build a validated TrendModelArtifact strictly from member events of the selected Genome
 * and matched non-trend controls (NEVER uses non-member events or fixed-stride negatives!).
 */
export function buildModelArtifactFromGenome(params: {
  genome: TrendGenome;
  algorithm: TrendModelAlgorithmId;
  candles: Candle[];
  featureRows: Array<Record<string, number | null>>;
  events: TrendEvent[];
  controlIndices: number[];
  matchedControlsSummary?: TrendMatchedControlsQuality;
  sequenceWindowBars: number;
}): TrendModelArtifact {
  const { genome, algorithm, featureRows, events, controlIndices, sequenceWindowBars, matchedControlsSummary } = params;
  const featureIds = [...genome.featureIds];

  // STRICTLY select member events belonging to this exact Genome inside Discovery!
  const memberIdSet = new Set(
    genome.memberEventIds && genome.memberEventIds.length > 0
      ? genome.memberEventIds
      : genome.instances.filter((i) => i.splitSegment === 'discovery').map((i) => i.eventId)
  );
  const posEvents = events.filter(
    (e) =>
      memberIdSet.has(e.id) &&
      e.direction === genome.direction &&
      e.splitSegment === 'discovery' &&
      e.retrospectiveStartIdx > 1
  );

  if (posEvents.length < 2) {
    throw new Error('تعداد نمونه‌های عضو این ژنوم در Discovery برای ساخت مدل کافی نیست (insufficient_data).');
  }
  const uniqueControls = Array.from(new Set(controlIndices.filter((idx) => idx >= 0 && idx < featureRows.length)));
  if (uniqueControls.length < 2) {
    throw new Error('کنترل هم‌تراز معتبر برای آموزش مدل کافی نیست (insufficient_controls).');
  }

  const posRaw = posEvents.map((e) => featureRows[e.retrospectiveStartIdx - 1] ?? {});
  const negRaw = uniqueControls.map((idx) => featureRows[idx] ?? {});
  const allDiscRaw = [...posRaw, ...negRaw];

  // Fit ONE unified scaler during training and reuse identically for positives, negatives, and prototype!
  const scaler = fitDiscoveryScaler(featureIds, allDiscRaw, 'robust_iqr');
  const posScaled = posRaw.map((r) => applyScaler(r, scaler));
  const negScaled = negRaw.map((r) => applyScaler(r, scaler));

  const common = {
    scaler,
    featureIds,
    featureOrdering: [...featureIds],
    missingValueHandling: 'preserve_null_missing_aware' as const,
    scalerVersion: TREND_SCALER_VERSION,
    schemaVersion: TREND_FORENSICS_SCHEMA_VERSION,
    positiveEventIds: posEvents.map((e) => e.id),
    negativeControlIndices: uniqueControls,
    matchedControlsSummary,
  };

  let artifact: TrendModelArtifact;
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
    artifact = { algorithm, ...common, rules };
  } else if (algorithm === 'sequence_dtw') {
    artifact = {
      algorithm,
      ...common,
      sequenceTemplate: genome.representativeSequence,
      sequenceLength: genome.representativeSequence.length || sequenceWindowBars,
      dtwSakoeChibaBand: 0.2,
    };
  } else if (algorithm === 'logistic_regression') {
    const xs = [...posScaled, ...negScaled];
    const ys = [...posScaled.map(() => 1), ...negScaled.map(() => 0)];
    const { weights, bias } = trainRegularizedLogisticRegression(xs, ys, featureIds);
    artifact = { algorithm, ...common, weights, bias };
  } else if (algorithm === 'shallow_decision_tree') {
    const xs = [...posScaled, ...negScaled];
    const ys = [...posScaled.map(() => 1), ...negScaled.map(() => 0)];
    const tree = trainShallowDecisionTree(xs, ys, featureIds, 0, 2);
    artifact = { algorithm, ...common, tree };
  } else {
    // Recompute prototype strictly in THIS unified scaler space from the exact positive member events!
    const proto: Record<string, number | null> = {};
    for (const fid of featureIds) {
      const vals = posScaled
        .map((r) => r[fid])
        .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v))
        .sort((a, b) => a - b);
      if (vals.length > 0) {
        const mid = vals[Math.floor(vals.length / 2)];
        proto[fid] = Number(mid.toFixed(4));
      } else {
        proto[fid] = null;
      }
    }
    artifact = {
      algorithm: 'prototype_matching',
      ...common,
      prototypeVector: proto,
    };
  }

  validateModelArtifact(artifact);
  return artifact;
}

/** Generate immutable version fingerprint. */
export function computeModelFingerprint(artifact: TrendModelArtifact, policy: TrendModelMatchingPolicy): string {
  return stableFingerprint({
    schema: TREND_FORENSICS_SCHEMA_VERSION,
    scalerVersion: artifact.scalerVersion ?? TREND_SCALER_VERSION,
    algorithm: artifact.algorithm,
    featureOrdering: artifact.featureOrdering ?? artifact.featureIds,
    positiveEventIds: artifact.positiveEventIds ?? [],
    scaler: artifact.scaler,
    policy,
  });
}

/**
 * Scan closed candles strictly causally to emit TrendPrediction records.
 * Enforces cooldown & deduplication and keeps calibratedProbability = null unless OOF calibrated.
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
  evaluationScope?: TrendPrediction['evaluationScope'];
  isSameSymbolReproduction?: boolean;
  ambiguousPolicy?: TrendAmbiguousBarPolicy;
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
  const modeLabel =
    transferMode === 'zero_shot' ? 'انتقال مستقیم Zero-Shot' : 'انطباق آستانه روی مقصد';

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
          timeMs: inst.firstKnownAt ?? inst.retrospectiveStartTime,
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
      evaluationScope: params.evaluationScope,
      isSameSymbolReproduction: params.isSameSymbolReproduction,
      ambiguousPolicy: params.ambiguousPolicy ?? policy.ambiguousBarPolicy ?? 'AMBIGUOUS',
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
      triggerReasonFa: `امتیاز شباهت ${rawScore.toFixed(2)} ≥ آستانه ${policy.threshold.toFixed(2)} (${modeLabel})`,
      isSyntheticData,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  }

  return preds;
}
