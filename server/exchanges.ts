import type { Candle, ExchangeId, MarketType, TimeframeId } from '../src/types/market';
import { addTimeframeStep, getBucketBounds, getTimeframeMs } from '../src/core/timeframes';

export interface ExchangeFetchParams {
  symbol: string;
  marketType?: MarketType;
  timeframe: TimeframeId;
  startTime: number;
  endTime: number;
}

export interface ExchangeFetchResult {
  candles: Candle[];
  rawCount: number;
}

export interface ExchangeAdapter {
  id: ExchangeId;
  name: string;
  description: string;
  maxBatchSize: number;
  paginationOrder: 'asc' | 'desc';
  rateLimitMs: number;
  popularSymbols: string[];
  supportedMarketTypes: MarketType[];
  supportedTimeframes: TimeframeId[];
  normalizeSymbol(symbol: string, marketType?: MarketType): string;
  fetchBatch(params: ExchangeFetchParams): Promise<ExchangeFetchResult>;
}

const BINANCE_TF_MAP: Partial<Record<TimeframeId, string>> = {
  '1m': '1m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '2h': '2h',
  '4h': '4h',
  '6h': '6h',
  '12h': '12h',
  '1D': '1d',
  '3D': '3d',
  '1W': '1w',
  '1M': '1M',
};

const BYBIT_TF_MAP: Partial<Record<TimeframeId, string>> = {
  '1m': '1',
  '3m': '3',
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '1h': '60',
  '2h': '120',
  '4h': '240',
  '6h': '360',
  '12h': '720',
  '1D': 'D',
  '1W': 'W',
  '1M': 'M',
};

const KUCOIN_TF_MAP: Partial<Record<TimeframeId, string>> = {
  '1m': '1min',
  '3m': '3min',
  '5m': '5min',
  '15m': '15min',
  '30m': '30min',
  '1h': '1hour',
  '2h': '2hour',
  '4h': '4hour',
  '6h': '6hour',
  '12h': '12hour',
  '1D': '1day',
  '1W': '1week',
};

const OKX_TF_MAP: Partial<Record<TimeframeId, string>> = {
  '1m': '1m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1H',
  '2h': '2H',
  '4h': '4H',
  '6h': '6Hutc',
  '12h': '12Hutc',
  '1D': '1Dutc',
  '1W': '1Wutc',
  '1M': '1Mutc',
};

function computeCloseTime(openTime: number, tf: TimeframeId): number {
  if (tf === '1M') {
    return getBucketBounds(openTime, '1M').bucketEnd - 1;
  }
  return openTime + getTimeframeMs(tf) - 1;
}

function toDashPair(symbol: string): string {
  const clean = symbol.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (clean.includes('-')) return clean;
  for (const quote of ['USDT', 'USDC', 'USD', 'BTC', 'ETH']) {
    if (clean.endsWith(quote) && clean.length > quote.length) {
      return `${clean.slice(0, -quote.length)}-${quote}`;
    }
  }
  return clean;
}

export function parseOptionalNum(val: unknown): number | null {
  if (val === undefined || val === null || typeof val === 'boolean') return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed === '') return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

