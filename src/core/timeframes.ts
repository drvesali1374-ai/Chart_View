import type {
  Candle,
  CandleStatus,
  DataGap,
  DatasetQualitySummary,
  TimeframeId,
} from '../types/market';

export interface TimeframeSpec {
  id: TimeframeId;
  label: string;
  /** Nominal duration in milliseconds */
  ms: number;
  kind: 'intraday' | 'daily' | 'weekly' | 'monthly';
}

export const TIMEFRAME_SPECS: TimeframeSpec[] = [
  { id: '1m', label: '1m', ms: 60_000, kind: 'intraday' },
  { id: '3m', label: '3m', ms: 3 * 60_000, kind: 'intraday' },
  { id: '5m', label: '5m', ms: 5 * 60_000, kind: 'intraday' },
  { id: '15m', label: '15m', ms: 15 * 60_000, kind: 'intraday' },
  { id: '30m', label: '30m', ms: 30 * 60_000, kind: 'intraday' },
  { id: '45m', label: '45m', ms: 45 * 60_000, kind: 'intraday' },
  { id: '1h', label: '1h', ms: 3_600_000, kind: 'intraday' },
  { id: '2h', label: '2h', ms: 2 * 3_600_000, kind: 'intraday' },
  { id: '4h', label: '4h', ms: 4 * 3_600_000, kind: 'intraday' },
  { id: '6h', label: '6h', ms: 6 * 3_600_000, kind: 'intraday' },
  { id: '12h', label: '12h', ms: 12 * 3_600_000, kind: 'intraday' },
  { id: '1D', label: '1D', ms: 86_400_000, kind: 'daily' },
  { id: '3D', label: '3D', ms: 3 * 86_400_000, kind: 'daily' },
  { id: '1W', label: '1W', ms: 7 * 86_400_000, kind: 'weekly' },
  { id: '1M', label: '1M', ms: 30 * 86_400_000, kind: 'monthly' },
];

export const BASE_TIMEFRAMES: TimeframeId[] = ['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1D'];

export function getTimeframeSpec(tf: TimeframeId): TimeframeSpec {
  const found = TIMEFRAME_SPECS.find((s) => s.id === tf);
  if (!found) {
    throw new Error(`Unsupported timeframe: ${tf}`);
  }
  return found;
}

export function getTimeframeMs(tf: TimeframeId): number {
  return getTimeframeSpec(tf).ms;
}

/**
 * Dynamically determines which target timeframes can be accurately synthesized
 * from a given base timeframe without fabricating sub-bar precision or misaligning boundaries.
 */
export function isTimeframeCompatible(base: TimeframeId, target: TimeframeId): boolean {
  if (base === target) return true;
  const baseSpec = getTimeframeSpec(base);
  const targetSpec = getTimeframeSpec(target);

  if (targetSpec.ms < baseSpec.ms) {
    return false;
  }

  if (targetSpec.kind === 'monthly') {
    // Monthly buckets align to UTC calendar months; base must cleanly divide 1 day (24h).
    return baseSpec.ms <= 86_400_000 && 86_400_000 % baseSpec.ms === 0;
  }

  if (targetSpec.kind === 'weekly') {
    return baseSpec.ms <= 7 * 86_400_000 && (7 * 86_400_000) % baseSpec.ms === 0 && 86_400_000 % baseSpec.ms === 0;
  }

  if (targetSpec.kind === 'daily') {
    return targetSpec.ms % baseSpec.ms === 0 && 86_400_000 % baseSpec.ms === 0;
  }

  // Intraday: must be an exact integer multiple AND cleanly align to UTC day boundaries
  return targetSpec.ms % baseSpec.ms === 0 && (86_400_000 % targetSpec.ms === 0 || targetSpec.ms % 3_600_000 === 0 || 3_600_000 % targetSpec.ms === 0 || targetSpec.id === '45m');
}

export function getCompatibleTimeframes(base: TimeframeId): TimeframeId[] {
  return TIMEFRAME_SPECS.filter((spec) => isTimeframeCompatible(base, spec.id)).map((s) => s.id);
}

/**
 * Computes canonical UTC bucket start & end timestamps aligned to real market/calendar boundaries.
 * Display timezone NEVER alters bucket boundaries.
 */
