import type {
  AuxExitPolicy,
  Candle,
  LevelSourceMode,
  MarketType,
  SignalDirection,
  StrategyAuxSignalOverlay,
  StrategyBreakEventOverlay,
  StrategyDailyLevelSegment,
  StrategyDecisionMarker,
  StrategyKeyLevelSegment,
  StrategyTrendOverlay,
  TimeframeId,
} from '../../types/market';
import type {
  AmbiguousBarPolicy,
  BacktestAccountConfig,
  BreakLifecycleRecord,
  EquityPoint,
  FakeBreakoutAnalytics,
  FakeBreakoutParams,
  StrategyBacktestResult,
  StrategyCycle,
  StrategyDefinition,
  StrategyTrade,
  TradeEntryTriggerReason,
} from '../../types/strategy';
import { getTimeframeMs, isTimeframeCompatible, TIMEFRAME_SPECS } from '../timeframes';
import { computeStrategyAnalytics } from './analytics';
import { buildCausalKeyLevelSeries, type KeyPriceLevelSeries } from './keyPriceLevels';

export const TEHRAN_OFFSET_MS = 3.5 * 3600 * 1000;
const MS_PER_DAY = 86_400_000;

export const DEFAULT_FAKE_BREAKOUT_PARAMS: FakeBreakoutParams = {
  levelSourceMode: 'prev_day_hl',
  keyLevelLookbackBars: 120,
  keyLevelMinTouches: 3,
  keyLevelClusterTolerancePct: 0.35,
  keyLevelMaxCount: 6,

  atrPeriod: 14,
  rsiPeriod: 14,
  avgVolPeriod: 50,
  lookback: 50,
  rsiLongThreshold: 30,
  rsiShortThreshold: 70,
  volMultLong: 0.2,
  volMultShort: 0.2,
  breakAtrMultiplierLong: 0.2,
  breakAtrMultiplierShort: 0.2,
  breakDetectionMethod: 'Wick',
  enableBreakLifecycleManagement: true,
  breakSequenceLifetime: 0,
  enableMeaningfulBreakFilter: true,
  htfConfirmationSource: 'signalCandleClose',
  tpLongMult: 20,
  slLongMult: 6,
  tpShortMult: 24,
  slShortMult: 4,
  longFixedTp: null,
  longFixedSl: null,
  shortFixedTp: null,
  shortFixedSl: 6,
  positionSizePct: 20,

  enableP2: false,
  p2DirectionMode: 'opposite',
  p2EntryTiming: 'immediate_on_sl',
  p2TpLongMult: 20,
  p2SlLongMult: 6,
  p2TpShortMult: 24,
  p2SlShortMult: 4,
  p2LongFixedTp: null,
  p2LongFixedSl: null,
  p2ShortFixedTp: null,
  p2ShortFixedSl: null,

  enableP3: false,
  p3DirectionMode: 'opposite',
  p3EntryTiming: 'immediate_on_sl',
  p3TpLongMult: 20,
  p3SlLongMult: 6,
  p3TpShortMult: 24,
  p3SlShortMult: 4,
  p3LongFixedTp: null,
  p3LongFixedSl: null,
  p3ShortFixedTp: null,
  p3ShortFixedSl: null,

  enableAuxExit: false,
  auxTimeframe: '15m',
  auxExitPolicy: 'opposite_only',
  auxLevelSourceMode: 'prev_day_hl',
  auxAtrPeriod: 14,
  auxRsiPeriod: 14,
  auxAvgVolPeriod: 50,
  auxLookback: 50,
  auxRsiLongThreshold: 30,
  auxRsiShortThreshold: 70,
  auxVolMultLong: 0.2,
  auxVolMultShort: 0.2,
  auxBreakAtrMultiplierLong: 0.2,
  auxBreakAtrMultiplierShort: 0.2,
  auxBreakDetectionMethod: 'Wick',
  auxEnableBreakLifecycleManagement: true,
  auxBreakSequenceLifetime: 0,
  auxEnableMeaningfulBreakFilter: true,
  auxHtfConfirmationSource: 'signalCandleClose',
  auxKeyLevelLookbackBars: 120,
  auxKeyLevelMinTouches: 3,
  auxKeyLevelClusterTolerancePct: 0.35,
  auxKeyLevelMaxCount: 6,
};

const NULLABLE_TARGET_KEYS = new Set<keyof FakeBreakoutParams>([
  'tpLongMult',
  'slLongMult',
  'tpShortMult',
  'slShortMult',
  'longFixedTp',
  'longFixedSl',
  'shortFixedTp',
  'shortFixedSl',
  'p2TpLongMult',
  'p2SlLongMult',
  'p2TpShortMult',
  'p2SlShortMult',
  'p2LongFixedTp',
  'p2LongFixedSl',
  'p2ShortFixedTp',
  'p2ShortFixedSl',
  'p3TpLongMult',
  'p3SlLongMult',
  'p3TpShortMult',
  'p3SlShortMult',
  'p3LongFixedTp',
  'p3LongFixedSl',
  'p3ShortFixedTp',
  'p3ShortFixedSl',
]);

export function mergeFakeBreakoutParams(
  raw?: Partial<FakeBreakoutParams> | Record<string, unknown>
): FakeBreakoutParams {
  const out: Record<string, unknown> = { ...DEFAULT_FAKE_BREAKOUT_PARAMS };
  if (!raw) return out as FakeBreakoutParams;
  for (const key of Object.keys(DEFAULT_FAKE_BREAKOUT_PARAMS) as Array<keyof FakeBreakoutParams>) {
    if (Object.prototype.hasOwnProperty.call(raw, key) && raw[key] !== undefined) {
      if (NULLABLE_TARGET_KEYS.has(key)) {
        const v = raw[key];
        if (v === null || v === '') {
          out[key] = null;
        } else {
          const n = Number(v);
          out[key] = Number.isFinite(n) ? n : null;
        }
      } else {
        out[key] = raw[key];
      }
    }
  }
  return out as FakeBreakoutParams;
}

export interface PreviousDailyLevelsSeries {
  prevDailyHigh: Array<number | null>;
  prevDailyLow: Array<number | null>;
  prevDayClose: Array<number | null>;
  dayKeyByBar: number[];
  segments: StrategyDailyLevelSegment[];
}

export function getTehranDayKey(utcMs: number): number {
  return Math.floor((utcMs + TEHRAN_OFFSET_MS) / MS_PER_DAY);
}

/**
 * Computes strictly causal previous-trading-day High, Low, and Close aligned to UTC+3:30 (Tehran).
 * Zero lookahead: candles from the current calendar day NEVER influence that same day's prev levels.
 * Forming candles never mutate day statistics.
 */
export function calculateTehranPreviousDailyLevels(candles: Candle[]): PreviousDailyLevelsSeries {
  const n = candles.length;
  const prevDailyHigh: Array<number | null> = new Array(n).fill(null);
  const prevDailyLow: Array<number | null> = new Array(n).fill(null);
  const prevDayClose: Array<number | null> = new Array(n).fill(null);
  const dayKeyByBar: number[] = new Array(n).fill(0);
  const segments: StrategyDailyLevelSegment[] = [];

  if (n === 0) {
    return { prevDailyHigh, prevDailyLow, prevDayClose, dayKeyByBar, segments };
  }

  let lastCompletedDay: { high: number; low: number; lastClose: number } | null = null;
  let currentDayKey: number | null = null;
  let currentDayStats: { high: number; low: number; lastClose: number; hasClosedBar: boolean } | null =
    null;

  let activeSegment: StrategyDailyLevelSegment | null = null;

  for (let i = 0; i < n; i++) {
    const bar = candles[i];
    const dk = getTehranDayKey(bar.openTime);
    dayKeyByBar[i] = dk;

    if (currentDayKey === null || dk !== currentDayKey) {
      if (currentDayStats && currentDayStats.hasClosedBar) {
        lastCompletedDay = {
          high: currentDayStats.high,
          low: currentDayStats.low,
          lastClose: currentDayStats.lastClose,
        };
      }
      if (activeSegment) {
        segments.push(activeSegment);
        activeSegment = null;
      }

      currentDayKey = dk;
      currentDayStats = {
        high: -Infinity,
        low: Infinity,
        lastClose: 0,
        hasClosedBar: false,
      };

      if (lastCompletedDay) {
        activeSegment = {
          dayKey: dk,
          startTimeMs: bar.openTime,
          endTimeMs: bar.closeTime,
          prevDailyHigh: lastCompletedDay.high,
          prevDailyLow: lastCompletedDay.low,
          prevDayClose: lastCompletedDay.lastClose,
        };
      }
    } else if (activeSegment) {
      activeSegment.endTimeMs = bar.closeTime;
    }

    if (lastCompletedDay) {
      prevDailyHigh[i] = lastCompletedDay.high;
      prevDailyLow[i] = lastCompletedDay.low;
      prevDayClose[i] = lastCompletedDay.lastClose;
    }

    if (bar.status !== 'forming' && currentDayStats) {
      if (!currentDayStats.hasClosedBar) {
        currentDayStats.high = bar.high;
        currentDayStats.low = bar.low;
        currentDayStats.lastClose = bar.close;
        currentDayStats.hasClosedBar = true;
      } else {
        if (bar.high > currentDayStats.high) currentDayStats.high = bar.high;
        if (bar.low < currentDayStats.low) currentDayStats.low = bar.low;
        currentDayStats.lastClose = bar.close;
      }
    }
  }

  if (activeSegment) {
    segments.push(activeSegment);
  }

  return { prevDailyHigh, prevDailyLow, prevDayClose, dayKeyByBar, segments };
}

/**
 * Wilder's ATR aligned 1:1 with candle index i (strictly causal).
 */
export function calculateWilderATR(candles: Candle[], period: number): Array<number | null> {
  const n = candles.length;
  const out: Array<number | null> = new Array(n).fill(null);
  if (n === 0 || period < 1) return out;

  const tr0 = candles[0].high - candles[0].low;
  out[0] = tr0;
  let prevAtr = tr0;

  for (let i = 1; i < n; i++) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose)
    );
    prevAtr = ((period - 1) * prevAtr + tr) / period;
    out[i] = prevAtr;
  }

  return out;
}

/**
 * Simple Moving Average of Volume aligned 1:1 with candle index i (strictly causal).
 */
export function calculateVolumeSMA(candles: Candle[], period: number): Array<number | null> {
  const n = candles.length;
  const out: Array<number | null> = new Array(n).fill(null);
  if (n === 0 || period < 1) return out;

  let runningSum = 0;
  for (let i = 0; i < n; i++) {
    runningSum += candles[i].volume;
    if (i >= period) {
      runningSum -= candles[i - period].volume;
    }
    if (i >= period - 1) {
      out[i] = runningSum / period;
    }
  }
  return out;
}

/**
 * Wilder's RSI aligned 1:1 with candle index i (`rsi[i]` strictly uses candles[0..i], zero 1-bar shift).
 */
export function calculateAlignedWilderRSI(candles: Candle[], period: number): Array<number | null> {
  const n = candles.length;
  const out: Array<number | null> = new Array(n).fill(null);
  if (n === 0 || period < 1 || n <= period) return out;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    if (diff >= 0) gainSum += diff;
    else lossSum += -diff;
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  const toRsi = (ag: number, al: number): number => {
    if (al === 0 && ag === 0) return 50;
    if (al === 0) return 100;
    const rs = ag / al;
    return 100 - 100 / (1 + rs);
  };

  out[period] = toRsi(avgGain, avgLoss);

  for (let i = period + 1; i < n; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = ((period - 1) * avgGain + gain) / period;
    avgLoss = ((period - 1) * avgLoss + loss) / period;
    out[i] = toRsi(avgGain, avgLoss);
  }

  return out;
}

function roundQtyToStep(rawQty: number, qtyStep: number): number {
  if (!Number.isFinite(rawQty) || rawQty <= 0) return 0;
  if (qtyStep <= 0) return rawQty;
  const inv = 1 / qtyStep;
  const stepped = Math.floor((rawQty + 1e-12) * inv) / inv;
  return stepped > 0 ? Number(stepped.toFixed(10)) : 0;
}

function resolveBothTargetsHit(
  candle: Candle,
  direction: SignalDirection,
  policy: AmbiguousBarPolicy
): 'tp' | 'sl' {
  if (policy === 'conservative_sl') return 'sl';
  if (policy === 'optimistic_tp') return 'tp';
  const distToHigh = Math.abs(candle.high - candle.open);
  const distToLow = Math.abs(candle.open - candle.low);
  const highFirst = distToHigh <= distToLow;
  if (direction === 'long') {
    return highFirst ? 'tp' : 'sl';
  }
  return highFirst ? 'sl' : 'tp';
}

function normalizeNullablePositive(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num;
}

function normalizeNullableRawNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

export interface StageTargetFields {
  tpLongMult: unknown;
  slLongMult: unknown;
  tpShortMult: unknown;
  slShortMult: unknown;
  longFixedTp: unknown;
  longFixedSl: unknown;
  shortFixedTp: unknown;
  shortFixedSl: unknown;
}

export function getStageTargetFields(
  params: FakeBreakoutParams,
  stage: 1 | 2 | 3
): StageTargetFields {
  if (stage === 2) {
    return {
      tpLongMult: params.p2TpLongMult,
      slLongMult: params.p2SlLongMult,
      tpShortMult: params.p2TpShortMult,
      slShortMult: params.p2SlShortMult,
      longFixedTp: params.p2LongFixedTp,
      longFixedSl: params.p2LongFixedSl,
      shortFixedTp: params.p2ShortFixedTp,
      shortFixedSl: params.p2ShortFixedSl,
    };
  }
  if (stage === 3) {
    return {
      tpLongMult: params.p3TpLongMult,
      slLongMult: params.p3SlLongMult,
      tpShortMult: params.p3TpShortMult,
      slShortMult: params.p3SlShortMult,
      longFixedTp: params.p3LongFixedTp,
      longFixedSl: params.p3LongFixedSl,
      shortFixedTp: params.p3ShortFixedTp,
      shortFixedSl: params.p3ShortFixedSl,
    };
  }
  return {
    tpLongMult: params.tpLongMult,
    slLongMult: params.slLongMult,
    tpShortMult: params.tpShortMult,
    slShortMult: params.slShortMult,
    longFixedTp: params.longFixedTp,
    longFixedSl: params.longFixedSl,
    shortFixedTp: params.shortFixedTp,
    shortFixedSl: params.shortFixedSl,
  };
}

export type StageTargetResolution =
  | {
      ok: true;
      tpPrice: number;
      slPrice: number;
      tpSource: 'fixed_pct' | 'atr_mult';
      slSource: 'fixed_pct' | 'atr_mult';
    }
  | {
      ok: false;
      error: string;
    };

export function tryComputeStageTargets(input: {
  direction: SignalDirection;
  signalPrice: number;
  atr: number;
  stage: 1 | 2 | 3;
  params: FakeBreakoutParams;
}): StageTargetResolution {
  const { direction, signalPrice, atr, stage, params } = input;
  const f = getStageTargetFields(params, stage);
  const stageTag = `P${stage}`;

  if (direction === 'long') {
    const fixedTp = normalizeNullablePositive(f.longFixedTp);
    const fixedSl = normalizeNullablePositive(f.longFixedSl);
    const atrTp = normalizeNullablePositive(f.tpLongMult);
    const atrSl = normalizeNullablePositive(f.slLongMult);

    if (fixedTp === null && atrTp === null) {
      return {
        ok: false,
        error: `برای حد سود لانگ (${stageTag}) باید حداقل یکی از ضریب ATR یا درصد ثابت را وارد کنید.`,
      };
    }
    if (fixedSl === null && atrSl === null) {
      return {
        ok: false,
        error: `برای حد ضرر لانگ (${stageTag}) باید حداقل یکی از ضریب ATR یا درصد ثابت را وارد کنید.`,
      };
    }

    const tpSource: 'fixed_pct' | 'atr_mult' = fixedTp !== null ? 'fixed_pct' : 'atr_mult';
    const slSource: 'fixed_pct' | 'atr_mult' = fixedSl !== null ? 'fixed_pct' : 'atr_mult';
    const rawTp =
      fixedTp !== null ? signalPrice * (1 + fixedTp / 100) : signalPrice + atr * atrTp!;
    const rawSl =
      fixedSl !== null ? signalPrice * (1 - fixedSl / 100) : signalPrice - atr * atrSl!;
    return {
      ok: true,
      tpPrice: Math.max(1e-8, rawTp),
      slPrice: Math.max(1e-8, rawSl),
      tpSource,
      slSource,
    };
  }

  const fixedTp = normalizeNullablePositive(f.shortFixedTp);
  const fixedSl = normalizeNullablePositive(f.shortFixedSl);
  const atrTp = normalizeNullablePositive(f.tpShortMult);
  const atrSl = normalizeNullablePositive(f.slShortMult);

  if (fixedTp === null && atrTp === null) {
    return {
      ok: false,
      error: `برای حد سود شورت (${stageTag}) باید حداقل یکی از ضریب ATR یا درصد ثابت را وارد کنید.`,
    };
  }
  if (fixedSl === null && atrSl === null) {
    return {
      ok: false,
      error: `برای حد ضرر شورت (${stageTag}) باید حداقل یکی از ضریب ATR یا درصد ثابت را وارد کنید.`,
    };
  }

  const tpSource: 'fixed_pct' | 'atr_mult' = fixedTp !== null ? 'fixed_pct' : 'atr_mult';
  const slSource: 'fixed_pct' | 'atr_mult' = fixedSl !== null ? 'fixed_pct' : 'atr_mult';
  const rawTp =
    fixedTp !== null ? signalPrice * (1 - fixedTp / 100) : signalPrice - atr * atrTp!;
  const rawSl =
    fixedSl !== null ? signalPrice * (1 + fixedSl / 100) : signalPrice + atr * atrSl!;

  return {
    ok: true,
    tpPrice: Math.max(1e-8, rawTp),
    slPrice: Math.max(1e-8, rawSl),
    tpSource,
    slSource,
  };
}