export class ExchangeHttpError extends Error {
  status: number;
  retryAfterMs?: number;
  constructor(message: string, status: number, retryAfterMs?: number) {
    super(message);
    this.name = 'ExchangeHttpError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

let forceOfflineSimulation = process.env.CHART_VIEW_SIMULATE_OFFLINE === '1';

export function setForceOfflineForTests(offline: boolean): void {
  forceOfflineSimulation = offline;
}

export function isOfflineSimulationActive(): boolean {
  return forceOfflineSimulation;
}

export function isNetworkOfflineError(err: unknown): boolean {
  if (forceOfflineSimulation) return true;
  if (!err || typeof err !== 'object') return false;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  const code = (err as { code?: string; cause?: { code?: string } }).code ??
    (err as { cause?: { code?: string } }).cause?.code ??
    '';
  const codeUpper = String(code).toUpperCase();
  if (
    codeUpper === 'ENOTFOUND' ||
    codeUpper === 'ECONNREFUSED' ||
    codeUpper === 'EAI_AGAIN' ||
    codeUpper === 'ENETUNREACH' ||
    codeUpper === 'EHOSTUNREACH' ||
    codeUpper === 'ETIMEDOUT' ||
    codeUpper === 'ERR_NETWORK'
  ) {
    return true;
  }
  return (
    msg.includes('offline') ||
    msg.includes('fetch failed') ||
    msg.includes('enotfound') ||
    msg.includes('eai_again') ||
    msg.includes('enetunreach') ||
    msg.includes('econnrefused') ||
    msg.includes('the operation was aborted') ||
    msg.includes('aborted')
  );
}

function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const asSeconds = Number(headerVal.trim());
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.min(30_000, Math.round(asSeconds * 1000));
  }
  const asDate = Date.parse(headerVal);
  if (Number.isFinite(asDate)) {
    return Math.max(0, Math.min(30_000, asDate - Date.now()));
  }
  return undefined;
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 15_000): Promise<unknown> {
  if (forceOfflineSimulation) {
    const offlineErr = new Error('اتصال اینترنت در دسترس نیست (حالت شبیه‌سازی آفلاین)');
    (offlineErr as Error & { code?: string }).code = 'ENOTFOUND';
    throw offlineErr;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'ChartViewMarketPlatform/1.0',
      },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
      throw new ExchangeHttpError(
        `HTTP ${res.status}: ${body.slice(0, 180)}`,
        res.status,
        retryAfterMs
      );
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export const binanceAdapter: ExchangeAdapter = {
  id: 'binance',
  name: 'Binance',
  description: 'دریافت مستقیم کندل‌های Spot / Futures از Binance Market Data API (ترتیب صعودی، سقف ۱۰۰۰ کندل)',
  maxBatchSize: 1000,
  paginationOrder: 'asc',
  rateLimitMs: 140,
  popularSymbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'ADAUSDT'],
  supportedMarketTypes: ['spot', 'futures'],
  supportedTimeframes: ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1D', '3D', '1W', '1M'],
  normalizeSymbol(symbol: string) {
    return symbol.trim().toUpperCase().replace(/[-/_\s]/g, '');
  },
  async fetchBatch({ symbol, marketType = 'spot', timeframe, startTime, endTime }) {
    const interval = BINANCE_TF_MAP[timeframe];
    if (!interval) throw new Error(`Binance does not support timeframe ${timeframe}`);
    const cleanSymbol = this.normalizeSymbol(symbol, marketType);
    const baseUrl =
      marketType === 'futures' || marketType === 'perpetual'
        ? 'https://fapi.binance.com/fapi/v1/klines'
        : 'https://data-api.binance.vision/api/v3/klines';
    const url = `${baseUrl}?symbol=${encodeURIComponent(
      cleanSymbol
    )}&interval=${encodeURIComponent(interval)}&startTime=${Math.floor(startTime)}&endTime=${Math.floor(
      endTime
    )}&limit=${this.maxBatchSize}`;

    const rows = (await fetchJsonWithTimeout(url)) as unknown[][];
    if (!Array.isArray(rows)) {
      throw new Error('Unexpected Binance response payload');
    }

    const now = Date.now();
    const candles: Candle[] = rows
      .map((r) => {
        const openTime = Number(r[0]);
        const closeTime = Number(r[6]) || computeCloseTime(openTime, timeframe);
        return {
          openTime,
          closeTime,
          open: Number(r[1]),
          high: Number(r[2]),
          low: Number(r[3]),
          close: Number(r[4]),
          volume: Number(r[5]),
          quoteVolume: parseOptionalNum(r[7]),
          tradesCount: parseOptionalNum(r[8]),
          takerBuyBaseVolume: parseOptionalNum(r[9]),
          takerBuyQuoteVolume: parseOptionalNum(r[10]),
          status: (closeTime > now ? 'forming' : 'complete') as Candle['status'],
          sourceBarsCount: 1,
          expectedBarsCount: 1,
          coverageRatio: 1,
        };
      })
      .sort((a, b) => a.openTime - b.openTime);

    return { candles, rawCount: rows.length };
  },
};

