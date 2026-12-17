import type {
  Candle,
  SignalDirection,
  StrategyDecisionMarker,
  StrategyTrendOverlay,
} from '../../types/market';
import type {
  AmbiguousBarPolicy,
  BacktestAccountConfig,
  CandleClass,
  EquityPoint,
  StrategyBacktestResult,
  StrategyCycle,
  StrategyDefinition,
  StrategyTrade,
  TrendStagedParams,
} from '../../types/strategy';
import { computeStrategyAnalytics } from './analytics';

export const DEFAULT_TREND_STAGED_PARAMS: TrendStagedParams = {
  minBars: 12,
  maxBars: 50,
  minMovePercent: 2.5,
  trendSearchMethod: 'no_overlap',
  gapBars: 5,
  entryWindowMultiplier: 2,
  tpPercentM: 60,
  slPercentK: 30,
  pos1SizePct: 15,
  pos2SizePct: 25,
  pos3SizePct: 40,
};

export function mergeTrendStagedParams(raw?: Record<string, unknown> | null): TrendStagedParams {
  const src = raw ?? {};
  const numOrDefault = (key: keyof TrendStagedParams, def: number): number => {
    const val = src[key];
    if (val === undefined || val === null || val === '') return def;
    const n = Number(val);
    return Number.isFinite(n) ? n : def;
  };
  const methodRaw = src.trendSearchMethod;
  const trendSearchMethod =
    methodRaw === 'gap_overlap' || methodRaw === 'no_overlap'
      ? methodRaw
      : DEFAULT_TREND_STAGED_PARAMS.trendSearchMethod;

  return {
    minBars: numOrDefault('minBars', DEFAULT_TREND_STAGED_PARAMS.minBars),
    maxBars: numOrDefault('maxBars', DEFAULT_TREND_STAGED_PARAMS.maxBars),
    minMovePercent: numOrDefault('minMovePercent', DEFAULT_TREND_STAGED_PARAMS.minMovePercent),
    trendSearchMethod,
    gapBars: numOrDefault('gapBars', DEFAULT_TREND_STAGED_PARAMS.gapBars),
    entryWindowMultiplier: numOrDefault(
      'entryWindowMultiplier',
      DEFAULT_TREND_STAGED_PARAMS.entryWindowMultiplier
    ),
    tpPercentM: numOrDefault('tpPercentM', DEFAULT_TREND_STAGED_PARAMS.tpPercentM),
    slPercentK: numOrDefault('slPercentK', DEFAULT_TREND_STAGED_PARAMS.slPercentK),
    pos1SizePct: numOrDefault('pos1SizePct', DEFAULT_TREND_STAGED_PARAMS.pos1SizePct),
    pos2SizePct: numOrDefault('pos2SizePct', DEFAULT_TREND_STAGED_PARAMS.pos2SizePct),
    pos3SizePct: numOrDefault('pos3SizePct', DEFAULT_TREND_STAGED_PARAMS.pos3SizePct),
  };
}

export const DEFAULT_ACCOUNT_CONFIG: BacktestAccountConfig = {
  initialCapital: 10000,
  commissionPct: 0.05,
  slippagePct: 0.02,
  qtyStep: 0.0001,
  executionMode: 'net_tv',
  ambiguousBarPolicy: 'tv_ohlc',
};

export function classifyDecisionCandle(
  candle: Candle,
  threshold25: number,
  side: 'upper' | 'lower'
): CandleClass {
  const eps = Math.max(1e-15, threshold25 * 1e-12);
  const bodySize = Math.abs(candle.close - candle.open);
  const bodyTop = Math.max(candle.open, candle.close);
  const bodyBottom = Math.min(candle.open, candle.close);
  const wickSize = side === 'upper' ? candle.high - bodyTop : bodyBottom - candle.low;

  const isSpike = bodySize > threshold25 + eps;
  if (!isSpike) return 'C';

  const isLongWick = wickSize > threshold25 + eps;
  return isLongWick ? 'A' : 'B';
}

