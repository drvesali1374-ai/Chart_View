import type { Candle, ExchangeId, MarketType, TimeframeId } from '../../../types/market';
import type { DataTier, TrendFeatureMeta } from '../../../types/trendForensics';
import { buildAdaptiveFeatureSeries } from '../../adaptive/features/adaptiveFeatures';

export interface ForensicsAuxSeries {
  symbol: string;
  timeframe: TimeframeId;
  candles: Candle[];
}

export interface ForensicsFeatureMatrix {
  catalog: TrendFeatureMeta[];
  featureIds: string[];
  dataTier: DataTier;
  rows: Array<Record<string, number | null>>;
  missingRatesPct: Record<string, number>;
  hasCrossAsset: boolean;
  hasDerivatives: false;
}

const BASE_FEATURE_CATALOG: TrendFeatureMeta[] = [
  // Candle Microstructure
  { id: 'bodyPct', labelFa: 'بدنه کندل (%)', group: 'candle_micro', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'اندازه بدنه نسبت به قیمت بازشدن' },
  { id: 'bodyToRange', labelFa: 'نسبت بدنه به رنج', group: 'candle_micro', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'شدت قطعیت کندل (۰ تا ۱)' },
  { id: 'upperWickRatio', labelFa: 'سایه بالایی', group: 'candle_micro', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'نسبت سایه بالا به کل رنج کندل' },
  { id: 'lowerWickRatio', labelFa: 'سایه پایینی', group: 'candle_micro', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'نسبت سایه پایین به کل رنج کندل' },
  { id: 'clv', labelFa: 'موقعیت بسته شدن (CLV)', group: 'candle_micro', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'Close Location Value (-1 تا +1)' },
  { id: 'consecutiveBullBars', labelFa: 'کندل‌های صعودی متوالی', group: 'candle_micro', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'تعداد کندل‌های سبز پیاپی تا این کندل' },
  { id: 'consecutiveBearBars', labelFa: 'کندل‌های نزولی متوالی', group: 'candle_micro', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'تعداد کندل‌های قرمز پیاپی تا این کندل' },
  { id: 'isInsideBar', labelFa: 'Inside Bar', group: 'candle_micro', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'فشردگی کامل کندل داخل کندل قبل' },
  { id: 'isOutsideBar', labelFa: 'Outside Bar', group: 'candle_micro', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'پوشش کامل سقف و کف کندل قبل' },
  { id: 'engulfingStrength', labelFa: 'قدرت Engulfing', group: 'candle_micro', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'نسبت بدنه پوششی صعودی (+) یا نزولی (-)' },
  { id: 'bodyExpansionShift', labelFa: 'رشد تدریجی بدنه', group: 'candle_micro', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'تغییر نسبت بدنه ۳ کندل اخیر به ۱۰ کندل قبل' },

  // Volatility
  { id: 'atrPct', labelFa: 'ATR (%)', group: 'volatility', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'نوسان نسبی Wilder ATR 14' },
  { id: 'parkinsonVol', labelFa: 'نوسان Parkinson', group: 'volatility', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'برآوردگر نوسان مبتنی بر High/Low' },
  { id: 'garmanKlassVol', labelFa: 'نوسان Garman-Klass', group: 'volatility', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'برآوردگر نوسان OHLC بدون نگاه به آینده' },
  { id: 'volOfVol', labelFa: 'نوسانِ نوسان (Vol-of-Vol)', group: 'volatility', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'انحراف معیار نوسان در ۲۰ کندل اخیر' },
  { id: 'compressionStreak', labelFa: 'توالی فشردگی نوسان', group: 'volatility', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'تعداد کندل‌های پیاپی کم‌نوسان' },
  { id: 'bbWidthPct', labelFa: 'عرض باند بولینگر', group: 'volatility', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'پهنای باند بولینگر ۲۰ تایی (%)' },
  { id: 'realizedVolRatio', labelFa: 'نسبت نوسان کوتاه به بلند', group: 'volatility', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'نسبت EWMA/Realized Vol (از موتور Adaptive)' },

  // Volume & Activity
  { id: 'volumeRatio', labelFa: 'نسبت حجم به میانه', group: 'volume_activity', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'حجم جاری نسبت به میانه گذشته' },
  { id: 'avgTradeSizeRatio', labelFa: 'نسبت میانگین اندازه معامله', group: 'volume_activity', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'QuoteVolume/Trades نسبت به گذشته (بدون جایگزینی جعلی)' },
  { id: 'volPriceDivergence', labelFa: 'واگرایی حجم-قیمت', group: 'volume_activity', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'تفاوت جهت مومنتوم قیمت و فشار حجم' },
  { id: 'pricePerVolumeRatio', labelFa: 'اثر قیمت بر واحد حجم', group: 'volume_activity', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'میزان جابه‌جایی قیمت به ازای حجم' },

  // Native Orderflow (strictly null when not orderflow_native)
  { id: 'takerImbalance1', labelFa: 'عدم تعادل Taker (۱ کندل)', group: 'orderflow_native', requiresOrderflowNative: true, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'فقط برای داده‌های با taker_buy_base_volume واقعی' },
  { id: 'takerImbalance3', labelFa: 'عدم تعادل Taker (۳ کندل)', group: 'orderflow_native', requiresOrderflowNative: true, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'میانگین عدم تعادل خریدار/فروشنده واقعی' },
  { id: 'orderflowAbsorption', labelFa: 'جذب سفارش (Orderflow)', group: 'orderflow_native', requiresOrderflowNative: true, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'نشانگر جذب خرید یا فروش در سطح قیمت' },

  // Momentum & Trend
  { id: 'rsi14', labelFa: 'RSI (14)', group: 'momentum_trend', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'شاخص قدرت نسبی' },
  { id: 'roc5', labelFa: 'نرخ تغییر ROC (5)', group: 'momentum_trend', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'بازدهی ۵ کندل گذشته (%)' },
  { id: 'roc12', labelFa: 'نرخ تغییر ROC (12)', group: 'momentum_trend', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'بازدهی ۱۲ کندل گذشته (%)' },
  { id: 'roc24', labelFa: 'نرخ تغییر ROC (24)', group: 'momentum_trend', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'بازدهی ۲۴ کندل گذشته (%)' },
  { id: 'macdHistAtr', labelFa: 'هیستوگرام MACD / ATR', group: 'momentum_trend', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'شتاب تقاطع میانگین‌های ۱۲ و ۲۶ نرمال‌شده با ATR' },
  { id: 'adx14', labelFa: 'ADX (14)', group: 'momentum_trend', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'قدرت کلی روند بدون جهت' },
  { id: 'diSpread', labelFa: 'اختلاف DI+ و DI-', group: 'momentum_trend', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'جهت و برتری فشار خریدار یا فروشنده در DMI' },
  { id: 'emaSlopeFast', labelFa: 'شیب EMA سریع (20)', group: 'momentum_trend', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'نرخ تغییر نرمال‌شده EMA20' },
  { id: 'emaSlopeSlow', labelFa: 'شیب EMA کند (50)', group: 'momentum_trend', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'نرخ تغییر نرمال‌شده EMA50' },
  { id: 'distFromEma20Atr', labelFa: 'فاصله تا EMA20 (ATR)', group: 'momentum_trend', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'فاصله قیمت فعلی تا میانگین ۲۰ بر حسب ATR' },
  { id: 'pathEfficiency12', labelFa: 'کارایی مسیر (12)', group: 'momentum_trend', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'نسبت حرکت خالص به کل مسیر (۰ تا ۱)' },

  // Structure & HTF
  { id: 'recentHhCount', labelFa: 'تعداد HH اخیر', group: 'structure_htf', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'تعداد سقف‌های بالاتر در ۲۴ کندل گذشته' },
  { id: 'recentLlCount', labelFa: 'تعداد LL اخیر', group: 'structure_htf', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'تعداد کف‌های پایین‌تر در ۲۴ کندل گذشته' },
  { id: 'swingHighDistAtr', labelFa: 'فاصله تا سقف سوئینگ (ATR)', group: 'structure_htf', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'فاصله تا بالاترین سقف ۲۰ کندل گذشته' },
  { id: 'swingLowDistAtr', labelFa: 'فاصله تا کف سوئینگ (ATR)', group: 'structure_htf', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'فاصله تا پایین‌ترین کف ۲۰ کندل گذشته' },
  { id: 'sweepReclaimSignal', labelFa: 'سیگنال Sweep / Reclaim', group: 'structure_htf', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: '+1 جاروی کف و بازگشت، -1 جاروی سقف و بازگشت' },
  { id: 'rangeDwellRatio', labelFa: 'زمان ماندگاری در رنج', group: 'structure_htf', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'نسبت کندل‌های ۲۰ دوره اخیر داخل باند میانی' },
  { id: 'htfTrend1h', labelFa: 'روند تایم‌فریم 1h (علّی)', group: 'structure_htf', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'جهت روند ۱ ساعته فقط از کندل‌های بسته‌شده' },
  { id: 'htfRoomToLongAtr', labelFa: 'فاصله تا مقاومت HTF', group: 'structure_htf', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'فضای حرکتی صعودی تا سطح کلیدی' },

  // Market Psychology (reused from Discovery v11/v12)
  { id: 'trappedBuyersScore', labelFa: 'امتیاز خریداران گیر افتاده', group: 'psychology', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'احتمال تله صعودی و فشار استاپ لانگ' },
  { id: 'trappedSellersScore', labelFa: 'امتیاز فروشندگان گیر افتاده', group: 'psychology', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'احتمال تله نزولی و شورت اسکوئیز' },
  { id: 'panicSellIntensity', labelFa: 'شدت فروش هیجانی', group: 'psychology', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'شدت کاپیتولاسیون فروش در کندل‌های اخیر' },
  { id: 'greedChaseZ', labelFa: 'تعقیب هیجانی خرید (Z)', group: 'psychology', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'شتاب خرید بیش از حد نسبت به گذشته' },
  { id: 'effortVsResult', labelFa: 'تلاش در برابر نتیجه', group: 'psychology', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'مقایسه حجم صرف‌شده با تغییر واقعی قیمت' },
  { id: 'exhaustionCapitulationScore', labelFa: 'امتیاز فرسایش و تسلیم', group: 'psychology', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'نشانه‌های پایان فشار یک‌طرفه بازار' },

  // Cross-Asset Causal Context (populated strictly when aux datasets exist)
  { id: 'relativeStrengthVsLeader', labelFa: 'قدرت نسبی به نماد مرجع', group: 'cross_asset', requiresOrderflowNative: false, requiresCrossAsset: true, requiresDerivatives: false, descriptionFa: 'تفاضل بازدهی ۶ کندله نسبت به BTC/مرجع (هم‌تراز علّی)' },
  { id: 'crossAssetBreadthPct', labelFa: 'پهنای بازار (%)', group: 'cross_asset', requiresOrderflowNative: false, requiresCrossAsset: true, requiresDerivatives: false, descriptionFa: 'درصد نمادهای کمکی با بازدهی مثبت' },
  { id: 'crossAssetPctAboveEma', labelFa: 'درصد بالای EMA20', group: 'cross_asset', requiresOrderflowNative: false, requiresCrossAsset: true, requiresDerivatives: false, descriptionFa: 'درصد نمادهای کمکی بالای میانگین ۲۰' },
  { id: 'crossAssetMedianRet', labelFa: 'میانه بازدهی بازار', group: 'cross_asset', requiresOrderflowNative: false, requiresCrossAsset: true, requiresDerivatives: false, descriptionFa: 'میانه بازدهی هم‌زمان نمادهای کمکی' },
  { id: 'crossAssetDispersion', labelFa: 'پراکندگی بازدهی بازار', group: 'cross_asset', requiresOrderflowNative: false, requiresCrossAsset: true, requiresDerivatives: false, descriptionFa: 'انحراف معیار بازدهی نمادهای کمکی' },
  { id: 'crossAssetCorrShift', labelFa: 'تغییر همبستگی با مرجع', group: 'cross_asset', requiresOrderflowNative: false, requiresCrossAsset: true, requiresDerivatives: false, descriptionFa: 'تغییر همبستگی غلتان ۱۲ در برابر ۴۸ کندل' },

  // Time / Session
  { id: 'utcHourSin', labelFa: 'ساعت UTC (سینوسی)', group: 'time_session', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'چرخه ۲۴ ساعته بازار' },
  { id: 'utcHourCos', labelFa: 'ساعت UTC (کسینوسی)', group: 'time_session', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: 'چرخه ۲۴ ساعته بازار' },
  { id: 'dayOfWeek', labelFa: 'روز هفته (UTC)', group: 'time_session', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: false, descriptionFa: '۰ تا ۶ (یکشنبه تا شنبه)' },

  // Derivatives optional metadata (always null when unavailable — NEVER fabricated)
  { id: 'fundingRate', labelFa: 'Funding Rate', group: 'derivatives', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: true, descriptionFa: 'داده واقعی مشتقات — در نبود منبع null می‌ماند' },
  { id: 'openInterestChangePct', labelFa: 'تغییر Open Interest (%)', group: 'derivatives', requiresOrderflowNative: false, requiresCrossAsset: false, requiresDerivatives: true, descriptionFa: 'داده واقعی مشتقات — در نبود منبع null می‌ماند' },
];

