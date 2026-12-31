import type {
  DatasetDataTier,
  ExchangeId,
  MarketType,
  SupplementaryFieldsSummary,
  TimeframeId,
} from './market';
import type { SplitSegment } from './research';

/**
 * Adaptive Trading Intelligence System — Complete Type Contracts
 * Version: 1.0.0-v13 (Zero Look-Ahead, Multi-Engine Causal Architecture)
 */
export const ADAPTIVE_ALGORITHM_VERSION = 'adaptive-intelligence-v13.1';

// =====================================================================
// 1. Regime Taxonomy (Decoupled Directionality & Volatility Axes)
// =====================================================================

export type AdaptiveRegimeId =
  | 'quiet_trend'
  | 'strong_volatile_trend'
  | 'calm_range'
  | 'choppy_high_vol'
  | 'transition_uncertainty';

export type AdaptiveWarningLevel = 'none' | 'watch' | 'elevated' | 'critical';

export type DetectorId = 'cusum' | 'bocpd' | 'page_hinkley' | 'hmm_entropy' | 'ewma_vol' | 'ensemble';

export type OperationalChangeDefId =
  | 'variance_shift'
  | 'mean_drift_shift'
  | 'efficiency_flip'
  | 'behavior_cluster_flip';

export type StrategyHealthStatus =
  | 'healthy'
  | 'watch'
  | 'degraded'
  | 'paused'
  | 'recovery';

export type RouterMethodId =
  | 'hybrid_transition_aware'
  | 'probability_based'
  | 'softmax_edge'
  | 'online_hedge'
  | 'health_weighted'
  | 'simple_regime_switch'
  | 'equal_fixed_weight';

// =====================================================================
// 2. Data Quality & Feature Availability
// =====================================================================

export interface AdaptiveDataQualityReport {
  datasetId: string;
  symbol: string;
  exchange: ExchangeId;
  marketType: MarketType;
  timeframe: TimeframeId;
  dataTier: DatasetDataTier;
  isSyntheticData: boolean;
  totalBars: number;
  closedBars: number;
  incompleteBars: number;
  formingExcludedBars: number;
  gapCount: number;
  firstBarOpenMs: number | null;
  lastBarCloseMs: number | null;
  supplementaryFields: SupplementaryFieldsSummary;
  fieldCoveragePct: {
    ohlcv: number;
    quoteVolume: number;
    tradesCount: number;
    takerBuyBaseVolume: number;
    takerBuyQuoteVolume: number;
  };
  orderflowAvailable: boolean;
  orderflowBlockReason: string | null;
  auxAssetsUsed: Array<{
    datasetId: string;
    symbol: string;
    timeframe: TimeframeId;
    alignedBars: number;
    coveragePct: number;
  }>;
  advancedInputsNote: string;
}

// =====================================================================
// 3. Engine 1: Early Warning Engine Types & Configuration
// =====================================================================

export interface EarlyWarningConfig {
  cusumThreshold: number; // Standardized jump threshold h (e.g., 4.2)
  cusumSlackK: number; // Reference slack k (e.g., 0.55)
  bocpdHazardRate: number; // Constant hazard lambda (e.g., 0.025 -> E[run] ~ 40 bars)
  bocpdMaxRunLength: number; // Truncation horizon for O(T*R) exact filter (e.g., 80)
  pageHinkleyThreshold: number; // Gradual drift threshold (e.g., 5.5)
  pageHinkleyDelta: number; // Gradual slack tolerance (e.g., 0.12)
  hmmStayProb: number; // Self-transition persistence [0.75..0.96]
  alertThresholdWatch: number; // Calibrated/composite cut for 'watch' (e.g., 0.42)
  alertThresholdElevated: number; // Cut for 'elevated' (e.g., 0.58)
  alertThresholdCritical: number; // Cut for 'critical' (e.g., 0.75)
  hysteresisExitMargin: number; // Hysteresis drop margin before clearing level (e.g., 0.10)
  minHoldBars: number; // Minimum bars a non-none warning persists to curb chatter
  featureWeights: {
    cusum: number;
    bocpd: number;
    pageHinkley: number;
    hmmEntropy: number;
    ewmaVol: number;
  };
  useOrderflowIfAvailable: boolean;
  useMultiAssetIfAvailable: boolean;
}

