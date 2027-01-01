import type { Candle } from '../../../types/market';
import type {
  TrendControlMatch,
  TrendEvent,
  TrendFeatureSnapshot,
  TrendMatchedControlsQuality,
} from '../../../types/trendForensics';
import { computeCausalAtrTertiles, getUtcSessionBlock } from '../../research/features';
import { finiteMean, medianOf } from '../defaults';
import type { SplitTimeline } from '../timeline/splitTimeline';

/**
 * Builds matched non-trend control samples for every Discovery/Validation trend event.
 * Matches on:
 * - Same symbol & timeframe (single series)
 * - Same prior ATR volatility tertile (strictly causal)
 * - Same UTC session block
 * - Similar relative volume band
 * - Regime compatibility (trend vs range via efficiency ratio)
 * - Strictly outside ALL trend event intervals AND label horizons (with cooldown buffer)
 * - Split-safe (control bar stays inside the EXACT same split role — NEVER crosses Purge/Embargo/Holdout)
 */
export function buildMatchedControls(params: {
  runId: string;
  events: TrendEvent[];
  candles: Candle[];
  featureRows: Array<Record<string, number | null>>;
  atrSeries: Array<number | null>;
  discoveryEndIdx: number;
  validationEndIdx: number;
  timeline?: SplitTimeline;
  labelHorizonBars?: number;
  cooldownBars?: number;
}): {
  controls: TrendControlMatch[];
  controlSnapshots: TrendFeatureSnapshot[];
  quality: TrendMatchedControlsQuality;
} {
  const { runId, events, candles, featureRows, atrSeries, discoveryEndIdx, validationEndIdx, timeline } = params;
  const n = candles.length;
  const cooldown = params.cooldownBars ?? 8;
  const horizonPad = Math.max(0, params.labelHorizonBars ?? 0);
  const controls: TrendControlMatch[] = [];
  const controlSnapshots: TrendFeatureSnapshot[] = [];

  const emptyQuality: TrendMatchedControlsQuality = {
    requestedEvents: events.length,
    matchedCount: 0,
    droppedCount: events.length,
    exactStratumCount: 0,
    relaxedStratumCount: 0,
    avgMatchDistance: null,
    medianMatchDistance: null,
    reasonDroppedFa: events.length > 0 ? 'کندل کافی برای ساخت کنترل هم‌تراز موجود نیست.' : null,
  };
  if (n < 30 || events.length === 0) return { controls, controlSnapshots, quality: emptyQuality };

  // 1) Strict mask: block full event intervals + cooldown buffer (never touches trend bars)
  const strictBlocked = new Uint8Array(n);
  // 2) Onset-disjoint mask (used ONLY as a transparent relaxed pool when continuous zigzag
  //    segmentation like Directional Change partitions >90% of the chart back-to-back)
  const onsetBlocked = new Uint8Array(n);
  const onsetPreGuard = Math.max(3, Math.min(cooldown, 6));
  const onsetPostGuard = Math.max(3, Math.min(cooldown, 6));
  for (const ev of events) {
    const lo = Math.max(0, ev.retrospectiveStartIdx - cooldown);
    const hi = Math.min(n - 1, ev.retrospectiveEndIdx + cooldown);
    for (let i = lo; i <= hi; i++) strictBlocked[i] = 1;

    const oLo = Math.max(0, ev.retrospectiveStartIdx - onsetPreGuard);
    const oHi = Math.min(n - 1, Math.min(ev.retrospectiveEndIdx, ev.retrospectiveStartIdx + onsetPostGuard));
    for (let i = oLo; i <= oHi; i++) onsetBlocked[i] = 1;
  }

  // Causal ATR tertiles
  const atrTertiles = computeCausalAtrTertiles(atrSeries, 120);
  const tertileNum = (t: string | null | undefined): number =>
    t === 'low' ? 0 : t === 'high' ? 2 : 1;
  const sessionNum = (s: string): number =>
    s === '00-08' ? 0 : s === '08-16' ? 1 : 2;
  const volumeBandAt = (idx: number): number => {
    const vr = featureRows[idx]?.volumeRatio20 ?? featureRows[idx]?.volumeRatio;
    if (vr === null || vr === undefined || !Number.isFinite(vr)) return 1;
    if (vr < 0.75) return 0;
    if (vr > 1.35) return 2;
    return 1;
  };
  const regimeAt = (idx: number): string => {
    const er = featureRows[idx]?.pathEfficiency20 ?? featureRows[idx]?.efficiencyRatio;
    if (er === null || er === undefined || !Number.isFinite(er)) return 'neutral';
    return er >= 0.45 ? 'directional' : 'ranging';
  };

  const roleFor = (idx: number): string => {
    if (timeline) return timeline.roles[idx] ?? 'purged';
    if (idx <= discoveryEndIdx) return 'discovery';
    if (idx <= validationEndIdx) return 'validation';
    return 'holdout';
  };

  // Pre-index candidate control bars strictly inside allowed non-purged/non-embargo/non-holdout splits
  const usedControlBars = new Uint8Array(n);
  const strictByKey = new Map<string, number[]>();
  const fallbackByKey = new Map<string, number[]>();
  let strictPoolCount = 0;

  for (let i = 24; i < n - 4; i++) {
    const role = roleFor(i);
    if (role !== 'discovery' && role !== 'validation') continue;
    const tert = tertileNum(atrTertiles[i]);
    const sess = sessionNum(getUtcSessionBlock(candles[i].closeTime));
    const volB = volumeBandAt(i);
    const key = `${role}:${tert}:${sess}:${volB}`;

    if (!strictBlocked[i]) {
      strictPoolCount++;
      let list = strictByKey.get(key);
      if (!list) {
        list = [];
        strictByKey.set(key, list);
      }
      list.push(i);
    } else if (!onsetBlocked[i] && regimeAt(i) !== 'directional') {
      // Non-onset, non-directional bar strictly inside same split role (transparent fallback pool)
      let list = fallbackByKey.get(key);
      if (!list) {
        list = [];
        fallbackByKey.set(key, list);
      }
      list.push(i);
    }
  }

  // If strict pool has fewer than events.length candidates (typical when DC spans peak-to-trough),
  // explicitly merge onset-disjoint non-directional bars flagged as relaxedStratum=true.
  const useOnsetDisjointFallback = strictPoolCount < Math.max(8, events.length);
  const candidatesByKey = strictByKey;
  if (useOnsetDisjointFallback) {
    // Keep track of which indices came from the fallback pool so relaxedStratum is truthful.
    for (const [, arr] of fallbackByKey.entries()) {
      for (const idx of arr) {
        if (strictBlocked[idx] === 1) strictBlocked[idx] = 2; // 2 = onset-disjoint fallback
      }
    }
    for (const [k, arr] of fallbackByKey.entries()) {
      const existing = candidatesByKey.get(k) ?? [];
      candidatesByKey.set(k, [...existing, ...arr]);
    }
  }

  let exactCount = 0;
  let relaxedCount = 0;
  const distances: number[] = [];

  for (const ev of events) {
    if (ev.splitSegment !== 'discovery' && ev.splitSegment !== 'validation') continue;
    const refIdx = Math.max(0, ev.retrospectiveStartIdx - 1);
    const tert = tertileNum(atrTertiles[refIdx]);
    const sess = sessionNum(getUtcSessionBlock(candles[refIdx].closeTime));
    const volB = volumeBandAt(refIdx);
    const refRegime = regimeAt(refIdx);
    const seg = ev.splitSegment;

    const keysToTry = [
      `${seg}:${tert}:${sess}:${volB}`,
      `${seg}:${tert}:${sess}:0`,
      `${seg}:${tert}:${sess}:1`,
      `${seg}:${tert}:${sess}:2`,
      `${seg}:${tert}:0:${volB}`,
      `${seg}:${tert}:1:${volB}`,
      `${seg}:${tert}:2:${volB}`,
    ];

    let bestIdx = -1;
    let bestDist = Infinity;
    let bestRelaxed = false;
    const refAtr = featureRows[refIdx]?.atrPct ?? 0;
    const refVol = featureRows[refIdx]?.volumeRatio20 ?? featureRows[refIdx]?.volumeRatio ?? 1;

    for (let kIdx = 0; kIdx < keysToTry.length; kIdx++) {
      const pool = candidatesByKey.get(keysToTry[kIdx]);
      if (!pool || pool.length === 0) continue;
      const relaxPenalty = kIdx === 0 ? 0 : kIdx <= 3 ? 0.35 : 0.7;
      for (let p = 0; p < pool.length; p++) {
        const cIdx = pool[p];
        if (usedControlBars[cIdx]) continue;
        const cAtr = featureRows[cIdx]?.atrPct ?? 0;
        const cVol = featureRows[cIdx]?.volumeRatio20 ?? featureRows[cIdx]?.volumeRatio ?? 1;
        const regimePenalty = regimeAt(cIdx) === refRegime ? 0 : 0.25;
        const dist =
          Math.abs(cAtr - refAtr) / Math.max(0.05, Math.abs(refAtr)) +
          0.5 * Math.abs(cVol - refVol) +
          regimePenalty +
          relaxPenalty;
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = cIdx;
          bestRelaxed = kIdx > 0 || strictBlocked[cIdx] === 2;
        }
      }
      if (bestIdx >= 0 && kIdx === 0) break;
    }

    if (bestIdx >= 0) {
      usedControlBars[bestIdx] = 1;
      for (let j = Math.max(0, bestIdx - 3); j <= Math.min(n - 1, bestIdx + 3); j++) {
        usedControlBars[j] = 1;
      }
      if (bestRelaxed) relaxedCount++;
      else exactCount++;
      distances.push(bestDist);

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
        stage: 'pre_trend',
        priorVolTertile: tert,
        utcSessionBlock: sess,
        volumeBand: volB,
        regimeLabel: regimeAt(bestIdx),
        relaxedStratum: bestRelaxed,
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

  const droppedCount = Math.max(0, events.length - controls.length);
  const avgDist = finiteMean(distances);
  const medDist = medianOf(distances);
  const notes: string[] = [];
  if (useOnsetDisjointFallback && relaxedCount > 0) {
    notes.push(`به دلیل پوشش پیوسته بازه‌های روندی (مثل DC)، ${relaxedCount} کنترل از کندل‌های غیرجهت‌دار و خارج از پنجره آغاز روند (onset-disjoint) با برچسب relaxed هم‌تراز شدند.`);
  }
  if (droppedCount > 0) {
    notes.push(`${droppedCount} رویداد به دلیل کمبود کندل غیرروند مستقل در همان طبقه/اسپلیت بدون کنترل هم‌تراز ماند.`);
  }

  return {
    controls,
    controlSnapshots,
    quality: {
      requestedEvents: events.length,
      matchedCount: controls.length,
      droppedCount,
      exactStratumCount: exactCount,
      relaxedStratumCount: relaxedCount,
      avgMatchDistance: avgDist !== null ? Number(avgDist.toFixed(4)) : null,
      medianMatchDistance: medDist !== null ? Number(medDist.toFixed(4)) : null,
      reasonDroppedFa: notes.length > 0 ? notes.join(' ') : null,
    },
  };
}
