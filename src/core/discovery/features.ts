import type { Candle, DatasetDataTier, StrategyKeyLevelSegment, TimeframeId } from '../../types/market';
import type { FeatureId, HtfSpecConfig } from '../../types/discovery';
import {
  computeClv,
  computeCompressionStreak,
  computeDeceleration,
  computePathEfficiency,
  computePriorWindowMedian,
  computePriorWindowPercentileRank,
  computeTakerImbalance,
  computeTrailingMean3,
  computeWilderAtr,
  getUtcSessionBlock,
  type UtcSessionBlock,
  type VolatilityTertile,
} from '../research/features';
import { buildCausalHtfFeatureSeries, type HtfFeatureId } from './htfLevels';

export type FeatureDomain =
  | 'trend'
  | 'momentum'
  | 'volatility'
  | 'efficiency'
  | 'volume'
  | 'htf_levels'
  | 'psychology'
  | 'orderflow';

export interface FeatureMeta {
  id: FeatureId;
  labelFa: string;
  domain: FeatureDomain;
  orderflowNative: boolean;
  typicalRange: [number, number];
}

export const FEATURE_CATALOG: Record<FeatureId, FeatureMeta> = {
  emaFastSlowPct: {
    id: 'emaFastSlowPct',
    labelFa: 'فاصله EMA سریع و کند (٪)',
    domain: 'trend',
    orderflowNative: false,
    typicalRange: [-3, 3],
  },
  emaSlowSlopePct: {
    id: 'emaSlowSlopePct',
    labelFa: 'شیب ۵ کندلی EMA کند (٪)',
    domain: 'trend',
    orderflowNative: false,
    typicalRange: [-2, 2],
  },
  priceVsEmaAtr: {
    id: 'priceVsEmaAtr',
    labelFa: 'فاصله قیمت از EMA کند (ATR)',
    domain: 'trend',
    orderflowNative: false,
    typicalRange: [-4, 4],
  },
  donchianPos: {
    id: 'donchianPos',
    labelFa: 'موقعیت در کانال دونچیان (۰ تا ۱)',
    domain: 'trend',
    orderflowNative: false,
    typicalRange: [0, 1],
  },
  breakoutHighAtr: {
    id: 'breakoutHighAtr',
    labelFa: 'شکست سقف دونچیان (ATR)',
    domain: 'trend',
    orderflowNative: false,
    typicalRange: [-2, 2],
  },
  breakoutLowAtr: {
    id: 'breakoutLowAtr',
    labelFa: 'شکست کف دونچیان (ATR)',
    domain: 'trend',
    orderflowNative: false,
    typicalRange: [-2, 2],
  },
  sweepHighRejection: {
    id: 'sweepHighRejection',
    labelFa: 'سوئیپ و بازگشت سقف (۰/۱)',
    domain: 'trend',
    orderflowNative: false,
    typicalRange: [0, 1],
  },
  sweepLowRejection: {
    id: 'sweepLowRejection',
    labelFa: 'سوئیپ و بازگشت کف (۰/۱)',
    domain: 'trend',
    orderflowNative: false,
    typicalRange: [0, 1],
  },
  rangePos48: {
    id: 'rangePos48',
    labelFa: 'موقعیت در دامنه ۴۸ کندل',
    domain: 'trend',
    orderflowNative: false,
    typicalRange: [0, 1],
  },
  rsi14: {
    id: 'rsi14',
    labelFa: 'شاخص قدرت نسبی RSI(14)',
    domain: 'momentum',
    orderflowNative: false,
    typicalRange: [15, 85],
  },
  rsi14Slope3: {
    id: 'rsi14Slope3',
    labelFa: 'شیب ۳ کندلی RSI(14)',
    domain: 'momentum',
    orderflowNative: false,
    typicalRange: [-25, 25],
  },
  zScoreClose20: {
    id: 'zScoreClose20',
    labelFa: 'Z-Score قیمت بسته (۲۰)',
    domain: 'momentum',
    orderflowNative: false,
    typicalRange: [-3.5, 3.5],
  },
  zScoreClose48: {
    id: 'zScoreClose48',
    labelFa: 'Z-Score قیمت بسته (۴۸)',
    domain: 'momentum',
    orderflowNative: false,
    typicalRange: [-3.5, 3.5],
  },
  roc6Pct: {
    id: 'roc6Pct',
    labelFa: 'نرخ تغییر ۶ کندلی (٪)',
    domain: 'momentum',
    orderflowNative: false,
    typicalRange: [-4, 4],
  },
  roc24Pct: {
    id: 'roc24Pct',
    labelFa: 'نرخ تغییر ۲۴ کندلی (٪)',
    domain: 'momentum',
    orderflowNative: false,
    typicalRange: [-8, 8],
  },
  clv: {
    id: 'clv',
    labelFa: 'موقعیت بسته شدن در کندل (CLV)',
    domain: 'momentum',
    orderflowNative: false,
    typicalRange: [-1, 1],
  },
  bodyAtr: {
    id: 'bodyAtr',
    labelFa: 'بدنه جهت‌دار کندل (ATR)',
    domain: 'momentum',
    orderflowNative: false,
    typicalRange: [-3, 3],
  },
  absBodyAtr: {
    id: 'absBodyAtr',
    labelFa: 'اندازه بدنه کندل (ATR)',
    domain: 'momentum',
    orderflowNative: false,
    typicalRange: [0, 3],
  },
  upperWickRatio: {
    id: 'upperWickRatio',
    labelFa: 'نسبت شدو بالایی به رنج',
    domain: 'momentum',
    orderflowNative: false,
    typicalRange: [0, 1],
  },
  lowerWickRatio: {
    id: 'lowerWickRatio',
    labelFa: 'نسبت شدو پایینی به رنج',
    domain: 'momentum',
    orderflowNative: false,
    typicalRange: [0, 1],
  },
  atrPct: {
    id: 'atrPct',
    labelFa: 'درصد نوسان ATR به قیمت',
    domain: 'volatility',
    orderflowNative: false,
    typicalRange: [0.05, 5],
  },
  volTermRatio: {
    id: 'volTermRatio',
    labelFa: 'نسبت نوسان کوتاه به بلند ATR(12/48)',
    domain: 'volatility',
    orderflowNative: false,
    typicalRange: [0.4, 2.0],
  },
  atrPercentile: {
    id: 'atrPercentile',
    labelFa: 'صدک نوسان ATR در ۱۹۲ کندل قبل',
    domain: 'volatility',
    orderflowNative: false,
    typicalRange: [0, 1],
  },
  bbWidthPercentile: {
    id: 'bbWidthPercentile',
    labelFa: 'صدک عرض باند بولینگر (۲۰)',
    domain: 'volatility',
    orderflowNative: false,
    typicalRange: [0, 1],
  },
  compressionBars: {
    id: 'compressionBars',
    labelFa: 'تعداد کندل متوالی فشردگی',
    domain: 'volatility',
    orderflowNative: false,
    typicalRange: [0, 40],
  },
  regimeTrendScore: {
    id: 'regimeTrendScore',
    labelFa: 'امتیاز جهت‌دار رژیم روند (-۱ تا ۱)',
    domain: 'volatility',
    orderflowNative: false,
    typicalRange: [-1, 1],
  },
  utcHour: {
    id: 'utcHour',
    labelFa: 'ساعت UTC کندل',
    domain: 'volatility',
    orderflowNative: false,
    typicalRange: [0, 23],
  },
  pathEfficiency12: {
    id: 'pathEfficiency12',
    labelFa: 'کارایی مسیر کافمن ER(12)',
    domain: 'efficiency',
    orderflowNative: false,
    typicalRange: [0, 1],
  },
  pathEfficiency24: {
    id: 'pathEfficiency24',
    labelFa: 'کارایی مسیر کافمن ER(24)',
    domain: 'efficiency',
    orderflowNative: false,
    typicalRange: [0, 1],
  },
  efficiencyDelta: {
    id: 'efficiencyDelta',
    labelFa: 'تغییر کارایی مسیر ER(12)−ER(24)',
    domain: 'efficiency',
    orderflowNative: false,
    typicalRange: [-0.6, 0.6],
  },
  deceleration12: {
    id: 'deceleration12',
    labelFa: 'شتاب/کاهش مومنتوم ۱۲ کندلی',
    domain: 'efficiency',
    orderflowNative: false,
    typicalRange: [-3, 3],
  },
  volumeRatio20: {
    id: 'volumeRatio20',
    labelFa: 'نسبت حجم به میانه ۲۰ کندل قبل',
    domain: 'volume',
    orderflowNative: false,
    typicalRange: [0.2, 5],
  },
  tradesRatio20: {
    id: 'tradesRatio20',
    labelFa: 'نسبت تعداد معاملات به میانه قبل',
    domain: 'volume',
    orderflowNative: false,
    typicalRange: [0.2, 5],
  },
  // HTF Key Levels & Trends
  htfDistToResAtr: {
    id: 'htfDistToResAtr',
    labelFa: 'فاصله تا مقاومت HTF (ATR)',
    domain: 'htf_levels',
    orderflowNative: false,
    typicalRange: [-1, 8],
  },
  htfDistToSupAtr: {
    id: 'htfDistToSupAtr',
    labelFa: 'فاصله تا حمایت HTF (ATR)',
    domain: 'htf_levels',
    orderflowNative: false,
    typicalRange: [-1, 8],
  },
  htfRoomToLongAtr: {
    id: 'htfRoomToLongAtr',
    labelFa: 'فضای باز تا مقاومت HTF برای لانگ (ATR)',
    domain: 'htf_levels',
    orderflowNative: false,
    typicalRange: [0.2, 12],
  },
  htfRoomToShortAtr: {
    id: 'htfRoomToShortAtr',
    labelFa: 'فضای باز تا حمایت HTF برای شورت (ATR)',
    domain: 'htf_levels',
    orderflowNative: false,
    typicalRange: [0.2, 12],
  },
  htfNearestResStrength: {
    id: 'htfNearestResStrength',
    labelFa: 'قدرت نزدیک‌ترین مقاومت HTF',
    domain: 'htf_levels',
    orderflowNative: false,
    typicalRange: [15, 100],
  },
  htfNearestSupStrength: {
    id: 'htfNearestSupStrength',
    labelFa: 'قدرت نزدیک‌ترین حمایت HTF',
    domain: 'htf_levels',
    orderflowNative: false,
    typicalRange: [15, 100],
  },
  htfNearestResTouches: {
    id: 'htfNearestResTouches',
    labelFa: 'تعداد برخورد مقاومت HTF',
    domain: 'htf_levels',
    orderflowNative: false,
    typicalRange: [2, 12],
  },
  htfNearestSupTouches: {
    id: 'htfNearestSupTouches',
    labelFa: 'تعداد برخورد حمایت HTF',
    domain: 'htf_levels',
    orderflowNative: false,
    typicalRange: [2, 12],
  },
  htfBarsSinceTouch: {
    id: 'htfBarsSinceTouch',
    labelFa: 'تعداد کندل از آخرین تماس سطح HTF',
    domain: 'htf_levels',
    orderflowNative: false,
    typicalRange: [0, 100],
  },
  htfAtSupport: {
    id: 'htfAtSupport',
    labelFa: 'واکنش روی حمایت HTF (۰/۱)',
    domain: 'htf_levels',
    orderflowNative: false,
    typicalRange: [0, 1],
  },
  htfAtResistance: {
    id: 'htfAtResistance',
    labelFa: 'واکنش زیر مقاومت HTF (۰/۱)',
    domain: 'htf_levels',
    orderflowNative: false,
    typicalRange: [0, 1],
  },
  htfBreakoutRetestBull: {
    id: 'htfBreakoutRetestBull',
    labelFa: 'پولبک صعودی پس از شکست مقاومت HTF',
    domain: 'htf_levels',
    orderflowNative: false,
    typicalRange: [0, 1],
  },
  htfBreakoutRetestBear: {
    id: 'htfBreakoutRetestBear',
    labelFa: 'پولبک نزولی پس از شکست حمایت HTF',
    domain: 'htf_levels',
    orderflowNative: false,
    typicalRange: [0, 1],
  },
  htfTrend1h: {
    id: 'htfTrend1h',
    labelFa: 'روند تایم‌فریم 1h (-۱ تا ۱)',
    domain: 'htf_levels',
    orderflowNative: false,
    typicalRange: [-1, 1],
  },
  htfTrend4h: {
    id: 'htfTrend4h',
    labelFa: 'روند تایم‌فریم 4h (-۱ تا ۱)',
    domain: 'htf_levels',
    orderflowNative: false,
    typicalRange: [-1, 1],
  },
  // Market Psychology & Crowd Behavior
  panicSellIntensity: {
    id: 'panicSellIntensity',
    labelFa: 'شدت ترس و کاپیتولاسیون فروش',
    domain: 'psychology',
    orderflowNative: false,
    typicalRange: [0, 5],
  },
  greedChaseZ: {
    id: 'greedChaseZ',
    labelFa: 'شاخص طمع و تعقیب حرکت (FOMO)',
    domain: 'psychology',
    orderflowNative: false,
    typicalRange: [-3, 5],
  },
  trappedBuyersScore: {
    id: 'trappedBuyersScore',
    labelFa: 'شدت به تله افتادن خریداران سقف',
    domain: 'psychology',
    orderflowNative: false,
    typicalRange: [0, 5],
  },
  trappedSellersScore: {
    id: 'trappedSellersScore',
    labelFa: 'شدت به تله افتادن فروشندگان کف',
    domain: 'psychology',
    orderflowNative: false,
    typicalRange: [0, 5],
  },
  effortVsResult: {
    id: 'effortVsResult',
    labelFa: 'واگرایی تلاش حجم به نتیجه قیمت',
    domain: 'psychology',
    orderflowNative: false,
    typicalRange: [-4, 4],
  },
  levelAcceptanceScore: {
    id: 'levelAcceptanceScore',
    labelFa: 'امتیاز پذیرش یا پس‌زدگی سطح (-۱ تا ۱)',
    domain: 'psychology',
    orderflowNative: false,
    typicalRange: [-1, 1],
  },
  failedBreakoutCount24: {
    id: 'failedBreakoutCount24',
    labelFa: 'تعداد شکست ناموفق در ۲۴ کندل اخیر',
    domain: 'psychology',
    orderflowNative: false,
    typicalRange: [0, 6],
  },
  rangeDwellRatio24: {
    id: 'rangeDwellRatio24',
    labelFa: 'نسبت ماندگاری در رنج ۲۴ کندلی',
    domain: 'psychology',
    orderflowNative: false,
    typicalRange: [0, 1],
  },
  postSpikeFollowThrough: {
    id: 'postSpikeFollowThrough',
    labelFa: 'تداوم حرکت بعد از اسپایک حجم',
    domain: 'psychology',
    orderflowNative: false,
    typicalRange: [-2.5, 2.5],
  },
  exhaustionCapitulationScore: {
    id: 'exhaustionCapitulationScore',
    labelFa: 'امتیاز خستگی و کاپیتولاسیون جمعیت',
    domain: 'psychology',
    orderflowNative: false,
    typicalRange: [0, 5],
  },
  indecisionChurnScore: {
    id: 'indecisionChurnScore',
    labelFa: 'امتیاز درجا زدن پرحجم و تردید بازار',
    domain: 'psychology',
    orderflowNative: false,
    typicalRange: [0, 5],
  },
  // Native Orderflow ONLY
  takerImbalance: {
    id: 'takerImbalance',
    labelFa: 'عدم تعادل جریان سفارش بومی (Taker)',
    domain: 'orderflow',
    orderflowNative: true,
    typicalRange: [-0.6, 0.6],
  },
  takerImbalanceMa3: {
    id: 'takerImbalanceMa3',
    labelFa: 'میانگین ۳ کندلی عدم تعادل Taker',
    domain: 'orderflow',
    orderflowNative: true,
    typicalRange: [-0.5, 0.5],
  },
  takerImbalanceZ20: {
    id: 'takerImbalanceZ20',
    labelFa: 'Z-Score عدم تعادل Taker (۲۰)',
    domain: 'orderflow',
    orderflowNative: true,
    typicalRange: [-3, 3],
  },
  orderflowAbsorption: {
    id: 'orderflowAbsorption',
    labelFa: 'جذب سفارش بومی (حجم/Taker در برابر بدنه)',
    domain: 'orderflow',
    orderflowNative: true,
    typicalRange: [-4, 4],
  },
};

