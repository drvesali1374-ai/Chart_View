import type { Candle, MarketType, TimeframeId } from '../../../types/market';
import type {
  AdaptivePoolStrategyMeta,
  ShadowStrategySeries,
  ShadowTradeRecord,
  StrategyBenchmarkMetrics,
} from '../../../types/adaptive';
import type { BacktestAccountConfig, StrategyBacktestResult } from '../../../types/strategy';
import { executeAdaptivePoolStrategy } from '../strategies/benchmarkStrategies';

export function computeBenchmarkMetricsFromSeries(input: {
  id: string;
  labelFa: string;
  kind: StrategyBenchmarkMetrics['kind'];
  barReturnsPct: number[];
  equityCurve: number[];
  exposuresPct?: number[];
  turnoversPct?: number[];
  turnoverCostsPct?: number[];
  closedTrades: Array<{ netPnlPct: number; rMultiple: number }>;
  timeframe: TimeframeId;
  initialCapital: number;
  pnlContributionByStrategy?: Record<string, number>;
}): StrategyBenchmarkMetrics {
  const n = input.barReturnsPct.length;
  const endEq = input.equityCurve[input.equityCurve.length - 1] ?? input.initialCapital;
  const netReturnPct = ((endEq - input.initialCapital) / Math.max(1e-6, input.initialCapital)) * 100;

  let peak = input.initialCapital;
  let maxDd = 0;
  let curDdDur = 0;
  let maxDdDur = 0;
  for (const eq of input.equityCurve) {
    if (eq >= peak) {
      peak = eq;
      curDdDur = 0;
    } else {
      curDdDur++;
      if (curDdDur > maxDdDur) maxDdDur = curDdDur;
      const dd = ((peak - eq) / Math.max(1e-6, peak)) * 100;
      if (dd > maxDd) maxDd = dd;
    }
  }

  let grossPos = 0;
  let grossNeg = 0;
  let wins = 0;
  let sumR = 0;
  let sumPct = 0;
  for (const tr of input.closedTrades) {
    sumPct += tr.netPnlPct;
    sumR += tr.rMultiple;
    if (tr.netPnlPct > 0) {
      wins++;
      grossPos += tr.netPnlPct;
    } else if (tr.netPnlPct < 0) {
      grossNeg += Math.abs(tr.netPnlPct);
    }
  }

  const tc = input.closedTrades.length;
  const pf = grossNeg > 1e-8 ? grossPos / grossNeg : grossPos > 0 ? 5.0 : 0;
  const winRatePct = tc > 0 ? (wins / tc) * 100 : 0;
  const expectancyPct = tc > 0 ? sumPct / tc : 0;
  const expectancyR = tc > 0 ? sumR / tc : 0;

  // Annualization scaling factor from timeframe
  const barsPerYear =
    input.timeframe === '1m'
      ? 525_600
      : input.timeframe === '5m'
        ? 105_120
        : input.timeframe === '15m'
          ? 35_040
          : input.timeframe === '1h'
            ? 8_760
            : input.timeframe === '4h'
              ? 2_190
              : 365;
  const barsPerDay = Math.max(1, barsPerYear / 365);

  const meanBar = n > 0 ? input.barReturnsPct.reduce((s, v) => s + v, 0) / n : 0;
  let varBar = 0;
  let downSq = 0;
  let downCnt = 0;
  for (const r of input.barReturnsPct) {
    const d = r - meanBar;
    varBar += d * d;
    if (r < 0) {
      downSq += r * r;
      downCnt++;
    }
  }
  const stdBar = n > 1 ? Math.sqrt(varBar / (n - 1)) : 0;
  const downDev = downCnt > 1 ? Math.sqrt(downSq / downCnt) : stdBar;
  const annScale = Math.sqrt(barsPerYear);
  const sharpe = stdBar > 1e-8 ? Math.max(-10, Math.min(12, (meanBar / stdBar) * annScale)) : 0;
  const sortino = downDev > 1e-8 ? Math.max(-10, Math.min(15, (meanBar / downDev) * annScale)) : 0;

  const avgExposure =
    input.exposuresPct && input.exposuresPct.length > 0
      ? input.exposuresPct.reduce((s, v) => s + v, 0) / input.exposuresPct.length
      : 45;
  const totalTurn = input.turnoversPct ? input.turnoversPct.reduce((s, v) => s + v, 0) : 0;
  const days = Math.max(1, n / barsPerDay);
  const totalTurnCost = input.turnoverCostsPct ? input.turnoverCostsPct.reduce((s, v) => s + v, 0) : 0;

  return {
    id: input.id,
    labelFa: input.labelFa,
    kind: input.kind,
    netReturnPct: Number(netReturnPct.toFixed(2)),
    profitFactor: Number(Math.min(20, pf).toFixed(2)),
    winRatePct: Number(winRatePct.toFixed(1)),
    expectancyPct: Number(expectancyPct.toFixed(3)),
    expectancyR: Number(expectancyR.toFixed(3)),
    sharpeRatio: Number(sharpe.toFixed(2)),
    sortinoRatio: Number(sortino.toFixed(2)),
    maxDrawdownPct: Number(maxDd.toFixed(2)),
    maxDdDurationBars: maxDdDur,
    returnOverMaxDd: Number((netReturnPct / Math.max(0.5, maxDd)).toFixed(2)),
    avgTurnoverPctPerDay: Number((totalTurn / days).toFixed(2)),
    totalTurnoverCostPct: Number(totalTurnCost.toFixed(3)),
    avgExposurePct: Number(avgExposure.toFixed(1)),
    avgCashPct: Number(Math.max(0, 100 - avgExposure).toFixed(1)),
    tradeCount: tc,
    pnlContributionByStrategy: input.pnlContributionByStrategy,
  };
}