export function computeSignalTargets(input: {
  direction: SignalDirection;
  signalPrice: number;
  atr: number;
  params: FakeBreakoutParams;
  stage?: 1 | 2 | 3;
}): {
  tpPrice: number;
  slPrice: number;
  tpSource: 'fixed_pct' | 'atr_mult';
  slSource: 'fixed_pct' | 'atr_mult';
} {
  const res = tryComputeStageTargets({
    direction: input.direction,
    signalPrice: input.signalPrice,
    atr: input.atr,
    stage: input.stage ?? 1,
    params: input.params,
  });
  if (!res.ok) {
    throw new Error(res.error);
  }
  return {
    tpPrice: res.tpPrice,
    slPrice: res.slPrice,
    tpSource: res.tpSource,
    slSource: res.slSource,
  };
}

export interface FakeBreakoutSignalConfig {
  levelSourceMode: LevelSourceMode;
  keyLevelLookbackBars: number;
  keyLevelMinTouches: number;
  keyLevelClusterTolerancePct: number;
  keyLevelMaxCount: number;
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
  breakDetectionMethod: FakeBreakoutParams['breakDetectionMethod'];
  enableBreakLifecycleManagement: boolean;
  breakSequenceLifetime: number;
  enableMeaningfulBreakFilter: boolean;
  htfConfirmationSource: FakeBreakoutParams['htfConfirmationSource'];
}

export interface GeneratedFakeBreakoutSignal {
  signalBarIdx: number;
  signalOpenTimeMs: number;
  signalCloseTimeMs: number;
  signalPrice: number;
  atrVal: number;
  direction: SignalDirection;
  brokenLevel: number;
  breakRecord: BreakLifecycleRecord;
}

export interface FakeBreakoutSignalEngineResult {
  signals: GeneratedFakeBreakoutSignal[];
  breakLifecycles: BreakLifecycleRecord[];
  dailyLevels: StrategyDailyLevelSegment[];
  keyLevels: StrategyKeyLevelSegment[];
  atrSeries: Array<number | null>;
  keyLevelsDetectedCount: number;
  avgKeyLevelTouches: number;
  formingBarsSkipped: number;
  warnings: string[];
}

export function extractPrimarySignalConfig(params: FakeBreakoutParams): FakeBreakoutSignalConfig {
  return {
    levelSourceMode: params.levelSourceMode ?? 'prev_day_hl',
    keyLevelLookbackBars: params.keyLevelLookbackBars ?? 120,
    keyLevelMinTouches: params.keyLevelMinTouches ?? 3,
    keyLevelClusterTolerancePct: params.keyLevelClusterTolerancePct ?? 0.35,
    keyLevelMaxCount: params.keyLevelMaxCount ?? 6,
    atrPeriod: params.atrPeriod,
    rsiPeriod: params.rsiPeriod,
    avgVolPeriod: params.avgVolPeriod,
    lookback: params.lookback,
    rsiLongThreshold: params.rsiLongThreshold,
    rsiShortThreshold: params.rsiShortThreshold,
    volMultLong: params.volMultLong,
    volMultShort: params.volMultShort,
    breakAtrMultiplierLong: params.breakAtrMultiplierLong,
    breakAtrMultiplierShort: params.breakAtrMultiplierShort,
    breakDetectionMethod: params.breakDetectionMethod,
    enableBreakLifecycleManagement: params.enableBreakLifecycleManagement,
    breakSequenceLifetime: params.breakSequenceLifetime,
    enableMeaningfulBreakFilter: params.enableMeaningfulBreakFilter,
    htfConfirmationSource: params.htfConfirmationSource,
  };
}

export function extractAuxSignalConfig(params: FakeBreakoutParams): FakeBreakoutSignalConfig {
  return {
    levelSourceMode: params.auxLevelSourceMode ?? 'prev_day_hl',
    keyLevelLookbackBars: params.auxKeyLevelLookbackBars ?? 120,
    keyLevelMinTouches: params.auxKeyLevelMinTouches ?? 3,
    keyLevelClusterTolerancePct: params.auxKeyLevelClusterTolerancePct ?? 0.35,
    keyLevelMaxCount: params.auxKeyLevelMaxCount ?? 6,
    atrPeriod: params.auxAtrPeriod ?? 14,
    rsiPeriod: params.auxRsiPeriod ?? 14,
    avgVolPeriod: params.auxAvgVolPeriod ?? 50,
    lookback: params.auxLookback ?? 50,
    rsiLongThreshold: params.auxRsiLongThreshold ?? 30,
    rsiShortThreshold: params.auxRsiShortThreshold ?? 70,
    volMultLong: params.auxVolMultLong ?? 0.2,
    volMultShort: params.auxVolMultShort ?? 0.2,
    breakAtrMultiplierLong: params.auxBreakAtrMultiplierLong ?? 0.2,
    breakAtrMultiplierShort: params.auxBreakAtrMultiplierShort ?? 0.2,
    breakDetectionMethod: params.auxBreakDetectionMethod ?? 'Wick',
    enableBreakLifecycleManagement: params.auxEnableBreakLifecycleManagement ?? true,
    breakSequenceLifetime: params.auxBreakSequenceLifetime ?? 0,
    enableMeaningfulBreakFilter: params.auxEnableMeaningfulBreakFilter ?? true,
    htfConfirmationSource: params.auxHtfConfirmationSource ?? 'signalCandleClose',
  };
}

/**
 * Pure, strictly causal Fake Breakout signal engine.
 * Shared identically by BOTH Primary Fake Breakout (entry + exit targets)
 * and Auxiliary Fake Breakout (exit-only management).
 */
