import type {
  Candle,
  MarketType,
  SignalDirection,
  StrategyBreakEventOverlay,
  StrategyDailyLevelSegment,
  StrategyDecisionMarker,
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
} from '../../types/strategy';
import { computeStrategyAnalytics } from './analytics';

export const TEHRAN_OFFSET_MS = 3.5 * 3600 * 1000;
const MS_PER_DAY = 86_400_000;

export const DEFAULT_FAKE_BREAKOUT_PARAMS: FakeBreakoutParams = {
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
};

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

export function computeSignalTargets(input: {
  direction: SignalDirection;
  signalPrice: number;
  atr: number;
  params: FakeBreakoutParams;
}): {
  tpPrice: number;
  slPrice: number;
  tpSource: 'fixed_pct' | 'atr_mult';
  slSource: 'fixed_pct' | 'atr_mult';
} {
  const { direction, signalPrice, atr, params } = input;
  const longFixedTp = normalizeNullablePositive(params.longFixedTp);
  const longFixedSl = normalizeNullablePositive(params.longFixedSl);
  const shortFixedTp = normalizeNullablePositive(params.shortFixedTp);
  const shortFixedSl = normalizeNullablePositive(params.shortFixedSl);

  if (direction === 'long') {
    const tpSource: 'fixed_pct' | 'atr_mult' = longFixedTp !== null ? 'fixed_pct' : 'atr_mult';
    const slSource: 'fixed_pct' | 'atr_mult' = longFixedSl !== null ? 'fixed_pct' : 'atr_mult';
    const rawTp =
      longFixedTp !== null
        ? signalPrice * (1 + longFixedTp / 100)
        : signalPrice + atr * params.tpLongMult;
    const rawSl =
      longFixedSl !== null
        ? signalPrice * (1 - longFixedSl / 100)
        : signalPrice - atr * params.slLongMult;
    return {
      tpPrice: Math.max(1e-8, rawTp),
      slPrice: Math.max(1e-8, rawSl),
      tpSource,
      slSource,
    };
  }

  const tpSource: 'fixed_pct' | 'atr_mult' = shortFixedTp !== null ? 'fixed_pct' : 'atr_mult';
  const slSource: 'fixed_pct' | 'atr_mult' = shortFixedSl !== null ? 'fixed_pct' : 'atr_mult';
  const rawTp =
    shortFixedTp !== null
      ? signalPrice * (1 - shortFixedTp / 100)
      : signalPrice - atr * params.tpShortMult;
  const rawSl =
    shortFixedSl !== null
      ? signalPrice * (1 + shortFixedSl / 100)
      : signalPrice + atr * params.slShortMult;

  return {
    tpPrice: Math.max(1e-8, rawTp),
    slPrice: Math.max(1e-8, rawSl),
    tpSource,
    slSource,
  };
}

interface PendingFakeBreakoutOrder {
  cycleId: string;
  breakRecordId: string;
  direction: SignalDirection;
  signalBarIdx: number;
  signalTimeMs: number;
  signalPrice: number;
  targetOpenBarIdx: number;
  tpPrice: number;
  slPrice: number;
  sizePct: number;
  qty: number;
  equityAtDecision: number;
}