export const bybitAdapter: ExchangeAdapter = {
  id: 'bybit',
  name: 'Bybit',
  description: 'دریافت تاریخچه Spot / Futures از Bybit v5 API (ترتیب نزولی و نرمال‌سازی صعودی، سقف ۱۰۰۰ کندل)',
  maxBatchSize: 1000,
  paginationOrder: 'desc',
  rateLimitMs: 160,
  popularSymbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT'],
  supportedMarketTypes: ['spot', 'futures'],
  supportedTimeframes: ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1D', '1W', '1M'],
  normalizeSymbol(symbol: string) {
    return symbol.trim().toUpperCase().replace(/[-/_\s]/g, '');
  },
  async fetchBatch({ symbol, marketType = 'spot', timeframe, startTime, endTime }) {
    const interval = BYBIT_TF_MAP[timeframe];
    if (!interval) throw new Error(`Bybit does not support timeframe ${timeframe}`);
    const cleanSymbol = this.normalizeSymbol(symbol, marketType);
    const category = marketType === 'futures' || marketType === 'perpetual' ? 'linear' : 'spot';
    const url = `https://api.bybit.com/v5/market/kline?category=${category}&symbol=${encodeURIComponent(
      cleanSymbol
    )}&interval=${encodeURIComponent(interval)}&start=${Math.floor(startTime)}&end=${Math.floor(
      endTime
    )}&limit=${this.maxBatchSize}`;

    const json = (await fetchJsonWithTimeout(url)) as {
      retCode?: number;
      retMsg?: string;
      result?: { list?: unknown[][] };
    };
    if (json.retCode !== 0) {
      throw new Error(`Bybit error ${json.retCode}: ${json.retMsg || 'Unknown'}`);
    }
    const list = json.result?.list ?? [];
    const now = Date.now();
    // Bybit returns newest -> oldest
    const candles: Candle[] = list
      .map((r) => {
        const openTime = Number(r[0]);
        const closeTime = computeCloseTime(openTime, timeframe);
        return {
          openTime,
          closeTime,
          open: Number(r[1]),
          high: Number(r[2]),
          low: Number(r[3]),
          close: Number(r[4]),
          volume: Number(r[5]),
          quoteVolume: parseOptionalNum(r[6]),
          tradesCount: null,
          takerBuyBaseVolume: null,
          takerBuyQuoteVolume: null,
          status: (closeTime > now ? 'forming' : 'complete') as Candle['status'],
          sourceBarsCount: 1,
          expectedBarsCount: 1,
          coverageRatio: 1,
        };
      })
      .sort((a, b) => a.openTime - b.openTime);

    return { candles, rawCount: list.length };
  },
};

export const kucoinAdapter: ExchangeAdapter = {
  id: 'kucoin',
  name: 'KuCoin',
  description: 'دریافت کندل‌های KuCoin Spot (مرتب‌سازی نزولی با زمان ثانیه‌ای، سقف ۱۵۰۰ کندل)',
  maxBatchSize: 1500,
  paginationOrder: 'desc',
  rateLimitMs: 180,
  popularSymbols: ['BTC-USDT', 'ETH-USDT', 'SOL-USDT', 'KCS-USDT', 'AVAX-USDT'],
  supportedMarketTypes: ['spot'],
  supportedTimeframes: ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1D', '1W'],
  normalizeSymbol(symbol: string) {
    return toDashPair(symbol);
  },
  async fetchBatch({ symbol, timeframe, startTime, endTime }) {
    const type = KUCOIN_TF_MAP[timeframe];
    if (!type) throw new Error(`KuCoin does not support timeframe ${timeframe}`);
    const cleanSymbol = this.normalizeSymbol(symbol);
    const startSec = Math.floor(startTime / 1000);
    const endSec = Math.floor(endTime / 1000);

    const url = `https://api.kucoin.com/api/v1/market/candles?type=${encodeURIComponent(
      type
    )}&symbol=${encodeURIComponent(cleanSymbol)}&startAt=${startSec}&endAt=${endSec}`;

    const json = (await fetchJsonWithTimeout(url)) as {
      code?: string;
      msg?: string;
      data?: unknown[][];
    };
    if (json.code !== '200000') {
      throw new Error(`KuCoin error ${json.code}: ${json.msg || 'Unknown'}`);
    }
    const list = json.data ?? [];
    const now = Date.now();
    // KuCoin columns: [timeSec, open, close, high, low, volume, turnover]
    const candles: Candle[] = list
      .map((r) => {
        const openTime = Number(r[0]) * 1000;
        const closeTime = computeCloseTime(openTime, timeframe);
        return {
          openTime,
          closeTime,
          open: Number(r[1]),
          high: Number(r[3]),
          low: Number(r[4]),
          close: Number(r[2]),
          volume: Number(r[5]),
          quoteVolume: parseOptionalNum(r[6]),
          tradesCount: null,
          takerBuyBaseVolume: null,
          takerBuyQuoteVolume: null,
          status: (closeTime > now ? 'forming' : 'complete') as Candle['status'],
          sourceBarsCount: 1,
          expectedBarsCount: 1,
          coverageRatio: 1,
        };
      })
      .sort((a, b) => a.openTime - b.openTime);

    return { candles, rawCount: list.length };
  },
};