export function getBucketBounds(timestampMs: number, tf: TimeframeId): { bucketStart: number; bucketEnd: number } {
  const spec = getTimeframeSpec(tf);

  if (spec.kind === 'monthly') {
    const d = new Date(timestampMs);
    const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 0, 0, 0, 0);
    const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0, 0);
    return { bucketStart: start, bucketEnd: end };
  }

  if (spec.kind === 'weekly') {
    // ISO week aligned to Monday 00:00:00 UTC
    const d = new Date(timestampMs);
    const utcDay = d.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
    const daysSinceMonday = (utcDay + 6) % 7;
    const mondayStart = Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth(),
      d.getUTCDate() - daysSinceMonday,
      0,
      0,
      0,
      0
    );
    return {
      bucketStart: mondayStart,
      bucketEnd: mondayStart + 7 * 86_400_000,
    };
  }

  if (spec.kind === 'daily') {
    if (spec.id === '1D') {
      const start = Math.floor(timestampMs / 86_400_000) * 86_400_000;
      return { bucketStart: start, bucketEnd: start + 86_400_000 };
    }
    const start = Math.floor(timestampMs / spec.ms) * spec.ms;
    return { bucketStart: start, bucketEnd: start + spec.ms };
  }

  // Intraday: align relative to UTC midnight so 45m / 1h / 4h / 12h align cleanly per day
  const utcDayStart = Math.floor(timestampMs / 86_400_000) * 86_400_000;
  const offsetInDay = timestampMs - utcDayStart;
  const bucketIndex = Math.floor(offsetInDay / spec.ms);
  const bucketStart = utcDayStart + bucketIndex * spec.ms;
  return {
    bucketStart,
    bucketEnd: bucketStart + spec.ms,
  };
}

/**
 * Validates and normalizes an array of raw/ingested candles:
 * - Drops malformed OHLCV records
 * - Sorts ascending by openTime
 * - Deduplicates identical openTime records (keeping the more complete/newer record)
 */
export function normalizeAndValidateCandles(
  rawCandles: Candle[],
  baseTimeframe: TimeframeId
): {
  candles: Candle[];
  invalidDropped: number;
  duplicatesRemoved: number;
} {
  const tfMs = getTimeframeMs(baseTimeframe);
  let invalidDropped = 0;

  const valid: Candle[] = [];
  for (const c of rawCandles) {
    if (
      !Number.isFinite(c.openTime) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close) ||
      !Number.isFinite(c.volume) ||
      c.open <= 0 ||
      c.high <= 0 ||
      c.low <= 0 ||
      c.close <= 0 ||
      c.volume < 0 ||
      c.high < Math.max(c.open, c.close, c.low) ||
      c.low > Math.min(c.open, c.close, c.high)
    ) {
      invalidDropped++;
      continue;
    }

    const normalizedCloseTime =
      Number.isFinite(c.closeTime) && c.closeTime > c.openTime
        ? c.closeTime
        : c.openTime + tfMs - 1;

    valid.push({
      ...c,
      openTime: Math.trunc(c.openTime),
      closeTime: Math.trunc(normalizedCloseTime),
      status: c.status || 'complete',
      sourceBarsCount: c.sourceBarsCount ?? 1,
      expectedBarsCount: c.expectedBarsCount ?? 1,
      coverageRatio: c.coverageRatio ?? 1,
    });
  }

  valid.sort((a, b) => a.openTime - b.openTime);

  const deduped: Candle[] = [];
  let duplicatesRemoved = 0;
  for (const c of valid) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.openTime === c.openTime) {
      duplicatesRemoved++;
      // Prefer complete over forming, or higher volume/trades if updating latest
      if (prev.status !== 'complete' || c.status === 'complete') {
        deduped[deduped.length - 1] = c;
      }
    } else {
      deduped.push(c);
    }
  }

  return { candles: deduped, invalidDropped, duplicatesRemoved };
}

/**
 * Analyzes time series continuity and detects gaps without fabricating fake candles.
 * Distinguishes short illiquid/zero-trade blips from larger multi-bar missing data ranges.
 */
