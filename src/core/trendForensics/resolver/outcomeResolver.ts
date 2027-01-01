import type { Candle, TimeframeId } from '../../../types/market';
import type {
  TrendAlertLevelMetrics,
  TrendAmbiguousBarPolicy,
  TrendCalibrationMetrics,
  TrendEvent,
  TrendEventLevelMetrics,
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
 * - Handles same-bar TP+SL transparently via policy (`AMBIGUOUS` or `conservative_stop_first`) — NEVER guesses by close!
 * - Computes dual Lead Time (relative to retrospectiveStartTime AND causal firstKnownAt when available).
 */
export function resolveSinglePrediction(params: {
  prediction: TrendPrediction;
  existingOutcome?: TrendPredictionOutcome | null;
  candles: Candle[];
  realEvents?: TrendEvent[];
  ambiguousPolicy?: TrendAmbiguousBarPolicy;
}): TrendPredictionOutcome | null {
  const { prediction, existingOutcome, candles, realEvents = [] } = params;
  if (existingOutcome) return existingOutcome;
  if (prediction.status !== 'PENDING') return null;

  const policy: TrendAmbiguousBarPolicy =
    params.ambiguousPolicy ?? prediction.ambiguousPolicy ?? 'AMBIGUOUS';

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
  let ambiguousSameBar = false;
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
        ambiguousSameBar = true;
        resolvedIdx = i;
        if (policy === 'conservative_stop_first') {
          resolvedStatus = 'FAILED';
          reasonFa = 'برخورد همزمان به هدف و حد ابطال در یک کندل (سیاست محافظه‌کارانه: حد ابطال اول)';
        } else {
          resolvedStatus = 'AMBIGUOUS';
          reasonFa = 'برخورد همزمان به هدف و حد ابطال در یک کندل (مبهم — بدون حدس‌زدن از روی قیمت بسته شدن)';
        }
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
        ambiguousSameBar = true;
        resolvedIdx = i;
        if (policy === 'conservative_stop_first') {
          resolvedStatus = 'FAILED';
          reasonFa = 'برخورد همزمان به هدف و حد ابطال در یک کندل (سیاست محافظه‌کارانه: حد ابطال اول)';
        } else {
          resolvedStatus = 'AMBIGUOUS';
          reasonFa = 'برخورد همزمان به هدف و حد ابطال در یک کندل (مبهم — بدون حدس‌زدن از روی قیمت بسته شدن)';
        }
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

  // Match against nearest same-direction real event for lead-time reference
  const barMs = startIdx > 0 ? Math.max(60_000, candles[startIdx].openTime - candles[startIdx - 1].openTime) : 300_000;
  let matchedEvent: TrendEvent | null = null;
  let bestDelta = Infinity;
  for (const ev of realEvents) {
    if (ev.direction !== prediction.direction) continue;
    const refTime = ev.firstKnownAt ?? ev.retrospectiveStartTime;
    const dMs = Math.abs(refTime - prediction.triggerTimeMs);
    if (dMs <= barMs * prediction.horizonBars * 1.2 && dMs < bestDelta) {
      bestDelta = dMs;
      matchedEvent = ev;
    }
  }

  const leadRetro = matchedEvent
    ? Number(((matchedEvent.retrospectiveStartTime - prediction.triggerTimeMs) / barMs).toFixed(2))
    : null;
  const leadFirstKnown =
    matchedEvent && matchedEvent.firstKnownAt !== null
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
    ambiguousSameBar,
    resolutionReasonFa: reasonFa,
    resolvedAt: Date.now(),
  };
}

/**
 * Computes strictly separated metric families:
 * 1. Alert-Level Metrics (`alertHitRate`, `failedAlertRatio`, `duplicateAlertRate`, `alertsPer1kEligibleBars`)
 * 2. Event-Level Metrics (1-to-1 greedy matching: `matchedEvents`, `unmatchedRealEvents`, `unmatchedAlerts`, `duplicateMatches`, `eventRecall`, `missedEventRate`)
 * 3. Calibration Metrics (strictly on calibrated probabilities — NEVER mixes rawScore!)
 * 4. Standard Precision/Recall/F1/AUC set honestly to null when no full eligible decision-point confusion matrix exists.
 */
