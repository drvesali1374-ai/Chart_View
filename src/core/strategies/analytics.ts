import type { Candle } from '../../types/market';
import type {
  BucketPerformanceStats,
  EquityPoint,
  PeriodPerformanceStats,
  StrategyAnalyticsSummary,
  StrategyCycle,
  StrategyTrade,
} from '../../types/strategy';

function buildBucketStats(label: string, trades: StrategyTrade[]): BucketPerformanceStats {
  const closed = trades.filter((t) => t.exitReason !== 'open');
  const openCount = trades.length - closed.length;
  let wins = 0;
  let losses = 0;
  let reversed = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let netPnl = 0;

  for (const t of closed) {
    if (t.exitReason === 'reversed_by_cycle') reversed++;
    netPnl += t.netPnl;
    if (t.netPnl > 0) {
      wins++;
      grossProfit += t.netPnl;
    } else if (t.netPnl < 0) {
      losses++;
      grossLoss += Math.abs(t.netPnl);
    }
  }

  const profitFactor =
    grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0;

  return {
    label,
    count: trades.length,
    wins,
    losses,
    reversed,
    openCount,
    winRate: closed.length > 0 ? (wins / closed.length) * 100 : 0,
    grossProfit,
    grossLoss,
    netPnl,
    avgPnl: closed.length > 0 ? netPnl / closed.length : 0,
    profitFactor,
  };
}

