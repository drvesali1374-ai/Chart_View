import type { TimeframeId } from '../src/types/market';
import type { AccessScope } from '../src/types/trendForensics';
import { aggregateCandles } from '../src/core/timeframes';
import { computePredictionMetrics, resolveSinglePrediction } from '../src/core/trendForensics/resolver/outcomeResolver';
import { getDataset, loadCandles } from './storage';
import { guardResearchCandlesAccess } from './researchDataAccessGuard';
import {
  commitResolvedOutcomes,
  listAllPendingTrendPredictions,
  listTrendEvents,
  listTrendOutcomes,
  listTrendPredictions,
  saveTrendModelMetrics,
} from './trendForensicsStore';

export interface ResolvePendingOptions {
  datasetId?: string;
  /** Mandatory explicit AccessScope — prevents accidental Holdout leakage by callers. */
  scope: AccessScope;
  allowHoldoutGate?: boolean;
  modelId?: string | null;
  modelVersion?: number | null;
  modelFingerprint?: string | null;
}

/**
 * Idempotent server-side Outcome Resolver runner guarded by ResearchDataAccessGuard.
 * - Research calls MUST use scope 'discovery_and_validation' (Holdout-dependent predictions remain PENDING).
 * - Ingestion/startup calls MUST use scope 'live_forward' (only genuinely post-holdout live bars allowed).
 * - Final Holdout evaluation MUST use scope 'final_holdout_evaluation' with frozen model fingerprint.
 */
export function resolvePendingTrendPredictionsForDataset(opts: ResolvePendingOptions): {
  checkedCount: number;
  resolvedCount: number;
  skippedByHoldoutCount: number;
  updatedModelsCount: number;
} {
  const pending = listAllPendingTrendPredictions(opts.datasetId);
  if (pending.length === 0) {
    return { checkedCount: 0, resolvedCount: 0, skippedByHoldoutCount: 0, updatedModelsCount: 0 };
  }

  // Group pending predictions by datasetId + timeframe
  const groups = new Map<string, typeof pending>();
  for (const p of pending) {
    const key = `${p.datasetId}::${p.timeframe}`;
    const list = groups.get(key) ?? [];
    list.push(p);
    groups.set(key, list);
  }

  let totalResolved = 0;
  let skippedByHoldoutCount = 0;
  const touchedModels = new Set<string>();

  for (const [, list] of groups.entries()) {
    const { datasetId: dsId, timeframe } = list[0];
    const ds = getDataset(dsId);
    if (!ds) continue;
    const base = loadCandles(dsId);
    if (base.length < 10) continue;
    const fullSeries =
      timeframe === ds.baseTimeframe
        ? base
        : aggregateCandles(base, ds.baseTimeframe, timeframe as TimeframeId);

    const guarded = guardResearchCandlesAccess({
      datasetId: dsId,
      timeframe: timeframe as TimeframeId,
      allCandles: fullSeries,
      scope: opts.scope,
      action: 'resolve_pending_predictions',
      allowHoldoutGate: opts.allowHoldoutGate,
      modelId: opts.modelId,
      modelVersion: opts.modelVersion,
      modelFingerprint: opts.modelFingerprint,
    });

    const events = listTrendEvents({ datasetId: dsId, limit: 500 });
    const existingOutcomes = new Map(
      listTrendOutcomes(list.map((p) => p.id)).map((o) => [o.predictionId, o])
    );

    const newOutcomes = [];
    for (const pred of list) {
      // Never allow non-holdout scopes to resolve predictions whose window enters Frozen Holdout
      if (opts.scope === 'discovery_and_validation' && pred.expiresAtMs >= guarded.holdoutCutoffMs) {
        skippedByHoldoutCount++;
        continue;
      }
      if (opts.scope === 'live_forward' && pred.triggerTimeMs < guarded.split.holdoutEndMs) {
        // Historical pending predictions inside Discovery/Validation/Holdout must not be touched by live_forward hook
        skippedByHoldoutCount++;
        continue;
      }
      if (guarded.candles.length < 2) {
        skippedByHoldoutCount++;
        continue;
      }

      const resolved = resolveSinglePrediction({
        prediction: pred,
        existingOutcome: existingOutcomes.get(pred.id) ?? null,
        candles: guarded.candles,
        realEvents: events,
        ambiguousPolicy: 'AMBIGUOUS',
      });
      if (resolved && !existingOutcomes.has(pred.id)) {
        newOutcomes.push(resolved);
        touchedModels.add(`${pred.modelId}::${pred.modelVersion}::${dsId}::${timeframe}`);
      }
    }

    if (newOutcomes.length > 0) {
      totalResolved += commitResolvedOutcomes(newOutcomes);
    }
  }

  // Refresh live_ledger metrics using ACTUAL closed candle count (never stale ds.candleCount metadata!)
  for (const key of touchedModels) {
    const [modelId, verStr, dsId, tf] = key.split('::');
    const ds = getDataset(dsId);
    if (!ds) continue;
    const base = loadCandles(dsId);
    const closedSeries =
      tf === ds.baseTimeframe
        ? base.filter((c) => c.status !== 'forming')
        : aggregateCandles(base, ds.baseTimeframe, tf as TimeframeId).filter((c) => c.status !== 'forming');
    const guarded = guardResearchCandlesAccess({
      datasetId: dsId,
      timeframe: tf as TimeframeId,
      allCandles: closedSeries,
      scope: opts.scope === 'final_holdout_evaluation' ? 'discovery_and_validation' : opts.scope,
      action: 'refresh_prediction_metrics',
    });

    const preds = listTrendPredictions({ datasetId: dsId, modelId, limit: 2000 }).filter(
      (p) => p.modelVersion === Number(verStr) && p.evaluationScope !== 'final_holdout'
    );
    const outs = new Map(listTrendOutcomes(preds.map((p) => p.id)).map((o) => [o.predictionId, o]));
    const events = listTrendEvents({ datasetId: dsId, limit: 500 });
    const met = computePredictionMetrics({
      modelId,
      modelVersion: Number(verStr),
      datasetId: dsId,
      symbol: ds.symbol,
      timeframe: tf as TimeframeId,
      splitSegment: opts.scope === 'live_forward' ? 'live_ledger' : 'validation',
      transferMode: preds[0]?.transferMode ?? 'zero_shot',
      predictions: preds,
      outcomesByPredictionId: outs,
      realEvents: events,
      totalBarsInWindow: Math.max(1, opts.scope === 'live_forward' ? guarded.candles.length : closedSeries.length - guarded.holdoutLockedBars),
    });
    saveTrendModelMetrics(met);
  }

  return {
    checkedCount: pending.length,
    resolvedCount: totalResolved,
    skippedByHoldoutCount,
    updatedModelsCount: touchedModels.size,
  };
}
