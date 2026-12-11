import 'dotenv/config';
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import type { Candle, DrawingObject, ExchangeId, TimeframeId } from './src/types/market';
import {
  aggregateCandles,
  getCompatibleTimeframes,
  isTimeframeCompatible,
} from './src/core/timeframes';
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
  getDataset,
  getDrawings,
  getJob,
  listDatasets,
  listJobs,
  loadCandles,
  saveDrawings,
} from './server/storage';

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
      supportedTimeframes: a.supportedTimeframes,
    }));
    res.json({ exchanges: list });
  });

  app.get('/api/datasets', (_req, res) => {
    const datasets = listDatasets().map((d) => ({
      ...d,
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
    const order = req.query.order === 'desc' ? 'desc' : 'asc';
    const offset = Math.max(0, Number(req.query.offset ?? 0) || 0);
    const limit = req.query.limit ? Math.max(1, Math.min(200_000, Number(req.query.limit))) : undefined;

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
    res.json({ ok: true });
  });

  app.post('/api/datasets/:id/fill-gaps', (req, res) => {
    const dataset = getDataset(req.params.id);
    if (!dataset) {
      res.status(404).json({ error: 'مجموعه داده یافت نشد' });
      return;
    }

    const start = dataset.gaps[0]?.startTime ?? dataset.requestedStartTime;
    const end = dataset.gaps[dataset.gaps.length - 1]?.endTime ?? dataset.requestedEndTime;

    const result = startOrAppendIngestionJob({
      exchange: dataset.exchange,
      symbol: dataset.symbol,
      timeframe: dataset.baseTimeframe,
      startTime: start,
      endTime: end,
    });

    res.status(201).json(result);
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
      const { exchange, symbol, timeframe, startTime, endTime } = req.body as {
        exchange: ExchangeId;
        symbol: string;
        timeframe: TimeframeId;
        startTime: number;
        endTime: number;
      };
      const result = startOrAppendIngestionJob({
        exchange,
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
