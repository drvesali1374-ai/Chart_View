import type { TimeframeId } from '../types/market';
import type { DiscoveryAiStatus } from '../types/discovery';
import type {
  PaginatedPredictionsResponse,
  ResearchJourneyState,
  TrendCompatibilityReport,
  TrendEvent,
  TrendExperiment,
  TrendFinalHoldoutEvaluation,
  TrendForecastOverlayData,
  TrendForensicsConfig,
  TrendForensicsOptimizerResult,
  TrendForensicsRun,
  TrendGenome,
  TrendHoldoutAuditEntry,
  TrendHypothesis,
  TrendKnowledgeSignal,
  TrendModel,
  TrendModelAlgorithmId,
  TrendModelDeployment,
  TrendModelMetrics,
  TrendModelStatus,
  TrendModelVersion,
  TrendNullMarketReport,
  TrendTransferMode,
} from '../types/trendForensics';

async function handleJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function fetchTrendForensicsStatusRemote(): Promise<{
  aiStatus: DiscoveryAiStatus;
  runsCount: number;
  modelsCount: number;
  pendingPredictionsCount: number;
  finalHoldoutEvaluationsCount?: number;
  holdoutAuditLogsCount?: number;
  hasSecondRealSymbol?: boolean;
}> {
  const res = await fetch('/api/trend-forensics/status');
  return handleJson(res);
}

export async function fetchResearchJourneyRemote(params?: {
  datasetId?: string;
  timeframe?: TimeframeId;
}): Promise<ResearchJourneyState> {
  const sp = new URLSearchParams();
  if (params?.datasetId) sp.set('datasetId', params.datasetId);
  if (params?.timeframe) sp.set('timeframe', params.timeframe);
  const qs = sp.toString() ? `?${sp.toString()}` : '';
  const res = await fetch(`/api/trend-forensics/journey${qs}`);
  return handleJson(res);
}

export async function fetchTrendForensicsRunsRemote(datasetId?: string): Promise<TrendForensicsRun[]> {
  const qs = datasetId ? `?datasetId=${encodeURIComponent(datasetId)}` : '';
  const res = await fetch(`/api/trend-forensics/runs${qs}`);
  const data = await handleJson<{ runs: TrendForensicsRun[] }>(res);
  return data.runs;
}

export async function fetchTrendForensicsRunDetailRemote(id: string): Promise<TrendForensicsRun> {
  const res = await fetch(`/api/trend-forensics/runs/${encodeURIComponent(id)}`);
  const data = await handleJson<{ run: TrendForensicsRun }>(res);
  return data.run;
}

