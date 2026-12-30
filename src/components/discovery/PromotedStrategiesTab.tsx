import { useState } from 'react';
import { CandlestickChart, Sliders, Trash2, ShieldCheck } from 'lucide-react';
import type { StrategyOverlayDataset, TimeframeId } from '../../types/market';
import type { PromotedStrategy } from '../../types/discovery';
import type { DatasetWithCompat } from '../../services/api';
import { deletePromotedStrategyRemote, runPromotedStrategyRemote } from '../../services/api';
import { ARCHETYPE_LABELS_FA } from '../../core/discovery/generator';

interface Props {
  strategies: PromotedStrategy[];
  datasets: DatasetWithCompat[];
  onRefresh: () => void;
  onOpenInStrategyWorkspace?: (strategy: PromotedStrategy) => void;
  onOpenOverlayOnChart: (payload: {
    datasetId: string;
    timeframe: TimeframeId;
    overlay: StrategyOverlayDataset;
  }) => void;
}

export function PromotedStrategiesTab({
  strategies,
  datasets,
  onRefresh,
  onOpenInStrategyWorkspace,
  onOpenOverlayOnChart,
}: Props) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleRunOnChart = async (s: PromotedStrategy) => {
    setBusyId(s.id);
    setError(null);
    try {
      const targetDs = datasets.some((d) => d.id === s.sourceDatasetId)
        ? s.sourceDatasetId
        : datasets[0]?.id;
      if (!targetDs) throw new Error('مجموعه داده‌ای موجود نیست.');
      const res = await runPromotedStrategyRemote(s.id, targetDs, s.sourceTimeframe);
      onOpenOverlayOnChart({
        datasetId: targetDs,
        timeframe: s.sourceTimeframe,
        overlay: res.overlay,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در اجرای استراتژی');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await deletePromotedStrategyRemote(id);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در حذف استراتژی');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-violet-500/30 bg-violet-500/10 p-3 text-xs text-violet-200 flex items-center gap-2">
        <ShieldCheck className="w-4 h-4 shrink-0 text-violet-300" />
        <span>
          استراتژی‌های تأییدشده کاملاً مستقل ذخیره می‌شوند و در بخش <strong>«استراتژی و بک‌تست»</strong> با تمام امکانات (پریست، پین، نمودار و بهینه‌سازی چندمرحله‌ای) بدون تغییر در <strong>Trend Staged</strong> و <strong>Fake Breakout</strong> در دسترس هستند.
        </span>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {strategies.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-10 text-center text-sm text-slate-400">
          هنوز استراتژی‌ای توسط شما تأیید و افزوده نشده است. از تب «کاندیدها» یک گزینه را بازرسی و تأیید کنید.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {strategies.map((s) => (
            <div key={s.id} className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-100">{s.name}</h3>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {ARCHETYPE_LABELS_FA[s.archetype]} · <bdi dir="ltr">{s.sourceTimeframe}</bdi> · {s.sourceDataTier}
                  </div>
                </div>
                <span className="px-2 py-0.5 text-[10px] rounded bg-violet-500/20 text-violet-200 border border-violet-500/35 shrink-0">
                  مستقل
                </span>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">{s.description}</p>
              {s.validationSnapshot && (
                <div className="grid grid-cols-4 gap-2 text-center rounded-lg bg-slate-900/70 p-2 border border-slate-800/80 text-[11px] font-mono">
                  <div>
                    <div className="text-slate-500">Val Ret</div>
                    <div className={s.validationSnapshot.netReturnPct >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
                      <bdi dir="ltr">{s.validationSnapshot.netReturnPct}%</bdi>
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">PF</div>
                    <div className="text-slate-200">{s.validationSnapshot.profitFactor}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Exp(R)</div>
                    <div className="text-slate-200">{s.validationSnapshot.expectancyR}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">DD</div>
                    <div className="text-rose-300">-{s.validationSnapshot.maxDrawdownPct}%</div>
                  </div>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {onOpenInStrategyWorkspace && (
                  <button
                    type="button"
                    disabled={busyId === s.id}
                    onClick={() => onOpenInStrategyWorkspace(s)}
                    className="px-3 py-1.5 text-xs font-medium rounded-lg bg-violet-500 hover:bg-violet-400 text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Sliders className="w-3.5 h-3.5" />
                    باز کردن در Strategy & Backtest
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyId === s.id}
                  onClick={() => void handleRunOnChart(s)}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <CandlestickChart className="w-3.5 h-3.5" />
                  نمایش روی نمودار قیمت
                </button>
                <button
                  type="button"
                  disabled={busyId === s.id}
                  onClick={() => void handleDelete(s.id)}
                  className="mr-auto p-1.5 rounded-lg border border-slate-800 text-slate-400 hover:text-rose-300 hover:border-rose-500/40 cursor-pointer"
                  aria-label={`حذف ${s.name}`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
