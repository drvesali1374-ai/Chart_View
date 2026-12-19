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
import type {
  CostAssumption,
  CrossDatasetResult,
  EventStudyResult,
  ExecuteResearchRunRequest,
  HoldoutAccessLog,
  HypothesisStatus,
  InteractionExplorerResult,
  InteractionFeatureId,
  NullMarketReport,
  R7AFilterFeature,
  R7AResult,
  R7BCustomExitSpec,
  R7BResult,
  ResearchDatasetProvenance,
  ResearchEventFamilyId,
  ResearchHypothesis,
  ResearchLedgerStats,
  ResearchRunRecord,
  ResearchSplit,
} from '../types/research';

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

export interface ConnectivityInfo {
  online: boolean;
  checkedAt: number;
  latencyMs: number | null;
  detail: string;
}

export interface SystemStatusInfo {
  offlineMode: boolean;
  host: string;
  port: number;
  uptimeMs: number;
  dataDir: string;
  dbPath: string;
  backupsDir: string;
  datasetCount: number;
  candleCount: number;
  connectivity: ConnectivityInfo;
}

export interface IngestionPlanInfo {
  datasetId: string;
  reusedBarsCount: number;
  missingBarsCount: number;
  estimatedRequests: number;
  missingRanges: Array<{ startTime: number; endTime: number }>;
  compatibleLocalBaseDataset: {
    datasetId: string;
    symbol: string;
    baseTimeframe: TimeframeId;
    candleCount: number;
    note: string;
  } | null;
  alternativeSources: Array<{
    exchangeId: ExchangeId;
    exchangeName: string;
    normalizedSymbol: string;
    maxBatchSize: number;
    note: string;
  }>;
}

export interface LocalBackupFileEntry {
  fileName: string;
  sizeBytes: number;
  updatedAt: number;
}

export async function fetchSystemStatus(force = false): Promise<SystemStatusInfo> {
  const qs = force ? '?force=1' : '';
  const res = await fetch(`/api/system/status${qs}`);
  return handleJson(res);
}

export async function checkConnectivityRemote(): Promise<ConnectivityInfo> {
  const res = await fetch('/api/system/check-connectivity', { method: 'POST' });
  const data = await handleJson<{ connectivity: ConnectivityInfo }>(res);
  return data.connectivity;
}

export async function shutdownServerRemote(): Promise<{ ok: boolean; message?: string }> {
  const res = await fetch('/api/system/shutdown', { method: 'POST' });
  return handleJson(res);
}

export async function fetchIngestionPlan(payload: {
  exchange: ExchangeId;
  marketType?: MarketType;
  symbol: string;
  timeframe: TimeframeId;
  startTime: number;
  endTime: number;
}): Promise<IngestionPlanInfo> {
  const res = await fetch('/api/ingestion/plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await handleJson<{ plan: IngestionPlanInfo }>(res);
  return data.plan;
}

export function getDatasetExportUrl(datasetId: string): string {
  return `/api/datasets/${encodeURIComponent(datasetId)}/export`;
}

export async function importDatasetPackageRemote(
  pkg: unknown,
  mode: 'merge' | 'overwrite' | 'skip' = 'merge'
): Promise<{
  ok: boolean;
  dataset: DatasetWithCompat;
  importedCandles: number;
  totalCandles: number;
  importedDrawings: number;
  warnings: string[];
  action: 'created' | 'merged' | 'overwritten' | 'skipped';
}> {
  const res = await fetch('/api/datasets/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ package: pkg, mode }),
  });
  return handleJson(res);
}

export function getFullBackupExportUrl(): string {
  return '/api/backup/export';
}

export async function listLocalBackupFilesRemote(): Promise<{
  backupsDir: string;
  files: LocalBackupFileEntry[];
}> {
  const res = await fetch('/api/backup/files');
  return handleJson(res);
}

export async function saveLocalBackupRemote(): Promise<{
  ok: boolean;
  file: LocalBackupFileEntry;
  backupsDir: string;
}> {
  const res = await fetch('/api/backup/save-local', { method: 'POST' });
  return handleJson(res);
}

export async function importFullBackupRemote(
  payload: { backup?: unknown; fileName?: string },
  mode: 'merge' | 'replace' = 'merge'
): Promise<{
  ok: boolean;
  dbEpoch: string;
  mode: 'merge' | 'replace';
  safetyBackupFile: string | null;
  restoredDatasets: number;
  restoredCandles: number;
  restoredDrawings: number;
  restoredPresets: number;
  restoredRuns: number;
  restoredConfigs: number;
  warnings: string[];
}> {
  const res = await fetch('/api/backup/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, mode }),
  });
  return handleJson(res);
}

// ============================================================
// Research Lab v1.0 API Client
// ============================================================

export async function fetchDatasetProvenance(
  datasetId: string,
  timeframe?: TimeframeId
): Promise<ResearchDatasetProvenance> {
  const qs = timeframe ? `?timeframe=${encodeURIComponent(timeframe)}` : '';
  const res = await fetch(`/api/research/datasets/${encodeURIComponent(datasetId)}/provenance${qs}`);
  const data = await handleJson<{ provenance: ResearchDatasetProvenance }>(res);
  return data.provenance;
}

export async function fetchResearchSplit(
  datasetId: string,
  timeframe?: TimeframeId
): Promise<{ split: ResearchSplit | null; holdoutLogs: HoldoutAccessLog[] }> {
  const qs = timeframe ? `?timeframe=${encodeURIComponent(timeframe)}` : '';
  const res = await fetch(`/api/research/datasets/${encodeURIComponent(datasetId)}/split${qs}`);
  return handleJson(res);
}

