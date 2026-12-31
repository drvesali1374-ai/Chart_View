import { useState } from 'react';
import { FlaskConical, ShieldAlert } from 'lucide-react';
import type { AdaptiveRunResult, HealthMonitorConfig } from '../../types/adaptive';
import { HEALTH_STATUS_LABELS_FA } from '../../core/adaptive/defaults';
import {
  runSyntheticControlledHealthTestRemote,
  type SyntheticHealthTestReport,
} from '../../services/api';

interface HealthMonitorTabProps {
  run: AdaptiveRunResult | null;
  healthConfig: HealthMonitorConfig;
  onChangeHealthConfig: (next: HealthMonitorConfig) => void;
}

const STATUS_COLORS: Record<string, string> = {
  healthy: 'text-emerald-400 border-emerald-500/30 bg-emerald-500/10',
  watch: 'text-sky-300 border-sky-500/30 bg-sky-500/10',
  degraded: 'text-amber-300 border-amber-500/30 bg-amber-500/10',
  paused: 'text-rose-400 border-rose-500/30 bg-rose-500/10',
  recovery: 'text-violet-300 border-violet-500/30 bg-violet-500/10',
};

export function HealthMonitorTab({
  run,
  healthConfig,
  onChangeHealthConfig,
}: HealthMonitorTabProps) {
  const [syntheticReport, setSyntheticReport] = useState<SyntheticHealthTestReport | null>(null);
  const [syntheticLoading, setSyntheticLoading] = useState(false);
  const [syntheticError, setSyntheticError] = useState<string | null>(null);

  const handleRunSyntheticLab = async () => {
    setSyntheticLoading(true);
    setSyntheticError(null);
    try {
      const report = await runSyntheticControlledHealthTestRemote(healthConfig);
      setSyntheticReport(report);
    } catch (err) {
      setSyntheticError(err instanceof Error ? err.message : 'خطا در اجرای آزمایش کنترل‌شده سلامت');
    } finally {
      setSyntheticLoading(false);
    }
  };

  const latestSnapshots = run
    ? run.strategyPool
        .map((m) => {
          const list = run.healthTimeline[m.strategyId] ?? [];
          return list[list.length - 1] ?? null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
    : [];

  return (
    <div className="space-y-4">
      {/* Per-Strategy Health Diagnostic Cards */}
      {run && latestSnapshots.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {latestSnapshots.map((snap) => (
            <div key={snap.strategyId} className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-slate-100">{snap.strategyName}</div>
                  <div className="text-[11px] text-slate-400 font-mono-tabular">
                    معاملات بسته سایه: {snap.closedTradesTotal} · اطمینان آماری: {Math.round(snap.statisticalConfidence * 100)}%
                  </div>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-md border text-[11px] font-medium whitespace-nowrap ${
                    STATUS_COLORS[snap.status] ?? 'text-slate-300 border-slate-700'
                  }`}
                >
                  {HEALTH_STATUS_LABELS_FA[snap.status]} ({snap.healthScore}/100)
                </span>
              </div>

              <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden" dir="ltr">
                <div
                  className={`h-full ${
                    snap.healthScore >= 60
                      ? 'bg-emerald-500'
                      : snap.healthScore >= 40
                        ? 'bg-amber-400'
                        : 'bg-rose-500'
                  }`}
                  style={{ width: `${Math.max(4, Math.min(100, snap.healthScore))}%` }}
                />
              </div>

              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-[11px] font-mono-tabular">
                <div className="rounded bg-[#0b0f17] px-2 py-1">
                  <span className="block text-slate-500">ضریب وزن</span>
                  <span className="text-slate-100">{Math.round(snap.weightMultiplier * 100)}%</span>
                </div>
                <div className="rounded bg-[#0b0f17] px-2 py-1">
                  <span className="block text-slate-500">امیدریاضی R</span>
                  <span className={snap.rollingExpectancyR >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                    {snap.rollingExpectancyR}
                  </span>
                </div>
                <div className="rounded bg-[#0b0f17] px-2 py-1">
                  <span className="block text-slate-500">Rolling PF</span>
                  <span className="text-slate-100">{snap.rollingProfitFactor}</span>
                </div>
                <div className="rounded bg-[#0b0f17] px-2 py-1">
                  <span className="block text-slate-500">Win Rate</span>
                  <span className="text-slate-100">{snap.rollingWinRatePct}%</span>
                </div>
                <div className="rounded bg-[#0b0f17] px-2 py-1">
                  <span className="block text-slate-500">DD فعلی</span>
                  <span className="text-amber-300">-{snap.currentDrawdownPct}%</span>
                </div>
                <div className="rounded bg-[#0b0f17] px-2 py-1">
                  <span className="block text-slate-500">CUSUM/ADWIN</span>
                  <span className="text-slate-200">{snap.cusumLossAlarm}/{snap.adwinShiftZ}</span>
                </div>
              </div>

              <div className="text-xs text-slate-300 bg-[#0b0f17] rounded-md px-2.5 py-1.5 border border-slate-800/70">
                {snap.reasonFa}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-6 text-center text-xs text-slate-400">
          پس از اجرای تحلیل تطبیقی، وضعیت سلامت هر استراتژی و زنجیره آلارم‌های آماری در این بخش نمایش داده می‌شود.
        </div>
      )}

      {/* Health Ablation + Chronological Health Events */}
      {run && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
            <h3 className="text-sm font-semibold text-slate-100">
              مقایسه ابلیشن: روتر با Health Monitor در برابر بدون Health Monitor
            </h3>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-lg border border-sky-500/30 bg-sky-500/5 p-3 space-y-1.5">
                <div className="font-semibold text-sky-300">با پایش سلامت (فعال)</div>
                <div className="font-mono-tabular text-slate-200">
                  بازده: {run.summary.portfolioMetrics.netReturnPct}%
                </div>
                <div className="font-mono-tabular text-amber-300">
                  Max DD: -{run.summary.portfolioMetrics.maxDrawdownPct}%
                </div>
                <div className="font-mono-tabular text-slate-400">
                  Sharpe: {run.summary.portfolioMetrics.sharpeRatio} · Return/DD: {run.summary.portfolioMetrics.returnOverMaxDd}
                </div>
              </div>
              <div className="rounded-lg border border-slate-700 bg-[#0b0f17] p-3 space-y-1.5">
                <div className="font-semibold text-slate-300">بدون پایش سلامت (Ablation)</div>
                <div className="font-mono-tabular text-slate-200">
                  بازده: {run.summary.withoutHealthMetrics.netReturnPct}%
                </div>
                <div className="font-mono-tabular text-amber-300">
                  Max DD: -{run.summary.withoutHealthMetrics.maxDrawdownPct}%
                </div>
                <div className="font-mono-tabular text-slate-400">
                  Sharpe: {run.summary.withoutHealthMetrics.sharpeRatio} · Return/DD: {run.summary.withoutHealthMetrics.returnOverMaxDd}
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-2.5">
            <h3 className="text-sm font-semibold text-slate-100">
              رخدادهای تغییر وضعیت سلامت ({run.healthEvents.length})
            </h3>
            {run.healthEvents.length === 0 ? (
              <div className="text-xs text-slate-500">
                در این بازه هیچ تغییر وضعیتی (Degraded / Paused / Recovery) رخ نداده است (عدم توقف کاذب).
              </div>
            ) : (
              <div className="max-h-48 overflow-y-auto divide-y divide-slate-800/70 text-xs">
                {run.healthEvents.map((ev) => (
                  <div key={ev.id} className="py-2 flex items-start justify-between gap-2">
                    <div>
                      <div className="font-medium text-slate-200">
                        {ev.strategyName}: {HEALTH_STATUS_LABELS_FA[ev.fromStatus]} ← {HEALTH_STATUS_LABELS_FA[ev.toStatus]}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">{ev.reasonFa}</div>
                    </div>
                    <span dir="ltr" className="font-mono-tabular text-[11px] text-slate-500 shrink-0">
                      Bar #{ev.barIndex} · Score {ev.healthScore}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Controlled Synthetic Health Lab + Tunable Settings */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-amber-500/30 bg-[#0e1420] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-amber-200 flex items-center gap-1.5">
                <FlaskConical className="w-4 h-4 text-amber-300" />
                <span>آزمایشگاه کنترل‌شده تشخیص افت عملکرد (Synthetic Controlled)</span>
              </h3>
              <p className="text-[11px] text-amber-200/75 mt-0.5 flex items-center gap-1">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                <span>کاملاً ایزوله از نتایج واقعی بازار؛ برای سنجش عدم توقف کاذب روی ۴ ضرر متوالی عادی و سرعت تشخیص زوال ساختاری</span>
              </p>
            </div>
            <button
              type="button"
              disabled={syntheticLoading}
              onClick={() => void handleRunSyntheticLab()}
              className="px-3 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 text-xs font-medium text-amber-200 whitespace-nowrap cursor-pointer"
            >
              {syntheticLoading ? 'در حال اجرا...' : 'اجرای تست کنترل‌شده سلامت'}
            </button>
          </div>

          {syntheticError && <div className="text-xs text-rose-400">{syntheticError}</div>}

          {syntheticReport && (
            <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3 space-y-2 text-xs">
              <div className="text-[11px] text-amber-300">{syntheticReport.disclaimerFa}</div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono-tabular">
                <div>
                  <span className="block text-[10px] text-slate-500">توقف کاذب در ضرر عادی</span>
                  <span className={syntheticReport.normalStreakFalsePauses === 0 ? 'text-emerald-400' : 'text-rose-400'}>
                    {syntheticReport.normalStreakFalsePauses}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] text-slate-500">تشخیص زوال ساختاری</span>
                  <span className={syntheticReport.degradationDetected ? 'text-emerald-400' : 'text-rose-400'}>
                    {syntheticReport.degradationDetected ? 'بله' : 'خیر'}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] text-slate-500">سرعت توقف (معامله)</span>
                  <span className="text-slate-100">{syntheticReport.tradesToPauseAfterDecayStart ?? '—'}</span>
                </div>
                <div>
                  <span className="block text-[10px] text-slate-500">بازیابی پس از بهبود</span>
                  <span className="text-slate-100">
                    {syntheticReport.recoveredAfterPositivePhase ? `${syntheticReport.tradesToRecover ?? ''} معامله` : 'خیر'}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
          <h3 className="text-sm font-semibold text-slate-100">پارامترهای پایش سلامت استراتژی‌ها</h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            <label className="space-y-1">
              <span className="block text-slate-400">پنجره معاملات (Rolling)</span>
              <input
                type="number"
                step={1}
                value={healthConfig.rollingTradeWindow}
                onChange={(e) =>
                  onChangeHealthConfig({ ...healthConfig, rollingTradeWindow: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">حداقل معامله پیش از توقف</span>
              <input
                type="number"
                step={1}
                value={healthConfig.minTradesForPause}
                onChange={(e) =>
                  onChangeHealthConfig({ ...healthConfig, minTradesForPause: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">آستانه CUSUM افت</span>
              <input
                type="number"
                step={0.2}
                value={healthConfig.cusumLossThreshold}
                onChange={(e) =>
                  onChangeHealthConfig({ ...healthConfig, cusumLossThreshold: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">آستانه توقف (Health)</span>
              <input
                type="number"
                step={2}
                value={healthConfig.pauseHealthThreshold}
                onChange={(e) =>
                  onChangeHealthConfig({ ...healthConfig, pauseHealthThreshold: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">آستانه بازیابی (Recovery)</span>
              <input
                type="number"
                step={2}
                value={healthConfig.recoveryHealthThreshold}
                onChange={(e) =>
                  onChangeHealthConfig({ ...healthConfig, recoveryHealthThreshold: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">کول‌داون توقف (کندل)</span>
              <input
                type="number"
                step={2}
                value={healthConfig.cooldownBars}
                onChange={(e) =>
                  onChangeHealthConfig({ ...healthConfig, cooldownBars: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}