export function runFakeBreakoutBacktest(input: {
  datasetId: string;
  symbol: string;
  exchange: string;
  marketType: MarketType;
  timeframe: TimeframeId;
  candles: Candle[];
  params: FakeBreakoutParams;
  account: BacktestAccountConfig;
}): StrategyBacktestResult {
  const tStartPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { datasetId, symbol, exchange, marketType, timeframe, candles, params, account } = input;
  const warnings: string[] = [];

  if (candles.length === 0) {
    return {
      strategyId: 'fake_breakout_v1',
      strategyName: 'شکست جعلی سطوح روز قبل (Fake Breakout)',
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
      breakEvents: [],
      breakLifecycles: [],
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
          openCount: 0,
          detectionMethod: params.breakDetectionMethod,
          htfSource: params.htfConfirmationSource,
          lifecycleEnabled: params.enableBreakLifecycleManagement,
        },
      },
      executionMs: 0,
      warnings: ['هیچ کندلی در بازه انتخاب‌شده وجود ندارد.'],
    };
  }

  const dailySeries = calculateTehranPreviousDailyLevels(candles);
  const atrSeries = calculateWilderATR(candles, params.atrPeriod);
  const rsiSeries = calculateAlignedWilderRSI(candles, params.rsiPeriod);
  const avgVolSeries = calculateVolumeSMA(candles, params.avgVolPeriod);

  if (dailySeries.segments.length === 0) {
    warnings.push(
      'بازه انتخاب‌شده شامل حداقل دو روز معاملاتی (بر مبنای 00:00 تهران UTC+3:30) نیست؛ بنابراین سطوح High/Low روز قبل تشکیل نشده است.'
    );
  }
  const minWarmup = Math.max(params.atrPeriod, params.rsiPeriod, params.avgVolPeriod);
  if (candles.length <= minWarmup) {
    warnings.push(
      `تعداد کندل‌ها (${candles.length}) کمتر یا مساوی دوره گرم‌شدن اندیکاتورها (${minWarmup}) است.`
    );
  }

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
  const equityCurve: EquityPoint[] = [];

  const breakLifecycles: BreakLifecycleRecord[] = [];
  const breakById = new Map<string, BreakLifecycleRecord>();

  let breakCounter = 0;
  let cycleCounter = 0;
  let tradeCounter = 0;
  let formingBarsSkipped = 0;
  let unfilledNoNextBar = 0;

  // State for Branch A (Break Lifecycle Management)
  let activeBreak: BreakLifecycleRecord | null = null;

  // State for Branch B (Legacy Crossover + Lookback)
  let lastCrossUnderPLBar: number | null = null;
  let lastCrossOverPHBar: number | null = null;
  let lastMeaningfulLongBreak: { barIdx: number; record: BreakLifecycleRecord } | null = null;
  let lastMeaningfulShortBreak: { barIdx: number; record: BreakLifecycleRecord } | null = null;

  const effectiveLifetime =
    params.breakSequenceLifetime > 0 ? params.breakSequenceLifetime : params.lookback;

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
    reason: 'tp' | 'sl' | 'reversed_by_cycle',
    bothTargetsTouchedOnBar = false,
    reversingCycleId?: string
  ) => {
    const exitPrice =
      reason === 'reversed_by_cycle'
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
    trade.holdingBars = Math.max(0, exitBarIdx - trade.entryBarIdx + 1);
    trade.bothTargetsTouchedOnBar = bothTargetsTouchedOnBar || undefined;
    trade.reversingCycleId = reversingCycleId;

    const cycle = cycleById.get(trade.cycleId);
    if (cycle) {
      cycle.totalNetPnl += trade.netPnl;
      cycle.totalCommission += exitComm;
    }

    const idxInOpen = openTrades.indexOf(trade);
    if (idxInOpen >= 0) {
      openTrades.splice(idxInOpen, 1);
    }
  };

  const createBreakRecord = (args: {
    barIdx: number;
    bar: Candle;
    direction: SignalDirection;
    mode: 'lifecycle' | 'legacy';
    breakPrice: number;
    brokenLevel: number;
    atrVal: number;
  }): BreakLifecycleRecord => {
    breakCounter++;
    const absDist =
      args.direction === 'long'
        ? Math.max(0, args.brokenLevel - args.breakPrice)
        : Math.max(0, args.breakPrice - args.brokenLevel);
    const atrDist = args.atrVal > 0 ? absDist / args.atrVal : 0;
    const pctDist = args.brokenLevel > 0 ? (absDist / args.brokenLevel) * 100 : 0;

    return {
      id: `brk_${breakCounter}`,
      breakNumber: breakCounter,
      direction: args.direction,
      detectionMethod: params.breakDetectionMethod,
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
    };
  };

  const evaluateFiltersOnRecovery = (args: {
    bar: Candle;
    direction: SignalDirection;
    prevLow: number;
    prevHigh: number;
    prevClose: number | null;
    avgVol: number | null;
    rsiVal: number | null;
  }) => {
    const { bar, direction, prevLow, prevHigh, prevClose, avgVol, rsiVal } = args;
    const volMult = direction === 'long' ? params.volMultLong : params.volMultShort;
    const volumeRatio = avgVol !== null && avgVol > 0 ? bar.volume / avgVol : null;
    const volumePassed = avgVol !== null && bar.volume > avgVol * volMult;

    const rsiPassed =
      rsiVal !== null &&
      (direction === 'long'
        ? rsiVal < params.rsiLongThreshold
        : rsiVal > params.rsiShortThreshold);

    const htfLevel =
      params.htfConfirmationSource === 'previousDayClose' ? prevClose : bar.close;
    const htfPassed =
      htfLevel !== null &&
      (direction === 'long' ? htfLevel > prevLow : htfLevel < prevHigh);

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
            ? `RSI (${rsiVal.toFixed(1)}) >= آستانه خرید (${params.rsiLongThreshold})`
            : `RSI (${rsiVal.toFixed(1)}) <= آستانه فروش (${params.rsiShortThreshold})`
      );
    }
    if (!htfPassed) {
      rejectionReasons.push(
        htfLevel === null
          ? 'تاییدیه HTF: قیمت مرجع روز قبل در دسترس نیست'
          : direction === 'long'
            ? `HTF (${htfLevel.toFixed(4)}) <= کف روز قبل (${prevLow.toFixed(4)})`
            : `HTF (${htfLevel.toFixed(4)}) >= سقف روز قبل (${prevHigh.toFixed(4)})`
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

  const emitSignalFromRecord = (
    record: BreakLifecycleRecord,
    barIdx: number,
    bar: Candle,
    atrVal: number
  ) => {
    const signalPrice = bar.close;
    const targets = computeSignalTargets({
      direction: record.direction,
      signalPrice,
      atr: atrVal,
      params,
    });

    record.status = 'signal_generated';
    record.endBarIdx = barIdx;
    record.endTimeMs = bar.closeTime;
    record.signalPrice = signalPrice;
    record.tpPrice = targets.tpPrice;
    record.slPrice = targets.slPrice;
    record.tpSource = targets.tpSource;
    record.slSource = targets.slSource;

    cycleCounter++;
    const cycleId = `fb_cyc_${cycleCounter}`;
    const hasNextBar = barIdx + 1 < candles.length;
    if (!hasNextBar) {
      unfilledNoNextBar++;
    }

    const breakBar = candles[record.breakBarIdx];
    const spanL = Math.max(1, barIdx - record.breakBarIdx + 1);
    const minPrice = Math.min(breakBar.low, bar.low, record.brokenLevel);
    const maxPrice = Math.max(breakBar.high, bar.high, record.brokenLevel);
    const priceRangeR = Math.max(1e-8, maxPrice - minPrice);
    const movePercent =
      record.brokenLevel > 0 ? (Math.abs(signalPrice - record.brokenLevel) / record.brokenLevel) * 100 : 0;

    const trendOverlay: StrategyTrendOverlay = {
      id: `fb_trnd_${cycleCounter}`,
      cycleId,
      trendNumber: cycleCounter,
      direction: record.direction === 'long' ? 'bullish' : 'bearish',
      startTimeMs: breakBar.openTime,
      endTimeMs: bar.openTime,
      startPrice: record.breakPrice,
      endPrice: signalPrice,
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
      price: signalPrice,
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
      endBarIdx: barIdx,
      L: spanL,
      R: priceRangeR,
      D: movePercent,
      threshold25: priceRangeR * 0.25,
      endCandleClass: 'B',
      windowStartBarIdx: barIdx + 1,
      windowEndBarIdx: barIdx + 1,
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

    if (hasNextBar) {
      const { equity } = computeMarkEquity(signalPrice);
      const alloc = Math.max(0, equity) * (params.positionSizePct / 100);
      const qty = roundQtyToStep(alloc / Math.max(1e-12, signalPrice), account.qtyStep);

      pendingOrders.push({
        cycleId,
        breakRecordId: record.id,
        direction: record.direction,
        signalBarIdx: barIdx,
        signalTimeMs: bar.openTime,
        signalPrice,
        targetOpenBarIdx: barIdx + 1,
        tpPrice: targets.tpPrice,
        slPrice: targets.slPrice,
        sizePct: params.positionSizePct,
        qty,
        equityAtDecision: equity,
      });
    }
  };

  for (let i = 0; i < candles.length; i++) {
    const bar = candles[i];
    const isClosedBar = bar.status !== 'forming';
    if (!isClosedBar) {
      formingBarsSkipped++;
    }

    // ---------------------------------------------------------
    // STEP A: Execute pending orders scheduled for bar[i].open
    // ---------------------------------------------------------
    if (pendingOrders.length > 0) {
      const dueOrders = pendingOrders.filter((o) => o.targetOpenBarIdx === i);
      pendingOrders = pendingOrders.filter((o) => o.targetOpenBarIdx > i);

      for (const order of dueOrders) {
        const cycle = cycleById.get(order.cycleId);
        if (!cycle || cycle.status !== 'active') continue;
        if (order.qty <= 0) {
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
            const oppBrk = [...breakLifecycles].find((b) => b.tradeId === opp.id);
            if (oppBrk) {
              oppBrk.tradeExitReason = opp.exitReason;
              oppBrk.tradeNetPnl = opp.netPnl;
            }
          }
        }

        const fillPrice =
          order.direction === 'long'
            ? bar.open * (1 + slippageRate)
            : bar.open * (1 - slippageRate);
        const notionalValue = order.qty * fillPrice;
        const entryComm = notionalValue * commissionRate;
        cash -= entryComm;

        tradeCounter++;
        const newTrade: StrategyTrade = {
          id: `fb_tr_${tradeCounter}`,
          cycleId: cycle.id,
          cycleNumber: cycle.cycleNumber,
          positionNumber: 1,
          direction: order.direction,
          signalBarIdx: order.signalBarIdx,
          signalTimeMs: order.signalTimeMs,
          signalPrice: order.signalPrice,
          signalCandleClass: 'B',
          entryBarIdx: i,
          entryTimeMs: bar.openTime,
          entryPrice: fillPrice,
          qty: order.qty,
          notionalValue,
          equityAtDecision: order.equityAtDecision,
          sizePct: order.sizePct,
          tpPrice: order.tpPrice,
          slPrice: order.slPrice,
          exitReason: 'open',
          grossPnl: 0,
          commissionPaid: entryComm,
          netPnl: -entryComm,
          pnlPercentOnNotional: 0,
          pnlPercentOnEquity: 0,
          holdingBars: 1,
        };

        const brkRec = breakById.get(order.breakRecordId);
        if (brkRec) {
          brkRec.entryPrice = fillPrice;
          brkRec.tradeId = newTrade.id;
          brkRec.tradeExitReason = 'open';
          brkRec.tradeNetPnl = newTrade.netPnl;
        }

        cycle.positionsOpened = 1;
        cycle.totalNetPnl -= entryComm;
        cycle.totalCommission += entryComm;
        cycle.trades.push(newTrade);
        allTrades.push(newTrade);
        openTrades.push(newTrade);
      }
    }

    // ---------------------------------------------------------
    // STEP B: Check Intrabar TP / SL hits on all open trades
    // ---------------------------------------------------------
    const snapshotOpen = [...openTrades];
    for (const trade of snapshotOpen) {
      const tpTouched =
        trade.direction === 'long' ? bar.high >= trade.tpPrice : bar.low <= trade.tpPrice;
      const slTouched =
        trade.direction === 'long' ? bar.low <= trade.slPrice : bar.high >= trade.slPrice;

      if (!tpTouched && !slTouched) continue;

      const bothTouched = tpTouched && slTouched;
      const outcome: 'tp' | 'sl' = bothTouched
        ? resolveBothTargetsHit(bar, trade.direction, account.ambiguousBarPolicy)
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
        closeTrade(trade, i, bar.closeTime, tpFill, 'tp', bothTouched);
        cycle.status = 'completed';
        cycle.endReason = 'tp_hit';
        cycle.endTimeMs = bar.closeTime;
      } else {
        const slFill =
          trade.direction === 'long'
            ? trade.slPrice * (1 - slippageRate * 0.5)
            : trade.slPrice * (1 + slippageRate * 0.5);
        closeTrade(trade, i, bar.closeTime, slFill, 'sl', bothTouched);
        cycle.status = 'completed';
        cycle.endReason = 'sl_3_failed';
        cycle.endTimeMs = bar.closeTime;
      }

      const brkRec = [...breakLifecycles].find((b) => b.tradeId === trade.id);
      if (brkRec) {
        brkRec.tradeExitReason = trade.exitReason;
        brkRec.tradeNetPnl = trade.netPnl;
      }
    }

    // ---------------------------------------------------------
    // STEP C: Causal Signal / Break Lifecycle Detection on Closed Bar[i]
    // ---------------------------------------------------------
    const prevLow = dailySeries.prevDailyLow[i];
    const prevHigh = dailySeries.prevDailyHigh[i];
    const prevClose = dailySeries.prevDayClose[i];
    const atrVal = atrSeries[i];
    const rsiVal = rsiSeries[i];
    const avgVol = avgVolSeries[i];

    if (isClosedBar && prevLow !== null && prevHigh !== null && atrVal !== null && atrVal > 0) {
      const breakDistLong = atrVal * params.breakAtrMultiplierLong;
      const breakDistShort = atrVal * params.breakAtrMultiplierShort;

      const breakRefLong = params.breakDetectionMethod === 'Wick' ? bar.low : bar.close;
      const breakRefShort = params.breakDetectionMethod === 'Wick' ? bar.high : bar.close;

      const isMeaningfulBreakLong = breakRefLong <= prevLow - breakDistLong;
      const isMeaningfulBreakShort = breakRefShort >= prevHigh + breakDistShort;

      if (params.enableBreakLifecycleManagement) {
        // Step 1: Expiry check before evaluating new breaks at bar[i]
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

        // Step 2 & 3: Start new break or replace opposite active break
        if (!activeBreak) {
          if (isMeaningfulBreakLong) {
            activeBreak = createBreakRecord({
              barIdx: i,
              bar,
              direction: 'long',
              mode: 'lifecycle',
              breakPrice: breakRefLong,
              brokenLevel: prevLow,
              atrVal,
            });
          } else if (isMeaningfulBreakShort) {
            activeBreak = createBreakRecord({
              barIdx: i,
              bar,
              direction: 'short',
              mode: 'lifecycle',
              breakPrice: breakRefShort,
              brokenLevel: prevHigh,
              atrVal,
            });
          }
        } else if (activeBreak.direction === 'long' && isMeaningfulBreakShort) {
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
          });
        } else if (activeBreak.direction === 'short' && isMeaningfulBreakLong) {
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
          });
        }

        // Step 4: Recovery check (same-bar wick break + close recovery is valid!)
        if (activeBreak) {
          const isRecovered =
            activeBreak.direction === 'long' ? bar.close > prevLow : bar.close < prevHigh;

          if (isRecovered) {
            activeBreak.recoveryBarIdx = i;
            activeBreak.recoveryTimeMs = bar.openTime;
            activeBreak.recoveryPrice = bar.close;
            activeBreak.recoveryBars = i - activeBreak.breakBarIdx;

            const filterRes = evaluateFiltersOnRecovery({
              bar,
              direction: activeBreak.direction,
              prevLow,
              prevHigh,
              prevClose,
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
              emitSignalFromRecord(activeBreak, i, bar, atrVal);
            } else {
              activeBreak.status = 'rejected_filters';
              activeBreak.endBarIdx = i;
              activeBreak.endTimeMs = bar.closeTime;
            }

            // Consume cycle immediately regardless of pass or fail (single-attempt recovery rule)
            breakLifecycles.push(activeBreak);
            breakById.set(activeBreak.id, activeBreak);
            activeBreak = null;
          }
        }
      } else {
        // Branch B: Legacy Mode (enableBreakLifecycleManagement = false)
        const prevBar = i > 0 ? candles[i - 1] : null;
        const prevBarLow = i > 0 ? dailySeries.prevDailyLow[i - 1] : null;
        const prevBarHigh = i > 0 ? dailySeries.prevDailyHigh[i - 1] : null;

        const prevBarRefLow = prevBarLow ?? prevLow;
        const prevBarRefHigh = prevBarHigh ?? prevHigh;

        const isCrossUnderPL =
          prevBar !== null && bar.close < prevLow && prevBar.close >= prevBarRefLow;
        const isCrossOverPH =
          prevBar !== null && bar.close > prevHigh && prevBar.close <= prevBarRefHigh;

        const isCrossOverPL =
          prevBar !== null && bar.close > prevLow && prevBar.close <= prevBarRefLow;
        const isCrossUnderPH =
          prevBar !== null && bar.close < prevHigh && prevBar.close >= prevBarRefHigh;

        if (isCrossUnderPL) lastCrossUnderPLBar = i;
        if (isCrossOverPH) lastCrossOverPHBar = i;

        if (isMeaningfulBreakLong) {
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
            }),
          };
        }

        if (isMeaningfulBreakShort) {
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
            }),
          };
        }

        // Evaluate Legacy Long Signal
        if (isCrossOverPL) {
          const refBarIdx = params.enableMeaningfulBreakFilter
            ? lastMeaningfulLongBreak?.barIdx ?? null
            : lastCrossUnderPLBar;
          const withinLookback = refBarIdx !== null && i - refBarIdx <= params.lookback;

          if (withinLookback) {
            const filterRes = evaluateFiltersOnRecovery({
              bar,
              direction: 'long',
              prevLow,
              prevHigh,
              prevClose,
              avgVol,
              rsiVal,
            });

            const rec =
              params.enableMeaningfulBreakFilter && lastMeaningfulLongBreak
                ? lastMeaningfulLongBreak.record
                : createBreakRecord({
                    barIdx: refBarIdx!,
                    bar: candles[refBarIdx!],
                    direction: 'long',
                    mode: 'legacy',
                    breakPrice: candles[refBarIdx!].close,
                    brokenLevel: dailySeries.prevDailyLow[refBarIdx!] ?? prevLow,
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
              emitSignalFromRecord(rec, i, bar, atrVal);
            } else {
              rec.status = 'rejected_filters';
              rec.endBarIdx = i;
              rec.endTimeMs = bar.closeTime;
            }

            if (!breakById.has(rec.id)) {
              breakLifecycles.push(rec);
              breakById.set(rec.id, rec);
            }
            if (params.enableMeaningfulBreakFilter) {
              lastMeaningfulLongBreak = null;
            }
          }
        }

        // Evaluate Legacy Short Signal
        if (isCrossUnderPH) {
          const refBarIdx = params.enableMeaningfulBreakFilter
            ? lastMeaningfulShortBreak?.barIdx ?? null
            : lastCrossOverPHBar;
          const withinLookback = refBarIdx !== null && i - refBarIdx <= params.lookback;

          if (withinLookback) {
            const filterRes = evaluateFiltersOnRecovery({
              bar,
              direction: 'short',
              prevLow,
              prevHigh,
              prevClose,
              avgVol,
              rsiVal,
            });

            const rec =
              params.enableMeaningfulBreakFilter && lastMeaningfulShortBreak
                ? lastMeaningfulShortBreak.record
                : createBreakRecord({
                    barIdx: refBarIdx!,
                    bar: candles[refBarIdx!],
                    direction: 'short',
                    mode: 'legacy',
                    breakPrice: candles[refBarIdx!].close,
                    brokenLevel: dailySeries.prevDailyHigh[refBarIdx!] ?? prevHigh,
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
              emitSignalFromRecord(rec, i, bar, atrVal);
            } else {
              rec.status = 'rejected_filters';
              rec.endBarIdx = i;
              rec.endTimeMs = bar.closeTime;
            }

            if (!breakById.has(rec.id)) {
              breakLifecycles.push(rec);
              breakById.set(rec.id, rec);
            }
            if (params.enableMeaningfulBreakFilter) {
              lastMeaningfulShortBreak = null;
            }
          }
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

  // Finalize open break states & open trades at end of series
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

  for (const ot of openTrades) {
    const diff =
      ot.direction === 'long' ? lastCandle.close - ot.entryPrice : ot.entryPrice - lastCandle.close;
    ot.grossPnl = diff * ot.qty;
    ot.netPnl = ot.grossPnl - ot.commissionPaid;
    ot.pnlPercentOnNotional = ot.notionalValue > 0 ? (ot.netPnl / ot.notionalValue) * 100 : 0;
    ot.pnlPercentOnEquity = ot.equityAtDecision > 0 ? (ot.netPnl / ot.equityAtDecision) * 100 : 0;
    ot.holdingBars = Math.max(1, candles.length - ot.entryBarIdx);

    const brkRec = breakLifecycles.find((b) => b.tradeId === ot.id);
    if (brkRec) {
      brkRec.tradeExitReason = 'open';
      brkRec.tradeNetPnl = ot.netPnl;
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
    openCount: allTrades.filter((t) => t.exitReason === 'open').length,
    detectionMethod: params.breakDetectionMethod,
    htfSource: params.htfConfirmationSource,
    lifecycleEnabled: params.enableBreakLifecycleManagement,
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
    };
  });

  const tEndPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();

  return {
    strategyId: 'fake_breakout_v1',
    strategyName: 'شکست جعلی سطوح روز قبل (Fake Breakout)',
    datasetId,
    symbol,
    exchange,
    marketType,
    timeframe,
    rangeStartMs: candles[0].openTime,
    rangeEndMs: candles[candles.length - 1].closeTime,
    candlesCount: candles.length,
    formingBarsSkipped,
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
    dailyLevels: dailySeries.segments,
    breakEvents,
    breakLifecycles: sortedBreaks,
  };
}

export const fakeBreakoutStrategyDefinition: StrategyDefinition<FakeBreakoutParams> = {
  id: 'fake_breakout_v1',
  name: 'شکست جعلی سطوح روز قبل (Fake Breakout)',
  shortName: 'شکست جعلی روز قبل',
  version: '1.0.0',
  description:
    'تشخیص شکست معنادار سقف و کف روز معاملاتی قبل (بر مبنای 00:00 تهران UTC+3:30) بر اساس ATR، مدیریت چرخه شکست و بازیابی (Expiry / جایگزینی معکوس / تک‌تلاش)، تایید با حجم، RSI هم‌راستا و تاییدیه HTF همراه با حد سود و ضرر درصدی ثابت یا ضریب ATR.',
  defaultParams: DEFAULT_FAKE_BREAKOUT_PARAMS,
  parameterSchema: [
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
      description: 'استفاده از شدو (Low/High) یا قیمت بسته‌شدن (Close) برای عبور از سطح روز قبل',
    },
    {
      key: 'breakAtrMultiplierLong',
      label: 'ضریب ATR شکست کف (Long)',
      group: 'breakout',
      type: 'number',
      min: 0,
      max: 10,
      step: 0.05,
      suffix: '×ATR',
      description: 'حداقل فاصله عبور زیر کف روز قبل بر حسب ضریب ATR',
    },
    {
      key: 'breakAtrMultiplierShort',
      label: 'ضریب ATR شکست سقف (Short)',
      group: 'breakout',
      type: 'number',
      min: 0,
      max: 10,
      step: 0.05,
      suffix: '×ATR',
      description: 'حداقل فاصله عبور بالای سقف روز قبل بر حسب ضریب ATR',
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
        { value: 'previousDayClose', label: 'Close روز قبل (previousDayClose)' },
      ],
      description: 'مبنای قیمتی جهت تایید قرارگیری بالاتر از کف یا پایین‌تر از سقف روز قبل',
    },

    // Group: risk
    {
      key: 'tpLongMult',
      label: 'ضریب ATR حد سود لانگ',
      group: 'risk',
      type: 'number',
      min: 0.1,
      max: 200,
      step: 0.5,
      suffix: '×ATR',
      description: 'ضریب ATR حد سود لانگ (در صورت خالی بودن حد سود ثابت %)',
    },
    {
      key: 'slLongMult',
      label: 'ضریب ATR حد ضرر لانگ',
      group: 'risk',
      type: 'number',
      min: 0.1,
      max: 200,
      step: 0.5,
      suffix: '×ATR',
      description: 'ضریب ATR حد ضرر لانگ (در صورت خالی بودن حد ضرر ثابت %)',
    },
    {
      key: 'tpShortMult',
      label: 'ضریب ATR حد سود شورت',
      group: 'risk',
      type: 'number',
      min: 0.1,
      max: 200,
      step: 0.5,
      suffix: '×ATR',
      description: 'ضریب ATR حد سود شورت (در صورت خالی بودن حد سود ثابت %)',
    },
    {
      key: 'slShortMult',
      label: 'ضریب ATR حد ضرر شورت',
      group: 'risk',
      type: 'number',
      min: 0.1,
      max: 200,
      step: 0.5,
      suffix: '×ATR',
      description: 'ضریب ATR حد ضرر شورت (در صورت خالی بودن حد ضرر ثابت %)',
    },
    {
      key: 'longFixedTp',
      label: 'حد سود ثابت لانگ (%)',
      group: 'risk',
      type: 'nullable_number',
      min: 0.05,
      max: 500,
      step: 0.1,
      suffix: '%',
      nullablePlaceholder: 'ATR',
      description: 'در صورت وارد شدن، جایگزین ضریب ATR حد سود لانگ می‌شود',
    },
    {
      key: 'longFixedSl',
      label: 'حد ضرر ثابت لانگ (%)',
      group: 'risk',
      type: 'nullable_number',
      min: 0.05,
      max: 100,
      step: 0.1,
      suffix: '%',
      nullablePlaceholder: 'ATR',
      description: 'در صورت وارد شدن، جایگزین ضریب ATR حد ضرر لانگ می‌شود',
    },
    {
      key: 'shortFixedTp',
      label: 'حد سود ثابت شورت (%)',
      group: 'risk',
      type: 'nullable_number',
      min: 0.05,
      max: 500,
      step: 0.1,
      suffix: '%',
      nullablePlaceholder: 'ATR',
      description: 'در صورت وارد شدن، جایگزین ضریب ATR حد سود شورت می‌شود',
    },
    {
      key: 'shortFixedSl',
      label: 'حد ضرر ثابت شورت (%)',
      group: 'risk',
      type: 'nullable_number',
      min: 0.05,
      max: 100,
      step: 0.1,
      suffix: '%',
      nullablePlaceholder: 'ATR',
      description: 'در صورت وارد شدن، جایگزین ضریب ATR حد ضرر شورت می‌شود (پیش‌فرض ۶٪)',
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
      description: 'درصد تخصیص از Equity لحظه‌ای برای هر سیگنال شکست جعلی',
    },
  ],
  validateParams(params) {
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
    if (
      params.tpLongMult <= 0 ||
      params.slLongMult <= 0 ||
      params.tpShortMult <= 0 ||
      params.slShortMult <= 0
    ) {
      errors.push('ضرایب ATR حد سود و ضرر باید بزرگ‌تر از صفر باشند.');
    }
    if (params.longFixedTp !== null && params.longFixedTp <= 0) {
      errors.push('حد سود ثابت لانگ در صورت وارد شدن باید بزرگ‌تر از صفر باشد.');
    }
    if (params.longFixedSl !== null && (params.longFixedSl <= 0 || params.longFixedSl >= 100)) {
      errors.push('حد ضرر ثابت لانگ باید بین ۰ تا ۱۰۰ درصد باشد.');
    }
    if (params.shortFixedTp !== null && params.shortFixedTp <= 0) {
      errors.push('حد سود ثابت شورت در صورت وارد شدن باید بزرگ‌تر از صفر باشد.');
    }
    if (params.shortFixedSl !== null && params.shortFixedSl <= 0) {
      errors.push('حد ضرر ثابت شورت باید بزرگ‌تر از صفر باشد.');
    }
    if (params.positionSizePct <= 0 || params.positionSizePct > 100) {
      errors.push('درصد حجم معامله باید بین ۱ تا ۱۰۰ باشد.');
    }
    return { valid: errors.length === 0, errors };
  },
  runBacktest(input) {
    return runFakeBreakoutBacktest(input);
  },
};
