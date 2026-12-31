import type { Candle, TimeframeId } from '../../../types/market';
import type {
  EarlyWarningPoint,
  RiskGovernorConfig,
  RouterConfig,
  RouterMethodId,
  RouterPoint,
  ShadowStrategySeries,
  StrategyBenchmarkMetrics,
  StrategyHealthSnapshot,
} from '../../../types/adaptive';
import { ROUTER_METHOD_LABELS_FA } from '../defaults';
import { runStrategyRouterDecisions } from '../router/strategyRouter';
import { computeBenchmarkMetricsFromSeries } from './shadowEngine';

export interface SimulatedPortfolioOutput {
  routerPoints: RouterPoint[];
  barReturnsPct: number[];
  equityCurve: number[];
  drawdownCurvePct: number[];
  metrics: StrategyBenchmarkMetrics;
  correlationMatrix: Record<string, Record<string, number>>;
}

/**
 * Genuine Shared-Capital Portfolio Simulator:
 * - Tracks live shared equity E_t
 * - Applies strictly causal router weights chosen at bar t-1 onto bar t returns
 *   (or at bar t open for close-to-close execution cleanly)
 * - Deducts rebalance turnover fees (turnoverCostBps)
 * - Resolves concurrent opposing positions via RiskGovernor net exposure scaling
 * - Tracks exact strategy PnL attribution & aggregated closed-trade equivalents
 */
export function simulateSharedPortfolio(input: {
  id: string;
  labelFa: string;
  kind: StrategyBenchmarkMetrics['kind'];
  candles: Candle[];
  timeframe: TimeframeId;
  initialCapital: number;
  earlyWarning: EarlyWarningPoint[];
  shadowPool: ShadowStrategySeries[];
  healthByStrategy: Record<string, StrategyHealthSnapshot[]>;
  routerConfig: RouterConfig;
  riskGovernor: RiskGovernorConfig;
  bypassHealthMonitor?: boolean;
}): SimulatedPortfolioOutput {
  const n = input.candles.length;
  const liveDdTracker = new Array<number>(n).fill(0);

  // Iterative causal feedback pass isn't needed if we evaluate Router decision bar-by-bar or via single causal sweep:
  // `runStrategyRouterDecisions` is already strictly causal at every t; to pass TRUE realized portfolio drawdown
  // into RiskGovernor at bar t, we first run with proxy or pass live callback during a sequential wrap.
  // Actually let's compute exact causal Router points cleanly by passing `getPortfolioDrawdownAtBar`:
  const equityCurve = new Array<number>(n).fill(input.initialCapital);
  const drawdownCurvePct = new Array<number>(n).fill(0);
  const barReturnsPct = new Array<number>(n).fill(0);
  const exposuresPct = new Array<number>(n).fill(0);
  const turnoversPct = new Array<number>(n).fill(0);
  const turnoverCostsPct = new Array<number>(n).fill(0);
  const pnlContrib: Record<string, number> = {};
  for (const s of input.shadowPool) pnlContrib[s.meta.strategyId] = 0;

  let cbEquity = input.initialCapital;
  let cbPeakEquity = input.initialCapital;
  const { points, finalReturnCorrelation } = runStrategyRouterDecisions({
    candles: input.candles,
    earlyWarning: input.earlyWarning,
    shadowPool: input.shadowPool,
    healthByStrategy: input.healthByStrategy,
    config: input.routerConfig,
    riskGovernor: input.riskGovernor,
    bypassHealthMonitor: input.bypassHealthMonitor,
    getPortfolioDrawdownAtBar: (t, prevWeights, prevRebalanceCostPct) => {
      if (t <= 0) return 0;
      let weightedRetPct = 0;
      for (const s of input.shadowPool) {
        const w = prevWeights[s.meta.strategyId] ?? 0;
        const rPct = s.barNetReturnPct[t] ?? 0;
        weightedRetPct += w * rPct;
      }
      const netBarPct = weightedRetPct - prevRebalanceCostPct;
      cbEquity = Math.max(1, cbEquity * (1 + netBarPct / 100));
      if (cbEquity > cbPeakEquity) cbPeakEquity = cbEquity;
      const dd = cbPeakEquity > 0 ? ((cbPeakEquity - cbEquity) / cbPeakEquity) * 100 : 0;
      liveDdTracker[t] = dd;
      return dd;
    },
  });

  // Final authoritative shared-capital accounting sweep using causal points[t-1] weights for bar t returns
  let curEquity = input.initialCapital;
  let peakEquity = input.initialCapital;

  for (let t = 0; t < n; t++) {
    const pt = points[t];
    const activeWeights = t === 0 ? pt.weights : points[t - 1].weights;
    const rebCostPct = pt.rebalanceCostPct;

    let netActiveReturnPct = 0;
    let totalExp = 0;

    if (t > 0) {
      for (const s of input.shadowPool) {
        const sid = s.meta.strategyId;
        const w = activeWeights[sid] ?? 0;
        const rPct = s.barNetReturnPct[t] ?? 0;
        const contribPct = w * rPct;
        netActiveReturnPct += contribPct;
        pnlContrib[sid] = Number((pnlContrib[sid] + (curEquity * contribPct) / 100).toFixed(2));
        totalExp += w * Math.abs(s.barDirection[t] ?? 0) * 100;
      }
    }

    const barNetPct = netActiveReturnPct - rebCostPct;
    curEquity = Math.max(1, curEquity * (1 + barNetPct / 100));
    if (curEquity > peakEquity) peakEquity = curEquity;
    const ddPct = peakEquity > 0 ? ((peakEquity - curEquity) / peakEquity) * 100 : 0;

    barReturnsPct[t] = barNetPct;
    equityCurve[t] = Number(curEquity.toFixed(2));
    drawdownCurvePct[t] = Number(ddPct.toFixed(3));
    exposuresPct[t] = Math.min(150, totalExp);
    turnoversPct[t] = pt.turnoverPct;
    turnoverCostsPct[t] = rebCostPct;
  }

  // Synthesize weighted portfolio closed-trade stats strictly from shadow trades weighted by allocation at entry
  const weightedTrades: Array<{ netPnlPct: number; rMultiple: number }> = [];
  for (const s of input.shadowPool) {
    for (const tr of s.trades) {
      const wEntry = points[Math.max(0, Math.min(n - 1, tr.entryBarIndex))]?.weights[s.meta.strategyId] ?? 0;
      if (wEntry > 0.01) {
        weightedTrades.push({
          netPnlPct: tr.netPnlPct * wEntry,
          rMultiple: tr.rMultiple,
        });
      }
    }
  }

  // Convert dollar pnlContrib to % of initialCapital for intuitive comparison
  const contribPct: Record<string, number> = {};
  for (const sid of Object.keys(pnlContrib)) {
    contribPct[sid] = Number(((pnlContrib[sid] / Math.max(1, input.initialCapital)) * 100).toFixed(2));
  }

  const metrics = computeBenchmarkMetricsFromSeries({
    id: input.id,
    labelFa: input.labelFa,
    kind: input.kind,
    barReturnsPct,
    equityCurve,
    exposuresPct,
    turnoversPct,
    turnoverCostsPct,
    closedTrades: weightedTrades,
    timeframe: input.timeframe,
    initialCapital: input.initialCapital,
    pnlContributionByStrategy: contribPct,
  });

  return {
    routerPoints: points,
    barReturnsPct,
    equityCurve,
    drawdownCurvePct,
    metrics,
    correlationMatrix: finalReturnCorrelation,
  };
}

