import type {
  DetectorEvaluationMetrics,
  DetectorId,
  EarlyWarningConfig,
  EarlyWarningPoint,
  OperationalChangeDefId,
} from '../../../types/adaptive';
import type { AdaptiveFeatureSeries } from '../features/adaptiveFeatures';
import { DETECTOR_LABELS_FA } from '../defaults';

export interface GroundTruthChangeEvent {
  barIndex: number;
  definitionId: OperationalChangeDefId;
  magnitude: number;
}

/**
 * OFFLINE EVALUATION ONLY: Extracts non-circular operational regime/structure change events
 * from price/return dynamics (never reused inside live causal detectors).
 * Supports 4 distinct definitions so results are audited against multiple ground-truth criteria.
 */
export function extractOperationalChangeEvents(
  features: AdaptiveFeatureSeries,
  definitionId: OperationalChangeDefId,
  minSpacingBars = 20
): GroundTruthChangeEvent[] {
  const n = features.candles.length;
  const rets = features.logReturns;
  const bm = features.baseMatrix.values;
  const events: GroundTruthChangeEvent[] = [];
  const win = 24;
  let lastEventBar = -minSpacingBars;

  const sliceMeanStd = (start: number, end: number) => {
    const vals: number[] = [];
    for (let i = start; i < end; i++) {
      const r = rets[i];
      if (r !== null && Number.isFinite(r)) vals.push(r);
    }
    if (vals.length < 14) return null;
    const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
    const variance = vals.reduce((s, v) => s + (v - mean) * (v - mean), 0) / vals.length;
    return { mean, std: Math.sqrt(Math.max(1e-12, variance)) };
  };

  for (let t = win + 12; t < n - win; t++) {
    if (t - lastEventBar < minSpacingBars) continue;
    const pre = sliceMeanStd(t - win, t);
    const post = sliceMeanStd(t, t + win);
    if (!pre || !post) continue;

    let triggered = false;
    let magnitude = 0;

    if (definitionId === 'variance_shift') {
      const ratio = post.std / pre.std;
      if (ratio >= 1.8 || ratio <= 1 / 1.8) {
        triggered = true;
        magnitude = Math.max(ratio, 1 / ratio);
      }
    } else if (definitionId === 'mean_drift_shift') {
      const pooledStd = Math.sqrt((pre.std * pre.std + post.std * post.std) / 2);
      const meanShiftZ = Math.abs(post.mean - pre.mean) / Math.max(1e-6, pooledStd / Math.sqrt(win / 6));
      if (meanShiftZ >= 1.85) {
        triggered = true;
        magnitude = meanShiftZ;
      }
    } else if (definitionId === 'efficiency_flip') {
      const preEr = bm.pathEfficiency24[t - 2] ?? 0.25;
      const postEr = bm.pathEfficiency24[Math.min(n - 1, t + win - 2)] ?? 0.25;
      const erFlip = Math.abs(postEr - preEr);
      const trendPre = bm.regimeTrendScore[t - 2] ?? 0;
      const trendPost = bm.regimeTrendScore[Math.min(n - 1, t + win - 2)] ?? 0;
      const dirFlip = trendPre * trendPost < -0.14;
      if (erFlip >= 0.24 || (dirFlip && Math.abs(trendPost - trendPre) >= 0.55)) {
        triggered = true;
        magnitude = Math.max(erFlip * 4, Math.abs(trendPost - trendPre));
      }
    } else {
      // behavior_cluster_flip: joint shift across variance, drift, and path efficiency
      const varRatio = Math.max(post.std / pre.std, pre.std / post.std);
      const meanZ = Math.abs(post.mean - pre.mean) / Math.max(1e-6, pre.std);
      const erPre = bm.pathEfficiency24[t - 2] ?? 0.25;
      const erPost = bm.pathEfficiency24[Math.min(n - 1, t + win - 2)] ?? 0.25;
      const comp = (varRatio - 1) * 0.6 + meanZ * 1.4 + Math.abs(erPost - erPre) * 2.2;
      if (comp >= 1.25) {
        triggered = true;
        magnitude = comp;
      }
    }

    if (triggered) {
      events.push({ barIndex: t, definitionId, magnitude: Number(magnitude.toFixed(3)) });
      lastEventBar = t;
    }
  }

  return events;
}

