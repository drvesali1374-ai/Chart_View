import {
  ADAPTIVE_ALGORITHM_VERSION,
  type AdaptiveRegimeId,
  type AdaptiveWarningLevel,
  type EarlyWarningConfig,
  type EarlyWarningPoint,
} from '../../../types/adaptive';
import type { AdaptiveFeatureSeries } from '../features/adaptiveFeatures';
import { runEarlyWarningDetectors } from './detectors';

const CALIBRATION_WARMUP_BARS = 120;

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function warningRank(level: AdaptiveWarningLevel): number {
  switch (level) {
    case 'none':
      return 0;
    case 'watch':
      return 1;
    case 'elevated':
      return 2;
    case 'critical':
      return 3;
  }
}

/**
 * Strictly causal monotone online Platt/logistic probability calibration using delayed closed windows [0 .. t].
 * Maintains positive slope `w >= 0.65` so probability ranking NEVER scrambles detector rank-order (PR-AUC)
 * while calibrating empirical likelihood strictly causally without any future leakage.
 */
class CausalEmpiricalCalibrator {
  private slopeW = 1.35;
  private interceptB = -0.15;
  private totalSamples = 0;

  private logit(p: number): number {
    const c = Math.max(0.02, Math.min(0.98, p));
    return Math.log(c / (1 - c));
  }

  private sigmoid(z: number): number {
    if (z >= 18) return 1;
    if (z <= -18) return 0;
    return 1 / (1 + Math.exp(-z));
  }

  predict(rawScore: number): { probability: number; status: 'causal_empirical' | 'uncalibrated_warmup' } {
    const s = clamp01(rawScore);
    if (this.totalSamples < CALIBRATION_WARMUP_BARS) {
      return {
        probability: s,
        status: 'uncalibrated_warmup',
      };
    }
    const z = this.slopeW * this.logit(s) + this.interceptB;
    return {
      probability: clamp01(this.sigmoid(z)),
      status: 'causal_empirical',
    };
  }

  observeDelayed(pastRawScore: number, realizedAnomaly: boolean): void {
    const s = clamp01(pastRawScore);
    const x = this.logit(s);
    const y = realizedAnomaly ? 1 : 0;
    const p = this.sigmoid(this.slopeW * x + this.interceptB);
    const err = p - y;
    const lr = 0.015 / (1 + this.totalSamples * 0.008);
    // Gentle L2 regularization toward stable monotonic prior (w=1.45, b=-0.20) prevents cross-window threshold drift
    this.slopeW = Math.max(0.85, Math.min(2.4, this.slopeW - lr * (err * x + 0.08 * (this.slopeW - 1.45))));
    this.interceptB = Math.max(-1.2, Math.min(0.9, this.interceptB - lr * (err + 0.08 * (this.interceptB + 0.20))));
    this.totalSamples += 1;
  }
}

function argmaxRegime(probs: Record<AdaptiveRegimeId, number>): { regime: AdaptiveRegimeId; confidence: number } {
  let bestId: AdaptiveRegimeId = 'calm_range';
  let bestVal = -1;
  for (const k of Object.keys(probs) as AdaptiveRegimeId[]) {
    if (probs[k] > bestVal) {
      bestVal = probs[k];
      bestId = k;
    }
  }
  return { regime: bestId, confidence: clamp01(bestVal) };
}

/**
 * Runs the complete Engine 1 (Early Warning Engine) strictly bar-by-bar over closed bars.
 */
