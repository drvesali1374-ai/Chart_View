export type ExchangeId = 'binance' | 'bybit' | 'kucoin' | 'okx' | 'simulator';

export type MarketType = 'spot' | 'futures' | 'perpetual' | 'swap' | 'forex';

export type TimeframeId =
  | '1m'
  | '3m'
  | '5m'
  | '15m'
  | '30m'
  | '45m'
  | '1h'
  | '2h'
  | '4h'
  | '6h'
  | '12h'
  | '1D'
  | '3D'
  | '1W'
  | '1M';

export type CandleStatus = 'complete' | 'forming' | 'incomplete';

export interface Candle {
  /** Canonical UTC open timestamp in epoch milliseconds */
  openTime: number;
  /** Canonical UTC close timestamp in epoch milliseconds */
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Quote asset volume (optional supplementary exchange field; explicit null when unavailable) */
  quoteVolume?: number | null;
  /** Number of trades inside candle (optional; explicit null when unavailable) */
  tradesCount?: number | null;
  /** Taker buy base asset volume (optional; explicit null when unavailable) */
  takerBuyBaseVolume?: number | null;
  /** Taker buy quote asset volume (optional; explicit null when unavailable) */
  takerBuyQuoteVolume?: number | null;
  /** Completeness state of this candle */
  status: CandleStatus;
  /** Number of constituent base bars when aggregated (1 for base candles) */
  sourceBarsCount?: number;
  /** Expected constituent base bars for full bucket */
  expectedBarsCount?: number;
  /** Coverage ratio between 0 and 1 */
  coverageRatio?: number;
}

export type GapClassification =
  | 'api_gap'
  | 'market_closed_or_illiquid'
  | 'incomplete_boundary';

export interface DataGap {
  id: string;
  startTime: number;
  endTime: number;
  missingBars: number;
  durationMs: number;
  classification: GapClassification;
  note: string;
}

export type DatasetDataTier = 'orderflow_native' | 'ohlcv_only' | 'synthetic_test';

export type SupplementaryFieldStatus = 'native' | 'partial' | 'missing';

export interface SupplementaryFieldQuality {
  status: SupplementaryFieldStatus;
  presentCount: number;
  nullCount: number;
  zeroCount: number;
  nonZeroCount: number;
  coveragePercent: number;
}

export interface SupplementaryFieldsSummary {
  quoteVolume: SupplementaryFieldQuality;
  tradesCount: SupplementaryFieldQuality;
  takerBuyBaseVolume: SupplementaryFieldQuality;
  takerBuyQuoteVolume: SupplementaryFieldQuality;
}

export interface DatasetQualitySummary {
  totalCandles: number;
  completeCandles: number;
  incompleteCandles: number;
  formingCandles: number;
  invalidCandlesDropped: number;
  duplicateCandlesRemoved: number;
  gapCount: number;
  totalMissingBars: number;
  coveragePercent: number;
  dataTier?: DatasetDataTier;
  supplementaryFields?: SupplementaryFieldsSummary;
}

export interface DatasetMetadata {
  id: string;
  exchange: ExchangeId;
  marketType?: MarketType;
  symbol: string;
  baseTimeframe: TimeframeId;
  requestedStartTime: number;
  requestedEndTime: number;
  firstCandleTime: number | null;
  lastCandleTime: number | null;
  candleCount: number;
  createdAt: number;
  updatedAt: number;
  version: number;
  status: 'complete' | 'partial' | 'fetching' | 'paused' | 'error';
  quality: DatasetQualitySummary;
  gaps: DataGap[];
  lastError?: string;
}

export type IngestionJobStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface IngestionJob {
  id: string;
  datasetId: string;
  exchange: ExchangeId;
  marketType?: MarketType;
  symbol: string;
  timeframe: TimeframeId;
  requestedStartTime: number;
  requestedEndTime: number;
  /** Next UTC timestamp cursor to fetch from */
  cursorTime: number;
  status: IngestionJobStatus;
  totalEstimatedBars: number;
  fetchedBars: number;
  savedBars: number;
  requestsSucceeded: number;
  requestsFailed: number;
  retriesCount: number;
  batchLimit: number;
  progressPercent: number;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
  lastError?: string;
  logs: Array<{
    time: number;
    level: 'info' | 'warn' | 'error';
    message: string;
  }>;
}

export type ChartDisplayMode = 'candles' | 'line' | 'area';
export type DisplayTimezone = 'UTC' | 'Asia/Tehran' | 'Local';

