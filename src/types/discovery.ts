import type { DatasetDataTier, TimeframeId } from './market';

/**
 * Closed allowlist of strictly causal features computed from closed bars only.
 * Features marked as orderflow-native require `orderflow_native` dataTier and are
 * strictly blocked on `ohlcv_only` datasets (never substituted with CLV).
 */
export type FeatureId =
  // Trend & Structure
  | 'emaFastSlowPct'       // (EMA(fast) - EMA(slow)) / EMA(slow) * 100
  | 'emaSlowSlopePct'      // (EMA(slow)[t] - EMA(slow)[t-5]) / EMA(slow)[t-5] * 100
  | 'priceVsEmaAtr'        // (close - EMA(slow)) / ATR(14)
  | 'donchianPos'          // (close - low20_prev) / (high20_prev - low20_prev) in [0..1+]
  | 'breakoutHighAtr'      // (close - high20_prev) / ATR(14) (>0 = upward breakout)
  | 'breakoutLowAtr'       // (low20_prev - close) / ATR(14) (>0 = downward breakdown)
  | 'sweepHighRejection'   // 1 if high > high20_prev && close < high20_prev else 0
  | 'sweepLowRejection'    // 1 if low < low20_prev && close > low20_prev else 0
  | 'rangePos48'           // (close - minLow48_prev) / (maxHigh48_prev - minLow48_prev)
  // Momentum & Reversion
  | 'rsi14'                // Wilder RSI(14) in [0..100]
  | 'rsi14Slope3'          // RSI(14)[t] - RSI(14)[t-3]
  | 'zScoreClose20'        // (close - mean20_prev) / std20_prev
  | 'zScoreClose48'        // (close - mean48_prev) / std48_prev
  | 'roc6Pct'              // (close[t] - close[t-6]) / close[t-6] * 100
  | 'roc24Pct'             // (close[t] - close[t-24]) / close[t-24] * 100
  | 'clv'                  // Close Location Value in [-1..1]
  | 'bodyAtr'              // (close - open) / ATR(14)
  | 'absBodyAtr'           // |close - open| / ATR(14)
  | 'upperWickRatio'       // upperWick / range in [0..1]
  | 'lowerWickRatio'       // lowerWick / range in [0..1]
  // Volatility & Regime
  | 'atrPct'               // ATR(14) / close * 100
  | 'volTermRatio'         // ATR(12) / ATR(48)
  | 'atrPercentile'        // causal percentile rank of ATR(14) over prior 192 bars in [0..1]
  | 'bbWidthPercentile'    // causal percentile rank of BB width(20) over prior 192 bars in [0..1]
  | 'compressionBars'      // consecutive bars with volTermRatio <= 0.85
  | 'regimeTrendScore'     // causal directional efficiency * sign (-1..1)
  | 'utcHour'              // 0..23
  // Path Efficiency & Microstructure
  | 'pathEfficiency12'     // Kaufman ER(12) in [0..1]
  | 'pathEfficiency24'     // Kaufman ER(24) in [0..1]
  | 'efficiencyDelta'      // ER(12) - ER(24)
  | 'deceleration12'       // momentum deceleration / ATR
  // Volume & Activity
  | 'volumeRatio20'        // volume / median(volume, prior 20)
  | 'tradesRatio20'        // tradesCount / median(tradesCount, prior 20) (fallback null if missing)
  // Higher-Timeframe (HTF) Causal S/R & Trend
  | 'htfDistToResAtr'         // (nearestHtfRes - close) / ATR (positive = below res)
  | 'htfDistToSupAtr'         // (close - nearestHtfSup) / ATR (positive = above sup)
  | 'htfRoomToLongAtr'        // unobstructed room in ATR up to nearest above HTF resistance
  | 'htfRoomToShortAtr'       // unobstructed room in ATR down to nearest below HTF support
  | 'htfNearestResStrength'   // 0..100 importance score of active HTF resistance
  | 'htfNearestSupStrength'   // 0..100 importance score of active HTF support
  | 'htfNearestResTouches'    // touch count of nearest HTF resistance
  | 'htfNearestSupTouches'    // touch count of nearest HTF support
  | 'htfBarsSinceTouch'       // base bars since most recent HTF level touch
  | 'htfAtSupport'            // 1 if low/close is testing active HTF support within 0.45 ATR
  | 'htfAtResistance'         // 1 if high/close is testing active HTF resistance within 0.45 ATR
  | 'htfBreakoutRetestBull'   // 1 if broke HTF resistance recently and retesting from above
  | 'htfBreakoutRetestBear'   // 1 if broke HTF support recently and retesting from below
  | 'htfTrend1h'              // causal closed-1h trend score [-1..1]
  | 'htfTrend4h'              // causal closed-4h trend score [-1..1]
  // Market Psychology & Crowd Behavior (strictly causal OHLCV/trades, NO fake orderflow)
  | 'panicSellIntensity'         // fear / capitulation intensity [0..5+]
  | 'greedChaseZ'                // FOMO / overextension chase score [-3..5+]
  | 'trappedBuyersScore'         // failed upside breakout trapping longs [0..5+]
  | 'trappedSellersScore'        // failed downside breakdown trapping shorts [0..5+]
  | 'effortVsResult'             // signed volume effort vs directional body progress
  | 'levelAcceptanceScore'       // acceptance (+1) vs rejection (-1) around HTF/swing boundary
  | 'failedBreakoutCount24'      // count of failed breakouts in prior 24 closed bars
  | 'rangeDwellRatio24'          // fraction of prior 24 bars dwelling inside central band
  | 'postSpikeFollowThrough'     // continuation vs fade after recent volume spike bars
  | 'exhaustionCapitulationScore'// stretch + extremity + climax + rejection composite
  | 'indecisionChurnScore'       // high volume / range churn with small net close change
  // Native Orderflow ONLY (STRICTLY BLOCKED on ohlcv_only — NEVER substitute CLV!)
  | 'takerImbalance'       // (2*takerBuyQuote - quoteVol)/quoteVol in [-1..1]
  | 'takerImbalanceMa3'    // 3-bar trailing mean of takerImbalance
  | 'takerImbalanceZ20'    // causal z-score of takerImbalance over prior 20 bars
  | 'orderflowAbsorption'; // high volume with absorbing/divergent taker imbalance vs bar body