export const okxAdapter: ExchangeAdapter = {
  id: 'okx',
  name: 'OKX',
  description: 'دریافت از OKX v5 History API برای Spot و Swap (سقف ۱۰۰ کندل در هر درخواست)',
  maxBatchSize: 100,
  paginationOrder: 'desc',
  rateLimitMs: 160,
  popularSymbols: ['BTC-USDT', 'ETH-USDT', 'SOL-USDT', 'OKB-USDT'],
  supportedMarketTypes: ['spot', 'swap'],
  supportedTimeframes: ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1D', '1W', '1M'],
  normalizeSymbol(symbol: string, marketType: MarketType = 'spot') {
    const base = toDashPair(symbol.replace(/-SWAP$/i, ''));
    return marketType === 'swap' || marketType === 'futures' || marketType === 'perpetual'
      ? base
      : base;
  },
  async fetchBatch({ symbol, marketType = 'spot', timeframe, startTime, endTime }) {
    const bar = OKX_TF_MAP[timeframe];
    if (!bar) throw new Error(`OKX does not support timeframe ${timeframe}`);
    const basePair = this.normalizeSymbol(symbol, marketType);
    const instId =
      marketType === 'swap' || marketType === 'futures' || marketType === 'perpetual'
        ? `${basePair}-SWAP`
        : basePair;
    const tfMs = getTimeframeMs(timeframe);
    // OKX history-candles returns records strictly older than `after` (ms) and newer than `before`
    const afterParam = Math.floor(endTime + tfMs);
    const beforeParam = Math.max(0, Math.floor(startTime - 1));
    const url = `https://www.okx.com/api/v5/market/history-candles?instId=${encodeURIComponent(
      instId
    )}&bar=${encodeURIComponent(bar)}&after=${afterParam}&before=${beforeParam}&limit=${
      this.maxBatchSize
    }`;

    const json = (await fetchJsonWithTimeout(url)) as {
      code?: string;
      msg?: string;
      data?: unknown[][];
    };
    if (json.code !== '0') {
      throw new Error(`OKX error ${json.code}: ${json.msg || 'Unknown'}`);
    }
    const list = json.data ?? [];
    const candles: Candle[] = list
      .map((r) => {
        const openTime = Number(r[0]);
        const closeTime = computeCloseTime(openTime, timeframe);
        const confirmed = String(r[8]) === '1';
        return {
          openTime,
          closeTime,
          open: Number(r[1]),
          high: Number(r[2]),
          low: Number(r[3]),
          close: Number(r[4]),
          volume: Number(r[5]),
          quoteVolume: parseOptionalNum(r[7] ?? r[6]),
          tradesCount: null,
          takerBuyBaseVolume: null,
          takerBuyQuoteVolume: null,
          status: (confirmed ? 'complete' : 'forming') as Candle['status'],
          sourceBarsCount: 1,
          expectedBarsCount: 1,
          coverageRatio: 1,
        };
      })
      .sort((a, b) => a.openTime - b.openTime);

    return { candles, rawCount: list.length };
  },
};

/**
 * Deterministic Synthetic Market Feed Adapter:
 * Enables offline / rate-limit-free verification of multi-thousand-candle paginated ingestion,
 * calendar-aligned 1M pagination, marketType separation, and gap handling (`_GAP` suffix).
 */
