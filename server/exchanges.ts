import type { Candle, ExchangeId, TimeframeId } from '../src/types/market';
import { getBucketBounds, getTimeframeMs } from '../src/core/timeframes';

export interface ExchangeFetchParams {
  symbol: string;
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
  supportedTimeframes: TimeframeId[];
  normalizeSymbol(symbol: string): string;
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

async function fetchJsonWithTimeout(url: string, timeoutMs = 15_000): Promise<unknown> {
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
      throw new Error(`HTTP ${res.status}: ${body.slice(0, 180)}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export const binanceAdapter: ExchangeAdapter = {
  id: 'binance',
  name: 'Binance Spot',
  description: 'دریافت مستقیم کندل‌های اسپات از Binance Market Data API (ترتیب صعودی، سقف ۱۰۰۰ کندل)',
  maxBatchSize: 1000,
  paginationOrder: 'asc',
  rateLimitMs: 140,
  popularSymbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'ADAUSDT'],
  supportedTimeframes: ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1D', '3D', '1W', '1M'],
  normalizeSymbol(symbol: string) {
    return symbol.trim().toUpperCase().replace(/[-/_\s]/g, '');
  },
  async fetchBatch({ symbol, timeframe, startTime, endTime }) {
    const interval = BINANCE_TF_MAP[timeframe];
    if (!interval) throw new Error(`Binance does not support timeframe ${timeframe}`);
    const cleanSymbol = this.normalizeSymbol(symbol);
    const url = `https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(
      cleanSymbol
    )}&interval=${encodeURIComponent(interval)}&startTime=${Math.floor(startTime)}&endTime=${Math.floor(
      endTime
    )}&limit=${this.maxBatchSize}`;

    const rows = (await fetchJsonWithTimeout(url)) as unknown[][];
    if (!Array.isArray(rows)) {
      throw new Error('Unexpected Binance response payload');
    }

    const now = Date.now();
    const candles: Candle[] = rows.map((r) => {
      const openTime = Number(r[0]);
      const closeTime = Number(r[6]);
      return {
        openTime,
        closeTime,
        open: Number(r[1]),
        high: Number(r[2]),
        low: Number(r[3]),
        close: Number(r[4]),
        volume: Number(r[5]),
        quoteVolume: Number(r[7]),
        tradesCount: Number(r[8]),
        takerBuyBaseVolume: Number(r[9]),
        takerBuyQuoteVolume: Number(r[10]),
        status: closeTime > now ? 'forming' : 'complete',
        sourceBarsCount: 1,
        expectedBarsCount: 1,
        coverageRatio: 1,
      };
    });

    return { candles, rawCount: rows.length };
  },
};

export const bybitAdapter: ExchangeAdapter = {
  id: 'bybit',
  name: 'Bybit Spot',
  description: 'دریافت تاریخچه از Bybit v5 API (ترتیب نزولی و نرمال‌سازی معکوس، سقف ۱۰۰۰ کندل)',
  maxBatchSize: 1000,
  paginationOrder: 'desc',
  rateLimitMs: 160,
  popularSymbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT'],
  supportedTimeframes: ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1D', '1W', '1M'],
  normalizeSymbol(symbol: string) {
    return symbol.trim().toUpperCase().replace(/[-/_\s]/g, '');
  },
  async fetchBatch({ symbol, timeframe, startTime, endTime }) {
    const interval = BYBIT_TF_MAP[timeframe];
    if (!interval) throw new Error(`Bybit does not support timeframe ${timeframe}`);
    const cleanSymbol = this.normalizeSymbol(symbol);
    const tfMs = getTimeframeMs(timeframe);
    const url = `https://api.bybit.com/v5/market/kline?category=spot&symbol=${encodeURIComponent(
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
        const closeTime = openTime + tfMs - 1;
        return {
          openTime,
          closeTime,
          open: Number(r[1]),
          high: Number(r[2]),
          low: Number(r[3]),
          close: Number(r[4]),
          volume: Number(r[5]),
          quoteVolume: Number(r[6]),
          status: (closeTime > now ? 'forming' : 'complete') as Candle['status'],
          sourceBarsCount: 1,
          expectedBarsCount: 1,
          coverageRatio: 1,
        };
      })
      .reverse();

    return { candles, rawCount: list.length };
  },
};

export const kucoinAdapter: ExchangeAdapter = {
  id: 'kucoin',
  name: 'KuCoin Spot',
  description: 'دریافت کندل‌های KuCoin (مرتب‌سازی نزولی با زمان ثانیه‌ای، سقف ۱۵۰۰ کندل)',
  maxBatchSize: 1500,
  paginationOrder: 'desc',
  rateLimitMs: 180,
  popularSymbols: ['BTC-USDT', 'ETH-USDT', 'SOL-USDT', 'KCS-USDT', 'AVAX-USDT'],
  supportedTimeframes: ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1D', '1W'],
  normalizeSymbol(symbol: string) {
    return toDashPair(symbol);
  },
  async fetchBatch({ symbol, timeframe, startTime, endTime }) {
    const type = KUCOIN_TF_MAP[timeframe];
    if (!type) throw new Error(`KuCoin does not support timeframe ${timeframe}`);
    const cleanSymbol = this.normalizeSymbol(symbol);
    const tfMs = getTimeframeMs(timeframe);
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
        const closeTime = openTime + tfMs - 1;
        return {
          openTime,
          closeTime,
          open: Number(r[1]),
          high: Number(r[3]),
          low: Number(r[4]),
          close: Number(r[2]),
          volume: Number(r[5]),
          quoteVolume: Number(r[6]),
          status: (closeTime > now ? 'forming' : 'complete') as Candle['status'],
          sourceBarsCount: 1,
          expectedBarsCount: 1,
          coverageRatio: 1,
        };
      })
      .reverse();

    return { candles, rawCount: list.length };
  },
};

