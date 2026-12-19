import type {
  DatasetDataTier,
  ExchangeId,
  MarketType,
  SupplementaryFieldsSummary,
  TimeframeId,
} from './market';

export type ResearchFamilyId =
  | 'R1_taker_flow'
  | 'R2_compression'
  | 'R3_path_efficiency'
  | 'R4_post_shock'
  | 'R7A_notrade_filter'
  | 'R7B_exit_diagnostic'
  | 'null_market';

export type ResearchEventFamilyId =
  | 'R1_taker_flow'
  | 'R2_compression'
  | 'R3_path_efficiency'
  | 'R4_post_shock';

export type SplitSegment = 'discovery' | 'validation' | 'holdout';

export type ResearchDecisionLabel = 'PASS' | 'KILL' | 'INCONCLUSIVE' | 'BLOCKED';

export type ResearchFailureReason =
  | 'insufficient_n'
  | 'insufficient_neff'
  | 'missing_orderflow_fields'
  | 'partial_orderflow_fields'
  | 'weak_edge_vs_control'
  | 'unstable_across_blocks'
  | 'failed_cost_stress'
  | 'synthetic_data_only'
  | 'lookahead_guard_blocked'
  | 'holdout_already_consumed'
  | 'small_validation_effect';

export type DirectionExpectation = 'continuation' | 'mean_reversion' | 'volatility_expansion' | 'diagnostic';

export interface CostAssumption {
  /** One-way fee in bps (e.g., 4 bps = 0.04% taker) */
  feeBpsPerSide: number;
  /** One-way slippage in bps (e.g., 2 bps = 0.02%) */
  slippageBpsPerSide: number;
}

export const DEFAULT_COST_ASSUMPTION: CostAssumption = {
  feeBpsPerSide: 4,
  slippageBpsPerSide: 2,
};

export interface ResearchDatasetProvenance {
  datasetId: string;
  exchange: ExchangeId;
  marketType: MarketType;
  symbol: string;
  baseTimeframe: TimeframeId;
  candleCount: number;
  completeCount: number;
  incompleteCount: number;
  formingCount: number;
  firstCandleTime: number | null;
  lastCandleTime: number | null;
  gapCount: number;
  coveragePercent: number;
  dataTier: DatasetDataTier;
  supplementaryFields: SupplementaryFieldsSummary;
  r1Eligible: boolean;
  r1BlockReason: string | null;
  r2ActivityProxy: 'tradesCount' | 'volume';
  r2DegradationNote: string | null;
  isSyntheticWarning: boolean;
}

export interface ResearchSplit {
  id: string;
  datasetId: string;
  timeframe: TimeframeId;
  purgeBars: number;
  discoveryStartMs: number;
  discoveryEndMs: number;
  validationStartMs: number;
  validationEndMs: number;
  holdoutStartMs: number;
  holdoutEndMs: number;
  discoveryBars: number;
  validationBars: number;
  holdoutBars: number;
  holdoutConsumed: boolean;
  consumedAt: number | null;
  createdAt: number;
}

export interface HoldoutAccessLog {
  id: string;
  splitId: string;
  datasetId: string;
  timeframe: TimeframeId;
  hypothesisId: string | null;
  runId: string | null;
  candidateSummary: string;
  accessedAt: number;
}

export type HypothesisStatus = 'draft' | 'active' | 'passed' | 'killed' | 'inconclusive';

export interface ResearchHypothesis {
  id: string;
  familyId: ResearchFamilyId;
  parentHypothesisId: string | null;
  title: string;
  directionExpectation: DirectionExpectation;
  horizonBars: number[];
  invalidationRule: string;
  costAssumption: CostAssumption;
  notes: string;
  status: HypothesisStatus;
  createdAt: number;
  updatedAt: number;
}

export interface BlockSignEntry {
  blockIndex: number;
  startTimeMs: number;
  endTimeMs: number;
  nEvents: number;
  diffVsControlPct: number;
  sign: 1 | -1 | 0;
}

export interface SlippageStressEntry {
  multiplier: 1 | 2 | 3;
  roundTripCostPct: number;
  netMeanAfterCostPct: number;
  netMedianAfterCostPct: number;
}

export interface HorizonMetrics {
  horizonBars: number;
  horizonLabel: string;
  nEvents: number;
  nEff: number;
  nControls: number;
  meanReturnPct: number;
  medianReturnPct: number;
  absMeanReturnPct: number;
  absMedianReturnPct: number;
  controlMeanReturnPct: number;
  controlMedianReturnPct: number;
  controlAbsMeanReturnPct: number;
  diffVsControlPct: number;
  absDiffVsControlPct: number;
  simpleSePct: number | null;
  rankIc: number | null;
  mfeMedianPct: number;
  mfeP25Pct: number;
  mfeP75Pct: number;
  maeMedianPct: number;
  maeP25Pct: number;
  maeP75Pct: number;
  winRatePct: number;
  blockSigns: BlockSignEntry[];
  blockStabilityPct: number;
  slippageStress: SlippageStressEntry[];
}

export interface EventStudyGroupResult {
  groupId: string;
  groupLabel: string;
  directionBias: 'long' | 'short' | 'magnitude';
  horizons: HorizonMetrics[];
  decision: ResearchDecisionLabel;
  failureReasons: ResearchFailureReason[];
  notes: string[];
}

export interface SensitivityCheckResult {
  label: string;
  paramSummary: string;
  primaryHorizonBars: number;
  groupId: string;
  nEvents: number;
  nEff: number;
  diffVsControlPct: number;
  netAfter1xCostPct: number;
  decision: ResearchDecisionLabel;
}

