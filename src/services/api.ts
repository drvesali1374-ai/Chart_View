import type {
  Candle,
  DatasetMetadata,
  DrawingObject,
  ExchangeId,
  IngestionJob,
  MarketType,
  TimeframeId,
} from '../types/market';
import type {
  PinnedStrategyRun,
  StrategyActiveConfig,
  StrategyPreset,
  WorkspacePersistedState,
} from '../types/strategy';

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

export interface WorkspaceBootstrapPayload {
  dbEpoch: string;
  workspaceState: WorkspacePersistedState;
  strategyConfigs: Record<string, StrategyActiveConfig>;
  presets: StrategyPreset[];
  pinnedRuns: PinnedStrategyRun[];
  drawingsByDataset: Record<string, DrawingObject[]>;
  warnings: string[];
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

export async function fetchStrategyPresets(strategyId?: string): Promise<StrategyPreset[]> {
  const qs = strategyId ? `?strategyId=${encodeURIComponent(strategyId)}` : '';
  const res = await fetch(`/api/strategies/presets${qs}`);
  const data = await handleJson<{ presets: StrategyPreset[] }>(res);
  return data.presets;
}

export async function saveStrategyPresetRemote(preset: StrategyPreset): Promise<StrategyPreset> {
  const res = await fetch('/api/strategies/presets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ preset }),
  });
  const data = await handleJson<{ preset: StrategyPreset }>(res);
  return data.preset;
}

export async function deleteStrategyPresetRemote(id: string): Promise<void> {
  const res = await fetch(`/api/strategies/presets/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  await handleJson(res);
}

export async function fetchPinnedRuns(strategyId?: string): Promise<PinnedStrategyRun[]> {
  const qs = strategyId ? `?strategyId=${encodeURIComponent(strategyId)}` : '';
  const res = await fetch(`/api/strategies/runs${qs}`);
  const data = await handleJson<{ runs: PinnedStrategyRun[] }>(res);
  return data.runs;
}

export async function savePinnedRunRemote(run: PinnedStrategyRun): Promise<PinnedStrategyRun> {
  const res = await fetch('/api/strategies/runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ run }),
  });
  const data = await handleJson<{ run: PinnedStrategyRun }>(res);
  return data.run;
}

export async function deletePinnedRunRemote(id: string): Promise<void> {
  const res = await fetch(`/api/strategies/runs/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  await handleJson(res);
}

export async function fetchWorkspaceBootstrap(): Promise<WorkspaceBootstrapPayload> {
  const res = await fetch('/api/workspace');
  return handleJson<WorkspaceBootstrapPayload>(res);
}

export async function patchWorkspaceStateRemote(
  patch: WorkspacePersistedState
): Promise<WorkspacePersistedState> {
  const res = await fetch('/api/workspace/state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const data = await handleJson<{ workspaceState: WorkspacePersistedState }>(res);
  return data.workspaceState;
}

export async function saveStrategyActiveConfigRemote(
  strategyId: string,
  config: Omit<StrategyActiveConfig, 'strategyId' | 'updatedAt'>
): Promise<StrategyActiveConfig> {
  const res = await fetch(`/api/workspace/strategy-config/${encodeURIComponent(strategyId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(config),
  });
  const data = await handleJson<{ config: StrategyActiveConfig }>(res);
  return data.config;
}

export async function restoreStorageMetadataRemote(payload: {
  datasets?: DatasetMetadata[];
  drawingsByDataset?: Record<string, DrawingObject[]>;
  presets?: StrategyPreset[];
  pinnedRuns?: PinnedStrategyRun[];
  strategyConfigs?: StrategyActiveConfig[];
  workspaceState?: WorkspacePersistedState;
}): Promise<{ ok: boolean; dbEpoch: string }> {
  const res = await fetch('/api/storage/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson(res);
}

export async function restoreStorageCandlesRemote(
  datasetId: string,
  candles: Candle[]
): Promise<{ ok: boolean; saved: number }> {
  const res = await fetch(`/api/storage/restore-candles/${encodeURIComponent(datasetId)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ candles }),
  });
  return handleJson(res);
}

