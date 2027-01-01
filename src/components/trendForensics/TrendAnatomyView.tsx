import { useMemo, useState } from 'react';
import type { TrendDirection, TrendFeatureStat, TrendStageAnatomy, TrendStageId } from '../../types/trendForensics';
import { TREND_STAGE_LABELS_FA } from '../../core/trendForensics/defaults';
import { InfoTooltip } from './TrendForensicsHelpers';

const STAGES: TrendStageId[] = [
  'pre_trend',
  'early_trigger',
  'initial_impulse',
  'trend_development',
  'maturity_exhaustion',
  'termination_reversal',
];

export function TrendAnatomyView({
  anatomies,
  featureStats,
}: {
  anatomies: TrendStageAnatomy[];
  featureStats: TrendFeatureStat[];
}) {
  const [direction, setDirection] = useState<TrendDirection>('bullish');
  const [stage, setStage] = useState<TrendStageId>('pre_trend');
  const [onlySignificant, setOnlySignificant] = useState(false);

  const currentAnatomy = useMemo(
    () => anatomies.find((a) => a.direction === direction && a.stage === stage) ?? null,
    [anatomies, direction, stage]
  );

  const rows = useMemo(() => {
    const base = featureStats.filter((f) => f.direction === direction && f.stage === stage);
    const filtered = onlySignificant ? base.filter((f) => f.fdrSignificant) : base;
    return filtered.sort((a, b) => {
      if ((a.unavailableReason === null) !== (b.unavailableReason === null)) {
        return a.unavailableReason === null ? -1 : 1;
      }
      return Math.abs(b.cohensD ?? 0) - Math.abs(a.cohensD ?? 0);
    });
  }, [featureStats, direction, stage, onlySignificant]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#111827] p-3">
        <div className="flex items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => setDirection('bullish')}
            className={`rounded-md px-3 py-1.5 cursor-pointer ${direction === 'bullish' ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' : 'text-slate-400 hover:bg-slate-800'}`}
          >
            روندهای صعودی
          </button>
          <button
            type="button"
            onClick={() => setDirection('bearish')}
            className={`rounded-md px-3 py-1.5 cursor-pointer ${direction === 'bearish' ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40' : 'text-slate-400 hover:bg-slate-800'}`}
          >
            روندهای نزولی
          </button>
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={onlySignificant}
            onChange={(e) => setOnlySignificant(e.target.checked)}
            className="accent-sky-400"
          />
          فقط معنادار پس از BH-FDR
        </label>
      </div>

      {/* 6-Stage selector */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        {STAGES.map((st, idx) => (
          <button
            key={st}
            type="button"
            onClick={() => setStage(st)}
            className={`rounded-xl border p-2.5 text-right transition-colors cursor-pointer ${
              stage === st
                ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                : 'border-slate-800 bg-[#111827] text-slate-400 hover:text-slate-200 hover:border-slate-700'
            }`}
          >
            <div className="text-[10px] opacity-75">مرحله {idx + 1}</div>
            <div className="text-xs font-medium mt-0.5">{TREND_STAGE_LABELS_FA[st].label}</div>
          </button>
        ))}
      </div>

      {currentAnatomy && (
        <div className="rounded-xl border border-slate-800 bg-[#111827] px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="text-slate-300">{currentAnatomy.descriptionFa}</div>
          <div className="flex items-center gap-3 text-slate-400 tabular-nums">
            <span>نمونه خام: {currentAnatomy.sampleCount}</span>
            <span>N_eff: {currentAnatomy.effectiveSampleSize}</span>
            <span className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-amber-300">
              سطح استنباط: همبستگی (Association) — نه علیّت
            </span>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-slate-800 bg-[#111827] overflow-hidden">
        {rows.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">
            ویژگی قابل‌ارزیابی در این فیلتر وجود ندارد.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-900/70 text-slate-400">
                <tr>
                  <th className="px-3 py-2 font-medium">ویژگی</th>
                  <th className="px-3 py-2 font-medium">میانه روند</th>
                  <th className="px-3 py-2 font-medium">میانه کنترل</th>
                  <th className="px-3 py-2 font-medium">
                    <span className="inline-flex items-center gap-1">
                      Cohen’s d
                      <InfoTooltip text="اندازه اثر استانداردشده بین روند و کنترل هم‌تراز. بالای ۰.۵ قابل توجه است." />
                    </span>
                  </th>
                  <th className="px-3 py-2 font-medium">Cliff’s Δ</th>
                  <th className="px-3 py-2 font-medium">N_eff</th>
                  <th className="px-3 py-2 font-medium">FDR q-value</th>
                  <th className="px-3 py-2 font-medium">پایداری بلوکی</th>
                  <th className="px-3 py-2 font-medium">نبود داده</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {rows.slice(0, 35).map((r) => (
                  <tr key={`${r.featureId}_${r.direction}_${r.stage}`} className="hover:bg-slate-800/40">
                    <td className="px-3 py-2">
                      <div className="text-slate-200">{r.labelFa}</div>
                      {r.unavailableReason && (
                        <div className="text-[10px] text-amber-400/90 mt-0.5">{r.unavailableReason}</div>
                      )}
                    </td>
                    <td className="px-3 py-2 tabular-nums text-slate-300">{r.trendMedian ?? '—'}</td>
                    <td className="px-3 py-2 tabular-nums text-slate-400">{r.controlMedian ?? '—'}</td>
                    <td className={`px-3 py-2 tabular-nums font-medium ${(r.cohensD ?? 0) >= 0.3 ? 'text-emerald-400' : (r.cohensD ?? 0) <= -0.3 ? 'text-rose-400' : 'text-slate-300'}`}>
                      {r.cohensD ?? '—'}
                    </td>
                    <td className="px-3 py-2 tabular-nums text-slate-300">{r.cliffsDelta ?? '—'}</td>
                    <td className="px-3 py-2 tabular-nums text-slate-300">{r.effectiveN}</td>
                    <td className={`px-3 py-2 tabular-nums ${r.fdrSignificant ? 'text-sky-300 font-semibold' : 'text-slate-400'}`}>
                      {r.fdrQValue ?? '—'} {r.fdrSignificant ? '✓' : ''}
                    </td>
                    <td className="px-3 py-2 tabular-nums text-slate-300">{r.unavailableReason ? '—' : `${r.blockStabilityPct}%`}</td>
                    <td className="px-3 py-2 tabular-nums text-slate-400">{r.missingRatePct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
