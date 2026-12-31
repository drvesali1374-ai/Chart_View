import type { Candle, MarketType, TimeframeId } from '../../../types/market';
import type { AdaptivePoolStrategyMeta } from '../../../types/adaptive';
import type { PromotedStrategy } from '../../../types/discovery';
import type {
  BacktestAccountConfig,
  EquityPoint,
  StrategyBacktestResult,
  StrategyCycle,
  StrategyTrade,
} from '../../../types/strategy';
import { computeStrategyAnalytics } from '../../strategies/analytics';
import { executeRegisteredStrategy, getStrategyDefinition } from '../../strategies/registry';
import { getPromotedStrategyId } from '../../strategies/promotedAdapter';

export const BENCHMARK_STRATEGY_IDS = new Set([
  'adaptive_donchian_v1',
  'adaptive_mean_reversion_v1',
]);

export const BUILTIN_ADAPTIVE_POOL_METAS: AdaptivePoolStrategyMeta[] = [
  {
    strategyId: 'trend_staged_v1',
    strategyName: 'روند مرحله‌ای (Trend Staged)',
    family: 'trend_staged',
    archetypeLabelFa: 'روندگیر چندمرحله‌ای با شکست پیوسته',
    regimeAffinity: {
      quiet_trend: 0.92,
      strong_volatile_trend: 0.85,
      calm_range: 0.24,
      choppy_high_vol: 0.30,
      transition_uncertainty: 0.35,
    },
    transitionVulnerability: 0.62,
    feeBpsPerSide: 4,
    slippageBpsPerSide: 2,
  },
  {
    strategyId: 'fake_breakout_v1',
    strategyName: 'فیک بریک‌اوت (Fake Breakout)',
    family: 'fake_breakout',
    archetypeLabelFa: 'بازگشت از شکست جعلی سطوح کلیدی',
    regimeAffinity: {
      quiet_trend: 0.32,
      strong_volatile_trend: 0.38,
      calm_range: 0.90,
      choppy_high_vol: 0.72,
      transition_uncertainty: 0.48,
    },
    transitionVulnerability: 0.48,
    feeBpsPerSide: 4,
    slippageBpsPerSide: 2,
  },
  {
    strategyId: 'adaptive_donchian_v1',
    strategyName: 'بریک‌اوت دونچیان (Donchian Baseline)',
    family: 'donchian_breakout',
    archetypeLabelFa: 'شکست کانال ۲۰ کندلی + حد ضرر ATR',
    regimeAffinity: {
      quiet_trend: 0.80,
      strong_volatile_trend: 0.95,
      calm_range: 0.18,
      choppy_high_vol: 0.28,
      transition_uncertainty: 0.42,
    },
    transitionVulnerability: 0.55,
    feeBpsPerSide: 4,
    slippageBpsPerSide: 2,
  },
  {
    strategyId: 'adaptive_mean_reversion_v1',
    strategyName: 'بازگشت به میانگین (Mean Reversion Baseline)',
    family: 'mean_reversion',
    archetypeLabelFa: 'اشباع Z-Score/RSI در بازار رنج آرام',
    regimeAffinity: {
      quiet_trend: 0.26,
      strong_volatile_trend: 0.16,
      calm_range: 0.94,
      choppy_high_vol: 0.58,
      transition_uncertainty: 0.30,
    },
    transitionVulnerability: 0.74,
    feeBpsPerSide: 4,
    slippageBpsPerSide: 2,
  },
];

