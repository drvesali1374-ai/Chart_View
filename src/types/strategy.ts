import type {
  AuxExitPolicy,
  AuxSignalOutcome,
  BreakLifecycleStatus,
  ChartDisplayMode,
  DisplayTimezone,
  LevelSourceMode,
  MarketType,
  SignalDirection,
  StrategyAuxSignalOverlay,
  StrategyBreakEventOverlay,
  StrategyDailyLevelSegment,
  StrategyDecisionMarker,
  StrategyKeyLevelSegment,
  StrategyOverlayDataset,
  StrategyTrendOverlay,
  TimeframeId,
} from './market';

export type TrendSearchMethod = 'no_overlap' | 'gap_overlap';
export type ExecutionMode = 'net_tv' | 'isolated_hedge';
export type AmbiguousBarPolicy = 'tv_ohlc' | 'conservative_sl' | 'optimistic_tp';
export type CandleClass = 'A' | 'B' | 'C';
export type BreakDetectionMethod = 'Wick' | 'Close';
export type HtfConfirmationSource = 'signalCandleClose' | 'previousDayClose';

export type TrendStagedParams = {
  minBars: number;
  maxBars: number;
  minMovePercent: number; // N
  trendSearchMethod: TrendSearchMethod;
  gapBars: number;
  entryWindowMultiplier: number; // Default 2 -> Max Entry Window = entryWindowMultiplier * L
  tpPercentM: number; // M
  slPercentK: number; // K
  pos1SizePct: number;
  pos2SizePct: number;
  pos3SizePct: number;
};

export type StageDirectionMode = 'same' | 'opposite';
export type StageEntryTiming = 'immediate_on_sl' | 'next_candle_open';
export type TradeEntryTriggerReason =
  | 'initial_signal'
  | 'sl_followup_immediate'
  | 'sl_followup_next_candle';

export type FakeBreakoutParams = {
  // Primary level source
  levelSourceMode: LevelSourceMode;
  keyLevelLookbackBars: number;
  keyLevelMinTouches: number;
  keyLevelClusterTolerancePct: number;
  keyLevelMaxCount: number;

  // Primary Fake Breakout core & filters
  atrPeriod: number;
  rsiPeriod: number;
  avgVolPeriod: number;
  lookback: number;
  rsiLongThreshold: number;
  rsiShortThreshold: number;
  volMultLong: number;
  volMultShort: number;
  breakAtrMultiplierLong: number;
  breakAtrMultiplierShort: number;
  breakDetectionMethod: BreakDetectionMethod;
  enableBreakLifecycleManagement: boolean;
  breakSequenceLifetime: number;
  enableMeaningfulBreakFilter: boolean;
  htfConfirmationSource: HtfConfirmationSource;
  tpLongMult: number | null;
  slLongMult: number | null;
  tpShortMult: number | null;
  slShortMult: number | null;
  longFixedTp: number | null;
  longFixedSl: number | null;
  shortFixedTp: number | null;
  shortFixedSl: number | null;
  positionSizePct: number;

  // Multi-stage follow-up management (Primary Fake Breakout only: P1 -> P2 -> P3)
  enableP2: boolean;
  p2DirectionMode: StageDirectionMode;
  p2EntryTiming: StageEntryTiming;
  p2TpLongMult: number | null;
  p2SlLongMult: number | null;
  p2TpShortMult: number | null;
  p2SlShortMult: number | null;
  p2LongFixedTp: number | null;
  p2LongFixedSl: number | null;
  p2ShortFixedTp: number | null;
  p2ShortFixedSl: number | null;

  enableP3: boolean;
  p3DirectionMode: StageDirectionMode;
  p3EntryTiming: StageEntryTiming;
  p3TpLongMult: number | null;
  p3SlLongMult: number | null;
  p3TpShortMult: number | null;
  p3SlShortMult: number | null;
  p3LongFixedTp: number | null;
  p3LongFixedSl: number | null;
  p3ShortFixedTp: number | null;
  p3ShortFixedSl: number | null;

  // Auxiliary Fake Breakout (Exit Management)
  enableAuxExit: boolean;
  auxTimeframe: TimeframeId;
  auxExitPolicy: AuxExitPolicy;
  auxLevelSourceMode: LevelSourceMode;
  auxAtrPeriod: number;
  auxRsiPeriod: number;
  auxAvgVolPeriod: number;
  auxLookback: number;
  auxRsiLongThreshold: number;
  auxRsiShortThreshold: number;
  auxVolMultLong: number;
  auxVolMultShort: number;
  auxBreakAtrMultiplierLong: number;
  auxBreakAtrMultiplierShort: number;
  auxBreakDetectionMethod: BreakDetectionMethod;
  auxEnableBreakLifecycleManagement: boolean;
  auxBreakSequenceLifetime: number;
  auxEnableMeaningfulBreakFilter: boolean;
  auxHtfConfirmationSource: HtfConfirmationSource;
  auxKeyLevelLookbackBars: number;
  auxKeyLevelMinTouches: number;
  auxKeyLevelClusterTolerancePct: number;
  auxKeyLevelMaxCount: number;
};

