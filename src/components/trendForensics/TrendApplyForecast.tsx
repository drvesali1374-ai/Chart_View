import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, LineChart, Lock, RefreshCw, Send, ShieldCheck } from 'lucide-react';
import type { DatasetMetadata, TimeframeId } from '../../types/market';
import type {
  TrendCompatibilityReport,
  TrendFinalHoldoutEvaluation,
  TrendForecastOverlayData,
  TrendHoldoutAuditEntry,
  TrendModel,
  TrendModelMetrics,
  TrendPrediction,
  TrendPredictionOutcome,
  TrendTransferMode,
} from '../../types/trendForensics';
import {
  applyTrendModelRemote,
  evaluateFinalHoldoutRemote,
  fetchFinalHoldoutEvaluationsRemote,
  fetchHoldoutAuditLogsRemote,
  fetchTrendForecastOverlayRemote,
  fetchTrendPredictionsRemote,
  resolveTrendPredictionsRemote,
} from '../../services/trendForensicsApi';
import { PredictionStatusBadge, formatFaTime } from './TrendForensicsHelpers';

interface TrendApplyForecastProps {
  datasets: DatasetMetadata[];
  models: TrendModel[];
  defaultDatasetId: string;
  defaultTimeframe: TimeframeId;
  defaultModelId?: string;
  onRefreshLedger: () => Promise<void>;
  onSendOverlayToChart: (payload: {
    datasetId: string;
    timeframe: TimeframeId;
    overlay: TrendForecastOverlayData;
    focusStartMs?: number;
    focusEndMs?: number;
  }) => void;
}

