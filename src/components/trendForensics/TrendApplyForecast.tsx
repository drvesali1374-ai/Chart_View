import { useMemo, useState } from 'react';
import { LineChart, RefreshCw, Send } from 'lucide-react';
import type { DatasetMetadata, TimeframeId } from '../../types/market';
import type {
  TrendCompatibilityReport,
  TrendForecastOverlayData,
  TrendModel,
  TrendModelMetrics,
  TrendPrediction,
  TrendPredictionOutcome,
  TrendTransferMode,
} from '../../types/trendForensics';
import {
  applyTrendModelRemote,
  resolveTrendPredictionsRemote,
} from '../../services/trendForensicsApi';
import { PredictionStatusBadge, formatFaTime } from './TrendForensicsHelpers';

interface TrendApplyForecastProps {
  datasets: DatasetMetadata[];
  models: TrendModel[];
  defaultDatasetId: string;
  defaultTimeframe: TimeframeId;
  defaultModelId?: string;
  predictions: TrendPrediction[];
  outcomesByPredictionId: Record<string, TrendPredictionOutcome>;
  onRefreshLedger: () => Promise<void>;
  onSendOverlayToChart: (payload: {
    datasetId: string;
    timeframe: TimeframeId;
    overlay: TrendForecastOverlayData;
  }) => void;
}

export function TrendApplyForecast({
  datasets,
  models,
  defaultDatasetId,
  defaultTimeframe,
  defaultModelId,
  predictions,
  outcomesByPredictionId,
  onRefreshLedger,
  onSendOverlayToChart,
}: TrendApplyForecastProps) {
  const [modelId, setModelId] = useState(defaultModelId || models[0]?.id || '');
  const [datasetId, setDatasetId] = useState(defaultDatasetId || datasets[0]?.id || '');
  const [timeframe, setTimeframe] = useState<TimeframeId>(defaultTimeframe);
  const [transferMode, setTransferMode] = useState<TrendTransferMode>('zero_shot');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastCompat, setLastCompat] = useState<TrendCompatibilityReport | null>(null);
  const [lastMetrics, setLastMetrics] = useState<TrendModelMetrics | null>(null);
  const [lastOverlay, setLastOverlay] = useState<TrendForecastOverlayData | null>(null);
  const [selectedPred, setSelectedPred] = useState<TrendPrediction | null>(null);

  const selectedModelId = modelId && models.some((m) => m.id === modelId) ? modelId : models[0]?.id ?? '';

  const filteredPreds = useMemo(() => {
    return predictions.filter((p) => {
      if (statusFilter === 'ALL') return true;
      const st = outcomesByPredictionId[p.id]?.resolvedStatus ?? p.status;
      return st === statusFilter;
    });
  }, [predictions, outcomesByPredictionId, statusFilter]);

  const handleApply = async () => {
    if (!selectedModelId || !datasetId) return;
    setBusy(true);
    setError(null);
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
      await onRefreshLedger();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در اعمال مدل روی نماد مقصد');
    } finally {
      setBusy(false);
    }
  };

  const handleResolveNow = async () => {
    setBusy(true);
    try {
      await resolveTrendPredictionsRemote(datasetId);
      await onRefreshLedger();
    } finally {
      setBusy(false);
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
              onChange={(e) => setDatasetId(e.target.value)}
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
              <option value="target_calibrated">کالیبره‌شده روی مقصد (Discovery)</option>
            </select>
          </label>
        </div>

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
            بررسی و حل‌وفصل نتایج PENDING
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

        {error && <div className="text-xs text-rose-300">{error}</div>}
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
            <div className="text-slate-400">هشدار کاذب / ۱۰۰۰ کندل</div>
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

      {/* Prediction Ledger (Honest: ALWAYS displays FAILED alongside SUCCESS & PENDING) */}
      <div className="rounded-xl border border-slate-800 bg-[#111827] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-medium text-slate-200">دفتر کل پیش‌بینی‌ها (Prediction Ledger — {filteredPreds.length})</span>
          <div className="flex flex-wrap items-center gap-1">
            {['ALL', 'PENDING', 'SUCCESS', 'FAILED', 'NEUTRAL'].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`rounded px-2 py-0.5 text-[11px] cursor-pointer ${statusFilter === st ? 'bg-sky-500/20 text-sky-300' : 'text-slate-400 hover:bg-slate-800'}`}
              >
                {st === 'ALL' ? 'همه' : st}
              </button>
            ))}
          </div>
        </div>

        {filteredPreds.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">
            پیش‌بینی ثبت‌شده‌ای وجود ندارد. یک مدل را روی نماد مقصد اجرا کنید.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-900/70 text-slate-400">
                <tr>
                  <th className="px-3 py-2 font-medium">وضعیت</th>
                  <th className="px-3 py-2 font-medium">مدل</th>
                  <th className="px-3 py-2 font-medium">نماد / جهت</th>
                  <th className="px-3 py-2 font-medium">زمان ثبت علّی</th>
                  <th className="px-3 py-2 font-medium">امتیاز خام / احتمال کالیبره</th>
                  <th className="px-3 py-2 font-medium">MFE / MAE (ATR)</th>
                  <th className="px-3 py-2 font-medium">Lead Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {filteredPreds.slice(0, 80).map((p) => {
                  const out = outcomesByPredictionId[p.id];
                  const st = out?.resolvedStatus ?? p.status;
                  return (
                    <tr
                      key={p.id}
                      onClick={() => setSelectedPred(p)}
                      className="hover:bg-slate-800/50 cursor-pointer"
                    >
                      <td className="px-3 py-2"><PredictionStatusBadge status={st} /></td>
                      <td className="px-3 py-2 text-slate-200">{p.modelName} v{p.modelVersion}</td>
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
                      <td className="px-3 py-2 tabular-nums text-slate-300">
                        {out?.leadTimeFromFirstKnownBars !== null && out?.leadTimeFromFirstKnownBars !== undefined
                          ? `${out.leadTimeFromFirstKnownBars} کندل`
                          : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Click-to-inspect TrendPredictionDetail Drawer */}
      {selectedPred && (
        <div className="rounded-xl border border-sky-500/40 bg-[#0e1420] p-4 space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <div className="font-semibold text-sky-300">
              جزئیات پیش‌بینی — {selectedPred.modelName} v{selectedPred.modelVersion} ({selectedPred.symbol})
            </div>
            <button type="button" onClick={() => setSelectedPred(null)} className="text-slate-400 hover:text-white cursor-pointer">
              بستن
            </button>
          </div>
          <div className="text-slate-300">{selectedPred.triggerReasonFa}</div>
          {outcomesByPredictionId[selectedPred.id] && (
            <div className="rounded-lg bg-slate-900/80 border border-slate-800 p-2.5 text-slate-300 space-y-1">
              <div>نتیجه حل‌وفصل: {outcomesByPredictionId[selectedPred.id].resolutionReasonFa}</div>
              <div className="text-slate-400 tabular-nums">
                Lead Time نسبت به شروع گذشته‌نگر: {outcomesByPredictionId[selectedPred.id].leadTimeFromRetroBars ?? '—'} کندل ·
                نسبت به کشف علّی: {outcomesByPredictionId[selectedPred.id].leadTimeFromFirstKnownBars ?? '—'} کندل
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
    </div>
  );
}