export async function createResearchSplitRemote(
  datasetId: string,
  timeframe: TimeframeId,
  forceReset = false
): Promise<{ split: ResearchSplit; holdoutLogs: HoldoutAccessLog[] }> {
  const res = await fetch(`/api/research/datasets/${encodeURIComponent(datasetId)}/split`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ timeframe, forceReset }),
  });
  return handleJson(res);
}

export async function fetchResearchHypotheses(): Promise<ResearchHypothesis[]> {
  const res = await fetch('/api/research/hypotheses');
  const data = await handleJson<{ hypotheses: ResearchHypothesis[] }>(res);
  return data.hypotheses;
}

export async function saveResearchHypothesisRemote(
  payload: Partial<ResearchHypothesis>
): Promise<ResearchHypothesis> {
  const res = await fetch('/api/research/hypotheses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await handleJson<{ hypothesis: ResearchHypothesis }>(res);
  return data.hypothesis;
}

export async function deleteResearchHypothesisRemote(id: string): Promise<void> {
  const res = await fetch(`/api/research/hypotheses/${encodeURIComponent(id)}`, { method: 'DELETE' });
  await handleJson(res);
}

export async function fetchResearchRuns(limit = 100): Promise<ResearchRunRecord[]> {
  const res = await fetch(`/api/research/runs?limit=${encodeURIComponent(String(limit))}`);
  const data = await handleJson<{ runs: ResearchRunRecord[] }>(res);
  return data.runs;
}

export async function deleteResearchRunRemote(id: string): Promise<void> {
  const res = await fetch(`/api/research/runs/${encodeURIComponent(id)}`, { method: 'DELETE' });
  await handleJson(res);
}

export async function executeResearchRunRemote(
  req: ExecuteResearchRunRequest
): Promise<{ run: ResearchRunRecord; result: EventStudyResult; split: ResearchSplit }> {
  const res = await fetch('/api/research/runs/execute', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  return handleJson(res);
}

export async function evaluateFinalHoldoutRemote(payload: {
  sourceRunId: string;
  confirmConsume: true;
  candidateSummary: string;
}): Promise<{
  run: ResearchRunRecord;
  result: EventStudyResult;
  accessLog: HoldoutAccessLog;
  split: ResearchSplit;
}> {
  const res = await fetch('/api/research/holdout/evaluate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson(res);
}

export async function runNullMarketRemote(payload?: {
  timeframe?: TimeframeId;
  barsPerSeed?: number;
  seeds?: number[];
}): Promise<{ run: ResearchRunRecord; report: NullMarketReport }> {
  const res = await fetch('/api/research/null-market/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });
  return handleJson(res);
}

export async function updateResearchHypothesisRemote(
  id: string,
  patch: {
    status?: HypothesisStatus;
    notes?: string;
    invalidationRule?: string;
    title?: string;
  }
): Promise<ResearchHypothesis> {
  const res = await fetch(`/api/research/hypotheses/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const data = await handleJson<{ hypothesis: ResearchHypothesis }>(res);
  return data.hypothesis;
}

export async function fetchResearchLedgerStats(datasetId?: string): Promise<ResearchLedgerStats> {
  const qs = datasetId ? `?datasetId=${encodeURIComponent(datasetId)}` : '';
  const res = await fetch(`/api/research/ledger/stats${qs}`);
  const data = await handleJson<{ stats: ResearchLedgerStats }>(res);
  return data.stats;
}

export async function fetchResearchRunDetail(id: string): Promise<ResearchRunRecord> {
  const res = await fetch(`/api/research/runs/${encodeURIComponent(id)}`);
  const data = await handleJson<{ run: ResearchRunRecord }>(res);
  return data.run;
}

export async function runInteractionDiscoveryRemote(payload: {
  datasetId: string;
  timeframe: TimeframeId;
  featureA: InteractionFeatureId;
  featureB: InteractionFeatureId;
  horizonBars?: number;
  directionMode?: 'signed_long' | 'magnitude';
  hypothesisId?: string | null;
}): Promise<{ run: ResearchRunRecord; result: InteractionExplorerResult; split: ResearchSplit }> {
  const res = await fetch('/api/research/discover/interactions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson(res);
}

export async function runCrossDatasetValidationRemote(payload: {
  familyId: ResearchEventFamilyId;
  datasetIds: string[];
  timeframe?: TimeframeId;
  splitSegment: 'discovery' | 'validation';
  targetGroupId?: string;
  costAssumption?: CostAssumption;
  options?: ExecuteResearchRunRequest['options'];
}): Promise<{ run: ResearchRunRecord; result: CrossDatasetResult }> {
  const res = await fetch('/api/research/cross-validate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson(res);
}

export async function runR7DiagnosticRemote(payload: {
  mode: 'R7A' | 'R7B';
  strategyId: 'trend_staged_v1' | 'fake_breakout_v1';
  datasetId: string;
  timeframe: TimeframeId;
  splitSegment: 'discovery' | 'validation';
  hypothesisId?: string | null;
  feature?: R7AFilterFeature;
  operator?: 'lte' | 'gte';
  threshold?: number;
  compareValidation?: boolean;
  customExits?: R7BCustomExitSpec[];
}): Promise<{ run: ResearchRunRecord; result: R7AResult | R7BResult; split: ResearchSplit }> {
  const res = await fetch('/api/research/r7/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson(res);
}