export interface DetectorContributions {
  cusumScore: number; // [0..1] normalized intensity
  cusumRawMax: number;
  bocpdChangeProb: number; // P(r_t <= 3) in [0..1]
  bocpdExpectedRunLength: number;
  pageHinkleyScore: number; // [0..1] normalized drift intensity
  hmmTransitionEntropy: number; // Normalized Shannon entropy [0..1]
  ewmaVolShiftScore: number; // [0..1] short/long EWMA vol shift
  triggeringDetector: DetectorId;
}

export interface EarlyWarningPoint {
  barIndex: number;
  openTimeMs: number;
  closeTimeMs: number;
  availableAtMs: number;
  /** Strictly causal empirical probability when calibrated; equal to null-flagged raw fallback in warmup */
  changeProbability: number;
  rawChangeScore: number; // Uncalibrated ensemble composite [0..1]
  calibrationStatus: 'causal_empirical' | 'uncalibrated_warmup';
  changeIntensity: number; // [0..3+] magnitude of structural anomaly
  regime: AdaptiveRegimeId;
  regimeProbabilities: Record<AdaptiveRegimeId, number>;
  regimeConfidence: number; // max(regimeProbabilities)
  volatilityAxisScore: number; // [-2..3+] standardized vol axis
  directionAxisScore: number; // [-1..1] independent directional axis
  volatilityExpansionProbability: number; // [0..1]
  directionalProbs: {
    bull: number;
    bear: number;
    neutral: number;
  };
  detectorContributions: DetectorContributions;
  warningLevel: AdaptiveWarningLevel;
  warningJustTriggered: boolean;
  algorithmVersion: string;
}

export interface DetectorEvaluationMetrics {
  detectorId: DetectorId;
  detectorLabelFa: string;
  definitionId: OperationalChangeDefId;
  eventsCount: number;
  alertsCount: number;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
  f1Score: number;
  prAuc: number;
  falseAlarmRatePer100Bars: number;
  missedTransitionRate: number;
  meanDetectionDelayBars: number | null;
  medianDetectionDelayBars: number | null;
  meanLeadTimeBars: number | null;
  brierScore: number | null;
  calibrationStatus: 'calibrated' | 'raw_score_only';
  calibrationBins: Array<{
    binLabel: string;
    count: number;
    meanPred: number;
    empiricalFreq: number;
  }>;
}

// =====================================================================
// 4. Engine 3: Strategy Health Monitor Types & Configuration
// =====================================================================

export interface HealthMonitorConfig {
  rollingTradeWindow: number; // e.g., 18 closed trades
  minTradesForPause: number; // Never pause before sufficient trades (e.g., 10)
  cusumLossThreshold: number; // Negative R-multiple CUSUM alarm (e.g., 4.0)
  pageHinkleyThreshold: number; // Expectancy drift alarm (e.g., 4.5)
  adwinSensitivityZ: number; // Sub-window z-test sensitivity (e.g., 2.1)
  watchHealthThreshold: number; // Below -> 'watch' (e.g., 64)
  degradedHealthThreshold: number; // Below -> 'degraded' (e.g., 45)
  pauseHealthThreshold: number; // Below -> 'paused' (e.g., 26)
  recoveryHealthThreshold: number; // Required to exit 'paused'/'recovery' -> 'healthy' (e.g., 58)
  recoveryMinTrades: number; // Positive recent closed shadow trades required for recovery
  cooldownBars: number; // Min bars after entering paused before recovery allowed
  degradedWeightMultiplier: number; // Weight dampener in degraded mode (e.g., 0.45)
  recoveryWeightMultiplier: number; // Weight ramp in recovery mode (e.g., 0.60)
}