export async function startTrendForensicsRunRemote(payload: {
  datasetId: string;
  timeframe: TimeframeId;
  name?: string;
  config?: Partial<TrendForensicsConfig>;
}): Promise<TrendForensicsRun> {
  const res = await fetch('/api/trend-forensics/runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await handleJson<{ run: TrendForensicsRun }>(res);
  return data.run;
}

export async function pauseTrendForensicsRunRemote(id: string): Promise<TrendForensicsRun> {
  const res = await fetch(`/api/trend-forensics/runs/${encodeURIComponent(id)}/pause`, { method: 'POST' });
  const data = await handleJson<{ run: TrendForensicsRun }>(res);
  return data.run;
}

export async function resumeTrendForensicsRunRemote(id: string): Promise<TrendForensicsRun> {
  const res = await fetch(`/api/trend-forensics/runs/${encodeURIComponent(id)}/resume`, { method: 'POST' });
  const data = await handleJson<{ run: TrendForensicsRun }>(res);
  return data.run;
}

export async function cancelTrendForensicsRunRemote(id: string): Promise<TrendForensicsRun> {
  const res = await fetch(`/api/trend-forensics/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
  const data = await handleJson<{ run: TrendForensicsRun }>(res);
  return data.run;
}

export async function deleteTrendForensicsRunRemote(id: string): Promise<void> {
  const res = await fetch(`/api/trend-forensics/runs/${encodeURIComponent(id)}`, { method: 'DELETE' });
  await handleJson(res);
}

export async function fetchTrendEventsRemote(params: {
  runId?: string;
  datasetId?: string;
  direction?: 'bullish' | 'bearish';
}): Promise<TrendEvent[]> {
  const sp = new URLSearchParams();
  if (params.runId) sp.set('runId', params.runId);
  if (params.datasetId) sp.set('datasetId', params.datasetId);
  if (params.direction) sp.set('direction', params.direction);
  const res = await fetch(`/api/trend-forensics/events?${sp.toString()}`);
  const data = await handleJson<{ events: TrendEvent[] }>(res);
  return data.events;
}

export async function fetchTrendGenomesRemote(runId?: string): Promise<TrendGenome[]> {
  const qs = runId ? `?runId=${encodeURIComponent(runId)}` : '';
  const res = await fetch(`/api/trend-forensics/genomes${qs}`);
  const data = await handleJson<{ genomes: TrendGenome[] }>(res);
  return data.genomes;
}

export async function fetchTrendHypothesesRemote(): Promise<{
  hypotheses: TrendHypothesis[];
  experiments: TrendExperiment[];
}> {
  const res = await fetch('/api/trend-forensics/hypotheses');
  return handleJson(res);
}

export async function proposeTrendHypothesesRemote(payload: {
  runId?: string;
  mode: 'offline' | 'gemini';
}): Promise<{ source: string; hypotheses: TrendHypothesis[] }> {
  const res = await fetch('/api/trend-forensics/research/propose', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson(res);
}

export async function testTrendHypothesisRemote(hypothesisId: string): Promise<{
  hypothesis: TrendHypothesis;
  linkedEventIds: string[];
  holdoutProtectedBars: number;
}> {
  const res = await fetch(`/api/trend-forensics/hypotheses/${encodeURIComponent(hypothesisId)}/test`, {
    method: 'POST',
  });
  return handleJson(res);
}

export async function runTrendNullMarketRemote(runId?: string): Promise<TrendNullMarketReport> {
  const res = await fetch('/api/trend-forensics/null-market', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ runId }),
  });
  const data = await handleJson<{ report: TrendNullMarketReport }>(res);
  return data.report;
}

export async function fetchTrendModelsRemote(includeArchived = false): Promise<TrendModel[]> {
  const qs = includeArchived ? '?includeArchived=true' : '';
  const res = await fetch(`/api/trend-forensics/models${qs}`);
  const data = await handleJson<{ models: TrendModel[] }>(res);
  return data.models;
}

export async function fetchTrendModelDetailRemote(id: string): Promise<{
  model: TrendModel;
  versions: TrendModelVersion[];
  metrics: TrendModelMetrics[];
}> {
  const res = await fetch(`/api/trend-forensics/models/${encodeURIComponent(id)}`);
  return handleJson(res);
}

export async function createTrendModelFromGenomeRemote(payload: {
  genomeId: string;
  name?: string;
  descriptionFa?: string;
  algorithm?: TrendModelAlgorithmId;
  threshold?: number;
}): Promise<{ model: TrendModel; version: TrendModelVersion }> {
  const res = await fetch('/api/trend-forensics/models/from-genome', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson(res);
}

export async function updateTrendModelRemote(
  id: string,
  patch: { name?: string; descriptionFa?: string; status?: TrendModelStatus; archived?: boolean }
): Promise<TrendModel> {
  const res = await fetch(`/api/trend-forensics/models/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const data = await handleJson<{ model: TrendModel }>(res);
  return data.model;
}

export async function deleteTrendModelRemote(id: string): Promise<void> {
  const res = await fetch(`/api/trend-forensics/models/${encodeURIComponent(id)}`, { method: 'DELETE' });
  await handleJson(res);
}

export async function applyTrendModelRemote(payload: {
  modelId: string;
  modelVersion?: number;
  datasetId: string;
  timeframe: TimeframeId;
  transferMode: TrendTransferMode;
}): Promise<{
  compatibility: TrendCompatibilityReport;
  insertedPredictions: number;
  resolvedCount: number;
  skippedByHoldoutCount?: number;
  appliedThreshold?: number;
  evaluationScope?: string;
  isSameSymbolReproduction?: boolean;
  metrics: TrendModelMetrics;
  overlay: TrendForecastOverlayData;
}> {
  const res = await fetch('/api/trend-forensics/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson(res);
}

export async function fetchTrendDeploymentsRemote(datasetId?: string): Promise<TrendModelDeployment[]> {
  const qs = datasetId ? `?datasetId=${encodeURIComponent(datasetId)}` : '';
  const res = await fetch(`/api/trend-forensics/deployments${qs}`);
  const data = await handleJson<{ deployments: TrendModelDeployment[] }>(res);
  return data.deployments;
}

export async function evaluateFinalHoldoutRemote(payload: {
  modelId: string;
  modelVersion?: number;
  datasetId: string;
  timeframe: TimeframeId;
  confirmHoldoutGate: boolean;
}): Promise<{
  alreadyEvaluated: boolean;
  evaluation: TrendFinalHoldoutEvaluation;
  messageFa?: string;
}> {
  const res = await fetch('/api/trend-forensics/final-holdout-evaluate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson(res);
}

export async function fetchFinalHoldoutEvaluationsRemote(params?: {
  modelId?: string;
  datasetId?: string;
}): Promise<TrendFinalHoldoutEvaluation[]> {
  const sp = new URLSearchParams();
  if (params?.modelId) sp.set('modelId', params.modelId);
  if (params?.datasetId) sp.set('datasetId', params.datasetId);
  const qs = sp.toString() ? `?${sp.toString()}` : '';
  const res = await fetch(`/api/trend-forensics/final-holdout-evaluations${qs}`);
  const data = await handleJson<{ evaluations: TrendFinalHoldoutEvaluation[] }>(res);
  return data.evaluations;
}

export async function fetchHoldoutAuditLogsRemote(datasetId?: string): Promise<TrendHoldoutAuditEntry[]> {
  const qs = datasetId ? `?datasetId=${encodeURIComponent(datasetId)}` : '';
  const res = await fetch(`/api/trend-forensics/holdout-audit-logs${qs}`);
  const data = await handleJson<{ logs: TrendHoldoutAuditEntry[] }>(res);
  return data.logs;
}

export async function fetchTrendPredictionsRemote(params: {
  datasetId?: string;
  modelId?: string;
  status?: string;
  direction?: string;
  evaluationScope?: string;
  transferMode?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}): Promise<PaginatedPredictionsResponse> {
  const sp = new URLSearchParams();
  if (params.datasetId) sp.set('datasetId', params.datasetId);
  if (params.modelId) sp.set('modelId', params.modelId);
  if (params.status) sp.set('status', params.status);
  if (params.direction) sp.set('direction', params.direction);
  if (params.evaluationScope) sp.set('evaluationScope', params.evaluationScope);
  if (params.transferMode) sp.set('transferMode', params.transferMode);
  if (params.search) sp.set('search', params.search);
  if (params.page) sp.set('page', String(params.page));
  if (params.pageSize) sp.set('pageSize', String(params.pageSize));
  const res = await fetch(`/api/trend-forensics/predictions?${sp.toString()}`);
  return handleJson(res);
}

export async function resolveTrendPredictionsRemote(datasetId?: string): Promise<{
  checkedCount: number;
  resolvedCount: number;
  skippedByHoldoutCount?: number;
  updatedModelsCount: number;
}> {
  const res = await fetch('/api/trend-forensics/resolve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ datasetId, scope: 'discovery_and_validation' }),
  });
  return handleJson(res);
}

export async function fetchTrendModelMetricsRemote(modelId?: string): Promise<TrendModelMetrics[]> {
  const qs = modelId ? `?modelId=${encodeURIComponent(modelId)}` : '';
  const res = await fetch(`/api/trend-forensics/metrics${qs}`);
  const data = await handleJson<{ metrics: TrendModelMetrics[] }>(res);
  return data.metrics;
}

export async function fetchTrendForecastOverlayRemote(params: {
  datasetId: string;
  timeframe: TimeframeId;
  modelId?: string;
  runId?: string;
  focusedMarkerId?: string;
  focusedGenomeId?: string;
}): Promise<TrendForecastOverlayData> {
  const sp = new URLSearchParams({
    datasetId: params.datasetId,
    timeframe: params.timeframe,
  });
  if (params.modelId) sp.set('modelId', params.modelId);
  if (params.runId) sp.set('runId', params.runId);
  if (params.focusedMarkerId) sp.set('focusedMarkerId', params.focusedMarkerId);
  if (params.focusedGenomeId) sp.set('focusedGenomeId', params.focusedGenomeId);
  const res = await fetch(`/api/trend-forensics/overlay?${sp.toString()}`);
  const data = await handleJson<{ overlay: TrendForecastOverlayData }>(res);
  return data.overlay;
}

export async function runTrendForensicsOptimizerRemote(payload: {
  datasetId: string;
  timeframe: TimeframeId;
  config?: Partial<TrendForensicsConfig>;
  budget?: number;
}): Promise<TrendForensicsOptimizerResult> {
  const res = await fetch('/api/trend-forensics/optimizer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await handleJson<{ result: TrendForensicsOptimizerResult }>(res);
  return data.result;
}

export async function previewTrendKnowledgeAdapterRemote(payload: {
  enabled: boolean;
  datasetId?: string;
  timeframe?: TimeframeId;
}): Promise<{
  enabled: boolean;
  eligibleModelsCount: number;
  rejectedModelsCount: number;
  signals: TrendKnowledgeSignal[];
  noteFa: string;
}> {
  const res = await fetch('/api/trend-forensics/knowledge-adapter', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson(res);
}