export function resolveP1Direction(
  trendDirection: 'bullish' | 'bearish',
  candleClass: CandleClass
): SignalDirection {
  if (trendDirection === 'bearish') {
    // Bearish trend: B -> with-trend (short), A or C -> counter-trend (long)
    return candleClass === 'B' ? 'short' : 'long';
  }
  // Bullish trend: B -> with-trend (long), A or C -> counter-trend (short)
  return candleClass === 'B' ? 'long' : 'short';
}

export function resolveFollowupDirection(
  prevDirection: SignalDirection,
  candleClass: CandleClass
): SignalDirection {
  // After SL: B -> opposite direction, A or C -> same direction
  if (candleClass === 'B') {
    return prevDirection === 'long' ? 'short' : 'long';
  }
  return prevDirection;
}

interface DetectedRawTrend {
  direction: 'bullish' | 'bearish';
  startIdx: number;
  endIdx: number;
  L: number;
  R: number;
  D: number;
  startPrice: number;
  endPrice: number;
  minPrice: number;
  maxPrice: number;
}

/**
 * Checks whether [start .. endIdx] satisfies all strict bounds for bullish or bearish trend.
 * Iterates L from minBars ascending so the FIRST match is guaranteed to be the shortest valid range.
 */
export function detectShortestValidTrendAtBar(
  candles: Candle[],
  endIdx: number,
  minBars: number,
  maxBars: number,
  minMovePercent: number,
  minAllowedStartIdx: number
): DetectedRawTrend | null {
  if (endIdx < minBars - 1) return null;
  const maxPossibleL = Math.min(maxBars, endIdx - minAllowedStartIdx + 1);
  if (maxPossibleL < minBars) return null;

  const endCandle = candles[endIdx];
  const relEps = 1e-12;

  // Incremental bounds across [startIdx + 1 .. endIdx - 1]
  // Note: for L = 2, there are 0 strictly intermediate bars; startIdx = endIdx - 1.
  let innerMaxHigh = -Infinity;
  let innerMinLow = Infinity;
  const initStart = endIdx - minBars + 1;
  for (let k = initStart + 1; k <= endIdx - 1; k++) {
    const c = candles[k];
    if (c.high > innerMaxHigh) innerMaxHigh = c.high;
    if (c.low < innerMinLow) innerMinLow = c.low;
  }

  let canStillBearish = true;
  let canStillBullish = true;

  for (let L = minBars; L <= maxPossibleL; L++) {
    const startIdx = endIdx - L + 1;
    const startCandle = candles[startIdx];

    if (L > minBars) {
      // Previous startCandle (startIdx + 1) just became an intermediate bar
      const prevStart = candles[startIdx + 1];
      if (prevStart.high > innerMaxHigh) innerMaxHigh = prevStart.high;
      if (prevStart.low < innerMinLow) innerMinLow = prevStart.low;
    }

    // Early pruning: once an intermediate bar drops below endCandle.low, bearish can never succeed for longer L at this endIdx.
    if (innerMinLow < endCandle.low) canStillBearish = false;
    // Once an intermediate bar exceeds endCandle.high, bullish can never succeed for longer L at this endIdx.
    if (innerMaxHigh > endCandle.high) canStillBullish = false;

    if (!canStillBearish && !canStillBullish) {
      break;
    }

    // Check Bearish: base = start.high, end = end.low
    let bearishCandidate: DetectedRawTrend | null = null;
    if (
      canStillBearish &&
      startCandle.high > 0 &&
      endCandle.high <= startCandle.high &&
      startCandle.low >= endCandle.low &&
      innerMaxHigh <= startCandle.high
    ) {
      const rBear = startCandle.high - endCandle.low;
      if (rBear > 0) {
        const dBear = (rBear / startCandle.high) * 100;
        if (dBear >= minMovePercent - relEps) {
          bearishCandidate = {
            direction: 'bearish',
            startIdx,
            endIdx,
            L,
            R: rBear,
            D: dBear,
            startPrice: startCandle.high,
            endPrice: endCandle.low,
            minPrice: endCandle.low,
            maxPrice: startCandle.high,
          };
        }
      }
    }

    // Check Bullish: base = start.low, end = end.high
    let bullishCandidate: DetectedRawTrend | null = null;
    if (
      canStillBullish &&
      startCandle.low > 0 &&
      endCandle.low >= startCandle.low &&
      startCandle.high <= endCandle.high &&
      innerMinLow >= startCandle.low
    ) {
      const rBull = endCandle.high - startCandle.low;
      if (rBull > 0) {
        const dBull = (rBull / startCandle.low) * 100;
        if (dBull >= minMovePercent - relEps) {
          bullishCandidate = {
            direction: 'bullish',
            startIdx,
            endIdx,
            L,
            R: rBull,
            D: dBull,
            startPrice: startCandle.low,
            endPrice: endCandle.high,
            minPrice: startCandle.low,
            maxPrice: endCandle.high,
          };
        }
      }
    }

    if (bearishCandidate && bullishCandidate) {
      return bearishCandidate.D >= bullishCandidate.D ? bearishCandidate : bullishCandidate;
    }
    if (bearishCandidate) return bearishCandidate;
    if (bullishCandidate) return bullishCandidate;
  }

  return null;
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
  // TradingView OHLC Broker Emulator rule:
  // If open is closer to High than Low, intrabar path assumes O -> H -> L -> C; otherwise O -> L -> H -> C.
  const distToHigh = Math.abs(candle.high - candle.open);
  const distToLow = Math.abs(candle.open - candle.low);
  const highFirst = distToHigh <= distToLow;
  if (direction === 'long') {
    return highFirst ? 'tp' : 'sl';
  }
  return highFirst ? 'sl' : 'tp';
}