export interface StrategyHealthSnapshot {
  strategyId: string;
  strategyName: string;
  barIndex: number;
  timeMs: number;
  status: StrategyHealthStatus;
  healthScore: number; // 0..100
  weightMultiplier: number; // 0..1
  closedTradesTotal: number;
  rollingTradesCount: number;
  rollingExpectancyR: number;
  rollingProfitFactor: number;
  rollingWinRatePct: number;
  currentDrawdownPct: number;
  drawdownDurationBars: number;
  cumulativePerfDeviationR: number;
  cusumLossAlarm: number;
  pageHinkleyAlarm: number;
  adwinShiftZ: number;
  statisticalConfidence: number; // 0..1 based on sample size
  degradationWarning: boolean;
  reasonFa: string;
}

export interface StrategyHealthEvent {
  id: string;
  strategyId: string;
  strategyName: string;
  barIndex: number;
  timeMs: number;
  fromStatus: StrategyHealthStatus;
  toStatus: StrategyHealthStatus;
  healthScore: number;
  closedTradesAtEvent: number;
  rollingExpectancyR: number;
  drawdownPct: number;
  reasonFa: string;
}

// =====================================================================
// 5. Strategy Pool & Shadow Execution Types
// =====================================================================

export interface AdaptivePoolStrategyMeta {
  strategyId: string;
  strategyName: string;
  family: 'trend_staged' | 'fake_breakout' | 'donchian_breakout' | 'mean_reversion' | 'promoted';
  archetypeLabelFa: string;
  /** Which regimes structurally match this strategy prior to empirical learning */
  regimeAffinity: Record<AdaptiveRegimeId, number>;
  /** Vulnerability [0..1] during high transition uncertainty */
  transitionVulnerability: number;
  feeBpsPerSide: number;
  slippageBpsPerSide: number;
}

export interface ShadowTradeRecord {
  id: string;
  strategyId: string;
  direction: 'long' | 'short';
  signalBarIndex: number;
  entryBarIndex: number;
  exitBarIndex: number;
  signalTimeMs: number;
  entryTimeMs: number;
  exitTimeMs: number;
  entryPrice: number;
  exitPrice: number;
  tpPrice: number | null;
  slPrice: number | null;
  exitReason: string;
  grossPnlPct: number;
  costPct: number;
  netPnlPct: number;
  rMultiple: number;
  notionalRatio: number;
}

export interface ShadowStrategySeries {
  meta: AdaptivePoolStrategyMeta;
  /** Per-bar instantaneous active position direction (-1, 0, +1) & notional ratio [0..1] */
  barDirection: Int8Array | number[];
  barNotionalRatio: number[];
  /** Per-bar closed+mark-to-market incremental return % strictly causal on bar t */
  barNetReturnPct: number[];
  /** Cumulative equity curve (base 10,000) */
  equityCurve: number[];
  trades: ShadowTradeRecord[];
  summary: StrategyBenchmarkMetrics;
}

// =====================================================================
// 6. Engine 2: Strategy Router, Portfolio Simulator & Risk Governor
// =====================================================================

export interface RouterConfig {
  method: RouterMethodId;
  allocationSmoothingAlpha: number; // EMA smoothing [0.05..0.8], lower = smoother
  rebalanceEveryBars: number; // e.g., 3 bars
  minRebalanceDeltaPct: number; // Hysteresis deadband in total weight turnover (e.g., 4%)
  minStrategyWeight: number; // [0..0.3]
  maxStrategyWeight: number; // [0.25..0.9]
  minCashReservePct: number; // Base cash floor [0..0.5]
  transitionSensitivity: number; // How aggressively uncertainty cuts vulnerable strategies [0..1.5]
  correlationPenalty: number; // Penalty when strategy pairs correlate > 0.6 [0..1]
  turnoverCostBps: number; // Cost per 100% weight turnover (e.g., 6 bps)
  softmaxTemperature: number; // Temperature for softmax edge allocator
  hedgeLearningRate: number; // Eta for Online Hedge multiplicative weights
  minEdgeThresholdR: number; // Minimum expected R edge before allocating full weight
}