export const ORDERFLOW_NATIVE_FEATURES: ReadonlySet<FeatureId> = new Set<FeatureId>([
  'takerImbalance',
  'takerImbalanceMa3',
  'takerImbalanceZ20',
  'orderflowAbsorption',
]);

export type CompareOp = 'gt' | 'gte' | 'lt' | 'lte' | 'cross_above' | 'cross_below';

export interface ConditionLeaf {
  type: 'leaf';
  feature: FeatureId;
  op: CompareOp;
  value: number;
}

export interface ConditionGroup {
  type: 'group';
  combinator: 'all' | 'any';
  conditions: ConditionNode[];
}

export type ConditionNode = ConditionLeaf | ConditionGroup;

export type ExitDistanceMode = 'atr' | 'pct' | 'none';

export interface ExitRuleSpec {
  tpMode?: ExitDistanceMode;
  slMode?: ExitDistanceMode;
  tpAtrMult: number | null;
  slAtrMult: number | null;
  tpPct: number | null;
  slPct: number | null;
  breakevenTriggerAtrMult?: number | null;
  breakevenOffsetAtrMult?: number | null;
  partialTpAtrMult?: number | null;
  partialTpClosePct?: number | null;
  trailingAtrMult: number | null;
  trailingActivateAtrMult: number | null;
  maxHoldBars: number | null;
  conditionalExit: ConditionNode | null;
}

export interface RiskSizingSpec {
  mode: 'fixed_equity_pct' | 'atr_risk_pct';
  fixedSizePct: number;       // e.g. 20 = 20% of equity notional
  riskPerTradePct: number;    // e.g. 1.0 = 1% equity risked at SL
  maxNotionalPct: number;     // cap e.g. 100%
  cooldownBars: number;       // bars after exit before next entry
  allowReverse: boolean;      // close & reverse on opposite signal
  maxDailyTrades: number | null;
}

export type RegimeGateMode = 'any' | 'trending' | 'ranging' | 'low_vol' | 'high_vol' | 'mid_or_high_vol';