export const simulatorAdapter: ExchangeAdapter = {
  id: 'simulator',
  name: 'Simulated Market Feed',
  description: 'منبع شبیه‌ساز قطعی (پشتیبانی از Spot/Futures/Forex و تایم‌فریم ماهانه، سقف ۲۵۰ کندل در هر صفحه)',
  maxBatchSize: 250,
  paginationOrder: 'asc',
  rateLimitMs: 25,
  popularSymbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD_GAP'],
  supportedMarketTypes: ['spot', 'futures', 'forex'],
  supportedTimeframes: ['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1D', '1W', '1M'],
  normalizeSymbol(symbol: string) {
    return symbol.trim().toUpperCase().replace(/\s+/g, '');
  },
  async fetchBatch({ symbol, marketType = 'spot', timeframe, startTime, endTime }) {
    const cleanSymbol = this.normalizeSymbol(symbol);
    const tfMs = getTimeframeMs(timeframe);
    const firstBucket = getBucketBounds(startTime, timeframe).bucketStart;
    const alignedStart =
      firstBucket < startTime ? addTimeframeStep(firstBucket, timeframe, 1) : firstBucket;

    const rawBasePrice = cleanSymbol.includes('ETH')
      ? 2850
      : cleanSymbol.includes('SOL')
      ? 148
      : cleanSymbol.includes('XAU')
      ? 2640
      : cleanSymbol.includes('EUR')
      ? 1.085
      : 68400;

    // Slight basis distinction between spot & futures/forex so different market types produce distinct datasets
    const basePrice =
      marketType === 'futures' || marketType === 'perpetual'
        ? rawBasePrice * 1.0025
        : rawBasePrice;

    const includeGaps = cleanSymbol.includes('_GAP');
    const candles: Candle[] = [];
    const now = Date.now();
    let t = alignedStart;
    let stepIndex = 0;

    while (t <= endTime && candles.length < this.maxBatchSize) {
      const idx =
        timeframe === '1M'
          ? new Date(t).getUTCFullYear() * 12 + new Date(t).getUTCMonth()
          : Math.floor(t / tfMs);

      // Deterministic simulated market closure / maintenance gap every 420 bars if _GAP symbol
      if (includeGaps && idx % 420 >= 412 && idx % 420 <= 416) {
        t = addTimeframeStep(t, timeframe, 1);
        stepIndex++;
        if (stepIndex > this.maxBatchSize * 3) break;
        continue;
      }

      const wave1 = Math.sin(idx * 0.045) * 0.018;
      const wave2 = Math.cos(idx * 0.13) * 0.007;
      const wave3 = Math.sin(idx * 0.37) * 0.0035;
      const trend = ((idx % 1200) - 600) * 0.00004;

      const precision = basePrice < 10 ? 5 : 2;
      const open = Number((basePrice * (1 + wave1 + wave2 + trend)).toFixed(precision));
      const nextWave =
        Math.sin((idx + 1) * 0.045) * 0.018 +
        Math.cos((idx + 1) * 0.13) * 0.007 +
        Math.sin((idx + 1) * 0.37) * 0.0035 +
        (((idx + 1) % 1200) - 600) * 0.00004;
      const close = Number((basePrice * (1 + nextWave)).toFixed(precision));

      const spread = Math.abs(close - open) + basePrice * (0.0012 + Math.abs(wave3));
      const wickUp = spread * (0.35 + Math.abs(Math.sin(idx * 1.7)) * 0.65);
      const wickDown = spread * (0.35 + Math.abs(Math.cos(idx * 2.3)) * 0.65);

      const high = Number((Math.max(open, close) + wickUp).toFixed(precision));
      const low = Number(Math.max(0.0001, Math.min(open, close) - wickDown).toFixed(precision));
      const volume = Number(
        (12 + Math.abs(Math.sin(idx * 0.71)) * 145 + (Math.abs(close - open) / basePrice) * 18000).toFixed(4)
      );
      const closeTime = computeCloseTime(t, timeframe);

      candles.push({
        openTime: t,
        closeTime,
        open,
        high,
        low,
        close,
        volume,
        quoteVolume: Number((volume * ((open + close) / 2)).toFixed(2)),
        tradesCount: Math.max(8, Math.floor(volume * 4.5)),
        status: closeTime > now ? 'forming' : 'complete',
        sourceBarsCount: 1,
        expectedBarsCount: 1,
        coverageRatio: 1,
      });

      t = addTimeframeStep(t, timeframe, 1);
      stepIndex++;
    }

    return { candles, rawCount: candles.length };
  },
};

