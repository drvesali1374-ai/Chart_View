import type { Candle } from '../../../types/market';
import type { TrendControlMatch, TrendEvent, TrendFeatureSnapshot } from '../../../types/trendForensics';
import { computeCausalAtrTertiles, getUtcSessionBlock } from '../../research/features';

/**
 * Builds matched non-trend control samples for every Discovery/Validation trend event.
 * Matches on:
 * - Same symbol & timeframe (guaranteed within single dataset series)
 * - Same prior ATR volatility tertile (strictly causal)
 * - Same UTC session block (0..3)
 * - Similar relative volume band
 * - Strictly outside all trend event intervals (with cooldown buffer)
 * - Split-safe (control bar stays inside the same splitSegment as its event)
 */
export function buildMatchedControls(params: {
  runId: string;
  events: TrendEvent[];
  candles: Candle[];
  featureRows: Array<Record<string, number | null>>;
  atrSeries: Array<number | null>;
  discoveryEndIdx: number;
  validationEndIdx: number;
  cooldownBars?: number;
}): {
  controls: TrendControlMatch[];
  controlSnapshots: TrendFeatureSnapshot[];
} {
  const { runId, events, candles, featureRows, atrSeries, discoveryEndIdx, validationEndIdx } = params;
  const n = candles.length;
  const cooldown = params.cooldownBars ?? 8;
  const controls: TrendControlMatch[] = [];
  const controlSnapshots: TrendFeatureSnapshot[] = [];
  if (n < 30 || events.length === 0) return { controls, controlSnapshots };

  // Mark event-occupied bars (including cooldown buffer)
  const blocked = new Uint8Array(n);
  for (const ev of events) {
    const lo = Math.max(0, ev.retrospectiveStartIdx - cooldown);
    const hi = Math.min(n - 1, ev.retrospectiveEndIdx + cooldown);
    for (let i = lo; i <= hi; i++) blocked[i] = 1;
  }

  // Causal ATR tertiles
  const atrTertiles = computeCausalAtrTertiles(atrSeries, 120);
  const tertileNum = (t: string | null | undefined): number =>
    t === 'low' ? 0 : t === 'high' ? 2 : 1;
  const sessionNum = (s: string): number =>
    s === '00-08' ? 0 : s === '08-16' ? 1 : 2;
  const volumeBandAt = (idx: number): number => {
    const vr = featureRows[idx]?.volumeRatio;
    if (vr === null || vr === undefined || !Number.isFinite(vr)) return 1;
    if (vr < 0.75) return 0;
    if (vr > 1.35) return 2;
    return 1;
  };

  // Pre-index candidate control bars (stride 2 for speed on long histories)
  const usedControlBars = new Uint8Array(n);
  const segFor = (idx: number): 'discovery' | 'validation' | 'holdout' => {
    if (idx <= discoveryEndIdx) return 'discovery';
    if (idx <= validationEndIdx) return 'validation';
    return 'holdout';
  };

  const candidatesByKey = new Map<string, number[]>();
  for (let i = 24; i < n - 12; i += 2) {
    if (blocked[i]) continue;
    const tert = tertileNum(atrTertiles[i]);
    const sess = sessionNum(getUtcSessionBlock(candles[i].closeTime));
    const volB = volumeBandAt(i);
    const key = `${segFor(i)}:${tert}:${sess}:${volB}`;
    let list = candidatesByKey.get(key);
    if (!list) {
      list = [];
      candidatesByKey.set(key, list);
    }
    list.push(i);
  }

  for (const ev of events) {
    const refIdx = Math.max(0, ev.retrospectiveStartIdx - 1);
    const tert = tertileNum(atrTertiles[refIdx]);
    const sess = sessionNum(getUtcSessionBlock(candles[refIdx].closeTime));
    const volB = volumeBandAt(refIdx);
    const seg = ev.splitSegment;

    // Exact stratum first, then progressively relax volume band -> session
    const keysToTry = [
      `${seg}:${tert}:${sess}:${volB}`,
      `${seg}:${tert}:${sess}:0`,
      `${seg}:${tert}:${sess}:1`,
      `${seg}:${tert}:${sess}:2`,
      `${seg}:${tert}:0:${volB}`,
      `${seg}:${tert}:1:${volB}`,
      `${seg}:${tert}:2:${volB}`,
      `${seg}:${tert}:3:${volB}`,
    ];

    let bestIdx = -1;
    let bestDist = Infinity;
    const refAtr = featureRows[refIdx]?.atrPct ?? 0;
    const refVol = featureRows[refIdx]?.volumeRatio ?? 1;

    for (let kIdx = 0; kIdx < keysToTry.length; kIdx++) {
      const pool = candidatesByKey.get(keysToTry[kIdx]);
      if (!pool || pool.length === 0) continue;
      const relaxPenalty = kIdx === 0 ? 0 : kIdx <= 3 ? 0.35 : 0.7;
      for (let p = 0; p < pool.length; p++) {
        const cIdx = pool[p];
        if (usedControlBars[cIdx]) continue;
        const cAtr = featureRows[cIdx]?.atrPct ?? 0;
        const cVol = featureRows[cIdx]?.volumeRatio ?? 1;
        const dist =
          Math.abs(cAtr - refAtr) / Math.max(0.05, Math.abs(refAtr)) +
          0.5 * Math.abs(cVol - refVol) +
          relaxPenalty;
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = cIdx;
        }
      }
      if (bestIdx >= 0 && kIdx === 0) break;
    }

    if (bestIdx >= 0) {
      usedControlBars[bestIdx] = 1;
      // Mark narrow local exclusion around used control for independence
      for (let j = Math.max(0, bestIdx - 3); j <= Math.min(n - 1, bestIdx + 3); j++) {
        usedControlBars[j] = 1;
      }
      const feats = featureRows[bestIdx] ?? {};
      let missing = 0;
      for (const v of Object.values(feats)) {
        if (v === null || v === undefined || !Number.isFinite(v)) missing++;
      }
      controls.push({
        eventId: ev.id,
        controlBarIdx: bestIdx,
        controlTimeMs: candles[bestIdx].closeTime,
        direction: ev.direction,
        priorVolTertile: tert,
        utcSessionBlock: sess,
        volumeBand: volB,
        matchDistance: Number(bestDist.toFixed(4)),
        features: { ...feats },
      });
      controlSnapshots.push({
        id: `ctrl_${ev.id}_pre_trend_-1`,
        runId,
        eventId: ev.id,
        isControl: true,
        direction: ev.direction,
        stage: 'pre_trend',
        offsetBars: -1,
        barIdx: bestIdx,
        barTimeMs: candles[bestIdx].openTime,
        observedCloseTimeMs: candles[bestIdx].closeTime,
        features: { ...feats },
        missingFeatureCount: missing,
        splitSegment: seg,
      });
    }
  }

  return { controls, controlSnapshots };
}