export function detectDataGaps(
  candles: Candle[],
  timeframe: TimeframeId,
  requestedStartTime?: number,
  requestedEndTime?: number
): DataGap[] {
  const tfMs = getTimeframeMs(timeframe);
  const gaps: DataGap[] = [];

  if (candles.length === 0) {
    if (requestedStartTime !== undefined && requestedEndTime !== undefined && requestedEndTime > requestedStartTime) {
      const missingBars = Math.max(1, Math.floor((requestedEndTime - requestedStartTime) / tfMs));
      gaps.push({
        id: `gap-empty-${requestedStartTime}`,
        startTime: requestedStartTime,
        endTime: requestedEndTime,
        missingBars,
        durationMs: requestedEndTime - requestedStartTime,
        classification: 'incomplete_boundary',
        note: 'هیچ داده‌ای در بازه درخواست‌شده دریافت نشده است',
      });
    }
    return gaps;
  }

  // Leading boundary gap
  if (requestedStartTime !== undefined) {
    const first = candles[0].openTime;
    const alignedReqStart = getBucketBounds(requestedStartTime, timeframe).bucketStart;
    if (first - alignedReqStart >= tfMs * 2) {
      const missingBars = Math.floor((first - alignedReqStart) / tfMs);
      gaps.push({
        id: `gap-lead-${alignedReqStart}`,
        startTime: alignedReqStart,
        endTime: first - tfMs,
        missingBars,
        durationMs: first - alignedReqStart,
        classification: 'incomplete_boundary',
        note: 'فاصله زمانی در ابتدای بازه درخواست‌شده (احتمالاً قبل از لیست شدن نماد یا ناقص ماندن دریافت)',
      });
    }
  }

  // Internal gaps between consecutive candles
  for (let i = 1; i < candles.length; i++) {
    const prev = candles[i - 1];
    const curr = candles[i];
    const diff = curr.openTime - prev.openTime;
    if (diff > tfMs * 1.5) {
      const missingBars = Math.round(diff / tfMs) - 1;
      if (missingBars > 0) {
        const startTime = prev.openTime + tfMs;
        const endTime = curr.openTime - tfMs;
        // Classify 1-2 bars as possible zero-trade / maintenance vs larger ranges as API/data gap
        const classification =
          missingBars <= 2 ? 'market_closed_or_illiquid' : 'api_gap';
        gaps.push({
          id: `gap-${startTime}-${endTime}`,
          startTime,
          endTime,
          missingBars,
          durationMs: diff - tfMs,
          classification,
          note:
            classification === 'market_closed_or_illiquid'
              ? `${missingBars} کندل بدون داده (احتمال توقف موقت معاملات یا نبود معامله در بازار)`
              : `شکاف زمانی به طول ${missingBars} کندل (نیاز به بررسی یا ادامه دریافت از API)`,
        });
      }
    }
  }

  // Trailing boundary gap (only flag if requestedEndTime is significantly past last candle and in the past)
  if (requestedEndTime !== undefined) {
    const last = candles[candles.length - 1].openTime;
    const cappedEnd = Math.min(requestedEndTime, Date.now() - tfMs);
    if (cappedEnd - last >= tfMs * 2) {
      const missingBars = Math.floor((cappedEnd - last) / tfMs);
      gaps.push({
        id: `gap-trail-${last + tfMs}`,
        startTime: last + tfMs,
        endTime: cappedEnd,
        missingBars,
        durationMs: cappedEnd - last,
        classification: 'incomplete_boundary',
        note: 'فاصله زمانی در انتهای بازه درخواست‌شده (ادامه دریافت توصیه می‌شود)',
      });
    }
  }

  return gaps;
}

export function computeQualitySummary(
  candles: Candle[],
  timeframe: TimeframeId,
  gaps: DataGap[],
  invalidCandlesDropped = 0,
  duplicateCandlesRemoved = 0
): DatasetQualitySummary {
  let completeCandles = 0;
  let incompleteCandles = 0;
  let formingCandles = 0;

  for (const c of candles) {
    if (c.status === 'complete') completeCandles++;
    else if (c.status === 'forming') formingCandles++;
    else incompleteCandles++;
  }

  const totalMissingBars = gaps.reduce((acc, g) => acc + g.missingBars, 0);
  const totalExpected = candles.length + totalMissingBars;
  const coveragePercent =
    totalExpected > 0 ? Math.min(100, Number(((candles.length / totalExpected) * 100).toFixed(2))) : 0;

  return {
    totalCandles: candles.length,
    completeCandles,
    incompleteCandles,
    formingCandles,
    invalidCandlesDropped,
    duplicateCandlesRemoved,
    gapCount: gaps.length,
    totalMissingBars,
    coveragePercent,
  };
}

/**
 * Aggregates base-timeframe candles into any compatible target timeframe using exact
 * calendar/market boundaries.
 * - Never fabricates empty gap bars.
 * - Distinguishes 'complete', 'forming', and 'incomplete' aggregated candles.
 * - Preserves supplementary fields (quoteVolume, tradesCount, takerBuy*).
 */
