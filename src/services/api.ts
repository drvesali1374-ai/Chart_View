import type {
  Candle,
  DatasetMetadata,
  DrawingObject,
  ExchangeId,
  IngestionJob,
  MarketType,
  TimeframeId,
} from '../types/market';

export interface ExchangeInfo {
  id: ExchangeId;
  name: string;
  description: string;
  maxBatchSize: number;
  paginationOrder: 'asc' | 'desc';
  popularSymbols: string[];
  supportedMarketTypes: MarketType[];
  supportedTimeframes: TimeframeId[];
}

export interface DatasetWithCompat extends DatasetMetadata {
  compatibleTimeframes: TimeframeId[];
}

async function handleJson<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  }
  return data as T;
}

export async function fetchExchanges(): Promise<ExchangeInfo[]> {
  const res = await fetch('/api/exchanges');
  const data = await handleJson<{ exchanges: ExchangeInfo[] }>(res);
  return data.exchanges;
}

export async function fetchDatasets(): Promise<DatasetWithCompat[]> {
  const res = await fetch('/api/datasets');
  const data = await handleJson<{ datasets: DatasetWithCompat[] }>(res);
  return data.datasets;
}

export async function fetchDatasetCandles(params: {
  datasetId: string;
  timeframe: TimeframeId;
  offset?: number;
  limit?: number;
  order?: 'asc' | 'desc';
  startTime?: number;
  endTime?: number;
  beforeTime?: number;
  afterTime?: number;
  tail?: boolean;
}): Promise<{
  datasetId: string;
  baseTimeframe: TimeframeId;
  timeframe: TimeframeId;
  total: number;
  hasMoreBefore?: boolean;
  firstAvailableTime?: number | null;
  lastAvailableTime?: number | null;
  candles: Candle[];
}> {
  const qs = new URLSearchParams();
  qs.set('timeframe', params.timeframe);
  if (params.offset !== undefined) qs.set('offset', String(params.offset));
  if (params.limit !== undefined) qs.set('limit', String(params.limit));
  if (params.order) qs.set('order', params.order);
  if (params.startTime !== undefined) qs.set('startTime', String(params.startTime));
  if (params.endTime !== undefined) qs.set('endTime', String(params.endTime));
  if (params.beforeTime !== undefined) qs.set('beforeTime', String(params.beforeTime));
  if (params.afterTime !== undefined) qs.set('afterTime', String(params.afterTime));
  if (params.tail) qs.set('tail', '1');

  const res = await fetch(`/api/datasets/${encodeURIComponent(params.datasetId)}/candles?${qs.toString()}`);
  return handleJson(res);
}

export async function deleteDatasetById(datasetId: string): Promise<void> {
  const res = await fetch(`/api/datasets/${encodeURIComponent(datasetId)}`, { method: 'DELETE' });
  await handleJson(res);
}

export async function fillDatasetGaps(datasetId: string): Promise<{ job: IngestionJob; dataset: DatasetMetadata }> {
  const res = await fetch(`/api/datasets/${encodeURIComponent(datasetId)}/fill-gaps`, {
    method: 'POST',
  });
  return handleJson(res);
}

export async function fetchJobs(): Promise<IngestionJob[]> {
  const res = await fetch('/api/jobs');
  const data = await handleJson<{ jobs: IngestionJob[] }>(res);
  return data.jobs;
}

export async function startIngestionJob(payload: {
  exchange: ExchangeId;
  marketType?: MarketType;
  symbol: string;
  timeframe: TimeframeId;
  startTime: number;
  endTime: number;
}): Promise<{ job: IngestionJob; dataset: DatasetMetadata }> {
  const res = await fetch('/api/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson(res);
}

export async function pauseJob(jobId: string): Promise<IngestionJob> {
  const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/pause`, { method: 'POST' });
  const data = await handleJson<{ job: IngestionJob }>(res);
  return data.job;
}

export async function resumeJob(jobId: string): Promise<IngestionJob> {
  const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/resume`, { method: 'POST' });
  const data = await handleJson<{ job: IngestionJob }>(res);
  return data.job;
}

export async function cancelJob(jobId: string): Promise<IngestionJob> {
  const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' });
  const data = await handleJson<{ job: IngestionJob }>(res);
  return data.job;
}

export async function fetchDrawings(datasetId: string): Promise<DrawingObject[]> {
  const res = await fetch(`/api/drawings/${encodeURIComponent(datasetId)}`);
  const data = await handleJson<{ drawings: DrawingObject[] }>(res);
  return data.drawings;
}

export async function saveDrawingsRemote(datasetId: string, drawings: DrawingObject[]): Promise<void> {
  const res = await fetch(`/api/drawings/${encodeURIComponent(datasetId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drawings }),
  });
  await handleJson(res);
}