export interface BacktestAccountConfig {
  initialCapital: number;
  commissionPct: number;
  slippagePct: number;
  qtyStep: number;
  executionMode: ExecutionMode;
  ambiguousBarPolicy: AmbiguousBarPolicy;
}

export type StrategyParamGroup =
  | 'trend'
  | 'risk'
  | 'stage_p2'
  | 'stage_p3'
  | 'sizing'
  | 'indicators'
  | 'key_levels'
  | 'breakout'
  | 'filters'
  | 'aux_breakout'
  | 'setup_trigger'
  | 'htf_levels'
  | 'psychology'
  | 'exit_management';

export interface StrategyParamField {
  key: string;
  label: string;
  group: StrategyParamGroup;
  type: 'number' | 'select' | 'boolean' | 'nullable_number';
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
  nullablePlaceholder?: string;
  description?: string;
  options?: Array<{ value: string; label: string }>;
  visibleWhen?: (params: Record<string, unknown>) => boolean;
  disabledWhen?: (params: Record<string, unknown>) => boolean;
}

export type CycleEndReason =
  | 'tp_hit'
  | 'sl_3_failed'
  | 'time_expired'
  | 'reversed_by_cycle'
  | 'aux_fake_breakout'
  | 'open_at_end'
  | 'no_next_bar';

export interface AuxExitDetails {
  auxTimeframe: TimeframeId;
  auxExitPolicy: AuxExitPolicy;
  auxLevelSourceMode: LevelSourceMode;
  auxBreakId: string;
  auxSignalTimeMs: number;
  auxSignalCloseTimeMs: number;
  auxSignalPrice: number;
  auxSignalDirection: SignalDirection;
  auxBrokenLevel: number;
  auxExecutionTimeMs: number;
  auxExecutionPrice: number;
}

export interface StrategyTrade {
  id: string;
  cycleId: string;
  cycleNumber: number;
  positionNumber: 1 | 2 | 3;
  direction: SignalDirection;
  signalBarIdx: number;
  signalTimeMs: number;
  signalPrice?: number;
  signalCandleClass: CandleClass;
  entryBarIdx: number;
  entryTimeMs: number;
  entryPrice: number;
  qty: number;
  notionalValue: number;
  equityAtDecision: number;
  sizePct: number;
  tpPrice: number;
  slPrice: number;
  tpSource?: 'fixed_pct' | 'atr_mult';
  slSource?: 'fixed_pct' | 'atr_mult';
  entryTriggerReason?: TradeEntryTriggerReason;
  triggeredByTradeId?: string;
  triggeredBySlPrice?: number;
  exitBarIdx?: number;
  exitTimeMs?: number;
  exitPrice?: number;
  exitReason: 'tp' | 'sl' | 'reversed_by_cycle' | 'aux_fake_breakout' | 'open';
  grossPnl: number;
  commissionPaid: number;
  netPnl: number;
  pnlPercentOnNotional: number;
  pnlPercentOnEquity: number;
  holdingBars: number;
  bothTargetsTouchedOnBar?: boolean;
  reversingCycleId?: string;
  auxExitDetails?: AuxExitDetails;
}