export function resolveAdaptivePoolMetas(
  enabledStrategyIds: string[],
  promotedStrategies: PromotedStrategy[] = [],
  feeBpsPerSide = 4,
  slippageBpsPerSide = 2
): AdaptivePoolStrategyMeta[] {
  const metas = new Map<string, AdaptivePoolStrategyMeta>();
  for (const m of BUILTIN_ADAPTIVE_POOL_METAS) {
    metas.set(m.strategyId, { ...m, feeBpsPerSide, slippageBpsPerSide });
  }

  for (const p of promotedStrategies) {
    if (p.status === 'archived') continue;
    const sid = getPromotedStrategyId(p.id);
    const isTrend =
      p.archetype === 'trend_continuation' ||
      p.archetype === 'breakout_expansion' ||
      p.archetype === 'volatility_squeeze_release';
    const isReversion =
      p.archetype === 'failed_breakout_reversion' ||
      p.archetype === 'mean_reversion_zscore' ||
      p.archetype === 'wick_rejection_reversal';

    metas.set(sid, {
      strategyId: sid,
      strategyName: `[ارتقایافته] ${p.name}`,
      family: 'promoted',
      archetypeLabelFa: p.archetype,
      regimeAffinity: isTrend
        ? {
            quiet_trend: 0.88,
            strong_volatile_trend: 0.84,
            calm_range: 0.28,
            choppy_high_vol: 0.34,
            transition_uncertainty: 0.38,
          }
        : isReversion
          ? {
              quiet_trend: 0.30,
              strong_volatile_trend: 0.24,
              calm_range: 0.88,
              choppy_high_vol: 0.70,
              transition_uncertainty: 0.42,
            }
          : {
              quiet_trend: 0.65,
              strong_volatile_trend: 0.62,
              calm_range: 0.65,
              choppy_high_vol: 0.55,
              transition_uncertainty: 0.44,
            },
      transitionVulnerability: isReversion ? 0.58 : 0.54,
      feeBpsPerSide,
      slippageBpsPerSide,
    });
  }

  const ordered: AdaptivePoolStrategyMeta[] = [];
  for (const id of enabledStrategyIds) {
    const found = metas.get(id);
    if (found) ordered.push(found);
  }
  return ordered.length > 0 ? ordered : Array.from(metas.values()).slice(0, 4);
}

function computeWilderAtrArray(candles: Candle[], period = 14): number[] {
  const n = candles.length;
  const atr = new Array<number>(n).fill(0);
  if (n === 0) return atr;
  const tr = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const prevClose = i > 0 ? candles[i - 1].close : c.open;
    tr[i] = Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
    if (i < period) {
      atr[i] = tr.slice(0, i + 1).reduce((s, v) => s + v, 0) / (i + 1);
    } else {
      atr[i] = (atr[i - 1] * (period - 1) + tr[i]) / period;
    }
  }
  return atr;
}

function computeEmaArray(candles: Candle[], period: number): number[] {
  const n = candles.length;
  const ema = new Array<number>(n).fill(0);
  if (n === 0) return ema;
  const k = 2 / (period + 1);
  ema[0] = candles[0].close;
  for (let i = 1; i < n; i++) {
    ema[i] = candles[i].close * k + ema[i - 1] * (1 - k);
  }
  return ema;
}