export type DrawingToolType =
  | 'cursor'
  | 'trendline'
  | 'ray'
  | 'hline'
  | 'vline'
  | 'price_segment'
  | 'rectangle'
  | 'ruler';

export type LineStyleType = 'solid' | 'dashed' | 'dotted';

export interface DomainAnchor {
  /** Canonical UTC timestamp in ms */
  timeMs: number;
  /** Price level */
  price: number;
}

export interface DrawingStyle {
  color: string;
  lineWidth: number;
  lineStyle: LineStyleType;
  /** Independent border/line opacity in [0, 1]; defaults to 1 if omitted */
  strokeOpacity?: number;
  fillColor?: string;
  fillOpacity: number;
}

export interface DrawingObject {
  id: string;
  datasetId: string;
  symbol: string;
  type: Exclude<DrawingToolType, 'cursor'>;
  anchors: DomainAnchor[];
  style: DrawingStyle;
  label?: string;
  locked: boolean;
  visible: boolean;
  /** 'all' shows on every timeframe; string[] restricts to specific timeframes */
  visibleTimeframes: 'all' | TimeframeId[];
  createdAt: number;
  updatedAt: number;
}

/**
 * Strategy & Trade Overlay Architecture
 * Decoupled completely from chart rendering so strategies run on their native
 * timeframe and emit immutable domain events rendered cleanly across all timeframes.
 */
export type SignalDirection = 'long' | 'short';
export type LevelSourceMode = 'prev_day_hl' | 'key_price_levels';
export type AuxExitPolicy = 'opposite_only' | 'any_signal' | 'opposite_or_in_profit_any';

export type PositionStatus =
  | 'pending'
  | 'open'
  | 'closed_tp'
  | 'closed_sl'
  | 'closed_reversed'
  | 'closed_aux'
  | 'closed_manual';

export interface StrategySignal {
  id: string;
  strategyId: string;
  strategyName: string;
  symbol: string;
  sourceTimeframe: TimeframeId;
  direction: SignalDirection;
  signalTimeMs: number;
  signalPrice: number;
  executionFillPrice?: number;
  tpPrice?: number;
  slPrice?: number;
  label?: string;
  cycleId?: string;
  positionNumber?: 1 | 2 | 3;
}

export interface StrategyTrendOverlay {
  id: string;
  cycleId: string;
  trendNumber: number;
  direction: 'bullish' | 'bearish';
  startTimeMs: number;
  endTimeMs: number;
  startPrice: number;
  endPrice: number;
  minPrice: number;
  maxPrice: number;
  lengthBars: number;
  movePercent: number;
  priceRangeR: number;
  endCandleClass: 'A' | 'B' | 'C';
}

export interface StrategyDecisionMarker {
  id: string;
  cycleId: string;
  timeMs: number;
  price: number;
  high: number;
  low: number;
  candleClass: 'A' | 'B' | 'C';
  purpose: 'trend_end' | 'sl_trigger';
  evaluatedSide: 'upper' | 'lower';
  resultingDirection?: SignalDirection;
}

export interface StrategyDailyLevelSegment {
  dayKey: number;
  startTimeMs: number;
  endTimeMs: number;
  prevDailyHigh: number;
  prevDailyLow: number;
  prevDayClose: number | null;
}

export interface StrategyKeyLevelSegment {
  id: string;
  role: 'support' | 'resistance' | 'mixed';
  price: number;
  minPrice: number;
  maxPrice: number;
  startTimeMs: number;
  endTimeMs: number;
  touchCount: number;
  supportTouches: number;
  resistanceTouches: number;
  importanceScore: number;
  windowStartTimeMs: number;
  windowEndTimeMs: number;
  brokenAtLeastOnce?: boolean;
}

export type AuxSignalOutcome =
  | 'triggered_exit'
  | 'ignored_no_open_trade'
  | 'ignored_policy_mismatch'
  | 'ignored_already_closed'
  | 'unfilled_insufficient_data';

export interface StrategyAuxSignalOverlay {
  id: string;
  breakId: string;
  direction: SignalDirection;
  timeframe: TimeframeId;
  signalOpenTimeMs: number;
  signalCloseTimeMs: number;
  signalPrice: number;
  brokenLevel: number;
  levelSourceMode: LevelSourceMode;
  outcome: AuxSignalOutcome;
  executionTimeMs?: number;
  executionPrice?: number;
  tradeId?: string;
}

export type BreakLifecycleStatus =
  | 'waiting_expired'
  | 'replaced_opposite'
  | 'rejected_filters'
  | 'signal_generated'
  | 'legacy_cross'
  | 'open_waiting';