export function generateFakeBreakoutSignals(input: {
  candles: Candle[];
  config: FakeBreakoutSignalConfig;
  role: 'primary' | 'auxiliary';
  targetParamsForPrimary?: FakeBreakoutParams;
}): FakeBreakoutSignalEngineResult {
  const { candles, config, role, targetParamsForPrimary } = input;
  const warnings: string[] = [];
  const prefix = role === 'auxiliary' ? 'aux_brk' : 'brk';
  const roleLabel = role === 'auxiliary' ? 'کمکی (Aux)' : 'اصلی';

  if (candles.length === 0) {
    return {
      signals: [],
      breakLifecycles: [],
      dailyLevels: [],
      keyLevels: [],
      atrSeries: [],
      keyLevelsDetectedCount: 0,
      avgKeyLevelTouches: 0,
      formingBarsSkipped: 0,
      warnings,
    };
  }

  const useDailyLevels = config.levelSourceMode === 'prev_day_hl';
  const needsDailyForHtf = config.htfConfirmationSource === 'previousDayClose';
  const dailySeries =
    useDailyLevels || needsDailyForHtf
      ? calculateTehranPreviousDailyLevels(candles)
      : null;

  const keySeries: KeyPriceLevelSeries | null =
    config.levelSourceMode === 'key_price_levels'
      ? buildCausalKeyLevelSeries(candles, {
          lookbackBars: config.keyLevelLookbackBars,
          minTouches: config.keyLevelMinTouches,
          clusterTolerancePct: config.keyLevelClusterTolerancePct,
          maxLevels: config.keyLevelMaxCount,
        })
      : null;

  const atrSeries = calculateWilderATR(candles, config.atrPeriod);
  const rsiSeries = calculateAlignedWilderRSI(candles, config.rsiPeriod);
  const avgVolSeries = calculateVolumeSMA(candles, config.avgVolPeriod);

  if (useDailyLevels && dailySeries && dailySeries.segments.length === 0) {
    warnings.push(
      `[${roleLabel}] بازه انتخاب‌شده شامل حداقل دو روز معاملاتی (بر مبنای 00:00 تهران UTC+3:30) نیست؛ بنابراین سطوح High/Low روز قبل تشکیل نشده است.`
    );
  }
  if (!useDailyLevels && keySeries && keySeries.segments.length === 0) {
    warnings.push(
      `[${roleLabel}] با تنظیمات فعلی (حداقل ${config.keyLevelMinTouches} برخورد و تلورانس ${config.keyLevelClusterTolerancePct}%) سطح مهم قیمتی معتبری تشکیل نشد.`
    );
  }
  const minWarmup = Math.max(config.atrPeriod, config.rsiPeriod, config.avgVolPeriod);
  if (candles.length <= minWarmup) {
    warnings.push(
      `[${roleLabel}] تعداد کندل‌ها (${candles.length}) کمتر یا مساوی دوره گرم‌شدن اندیکاتورها (${minWarmup}) است.`
    );
  }

  const breakLifecycles: BreakLifecycleRecord[] = [];
  const breakById = new Map<string, BreakLifecycleRecord>();
  const signals: GeneratedFakeBreakoutSignal[] = [];

  let breakCounter = 0;
  let formingBarsSkipped = 0;

  let activeBreak: BreakLifecycleRecord | null = null;

  // Legacy mode trackers
  let lastCrossUnderPLBar: number | null = null;
  let lastCrossOverPHBar: number | null = null;
  let lastMeaningfulLongBreak: { barIdx: number; record: BreakLifecycleRecord } | null = null;
  let lastMeaningfulShortBreak: { barIdx: number; record: BreakLifecycleRecord } | null = null;

  const effectiveLifetime =
    config.breakSequenceLifetime > 0 ? config.breakSequenceLifetime : config.lookback;

  const createBreakRecord = (args: {
    barIdx: number;
    bar: Candle;
    direction: SignalDirection;
    mode: 'lifecycle' | 'legacy';
    breakPrice: number;
    brokenLevel: number;
    atrVal: number;
    touchCount?: number;
    importanceScore?: number;
    windowStartMs?: number;
    windowEndMs?: number;
  }): BreakLifecycleRecord => {
    breakCounter++;
    const absDist =
      args.direction === 'long'
        ? Math.max(0, args.brokenLevel - args.breakPrice)
        : Math.max(0, args.breakPrice - args.brokenLevel);
    const atrDist = args.atrVal > 0 ? absDist / args.atrVal : 0;
    const pctDist = args.brokenLevel > 0 ? (absDist / args.brokenLevel) * 100 : 0;

    return {
      id: `${prefix}_${breakCounter}`,
      breakNumber: breakCounter,
      direction: args.direction,
      detectionMethod: config.breakDetectionMethod,
      mode: args.mode,
      breakBarIdx: args.barIdx,
      breakTimeMs: args.bar.openTime,
      breakPrice: args.breakPrice,
      brokenLevel: args.brokenLevel,
      breakDistanceAbs: absDist,
      breakDistanceAtr: atrDist,
      breakDistancePct: pctDist,
      atrAtBreak: args.atrVal,
      status: 'open_waiting',
      endBarIdx: args.barIdx,
      endTimeMs: args.bar.closeTime,
      rejectionReasons: [],
      role,
      levelSourceMode: config.levelSourceMode,
      levelTouchCount: args.touchCount,
      levelImportanceScore: args.importanceScore,
      levelWindowStartMs: args.windowStartMs,
      levelWindowEndMs: args.windowEndMs,
    };
  };

  const evaluateFiltersOnRecovery = (args: {
    bar: Candle;
    direction: SignalDirection;
    refLow: number | null;
    refHigh: number | null;
    prevClose: number | null;
    avgVol: number | null;
    rsiVal: number | null;
  }) => {
    const { bar, direction, refLow, refHigh, prevClose, avgVol, rsiVal } = args;
    const volMult = direction === 'long' ? config.volMultLong : config.volMultShort;
    const volumeRatio = avgVol !== null && avgVol > 0 ? bar.volume / avgVol : null;
    const volumePassed = avgVol !== null && bar.volume > avgVol * volMult;

    const rsiPassed =
      rsiVal !== null &&
      (direction === 'long'
        ? rsiVal < config.rsiLongThreshold
        : rsiVal > config.rsiShortThreshold);

    const htfLevel =
      config.htfConfirmationSource === 'previousDayClose' ? prevClose : bar.close;
    const htfTarget = direction === 'long' ? refLow : refHigh;
    const htfPassed =
      htfLevel !== null &&
      htfTarget !== null &&
      (direction === 'long' ? htfLevel > htfTarget : htfLevel < htfTarget);

    const rejectionReasons: string[] = [];
    if (!volumePassed) {
      rejectionReasons.push(
        avgVol === null
          ? 'حجم: دوره میانگین حجم هنوز کامل نشده'
          : `حجم (${bar.volume.toFixed(2)}) <= آستانه ${(avgVol * volMult).toFixed(2)}`
      );
    }
    if (!rsiPassed) {
      rejectionReasons.push(
        rsiVal === null
          ? 'RSI: دوره اندیکاتور هنوز کامل نشده'
          : direction === 'long'
            ? `RSI (${rsiVal.toFixed(1)}) >= آستانه خرید (${config.rsiLongThreshold})`
            : `RSI (${rsiVal.toFixed(1)}) <= آستانه فروش (${config.rsiShortThreshold})`
      );
    }
    if (!htfPassed) {
      rejectionReasons.push(
        htfLevel === null || htfTarget === null
          ? 'تاییدیه HTF: قیمت مرجع در دسترس نیست'
          : direction === 'long'
            ? `HTF (${htfLevel.toFixed(4)}) <= سطح حمایت (${htfTarget.toFixed(4)})`
            : `HTF (${htfLevel.toFixed(4)}) >= سطح مقاومت (${htfTarget.toFixed(4)})`
      );
    }

    return {
      passed: volumePassed && rsiPassed && htfPassed,
      volumePassed,
      rsiPassed,
      htfPassed,
      volumeRatio,
      rsiValue: rsiVal,
      htfLevel,
      rejectionReasons,
    };
  };

  const emitSignal = (
    record: BreakLifecycleRecord,
    barIdx: number,
    bar: Candle,
    atrVal: number
  ) => {
    const signalPrice = bar.close;
    if (targetParamsForPrimary) {
      const targets = tryComputeStageTargets({
        direction: record.direction,
        signalPrice,
        atr: atrVal,
        stage: 1,
        params: targetParamsForPrimary,
      });
      if (!targets.ok) {
        record.status = 'rejected_filters';
        record.endBarIdx = barIdx;
        record.endTimeMs = bar.closeTime;
        record.rejectionReasons = [...record.rejectionReasons, targets.error];
        warnings.push(targets.error);
        return;
      }
      record.tpPrice = targets.tpPrice;
      record.slPrice = targets.slPrice;
      record.tpSource = targets.tpSource;
      record.slSource = targets.slSource;
    }

    record.status = 'signal_generated';
    record.endBarIdx = barIdx;
    record.endTimeMs = bar.closeTime;
    record.signalPrice = signalPrice;

    signals.push({
      signalBarIdx: barIdx,
      signalOpenTimeMs: bar.openTime,
      signalCloseTimeMs: bar.closeTime,
      signalPrice,
      atrVal,
      direction: record.direction,
      brokenLevel: record.brokenLevel,
      breakRecord: record,
    });
  };

  const markKeySegmentBroken = (brokenPrice: number, barTimeMs: number) => {
    if (!keySeries) return;
    const tol = Math.max(0.02, config.keyLevelClusterTolerancePct) / 100;
    for (const seg of keySeries.segments) {
      if (
        barTimeMs >= seg.startTimeMs &&
        barTimeMs <= seg.endTimeMs &&
        Math.abs(seg.price - brokenPrice) / Math.max(1e-12, seg.price) <= tol * 1.5
      ) {
        seg.brokenAtLeastOnce = true;
      }
    }
  };

  for (let i = 0; i < candles.length; i++) {
    const bar = candles[i];
    const isClosedBar = bar.status !== 'forming';
    if (!isClosedBar) {
      formingBarsSkipped++;
      continue;
    }

    const atrVal = atrSeries[i];
    if (atrVal === null || atrVal <= 0) continue;

    const rsiVal = rsiSeries[i];
    const avgVol = avgVolSeries[i];
    const prevDayClose = dailySeries ? dailySeries.prevDayClose[i] : null;
    const prevBarClose = i > 0 ? candles[i - 1].close : null;
    const prevCloseForHtf = useDailyLevels ? prevDayClose : (prevDayClose ?? prevBarClose);

    const supportLvlObj = keySeries ? keySeries.supportByBar[i] : null;
    const resistanceLvlObj = keySeries ? keySeries.resistanceByBar[i] : null;

    const prevLow: number | null = useDailyLevels
      ? dailySeries?.prevDailyLow[i] ?? null
      : supportLvlObj?.price ?? null;
    const prevHigh: number | null = useDailyLevels
      ? dailySeries?.prevDailyHigh[i] ?? null
      : resistanceLvlObj?.price ?? null;

    // In prev_day_hl mode both daily bounds must exist; in key_price_levels either side may exist independently
    if (useDailyLevels && (prevLow === null || prevHigh === null)) {
      continue;
    }
    if (!useDailyLevels && prevLow === null && prevHigh === null) {
      continue;
    }

    const breakDistLong = atrVal * config.breakAtrMultiplierLong;
    const breakDistShort = atrVal * config.breakAtrMultiplierShort;
    const breakRefLong = config.breakDetectionMethod === 'Wick' ? bar.low : bar.close;
    const breakRefShort = config.breakDetectionMethod === 'Wick' ? bar.high : bar.close;

    const isMeaningfulBreakLong = prevLow !== null && breakRefLong <= prevLow - breakDistLong;
    const isMeaningfulBreakShort = prevHigh !== null && breakRefShort >= prevHigh + breakDistShort;

    if (config.enableBreakLifecycleManagement) {
      // 1. Expiry check
      if (activeBreak && i - activeBreak.breakBarIdx > effectiveLifetime) {
        activeBreak.status = 'waiting_expired';
        activeBreak.endBarIdx = i;
        activeBreak.endTimeMs = bar.closeTime;
        activeBreak.rejectionReasons = [
          `انقضای مهلت شکست پس از ${i - activeBreak.breakBarIdx} کندل بدون بازیابی سطح`,
        ];
        breakLifecycles.push(activeBreak);
        breakById.set(activeBreak.id, activeBreak);
        activeBreak = null;
      }

      // 2 & 3. Start or replace opposite break
      if (!activeBreak) {
        if (isMeaningfulBreakLong && prevLow !== null) {
          activeBreak = createBreakRecord({
            barIdx: i,
            bar,
            direction: 'long',
            mode: 'lifecycle',
            breakPrice: breakRefLong,
            brokenLevel: prevLow,
            atrVal,
            touchCount: supportLvlObj?.touchCount,
            importanceScore: supportLvlObj?.importanceScore,
            windowStartMs: supportLvlObj?.windowStartTimeMs,
            windowEndMs: supportLvlObj?.windowEndTimeMs,
          });
          markKeySegmentBroken(prevLow, bar.openTime);
        } else if (isMeaningfulBreakShort && prevHigh !== null) {
          activeBreak = createBreakRecord({
            barIdx: i,
            bar,
            direction: 'short',
            mode: 'lifecycle',
            breakPrice: breakRefShort,
            brokenLevel: prevHigh,
            atrVal,
            touchCount: resistanceLvlObj?.touchCount,
            importanceScore: resistanceLvlObj?.importanceScore,
            windowStartMs: resistanceLvlObj?.windowStartTimeMs,
            windowEndMs: resistanceLvlObj?.windowEndTimeMs,
          });
          markKeySegmentBroken(prevHigh, bar.openTime);
        }
      } else if (activeBreak.direction === 'long' && isMeaningfulBreakShort && prevHigh !== null) {
        activeBreak.status = 'replaced_opposite';
        activeBreak.endBarIdx = i;
        activeBreak.endTimeMs = bar.openTime;
        activeBreak.rejectionReasons = ['جایگزین‌شده با شکست معنادار در جهت مخالف (Short)'];
        breakLifecycles.push(activeBreak);
        breakById.set(activeBreak.id, activeBreak);

        activeBreak = createBreakRecord({
          barIdx: i,
          bar,
          direction: 'short',
          mode: 'lifecycle',
          breakPrice: breakRefShort,
          brokenLevel: prevHigh,
          atrVal,
          touchCount: resistanceLvlObj?.touchCount,
          importanceScore: resistanceLvlObj?.importanceScore,
          windowStartMs: resistanceLvlObj?.windowStartTimeMs,
          windowEndMs: resistanceLvlObj?.windowEndTimeMs,
        });
        markKeySegmentBroken(prevHigh, bar.openTime);
      } else if (activeBreak.direction === 'short' && isMeaningfulBreakLong && prevLow !== null) {
        activeBreak.status = 'replaced_opposite';
        activeBreak.endBarIdx = i;
        activeBreak.endTimeMs = bar.openTime;
        activeBreak.rejectionReasons = ['جایگزین‌شده با شکست معنادار در جهت مخالف (Long)'];
        breakLifecycles.push(activeBreak);
        breakById.set(activeBreak.id, activeBreak);

        activeBreak = createBreakRecord({
          barIdx: i,
          bar,
          direction: 'long',
          mode: 'lifecycle',
          breakPrice: breakRefLong,
          brokenLevel: prevLow,
          atrVal,
          touchCount: supportLvlObj?.touchCount,
          importanceScore: supportLvlObj?.importanceScore,
          windowStartMs: supportLvlObj?.windowStartTimeMs,
          windowEndMs: supportLvlObj?.windowEndTimeMs,
        });
        markKeySegmentBroken(prevLow, bar.openTime);
      }

      // 4. Recovery check against exact activeBreak.brokenLevel (zero level-switch flicker!)
      if (activeBreak) {
        const refLevel = useDailyLevels
          ? activeBreak.direction === 'long'
            ? prevLow!
            : prevHigh!
          : activeBreak.brokenLevel;

        const isRecovered =
          activeBreak.direction === 'long' ? bar.close > refLevel : bar.close < refLevel;

        if (isRecovered) {
          activeBreak.recoveryBarIdx = i;
          activeBreak.recoveryTimeMs = bar.openTime;
          activeBreak.recoveryPrice = bar.close;
          activeBreak.recoveryBars = i - activeBreak.breakBarIdx;

          const filterRes = evaluateFiltersOnRecovery({
            bar,
            direction: activeBreak.direction,
            refLow: activeBreak.direction === 'long' ? refLevel : prevLow,
            refHigh: activeBreak.direction === 'short' ? refLevel : prevHigh,
            prevClose: prevCloseForHtf,
            avgVol,
            rsiVal,
          });

          activeBreak.volumePassed = filterRes.volumePassed;
          activeBreak.rsiPassed = filterRes.rsiPassed;
          activeBreak.htfPassed = filterRes.htfPassed;
          activeBreak.volumeRatio = filterRes.volumeRatio;
          activeBreak.rsiValue = filterRes.rsiValue;
          activeBreak.htfLevel = filterRes.htfLevel;
          activeBreak.rejectionReasons = filterRes.rejectionReasons;

          if (filterRes.passed) {
            emitSignal(activeBreak, i, bar, atrVal);
          } else {
            activeBreak.status = 'rejected_filters';
            activeBreak.endBarIdx = i;
            activeBreak.endTimeMs = bar.closeTime;
          }

          breakLifecycles.push(activeBreak);
          breakById.set(activeBreak.id, activeBreak);
          activeBreak = null;
        }
      }
    } else {
      // Branch B: Legacy Mode (enableBreakLifecycleManagement = false)
      const prevBar = i > 0 ? candles[i - 1] : null;
      const prevBarLow = useDailyLevels
        ? (i > 0 ? dailySeries?.prevDailyLow[i - 1] ?? null : null)
        : (i > 0 ? keySeries?.supportByBar[i - 1]?.price ?? null : null);
      const prevBarHigh = useDailyLevels
        ? (i > 0 ? dailySeries?.prevDailyHigh[i - 1] ?? null : null)
        : (i > 0 ? keySeries?.resistanceByBar[i - 1]?.price ?? null : null);

      const prevBarRefLow = prevBarLow ?? prevLow;
      const prevBarRefHigh = prevBarHigh ?? prevHigh;

      const isCrossUnderPL =
        prevBar !== null &&
        prevLow !== null &&
        prevBarRefLow !== null &&
        bar.close < prevLow &&
        prevBar.close >= prevBarRefLow;
      const isCrossOverPH =
        prevBar !== null &&
        prevHigh !== null &&
        prevBarRefHigh !== null &&
        bar.close > prevHigh &&
        prevBar.close <= prevBarRefHigh;

      const longRecoverTarget =
        lastMeaningfulLongBreak?.record.status === 'open_waiting' && !useDailyLevels
          ? lastMeaningfulLongBreak.record.brokenLevel
          : prevLow;
      const shortRecoverTarget =
        lastMeaningfulShortBreak?.record.status === 'open_waiting' && !useDailyLevels
          ? lastMeaningfulShortBreak.record.brokenLevel
          : prevHigh;

      const isCrossOverPL =
        prevBar !== null &&
        longRecoverTarget !== null &&
        bar.close > longRecoverTarget &&
        prevBar.close <= (useDailyLevels ? (prevBarRefLow ?? longRecoverTarget) : longRecoverTarget);
      const isCrossUnderPH =
        prevBar !== null &&
        shortRecoverTarget !== null &&
        bar.close < shortRecoverTarget &&
        prevBar.close >= (useDailyLevels ? (prevBarRefHigh ?? shortRecoverTarget) : shortRecoverTarget);

      if (isCrossUnderPL) lastCrossUnderPLBar = i;
      if (isCrossOverPH) lastCrossOverPHBar = i;

      if (isMeaningfulBreakLong && prevLow !== null) {
        if (lastMeaningfulLongBreak && lastMeaningfulLongBreak.record.status === 'open_waiting') {
          lastMeaningfulLongBreak.record.status = 'waiting_expired';
          lastMeaningfulLongBreak.record.endBarIdx = i;
          lastMeaningfulLongBreak.record.endTimeMs = bar.openTime;
          lastMeaningfulLongBreak.record.rejectionReasons = ['جایگزین‌شده با شکست جدید در جهت Long'];
          breakLifecycles.push(lastMeaningfulLongBreak.record);
          breakById.set(lastMeaningfulLongBreak.record.id, lastMeaningfulLongBreak.record);
        }
        lastMeaningfulLongBreak = {
          barIdx: i,
          record: createBreakRecord({
            barIdx: i,
            bar,
            direction: 'long',
            mode: 'legacy',
            breakPrice: breakRefLong,
            brokenLevel: prevLow,
            atrVal,
            touchCount: supportLvlObj?.touchCount,
            importanceScore: supportLvlObj?.importanceScore,
            windowStartMs: supportLvlObj?.windowStartTimeMs,
            windowEndMs: supportLvlObj?.windowEndTimeMs,
          }),
        };
        markKeySegmentBroken(prevLow, bar.openTime);
      }

      if (isMeaningfulBreakShort && prevHigh !== null) {
        if (lastMeaningfulShortBreak && lastMeaningfulShortBreak.record.status === 'open_waiting') {
          lastMeaningfulShortBreak.record.status = 'waiting_expired';
          lastMeaningfulShortBreak.record.endBarIdx = i;
          lastMeaningfulShortBreak.record.endTimeMs = bar.openTime;
          lastMeaningfulShortBreak.record.rejectionReasons = ['جایگزین‌شده با شکست جدید در جهت Short'];
          breakLifecycles.push(lastMeaningfulShortBreak.record);
          breakById.set(lastMeaningfulShortBreak.record.id, lastMeaningfulShortBreak.record);
        }
        lastMeaningfulShortBreak = {
          barIdx: i,
          record: createBreakRecord({
            barIdx: i,
            bar,
            direction: 'short',
            mode: 'legacy',
            breakPrice: breakRefShort,
            brokenLevel: prevHigh,
            atrVal,
            touchCount: resistanceLvlObj?.touchCount,
            importanceScore: resistanceLvlObj?.importanceScore,
            windowStartMs: resistanceLvlObj?.windowStartTimeMs,
            windowEndMs: resistanceLvlObj?.windowEndTimeMs,
          }),
        };
        markKeySegmentBroken(prevHigh, bar.openTime);
      }

      // Evaluate Legacy Long Signal
      if (isCrossOverPL && longRecoverTarget !== null) {
        const refBarIdx = config.enableMeaningfulBreakFilter
          ? lastMeaningfulLongBreak?.barIdx ?? null
          : lastCrossUnderPLBar;
        const withinLookback = refBarIdx !== null && i - refBarIdx <= config.lookback;

        if (withinLookback) {
          const filterRes = evaluateFiltersOnRecovery({
            bar,
            direction: 'long',
            refLow: longRecoverTarget,
            refHigh: prevHigh,
            prevClose: prevCloseForHtf,
            avgVol,
            rsiVal,
          });

          const rec =
            config.enableMeaningfulBreakFilter && lastMeaningfulLongBreak
              ? lastMeaningfulLongBreak.record
              : createBreakRecord({
                  barIdx: refBarIdx!,
                  bar: candles[refBarIdx!],
                  direction: 'long',
                  mode: 'legacy',
                  breakPrice: candles[refBarIdx!].close,
                  brokenLevel:
                    (useDailyLevels
                      ? dailySeries?.prevDailyLow[refBarIdx!]
                      : keySeries?.supportByBar[refBarIdx!]?.price) ?? longRecoverTarget,
                  atrVal: atrSeries[refBarIdx!] ?? atrVal,
                });

          rec.recoveryBarIdx = i;
          rec.recoveryTimeMs = bar.openTime;
          rec.recoveryPrice = bar.close;
          rec.recoveryBars = i - rec.breakBarIdx;
          rec.volumePassed = filterRes.volumePassed;
          rec.rsiPassed = filterRes.rsiPassed;
          rec.htfPassed = filterRes.htfPassed;
          rec.volumeRatio = filterRes.volumeRatio;
          rec.rsiValue = filterRes.rsiValue;
          rec.htfLevel = filterRes.htfLevel;
          rec.rejectionReasons = filterRes.rejectionReasons;

          if (filterRes.passed) {
            emitSignal(rec, i, bar, atrVal);
          } else {
            rec.status = 'rejected_filters';
            rec.endBarIdx = i;
            rec.endTimeMs = bar.closeTime;
          }

          if (!breakById.has(rec.id)) {
            breakLifecycles.push(rec);
            breakById.set(rec.id, rec);
          }
          if (config.enableMeaningfulBreakFilter) {
            lastMeaningfulLongBreak = null;
          }
        }
      }

      // Evaluate Legacy Short Signal
      if (isCrossUnderPH && shortRecoverTarget !== null) {
        const refBarIdx = config.enableMeaningfulBreakFilter
          ? lastMeaningfulShortBreak?.barIdx ?? null
          : lastCrossOverPHBar;
        const withinLookback = refBarIdx !== null && i - refBarIdx <= config.lookback;

        if (withinLookback) {
          const filterRes = evaluateFiltersOnRecovery({
            bar,
            direction: 'short',
            refLow: prevLow,
            refHigh: shortRecoverTarget,
            prevClose: prevCloseForHtf,
            avgVol,
            rsiVal,
          });

          const rec =
            config.enableMeaningfulBreakFilter && lastMeaningfulShortBreak
              ? lastMeaningfulShortBreak.record
              : createBreakRecord({
                  barIdx: refBarIdx!,
                  bar: candles[refBarIdx!],
                  direction: 'short',
                  mode: 'legacy',
                  breakPrice: candles[refBarIdx!].close,
                  brokenLevel:
                    (useDailyLevels
                      ? dailySeries?.prevDailyHigh[refBarIdx!]
                      : keySeries?.resistanceByBar[refBarIdx!]?.price) ?? shortRecoverTarget,
                  atrVal: atrSeries[refBarIdx!] ?? atrVal,
                });

          rec.recoveryBarIdx = i;
          rec.recoveryTimeMs = bar.openTime;
          rec.recoveryPrice = bar.close;
          rec.recoveryBars = i - rec.breakBarIdx;
          rec.volumePassed = filterRes.volumePassed;
          rec.rsiPassed = filterRes.rsiPassed;
          rec.htfPassed = filterRes.htfPassed;
          rec.volumeRatio = filterRes.volumeRatio;
          rec.rsiValue = filterRes.rsiValue;
          rec.htfLevel = filterRes.htfLevel;
          rec.rejectionReasons = filterRes.rejectionReasons;

          if (filterRes.passed) {
            emitSignal(rec, i, bar, atrVal);
          } else {
            rec.status = 'rejected_filters';
            rec.endBarIdx = i;
            rec.endTimeMs = bar.closeTime;
          }

          if (!breakById.has(rec.id)) {
            breakLifecycles.push(rec);
            breakById.set(rec.id, rec);
          }
          if (config.enableMeaningfulBreakFilter) {
            lastMeaningfulShortBreak = null;
          }
        }
      }
    }
  }

  // Also count forming bars even at end of loop (in case forming bar appeared earlier we skipped above)
  for (let k = 0; k < candles.length; k++) {
    // already counted above; keep exact count
  }

  const lastCandle = candles[candles.length - 1];
  if (activeBreak && !breakById.has(activeBreak.id)) {
    activeBreak.status = 'open_waiting';
    activeBreak.endBarIdx = candles.length - 1;
    activeBreak.endTimeMs = lastCandle.closeTime;
    breakLifecycles.push(activeBreak);
    breakById.set(activeBreak.id, activeBreak);
  }
  if (
    lastMeaningfulLongBreak &&
    lastMeaningfulLongBreak.record.status === 'open_waiting' &&
    !breakById.has(lastMeaningfulLongBreak.record.id)
  ) {
    lastMeaningfulLongBreak.record.endBarIdx = candles.length - 1;
    lastMeaningfulLongBreak.record.endTimeMs = lastCandle.closeTime;
    breakLifecycles.push(lastMeaningfulLongBreak.record);
    breakById.set(lastMeaningfulLongBreak.record.id, lastMeaningfulLongBreak.record);
  }
  if (
    lastMeaningfulShortBreak &&
    lastMeaningfulShortBreak.record.status === 'open_waiting' &&
    !breakById.has(lastMeaningfulShortBreak.record.id)
  ) {
    lastMeaningfulShortBreak.record.endBarIdx = candles.length - 1;
    lastMeaningfulShortBreak.record.endTimeMs = lastCandle.closeTime;
    breakLifecycles.push(lastMeaningfulShortBreak.record);
    breakById.set(lastMeaningfulShortBreak.record.id, lastMeaningfulShortBreak.record);
  }

  breakLifecycles.sort((a, b) => a.breakBarIdx - b.breakBarIdx);

  return {
    signals,
    breakLifecycles,
    dailyLevels: useDailyLevels && dailySeries ? dailySeries.segments : [],
    keyLevels: keySeries ? keySeries.segments : [],
    atrSeries,
    keyLevelsDetectedCount: keySeries ? keySeries.uniqueLevelsDetectedCount : 0,
    avgKeyLevelTouches: keySeries ? keySeries.avgLevelTouches : 0,
    formingBarsSkipped,
    warnings,
  };
}

