import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Play, Radar } from 'lucide-react';
import type { DatasetMetadata, TimeframeId } from '../../types/market';
import type { WorkspacePersistedState } from '../../types/strategy';
import type {
  ResearchJourneyState,
  TrendEvent,
  TrendExperiment,
  TrendForecastOverlayData,
  TrendForensicsConfig,
  TrendForensicsRun,
  TrendForensicsTabId,
  TrendGenome,
  TrendHypothesis,
  TrendKnowledgeSignal,
  TrendModel,
  TrendModelAlgorithmId,
} from '../../types/trendForensics';
import { DEFAULT_TREND_FORENSICS_CONFIG } from '../../core/trendForensics/defaults';
import {
  cancelTrendForensicsRunRemote,
  createTrendModelFromGenomeRemote,
  deleteTrendForensicsRunRemote,
  deleteTrendModelRemote,
  fetchResearchJourneyRemote,
  fetchTrendEventsRemote,
  fetchTrendForensicsRunsRemote,
  fetchTrendForensicsStatusRemote,
  fetchTrendGenomesRemote,
  fetchTrendHypothesesRemote,
  fetchTrendModelsRemote,
  pauseTrendForensicsRunRemote,
  previewTrendKnowledgeAdapterRemote,
  resumeTrendForensicsRunRemote,
  startTrendForensicsRunRemote,
  updateTrendModelRemote,
} from '../../services/trendForensicsApi';
import { ContextualStageGuide, ResearchJourneyBar } from './GuidedWorkflow';
import { TrendForensicsOverview } from './TrendForensicsOverview';
import { TrendEventExplorer } from './TrendEventExplorer';
import { TrendAnatomyView } from './TrendAnatomyView';
import { TrendGenomeExplorer } from './TrendGenomeExplorer';
import { TrendPatternLibrary } from './TrendPatternLibrary';
import { TrendApplyForecast } from './TrendApplyForecast';
import { TrendAIResearcher } from './TrendAIResearcher';
import { TrendForensicsOptimizer } from './TrendForensicsOptimizer';

interface TrendForensicsViewProps {
  datasets: DatasetMetadata[];
  selectedDatasetId: string | null;
  initialState?: WorkspacePersistedState['trendForensicsWorkspace'];
  onStateChange?: (patch: NonNullable<WorkspacePersistedState['trendForensicsWorkspace']>) => void;
  onSendOverlayToChart: (payload: {
    datasetId: string;
    timeframe: TimeframeId;
    overlay: TrendForecastOverlayData;
    focusStartMs?: number;
    focusEndMs?: number;
  }) => void;
}

const TABS: Array<{ id: TrendForensicsTabId; label: string }> = [
  { id: 'overview', label: 'نمای کلی' },
  { id: 'events', label: 'روندهای واقعی' },
  { id: 'anatomy', label: 'آناتومی ۶ مرحله' },
  { id: 'genomes', label: 'ژنوم و الگوها' },
  { id: 'library', label: 'کتابخانه مدل' },
  { id: 'forecast', label: 'پیش‌بینی و دفتر کل' },
  { id: 'researcher', label: 'پژوهشگر و AI' },
  { id: 'optimizer', label: 'بهینه‌ساز' },
];

