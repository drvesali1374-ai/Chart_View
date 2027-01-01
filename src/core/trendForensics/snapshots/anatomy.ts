import type { Candle } from '../../../types/market';
import type { TrendEvent, TrendFeatureSnapshot, TrendStageId } from '../../../types/trendForensics';

function countMissing(features: Record<string, number | null>): number {
  let miss = 0;
  for (const v of Object.values(features)) {
    if (v === null || v === undefined || !Number.isFinite(v)) miss++;
  }
  return miss;
}

/**
 * Slices every consensus TrendEvent into strictly causal 6-stage feature snapshots:
 * 1. pre_trend (configurable offsets e.g. -24, -12, -6, -3, -1 bars BEFORE retrospectiveStart)
 * 2. early_trigger (at firstKnownIdx — earliest causal confirmation)
 * 3. initial_impulse (first ~25% after start, clamped to <= end)
 * 4. trend_development (~55% of trend duration)
 * 5. maturity_exhaustion (~85% of trend duration)
 * 6. termination_reversal (at retrospectiveEndIdx)
 *
 * Pre-trend snapshots strictly observe bars with index < retrospectiveStartIdx so ZERO
 * future trend information can leak into pre-trend features.
 */
export function buildTrendStageSnapshots(params: {
  runId: string;
  events: TrendEvent[];
  candles: Candle[];
  featureRows: Array<Record<string, number | null>>;
  preTrendOffsets: number[];
}): TrendFeatureSnapshot[] {
  const { runId, events, candles, featureRows, preTrendOffsets } = params;
  const snapshots: TrendFeatureSnapshot[] = [];
  const n = candles.length;
  if (n === 0) return snapshots;

  const makeSnap = (
    event: TrendEvent,
    stage: TrendStageId,
    offsetBars: number,
    barIdx: number
  ): TrendFeatureSnapshot | null => {
    if (barIdx < 0 || barIdx >= n) return null;
    const feats = featureRows[barIdx];
    if (!feats) return null;
    return {
      id: `snap_${event.id}_${stage}_${offsetBars}`,
      runId,
      eventId: event.id,
      isControl: false,
      direction: event.direction,
      stage,
      offsetBars,
      barIdx,
      barTimeMs: candles[barIdx].openTime,
      observedCloseTimeMs: candles[barIdx].closeTime,
      features: { ...feats },
      missingFeatureCount: countMissing(feats),
      splitSegment: event.splitSegment,
    };
  };

  for (const ev of events) {
    // 1. Pre-trend causal snapshots (strictly barIdx < retrospectiveStartIdx)
    for (const off of preTrendOffsets) {
      const safeOff = off < 0 ? off : -Math.abs(off || 1);
      const barIdx = ev.retrospectiveStartIdx + safeOff;
      if (barIdx >= 0 && barIdx < ev.retrospectiveStartIdx) {
        const snap = makeSnap(ev, 'pre_trend', safeOff, barIdx);
        if (snap) snapshots.push(snap);
      }
    }

    const dur = Math.max(1, ev.retrospectiveEndIdx - ev.retrospectiveStartIdx);
    // 2. Early trigger (STRICTLY at causal firstKnownIdx — skipped for label-only events!)
    if (ev.firstKnownIdx !== null) {
      const earlySnap = makeSnap(ev, 'early_trigger', ev.firstKnownIdx - ev.retrospectiveStartIdx, ev.firstKnownIdx);
      if (earlySnap) snapshots.push(earlySnap);
    }

    // 3. Initial impulse (~25% of trend)
    const impIdx = Math.min(ev.retrospectiveEndIdx, ev.retrospectiveStartIdx + Math.max(1, Math.round(dur * 0.25)));
    const impSnap = makeSnap(ev, 'initial_impulse', impIdx - ev.retrospectiveStartIdx, impIdx);
    if (impSnap) snapshots.push(impSnap);

    // 4. Trend development (~55% of trend)
    const devIdx = Math.min(ev.retrospectiveEndIdx, ev.retrospectiveStartIdx + Math.max(2, Math.round(dur * 0.55)));
    const devSnap = makeSnap(ev, 'trend_development', devIdx - ev.retrospectiveStartIdx, devIdx);
    if (devSnap) snapshots.push(devSnap);

    // 5. Maturity / exhaustion (~85% of trend)
    const matIdx = Math.min(ev.retrospectiveEndIdx, ev.retrospectiveStartIdx + Math.max(2, Math.round(dur * 0.85)));
    const matSnap = makeSnap(ev, 'maturity_exhaustion', matIdx - ev.retrospectiveStartIdx, matIdx);
    if (matSnap) snapshots.push(matSnap);

    // 6. Termination / reversal
    const termSnap = makeSnap(ev, 'termination_reversal', dur, ev.retrospectiveEndIdx);
    if (termSnap) snapshots.push(termSnap);
  }

  return snapshots;
}