function getMonthKeyUTC(timeMs: number): string {
  const d = new Date(timeMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function computeStrategyAnalytics(input: {
  cycles: StrategyCycle[];
  trades: StrategyTrade[];
  equityCurve: EquityPoint[];
  candles: Candle[];
  initialCapital: number;
}): StrategyAnalyticsSummary {
  const { cycles, trades, equityCurve, initialCapital } = input;

  const finalEquity =
    equityCurve.length > 0 ? equityCurve[equityCurve.length - 1].equity : initialCapital;
  const netProfit = finalEquity - initialCapital;
  const netProfitPercent = initialCapital > 0 ? (netProfit / initialCapital) * 100 : 0;

  const closedTrades = trades.filter((t) => t.exitReason !== 'open');
  const openTradesCount = trades.length - closedTrades.length;

  let grossProfit = 0;
  let grossLoss = 0;
  let winningTrades = 0;
  let losingTrades = 0;
  let reversedTradesCount = 0;
  let ambiguousBarTradesCount = 0;
  let totalCommission = 0;
  let totalHoldingBars = 0;

  let curConsecWins = 0;
  let maxConsecutiveWins = 0;
  let curConsecLosses = 0;
  let maxConsecutiveLosses = 0;

  for (const t of trades) {
    totalCommission += t.commissionPaid;
    if (t.bothTargetsTouchedOnBar) ambiguousBarTradesCount++;
  }

  // Order closed trades chronologically by exitBarIdx/entryBarIdx for streak calculation
  const orderedClosed = [...closedTrades].sort(
    (a, b) => (a.exitBarIdx ?? a.entryBarIdx) - (b.exitBarIdx ?? b.entryBarIdx)
  );

  for (const t of orderedClosed) {
    totalHoldingBars += t.holdingBars;
    if (t.exitReason === 'reversed_by_cycle') reversedTradesCount++;

    if (t.netPnl > 0) {
      winningTrades++;
      grossProfit += t.netPnl;
      curConsecWins++;
      curConsecLosses = 0;
      if (curConsecWins > maxConsecutiveWins) maxConsecutiveWins = curConsecWins;
    } else if (t.netPnl < 0) {
      losingTrades++;
      grossLoss += Math.abs(t.netPnl);
      curConsecLosses++;
      curConsecWins = 0;
      if (curConsecLosses > maxConsecutiveLosses) maxConsecutiveLosses = curConsecLosses;
    } else {
      curConsecWins = 0;
      curConsecLosses = 0;
    }
  }

  const profitFactor =
    grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0;
  const winRate = orderedClosed.length > 0 ? (winningTrades / orderedClosed.length) * 100 : 0;
  const avgWin = winningTrades > 0 ? grossProfit / winningTrades : 0;
  const avgLoss = losingTrades > 0 ? grossLoss / losingTrades : 0;
  const payoffRatio = avgLoss > 0 ? avgWin / avgLoss : avgWin > 0 ? Infinity : 0;
  const closedNetSum = orderedClosed.reduce((acc, t) => acc + t.netPnl, 0);
  const expectancyPerTrade = orderedClosed.length > 0 ? closedNetSum / orderedClosed.length : 0;
  const avgHoldingBars = orderedClosed.length > 0 ? totalHoldingBars / orderedClosed.length : 0;

  // Drawdown metrics from equity curve
  let maxDrawdownValue = 0;
  let maxDrawdownPercent = 0;
  let maxDrawdownDurationBars = 0;
  let ddStreak = 0;
  let peakEquity = initialCapital;

  for (const pt of equityCurve) {
    if (pt.equity >= peakEquity) {
      peakEquity = pt.equity;
      ddStreak = 0;
    } else {
      ddStreak++;
      if (ddStreak > maxDrawdownDurationBars) maxDrawdownDurationBars = ddStreak;
    }
    if (pt.drawdownValue > maxDrawdownValue) maxDrawdownValue = pt.drawdownValue;
    if (pt.drawdownPercent > maxDrawdownPercent) maxDrawdownPercent = pt.drawdownPercent;
  }

  const returnOverMaxDrawdown =
    maxDrawdownPercent > 0 ? netProfitPercent / maxDrawdownPercent : netProfitPercent > 0 ? Infinity : 0;

  // Trend & Cycle breakdown
  const totalTrends = cycles.length;
  let bullishTrends = 0;
  let bearishTrends = 0;
  let sumL = 0;
  let sumD = 0;
  let sumR = 0;

  let cyclesWithTrades = 0;
  let cyclesEndedByTp = 0;
  let cyclesEndedByTpP1 = 0;
  let cyclesEndedByTpP2 = 0;
  let cyclesEndedByTpP3 = 0;
  let cyclesEndedBy3Sl = 0;
  let cyclesEndedByTimeExpired = 0;
  let cyclesEndedByReversal = 0;
  let cyclesOpenAtEnd = 0;

  for (const c of cycles) {
    if (c.trend.direction === 'bullish') bullishTrends++;
    else bearishTrends++;
    sumL += c.L;
    sumD += c.D;
    sumR += c.R;

    if (c.positionsOpened > 0) cyclesWithTrades++;
    if (c.endReason === 'tp_hit') {
      cyclesEndedByTp++;
      const lastPos = c.trades[c.trades.length - 1]?.positionNumber;
      if (lastPos === 1) cyclesEndedByTpP1++;
      else if (lastPos === 2) cyclesEndedByTpP2++;
      else if (lastPos === 3) cyclesEndedByTpP3++;
    } else if (c.endReason === 'sl_3_failed') {
      cyclesEndedBy3Sl++;
    } else if (c.endReason === 'time_expired') {
      cyclesEndedByTimeExpired++;
    } else if (c.endReason === 'reversed_by_cycle') {
      cyclesEndedByReversal++;
    } else if (c.endReason === 'open_at_end') {
      cyclesOpenAtEnd++;
    }
  }

  const completedCyclesCount =
    cyclesEndedByTp + cyclesEndedBy3Sl + cyclesEndedByTimeExpired + cyclesEndedByReversal;

  // Sub-bucket breakdowns
  const byPositionSlot = {
    p1: buildBucketStats('پوزیشن اول (P1)', trades.filter((t) => t.positionNumber === 1)),
    p2: buildBucketStats('پوزیشن دوم (P2)', trades.filter((t) => t.positionNumber === 2)),
    p3: buildBucketStats('پوزیشن سوم (P3)', trades.filter((t) => t.positionNumber === 3)),
  };

  const byDirection = {
    long: buildBucketStats('معاملات لانگ (Long)', trades.filter((t) => t.direction === 'long')),
    short: buildBucketStats('معاملات شورت (Short)', trades.filter((t) => t.direction === 'short')),
  };

  const byDecisionClass = {
    A: buildBucketStats('کلاس A (اسپایک + شدوی بلند)', trades.filter((t) => t.signalCandleClass === 'A')),
    B: buildBucketStats('کلاس B (اسپایک + شدوی کوتاه)', trades.filter((t) => t.signalCandleClass === 'B')),
    C: buildBucketStats('کلاس C (کندل معمولی)', trades.filter((t) => t.signalCandleClass === 'C')),
  };

  // Monthly / Period Breakdown
  const periodMap = new Map<
    string,
    {
      startTimeMs: number;
      endTimeMs: number;
      cycles: StrategyCycle[];
      trades: StrategyTrade[];
      equityPoints: EquityPoint[];
    }
  >();

  const ensurePeriod = (key: string, timeMs: number) => {
    let bucket = periodMap.get(key);
    if (!bucket) {
      bucket = {
        startTimeMs: timeMs,
        endTimeMs: timeMs,
        cycles: [],
        trades: [],
        equityPoints: [],
      };
      periodMap.set(key, bucket);
    } else {
      if (timeMs < bucket.startTimeMs) bucket.startTimeMs = timeMs;
      if (timeMs > bucket.endTimeMs) bucket.endTimeMs = timeMs;
    }
    return bucket;
  };

  for (const pt of equityCurve) {
    ensurePeriod(getMonthKeyUTC(pt.timeMs), pt.timeMs).equityPoints.push(pt);
  }
  for (const c of cycles) {
    ensurePeriod(getMonthKeyUTC(c.trend.endTimeMs), c.trend.endTimeMs).cycles.push(c);
  }
  for (const t of closedTrades) {
    const tTime = t.exitTimeMs ?? t.entryTimeMs;
    ensurePeriod(getMonthKeyUTC(tTime), tTime).trades.push(t);
  }

  const byPeriod: PeriodPerformanceStats[] = [...periodMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([periodKey, p]) => {
      let gp = 0;
      let gl = 0;
      let w = 0;
      for (const t of p.trades) {
        if (t.netPnl > 0) {
          w++;
          gp += t.netPnl;
        } else if (t.netPnl < 0) {
          gl += Math.abs(t.netPnl);
        }
      }
      const startEq =
        p.equityPoints.length > 0 ? p.equityPoints[0].equity : initialCapital;
      const net = gp - gl;
      let maxDd = 0;
      let localPeak = startEq;
      for (const pt of p.equityPoints) {
        if (pt.equity > localPeak) localPeak = pt.equity;
        const dd = localPeak > 0 ? ((localPeak - pt.equity) / localPeak) * 100 : 0;
        if (dd > maxDd) maxDd = dd;
      }

      return {
        periodKey,
        startTimeMs: p.startTimeMs,
        endTimeMs: p.endTimeMs,
        trendsCount: p.cycles.length,
        cyclesCount: p.cycles.length,
        tpCyclesCount: p.cycles.filter((c) => c.endReason === 'tp_hit').length,
        tradesCount: p.trades.length,
        wins: w,
        winRate: p.trades.length > 0 ? (w / p.trades.length) * 100 : 0,
        netPnl: net,
        returnPercent: startEq > 0 ? (net / startEq) * 100 : 0,
        maxDrawdownPercent: maxDd,
        profitFactor: gl > 0 ? gp / gl : gp > 0 ? Infinity : 0,
      };
    });

  return {
    initialCapital,
    finalEquity,
    netProfit,
    netProfitPercent,
    grossProfit,
    grossLoss,
    profitFactor,
    expectancyPerTrade,
    payoffRatio,
    maxDrawdownValue,
    maxDrawdownPercent,
    maxDrawdownDurationBars,
    returnOverMaxDrawdown,
    totalCommission,
    avgHoldingBars,
    maxConsecutiveWins,
    maxConsecutiveLosses,

    totalTrends,
    bullishTrends,
    bearishTrends,
    avgTrendLengthBars: totalTrends > 0 ? sumL / totalTrends : 0,
    avgTrendMovePercent: totalTrends > 0 ? sumD / totalTrends : 0,
    avgTrendRangeR: totalTrends > 0 ? sumR / totalTrends : 0,

    totalCycles: cycles.length,
    cyclesWithTrades,
    cyclesEndedByTp,
    cyclesEndedByTpP1,
    cyclesEndedByTpP2,
    cyclesEndedByTpP3,
    cyclesEndedBy3Sl,
    cyclesEndedByTimeExpired,
    cyclesEndedByReversal,
    cyclesOpenAtEnd,
    cycleSuccessRate:
      completedCyclesCount > 0 ? (cyclesEndedByTp / completedCyclesCount) * 100 : 0,

    totalClosedTrades: orderedClosed.length,
    openTradesCount,
    winningTrades,
    losingTrades,
    reversedTradesCount,
    ambiguousBarTradesCount,
    winRate,
    avgWin,
    avgLoss,

    byPositionSlot,
    byDirection,
    byDecisionClass,
    byPeriod,
  };
}