export const okxAdapter: ExchangeAdapter = {
  id: 'okx',
  name: 'OKX Spot',
  description: 'دریافت از OKX v5 History API (سقف ۱۰۰ کندل در هر درخواست — مناسب تست صفحه‌بندی پیاپی)',
  maxBatchSize: 100,
  paginationOrder: 'desc',
  rateLimitMs: 160,
  popularSymbols: ['BTC-USDT', 'ETH-USDT', 'SOL-USDT', 'OKB-USDT'],
  supportedTimeframes: ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1D', '1W', '1M'],
  normalizeSymbol(symbol: string) {
    return toDashPair(symbol);
  },
  async fetchBatch({ symbol, timeframe, startTime, endTime }) {
    const bar = OKX_TF_MAP[timeframe];
    if (!bar) throw new Error(`OKX does not support timeframe ${timeframe}`);
    const instId = this.normalizeSymbol(symbol);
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
        const closeTime = openTime + tfMs - 1;
        const confirmed = String(r[8]) === '1';
        return {
          openTime,
          closeTime,
          open: Number(r[1]),
          high: Number(r[2]),
          low: Number(r[3]),
          close: Number(r[4]),
          volume: Number(r[5]),
          quoteVolume: Number(r[7] ?? r[6]),
          status: (confirmed ? 'complete' : 'forming') as Candle['status'],
          sourceBarsCount: 1,
          expectedBarsCount: 1,
          coverageRatio: 1,
        };
      })
      .reverse();

    return { candles, rawCount: list.length };
  },
};

/**
 * Deterministic Synthetic Market Feed Adapter:
 * Enables offline / rate-limit-free verification of multi-thousand-candle paginated ingestion,
 * boundary continuity, and gap detection (append `_GAP` to symbol to test real gap handling).
 */
export const simulatorAdapter: ExchangeAdapter = {
  id: 'simulator',
  name: 'Simulated Market Feed',
  description: 'منبع شبیه‌ساز قطعی (بدون وابستگی به اینترنت، سقف ۲۵۰ کندل در هر صفحه برای تست صفحه‌بندی)',
  maxBatchSize: 250,
  paginationOrder: 'asc',
  rateLimitMs: 35,
  popularSymbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD_GAP'],
  supportedTimeframes: ['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1D'],
  normalizeSymbol(symbol: string) {
    return symbol.trim().toUpperCase().replace(/\s+/g, '');
  },
  async fetchBatch({ symbol, timeframe, startTime, endTime }) {
    const cleanSymbol = this.normalizeSymbol(symbol);
    const tfMs = getTimeframeMs(timeframe);
    const firstBucket = getBucketBounds(startTime, timeframe).bucketStart;
    const alignedStart = firstBucket < startTime ? firstBucket + tfMs : firstBucket;

    const basePrice = cleanSymbol.includes('ETH')
      ? 2850
      : cleanSymbol.includes('SOL')
      ? 148
      : cleanSymbol.includes('XAU')
      ? 2640
      : 68400;

    const includeGaps = cleanSymbol.includes('_GAP');
    const candles: Candle[] = [];
    const now = Date.now();
    let t = alignedStart;

    while (t <= endTime && candles.length < this.maxBatchSize) {
      const idx = Math.floor(t / tfMs);

      // Deterministic simulated market closure / maintenance gap every 420 bars if _GAP symbol
      if (includeGaps && idx % 420 >= 412 && idx % 420 <= 416) {
        t += tfMs;
        continue;
      }

      const wave1 = Math.sin(idx * 0.045) * 0.018;
      const wave2 = Math.cos(idx * 0.13) * 0.007;
      const wave3 = Math.sin(idx * 0.37) * 0.0035;
      const trend = ((idx % 1200) - 600) * 0.00004;

      const open = Number((basePrice * (1 + wave1 + wave2 + trend)).toFixed(2));
      const nextWave =
        Math.sin((idx + 1) * 0.045) * 0.018 +
        Math.cos((idx + 1) * 0.13) * 0.007 +
        Math.sin((idx + 1) * 0.37) * 0.0035 +
        (((idx + 1) % 1200) - 600) * 0.00004;
      const close = Number((basePrice * (1 + nextWave)).toFixed(2));

      const spread = Math.abs(close - open) + basePrice * (0.0012 + Math.abs(wave3));
      const wickUp = spread * (0.35 + (Math.abs(Math.sin(idx * 1.7)) * 0.65));
      const wickDown = spread * (0.35 + (Math.abs(Math.cos(idx * 2.3)) * 0.65));

      const high = Number((Math.max(open, close) + wickUp).toFixed(2));
      const low = Number(Math.max(0.01, Math.min(open, close) - wickDown).toFixed(2));
      const volume = Number((12 + Math.abs(Math.sin(idx * 0.71)) * 145 + (Math.abs(close - open) / basePrice) * 18000).toFixed(4));
      const closeTime = t + tfMs - 1;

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

      t += tfMs;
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
      attempt++;
      if (attempt > maxRetries) break;
      const delay = Math.min(3000, 350 * Math.pow(2, attempt - 1));
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