export type StrategyArchetype =
  | 'trend_continuation'
  | 'breakout_expansion'
  | 'failed_breakout_reversion'
  | 'mean_reversion_zscore'
  | 'volatility_squeeze_release'
  | 'momentum_exhaustion_fade'
  | 'orderflow_imbalance'
  | 'wick_rejection_reversal'
  | 'regime_adaptive_hybrid'
  | 'session_momentum'
  | 'custom_composite';

export interface HtfSpecConfig {
  timeframes?: TimeframeId[];
  lookbackBars?: number;
  minTouches?: number;
  clusterTolerancePct?: number;
  maxLevels?: number;
  minRoomAtr?: number | null;
}

export interface RegimeAdaptivePolicy {
  enabled: boolean;
  trendMetric?: 'regimeTrendScore' | 'pathEfficiency24';
  trendThreshold?: number;
  trendLongExit?: ExitRuleSpec | null;
  trendShortExit?: ExitRuleSpec | null;
  rangeLongExit?: ExitRuleSpec | null;
  rangeShortExit?: ExitRuleSpec | null;
}

export interface StrategySpec {
  schemaVersion: 1 | 2;
  name: string;
  archetype: StrategyArchetype;
  description: string;
  directionMode: 'both' | 'long_only' | 'short_only';
  emaFastPeriod: number;
  emaSlowPeriod: number;
  donchianPeriod: number;
  atrPeriod: number;
  regimeGate: RegimeGateMode;
  noTradeFilter: ConditionNode | null;
  longSetup?: ConditionNode | null;
  shortSetup?: ConditionNode | null;
  setupValidBars?: number | null;
  longEntry: ConditionNode | null;
  shortEntry: ConditionNode | null;
  longExit: ExitRuleSpec;
  shortExit: ExitRuleSpec;
  sizing: RiskSizingSpec;
  htfConfig?: HtfSpecConfig | null;
  regimeAdaptive?: RegimeAdaptivePolicy | null;
  lineageTag?: string | null;
  feeBpsPerSide: number;
  slippageBpsPerSide: number;
}

export interface SideBreakdownStats {
  tradeCount: number;
  winCount: number;
  lossCount: number;
  winRatePct: number;
  netProfitPct: number;
  expectancyR: number;
  profitFactor: number;
  avgHoldingBars: number;
}

export interface RegimeBreakdownEntry {
  regime: 'low_vol' | 'mid_vol' | 'high_vol';
  tradeCount: number;
  netProfitPct: number;
  winRatePct: number;
  expectancyR: number;
}

export interface SessionBreakdownEntry {
  session: '00-08' | '08-16' | '16-24';
  tradeCount: number;
  netProfitPct: number;
  winRatePct: number;
  expectancyR: number;
}

export interface CostStressEntry {
  multiplier: 1 | 2 | 3;
  feeBpsPerSide: number;
  slippageBpsPerSide: number;
  netReturnPct: number;
  profitFactor: number;
  expectancyR: number;
  maxDrawdownPct: number;
}

export interface ParameterSensitivitySummary {
  testedVariants: number;
  profitableVariants: number;
  medianReturnPct: number;
  minReturnPct: number;
  maxReturnPct: number;
  robustnessPct: number; // % of perturbed neighbors remaining profitable
  fragile: boolean;
}

export interface DiscoveryTrade {
  id: string;
  direction: 'long' | 'short';
  signalBarIdx: number;
  entryBarIdx: number;
  exitBarIdx: number;
  signalTimeMs: number;
  entryTimeMs: number;
  exitTimeMs: number;
  entryPrice: number;
  exitPrice: number;
  qty: number;
  notionalValue: number;
  slPrice: number | null;
  tpPrice: number | null;
  exitReason: 'tp' | 'sl' | 'trailing_sl' | 'time_stop' | 'conditional_exit' | 'reversed' | 'end_of_data';
  grossPnl: number;
  costPaid: number;
  netPnl: number;
  netReturnPctOnEquity: number;
  rMultiple: number | null;
  holdingBars: number;
  ambiguousBar: boolean;
  entryRegime: 'low_vol' | 'mid_vol' | 'high_vol';
  entrySession: '00-08' | '08-16' | '16-24';
}

