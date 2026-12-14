import type { Candle, MarketType, TimeframeId } from '../../types/market';
import type {
  BacktestAccountConfig,
  StrategyAnalyticsSummary,
} from '../../types/strategy';
import { executeRegisteredStrategy } from './registry';

export type OptimizationMetricKey =
  | 'netProfitPercent'
  | 'profitFactor'
  | 'returnOverMaxDrawdown'
  | 'winRate'
  | 'cycleSuccessRate'
  | 'expectancyPerTrade';

export interface SweepCandidateResult {
  id: string;
  param1Key: string;
  param1Value: number;
  param2Key?: string;
  param2Value?: number;
  params: Record<string, unknown>;
  summary: StrategyAnalyticsSummary;
  score: number;
}

export interface WalkForwardWindowResult {
  windowIndex: number;
  label: string;
  startTimeMs: number;
  endTimeMs: number;
  candlesCount: number;
  summary: StrategyAnalyticsSummary;
}

export function extractObjectiveScore(
  summary: StrategyAnalyticsSummary,
  metric: OptimizationMetricKey
): number {
  const val = summary[metric];
  if (typeof val !== 'number') return 0;
  if (!Number.isFinite(val)) {
    return val > 0 ? 999 : -999;
  }
  return val;
}

export function buildNumericSweepRange(min: number, max: number, step: number, maxPoints = 12): number[] {
  if (step <= 0 || max < min) return [min];
  const values: number[] = [];
  for (let v = min; v <= max + step * 1e-6 && values.length < maxPoints; v += step) {
    values.push(Number(v.toFixed(4)));
  }
  if (values.length === 0) values.push(min);
  return values;
}

export async function runParameterSweepAsync(input: {
  strategyId: string;
  datasetId: string;
  symbol: string;
  exchange: string;
  marketType: MarketType;
  timeframe: TimeframeId;
  candles: Candle[];
  auxCandles?: Candle[];
  baseParams: Record<string, unknown>;
  account: BacktestAccountConfig;
  param1Key: string;
  param1Values: number[];
  param2Key?: string;
  param2Values?: number[];
  objective: OptimizationMetricKey;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}): Promise<SweepCandidateResult[]> {
  const p2Vals =
    input.param2Key && input.param2Values && input.param2Values.length > 0
      ? input.param2Values
      : [undefined];

  const combos: Array<{ v1: number; v2?: number }> = [];
  for (const v1 of input.param1Values) {
    for (const v2 of p2Vals) {
      combos.push({ v1, v2 });
    }
  }

  const results: SweepCandidateResult[] = [];
  const total = combos.length;

  for (let i = 0; i < combos.length; i++) {
    if (input.signal?.aborted) break;
    const { v1, v2 } = combos[i];
    const params: Record<string, unknown> = {
      ...input.baseParams,
      [input.param1Key]: v1,
    };
    if (input.param2Key && v2 !== undefined) {
      params[input.param2Key] = v2;
    }

    // Ensure maxBars >= minBars sanity when strategy uses trend length bounds
    if (params.minBars !== undefined && params.maxBars !== undefined) {
      const minB = Number(params.minBars);
      const maxB = Number(params.maxBars);
      if (Number.isFinite(minB) && Number.isFinite(maxB) && maxB < minB) continue;
    }

    const bt = executeRegisteredStrategy({
      strategyId: input.strategyId,
      datasetId: input.datasetId,
      symbol: input.symbol,
      exchange: input.exchange,
      marketType: input.marketType,
      timeframe: input.timeframe,
      candles: input.candles,
      auxCandles: input.auxCandles,
      params,
      account: input.account,
    });

    results.push({
      id: `opt_${i}_${v1}_${v2 ?? 'none'}`,
      param1Key: input.param1Key,
      param1Value: v1,
      param2Key: input.param2Key,
      param2Value: v2,
      params,
      summary: bt.summary,
      score: extractObjectiveScore(bt.summary, input.objective),
    });

    if (input.onProgress) input.onProgress(i + 1, total);

    // Yield every 4 evaluations so browser UI stays smooth
    if (i % 4 === 3) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  return results.sort((a, b) => b.score - a.score);
}

export function runWalkForwardStability(input: {
  strategyId: string;
  datasetId: string;
  symbol: string;
  exchange: string;
  marketType: MarketType;
  timeframe: TimeframeId;
  candles: Candle[];
  auxCandles?: Candle[];
  params: Record<string, unknown>;
  account: BacktestAccountConfig;
  segmentsCount?: number;
}): WalkForwardWindowResult[] {
  const count = Math.max(2, Math.min(6, input.segmentsCount ?? 4));
  if (input.candles.length < count * 15) return [];

  const chunkSize = Math.floor(input.candles.length / count);
  const windows: WalkForwardWindowResult[] = [];

  for (let i = 0; i < count; i++) {
    const startIdx = i * chunkSize;
    const endIdx = i === count - 1 ? input.candles.length : (i + 1) * chunkSize;
    const slice = input.candles.slice(startIdx, endIdx);
    if (slice.length === 0) continue;

    const sliceStart = slice[0].openTime;
    const sliceEnd = slice[slice.length - 1].closeTime;
    const auxSlice = input.auxCandles
      ? input.auxCandles.filter((c) => c.openTime >= sliceStart && c.closeTime <= sliceEnd)
      : undefined;

    const bt = executeRegisteredStrategy({
      strategyId: input.strategyId,
      datasetId: input.datasetId,
      symbol: input.symbol,
      exchange: input.exchange,
      marketType: input.marketType,
      timeframe: input.timeframe,
      candles: slice,
      auxCandles: auxSlice,
      params: input.params,
      account: input.account,
    });

    windows.push({
      windowIndex: i + 1,
      label: `بازه ${i + 1} از ${count}`,
      startTimeMs: sliceStart,
      endTimeMs: sliceEnd,
      candlesCount: slice.length,
      summary: bt.summary,
    });
  }

  return windows;
}
