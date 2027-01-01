import type { TimeframeId } from '../../../types/market';
import type { Candle } from '../../../types/market';
import type {
  TrendEvent,
  TrendModelMetrics,
  TrendPrediction,
  TrendPredictionOutcome,
  TrendPredictionStatus,
  TrendTransferMode,
} from '../../../types/trendForensics';
import { computeEffectiveSampleSize } from '../../research/eventStudy';
import { clamp, finiteMean, medianOf } from '../defaults';

/**
 * Pure, IDEMPOTENT Outcome Resolver.
 * - Never modifies an already-resolved prediction.
 * - Evaluates strictly future closed candles after prediction triggerTimeMs.
 * - Computes dual Lead Time (relative to retrospectiveStartTime AND causal firstKnownAt).
 * - Preserves FAILED, NEUTRAL, EXPIRED, and INVALIDATED honestly alongside SUCCESS.
 */
export function resolveSinglePrediction(params: {
  prediction: TrendPrediction;
  existingOutcome?: TrendPredictionOutcome | null;
  candles: Candle[];
  realEvents?: TrendEvent[];
}): TrendPredictionOutcome | null {
  const { prediction, existingOutcome, candles, realEvents = [] } = params;
  // Idempotency guarantee: NEVER overwrite an already-resolved prediction!
  if (existingOutcome) return existingOutcome;
  if (prediction.status !== 'PENDING') return null;

  // Locate trigger bar causally by closeTime
  let startIdx = -1;
  for (let i = 0; i < candles.length; i++) {
    if (candles[i].status === 'forming') continue;
    if (candles[i].closeTime >= prediction.triggerTimeMs) {
      startIdx = i;
      break;
    }
  }
  if (startIdx < 0) return null;

  const maxIdx = Math.min(candles.length - 1, startIdx + prediction.horizonBars);
  const availableBars = maxIdx - startIdx;
  if (availableBars <= 0) return null;

  const sign = prediction.direction === 'bullish' ? 1 : -1;
  const entry = prediction.triggerPrice;
  const atr = Math.max(1e-9, prediction.atrAtTrigger);

  let mfeAbs = 0;
  let maeAbs = 0;
  let resolvedStatus: Exclude<TrendPredictionStatus, 'PENDING'> | null = null;
  let resolvedIdx = maxIdx;
  let reasonFa = '';

  for (let i = startIdx + 1; i <= maxIdx; i++) {
    const c = candles[i];
    if (c.status === 'forming') continue;

    if (sign > 0) {
      mfeAbs = Math.max(mfeAbs, c.high - entry);
      maeAbs = Math.max(maeAbs, entry - c.low);
      const hitTarget = c.high >= prediction.targetAtrPrice;
      const hitStop = c.low <= prediction.invalidationPrice;
      if (hitTarget && hitStop) {
        resolvedStatus = c.close >= entry ? 'SUCCESS' : 'FAILED';
        resolvedIdx = i;
        reasonFa = 'برخورد همزمان به هدف و حد ابطال در یک کندل (تفکیک با قیمت بسته شدن)';
        break;
      }
      if (hitTarget) {
        resolvedStatus = 'SUCCESS';
        resolvedIdx = i;
        reasonFa = `رسیدن به هدف صعودی ${prediction.targetAtrPrice.toFixed(4)} پیش از پایان افق`;
        break;
      }
      if (hitStop) {
        resolvedStatus = 'FAILED';
        resolvedIdx = i;
        reasonFa = `برخورد به حد ابطال ${prediction.invalidationPrice.toFixed(4)} پیش از هدف`;
        break;
      }
    } else {
      mfeAbs = Math.max(mfeAbs, entry - c.low);
      maeAbs = Math.max(maeAbs, c.high - entry);
      const hitTarget = c.low <= prediction.targetAtrPrice;
      const hitStop = c.high >= prediction.invalidationPrice;
      if (hitTarget && hitStop) {
        resolvedStatus = c.close <= entry ? 'SUCCESS' : 'FAILED';
        resolvedIdx = i;
        reasonFa = 'برخورد همزمان به هدف و حد ابطال در یک کندل (تفکیک با قیمت بسته شدن)';
        break;
      }
      if (hitTarget) {
        resolvedStatus = 'SUCCESS';
        resolvedIdx = i;
        reasonFa = `رسیدن به هدف نزولی ${prediction.targetAtrPrice.toFixed(4)} پیش از پایان افق`;
        break;
      }
      if (hitStop) {
        resolvedStatus = 'FAILED';
        resolvedIdx = i;
        reasonFa = `برخورد به حد ابطال ${prediction.invalidationPrice.toFixed(4)} پیش از هدف`;
        break;
      }
    }
  }

  // Not yet resolved and horizon not elapsed yet -> remain PENDING
  if (!resolvedStatus && availableBars < prediction.horizonBars) {
    return null;
  }

  const finalClose = candles[resolvedIdx].close;
  const directedMoveAbs = sign * (finalClose - entry);
  const finalMovePct = entry > 0 ? (directedMoveAbs / entry) * 100 : 0;
  const finalMoveAtr = directedMoveAbs / atr;

  if (!resolvedStatus) {
    if (finalMoveAtr >= 0.45) {
      resolvedStatus = 'SUCCESS';
      reasonFa = `پایان افق با حرکت مثبت ${finalMoveAtr.toFixed(2)} ATR`;
    } else if (finalMoveAtr <= -0.45) {
      resolvedStatus = 'FAILED';
      reasonFa = `پایان افق با حرکت معکوس ${finalMoveAtr.toFixed(2)} ATR`;
    } else {
      resolvedStatus = 'NEUTRAL';
      reasonFa = `پایان افق بدون حرکت تعیین‌کننده (${finalMoveAtr.toFixed(2)} ATR)`;
    }
  }

  // Match against nearest same-direction real consensus trend event for dual Lead Time
  const barMs = startIdx > 0 ? Math.max(60_000, candles[startIdx].openTime - candles[startIdx - 1].openTime) : 300_000;
  let matchedEvent: TrendEvent | null = null;
  let bestDelta = Infinity;
  for (const ev of realEvents) {
    if (ev.direction !== prediction.direction) continue;
    const dMs = Math.abs(ev.firstKnownAt - prediction.triggerTimeMs);
    if (dMs <= barMs * prediction.horizonBars * 1.2 && dMs < bestDelta) {
      bestDelta = dMs;
      matchedEvent = ev;
    }
  }

  const leadRetro = matchedEvent
    ? Number(((matchedEvent.retrospectiveStartTime - prediction.triggerTimeMs) / barMs).toFixed(2))
    : null;
  const leadFirstKnown = matchedEvent
    ? Number(((matchedEvent.firstKnownAt - prediction.triggerTimeMs) / barMs).toFixed(2))
    : null;

  return {
    id: `out_${prediction.id}`,
    predictionId: prediction.id,
    resolvedStatus,
    resolvedBarIdx: resolvedIdx,
    resolvedTimeMs: candles[resolvedIdx].closeTime,
    resolvedPrice: finalClose,
    matchedEventId: matchedEvent?.id ?? null,
    retrospectiveStartTime: matchedEvent?.retrospectiveStartTime ?? null,
    firstKnownAt: matchedEvent?.firstKnownAt ?? null,
    leadTimeFromRetroBars: leadRetro,
    leadTimeFromFirstKnownBars: leadFirstKnown,
    mfePct: Number(((mfeAbs / Math.max(1e-9, entry)) * 100).toFixed(3)),
    maePct: Number(((maeAbs / Math.max(1e-9, entry)) * 100).toFixed(3)),
    mfeAtr: Number((mfeAbs / atr).toFixed(3)),
    maeAtr: Number((maeAbs / atr).toFixed(3)),
    finalMovePct: Number(finalMovePct.toFixed(3)),
    finalMoveAtr: Number(finalMoveAtr.toFixed(3)),
    resolutionReasonFa: reasonFa,
    resolvedAt: Date.now(),
  };
}