export const TREND_FORENSICS_FEATURE_CATALOG: TrendFeatureMeta[] = BASE_FEATURE_CATALOG;
export const TREND_FORENSICS_ALLOWED_FEATURE_IDS = new Set(BASE_FEATURE_CATALOG.map((f) => f.id));

function computeEmaArray(values: number[], period: number): Array<number | null> {
  const out = new Array<number | null>(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function computeAdxDmi(candles: Candle[], period = 14): {
  adx: Array<number | null>;
  diPlus: Array<number | null>;
  diMinus: Array<number | null>;
} {
  const n = candles.length;
  const adx = new Array<number | null>(n).fill(null);
  const diPlus = new Array<number | null>(n).fill(null);
  const diMinus = new Array<number | null>(n).fill(null);
  if (n < period * 2 + 1) return { adx, diPlus, diMinus };

  let trS = 0;
  let dmPS = 0;
  let dmMS = 0;
  const dxArr: number[] = [];

  for (let i = 1; i < n; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    const up = c.high - p.high;
    const dn = p.low - c.low;
    const dmP = up > dn && up > 0 ? up : 0;
    const dmM = dn > up && dn > 0 ? dn : 0;
    const tr = Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));

    if (i <= period) {
      trS += tr;
      dmPS += dmP;
      dmMS += dmM;
      if (i === period) {
        const dp = trS > 0 ? (dmPS / trS) * 100 : 0;
        const dm = trS > 0 ? (dmMS / trS) * 100 : 0;
        diPlus[i] = dp;
        diMinus[i] = dm;
        dxArr.push(dp + dm > 0 ? (Math.abs(dp - dm) / (dp + dm)) * 100 : 0);
      }
    } else {
      trS = trS - trS / period + tr;
      dmPS = dmPS - dmPS / period + dmP;
      dmMS = dmMS - dmMS / period + dmM;
      const dp = trS > 0 ? (dmPS / trS) * 100 : 0;
      const dm = trS > 0 ? (dmMS / trS) * 100 : 0;
      diPlus[i] = dp;
      diMinus[i] = dm;
      const dx = dp + dm > 0 ? (Math.abs(dp - dm) / (dp + dm)) * 100 : 0;
      dxArr.push(dx);
      if (dxArr.length === period) {
        let sum = 0;
        for (const v of dxArr) sum += v;
        adx[i] = sum / period;
      } else if (dxArr.length > period) {
        const prevAdx = adx[i - 1] ?? dx;
        adx[i] = (prevAdx * (period - 1) + dx) / period;
      }
    }
  }
  return { adx, diPlus, diMinus };
}

