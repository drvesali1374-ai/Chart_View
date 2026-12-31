import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CandlestickChart,
  ChevronDown,
  ChevronUp,
  Cpu,
  Eye,
  HeartPulse,
  Play,
  Sliders,
  Trash2,
} from 'lucide-react';
import type {
  AdaptiveOptimizationResult,
  AdaptiveOptimizerCandidate,
  AdaptiveRunResult,
  AdaptiveSystemConfig,
} from '../../types/adaptive';
import type { PromotedStrategy } from '../../types/discovery';
import type { AdaptiveChartOverlayData, TimeframeId } from '../../types/market';
import type { WorkspacePersistedState } from '../../types/strategy';
import {
  createDefaultAdaptiveConfig,
  REGIME_LABELS_FA,
  WARNING_LABELS_FA,
} from '../../core/adaptive/defaults';
import { buildAdaptiveChartOverlayData } from '../../core/adaptive/orchestrator';
import {
  deleteAdaptiveRunRemote,
  executeAdaptiveRunRemote,
  fetchAdaptiveOptimizationsRemote,
  fetchAdaptiveRunDetailRemote,
  fetchAdaptiveRunsRemote,
  type DatasetWithCompat,
} from '../../services/api';
import { AdaptiveOverviewTab } from './AdaptiveOverviewTab';
import { EarlyWarningTab } from './EarlyWarningTab';
import { RouterAllocationTab } from './RouterAllocationTab';
import { HealthMonitorTab } from './HealthMonitorTab';
import { DecisionReplayTab } from './DecisionReplayTab';
import { AdaptiveOptimizerTab } from './AdaptiveOptimizerTab';

type AdaptiveTabId = 'overview' | 'early_warning' | 'router' | 'health' | 'replay' | 'optimizer';

interface AdaptiveSystemViewProps {
  datasets: DatasetWithCompat[];
  selectedDatasetId: string | null;
  promotedStrategies: PromotedStrategy[];
  initialAdaptiveState?: WorkspacePersistedState['adaptiveWorkspace'];
  onSelectDataset: (datasetId: string) => void;
  onAdaptiveStateChange?: (patch: NonNullable<WorkspacePersistedState['adaptiveWorkspace']>) => void;
  onSendOverlayToChart: (payload: {
    datasetId: string;
    timeframe: TimeframeId;
    overlay: AdaptiveChartOverlayData;
  }) => void;
}

