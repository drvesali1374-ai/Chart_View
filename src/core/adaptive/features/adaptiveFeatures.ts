import type { Candle, DatasetDataTier, ExchangeId, MarketType, TimeframeId } from '../../../types/market';
import type { AdaptiveDataQualityReport } from '../../../types/adaptive';
import { buildFeatureMatrix, type FeatureMatrix } from '../../discovery/features';
import { computeDatasetDataTier, computeSupplementaryFieldsSummary, detectDataGaps } from '../../timeframes';

export interface AuxAssetSeriesInput {
  datasetId: string;
  symbol: string;
  timeframe: TimeframeId;
  candles: Candle[];
}

export interface AdaptiveFeatureSeries {
  candles: Candle[]; // strictly closed candles sorted ascending
  baseMatrix: FeatureMatrix;
  dataQuality: AdaptiveDataQualityReport;
  logReturns: Array<number | null>;
  realizedVol24: Array<number | null>;
  volSurpriseZ: Array<number | null>;
  ewmaVolRatio: Array<number | null>;
  priceImpact: Array<number | null>;
  volumeAcceleration: Array<number | null>;
  tradeIntensity: Array<number | null>;
  /** Strictly populated ONLY on orderflow_native datasets — NEVER proxied via CLV */
  cvdSlope12: Array<number | null>;
  cvdZ20: Array<number | null>;
  /** Causal multi-asset features aligned strictly by closeTime <= bar.closeTime */
  crossAssetCorrShift: Array<number | null>;
  marketBreadthUpRatio: Array<number | null>;
  crossAssetDispersion: Array<number | null>;
}

function causalRollingMeanStd(
  arr: Array<number | null>,
  endIdxInclusive: number,
  window: number,
  minCount = Math.max(6, Math.floor(window * 0.5))
): { mean: number; std: number } | null {
  if (endIdxInclusive < 0) return null;
  const start = Math.max(0, endIdxInclusive - window + 1);
  const vals: number[] = [];
  for (let i = start; i <= endIdxInclusive; i++) {
    const v = arr[i];
    if (v !== null && Number.isFinite(v)) vals.push(v);
  }
  if (vals.length < minCount) return null;
  let sum = 0;
  for (const v of vals) sum += v;
  const mean = sum / vals.length;
  let sq = 0;
  for (const v of vals) {
    const d = v - mean;
    sq += d * d;
  }
  const std = Math.sqrt(sq / vals.length);
  return Number.isFinite(std) ? { mean, std } : null;
}

function causalMedian(arr: Array<number | null>, endExclusive: number, window: number): number | null {
  const start = Math.max(0, endExclusive - window);
  const vals: number[] = [];
  for (let i = start; i < endExclusive; i++) {
    const v = arr[i];
    if (v !== null && Number.isFinite(v)) vals.push(v);
  }
  if (vals.length < 8) return null;
  vals.sort((a, b) => a - b);
  return vals[vals.length >> 1];
}

function computeCausalPearson(a: number[], b: number[]): number | null {
  if (a.length !== b.length || a.length < 10) return null;
  let sa = 0;
  let sb = 0;
  for (let i = 0; i < a.length; i++) {
    sa += a[i];
    sb += b[i];
  }
  const ma = sa / a.length;
  const mb = sb / b.length;
  let cov = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < a.length; i++) {
    const da = a[i] - ma;
    const db = b[i] - mb;
    cov += da * db;
    va += da * da;
    vb += db * db;
  }
  const denom = Math.sqrt(va * vb);
  return denom > 1e-12 ? cov / denom : null;
}

