import type { Candle, MarketType, StrategyOverlayDataset, TimeframeId } from '../../types/market';
import type {
  BacktestAccountConfig,
  StrategyBacktestResult,
  StrategyDefinition,
} from '../../types/strategy';
import { trendStagedStrategyDefinition } from './trendStagedStrategy';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const STRATEGY_REGISTRY: Array<StrategyDefinition<any>> = [
  trendStagedStrategyDefinition,
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function listRegisteredStrategies(): Array<StrategyDefinition<any>> {
  return STRATEGY_REGISTRY;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getStrategyDefinition(id: string): StrategyDefinition<any> {
  return STRATEGY_REGISTRY.find((s) => s.id === id) ?? STRATEGY_REGISTRY[0];
}

export function executeRegisteredStrategy(input: {
  strategyId: string;
  datasetId: string;
  symbol: string;
  exchange: string;
  marketType: MarketType;
  timeframe: TimeframeId;
  candles: Candle[];
  params: Record<string, unknown>;
  account: BacktestAccountConfig;
}): StrategyBacktestResult {
  const def = getStrategyDefinition(input.strategyId);
  return def.runBacktest({
    ...input,
    params: { ...def.defaultParams, ...input.params },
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
  }
): StrategyOverlayDataset {
  return {
    strategyId: result.strategyId,
    strategyName: result.strategyName,
    color: '#38bdf8',
    visible: options?.visible ?? true,
    highlightedCycleId: options?.highlightedCycleId ?? null,
    visibility: {
      showTrends: options?.showTrends ?? true,
      showDecisionCandles: options?.showDecisionCandles ?? true,
      showPositions: options?.showPositions ?? true,
      showTpSl: options?.showTpSl ?? true,
    },
    trends: result.trends,
    decisionCandles: result.decisionMarkers,
    signals: result.trades.map((t) => ({
      id: `sig_${t.id}`,
      strategyId: result.strategyId,
      strategyName: result.strategyName,
      symbol: result.symbol,
      sourceTimeframe: result.timeframe,
      direction: t.direction,
      signalTimeMs: t.signalTimeMs,
      signalPrice: t.entryPrice,
      label: `P${t.positionNumber}`,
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
              : 'open',
      pnlPercent: t.pnlPercentOnEquity,
      pnlValue: t.netPnl,
      qty: t.qty,
      cycleId: t.cycleId,
      positionNumber: t.positionNumber,
      exitReason: t.exitReason,
    })),
  };
}