interface PendingOrder {
  cycleId: string;
  positionNumber: 1 | 2 | 3;
  direction: SignalDirection;
  signalBarIdx: number;
  signalTimeMs: number;
  signalCandleClass: CandleClass;
  targetOpenBarIdx: number;
  sizePct: number;
  qty: number;
  equityAtDecision: number;
}

export function runTrendStagedBacktest(input: {
  datasetId: string;
  symbol: string;
  exchange: string;
  marketType: import('../../types/market').MarketType;
  timeframe: import('../../types/market').TimeframeId;
  candles: Candle[];
  params: TrendStagedParams;
  account: BacktestAccountConfig;
}): StrategyBacktestResult {
  const tStartPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { datasetId, symbol, exchange, marketType, timeframe, candles, account } = input;
  const params = mergeTrendStagedParams(input.params);
  const warnings: string[] = [];

  if (candles.length === 0) {
    return {
      strategyId: 'trend_staged_v1',
      strategyName: 'تشخیص روند و ورود مرحله‌ای (۳ پوزیشن)',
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
      summary: computeStrategyAnalytics({
        cycles: [],
        trades: [],
        equityCurve: [],
        candles: [],
        initialCapital: account.initialCapital,
      }),
      executionMs: 0,
      warnings: ['هیچ کندلی در بازه انتخاب‌شده وجود ندارد.'],
    };
  }

  if (candles.length < params.minBars) {
    warnings.push(`تعداد کندل‌ها (${candles.length}) کمتر از حداقل طول روند (${params.minBars}) است.`);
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
  let pendingOrders: PendingOrder[] = [];
  const equityCurve: EquityPoint[] = [];

  let lastTrendEndIdx = -1;
  let cycleCounter = 0;
  let tradeCounter = 0;
  let markerCounter = 0;
  let formingBarsSkipped = 0;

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

  for (let t = 0; t < candles.length; t++) {
    const bar = candles[t];
    const isClosedBar = bar.status !== 'forming';
    if (!isClosedBar) {
      formingBarsSkipped++;
    }

    // ---------------------------------------------------------
    // STEP A: Execute pending orders scheduled for bar[t].open
    // ---------------------------------------------------------
    if (pendingOrders.length > 0) {
      const dueOrders = pendingOrders.filter((o) => o.targetOpenBarIdx === t);
      pendingOrders = pendingOrders.filter((o) => o.targetOpenBarIdx > t);

      for (const order of dueOrders) {
        const cycle = cycleById.get(order.cycleId);
        if (!cycle || cycle.status !== 'active') continue;

        // Enforce configurable entry window (entryWindowMultiplier * L) strictly
        if (t > cycle.windowEndBarIdx) {
          cycle.status = 'completed';
          cycle.endReason = 'time_expired';
          cycle.endTimeMs = bar.openTime;
          continue;
        }

        if (order.qty <= 0) {
          continue;
        }

        // Net Position mode: opposing entry closes & reverses any opposite open trades
        if (account.executionMode === 'net_tv') {
          const opposing = openTrades.filter((ot) => ot.direction !== order.direction);
          for (const opp of opposing) {
            closeTrade(opp, t, bar.openTime, bar.open, 'reversed_by_cycle', false, cycle.id);
            const oppCycle = cycleById.get(opp.cycleId);
            if (oppCycle && oppCycle.status === 'active') {
              oppCycle.status = 'completed';
              oppCycle.endReason = 'reversed_by_cycle';
              oppCycle.endTimeMs = bar.openTime;
              oppCycle.pnlAttributable = true;
            }
            // Also drop any pending follow-ups belonging to the reversed cycle
            pendingOrders = pendingOrders.filter((p) => p.cycleId !== opp.cycleId);
          }
        }

        const fillPrice =
          order.direction === 'long'
            ? bar.open * (1 + slippageRate)
            : bar.open * (1 - slippageRate);
        const notionalValue = order.qty * fillPrice;
        const entryComm = notionalValue * commissionRate;
        cash -= entryComm;

        const tpDist = cycle.R * (params.tpPercentM / 100);
        const slDist = cycle.R * (params.slPercentK / 100);
        const tpPrice = order.direction === 'long' ? fillPrice + tpDist : fillPrice - tpDist;
        const slPrice = order.direction === 'long' ? fillPrice - slDist : fillPrice + slDist;

        tradeCounter++;
        const newTrade: StrategyTrade = {
          id: `tr_${tradeCounter}`,
          cycleId: cycle.id,
          cycleNumber: cycle.cycleNumber,
          positionNumber: order.positionNumber,
          direction: order.direction,
          signalBarIdx: order.signalBarIdx,
          signalTimeMs: order.signalTimeMs,
          signalCandleClass: order.signalCandleClass,
          entryBarIdx: t,
          entryTimeMs: bar.openTime,
          entryPrice: fillPrice,
          qty: order.qty,
          notionalValue,
          equityAtDecision: order.equityAtDecision,
          sizePct: order.sizePct,
          tpPrice,
          slPrice,
          exitReason: 'open',
          grossPnl: 0,
          commissionPaid: entryComm,
          netPnl: -entryComm,
          pnlPercentOnNotional: 0,
          pnlPercentOnEquity: 0,
          holdingBars: 1,
        };

        cycle.positionsOpened = order.positionNumber;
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
        closeTrade(trade, t, bar.closeTime, tpFill, 'tp', bothTouched);
        cycle.status = 'completed';
        cycle.endReason = 'tp_hit';
        cycle.endTimeMs = bar.closeTime;
      } else {
        const slFill =
          trade.direction === 'long'
            ? trade.slPrice * (1 - slippageRate * 0.5)
            : trade.slPrice * (1 + slippageRate * 0.5);
        closeTrade(trade, t, bar.closeTime, slFill, 'sl', bothTouched);

        // SL triggered: must wait for the SL-triggering bar to close before classifying (Section 7.2 & 12.1)
        if (!isClosedBar) {
          // Bar not yet closed -> cannot take P2/P3 decision on unclosed forming candle
          cycle.status = 'completed';
          cycle.endReason = 'open_at_end';
          cycle.endTimeMs = bar.closeTime;
          continue;
        }

        const evalSide: 'upper' | 'lower' = trade.direction === 'long' ? 'lower' : 'upper';
        const slCandleClass = classifyDecisionCandle(bar, cycle.threshold25, evalSide);

        if (cycle.positionsOpened >= 3) {
          markerCounter++;
          const slMarker: StrategyDecisionMarker = {
            id: `dm_${markerCounter}`,
            cycleId: cycle.id,
            timeMs: bar.openTime,
            price: bar.close,
            high: bar.high,
            low: bar.low,
            candleClass: slCandleClass,
            purpose: 'sl_trigger',
            evaluatedSide: evalSide,
          };
          cycle.decisionMarkers.push(slMarker);
          allMarkers.push(slMarker);

          cycle.status = 'completed';
          cycle.endReason = 'sl_3_failed';
          cycle.endTimeMs = bar.closeTime;
        } else {
          const nextBarIdx = t + 1;
          const nextDir = resolveFollowupDirection(trade.direction, slCandleClass);
          markerCounter++;
          const slMarker: StrategyDecisionMarker = {
            id: `dm_${markerCounter}`,
            cycleId: cycle.id,
            timeMs: bar.openTime,
            price: bar.close,
            high: bar.high,
            low: bar.low,
            candleClass: slCandleClass,
            purpose: 'sl_trigger',
            evaluatedSide: evalSide,
            resultingDirection: nextBarIdx <= cycle.windowEndBarIdx ? nextDir : undefined,
          };
          cycle.decisionMarkers.push(slMarker);
          allMarkers.push(slMarker);

          if (nextBarIdx > cycle.windowEndBarIdx) {
            cycle.status = 'completed';
            cycle.endReason = 'time_expired';
            cycle.endTimeMs = bar.closeTime;
          } else if (nextBarIdx >= candles.length) {
            cycle.status = 'completed';
            cycle.endReason = 'no_next_bar';
            cycle.endTimeMs = bar.closeTime;
          } else {
            const nextPosNum = (cycle.positionsOpened + 1) as 2 | 3;
            const sizePct = nextPosNum === 2 ? params.pos2SizePct : params.pos3SizePct;
            const { equity } = computeMarkEquity(bar.close);
            const alloc = Math.max(0, equity) * (sizePct / 100);
            const qty = roundQtyToStep(alloc / Math.max(1e-12, bar.close), account.qtyStep);

            pendingOrders.push({
              cycleId: cycle.id,
              positionNumber: nextPosNum,
              direction: nextDir,
              signalBarIdx: t,
              signalTimeMs: bar.openTime,
              signalCandleClass: slCandleClass,
              targetOpenBarIdx: nextBarIdx,
              sizePct,
              qty,
              equityAtDecision: equity,
            });
          }
        }
      }
    }

    // ---------------------------------------------------------
    // STEP C: Causal Trend Detection at Bar[t] Close (Zero Lookahead!)
    // ---------------------------------------------------------
    if (isClosedBar) {
      let searchAllowed = true;
      let minAllowedStartIdx = 0;

      if (params.trendSearchMethod === 'no_overlap') {
        minAllowedStartIdx = lastTrendEndIdx >= 0 ? lastTrendEndIdx + 1 : 0;
        searchAllowed = t - minAllowedStartIdx + 1 >= params.minBars;
      } else {
        // Method 2: Gap Bars from previous trend's end index, overlap permitted
        const gap = Math.max(0, Math.floor(params.gapBars));
        searchAllowed = lastTrendEndIdx < 0 || t >= lastTrendEndIdx + gap + 1;
        minAllowedStartIdx = 0;
      }

      if (searchAllowed) {
        const detected = detectShortestValidTrendAtBar(
          candles,
          t,
          params.minBars,
          params.maxBars,
          params.minMovePercent,
          minAllowedStartIdx
        );

        if (detected) {
          lastTrendEndIdx = t;
          cycleCounter++;
          const cycleId = `cyc_${cycleCounter}`;
          const threshold25 = detected.R * 0.25;
          const evalSide: 'upper' | 'lower' =
            detected.direction === 'bearish' ? 'lower' : 'upper';
          const endCandleClass = classifyDecisionCandle(bar, threshold25, evalSide);
          const p1Direction = resolveP1Direction(detected.direction, endCandleClass);

          const entryMult =
            Number.isFinite(params.entryWindowMultiplier) && params.entryWindowMultiplier > 0
              ? params.entryWindowMultiplier
              : DEFAULT_TREND_STAGED_PARAMS.entryWindowMultiplier;
          const windowBarsAllowed = Math.max(1, Math.floor(entryMult * detected.L));
          const windowStartBarIdx = t + 1;
          const windowEndBarIdx = t + windowBarsAllowed;

          const trendOverlay: StrategyTrendOverlay = {
            id: `trnd_${cycleCounter}`,
            cycleId,
            trendNumber: cycleCounter,
            direction: detected.direction,
            startTimeMs: candles[detected.startIdx].openTime,
            endTimeMs: bar.openTime,
            startPrice: detected.startPrice,
            endPrice: detected.endPrice,
            minPrice: detected.minPrice,
            maxPrice: detected.maxPrice,
            lengthBars: detected.L,
            movePercent: detected.D,
            priceRangeR: detected.R,
            endCandleClass,
          };

          markerCounter++;
          const startMarker: StrategyDecisionMarker = {
            id: `dm_${markerCounter}`,
            cycleId,
            timeMs: bar.openTime,
            price: bar.close,
            high: bar.high,
            low: bar.low,
            candleClass: endCandleClass,
            purpose: 'trend_end',
            evaluatedSide: evalSide,
            resultingDirection: p1Direction,
          };
          allMarkers.push(startMarker);

          const hasNextBar = t + 1 < candles.length;
          const cycle: StrategyCycle = {
            id: cycleId,
            cycleNumber: cycleCounter,
            trend: trendOverlay,
            startBarIdx: detected.startIdx,
            endBarIdx: t,
            L: detected.L,
            R: detected.R,
            D: detected.D,
            threshold25,
            endCandleClass,
            windowStartBarIdx,
            windowEndBarIdx,
            windowBarsAllowed,
            entryWindowMultiplier: entryMult,
            positionsOpened: 0,
            trades: [],
            decisionMarkers: [startMarker],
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
            const { equity } = computeMarkEquity(bar.close);
            const alloc = Math.max(0, equity) * (params.pos1SizePct / 100);
            const qty = roundQtyToStep(alloc / Math.max(1e-12, bar.close), account.qtyStep);

            pendingOrders.push({
              cycleId,
              positionNumber: 1,
              direction: p1Direction,
              signalBarIdx: t,
              signalTimeMs: bar.openTime,
              signalCandleClass: endCandleClass,
              targetOpenBarIdx: t + 1,
              sizePct: params.pos1SizePct,
              qty,
              equityAtDecision: equity,
            });
          }
        }
      }
    }

    // ---------------------------------------------------------
    // STEP D: End-of-Bar Mark-to-Market Equity & Drawdown Snapshot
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
      barIdx: t,
      timeMs: bar.openTime,
      equity,
      cash,
      unrealizedPnl: unrealized,
      drawdownValue,
      drawdownPercent,
      netPositionUnits: netUnits,
    });
  }

  // Finalize any cycles still active at the end of historical series
  const lastCandle = candles[candles.length - 1];
  for (const ot of openTrades) {
    const diff =
      ot.direction === 'long' ? lastCandle.close - ot.entryPrice : ot.entryPrice - lastCandle.close;
    ot.grossPnl = diff * ot.qty;
    ot.netPnl = ot.grossPnl - ot.commissionPaid;
    ot.pnlPercentOnNotional = ot.notionalValue > 0 ? (ot.netPnl / ot.notionalValue) * 100 : 0;
    ot.pnlPercentOnEquity = ot.equityAtDecision > 0 ? (ot.netPnl / ot.equityAtDecision) * 100 : 0;
    ot.holdingBars = Math.max(1, candles.length - ot.entryBarIdx);
  }
  for (const c of cycles) {
    if (c.status === 'active') {
      c.status = 'completed';
      c.endReason = 'open_at_end';
      c.endTimeMs = lastCandle.closeTime;
    }
  }

  const summary = computeStrategyAnalytics({
    cycles,
    trades: allTrades,
    equityCurve,
    candles,
    initialCapital: account.initialCapital,
  });

  const tEndPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();

  return {
    strategyId: 'trend_staged_v1',
    strategyName: 'تشخیص روند و ورود مرحله‌ای (۳ پوزیشن)',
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
    summary,
    executionMs: Math.round(tEndPerf - tStartPerf),
    warnings,
  };
}