export function computeEarlyWarningSeries(
  features: AdaptiveFeatureSeries,
  config: EarlyWarningConfig
): EarlyWarningPoint[] {
  const n = features.candles.length;
  const detOutputs = runEarlyWarningDetectors(features, config);
  const calibrator = new CausalEmpiricalCalibrator();
  const points: EarlyWarningPoint[] = new Array(n);

  const w = config.featureWeights;
  const wSum = Math.max(1e-6, w.cusum + w.bocpd + w.pageHinkley + w.hmmEntropy + w.ewmaVol);
  const lagConfirmBars = 12; // Strictly backward-confirmed 12-bar window: at bar t, evaluates closed bars [targetBar+1 .. t]

  let currentLevel: AdaptiveWarningLevel = 'none';
  let holdCounter = 0;

  for (let t = 0; t < n; t++) {
    const c = features.candles[t];
    const d = detOutputs[t];

    const multiAssetBoost =
      config.useMultiAssetIfAvailable && features.crossAssetCorrShift[t] !== null
        ? Math.min(0.14, Math.abs(features.crossAssetCorrShift[t]!) * 0.28)
        : 0;
    const orderflowBoost =
      config.useOrderflowIfAvailable && features.cvdZ20[t] !== null
        ? Math.min(0.12, Math.max(0, Math.abs(features.cvdZ20[t]!) - 1.6) * 0.06)
        : 0;

    const rawBase =
      (w.cusum * d.cusumScore +
        w.bocpd * d.bocpdChangeProb +
        w.pageHinkley * d.pageHinkleyScore +
        w.hmmEntropy * d.hmmTransitionEntropy +
        w.ewmaVol * d.ewmaVolShiftScore) /
      wSum;

    const peakDet = Math.max(d.cusumScore, d.bocpdChangeProb, d.ewmaVolShiftScore);
    const rawChangeScore = clamp01(0.62 * rawBase + 0.38 * peakDet + multiAssetBoost + orderflowBoost);

    // Strictly causal delayed observation update for past bar (t - lagConfirmBars)
    // Inspects ONLY closed bars in (targetBar .. t] — zero look-ahead beyond current closed bar t
    if (t >= lagConfirmBars + 24) {
      const targetBar = t - lagConfirmBars;
      const pastRaw = points[targetBar]?.rawChangeScore ?? 0;
      const erPast = features.baseMatrix.values.pathEfficiency24[targetBar] ?? 0.25;
      const vol24 = features.realizedVol24[targetBar] ?? 0.005;
      let realizedShift = false;
      for (let k = targetBar + 1; k <= t; k++) {
        const erK = features.baseMatrix.values.pathEfficiency24[k] ?? 0.25;
        const volK = features.ewmaVolRatio[k] ?? 1;
        const retAbs = Math.abs(features.logReturns[k] ?? 0);
        if (
          volK >= 1.42 ||
          volK <= 0.68 ||
          Math.abs(erK - erPast) >= 0.24 ||
          (vol24 > 1e-6 && retAbs / vol24 >= 2.35)
        ) {
          realizedShift = true;
          break;
        }
      }
      calibrator.observeDelayed(pastRaw, realizedShift);
    }

    const cal = calibrator.predict(rawChangeScore);
    const prob = t < 20 ? 0 : cal.probability;

    // Hysteresis + minHold state machine to eliminate chatter/whipsaw alerts
    const enterLevel = (p: number): AdaptiveWarningLevel => {
      if (p >= config.alertThresholdCritical) return 'critical';
      if (p >= config.alertThresholdElevated) return 'elevated';
      if (p >= config.alertThresholdWatch) return 'watch';
      return 'none';
    };

    const margin = Math.max(0.02, config.hysteresisExitMargin);
    const proposed = enterLevel(prob);
    const prevLevel = currentLevel;

    if (warningRank(proposed) > warningRank(currentLevel)) {
      currentLevel = proposed;
      holdCounter = config.minHoldBars;
    } else if (holdCounter > 0) {
      holdCounter--;
    } else {
      // Step down only if probability fell below level entry threshold minus hysteresis margin
      if (currentLevel === 'critical' && prob < config.alertThresholdCritical - margin) {
        currentLevel = prob >= config.alertThresholdElevated ? 'elevated' : prob >= config.alertThresholdWatch ? 'watch' : 'none';
      } else if (currentLevel === 'elevated' && prob < config.alertThresholdElevated - margin) {
        currentLevel = prob >= config.alertThresholdWatch ? 'watch' : 'none';
      } else if (currentLevel === 'watch' && prob < config.alertThresholdWatch - margin) {
        currentLevel = 'none';
      }
    }

    const { regime, confidence } = argmaxRegime(d.hmmProbs);
    const changeIntensity = Number(
      (
        0.4 * d.cusumRawMax +
        0.3 * (d.bocpdChangeProb * 2.5) +
        0.3 * Math.max(0, d.volatilityAxisScore)
      ).toFixed(3)
    );

    points[t] = {
      barIndex: t,
      openTimeMs: c.openTime,
      closeTimeMs: c.closeTime,
      availableAtMs: c.closeTime,
      changeProbability: Number(prob.toFixed(4)),
      rawChangeScore: Number(rawChangeScore.toFixed(4)),
      calibrationStatus: cal.status,
      changeIntensity,
      regime,
      regimeProbabilities: d.hmmProbs,
      regimeConfidence: Number(confidence.toFixed(4)),
      volatilityAxisScore: d.volatilityAxisScore,
      directionAxisScore: d.directionAxisScore,
      volatilityExpansionProbability: d.volatilityExpansionProbability,
      directionalProbs: d.directionalProbs,
      detectorContributions: {
        cusumScore: Number(d.cusumScore.toFixed(4)),
        cusumRawMax: Number(d.cusumRawMax.toFixed(4)),
        bocpdChangeProb: Number(d.bocpdChangeProb.toFixed(4)),
        bocpdExpectedRunLength: d.bocpdExpectedRunLength,
        pageHinkleyScore: Number(d.pageHinkleyScore.toFixed(4)),
        hmmTransitionEntropy: Number(d.hmmTransitionEntropy.toFixed(4)),
        ewmaVolShiftScore: Number(d.ewmaVolShiftScore.toFixed(4)),
        triggeringDetector: d.triggeringDetector,
      },
      warningLevel: currentLevel,
      warningJustTriggered: warningRank(prevLevel) === 0 && warningRank(currentLevel) > 0,
      algorithmVersion: ADAPTIVE_ALGORITHM_VERSION,
    };
  }

  return points;
}
