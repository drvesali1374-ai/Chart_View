import { useCallback, useEffect, useState } from 'react';
import { BookOpen, Compass, Database, FlaskConical, SlidersHorizontal, X } from 'lucide-react';
import type { IngestionJob, TimeframeId } from '../../types/market';
import type {
  CrossDatasetResult,
  DirectionExpectation,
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
} from '../../types/research';
import {
  createResearchSplitRemote,
  deleteResearchHypothesisRemote,
  deleteResearchRunRemote,
  evaluateFinalHoldoutRemote,
  executeResearchRunRemote,
  fetchDatasetProvenance,
  fetchResearchHypotheses,
  fetchResearchLedgerStats,
  fetchResearchRuns,
  fetchResearchSplit,
  runCrossDatasetValidationRemote,
  runInteractionDiscoveryRemote,
  runNullMarketRemote,
  runR7DiagnosticRemote,
  saveResearchHypothesisRemote,
  updateResearchHypothesisRemote,
  type DatasetWithCompat,
} from '../../services/api';
import { DatasetsSplitTab } from './DatasetsSplitTab';
import { DiscoverTab } from './DiscoverTab';
import { ExperimentsTab } from './ExperimentsTab';
import { R7DiagnosticsTab } from './R7DiagnosticsTab';
import { ResearchLedgerTab } from './ResearchLedgerTab';

type ResearchSubTab = 'datasets' | 'experiments' | 'discover' | 'r7' | 'ledger';

interface ResearchLabViewProps {
  datasets: DatasetWithCompat[];
  jobs?: IngestionJob[];
  selectedDatasetId: string | null;
  onSelectDataset: (datasetId: string) => void;
  onRefreshDatasets?: () => void;
}