export interface DiscoveryEquityPoint {
  timeMs: number;
  barIdx: number;
  equity: number;
  drawdownPct: number;
}

export interface CandidateMetrics {
  splitSegment: 'discovery' | 'validation' | 'holdout';
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  dataTier: DatasetDataTier;
  candlesCount: number;
  blockedReason: string | null;
  initialCapital: number;
  finalEquity: number;
  netProfit: number;
  netReturnPct: number;
  grossProfit: number;
  grossLoss: number;
  totalCostsPaid: number;
  feeDragPctOfGross: number;
  tradeCount: number;
  winCount: number;
  lossCount: number;
  winRatePct: number;
  profitFactor: number;
  expectancyR: number;
  expectancyPct: number;
  avgWinPct: number;
  avgLossPct: number;
  payoffRatio: number;
  maxDrawdownPct: number;
  returnOverDrawdown: number;
  equityQualityR2: number; // R^2 of linear equity curve fit * sign
  avgHoldingBars: number;
  maxConsecutiveLosses: number;
  ambiguousBarsCount: number;
  blockStabilityPct: number; // % of chronological quarters profitable
  blockReturnsPct: number[];
  longStats: SideBreakdownStats;
  shortStats: SideBreakdownStats;
  regimeStats: RegimeBreakdownEntry[];
  sessionStats: SessionBreakdownEntry[];
  costStress: CostStressEntry[];
  paramSensitivity?: ParameterSensitivitySummary;
  equityCurve: DiscoveryEquityPoint[];
  tradesSample: DiscoveryTrade[];
  compositeScore: number;
}

export interface CrossDatasetCandidateEntry {
  datasetId: string;
  symbol: string;
  exchange: string;
  timeframe: TimeframeId;
  dataTier: DatasetDataTier;
  splitSegment: 'discovery' | 'validation';
  blockedReason: string | null;
  tradeCount: number;
  netReturnPct: number;
  profitFactor: number;
  expectancyR: number;
  maxDrawdownPct: number;
  passed: boolean;
}

export type WeaknessCode =
  | 'insufficient_trades'
  | 'negative_expectancy'
  | 'fee_wipeout'
  | 'high_drawdown'
  | 'long_underperforming'
  | 'short_underperforming'
  | 'low_vol_drag'
  | 'high_vol_drag'
  | 'losing_session'
  | 'exit_drag_time_stop'
  | 'tight_sl_whipsaw'
  | 'block_instability'
  | 'parameter_fragility'
  | 'oos_degradation'
  | 'cross_dataset_fail'
  | 'blocked_missing_orderflow'
  | 'synthetic_data_only';

export interface CandidateDiagnosis {
  strengths: string[];
  weaknesses: Array<{
    code: WeaknessCode;
    severity: 'low' | 'medium' | 'high';
    label: string;
    evidence: string;
    suggestedMutation: string;
  }>;
  summary: string;
  recommendedAction: 'promote_candidate' | 'evolve' | 'abandon' | 'needs_more_data';
}

export type CandidateStatus =
  | 'draft'
  | 'testing'
  | 'validated'
  | 'needs_more_testing'
  | 'rejected'
  | 'promoted';

export type CandidateOrigin =
  | 'local_generator'
  | 'local_mutator'
  | 'local_crossover'
  | 'gemini_generator'
  | 'gemini_mutator'
  | 'manual';

export interface StrategyCandidate {
  id: string;
  sessionId: string | null;
  parentId: string | null;
  secondaryParentId: string | null;
  rootArchetype: StrategyArchetype;
  generation: number;
  name: string;
  hypothesis: string;
  rationale: string;
  diffSummary: string;
  origin: CandidateOrigin;
  spec: StrategySpec;
  datasetId: string;
  timeframe: TimeframeId;
  dataTier: DatasetDataTier;
  status: CandidateStatus;
  statusReasons: string[];
  discoveryMetrics: CandidateMetrics | null;
  validationMetrics: CandidateMetrics | null;
  holdoutMetrics: CandidateMetrics | null;
  crossDatasetResults: CrossDatasetCandidateEntry[];
  diagnosis: CandidateDiagnosis | null;
  score: number;
  createdAt: number;
  updatedAt: number;
}