export function TrendForensicsView({
  datasets,
  selectedDatasetId,
  initialState,
  onStateChange,
  onSendOverlayToChart,
}: TrendForensicsViewProps) {
  const [activeTab, setActiveTab] = useState<TrendForensicsTabId>(initialState?.activeTab ?? 'overview');
  const [datasetId, setDatasetId] = useState<string>(
    initialState?.selectedDatasetId && datasets.some((d) => d.id === initialState.selectedDatasetId)
      ? initialState.selectedDatasetId
      : selectedDatasetId || datasets.find((d) => d.exchange !== 'simulator')?.id || datasets[0]?.id || ''
  );
  const [timeframe, setTimeframe] = useState<TimeframeId>(initialState?.selectedTimeframe ?? '15m');
  const [config, setConfig] = useState<TrendForensicsConfig>(DEFAULT_TREND_FORENSICS_CONFIG);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [runs, setRuns] = useState<TrendForensicsRun[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(initialState?.selectedRunId ?? null);
  const [events, setEvents] = useState<TrendEvent[]>([]);
  const [genomes, setGenomes] = useState<TrendGenome[]>([]);
  const [models, setModels] = useState<TrendModel[]>([]);
  const [hypotheses, setHypotheses] = useState<TrendHypothesis[]>([]);
  const [experiments, setExperiments] = useState<TrendExperiment[]>([]);
  const [journey, setJourney] = useState<ResearchJourneyState | null>(null);
  const [aiConfigured, setAiConfigured] = useState(false);
  const [knowledgeEnabled, setKnowledgeEnabled] = useState<boolean>(initialState?.knowledgeAdapterEnabled ?? false);
  const [knowledgeSignals, setKnowledgeSignals] = useState<TrendKnowledgeSignal[]>([]);
  const [knowledgeNoteFa, setKnowledgeNoteFa] = useState('آداپتور دانش الگوهای روند به‌طور پیش‌فرض غیرفعال است.');
  const [applyModelId, setApplyModelId] = useState<string | undefined>(undefined);
  const [busyStart, setBusyStart] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedDataset = useMemo(
    () => datasets.find((d) => d.id === datasetId) ?? datasets[0] ?? null,
    [datasets, datasetId]
  );

  const activeRun = useMemo(
    () => runs.find((r) => r.id === activeRunId) ?? runs[0] ?? null,
    [runs, activeRunId]
  );

  const refreshAll = useCallback(async () => {
    try {
      const [statusRes, runsRes, modelsRes, hypRes, journeyRes] = await Promise.all([
        fetchTrendForensicsStatusRemote(),
        fetchTrendForensicsRunsRemote(),
        fetchTrendModelsRemote(false),
        fetchTrendHypothesesRemote(),
        fetchResearchJourneyRemote({ datasetId: selectedDataset?.id, timeframe }),
      ]);
      setAiConfigured(statusRes.aiStatus.configured);
      setRuns(runsRes);
      setModels(modelsRes);
      setHypotheses(hypRes.hypotheses);
      setExperiments(hypRes.experiments);
      setJourney(journeyRes);
      setActiveRunId((prev) => {
        if (prev && runsRes.some((r) => r.id === prev)) return prev;
        return runsRes[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بارگذاری داده‌های تحلیل روند');
    }
  }, [selectedDataset?.id, timeframe]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  // Load events & genomes for selected run
  useEffect(() => {
    if (!activeRun?.id || activeRun.status !== 'completed') {
      setEvents([]);
      setGenomes([]);
      return;
    }
    void Promise.all([
      fetchTrendEventsRemote({ runId: activeRun.id }),
      fetchTrendGenomesRemote(activeRun.id),
    ]).then(([evs, gens]) => {
      setEvents(evs);
      setGenomes(gens);
    });
  }, [activeRun?.id, activeRun?.status]);

  // Poll running jobs every 1.2s
  useEffect(() => {
    const hasRunning = runs.some((r) => r.status === 'running' || r.status === 'queued');
    if (!hasRunning) return;
    const t = window.setInterval(() => {
      void refreshAll();
    }, 1200);
    return () => window.clearInterval(t);
  }, [runs, refreshAll]);

  useEffect(() => {
    onStateChange?.({
      activeTab,
      selectedDatasetId: selectedDataset?.id,
      selectedTimeframe: timeframe,
      selectedRunId: activeRun?.id ?? null,
      knowledgeAdapterEnabled: knowledgeEnabled,
    });
  }, [activeTab, selectedDataset?.id, timeframe, activeRun?.id, knowledgeEnabled, onStateChange]);

  const handleStartAnalysis = async () => {
    if (!selectedDataset) return;
    setBusyStart(true);
    setError(null);
    try {
      const started = await startTrendForensicsRunRemote({
        datasetId: selectedDataset.id,
        timeframe,
        config,
      });
      setActiveRunId(started.id);
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در شروع تحلیل تاریخچه');
    } finally {
      setBusyStart(false);
    }
  };

  const handleToggleKnowledge = async (nextEnabled: boolean) => {
    setKnowledgeEnabled(nextEnabled);
    try {
      const res = await previewTrendKnowledgeAdapterRemote({
        enabled: nextEnabled,
        datasetId: selectedDataset?.id,
        timeframe,
      });
      setKnowledgeSignals(res.signals);
      setKnowledgeNoteFa(res.noteFa);
    } catch (err) {
      setKnowledgeNoteFa(err instanceof Error ? err.message : 'خطا در اتصال آداپتور');
    }
  };

  const handleJumpToEvent = (ev: TrendEvent) => {
    const markerTime = ev.firstKnownAt ?? ev.retrospectiveStartTime;
    onSendOverlayToChart({
      datasetId: ev.datasetId,
      timeframe: ev.timeframe,
      overlay: {
        runId: ev.runId,
        labelFa: `روند واقعی ${ev.symbol} (${ev.timeframe})`,
        symbol: ev.symbol,
        timeframe: ev.timeframe,
        isSyntheticData: ev.isSyntheticData,
        focusedMarkerId: `ev_mk_${ev.id}`,
        markers: [
          {
            id: `ev_mk_${ev.id}`,
            eventId: ev.id,
            genomeId: ev.genomeId ?? null,
            kind: ev.firstKnownAt !== null ? 'detection' : 'trend_event',
            direction: ev.direction,
            status: 'real_trend',
            firstKnownAtMs: markerTime,
            retrospectiveStartTimeMs: ev.retrospectiveStartTime,
            labelKnownAtMs: ev.labelKnownAt ?? null,
            endTimeMs: ev.retrospectiveEndTime,
            price: ev.firstKnownPrice ?? ev.startPrice,
            rawScore: ev.consensusConfidence,
            calibratedProbability: null,
            titleFa: `${ev.firstKnownAt !== null ? 'تشخیص علّی' : 'رویداد Label-Only'} ${ev.direction === 'bullish' ? 'صعودی' : 'نزولی'} (${ev.movePct}%)`,
            detailFa:
              ev.firstKnownAt !== null
                ? `توافق ${ev.agreementCount}/${ev.totalMethodsEvaluated} · تاخیر: ${ev.confirmationLagBars} کندل`
                : `توافق ${ev.agreementCount}/${ev.totalMethodsEvaluated} · Label-Only`,
            leadTimeBars: ev.confirmationLagBars !== null ? -ev.confirmationLagBars : null,
            mfeAtr: ev.mfeAtr,
            maeAtr: ev.maeAtr,
          },
        ],
        genomeSpans: ev.genomeId
          ? [
              {
                eventId: ev.id,
                genomeId: ev.genomeId,
                genomeName: ev.genomeId,
                direction: ev.direction,
                startTimeMs: ev.retrospectiveStartTime,
                endTimeMs: ev.retrospectiveEndTime,
              },
            ]
          : [],
        availableModels: [],
      },
      focusStartMs: ev.retrospectiveStartTime,
      focusEndMs: ev.retrospectiveEndTime,
    });
  };

  // Real Genome overlay sending actual member spans & markers (NOT an empty overlay!)
  const handleOpenGenomeOnChart = (genome: TrendGenome, focusTimeMs: number) => {
    const dsId = activeRun?.datasetId ?? selectedDataset?.id;
    const tf = activeRun?.timeframe ?? timeframe;
    if (!dsId) return;
    const memberSet = new Set(genome.memberEventIds ?? genome.instances.map((i) => i.eventId));
    const memberEvents = events.filter((ev) => ev.genomeId === genome.id || memberSet.has(ev.id));

    const markers = memberEvents.map((ev) => ({
      id: `mk_ev_${ev.id}`,
      eventId: ev.id,
      genomeId: genome.id,
      kind: (ev.firstKnownAt !== null ? 'detection' : 'trend_event') as 'detection' | 'trend_event',
      direction: ev.direction,
      status: 'real_trend' as const,
      firstKnownAtMs: ev.firstKnownAt ?? ev.retrospectiveStartTime,
      retrospectiveStartTimeMs: ev.retrospectiveStartTime,
      labelKnownAtMs: ev.labelKnownAt ?? null,
      endTimeMs: ev.retrospectiveEndTime,
      price: ev.firstKnownPrice ?? ev.startPrice,
      rawScore: ev.consensusConfidence,
      calibratedProbability: null,
      titleFa: `${genome.name} (${ev.movePct}%)`,
      detailFa: ev.firstKnownAt !== null ? `علّی · تاخیر ${ev.confirmationLagBars} کندل` : 'Label-Only',
      leadTimeBars: ev.confirmationLagBars !== null ? -ev.confirmationLagBars : null,
      mfeAtr: ev.mfeAtr,
      maeAtr: ev.maeAtr,
    }));

    const genomeSpans = memberEvents.map((ev) => ({
      eventId: ev.id,
      genomeId: genome.id,
      genomeName: genome.name,
      direction: ev.direction,
      startTimeMs: ev.retrospectiveStartTime,
      endTimeMs: ev.retrospectiveEndTime,
    }));

    onSendOverlayToChart({
      datasetId: dsId,
      timeframe: tf,
      overlay: {
        runId: activeRun?.id ?? null,
        labelFa: `ژنوم ${genome.name} (${genomeSpans.length} نمونه)`,
        symbol: activeRun?.symbol ?? selectedDataset?.symbol ?? '',
        timeframe: tf,
        isSyntheticData: Boolean(activeRun?.summary?.isSyntheticData),
        focusedGenomeId: genome.id,
        markers,
        genomeSpans,
        availableModels: [],
      },
      focusStartMs: focusTimeMs - 3600_000 * 6,
      focusEndMs: focusTimeMs + 3600_000 * 6,
    });
  };

  return (
    <div dir="rtl" className="flex-1 min-h-0 flex flex-col bg-[#0b0f17] text-slate-100 overflow-hidden">
      {/* Compact Header & 1-Click Primary Action */}
      <div className="shrink-0 border-b border-slate-800 bg-[#0e1420] px-4 sm:px-6 py-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Radar className="w-5 h-5 text-cyan-400 shrink-0" />
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-bold text-slate-50 truncate">
                آزمایشگاه تحلیل، کشف و پیش‌بینی روند
              </h1>
              <div className="text-[11px] text-slate-400">
                بدون نگاه به آینده (Zero Look-Ahead) · Holdout قفل‌شده · بدون معامله خودکار
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedDataset?.id ?? ''}
              onChange={(e) => setDatasetId(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
            >
              {datasets.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.symbol} ({d.exchange === 'simulator' ? 'مصنوعی' : d.exchange})
                </option>
              ))}
            </select>
            <select
              value={timeframe}
              onChange={(e) => setTimeframe(e.target.value as TimeframeId)}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100"
            >
              <option value="5m">5m</option>
              <option value="15m">15m</option>
              <option value="1h">1h</option>
              <option value="4h">4h</option>
            </select>
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 cursor-pointer"
            >
              تنظیمات پیشرفته
              {showAdvanced ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              disabled={busyStart || !selectedDataset}
              onClick={() => void handleStartAnalysis()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 px-3.5 py-1.5 text-xs font-semibold text-slate-950 cursor-pointer whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              {busyStart ? 'در حال شروع...' : 'تحلیل تاریخچه'}
            </button>
          </div>
        </div>

        {/* Collapsible Advanced Settings */}
        {showAdvanced && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs">
            <label className="space-y-1">
              <span className="text-slate-400">آستانه تغییر جهت (ATR)</span>
              <input
                type="number"
                step="0.2"
                min={0.8}
                max={6}
                value={config.segmentation.directionalChangeAtrMult}
                onChange={(e) =>
                  setConfig((c) => ({
                    ...c,
                    segmentation: { ...c.segmentation, directionalChangeAtrMult: Number(e.target.value) },
                  }))
                }
                className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100 tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">حداقل توافق روش‌ها</span>
              <select
                value={config.segmentation.consensusMinAgreement}
                onChange={(e) =>
                  setConfig((c) => ({
                    ...c,
                    segmentation: { ...c.segmentation, consensusMinAgreement: Number(e.target.value) },
                  }))
                }
                className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
              >
                <option value={1}>۱</option>
                <option value={2}>۲</option>
                <option value={3}>۳</option>
                <option value={4}>۴</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">تعداد خوشه (ژنوم)</span>
              <input
                type="number"
                min={2}
                max={6}
                value={config.clusterCount}
                onChange={(e) => setConfig((c) => ({ ...c, clusterCount: Number(e.target.value) }))}
                className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100 tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">روش خوشه‌بندی</span>
              <select
                value={config.clusteringMethod}
                onChange={(e) =>
                  setConfig((c) => ({
                    ...c,
                    clusteringMethod: e.target.value as TrendForensicsConfig['clusteringMethod'],
                  }))
                }
                className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
              >
                <option value="kmeans">K-Means</option>
                <option value="hierarchical">Hierarchical</option>
                <option value="kmedoids">K-Medoids</option>
                <option value="cosine">Cosine</option>
              </select>
            </label>
          </div>
        )}

        {/* Subtabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                activeTab === t.id
                  ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                  : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/70'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Non-blocking 11-step Guided Research Journey Bar */}
      <ResearchJourneyBar
        journey={journey}
        activeTab={activeTab}
        onNavigateTab={setActiveTab}
      />

      {/* Main Scrollable Content */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-4">
        <ContextualStageGuide tab={activeTab} />

        {error && (
          <div className="mb-3 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        {activeTab === 'overview' && (
          <TrendForensicsOverview
            runs={runs}
            activeRun={activeRun}
            knowledgeEnabled={knowledgeEnabled}
            knowledgeSignals={knowledgeSignals}
            knowledgeNoteFa={knowledgeNoteFa}
            onSelectRun={setActiveRunId}
            onPauseRun={(id) => void pauseTrendForensicsRunRemote(id).then(refreshAll)}
            onResumeRun={(id) => void resumeTrendForensicsRunRemote(id).then(refreshAll)}
            onCancelRun={(id) => void cancelTrendForensicsRunRemote(id).then(refreshAll)}
            onDeleteRun={(id) => void deleteTrendForensicsRunRemote(id).then(refreshAll)}
            onToggleKnowledgeAdapter={(v) => void handleToggleKnowledge(v)}
            onJumpToTab={(t) => setActiveTab(t)}
          />
        )}

        {activeTab === 'events' && (
          <TrendEventExplorer events={events} onOpenEventOnChart={handleJumpToEvent} />
        )}

        {activeTab === 'anatomy' && (
          <TrendAnatomyView
            anatomies={activeRun?.anatomies ?? []}
            featureStats={activeRun?.featureStats ?? []}
          />
        )}

        {activeTab === 'genomes' && (
          <TrendGenomeExplorer
            genomes={genomes}
            motifsAndDiscords={activeRun?.motifsAndDiscords ?? []}
            shapelets={activeRun?.shapelets ?? []}
            onSaveAsModel={async (genome: TrendGenome, algorithm: TrendModelAlgorithmId) => {
              await createTrendModelFromGenomeRemote({ genomeId: genome.id, algorithm });
              await refreshAll();
            }}
            onOpenGenomeOnChart={handleOpenGenomeOnChart}
          />
        )}

        {activeTab === 'library' && (
          <TrendPatternLibrary
            models={models}
            onArchiveToggle={async (m) => {
              await updateTrendModelRemote(m.id, { archived: !m.archivedAt });
              await refreshAll();
            }}
            onDeleteModel={async (id) => {
              await deleteTrendModelRemote(id);
              await refreshAll();
            }}
            onGoToApply={(mid) => {
              setApplyModelId(mid);
              setActiveTab('forecast');
            }}
          />
        )}

        {activeTab === 'forecast' && (
          <TrendApplyForecast
            datasets={datasets}
            models={models}
            defaultDatasetId={selectedDataset?.id ?? ''}
            defaultTimeframe={timeframe}
            defaultModelId={applyModelId}
            onRefreshLedger={refreshAll}
            onSendOverlayToChart={(payload) => onSendOverlayToChart(payload)}
          />
        )}

        {activeTab === 'researcher' && (
          <TrendAIResearcher
            activeRunId={activeRun?.id}
            aiConfigured={aiConfigured}
            hypotheses={hypotheses}
            experiments={experiments}
            onRefresh={refreshAll}
          />
        )}

        {activeTab === 'optimizer' && (
          <TrendForensicsOptimizer
            datasetId={selectedDataset?.id ?? ''}
            timeframe={timeframe}
            baseConfig={config}
            onApplyCandidatePatch={(patch) => {
              setConfig((c) => ({ ...c, ...patch }));
              setActiveTab('overview');
            }}
          />
        )}
      </div>
    </div>
  );
}