export function TrendApplyForecast({
  datasets,
  models,
  defaultDatasetId,
  defaultTimeframe,
  defaultModelId,
  onRefreshLedger,
  onSendOverlayToChart,
}: TrendApplyForecastProps) {
  const [modelId, setModelId] = useState(defaultModelId || models[0]?.id || '');
  const [datasetId, setDatasetId] = useState(defaultDatasetId || datasets[0]?.id || '');
  const [timeframe, setTimeframe] = useState<TimeframeId>(defaultTimeframe);
  const [transferMode, setTransferMode] = useState<TrendTransferMode>('zero_shot');

  // Server-side pagination & filter state
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [directionFilter, setDirectionFilter] = useState<string>('ALL');
  const [scopeFilter, setScopeFilter] = useState<string>('ALL');
  const [page, setPage] = useState<number>(1);
  const [pageSize] = useState<number>(25);
  const [ledgerRows, setLedgerRows] = useState<TrendPrediction[]>([]);
  const [ledgerOutcomes, setLedgerOutcomes] = useState<Record<string, TrendPredictionOutcome>>({});
  const [ledgerTotal, setLedgerTotal] = useState<number>(0);
  const [ledgerTotalPages, setLedgerTotalPages] = useState<number>(1);
  const [loadingLedger, setLoadingLedger] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastCompat, setLastCompat] = useState<TrendCompatibilityReport | null>(null);
  const [lastMetrics, setLastMetrics] = useState<TrendModelMetrics | null>(null);
  const [lastOverlay, setLastOverlay] = useState<TrendForecastOverlayData | null>(null);
  const [selectedPred, setSelectedPred] = useState<TrendPrediction | null>(null);

  // Final Holdout Evaluation & Audit Logs
  const [confirmHoldoutOpen, setConfirmHoldoutOpen] = useState(false);
  const [confirmHoldoutChecked, setConfirmHoldoutChecked] = useState(false);
  const [finalEvals, setFinalEvals] = useState<TrendFinalHoldoutEvaluation[]>([]);
  const [auditLogs, setAuditLogs] = useState<TrendHoldoutAuditEntry[]>([]);
  const [showAuditLogs, setShowAuditLogs] = useState(false);

  const selectedModelId = modelId && models.some((m) => m.id === modelId) ? modelId : models[0]?.id ?? '';
  const selectedModel = models.find((m) => m.id === selectedModelId) ?? null;
  const selectedDataset = datasets.find((d) => d.id === datasetId) ?? null;
  const isSameSymbol = Boolean(
    selectedModel &&
      selectedDataset &&
      selectedModel.sourceSymbol === selectedDataset.symbol &&
      selectedModel.sourceTimeframe === timeframe
  );

  const loadLedgerPage = useCallback(async () => {
    setLoadingLedger(true);
    try {
      const res = await fetchTrendPredictionsRemote({
        datasetId: datasetId || undefined,
        status: statusFilter,
        direction: directionFilter,
        evaluationScope: scopeFilter,
        page,
        pageSize,
      });
      setLedgerRows(res.predictions);
      setLedgerOutcomes(res.outcomesByPredictionId);
      setLedgerTotal(res.total);
      setLedgerTotalPages(res.totalPages);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بارگذاری دفتر پیش‌بینی‌ها');
    } finally {
      setLoadingLedger(false);
    }
  }, [datasetId, statusFilter, directionFilter, scopeFilter, page, pageSize]);

  const loadHoldoutMeta = useCallback(async () => {
    try {
      const [evList, logs] = await Promise.all([
        fetchFinalHoldoutEvaluationsRemote({ datasetId: datasetId || undefined }),
        fetchHoldoutAuditLogsRemote(datasetId || undefined),
      ]);
      setFinalEvals(evList);
      setAuditLogs(logs);
    } catch {
      // Non-blocking secondary panel
    }
  }, [datasetId]);

  useEffect(() => {
    void loadLedgerPage();
  }, [loadLedgerPage]);

  useEffect(() => {
    void loadHoldoutMeta();
  }, [loadHoldoutMeta]);

  const handleApply = async () => {
    if (!selectedModelId || !datasetId) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await applyTrendModelRemote({
        modelId: selectedModelId,
        datasetId,
        timeframe,
        transferMode,
      });
      setLastCompat(res.compatibility);
      setLastMetrics(res.metrics);
      setLastOverlay(res.overlay);
      setNotice(
        `${res.insertedPredictions} پیش‌بینی جدید ثبت شد · ${res.resolvedCount} نتیجه حل‌وفصل شد${
          res.isSameSymbolReproduction ? ' (بازتولید روی همان نماد منبع، نه انتقال Cross-Symbol).' : ''
        }`
      );
      setPage(1);
      await Promise.all([loadLedgerPage(), loadHoldoutMeta(), onRefreshLedger()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در اعمال مدل روی نماد مقصد');
    } finally {
      setBusy(false);
    }
  };

  const handleResolveNow = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await resolveTrendPredictionsRemote(datasetId);
      setNotice(
        `${res.resolvedCount} پیش‌بینی حل‌وفصل شد${
          res.skippedByHoldoutCount ? ` (${res.skippedByHoldoutCount} مورد به‌علت قفل Frozen Holdout در انتظار ماند).` : ''
        }`
      );
      await Promise.all([loadLedgerPage(), onRefreshLedger()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در حل‌وفصل نتایج');
    } finally {
      setBusy(false);
    }
  };

  const handleFinalHoldoutEvaluate = async () => {
    if (!selectedModelId || !datasetId || !confirmHoldoutChecked) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await evaluateFinalHoldoutRemote({
        modelId: selectedModelId,
        datasetId,
        timeframe,
        confirmHoldoutGate: true,
      });
      setConfirmHoldoutOpen(false);
      setConfirmHoldoutChecked(false);
      setNotice(
        res.alreadyEvaluated
          ? res.messageFa ?? 'این نسخه مدل قبلاً ارزیابی شده و رکورد تغییرناپذیر قبلی بازگردانده شد.'
          : 'ارزیابی نهایی Frozen Holdout با موفقیت ثبت و قفل شد (تغییرناپذیر).'
      );
      await Promise.all([loadHoldoutMeta(), onRefreshLedger()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ارزیابی نهایی Holdout');
    } finally {
      setBusy(false);
    }
  };

  const handleFocusPredictionOnChart = async (p: TrendPrediction) => {
    try {
      const overlay = await fetchTrendForecastOverlayRemote({
        datasetId: p.datasetId,
        timeframe: p.timeframe,
        modelId: p.modelId,
        focusedMarkerId: `mk_pred_${p.id}`,
      });
      onSendOverlayToChart({
        datasetId: p.datasetId,
        timeframe: p.timeframe,
        overlay,
        focusStartMs: p.triggerTimeMs - 3600_000 * 4,
        focusEndMs: Math.max(p.expiresAtMs, p.triggerTimeMs + 3600_000 * 4),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در نمایش پیش‌بینی روی نمودار');
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-800 bg-[#111827] p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
          <label className="space-y-1">
            <span className="text-slate-400">مدل الگو</span>
            <select
              value={selectedModelId}
              onChange={(e) => setModelId(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
            >
              {models.length === 0 && <option value="">مدلی موجود نیست</option>}
              {models.map((m) => (
                <option key={m.id} value={m.id}>{m.name} (v{m.activeVersion})</option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-slate-400">نماد / دیتاست مقصد</span>
            <select
              value={datasetId}
              onChange={(e) => {
                setDatasetId(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
            >
              {datasets.map((d) => (
                <option key={d.id} value={d.id}>{d.symbol} ({d.exchange} · {d.baseTimeframe})</option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-slate-400">تایم‌فریم</span>
            <select
              value={timeframe}
              onChange={(e) => setTimeframe(e.target.value as TimeframeId)}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
            >
              <option value="5m">5m</option>
              <option value="15m">15m</option>
              <option value="1h">1h</option>
              <option value="4h">4h</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-slate-400">حالت انتقال</span>
            <select
              value={transferMode}
              onChange={(e) => setTransferMode(e.target.value as TrendTransferMode)}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
            >
              <option value="zero_shot">انتقال مستقیم (Zero-Shot)</option>
              <option value="target_threshold_adaptation">تنظیم آستانه روی Discovery مقصد</option>
            </select>
          </label>
        </div>

        {isSameSymbol && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
            توجه: نماد و تایم‌فریم مقصد با منبع مدل یکسان است؛ این اجرا به‌عنوان «بازتولید همان نماد» برچسب می‌خورد و نه آزمون انتقال Cross-Symbol.
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            disabled={busy || !selectedModelId}
            onClick={() => void handleApply()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 px-3.5 py-1.5 text-xs font-medium text-slate-950 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            {busy ? 'در حال اجرا...' : 'اجرای مدل و ثبت پیش‌بینی'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleResolveNow()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-3 py-1.5 text-xs text-slate-200 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            حل‌وفصل PENDING (بدون Holdout)
          </button>
          <button
            type="button"
            disabled={busy || !selectedModelId}
            onClick={() => setConfirmHoldoutOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/45 bg-violet-500/15 hover:bg-violet-500/25 disabled:opacity-45 px-3 py-1.5 text-xs text-violet-200 cursor-pointer"
          >
            <Lock className="w-3.5 h-3.5" />
            ارزیابی نهایی Holdout
          </button>
          {lastOverlay && (
            <button
              type="button"
              onClick={() => onSendOverlayToChart({ datasetId, timeframe, overlay: lastOverlay })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 px-3 py-1.5 text-xs text-emerald-300 cursor-pointer"
            >
              <LineChart className="w-3.5 h-3.5" />
              ارسال لایه پیش‌بینی به نمودار
            </button>
          )}
        </div>

        {/* Explicit Final Holdout Confirmation Gate */}
        {confirmHoldoutOpen && (
          <div className="rounded-xl border border-violet-500/40 bg-violet-950/30 p-3.5 space-y-2.5 text-xs">
            <div className="font-semibold text-violet-200">
              درگاه Final Frozen Holdout Evaluation (یک‌بار و تغییرناپذیر)
            </div>
            <p className="text-slate-300 leading-5">
              این عمل نسخه منجمد مدل انتخاب‌شده را روی بازه قفل‌شده Holdout ارزیابی کرده و نتیجه را به‌صورت دائمی و غیرقابل‌بازنویسی در پایگاه داده و دفتر ممیزی (Audit Log) ثبت می‌کند.
            </p>
            <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmHoldoutChecked}
                onChange={(e) => setConfirmHoldoutChecked(e.target.checked)}
                className="accent-violet-400"
              />
              می‌پذیرم که ارزیابی نهایی فقط برای نسخه منجمد فعلی ثبت و غیرقابل‌ویرایش باشد.
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!confirmHoldoutChecked || busy}
                onClick={() => void handleFinalHoldoutEvaluate()}
                className="rounded-lg bg-violet-500 hover:bg-violet-400 disabled:opacity-40 px-3 py-1.5 text-xs font-medium text-slate-950 cursor-pointer"
              >
                تأیید و اجرای نهایی
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmHoldoutOpen(false);
                  setConfirmHoldoutChecked(false);
                }}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 cursor-pointer"
              >
                انصراف
              </button>
            </div>
          </div>
        )}

        {error && <div className="text-xs text-rose-300">{error}</div>}
        {notice && <div className="text-xs text-emerald-300">{notice}</div>}
        {lastCompat && lastCompat.warnings.length > 0 && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-200 space-y-1">
            {lastCompat.warnings.map((w, i) => (
              <div key={i}>• {w}</div>
            ))}
          </div>
        )}
      </div>

      {/* Separated Prediction Quality Metrics */}
      {lastMetrics && (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 text-xs">
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-3">
            <div className="text-slate-400">Precision</div>
            <div className="text-lg font-bold text-slate-100 tabular-nums mt-0.5">
              {lastMetrics.predictionMetrics.precision !== null ? `${(lastMetrics.predictionMetrics.precision * 100).toFixed(1)}%` : '—'}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-3">
            <div className="text-slate-400">Recall روند واقعی</div>
            <div className="text-lg font-bold text-sky-400 tabular-nums mt-0.5">
              {lastMetrics.predictionMetrics.trueTrendRecall !== null ? `${(lastMetrics.predictionMetrics.trueTrendRecall * 100).toFixed(1)}%` : '—'}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-3">
            <div className="text-slate-400">F1</div>
            <div className="text-lg font-bold text-slate-100 tabular-nums mt-0.5">
              {lastMetrics.predictionMetrics.f1 ?? '—'}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-3">
            <div className="text-slate-400">هشدار کاذب / ۱۰۰۰</div>
            <div className="text-lg font-bold text-rose-400 tabular-nums mt-0.5">
              {lastMetrics.predictionMetrics.falseAlarmsPer1000Bars ?? '—'}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-3">
            <div className="text-slate-400">Lead Time (علّی)</div>
            <div className="text-lg font-bold text-emerald-400 tabular-nums mt-0.5">
              {lastMetrics.predictionMetrics.meanLeadTimeBars !== null ? `${lastMetrics.predictionMetrics.meanLeadTimeBars} کندل` : '—'}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#111827] p-3">
            <div className="text-slate-400">موفق / ناموفق / انتظار</div>
            <div className="text-sm font-semibold tabular-nums mt-1">
              <span className="text-emerald-400">{lastMetrics.statusBreakdown.SUCCESS}</span> /{' '}
              <span className="text-rose-400">{lastMetrics.statusBreakdown.FAILED}</span> /{' '}
              <span className="text-amber-400">{lastMetrics.statusBreakdown.PENDING}</span>
            </div>
          </div>
        </div>
      )}

      {/* Server-side Paginated Prediction Ledger */}
      <div className="rounded-xl border border-slate-800 bg-[#111827] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-medium text-slate-200 tabular-nums">
            دفتر کل پیش‌بینی‌ها (Prediction Ledger — {ledgerTotal} رکورد)
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {['ALL', 'PENDING', 'SUCCESS', 'FAILED', 'AMBIGUOUS', 'NEUTRAL'].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => {
                  setStatusFilter(st);
                  setPage(1);
                }}
                className={`rounded px-2 py-0.5 text-[11px] cursor-pointer ${statusFilter === st ? 'bg-sky-500/20 text-sky-300' : 'text-slate-400 hover:bg-slate-800'}`}
              >
                {st === 'ALL' ? 'همه' : st}
              </button>
            ))}
            <select
              value={directionFilter}
              onChange={(e) => {
                setDirectionFilter(e.target.value);
                setPage(1);
              }}
              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-200"
            >
              <option value="ALL">همه جهات</option>
              <option value="bullish">صعودی</option>
              <option value="bearish">نزولی</option>
            </select>
            <select
              value={scopeFilter}
              onChange={(e) => {
                setScopeFilter(e.target.value);
                setPage(1);
              }}
              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-200"
            >
              <option value="ALL">همه اسکوپ‌ها</option>
              <option value="validation">Validation</option>
              <option value="target_validation">Target Val</option>
              <option value="cross_symbol">Cross-Symbol</option>
              <option value="final_holdout">Final Holdout</option>
              <option value="live_forward">Live Forward</option>
            </select>
          </div>
        </div>

        {loadingLedger ? (
          <div className="p-8 text-center text-xs text-slate-400">در حال بارگذاری صفحه...</div>
        ) : ledgerRows.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">
            پیش‌بینی ثبت‌شده‌ای با این فیلتر وجود ندارد.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-900/70 text-slate-400">
                <tr>
                  <th className="px-3 py-2 font-medium">وضعیت</th>
                  <th className="px-3 py-2 font-medium">مدل / اسکوپ</th>
                  <th className="px-3 py-2 font-medium">نماد / جهت</th>
                  <th className="px-3 py-2 font-medium">زمان ثبت علّی</th>
                  <th className="px-3 py-2 font-medium">Raw / کالیبره</th>
                  <th className="px-3 py-2 font-medium">MFE / MAE</th>
                  <th className="px-3 py-2 font-medium">نمودار</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {ledgerRows.map((p) => {
                  const out = ledgerOutcomes[p.id];
                  const st = out?.resolvedStatus ?? p.status;
                  return (
                    <tr
                      key={p.id}
                      onClick={() => setSelectedPred(p)}
                      className={`hover:bg-slate-800/50 cursor-pointer ${selectedPred?.id === p.id ? 'bg-cyan-500/10' : ''}`}
                    >
                      <td className="px-3 py-2"><PredictionStatusBadge status={st} /></td>
                      <td className="px-3 py-2">
                        <div className="text-slate-200">{p.modelName} v{p.modelVersion}</div>
                        <div className="text-[10px] text-slate-500">{p.evaluationScope ?? p.transferMode}</div>
                      </td>
                      <td className="px-3 py-2">
                        <span className="text-slate-300">{p.symbol}</span>{' '}
                        <span className={p.direction === 'bullish' ? 'text-emerald-400' : 'text-rose-400'}>
                          ({p.direction === 'bullish' ? 'صعودی' : 'نزولی'})
                        </span>
                      </td>
                      <td className="px-3 py-2 text-slate-300 tabular-nums">{formatFaTime(p.triggerTimeMs)}</td>
                      <td className="px-3 py-2 tabular-nums text-slate-300">
                        {p.rawScore.toFixed(2)} /{' '}
                        <span className={p.calibratedProbability !== null ? 'text-sky-300' : 'text-slate-500'}>
                          {p.calibratedProbability !== null ? `${(p.calibratedProbability * 100).toFixed(0)}%` : 'کالیبره‌نشده'}
                        </span>
                      </td>
                      <td className="px-3 py-2 tabular-nums text-slate-300">
                        {out ? `${out.mfeAtr.toFixed(1)} / ${out.maeAtr.toFixed(1)}` : '—'}
                      </td>
                      <td className="px-3 py-2">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleFocusPredictionOnChart(p);
                          }}
                          className="rounded border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 px-2 py-0.5 text-[10px] text-cyan-200 cursor-pointer whitespace-nowrap"
                        >
                          فوکوس
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Server-side Pagination Bar */}
        {ledgerTotalPages > 1 && (
          <div className="px-4 py-2 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
            <span className="tabular-nums">صفحه {page} از {ledgerTotalPages}</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 disabled:opacity-40 px-2 py-1 text-[11px] cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" /> قبلی
              </button>
              <button
                type="button"
                disabled={page >= ledgerTotalPages}
                onClick={() => setPage((p) => Math.min(ledgerTotalPages, p + 1))}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 disabled:opacity-40 px-2 py-1 text-[11px] cursor-pointer"
              >
                بعدی <ChevronLeft className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Click-to-inspect Detail Drawer */}
      {selectedPred && (
        <div className="rounded-xl border border-cyan-500/40 bg-[#0e1420] p-4 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-cyan-300">
              جزئیات پیش‌بینی — {selectedPred.modelName} v{selectedPred.modelVersion} ({selectedPred.symbol})
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleFocusPredictionOnChart(selectedPred)}
                className="rounded border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] text-cyan-200 cursor-pointer"
              >
                نمایش روی نمودار
              </button>
              <button type="button" onClick={() => setSelectedPred(null)} className="text-slate-400 hover:text-white cursor-pointer">
                بستن
              </button>
            </div>
          </div>
          <div className="text-slate-300">{selectedPred.triggerReasonFa}</div>
          {ledgerOutcomes[selectedPred.id] && (
            <div className="rounded-lg bg-slate-900/80 border border-slate-800 p-2.5 text-slate-300 space-y-1">
              <div>نتیجه حل‌وفصل: {ledgerOutcomes[selectedPred.id].resolutionReasonFa}</div>
              <div className="text-slate-400 tabular-nums">
                Lead Time از شروع گذشته‌نگر: {ledgerOutcomes[selectedPred.id].leadTimeFromRetroBars ?? '—'} ·
                از کشف علّی: {ledgerOutcomes[selectedPred.id].leadTimeFromFirstKnownBars ?? '—'} کندل
              </div>
            </div>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
            {Object.entries(selectedPred.featureSnapshot).slice(0, 8).map(([k, v]) => (
              <div key={k} className="rounded bg-slate-900/70 px-2 py-1">
                <div className="text-[10px] text-slate-500 truncate">{k}</div>
                <div className="tabular-nums text-slate-200">{v !== null ? v.toFixed(3) : 'null'}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Immutable Final Holdout Evaluations & Audit Logs */}
      {(finalEvals.length > 0 || auditLogs.length > 0) && (
        <div className="rounded-xl border border-slate-800 bg-[#111827] overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-violet-200">
              <ShieldCheck className="w-3.5 h-3.5" />
              ارزیابی‌های نهایی تغییرناپذیر Holdout ({finalEvals.length}) · لاگ ممیزی ({auditLogs.length})
            </span>
            <button
              type="button"
              onClick={() => setShowAuditLogs((v) => !v)}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300 cursor-pointer"
            >
              {showAuditLogs ? 'پنهان کردن Audit Log' : 'نمایش Audit Log'}
            </button>
          </div>
          {finalEvals.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right">
                <thead className="bg-slate-900/70 text-slate-400">
                  <tr>
                    <th className="px-3 py-2 font-medium">مدل</th>
                    <th className="px-3 py-2 font-medium">نماد / TF</th>
                    <th className="px-3 py-2 font-medium">پیش‌بینی / حل‌شده</th>
                    <th className="px-3 py-2 font-medium">Precision</th>
                    <th className="px-3 py-2 font-medium">اثرانگشت</th>
                    <th className="px-3 py-2 font-medium">زمان ثبت</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {finalEvals.map((ev) => (
                    <tr key={ev.id}>
                      <td className="px-3 py-2 text-slate-200">{ev.modelId} v{ev.modelVersion}</td>
                      <td className="px-3 py-2 text-slate-300">{ev.symbol} · {ev.timeframe}</td>
                      <td className="px-3 py-2 tabular-nums text-slate-300">{ev.predictionsCount} / {ev.resolvedCount}</td>
                      <td className="px-3 py-2 tabular-nums text-slate-200">
                        {ev.metrics.predictionMetrics.precision !== null
                          ? `${(ev.metrics.predictionMetrics.precision * 100).toFixed(1)}%`
                          : '—'}
                      </td>
                      <td className="px-3 py-2 font-mono text-[10px] text-slate-400">{ev.modelFingerprint.slice(0, 10)}</td>
                      <td className="px-3 py-2 text-slate-400">{formatFaTime(ev.evaluatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {showAuditLogs && auditLogs.length > 0 && (
            <div className="border-t border-slate-800 overflow-x-auto max-h-60 overflow-y-auto">
              <table className="w-full text-[11px] text-right">
                <thead className="bg-slate-950 text-slate-400">
                  <tr>
                    <th className="px-3 py-1.5 font-medium">نتیجه</th>
                    <th className="px-3 py-1.5 font-medium">عملیات / Scope</th>
                    <th className="px-3 py-1.5 font-medium">دلیل</th>
                    <th className="px-3 py-1.5 font-medium">زمان</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {auditLogs.map((l) => (
                    <tr key={l.id}>
                      <td className="px-3 py-1.5">
                        <span className={l.allowed ? 'text-emerald-300' : 'text-rose-300'}>
                          {l.allowed ? 'مجاز' : 'مسدود'}
                        </span>
                      </td>
                      <td className="px-3 py-1.5 text-slate-300">{l.action} ({l.scope})</td>
                      <td className="px-3 py-1.5 text-slate-400">{l.reasonFa}</td>
                      <td className="px-3 py-1.5 text-slate-500">{formatFaTime(l.accessedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
