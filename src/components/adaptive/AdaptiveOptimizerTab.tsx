import { useState } from 'react';
import { CheckCircle2, Play, ShieldAlert, Sliders } from 'lucide-react';
import type {
  AdaptiveOptimizationResult,
  AdaptiveOptimizerCandidate,
  AdaptiveOptimizerScope,
  AdaptiveSystemConfig,
} from '../../types/adaptive';
import { runAdaptiveOptimizerRemote } from '../../services/api';

interface AdaptiveOptimizerTabProps {
  config: AdaptiveSystemConfig;
  optimizations: AdaptiveOptimizationResult[];
  onOptimizationCreated: (opt: AdaptiveOptimizationResult) => void;
  onApplyCandidate: (candidate: AdaptiveOptimizerCandidate) => void;
}

const SCOPE_LABELS_FA: Record<AdaptiveOptimizerScope, string> = {
  early_warning: 'A: بهینه‌سازی موتور هشدار زودهنگام',
  router: 'B: بهینه‌سازی روتر و Risk Governor',
  health_monitor: 'C: بهینه‌سازی پایش سلامت (ضد توقف کاذب)',
  joint: 'D: بهینه‌سازی یکپارچه چندهدفه (Joint Pareto)',
};

export function AdaptiveOptimizerTab({
  config,
  optimizations,
  onOptimizationCreated,
  onApplyCandidate,
}: AdaptiveOptimizerTabProps) {
  const [scope, setScope] = useState<AdaptiveOptimizerScope>('joint');
  const [trialsCount, setTrialsCount] = useState<number>(20);
  const [seed, setSeed] = useState<number>(config.randomSeed);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedOptId, setSelectedOptId] = useState<string | null>(optimizations[0]?.id ?? null);
  const [appliedCandidateId, setAppliedCandidateId] = useState<string | null>(null);

  const activeOpt =
    optimizations.find((o) => o.id === selectedOptId) ?? optimizations[0] ?? null;

  const handleRunOptimizer = async () => {
    setRunning(true);
    setError(null);
    setAppliedCandidateId(null);
    try {
      const opt = await runAdaptiveOptimizerRemote({
        config,
        scope,
        trialsCount,
        seed,
      });
      onOptimizationCreated(opt);
      setSelectedOptId(opt.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در اجرای بهینه‌ساز تطبیقی');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Optimizer Controls + Frozen Holdout Guard Banner */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-1.5">
              <Sliders className="w-4 h-4 text-violet-400" />
              <span>بهینه‌ساز تطبیقی پارتو (Discovery + Walk-Forward + Validation با Purge & Embargo)</span>
            </h3>
            <p className="text-[11px] text-amber-300/90 mt-0.5 flex items-center gap-1">
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
              <span>بخش Frozen Holdout هرگز در بهینه‌سازی مصرف نمی‌شود و هیچ کاندیدایی به‌صورت خودکار روی سیستم اعمال نمی‌شود.</span>
            </p>
          </div>
          <button
            type="button"
            disabled={running || !config.datasetId}
            onClick={() => void handleRunOptimizer()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-violet-500 hover:bg-violet-400 disabled:opacity-40 text-xs font-semibold text-slate-950 whitespace-nowrap cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{running ? 'در حال جستجوی پارتو...' : 'اجرای بهینه‌ساز تطبیقی'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
          <label className="space-y-1 sm:col-span-2">
            <span className="block text-slate-400">حوزه بهینه‌سازی</span>
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as AdaptiveOptimizerScope)}
              className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-slate-100"
            >
              {(Object.keys(SCOPE_LABELS_FA) as AdaptiveOptimizerScope[]).map((s) => (
                <option key={s} value={s}>
                  {SCOPE_LABELS_FA[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="block text-slate-400">تعداد آزمایش (Trials)</span>
            <input
              type="number"
              min={8}
              max={64}
              value={trialsCount}
              onChange={(e) => setTrialsCount(Number(e.target.value))}
              className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 font-mono-tabular text-slate-100"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-slate-400">Seed تکرارپذیر</span>
            <input
              type="number"
              value={seed}
              onChange={(e) => setSeed(Number(e.target.value))}
              className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 font-mono-tabular text-slate-100"
            />
          </label>
        </div>

        {optimizations.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
            <span className="text-slate-400">تاریخچه بهینه‌سازی‌ها:</span>
            <select
              value={activeOpt?.id ?? ''}
              onChange={(e) => setSelectedOptId(e.target.value)}
              className="rounded-md border border-slate-700 bg-[#0b0f17] px-2.5 py-1 text-xs text-slate-200"
            >
              {optimizations.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.symbol} ({o.timeframe}) · {o.scope} · {o.trialsEvaluated} trials
                </option>
              ))}
            </select>
          </div>
        )}

        {error && <div className="text-xs text-rose-400">{error}</div>}
      </div>

      {/* Pareto Candidates Cards */}
      {activeOpt ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            {activeOpt.paretoCandidates.map((cand) => {
              const applied = appliedCandidateId === cand.trialId;
              return (
                <div
                  key={cand.trialId}
                  className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 flex flex-col justify-between gap-3"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-violet-300">{cand.paretoLabelFa}</span>
                      <span dir="ltr" className="font-mono-tabular text-[11px] text-slate-400">
                        Plateau {cand.plateauRobustnessPct}% · WF {cand.walkForwardConsistencyPct}%
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs font-mono-tabular">
                      <div className="rounded bg-[#0b0f17] p-2">
                        <span className="block text-[10px] text-slate-500">Discovery</span>
                        <span className={cand.discoveryStats.netReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                          {cand.discoveryStats.netReturnPct}% (DD -{cand.discoveryStats.maxDrawdownPct}%)
                        </span>
                        <span className="block text-[10px] text-slate-400">
                          EW F1 {cand.discoveryStats.ewF1} · Score {cand.discoveryScore}
                        </span>
                      </div>
                      <div className="rounded bg-[#0b0f17] p-2">
                        <span className="block text-[10px] text-slate-500">Validation (Unseen)</span>
                        <span
                          className={
                            (cand.validationStats?.netReturnPct ?? 0) >= 0 ? 'text-sky-300' : 'text-rose-400'
                          }
                        >
                          {cand.validationStats ? `${cand.validationStats.netReturnPct}% (DD -${cand.validationStats.maxDrawdownPct}%)` : '—'}
                        </span>
                        <span className="block text-[10px] text-slate-400">
                          EW F1 {cand.validationStats?.ewF1 ?? '—'} · Score {cand.validationScore ?? '—'}
                        </span>
                      </div>
                    </div>

                    <div className="text-[11px] text-emerald-300/90">{cand.strengthsFa}</div>
                    <div className="text-[11px] text-slate-400">{cand.tradeoffsFa}</div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      onApplyCandidate(cand);
                      setAppliedCandidateId(cand.trialId);
                    }}
                    className={`w-full inline-flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                      applied
                        ? 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-300'
                        : 'bg-slate-800 hover:bg-slate-700 text-slate-100'
                    }`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{applied ? 'به پیکربندی فعال منتقل شد' : 'اعمال دستی پارامترها به پیکربندی'}</span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-6 text-center text-xs text-slate-400">
          هنوز اجرای بهینه‌سازی ثبت نشده است. حوزه را انتخاب کرده و بهینه‌ساز را اجرا کنید.
        </div>
      )}
    </div>
  );
}
