import type { AdaptiveRegimeId, DetectorId, EarlyWarningConfig } from '../../../types/adaptive';
import type { AdaptiveFeatureSeries } from '../features/adaptiveFeatures';

export interface DetectorBarOutputs {
  cusumScore: number;
  cusumRawMax: number;
  bocpdChangeProb: number;
  bocpdExpectedRunLength: number;
  pageHinkleyScore: number;
  hmmProbs: Record<AdaptiveRegimeId, number>;
  hmmTransitionEntropy: number;
  ewmaVolShiftScore: number;
  volatilityAxisScore: number;
  directionAxisScore: number;
  volatilityExpansionProbability: number;
  directionalProbs: {
    bull: number;
    bear: number;
    neutral: number;
  };
  triggeringDetector: DetectorId;
}

const REGIME_ORDER: AdaptiveRegimeId[] = [
  'quiet_trend',
  'strong_volatile_trend',
  'calm_range',
  'choppy_high_vol',
  'transition_uncertainty',
];

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

/** Student-t log density approximation for BOCPD Normal-Inverse-Gamma predictive */
function studentTPdf(
  x: number,
  mu: number,
  kappa: number,
  alpha: number,
  beta: number
): number {
  const df = 2 * alpha;
  const scaleSq = (beta * (kappa + 1)) / (alpha * kappa);
  if (scaleSq <= 1e-18 || df <= 0) return 1e-9;
  const z = (x - mu) / Math.sqrt(scaleSq);
  // Log-density without heavy gamma dependency (Stirling-accurate for alpha >= 0.5, exact relative scale)
  const logDensity =
    -0.5 * Math.log(Math.PI * df * scaleSq) -
    ((df + 1) / 2) * Math.log1p((z * z) / df);
  return Math.max(1e-15, Math.exp(Math.max(-35, Math.min(12, logDensity))));
}

/**
 * Strictly causal multi-detector sweep across closed bars 0..N-1.
 * Every state variable at bar `t` updates ONLY from observations <= t.
 */
