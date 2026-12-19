import type { Candle, DatasetDataTier, ExchangeId, MarketType, TimeframeId } from '../../types/market';
import type {
  FundingScenarioEntry,
  R7AFilterFeature,
  R7AResult,
  R7BCustomExitSpec,
  R7BResult,
  R7BVariantResult,
  ResearchDecisionLabel,
  ResearchFailureReason,
  SplitSegment,
} from '../../types/research';
import type { BacktestAccountConfig, StrategyTrade } from '../../types/strategy';
import { computeSupplementaryFieldsSummary, getTimeframeMs } from '../timeframes';
import { executeRegisteredStrategy } from '../strategies/registry';
import { DEFAULT_ACCOUNT_CONFIG } from '../strategies/trendStagedStrategy';
import {
  computeClv,
  computePathEfficiency,
  computePriorWindowMedian,
  computePriorWindowPercentileRank,
  computeTakerImbalance,
  computeWilderAtr,
  type UsableFloatArray,
} from './features';

const FUNDING_RATES_PER_8H_PCT = [0, 0.01, -0.01, 0.03] as const;

export function buildFundingSensitivityTable(
  trades: Array<{
    notionalValue: number;
    holdingBars: number;
    netPnlValue: number;
    direction: 'long' | 'short';
  }>,
  timeframe: TimeframeId,
  initialCapital: number
): FundingScenarioEntry[] {
  const tfHours = getTimeframeMs(timeframe) / 3_600_000;
  const totalNetPnl = trades.reduce((acc, t) => acc + t.netPnlValue, 0);

  return FUNDING_RATES_PER_8H_PCT.map((ratePct) => {
    // Positive funding rate: longs pay, shorts receive.
    let fundingImpactValue = 0;
    for (const t of trades) {
      const holdHours = Math.max(0, t.holdingBars) * tfHours;
      const intervals = holdHours / 8;
      const paymentSign = t.direction === 'long' ? -1 : 1;
      fundingImpactValue += paymentSign * t.notionalValue * (ratePct / 100) * intervals;
    }
    const netAfter = totalNetPnl + fundingImpactValue;
    const cap = Math.max(1, initialCapital);
    return {
      ratePer8hPct: ratePct,
      label:
        ratePct === 0
          ? '0.00% / 8h (پایه بدون فاندینگ)'
          : `${ratePct > 0 ? '+' : ''}${ratePct.toFixed(2)}% / 8h (سناریوی حساسیت)`,
      totalFundingImpactPct: Number(((fundingImpactValue / cap) * 100).toFixed(4)),
      totalFundingImpactValue: Number(fundingImpactValue.toFixed(2)),
      netPnlValueAfterFunding: Number(netAfter.toFixed(2)),
      netReturnPctAfterFunding: Number(((netAfter / cap) * 100).toFixed(4)),
    };
  });
}

function getClosedTrades(
  strategyId: 'trend_staged_v1' | 'fake_breakout_v1',
  datasetId: string,
  symbol: string,
  exchange: ExchangeId,
  marketType: MarketType,
  timeframe: TimeframeId,
  candles: Candle[],
  params: Record<string, unknown>,
  account: BacktestAccountConfig
): StrategyTrade[] {
  const result = executeRegisteredStrategy({
    strategyId,
    datasetId,
    symbol,
    exchange,
    marketType,
    timeframe,
    candles,
    params,
    account,
  });
  return result.trades.filter((t) => t.exitReason !== 'open' && Number.isFinite(t.netPnl));
}

function round(val: number, digits = 2): number {
  return Number.isFinite(val) ? Number(val.toFixed(digits)) : 0;
}

export interface RunR7AParams {
  strategyId: 'trend_staged_v1' | 'fake_breakout_v1';
  datasetId: string;
  symbol: string;
  exchange: ExchangeId;
  marketType: MarketType;
  timeframe: TimeframeId;
  splitSegment: SplitSegment;
  dataTier: DatasetDataTier;
  candles: Candle[];
  feature: R7AFilterFeature;
  operator?: 'lte' | 'gte';
  threshold?: number;
  strategyParams?: Record<string, unknown>;
  account?: BacktestAccountConfig;
}