export function ResearchLabView({
  datasets,
  jobs = [],
  selectedDatasetId,
  onSelectDataset,
  onRefreshDatasets,
}: ResearchLabViewProps) {
  const [activeTab, setActiveTab] = useState<ResearchSubTab>('datasets');
  const activeDsId =
    selectedDatasetId && datasets.some((d) => d.id === selectedDatasetId)
      ? selectedDatasetId
      : datasets[0]?.id ?? '';
  const activeDs = datasets.find((d) => d.id === activeDsId);

  const [timeframe, setTimeframe] = useState<TimeframeId>(activeDs?.baseTimeframe ?? '15m');
  const [provenance, setProvenance] = useState<ResearchDatasetProvenance | null>(null);
  const [split, setSplit] = useState<ResearchSplit | null>(null);
  const [holdoutLogs, setHoldoutLogs] = useState<HoldoutAccessLog[]>([]);
  const [hypotheses, setHypotheses] = useState<ResearchHypothesis[]>([]);
  const [runs, setRuns] = useState<ResearchRunRecord[]>([]);
  const [ledgerStats, setLedgerStats] = useState<ResearchLedgerStats | null>(null);

  const [latestEventStudy, setLatestEventStudy] = useState<EventStudyResult | null>(null);
  const [latestCrossDataset, setLatestCrossDataset] = useState<CrossDatasetResult | null>(null);
  const [latestInteraction, setLatestInteraction] = useState<InteractionExplorerResult | null>(null);
  const [latestNullMarket, setLatestNullMarket] = useState<NullMarketReport | null>(null);
  const [latestR7A, setLatestR7A] = useState<R7AResult | null>(null);
  const [latestR7B, setLatestR7B] = useState<R7BResult | null>(null);

  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'error' | 'info'; message: string } | null>(null);

  useEffect(() => {
    if (!activeDs) return;
    if (!activeDs.compatibleTimeframes.includes(timeframe)) {
      setTimeframe(
        activeDs.compatibleTimeframes.includes('15m')
          ? '15m'
          : activeDs.compatibleTimeframes.includes('1h')
          ? '1h'
          : activeDs.baseTimeframe
      );
    }
  }, [activeDs, timeframe]);

  const loadLedger = useCallback(async () => {
    try {
      const [hList, rList, statsData] = await Promise.all([
        fetchResearchHypotheses(),
        fetchResearchRuns(100),
        fetchResearchLedgerStats(),
      ]);
      setHypotheses(hList);
      setRuns(rList);
      setLedgerStats(statsData);
    } catch (err) {
      setBanner({
        kind: 'error',
        message: err instanceof Error ? err.message : 'خطا در خواندن دفتر ثبت پژوهش',
      });
    }
  }, []);

  const loadDatasetContext = useCallback(async () => {
    if (!activeDsId) return;
    setLoading(true);
    try {
      const [prov, splitData] = await Promise.all([
        fetchDatasetProvenance(activeDsId, timeframe),
        fetchResearchSplit(activeDsId, timeframe),
      ]);
      setProvenance(prov);
      setSplit(splitData.split);
      setHoldoutLogs(splitData.holdoutLogs);
    } catch (err) {
      setBanner({
        kind: 'error',
        message: err instanceof Error ? err.message : 'خطا در بررسی منشأ داده',
      });
    } finally {
      setLoading(false);
    }
  }, [activeDsId, timeframe]);

  useEffect(() => {
    void loadLedger();
  }, [loadLedger]);

  useEffect(() => {
    void loadDatasetContext();
  }, [loadDatasetContext]);

  const handleCreateSplit = async (forceReset: boolean) => {
    if (!activeDsId) return;
    setLoading(true);
    setBanner(null);
    try {
      const data = await createResearchSplitRemote(activeDsId, timeframe, forceReset);
      setSplit(data.split);
      setHoldoutLogs(data.holdoutLogs);
      setBanner({ kind: 'info', message: 'تقسیم‌بندی زمانی ۶۰/۲۰/۲۰ با موفقیت ثبت شد.' });
    } catch (err) {
      setBanner({ kind: 'error', message: err instanceof Error ? err.message : 'خطا در ایجاد تقسیم‌بندی' });
    } finally {
      setLoading(false);
    }
  };

  const handleCreateHypothesis = async (payload: {
    familyId: ResearchEventFamilyId;
    parentHypothesisId: string | null;
    title: string;
    directionExpectation: DirectionExpectation;
    invalidationRule: string;
    notes: string;
    feeBpsPerSide: number;
    slippageBpsPerSide: number;
  }) => {
    setBanner(null);
    try {
      await saveResearchHypothesisRemote({
        familyId: payload.familyId,
        parentHypothesisId: payload.parentHypothesisId,
        title: payload.title,
        directionExpectation: payload.directionExpectation,
        horizonBars: timeframe === '1h' ? [1, 3, 6] : [4, 12, 24],
        invalidationRule: payload.invalidationRule,
        costAssumption: {
          feeBpsPerSide: payload.feeBpsPerSide,
          slippageBpsPerSide: payload.slippageBpsPerSide,
        },
        notes: payload.notes,
        status: 'active',
      });
      await loadLedger();
      setBanner({ kind: 'info', message: 'کارت فرضیه پیش‌ثبت‌شده ذخیره شد.' });
    } catch (err) {
      setBanner({ kind: 'error', message: err instanceof Error ? err.message : 'خطا در ذخیره فرضیه' });
    }
  };

  const handleRunEventStudy = async (payload: {
    hypothesisId: string | null;
    familyId: ResearchEventFamilyId;
    splitSegment: 'discovery' | 'validation';
    includeSensitivity: boolean;
    feeBpsPerSide: number;
    slippageBpsPerSide: number;
    options?: ExecuteResearchRunRequest['options'];
  }) => {
    if (!activeDsId) return;
    setRunning(true);
    setBanner(null);
    try {
      const res = await executeResearchRunRemote({
        hypothesisId: payload.hypothesisId,
        familyId: payload.familyId,
        datasetId: activeDsId,
        timeframe,
        splitSegment: payload.splitSegment,
        includeSensitivity: payload.includeSensitivity,
        costAssumption: {
          feeBpsPerSide: payload.feeBpsPerSide,
          slippageBpsPerSide: payload.slippageBpsPerSide,
        },
        options: payload.options,
      });
      setLatestEventStudy(res.result);
      setSplit(res.split);
      await loadLedger();
      setBanner({
        kind: res.result.decision === 'BLOCKED' ? 'error' : 'info',
        message: `آزمایش ${payload.familyId} روی ${payload.splitSegment} با وضعیت ${res.result.decision} ثبت شد.`,
      });
    } catch (err) {
      setBanner({ kind: 'error', message: err instanceof Error ? err.message : 'خطا در اجرای آزمایش' });
    } finally {
      setRunning(false);
    }
  };

  const handleRunCrossDataset = async (payload: {
    familyId: ResearchEventFamilyId;
    datasetIds: string[];
    splitSegment: 'discovery' | 'validation';
    feeBpsPerSide: number;
    slippageBpsPerSide: number;
    options?: ExecuteResearchRunRequest['options'];
  }) => {
    setRunning(true);
    setBanner(null);
    try {
      const res = await runCrossDatasetValidationRemote({
        familyId: payload.familyId,
        datasetIds: payload.datasetIds,
        timeframe,
        splitSegment: payload.splitSegment,
        costAssumption: {
          feeBpsPerSide: payload.feeBpsPerSide,
          slippageBpsPerSide: payload.slippageBpsPerSide,
        },
        options: payload.options,
      });
      setLatestCrossDataset(res.result);
      await loadLedger();
      setBanner({
        kind: 'info',
        message: `راستی‌آزمایی میان‌نمادی روی ${payload.datasetIds.length} مجموعه داده ثبت شد (${res.result.decision}).`,
      });
    } catch (err) {
      setBanner({ kind: 'error', message: err instanceof Error ? err.message : 'خطا در راستی‌آزمایی میان‌نمادی' });
    } finally {
      setRunning(false);
    }
  };

  const handleRunInteraction = async (payload: {
    featureA: InteractionFeatureId;
    featureB: InteractionFeatureId;
    horizonBars: number;
    directionMode: 'signed_long' | 'magnitude';
  }) => {
    if (!activeDsId) return;
    setRunning(true);
    setBanner(null);
    try {
      const res = await runInteractionDiscoveryRemote({
        datasetId: activeDsId,
        timeframe,
        ...payload,
      });
      setLatestInteraction(res.result);
      setSplit(res.split);
      await loadLedger();
      setBanner({
        kind: res.result.decision === 'BLOCKED' ? 'error' : 'info',
        message: `کاوش تعامل ${payload.featureA} × ${payload.featureB} کامل شد (${res.result.candidatesCount} کاندید).`,
      });
    } catch (err) {
      setBanner({ kind: 'error', message: err instanceof Error ? err.message : 'خطا در کاوش تعامل ویژگی‌ها' });
    } finally {
      setRunning(false);
    }
  };

  const handleRunNullMarket = async (barsPerSeed: number) => {
    setRunning(true);
    setBanner(null);
    try {
      const res = await runNullMarketRemote({ timeframe, barsPerSeed });
      setLatestNullMarket(res.report);
      await loadLedger();
      setBanner({ kind: 'info', message: 'کالیبراسیون بازار پوچ (Null-Market) تکمیل و در دفتر ثبت شد.' });
    } catch (err) {
      setBanner({ kind: 'error', message: err instanceof Error ? err.message : 'خطا در اجرای بازار پوچ' });
    } finally {
      setRunning(false);
    }
  };

  const handleRunR7A = async (payload: {
    strategyId: 'trend_staged_v1' | 'fake_breakout_v1';
    splitSegment: 'discovery' | 'validation';
    feature: R7AFilterFeature;
    operator: 'lte' | 'gte';
    threshold: number;
    compareValidation: boolean;
  }) => {
    if (!activeDsId) return;
    setRunning(true);
    setBanner(null);
    try {
      const res = await runR7DiagnosticRemote({
        mode: 'R7A',
        datasetId: activeDsId,
        timeframe,
        ...payload,
      });
      setLatestR7A(res.result as R7AResult);
      setSplit(res.split);
      await loadLedger();
      setBanner({
        kind: res.result.decision === 'BLOCKED' ? 'error' : 'info',
        message: `تحلیل R7-A با وضعیت ${res.result.decision} اجرا و ثبت شد.`,
      });
    } catch (err) {
      setBanner({ kind: 'error', message: err instanceof Error ? err.message : 'خطا در اجرای R7-A' });
    } finally {
      setRunning(false);
    }
  };

  const handleRunR7B = async (payload: {
    strategyId: 'trend_staged_v1' | 'fake_breakout_v1';
    splitSegment: 'discovery' | 'validation';
    customExits: R7BCustomExitSpec[];
  }) => {
    if (!activeDsId) return;
    setRunning(true);
    setBanner(null);
    try {
      const res = await runR7DiagnosticRemote({
        mode: 'R7B',
        datasetId: activeDsId,
        timeframe,
        ...payload,
      });
      setLatestR7B(res.result as R7BResult);
      setSplit(res.split);
      await loadLedger();
      setBanner({ kind: 'info', message: 'ارزیابی تشخیصی R7-B با موفقیت ثبت شد.' });
    } catch (err) {
      setBanner({ kind: 'error', message: err instanceof Error ? err.message : 'خطا در اجرای R7-B' });
    } finally {
      setRunning(false);
    }
  };

  const handleEvaluateFinalHoldout = async (sourceRunId: string, candidateSummary: string) => {
    setBanner(null);
    try {
      const res = await evaluateFinalHoldoutRemote({
        sourceRunId,
        confirmConsume: true,
        candidateSummary,
      });
      setSplit(res.split);
      setLatestEventStudy(res.result);
      await Promise.all([loadLedger(), loadDatasetContext()]);
      setBanner({
        kind: 'info',
        message: `Holdout نهایی با وضعیت ${res.result.decision} اجرا و برای همیشه consumed ثبت شد.`,
      });
    } catch (err) {
      setBanner({ kind: 'error', message: err instanceof Error ? err.message : 'خطا در ارزیابی Holdout' });
    }
  };

  const handleUpdateHypothesisStatus = async (id: string, status: HypothesisStatus) => {
    setBanner(null);
    try {
      await updateResearchHypothesisRemote(id, { status });
      await loadLedger();
    } catch (err) {
      setBanner({ kind: 'error', message: err instanceof Error ? err.message : 'خطا در تغییر وضعیت فرضیه' });
    }
  };

  const subTabs: Array<{ id: ResearchSubTab; label: string; icon: typeof Database }> = [
    { id: 'datasets', label: 'داده و تقسیم زمانی', icon: Database },
    { id: 'experiments', label: 'آزمایش‌ها و بازار پوچ', icon: FlaskConical },
    { id: 'discover', label: 'کشف روابط و تعامل‌ها', icon: Compass },
    { id: 'r7', label: 'تشخیص استراتژی‌ها (R7)', icon: SlidersHorizontal },
    { id: 'ledger', label: `دفتر ثبت و مقایسه (${runs.length})`, icon: BookOpen },
  ];

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-[#0b0f17]">
      {/* Compact Research Lab Sub-Navigation */}
      <div className="shrink-0 border-b border-slate-800 bg-[#0e1420]/70 px-4 sm:px-6 flex items-center justify-between gap-4 overflow-x-auto">
        <div className="flex items-center gap-1 sm:gap-2">
          {subTabs.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`relative flex items-center gap-1.5 px-3 py-3 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  active ? 'text-sky-400' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
                {active && <span className="absolute inset-x-0 bottom-0 h-0.5 bg-sky-400" />}
              </button>
            );
          })}
        </div>
        <span className="hidden md:inline text-[11px] text-slate-400 whitespace-nowrap">
          Research Lab v1.1 · BH-FDR &amp; Holdout Guard
        </span>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4">
        <div className="max-w-7xl mx-auto space-y-4">
          {banner && (
            <div
              role="status"
              className={`rounded-lg border px-3 py-2 text-xs flex items-center justify-between gap-2 ${
                banner.kind === 'error'
                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                  : 'border-sky-500/35 bg-sky-500/10 text-sky-200'
              }`}
            >
              <span>{banner.message}</span>
              <button
                type="button"
                onClick={() => setBanner(null)}
                className="p-0.5 opacity-75 hover:opacity-100 cursor-pointer"
                aria-label="بستن پیام"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {activeTab === 'datasets' && (
            <DatasetsSplitTab
              datasets={datasets}
              jobs={jobs}
              selectedDatasetId={activeDsId}
              timeframe={timeframe}
              provenance={provenance}
              split={split}
              holdoutLogs={holdoutLogs}
              loading={loading}
              onSelectDataset={onSelectDataset}
              onSelectTimeframe={setTimeframe}
              onCreateSplit={(force) => void handleCreateSplit(force)}
              onRefresh={() => void loadDatasetContext()}
              onRefreshDatasets={onRefreshDatasets}
            />
          )}

          {activeTab === 'experiments' && (
            <ExperimentsTab
              datasets={datasets}
              datasetId={activeDsId}
              timeframe={timeframe}
              provenance={provenance}
              hypotheses={hypotheses}
              latestEventStudy={latestEventStudy}
              latestCrossDataset={latestCrossDataset}
              latestNullMarket={latestNullMarket}
              exploratoryTrialsCount={ledgerStats?.exploratoryTrialsCount ?? 0}
              running={running}
              onCreateHypothesis={handleCreateHypothesis}
              onRunEventStudy={handleRunEventStudy}
              onRunCrossDataset={handleRunCrossDataset}
              onRunNullMarket={handleRunNullMarket}
            />
          )}

          {activeTab === 'discover' && (
            <DiscoverTab
              datasetId={activeDsId}
              timeframe={timeframe}
              provenance={provenance}
              latestInteraction={latestInteraction}
              running={running}
              onRunInteraction={handleRunInteraction}
              onPromoteCandidate={async (p) => {
                await handleCreateHypothesis({
                  ...p,
                  parentHypothesisId: null,
                  feeBpsPerSide: 4,
                  slippageBpsPerSide: 2,
                });
              }}
            />
          )}

          {activeTab === 'r7' && (
            <R7DiagnosticsTab
              datasetId={activeDsId}
              timeframe={timeframe}
              latestR7A={latestR7A}
              latestR7B={latestR7B}
              running={running}
              onRunR7A={handleRunR7A}
              onRunR7B={handleRunR7B}
            />
          )}

          {activeTab === 'ledger' && (
            <ResearchLedgerTab
              hypotheses={hypotheses}
              runs={runs}
              stats={ledgerStats}
              onUpdateHypothesisStatus={handleUpdateHypothesisStatus}
              onDeleteHypothesis={async (id) => {
                await deleteResearchHypothesisRemote(id);
                await loadLedger();
              }}
              onDeleteRun={async (id) => {
                await deleteResearchRunRemote(id);
                await loadLedger();
              }}
              onEvaluateFinalHoldout={handleEvaluateFinalHoldout}
            />
          )}
        </div>
      </div>
    </div>
  );
}