export interface BreakLifecycleRecord {
  id: string;
  breakNumber: number;
  direction: SignalDirection;
  detectionMethod: BreakDetectionMethod;
  mode: 'lifecycle' | 'legacy';
  breakBarIdx: number;
  breakTimeMs: number;
  breakPrice: number;
  brokenLevel: number;
  breakDistanceAbs: number;
  breakDistanceAtr: number;
  breakDistancePct: number;
  atrAtBreak: number;
  status: BreakLifecycleStatus;
  endBarIdx: number;
  endTimeMs: number;
  recoveryBarIdx?: number;
  recoveryTimeMs?: number;
  recoveryPrice?: number;
  recoveryBars?: number;
  volumePassed?: boolean;
  rsiPassed?: boolean;
  htfPassed?: boolean;
  volumeRatio?: number | null;
  rsiValue?: number | null;
  htfLevel?: number | null;
  signalPrice?: number;
  entryPrice?: number;
  tpPrice?: number;
  slPrice?: number;
  tpSource?: 'fixed_pct' | 'atr_mult';
  slSource?: 'fixed_pct' | 'atr_mult';
  cycleId?: string;
  tradeId?: string;
  tradeExitReason?: StrategyTrade['exitReason'];
  tradeNetPnl?: number;
  rejectionReasons: string[];
  role?: 'primary' | 'auxiliary';
  levelSourceMode?: LevelSourceMode;
  levelTouchCount?: number;
  levelImportanceScore?: number;
  levelWindowStartMs?: number;
  levelWindowEndMs?: number;
  auxSignalOutcome?: AuxSignalOutcome;
  auxExecutionTimeMs?: number;
  auxExecutionPrice?: number;
  targetTradeId?: string;
}

export interface FakeBreakoutAnalytics {
  totalMeaningfulBreaks: number;
  longBreaks: number;
  shortBreaks: number;
  recoveredCount: number;
  expiredBeforeRecovery: number;
  replacedByOpposite: number;
  rejectedByFilters: number;
  rejectedByVolume: number;
  rejectedByRsi: number;
  rejectedByHtf: number;
  signalsGenerated: number;
  longSignals: number;
  shortSignals: number;
  unfilledNoNextBar: number;
  avgBreakDistanceAtr: number;
  avgBreakDistancePct: number;
  avgBarsToRecovery: number;
  signalConversionRate: number;
  recoveryRate: number;
  tpCount: number;
  slCount: number;
  reversedCount: number;
  auxExitCount: number;
  openCount: number;
  detectionMethod: BreakDetectionMethod;
  htfSource: HtfConfirmationSource;
  lifecycleEnabled: boolean;

  // Multi-stage follow-up metrics (P1 -> P2 -> P3)
  multiStageEnabled?: boolean;
  p2Enabled?: boolean;
  p3Enabled?: boolean;
  p1Count?: number;
  p1TpCount?: number;
  p1SlCount?: number;
  p1AuxCount?: number;
  p2Count?: number;
  p2TpCount?: number;
  p2SlCount?: number;
  p2AuxCount?: number;
  p3Count?: number;
  p3TpCount?: number;
  p3SlCount?: number;
  p3AuxCount?: number;

  // Level source & Key Levels metrics
  levelSourceMode: LevelSourceMode;
  keyLevelsDetectedCount: number;
  avgKeyLevelTouches: number;