interface PendingFakeBreakoutOrder {
  cycleId: string;
  breakRecordId: string;
  positionNumber: 1 | 2 | 3;
  direction: SignalDirection;
  entryTriggerReason: TradeEntryTriggerReason;
  triggeredByTradeId?: string;
  triggeredBySlPrice?: number;
  signalBarIdx: number;
  signalTimeMs: number;
  signalPrice: number;
  atrAtDecision: number;
  targetOpenBarIdx: number;
  tpPrice?: number;
  slPrice?: number;
  tpSource?: 'fixed_pct' | 'atr_mult';
  slSource?: 'fixed_pct' | 'atr_mult';
  sizePct: number;
  qty?: number;
  equityAtDecision?: number;
}

interface PendingAuxExitOrder {
  tradeId: string;
  targetOpenTimeMs: number;
  targetAuxBarIdx: number;
  expectedAuxOpenPrice: number;
  auxSignal: GeneratedFakeBreakoutSignal;
  overlayIdx: number;
}

function isNextAuxBarContiguous(curr: Candle, next: Candle | undefined, auxTf: TimeframeId): boolean {
  if (!next) return false;
  if (next.openTime <= curr.closeTime) return false;
  if (auxTf === '1M') {
    return next.openTime - curr.closeTime <= 3 * MS_PER_DAY;
  }
  const stepMs = getTimeframeMs(auxTf);
  return next.openTime - curr.closeTime <= Math.max(2_000, stepMs * 0.5);
}

