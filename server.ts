import 'dotenv/config';
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import type { Candle, DrawingObject, ExchangeId, MarketType, TimeframeId } from './src/types/market';
import {
  aggregateCandles,
  getCompatibleTimeframes,
  isTimeframeCompatible,
} from './src/core/timeframes';
import { findCandleIndexAtOrBefore } from './src/core/coordinates';
import { EXCHANGE_ADAPTERS } from './server/exchanges';
import {
  cancelIngestionJob,
  initializeIngestionStore,
  pauseIngestionJob,
  resumeIngestionJob,
  startOrAppendIngestionJob,
} from './server/ingestion';
import {
  deleteDataset,
  deletePinnedStrategyRun,
  deleteStrategyPreset,
  getDataset,
  getDrawings,
  getJob,
  listDatasets,
  listJobs,
  listPinnedStrategyRuns,
  listStrategyPresets,
  loadCandles,
  saveDrawings,
  upsertPinnedStrategyRun,
  upsertStrategyPreset,
} from './server/storage';
import type { PinnedStrategyRun, StrategyPreset } from './src/types/strategy';

// In-memory LRU-like cache for aggregated timeframe series keyed by datasetId:version:timeframe
const aggregationCache = new Map<string, Candle[]>();

function getAggregatedSeriesCached(
  datasetId: string,
  version: number,
  baseTimeframe: TimeframeId,
  targetTimeframe: TimeframeId
): Candle[] {
  const key = `${datasetId}:v${version}:${targetTimeframe}`;
  const cached = aggregationCache.get(key);
  if (cached) return cached;

  const baseCandles = loadCandles(datasetId);
  const aggregated =
    targetTimeframe === baseTimeframe
      ? baseCandles
      : aggregateCandles(baseCandles, baseTimeframe, targetTimeframe);

  if (aggregationCache.size > 40) {
    const firstKey = aggregationCache.keys().next().value;
    if (firstKey) aggregationCache.delete(firstKey);
  }
  aggregationCache.set(key, aggregated);
  return aggregated;
}