export interface RiskGovernorConfig {
  maxPortfolioExposurePct: number; // e.g., 100 (or up to 150 futures cap)
  maxSingleStrategyExposurePct: number; // e.g., 65
  maxLeverage: number; // e.g., 1.5
  maxPortfolioDrawdownPct: number; // DD circuit breaker soft-throttle (e.g., 14%)
  hardStopDrawdownPct: number; // DD severe capital defense -> mostly cash (e.g., 22%)
  maxDailyTurnoverPct: number; // Cap per rebalance window
  conflictResolutionMode: 'net_positions' | 'dampen_conflicts';
  noTradeTransitionThreshold: number; // If changeProbability & ambiguity extreme, enforce defensive cash
}

export interface RouterPoint {
  barIndex: number;
  timeMs: number;
  weights: Record<string, number>; // strategyId -> [0..1]
  cashWeight: number; // [0..1]
  expectedEdgeByStrategy: Record<string, number>;
  healthMultiplierByStrategy: Record<string, number>;
  regimeContributionByStrategy: Record<string, number>;
  grossExposurePct: number;
  netExposurePct: number;
  turnoverPct: number; // 0..200%
  rebalanceCostPct: number;
  riskUtilizationPct: number; // 0..100%
  governorClamped: boolean;
  governorReasonFa: string | null;
  reasonForAllocationChangeFa: string;
}

export interface StrategyBenchmarkMetrics {
  id: string;
  labelFa: string;
  kind: 'standalone' | 'baseline_allocator' | 'proposed_router' | 'ablation';
  netReturnPct: number;
  profitFactor: number;
  winRatePct: number;
  expectancyPct: number;
  expectancyR: number;
  sharpeRatio: number;
  sortinoRatio: number;
  maxDrawdownPct: number;
  maxDdDurationBars: number;
  returnOverMaxDd: number;
  avgTurnoverPctPerDay: number;
  totalTurnoverCostPct: number;
  avgExposurePct: number;
  avgCashPct: number;
  tradeCount: number;
  pnlContributionByStrategy?: Record<string, number>;
}

// =====================================================================
// 7. Complete Run Config, Result, Chart Markers & Decision Replay
// =====================================================================

export interface AdaptiveSystemConfig {
  datasetId: string;
  auxDatasetIds: string[];
  timeframe: TimeframeId;
  splitSegment: SplitSegment | 'discovery_plus_validation';
  purgeBars: number;
  initialCapital: number;
  feeBpsPerSide: number;
  slippageBpsPerSide: number;
  randomSeed: number;
  enabledStrategyIds: string[];
  earlyWarning: EarlyWarningConfig;
  router: RouterConfig;
  healthMonitor: HealthMonitorConfig;
  riskGovernor: RiskGovernorConfig;
  changeDefinitionForEval: OperationalChangeDefId;
}

export interface AdaptiveSystemSummary {
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  dataTier: DatasetDataTier;
  isSyntheticData: boolean;
  splitSegment: AdaptiveSystemConfig['splitSegment'];
  barsAnalyzed: number;
  startTimeMs: number;
  endTimeMs: number;
  finalRegime: AdaptiveRegimeId;
  finalRegimeConfidence: number;
  finalWarningLevel: AdaptiveWarningLevel;
  finalChangeProbability: number;
  portfolioMetrics: StrategyBenchmarkMetrics;
  bestStandaloneMetrics: StrategyBenchmarkMetrics;
  equalWeightMetrics: StrategyBenchmarkMetrics;
  withoutHealthMetrics: StrategyBenchmarkMetrics;
  warningAlertsCount: number;
  regimeShiftsCount: number;
  healthTransitionsCount: number;
  bestDetectorF1: number;
  bestDetectorPrAuc: number;
}