function getDetectorScoreSeries(
  points: EarlyWarningPoint[],
  detectorId: DetectorId
): number[] {
  return points.map((p) => {
    switch (detectorId) {
      case 'cusum':
        return p.detectorContributions.cusumScore;
      case 'bocpd':
        return p.detectorContributions.bocpdChangeProb;
      case 'page_hinkley':
        return p.detectorContributions.pageHinkleyScore;
      case 'hmm_entropy':
        return p.detectorContributions.hmmTransitionEntropy;
      case 'ewma_vol':
        return p.detectorContributions.ewmaVolShiftScore;
      case 'ensemble':
      default:
        return p.changeProbability;
    }
  });
}

/**
 * Extracts rising-edge alert bursts (coalescing consecutive above-threshold bars into discrete alert triggers)
 * so precision & false-alarm rate match operational event-detection reality.
 */
function extractAlertBursts(scores: number[], threshold: number, cooldown = 8): number[] {
  const alerts: number[] = [];
  let lastAlert = -cooldown - 1;
  let abovePrev = false;
  for (let i = 0; i < scores.length; i++) {
    const above = scores[i] >= threshold;
    if (above && !abovePrev && i - lastAlert >= cooldown) {
      alerts.push(i);
      lastAlert = i;
    }
    abovePrev = above;
  }
  return alerts;
}

function matchAlertsToEvents(
  alerts: number[],
  events: GroundTruthChangeEvent[],
  leadWindowBars = 8,
  delayWindowBars = 14
): {
  tp: number;
  fp: number;
  fn: number;
  delays: number[];
  leads: number[];
} {
  const usedAlerts = new Set<number>();
  const delays: number[] = [];
  const leads: number[] = [];
  let tp = 0;

  for (const ev of events) {
    let bestAlertIdx = -1;
    let bestDistance = Infinity;
    for (let aIdx = 0; aIdx < alerts.length; aIdx++) {
      if (usedAlerts.has(aIdx)) continue;
      const bar = alerts[aIdx];
      const offset = bar - ev.barIndex; // negative = lead, positive = delay
      if (offset >= -leadWindowBars && offset <= delayWindowBars) {
        const dist = Math.abs(offset);
        if (dist < bestDistance) {
          bestDistance = dist;
          bestAlertIdx = aIdx;
        }
      }
    }
    if (bestAlertIdx !== -1) {
      usedAlerts.add(bestAlertIdx);
      tp++;
      const offset = alerts[bestAlertIdx] - ev.barIndex;
      if (offset >= 0) delays.push(offset);
      else {
        delays.push(0);
        leads.push(-offset);
      }
    }
  }

  return {
    tp,
    fp: alerts.length - tp,
    fn: events.length - tp,
    delays,
    leads,
  };
}

function medianOf(arr: number[]): number | null {
  if (arr.length === 0) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[s.length >> 1];
}

function meanOf(arr: number[]): number | null {
  if (arr.length === 0) return null;
  return Number((arr.reduce((sum, v) => sum + v, 0) / arr.length).toFixed(2));
}

function computePrecisionRecallAuc(
  scores: number[],
  events: GroundTruthChangeEvent[],
  leadWindowBars = 8,
  delayWindowBars = 14
): number {
  if (events.length === 0) return 0;
  const grid = [0.95, 0.88, 0.80, 0.72, 0.64, 0.56, 0.48, 0.40, 0.32, 0.24, 0.16, 0.08];
  const prPoints: Array<{ r: number; p: number }> = [{ r: 0, p: 1 }];
  for (const th of grid) {
    const alerts = extractAlertBursts(scores, th, 8);
    const m = matchAlertsToEvents(alerts, events, leadWindowBars, delayWindowBars);
    const r = events.length > 0 ? m.tp / events.length : 0;
    const p = alerts.length > 0 ? m.tp / alerts.length : 1;
    prPoints.push({ r, p });
  }
  prPoints.sort((a, b) => a.r - b.r);
  let auc = 0;
  for (let i = 1; i < prPoints.length; i++) {
    const dr = prPoints[i].r - prPoints[i - 1].r;
    const avgP = (prPoints[i].p + prPoints[i - 1].p) / 2;
    auc += dr * avgP;
  }
  return Number(Math.max(0, Math.min(1, auc)).toFixed(4));
}