export function runFakeBreakoutBacktest(input: {
  datasetId: string;
  symbol: string;
  exchange: string;
  marketType: MarketType;
  timeframe: TimeframeId;
  candles: Candle[];
  auxCandles?: Candle[];
  params: FakeBreakoutParams;
  account: BacktestAccountConfig;
}): StrategyBacktestResult {
  const tStartPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { datasetId, symbol, exchange, marketType, timeframe, candles, account } = input;
  const params = mergeFakeBreakoutParams(input.params);
  const warnings: string[] = [];

  if (candles.length === 0) {
    return {
      strategyId: 'fake_breakout_v1',
      strategyName: 'شکست جعلی سطوح مهم و روز قبل (Fake Breakout)',
      datasetId,
      symbol,
      exchange,
      marketType,
      timeframe,
      rangeStartMs: 0,
      rangeEndMs: 0,
      candlesCount: 0,
      formingBarsSkipped: 0,
      params: { ...params },
      account: { ...account },
      trends: [],
      decisionMarkers: [],
      cycles: [],
      trades: [],
      equityCurve: [],
      dailyLevels: [],
      keyLevels: [],
      breakEvents: [],
      breakLifecycles: [],
      auxSignals: [],
      auxBreakLifecycles: [],
      summary: {
        ...computeStrategyAnalytics({
          cycles: [],
          trades: [],
          equityCurve: [],
          candles: [],
          initialCapital: account.initialCapital,
        }),
        fakeBreakoutStats: {
          totalMeaningfulBreaks: 0,
          longBreaks: 0,
          shortBreaks: 0,
          recoveredCount: 0,
          expiredBeforeRecovery: 0,
          replacedByOpposite: 0,
          rejectedByFilters: 0,
          rejectedByVolume: 0,
          rejectedByRsi: 0,
          rejectedByHtf: 0,
          signalsGenerated: 0,
          longSignals: 0,
          shortSignals: 0,
          unfilledNoNextBar: 0,
          avgBreakDistanceAtr: 0,
          avgBreakDistancePct: 0,
          avgBarsToRecovery: 0,
          signalConversionRate: 0,
          recoveryRate: 0,
          tpCount: 0,
          slCount: 0,
          reversedCount: 0,
          auxExitCount: 0,
          openCount: 0,
          detectionMethod: params.breakDetectionMethod,
          htfSource: params.htfConfirmationSource,
          lifecycleEnabled: params.enableBreakLifecycleManagement,
          multiStageEnabled: Boolean(params.enableP2),
          p2Enabled: Boolean(params.enableP2),
          p3Enabled: Boolean(params.enableP2) && Boolean(params.enableP3),
          p1Count: 0,
          p1TpCount: 0,
          p1SlCount: 0,
          p1AuxCount: 0,
          p2Count: 0,
          p2TpCount: 0,
          p2SlCount: 0,
          p2AuxCount: 0,
          p3Count: 0,
          p3TpCount: 0,
          p3SlCount: 0,
          p3AuxCount: 0,
          levelSourceMode: params.levelSourceMode,
          keyLevelsDetectedCount: 0,
          avgKeyLevelTouches: 0,
          auxEnabled: params.enableAuxExit,
          auxTimeframe: params.enableAuxExit ? params.auxTimeframe : undefined,
          auxExitPolicy: params.enableAuxExit ? params.auxExitPolicy : undefined,
          auxLevelSourceMode: params.enableAuxExit ? params.auxLevelSourceMode : undefined,
          auxBreaksTotal: 0,
          auxSignalsTotal: 0,
          auxExitsTriggered: 0,
          auxSignalsIgnoredNoOpenTrade: 0,
          auxSignalsIgnoredPolicyMismatch: 0,
          auxSignalsIgnoredAlreadyClosed: 0,
          auxUnfilledInsufficientData: 0,
        },
      },
      executionMs: 0,
      warnings: ['هیچ کندلی در بازه انتخاب‌شده وجود ندارد.'],
    };
  }

  // 1. Primary causal signal generation
  const primaryConfig = extractPrimarySignalConfig(params);
  const primarySignalResult = generateFakeBreakoutSignals({
    candles,
    config: primaryConfig,
    role: 'primary',
    targetParamsForPrimary: params,
  });
  warnings.push(...primarySignalResult.warnings);

  const primarySignalsByBarIdx = new Map<number, GeneratedFakeBreakoutSignal[]>();
  for (const sig of primarySignalResult.signals) {
    const arr = primarySignalsByBarIdx.get(sig.signalBarIdx);
    if (arr) arr.push(sig);
    else primarySignalsByBarIdx.set(sig.signalBarIdx, [sig]);
  }

  // 2. Auxiliary Fake Breakout causal signal generation (Exit-Only, Independent TF & Params)
  const auxEnabledRequested = Boolean(params.enableAuxExit);
  let effectiveAuxCandles: Candle[] = [];
  if (auxEnabledRequested) {
    if (input.auxCandles && input.auxCandles.length > 0) {
      effectiveAuxCandles = input.auxCandles;
    } else if (params.auxTimeframe === timeframe) {
      effectiveAuxCandles = candles;
    } else {
      warnings.push(
        `داده‌های واقعی تایم‌فریم کمکی (${params.auxTimeframe}) برای اجرای خروج کمکی در دسترس نبود؛ بدون داده واقعی هیچ کندل مصنوعی ساخته نمی‌شود و خروج کمکی غیرفعال ماند.`
      );
    }
  }

  const auxActive = auxEnabledRequested && effectiveAuxCandles.length > 0;
  const auxConfig = extractAuxSignalConfig(params);
  const auxSignalResult = auxActive
    ? generateFakeBreakoutSignals({
        candles: effectiveAuxCandles,
        config: auxConfig,
        role: 'auxiliary',
      })
    : null;

  if (auxSignalResult) {
    warnings.push(...auxSignalResult.warnings);
  }

  const auxSignalsByBarIdx = new Map<number, GeneratedFakeBreakoutSignal>();
  const auxSignalsByCloseTime = new Map<number, GeneratedFakeBreakoutSignal>();
  if (auxSignalResult) {
    for (const sig of auxSignalResult.signals) {
      auxSignalsByBarIdx.set(sig.signalBarIdx, sig);
      auxSignalsByCloseTime.set(sig.signalCloseTimeMs, sig);
    }
  }

  const auxSignalOverlays: StrategyAuxSignalOverlay[] = [];
  const auxOverlayIdxByBreakId = new Map<string, number>();

  let auxSignalsIgnoredNoOpenTrade = 0;
  let auxSignalsIgnoredPolicyMismatch = 0;
  let auxSignalsIgnoredAlreadyClosed = 0;
  let auxUnfilledInsufficientData = 0;

  let cash = account.initialCapital;
  let peakEquity = account.initialCapital;
  const commissionRate = Math.max(0, account.commissionPct) / 100;
  const slippageRate = Math.max(0, account.slippagePct) / 100;

  const cycles: StrategyCycle[] = [];
  const cycleById = new Map<string, StrategyCycle>();
  const allTrades: StrategyTrade[] = [];
  const allMarkers: StrategyDecisionMarker[] = [];
  const openTrades: StrategyTrade[] = [];
  let pendingOrders: PendingFakeBreakoutOrder[] = [];
  let pendingAuxExits: PendingAuxExitOrder[] = [];
  const equityCurve: EquityPoint[] = [];

  const breakLifecycles = primarySignalResult.breakLifecycles;
  const breakById = new Map<string, BreakLifecycleRecord>();
  for (const br of breakLifecycles) {
    breakById.set(br.id, br);
  }

  let cycleCounter = 0;
  let tradeCounter = 0;
  let unfilledNoNextBar = 0;

  const computeMarkEquity = (markPrice: number) => {
    let unrealized = 0;
    for (const ot of openTrades) {
      const diff = ot.direction === 'long' ? markPrice - ot.entryPrice : ot.entryPrice - markPrice;
      unrealized += diff * ot.qty;
    }
    return { equity: cash + unrealized, unrealized };
  };

  const closeTrade = (
    trade: StrategyTrade,
    exitBarIdx: number,
    exitTimeMs: number,
    rawExitPrice: number,
    reason: 'tp' | 'sl' | 'reversed_by_cycle' | 'aux_fake_breakout',
    bothTargetsTouchedOnBar = false,
    reversingCycleId?: string,
    auxDetails?: StrategyTrade['auxExitDetails']
  ) => {
    const exitPrice =
      reason === 'reversed_by_cycle' || reason === 'aux_fake_breakout'
        ? trade.direction === 'long'
          ? rawExitPrice * (1 - slippageRate)
          : rawExitPrice * (1 + slippageRate)
        : rawExitPrice;

    const grossPnl =
      trade.direction === 'long'
        ? (exitPrice - trade.entryPrice) * trade.qty
        : (trade.entryPrice - exitPrice) * trade.qty;
    const exitComm = trade.qty * exitPrice * commissionRate;

    cash += grossPnl - exitComm;

    trade.exitBarIdx = exitBarIdx;
    trade.exitTimeMs = exitTimeMs;
    trade.exitPrice = exitPrice;
    trade.exitReason = reason;
    trade.grossPnl = grossPnl;
    trade.commissionPaid += exitComm;
    trade.netPnl = grossPnl - trade.commissionPaid;
    trade.pnlPercentOnNotional =
      trade.notionalValue > 0 ? (trade.netPnl / trade.notionalValue) * 100 : 0;
    trade.pnlPercentOnEquity =
      trade.equityAtDecision > 0 ? (trade.netPnl / trade.equityAtDecision) * 100 : 0;
    trade.holdingBars = Math.max(1, exitBarIdx - trade.entryBarIdx + 1);
    trade.bothTargetsTouchedOnBar = bothTargetsTouchedOnBar || undefined;
    trade.reversingCycleId = reversingCycleId;
    if (auxDetails) {
      trade.auxExitDetails = { ...auxDetails, auxExecutionPrice: exitPrice };
    }

    const cycle = cycleById.get(trade.cycleId);
    if (cycle) {
      cycle.totalNetPnl += trade.netPnl;
      cycle.totalCommission += exitComm;
    }

    const idxInOpen = openTrades.indexOf(trade);
    if (idxInOpen >= 0) {
      openTrades.splice(idxInOpen, 1);
    }

    // Drop any other stale pending aux exits referencing this now-closed trade
    pendingAuxExits = pendingAuxExits.filter((p) => p.tradeId !== trade.id);

    const brkRec = breakLifecycles.find(
      (b) => b.cycleId === trade.cycleId || b.tradeId === trade.id
    );
    if (brkRec) {
      brkRec.tradeExitReason = trade.exitReason;
      brkRec.tradeNetPnl = cycle ? cycle.totalNetPnl : trade.netPnl;
    }
  };

  const getCausalAtrAtBar = (barIdx: number, preferPrevBarForIntrabar: boolean): number => {
    const atrArr = primarySignalResult.atrSeries;
    if (preferPrevBarForIntrabar) {
      const prev = barIdx > 0 ? atrArr[barIdx - 1] : null;
      if (prev !== null && prev > 0) return prev;
    }
    const curr = atrArr[barIdx];
    if (curr !== null && curr > 0) return curr;
    const prev = barIdx > 0 ? atrArr[barIdx - 1] : null;
    if (prev !== null && prev > 0) return prev;
    const b = candles[barIdx];
    return Math.max(1e-8, b.high - b.low);
  };

  const handleStopLossStageFollowUp = (
    closedTrade: StrategyTrade,
    cycle: StrategyCycle,
    primaryBarIdx: number,
    closeStampMs: number
  ) => {
    const p2Active = Boolean(params.enableP2);
    const p3Active = p2Active && Boolean(params.enableP3);
    const nextStage: 2 | 3 | null =
      closedTrade.positionNumber === 1 && p2Active
        ? 2
        : closedTrade.positionNumber === 2 && p3Active
          ? 3
          : null;

    if (nextStage === null) {
      cycle.status = 'completed';
      cycle.endReason = 'sl_3_failed';
      cycle.endTimeMs = closeStampMs;
      return;
    }

    const dirMode = nextStage === 2 ? params.p2DirectionMode : params.p3DirectionMode;
    const nextDir: SignalDirection =
      dirMode === 'same'
        ? closedTrade.direction
        : closedTrade.direction === 'long'
          ? 'short'
          : 'long';
    const timing = nextStage === 2 ? params.p2EntryTiming : params.p3EntryTiming;

    const pBar = candles[primaryBarIdx];
    const slMarker: StrategyDecisionMarker = {
      id: `fb_slm_${cycle.cycleNumber}_p${closedTrade.positionNumber}`,
      cycleId: cycle.id,
      timeMs: pBar.openTime,
      price: closedTrade.slPrice,
      high: pBar.high,
      low: pBar.low,
      candleClass: 'B',
      purpose: 'sl_trigger',
      evaluatedSide: closedTrade.direction === 'long' ? 'lower' : 'upper',
      resultingDirection: nextDir,
    };
    allMarkers.push(slMarker);
    cycle.decisionMarkers.push(slMarker);

    const brkRec = breakLifecycles.find((b) => b.cycleId === cycle.id);

    if (timing === 'immediate_on_sl') {
      const refTriggerPrice = closedTrade.slPrice;

      if (account.executionMode === 'net_tv') {
        const opposing = openTrades.filter((ot) => ot.direction !== nextDir);
        for (const opp of opposing) {
          closeTrade(opp, primaryBarIdx, closeStampMs, refTriggerPrice, 'reversed_by_cycle', false, cycle.id);
          const oppCycle = cycleById.get(opp.cycleId);
          if (oppCycle && oppCycle.status === 'active') {
            oppCycle.status = 'completed';
            oppCycle.endReason = 'reversed_by_cycle';
            oppCycle.endTimeMs = closeStampMs;
            oppCycle.pnlAttributable = true;
          }
        }
      }

      const fillPrice =
        nextDir === 'long'
          ? refTriggerPrice * (1 + slippageRate)
          : refTriggerPrice * (1 - slippageRate);
      const causalAtr = getCausalAtrAtBar(primaryBarIdx, true);
      const stageTargets = tryComputeStageTargets({
        direction: nextDir,
        signalPrice: fillPrice,
        atr: causalAtr,
        stage: nextStage,
        params,
      });

      if (!stageTargets.ok) {
        warnings.push(stageTargets.error);
        cycle.status = 'completed';
        cycle.endReason = 'sl_3_failed';
        cycle.endTimeMs = closeStampMs;
        return;
      }

      const { equity } = computeMarkEquity(refTriggerPrice);
      const alloc = Math.max(0, equity) * (params.positionSizePct / 100);
      const qty = roundQtyToStep(alloc / Math.max(1e-12, fillPrice), account.qtyStep);
      if (qty <= 0) {
        warnings.push(
          `موجودی کافی برای باز کردن پوزیشن P${nextStage} در چرخه #${cycle.cycleNumber} وجود نداشت.`
        );
        cycle.status = 'completed';
        cycle.endReason = 'sl_3_failed';
        cycle.endTimeMs = closeStampMs;
        return;
      }

      const notionalValue = qty * fillPrice;
      const entryComm = notionalValue * commissionRate;
      cash -= entryComm;

      tradeCounter++;
      const newTrade: StrategyTrade = {
        id: `fb_tr_${tradeCounter}`,
        cycleId: cycle.id,
        cycleNumber: cycle.cycleNumber,
        positionNumber: nextStage,
        direction: nextDir,
        signalBarIdx: primaryBarIdx,
        signalTimeMs: closeStampMs,
        signalPrice: refTriggerPrice,
        signalCandleClass: 'B',
        entryBarIdx: primaryBarIdx,
        entryTimeMs: closeStampMs,
        entryPrice: fillPrice,
        qty,
        notionalValue,
        equityAtDecision: equity,
        sizePct: params.positionSizePct,
        tpPrice: stageTargets.tpPrice,
        slPrice: stageTargets.slPrice,
        tpSource: stageTargets.tpSource,
        slSource: stageTargets.slSource,
        entryTriggerReason: 'sl_followup_immediate',
        triggeredByTradeId: closedTrade.id,
        triggeredBySlPrice: closedTrade.slPrice,
        exitReason: 'open',
        grossPnl: 0,
        commissionPaid: entryComm,
        netPnl: -entryComm,
        pnlPercentOnNotional: 0,
        pnlPercentOnEquity: 0,
        holdingBars: 1,
      };

      cycle.positionsOpened += 1;
      cycle.totalNetPnl -= entryComm;
      cycle.totalCommission += entryComm;
      cycle.trades.push(newTrade);
      allTrades.push(newTrade);
      openTrades.push(newTrade);

      if (brkRec) {
        brkRec.tradeExitReason = 'open';
        brkRec.tradeNetPnl = cycle.totalNetPnl;
      }
      return;
    }

    // timing === 'next_candle_open'
    const nextBarIdx = primaryBarIdx + 1;
    if (nextBarIdx >= candles.length) {
      unfilledNoNextBar++;
      warnings.push(
        `چرخه #${cycle.cycleNumber}: پس از حد ضرر P${closedTrade.positionNumber} کندل بعدی برای ورود P${nextStage} وجود نداشت.`
      );
      cycle.status = 'completed';
      cycle.endReason = 'no_next_bar';
      cycle.endTimeMs = closeStampMs;
      return;
    }

    pendingOrders.push({
      cycleId: cycle.id,
      breakRecordId: brkRec?.id ?? '',
      positionNumber: nextStage,
      direction: nextDir,
      entryTriggerReason: 'sl_followup_next_candle',
      triggeredByTradeId: closedTrade.id,
      triggeredBySlPrice: closedTrade.slPrice,
      signalBarIdx: primaryBarIdx,
      signalTimeMs: closeStampMs,
      signalPrice: closedTrade.slPrice,
      atrAtDecision: getCausalAtrAtBar(primaryBarIdx, false),
      targetOpenBarIdx: nextBarIdx,
      sizePct: params.positionSizePct,
    });
  };

  const evaluateTpSlOnBar = (
    checkBar: Candle,
    primaryBarIdx: number,
    closeStampMs: number,
    isPrimaryFullBar: boolean
  ): Set<string> => {
    const closedHere = new Set<string>();
    const snapshotOpen = [...openTrades];
    for (const trade of snapshotOpen) {
      if (trade.entryTimeMs >= closeStampMs) continue;
      if (
        isPrimaryFullBar &&
        trade.entryBarIdx === primaryBarIdx &&
        trade.entryTimeMs > checkBar.openTime
      ) {
        continue;
      }

      const tpTouched =
        trade.direction === 'long' ? checkBar.high >= trade.tpPrice : checkBar.low <= trade.tpPrice;
      const slTouched =
        trade.direction === 'long' ? checkBar.low <= trade.slPrice : checkBar.high >= trade.slPrice;

      if (!tpTouched && !slTouched) continue;

      const bothTouched = tpTouched && slTouched;
      const outcome: 'tp' | 'sl' = bothTouched
        ? resolveBothTargetsHit(checkBar, trade.direction, account.ambiguousBarPolicy)
        : tpTouched
          ? 'tp'
          : 'sl';

      const cycle = cycleById.get(trade.cycleId);
      if (!cycle) continue;

      if (outcome === 'tp') {
        const tpFill =
          trade.direction === 'long'
            ? trade.tpPrice * (1 - slippageRate * 0.25)
            : trade.tpPrice * (1 + slippageRate * 0.25);
        closeTrade(trade, primaryBarIdx, closeStampMs, tpFill, 'tp', bothTouched);
        cycle.status = 'completed';
        cycle.endReason = 'tp_hit';
        cycle.endTimeMs = closeStampMs;
      } else {
        const slFill =
          trade.direction === 'long'
            ? trade.slPrice * (1 - slippageRate * 0.5)
            : trade.slPrice * (1 + slippageRate * 0.5);
        closeTrade(trade, primaryBarIdx, closeStampMs, slFill, 'sl', bothTouched);
        handleStopLossStageFollowUp(trade, cycle, primaryBarIdx, closeStampMs);
      }
      closedHere.add(trade.id);
    }
    return closedHere;
  };

  const executeDuePendingAuxExitsAtTime = (
    openTimeMs: number,
    openPrice: number,
    primaryBarIdx: number
  ) => {
    if (pendingAuxExits.length === 0) return;
    const due = pendingAuxExits.filter((p) => p.targetOpenTimeMs <= openTimeMs);
    pendingAuxExits = pendingAuxExits.filter((p) => p.targetOpenTimeMs > openTimeMs);

    for (const req of due) {
      const trade = openTrades.find((t) => t.id === req.tradeId);
      if (!trade) {
        // Trade already closed (e.g. via intrabar TP/SL before this open!)
        const ov = auxSignalOverlays[req.overlayIdx];
        if (ov && ov.outcome !== 'triggered_exit') {
          ov.outcome = 'ignored_already_closed';
          auxSignalsIgnoredAlreadyClosed++;
          req.auxSignal.breakRecord.auxSignalOutcome = 'ignored_already_closed';
        }
        continue;
      }
      if (trade.entryTimeMs >= openTimeMs) {
        continue;
      }

      const cycle = cycleById.get(trade.cycleId);
      const fillBase = req.targetOpenTimeMs === openTimeMs ? req.expectedAuxOpenPrice : openPrice;

      closeTrade(
        trade,
        primaryBarIdx,
        openTimeMs,
        fillBase,
        'aux_fake_breakout',
        false,
        undefined,
        {
          auxTimeframe: params.auxTimeframe,
          auxExitPolicy: params.auxExitPolicy,
          auxLevelSourceMode: params.auxLevelSourceMode,
          auxBreakId: req.auxSignal.breakRecord.id,
          auxSignalTimeMs: req.auxSignal.signalOpenTimeMs,
          auxSignalCloseTimeMs: req.auxSignal.signalCloseTimeMs,
          auxSignalPrice: req.auxSignal.signalPrice,
          auxSignalDirection: req.auxSignal.direction,
          auxBrokenLevel: req.auxSignal.brokenLevel,
          auxExecutionTimeMs: openTimeMs,
          auxExecutionPrice: fillBase,
        }
      );

      if (cycle) {
        cycle.status = 'completed';
        cycle.endReason = 'aux_fake_breakout';
        cycle.endTimeMs = openTimeMs;
      }

      const ov = auxSignalOverlays[req.overlayIdx];
      if (ov) {
        ov.outcome = 'triggered_exit';
        ov.executionTimeMs = openTimeMs;
        ov.executionPrice = trade.exitPrice;
        ov.tradeId = trade.id;
      }
      req.auxSignal.breakRecord.auxSignalOutcome = 'triggered_exit';
      req.auxSignal.breakRecord.auxExecutionTimeMs = openTimeMs;
      req.auxSignal.breakRecord.auxExecutionPrice = trade.exitPrice;
      req.auxSignal.breakRecord.targetTradeId = trade.id;
    }
  };

  const evaluateAuxSignalAtClose = (
    auxSig: GeneratedFakeBreakoutSignal,
    auxBarIdx: number,
    closedOnBarCount: number
  ) => {
    if (auxOverlayIdxByBreakId.has(auxSig.breakRecord.id)) return;

    const recordOverlay = (outcome: StrategyAuxSignalOverlay['outcome']) => {
      const idx = auxSignalOverlays.length;
      auxOverlayIdxByBreakId.set(auxSig.breakRecord.id, idx);
      auxSignalOverlays.push({
        id: `aux_sig_${auxSig.breakRecord.id}`,
        breakId: auxSig.breakRecord.id,
        direction: auxSig.direction,
        timeframe: params.auxTimeframe,
        signalOpenTimeMs: auxSig.signalOpenTimeMs,
        signalCloseTimeMs: auxSig.signalCloseTimeMs,
        signalPrice: auxSig.signalPrice,
        brokenLevel: auxSig.brokenLevel,
        levelSourceMode: params.auxLevelSourceMode,
        outcome,
      });
      auxSig.breakRecord.auxSignalOutcome = outcome;
      return idx;
    };

    // Only trades already open BEFORE this Aux signal closed can be managed
    const eligibleOpen = openTrades.filter((t) => t.entryTimeMs < auxSig.signalCloseTimeMs);
    if (eligibleOpen.length === 0) {
      if (closedOnBarCount > 0) {
        auxSignalsIgnoredAlreadyClosed++;
        recordOverlay('ignored_already_closed');
      } else {
        auxSignalsIgnoredNoOpenTrade++;
        recordOverlay('ignored_no_open_trade');
      }
      return;
    }

    const policy: AuxExitPolicy = params.auxExitPolicy ?? 'opposite_only';
    const matchingTrades = eligibleOpen.filter((t) => {
      // Prevent consecutive signals scheduling double exit for the exact same open trade
      if (pendingAuxExits.some((p) => p.tradeId === t.id)) {
        return false;
      }
      if (policy === 'any_signal') return true;
      if (policy === 'opposite_only') return auxSig.direction !== t.direction;
      // opposite_or_in_profit_any
      if (auxSig.direction !== t.direction) return true;
      const grossMark =
        t.direction === 'long'
          ? (auxSig.signalPrice - t.entryPrice) * t.qty
          : (t.entryPrice - auxSig.signalPrice) * t.qty;
      const estExitComm = t.qty * auxSig.signalPrice * commissionRate;
      const estNetProfit = grossMark - t.commissionPaid - estExitComm;
      return estNetProfit > 0;
    });

    if (matchingTrades.length === 0) {
      const allPendingOnly = eligibleOpen.every((t) =>
        pendingAuxExits.some((p) => p.tradeId === t.id)
      );
      if (allPendingOnly) {
        auxSignalsIgnoredAlreadyClosed++;
        recordOverlay('ignored_already_closed');
      } else {
        auxSignalsIgnoredPolicyMismatch++;
        recordOverlay('ignored_policy_mismatch');
      }
      return;
    }

    // Strict no-synthetic-fill check: next contiguous real auxiliary bar MUST exist
    const currAuxBar = effectiveAuxCandles[auxBarIdx];
    const nextAuxBar = effectiveAuxCandles[auxBarIdx + 1];
    if (!isNextAuxBarContiguous(currAuxBar, nextAuxBar, params.auxTimeframe)) {
      auxUnfilledInsufficientData++;
      recordOverlay('unfilled_insufficient_data');
      warnings.push(
        `[خروج کمکی ${params.auxTimeframe}] سیگنال خروج در ${new Date(
          auxSig.signalCloseTimeMs
        ).toISOString()} به دلیل نبود کندل متوالی بعدی (انتهای داده یا شکاف زمانی) اجرا نشد و قیمت مصنوعی ساخته نشد.`
      );
      return;
    }

    const overlayIdx = recordOverlay('triggered_exit');
    for (const tr of matchingTrades) {
      pendingAuxExits.push({
        tradeId: tr.id,
        targetOpenTimeMs: nextAuxBar.openTime,
        targetAuxBarIdx: auxBarIdx + 1,
        expectedAuxOpenPrice: nextAuxBar.open,
        auxSignal: auxSig,
        overlayIdx,
      });
    }
  };

  let auxCursor = 0;

  for (let i = 0; i < candles.length; i++) {
    const bar = candles[i];

    // ---------------------------------------------------------
    // STEP A1: Due Auxiliary Exits whose target open matches bar[i].openTime (before entry/TP/SL)
    // ---------------------------------------------------------
    if (auxActive) {
      executeDuePendingAuxExitsAtTime(bar.openTime, bar.open, i);
    }

    // ---------------------------------------------------------
    // STEP A2: Execute Primary pending entry orders scheduled for bar[i].open
    // ---------------------------------------------------------
    if (pendingOrders.length > 0) {
      const dueOrders = pendingOrders.filter((o) => o.targetOpenBarIdx === i);
      pendingOrders = pendingOrders.filter((o) => o.targetOpenBarIdx > i);

      for (const order of dueOrders) {
        const cycle = cycleById.get(order.cycleId);
        if (!cycle || cycle.status !== 'active') continue;

        if (order.positionNumber === 1 && (order.qty ?? 0) <= 0) {
          cycle.status = 'completed';
          cycle.endReason = 'no_next_bar';
          cycle.endTimeMs = bar.openTime;
          continue;
        }

        if (account.executionMode === 'net_tv') {
          const opposing = openTrades.filter((ot) => ot.direction !== order.direction);
          for (const opp of opposing) {
            closeTrade(opp, i, bar.openTime, bar.open, 'reversed_by_cycle', false, cycle.id);
            const oppCycle = cycleById.get(opp.cycleId);
            if (oppCycle && oppCycle.status === 'active') {
              oppCycle.status = 'completed';
              oppCycle.endReason = 'reversed_by_cycle';
              oppCycle.endTimeMs = bar.openTime;
              oppCycle.pnlAttributable = true;
            }
          }
        }

        const fillPrice =
          order.direction === 'long'
            ? bar.open * (1 + slippageRate)
            : bar.open * (1 - slippageRate);

        let qty = order.qty ?? 0;
        let equityAtDecision = order.equityAtDecision ?? 0;
        let tpPrice = order.tpPrice ?? fillPrice;
        let slPrice = order.slPrice ?? fillPrice;
        let tpSource = order.tpSource;
        let slSource = order.slSource;

        if (order.positionNumber > 1) {
          const stageTargets = tryComputeStageTargets({
            direction: order.direction,
            signalPrice: fillPrice,
            atr: order.atrAtDecision,
            stage: order.positionNumber,
            params,
          });
          if (!stageTargets.ok) {
            warnings.push(stageTargets.error);
            cycle.status = 'completed';
            cycle.endReason = 'sl_3_failed';
            cycle.endTimeMs = bar.openTime;
            continue;
          }
          tpPrice = stageTargets.tpPrice;
          slPrice = stageTargets.slPrice;
          tpSource = stageTargets.tpSource;
          slSource = stageTargets.slSource;

          const mark = computeMarkEquity(bar.open);
          equityAtDecision = mark.equity;
          const alloc = Math.max(0, equityAtDecision) * (order.sizePct / 100);
          qty = roundQtyToStep(alloc / Math.max(1e-12, fillPrice), account.qtyStep);
          if (qty <= 0) {
            warnings.push(
              `موجودی کافی برای باز کردن پوزیشن P${order.positionNumber} در چرخه #${cycle.cycleNumber} وجود نداشت.`
            );
            cycle.status = 'completed';
            cycle.endReason = 'sl_3_failed';
            cycle.endTimeMs = bar.openTime;
            continue;
          }
        }

        const notionalValue = qty * fillPrice;
        const entryComm = notionalValue * commissionRate;
        cash -= entryComm;

        tradeCounter++;
        const newTrade: StrategyTrade = {
          id: `fb_tr_${tradeCounter}`,
          cycleId: cycle.id,
          cycleNumber: cycle.cycleNumber,
          positionNumber: order.positionNumber,
          direction: order.direction,
          signalBarIdx: order.signalBarIdx,
          signalTimeMs: order.signalTimeMs,
          signalPrice: order.signalPrice,
          signalCandleClass: 'B',
          entryBarIdx: i,
          entryTimeMs: bar.openTime,
          entryPrice: fillPrice,
          qty,
          notionalValue,
          equityAtDecision,
          sizePct: order.sizePct,
          tpPrice,
          slPrice,
          tpSource,
          slSource,
          entryTriggerReason: order.entryTriggerReason,
          triggeredByTradeId: order.triggeredByTradeId,
          triggeredBySlPrice: order.triggeredBySlPrice,
          exitReason: 'open',
          grossPnl: 0,
          commissionPaid: entryComm,
          netPnl: -entryComm,
          pnlPercentOnNotional: 0,
          pnlPercentOnEquity: 0,
          holdingBars: 1,
        };

        cycle.positionsOpened += 1;
        cycle.totalNetPnl -= entryComm;
        cycle.totalCommission += entryComm;
        cycle.trades.push(newTrade);
        allTrades.push(newTrade);
        openTrades.push(newTrade);

        const brkRec = breakById.get(order.breakRecordId) ?? breakLifecycles.find((b) => b.cycleId === cycle.id);
        if (brkRec) {
          if (order.positionNumber === 1) {
            brkRec.entryPrice = fillPrice;
            brkRec.tradeId = newTrade.id;
            brkRec.cycleId = cycle.id;
          }
          brkRec.tradeExitReason = 'open';
          brkRec.tradeNetPnl = cycle.totalNetPnl;
        }
      }
    }

    // ---------------------------------------------------------
    // STEP B: Intrabar TP/SL & Sub-bar Auxiliary Fake Breakout timeline
    // ---------------------------------------------------------
    if (!auxActive) {
      evaluateTpSlOnBar(bar, i, bar.closeTime, true);
    } else {
      while (
        auxCursor < effectiveAuxCandles.length &&
        effectiveAuxCandles[auxCursor].closeTime < bar.openTime
      ) {
        // Any aux candle strictly before this primary bar whose signal had no open trade still gets logged
        const orphanSig = auxSignalsByBarIdx.get(auxCursor);
        if (orphanSig) {
          evaluateAuxSignalAtClose(orphanSig, auxCursor, 0);
        }
        auxCursor++;
      }

      const subAuxIndices: number[] = [];
      let scan = auxCursor;
      while (
        scan < effectiveAuxCandles.length &&
        effectiveAuxCandles[scan].openTime >= bar.openTime &&
        effectiveAuxCandles[scan].closeTime <= bar.closeTime
      ) {
        subAuxIndices.push(scan);
        scan++;
      }
      auxCursor = scan;

      if (subAuxIndices.length > 0) {
        for (const aIdx of subAuxIndices) {
          const aBar = effectiveAuxCandles[aIdx];
          // 1. Execute any due aux exit at exact sub-bar open
          executeDuePendingAuxExitsAtTime(aBar.openTime, aBar.open, i);

          // 2. Check intrabar Primary TP/SL before bar-close aux signal
          const closedOnSub = evaluateTpSlOnBar(aBar, i, aBar.closeTime, false);

          // 3. Evaluate aux signal at closed sub-bar close
          const auxSig = auxSignalsByBarIdx.get(aIdx);
          if (auxSig) {
            evaluateAuxSignalAtClose(auxSig, aIdx, closedOnSub.size);
          }
        }
        // Catch any uncovered remainder inside pBar (if aux dataset has an internal sub-bar gap)
        if (openTrades.length > 0) {
          const auxMs = getTimeframeMs(params.auxTimeframe);
          const priMs = getTimeframeMs(timeframe);
          const expectedSubCount = priMs > auxMs ? Math.floor(priMs / Math.max(1, auxMs)) : 1;
          if (subAuxIndices.length < expectedSubCount) {
            evaluateTpSlOnBar(bar, i, bar.closeTime, true);
          }
        }
      } else {
        // auxTimeframe > primary timeframe OR gap over this primary bar
        const closedOnPrimary = evaluateTpSlOnBar(bar, i, bar.closeTime, true);
        const auxSigAtClose = auxSignalsByCloseTime.get(bar.closeTime);
        if (auxSigAtClose) {
          evaluateAuxSignalAtClose(
            auxSigAtClose,
            auxSigAtClose.signalBarIdx,
            closedOnPrimary.size
          );
        }
      }
    }

    // ---------------------------------------------------------
    // STEP C: Emit Primary cycles & next-bar orders from signals generated on bar[i].close
    // ---------------------------------------------------------
    const sigsAtBar = primarySignalsByBarIdx.get(i);
    if (sigsAtBar && sigsAtBar.length > 0) {
      for (const sig of sigsAtBar) {
        const record = sig.breakRecord;
        cycleCounter++;
        const cycleId = `fb_cyc_${cycleCounter}`;
        const hasNextBar = i + 1 < candles.length;
        if (!hasNextBar) {
          unfilledNoNextBar++;
        }

        const breakBar = candles[record.breakBarIdx];
        const spanL = Math.max(1, i - record.breakBarIdx + 1);
        const minPrice = Math.min(breakBar.low, bar.low, record.brokenLevel);
        const maxPrice = Math.max(breakBar.high, bar.high, record.brokenLevel);
        const priceRangeR = Math.max(1e-8, maxPrice - minPrice);
        const movePercent =
          record.brokenLevel > 0
            ? (Math.abs(sig.signalPrice - record.brokenLevel) / record.brokenLevel) * 100
            : 0;

        const trendOverlay: StrategyTrendOverlay = {
          id: `fb_trnd_${cycleCounter}`,
          cycleId,
          trendNumber: cycleCounter,
          direction: record.direction === 'long' ? 'bullish' : 'bearish',
          startTimeMs: breakBar.openTime,
          endTimeMs: bar.openTime,
          startPrice: record.breakPrice,
          endPrice: sig.signalPrice,
          minPrice,
          maxPrice,
          lengthBars: spanL,
          movePercent,
          priceRangeR,
          endCandleClass: 'B',
        };

        const marker: StrategyDecisionMarker = {
          id: `fb_dm_${cycleCounter}`,
          cycleId,
          timeMs: bar.openTime,
          price: sig.signalPrice,
          high: bar.high,
          low: bar.low,
          candleClass: 'B',
          purpose: 'trend_end',
          evaluatedSide: record.direction === 'long' ? 'lower' : 'upper',
          resultingDirection: record.direction,
        };
        allMarkers.push(marker);

        const cycle: StrategyCycle = {
          id: cycleId,
          cycleNumber: cycleCounter,
          trend: trendOverlay,
          startBarIdx: record.breakBarIdx,
          endBarIdx: i,
          L: spanL,
          R: priceRangeR,
          D: movePercent,
          threshold25: priceRangeR * 0.25,
          endCandleClass: 'B',
          windowStartBarIdx: i + 1,
          windowEndBarIdx: i + 1,
          windowBarsAllowed: 1,
          positionsOpened: 0,
          trades: [],
          decisionMarkers: [marker],
          status: hasNextBar ? 'active' : 'completed',
          endReason: hasNextBar ? 'open_at_end' : 'no_next_bar',
          endTimeMs: bar.closeTime,
          totalNetPnl: 0,
          totalCommission: 0,
          pnlAttributable: true,
        };

        cycles.push(cycle);
        cycleById.set(cycleId, cycle);
        record.cycleId = cycleId;

        if (hasNextBar) {
          const { equity } = computeMarkEquity(sig.signalPrice);
          const alloc = Math.max(0, equity) * (params.positionSizePct / 100);
          const qty = roundQtyToStep(alloc / Math.max(1e-12, sig.signalPrice), account.qtyStep);

          pendingOrders.push({
            cycleId,
            breakRecordId: record.id,
            positionNumber: 1,
            direction: record.direction,
            entryTriggerReason: 'initial_signal',
            signalBarIdx: i,
            signalTimeMs: bar.openTime,
            signalPrice: sig.signalPrice,
            atrAtDecision: sig.atrVal,
            targetOpenBarIdx: i + 1,
            tpPrice: record.tpPrice ?? sig.signalPrice,
            slPrice: record.slPrice ?? sig.signalPrice,
            tpSource: record.tpSource,
            slSource: record.slSource,
            sizePct: params.positionSizePct,
            qty,
            equityAtDecision: equity,
          });
        }
      }
    }

    // ---------------------------------------------------------
    // STEP D: Mark-to-Market Equity Snapshot
    // ---------------------------------------------------------
    const { equity, unrealized } = computeMarkEquity(bar.close);
    if (equity > peakEquity) peakEquity = equity;
    const drawdownValue = Math.max(0, peakEquity - equity);
    const drawdownPercent = peakEquity > 0 ? (drawdownValue / peakEquity) * 100 : 0;

    let netUnits = 0;
    for (const ot of openTrades) {
      netUnits += ot.direction === 'long' ? ot.qty : -ot.qty;
    }

    equityCurve.push({
      barIdx: i,
      timeMs: bar.openTime,
      equity,
      cash,
      unrealizedPnl: unrealized,
      drawdownValue,
      drawdownPercent,
      netPositionUnits: netUnits,
    });
  }

  // Sweep any remaining trailing aux signals for complete audit logging
  if (auxActive) {
    while (auxCursor < effectiveAuxCandles.length) {
      const trailingSig = auxSignalsByBarIdx.get(auxCursor);
      if (trailingSig) {
        evaluateAuxSignalAtClose(trailingSig, auxCursor, 0);
      }
      auxCursor++;
    }
  }

  // Finalize open trades & cycles at end of series
  const lastCandle = candles[candles.length - 1];
  for (const ot of openTrades) {
    const diff =
      ot.direction === 'long' ? lastCandle.close - ot.entryPrice : ot.entryPrice - lastCandle.close;
    ot.grossPnl = diff * ot.qty;
    ot.netPnl = ot.grossPnl - ot.commissionPaid;
    ot.pnlPercentOnNotional = ot.notionalValue > 0 ? (ot.netPnl / ot.notionalValue) * 100 : 0;
    ot.pnlPercentOnEquity = ot.equityAtDecision > 0 ? (ot.netPnl / ot.equityAtDecision) * 100 : 0;
    ot.holdingBars = Math.max(1, candles.length - ot.entryBarIdx);

    const cycle = cycleById.get(ot.cycleId);
    const brkRec = breakLifecycles.find((b) => b.cycleId === ot.cycleId || b.tradeId === ot.id);
    if (brkRec) {
      brkRec.tradeExitReason = 'open';
      brkRec.tradeNetPnl = cycle
        ? cycle.totalNetPnl + ot.grossPnl
        : ot.netPnl;
    }
  }

  for (const c of cycles) {
    if (c.status === 'active') {
      c.status = 'completed';
      c.endReason = 'open_at_end';
      c.endTimeMs = lastCandle.closeTime;
    }
  }

  const baseSummary = computeStrategyAnalytics({
    cycles,
    trades: allTrades,
    equityCurve,
    candles,
    initialCapital: account.initialCapital,
  });

  // Compute Fake Breakout-specific analytics
  const sortedBreaks = [...breakLifecycles].sort((a, b) => a.breakBarIdx - b.breakBarIdx);
  let longBreaks = 0;
  let shortBreaks = 0;
  let recoveredCount = 0;
  let expiredBeforeRecovery = 0;
  let replacedByOpposite = 0;
  let rejectedByFilters = 0;
  let rejectedByVolume = 0;
  let rejectedByRsi = 0;
  let rejectedByHtf = 0;
  let signalsGenerated = 0;
  let longSignals = 0;
  let shortSignals = 0;
  let sumBreakAtr = 0;
  let sumBreakPct = 0;
  let sumRecoveryBars = 0;

  for (const b of sortedBreaks) {
    if (b.direction === 'long') longBreaks++;
    else shortBreaks++;

    sumBreakAtr += b.breakDistanceAtr;
    sumBreakPct += b.breakDistancePct;

    if (b.status === 'waiting_expired') expiredBeforeRecovery++;
    else if (b.status === 'replaced_opposite') replacedByOpposite++;
    else if (b.status === 'rejected_filters') {
      rejectedByFilters++;
      recoveredCount++;
      sumRecoveryBars += b.recoveryBars ?? 0;
      if (b.volumePassed === false) rejectedByVolume++;
      if (b.rsiPassed === false) rejectedByRsi++;
      if (b.htfPassed === false) rejectedByHtf++;
    } else if (b.status === 'signal_generated') {
      signalsGenerated++;
      recoveredCount++;
      sumRecoveryBars += b.recoveryBars ?? 0;
      if (b.direction === 'long') longSignals++;
      else shortSignals++;
    }
  }

  const totalBreaks = sortedBreaks.length;
  const auxExitCount = allTrades.filter((t) => t.exitReason === 'aux_fake_breakout').length;
  const p1Trades = allTrades.filter((t) => t.positionNumber === 1);
  const p2Trades = allTrades.filter((t) => t.positionNumber === 2);
  const p3Trades = allTrades.filter((t) => t.positionNumber === 3);
  const fakeBreakoutStats: FakeBreakoutAnalytics = {
    totalMeaningfulBreaks: totalBreaks,
    longBreaks,
    shortBreaks,
    recoveredCount,
    expiredBeforeRecovery,
    replacedByOpposite,
    rejectedByFilters,
    rejectedByVolume,
    rejectedByRsi,
    rejectedByHtf,
    signalsGenerated,
    longSignals,
    shortSignals,
    unfilledNoNextBar,
    avgBreakDistanceAtr: totalBreaks > 0 ? sumBreakAtr / totalBreaks : 0,
    avgBreakDistancePct: totalBreaks > 0 ? sumBreakPct / totalBreaks : 0,
    avgBarsToRecovery: recoveredCount > 0 ? sumRecoveryBars / recoveredCount : 0,
    signalConversionRate: totalBreaks > 0 ? (signalsGenerated / totalBreaks) * 100 : 0,
    recoveryRate: totalBreaks > 0 ? (recoveredCount / totalBreaks) * 100 : 0,
    tpCount: allTrades.filter((t) => t.exitReason === 'tp').length,
    slCount: allTrades.filter((t) => t.exitReason === 'sl').length,
    reversedCount: allTrades.filter((t) => t.exitReason === 'reversed_by_cycle').length,
    auxExitCount,
    openCount: allTrades.filter((t) => t.exitReason === 'open').length,
    detectionMethod: params.breakDetectionMethod,
    htfSource: params.htfConfirmationSource,
    lifecycleEnabled: params.enableBreakLifecycleManagement,
    multiStageEnabled: Boolean(params.enableP2),
    p2Enabled: Boolean(params.enableP2),
    p3Enabled: Boolean(params.enableP2) && Boolean(params.enableP3),
    p1Count: p1Trades.length,
    p1TpCount: p1Trades.filter((t) => t.exitReason === 'tp').length,
    p1SlCount: p1Trades.filter((t) => t.exitReason === 'sl').length,
    p1AuxCount: p1Trades.filter((t) => t.exitReason === 'aux_fake_breakout').length,
    p2Count: p2Trades.length,
    p2TpCount: p2Trades.filter((t) => t.exitReason === 'tp').length,
    p2SlCount: p2Trades.filter((t) => t.exitReason === 'sl').length,
    p2AuxCount: p2Trades.filter((t) => t.exitReason === 'aux_fake_breakout').length,
    p3Count: p3Trades.length,
    p3TpCount: p3Trades.filter((t) => t.exitReason === 'tp').length,
    p3SlCount: p3Trades.filter((t) => t.exitReason === 'sl').length,
    p3AuxCount: p3Trades.filter((t) => t.exitReason === 'aux_fake_breakout').length,
    levelSourceMode: params.levelSourceMode,
    keyLevelsDetectedCount: primarySignalResult.keyLevelsDetectedCount,
    avgKeyLevelTouches: primarySignalResult.avgKeyLevelTouches,
    auxEnabled: params.enableAuxExit,
    auxTimeframe: params.enableAuxExit ? params.auxTimeframe : undefined,
    auxExitPolicy: params.enableAuxExit ? params.auxExitPolicy : undefined,
    auxLevelSourceMode: params.enableAuxExit ? params.auxLevelSourceMode : undefined,
    auxBreaksTotal: auxSignalResult ? auxSignalResult.breakLifecycles.length : 0,
    auxSignalsTotal: auxSignalResult ? auxSignalResult.signals.length : 0,
    auxExitsTriggered: auxExitCount,
    auxSignalsIgnoredNoOpenTrade,
    auxSignalsIgnoredPolicyMismatch,
    auxSignalsIgnoredAlreadyClosed,
    auxUnfilledInsufficientData,
  };

  const breakEvents: StrategyBreakEventOverlay[] = sortedBreaks.map((b) => {
    const linkedTrade = b.tradeId ? allTrades.find((t) => t.id === b.tradeId) : undefined;
    return {
      id: b.id,
      cycleId: linkedTrade?.cycleId ?? b.id,
      breakNumber: b.breakNumber,
      direction: b.direction,
      detectionMethod: b.detectionMethod,
      breakTimeMs: b.breakTimeMs,
      breakPrice: b.breakPrice,
      brokenLevel: b.brokenLevel,
      breakDistanceAtr: b.breakDistanceAtr,
      breakDistancePct: b.breakDistancePct,
      status: b.status,
      recoveryTimeMs: b.recoveryTimeMs,
      recoveryPrice: b.recoveryPrice,
      endTimeMs: b.endTimeMs,
      recoveryBars: b.recoveryBars,
      volumePassed: b.volumePassed,
      rsiPassed: b.rsiPassed,
      htfPassed: b.htfPassed,
      rsiValue: b.rsiValue,
      volumeRatio: b.volumeRatio,
      role: 'primary',
      levelSourceMode: b.levelSourceMode,
      levelTouchCount: b.levelTouchCount,
      levelImportanceScore: b.levelImportanceScore,
    };
  });

  const tEndPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();

  return {
    strategyId: 'fake_breakout_v1',
    strategyName: 'شکست جعلی سطوح مهم و روز قبل (Fake Breakout)',
    datasetId,
    symbol,
    exchange,
    marketType,
    timeframe,
    rangeStartMs: candles[0].openTime,
    rangeEndMs: candles[candles.length - 1].closeTime,
    candlesCount: candles.length,
    formingBarsSkipped: primarySignalResult.formingBarsSkipped,
    params: { ...params },
    account: { ...account },
    trends: cycles.map((c) => c.trend),
    decisionMarkers: allMarkers,
    cycles,
    trades: allTrades,
    equityCurve,
    summary: {
      ...baseSummary,
      fakeBreakoutStats,
    },
    executionMs: Math.round(tEndPerf - tStartPerf),
    warnings,
    dailyLevels: primarySignalResult.dailyLevels,
    keyLevels: primarySignalResult.keyLevels,
    breakEvents,
    breakLifecycles: sortedBreaks,
    auxSignals: auxSignalOverlays,
    auxBreakLifecycles: auxSignalResult ? auxSignalResult.breakLifecycles : [],
    auxDailyLevels: auxSignalResult ? auxSignalResult.dailyLevels : [],
    auxKeyLevels: auxSignalResult ? auxSignalResult.keyLevels : [],
  };
}