export interface AdaptiveRunResult {
  id: string;
  engineId: string;
  algorithmVersion: string;
  runName: string;
  createdAt: number;
  config: AdaptiveSystemConfig;
  dataQuality: AdaptiveDataQualityReport;
  summary: AdaptiveSystemSummary;
  strategyPool: AdaptivePoolStrategyMeta[];
  earlyWarningSeries: EarlyWarningPoint[];
  detectorEvaluations: DetectorEvaluationMetrics[];
  routerSeries: RouterPoint[];
  portfolioEquityCurve: Array<{
    barIndex: number;
    timeMs: number;
    equity: number;
    drawdownPct: number;
    equalWeightEquity: number;
  }>;
  healthTimeline: Record<string, StrategyHealthSnapshot[]>;
  healthEvents: StrategyHealthEvent[];
  shadowSummaries: StrategyBenchmarkMetrics[];
  benchmarkComparisons: StrategyBenchmarkMetrics[];
  strategyReturnCorrelation: Record<string, Record<string, number>>;
  notesFa: string[];
}

export interface DecisionReplaySnapshot {
  barIndex: number;
  openTimeMs: number;
  closeTimeMs: number;
  availableAtMs: number;
  candle: {
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  };
  causalFeaturesSnapshot: Record<string, number | null>;
  earlyWarning: EarlyWarningPoint;
  healthStates: StrategyHealthSnapshot[];
  routerDecision: RouterPoint;
  portfolioState: {
    equity: number;
    drawdownPct: number;
    activePositionsCount: number;
  };
  /** Offline audit reference ONLY — explicitly flagged as future realization beyond t */
  offlineFutureAuditOnly: {
    nextBarReturnPct: number | null;
    forward5BarReturnPct: number | null;
    noteFa: string;
  };
}

// =====================================================================
// 8. Adaptive System Optimizer (A / B / C / Joint) & Multi-Symbol
// =====================================================================

export type AdaptiveOptimizerScope = 'early_warning' | 'router' | 'health_monitor' | 'joint';

export interface AdaptiveOptimizerCandidate {
  trialId: string;
  rank: number;
  paretoRole: 'balanced_robust' | 'fast_or_high_return' | 'low_risk_low_false_alarm';
  paretoLabelFa: string;
  strengthsFa: string;
  tradeoffsFa: string;
  earlyWarningParams: Partial<EarlyWarningConfig>;
  routerParams: Partial<RouterConfig>;
  healthParams: Partial<HealthMonitorConfig>;
  discoveryScore: number;
  validationScore: number | null;
  plateauRobustnessPct: number;
  walkForwardConsistencyPct: number;
  discoveryStats: {
    netReturnPct: number;
    profitFactor: number;
    maxDrawdownPct: number;
    sharpeRatio: number;
    turnoverPctPerDay: number;
    ewF1: number;
    ewPrAuc: number;
    ewDelayBars: number | null;
    falsePauseCount: number;
  };
  validationStats: {
    netReturnPct: number;
    profitFactor: number;
    maxDrawdownPct: number;
    sharpeRatio: number;
    turnoverPctPerDay: number;
    ewF1: number;
    ewPrAuc: number;
    ewDelayBars: number | null;
  } | null;
}

export interface AdaptiveOptimizationResult {
  id: string;
  algorithmVersion: string;
  scope: AdaptiveOptimizerScope;
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  seed: number;
  trialsEvaluated: number;
  purgeBars: number;
  embargoBars: number;
  durationMs: number;
  baselineDiscoveryScore: number;
  baselineValidationScore: number | null;
  paretoCandidates: AdaptiveOptimizerCandidate[];
  topTrials: AdaptiveOptimizerCandidate[];
  warnings: string[];
  createdAt: number;
}

export interface MultiSymbolValidationEntry {
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  dataTier: DatasetDataTier;
  barsCount: number;
  hybridReturnPct: number;
  hybridSharpe: number;
  hybridMaxDdPct: number;
  equalWeightReturnPct: number;
  bestStandaloneReturnPct: number;
  ewBestF1: number;
  ewMeanDelayBars: number | null;
  healthFalsePauseCount: number;
}