/**
 * Evaluates every detector + ensemble side-by-side against non-circular operational change definitions.
 */
export function evaluateEarlyWarningDetectors(
  features: AdaptiveFeatureSeries,
  points: EarlyWarningPoint[],
  config: EarlyWarningConfig,
  definitionId: OperationalChangeDefId
): DetectorEvaluationMetrics[] {
  const events = extractOperationalChangeEvents(features, definitionId, 20);
  const n = Math.max(1, points.length);
  const detectorOrder: DetectorId[] = ['ensemble', 'cusum', 'bocpd', 'page_hinkley', 'hmm_entropy', 'ewma_vol'];

  // Build binary label mask per bar: 1 if an event occurs within [bar - 8, bar + 14]
  const barEventMask = new Uint8Array(n);
  for (const ev of events) {
    for (let b = Math.max(0, ev.barIndex - 8); b <= Math.min(n - 1, ev.barIndex + 14); b++) {
      barEventMask[b] = 1;
    }
  }

  return detectorOrder.map((detectorId) => {
    const scores = getDetectorScoreSeries(points, detectorId);
    const th = detectorId === 'ensemble' ? config.alertThresholdElevated : Math.min(0.65, config.alertThresholdElevated);
    const alerts = extractAlertBursts(scores, th, 8);
    const matched = matchAlertsToEvents(alerts, events, 8, 14);
    const precision = alerts.length > 0 ? matched.tp / alerts.length : 0;
    const recall = events.length > 0 ? matched.tp / events.length : 0;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    const prAuc = computePrecisionRecallAuc(scores, events, 8, 14);
    const far100 = (matched.fp / n) * 100;
    const missedRate = events.length > 0 ? matched.fn / events.length : 0;

    // Brier score & Calibration bins strictly flagged for calibrated ensemble vs raw comparators
    const isCalibrated = detectorId === 'ensemble';
    let brierSum = 0;
    const binCounts = new Array(5).fill(0);
    const binPredSums = new Array(5).fill(0);
    const binObsSums = new Array(5).fill(0);
    let evalCount = 0;

    for (let i = 120; i < n; i++) {
      const p = Math.max(0, Math.min(1, scores[i]));
      const y = barEventMask[i];
      brierSum += (p - y) * (p - y);
      const bin = Math.min(4, Math.floor(p * 5));
      binCounts[bin]++;
      binPredSums[bin] += p;
      binObsSums[bin] += y;
      evalCount++;
    }

    const binLabels = ['0.0-0.2', '0.2-0.4', '0.4-0.6', '0.6-0.8', '0.8-1.0'];
    const calibrationBins = binLabels.map((binLabel, idx) => ({
      binLabel,
      count: binCounts[idx],
      meanPred: binCounts[idx] > 0 ? Number((binPredSums[idx] / binCounts[idx]).toFixed(3)) : 0,
      empiricalFreq: binCounts[idx] > 0 ? Number((binObsSums[idx] / binCounts[idx]).toFixed(3)) : 0,
    }));

    return {
      detectorId,
      detectorLabelFa: DETECTOR_LABELS_FA[detectorId],
      definitionId,
      eventsCount: events.length,
      alertsCount: alerts.length,
      truePositives: matched.tp,
      falsePositives: matched.fp,
      falseNegatives: matched.fn,
      precision: Number(precision.toFixed(4)),
      recall: Number(recall.toFixed(4)),
      f1Score: Number(f1.toFixed(4)),
      prAuc,
      falseAlarmRatePer100Bars: Number(far100.toFixed(3)),
      missedTransitionRate: Number(missedRate.toFixed(4)),
      meanDetectionDelayBars: meanOf(matched.delays),
      medianDetectionDelayBars: medianOf(matched.delays),
      meanLeadTimeBars: meanOf(matched.leads),
      brierScore: isCalibrated && evalCount > 0 ? Number((brierSum / evalCount).toFixed(4)) : null,
      calibrationStatus: isCalibrated ? 'calibrated' : 'raw_score_only',
      calibrationBins,
    };
  });
}