function computeRsiArray(candles: Candle[], period = 14): number[] {
  const n = candles.length;
  const rsi = new Array<number>(n).fill(50);
  if (n < period + 2) return rsi;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const chg = candles[i].close - candles[i - 1].close;
    if (chg > 0) avgGain += chg;
    else avgLoss += -chg;
  }
  avgGain /= period;
  avgLoss /= period;
  rsi[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < n; i++) {
    const chg = candles[i].close - candles[i - 1].close;
    const g = chg > 0 ? chg : 0;
    const l = chg < 0 ? -chg : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    rsi[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return rsi;
}

interface BenchmarkSpecConfig {
  id: 'adaptive_donchian_v1' | 'adaptive_mean_reversion_v1';
  name: string;
}

function runCausalBenchmarkStrategy(
  cfg: BenchmarkSpecConfig,
  input: {
    datasetId: string;
    symbol: string;
    exchange: string;
    marketType: MarketType;
    timeframe: TimeframeId;
    candles: Candle[];
    account: BacktestAccountConfig;
  }
): StrategyBacktestResult {
  const t0 = performance.now();
  const candles = input.candles.filter((c) => c.status !== 'forming');
  const n = candles.length;
  const atr = computeWilderAtrArray(candles, 14);
  const emaFast = computeEmaArray(candles, 16);
  const emaSlow = computeEmaArray(candles, 48);
  const rsi = computeRsiArray(candles, 14);

  const feeRate = input.account.commissionPct / 100;
  const slipRate = input.account.slippagePct / 100;
  let equity = input.account.initialCapital;
  let peakEquity = equity;

  const trades: StrategyTrade[] = [];
  const equityCurve: EquityPoint[] = [];

  let posDir: 'long' | 'short' | null = null;
  let entryIdx = -1;
  let signalIdx = -1;
  let entryPrice = 0;
  let qty = 0;
  let notional = 0;
  let tpPrice = 0;
  let slPrice = 0;
  let peakPriceSinceEntry = 0;
  let troughPriceSinceEntry = 0;
  let entryCommission = 0;
  let equityAtEntry = equity;
  let pendingSignal: 'long' | 'short' | null = null;
  let cooldown = 0;
  let tradeSeq = 0;

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const barAtr = Math.max(c.close * 0.002, atr[i] || c.close * 0.005);

    // 1. Execute queued causal signal at OPEN of bar i
    if (pendingSignal && !posDir) {
      const dir = pendingSignal;
      const fillPrice = dir === 'long' ? c.open * (1 + slipRate) : c.open * (1 - slipRate);
      const slDist = cfg.id === 'adaptive_donchian_v1' ? barAtr * 1.9 : barAtr * 1.45;
      const tpDist = cfg.id === 'adaptive_donchian_v1' ? barAtr * 3.4 : barAtr * 1.95;

      // 1% equity risk per trade capped at 45% equity notional
      const riskUsd = equity * 0.01;
      const rawQty = riskUsd / Math.max(1e-8, slDist);
      const maxNotional = equity * 0.45;
      qty = Math.min(rawQty, maxNotional / Math.max(1e-8, fillPrice));
      notional = qty * fillPrice;

      if (qty > 0 && notional > 5) {
        posDir = dir;
        entryIdx = i;
        signalIdx = Math.max(0, i - 1);
        entryPrice = fillPrice;
        slPrice = dir === 'long' ? fillPrice - slDist : fillPrice + slDist;
        tpPrice = dir === 'long' ? fillPrice + tpDist : fillPrice - tpDist;
        peakPriceSinceEntry = c.high;
        troughPriceSinceEntry = c.low;
        entryCommission = notional * feeRate;
        equity -= entryCommission;
        equityAtEntry = equity;
      }
      pendingSignal = null;
    }

    // 2. Manage active position within bar i
    if (posDir) {
      const isLong = posDir === 'long';
      if (i > entryIdx) {
        if (isLong) peakPriceSinceEntry = Math.max(peakPriceSinceEntry, c.high);
        else troughPriceSinceEntry = Math.min(troughPriceSinceEntry, c.low);

        // Gentle ATR trailing for Donchian after 1.5*ATR move
        if (cfg.id === 'adaptive_donchian_v1') {
          if (isLong && peakPriceSinceEntry - entryPrice >= barAtr * 1.6) {
            slPrice = Math.max(slPrice, peakPriceSinceEntry - barAtr * 1.7);
          } else if (!isLong && entryPrice - troughPriceSinceEntry >= barAtr * 1.6) {
            slPrice = Math.min(slPrice, troughPriceSinceEntry + barAtr * 1.7);
          }
        }
      }

      const hitSl = isLong ? c.low <= slPrice : c.high >= slPrice;
      const hitTp = isLong ? c.high >= tpPrice : c.low <= tpPrice;
      const heldBars = i - entryIdx;
      const timeExit = heldBars >= (cfg.id === 'adaptive_donchian_v1' ? 56 : 22);

      let exitPrice: number | null = null;
      let exitReason: StrategyTrade['exitReason'] | null = null;
      if (hitSl && hitTp) {
        // Conservative ambiguous resolution: SL first
        exitPrice = isLong ? slPrice * (1 - slipRate) : slPrice * (1 + slipRate);
        exitReason = 'sl';
      } else if (hitSl) {
        exitPrice = isLong ? slPrice * (1 - slipRate) : slPrice * (1 + slipRate);
        exitReason = 'sl';
      } else if (hitTp) {
        exitPrice = isLong ? tpPrice * (1 - slipRate) : tpPrice * (1 + slipRate);
        exitReason = 'tp';
      } else if (timeExit) {
        exitPrice = isLong ? c.close * (1 - slipRate) : c.close * (1 + slipRate);
        exitReason = 'aux_fake_breakout';
      }

      if (exitPrice !== null && exitReason !== null) {
        const grossPnl = isLong ? (exitPrice - entryPrice) * qty : (entryPrice - exitPrice) * qty;
        const exitFee = qty * exitPrice * feeRate;
        const totalFee = entryCommission + exitFee;
        const netPnl = grossPnl - totalFee;
        equity = equityAtEntry + grossPnl - exitFee;
        tradeSeq++;
        trades.push({
          id: `${cfg.id}_tr_${tradeSeq}`,
          cycleId: `${cfg.id}_cyc_${tradeSeq}`,
          cycleNumber: tradeSeq,
          positionNumber: 1,
          direction: posDir,
          signalBarIdx: signalIdx,
          signalTimeMs: candles[signalIdx]?.closeTime ?? c.openTime,
          signalPrice: candles[signalIdx]?.close ?? entryPrice,
          signalCandleClass: 'C',
          entryBarIdx: entryIdx,
          entryTimeMs: candles[entryIdx].openTime,
          entryPrice,
          qty,
          notionalValue: notional,
          equityAtDecision: equityAtEntry,
          sizePct: (notional / Math.max(1, equityAtEntry)) * 100,
          tpPrice,
          slPrice,
          tpSource: 'atr_mult',
          slSource: 'atr_mult',
          entryTriggerReason: 'initial_signal',
          exitBarIdx: i,
          exitTimeMs: c.closeTime,
          exitPrice,
          exitReason,
          grossPnl,
          commissionPaid: totalFee,
          netPnl,
          pnlPercentOnNotional: notional > 0 ? (netPnl / notional) * 100 : 0,
          pnlPercentOnEquity: equityAtEntry > 0 ? (netPnl / equityAtEntry) * 100 : 0,
          holdingBars: Math.max(1, heldBars),
          bothTargetsTouchedOnBar: hitSl && hitTp,
        });
        posDir = null;
        cooldown = 2;
      }
    }

    // 3. Evaluate causal signal at CLOSE of bar i -> queued for bar i+1 OPEN
    if (!posDir && i >= 50 && i < n - 1) {
      if (cooldown > 0) {
        cooldown--;
      } else if (cfg.id === 'adaptive_donchian_v1') {
        let prevHigh = -Infinity;
        let prevLow = Infinity;
        for (let k = i - 20; k < i; k++) {
          if (candles[k].high > prevHigh) prevHigh = candles[k].high;
          if (candles[k].low < prevLow) prevLow = candles[k].low;
        }
        const bullishCtx = emaFast[i] >= emaSlow[i] * 0.999;
        const bearishCtx = emaFast[i] <= emaSlow[i] * 1.001;
        if (c.close > prevHigh && bullishCtx) pendingSignal = 'long';
        else if (c.close < prevLow && bearishCtx) pendingSignal = 'short';
      } else {
        // adaptive_mean_reversion_v1: causal Bollinger z-score + RSI + low path efficiency
        let sum = 0;
        for (let k = i - 19; k <= i; k++) sum += candles[k].close;
        const ma20 = sum / 20;
        let varSum = 0;
        for (let k = i - 19; k <= i; k++) {
          const d = candles[k].close - ma20;
          varSum += d * d;
        }
        const std20 = Math.sqrt(varSum / 20);
        const z = std20 > 1e-8 ? (c.close - ma20) / std20 : 0;

        // Causal ER(16)
        const netChg = Math.abs(c.close - candles[i - 16].close);
        let pathSum = 0;
        for (let k = i - 15; k <= i; k++) pathSum += Math.abs(candles[k].close - candles[k - 1].close);
        const er16 = pathSum > 1e-8 ? netChg / pathSum : 0;

        if (er16 <= 0.36) {
          if (z <= -1.65 && rsi[i] <= 36) pendingSignal = 'long';
          else if (z >= 1.65 && rsi[i] >= 64) pendingSignal = 'short';
        }
      }
    }

    // 4. Mark-to-market equity point
    let unrealized = 0;
    if (posDir) {
      unrealized = posDir === 'long' ? (c.close - entryPrice) * qty : (entryPrice - c.close) * qty;
    }
    const mtmEquity = equity + unrealized;
    if (mtmEquity > peakEquity) peakEquity = mtmEquity;
    const ddVal = Math.max(0, peakEquity - mtmEquity);
    equityCurve.push({
      barIdx: i,
      timeMs: c.closeTime,
      equity: mtmEquity,
      cash: equity,
      unrealizedPnl: unrealized,
      drawdownValue: ddVal,
      drawdownPercent: peakEquity > 0 ? (ddVal / peakEquity) * 100 : 0,
      netPositionUnits: posDir === 'long' ? qty : posDir === 'short' ? -qty : 0,
    });
  }

  // Close open mark-to-market cycle if any at end
  const cycles: StrategyCycle[] = trades.map((tr, idx) => ({
    id: tr.cycleId,
    cycleNumber: idx + 1,
    trend: {
      id: `${cfg.id}_tr_${idx + 1}`,
      cycleId: tr.cycleId,
      trendNumber: idx + 1,
      direction: tr.direction === 'long' ? 'bullish' : 'bearish',
      startTimeMs: tr.signalTimeMs,
      endTimeMs: tr.exitTimeMs ?? tr.entryTimeMs,
      startPrice: tr.entryPrice,
      endPrice: tr.exitPrice ?? tr.entryPrice,
      minPrice: Math.min(tr.entryPrice, tr.exitPrice ?? tr.entryPrice),
      maxPrice: Math.max(tr.entryPrice, tr.exitPrice ?? tr.entryPrice),
      lengthBars: tr.holdingBars,
      movePercent: tr.pnlPercentOnNotional,
      priceRangeR: Math.abs((tr.exitPrice ?? tr.entryPrice) - tr.entryPrice),
      endCandleClass: 'C',
    },
    startBarIdx: tr.signalBarIdx,
    endBarIdx: tr.exitBarIdx ?? tr.entryBarIdx,
    L: tr.holdingBars,
    R: Math.abs((tr.exitPrice ?? tr.entryPrice) - tr.entryPrice),
    D: tr.pnlPercentOnNotional,
    threshold25: 0,
    endCandleClass: 'C',
    windowStartBarIdx: tr.signalBarIdx,
    windowEndBarIdx: tr.exitBarIdx ?? tr.entryBarIdx,
    windowBarsAllowed: tr.holdingBars,
    positionsOpened: 1,
    trades: [tr],
    decisionMarkers: [],
    status: 'completed',
    endReason: tr.exitReason === 'tp' ? 'tp_hit' : tr.exitReason === 'sl' ? 'sl_3_failed' : 'aux_fake_breakout',
    endTimeMs: tr.exitTimeMs ?? tr.entryTimeMs,
    totalNetPnl: tr.netPnl,
    totalCommission: tr.commissionPaid,
    pnlAttributable: true,
  }));

  const summary = computeStrategyAnalytics({
    cycles,
    trades,
    equityCurve,
    candles,
    initialCapital: input.account.initialCapital,
  });

  return {
    strategyId: cfg.id,
    strategyName: cfg.name,
    datasetId: input.datasetId,
    symbol: input.symbol,
    exchange: input.exchange,
    marketType: input.marketType,
    timeframe: input.timeframe,
    rangeStartMs: candles[0]?.openTime ?? 0,
    rangeEndMs: candles[candles.length - 1]?.closeTime ?? 0,
    candlesCount: candles.length,
    formingBarsSkipped: input.candles.length - candles.length,
    params: {},
    account: input.account,
    trends: [],
    decisionMarkers: [],
    cycles,
    trades,
    equityCurve,
    summary,
    executionMs: Math.round(performance.now() - t0),
    warnings: [],
  };
}