  // Auxiliary Fake Breakout metrics
  auxEnabled: boolean;
  auxTimeframe?: TimeframeId;
  auxExitPolicy?: AuxExitPolicy;
  auxLevelSourceMode?: LevelSourceMode;
  auxBreaksTotal: number;
  auxSignalsTotal: number;
  auxExitsTriggered: number;
  auxSignalsIgnoredNoOpenTrade: number;
  auxSignalsIgnoredPolicyMismatch: number;
  auxSignalsIgnoredAlreadyClosed: number;
  auxUnfilledInsufficientData: number;
}

export interface StrategyCycle {
  id: string;
  cycleNumber: number;
  trend: StrategyTrendOverlay;
  startBarIdx: number;
  endBarIdx: number;
  L: number;
  R: number;
  D: number;
  threshold25: number;
  endCandleClass: CandleClass;
  windowStartBarIdx: number;
  windowEndBarIdx: number;
  windowBarsAllowed: number;
  entryWindowMultiplier?: number;
  positionsOpened: number;
  trades: StrategyTrade[];
  decisionMarkers: StrategyDecisionMarker[];
  status: 'active' | 'completed';
  endReason: CycleEndReason;
  endTimeMs: number;
  totalNetPnl: number;
  totalCommission: number;
  pnlAttributable: boolean;
}

export interface EquityPoint {
  barIdx: number;
  timeMs: number;
  equity: number;
  cash: number;
  unrealizedPnl: number;
  drawdownValue: number;
  drawdownPercent: number;
  netPositionUnits: number;
}

export interface BucketPerformanceStats {
  label: string;
  count: number;
  wins: number;
  losses: number;
  reversed: number;
  openCount: number;
  winRate: number;
  grossProfit: number;
  grossLoss: number;
  netPnl: number;
  avgPnl: number;
  profitFactor: number;
}

export interface PeriodPerformanceStats {
  periodKey: string;
  startTimeMs: number;
  endTimeMs: number;
  trendsCount: number;
  cyclesCount: number;
  tpCyclesCount: number;
  tradesCount: number;
  wins: number;
  winRate: number;
  netPnl: number;
  returnPercent: number;
  maxDrawdownPercent: number;
  profitFactor: number;
}

export interface StrategyAnalyticsSummary {
  initialCapital: number;
  finalEquity: number;
  netProfit: number;
  netProfitPercent: number;
  grossProfit: number;
  grossLoss: number;
  profitFactor: number;
  expectancyPerTrade: number;
  payoffRatio: number;
  maxDrawdownValue: number;
  maxDrawdownPercent: number;
  maxDrawdownDurationBars: number;
  returnOverMaxDrawdown: number;
  totalCommission: number;
  avgHoldingBars: number;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;

  totalTrends: number;
  bullishTrends: number;
  bearishTrends: number;
  avgTrendLengthBars: number;
  avgTrendMovePercent: number;
  avgTrendRangeR: number;

  totalCycles: number;
  cyclesWithTrades: number;
  cyclesEndedByTp: number;
  cyclesEndedByTpP1: number;
  cyclesEndedByTpP2: number;
  cyclesEndedByTpP3: number;
  cyclesEndedBy3Sl: number;
  cyclesEndedByTimeExpired: number;
  cyclesEndedByReversal: number;
  cyclesOpenAtEnd: number;
  cycleSuccessRate: number;

  totalClosedTrades: number;
  openTradesCount: number;
  winningTrades: number;
  losingTrades: number;
  reversedTradesCount: number;
  ambiguousBarTradesCount: number;
  winRate: number;
  avgWin: number;
  avgLoss: number;

  byPositionSlot: {
    p1: BucketPerformanceStats;
    p2: BucketPerformanceStats;
    p3: BucketPerformanceStats;
  };
  byDirection: {
    long: BucketPerformanceStats;
    short: BucketPerformanceStats;
  };
  byDecisionClass: {
    A: BucketPerformanceStats;
    B: BucketPerformanceStats;
    C: BucketPerformanceStats;
  };
  byPeriod: PeriodPerformanceStats[];
  fakeBreakoutStats?: FakeBreakoutAnalytics;
}

