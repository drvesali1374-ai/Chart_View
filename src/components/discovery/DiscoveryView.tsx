import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Cpu,
  Eye,
  GitBranch,
  Layers,
  Pause,
  Play,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import type { StrategyOverlayDataset, TimeframeId } from '../../types/market';
import type {
  CandidateStatus,
  DiscoveryAiStatus,
  DiscoveryEngineMode,
  DiscoveryEvent,
  DiscoverySession,
  PromotedStrategy,
  StrategyCandidate,
} from '../../types/discovery';
import {
  controlDiscoverySessionRemote,
  createDiscoverySessionRemote,
  deleteDiscoverySessionRemote,
  fetchDiscoveryAiStatus,
  fetchDiscoveryCandidates,
  fetchDiscoverySessionDetail,
  fetchDiscoverySessions,
  fetchPromotedStrategiesRemote,
  type DatasetWithCompat,
} from '../../services/api';
import { ARCHETYPE_LABELS_FA } from '../../core/discovery/generator';
import { CandidateDetailModal } from './CandidateDetailModal';
import { EvolutionTreeTab } from './EvolutionTreeTab';
import { PromotedStrategiesTab } from './PromotedStrategiesTab';

interface DiscoveryViewProps {
  datasets: DatasetWithCompat[];
  selectedDatasetId: string | null;
  onPromotedChanged?: () => Promise<void> | void;
  onOpenPromotedInStrategy?: (promoted: PromotedStrategy) => void;
  onOpenOverlayOnChart: (payload: {
    datasetId: string;
    timeframe: TimeframeId;
    overlay: StrategyOverlayDataset;
  }) => void;
}

type DiscoverySubTab = 'engine' | 'candidates' | 'tree' | 'promoted';