function causalLastIndexAtOrBefore(candles: Candle[], targetCloseTimeMs: number, hint: number): number {
  let idx = Math.max(0, Math.min(candles.length - 1, hint));
  while (idx + 1 < candles.length && candles[idx + 1].closeTime <= targetCloseTimeMs) {
    idx++;
  }
  if (candles[idx].closeTime > targetCloseTimeMs) return -1;
  return idx;
}

function pearsonCorr(xs: number[], ys: number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 6) return null;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += xs[i];
    my += ys[i];
  }
  mx /= n;
  my /= n;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    cov += dx * dy;
    vx += dx * dx;
    vy += dy * dy;
  }
  if (vx <= 1e-12 || vy <= 1e-12) return null;
  return cov / Math.sqrt(vx * vy);
}

/**
 * Builds the unified, strictly causal Trend Forensics feature matrix.
 * Reuses `buildFeatureMatrix` (Discovery v11/v12) and `buildAdaptiveFeatureSeries` (v13)
 * with zero duplicate indicator engines. Strictly honors dataTier (never substitutes CLV/0 for missing orderflow).
 */
export function buildForensicsFeatureMatrix(params: {
  candles: Candle[];
  timeframe: TimeframeId;
  dataTier: DataTier;
  datasetId?: string;
  symbol?: string;
  exchange?: ExchangeId;
  marketType?: MarketType;
  auxSeries?: ForensicsAuxSeries[];
}): ForensicsFeatureMatrix {
  const { candles, timeframe, dataTier } = params;
  const n = candles.length;
  const auxSeries = (params.auxSeries ?? []).filter((a) => a.candles.length >= 25);
  const hasCrossAsset = auxSeries.length > 0;
  const isOrderflowNative = dataTier === 'orderflow_native';

  // Reuse Adaptive Feature Series (which internally builds Discovery's FeatureMatrix — zero duplication!)
  const adaptiveSeries = buildAdaptiveFeatureSeries({
    datasetId: params.datasetId ?? 'forensics',
    symbol: params.symbol ?? 'SYMBOL',
    exchange: params.exchange ?? (isOrderflowNative ? 'binance' : 'simulator'),
    marketType: params.marketType ?? 'futures',
    timeframe,
    rawCandles: candles,
    useOrderflowIfAvailable: isOrderflowNative,
    useMultiAssetIfAvailable: false,
  });
  const discMatrix = adaptiveSeries.baseMatrix;

  const closes = candles.map((c) => c.close);
  const ema12 = computeEmaArray(closes, 12);
  const ema20 = computeEmaArray(closes, 20);
  const ema26 = computeEmaArray(closes, 26);
  const ema50 = computeEmaArray(closes, 50);
  const macdLine = closes.map((_, i) =>
    ema12[i] !== null && ema26[i] !== null ? ema12[i]! - ema26[i]! : null
  );
  const macdValidValues = macdLine.map((v) => v ?? 0);
  const macdSig = computeEmaArray(macdValidValues, 9);
  const { adx, diPlus, diMinus } = computeAdxDmi(candles, 14);

  // Precompute Parkinson & Garman-Klass per bar
  const pkSeries: number[] = new Array(n).fill(0);
  const gkSeries: number[] = new Array(n).fill(0);
  const bodyRatioSeries: number[] = new Array(n).fill(0);
  const avgTradeSizeSeries: Array<number | null> = new Array(n).fill(null);
  const ret1Series: number[] = new Array(n).fill(0);

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const hl = c.low > 0 ? Math.log(c.high / c.low) : 0;
    const co = c.open > 0 ? Math.log(c.close / c.open) : 0;
    pkSeries[i] = Math.sqrt((hl * hl) / (4 * Math.LN2)) * 100;
    const gkVar = 0.5 * hl * hl - (2 * Math.LN2 - 1) * co * co;
    gkSeries[i] = Math.sqrt(Math.max(0, gkVar)) * 100;
    const rng = Math.max(1e-9, c.high - c.low);
    bodyRatioSeries[i] = Math.abs(c.close - c.open) / rng;
    if (c.quoteVolume !== undefined && c.quoteVolume !== null && c.tradesCount && c.tradesCount > 0) {
      avgTradeSizeSeries[i] = c.quoteVolume / c.tradesCount;
    }
    if (i > 0 && candles[i - 1].close > 0) {
      ret1Series[i] = (c.close - candles[i - 1].close) / candles[i - 1].close;
    }
  }

  // Precompute aux EMAs and pointers for strict closeTime alignment
  const auxPrepared = auxSeries.map((a) => ({
    symbol: a.symbol,
    candles: a.candles,
    ema20: computeEmaArray(a.candles.map((c) => c.close), 20),
    ptr: 0,
  }));

  let consBull = 0;
  let consBear = 0;

  const discCols = discMatrix.values as Record<string, Array<number | null>>;

  const pickDisc = (idx: number, key: string): number | null => {
    const arr = discCols[key];
    if (arr && idx < arr.length) {
      const v = arr[idx];
      return v !== null && v !== undefined && Number.isFinite(v) ? v : null;
    }
    return null;
  };

  const rows: Array<Record<string, number | null>> = new Array(n);
  const missingCounts: Record<string, number> = {};
  for (const meta of BASE_FEATURE_CATALOG) missingCounts[meta.id] = 0;

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const prev = i > 0 ? candles[i - 1] : null;
    const isBull = c.close > c.open;
    const isBear = c.close < c.open;
    if (isBull) {
      consBull++;
      consBear = 0;
    } else if (isBear) {
      consBear++;
      consBull = 0;
    } else {
      consBull = 0;
      consBear = 0;
    }

    const rng = Math.max(1e-9, c.high - c.low);
    const body = Math.abs(c.close - c.open);
    const bodyPct = c.open > 0 ? ((c.close - c.open) / c.open) * 100 : 0;
    const bodyToRange = body / rng;
    const upperWickRatio = (c.high - Math.max(c.open, c.close)) / rng;
    const lowerWickRatio = (Math.min(c.open, c.close) - c.low) / rng;
    const clv = ((c.close - c.low) - (c.high - c.close)) / rng;

    const isInsideBar = prev ? (c.high <= prev.high && c.low >= prev.low ? 1 : 0) : null;
    const isOutsideBar = prev ? (c.high >= prev.high && c.low <= prev.low ? 1 : 0) : null;
    let engulfingStrength: number | null = null;
    if (prev) {
      const prevBody = Math.abs(prev.close - prev.open);
      const bullEng = c.close > c.open && prev.close < prev.open && c.close >= prev.open && c.open <= prev.close;
      const bearEng = c.close < c.open && prev.close > prev.open && c.close <= prev.open && c.open >= prev.close;
      if (bullEng) engulfingStrength = prevBody > 0 ? body / prevBody : 1;
      else if (bearEng) engulfingStrength = prevBody > 0 ? -(body / prevBody) : -1;
      else engulfingStrength = 0;
    }

    let bodyExpansionShift: number | null = null;
    if (i >= 13) {
      const recent3 = (bodyRatioSeries[i] + bodyRatioSeries[i - 1] + bodyRatioSeries[i - 2]) / 3;
      let prior10 = 0;
      for (let k = i - 12; k <= i - 3; k++) prior10 += bodyRatioSeries[k];
      prior10 /= 10;
      bodyExpansionShift = prior10 > 1e-6 ? recent3 / prior10 : null;
    }

    // Vol-of-vol (std of pkSeries over prior 20 bars)
    let volOfVol: number | null = null;
    if (i >= 20) {
      let m = 0;
      for (let k = i - 19; k <= i; k++) m += pkSeries[k];
      m /= 20;
      let v = 0;
      for (let k = i - 19; k <= i; k++) {
        const d = pkSeries[k] - m;
        v += d * d;
      }
      volOfVol = Math.sqrt(v / 19);
    }

    // Avg trade size ratio (strictly causal vs prior 20 bars, null if unavailable)
    let avgTradeSizeRatio: number | null = null;
    if (avgTradeSizeSeries[i] !== null && i >= 20) {
      const priorVals: number[] = [];
      for (let k = i - 20; k < i; k++) {
        if (avgTradeSizeSeries[k] !== null) priorVals.push(avgTradeSizeSeries[k]!);
      }
      if (priorVals.length >= 10) {
        const meanPrior = priorVals.reduce((a, b) => a + b, 0) / priorVals.length;
        avgTradeSizeRatio = meanPrior > 0 ? avgTradeSizeSeries[i]! / meanPrior : null;
      }
    }

    const atrPct = pickDisc(i, 'atrPct') ?? (adaptiveSeries.realizedVol24[i] ?? null);
    const atrAbs = atrPct !== null && c.close > 0 ? (atrPct / 100) * c.close : null;

    // ROC multi-horizon
    const roc = (lag: number): number | null => {
      if (i < lag || candles[i - lag].close <= 0) return null;
      return ((c.close - candles[i - lag].close) / candles[i - lag].close) * 100;
    };
    const roc5 = roc(5);
    const roc12 = roc(12);
    const roc24 = roc(24);

    // Volume-price divergence (sign disagreement magnitude between price roc5 and volume ratio - 1)
    const volumeRatio = pickDisc(i, 'volumeRatio20');
    const volPriceDivergence =
      roc5 !== null && volumeRatio !== null
        ? Number(((roc5 > 0 ? 1 : -1) * (volumeRatio - 1) * -1).toFixed(4))
        : null;
    const pricePerVolumeRatio =
      c.volume > 0 ? (Math.abs(c.close - c.open) / Math.max(1e-9, c.open)) / (c.volume / Math.max(1e-9, c.volume + 1)) : null;

    // MACD hist / ATR
    let macdHistAtr: number | null = null;
    if (macdLine[i] !== null && macdSig[i] !== null && atrAbs !== null && atrAbs > 0) {
      macdHistAtr = (macdLine[i]! - macdSig[i]!) / atrAbs;
    }

    const emaSlopeFast =
      i >= 5 && ema20[i] !== null && ema20[i - 5] !== null && ema20[i - 5]! > 0
        ? ((ema20[i]! - ema20[i - 5]!) / ema20[i - 5]!) * 100
        : null;
    const emaSlopeSlow =
      i >= 10 && ema50[i] !== null && ema50[i - 10] !== null && ema50[i - 10]! > 0
        ? ((ema50[i]! - ema50[i - 10]!) / ema50[i - 10]!) * 100
        : null;
    const distFromEma20Atr =
      ema20[i] !== null && atrAbs !== null && atrAbs > 0 ? (c.close - ema20[i]!) / atrAbs : null;

    // Path efficiency 12
    let pathEfficiency12: number | null = null;
    if (i >= 12) {
      const net = Math.abs(c.close - candles[i - 12].close);
      let path = 0;
      for (let k = i - 11; k <= i; k++) path += Math.abs(candles[k].close - candles[k - 1].close);
      pathEfficiency12 = path > 1e-9 ? net / path : 0;
    }

    // Recent HH/LL & swing distances over prior 20 bars
    let recentHhCount: number | null = null;
    let recentLlCount: number | null = null;
    let swingHighDistAtr: number | null = null;
    let swingLowDistAtr: number | null = null;
    let sweepReclaimSignal: number | null = null;
    let rangeDwellRatio: number | null = null;

    if (i >= 20) {
      let hi20 = -Infinity;
      let lo20 = Infinity;
      let hh = 0;
      let ll = 0;
      for (let k = i - 20; k < i; k++) {
        if (candles[k].high > hi20) {
          hi20 = candles[k].high;
          hh++;
        }
        if (candles[k].low < lo20) {
          lo20 = candles[k].low;
          ll++;
        }
      }
      recentHhCount = hh;
      recentLlCount = ll;
      if (atrAbs !== null && atrAbs > 0) {
        swingHighDistAtr = (hi20 - c.close) / atrAbs;
        swingLowDistAtr = (c.close - lo20) / atrAbs;
      }
      if (c.low < lo20 && c.close > lo20) sweepReclaimSignal = 1;
      else if (c.high > hi20 && c.close < hi20) sweepReclaimSignal = -1;
      else sweepReclaimSignal = 0;

      const midLo = lo20 + (hi20 - lo20) * 0.25;
      const midHi = lo20 + (hi20 - lo20) * 0.75;
      let inside = 0;
      for (let k = i - 19; k <= i; k++) {
        if (candles[k].close >= midLo && candles[k].close <= midHi) inside++;
      }
      rangeDwellRatio = inside / 20;
    }

    // Strict causal cross-asset alignment (`aux.closeTime <= primary.closeTime`)
    let relativeStrengthVsLeader: number | null = null;
    let crossAssetBreadthPct: number | null = null;
    let crossAssetPctAboveEma: number | null = null;
    let crossAssetMedianRet: number | null = null;
    let crossAssetDispersion: number | null = null;
    let crossAssetCorrShift: number | null = null;

    if (hasCrossAsset) {
      const auxRets6: number[] = [];
      let aboveEmaCount = 0;
      let emaValidCount = 0;

      for (let aIdx = 0; aIdx < auxPrepared.length; aIdx++) {
        const aux = auxPrepared[aIdx];
        const j = causalLastIndexAtOrBefore(aux.candles, c.closeTime, aux.ptr);
        if (j >= 0) aux.ptr = j;
        if (j >= 6 && aux.candles[j - 6].close > 0) {
          const r6 = ((aux.candles[j].close - aux.candles[j - 6].close) / aux.candles[j - 6].close) * 100;
          auxRets6.push(r6);
          if (aIdx === 0) {
            const selfR6 = i >= 6 && candles[i - 6].close > 0 ? ((c.close - candles[i - 6].close) / candles[i - 6].close) * 100 : null;
            if (selfR6 !== null) relativeStrengthVsLeader = selfR6 - r6;

            // Correlation shift (12 vs 48)
            if (i >= 48 && j >= 48) {
              const p12: number[] = [];
              const a12: number[] = [];
              const p48: number[] = [];
              const a48: number[] = [];
              for (let k = 0; k < 48; k++) {
                const pr = ret1Series[i - k];
                const ar = aux.candles[j - k - 1]?.close > 0
                  ? (aux.candles[j - k].close - aux.candles[j - k - 1].close) / aux.candles[j - k - 1].close
                  : 0;
                p48.push(pr);
                a48.push(ar);
                if (k < 12) {
                  p12.push(pr);
                  a12.push(ar);
                }
              }
              const c12 = pearsonCorr(p12, a12);
              const c48 = pearsonCorr(p48, a48);
              if (c12 !== null && c48 !== null) crossAssetCorrShift = c12 - c48;
            }
          }
        }
        if (j >= 20 && aux.ema20[j] !== null) {
          emaValidCount++;
          if (aux.candles[j].close > aux.ema20[j]!) aboveEmaCount++;
        }
      }

      if (auxRets6.length > 0) {
        crossAssetBreadthPct = (auxRets6.filter((r) => r > 0).length / auxRets6.length) * 100;
        const sorted = [...auxRets6].sort((a, b) => a - b);
        crossAssetMedianRet = sorted[Math.floor(sorted.length / 2)];
        const mean = auxRets6.reduce((a, b) => a + b, 0) / auxRets6.length;
        crossAssetDispersion = Math.sqrt(
          auxRets6.reduce((acc, r) => acc + (r - mean) * (r - mean), 0) / Math.max(1, auxRets6.length)
        );
      }
      if (emaValidCount > 0) {
        crossAssetPctAboveEma = (aboveEmaCount / emaValidCount) * 100;
      }
    }

    const dt = new Date(c.closeTime);
    const utcHour = dt.getUTCHours() + dt.getUTCMinutes() / 60;
    const utcHourSin = Math.sin((2 * Math.PI * utcHour) / 24);
    const utcHourCos = Math.cos((2 * Math.PI * utcHour) / 24);
    const dayOfWeek = dt.getUTCDay();

    const row: Record<string, number | null> = {
      bodyPct,
      bodyToRange,
      upperWickRatio,
      lowerWickRatio,
      clv,
      consecutiveBullBars: consBull,
      consecutiveBearBars: consBear,
      isInsideBar,
      isOutsideBar,
      engulfingStrength,
      bodyExpansionShift,

      atrPct,
      parkinsonVol: pkSeries[i],
      garmanKlassVol: gkSeries[i],
      volOfVol,
      compressionStreak: pickDisc(i, 'compressionBars'),
      bbWidthPct: pickDisc(i, 'bbWidthPercentile'),
      realizedVolRatio: adaptiveSeries.ewmaVolRatio[i] ?? null,

      volumeRatio,
      avgTradeSizeRatio,
      volPriceDivergence,
      pricePerVolumeRatio: adaptiveSeries.priceImpact[i] ?? pricePerVolumeRatio,

      // Strict orderflow gating — never fake with CLV or 0!
      takerImbalance1: isOrderflowNative ? pickDisc(i, 'takerImbalance') : null,
      takerImbalance3: isOrderflowNative ? pickDisc(i, 'takerImbalanceMa3') : null,
      orderflowAbsorption: isOrderflowNative ? pickDisc(i, 'orderflowAbsorption') : null,

      rsi14: pickDisc(i, 'rsi14'),
      roc5,
      roc12,
      roc24,
      macdHistAtr,
      adx14: adx[i],
      diSpread: diPlus[i] !== null && diMinus[i] !== null ? diPlus[i]! - diMinus[i]! : null,
      emaSlopeFast,
      emaSlopeSlow,
      distFromEma20Atr,
      pathEfficiency12,

      recentHhCount,
      recentLlCount,
      swingHighDistAtr,
      swingLowDistAtr,
      sweepReclaimSignal,
      rangeDwellRatio,
      htfTrend1h: pickDisc(i, 'htfTrend1h'),
      htfRoomToLongAtr: pickDisc(i, 'htfRoomToLongAtr'),

      trappedBuyersScore: pickDisc(i, 'trappedBuyersScore'),
      trappedSellersScore: pickDisc(i, 'trappedSellersScore'),
      panicSellIntensity: pickDisc(i, 'panicSellIntensity'),
      greedChaseZ: pickDisc(i, 'greedChaseZ'),
      effortVsResult: pickDisc(i, 'effortVsResult'),
      exhaustionCapitulationScore: pickDisc(i, 'exhaustionCapitulationScore'),

      relativeStrengthVsLeader,
      crossAssetBreadthPct,
      crossAssetPctAboveEma,
      crossAssetMedianRet,
      crossAssetDispersion,
      crossAssetCorrShift,

      utcHourSin,
      utcHourCos,
      dayOfWeek,

      // Honest null placeholders for unavailable derivatives data
      fundingRate: null,
      openInterestChangePct: null,
    };

    for (const meta of BASE_FEATURE_CATALOG) {
      const val = row[meta.id];
      if (val === null || val === undefined || !Number.isFinite(val)) {
        row[meta.id] = null;
        missingCounts[meta.id]++;
      }
    }
    rows[i] = row;
  }

  const missingRatesPct: Record<string, number> = {};
  for (const meta of BASE_FEATURE_CATALOG) {
    missingRatesPct[meta.id] = n > 0 ? Number(((missingCounts[meta.id] / n) * 100).toFixed(1)) : 100;
  }

  return {
    catalog: BASE_FEATURE_CATALOG,
    featureIds: BASE_FEATURE_CATALOG.map((m) => m.id),
    dataTier,
    rows,
    missingRatesPct,
    hasCrossAsset,
    hasDerivatives: false,
  };
}