export function runAllRouterBenchmarkMethods(input: {
  candles: Candle[];
  timeframe: TimeframeId;
  initialCapital: number;
  earlyWarning: EarlyWarningPoint[];
  shadowPool: ShadowStrategySeries[];
  healthByStrategy: Record<string, StrategyHealthSnapshot[]>;
  baseRouterConfig: RouterConfig;
  riskGovernor: RiskGovernorConfig;
}): {
  selectedOutput: SimulatedPortfolioOutput;
  equalWeightOutput: SimulatedPortfolioOutput;
  withoutHealthOutput: SimulatedPortfolioOutput;
  allMethodMetrics: StrategyBenchmarkMetrics[];
} {
  const methodsToCompare: RouterMethodId[] = [
    'hybrid_transition_aware',
    'probability_based',
    'softmax_edge',
    'online_hedge',
    'health_weighted',
    'simple_regime_switch',
    'equal_fixed_weight',
  ];

  const outputs = new Map<RouterMethodId, SimulatedPortfolioOutput>();
  const allMethodMetrics: StrategyBenchmarkMetrics[] = [];

  for (const method of methodsToCompare) {
    const out = simulateSharedPortfolio({
      id: `router_${method}`,
      labelFa: ROUTER_METHOD_LABELS_FA[method],
      kind: method === input.baseRouterConfig.method ? 'proposed_router' : 'baseline_allocator',
      candles: input.candles,
      timeframe: input.timeframe,
      initialCapital: input.initialCapital,
      earlyWarning: input.earlyWarning,
      shadowPool: input.shadowPool,
      healthByStrategy: input.healthByStrategy,
      routerConfig: { ...input.baseRouterConfig, method },
      riskGovernor: input.riskGovernor,
    });
    outputs.set(method, out);
    allMethodMetrics.push(out.metrics);
  }

  // Mandatory Portfolio Ablation: Selected Router WITH vs WITHOUT Health Monitor
  const withoutHealthOutput = simulateSharedPortfolio({
    id: 'ablation_no_health_monitor',
    labelFa: `${ROUTER_METHOD_LABELS_FA[input.baseRouterConfig.method]} (بدون Health Monitor)`,
    kind: 'ablation',
    candles: input.candles,
    timeframe: input.timeframe,
    initialCapital: input.initialCapital,
    earlyWarning: input.earlyWarning,
    shadowPool: input.shadowPool,
    healthByStrategy: input.healthByStrategy,
    routerConfig: input.baseRouterConfig,
    riskGovernor: input.riskGovernor,
    bypassHealthMonitor: true,
  });

  const selectedOutput = outputs.get(input.baseRouterConfig.method) ?? outputs.get('hybrid_transition_aware')!;
  const equalWeightOutput = outputs.get('equal_fixed_weight')!;

  return {
    selectedOutput,
    equalWeightOutput,
    withoutHealthOutput,
    allMethodMetrics,
  };
}