export function buildAdaptiveDataQualityReport(input: {
  datasetId: string;
  symbol: string;
  exchange: ExchangeId;
  marketType: MarketType;
  timeframe: TimeframeId;
  rawCandles: Candle[];
  closedCandles: Candle[];
  auxAssetsUsed?: AdaptiveDataQualityReport['auxAssetsUsed'];
}): AdaptiveDataQualityReport {
  const raw = input.rawCandles;
  const totalBars = raw.length;
  const formingExcludedBars = raw.filter((c) => c.status === 'forming').length;
  const incompleteBars = input.closedCandles.filter((c) => c.status === 'incomplete').length;
  const supp = computeSupplementaryFieldsSummary(input.closedCandles);
  const dataTier: DatasetDataTier = computeDatasetDataTier(input.exchange, supp);
  const gaps = detectDataGaps(input.closedCandles, input.timeframe);
  const n = Math.max(1, input.closedCandles.length);

  const cov = (present: number) => Math.round((present / n) * 1000) / 10;
  let qvCount = 0;
  let trCount = 0;
  let tbBaseCount = 0;
  let tbQuoteCount = 0;
  for (const c of input.closedCandles) {
    if (c.quoteVolume !== null && c.quoteVolume !== undefined && Number.isFinite(c.quoteVolume)) qvCount++;
    if (c.tradesCount !== null && c.tradesCount !== undefined && Number.isFinite(c.tradesCount)) trCount++;
    if (c.takerBuyBaseVolume !== null && c.takerBuyBaseVolume !== undefined && Number.isFinite(c.takerBuyBaseVolume)) tbBaseCount++;
    if (c.takerBuyQuoteVolume !== null && c.takerBuyQuoteVolume !== undefined && Number.isFinite(c.takerBuyQuoteVolume)) tbQuoteCount++;
  }

  const orderflowAvailable = dataTier === 'orderflow_native';
  const orderflowBlockReason = orderflowAvailable
    ? null
    : dataTier === 'synthetic_test'
      ? 'داده مصنوعی/شبیه‌ساز است؛ شاخص‌های جریان سفارش به‌عنوان عملکرد واقعی بازار تفسیر نمی‌شوند.'
      : 'فیلدهای بومی Taker Buy / Quote Volume پوشش کامل ندارند؛ به‌هیچ‌وجه جایگزینی با CLV انجام نمی‌شود.';

  return {
    datasetId: input.datasetId,
    symbol: input.symbol,
    exchange: input.exchange,
    marketType: input.marketType,
    timeframe: input.timeframe,
    dataTier,
    isSyntheticData: dataTier === 'synthetic_test',
    totalBars,
    closedBars: input.closedCandles.length,
    incompleteBars,
    formingExcludedBars,
    gapCount: gaps.length,
    firstBarOpenMs: input.closedCandles[0]?.openTime ?? null,
    lastBarCloseMs: input.closedCandles[input.closedCandles.length - 1]?.closeTime ?? null,
    supplementaryFields: supp,
    fieldCoveragePct: {
      ohlcv: input.closedCandles.length > 0 ? 100 : 0,
      quoteVolume: cov(qvCount),
      tradesCount: cov(trCount),
      takerBuyBaseVolume: cov(tbBaseCount),
      takerBuyQuoteVolume: cov(tbQuoteCount),
    },
    orderflowAvailable,
    orderflowBlockReason,
    auxAssetsUsed: input.auxAssetsUsed ?? [],
    advancedInputsNote:
      'نسخه اول از OHLCV و فیلدهای بومی Taker/Trades استفاده می‌کند و بدون نیاز به Open Interest / Funding / Order Book طراحی شده است (قابلیت افزودن در آینده حفظ شده).',
  };
}

/**
 * Builds the complete strictly causal Adaptive Feature Series over closed candles only.
 * Reuses `buildFeatureMatrix` so EMA/ATR/ER/HTF/Orderflow logic is never duplicated.
 */