export const ALL_FEATURE_IDS = Object.keys(FEATURE_CATALOG) as FeatureId[];

export interface FeatureMatrix {
  length: number;
  dataTier: DatasetDataTier;
  hasNativeOrderflow: boolean;
  atr: Array<number | null>;
  volRegime: Array<VolatilityTertile>;
  session: UtcSessionBlock[];
  htfSegments: StrategyKeyLevelSegment[];
  values: Record<FeatureId, Array<number | null>>;
}

function computeCausalEma(values: number[], period: number): Array<number | null> {
  const n = values.length;
  const out = new Array<number | null>(n).fill(null);
  if (n < period || period <= 0) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  const k = 2 / (period + 1);
  for (let i = period; i < n; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function computeCausalRsi(closes: number[], period = 14): Array<number | null> {
  const n = closes.length;
  const out = new Array<number | null>(n).fill(null);
  if (n <= period || period <= 0) return out;

  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) avgGain += diff;
    else avgLoss -= diff;
  }
  avgGain /= period;
  avgLoss /= period;

  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < n; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function computePriorMeanStd(
  arr: number[],
  t: number,
  window: number
): { mean: number; std: number } | null {
  if (t < window || window < 2) return null;
  let sum = 0;
  for (let i = t - window; i < t; i++) sum += arr[i];
  const mean = sum / window;
  let varSum = 0;
  for (let i = t - window; i < t; i++) {
    const d = arr[i] - mean;
    varSum += d * d;
  }
  const std = Math.sqrt(varSum / window);
  return Number.isFinite(std) && std > 0 ? { mean, std } : null;
}

function computePriorNullableMeanStd(
  arr: Array<number | null>,
  t: number,
  window: number
): { mean: number; std: number } | null {
  if (t < window) return null;
  const vals: number[] = [];
  for (let i = t - window; i < t; i++) {
    const v = arr[i];
    if (v !== null && Number.isFinite(v)) vals.push(v);
  }
  if (vals.length < Math.max(8, Math.floor(window * 0.6))) return null;
  let sum = 0;
  for (const v of vals) sum += v;
  const mean = sum / vals.length;
  let varSum = 0;
  for (const v of vals) {
    const d = v - mean;
    varSum += d * d;
  }
  const std = Math.sqrt(varSum / vals.length);
  return Number.isFinite(std) && std > 0 ? { mean, std } : null;
}

export interface FeatureMatrixParams {
  emaFastPeriod?: number;
  emaSlowPeriod?: number;
  donchianPeriod?: number;
  atrPeriod?: number;
  dataTier?: DatasetDataTier;
  timeframe?: TimeframeId;
  htfConfig?: HtfSpecConfig | null;
}

/**
 * Computes a complete strictly-causal feature matrix over CLOSED bars.
 * Value at bar `t` uses strictly candles `[0 .. t]`. No lookahead.
 */
export function buildFeatureMatrix(
  candles: Candle[],
  params: FeatureMatrixParams = {}
): FeatureMatrix {
  const n = candles.length;
  const emaFastPeriod = Math.max(3, Math.min(80, Math.round(params.emaFastPeriod ?? 12)));
  const emaSlowPeriod = Math.max(emaFastPeriod + 2, Math.min(200, Math.round(params.emaSlowPeriod ?? 36)));
  const donchianPeriod = Math.max(5, Math.min(120, Math.round(params.donchianPeriod ?? 20)));
  const atrPeriod = Math.max(5, Math.min(60, Math.round(params.atrPeriod ?? 14)));
  const dataTier: DatasetDataTier = params.dataTier ?? 'ohlcv_only';
  const baseTimeframe: TimeframeId = params.timeframe ?? '5m';

  const closes = candles.map((c) => c.close);
  const volumes = candles.map((c) => c.volume);
  const tradesArr: Array<number | null> = candles.map((c) =>
    c.tradesCount !== null && c.tradesCount !== undefined && Number.isFinite(c.tradesCount)
      ? c.tradesCount
      : null
  );

  const emaFast = computeCausalEma(closes, emaFastPeriod);
  const emaSlow = computeCausalEma(closes, emaSlowPeriod);
  const rsi14 = computeCausalRsi(closes, 14);
  const atrSpec = computeWilderAtr(candles, atrPeriod);
  const atr12 = computeWilderAtr(candles, 12);
  const atr48 = computeWilderAtr(candles, 48);

  const volTermRatio = new Array<number | null>(n).fill(null);
  const atrPct = new Array<number | null>(n).fill(null);
  const bbWidth = new Array<number | null>(n).fill(null);
  const takerImbalanceRaw = new Array<number | null>(n).fill(null);

  let nativeTakerCount = 0;
  for (let t = 0; t < n; t++) {
    if (candles[t].status === 'forming') {
      atrSpec[t] = null;
      continue;
    }
    const a12 = atr12[t];
    const a48 = atr48[t];
    if (a12 !== null && a48 !== null && a48 > 0) volTermRatio[t] = a12 / a48;
    const a = atrSpec[t];
    if (a !== null && closes[t] > 0) atrPct[t] = (a / closes[t]) * 100;

    if (t >= 20) {
      const ms = computePriorMeanStd(closes, t + 1, 20);
      if (ms && ms.mean > 0) bbWidth[t] = (4 * ms.std) / ms.mean;
    }

    if (dataTier === 'orderflow_native') {
      const imb = computeTakerImbalance(candles[t]);
      takerImbalanceRaw[t] = imb;
      if (imb !== null) nativeTakerCount++;
    }
  }

  const hasNativeOrderflow = dataTier === 'orderflow_native' && nativeTakerCount >= Math.max(10, n * 0.5);
  const compressionBarsArr = computeCompressionStreak(volTermRatio, 0.85);

  const values = {} as Record<FeatureId, Array<number | null>>;
  for (const id of ALL_FEATURE_IDS) {
    values[id] = new Array<number | null>(n).fill(null);
  }
  const volRegime: Array<VolatilityTertile> = new Array(n).fill('mid');
  const session: UtcSessionBlock[] = new Array(n);

  // Compute strictly causal HTF levels & trends
  const htfSeries = buildCausalHtfFeatureSeries(
    candles,
    baseTimeframe,
    atrSpec,
    params.htfConfig
      ? {
          timeframes: params.htfConfig.timeframes,
          lookbackBars: params.htfConfig.lookbackBars,
          minTouches: params.htfConfig.minTouches,
          clusterTolerancePct: params.htfConfig.clusterTolerancePct,
          maxLevels: params.htfConfig.maxLevels,
        }
      : undefined
  );
  for (const key of Object.keys(htfSeries.values) as HtfFeatureId[]) {
    values[key] = htfSeries.values[key];
  }

  const prevDonchianHi = new Array<number | null>(n).fill(null);
  const prevDonchianLo = new Array<number | null>(n).fill(null);

  for (let t = 0; t < n; t++) {
    const c = candles[t];
    session[t] = getUtcSessionBlock(c.openTime);
    if (c.status === 'forming') continue;
    const a = atrSpec[t];

    values.utcHour[t] = new Date(c.openTime).getUTCHours();

    // Trend & EMA
    const ef = emaFast[t];
    const es = emaSlow[t];
    if (ef !== null && es !== null && es > 0) {
      values.emaFastSlowPct[t] = ((ef - es) / es) * 100;
    }
    if (es !== null && t >= 5 && emaSlow[t - 5] !== null && emaSlow[t - 5]! > 0) {
      values.emaSlowSlopePct[t] = ((es - emaSlow[t - 5]!) / emaSlow[t - 5]!) * 100;
    }
    if (es !== null && a !== null && a > 0) {
      values.priceVsEmaAtr[t] = (c.close - es) / a;
    }

    // Prior-window Donchian (strictly [t - donchianPeriod .. t - 1])
    if (t >= donchianPeriod) {
      let prevHi = -Infinity;
      let prevLo = Infinity;
      for (let i = t - donchianPeriod; i < t; i++) {
        if (candles[i].high > prevHi) prevHi = candles[i].high;
        if (candles[i].low < prevLo) prevLo = candles[i].low;
      }
      prevDonchianHi[t] = prevHi;
      prevDonchianLo[t] = prevLo;
      const span = prevHi - prevLo;
      if (span > 0) values.donchianPos[t] = (c.close - prevLo) / span;
      if (a !== null && a > 0) {
        values.breakoutHighAtr[t] = (c.close - prevHi) / a;
        values.breakoutLowAtr[t] = (prevLo - c.close) / a;
      }
      values.sweepHighRejection[t] = c.high > prevHi && c.close < prevHi ? 1 : 0;
      values.sweepLowRejection[t] = c.low < prevLo && c.close > prevLo ? 1 : 0;
    }

    // Prior-window 48-bar range
    if (t >= 48) {
      let hi48 = -Infinity;
      let lo48 = Infinity;
      for (let i = t - 48; i < t; i++) {
        if (candles[i].high > hi48) hi48 = candles[i].high;
        if (candles[i].low < lo48) lo48 = candles[i].low;
      }
      if (hi48 > lo48) values.rangePos48[t] = (c.close - lo48) / (hi48 - lo48);
    }

    // Momentum & Reversion
    values.rsi14[t] = rsi14[t];
    if (t >= 3 && rsi14[t] !== null && rsi14[t - 3] !== null) {
      values.rsi14Slope3[t] = rsi14[t]! - rsi14[t - 3]!;
    }
    if (t >= 20) {
      const ms20 = computePriorMeanStd(closes, t, 20);
      if (ms20) values.zScoreClose20[t] = (c.close - ms20.mean) / ms20.std;
    }
    if (t >= 48) {
      const ms48 = computePriorMeanStd(closes, t, 48);
      if (ms48) values.zScoreClose48[t] = (c.close - ms48.mean) / ms48.std;
    }
    if (t >= 6 && closes[t - 6] > 0) {
      values.roc6Pct[t] = ((c.close - closes[t - 6]) / closes[t - 6]) * 100;
    }
    if (t >= 24 && closes[t - 24] > 0) {
      values.roc24Pct[t] = ((c.close - closes[t - 24]) / closes[t - 24]) * 100;
    }

    values.clv[t] = computeClv(c);
    const range = c.high - c.low;
    if (a !== null && a > 0) {
      values.bodyAtr[t] = (c.close - c.open) / a;
      values.absBodyAtr[t] = Math.abs(c.close - c.open) / a;
    }
    if (range > 0) {
      values.upperWickRatio[t] = (c.high - Math.max(c.open, c.close)) / range;
      values.lowerWickRatio[t] = (Math.min(c.open, c.close) - c.low) / range;
    }

    // Volatility & Regime
    values.atrPct[t] = atrPct[t];
    values.volTermRatio[t] = volTermRatio[t];
    values.compressionBars[t] = compressionBarsArr[t];
    const atrPctRank = computePriorWindowPercentileRank(atrPct, t, 192, atrPct[t], 24);
    values.atrPercentile[t] = atrPctRank;
    if (atrPctRank !== null) {
      volRegime[t] = atrPctRank <= 1 / 3 ? 'low' : atrPctRank <= 2 / 3 ? 'mid' : 'high';
    }
    values.bbWidthPercentile[t] = computePriorWindowPercentileRank(bbWidth, t, 192, bbWidth[t], 24);

    // Path efficiency & deceleration
    const er12 = computePathEfficiency(candles, t, 12);
    const er24 = computePathEfficiency(candles, t, 24);
    values.pathEfficiency12[t] = er12;
    values.pathEfficiency24[t] = er24;
    if (er12 !== null && er24 !== null) values.efficiencyDelta[t] = er12 - er24;
    if (er24 !== null && t >= 24) {
      const sign = c.close >= closes[t - 24] ? 1 : -1;
      values.regimeTrendScore[t] = sign * er24;
    }
    values.deceleration12[t] = computeDeceleration(candles, atr48, t, 12);

    // Volume & Activity (causal prior 20 median)
    const medVol = computePriorWindowMedian(volumes, t, 20, 10);
    if (medVol !== null && medVol > 0) {
      values.volumeRatio20[t] = c.volume / medVol;
    }
    if (tradesArr[t] !== null) {
      const medTrades = computePriorWindowMedian(tradesArr, t, 20, 10);
      if (medTrades !== null && medTrades > 0) {
        values.tradesRatio20[t] = tradesArr[t]! / medTrades;
      }
    }

    // Native Orderflow ONLY (never falls back to CLV!)
    if (hasNativeOrderflow) {
      values.takerImbalance[t] = takerImbalanceRaw[t];
      values.takerImbalanceMa3[t] = computeTrailingMean3(takerImbalanceRaw, t);
      const tms = computePriorNullableMeanStd(takerImbalanceRaw, t, 20);
      if (tms && takerImbalanceRaw[t] !== null) {
        values.takerImbalanceZ20[t] = (takerImbalanceRaw[t]! - tms.mean) / tms.std;
      }
    }

    // ================================================================
    // Market Psychology & Crowd Behavior (100% Causal, Real Data Only)
    // ================================================================
    const volR = values.volumeRatio20[t] ?? 1;
    const uw = values.upperWickRatio[t] ?? 0;
    const lw = values.lowerWickRatio[t] ?? 0;
    const bAtr = values.bodyAtr[t] ?? 0;
    const z20 = values.zScoreClose20[t];
    const rsi = values.rsi14[t];
    const pVsEma = values.priceVsEmaAtr[t];

    if (a !== null && a > 0) {
      // 1. Panic / Capitulation sell intensity
      const dropAtr = Math.max(0, (c.open - c.close) / a);
      const lowerSaveAtr = lw * Math.max(0, (c.open - c.low) / a);
      const stretchDown = z20 !== null ? Math.max(0, -z20) : 0;
      const volPanic = Math.min(3.5, Math.max(0.4, volR));
      values.panicSellIntensity[t] = Math.min(
        6,
        (dropAtr * 0.45 + lowerSaveAtr * 0.8 + stretchDown * 0.35) * Math.sqrt(volPanic)
      );

      // 2. Greed / FOMO chase score
      const stretchUp = pVsEma ?? 0;
      const zVal = z20 ?? 0;
      const rsiBias = rsi !== null ? (rsi - 50) / 25 : 0;
      const chaseBoost = c.close > c.open && volR > 1.2 ? Math.min(1.5, (volR - 1) * 0.55) : 0;
      values.greedChaseZ[t] = Math.max(-4, Math.min(6, 0.42 * stretchUp + 0.38 * zVal + 0.35 * rsiBias + chaseBoost));

      // 3. Trapped Buyers & 4. Trapped Sellers over last 3 closed bars vs prior Donchian levels
      const refHi = prevDonchianHi[t];
      const refLo = prevDonchianLo[t];
      let trappedBull = 0;
      let trappedBear = 0;
      if (refHi !== null && t >= 2) {
        const recentHi = Math.max(c.high, candles[t - 1].high, candles[t - 2].high);
        if (recentHi > refHi && c.close < refHi) {
          const overshootAtr = Math.min(2.5, (recentHi - refHi) / a);
          const snapBackAtr = Math.min(2.5, Math.max(0, (recentHi - c.close) / a));
          const bearConfirm = (c.close < c.open ? 0.5 : 0) + uw * 0.8;
          trappedBull = Math.min(6, (overshootAtr + snapBackAtr * 0.7 + bearConfirm) * Math.min(1.8, Math.sqrt(Math.max(0.5, volR))));
        }
      }
      if (refLo !== null && t >= 2) {
        const recentLo = Math.min(c.low, candles[t - 1].low, candles[t - 2].low);
        if (recentLo < refLo && c.close > refLo) {
          const overshootAtr = Math.min(2.5, (refLo - recentLo) / a);
          const snapBackAtr = Math.min(2.5, Math.max(0, (c.close - recentLo) / a));
          const bullConfirm = (c.close > c.open ? 0.5 : 0) + lw * 0.8;
          trappedBear = Math.min(6, (overshootAtr + snapBackAtr * 0.7 + bullConfirm) * Math.min(1.8, Math.sqrt(Math.max(0.5, volR))));
        }
      }
      values.trappedBuyersScore[t] = trappedBull;
      values.trappedSellersScore[t] = trappedBear;

      // 5. Effort vs Result (OHLCV volume effort vs price progress / tail absorption)
      const absBody = Math.abs(bAtr);
      const excessEffort = Math.max(0, volR - 1);
      const wickDiff = lw - uw; // >0 = buying absorption tail, <0 = selling supply wick
      const rawEffortDiv = excessEffort > 0 ? (excessEffort / Math.max(0.25, absBody + 0.25)) * Math.sign(wickDiff + bAtr * 0.35) : 0;
      values.effortVsResult[t] = Math.max(-5, Math.min(5, rawEffortDiv));

      // 6. Level Acceptance vs Rejection around HTF / Donchian boundary
      const activeSup = htfSeries.activeSupportPrice[t] ?? refLo;
      const activeRes = htfSeries.activeResistancePrice[t] ?? refHi;
      let accScore = 0;
      if (activeRes !== null && c.high >= activeRes - 0.3 * a) {
        if (c.close > activeRes + 0.1 * a && bAtr > 0.25) accScore += 0.75;
        else if (c.high > activeRes && c.close < activeRes) accScore -= 0.85;
      }
      if (activeSup !== null && c.low <= activeSup + 0.3 * a) {
        if (c.close < activeSup - 0.1 * a && bAtr < -0.25) accScore += 0.75; // acceptance breakdown
        else if (c.low < activeSup && c.close > activeSup) accScore -= 0.85; // rejected breakdown (bounce)
      }
      values.levelAcceptanceScore[t] = Math.max(-1, Math.min(1, accScore));

      // 7. Failed breakout count over prior 24 bars
      let fbCount = 0;
      const fbStart = Math.max(0, t - 23);
      for (let k = fbStart; k <= t; k++) {
        if (values.sweepHighRejection[k] === 1 || values.sweepLowRejection[k] === 1) fbCount++;
      }
      values.failedBreakoutCount24[t] = fbCount;

      // 8. Range dwell ratio 24 (how crowded / rotational price action has been)
      if (t >= 24) {
        let dwellHits = 0;
        let validDwell = 0;
        for (let k = t - 23; k <= t; k++) {
          const rp = values.rangePos48[k];
          if (rp !== null) {
            validDwell++;
            if (rp >= 0.2 && rp <= 0.8) dwellHits++;
          }
        }
        if (validDwell >= 8) {
          values.rangeDwellRatio24[t] = dwellHits / validDwell;
        }
      }

      // 9. Post-spike follow-through over recent [t-4 .. t-1] volume spike
      let followThrough = 0;
      for (let k = t - 1; k >= Math.max(0, t - 4); k--) {
        const kv = values.volumeRatio20[k];
        if (kv !== null && kv >= 1.75) {
          const spikeDir = candles[k].close >= candles[k].open ? 1 : -1;
          followThrough = Math.max(-3, Math.min(3, ((c.close - candles[k].close) / a) * spikeDir));
          break;
        }
      }
      values.postSpikeFollowThrough[t] = followThrough;

      // 10. Exhaustion / Capitulation composite
      const absZ = z20 !== null ? Math.abs(z20) : 0;
      const rsiExtreme = rsi !== null ? Math.max(0, Math.abs(rsi - 50) - 20) / 15 : 0;
      const maxWick = Math.max(uw, lw);
      const volClimax = volR > 1.3 ? Math.min(2, (volR - 1) * 0.8) : 0;
      values.exhaustionCapitulationScore[t] = Math.min(
        6,
        Math.max(0, absZ - 0.8) * 0.8 + rsiExtreme * 1.1 + maxWick * 1.4 + volClimax * 0.65
      );

      // 11. Indecision / High-volume churn without net displacement
      if (t >= 3) {
        const netDispAtr = Math.abs(c.close - closes[t - 3]) / a;
        const barRangeAtr = range / a;
        values.indecisionChurnScore[t] = Math.min(
          6,
          (Math.max(0.5, volR) * barRangeAtr) / Math.max(0.25, netDispAtr + 0.25)
        );
      }

      // 12. Native Orderflow Absorption ONLY when native taker fields are available
      if (hasNativeOrderflow && takerImbalanceRaw[t] !== null) {
        const tImb = takerImbalanceRaw[t]!;
        // Bearish taker flow (-tImb) + price holds/closes positive or long lower wick => + absorption (bullish)
        // Bullish taker flow (+tImb) + price stalls/closes down or long upper wick => - absorption (bearish)
        const priceResistance = bAtr * 0.7 + (lw - uw) * 0.9;
        if (Math.sign(tImb) !== Math.sign(priceResistance) && Math.abs(tImb) > 0.1) {
          values.orderflowAbsorption[t] = Math.max(
            -5,
            Math.min(5, -tImb * Math.min(3, Math.max(0.8, volR)) * (1 + Math.abs(priceResistance)))
          );
        } else {
          values.orderflowAbsorption[t] = 0;
        }
      }
    }
  }

  return {
    length: n,
    dataTier,
    hasNativeOrderflow,
    atr: atrSpec,
    volRegime,
    session,
    htfSegments: htfSeries.segments,
    values,
  };
}
