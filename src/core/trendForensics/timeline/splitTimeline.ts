import type { Candle } from '../../../types/market';
import type { ResearchSplit } from '../../../types/research';
import type { SplitRole, SplitTimelineMeta } from '../../../types/trendForensics';

export interface TimelineBar {
  /** Original index inside the closed sorted candle array BEFORE any split slicing/purging. */
  originalBarIndex: number;
  candle: Candle;
  splitRole: SplitRole;
}

export interface SplitTimeline {
  meta: SplitTimelineMeta;
  /** All closed bars up to validationEnd (Holdout NEVER included when excludeHoldout = true). */
  bars: TimelineBar[];
  /** Quick lookup by originalBarIndex -> position in `bars`. */
  posByOriginalIdx: Map<number, number>;
  /** Exact array of roles aligned to `bars`. */
  roles: SplitRole[];
  /** Strictly allowed indices for Discovery training / clustering / feature discovery. */
  discoveryIndices: number[];
  /** Strictly allowed indices for Validation evaluation (excludes Purge & Embargo). */
  validationIndices: number[];
  /** Strictly allowed indices for Final Holdout (empty unless explicitly loaded via Guard). */
  holdoutIndices: number[];
  /** Purged indices between splits to prevent label horizon leakage. */
  purgedIndices: number[];
  /** Embargo indices immediately after Validation/Discovery boundary to prevent rolling feature leakage. */
  embargoIndices: number[];
}

/**
 * Builds a single-source-of-truth SplitTimeline from a saved ResearchSplit.
 *
 * Key invariants:
 * 1. NEVER concatenates Discovery + Validation after dropping Purge Gap.
 * 2. Preserves originalBarIndex and splitRole for every bar.
 * 3. Dynamically derives purge/embargo from labelHorizonBars, featureWindowBars, and sequenceWindowBars.
 * 4. Keeps Holdout completely out of memory unless explicitly passed with `includeHoldout: true`.
 */