export function AdaptiveSystemView({
  datasets,
  selectedDatasetId,
  promotedStrategies,
  initialAdaptiveState,
  onSelectDataset,
  onAdaptiveStateChange,
  onSendOverlayToChart,
}: AdaptiveSystemViewProps) {
  const [activeTab, setActiveTab] = useState<AdaptiveTabId>(
    () => initialAdaptiveState?.activeTab ?? 'overview'
  );
  const [statusCollapsed, setStatusCollapsed] = useState<boolean>(
    () => initialAdaptiveState?.statusPanelCollapsed ?? true
  );

  const resolvedDatasetId = useMemo(() => {
    const preferred = initialAdaptiveState?.selectedDatasetId ?? selectedDatasetId;
    if (preferred && datasets.some((d) => d.id === preferred)) return preferred;
    return datasets[0]?.id ?? '';
  }, [initialAdaptiveState?.selectedDatasetId, selectedDatasetId, datasets]);

  const activeDataset = useMemo(
    () => datasets.find((d) => d.id === resolvedDatasetId) ?? null,
    [datasets, resolvedDatasetId]
  );

  const [config, setConfig] = useState<AdaptiveSystemConfig>(() => {
    const base = createDefaultAdaptiveConfig(resolvedDatasetId);
    if (
      initialAdaptiveState?.selectedTimeframe &&
      activeDataset?.compatibleTimeframes.includes(initialAdaptiveState.selectedTimeframe)
    ) {
      base.timeframe = initialAdaptiveState.selectedTimeframe;
    } else if (activeDataset) {
      base.timeframe = activeDataset.compatibleTimeframes.includes('15m')
        ? '15m'
        : activeDataset.baseTimeframe;
    }
    return base;
  });

  useEffect(() => {
    if (!resolvedDatasetId) return;
    setConfig((prev) => {
      if (prev.datasetId === resolvedDatasetId) return prev;
      const ds = datasets.find((d) => d.id === resolvedDatasetId);
      const tf =
        ds && ds.compatibleTimeframes.includes(prev.timeframe)
          ? prev.timeframe
          : ds?.compatibleTimeframes.includes('15m')
            ? '15m'
            : ds?.baseTimeframe ?? prev.timeframe;
      return {
        ...prev,
        datasetId: resolvedDatasetId,
        timeframe: tf,
        auxDatasetIds: prev.auxDatasetIds.filter((id) => id !== resolvedDatasetId),
      };
    });
  }, [resolvedDatasetId, datasets]);

  const [runs, setRuns] = useState<AdaptiveRunResult[]>([]);
  const [activeRun, setActiveRun] = useState<AdaptiveRunResult | null>(null);
  const [optimizations, setOptimizations] = useState<AdaptiveOptimizationResult[]>([]);
  const [holdoutConfirmed, setHoldoutConfirmed] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    try {
      const [runList, optList] = await Promise.all([
        fetchAdaptiveRunsRemote(),
        fetchAdaptiveOptimizationsRemote(),
      ]);
      setRuns(runList);
      setOptimizations(optList);
      const prefId = initialAdaptiveState?.selectedRunId;
      const target =
        (prefId && runList.find((r) => r.id === prefId)) || runList[0] || null;
      if (target) {
        const detail = await fetchAdaptiveRunDetailRemote(target.id).catch(() => null);
        setActiveRun(detail ? detail.run : target);
      }
    } catch {
      // Non-fatal initial load
    }
  }, [initialAdaptiveState?.selectedRunId]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const updateTab = (tab: AdaptiveTabId) => {
    setActiveTab(tab);
    onAdaptiveStateChange?.({ activeTab: tab });
  };

  const toggleStatusCollapsed = () => {
    const next = !statusCollapsed;
    setStatusCollapsed(next);
    onAdaptiveStateChange?.({ statusPanelCollapsed: next });
  };

  const handleSelectSavedRun = async (runId: string) => {
    if (!runId) return;
    try {
      const detail = await fetchAdaptiveRunDetailRemote(runId);
      setActiveRun(detail.run);
      onAdaptiveStateChange?.({ selectedRunId: runId });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بازیابی اجرای ذخیره‌شده');
    }
  };

  const handleDeleteActiveRun = async () => {
    if (!activeRun) return;
    try {
      await deleteAdaptiveRunRemote(activeRun.id);
      const nextList = runs.filter((r) => r.id !== activeRun.id);
      setRuns(nextList);
      setActiveRun(nextList[0] ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در حذف اجرا');
    }
  };

  const handleExecuteRun = async () => {
    if (!config.datasetId) return;
    if (config.splitSegment === 'holdout' && !holdoutConfirmed) {
      setError('برای اجرای یک‌باره روی بخش Frozen Holdout ابتدا تیک تأیید را فعال کنید.');
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const res = await executeAdaptiveRunRemote({
        config,
        confirmHoldoutEvaluation: config.splitSegment === 'holdout' ? holdoutConfirmed : false,
      });
      setActiveRun(res.run);
      setRuns((prev) => [res.run, ...prev.filter((r) => r.id !== res.run.id)]);
      onAdaptiveStateChange?.({
        selectedDatasetId: config.datasetId,
        selectedTimeframe: config.timeframe,
        selectedRunId: res.run.id,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در اجرای سیستم هوشمند تطبیقی');
    } finally {
      setRunning(false);
    }
  };

  const handleSendToChart = () => {
    if (!activeRun) return;
    const overlay = buildAdaptiveChartOverlayData(activeRun);
    onSendOverlayToChart({
      datasetId: activeRun.summary.datasetId,
      timeframe: activeRun.summary.timeframe,
      overlay,
    });
  };

  const handleApplyOptimizerCandidate = (cand: AdaptiveOptimizerCandidate) => {
    setConfig((prev) => ({
      ...prev,
      earlyWarning: { ...prev.earlyWarning, ...cand.earlyWarningParams },
      router: { ...prev.router, ...cand.routerParams },
      healthMonitor: { ...prev.healthMonitor, ...cand.healthParams },
    }));
  };

  const availableStrategies = useMemo(() => {
    const core = [
      { id: 'trend_staged_v1', name: 'Trend Staged v1' },
      { id: 'fake_breakout_v1', name: 'Fake Breakout v1' },
      { id: 'adaptive_donchian_v1', name: 'Donchian Breakout (Adaptive)' },
      { id: 'adaptive_mean_reversion_v1', name: 'Mean Reversion (Adaptive)' },
    ];
    const promoted = promotedStrategies.map((p) => ({
      id: `promoted:${p.id}`,
      name: `${p.name} (Promoted)`,
    }));
    return [...core, ...promoted];
  }, [promotedStrategies]);

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-[#0b0f17] text-slate-100">
      {/* Top Control Toolbar */}
      <div className="shrink-0 border-b border-slate-800 bg-[#0e1420] px-4 py-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="دیتاست اصلی سیستم تطبیقی"
              value={config.datasetId}
              onChange={(e) => {
                onSelectDataset(e.target.value);
                onAdaptiveStateChange?.({ selectedDatasetId: e.target.value });
              }}
              className="rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-xs text-slate-100"
            >
              {datasets.length === 0 && <option value="">دیتاستی موجود نیست</option>}
              {datasets.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.symbol} · {d.exchange} ({d.baseTimeframe}, {d.candleCount} کندل)
                </option>
              ))}
            </select>

            <select
              aria-label="تایم‌فریم تحلیل تطبیقی"
              value={config.timeframe}
              onChange={(e) => {
                const tf = e.target.value as TimeframeId;
                setConfig((p) => ({ ...p, timeframe: tf }));
                onAdaptiveStateChange?.({ selectedTimeframe: tf });
              }}
              className="rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
            >
              {(activeDataset?.compatibleTimeframes ?? ['5m', '15m', '1h', '4h']).map((tf) => (
                <option key={tf} value={tf}>
                  {tf}
                </option>
              ))}
            </select>

            <select
              aria-label="بخش داده (Split)"
              value={config.splitSegment}
              onChange={(e) => {
                setHoldoutConfirmed(false);
                setConfig((p) => ({
                  ...p,
                  splitSegment: e.target.value as AdaptiveSystemConfig['splitSegment'],
                }));
              }}
              className="rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-xs text-slate-100"
            >
              <option value="discovery_plus_validation">Discovery + Validation (۸۰٪)</option>
              <option value="discovery">Discovery فقط (۶۰٪)</option>
              <option value="validation">Validation فقط (۲۰٪)</option>
              <option value="holdout">Frozen Holdout (نهایی - نیازمند تأیید)</option>
            </select>

            {config.splitSegment === 'holdout' && (
              <label className="inline-flex items-center gap-1.5 text-[11px] text-amber-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={holdoutConfirmed}
                  onChange={(e) => setHoldoutConfirmed(e.target.checked)}
                />
                <span>تأیید دسترسی نهایی به Holdout</span>
              </label>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {runs.length > 0 && (
              <div className="flex items-center gap-1">
                <select
                  aria-label="انتخاب اجرای ذخیره‌شده"
                  value={activeRun?.id ?? ''}
                  onChange={(e) => void handleSelectSavedRun(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-[#0b0f17] px-2 py-1.5 text-xs text-slate-200 max-w-[200px]"
                >
                  {runs.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.summary.symbol} ({r.summary.timeframe}) · {r.summary.portfolioMetrics.netReturnPct}%
                    </option>
                  ))}
                </select>
                {activeRun && (
                  <button
                    type="button"
                    aria-label="حذف اجرای انتخاب‌شده"
                    onClick={() => void handleDeleteActiveRun()}
                    className="p-1.5 rounded-lg border border-slate-700 text-slate-400 hover:text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}

            {activeRun && (
              <button
                type="button"
                onClick={handleSendToChart}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 text-xs font-medium text-sky-300 whitespace-nowrap cursor-pointer"
              >
                <CandlestickChart className="w-3.5 h-3.5" />
                <span>ارسال به نمودار (T/R/H)</span>
              </button>
            )}

            <button
              type="button"
              disabled={running || !config.datasetId}
              onClick={() => void handleExecuteRun()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-xs font-semibold text-slate-950 whitespace-nowrap cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{running ? 'در حال اجرا...' : 'اجرای تحلیل تطبیقی'}</span>
            </button>

            <button
              type="button"
              onClick={toggleStatusCollapsed}
              aria-label="جزئیات کیفیت داده و استخر استراتژی"
              className="p-1.5 rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              {statusCollapsed ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Collapsible Strategy Pool, Multi-Asset Aux & Data Quality Strip */}
        {!statusCollapsed && (
          <div className="pt-2 border-t border-slate-800/80 grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs">
            <div className="space-y-1.5">
              <div className="text-slate-400">استخر استراتژی‌های فعال در روتر:</div>
              <div className="flex flex-wrap gap-1.5">
                {availableStrategies.map((s) => {
                  const active = config.enabledStrategyIds.includes(s.id);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() =>
                        setConfig((prev) => {
                          const exists = prev.enabledStrategyIds.includes(s.id);
                          const next = exists
                            ? prev.enabledStrategyIds.filter((x) => x !== s.id)
                            : [...prev.enabledStrategyIds, s.id];
                          return next.length > 0 ? { ...prev, enabledStrategyIds: next } : prev;
                        })
                      }
                      className={`px-2 py-1 rounded border text-[11px] whitespace-nowrap cursor-pointer ${
                        active
                          ? 'border-sky-500/50 bg-sky-500/15 text-sky-300'
                          : 'border-slate-800 bg-[#0b0f17] text-slate-400'
                      }`}
                    >
                      {s.name}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-slate-400">هم‌ترازی علّی چندنمادی (Aux Close ≤ Primary Close):</div>
              <div className="flex flex-wrap gap-1.5">
                {datasets
                  .filter((d) => d.id !== config.datasetId)
                  .slice(0, 4)
                  .map((d) => {
                    const active = config.auxDatasetIds.includes(d.id);
                    return (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() =>
                          setConfig((prev) => ({
                            ...prev,
                            auxDatasetIds: active
                              ? prev.auxDatasetIds.filter((x) => x !== d.id)
                              : [...prev.auxDatasetIds, d.id],
                          }))
                        }
                        className={`px-2 py-1 rounded border text-[11px] font-mono-tabular whitespace-nowrap cursor-pointer ${
                          active
                            ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                            : 'border-slate-800 bg-[#0b0f17] text-slate-400'
                        }`}
                      >
                        {d.symbol} ({d.baseTimeframe})
                      </button>
                    );
                  })}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <label className="space-y-1">
                <span className="block text-slate-400">کارمزد طرفی (bps)</span>
                <input
                  type="number"
                  step={1}
                  value={config.feeBpsPerSide}
                  onChange={(e) => setConfig((p) => ({ ...p, feeBpsPerSide: Number(e.target.value) }))}
                  className="w-full rounded border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-slate-400">اسلیپیج طرفی (bps)</span>
                <input
                  type="number"
                  step={1}
                  value={config.slippageBpsPerSide}
                  onChange={(e) => setConfig((p) => ({ ...p, slippageBpsPerSide: Number(e.target.value) }))}
                  className="w-full rounded border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-slate-400">فاصله Purge (کندل)</span>
                <input
                  type="number"
                  step={1}
                  value={config.purgeBars}
                  onChange={(e) => setConfig((p) => ({ ...p, purgeBars: Number(e.target.value) }))}
                  className="w-full rounded border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
                />
              </label>
            </div>
          </div>
        )}

        {/* Active Run Honest Provenance & Navigation Subtabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <nav className="flex items-center gap-1.5 overflow-x-auto" aria-label="زیربخش‌های سیستم تطبیقی">
            {(
              [
                { id: 'overview', label: 'نمای کلی و بنچمارک', icon: Cpu },
                { id: 'early_warning', label: 'هشدار زودهنگام', icon: AlertTriangle },
                { id: 'router', label: 'روتر و ریسک', icon: Activity },
                { id: 'health', label: 'سلامت استراتژی', icon: HeartPulse },
                { id: 'replay', label: 'بازپخش تصمیم', icon: Eye },
                { id: 'optimizer', label: 'بهینه‌ساز پارتو', icon: Sliders },
              ] as Array<{ id: AdaptiveTabId; label: string; icon: typeof Cpu }>
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => updateTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    active
                      ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/70'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>

          {activeRun && (
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
              <span>رژیم فعلی: <strong className="text-sky-300">{REGIME_LABELS_FA[activeRun.summary.finalRegime]}</strong></span>
              <span>هشدار: <strong className="text-amber-300">{WARNING_LABELS_FA[activeRun.summary.finalWarningLevel]}</strong></span>
              <span className="font-mono-tabular">
                {activeRun.dataQuality.orderflowAvailable ? 'Orderflow: Native Taker' : 'Orderflow: OHLCV Only'}
              </span>
              {activeRun.dataQuality.isSyntheticData && (
                <span className="text-amber-400 font-semibold">داده مصنوعی (Synthetic)</span>
              )}
            </div>
          )}
        </div>

        {error && (
          <div role="alert" className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-1.5">
            {error}
          </div>
        )}
      </div>

      {/* Main Scrollable Content Area */}
      <main className="flex-1 overflow-y-auto p-4 sm:p-5">
        {activeTab === 'overview' && (
          <AdaptiveOverviewTab run={activeRun} datasets={datasets} config={config} />
        )}
        {activeTab === 'early_warning' && (
          <EarlyWarningTab
            run={activeRun}
            earlyWarningConfig={config.earlyWarning}
            changeDefinition={config.changeDefinitionForEval}
            onChangeEarlyWarningConfig={(next) => setConfig((p) => ({ ...p, earlyWarning: next }))}
            onChangeDefinition={(def) => setConfig((p) => ({ ...p, changeDefinitionForEval: def }))}
          />
        )}
        {activeTab === 'router' && (
          <RouterAllocationTab
            run={activeRun}
            routerConfig={config.router}
            riskGovernor={config.riskGovernor}
            onChangeRouterConfig={(next) => setConfig((p) => ({ ...p, router: next }))}
            onChangeRiskGovernor={(next) => setConfig((p) => ({ ...p, riskGovernor: next }))}
          />
        )}
        {activeTab === 'health' && (
          <HealthMonitorTab
            run={activeRun}
            healthConfig={config.healthMonitor}
            onChangeHealthConfig={(next) => setConfig((p) => ({ ...p, healthMonitor: next }))}
          />
        )}
        {activeTab === 'replay' && <DecisionReplayTab run={activeRun} />}
        {activeTab === 'optimizer' && (
          <AdaptiveOptimizerTab
            config={config}
            optimizations={optimizations}
            onOptimizationCreated={(opt) => setOptimizations((prev) => [opt, ...prev])}
            onApplyCandidate={handleApplyOptimizerCandidate}
          />
        )}
      </main>
    </div>
  );
}