export type DiscoveryEngineMode = 'local_engine' | 'gemini_researcher';
export type DiscoverySessionStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'completed'
  | 'stopped'
  | 'failed';

export interface DiscoverySessionConfig {
  mode: DiscoveryEngineMode;
  datasetId: string;
  crossDatasetIds: string[];
  timeframe: TimeframeId;
  maxGenerations: number;
  initialPopulation: number;
  mutationsPerGeneration: number;
  feeBpsPerSide: number;
  slippageBpsPerSide: number;
  seed: number;
  focusArchetypes?: StrategyArchetype[];
  allowOrderflowFeatures: boolean;
}

export type ParetoOptionId =
  | 'max_winrate_constrained'
  | 'balanced_stability'
  | 'max_risk_adjusted';

export interface ParetoCandidateSummary {
  optionId: ParetoOptionId;
  labelFa: string;
  descriptionFa: string;
  candidateId: string;
  candidateName: string;
  lineageTag: string | null;
  tpMode: ExitDistanceMode;
  slMode: ExitDistanceMode;
  longExitSummary: string;
  shortExitSummary: string;
  discoveryWinRatePct: number;
  discoveryReturnPct: number;
  discoveryProfitFactor: number;
  discoveryExpectancyR: number;
  discoveryMaxDrawdownPct: number;
  discoveryTradeCount: number;
  validationWinRatePct: number | null;
  validationReturnPct: number | null;
  validationProfitFactor: number | null;
  validationExpectancyR: number | null;
  validationMaxDrawdownPct: number | null;
  validationTradeCount: number | null;
  plateauRobustnessPct: number;
  spec: StrategySpec;
}

export interface DiscoverySessionProgress {
  currentGeneration: number;
  totalGenerations: number;
  phase: 'idle' | 'ideation' | 'generation' | 'backtest' | 'diagnosis' | 'mutation' | 'validation' | 'tp_sl_pareto' | 'done';
  candidatesCreated: number;
  candidatesEvaluated: number;
  validatedCount: number;
  needsMoreTestingCount: number;
  rejectedCount: number;
  bestScore: number | null;
  bestCandidateId: string | null;
  paretoWinners?: ParetoCandidateSummary[];
  lineageStats?: Array<{
    lineageTag: string;
    attempts: number;
    validatedCount: number;
    bestScore: number;
    ucbScore: number;
  }>;
}

export interface DiscoverySession {
  id: string;
  name: string;
  status: DiscoverySessionStatus;
  mode: DiscoveryEngineMode;
  datasetId: string;
  crossDatasetIds: string[];
  timeframe: TimeframeId;
  config: DiscoverySessionConfig;
  progress: DiscoverySessionProgress;
  lastError: string | null;
  startedAt: number | null;
  updatedAt: number;
  finishedAt: number | null;
  createdAt: number;
}

export interface DiscoveryEvent {
  id: string;
  sessionId: string;
  level: 'info' | 'warn' | 'error' | 'success';
  phase: 'ideation' | 'generation' | 'backtest' | 'diagnosis' | 'mutation' | 'validation' | 'system';
  message: string;
  candidateId: string | null;
  createdAt: number;
}

export interface PromotedStrategy {
  id: string;
  candidateId: string;
  name: string;
  description: string;
  archetype: StrategyArchetype;
  spec: StrategySpec;
  sourceDatasetId: string;
  sourceTimeframe: TimeframeId;
  sourceDataTier: DatasetDataTier;
  validationSnapshot: {
    netReturnPct: number;
    profitFactor: number;
    expectancyR: number;
    maxDrawdownPct: number;
    tradeCount: number;
    winRatePct?: number;
    status: CandidateStatus;
  } | null;
  promotedAt: number;
  status: 'active' | 'archived';
}

export interface DiscoveryAiStatus {
  configured: boolean;
  model: string;
  offlineMode: boolean;
  cacheEntries?: number;
  callsRemainingSessionBudget?: number;
  message: string;
}