export interface StrategyBacktestResult {
  strategyId: string;
  strategyName: string;
  datasetId: string;
  symbol: string;
  exchange: string;
  marketType: MarketType;
  timeframe: TimeframeId;
  rangeStartMs: number;
  rangeEndMs: number;
  candlesCount: number;
  formingBarsSkipped: number;
  params: Record<string, unknown>;
  account: BacktestAccountConfig;
  trends: StrategyTrendOverlay[];
  decisionMarkers: StrategyDecisionMarker[];
  cycles: StrategyCycle[];
  trades: StrategyTrade[];
  equityCurve: EquityPoint[];
  summary: StrategyAnalyticsSummary;
  executionMs: number;
  warnings: string[];
  dailyLevels?: StrategyDailyLevelSegment[];
  keyLevels?: StrategyKeyLevelSegment[];
  breakEvents?: StrategyBreakEventOverlay[];
  breakLifecycles?: BreakLifecycleRecord[];
  auxSignals?: StrategyAuxSignalOverlay[];
  auxBreakLifecycles?: BreakLifecycleRecord[];
  auxDailyLevels?: StrategyDailyLevelSegment[];
  auxKeyLevels?: StrategyKeyLevelSegment[];
}

export interface StrategyDefinition<TParams extends Record<string, unknown> = Record<string, unknown>> {
  id: string;
  name: string;
  shortName: string;
  version: string;
  description: string;
  isPromoted?: boolean;
  promotedStrategyId?: string;
  sourceCandidateId?: string;
  parameterSchema: StrategyParamField[];
  defaultParams: TParams;
  validateParams: (params: TParams) => { valid: boolean; errors: string[] };
  runBacktest: (input: {
    datasetId: string;
    symbol: string;
    exchange: string;
    marketType: MarketType;
    timeframe: TimeframeId;
    candles: import('./market').Candle[];
    auxCandles?: import('./market').Candle[];
    params: TParams;
    account: BacktestAccountConfig;
  }) => StrategyBacktestResult;
}

export interface StrategyPreset {
  id: string;
  strategyId: string;
  name: string;
  params: Record<string, unknown>;
  account: BacktestAccountConfig;
  createdAt: number;
  updatedAt: number;
}

export interface PinnedStrategyRun {
  id: string;
  label: string;
  strategyId: string;
  strategyName: string;
  datasetId: string;
  symbol: string;
  exchange: string;
  marketType: MarketType;
  timeframe: TimeframeId;
  rangeStartMs: number;
  rangeEndMs: number;
  params: Record<string, unknown>;
  account: BacktestAccountConfig;
  summary: StrategyAnalyticsSummary;
  compactEquity: Array<{ timeMs: number; equity: number; drawdownPercent: number }>;
  createdAt: number;
}

export interface PersistedOptimizerConfig {
  param1Key: string;
  p1Min: number;
  p1Max: number;
  p1Step: number;
  useParam2: boolean;
  param2Key: string;
  p2Min: number;
  p2Max: number;
  p2Step: number;
  objective: string;
  wfSegments: number;
  updatedAt: number;
}

export interface StrategyActiveConfig {
  strategyId: string;
  params: Record<string, unknown>;
  account: BacktestAccountConfig;
  selectedPresetId?: string | null;
  optimizerConfig?: PersistedOptimizerConfig | null;
  updatedAt: number;
}

export type GeneralOptimizerObjective =
  | 'max_winrate_constrained'
  | 'balanced_stability'
  | 'max_risk_adjusted'
  | 'profit_factor';

export interface GeneralOptimizerParamSelection {
  key: string;
  enabled: boolean;
  min?: number;
  max?: number;
  step?: number;
  discreteValues?: Array<string | number | boolean>;
}