export function computePredictionMetrics(params: {
  modelId: string;
  modelVersion: number;
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  splitSegment: TrendModelMetrics['splitSegment'];
  transferMode: TrendTransferMode | 'in_sample';
  isSameSymbolReproduction?: boolean;
  ambiguousPolicy?: TrendAmbiguousBarPolicy;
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
    AMBIGUOUS: 0,
  };

  const calProbs: number[] = [];
  const calLabels: number[] = [];
  const leadFirstKnown: number[] = [];
  const leadRetro: number[] = [];
  const mfeAtrs: number[] = [];
  const maeAtrs: number[] = [];
  const directedMoves: number[] = [];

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

    // Strictly calibrated subset ONLY — NEVER mix rawScore into probability calibration metrics!
    if (
      p.calibratedProbability !== null &&
      Number.isFinite(p.calibratedProbability) &&
      (out.resolvedStatus === 'SUCCESS' || out.resolvedStatus === 'FAILED')
    ) {
      calProbs.push(p.calibratedProbability);
      calLabels.push(out.resolvedStatus === 'SUCCESS' ? 1 : 0);
    }
  }

  const tp = statusBreakdown.SUCCESS;
  const fp = statusBreakdown.FAILED;
  const amb = statusBreakdown.AMBIGUOUS;
  const resolvedDecisive = tp + fp;
  const resolvedTotal = tp + fp + statusBreakdown.NEUTRAL + amb + statusBreakdown.EXPIRED + statusBreakdown.INVALIDATED;

  // 1-to-1 greedy Event-Level matching (sorted by closest absolute time delta)
  const usedEvents = new Set<string>();
  const usedPreds = new Set<string>();
  let duplicateMatches = 0;
  const eventCountsByPred = new Map<string, number>();

  const candidatePairs: Array<{ predId: string; evId: string; absMs: number; delayBars: number | null }> = [];
  const fallbackBarMs = 900_000;
  for (const p of predictions) {
    const out = outcomesByPredictionId.get(p.id);
    if (!out?.matchedEventId) continue;
    const ev = realEvents.find((e) => e.id === out.matchedEventId);
    if (!ev) continue;
    const refMs = ev.firstKnownAt ?? ev.retrospectiveStartTime;
    candidatePairs.push({
      predId: p.id,
      evId: ev.id,
      absMs: Math.abs(refMs - p.triggerTimeMs),
      delayBars: out.leadTimeFromFirstKnownBars !== null ? -out.leadTimeFromFirstKnownBars : null,
    });
    eventCountsByPred.set(ev.id, (eventCountsByPred.get(ev.id) ?? 0) + 1);
  }
  for (const cnt of eventCountsByPred.values()) {
    if (cnt > 1) duplicateMatches += cnt - 1;
  }

  candidatePairs.sort((a, b) => a.absMs - b.absMs);
  const delays: number[] = [];
  for (const pair of candidatePairs) {
    if (usedEvents.has(pair.evId) || usedPreds.has(pair.predId)) continue;
    usedEvents.add(pair.evId);
    usedPreds.add(pair.predId);
    if (pair.delayBars !== null && Number.isFinite(pair.delayBars)) delays.push(pair.delayBars);
  }

  const totalReal = realEvents.length;
  const matchedEvents = usedEvents.size;
  const unmatchedRealEvents = Math.max(0, totalReal - matchedEvents);
  const unmatchedAlerts = Math.max(0, predictions.length - usedPreds.size);
  const eventRecall = totalReal > 0 ? Number((matchedEvents / totalReal).toFixed(4)) : null;
  const missedEventRate = totalReal > 0 ? Number((unmatchedRealEvents / totalReal).toFixed(4)) : null;

  const eligibleBars = Math.max(0, totalBarsInWindow);
  const duplicateAlertRate =
    predictions.length > 0 ? Number((duplicateMatches / predictions.length).toFixed(4)) : null;

  const alertLevelMetrics: TrendAlertLevelMetrics = {
    totalAlerts: predictions.length,
    resolvedAlerts: resolvedTotal,
    alertHitRate: resolvedDecisive > 0 ? Number((tp / resolvedDecisive).toFixed(4)) : null,
    failedAlertRatio: resolvedDecisive > 0 ? Number((fp / resolvedDecisive).toFixed(4)) : null,
    neutralAlertRatio: resolvedTotal > 0 ? Number((statusBreakdown.NEUTRAL / resolvedTotal).toFixed(4)) : null,
    ambiguousAlertRatio: resolvedTotal > 0 ? Number((amb / resolvedTotal).toFixed(4)) : null,
    duplicateAlertRate,
    alertsPer1kEligibleBars: eligibleBars > 0 ? Number(((predictions.length / eligibleBars) * 1000).toFixed(2)) : null,
    falseAlarmsPer1kEligibleBars: eligibleBars > 0 ? Number(((fp / eligibleBars) * 1000).toFixed(2)) : null,
    meanLeadTimeBars: finiteMean(leadFirstKnown) !== null ? Number(finiteMean(leadFirstKnown)!.toFixed(2)) : null,
    medianLeadTimeBars: medianOf(leadFirstKnown) !== null ? Number(medianOf(leadFirstKnown)!.toFixed(2)) : null,
    meanRetroLeadTimeBars: finiteMean(leadRetro) !== null ? Number(finiteMean(leadRetro)!.toFixed(2)) : null,
  };

  const eventLevelMetrics: TrendEventLevelMetrics = {
    totalRealEvents: totalReal,
    matchedEvents,
    unmatchedRealEvents,
    unmatchedAlerts,
    duplicateMatches,
    eventRecall,
    missedEventRate,
    meanDetectionDelayBars: finiteMean(delays) !== null ? Number(finiteMean(delays)!.toFixed(2)) : null,
    medianDetectionDelayBars: medianOf(delays) !== null ? Number(medianOf(delays)!.toFixed(2)) : null,
  };

  // Strict Calibration Metrics — NEVER mix rawScore!
  let calibrationMetrics: TrendCalibrationMetrics;
  let brierScore: number | null = null;
  let logLoss: number | null = null;
  let ece: number | null = null;

  if (calProbs.length === 0) {
    calibrationMetrics = {
      status: 'uncalibrated_raw_only',
      calibratedSampleCount: 0,
      brierScore: null,
      logLoss: null,
      ece: null,
      curve: [],
      noteFa: 'این پیش‌بینی‌ها فاقد احتمال کالیبره‌شده هستند (فقط rawScore ثبت شده و وارد Brier/LogLoss/ECE نمی‌شود).',
    };
  } else if (calProbs.length < 15) {
    calibrationMetrics = {
      status: 'insufficient_sample',
      calibratedSampleCount: calProbs.length,
      brierScore: null,
      logLoss: null,
      ece: null,
      curve: [],
      noteFa: `نمونه کالیبره‌شده (${calProbs.length}) برای محاسبه پایدار Brier/LogLoss/ECE کافی نیست (حداقل ۱۵ نمونه).`,
    };
  } else {
    let bSum = 0;
    let llSum = 0;
    for (let i = 0; i < calProbs.length; i++) {
      const pr = clamp(calProbs[i], 0.005, 0.995);
      const y = calLabels[i];
      bSum += (pr - y) * (pr - y);
      llSum += -(y * Math.log(pr) + (1 - y) * Math.log(1 - pr));
    }
    brierScore = Number((bSum / calProbs.length).toFixed(4));
    logLoss = Number((llSum / calProbs.length).toFixed(4));

    const edges = [0, 0.25, 0.5, 0.75, 1.01];
    const curve: TrendCalibrationMetrics['curve'] = [];
    let eSum = 0;
    for (let b = 0; b < edges.length - 1; b++) {
      const idxs = calProbs
        .map((v, idx) => (v >= edges[b] && v < edges[b + 1] ? idx : -1))
        .filter((i) => i >= 0);
      if (idxs.length === 0) continue;
      const avgP = idxs.reduce((a, i) => a + calProbs[i], 0) / idxs.length;
      const avgY = idxs.reduce((a, i) => a + calLabels[i], 0) / idxs.length;
      eSum += (idxs.length / calProbs.length) * Math.abs(avgP - avgY);
      curve.push({
        binCenter: Number(((edges[b] + Math.min(1, edges[b + 1])) / 2).toFixed(2)),
        meanPredicted: Number(avgP.toFixed(4)),
        empiricalRate: Number(avgY.toFixed(4)),
        count: idxs.length,
      });
    }
    ece = Number(eSum.toFixed(4));
    calibrationMetrics = {
      status: 'calibrated_evaluated',
      calibratedSampleCount: calProbs.length,
      brierScore,
      logLoss,
      ece,
      curve,
      noteFa: `محاسبه‌شده منحصراً روی ${calProbs.length} احتمال کالیبره‌شده (بدون ترکیب با rawScore).`,
    };
  }

  // Chronological block stability of alert hit rate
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

  // Full confusion matrix over ALL eligible bars does not exist for sparse alert lists.
  // Keep precision = alertHitRate & recall = eventRecall ONLY when realEvents exist; ROC/PR-AUC/FPR remain null!
  const precision = alertLevelMetrics.alertHitRate;
  const recall = eventLevelMetrics.eventRecall;
  const f1 =
    precision !== null && recall !== null && precision + recall > 0
      ? Number(((2 * precision * recall) / (precision + recall)).toFixed(4))
      : null;

  void fallbackBarMs;
  return {
    id: `met_${modelId}_v${modelVersion}_${datasetId}_${splitSegment}`,
    modelId,
    modelVersion,
    datasetId,
    symbol,
    timeframe,
    splitSegment,
    transferMode,
    isSameSymbolReproduction: params.isSameSymbolReproduction,
    ambiguousPolicy: params.ambiguousPolicy ?? 'AMBIGUOUS',
    sampleCount: predictions.length,
    effectiveSampleSize: nEff,
    statusBreakdown,
    alertLevelMetrics,
    eventLevelMetrics,
    calibrationMetrics,
    hasFullConfusionMatrix: false,
    predictionMetrics: {
      precision,
      recall,
      f1,
      prAuc: null, // Requires full eligible decision-point confusion matrix
      rocAuc: null, // Requires full eligible decision-point confusion matrix
      brierScore,
      logLoss,
      calibrationErrorEce: ece,
      falsePositiveRate: null, // True negatives across all eligible bars are not enumerated in alert-only mode
      falseAlarmsPer1000Bars: alertLevelMetrics.falseAlarmsPer1kEligibleBars,
      trueTrendRecall: eventLevelMetrics.eventRecall,
      meanLeadTimeBars: alertLevelMetrics.meanLeadTimeBars,
      medianLeadTimeBars: alertLevelMetrics.medianLeadTimeBars,
      meanRetroLeadTimeBars: alertLevelMetrics.meanRetroLeadTimeBars,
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