async function startServer() {
  await initializeIngestionStore();

  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/exchanges', (_req, res) => {
    const list = Object.values(EXCHANGE_ADAPTERS).map((a) => ({
      id: a.id,
      name: a.name,
      description: a.description,
      maxBatchSize: a.maxBatchSize,
      paginationOrder: a.paginationOrder,
      popularSymbols: a.popularSymbols,
      supportedMarketTypes: a.supportedMarketTypes,
      supportedTimeframes: a.supportedTimeframes,
    }));
    res.json({ exchanges: list });
  });

  app.get('/api/datasets', (_req, res) => {
    const datasets = listDatasets().map((d) => ({
      ...d,
      marketType: d.marketType ?? 'spot',
      compatibleTimeframes: getCompatibleTimeframes(d.baseTimeframe),
    }));
    res.json({ datasets });
  });

  app.get('/api/datasets/:id', (req, res) => {
    const dataset = getDataset(req.params.id);
    if (!dataset) {
      res.status(404).json({ error: 'مجموعه داده یافت نشد' });
      return;
    }
    res.json({
      dataset: {
        ...dataset,
        compatibleTimeframes: getCompatibleTimeframes(dataset.baseTimeframe),
      },
    });
  });

  app.get('/api/datasets/:id/candles', (req, res) => {
    const dataset = getDataset(req.params.id);
    if (!dataset) {
      res.status(404).json({ error: 'مجموعه داده یافت نشد' });
      return;
    }

    const targetTf = (req.query.timeframe as TimeframeId) || dataset.baseTimeframe;
    if (!isTimeframeCompatible(dataset.baseTimeframe, targetTf)) {
      res.status(400).json({
        error: `تایم‌فریم ${targetTf} از داده پایه ${dataset.baseTimeframe} قابل تولید دقیق نیست`,
      });
      return;
    }

    const series = getAggregatedSeriesCached(
      dataset.id,
      dataset.version,
      dataset.baseTimeframe,
      targetTf
    );

    const startTime = req.query.startTime ? Number(req.query.startTime) : undefined;
    const endTime = req.query.endTime ? Number(req.query.endTime) : undefined;
    const beforeTime = req.query.beforeTime ? Number(req.query.beforeTime) : undefined;
    const afterTime = req.query.afterTime ? Number(req.query.afterTime) : undefined;
    const tail = req.query.tail === '1' || req.query.tail === 'true';
    const order = req.query.order === 'desc' ? 'desc' : 'asc';
    const offset = Math.max(0, Number(req.query.offset ?? 0) || 0);
    const limit = req.query.limit ? Math.max(1, Math.min(200_000, Number(req.query.limit))) : undefined;

    const firstAvailableTime = series.length > 0 ? series[0].openTime : null;
    const lastAvailableTime = series.length > 0 ? series[series.length - 1].openTime : null;

    // Fast O(log N) windowed modes for progressive chart pan & incremental updates
    if (afterTime !== undefined && Number.isFinite(afterTime)) {
      const idx = findCandleIndexAtOrBefore(series, afterTime);
      const sliceFrom = idx >= 0 && series[idx].openTime >= afterTime ? idx : Math.max(0, idx + 1);
      const chunk = series.slice(sliceFrom);
      res.json({
        datasetId: dataset.id,
        baseTimeframe: dataset.baseTimeframe,
        timeframe: targetTf,
        total: series.length,
        hasMoreBefore: sliceFrom > 0,
        firstAvailableTime,
        lastAvailableTime,
        candles: chunk,
      });
      return;
    }

    if (beforeTime !== undefined && Number.isFinite(beforeTime)) {
      const idx = findCandleIndexAtOrBefore(series, beforeTime - 1);
      const endSlice = idx >= 0 ? idx + 1 : 0;
      const startSlice = limit !== undefined ? Math.max(0, endSlice - limit) : 0;
      const chunk = series.slice(startSlice, endSlice);
      res.json({
        datasetId: dataset.id,
        baseTimeframe: dataset.baseTimeframe,
        timeframe: targetTf,
        total: series.length,
        hasMoreBefore: startSlice > 0,
        firstAvailableTime,
        lastAvailableTime,
        candles: chunk,
      });
      return;
    }

    if (tail && limit !== undefined) {
      const startSlice = Math.max(0, series.length - limit);
      const chunk = series.slice(startSlice);
      res.json({
        datasetId: dataset.id,
        baseTimeframe: dataset.baseTimeframe,
        timeframe: targetTf,
        total: series.length,
        hasMoreBefore: startSlice > 0,
        firstAvailableTime,
        lastAvailableTime,
        candles: chunk,
      });
      return;
    }

    let filtered = series;
    if (startTime !== undefined && Number.isFinite(startTime)) {
      filtered = filtered.filter((c) => c.openTime >= startTime);
    }
    if (endTime !== undefined && Number.isFinite(endTime)) {
      filtered = filtered.filter((c) => c.openTime <= endTime);
    }

    const total = filtered.length;
    if (order === 'desc') {
      filtered = [...filtered].reverse();
    }

    if (limit !== undefined) {
      filtered = filtered.slice(offset, offset + limit);
    } else if (offset > 0) {
      filtered = filtered.slice(offset);
    }

    res.json({
      datasetId: dataset.id,
      baseTimeframe: dataset.baseTimeframe,
      timeframe: targetTf,
      total,
      hasMoreBefore: false,
      firstAvailableTime,
      lastAvailableTime,
      candles: filtered,
    });
  });

  app.delete('/api/datasets/:id', (req, res) => {
    const dataset = getDataset(req.params.id);
    if (!dataset) {
      res.status(404).json({ error: 'مجموعه داده یافت نشد' });
      return;
    }
    deleteDataset(req.params.id);
    for (const key of aggregationCache.keys()) {
      if (key.startsWith(`${req.params.id}:`)) {
        aggregationCache.delete(key);
      }
    }
    res.json({ ok: true });
  });

  app.post('/api/datasets/:id/fill-gaps', (req, res) => {
    try {
      const dataset = getDataset(req.params.id);
      if (!dataset) {
        res.status(404).json({ error: 'مجموعه داده یافت نشد' });
        return;
      }

      const start = dataset.gaps[0]?.startTime ?? dataset.requestedStartTime;
      const end = dataset.gaps[dataset.gaps.length - 1]?.endTime ?? dataset.requestedEndTime;

      const result = startOrAppendIngestionJob({
        exchange: dataset.exchange,
        marketType: dataset.marketType ?? 'spot',
        symbol: dataset.symbol,
        timeframe: dataset.baseTimeframe,
        startTime: start,
        endTime: end,
      });

      res.status(201).json(result);
    } catch (err) {
      res.status(409).json({
        error: err instanceof Error ? err.message : 'خطا در شروع تکمیل شکاف',
      });
    }
  });

  app.get('/api/jobs', (_req, res) => {
    res.json({ jobs: listJobs() });
  });

  app.get('/api/jobs/:id', (req, res) => {
    const job = getJob(req.params.id);
    if (!job) {
      res.status(404).json({ error: 'عملیات یافت نشد' });
      return;
    }
    res.json({ job });
  });

  app.post('/api/jobs', (req, res) => {
    try {
      const { exchange, marketType, symbol, timeframe, startTime, endTime } = req.body as {
        exchange: ExchangeId;
        marketType?: MarketType;
        symbol: string;
        timeframe: TimeframeId;
        startTime: number;
        endTime: number;
      };
      const result = startOrAppendIngestionJob({
        exchange,
        marketType: marketType ?? 'spot',
        symbol,
        timeframe,
        startTime: Number(startTime),
        endTime: Number(endTime),
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'درخواست نامعتبر است',
      });
    }
  });

  app.post('/api/jobs/:id/pause', (req, res) => {
    try {
      const job = pauseIngestionJob(req.params.id);
      res.json({ job });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در توقف عملیات' });
    }
  });

  app.post('/api/jobs/:id/resume', (req, res) => {
    try {
      const job = resumeIngestionJob(req.params.id);
      res.json({ job });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در ادامه عملیات' });
    }
  });

  app.post('/api/jobs/:id/cancel', (req, res) => {
    try {
      const job = cancelIngestionJob(req.params.id);
      res.json({ job });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در لغو عملیات' });
    }
  });

  app.get('/api/drawings/:datasetId', (req, res) => {
    res.json({ drawings: getDrawings(req.params.datasetId) });
  });

  app.put('/api/drawings/:datasetId', (req, res) => {
    const drawings = Array.isArray(req.body?.drawings)
      ? (req.body.drawings as DrawingObject[])
      : [];
    saveDrawings(req.params.datasetId, drawings);
    res.json({ ok: true, count: drawings.length });
  });

  app.get('/api/strategies/presets', (req, res) => {
    const strategyId = typeof req.query.strategyId === 'string' ? req.query.strategyId : undefined;
    res.json({ presets: listStrategyPresets(strategyId) });
  });

  app.post('/api/strategies/presets', (req, res) => {
    const preset = req.body?.preset as StrategyPreset | undefined;
    if (!preset || !preset.id || !preset.name || !preset.strategyId) {
      res.status(400).json({ error: 'اطلاعات تنظیمات ذخیره شده معتبر نیست' });
      return;
    }
    upsertStrategyPreset(preset);
    res.status(201).json({ preset });
  });

  app.delete('/api/strategies/presets/:id', (req, res) => {
    deleteStrategyPreset(req.params.id);
    res.json({ ok: true });
  });

  app.get('/api/strategies/runs', (req, res) => {
    const strategyId = typeof req.query.strategyId === 'string' ? req.query.strategyId : undefined;
    res.json({ runs: listPinnedStrategyRuns(strategyId) });
  });

  app.post('/api/strategies/runs', (req, res) => {
    const run = req.body?.run as PinnedStrategyRun | undefined;
    if (!run || !run.id || !run.strategyId || !run.datasetId) {
      res.status(400).json({ error: 'اطلاعات اجرای ذخیره‌شده معتبر نیست' });
      return;
    }
    upsertPinnedStrategyRun(run);
    res.status(201).json({ run });
  });

  app.delete('/api/strategies/runs/:id', (req, res) => {
    deletePinnedStrategyRun(req.params.id);
    res.json({ ok: true });
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`Chart View server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
