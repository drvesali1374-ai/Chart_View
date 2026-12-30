import type { Candle, MarketType, StrategyOverlayDataset, TimeframeId } from '../../types/market';
import type { PromotedStrategy } from '../../types/discovery';
import type {
  BacktestAccountConfig,
  StrategyBacktestResult,
  StrategyDefinition,
} from '../../types/strategy';
import {
  mergeTrendStagedParams,
  trendStagedStrategyDefinition,
} from './trendStagedStrategy';
import {
  fakeBreakoutStrategyDefinition,
  mergeFakeBreakoutParams,
} from './fakeBreakoutStrategy';
import { createPromotedStrategyDefinition } from './promotedAdapter';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const BUILTIN_STRATEGIES: Array<StrategyDefinition<any>> = [
  trendStagedStrategyDefinition,
  fakeBreakoutStrategyDefinition,
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const PROMOTED_STRATEGIES = new Map<string, StrategyDefinition<any>>();

export function syncPromotedStrategies(promotedList: PromotedStrategy[]): void {
  PROMOTED_STRATEGIES.clear();
  for (const p of promotedList) {
    if (p.status === 'archived') continue;
    const def = createPromotedStrategyDefinition(p);
    PROMOTED_STRATEGIES.set(def.id, def);
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function registerPromotedStrategy(promoted: PromotedStrategy): StrategyDefinition<any> {
  const def = createPromotedStrategyDefinition(promoted);
  PROMOTED_STRATEGIES.set(def.id, def);
  return def;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function listRegisteredStrategies(): Array<StrategyDefinition<any>> {
  return [...BUILTIN_STRATEGIES, ...PROMOTED_STRATEGIES.values()];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getStrategyDefinition(id: string): StrategyDefinition<any> {
  const normalizedPromId = id.startsWith('promoted_') ? id : `promoted_${id}`;
  return (
    BUILTIN_STRATEGIES.find((s) => s.id === id) ??
    PROMOTED_STRATEGIES.get(id) ??
    PROMOTED_STRATEGIES.get(normalizedPromId) ??
    BUILTIN_STRATEGIES[0]
  );
}

export function executeRegisteredStrategy(input: {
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
}): StrategyBacktestResult {
  const def = getStrategyDefinition(input.strategyId);
  const resolvedParams =
    def.id === 'fake_breakout_v1'
      ? mergeFakeBreakoutParams(input.params)
      : def.id === 'trend_staged_v1'
        ? mergeTrendStagedParams(input.params)
        : { ...def.defaultParams, ...input.params };
  return def.runBacktest({
    ...input,
    params: resolvedParams,
  });
}

export function backtestResultToOverlayDataset(
  result: StrategyBacktestResult,
  options?: {
    visible?: boolean;
    highlightedCycleId?: string | null;
    showTrends?: boolean;
    showDecisionCandles?: boolean;
    showPositions?: boolean;
    showTpSl?: boolean;
    showDailyLevels?: boolean;
    showKeyLevels?: boolean;
    showBreaks?: boolean;
    showRecoveriesAndFilters?: boolean;
    showAuxSignals?: boolean;
    showAuxExits?: boolean;
  }
): StrategyOverlayDataset {
  const isFakeBreakout = result.strategyId === 'fake_breakout_v1';
  const isPromoted = result.strategyId.startsWith('promoted_');
  const hasMultiStageFakeBreakout =
    isFakeBreakout && result.trades.some((t) => (t.positionNumber ?? 1) > 1);
  return {
    strategyId: result.strategyId,
    strategyName: result.strategyName,
    color: isPromoted ? '#10b981' : isFakeBreakout ? '#f59e0b' : '#38bdf8',
    visible: options?.visible ?? true,
    highlightedCycleId: options?.highlightedCycleId ?? null,
    visibility: {
      showTrends: options?.showTrends ?? !isPromoted,
      showDecisionCandles: options?.showDecisionCandles ?? !isPromoted,
      showPositions: options?.showPositions ?? true,
      showTpSl: options?.showTpSl ?? true,
      showDailyLevels: options?.showDailyLevels ?? true,
      showKeyLevels: options?.showKeyLevels ?? true,
      showBreaks: options?.showBreaks ?? true,
      showRecoveriesAndFilters: options?.showRecoveriesAndFilters ?? true,
      showAuxSignals: options?.showAuxSignals ?? true,
      showAuxExits: options?.showAuxExits ?? true,
    },
    trends: result.trends,
    decisionCandles: result.decisionMarkers,
    dailyLevels: result.dailyLevels,
    keyLevels: result.keyLevels,
    breakEvents: result.breakEvents,
    auxSignals: result.auxSignals,
    signals: result.trades.map((t) => ({
      id: `sig_${t.id}`,
      strategyId: result.strategyId,
      strategyName: result.strategyName,
      symbol: result.symbol,
      sourceTimeframe: result.timeframe,
      direction: t.direction,
      signalTimeMs: t.signalTimeMs,
      signalPrice: t.signalPrice ?? t.entryPrice,
      executionFillPrice: t.entryPrice,
      tpPrice: t.tpPrice,
      slPrice: t.slPrice,
      label: isPromoted
        ? t.direction === 'long'
          ? 'P-L'
          : 'P-S'
        : isFakeBreakout
        ? hasMultiStageFakeBreakout
          ? `P${t.positionNumber}·${t.direction === 'long' ? 'L' : 'S'}`
          : t.direction === 'long'
            ? 'FB-L'
            : 'FB-S'
        : `P${t.positionNumber}`,
      cycleId: t.cycleId,
      positionNumber: t.positionNumber,
    })),
    trades: result.trades.map((t) => ({
      id: t.id,
      strategyId: result.strategyId,
      strategyName: result.strategyName,
      symbol: result.symbol,
      sourceTimeframe: result.timeframe,
      direction: t.direction,
      signalTimeMs: t.signalTimeMs,
      entryTimeMs: t.entryTimeMs,
      entryPrice: t.entryPrice,
      exitTimeMs: t.exitTimeMs,
      exitPrice: t.exitPrice,
      takeProfit: t.tpPrice,
      stopLoss: t.slPrice,
      status:
        t.exitReason === 'tp'
          ? 'closed_tp'
          : t.exitReason === 'sl'
            ? 'closed_sl'
            : t.exitReason === 'reversed_by_cycle'
              ? 'closed_reversed'
              : t.exitReason === 'aux_fake_breakout'
                ? 'closed_aux'
                : 'open',
      pnlPercent: t.pnlPercentOnEquity,
      pnlValue: t.netPnl,
      qty: t.qty,
      cycleId: t.cycleId,
      positionNumber: t.positionNumber,
      exitReason: t.exitReason,
      entryTriggerReason: t.entryTriggerReason,
      tpSource: t.tpSource,
      slSource: t.slSource,
      auxExitTimeMs: t.auxExitDetails?.auxExecutionTimeMs,
      auxSignalCloseTimeMs: t.auxExitDetails?.auxSignalCloseTimeMs,
      auxSignalPrice: t.auxExitDetails?.auxSignalPrice,
      auxTimeframe: t.auxExitDetails?.auxTimeframe,
      auxSignalDirection: t.auxExitDetails?.auxSignalDirection,
    })),
  };
}