export function aggregateCandles(
  baseCandles: Candle[],
  baseTimeframe: TimeframeId,
  targetTimeframe: TimeframeId,
  nowMs: number = Date.now()
): Candle[] {
  if (!isTimeframeCompatible(baseTimeframe, targetTimeframe)) {
    throw new Error(`Incompatible timeframe conversion: ${baseTimeframe} -> ${targetTimeframe}`);
  }

  if (baseTimeframe === targetTimeframe) {
    return baseCandles;
  }

  if (baseCandles.length === 0) {
    return [];
  }

  const baseMs = getTimeframeMs(baseTimeframe);
  const result: Candle[] = [];

  let currentBucketStart = -1;
  let currentBucketEnd = -1;
  let open = 0;
  let high = -Infinity;
  let low = Infinity;
  let close = 0;
  let volume = 0;
  let quoteVolume = 0;
  let hasQuoteVolume = false;
  let tradesCount = 0;
  let hasTradesCount = false;
  let takerBuyBaseVolume = 0;
  let hasTakerBuyBase = false;
  let takerBuyQuoteVolume = 0;
  let hasTakerBuyQuote = false;
  let sourceBarsCount = 0;
  let hasNonCompleteSource = false;

  const flushBucket = () => {
    if (sourceBarsCount === 0) return;
    const expectedBarsCount = Math.max(1, Math.round((currentBucketEnd - currentBucketStart) / baseMs));
    const coverageRatio = Math.min(1, Number((sourceBarsCount / expectedBarsCount).toFixed(4)));

    let status: CandleStatus = 'complete';
    if (currentBucketEnd > nowMs || hasNonCompleteSource) {
      status = 'forming';
    } else if (sourceBarsCount < expectedBarsCount) {
      status = 'incomplete';
    }

    const aggregated: Candle = {
      openTime: currentBucketStart,
      closeTime: currentBucketEnd - 1,
      open,
      high,
      low,
      close,
      volume,
      status,
      sourceBarsCount,
      expectedBarsCount,
      coverageRatio,
    };

    if (hasQuoteVolume) aggregated.quoteVolume = quoteVolume;
    if (hasTradesCount) aggregated.tradesCount = tradesCount;
    if (hasTakerBuyBase) aggregated.takerBuyBaseVolume = takerBuyBaseVolume;
    if (hasTakerBuyQuote) aggregated.takerBuyQuoteVolume = takerBuyQuoteVolume;

    result.push(aggregated);
  };

  for (let i = 0; i < baseCandles.length; i++) {
    const c = baseCandles[i];
    const { bucketStart, bucketEnd } = getBucketBounds(c.openTime, targetTimeframe);

    if (bucketStart !== currentBucketStart) {
      flushBucket();
      currentBucketStart = bucketStart;
      currentBucketEnd = bucketEnd;
      open = c.open;
      high = c.high;
      low = c.low;
      close = c.close;
      volume = c.volume;
      quoteVolume = c.quoteVolume ?? 0;
      hasQuoteVolume = c.quoteVolume !== undefined;
      tradesCount = c.tradesCount ?? 0;
      hasTradesCount = c.tradesCount !== undefined;
      takerBuyBaseVolume = c.takerBuyBaseVolume ?? 0;
      hasTakerBuyBase = c.takerBuyBaseVolume !== undefined;
      takerBuyQuoteVolume = c.takerBuyQuoteVolume ?? 0;
      hasTakerBuyQuote = c.takerBuyQuoteVolume !== undefined;
      sourceBarsCount = 1;
      hasNonCompleteSource = c.status !== 'complete';
    } else {
      if (c.high > high) high = c.high;
      if (c.low < low) low = c.low;
      close = c.close;
      volume += c.volume;
      if (c.quoteVolume !== undefined) {
        quoteVolume += c.quoteVolume;
        hasQuoteVolume = true;
      }
      if (c.tradesCount !== undefined) {
        tradesCount += c.tradesCount;
        hasTradesCount = true;
      }
      if (c.takerBuyBaseVolume !== undefined) {
        takerBuyBaseVolume += c.takerBuyBaseVolume;
        hasTakerBuyBase = true;
      }
      if (c.takerBuyQuoteVolume !== undefined) {
        takerBuyQuoteVolume += c.takerBuyQuoteVolume;
        hasTakerBuyQuote = true;
      }
      sourceBarsCount++;
      if (c.status !== 'complete') {
        hasNonCompleteSource = true;
      }
    }
  }

  flushBucket();
  return result;
}