export interface GeneralOptimizerCandidateResult {
  rank: number;
  params: Record<string, unknown>;
  changedKeys: string[];
  stageLabel: string;
  discoveryScore: number;
  plateauStabilityPct: number;
  discoverySummary: {
    netProfitPercent: number;
    profitFactor: number;
    winRate: number;
    maxDrawdownPercent: number;
    returnOverMaxDrawdown: number;
    totalClosedTrades: number;
    expectancyPerTrade: number;
  };
  validationSummary: {
    netProfitPercent: number;
    profitFactor: number;
    winRate: number;
    maxDrawdownPercent: number;
    returnOverMaxDrawdown: number;
    totalClosedTrades: number;
    expectancyPerTrade: number;
  } | null;
}

export interface GeneralOptimizerAttributionEntry {
  paramKey: string;
  label: string;
  bestValue: unknown;
  baselineValue: unknown;
  deltaObjective: number;
  deltaWinRatePct: number;
  deltaReturnPct: number;
  effectType: 'single' | 'interaction';
}

export interface GeneralOptimizationRun {
  id: string;
  strategyId: string;
  strategyName: string;
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  objective: GeneralOptimizerObjective;
  selectedGroups: StrategyParamGroup[];
  evaluationsCount: number;
  durationMs: number;
  baselineDiscovery: GeneralOptimizerCandidateResult['discoverySummary'];
  baselineValidation: GeneralOptimizerCandidateResult['validationSummary'];
  bestCandidate: GeneralOptimizerCandidateResult | null;
  topCandidates: GeneralOptimizerCandidateResult[];
  paretoHighlights: Array<{
    objective: GeneralOptimizerObjective;
    label: string;
    candidate: GeneralOptimizerCandidateResult;
  }>;
  attribution: GeneralOptimizerAttributionEntry[];
  warnings: string[];
  createdAt: number;
}

export interface WorkspacePersistedState {
  activeSection?: 'data' | 'chart' | 'strategy' | 'research' | 'discovery' | 'adaptive' | 'trend_forensics';
  selectedDatasetId?: string | null;
  selectedStrategyId?: string;
  strategyWorkspace?: {
    activeTab?: 'overview' | 'analytics' | 'cycles' | 'optimizer';
    timeframe?: TimeframeId;
    rangeStartMs?: number | null;
    rangeEndMs?: number | null;
    overlayVisibility?: Record<string, boolean>;
  };
  chartWorkspace?: {
    timeframe?: TimeframeId;
    displayMode?: ChartDisplayMode;
    timezone?: DisplayTimezone;
    snapEnabled?: boolean;
    strategyLayerEnabled?: boolean;
    strategyVisibility?: Record<string, boolean>;
    adaptiveVisibility?: Record<string, boolean>;
    trendForecastVisibility?: Record<string, boolean | string>;
    inspectorOpen?: boolean;
  };
  adaptiveWorkspace?: {
    activeTab?: 'overview' | 'early_warning' | 'router' | 'health' | 'replay' | 'optimizer';
    statusPanelCollapsed?: boolean;
    selectedDatasetId?: string;
    selectedTimeframe?: TimeframeId;
    selectedRunId?: string | null;
  };
  trendForensicsWorkspace?: {
    activeTab?: 'overview' | 'events' | 'anatomy' | 'genomes' | 'library' | 'forecast' | 'researcher' | 'optimizer';
    selectedDatasetId?: string;
    selectedTimeframe?: TimeframeId;
    selectedRunId?: string | null;
    knowledgeAdapterEnabled?: boolean;
  };
  dataManager?: {
    exchange?: string;
    marketType?: MarketType;
    symbol?: string;
    timeframe?: TimeframeId;
    rangePreset?: string;
    inspectTf?: TimeframeId;
    tableOrder?: 'asc' | 'desc';
    displayTz?: DisplayTimezone;
  };
}

export type { StrategyOverlayDataset };
