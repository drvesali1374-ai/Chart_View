import { SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import type { TimeframeId } from '../../types/market';
import type { TrendForensicsConfig, TrendForensicsOptimizerResult } from '../../types/trendForensics';
import { runTrendForensicsOptimizerRemote } from '../../services/trendForensicsApi';

interface TrendForensicsOptimizerProps {
  datasetId: string;
  timeframe: TimeframeId;
  baseConfig: TrendForensicsConfig;
  onApplyCandidatePatch: (patch: Partial<TrendForensicsConfig>) => void;
}

export function TrendForensicsOptimizer({
  datasetId,
  timeframe,
  baseConfig,
  onApplyCandidatePatch,
}: TrendForensicsOptimizerProps) {
  const [budget, setBudget] = useState(8);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TrendForensicsOptimizerResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleRun = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await runTrendForensicsOptimizerRemote({
        datasetId,
        timeframe,
        config: baseConfig,
        budget,
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بهینه‌سازی');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-800 bg-[#111827] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="text-sm font-medium text-slate-100">بهینه‌ساز چندهدفه Pareto (مخصوص تحلیل روند)</div>
          <p className="text-xs text-slate-400">
            کاملاً مستقل از بهینه‌ساز استراتژی‌ها و Adaptive. هرگز به بخش Holdout قفل‌شده دسترسی ندارد.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <label className="flex items-center gap-1.5 text-slate-300">
            تعداد ارزیابی:
            <input
              type="number"
              min={6}
              max={16}
              value={budget}
              onChange={(e) => setBudget(Number(e.target.value))}
              className="w-16 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100 tabular-nums"
            />
          </label>
          <button
            type="button"
            disabled={busy || !datasetId}
            onClick={() => void handleRun()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 px-3.5 py-1.5 font-medium text-slate-950 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            {busy ? 'در حال جستجو...' : 'اجرای بهینه‌سازی'}
          </button>
        </div>
      </div>

      {error && <div className="text-xs text-rose-300">{error}</div>}

      {result && (
        <div className="space-y-3">
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-200">
            {result.evaluationsCount} ترکیب پارامتر بررسی شد · Holdout کاملاً قفل ماند (holdoutTouched = false).
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {result.candidates.map((c) => (
              <div key={c.profile} className="rounded-xl border border-slate-800 bg-[#111827] p-4 space-y-2.5">
                <div className="text-sm font-semibold text-sky-300">{c.labelFa}</div>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded bg-slate-900/70 p-2">
                    <div className="text-slate-500">F1 / Recall</div>
                    <div className="text-slate-200 tabular-nums">{c.f1Score.toFixed(2)} / {c.recallScore.toFixed(2)}</div>
                  </div>
                  <div className="rounded bg-slate-900/70 p-2">
                    <div className="text-slate-500">هشدار کاذب/۱k</div>
                    <div className="text-slate-200 tabular-nums">{c.falseAlarmsPer1000Bars}</div>
                  </div>
                  <div className="rounded bg-slate-900/70 p-2">
                    <div className="text-slate-500">پایداری بلوکی</div>
                    <div className="text-slate-200 tabular-nums">{c.blockStabilityPct}%</div>
                  </div>
                  <div className="rounded bg-slate-900/70 p-2">
                    <div className="text-slate-500">شکاف Overfit</div>
                    <div className="text-slate-200 tabular-nums">{c.overfitGap}</div>
                  </div>
                </div>
                <div className="text-[11px] text-slate-400">
                  DC ATR: {c.configPatch.directionalChangeAtrMult} · توافق: {c.configPatch.consensusMinAgreement} · آستانه: {c.configPatch.matchingThreshold} · افق: {c.configPatch.forecastHorizonBars}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onApplyCandidatePatch({
                      matchingThreshold: c.configPatch.matchingThreshold,
                      forecastHorizonBars: c.configPatch.forecastHorizonBars,
                      clusterCount: c.configPatch.clusterCount,
                      segmentation: {
                        ...baseConfig.segmentation,
                        directionalChangeAtrMult: c.configPatch.directionalChangeAtrMult,
                        consensusMinAgreement: c.configPatch.consensusMinAgreement,
                      },
                    })
                  }
                  className="w-full rounded-lg border border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 py-1.5 text-xs text-sky-300 cursor-pointer"
                >
                  اعمال دستی به تنظیمات
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