function convertBacktestToShadowSeries(
  meta: AdaptivePoolStrategyMeta,
  result: StrategyBacktestResult,
  candles: Candle[],
  initialCapital: number
): ShadowStrategySeries {
  const n = candles.length;
  const barDirection = new Int8Array(n);
  const barNotionalRatio = new Array<number>(n).fill(0);
  const barNetReturnPct = new Array<number>(n).fill(0);
  const equityCurve = new Array<number>(n).fill(initialCapital);

  // Map backtest equity curve cleanly across candle indices
  let lastEq = initialCapital;
  for (let i = 0; i < n; i++) {
    const pt = result.equityCurve[i];
    const eq = pt && Number.isFinite(pt.equity) && pt.equity > 0 ? pt.equity : lastEq;
    equityCurve[i] = eq;
    barNetReturnPct[i] = i === 0 || lastEq <= 0 ? 0 : ((eq - lastEq) / lastEq) * 100;
    lastEq = eq;
  }

  // Reconstruct instantaneous per-bar direction & notional ratio from trades strictly across [entryBarIdx..exitBarIdx]
  for (const tr of result.trades) {
    const startBar = Math.max(0, Math.min(n - 1, tr.entryBarIdx));
    const endBar = Math.max(startBar, Math.min(n - 1, tr.exitBarIdx ?? n - 1));
    const dir = tr.direction === 'long' ? 1 : -1;
    for (let b = startBar; b <= endBar; b++) {
      barDirection[b] = dir;
      const eq = Math.max(1, equityCurve[b]);
      barNotionalRatio[b] = Math.min(1.5, barNotionalRatio[b] + Math.max(0, tr.notionalValue) / eq);
    }
  }

  const shadowTrades: ShadowTradeRecord[] = result.trades
    .filter((t) => t.exitBarIdx !== undefined && t.exitPrice !== undefined && t.exitReason !== 'open')
    .map((t) => {
      const stopDist = Math.abs(t.entryPrice - (t.slPrice || t.entryPrice * 0.99));
      const riskUsd =
        stopDist > 1e-8 && t.qty > 0
          ? stopDist * t.qty
          : Math.max(1e-6, t.notionalValue * 0.0085);
      const rMult = t.netPnl / riskUsd;
      const eqBase = Math.max(1, t.equityAtDecision || initialCapital);
      return {
        id: t.id,
        strategyId: meta.strategyId,
        direction: t.direction,
        signalBarIndex: Math.max(0, t.signalBarIdx),
        entryBarIndex: Math.max(0, t.entryBarIdx),
        exitBarIndex: Math.max(0, Math.min(n - 1, t.exitBarIdx!)),
        signalTimeMs: t.signalTimeMs,
        entryTimeMs: t.entryTimeMs,
        exitTimeMs: t.exitTimeMs!,
        entryPrice: t.entryPrice,
        exitPrice: t.exitPrice!,
        tpPrice: t.tpPrice ?? null,
        slPrice: t.slPrice ?? null,
        exitReason: t.exitReason,
        grossPnlPct: (t.grossPnl / eqBase) * 100,
        costPct: (t.commissionPaid / eqBase) * 100,
        netPnlPct: (t.netPnl / eqBase) * 100,
        rMultiple: Number(Math.max(-8, Math.min(12, rMult)).toFixed(3)),
        notionalRatio: Math.min(1.5, Math.max(0, t.notionalValue) / eqBase),
      };
    });

  const exposuresPct = barNotionalRatio.map((r) => Math.min(120, r * 100));
  const summary = computeBenchmarkMetricsFromSeries({
    id: meta.strategyId,
    labelFa: meta.strategyName,
    kind: 'standalone',
    barReturnsPct: barNetReturnPct,
    equityCurve,
    exposuresPct,
    closedTrades: shadowTrades.map((t) => ({ netPnlPct: t.netPnlPct, rMultiple: t.rMultiple })),
    timeframe: result.timeframe,
    initialCapital,
  });

  return {
    meta,
    barDirection,
    barNotionalRatio,
    barNetReturnPct,
    equityCurve,
    trades: shadowTrades,
    summary,
  };
}

/**
 * Executes 100%-active Shadow Execution across ALL strategies in the pool regardless of live weight.
 * Every shadow trade & bar equity evolves strictly independently so Health Monitor & Router
 * observe genuine counterfactual performance even while a strategy has 0% live allocation.
 */
export function runShadowExecutionPool(input: {
  pool: AdaptivePoolStrategyMeta[];
  datasetId: string;
  symbol: string;
  exchange: string;
  marketType: MarketType;
  timeframe: TimeframeId;
  candles: Candle[];
  initialCapital: number;
  feeBpsPerSide: number;
  slippageBpsPerSide: number;
}): ShadowStrategySeries[] {
  const closedCandles = input.candles.filter((c) => c.status !== 'forming');
  const account: BacktestAccountConfig = {
    initialCapital: input.initialCapital,
    commissionPct: input.feeBpsPerSide / 100,
    slippagePct: input.slippageBpsPerSide / 100,
    qtyStep: 0.0001,
    executionMode: 'isolated_hedge',
    ambiguousBarPolicy: 'conservative_sl',
  };

  return input.pool.map((meta) => {
    const res = executeAdaptivePoolStrategy({
      meta,
      datasetId: input.datasetId,
      symbol: input.symbol,
      exchange: input.exchange,
      marketType: input.marketType,
      timeframe: input.timeframe,
      candles: closedCandles,
      account,
    });
    return convertBacktestToShadowSeries(meta, res, closedCandles, input.initialCapital);
  });
}