export function validateAuxTimeframeCompatibility(
  baseTimeframe: TimeframeId | undefined,
  auxTimeframe: TimeframeId
): string | null {
  if (!baseTimeframe) return null;
  if (!isTimeframeCompatible(baseTimeframe, auxTimeframe)) {
    return `تایم‌فریم کمکی (${auxTimeframe}) با تایم‌فریم پایه دیتاست (${baseTimeframe}) سازگار نیست و امکان ساخت کندل واقعی آن وجود ندارد.`;
  }
  return null;
}

export const fakeBreakoutStrategyDefinition: StrategyDefinition<FakeBreakoutParams> = {
  id: 'fake_breakout_v1',
  name: 'شکست جعلی سطوح مهم و روز قبل (Fake Breakout)',
  shortName: 'شکست جعلی (Fake Breakout)',
  version: '2.0.0',
  description:
    'تشخیص شکست جعلی سطوح سقف/کف روز قبل (UTC+3:30) یا سطوح مهم قیمتی (خوشه‌های برخورد تاریخی علی)، مدیریت کامل چرخه شکست و بازیابی، فیلترهای حجم/RSI/HTF و مدیریت خروج پیشرفته با فیک بریک‌اوت کمکی مستقل.',
  defaultParams: DEFAULT_FAKE_BREAKOUT_PARAMS,
  parameterSchema: [
    // Group: key_levels (Level source selection + causal key level controls)
    {
      key: 'levelSourceMode',
      label: 'منبع تشخیص سطح مرجع',
      group: 'key_levels',
      type: 'select',
      options: [
        { value: 'prev_day_hl', label: 'سقف و کف روز قبل (Tehran UTC+3:30)' },
        { value: 'key_price_levels', label: 'سطوح مهم قیمتی (خوشه‌های برخورد تاریخی)' },
      ],
      description:
        'انتخاب بین سقف/کف روز قبل یا سطوح واکنش تاریخی علی برای تشخیص شکست جعلی اصلی',
    },
    {
      key: 'keyLevelLookbackBars',
      label: 'بازه بررسی سطوح تاریخی (کندل)',
      group: 'key_levels',
      type: 'number',
      min: 10,
      max: 1000,
      step: 10,
      visibleWhen: (p) => p.levelSourceMode === 'key_price_levels',
      description: 'تعداد کندل‌های بسته قبلی برای استخراج خوشه‌های برخورد (کاملاً بدون Lookahead)',
    },
    {
      key: 'keyLevelMinTouches',
      label: 'حداقل تعداد برخورد سطح',
      group: 'key_levels',
      type: 'number',
      min: 2,
      max: 30,
      step: 1,
      visibleWhen: (p) => p.levelSourceMode === 'key_price_levels',
      description: 'حداقل تعداد کندل‌هایی که در ناحیه سطح واکنش نشان داده‌اند',
    },
    {
      key: 'keyLevelClusterTolerancePct',
      label: 'تلورانس ادغام خوشه قیمتی (%)',
      group: 'key_levels',
      type: 'number',
      min: 0.05,
      max: 5,
      step: 0.05,
      suffix: '%',
      visibleWhen: (p) => p.levelSourceMode === 'key_price_levels',
      description: 'حداکثر فاصله درصدی نقاط برخورد برای ادغام شدن در یک سطح افقی واحد',
    },
    {
      key: 'keyLevelMaxCount',
      label: 'حداکثر سطوح فعال هم‌زمان',
      group: 'key_levels',
      type: 'number',
      min: 1,
      max: 20,
      step: 1,
      visibleWhen: (p) => p.levelSourceMode === 'key_price_levels',
      description: 'تعداد سطوح برتر انتخاب‌شده بر اساس امتیاز اهمیت و تعداد برخورد',
    },

    // Group: indicators
    {
      key: 'atrPeriod',
      label: 'دوره ATR (Wilder)',
      group: 'indicators',
      type: 'number',
      min: 2,
      max: 200,
      step: 1,
      description: 'دوره محاسبه ATR برای سنجش عمق شکست و سطوح TP/SL',
    },
    {
      key: 'rsiPeriod',
      label: 'دوره RSI (Wilder)',
      group: 'indicators',
      type: 'number',
      min: 2,
      max: 200,
      step: 1,
      description: 'دوره اندیکاتور RSI هم‌تراز با کندل سیگنال (بدون شیفت)',
    },
    {
      key: 'avgVolPeriod',
      label: 'دوره میانگین حجم (SMA)',
      group: 'indicators',
      type: 'number',
      min: 2,
      max: 500,
      step: 1,
      description: 'دوره میانگین ساده حجم معاملات برای فیلتر حجم لحظه بازیابی',
    },
    {
      key: 'lookback',
      label: 'بازه Lookback (کندل)',
      group: 'indicators',
      type: 'number',
      min: 1,
      max: 500,
      step: 1,
      description: 'بازه پیش‌فرض انقضای شکست و جست‌وجوی کراس در حالت Legacy',
    },

    // Group: breakout
    {
      key: 'breakDetectionMethod',
      label: 'روش تشخیص شکست (Wick / Close)',
      group: 'breakout',
      type: 'select',
      options: [
        { value: 'Wick', label: 'شدو کندل (Wick — Low / High)' },
        { value: 'Close', label: 'قیمت بسته شدن کندل (Close)' },
      ],
      description: 'استفاده از شدو (Low/High) یا قیمت بسته‌شدن (Close) برای عبور از سطح مرجع',
    },
    {
      key: 'breakAtrMultiplierLong',
      label: 'ضریب ATR شکست حمایت (Long)',
      group: 'breakout',
      type: 'number',
      min: 0,
      max: 10,
      step: 0.05,
      suffix: '×ATR',
      description: 'حداقل فاصله عبور زیر سطح حمایت بر حسب ضریب ATR',
    },
    {
      key: 'breakAtrMultiplierShort',
      label: 'ضریب ATR شکست مقاومت (Short)',
      group: 'breakout',
      type: 'number',
      min: 0,
      max: 10,
      step: 0.05,
      suffix: '×ATR',
      description: 'حداقل فاصله عبور بالای سطح مقاومت بر حسب ضریب ATR',
    },
    {
      key: 'enableBreakLifecycleManagement',
      label: 'مدیریت چرخه حیات شکست (Lifecycle)',
      group: 'breakout',
      type: 'boolean',
      description: 'فعال‌سازی چرخه انتظار بازیابی، جایگزینی با شکست معکوس و مصرف تک‌تلاش پس از اولین بازیابی',
    },
    {
      key: 'breakSequenceLifetime',
      label: 'طول عمر شکست (۰ = Lookback)',
      group: 'breakout',
      type: 'number',
      min: 0,
      max: 500,
      step: 1,
      visibleWhen: (p) => Boolean(p.enableBreakLifecycleManagement),
      description: 'حداکثر تعداد کندل انتظار برای بازیابی پس از شکست (۰ یعنی استفاده از Lookback)',
    },
    {
      key: 'enableMeaningfulBreakFilter',
      label: 'فیلتر شکست معنادار در حالت Legacy',
      group: 'breakout',
      type: 'boolean',
      visibleWhen: (p) => !p.enableBreakLifecycleManagement,
      description: 'در حالت غیرفعال بودن چرخه شکست، بررسی معنادار بودن شکست با ATR پیش از کراس',
    },

    // Group: filters
    {
      key: 'rsiLongThreshold',
      label: 'حد بالای RSI برای لانگ (<)',
      group: 'filters',
      type: 'number',
      min: 1,
      max: 100,
      step: 1,
      description: 'RSI کندل بازیابی باید اکیداً کمتر از این عدد باشد',
    },
    {
      key: 'rsiShortThreshold',
      label: 'حد پایین RSI برای شورت (>)',
      group: 'filters',
      type: 'number',
      min: 1,
      max: 100,
      step: 1,
      description: 'RSI کندل بازیابی باید اکیداً بزرگ‌تر از این عدد باشد',
    },
    {
      key: 'volMultLong',
      label: 'ضریب حجم لانگ (× میانگین)',
      group: 'filters',
      type: 'number',
      min: 0,
      max: 20,
      step: 0.05,
      suffix: '×',
      description: 'حجم کندل بازیابی لانگ باید بزرگ‌تر از میانگین حجم × این ضریب باشد',
    },
    {
      key: 'volMultShort',
      label: 'ضریب حجم شورت (× میانگین)',
      group: 'filters',
      type: 'number',
      min: 0,
      max: 20,
      step: 0.05,
      suffix: '×',
      description: 'حجم کندل بازیابی شورت باید بزرگ‌تر از میانگین حجم × این ضریب باشد',
    },
    {
      key: 'htfConfirmationSource',
      label: 'منبع تاییدیه HTF',
      group: 'filters',
      type: 'select',
      options: [
        { value: 'signalCandleClose', label: 'Close کندل سیگنال (signalCandleClose)' },
        { value: 'previousDayClose', label: 'Close مرجع قبلی (previousDayClose)' },
      ],
      description: 'مبنای قیمتی جهت تایید قرارگیری بالاتر از حمایت یا پایین‌تر از مقاومت',
    },

    // Group: risk (P1 TP/SL — ATR multipliers and Fixed % are both optional/nullable, Fixed % wins if both filled)
    {
      key: 'tpLongMult',
      label: 'ضریب ATR حد سود لانگ (P1)',
      group: 'risk',
      type: 'nullable_number',
      min: 0.1,
      max: 200,
      step: 0.5,
      suffix: '×ATR',
      nullablePlaceholder: 'خالی',
      description: 'در صورت پر بودن حد سود ثابت (%)، مقدار درصد ثابت اولویت دارد. برای استفاده انحصاری از درصد ثابت می‌توانید این فیلد را خالی بگذارید.',
    },
    {
      key: 'slLongMult',
      label: 'ضریب ATR حد ضرر لانگ (P1)',
      group: 'risk',
      type: 'nullable_number',
      min: 0.1,
      max: 200,
      step: 0.5,
      suffix: '×ATR',
      nullablePlaceholder: 'خالی',
    },
    {
      key: 'tpShortMult',
      label: 'ضریب ATR حد سود شورت (P1)',
      group: 'risk',
      type: 'nullable_number',
      min: 0.1,
      max: 200,
      step: 0.5,
      suffix: '×ATR',
      nullablePlaceholder: 'خالی',
    },
    {
      key: 'slShortMult',
      label: 'ضریب ATR حد ضرر شورت (P1)',
      group: 'risk',
      type: 'nullable_number',
      min: 0.1,
      max: 200,
      step: 0.5,
      suffix: '×ATR',
      nullablePlaceholder: 'خالی',
    },
    {
      key: 'longFixedTp',
      label: 'حد سود ثابت لانگ P1 (%)',
      group: 'risk',
      type: 'nullable_number',
      min: 0.05,
      max: 500,
      step: 0.1,
      suffix: '%',
      nullablePlaceholder: 'ATR',
    },
    {
      key: 'longFixedSl',
      label: 'حد ضرر ثابت لانگ P1 (%)',
      group: 'risk',
      type: 'nullable_number',
      min: 0.05,
      max: 99.9,
      step: 0.1,
      suffix: '%',
      nullablePlaceholder: 'ATR',
    },
    {
      key: 'shortFixedTp',
      label: 'حد سود ثابت شورت P1 (%)',
      group: 'risk',
      type: 'nullable_number',
      min: 0.05,
      max: 500,
      step: 0.1,
      suffix: '%',
      nullablePlaceholder: 'ATR',
    },
    {
      key: 'shortFixedSl',
      label: 'حد ضرر ثابت شورت P1 (%)',
      group: 'risk',
      type: 'nullable_number',
      min: 0.05,
      max: 500,
      step: 0.1,
      suffix: '%',
      nullablePlaceholder: 'ATR',
    },

    // Group: stage_p2 (Multi-stage P2 after P1 Stop Loss)
    {
      key: 'enableP2',
      label: 'فعال‌سازی پوزیشن دوم (P2) پس از حد ضرر P1',
      group: 'stage_p2',
      type: 'boolean',
      description: 'تنها در صورتی که پوزیشن اول (P1) با حد ضرر بسته شود، پوزیشن دوم در همین چرخه باز می‌شود.',
    },
    {
      key: 'p2DirectionMode',
      label: 'جهت پوزیشن دوم (P2)',
      group: 'stage_p2',
      type: 'select',
      visibleWhen: (p) => Boolean(p.enableP2),
      options: [
        { value: 'same', label: 'هم‌جهت با پوزیشن اول (P1)' },
        { value: 'opposite', label: 'معکوس پوزیشن اول (P1)' },
      ],
    },
    {
      key: 'p2EntryTiming',
      label: 'زمان ورود پوزیشن دوم (P2)',
      group: 'stage_p2',
      type: 'select',
      visibleWhen: (p) => Boolean(p.enableP2),
      options: [
        { value: 'immediate_on_sl', label: 'بلافاصله پس از فعال شدن حد ضرر P1' },
        { value: 'next_candle_open', label: 'پس از بسته شدن کندل (Open کندل بعدی)' },
      ],
    },
    {
      key: 'p2TpLongMult',
      label: 'ضریب ATR حد سود لانگ (P2)',
      group: 'stage_p2',
      type: 'nullable_number',
      min: 0.1,
      max: 200,
      step: 0.5,
      suffix: '×ATR',
      nullablePlaceholder: 'خالی',
      visibleWhen: (p) => Boolean(p.enableP2),
    },
    {
      key: 'p2SlLongMult',
      label: 'ضریب ATR حد ضرر لانگ (P2)',
      group: 'stage_p2',
      type: 'nullable_number',
      min: 0.1,
      max: 200,
      step: 0.5,
      suffix: '×ATR',
      nullablePlaceholder: 'خالی',
      visibleWhen: (p) => Boolean(p.enableP2),
    },
    {
      key: 'p2TpShortMult',
      label: 'ضریب ATR حد سود شورت (P2)',
      group: 'stage_p2',
      type: 'nullable_number',
      min: 0.1,
      max: 200,
      step: 0.5,
      suffix: '×ATR',
      nullablePlaceholder: 'خالی',
      visibleWhen: (p) => Boolean(p.enableP2),
    },
    {
      key: 'p2SlShortMult',
      label: 'ضریب ATR حد ضرر شورت (P2)',
      group: 'stage_p2',
      type: 'nullable_number',
      min: 0.1,
      max: 200,
      step: 0.5,
      suffix: '×ATR',
      nullablePlaceholder: 'خالی',
      visibleWhen: (p) => Boolean(p.enableP2),
    },
    {
      key: 'p2LongFixedTp',
      label: 'حد سود ثابت لانگ P2 (%)',
      group: 'stage_p2',
      type: 'nullable_number',
      min: 0.05,
      max: 500,
      step: 0.1,
      suffix: '%',
      nullablePlaceholder: 'ATR',
      visibleWhen: (p) => Boolean(p.enableP2),
    },
    {
      key: 'p2LongFixedSl',
      label: 'حد ضرر ثابت لانگ P2 (%)',
      group: 'stage_p2',
      type: 'nullable_number',
      min: 0.05,
      max: 99.9,
      step: 0.1,
      suffix: '%',
      nullablePlaceholder: 'ATR',
      visibleWhen: (p) => Boolean(p.enableP2),
    },
    {
      key: 'p2ShortFixedTp',
      label: 'حد سود ثابت شورت P2 (%)',
      group: 'stage_p2',
      type: 'nullable_number',
      min: 0.05,
      max: 500,
      step: 0.1,
      suffix: '%',
      nullablePlaceholder: 'ATR',
      visibleWhen: (p) => Boolean(p.enableP2),
    },
    {
      key: 'p2ShortFixedSl',
      label: 'حد ضرر ثابت شورت P2 (%)',
      group: 'stage_p2',
      type: 'nullable_number',
      min: 0.05,
      max: 500,
      step: 0.1,
      suffix: '%',
      nullablePlaceholder: 'ATR',
      visibleWhen: (p) => Boolean(p.enableP2),
    },

    // Group: stage_p3 (Multi-stage P3 after P2 Stop Loss)
    {
      key: 'enableP3',
      label: 'فعال‌سازی پوزیشن سوم (P3) پس از حد ضرر P2',
      group: 'stage_p3',
      type: 'boolean',
      disabledWhen: (p) => !p.enableP2,
      description: 'فقط زمانی فعال می‌شود که P2 فعال باشد و P2 با حد ضرر بسته شود.',
    },
    {
      key: 'p3DirectionMode',
      label: 'جهت پوزیشن سوم (P3)',
      group: 'stage_p3',
      type: 'select',
      visibleWhen: (p) => Boolean(p.enableP2) && Boolean(p.enableP3),
      options: [
        { value: 'same', label: 'هم‌جهت با پوزیشن دوم (P2)' },
        { value: 'opposite', label: 'معکوس پوزیشن دوم (P2)' },
      ],
    },
    {
      key: 'p3EntryTiming',
      label: 'زمان ورود پوزیشن سوم (P3)',
      group: 'stage_p3',
      type: 'select',
      visibleWhen: (p) => Boolean(p.enableP2) && Boolean(p.enableP3),
      options: [
        { value: 'immediate_on_sl', label: 'بلافاصله پس از فعال شدن حد ضرر P2' },
        { value: 'next_candle_open', label: 'پس از بسته شدن کندل (Open کندل بعدی)' },
      ],
    },
    {
      key: 'p3TpLongMult',
      label: 'ضریب ATR حد سود لانگ (P3)',
      group: 'stage_p3',
      type: 'nullable_number',
      min: 0.1,
      max: 200,
      step: 0.5,
      suffix: '×ATR',
      nullablePlaceholder: 'خالی',
      visibleWhen: (p) => Boolean(p.enableP2) && Boolean(p.enableP3),
    },
    {
      key: 'p3SlLongMult',
      label: 'ضریب ATR حد ضرر لانگ (P3)',
      group: 'stage_p3',
      type: 'nullable_number',
      min: 0.1,
      max: 200,
      step: 0.5,
      suffix: '×ATR',
      nullablePlaceholder: 'خالی',
      visibleWhen: (p) => Boolean(p.enableP2) && Boolean(p.enableP3),
    },
    {
      key: 'p3TpShortMult',
      label: 'ضریب ATR حد سود شورت (P3)',
      group: 'stage_p3',
      type: 'nullable_number',
      min: 0.1,
      max: 200,
      step: 0.5,
      suffix: '×ATR',
      nullablePlaceholder: 'خالی',
      visibleWhen: (p) => Boolean(p.enableP2) && Boolean(p.enableP3),
    },
    {
      key: 'p3SlShortMult',
      label: 'ضریب ATR حد ضرر شورت (P3)',
      group: 'stage_p3',
      type: 'nullable_number',
      min: 0.1,
      max: 200,
      step: 0.5,
      suffix: '×ATR',
      nullablePlaceholder: 'خالی',
      visibleWhen: (p) => Boolean(p.enableP2) && Boolean(p.enableP3),
    },
    {
      key: 'p3LongFixedTp',
      label: 'حد سود ثابت لانگ P3 (%)',
      group: 'stage_p3',
      type: 'nullable_number',
      min: 0.05,
      max: 500,
      step: 0.1,
      suffix: '%',
      nullablePlaceholder: 'ATR',
      visibleWhen: (p) => Boolean(p.enableP2) && Boolean(p.enableP3),
    },
    {
      key: 'p3LongFixedSl',
      label: 'حد ضرر ثابت لانگ P3 (%)',
      group: 'stage_p3',
      type: 'nullable_number',
      min: 0.05,
      max: 99.9,
      step: 0.1,
      suffix: '%',
      nullablePlaceholder: 'ATR',
      visibleWhen: (p) => Boolean(p.enableP2) && Boolean(p.enableP3),
    },
    {
      key: 'p3ShortFixedTp',
      label: 'حد سود ثابت شورت P3 (%)',
      group: 'stage_p3',
      type: 'nullable_number',
      min: 0.05,
      max: 500,
      step: 0.1,
      suffix: '%',
      nullablePlaceholder: 'ATR',
      visibleWhen: (p) => Boolean(p.enableP2) && Boolean(p.enableP3),
    },
    {
      key: 'p3ShortFixedSl',
      label: 'حد ضرر ثابت شورت P3 (%)',
      group: 'stage_p3',
      type: 'nullable_number',
      min: 0.05,
      max: 500,
      step: 0.1,
      suffix: '%',
      nullablePlaceholder: 'ATR',
      visibleWhen: (p) => Boolean(p.enableP2) && Boolean(p.enableP3),
    },

    // Group: sizing
    {
      key: 'positionSizePct',
      label: 'حجم هر معامله از Equity (%)',
      group: 'sizing',
      type: 'number',
      min: 1,
      max: 100,
      step: 1,
      suffix: '%',
    },

    // Group: aux_breakout (Auxiliary Fake Breakout Exit Management)
    {
      key: 'enableAuxExit',
      label: 'فعال‌سازی فیک بریک‌اوت کمکی (مدیریت خروج)',
      group: 'aux_breakout',
      type: 'boolean',
      description: 'فقط برای بستن معاملات باز استراتژی اصلی به کار می‌رود و هرگز پوزیشن جدید باز نمی‌کند',
    },
    {
      key: 'auxTimeframe',
      label: 'تایم‌فریم فیک بریک‌اوت کمکی',
      group: 'aux_breakout',
      type: 'select',
      visibleWhen: (p) => Boolean(p.enableAuxExit),
      options: TIMEFRAME_SPECS.map((s) => ({ value: s.id, label: s.label })),
      description: 'مستقل از تایم‌فریم اصلی (باید با تایم‌فریم پایه دیتاست سازگار باشد)',
    },
    {
      key: 'auxExitPolicy',
      label: 'قانون خروج کمکی',
      group: 'aux_breakout',
      type: 'select',
      visibleWhen: (p) => Boolean(p.enableAuxExit),
      options: [
        { value: 'opposite_only', label: 'فقط سیگنال کمکی خلاف جهت (Opposite Only)' },
        { value: 'any_signal', label: 'هر سیگنال کمکی (Any Signal)' },
        {
          value: 'opposite_or_in_profit_any',
          label: 'خلاف جهت همیشه، یا هم‌جهت فقط در سود خالص',
        },
      ],
      description: 'شرط بستن پوزیشن باز اصلی هنگام صدور سیگنال از موتور کمکی',
    },
    {
      key: 'auxLevelSourceMode',
      label: 'منبع سطح کمکی',
      group: 'aux_breakout',
      type: 'select',
      visibleWhen: (p) => Boolean(p.enableAuxExit),
      options: [
        { value: 'prev_day_hl', label: 'سقف و کف روز قبل (UTC+3:30)' },
        { value: 'key_price_levels', label: 'سطوح مهم قیمتی (تاریخی علی)' },
      ],
    },
    {
      key: 'auxKeyLevelLookbackBars',
      label: 'بازه بررسی سطوح کمکی (کندل)',
      group: 'aux_breakout',
      type: 'number',
      min: 10,
      max: 1000,
      step: 10,
      visibleWhen: (p) => Boolean(p.enableAuxExit) && p.auxLevelSourceMode === 'key_price_levels',
    },
    {
      key: 'auxKeyLevelMinTouches',
      label: 'حداقل برخورد سطح کمکی',
      group: 'aux_breakout',
      type: 'number',
      min: 2,
      max: 30,
      step: 1,
      visibleWhen: (p) => Boolean(p.enableAuxExit) && p.auxLevelSourceMode === 'key_price_levels',
    },
    {
      key: 'auxKeyLevelClusterTolerancePct',
      label: 'تلورانس خوشه کمکی (%)',
      group: 'aux_breakout',
      type: 'number',
      min: 0.05,
      max: 5,
      step: 0.05,
      suffix: '%',
      visibleWhen: (p) => Boolean(p.enableAuxExit) && p.auxLevelSourceMode === 'key_price_levels',
    },
    {
      key: 'auxKeyLevelMaxCount',
      label: 'حداکثر سطوح فعال کمکی',
      group: 'aux_breakout',
      type: 'number',
      min: 1,
      max: 20,
      step: 1,
      visibleWhen: (p) => Boolean(p.enableAuxExit) && p.auxLevelSourceMode === 'key_price_levels',
    },
    {
      key: 'auxBreakDetectionMethod',
      label: 'تشخیص شکست کمکی',
      group: 'aux_breakout',
      type: 'select',
      visibleWhen: (p) => Boolean(p.enableAuxExit),
      options: [
        { value: 'Wick', label: 'شدو کندل (Wick)' },
        { value: 'Close', label: 'بسته‌شدن کندل (Close)' },
      ],
    },
    {
      key: 'auxAtrPeriod',
      label: 'دوره ATR کمکی',
      group: 'aux_breakout',
      type: 'number',
      min: 2,
      max: 200,
      step: 1,
      visibleWhen: (p) => Boolean(p.enableAuxExit),
    },
    {
      key: 'auxRsiPeriod',
      label: 'دوره RSI کمکی',
      group: 'aux_breakout',
      type: 'number',
      min: 2,
      max: 200,
      step: 1,
      visibleWhen: (p) => Boolean(p.enableAuxExit),
    },
    {
      key: 'auxAvgVolPeriod',
      label: 'دوره میانگین حجم کمکی',
      group: 'aux_breakout',
      type: 'number',
      min: 2,
      max: 500,
      step: 1,
      visibleWhen: (p) => Boolean(p.enableAuxExit),
    },
    {
      key: 'auxLookback',
      label: 'بازه Lookback کمکی',
      group: 'aux_breakout',
      type: 'number',
      min: 1,
      max: 500,
      step: 1,
      visibleWhen: (p) => Boolean(p.enableAuxExit),
    },
    {
      key: 'auxBreakAtrMultiplierLong',
      label: 'ضریب ATR شکست لانگ کمکی',
      group: 'aux_breakout',
      type: 'number',
      min: 0,
      max: 10,
      step: 0.05,
      suffix: '×ATR',
      visibleWhen: (p) => Boolean(p.enableAuxExit),
    },
    {
      key: 'auxBreakAtrMultiplierShort',
      label: 'ضریب ATR شکست شورت کمکی',
      group: 'aux_breakout',
      type: 'number',
      min: 0,
      max: 10,
      step: 0.05,
      suffix: '×ATR',
      visibleWhen: (p) => Boolean(p.enableAuxExit),
    },
    {
      key: 'auxEnableBreakLifecycleManagement',
      label: 'چرخه حیات شکست کمکی (Lifecycle)',
      group: 'aux_breakout',
      type: 'boolean',
      visibleWhen: (p) => Boolean(p.enableAuxExit),
    },
    {
      key: 'auxBreakSequenceLifetime',
      label: 'طول عمر شکست کمکی (۰ = Lookback)',
      group: 'aux_breakout',
      type: 'number',
      min: 0,
      max: 500,
      step: 1,
      visibleWhen: (p) =>
        Boolean(p.enableAuxExit) && Boolean(p.auxEnableBreakLifecycleManagement),
    },
    {
      key: 'auxEnableMeaningfulBreakFilter',
      label: 'فیلتر معناداری شکست در Legacy کمکی',
      group: 'aux_breakout',
      type: 'boolean',
      visibleWhen: (p) =>
        Boolean(p.enableAuxExit) && !p.auxEnableBreakLifecycleManagement,
    },
    {
      key: 'auxRsiLongThreshold',
      label: 'حد بالای RSI لانگ کمکی (<)',
      group: 'aux_breakout',
      type: 'number',
      min: 1,
      max: 100,
      step: 1,
      visibleWhen: (p) => Boolean(p.enableAuxExit),
    },
    {
      key: 'auxRsiShortThreshold',
      label: 'حد پایین RSI شورت کمکی (>)',
      group: 'aux_breakout',
      type: 'number',
      min: 1,
      max: 100,
      step: 1,
      visibleWhen: (p) => Boolean(p.enableAuxExit),
    },
    {
      key: 'auxVolMultLong',
      label: 'ضریب حجم لانگ کمکی',
      group: 'aux_breakout',
      type: 'number',
      min: 0,
      max: 20,
      step: 0.05,
      suffix: '×',
      visibleWhen: (p) => Boolean(p.enableAuxExit),
    },
    {
      key: 'auxVolMultShort',
      label: 'ضریب حجم شورت کمکی',
      group: 'aux_breakout',
      type: 'number',
      min: 0,
      max: 20,
      step: 0.05,
      suffix: '×',
      visibleWhen: (p) => Boolean(p.enableAuxExit),
    },
    {
      key: 'auxHtfConfirmationSource',
      label: 'تاییدیه HTF کمکی',
      group: 'aux_breakout',
      type: 'select',
      visibleWhen: (p) => Boolean(p.enableAuxExit),
      options: [
        { value: 'signalCandleClose', label: 'Close کندل سیگنال (signalCandleClose)' },
        { value: 'previousDayClose', label: 'Close مرجع قبلی (previousDayClose)' },
      ],
    },
  ],
  validateParams(rawParams) {
    const params = mergeFakeBreakoutParams(rawParams);
    const errors: string[] = [];
    if (params.atrPeriod < 2) errors.push('دوره ATR باید حداقل ۲ باشد.');
    if (params.rsiPeriod < 2) errors.push('دوره RSI باید حداقل ۲ باشد.');
    if (params.avgVolPeriod < 2) errors.push('دوره میانگین حجم باید حداقل ۲ باشد.');
    if (params.lookback < 1) errors.push('بازه Lookback باید حداقل ۱ کندل باشد.');
    if (params.breakSequenceLifetime < 0) errors.push('طول عمر شکست نمی‌تواند منفی باشد.');
    if (params.breakAtrMultiplierLong < 0 || params.breakAtrMultiplierShort < 0) {
      errors.push('ضریب ATR شکست نمی‌تواند منفی باشد.');
    }
    if (params.volMultLong < 0 || params.volMultShort < 0) {
      errors.push('ضریب حجم نمی‌تواند منفی باشد.');
    }
    if (params.rsiLongThreshold <= 0 || params.rsiLongThreshold > 100) {
      errors.push('حد RSI لانگ باید بین ۱ تا ۱۰۰ باشد.');
    }
    if (params.rsiShortThreshold < 0 || params.rsiShortThreshold >= 100) {
      errors.push('حد RSI شورت باید بین ۰ تا ۹۹ باشد.');
    }

    const validateStageTargets = (stage: 1 | 2 | 3) => {
      const f = getStageTargetFields(params, stage);
      const stageTag = `P${stage}`;
      const pairs: Array<{
        title: string;
        atrRaw: unknown;
        fixedRaw: unknown;
        isLongSl?: boolean;
      }> = [
        { title: 'حد سود لانگ', atrRaw: f.tpLongMult, fixedRaw: f.longFixedTp },
        { title: 'حد ضرر لانگ', atrRaw: f.slLongMult, fixedRaw: f.longFixedSl, isLongSl: true },
        { title: 'حد سود شورت', atrRaw: f.tpShortMult, fixedRaw: f.shortFixedTp },
        { title: 'حد ضرر شورت', atrRaw: f.slShortMult, fixedRaw: f.shortFixedSl },
      ];

      for (const pair of pairs) {
        const atrNum = normalizeNullableRawNumber(pair.atrRaw);
        const fixedNum = normalizeNullableRawNumber(pair.fixedRaw);

        if (atrNum !== null && atrNum <= 0) {
          errors.push(`ضریب ATR ${pair.title} (${stageTag}) در صورت وارد شدن باید بزرگ‌تر از صفر باشد.`);
        }
        if (fixedNum !== null) {
          if (pair.isLongSl) {
            if (fixedNum <= 0 || fixedNum >= 100) {
              errors.push(`درصد ثابت ${pair.title} (${stageTag}) باید بین ۰ تا ۱۰۰ درصد باشد.`);
            }
          } else if (fixedNum <= 0) {
            errors.push(`درصد ثابت ${pair.title} (${stageTag}) در صورت وارد شدن باید بزرگ‌تر از صفر باشد.`);
          }
        }
        if (atrNum === null && fixedNum === null) {
          errors.push(
            `برای ${pair.title} (${stageTag}) باید حداقل یکی از ضریب ATR یا درصد ثابت را وارد کنید.`
          );
        }
      }
    };

    validateStageTargets(1);
    if (params.enableP3 && !params.enableP2) {
      errors.push('فعال‌سازی پوزیشن سوم (P3) نیازمند فعال بودن پوزیشن دوم (P2) است.');
    }
    if (params.enableP2) {
      validateStageTargets(2);
    }
    if (params.enableP2 && params.enableP3) {
      validateStageTargets(3);
    }

    if (params.positionSizePct <= 0 || params.positionSizePct > 100) {
      errors.push('درصد حجم معامله باید بین ۱ تا ۱۰۰ باشد.');
    }

    if (params.levelSourceMode === 'key_price_levels') {
      if (params.keyLevelLookbackBars < 10) {
        errors.push('بازه بررسی سطوح تاریخی باید حداقل ۱۰ کندل باشد.');
      }
      if (params.keyLevelMinTouches < 2) {
        errors.push('حداقل تعداد برخورد سطح مهم قیمتی باید حداقل ۲ باشد.');
      }
      if (params.keyLevelClusterTolerancePct <= 0 || params.keyLevelClusterTolerancePct > 10) {
        errors.push('تلورانس ادغام خوشه قیمتی باید بین ۰.۰۱ تا ۱۰ درصد باشد.');
      }
      if (params.keyLevelMaxCount < 1) {
        errors.push('حداکثر تعداد سطوح فعال باید حداقل ۱ باشد.');
      }
    }

    if (params.enableAuxExit) {
      if (params.auxAtrPeriod < 2) errors.push('دوره ATR کمکی باید حداقل ۲ باشد.');
      if (params.auxRsiPeriod < 2) errors.push('دوره RSI کمکی باید حداقل ۲ باشد.');
      if (params.auxAvgVolPeriod < 2) errors.push('دوره میانگین حجم کمکی باید حداقل ۲ باشد.');
      if (params.auxLookback < 1) errors.push('بازه Lookback کمکی باید حداقل ۱ کندل باشد.');
      if (params.auxBreakSequenceLifetime < 0) {
        errors.push('طول عمر شکست کمکی نمی‌تواند منفی باشد.');
      }
      if (params.auxBreakAtrMultiplierLong < 0 || params.auxBreakAtrMultiplierShort < 0) {
        errors.push('ضریب ATR شکست کمکی نمی‌تواند منفی باشد.');
      }
      if (params.auxVolMultLong < 0 || params.auxVolMultShort < 0) {
        errors.push('ضریب حجم کمکی نمی‌تواند منفی باشد.');
      }
      if (params.auxRsiLongThreshold <= 0 || params.auxRsiLongThreshold > 100) {
        errors.push('حد RSI لانگ کمکی باید بین ۱ تا ۱۰۰ باشد.');
      }
      if (params.auxRsiShortThreshold < 0 || params.auxRsiShortThreshold >= 100) {
        errors.push('حد RSI شورت کمکی باید بین ۰ تا ۹۹ باشد.');
      }
      if (params.auxLevelSourceMode === 'key_price_levels') {
        if (params.auxKeyLevelLookbackBars < 10) {
          errors.push('بازه بررسی سطوح کمکی باید حداقل ۱۰ کندل باشد.');
        }
        if (params.auxKeyLevelMinTouches < 2) {
          errors.push('حداقل تعداد برخورد سطح کمکی باید حداقل ۲ باشد.');
        }
        if (
          params.auxKeyLevelClusterTolerancePct <= 0 ||
          params.auxKeyLevelClusterTolerancePct > 10
        ) {
          errors.push('تلورانس خوشه کمکی باید بین ۰.۰۱ تا ۱۰ درصد باشد.');
        }
        if (params.auxKeyLevelMaxCount < 1) {
          errors.push('حداکثر سطوح فعال کمکی باید حداقل ۱ باشد.');
        }
      }
    }

    return { valid: errors.length === 0, errors };
  },
  runBacktest(input) {
    return runFakeBreakoutBacktest(input);
  },
};