export function runEarlyWarningDetectors(
  features: AdaptiveFeatureSeries,
  config: EarlyWarningConfig
): DetectorBarOutputs[] {
  const n = features.candles.length;
  const out: DetectorBarOutputs[] = new Array(n);
  const bm = features.baseMatrix.values;

  // --- 1. Bidirectional CUSUM State (returns z + vol innovation z) ---
  let cusumPosRet = 0;
  let cusumNegRet = 0;
  let cusumPosVol = 0;
  let welfordCount = 0;
  let welfordMean = 0;
  let welfordM2 = 0;

  // --- 2. Page-Hinkley Drift Detector (on efficiency & smoothed momentum/vol) ---
  let phMeanSum = 0;
  let phCount = 0;
  let phCumDiff = 0;
  let phMinCum = 0;
  let phMaxCum = 0;

  // --- 3. Truncated Exact BOCPD State (max run length R <= 96) ---
  const maxR = Math.max(24, Math.min(110, Math.round(config.bocpdMaxRunLength)));
  const hazard = clamp(config.bocpdHazardRate, 0.002, 0.25);
  let runProbs = new Float64Array(maxR + 1);
  runProbs[0] = 1.0;

  // NIG sufficient statistics per run length
  const mu0 = 0;
  const kappa0 = 0.5;
  const alpha0 = 1.25;
  const beta0 = 0.6;
  let muArr = new Float64Array(maxR + 1).fill(mu0);
  let kappaArr = new Float64Array(maxR + 1).fill(kappa0);
  let alphaArr = new Float64Array(maxR + 1).fill(alpha0);
  let betaArr = new Float64Array(maxR + 1).fill(beta0);

  // --- 4. Causal Forward 5-State HMM Filter (alpha_t ONLY — ZERO backward smoothing!) ---
  const stayP = clamp(config.hmmStayProb, 0.7, 0.97);
  const stayTransition = stayP * 0.65; // slightly lower for transition_uncertainty
  let hmmAlpha = new Float64Array([0.2, 0.15, 0.35, 0.15, 0.15]);

  // Emission prototypes across [absTrendScore, pathEfficiency24, volRatioLog, volSurpriseZ]
  const statePrototypes: Array<{
    id: AdaptiveRegimeId;
    erMean: number;
    erStd: number;
    volZMean: number;
    volZStd: number;
    trendMagMean: number;
    trendMagStd: number;
  }> = [
    { id: 'quiet_trend', erMean: 0.52, erStd: 0.18, volZMean: -0.25, volZStd: 0.85, trendMagMean: 0.48, trendMagStd: 0.22 },
    { id: 'strong_volatile_trend', erMean: 0.56, erStd: 0.20, volZMean: 1.45, volZStd: 0.95, trendMagMean: 0.62, trendMagStd: 0.24 },
    { id: 'calm_range', erMean: 0.18, erStd: 0.14, volZMean: -0.55, volZStd: 0.80, trendMagMean: 0.14, trendMagStd: 0.15 },
    { id: 'choppy_high_vol', erMean: 0.18, erStd: 0.16, volZMean: 1.25, volZStd: 0.95, trendMagMean: 0.18, trendMagStd: 0.18 },
    { id: 'transition_uncertainty', erMean: 0.32, erStd: 0.22, volZMean: 0.65, volZStd: 1.15, trendMagMean: 0.28, trendMagStd: 0.24 },
  ];

  // Exponential decay buffer for prior regime transition entropy
  const gaussLike = (val: number, mean: number, std: number) => {
    const z = (val - mean) / Math.max(0.05, std);
    return Math.exp(-0.5 * Math.min(25, z * z));
  };

  for (let t = 0; t < n; t++) {
    const r = features.logReturns[t] ?? 0;
    const er24 = bm.pathEfficiency24[t] ?? 0.25;
    const er12 = bm.pathEfficiency12[t] ?? er24;
    const trendScore = bm.regimeTrendScore[t] ?? 0;
    const volRatio = features.ewmaVolRatio[t] ?? 1.0;
    const volSurp = features.volSurpriseZ[t] ?? 0;
    const volAcc = features.volumeAcceleration[t] ?? 0;
    const crossShift = features.crossAssetCorrShift[t];
    const cvdZ = features.cvdZ20[t];
    const atrPct = bm.atrPct[t] ?? 0.4;
    const emaFastSlow = bm.emaFastSlowPct[t] ?? 0;

    // Causal scale-normalized innovation using strictly PRIOR running stats (t-1)
    const priorStd =
      welfordCount >= 24 ? Math.max(1e-5, Math.sqrt(welfordM2 / Math.max(1, welfordCount - 1))) : Math.max(1e-4, atrPct / 100);
    const priorMean = welfordCount >= 24 ? welfordMean : 0;
    const zRet = clamp((r - priorMean) / priorStd, -6, 6);

    // Update running mean/M2 cleanly AFTER computing zRet (strictly causal)
    welfordCount++;
    const d1 = r - welfordMean;
    welfordMean += d1 / welfordCount;
    const d2 = r - welfordMean;
    welfordM2 += d1 * d2;

    // Soft reset window decay after very long run to adapt gradually to secular shifts
    if (welfordCount > 400) {
      welfordCount = 240;
      welfordM2 *= 240 / 401;
    }

    // --- 1. CUSUM Update ---
    const slack = clamp(config.cusumSlackK, 0.15, 1.5);
    const threshold = Math.max(1.5, config.cusumThreshold);
    const zVolShift = clamp((volRatio - 1.0) * 1.85 + Math.max(0, volSurp) * 0.45, -2.5, 5.5);

    cusumPosRet = Math.max(0, Math.min(threshold * 2.2, cusumPosRet + zRet - slack));
    cusumNegRet = Math.max(0, Math.min(threshold * 2.2, cusumNegRet - zRet - slack));
    cusumPosVol = Math.max(0, Math.min(threshold * 2.2, cusumPosVol + zVolShift - slack));
    const cusumRawMax = Math.max(cusumPosRet, cusumNegRet, cusumPosVol * 0.92);
    const cusumScore = clamp01(cusumRawMax / threshold);

    // --- 2. Page-Hinkley Drift Update (gradual structural drift of volatility-adjusted return + ER shift) ---
    const driftSignal = Math.abs(zRet) * 0.55 + Math.abs(er12 - er24) * 2.2 + Math.max(0, volRatio - 1) * 0.7;
    phCount++;
    const phMean = phCount === 1 ? driftSignal : phMeanSum / Math.max(1, phCount - 1);
    phMeanSum += driftSignal;
    if (phCount > 240) {
      phCount = 120;
      phMeanSum *= 120 / 241;
    }
    const delta = clamp(config.pageHinkleyDelta, 0.02, 0.8);
    phCumDiff += driftSignal - phMean - delta;
    if (phCumDiff < phMinCum) phMinCum = phCumDiff;
    const phRevDiff = phMean - driftSignal - delta;
    // Detect upward jump in drift statistic from running minimum
    const phStat = Math.max(0, phCumDiff - phMinCum, phRevDiff > 0 ? phMaxCum : 0);
    phMaxCum = Math.max(0, Math.min(config.pageHinkleyThreshold * 2.2, phMaxCum * 0.94 + Math.max(0, driftSignal - phMean - delta)));
    const pageHinkleyScore = clamp01(Math.max(phStat, phMaxCum) / Math.max(1.5, config.pageHinkleyThreshold));

    // --- 3. Truncated Exact BOCPD Update on standardized composite structural innovation ---
    const bocpdObs = clamp(
      0.55 * zRet + 0.30 * clamp(volSurp, -3, 4) + 0.15 * clamp(volAcc, -2, 3),
      -5.5,
      5.5
    );
    const predProbs = new Float64Array(maxR + 1);
    let totalMass = 0;

    const nextRunProbs = new Float64Array(maxR + 1);
    // Growth probabilities for run lengths 0..maxR-1 -> 1..maxR
    for (let rl = 0; rl <= maxR; rl++) {
      if (runProbs[rl] <= 1e-12) continue;
      const pLike = studentTPdf(bocpdObs, muArr[rl], kappaArr[rl], alphaArr[rl], betaArr[rl]);
      predProbs[rl] = pLike;
      const joint = runProbs[rl] * pLike;
      const growthTarget = Math.min(maxR, rl + 1);
      nextRunProbs[growthTarget] += joint * (1 - hazard);
      nextRunProbs[0] += joint * hazard;
    }

    for (let rl = 0; rl <= maxR; rl++) totalMass += nextRunProbs[rl];
    if (totalMass > 1e-18) {
      for (let rl = 0; rl <= maxR; rl++) nextRunProbs[rl] /= totalMass;
    } else {
      nextRunProbs[0] = 1.0;
    }

    // Update NIG sufficient statistics shifted by run length
    const nextMu = new Float64Array(maxR + 1).fill(mu0);
    const nextKappa = new Float64Array(maxR + 1).fill(kappa0);
    const nextAlpha = new Float64Array(maxR + 1).fill(alpha0);
    const nextBeta = new Float64Array(maxR + 1).fill(beta0);

    for (let rl = 0; rl < maxR; rl++) {
      const k = kappaArr[rl];
      const m = muArr[rl];
      const a = alphaArr[rl];
      const b = betaArr[rl];
      const kNew = k + 1;
      const mNew = (k * m + bocpdObs) / kNew;
      const aNew = a + 0.5;
      const diff = bocpdObs - m;
      const bNew = b + (k * diff * diff) / (2 * kNew);

      nextKappa[rl + 1] = kNew;
      nextMu[rl + 1] = mNew;
      nextAlpha[rl + 1] = aNew;
      nextBeta[rl + 1] = Math.min(120, bNew);
    }

    runProbs = nextRunProbs;
    muArr = nextMu;
    kappaArr = nextKappa;
    alphaArr = nextAlpha;
    betaArr = nextBeta;

    // P(changepoint within last 4 bars | x_{1:t}) boosted when run collapses sharply
    const recentCpMass =
      (runProbs[0] ?? 0) + (runProbs[1] ?? 0) + (runProbs[2] ?? 0) + (runProbs[3] ?? 0);
    let expectedRunLength = 0;
    for (let rl = 0; rl <= maxR; rl++) expectedRunLength += rl * runProbs[rl];
    // Rescale hazard baseline so normal quiescent baseline stays low and shock spikes toward 1.0
    const baselineMass = Math.min(0.45, hazard * 3.8);
    const bocpdChangeProb =
      t < 15 ? 0 : clamp01((recentCpMass - baselineMass * 0.55) / Math.max(0.15, 0.72 - baselineMass * 0.35));

    // --- 4. EWMA Volatility Shift ---
    const ewmaVolShiftScore =
      features.ewmaVolRatio[t] === null
        ? 0
        : clamp01((Math.max(volRatio - 1.12, 1.0 / Math.max(0.25, volRatio) - 1.25)) / 0.85);

    // --- 5. Causal 5-State HMM Forward Step (alpha_t = normalize( (alpha_{t-1} * A) * emit_t )) ---
    const predHmm = new Float64Array(5);
    const offDiagOther = (1 - stayP) / 4;
    const offDiagTrans = (1 - stayTransition) / 4;
    for (let j = 0; j < 5; j++) {
      let sum = 0;
      for (let i = 0; i < 5; i++) {
        const selfP = i === 4 ? stayTransition : stayP;
        const aij = i === j ? selfP : i === 4 ? offDiagTrans : offDiagOther;
        sum += hmmAlpha[i] * aij;
      }
      predHmm[j] = sum;
    }

    const absTrendMag = clamp01(Math.abs(trendScore));
    const volAxis = clamp(
      volSurp * 0.65 + (volRatio - 1) * 1.45,
      -2.2,
      3.5
    );
    const obsAnomaly =
      Math.max(0, cusumScore - 0.35) * 1.1 +
      Math.max(0, bocpdChangeProb - 0.35) * 1.0 +
      (crossShift !== null ? Math.min(0.6, Math.abs(crossShift) * 0.7) : 0) +
      (cvdZ !== null && Math.abs(cvdZ) > 2.2 ? 0.25 : 0);

    const postHmm = new Float64Array(5);
    let postSum = 0;
    for (let j = 0; j < 5; j++) {
      const p = statePrototypes[j];
      let emit =
        gaussLike(er24, p.erMean, p.erStd) *
        gaussLike(volAxis, p.volZMean, p.volZStd) *
        gaussLike(absTrendMag, p.trendMagMean, p.trendMagStd);
      if (j === 4) {
        // transition_uncertainty gets likelihood boost when innovation anomaly or cross-signal dispersion surges
        emit *= 0.65 + obsAnomaly * 1.8;
      }
      postHmm[j] = predHmm[j] * Math.max(1e-6, emit);
      postSum += postHmm[j];
    }

    if (postSum > 1e-18) {
      for (let j = 0; j < 5; j++) postHmm[j] /= postSum;
    } else {
      postHmm[4] = 1;
    }
    hmmAlpha = postHmm;

    // Shannon transition/state entropy normalized to [0..1] by ln(5)
    let entropy = 0;
    for (let j = 0; j < 5; j++) {
      if (hmmAlpha[j] > 1e-9) {
        entropy -= hmmAlpha[j] * Math.log(hmmAlpha[j]);
      }
    }
    const normEntropy = clamp01(entropy / Math.log(5));
    // Transition uncertainty prob + entropy blended cleanly
    const hmmTransitionEntropy = clamp01(0.55 * normEntropy + 0.45 * hmmAlpha[4]);

    const hmmProbs: Record<AdaptiveRegimeId, number> = {
      quiet_trend: hmmAlpha[0],
      strong_volatile_trend: hmmAlpha[1],
      calm_range: hmmAlpha[2],
      choppy_high_vol: hmmAlpha[3],
      transition_uncertainty: hmmAlpha[4],
    };

    // Separate Direction vs Volatility probabilities strictly decoupled!
    const rawDir = clamp(
      0.55 * trendScore + 0.30 * clamp(emaFastSlow / 1.2, -1, 1) + 0.15 * (cvdZ !== null ? clamp(cvdZ / 3, -1, 1) : 0),
      -1,
      1
    );
    const bullTendency = Math.max(0, rawDir);
    const bearTendency = Math.max(0, -rawDir);
    const dirStrength = clamp01(Math.abs(rawDir) * (0.5 + 0.5 * (hmmAlpha[0] + hmmAlpha[1])));
    const bullProb = clamp01(bullTendency > 0 ? dirStrength * (0.7 + 0.3 * bullTendency) : (1 - dirStrength) * 0.18);
    const bearProb = clamp01(bearTendency > 0 ? dirStrength * (0.7 + 0.3 * bearTendency) : (1 - dirStrength) * 0.18);
    const neutRaw = Math.max(0.05, 1 - bullProb - bearProb);
    const dirSum = bullProb + bearProb + neutRaw;

    const volatilityExpansionProbability = clamp01(
      0.45 * (hmmAlpha[1] + hmmAlpha[3]) + 0.35 * ewmaVolShiftScore + 0.20 * clamp01((volAxis + 0.4) / 2.2)
    );

    // Dominant triggering detector
    const ranked: Array<[DetectorId, number]> = [
      ['cusum', cusumScore],
      ['bocpd', bocpdChangeProb],
      ['page_hinkley', pageHinkleyScore],
      ['hmm_entropy', hmmTransitionEntropy],
      ['ewma_vol', ewmaVolShiftScore],
    ];
    ranked.sort((a, b) => b[1] - a[1]);

    out[t] = {
      cusumScore,
      cusumRawMax,
      bocpdChangeProb,
      bocpdExpectedRunLength: Number(expectedRunLength.toFixed(2)),
      pageHinkleyScore,
      hmmProbs,
      hmmTransitionEntropy,
      ewmaVolShiftScore,
      volatilityAxisScore: Number(volAxis.toFixed(4)),
      directionAxisScore: Number(rawDir.toFixed(4)),
      volatilityExpansionProbability: Number(volatilityExpansionProbability.toFixed(4)),
      directionalProbs: {
        bull: Number((bullProb / dirSum).toFixed(4)),
        bear: Number((bearProb / dirSum).toFixed(4)),
        neutral: Number((neutRaw / dirSum).toFixed(4)),
      },
      triggeringDetector: ranked[0][0],
    };
  }

  return out;
}
