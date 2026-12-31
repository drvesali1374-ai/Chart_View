import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Eye, ShieldCheck } from 'lucide-react';
import type { AdaptiveRunResult, DecisionReplaySnapshot } from '../../types/adaptive';
import {
  HEALTH_STATUS_LABELS_FA,
  REGIME_LABELS_FA,
  WARNING_LABELS_FA,
} from '../../core/adaptive/defaults';
import { fetchDecisionReplaySnapshotRemote } from '../../services/api';

interface DecisionReplayTabProps {
  run: AdaptiveRunResult | null;
}

export function DecisionReplayTab({ run }: DecisionReplayTabProps) {
  const maxIdx = run ? Math.max(0, run.earlyWarningSeries.length - 1) : 0;
  const [barIndex, setBarIndex] = useState<number>(maxIdx);
  const [snapshot, setSnapshot] = useState<DecisionReplaySnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setBarIndex(maxIdx);
  }, [run?.id, maxIdx]);

  useEffect(() => {
    if (!run) {
      setSnapshot(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setLoading(true);
      setError(null);
      void fetchDecisionReplaySnapshotRemote(run.id, barIndex)
        .then((snap) => {
          if (!cancelled) setSnapshot(snap);
        })
        .catch((err) => {
          if (!cancelled) {
            setError(err instanceof Error ? err.message : 'خطا در بازیابی برش لحظه‌ای');
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [run, barIndex]);

  const interestingBars = useMemo(() => {
    if (!run) return { warnings: [] as number[], shifts: [] as number[], health: [] as number[] };
    const warnings = Array.from(
      new Set(run.earlyWarningSeries.filter((p) => p.warningJustTriggered).map((p) => p.barIndex))
    ).slice(0, 8);
    const shiftSet = new Set<number>();
    for (let i = 1; i < run.earlyWarningSeries.length; i++) {
      if (run.earlyWarningSeries[i].regime !== run.earlyWarningSeries[i - 1].regime) {
        shiftSet.add(run.earlyWarningSeries[i].barIndex);
        if (shiftSet.size >= 8) break;
      }
    }
    const health = Array.from(new Set(run.healthEvents.map((e) => e.barIndex))).slice(0, 8);
    return { warnings, shifts: Array.from(shiftSet), health };
  }, [run]);

  if (!run) {
    return (
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-8 text-center text-xs text-slate-400">
        برای ممیزی لحظه‌ای (Point-in-Time Decision Replay) ابتدا یک تحلیل تطبیقی اجرا کنید.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Replay Scrubber & Event Jump Bar */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-1.5">
              <Eye className="w-4 h-4 text-sky-400" />
              <span>بازپخش نقطه‌به‌نقطه تصمیم‌گیری بدون نشت آینده (Decision Replay)</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              نمایش دقیق ورودی‌ها، احتمال‌های کالیبره‌شده، سلامت استراتژی‌ها و وزن روتر فقط بر اساس داده‌های بسته تا کندل t
            </p>
          </div>
          <div className="flex items-center gap-2 font-mono-tabular text-xs">
            <button
              type="button"
              onClick={() => setBarIndex((v) => Math.max(0, v - 1))}
              aria-label="کندل قبلی"
              className="p-1.5 rounded-md border border-slate-700 bg-[#0b0f17] text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <span dir="ltr" className="px-2.5 py-1 rounded-md bg-[#0b0f17] border border-slate-800 text-sky-300">
              Bar {barIndex} / {maxIdx}
            </span>
            <button
              type="button"
              onClick={() => setBarIndex((v) => Math.min(maxIdx, v + 1))}
              aria-label="کندل بعدی"
              className="p-1.5 rounded-md border border-slate-700 bg-[#0b0f17] text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
          </div>
        </div>

        <input
          type="range"
          min={0}
          max={maxIdx}
          value={barIndex}
          onChange={(e) => setBarIndex(Number(e.target.value))}
          aria-label="انتخاب شماره کندل برای بازپخش تصمیم"
          className="w-full accent-sky-400 cursor-pointer"
        />

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="text-slate-400">پرش سریع:</span>
          {interestingBars.warnings.map((b) => (
            <button
              key={`w_${b}`}
              type="button"
              onClick={() => setBarIndex(b)}
              className="px-2 py-0.5 rounded border border-amber-500/35 bg-amber-500/10 text-amber-300 font-mono-tabular cursor-pointer"
            >
              T#{b}
            </button>
          ))}
          {interestingBars.shifts.map((b) => (
            <button
              key={`r_${b}`}
              type="button"
              onClick={() => setBarIndex(b)}
              className="px-2 py-0.5 rounded border border-sky-500/35 bg-sky-500/10 text-sky-300 font-mono-tabular cursor-pointer"
            >
              R#{b}
            </button>
          ))}
          {interestingBars.health.map((b) => (
            <button
              key={`h_${b}`}
              type="button"
              onClick={() => setBarIndex(b)}
              className="px-2 py-0.5 rounded border border-rose-500/35 bg-rose-500/10 text-rose-300 font-mono-tabular cursor-pointer"
            >
              H#{b}
            </button>
          ))}
        </div>
      </div>

      {error && <div className="text-xs text-rose-400 px-1">{error}</div>}
      {loading && !snapshot && (
        <div className="text-xs text-slate-400 px-1">در حال بارگذاری وضعیت لحظه‌ای...</div>
      )}

      {snapshot && (
        <div className="space-y-4">
          {/* Causal Point-in-Time Box */}
          <div className="rounded-xl border border-emerald-500/30 bg-[#0e1420] p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                <ShieldCheck className="w-4 h-4" />
                <span>داده‌ها و تصمیمات علّی تا بسته شدن کندل #{snapshot.barIndex} (Zero Look-Ahead)</span>
              </div>
              <span dir="ltr" className="text-[11px] font-mono-tabular text-slate-400">
                Close {new Date(snapshot.closeTimeMs).toISOString().replace('T', ' ').slice(0, 16)} UTC
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3 space-y-1.5">
                <div className="text-slate-400 font-medium">کندل و وضعیت پورتفولیو</div>
                <div className="font-mono-tabular text-slate-200">
                  O:{snapshot.candle.open} H:{snapshot.candle.high} L:{snapshot.candle.low} C:{snapshot.candle.close}
                </div>
                <div className="font-mono-tabular text-sky-300">
                  سرمایه لحظه‌ای: ${snapshot.portfolioState.equity} · DD: -{snapshot.portfolioState.drawdownPct}%
                </div>
                <div className="font-mono-tabular text-slate-400">
                  مواجهه ناخالص: {snapshot.routerDecision.grossExposurePct}% · نقدینگی: {(snapshot.routerDecision.cashWeight * 100).toFixed(1)}%
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3 space-y-1.5">
                <div className="text-slate-400 font-medium">موتور هشدار زودهنگام در زمان t</div>
                <div className="flex items-center justify-between">
                  <span className="text-amber-300 font-semibold">
                    P(Change) = {(snapshot.earlyWarning.changeProbability * 100).toFixed(1)}%
                  </span>
                  <span className="text-slate-300">{WARNING_LABELS_FA[snapshot.earlyWarning.warningLevel]}</span>
                </div>
                <div className="text-sky-300">
                  رژیم: {REGIME_LABELS_FA[snapshot.earlyWarning.regime]} ({Math.round(snapshot.earlyWarning.regimeConfidence * 100)}%)
                </div>
                <div className="font-mono-tabular text-[11px] text-slate-400">
                  BOCPD: {(snapshot.earlyWarning.detectorContributions.bocpdChangeProb * 100).toFixed(0)}% · CUSUM: {(snapshot.earlyWarning.detectorContributions.cusumScore * 100).toFixed(0)}% · Entropy: {(snapshot.earlyWarning.detectorContributions.hmmTransitionEntropy * 100).toFixed(0)}%
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3 space-y-1.5">
                <div className="text-slate-400 font-medium">توضیح روتر و Risk Governor</div>
                <div className="text-slate-200">{snapshot.routerDecision.reasonForAllocationChangeFa}</div>
                {snapshot.routerDecision.governorClamped && snapshot.routerDecision.governorReasonFa && (
                  <div className="text-amber-300 text-[11px]">
                    مداخله Risk Governor: {snapshot.routerDecision.governorReasonFa}
                  </div>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              {snapshot.healthStates.map((hs) => (
                <div key={hs.strategyId} className="rounded-lg border border-slate-800 bg-[#0b0f17] p-2.5">
                  <div className="font-medium text-slate-200 truncate">{hs.strategyName}</div>
                  <div className="mt-1 flex items-center justify-between font-mono-tabular">
                    <span className="text-sky-300">
                      وزن {((snapshot.routerDecision.weights[hs.strategyId] ?? 0) * 100).toFixed(1)}%
                    </span>
                    <span className="text-slate-400">
                      {HEALTH_STATUS_LABELS_FA[hs.status]} ({hs.healthScore})
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Strictly Isolated Offline Future Audit Box */}
          <div className="rounded-xl border border-dashed border-slate-700 bg-[#0b0f17] p-3.5 text-xs">
            <div className="font-semibold text-slate-300 mb-1">
              ممیزی آفلاین تحقق آینده (Offline Future Audit — خارج از دید موتور در زمان t)
            </div>
            <div className="flex flex-wrap items-center gap-4 text-slate-400 font-mono-tabular">
              <span>
                بازده کندل بعدی (t+1):{' '}
                {snapshot.offlineFutureAuditOnly.nextBarReturnPct !== null
                  ? `${snapshot.offlineFutureAuditOnly.nextBarReturnPct}%`
                  : 'موجود نیست'}
              </span>
              <span>
                بازده تجمعی ۵ کندل آینده (t+1..t+5):{' '}
                {snapshot.offlineFutureAuditOnly.forward5BarReturnPct !== null
                  ? `${snapshot.offlineFutureAuditOnly.forward5BarReturnPct}%`
                  : 'موجود نیست'}
              </span>
            </div>
            <div className="mt-1 text-[11px] text-slate-500">{snapshot.offlineFutureAuditOnly.noteFa}</div>
          </div>
        </div>
      )}
    </div>
  );
}