/**
 * R7-A: Post-filter diagnostic on existing baseline strategy trades.
 * Uses STRICTLY causal bar `entryBarIdx - 1` (the last closed candle BEFORE entry!).
 * NEVER modifies trend_staged_v1 or fake_breakout_v1 logic.
 */
export function runR7ANoTradeFilter(params: RunR7AParams): R7AResult {
  const account = params.account ?? DEFAULT_ACCOUNT_CONFIG;
  const closedTrades = getClosedTrades(
    params.strategyId,
    params.datasetId,
    params.symbol,
    params.exchange,
    params.marketType,
    params.timeframe,
    params.candles,
    params.strategyParams ?? {},
    account
  );

  const atr8 = computeWilderAtr(params.candles, 8);
  const atr48 = computeWilderAtr(params.candles, 48);
  const supp = computeSupplementaryFieldsSummary(params.candles);
  const hasNativeTrades = supp.tradesCount.status === 'native';
  const activitySeries: UsableFloatArray = params.candles.map((c) =>
    hasNativeTrades ? (c.tradesCount as number) : c.volume
  );

  // Strict null-guard for native order-flow filter: NEVER substitute CLV!
  if (
    params.feature === 'takerImbalance' &&
    (supp.quoteVolume.status !== 'native' || supp.takerBuyQuoteVolume.status !== 'native')
  ) {
    const missingBoth =
      supp.quoteVolume.status === 'missing' || supp.takerBuyQuoteVolume.status === 'missing';
    return {
      familyId: 'R7A_notrade_filter',
      strategyId: params.strategyId,
      timeframe: params.timeframe,
      splitSegment: params.splitSegment,
      feature: params.feature,
      featureLabel: 'عدم‌تعادل خرید/فروش تیکر (بومی) [پیش از ورود]',
      operator: params.operator ?? 'lte',
      threshold: params.threshold ?? -0.2,
      proxyNote: null,
      initialTradesCount: closedTrades.length,
      removedTradesCount: 0,
      keptTradesCount: closedTrades.length,
      initialNetPnlValue: round(closedTrades.reduce((a, b) => a + b.netPnl, 0), 2),
      removedNetPnlValue: 0,
      keptNetPnlValue: round(closedTrades.reduce((a, b) => a + b.netPnl, 0), 2),
      netImprovementValue: 0,
      initialWinRatePct: 0,
      keptWinRatePct: 0,
      missedProfitableTradesCount: 0,
      missedProfitablePnlValue: 0,
      avoidedLossTradesCount: 0,
      avoidedLossPnlValue: 0,
      fundingSensitivity: [],
      warnings: [
        'فیلتر takerImbalance مسدود شد: فیلدهای بومی quoteVolume و takerBuyQuoteVolume کامل نیستند. جایگزینی با CLV مجاز نیست.',
      ],
      decision: 'BLOCKED',
      failureReasons: [missingBoth ? 'missing_orderflow_fields' : 'partial_orderflow_fields'],
    };
  }

  let proxyNote: string | null = null;
  let featureLabel = '';
  let defaultOp: 'lte' | 'gte' = 'lte';
  let defaultThr = 0.75;

  if (params.feature === 'volTermRatio') {
    featureLabel = 'نسبت فشردگی نوسان ATR(8)/ATR(48) [پیش از ورود]';
    defaultOp = 'lte';
    defaultThr = 0.75;
  } else if (params.feature === 'atrPercentile') {
    featureLabel = 'صدک نوسان ATR(48) در ۹۶ کندل گذشته [پیش از ورود]';
    defaultOp = 'lte';
    defaultThr = 0.2;
  } else if (params.feature === 'takerImbalance') {
    featureLabel = 'عدم‌تعادل خرید/فروش تیکر بومی [-1..+1] [پیش از ورود]';
    defaultOp = 'lte';
    defaultThr = -0.25;
  } else if (params.feature === 'pathEfficiency') {
    featureLabel = 'کارایی مسیر Kaufman ER(12) [پیش از ورود]';
    defaultOp = 'lte';
    defaultThr = 0.25;
  } else if (params.feature === 'clv') {
    featureLabel = 'موقعیت کلوز CLV [-1..+1] [پیش از ورود]';
    defaultOp = 'lte';
    defaultThr = -0.3;
  } else if (params.feature === 'shockBodyAtr') {
    featureLabel = 'نسبت اندازه بدنه کندل |Body|/ATR(48) [پیش از ورود]';
    defaultOp = 'gte';
    defaultThr = 2.5;
  } else {
    featureLabel = hasNativeTrades
      ? 'نسبت فعالیت tradesCount به میانه ۹۶ کندل گذشته [پیش از ورود]'
      : 'نسبت فعالیت volume (جایگزین tradesCount) به میانه ۹۶ کندل گذشته [پیش از ورود]';
    if (!hasNativeTrades) {
      proxyNote = 'فیلد tradesCount کامل نیست؛ فیلتر فعالیت به‌طور شفاف از volume استفاده می‌کند.';
    }
    defaultOp = 'lte';
    defaultThr = 0.6;
  }

  const operator = params.operator ?? defaultOp;
  const threshold = params.threshold ?? defaultThr;

  const evalFeatureAt = (idx: number): number | null => {
    if (idx < 0 || idx >= params.candles.length) return null;
    if (params.feature === 'volTermRatio') {
      const a8 = atr8[idx];
      const a48 = atr48[idx];
      if (a8 === null || a48 === null || a48 <= 0) return null;
      return a8 / a48;
    }
    if (params.feature === 'atrPercentile') {
      return computePriorWindowPercentileRank(atr48, idx, 96, atr48[idx], 20);
    }
    if (params.feature === 'takerImbalance') {
      return computeTakerImbalance(params.candles[idx]);
    }
    if (params.feature === 'pathEfficiency') {
      return computePathEfficiency(params.candles, idx, 12);
    }
    if (params.feature === 'clv') {
      return computeClv(params.candles[idx]);
    }
    if (params.feature === 'shockBodyAtr') {
      const prevAtr = idx > 0 ? atr48[idx - 1] : null;
      if (prevAtr === null || prevAtr <= 0) return null;
      return Math.abs(params.candles[idx].close - params.candles[idx].open) / prevAtr;
    }
    const cur = activitySeries[idx];
    const med = computePriorWindowMedian(activitySeries, idx, 96, 20);
    if (cur === null || med === null || med <= 0) return null;
    return cur / med;
  };

  const kept: StrategyTrade[] = [];
  const removed: StrategyTrade[] = [];
  for (const t of closedTrades) {
    // Strictly causal: evaluate at entryBarIdx - 1 (last complete bar prior to entry fill)
    const refIdx = Math.max(0, t.entryBarIdx - 1);
    const val = evalFeatureAt(refIdx);
    const shouldRemove =
      val !== null && (operator === 'lte' ? val <= threshold : val >= threshold);
    if (shouldRemove) removed.push(t);
    else kept.push(t);
  }

  const sumPnl = (list: StrategyTrade[]) => list.reduce((a, b) => a + b.netPnl, 0);
  const winRate = (list: StrategyTrade[]) =>
    list.length > 0 ? round((list.filter((t) => t.netPnl > 0).length / list.length) * 100, 1) : 0;

  const initialNet = sumPnl(closedTrades);
  const removedNet = sumPnl(removed);
  const keptNet = sumPnl(kept);
  const netImprovement = keptNet - initialNet;

  const missedWinners = removed.filter((t) => t.netPnl > 0);
  const avoidedLosses = removed.filter((t) => t.netPnl <= 0);

  const warnings: string[] = [
    'نرخ Funding در این جدول صرفاً سناریوی حساسیت است و به‌معنی PnL واقعی تاریخی Funding نیست.',
  ];
  if (params.dataTier === 'synthetic_test') {
    warnings.push('این آزمون روی داده مصنوعی اجرا شده و برای تصمیم معاملاتی واقعی معتبر نیست.');
  }
  if (proxyNote) warnings.push(proxyNote);

  const failureReasons: ResearchFailureReason[] = [];
  if (closedTrades.length < 15) failureReasons.push('insufficient_n');
  if (params.dataTier === 'synthetic_test') failureReasons.push('synthetic_data_only');
  if (netImprovement <= 0) failureReasons.push('weak_edge_vs_control');

  let decision: ResearchDecisionLabel = 'INCONCLUSIVE';
  if (params.dataTier === 'synthetic_test' || closedTrades.length < 15 || removed.length === 0) {
    decision = 'INCONCLUSIVE';
  } else if (netImprovement > 0 && avoidedLosses.length >= missedWinners.length) {
    decision = 'PASS';
  } else if (netImprovement < 0) {
    decision = 'KILL';
  }

  const fundingSensitivity = buildFundingSensitivityTable(
    kept.map((t) => ({
      notionalValue: t.notionalValue,
      holdingBars: t.holdingBars,
      netPnlValue: t.netPnl,
      direction: t.direction,
    })),
    params.timeframe,
    account.initialCapital
  );

  return {
    familyId: 'R7A_notrade_filter',
    strategyId: params.strategyId,
    timeframe: params.timeframe,
    splitSegment: params.splitSegment,
    feature: params.feature,
    featureLabel,
    operator,
    threshold,
    proxyNote,
    initialTradesCount: closedTrades.length,
    removedTradesCount: removed.length,
    keptTradesCount: kept.length,
    initialNetPnlValue: round(initialNet, 2),
    removedNetPnlValue: round(removedNet, 2),
    keptNetPnlValue: round(keptNet, 2),
    netImprovementValue: round(netImprovement, 2),
    initialWinRatePct: winRate(closedTrades),
    keptWinRatePct: winRate(kept),
    missedProfitableTradesCount: missedWinners.length,
    missedProfitablePnlValue: round(sumPnl(missedWinners), 2),
    avoidedLossTradesCount: avoidedLosses.length,
    avoidedLossPnlValue: round(sumPnl(avoidedLosses), 2),
    fundingSensitivity,
    warnings,
    decision,
    failureReasons,
  };
}