export interface EventStudyResult {
  familyId: ResearchEventFamilyId;
  familyLabel: string;
  timeframe: TimeframeId;
  splitSegment: SplitSegment;
  dataTier: DatasetDataTier;
  totalBarsEvaluated: number;
  usableCompleteBars: number;
  decision: ResearchDecisionLabel;
  failureReasons: ResearchFailureReason[];
  primaryHorizons: number[];
  groups: EventStudyGroupResult[];
  sensitivityChecks: SensitivityCheckResult[];
  warnings: string[];
  methodologyNote: string;
  diagnostics: Record<string, number | string | null>;
}

export interface NullMarketSeedSummary {
  seed: number;
  familyId: ResearchEventFamilyId;
  checkType: 'directional' | 'magnitude';
  primaryHorizonBars: number;
  groupId: string;
  nEvents: number;
  nEff: number;
  diffVsControlPct: number;
  decision: ResearchDecisionLabel;
}

export interface NullMarketModeReport {
  mode: 'random_walk' | 'volatility_clustered_rw';
  modeLabel: string;
  barsPerSeed: number;
  seedsUsed: number[];
  directionalTotalChecks: number;
  directionalFalsePasses: number;
  directionalMaxAbsDiffPct: number;
  magnitudeTotalChecks: number;
  magnitudePositiveChecks: number;
  magnitudeMeanDiffPct: number;
  entries: NullMarketSeedSummary[];
}

export interface NullMarketReport {
  executedAt: number;
  timeframe: TimeframeId;
  modes: NullMarketModeReport[];
  overallVerdict: 'clean' | 'warning';
  explanation: string;
}

export interface FundingScenarioEntry {
  ratePer8hPct: number;
  label: string;
  totalFundingImpactPct: number;
  totalFundingImpactValue: number;
  netPnlValueAfterFunding: number;
  netReturnPctAfterFunding: number;
}

export type R7AFilterFeature = 'volTermRatio' | 'atrPercentile' | 'activityRatio';

export interface R7AResult {
  familyId: 'R7A_notrade_filter';
  strategyId: 'trend_staged_v1' | 'fake_breakout_v1';
  timeframe: TimeframeId;
  splitSegment: SplitSegment;
  feature: R7AFilterFeature;
  featureLabel: string;
  operator: 'lte' | 'gte';
  threshold: number;
  proxyNote: string | null;
  initialTradesCount: number;
  removedTradesCount: number;
  keptTradesCount: number;
  initialNetPnlValue: number;
  removedNetPnlValue: number;
  keptNetPnlValue: number;
  netImprovementValue: number;
  initialWinRatePct: number;
  keptWinRatePct: number;
  missedProfitableTradesCount: number;
  missedProfitablePnlValue: number;
  avoidedLossTradesCount: number;
  avoidedLossPnlValue: number;
  fundingSensitivity: FundingScenarioEntry[];
  warnings: string[];
  decision: ResearchDecisionLabel;
  failureReasons: ResearchFailureReason[];
}

export interface R7BVariantResult {
  variantId: string;
  label: string;
  exitRuleSummary: string;
  tradesEvaluated: number;
  ambiguousBarsCount: number;
  baselineTotalR: number;
  counterfactualTotalR: number;
  deltaTotalR: number;
  baselineNetPnlValue: number;
  counterfactualNetPnlValue: number;
  deltaNetPnlValue: number;
  avgHoldBarsBaseline: number;
  avgHoldBarsCounterfactual: number;
  fundingSensitivity: FundingScenarioEntry[];
}

export interface R7BResult {
  familyId: 'R7B_exit_diagnostic';
  banner: string;
  strategyId: 'trend_staged_v1' | 'fake_breakout_v1';
  timeframe: TimeframeId;
  splitSegment: SplitSegment;
  totalTradesEvaluated: number;
  totalAmbiguousBarsResolvedSl: number;
  variants: R7BVariantResult[];
  warnings: string[];
  decision: ResearchDecisionLabel;
  failureReasons: ResearchFailureReason[];
}

export type ResearchRunPayload =
  | EventStudyResult
  | NullMarketReport
  | R7AResult
  | R7BResult;

export interface ResearchRunSummary {
  headline: string;
  primaryMetricLabel: string;
  primaryMetricValue: string;
  nEvents: number;
  nEff: number;
  familyLabel: string;
}

export interface ResearchRunRecord {
  id: string;
  hypothesisId: string | null;
  familyId: ResearchFamilyId;
  datasetId: string;
  splitId: string | null;
  splitSegment: SplitSegment | 'synthetic';
  timeframe: TimeframeId;
  dataTier: DatasetDataTier;
  decisionLabel: ResearchDecisionLabel;
  failureReasons: ResearchFailureReason[];
  summary: ResearchRunSummary;
  payload: ResearchRunPayload;
  createdAt: number;
}

export interface ExecuteResearchRunRequest {
  hypothesisId?: string | null;
  familyId: ResearchEventFamilyId;
  datasetId: string;
  timeframe: TimeframeId;
  splitSegment: 'discovery' | 'validation';
  includeSensitivity?: boolean;
  costAssumption?: CostAssumption;
  options?: {
    r1QuantileWindow?: number;
    r1HighQuantile?: number;
    r2RatioThreshold?: number;
    r2DurationSplitBars?: number;
    r3Window?: number;
    r3ImpulseAtrMult?: number;
    r3ErThreshold?: number;
    r4ShockAtrMult?: number;
    r4StrongClvThreshold?: number;
  };
}
