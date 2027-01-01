import type { TimeframeId } from '../src/types/market';
import { aggregateCandles } from '../src/core/timeframes';
import { computePredictionMetrics, resolveSinglePrediction } from '../src/core/trendForensics/resolver/outcomeResolver';
import { getDataset, loadCandles } from './storage';
import {
  commitResolvedOutcomes,
  listTrendEvents,
  listTrendOutcomes,
  listTrendPredictions,
  saveTrendModelMetrics,
} from './trendForensicsStore';

/**
 * Idempotent server-side Outcome Resolver runner.
 * Safe to invoke after every candle ingestion batch AND on server restart.
 */
export function resolvePendingTrendPredictionsForDataset(datasetId?: string): {
  checkedCount: number;
  resolvedCount: number;
  updatedModelsCount: number;
} {
  const pending = listTrendPredictions({ datasetId, status: 'PENDING', limit: 500 });
  if (pending.length === 0) {
    return { checkedCount: 0, resolvedCount: 0, updatedModelsCount: 0 };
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
  const touchedModels = new Set<string>();

  for (const [, list] of groups.entries()) {
    const { datasetId: dsId, timeframe } = list[0];
    const ds = getDataset(dsId);
    if (!ds) continue;
    const base = loadCandles(dsId);
    if (base.length < 10) continue;
    const series =
      timeframe === ds.baseTimeframe
        ? base
        : aggregateCandles(base, ds.baseTimeframe, timeframe as TimeframeId);
    const events = listTrendEvents({ datasetId: dsId, limit: 300 });
    const existingOutcomes = new Map(
      listTrendOutcomes(list.map((p) => p.id)).map((o) => [o.predictionId, o])
    );

    const newOutcomes = [];
    for (const pred of list) {
      const resolved = resolveSinglePrediction({
        prediction: pred,
        existingOutcome: existingOutcomes.get(pred.id) ?? null,
        candles: series,
        realEvents: events,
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

  // Refresh live_ledger metrics for any model that just resolved predictions
  for (const key of touchedModels) {
    const [modelId, verStr, dsId, tf] = key.split('::');
    const ds = getDataset(dsId);
    if (!ds) continue;
    const preds = listTrendPredictions({ datasetId: dsId, modelId, limit: 500 }).filter(
      (p) => p.modelVersion === Number(verStr)
    );
    const outs = new Map(listTrendOutcomes(preds.map((p) => p.id)).map((o) => [o.predictionId, o]));
    const events = listTrendEvents({ datasetId: dsId, limit: 300 });
    const met = computePredictionMetrics({
      modelId,
      modelVersion: Number(verStr),
      datasetId: dsId,
      symbol: ds.symbol,
      timeframe: tf as TimeframeId,
      splitSegment: 'live_ledger',
      transferMode: preds[0]?.transferMode ?? 'zero_shot',
      predictions: preds,
      outcomesByPredictionId: outs,
      realEvents: events,
      totalBarsInWindow: Math.max(1, ds.candleCount),
    });
    saveTrendModelMetrics(met);
  }

  return {
    checkedCount: pending.length,
    resolvedCount: totalResolved,
    updatedModelsCount: touchedModels.size,
  };
}