export interface RunR7BParams {
  strategyId: 'trend_staged_v1' | 'fake_breakout_v1';
  datasetId: string;
  symbol: string;
  exchange: ExchangeId;
  marketType: MarketType;
  timeframe: TimeframeId;
  splitSegment: SplitSegment;
  dataTier: DatasetDataTier;
  candles: Candle[];
  strategyParams?: Record<string, unknown>;
  account?: BacktestAccountConfig;
  customExits?: R7BCustomExitSpec[];
}

interface CounterfactualSpec {
  id: string;
  label: string;
  summary: string;
  kind: 'time_stop' | 'atr_brackets';
  maxHoldBars?: number;
  tpAtrMult?: number;
  slAtrMult?: number;
}

/**
 * R7-B: Counterfactual Diagnostic Exit Evaluation on baseline trade list.
 * Explicitly NOT a full execution backtest — does not re-simulate cycle chaining,
 * pyramiding, or portfolio margin interactions. Ambiguous TP+SL bars are ALWAYS
 * resolved conservatively in favor of SL and counted explicitly.
 */
export function runR7BExitDiagnostic(params: RunR7BParams): R7BResult {
  const account = params.account ?? DEFAULT_ACCOUNT_CONFIG;
  const closedTrades = getClosedTrades(
    params.strategyId,
    params.datasetId,
    params.symbol,
    params.exchange,
    params.marketType,
    params.timeframe,
    params.candles,
    params.strategyParams ?? {},
    account
  );
  const atr48 = computeWilderAtr(params.candles, 48);
  const roundTripCostRate = (account.commissionPct * 2 + account.slippagePct * 2) / 100;

  const defaultSpecs: CounterfactualSpec[] = [
    {
      id: 'ts_12',
      label: 'خروج زمانی ۱۲ کندله',
      summary: 'حفظ TP/SL اصلی + بستن اجباری روی کلوز کندل ۱۲ پس از ورود',
      kind: 'time_stop',
      maxHoldBars: 12,
    },
    {
      id: 'ts_24',
      label: 'خروج زمانی ۲۴ کندله',
      summary: 'حفظ TP/SL اصلی + بستن اجباری روی کلوز کندل ۲۴ پس از ورود',
      kind: 'time_stop',
      maxHoldBars: 24,
    },
    {
      id: 'atr_2_1',
      label: 'TP/SL پویا (2×ATR / 1×ATR)',
      summary: 'جایگزینی TP و SL با 2×ATR(48) و 1×ATR(48) ثبت‌شده پیش از ورود',
      kind: 'atr_brackets',
      tpAtrMult: 2,
      slAtrMult: 1,
    },
    {
      id: 'atr_3_1.5',
      label: 'TP/SL پویا (3×ATR / 1.5×ATR)',
      summary: 'جایگزینی TP و SL با 3×ATR(48) و 1.5×ATR(48) ثبت‌شده پیش از ورود',
      kind: 'atr_brackets',
      tpAtrMult: 3,
      slAtrMult: 1.5,
    },
  ];

  const customMapped: CounterfactualSpec[] = (params.customExits ?? [])
    .slice(0, 4)
    .filter((x) => x && (x.kind === 'time_stop' || x.kind === 'atr_brackets'))
    .map((x, idx) =>
      x.kind === 'time_stop'
        ? {
            id: x.id || `custom_ts_${idx}`,
            label: x.label || `خروج زمانی سفارشی (${Math.max(2, Math.trunc(x.maxHoldBars ?? 16))} کندل)`,
            summary: `حفظ TP/SL اصلی + بستن اجباری روی کلوز کندل ${Math.max(2, Math.trunc(x.maxHoldBars ?? 16))} پس از ورود`,
            kind: 'time_stop',
            maxHoldBars: Math.max(2, Math.min(200, Math.trunc(x.maxHoldBars ?? 16))),
          }
        : {
            id: x.id || `custom_atr_${idx}`,
            label:
              x.label ||
              `TP/SL سفارشی (${Number(x.tpAtrMult ?? 2.5).toFixed(1)}× / ${Number(x.slAtrMult ?? 1.2).toFixed(1)}× ATR)`,
            summary: `جایگزینی TP/SL با ${Number(x.tpAtrMult ?? 2.5).toFixed(1)}×ATR(48) و ${Number(x.slAtrMult ?? 1.2).toFixed(1)}×ATR(48) پیش از ورود`,
            kind: 'atr_brackets',
            tpAtrMult: Math.max(0.5, Math.min(10, Number(x.tpAtrMult ?? 2.5))),
            slAtrMult: Math.max(0.3, Math.min(6, Number(x.slAtrMult ?? 1.2))),
          }
    );

  const specs: CounterfactualSpec[] = [...defaultSpecs, ...customMapped];

  const computeTradeR = (trade: StrategyTrade, netPnl: number): number => {
    const riskDist = Math.abs(trade.entryPrice - trade.slPrice);
    const riskDollar = riskDist * trade.qty;
    if (!Number.isFinite(riskDollar) || riskDollar <= 0) return 0;
    return netPnl / riskDollar;
  };

  let totalAmbiguous = 0;
  const variants: R7BVariantResult[] = specs.map((spec) => {
    let baselineTotalR = 0;
    let cfTotalR = 0;
    let baselineNetTotal = 0;
    let cfNetTotal = 0;
    let ambiguousBarsCount = 0;
    let holdBaseSum = 0;
    let holdCfSum = 0;
    const cfForFunding: Array<{
      notionalValue: number;
      holdingBars: number;
      netPnlValue: number;
      direction: 'long' | 'short';
    }> = [];

    for (const t of closedTrades) {
      baselineNetTotal += t.netPnl;
      baselineTotalR += computeTradeR(t, t.netPnl);
      holdBaseSum += t.holdingBars;

      const atrRef = atr48[Math.max(0, t.entryBarIdx - 1)];
      let tp = t.tpPrice;
      let sl = t.slPrice;
      if (spec.kind === 'atr_brackets' && atrRef !== null && atrRef > 0) {
        if (t.direction === 'long') {
          tp = t.entryPrice + (spec.tpAtrMult ?? 2) * atrRef;
          sl = t.entryPrice - (spec.slAtrMult ?? 1) * atrRef;
        } else {
          tp = t.entryPrice - (spec.tpAtrMult ?? 2) * atrRef;
          sl = t.entryPrice + (spec.slAtrMult ?? 1) * atrRef;
        }
      }

      const maxIdx =
        spec.kind === 'time_stop'
          ? Math.min(params.candles.length - 1, t.entryBarIdx + (spec.maxHoldBars ?? 12))
          : Math.min(params.candles.length - 1, t.entryBarIdx + 200);

      let exitPrice = params.candles[maxIdx]?.close ?? t.exitPrice ?? t.entryPrice;
      let exitIdx = maxIdx;

      for (let i = t.entryBarIdx + 1; i <= maxIdx; i++) {
        const bar = params.candles[i];
        const hitTp = t.direction === 'long' ? bar.high >= tp : bar.low <= tp;
        const hitSl = t.direction === 'long' ? bar.low <= sl : bar.high >= sl;
        if (hitTp && hitSl) {
          ambiguousBarsCount++;
          // Conservative SL priority on ambiguous same-bar touches
          exitPrice = sl;
          exitIdx = i;
          break;
        }
        if (hitSl) {
          exitPrice = sl;
          exitIdx = i;
          break;
        }
        if (hitTp) {
          exitPrice = tp;
          exitIdx = i;
          break;
        }
      }

      const grossCf =
        t.direction === 'long'
          ? (exitPrice - t.entryPrice) * t.qty
          : (t.entryPrice - exitPrice) * t.qty;
      const costCf = t.notionalValue * roundTripCostRate;
      const netCf = grossCf - costCf;
      const holdCf = Math.max(1, exitIdx - t.entryBarIdx);

      cfNetTotal += netCf;
      cfTotalR += computeTradeR(t, netCf);
      holdCfSum += holdCf;
      cfForFunding.push({
        notionalValue: t.notionalValue,
        holdingBars: holdCf,
        netPnlValue: netCf,
        direction: t.direction,
      });
    }

    totalAmbiguous += ambiguousBarsCount;
    const count = Math.max(1, closedTrades.length);
    return {
      variantId: spec.id,
      label: spec.label,
      exitRuleSummary: spec.summary,
      tradesEvaluated: closedTrades.length,
      ambiguousBarsCount,
      baselineTotalR: round(baselineTotalR, 2),
      counterfactualTotalR: round(cfTotalR, 2),
      deltaTotalR: round(cfTotalR - baselineTotalR, 2),
      baselineNetPnlValue: round(baselineNetTotal, 2),
      counterfactualNetPnlValue: round(cfNetTotal, 2),
      deltaNetPnlValue: round(cfNetTotal - baselineNetTotal, 2),
      avgHoldBarsBaseline: round(holdBaseSum / count, 1),
      avgHoldBarsCounterfactual: round(holdCfSum / count, 1),
      fundingSensitivity: buildFundingSensitivityTable(cfForFunding, params.timeframe, account.initialCapital),
    };
  });

  const bestDelta = Math.max(...variants.map((v) => v.deltaNetPnlValue), -Infinity);
  const failureReasons: ResearchFailureReason[] = [];
  if (closedTrades.length < 15) failureReasons.push('insufficient_n');
  if (params.dataTier === 'synthetic_test') failureReasons.push('synthetic_data_only');
  if (bestDelta <= 0) failureReasons.push('weak_edge_vs_control');

  let decision: ResearchDecisionLabel = 'INCONCLUSIVE';
  if (params.dataTier === 'synthetic_test' || closedTrades.length < 15) {
    decision = 'INCONCLUSIVE';
  } else if (bestDelta > 0) {
    decision = 'INCONCLUSIVE'; // Never auto-PASS from diagnostic counterfactual without full backtest!
  } else {
    decision = 'KILL';
  }

  return {
    familyId: 'R7B_exit_diagnostic',
    banner: 'ارزیابی تشخیصی خلاف‌واقع خروج — نه بک‌تست کامل',
    strategyId: params.strategyId,
    timeframe: params.timeframe,
    splitSegment: params.splitSegment,
    totalTradesEvaluated: closedTrades.length,
    totalAmbiguousBarsResolvedSl: totalAmbiguous,
    variants,
    warnings: [
      'ارزیابی تشخیصی خلاف‌واقع خروج — نه بک‌تست کامل: تعامل چرخه‌ها، ورودهای پله‌ای (P2/P3) و تغییر همپوشانی معاملات در این مقایسه شبیه‌سازی نشده است.',
      'تمام کندل‌های مبهم (برخورد همزمان TP و SL در یک کندل) به‌صورت محافظه‌کارانه با اولویت SL محاسبه و شمارش شده‌اند.',
      'نرخ Funding در جدول صرفاً سناریوی حساسیت است و به‌معنی PnL واقعی تاریخی Funding نیست.',
    ],
    decision,
    failureReasons,
  };
}