export function executeAdaptivePoolStrategy(input: {
  meta: AdaptivePoolStrategyMeta;
  datasetId: string;
  symbol: string;
  exchange: string;
  marketType: MarketType;
  timeframe: TimeframeId;
  candles: Candle[];
  account: BacktestAccountConfig;
  paramsOverride?: Record<string, unknown>;
}): StrategyBacktestResult {
  if (input.meta.strategyId === 'adaptive_donchian_v1' || input.meta.strategyId === 'adaptive_mean_reversion_v1') {
    return runCausalBenchmarkStrategy(
      {
        id: input.meta.strategyId,
        name: input.meta.strategyName,
      },
      {
        datasetId: input.datasetId,
        symbol: input.symbol,
        exchange: input.exchange,
        marketType: input.marketType,
        timeframe: input.timeframe,
        candles: input.candles,
        account: input.account,
      }
    );
  }

  const def = getStrategyDefinition(input.meta.strategyId);
  const mergedParams = { ...def.defaultParams, ...(input.paramsOverride ?? {}) };
  return executeRegisteredStrategy({
    strategyId: input.meta.strategyId,
    datasetId: input.datasetId,
    symbol: input.symbol,
    exchange: input.exchange,
    marketType: input.marketType,
    timeframe: input.timeframe,
    candles: input.candles,
    params: mergedParams,
    account: input.account,
  });
}