export const EXCHANGE_ADAPTERS: Record<ExchangeId, ExchangeAdapter> = {
  binance: binanceAdapter,
  bybit: bybitAdapter,
  kucoin: kucoinAdapter,
  okx: okxAdapter,
  simulator: simulatorAdapter,
};

export function getExchangeAdapter(id: ExchangeId): ExchangeAdapter {
  const adapter = EXCHANGE_ADAPTERS[id];
  if (!adapter) {
    throw new Error(`Unknown exchange adapter: ${id}`);
  }
  return adapter;
}

export async function fetchBatchWithRetry(
  adapter: ExchangeAdapter,
  params: ExchangeFetchParams,
  maxRetries = 3
): Promise<{ result: ExchangeFetchResult; retriesUsed: number }> {
  let attempt = 0;
  let lastError: unknown;
  while (attempt <= maxRetries) {
    try {
      const result = await adapter.fetchBatch(params);
      return { result, retriesUsed: attempt };
    } catch (err) {
      lastError = err;
      // Fast-fail in offline state so local data remains preserved without fruitless waits
      if (forceOfflineSimulation) break;
      if (err instanceof ExchangeHttpError && err.status >= 400 && err.status < 500 && err.status !== 429 && err.status !== 418) {
        break;
      }
      attempt++;
      if (attempt > maxRetries) break;
      const retryAfterDelay =
        err instanceof ExchangeHttpError && err.retryAfterMs !== undefined
          ? Math.max(250, Math.min(30_000, err.retryAfterMs))
          : null;
      const backoff = retryAfterDelay ?? Math.min(4000, 350 * Math.pow(2, attempt - 1));
      await new Promise((r) => setTimeout(r, backoff));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export interface AlternativeSourceSuggestion {
  exchangeId: ExchangeId;
  exchangeName: string;
  normalizedSymbol: string;
  maxBatchSize: number;
  note: string;
}

export function findCompatibleAlternativeExchanges(
  currentExchange: ExchangeId,
  marketType: MarketType,
  symbol: string,
  timeframe: TimeframeId
): AlternativeSourceSuggestion[] {
  const clean = symbol.trim().toUpperCase();
  if (!clean) return [];
  const candidates: AlternativeSourceSuggestion[] = [];
  for (const adapter of Object.values(EXCHANGE_ADAPTERS)) {
    if (adapter.id === currentExchange || adapter.id === 'simulator') continue;
    if (!adapter.supportedMarketTypes.includes(marketType)) continue;
    if (!adapter.supportedTimeframes.includes(timeframe)) continue;
    const normalizedSymbol = adapter.normalizeSymbol(clean, marketType);
    candidates.push({
      exchangeId: adapter.id,
      exchangeName: adapter.name,
      normalizedSymbol,
      maxBatchSize: adapter.maxBatchSize,
      note: `${adapter.name} (${normalizedSymbol} · سقف ${adapter.maxBatchSize})`,
    });
  }
  return candidates;
}

export async function probeInternetConnectivity(): Promise<{
  online: boolean;
  checkedAt: number;
  latencyMs: number | null;
  detail: string;
}> {
  const checkedAt = Date.now();
  if (forceOfflineSimulation) {
    return {
      online: false,
      checkedAt,
      latencyMs: null,
      detail: 'حالت شبیه‌سازی آفلاین فعال است',
    };
  }
  const endpoints = [
    'https://data-api.binance.vision/api/v3/ping',
    'https://api.bybit.com/v5/market/time',
  ];
  for (const endpoint of endpoints) {
    const started = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    try {
      const res = await fetch(endpoint, { method: 'GET', signal: ctrl.signal });
      clearTimeout(timer);
      if (res.ok || res.status < 500) {
        return {
          online: true,
          checkedAt: Date.now(),
          latencyMs: Date.now() - started,
          detail: 'دسترسی به سرورهای صرافی برقرار است',
        };
      }
    } catch {
      clearTimeout(timer);
    }
  }
  return {
    online: false,
    checkedAt: Date.now(),
    latencyMs: null,
    detail: 'اتصال اینترنت یا دسترسی به صرافی برقرار نیست (حالت آفلاین محلی فعال است)',
  };
}