export function buildAdaptiveFeatureSeries(input: {
  datasetId: string;
  symbol: string;
  exchange: ExchangeId;
  marketType: MarketType;
  timeframe: TimeframeId;
  rawCandles: Candle[];
  auxAssets?: AuxAssetSeriesInput[];
  useOrderflowIfAvailable?: boolean;
  useMultiAssetIfAvailable?: boolean;
}): AdaptiveFeatureSeries {
  const closedCandles = [...input.rawCandles]
    .filter((c) => c.status !== 'forming' && Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.openTime - b.openTime);

  const preliminaryReport = buildAdaptiveDataQualityReport({
    datasetId: input.datasetId,
    symbol: input.symbol,
    exchange: input.exchange,
    marketType: input.marketType,
    timeframe: input.timeframe,
    rawCandles: input.rawCandles,
    closedCandles,
  });

  const dataTier = preliminaryReport.dataTier;
  const effectiveTierForMatrix: DatasetDataTier =
    input.useOrderflowIfAvailable === false && dataTier === 'orderflow_native'
      ? 'ohlcv_only'
      : dataTier;

  const baseMatrix = buildFeatureMatrix(closedCandles, {
    timeframe: input.timeframe,
    dataTier: effectiveTierForMatrix,
  });

  const n = closedCandles.length;
  const logReturns = new Array<number | null>(n).fill(null);
  const realizedVol24 = new Array<number | null>(n).fill(null);
  const volSurpriseZ = new Array<number | null>(n).fill(null);
  const ewmaVolRatio = new Array<number | null>(n).fill(null);
  const priceImpactRaw = new Array<number | null>(n).fill(null);
  const priceImpact = new Array<number | null>(n).fill(null);
  const volumeAcceleration = new Array<number | null>(n).fill(null);
  const tradeIntensity = new Array<number | null>(n).fill(null);
  const cvdSlope12 = new Array<number | null>(n).fill(null);
  const cvdZ20 = new Array<number | null>(n).fill(null);

  let ewmaFastVar = 0;
  let ewmaSlowVar = 0;
  let ewmaReady = false;
  const alphaFast = 2 / (8 + 1);
  const alphaSlow = 2 / (48 + 1);

  const cumSignedDelta = new Array<number | null>(n).fill(null);
  let runningCvd = 0;

  for (let t = 0; t < n; t++) {
    const c = closedCandles[t];
    if (t > 0 && closedCandles[t - 1].close > 0) {
      const r = Math.log(c.close / closedCandles[t - 1].close);
      if (Number.isFinite(r)) {
        logReturns[t] = r;
        const sq = r * r;
        if (!ewmaReady) {
          ewmaFastVar = sq;
          ewmaSlowVar = sq;
          ewmaReady = true;
        } else {
          ewmaFastVar = alphaFast * sq + (1 - alphaFast) * ewmaFastVar;
          ewmaSlowVar = alphaSlow * sq + (1 - alphaSlow) * ewmaSlowVar;
        }
        if (t >= 20 && ewmaSlowVar > 1e-14) {
          ewmaVolRatio[t] = Math.sqrt(ewmaFastVar / ewmaSlowVar);
        }
      }
    }

    if (t >= 24) {
      const stats = causalRollingMeanStd(logReturns, t, 24, 16);
      if (stats) {
        realizedVol24[t] = stats.std;
      }
    }

    if (t >= 96 && realizedVol24[t] !== null) {
      const priorVolStats = causalRollingMeanStd(realizedVol24, t - 1, 72, 24);
      if (priorVolStats && priorVolStats.std > 1e-10) {
        volSurpriseZ[t] = (realizedVol24[t]! - priorVolStats.mean) / priorVolStats.std;
      }
    }

    // Price Impact: |body| / log(1 + dollar_vol or vol)
    const liqScale = Math.log1p(Math.max(0, c.quoteVolume ?? c.volume));
    if (liqScale > 0 && c.close > 0) {
      priceImpactRaw[t] = (Math.abs(c.close - c.open) / c.close) / liqScale;
      const medPi = causalMedian(priceImpactRaw, t, 24);
      if (medPi !== null && medPi > 1e-12) {
        priceImpact[t] = priceImpactRaw[t]! / medPi;
      }
    }

    // Volume acceleration vs 5-bar trailing mean of volumeRatio20
    const vr = baseMatrix.values.volumeRatio20[t];
    if (vr !== null && t >= 25) {
      let sumPrev = 0;
      let cntPrev = 0;
      for (let k = t - 5; k < t; k++) {
        const pk = baseMatrix.values.volumeRatio20[k];
        if (pk !== null) {
          sumPrev += pk;
          cntPrev++;
        }
      }
      if (cntPrev >= 3) {
        volumeAcceleration[t] = vr - sumPrev / cntPrev;
      }
    }

    // Trade intensity (nullable if tradesCount absent)
    if (baseMatrix.values.tradesRatio20[t] !== null) {
      tradeIntensity[t] = baseMatrix.values.tradesRatio20[t];
    }

    // Native Cumulative Volume Delta ONLY when native orderflow exists
    if (baseMatrix.hasNativeOrderflow && effectiveTierForMatrix === 'orderflow_native') {
      const tbq = c.takerBuyQuoteVolume;
      const qv = c.quoteVolume;
      if (
        tbq !== null &&
        tbq !== undefined &&
        qv !== null &&
        qv !== undefined &&
        Number.isFinite(tbq) &&
        Number.isFinite(qv) &&
        qv > 0
      ) {
        const barDelta = 2 * tbq - qv;
        runningCvd += barDelta;
        cumSignedDelta[t] = runningCvd;
        if (t >= 12 && cumSignedDelta[t - 12] !== null) {
          const medQv = Math.max(1e-6, c.quoteVolume ?? 1);
          cvdSlope12[t] = (runningCvd - cumSignedDelta[t - 12]!) / medQv;
        }
        const cvdStats = causalRollingMeanStd(cvdSlope12, t - 1, 20, 10);
        if (cvdStats && cvdSlope12[t] !== null && cvdStats.std > 1e-10) {
          cvdZ20[t] = (cvdSlope12[t]! - cvdStats.mean) / cvdStats.std;
        }
      }
    }
  }

  // Causal Multi-Asset Alignment (Correlation Shift & Market Breadth)
  const crossAssetCorrShift = new Array<number | null>(n).fill(null);
  const marketBreadthUpRatio = new Array<number | null>(n).fill(null);
  const crossAssetDispersion = new Array<number | null>(n).fill(null);
  const auxAssetsUsed: AdaptiveDataQualityReport['auxAssetsUsed'] = [];

  if (input.useMultiAssetIfAvailable !== false && input.auxAssets && input.auxAssets.length > 0 && n > 0) {
    // Strictly align each aux bar by closeTime <= primary[t].closeTime without leaking future bars
    const alignedReturnsByAux: Array<Array<number | null>> = [];
    for (const aux of input.auxAssets) {
      const auxClosed = [...aux.candles]
        .filter((c) => c.status !== 'forming' && Number.isFinite(c.close) && c.close > 0)
        .sort((a, b) => a.openTime - b.openTime);
      if (auxClosed.length < 30) continue;

      const auxAlignedRet = new Array<number | null>(n).fill(null);
      let cursor = 0;
      let alignedCount = 0;
      for (let t = 0; t < n; t++) {
        const primaryClose = closedCandles[t].closeTime;
        while (cursor + 1 < auxClosed.length && auxClosed[cursor + 1].closeTime <= primaryClose) {
          cursor++;
        }
        if (auxClosed[cursor].closeTime <= primaryClose && cursor > 0) {
          const prevClose = auxClosed[cursor - 1].close;
          const curClose = auxClosed[cursor].close;
          if (prevClose > 0) {
            auxAlignedRet[t] = Math.log(curClose / prevClose);
            alignedCount++;
          }
        }
      }
      if (alignedCount > 24) {
        alignedReturnsByAux.push(auxAlignedRet);
        auxAssetsUsed.push({
          datasetId: aux.datasetId,
          symbol: aux.symbol,
          timeframe: aux.timeframe,
          alignedBars: alignedCount,
          coveragePct: Math.round((alignedCount / n) * 1000) / 10,
        });
      }
    }

    if (alignedReturnsByAux.length > 0) {
      for (let t = 0; t < n; t++) {
        const rPrimary = logReturns[t];
        const peerRets: number[] = [];
        if (rPrimary !== null) peerRets.push(rPrimary);
        for (const arr of alignedReturnsByAux) {
          const v = arr[t];
          if (v !== null && Number.isFinite(v)) peerRets.push(v);
        }
        if (peerRets.length >= 2) {
          const posCount = peerRets.filter((v) => v > 0).length;
          marketBreadthUpRatio[t] = posCount / peerRets.length;
          const mean = peerRets.reduce((s, v) => s + v, 0) / peerRets.length;
          const std = Math.sqrt(peerRets.reduce((s, v) => s + (v - mean) * (v - mean), 0) / peerRets.length);
          crossAssetDispersion[t] = std * 100;
        }

        // Compare short 20-bar vs prior 60-bar causal correlation with first auxiliary leader
        if (t >= 80) {
          const firstAux = alignedReturnsByAux[0];
          const pShort: number[] = [];
          const aShort: number[] = [];
          for (let k = t - 19; k <= t; k++) {
            if (logReturns[k] !== null && firstAux[k] !== null) {
              pShort.push(logReturns[k]!);
              aShort.push(firstAux[k]!);
            }
          }
          const pBase: number[] = [];
          const aBase: number[] = [];
          for (let k = t - 79; k <= t - 20; k++) {
            if (logReturns[k] !== null && firstAux[k] !== null) {
              pBase.push(logReturns[k]!);
              aBase.push(firstAux[k]!);
            }
          }
          const corrShort = computeCausalPearson(pShort, aShort);
          const corrBase = computeCausalPearson(pBase, aBase);
          if (corrShort !== null && corrBase !== null) {
            crossAssetCorrShift[t] = corrShort - corrBase;
          }
        }
      }
    }
  }

  return {
    candles: closedCandles,
    baseMatrix,
    dataQuality: {
      ...preliminaryReport,
      auxAssetsUsed,
    },
    logReturns,
    realizedVol24,
    volSurpriseZ,
    ewmaVolRatio,
    priceImpact,
    volumeAcceleration,
    tradeIntensity,
    cvdSlope12,
    cvdZ20,
    crossAssetCorrShift,
    marketBreadthUpRatio,
    crossAssetDispersion,
  };
}