/** Approximate ROC-AUC via Mann-Whitney rank statistic. */
function computeRocAuc(scores: number[], labels: number[]): number | null {
  const pos = scores.filter((_, i) => labels[i] === 1);
  const neg = scores.filter((_, i) => labels[i] === 0);
  if (pos.length < 2 || neg.length < 2) return null;
  let win = 0;
  for (const p of pos) {
    for (const n of neg) {
      if (p > n) win += 1;
      else if (p === n) win += 0.5;
    }
  }
  return Number((win / (pos.length * neg.length)).toFixed(4));
}

/** Approximate PR-AUC across score thresholds. */
function computePrAuc(scores: number[], labels: number[]): number | null {
  const totalPos = labels.reduce((a, b) => a + b, 0);
  if (totalPos < 2 || scores.length < 4) return null;
  const pairs = scores.map((s, i) => ({ s, y: labels[i] })).sort((a, b) => b.s - a.s);
  let tp = 0;
  let fp = 0;
  let prevRec = 0;
  let auc = 0;
  for (const p of pairs) {
    if (p.y === 1) tp++;
    else fp++;
    const rec = tp / totalPos;
    const prec = tp / Math.max(1, tp + fp);
    auc += (rec - prevRec) * prec;
    prevRec = rec;
  }
  return Number(clamp(auc, 0, 1).toFixed(4));
}