export interface StrategyBreakEventOverlay {
  id: string;
  cycleId: string;
  breakNumber: number;
  direction: SignalDirection;
  detectionMethod: 'Wick' | 'Close';
  breakTimeMs: number;
  breakPrice: number;
  brokenLevel: number;
  breakDistanceAtr: number;
  breakDistancePct: number;
  status: BreakLifecycleStatus;
  recoveryTimeMs?: number;
  recoveryPrice?: number;
  endTimeMs: number;
  recoveryBars?: number;
  volumePassed?: boolean;
  rsiPassed?: boolean;
  htfPassed?: boolean;
  rsiValue?: number | null;
  volumeRatio?: number | null;
  role?: 'primary' | 'auxiliary';
  levelSourceMode?: LevelSourceMode;
  levelTouchCount?: number;
  levelImportanceScore?: number;
}

export interface TradePositionEvent {
  id: string;
  strategyId: string;
  strategyName: string;
  symbol: string;
  sourceTimeframe: TimeframeId;
  direction: SignalDirection;
  signalTimeMs: number;
  entryTimeMs: number;
  entryPrice: number;
  exitTimeMs?: number;
  exitPrice?: number;
  takeProfit?: number;
  stopLoss?: number;
  status: PositionStatus;
  pnlPercent?: number;
  pnlValue?: number;
  qty?: number;
  cycleId?: string;
  positionNumber?: 1 | 2 | 3;
  entryTriggerReason?: 'initial_signal' | 'sl_followup_immediate' | 'sl_followup_next_candle';
  tpSource?: 'fixed_pct' | 'atr_mult';
  slSource?: 'fixed_pct' | 'atr_mult';
  exitReason?: 'tp' | 'sl' | 'reversed_by_cycle' | 'aux_fake_breakout' | 'open';
  auxExitTimeMs?: number;
  auxSignalCloseTimeMs?: number;
  auxSignalPrice?: number;
  auxTimeframe?: TimeframeId;
  auxSignalDirection?: SignalDirection;
}

export interface StrategyOverlayVisibility {
  showTrends: boolean;
  showDecisionCandles: boolean;
  showPositions: boolean;
  showTpSl: boolean;
  showDailyLevels?: boolean;
  showKeyLevels?: boolean;
  showBreaks?: boolean;
  showRecoveriesAndFilters?: boolean;
  showAuxSignals?: boolean;
  showAuxExits?: boolean;
}

export interface AdaptiveChartMarker {
  id: string;
  kind: 'transition_alert' | 'regime_shift' | 'health_transition';
  timeMs: number;
  barIndex: number;
  code: 'T' | 'R' | 'H';
  severity: 'info' | 'warning' | 'critical';
  titleFa: string;
  detailFa: string;
}

export interface AdaptiveOverlayVisibility {
  showTransitionAlerts: boolean; // 'T'
  showRegimeShifts: boolean; // 'R'
  showHealthEvents: boolean; // 'H'
  showRegimeSpans: boolean;
}

export interface AdaptiveChartOverlayData {
  runId: string;
  runName: string;
  symbol: string;
  timeframe: TimeframeId;
  markers: AdaptiveChartMarker[];
  regimeSpans: Array<{
    startTimeMs: number;
    endTimeMs: number;
    regime: string;
    labelFa: string;
  }>;
}

import type {
  TrendForecastOverlayData,
  TrendForecastOverlayVisibility,
} from './trendForensics';

export type { TrendForecastOverlayData, TrendForecastOverlayVisibility };

export interface StrategyOverlayDataset {
  strategyId: string;
  strategyName: string;
  color: string;
  visible: boolean;
  visibility?: StrategyOverlayVisibility;
  highlightedCycleId?: string | null;
  trends?: StrategyTrendOverlay[];
  decisionCandles?: StrategyDecisionMarker[];
  dailyLevels?: StrategyDailyLevelSegment[];
  keyLevels?: StrategyKeyLevelSegment[];
  breakEvents?: StrategyBreakEventOverlay[];
  auxSignals?: StrategyAuxSignalOverlay[];
  adaptiveOverlay?: AdaptiveChartOverlayData | null;
  adaptiveVisibility?: AdaptiveOverlayVisibility;
  trendForecastOverlay?: TrendForecastOverlayData | null;
  trendForecastVisibility?: TrendForecastOverlayVisibility;
  signals: StrategySignal[];
  trades: TradePositionEvent[];
}