const STATUS_STYLE: Record<CandidateStatus, { label: string; cls: string }> = {
  draft: { label: 'پیشنویس', cls: 'bg-slate-700/60 text-slate-200 border-slate-600' },
  testing: { label: 'در حال آزمون', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/35' },
  validated: { label: 'اعتبارسنجی‌شده', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' },
  needs_more_testing: { label: 'نیازمند آزمایش', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/35' },
  rejected: { label: 'ردشده', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/35' },
  promoted: { label: 'تأییدشده', cls: 'bg-violet-500/20 text-violet-200 border-violet-500/40' },
};

const SESSION_BADGE: Record<DiscoverySession['status'], { label: string; cls: string }> = {
  idle: { label: 'آماده', cls: 'text-slate-300 bg-slate-800' },
  running: { label: 'در حال اجرا', cls: 'text-sky-300 bg-sky-500/15' },
  paused: { label: 'متوقف (قابل ادامه)', cls: 'text-amber-300 bg-amber-500/15' },
  completed: { label: 'تکمیل‌شده', cls: 'text-emerald-300 bg-emerald-500/15' },
  stopped: { label: 'توقف توسط کاربر', cls: 'text-rose-300 bg-rose-500/15' },
  failed: { label: 'خطا', cls: 'text-rose-300 bg-rose-500/20' },
};

export function DiscoveryView({
  datasets,
  selectedDatasetId,
  onPromotedChanged,
  onOpenPromotedInStrategy,
  onOpenOverlayOnChart,
}: DiscoveryViewProps) {
  const [subTab, setSubTab] = useState<DiscoverySubTab>('engine');
  const [aiStatus, setAiStatus] = useState<DiscoveryAiStatus | null>(null);
  const [sessions, setSessions] = useState<DiscoverySession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeEvents, setActiveEvents] = useState<DiscoveryEvent[]>([]);
  const [candidates, setCandidates] = useState<StrategyCandidate[]>([]);
  const [promoted, setPromoted] = useState<PromotedStrategy[]>([]);
  const [statusFilter, setStatusFilter] = useState<CandidateStatus | 'all'>('all');
  const [inspectCandidateId, setInspectCandidateId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Launcher form state
  const [sessionName, setSessionName] = useState('');
  const [datasetId, setDatasetId] = useState(selectedDatasetId ?? datasets[0]?.id ?? '');
  const [timeframe, setTimeframe] = useState<TimeframeId>('15m');
  const [crossDatasetIds, setCrossDatasetIds] = useState<string[]>([]);
  const [mode, setMode] = useState<DiscoveryEngineMode>('local_engine');
  const [maxGenerations, setMaxGenerations] = useState(3);
  const [initialPopulation, setInitialPopulation] = useState(6);
  const [mutationsPerGeneration, setMutationsPerGeneration] = useState(4);
  const [feeBps, setFeeBps] = useState(4);
  const [slippageBps, setSlippageBps] = useState(2);

  useEffect(() => {
    if (!datasetId && datasets.length > 0) {
      setDatasetId(selectedDatasetId ?? datasets[0].id);
    }
  }, [datasets, selectedDatasetId, datasetId]);

  const currentDs = datasets.find((d) => d.id === datasetId) ?? datasets[0];
  useEffect(() => {
    if (!currentDs) return;
    if (!currentDs.compatibleTimeframes.includes(timeframe)) {
      const prefer = currentDs.compatibleTimeframes.includes('15m')
        ? '15m'
        : currentDs.baseTimeframe;
      setTimeframe(prefer);
    }
  }, [currentDs, timeframe]);

  const loadAll = useCallback(async () => {
    const [ai, sess, cands, prom] = await Promise.all([
      fetchDiscoveryAiStatus().catch(() => null),
      fetchDiscoverySessions().catch(() => []),
      fetchDiscoveryCandidates({ limit: 300 }).catch(() => []),
      fetchPromotedStrategiesRemote().catch(() => []),
    ]);
    if (ai) setAiStatus(ai);
    setSessions(sess);
    setCandidates(cands);
    setPromoted(prom);
    setActiveSessionId((prev) => {
      if (prev && sess.some((s) => s.id === prev)) return prev;
      return sess[0]?.id ?? null;
    });
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const loadActiveDetail = useCallback(async (id: string) => {
    try {
      const detail = await fetchDiscoverySessionDetail(id);
      setSessions((prev) => prev.map((s) => (s.id === detail.session.id ? detail.session : s)));
      setActiveEvents(detail.events);
      setCandidates((prev) => {
        const others = prev.filter((c) => c.sessionId !== id);
        return [...detail.candidates, ...others].sort((a, b) => b.score - a.score);
      });
    } catch {
      // ignore transient poll errors
    }
  }, []);

  useEffect(() => {
    if (activeSessionId) void loadActiveDetail(activeSessionId);
  }, [activeSessionId, loadActiveDetail]);

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;
  const isRunning = sessions.some((s) => s.status === 'running');

  useEffect(() => {
    if (!isRunning) return;
    const timer = setInterval(() => {
      void loadAll();
      if (activeSessionId) void loadActiveDetail(activeSessionId);
    }, 1200);
    return () => clearInterval(timer);
  }, [isRunning, activeSessionId, loadAll, loadActiveDetail]);

  const handleStartNewSession = async () => {
    if (!datasetId) {
      setError('لطفاً ابتدا یک مجموعه داده انتخاب کنید.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await createDiscoverySessionRemote({
        name: sessionName.trim() || undefined,
        datasetId,
        crossDatasetIds,
        timeframe,
        mode,
        maxGenerations,
        initialPopulation,
        mutationsPerGeneration,
        feeBpsPerSide: feeBps,
        slippageBpsPerSide: slippageBps,
        allowOrderflowFeatures: true,
      });
      const started = await controlDiscoverySessionRemote(created.id, 'start');
      setSessions((prev) => [started, ...prev]);
      setActiveSessionId(started.id);
      setSessionName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در شروع جلسه کشف');
    } finally {
      setBusy(false);
    }
  };

  const handleControl = async (id: string, action: 'start' | 'pause' | 'resume' | 'stop') => {
    setError(null);
    try {
      const updated = await controlDiscoverySessionRemote(id, action);
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      if (action === 'resume' || action === 'start') setActiveSessionId(updated.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در کنترل جلسه');
    }
  };

  const handleDeleteSession = async (id: string) => {
    setError(null);
    try {
      await deleteDiscoverySessionRemote(id);
      setSessions((prev) => prev.filter((s) => s.id !== id));
      setCandidates((prev) => prev.filter((c) => c.sessionId !== id));
      if (activeSessionId === id) setActiveSessionId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در حذف جلسه');
    }
  };

  const filteredCandidates = candidates
    .filter((c) => (statusFilter === 'all' ? true : c.status === statusFilter))
    .sort((a, b) => b.score - a.score);

  const sessionCandidates = activeSessionId
    ? candidates.filter((c) => c.sessionId === activeSessionId)
    : candidates;

  const toggleCrossDs = (id: string) => {
    setCrossDatasetIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id].slice(0, 3)
    );
  };

  return (
    <main className="flex-1 overflow-y-auto bg-[#0b0f17] p-4 sm:p-6">
      <div className="max-w-7xl mx-auto space-y-5">
        {/* Header & Sub-tabs */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-slate-50 flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-violet-400" />
              موتور هوشمند کشف و تکامل استراتژی‌ها
            </h1>
            <p className="text-xs text-slate-400 mt-1">
              خلق معماری‌های معاملاتی مستقل، ارزیابی علّی روی Discovery و Validation (بدون لمس Frozen Holdout) و تکامل هدفمند در چند نسل.
            </p>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {(
              [
                { id: 'engine', label: 'موتور کشف و تکامل', icon: Cpu },
                { id: 'candidates', label: `کاندیدها (${candidates.length})`, icon: Layers },
                { id: 'tree', label: 'درخت تکامل', icon: GitBranch },
                { id: 'promoted', label: `تأییدشده (${promoted.length})`, icon: ShieldCheck },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border flex items-center gap-1.5 cursor-pointer transition-colors ${
                  subTab === t.id
                    ? 'border-violet-500/50 bg-violet-500/15 text-violet-200'
                    : 'border-slate-800 bg-slate-900/70 text-slate-400 hover:text-slate-100'
                }`}
              >
                <t.icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* TAB 1: Autonomous Engine Launcher & Live Feed */}
        {subTab === 'engine' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Launcher */}
            <section className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-100">تنظیم جلسه کشف خودمختار</h2>
                <span className="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                  Holdout قفل‌شده
                </span>
              </div>

              <div className="space-y-3 text-xs">
                <div>
                  <label className="block text-slate-400 mb-1">عنوان جلسه (اختیاری)</label>
                  <input
                    type="text"
                    value={sessionName}
                    onChange={(e) => setSessionName(e.target.value)}
                    placeholder="مثال: کشف BTC فیوچرز نسل ۱ تا ۳"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-slate-100 focus:outline-none focus:border-violet-500"
                  />
                </div>

                {/* Mode selector */}
                <div>
                  <label className="block text-slate-400 mb-1">حالت موتور ایده‌پردازی و تکامل</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setMode('local_engine')}
                      className={`p-2 rounded-lg border text-right cursor-pointer ${
                        mode === 'local_engine'
                          ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                          : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <div className="font-semibold">موتور محلی مستقل (اصلی)</div>
                      <div className="text-[10px] opacity-80 mt-0.5">UCB1 + HTF + روان‌شناسی + پارتو TP/SL (بدون نیاز به کلید)</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setMode('gemini_researcher')}
                      className={`p-2 rounded-lg border text-right cursor-pointer ${
                        mode === 'gemini_researcher'
                          ? 'border-violet-500/60 bg-violet-500/15 text-violet-200'
                          : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <div className="font-semibold">دستیار اختیاری Gemini</div>
                      <div className="text-[10px] opacity-80 mt-0.5">کمکی ابری (دارای کش SQLite و سقف سهمیه)</div>
                    </button>
                  </div>
                  {aiStatus && (
                    <div
                      className={`mt-2 rounded-lg border px-2.5 py-1.5 text-[11px] space-y-0.5 ${
                        mode === 'gemini_researcher' && !aiStatus.configured
                          ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                          : 'border-slate-800 bg-slate-950/70 text-slate-400'
                      }`}
                    >
                      <div>{aiStatus.message}</div>
                      {(aiStatus.cacheEntries !== undefined || aiStatus.callsRemainingSessionBudget !== undefined) && (
                        <div dir="ltr" className="text-[10px] font-mono text-slate-500">
                          Cache: {aiStatus.cacheEntries ?? 0} entries · Budget remaining: {aiStatus.callsRemainingSessionBudget ?? 0}/hr
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Primary dataset & timeframe */}
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label className="block text-slate-400 mb-1">مجموعه داده اصلی</label>
                    <select
                      value={datasetId}
                      onChange={(e) => {
                        setDatasetId(e.target.value);
                        setCrossDatasetIds((p) => p.filter((x) => x !== e.target.value));
                      }}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                    >
                      {datasets.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.symbol} ({d.exchange} {d.baseTimeframe})
                          {d.quality.dataTier ? ` · ${d.quality.dataTier}` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">تایم‌فریم</label>
                    <select
                      value={timeframe}
                      onChange={(e) => setTimeframe(e.target.value as TimeframeId)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100 font-mono"
                    >
                      {(currentDs?.compatibleTimeframes ?? ['15m']).map((tf) => (
                        <option key={tf} value={tf}>
                          {tf}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Cross dataset checkboxes */}
                {datasets.filter((d) => d.id !== datasetId).length > 0 && (
                  <div>
                    <label className="block text-slate-400 mb-1">اعتبارسنجی میان‌نمادی (اختیاری)</label>
                    <div className="flex flex-wrap gap-1.5">
                      {datasets
                        .filter((d) => d.id !== datasetId && d.exchange !== 'simulator')
                        .map((d) => {
                          const checked = crossDatasetIds.includes(d.id);
                          return (
                            <button
                              key={d.id}
                              type="button"
                              onClick={() => toggleCrossDs(d.id)}
                              className={`px-2 py-1 rounded border text-[11px] font-mono cursor-pointer ${
                                checked
                                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                                  : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {d.symbol} ({d.baseTimeframe})
                            </button>
                          );
                        })}
                    </div>
                  </div>
                )}

                {/* Budget sliders */}
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-slate-400 mb-1">تعداد نسل</label>
                    <input
                      type="number"
                      min={1}
                      max={8}
                      value={maxGenerations}
                      onChange={(e) => setMaxGenerations(Math.max(1, Math.min(8, Number(e.target.value) || 1)))}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">جمعیت اولیه</label>
                    <input
                      type="number"
                      min={2}
                      max={10}
                      value={initialPopulation}
                      onChange={(e) => setInitialPopulation(Math.max(2, Math.min(10, Number(e.target.value) || 2)))}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">جهش در نسل</label>
                    <input
                      type="number"
                      min={1}
                      max={6}
                      value={mutationsPerGeneration}
                      onChange={(e) => setMutationsPerGeneration(Math.max(1, Math.min(6, Number(e.target.value) || 1)))}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100 font-mono"
                    />
                  </div>
                </div>

                {/* Cost assumptions */}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-slate-400 mb-1">کارمزد هر طرف (bps)</label>
                    <input
                      type="number"
                      min={0}
                      max={50}
                      step={0.5}
                      value={feeBps}
                      onChange={(e) => setFeeBps(Math.max(0, Number(e.target.value) || 0))}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">اسلیپیج هر طرف (bps)</label>
                    <input
                      type="number"
                      min={0}
                      max={50}
                      step={0.5}
                      value={slippageBps}
                      onChange={(e) => setSlippageBps(Math.max(0, Number(e.target.value) || 0))}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100 font-mono"
                    />
                  </div>
                </div>

                <button
                  type="button"
                  disabled={busy || datasets.length === 0}
                  onClick={() => void handleStartNewSession()}
                  className="w-full py-2.5 rounded-lg bg-violet-500 hover:bg-violet-400 text-white font-semibold text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 transition-colors"
                >
                  <Play className="w-4 h-4" />
                  شروع حلقه کشف و تکامل خودمختار
                </button>
              </div>
            </section>

            {/* Sessions & Live Event Feed */}
            <section className="lg:col-span-7 space-y-4">
              {/* Session selector */}
              <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
                <h2 className="text-sm font-bold text-slate-100">جلسات کشف ذخیره‌شده ({sessions.length})</h2>
                {sessions.length === 0 ? (
                  <p className="text-xs text-slate-500 py-4 text-center">
                    هنوز جلسه‌ای اجرا نشده است. از فرم کناری اولین جلسه را راه‌اندازی کنید.
                  </p>
                ) : (
                  <div className="space-y-2 max-h-52 overflow-y-auto">
                    {sessions.map((s) => (
                      <div
                        key={s.id}
                        className={`rounded-lg border p-2.5 flex items-center justify-between gap-2 transition-colors ${
                          s.id === activeSessionId
                            ? 'border-violet-500/50 bg-violet-500/10'
                            : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setActiveSessionId(s.id)}
                          className="text-right min-w-0 flex-1 cursor-pointer"
                        >
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-semibold text-slate-100 truncate">{s.name}</span>
                            <span className={`px-1.5 py-0.5 text-[10px] rounded ${SESSION_BADGE[s.status].cls}`}>
                              {SESSION_BADGE[s.status].label}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                            نسل {s.progress.currentGeneration}/{s.progress.totalGenerations} · کاندید: {s.progress.candidatesCreated} ·
                            موفق: {s.progress.validatedCount} · ردشده: {s.progress.rejectedCount}
                          </div>
                        </button>
                        <div className="flex items-center gap-1 shrink-0">
                          {s.status === 'running' && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleControl(s.id, 'pause')}
                                aria-label="مکث جلسه"
                                className="p-1.5 rounded bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 cursor-pointer"
                              >
                                <Pause className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleControl(s.id, 'stop')}
                                aria-label="توقف جلسه"
                                className="p-1.5 rounded bg-rose-500/15 text-rose-300 hover:bg-rose-500/25 cursor-pointer"
                              >
                                <Square className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                          {s.status === 'paused' && (
                            <button
                              type="button"
                              onClick={() => void handleControl(s.id, 'resume')}
                              aria-label="ادامه جلسه"
                              className="p-1.5 rounded bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 cursor-pointer"
                            >
                              <Play className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleDeleteSession(s.id)}
                            aria-label={`حذف جلسه ${s.name}`}
                            className="p-1.5 rounded text-slate-500 hover:text-rose-300 hover:bg-slate-800 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Active Session KPI & Live Log */}
              {activeSession && (
                <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
                  <div className="grid grid-cols-4 gap-2 text-center">
                    <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-2">
                      <div className="text-[10px] text-slate-400">کاندیدها</div>
                      <div className="text-base font-bold font-mono text-slate-100">{activeSession.progress.candidatesCreated}</div>
                    </div>
                    <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/30 p-2">
                      <div className="text-[10px] text-emerald-300">اعتبارسنجی‌شده</div>
                      <div className="text-base font-bold font-mono text-emerald-300">{activeSession.progress.validatedCount}</div>
                    </div>
                    <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 p-2">
                      <div className="text-[10px] text-amber-300">نیازمند آزمایش</div>
                      <div className="text-base font-bold font-mono text-amber-300">{activeSession.progress.needsMoreTestingCount}</div>
                    </div>
                    <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 p-2">
                      <div className="text-[10px] text-rose-300">ردشده</div>
                      <div className="text-base font-bold font-mono text-rose-300">{activeSession.progress.rejectedCount}</div>
                    </div>
                  </div>

                  {activeSession.lastError && (
                    <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                      {activeSession.lastError}
                    </div>
                  )}

                  {/* UCB1 Island Lineage Stats */}
                  {activeSession.progress.lineageStats && activeSession.progress.lineageStats.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-xs font-semibold text-slate-300">عملکرد خانواده‌های تکاملی (UCB1 Islands)</div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px]">
                        {activeSession.progress.lineageStats.slice(0, 8).map((ln) => (
                          <div key={ln.lineageTag} className="rounded border border-slate-800 bg-slate-950/70 px-2 py-1.5">
                            <div dir="ltr" className="text-slate-200 font-medium font-mono truncate">
                              {ln.lineageTag}
                            </div>
                            <div dir="ltr" className="text-[10px] font-mono text-slate-400 mt-0.5">
                              N={ln.attempts} · Pass={ln.validatedCount} · Best={ln.bestScore} · UCB={ln.ucbScore}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 3 Pareto TP/SL Session Winners */}
                  {activeSession.progress.paretoWinners && activeSession.progress.paretoWinners.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-xs font-semibold text-emerald-300">۳ گزینه برتر پارتو TP/SL (خروجی Discovery + Validation)</div>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px]">
                        {activeSession.progress.paretoWinners.map((pw) => (
                          <button
                            key={pw.optionId}
                            type="button"
                            onClick={() => setInspectCandidateId(pw.candidateId)}
                            className="text-right rounded-lg border border-emerald-500/30 bg-emerald-500/5 hover:border-emerald-400/60 p-2.5 space-y-1 cursor-pointer transition-colors"
                          >
                            <div className="font-semibold text-emerald-200 truncate">{pw.labelFa}</div>
                            <div className="text-[10px] text-slate-400 truncate">
                              {pw.longExitSummary}
                            </div>
                            <div dir="ltr" className="font-mono text-slate-200">
                              Disc: {pw.discoveryReturnPct}% (WR {pw.discoveryWinRatePct}%, PF {pw.discoveryProfitFactor})
                            </div>
                            {pw.validationReturnPct !== null && (
                              <div dir="ltr" className="font-mono text-sky-300">
                                Val: {pw.validationReturnPct}% (WR {pw.validationWinRatePct ?? 0}%, PF {pw.validationProfitFactor ?? 0})
                              </div>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div>
                    <div className="text-xs font-semibold text-slate-300 mb-1.5">گزارش زنده اجرای چرخه</div>
                    <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-2.5 max-h-60 overflow-y-auto space-y-1.5 text-[11px]">
                      {activeEvents.length === 0 ? (
                        <div className="text-slate-500">در انتظار ثبت رویداد...</div>
                      ) : (
                        activeEvents.map((ev) => (
                          <div
                            key={ev.id}
                            className={`leading-relaxed border-b border-slate-900 pb-1 last:border-b-0 ${
                              ev.level === 'success'
                                ? 'text-emerald-300'
                                : ev.level === 'error'
                                  ? 'text-rose-300'
                                  : ev.level === 'warn'
                                    ? 'text-amber-300'
                                    : 'text-slate-300'
                            }`}
                          >
                            <span className="font-mono text-slate-500 ml-2" dir="ltr">[{ev.phase}]</span>
                            <span>{ev.message}</span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 2: Candidates & Comparison */}
        {subTab === 'candidates' && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 flex-wrap">
              {(
                [
                  { id: 'all', label: `همه (${candidates.length})` },
                  { id: 'validated', label: 'اعتبارسنجی‌شده' },
                  { id: 'needs_more_testing', label: 'نیازمند آزمایش' },
                  { id: 'rejected', label: 'ردشده' },
                  { id: 'promoted', label: 'تأییدشده' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setStatusFilter(f.id)}
                  className={`px-3 py-1 text-xs rounded-lg border cursor-pointer ${
                    statusFilter === f.id
                      ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
                      : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {filteredCandidates.length === 0 ? (
              <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-10 text-center text-sm text-slate-400">
                کاندیدی با این فیلتر یافت نشد.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-800 bg-[#0e1420]">
                <table className="w-full text-xs">
                  <thead className="text-slate-400 bg-slate-950/70 border-b border-slate-800">
                    <tr>
                      <th className="py-2.5 px-3 text-right">نام / معماری</th>
                      <th className="py-2.5 px-2 text-right">نسل</th>
                      <th className="py-2.5 px-2 text-right">وضعیت</th>
                      <th className="py-2.5 px-2 text-right">امتیاز</th>
                      <th className="py-2.5 px-2 text-right">Discovery</th>
                      <th className="py-2.5 px-2 text-right">Validation</th>
                      <th className="py-2.5 px-2 text-right">PF (Val)</th>
                      <th className="py-2.5 px-2 text-right">DD</th>
                      <th className="py-2.5 px-2 text-right">معاملات</th>
                      <th className="py-2.5 px-3 text-right">عملیات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCandidates.map((c) => (
                      <tr key={c.id} className="border-b border-slate-800/60 hover:bg-slate-900/50">
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-100">{c.name}</div>
                          <div className="text-[11px] text-slate-400">
                            {ARCHETYPE_LABELS_FA[c.rootArchetype]} · {c.timeframe}
                          </div>
                        </td>
                        <td className="py-2.5 px-2 font-mono">{c.generation}</td>
                        <td className="py-2.5 px-2">
                          <span className={`px-2 py-0.5 text-[10px] rounded border whitespace-nowrap ${STATUS_STYLE[c.status].cls}`}>
                            {STATUS_STYLE[c.status].label}
                          </span>
                        </td>
                        <td className="py-2.5 px-2 font-mono font-semibold text-slate-200">
                          <bdi dir="ltr">{c.score}</bdi>
                        </td>
                        <td className={`py-2.5 px-2 font-mono ${(c.discoveryMetrics?.netReturnPct ?? 0) >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                          <bdi dir="ltr">{c.discoveryMetrics ? `${c.discoveryMetrics.netReturnPct}%` : '—'}</bdi>
                        </td>
                        <td className={`py-2.5 px-2 font-mono ${(c.validationMetrics?.netReturnPct ?? 0) >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                          <bdi dir="ltr">{c.validationMetrics ? `${c.validationMetrics.netReturnPct}%` : '—'}</bdi>
                        </td>
                        <td className="py-2.5 px-2 font-mono">{c.validationMetrics?.profitFactor ?? '—'}</td>
                        <td className="py-2.5 px-2 font-mono text-rose-300">
                          <bdi dir="ltr">{c.discoveryMetrics ? `-${c.discoveryMetrics.maxDrawdownPct}%` : '—'}</bdi>
                        </td>
                        <td className="py-2.5 px-2 font-mono">
                          {c.discoveryMetrics?.tradeCount ?? 0}/{c.validationMetrics?.tradeCount ?? 0}
                        </td>
                        <td className="py-2.5 px-3">
                          <button
                            type="button"
                            onClick={() => setInspectCandidateId(c.id)}
                            className="px-2.5 py-1 rounded border border-slate-700 bg-slate-900 hover:border-violet-400 text-slate-200 flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            بازرسی
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: Evolution Tree */}
        {subTab === 'tree' && (
          <EvolutionTreeTab
            candidates={sessionCandidates}
            onInspect={(id) => setInspectCandidateId(id)}
          />
        )}

        {/* TAB 4: Promoted Independent Strategies */}
        {subTab === 'promoted' && (
          <PromotedStrategiesTab
            strategies={promoted}
            datasets={datasets}
            onRefresh={() => {
              void loadAll();
              void onPromotedChanged?.();
            }}
            onOpenInStrategyWorkspace={onOpenPromotedInStrategy}
            onOpenOverlayOnChart={onOpenOverlayOnChart}
          />
        )}
      </div>

      {inspectCandidateId && (
        <CandidateDetailModal
          candidateId={inspectCandidateId}
          onClose={() => setInspectCandidateId(null)}
          onUpdated={(updated) => {
            setCandidates((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
          }}
          onPromoted={() => {
            void loadAll();
            void onPromotedChanged?.();
          }}
          onOpenPromotedInStrategy={onOpenPromotedInStrategy}
          onOpenOverlayOnChart={onOpenOverlayOnChart}
        />
      )}
    </main>
  );
}