/**
 * Computes separated Prediction Quality metrics (Precision, Recall, F1, PR-AUC, ROC-AUC,
 * Brier, LogLoss, ECE, FPR, false alarms/1000 bars, true trend recall, dual Lead Time).
 */
export function computePredictionMetrics(params: {
  modelId: string;
  modelVersion: number;
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  splitSegment: TrendModelMetrics['splitSegment'];
  transferMode: TrendTransferMode | 'in_sample';
  predictions: TrendPrediction[];
  outcomesByPredictionId: Map<string, TrendPredictionOutcome>;
  realEvents?: TrendEvent[];
  totalBarsInWindow: number;
}): TrendModelMetrics {
  const {
    modelId,
    modelVersion,
    datasetId,
    symbol,
    timeframe,
    splitSegment,
    transferMode,
    predictions,
    outcomesByPredictionId,
    realEvents = [],
    totalBarsInWindow,
  } = params;

  const statusBreakdown: Record<TrendPredictionStatus, number> = {
    PENDING: 0,
    SUCCESS: 0,
    FAILED: 0,
    NEUTRAL: 0,
    EXPIRED: 0,
    INVALIDATED: 0,
  };

  const scores: number[] = [];
  const calProbs: number[] = [];
  const labels: number[] = [];
  const leadFirstKnown: number[] = [];
  const leadRetro: number[] = [];
  const mfeAtrs: number[] = [];
  const maeAtrs: number[] = [];
  const directedMoves: number[] = [];
  const matchedEventIds = new Set<string>();

  for (const p of predictions) {
    const out = outcomesByPredictionId.get(p.id);
    const st: TrendPredictionStatus = out ? out.resolvedStatus : p.status;
    statusBreakdown[st]++;

    if (!out) continue;
    mfeAtrs.push(out.mfeAtr);
    maeAtrs.push(out.maeAtr);
    directedMoves.push(out.finalMovePct);
    if (out.leadTimeFromFirstKnownBars !== null) leadFirstKnown.push(out.leadTimeFromFirstKnownBars);
    if (out.leadTimeFromRetroBars !== null) leadRetro.push(out.leadTimeFromRetroBars);
    if (out.matchedEventId && out.resolvedStatus === 'SUCCESS') matchedEventIds.add(out.matchedEventId);

    if (out.resolvedStatus === 'SUCCESS' || out.resolvedStatus === 'FAILED') {
      const y = out.resolvedStatus === 'SUCCESS' ? 1 : 0;
      labels.push(y);
      scores.push(p.rawScore);
      calProbs.push(p.calibratedProbability ?? p.rawScore);
    }
  }

  const tp = statusBreakdown.SUCCESS;
  const fp = statusBreakdown.FAILED;
  const evaluated = tp + fp;
  const precision = evaluated > 0 ? Number((tp / evaluated).toFixed(4)) : null;

  const totalReal = realEvents.length;
  const trueTrendRecall = totalReal > 0 ? Number((matchedEventIds.size / totalReal).toFixed(4)) : null;
  const recall = trueTrendRecall ?? (predictions.length > 0 ? Number((tp / Math.max(1, predictions.length)).toFixed(4)) : null);
  const f1 =
    precision !== null && recall !== null && precision + recall > 0
      ? Number(((2 * precision * recall) / (precision + recall)).toFixed(4))
      : null;

  const falseAlarmsPer1000Bars =
    totalBarsInWindow > 0 ? Number(((fp / totalBarsInWindow) * 1000).toFixed(2)) : null;

  let brierScore: number | null = null;
  let logLoss: number | null = null;
  let ece: number | null = null;
  if (calProbs.length >= 4 && predictions.some((p) => p.calibratedProbability !== null)) {
    let bSum = 0;
    let llSum = 0;
    for (let i = 0; i < calProbs.length; i++) {
      const pr = clamp(calProbs[i], 0.005, 0.995);
      const y = labels[i];
      bSum += (pr - y) * (pr - y);
      llSum += -(y * Math.log(pr) + (1 - y) * Math.log(1 - pr));
    }
    brierScore = Number((bSum / calProbs.length).toFixed(4));
    logLoss = Number((llSum / calProbs.length).toFixed(4));
    // 4-bin ECE
    let eSum = 0;
    const edges = [0, 0.4, 0.6, 0.8, 1.01];
    for (let b = 0; b < edges.length - 1; b++) {
      const idxs = calProbs.map((v, idx) => (v >= edges[b] && v < edges[b + 1] ? idx : -1)).filter((i) => i >= 0);
      if (idxs.length === 0) continue;
      const avgP = idxs.reduce((a, i) => a + calProbs[i], 0) / idxs.length;
      const avgY = idxs.reduce((a, i) => a + labels[i], 0) / idxs.length;
      eSum += (idxs.length / calProbs.length) * Math.abs(avgP - avgY);
    }
    ece = Number(eSum.toFixed(4));
  }

  // Chronological block stability of precision
  let blockStabilityPct: number | null = null;
  const resolvedPreds = predictions
    .filter((p) => {
      const o = outcomesByPredictionId.get(p.id);
      return o && (o.resolvedStatus === 'SUCCESS' || o.resolvedStatus === 'FAILED');
    })
    .sort((a, b) => a.triggerTimeMs - b.triggerTimeMs);
  if (resolvedPreds.length >= 6) {
    const blocks = resolvedPreds.length >= 12 ? 3 : 2;
    let good = 0;
    for (let b = 0; b < blocks; b++) {
      const slice = resolvedPreds.slice(
        Math.floor((b * resolvedPreds.length) / blocks),
        Math.floor(((b + 1) * resolvedPreds.length) / blocks)
      );
      const ok = slice.filter((p) => outcomesByPredictionId.get(p.id)?.resolvedStatus === 'SUCCESS').length;
      if (ok / Math.max(1, slice.length) >= 0.45) good++;
    }
    blockStabilityPct = Number(((good / blocks) * 100).toFixed(1));
  }

  const nEff = computeEffectiveSampleSize(
    predictions.map((p) => p.triggerBarIdx).sort((a, b) => a - b),
    Math.max(4, predictions[0]?.horizonBars ?? 12)
  );

  return {
    id: `met_${modelId}_v${modelVersion}_${datasetId}_${splitSegment}`,
    modelId,
    modelVersion,
    datasetId,
    symbol,
    timeframe,
    splitSegment,
    transferMode,
    sampleCount: predictions.length,
    effectiveSampleSize: nEff,
    statusBreakdown,
    predictionMetrics: {
      precision,
      recall,
      f1,
      prAuc: computePrAuc(scores, labels),
      rocAuc: computeRocAuc(scores, labels),
      brierScore,
      logLoss,
      calibrationErrorEce: ece,
      falsePositiveRate: evaluated > 0 ? Number((fp / evaluated).toFixed(4)) : null,
      falseAlarmsPer1000Bars,
      trueTrendRecall,
      meanLeadTimeBars: finiteMean(leadFirstKnown) !== null ? Number(finiteMean(leadFirstKnown)!.toFixed(2)) : null,
      medianLeadTimeBars: medianOf(leadFirstKnown) !== null ? Number(medianOf(leadFirstKnown)!.toFixed(2)) : null,
      meanRetroLeadTimeBars: finiteMean(leadRetro) !== null ? Number(finiteMean(leadRetro)!.toFixed(2)) : null,
      blockStabilityPct,
      avgMfeAtr: finiteMean(mfeAtrs) !== null ? Number(finiteMean(mfeAtrs)!.toFixed(3)) : null,
      avgMaeAtr: finiteMean(maeAtrs) !== null ? Number(finiteMean(maeAtrs)!.toFixed(3)) : null,
    },
    directionalProxyNoteFa:
      'این معیار میانگین تغییر قیمت هم‌جهت در پایان افق پیش‌بینی است و به‌هیچ‌وجه جایگزین بک‌تست واقعی معاملاتی (با کارمزد/اسلیپیج) نیست.',
    avgDirectedMovePct: finiteMean(directedMoves) !== null ? Number(finiteMean(directedMoves)!.toFixed(3)) : null,
    evaluatedAt: Date.now(),
  };
}