export function buildSplitTimeline(params: {
  allCandles: Candle[];
  split: ResearchSplit;
  labelHorizonBars: number;
  featureWindowBars: number;
  sequenceWindowBars: number;
  includeHoldout?: boolean;
}): SplitTimeline {
  const closed = params.allCandles
    .filter((c) => c.status !== 'forming' && Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.openTime - b.openTime);

  const n = closed.length;
  const { split } = params;
  const includeHoldout = params.includeHoldout === true;

  // Locate raw split indices by openTime on the closed timeline
  let discStart = -1;
  let discEnd = -1;
  let valStart = -1;
  let valEnd = -1;
  let holdStart = -1;
  let holdEnd = -1;

  for (let i = 0; i < n; i++) {
    const t = closed[i].openTime;
    if (discStart < 0 && t >= split.discoveryStartMs) discStart = i;
    if (t <= split.discoveryEndMs) discEnd = i;
    if (valStart < 0 && t >= split.validationStartMs) valStart = i;
    if (t <= split.validationEndMs) valEnd = i;
    if (holdStart < 0 && t >= split.holdoutStartMs) holdStart = i;
    if (t <= split.holdoutEndMs) holdEnd = i;
  }

  // Fallback proportions ONLY if timestamps don't overlap (e.g., synthetic tests)
  if (discStart < 0) discStart = 0;
  if (valStart < 0) valStart = Math.max(discStart + 10, Math.floor(n * 0.6));
  if (holdStart < 0) holdStart = Math.max(valStart + 10, Math.floor(n * 0.8));
  if (discEnd < discStart) discEnd = Math.max(discStart, valStart - 1);
  if (valEnd < valStart) valEnd = Math.max(valStart, holdStart - 1);
  if (holdEnd < holdStart) holdEnd = n - 1;

  const basePurge = Math.max(2, split.purgeBars);
  const dynamicPurge = Math.max(basePurge, Math.ceil(params.labelHorizonBars));
  const embargoBars = Math.max(2, Math.ceil(Math.max(params.featureWindowBars, params.sequenceWindowBars) * 0.25));

  const rolesFull: SplitRole[] = new Array(n).fill('purged');

  // Assign Discovery, enforcing dynamic purge before valStart
  const safeDiscEnd = Math.max(discStart, Math.min(discEnd, valStart - 1 - dynamicPurge));
  for (let i = discStart; i <= safeDiscEnd; i++) rolesFull[i] = 'discovery';

  // Embargo immediately after discEnd (within gap or early validation)
  const valEmbargoEnd = Math.min(valEnd, valStart + Math.min(embargoBars, Math.floor((valEnd - valStart) * 0.15)) - 1);
  for (let i = valStart; i <= valEmbargoEnd; i++) {
    rolesFull[i] = 'embargo';
  }

  // Assign Validation, enforcing dynamic purge before holdStart
  const safeValStart = Math.min(valEnd, valEmbargoEnd + 1);
  const safeValEnd = Math.max(safeValStart, Math.min(valEnd, holdStart - 1 - dynamicPurge));
  for (let i = safeValStart; i <= safeValEnd; i++) {
    rolesFull[i] = 'validation';
  }

  // Mark explicit purge bars between Discovery|Validation and Validation|Holdout
  for (let i = safeDiscEnd + 1; i < valStart && i < n; i++) {
    rolesFull[i] = 'purged';
  }
  for (let i = safeValEnd + 1; i < holdStart && i < n; i++) {
    rolesFull[i] = 'purged';
  }

  // Holdout region (strictly locked unless explicitly passed through ResearchDataAccessGuard)
  for (let i = holdStart; i <= holdEnd && i < n; i++) {
    rolesFull[i] = 'holdout';
  }

  const bars: TimelineBar[] = [];
  const roles: SplitRole[] = [];
  const posByOriginalIdx = new Map<number, number>();
  const discoveryIndices: number[] = [];
  const validationIndices: number[] = [];
  const holdoutIndices: number[] = [];
  const purgedIndices: number[] = [];
  const embargoIndices: number[] = [];

  const maxLimit = includeHoldout ? n : Math.min(n, holdStart);
  for (let origIdx = 0; origIdx < maxLimit; origIdx++) {
    const role = rolesFull[origIdx];
    const pos = bars.length;
    bars.push({
      originalBarIndex: origIdx,
      candle: closed[origIdx],
      splitRole: role,
    });
    roles.push(role);
    posByOriginalIdx.set(origIdx, pos);
    if (role === 'discovery') discoveryIndices.push(pos);
    else if (role === 'validation') validationIndices.push(pos);
    else if (role === 'holdout') holdoutIndices.push(pos);
    else if (role === 'purged') purgedIndices.push(pos);
    else if (role === 'embargo') embargoIndices.push(pos);
  }

  const toRange = (arr: number[]): [number, number] =>
    arr.length > 0 ? [arr[0], arr[arr.length - 1]] : [-1, -1];

  const purgedRanges: Array<[number, number]> = [];
  const embargoRanges: Array<[number, number]> = [];
  const pushRuns = (idxs: number[], out: Array<[number, number]>) => {
    if (idxs.length === 0) return;
    let s = idxs[0];
    let p = idxs[0];
    for (let i = 1; i < idxs.length; i++) {
      if (idxs[i] === p + 1) p = idxs[i];
      else {
        out.push([s, p]);
        s = idxs[i];
        p = idxs[i];
      }
    }
    out.push([s, p]);
  };
  pushRuns(purgedIndices, purgedRanges);
  pushRuns(embargoIndices, embargoRanges);

  return {
    meta: {
      splitId: split.id,
      discoveryRange: toRange(discoveryIndices),
      validationRange: toRange(validationIndices),
      holdoutRange: includeHoldout ? toRange(holdoutIndices) : [holdStart, holdEnd],
      purgedRanges,
      embargoRanges,
      purgeBars: dynamicPurge,
      embargoBars,
      labelHorizonBars: params.labelHorizonBars,
      featureWindowBars: params.featureWindowBars,
      sequenceWindowBars: params.sequenceWindowBars,
      totalBars: n,
      hasHoldoutInMemory: includeHoldout,
    },
    bars,
    posByOriginalIdx,
    roles,
    discoveryIndices,
    validationIndices,
    holdoutIndices,
    purgedIndices,
    embargoIndices,
  };
}

/** Checks whether a label horizon [barIdx .. barIdx + horizonBars] crosses outside its own split role. */
export function doesHorizonLeakSplit(
  timeline: SplitTimeline,
  barIdx: number,
  horizonBars: number,
  allowedRole: 'discovery' | 'validation' | 'holdout'
): boolean {
  const endIdx = barIdx + Math.max(0, horizonBars);
  if (endIdx >= timeline.roles.length) return true;
  for (let i = barIdx; i <= endIdx; i++) {
    if (timeline.roles[i] !== allowedRole) return true;
  }
  return false;
}