export const trendStagedStrategyDefinition: StrategyDefinition<TrendStagedParams> = {
  id: 'trend_staged_v1',
  name: 'تشخیص روند و ورود مرحله‌ای (۳ پوزیشن)',
  shortName: 'روند + ۳ ورود مرحله‌ای',
  version: '1.0.0',
  description:
    'شناسایی علّی کوتاه‌ترین بازه معتبر روندهای صعودی/نزولی با کنترل حدود قیمتی، طبقه‌بندی کندل‌های اسپایک/شدو (A/B/C)، ورود تا ۳ پوزیشن مبتنی بر Equity جاری، مهلت زمانی قابل‌تنظیم از طول روند (پیش‌فرض ۲×L) و مدیریت هم‌زمان چرخه‌ها مطابق مدل خالص TradingView.',
  defaultParams: DEFAULT_TREND_STAGED_PARAMS,
  parameterSchema: [
    {
      key: 'minBars',
      label: 'حداقل طول روند (کندل)',
      group: 'trend',
      type: 'number',
      min: 2,
      max: 200,
      step: 1,
      description: 'حداقل تعداد کندل‌های لازم برای اعتبارسنجی یک روند (Min Bars)',
    },
    {
      key: 'maxBars',
      label: 'حداکثر طول روند (کندل)',
      group: 'trend',
      type: 'number',
      min: 3,
      max: 500,
      step: 1,
      description: 'حداکثر تعداد کندل‌های مجاز هر روند (Max Bars)',
    },
    {
      key: 'minMovePercent',
      label: 'حداقل نوسان روند (N %)',
      group: 'trend',
      type: 'number',
      min: 0.05,
      max: 100,
      step: 0.1,
      suffix: '%',
      description: 'حداقل درصد تغییر قیمت از ابتدا تا انتهای روند (پارامتر N)',
    },
    {
      key: 'trendSearchMethod',
      label: 'روش جست‌وجوی روندها',
      group: 'trend',
      type: 'select',
      options: [
        { value: 'no_overlap', label: 'روش اول: بدون هم‌پوشانی (No Overlap)' },
        { value: 'gap_overlap', label: 'روش دوم: فاصله‌دار با هم‌پوشانی مجاز (Gap Bars)' },
      ],
      description: 'نحوه فاصله‌گذاری یا هم‌پوشانی بین روندهای متوالی',
    },
    {
      key: 'gapBars',
      label: 'تعداد کندل فاصله (Gap Bars)',
      group: 'trend',
      type: 'number',
      min: 0,
      max: 200,
      step: 1,
      visibleWhen: (p) => p.trendSearchMethod === 'gap_overlap',
      description: 'تعداد کندل فاصله از انتهای روند قبلی در روش دوم',
    },
    {
      key: 'entryWindowMultiplier',
      label: 'ضریب مهلت ورود از طول روند',
      group: 'trend',
      type: 'number',
      min: 0.1,
      max: 100,
      step: 0.1,
      suffix: '×L',
      description:
        'حداکثر مهلت مجاز ورود (برای P1، P2 و P3) برابر است با این ضریب × تعداد کندل‌های روند شناسایی‌شده (L). مقدار پیش‌فرض ۲ است.',
    },
    {
      key: 'tpPercentM',
      label: 'ضریب حد سود از R (M %)',
      group: 'risk',
      type: 'number',
      min: 1,
      max: 1000,
      step: 1,
      suffix: '%',
      description: 'فاصله حد سود بر اساس درصد M از دامنه قیمتی روند (R)',
    },
    {
      key: 'slPercentK',
      label: 'ضریب حد ضرر از R (K %)',
      group: 'risk',
      type: 'number',
      min: 1,
      max: 500,
      step: 1,
      suffix: '%',
      description: 'فاصله حد ضرر بر اساس درصد K از دامنه قیمتی روند (R)',
    },
    {
      key: 'pos1SizePct',
      label: 'ضریب حجم پوزیشن اول (%)',
      group: 'sizing',
      type: 'number',
      min: 1,
      max: 100,
      step: 1,
      suffix: '%',
      description: 'درصد تخصیص از Equity لحظه‌ای برای پوزیشن اول (P1)',
    },
    {
      key: 'pos2SizePct',
      label: 'ضریب حجم پوزیشن دوم (%)',
      group: 'sizing',
      type: 'number',
      min: 1,
      max: 100,
      step: 1,
      suffix: '%',
      description: 'درصد تخصیص از Equity لحظه‌ای برای پوزیشن دوم (P2)',
    },
    {
      key: 'pos3SizePct',
      label: 'ضریب حجم پوزیشن سوم (%)',
      group: 'sizing',
      type: 'number',
      min: 1,
      max: 100,
      step: 1,
      suffix: '%',
      description: 'درصد تخصیص از Equity لحظه‌ای برای پوزیشن سوم (P3)',
    },
  ],
  validateParams(rawParams) {
    const rawMap = (rawParams ?? {}) as Record<string, unknown>;
    const params = mergeTrendStagedParams(rawMap);
    const errors: string[] = [];
    if (params.minBars < 2) errors.push('حداقل طول روند باید حداقل ۲ کندل باشد.');
    if (params.maxBars < params.minBars) {
      errors.push('حداکثر طول روند نمی‌تواند کمتر از حداقل طول روند باشد.');
    }
    if (params.minMovePercent <= 0) errors.push('درصد نوسان N باید بزرگ‌تر از صفر باشد.');
    if (params.trendSearchMethod === 'gap_overlap' && params.gapBars < 0) {
      errors.push('مقدار Gap Bars نمی‌تواند منفی باشد.');
    }
    const rawMult = rawMap.entryWindowMultiplier;
    const multVal =
      rawMult === undefined
        ? DEFAULT_TREND_STAGED_PARAMS.entryWindowMultiplier
        : rawMult === null || rawMult === ''
          ? NaN
          : Number(rawMult);
    if (!Number.isFinite(multVal) || multVal <= 0 || multVal > 100) {
      errors.push('ضریب مهلت ورود باید بزرگ‌تر از صفر و حداکثر ۱۰۰ باشد.');
    }
    if (params.tpPercentM <= 0 || params.slPercentK <= 0) {
      errors.push('ضرایب M و K باید بزرگ‌تر از صفر باشند.');
    }
    if (params.pos1SizePct <= 0 || params.pos2SizePct <= 0 || params.pos3SizePct <= 0) {
      errors.push('ضرایب حجم پوزیشن‌ها باید بزرگ‌تر از صفر باشند.');
    }
    return { valid: errors.length === 0, errors };
  },
  runBacktest(input) {
    return runTrendStagedBacktest(input);
  },
};
