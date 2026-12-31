import type {
  AdaptiveRunResult,
  DecisionReplaySnapshot,
  EarlyWarningPoint,
  RouterPoint,
  StrategyHealthSnapshot,
} from '../../../types/adaptive';
import type { Candle } from '../../../types/market';
import { buildAdaptiveFeatureSeries } from '../features/adaptiveFeatures';

/**
 * Reconstructs exact causal Decision Replay snapshot at bar `barIndex` from an AdaptiveRunResult
 * and the exact closed candles slice used in that run.
 * Guarantees 100% separation between causal state <= t and strictly labeled Offline Future Audit Reference (> t).
 */
export function buildDecisionReplaySnapshot(input: {
  run: AdaptiveRunResult;
  candles: Candle[];
  barIndex: number;
}): DecisionReplaySnapshot {
  const closed = input.candles.filter((c) => c.status !== 'forming');
  const maxIdx = Math.max(0, Math.min(closed.length - 1, input.run.earlyWarningSeries.length - 1));
  const idx = Math.max(0, Math.min(maxIdx, Math.round(input.barIndex)));
  const c = closed[idx];

  const features = buildAdaptiveFeatureSeries({
    datasetId: input.run.dataQuality.datasetId,
    symbol: input.run.dataQuality.symbol,
    exchange: input.run.dataQuality.exchange,
    marketType: input.run.dataQuality.marketType,
    timeframe: input.run.dataQuality.timeframe,
    rawCandles: closed.slice(0, idx + 1),
    useOrderflowIfAvailable: input.run.config.earlyWarning.useOrderflowIfAvailable,
    useMultiAssetIfAvailable: false,
  });

  const lastFIdx = Math.max(0, features.candles.length - 1);
  const bm = features.baseMatrix.values;
  const causalFeaturesSnapshot: Record<string, number | null> = {
    pathEfficiency24: bm.pathEfficiency24[lastFIdx] !== null ? Number(bm.pathEfficiency24[lastFIdx]!.toFixed(3)) : null,
    regimeTrendScore: bm.regimeTrendScore[lastFIdx] !== null ? Number(bm.regimeTrendScore[lastFIdx]!.toFixed(3)) : null,
    atrPct: bm.atrPct[lastFIdx] !== null ? Number(bm.atrPct[lastFIdx]!.toFixed(3)) : null,
    volTermRatio: bm.volTermRatio[lastFIdx] !== null ? Number(bm.volTermRatio[lastFIdx]!.toFixed(3)) : null,
    ewmaVolRatio: features.ewmaVolRatio[lastFIdx] !== null ? Number(features.ewmaVolRatio[lastFIdx]!.toFixed(3)) : null,
    volSurpriseZ: features.volSurpriseZ[lastFIdx] !== null ? Number(features.volSurpriseZ[lastFIdx]!.toFixed(2)) : null,
    volumeRatio20: bm.volumeRatio20[lastFIdx] !== null ? Number(bm.volumeRatio20[lastFIdx]!.toFixed(2)) : null,
    cvdZ20: features.cvdZ20[lastFIdx] !== null ? Number(features.cvdZ20[lastFIdx]!.toFixed(2)) : null,
  };

  const ew: EarlyWarningPoint = input.run.earlyWarningSeries[idx];
  const rd: RouterPoint = input.run.routerSeries[idx];
  const healthStates: StrategyHealthSnapshot[] = input.run.strategyPool
    .map((m) => input.run.healthTimeline[m.strategyId]?.[idx])
    .filter((h): h is StrategyHealthSnapshot => Boolean(h));

  const portPt = input.run.portfolioEquityCurve[idx];
  const activePositionsCount = Object.values(rd.weights).filter((w) => w >= 0.02).length;

  // Strictly Offline Audit Reference ONLY (realized after t)
  const nextClose = idx + 1 < closed.length ? closed[idx + 1].close : null;
  const fwd5Close = idx + 5 < closed.length ? closed[idx + 5].close : null;

  return {
    barIndex: idx,
    openTimeMs: c.openTime,
    closeTimeMs: c.closeTime,
    availableAtMs: c.closeTime,
    candle: {
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
    },
    causalFeaturesSnapshot,
    earlyWarning: ew,
    healthStates,
    routerDecision: rd,
    portfolioState: {
      equity: portPt?.equity ?? input.run.config.initialCapital,
      drawdownPct: portPt?.drawdownPct ?? 0,
      activePositionsCount,
    },
    offlineFutureAuditOnly: {
      nextBarReturnPct:
        nextClose !== null && c.close > 0 ? Number((((nextClose - c.close) / c.close) * 100).toFixed(3)) : null,
      forward5BarReturnPct:
        fwd5Close !== null && c.close > 0 ? Number((((fwd5Close - c.close) / c.close) * 100).toFixed(3)) : null,
      noteFa: 'مرجع پس‌نگر آفلاین برای ممیزی — این داده در زمان تصمیم‌گیری کندل t به هیچ وجه در دسترس موتورها نبوده است.',
    },
  };
}
