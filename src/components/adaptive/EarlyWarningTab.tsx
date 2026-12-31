import { useMemo } from 'react';
import type {
  AdaptiveRunResult,
  EarlyWarningConfig,
  OperationalChangeDefId,
} from '../../types/adaptive';
import {
  CHANGE_DEF_LABELS_FA,
  DETECTOR_LABELS_FA,
  REGIME_LABELS_FA,
  WARNING_LABELS_FA,
} from '../../core/adaptive/defaults';

interface EarlyWarningTabProps {
  run: AdaptiveRunResult | null;
  earlyWarningConfig: EarlyWarningConfig;
  changeDefinition: OperationalChangeDefId;
  onChangeEarlyWarningConfig: (next: EarlyWarningConfig) => void;
  onChangeDefinition: (def: OperationalChangeDefId) => void;
}

export function EarlyWarningTab({
  run,
  earlyWarningConfig,
  changeDefinition,
  onChangeEarlyWarningConfig,
  onChangeDefinition,
}: EarlyWarningTabProps) {
  const ewSvg = useMemo(() => {
    if (!run || run.earlyWarningSeries.length < 2) return null;
    const pts = run.earlyWarningSeries;
    const step = Math.max(1, Math.floor(pts.length / 200));
    const sampled = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
    const w = 680;
    const h = 190;
    const toX = (i: number) => (i / Math.max(1, sampled.length - 1)) * w;
    const toY = (p: number) => h - 10 - Math.max(0, Math.min(1, p)) * (h - 24);

    const calPath = sampled
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(p.changeProbability).toFixed(1)}`)
      .join(' ');
    const rawPath = sampled
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(p.rawChangeScore).toFixed(1)}`)
      .join(' ');
    const bocpdPath = sampled
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(p.detectorContributions.bocpdChangeProb).toFixed(1)}`)
      .join(' ');

    return {
      w,
      h,
      calPath,
      rawPath,
      bocpdPath,
      yWatch: toY(earlyWarningConfig.alertThresholdWatch),
      yElev: toY(earlyWarningConfig.alertThresholdElevated),
      yCrit: toY(earlyWarningConfig.alertThresholdCritical),
    };
  }, [run, earlyWarningConfig]);

  const latest = run?.earlyWarningSeries[run.earlyWarningSeries.length - 1] ?? null;
  const ensembleEval = run?.detectorEvaluations.find((d) => d.detectorId === 'ensemble');

  return (
    <div className="space-y-4">
      {/* Independent Axes Status Row (Directionality vs Volatility vs Warning State) */}
      {latest && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-3.5">
            <div className="text-[11px] text-slate-400">احتمال کالیبره‌شده تغییر ساختار</div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <span dir="ltr" className="text-xl font-mono-tabular font-bold text-amber-300">
                {(latest.changeProbability * 100).toFixed(1)}%
              </span>
              <span className="text-xs text-slate-300">{WARNING_LABELS_FA[latest.warningLevel]}</span>
            </div>
            <div className="mt-1 text-[11px] text-slate-500 flex items-center justify-between">
              <span>وضعیت کالیبراسیون: {latest.calibrationStatus === 'causal_empirical' ? 'تجربی علّی فعال' : 'گرمایش اولیه'}</span>
              <span dir="ltr" className="font-mono-tabular">Raw {(latest.rawChangeScore * 100).toFixed(0)}%</span>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-3.5">
            <div className="text-[11px] text-slate-400">محور مستقل جهت‌دار (Directional Axis)</div>
            <div className="mt-1 flex items-center justify-between gap-2 font-mono-tabular text-xs">
              <span className="text-emerald-400">Bull {(latest.directionalProbs.bull * 100).toFixed(0)}%</span>
              <span className="text-slate-400">Neutral {(latest.directionalProbs.neutral * 100).toFixed(0)}%</span>
              <span className="text-rose-400">Bear {(latest.directionalProbs.bear * 100).toFixed(0)}%</span>
            </div>
            <div className="mt-2 h-2 rounded-full bg-slate-800 overflow-hidden flex" dir="ltr">
              <div className="bg-emerald-500" style={{ width: `${latest.directionalProbs.bull * 100}%` }} />
              <div className="bg-slate-600" style={{ width: `${latest.directionalProbs.neutral * 100}%` }} />
              <div className="bg-rose-500" style={{ width: `${latest.directionalProbs.bear * 100}%` }} />
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-3.5">
            <div className="text-[11px] text-slate-400">محور مستقل نوسان و رژیم ۵حالته HMM</div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <span className="text-xs font-semibold text-sky-300">{REGIME_LABELS_FA[latest.regime]}</span>
              <span dir="ltr" className="text-xs font-mono-tabular text-slate-300">
                Conf {(latest.regimeConfidence * 100).toFixed(0)}%
              </span>
            </div>
            <div className="mt-1 text-[11px] text-slate-500 flex items-center justify-between font-mono-tabular">
              <span>Vol Expand {(latest.volatilityExpansionProbability * 100).toFixed(0)}%</span>
              <span>BOCPD E[Run] {latest.detectorContributions.bocpdExpectedRunLength}</span>
            </div>
          </div>
        </div>
      )}

      {/* Timeline Chart: Calibrated Probability vs Raw Score vs BOCPD + Hysteresis Cuts */}
      {ewSvg && (
        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                تکامل احتمال هشدار تغییر ساختار (کالیبره‌شده علّی در برابر امتیاز خام و BOCPD)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                خطوط افقی آستانه‌های هیسترزیس Watch / Elevated / Critical را نشان می‌دهند
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs">
              <span className="text-amber-300 font-medium">— احتمال کالیبره‌شده</span>
              <span className="text-sky-400">— BOCPD</span>
              <span className="text-slate-400">-- امتیاز خام</span>
            </div>
          </div>
          <svg viewBox={`0 0 ${ewSvg.w} ${ewSvg.h}`} className="w-full h-48 overflow-visible">
            <line x1={0} y1={ewSvg.yWatch} x2={ewSvg.w} y2={ewSvg.yWatch} stroke="#334155" strokeDasharray="3 3" />
            <line x1={0} y1={ewSvg.yElev} x2={ewSvg.w} y2={ewSvg.yElev} stroke="#92400e" strokeDasharray="4 4" />
            <line x1={0} y1={ewSvg.yCrit} x2={ewSvg.w} y2={ewSvg.yCrit} stroke="#9f1239" strokeDasharray="4 4" />
            <path d={ewSvg.rawPath} fill="none" stroke="#64748b" strokeWidth={1.1} strokeDasharray="3 3" />
            <path d={ewSvg.bocpdPath} fill="none" stroke="#38bdf8" strokeWidth={1.4} opacity={0.8} />
            <path d={ewSvg.calPath} fill="none" stroke="#fbbf24" strokeWidth={2.0} />
          </svg>
        </div>
      )}

      {/* Detector Evaluation Comparison Table + Operational Change Definition Picker */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              ارزیابی آماری آشکارسازها روی ۴ تعریف عملیاتی تغییر ساختار (بدون حلقه منطقی)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              مقایسه دقیق CUSUM، BOCPD، Page-Hinkley، آنتروپی HMM و EWMA نسبت به ترکیب Ensemble
            </p>
          </div>
          <select
            value={changeDefinition}
            onChange={(e) => onChangeDefinition(e.target.value as OperationalChangeDefId)}
            className="rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-xs text-slate-100"
          >
            {(Object.keys(CHANGE_DEF_LABELS_FA) as OperationalChangeDefId[]).map((defId) => (
              <option key={defId} value={defId}>
                {CHANGE_DEF_LABELS_FA[defId]}
              </option>
            ))}
          </select>
        </div>

        {run ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-900/80 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2 px-3">آشکارساز</th>
                  <th className="py-2 px-3">وضعیت کالیبراسیون</th>
                  <th className="py-2 px-3">رویداد / هشدار</th>
                  <th className="py-2 px-3">Precision</th>
                  <th className="py-2 px-3">Recall</th>
                  <th className="py-2 px-3">F1</th>
                  <th className="py-2 px-3">PR-AUC</th>
                  <th className="py-2 px-3">خطای کاذب / ۱۰۰کندل</th>
                  <th className="py-2 px-3">نرخ جااندازی</th>
                  <th className="py-2 px-3">تاخیر میانگین (میانه)</th>
                  <th className="py-2 px-3">Lead میانگین</th>
                  <th className="py-2 px-3">Brier</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {run.detectorEvaluations.map((ev) => (
                  <tr
                    key={ev.detectorId}
                    className={ev.detectorId === 'ensemble' ? 'bg-sky-500/10 text-slate-100 font-medium' : 'text-slate-300'}
                  >
                    <td className="py-2 px-3 whitespace-nowrap">{DETECTOR_LABELS_FA[ev.detectorId]}</td>
                    <td className="py-2 px-3 whitespace-nowrap text-[11px] text-slate-400">
                      {ev.calibrationStatus === 'calibrated' ? 'کالیبره‌شده علّی' : 'فقط امتیاز خام'}
                    </td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">
                      {ev.eventsCount} / {ev.alertsCount}
                    </td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">{(ev.precision * 100).toFixed(1)}%</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">{(ev.recall * 100).toFixed(1)}%</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular text-sky-300">{ev.f1Score}</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular text-emerald-400">{ev.prAuc}</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">{ev.falseAlarmRatePer100Bars}</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">{(ev.missedTransitionRate * 100).toFixed(1)}%</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">
                      {ev.meanDetectionDelayBars ?? '—'} ({ev.medianDetectionDelayBars ?? '—'})
                    </td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">{ev.meanLeadTimeBars ?? '—'}</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">
                      {ev.brierScore !== null ? ev.brierScore : 'خام'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-6 text-xs text-slate-400">پس از اجرای تحلیل، جدول ارزیابی نمایش داده می‌شود.</div>
        )}
      </div>

      {/* Calibration Bins + Config Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4">
          <h3 className="text-sm font-semibold text-slate-100 mb-2">
            جدول قابلیت اتکا و کالیبراسیون احتمالات (Ensemble Reliability Bins)
          </h3>
          {ensembleEval ? (
            <div className="space-y-2 text-xs">
              {ensembleEval.calibrationBins.map((b) => (
                <div key={b.binLabel} className="flex items-center justify-between gap-2 font-mono-tabular">
                  <span dir="ltr" className="w-16 text-slate-400">{b.binLabel}</span>
                  <div className="flex-1 h-2 bg-slate-800 rounded-full overflow-hidden">
                    <div className="h-full bg-amber-400" style={{ width: `${Math.min(100, b.empiricalFreq * 100)}%` }} />
                  </div>
                  <span dir="ltr" className="w-36 text-left text-slate-300">
                    Pred {(b.meanPred * 100).toFixed(0)}% → Real {(b.empiricalFreq * 100).toFixed(0)}% (n={b.count})
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-xs text-slate-500">اطلاعات کالیبراسیون در دسترس نیست.</div>
          )}
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
          <h3 className="text-sm font-semibold text-slate-100">تنظیمات موتور هشدار زودهنگام</h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            <label className="space-y-1">
              <span className="block text-slate-400">آستانه CUSUM</span>
              <input
                type="number"
                step={0.2}
                value={earlyWarningConfig.cusumThreshold}
                onChange={(e) =>
                  onChangeEarlyWarningConfig({ ...earlyWarningConfig, cusumThreshold: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">نرخ خطر BOCPD</span>
              <input
                type="number"
                step={0.005}
                value={earlyWarningConfig.bocpdHazardRate}
                onChange={(e) =>
                  onChangeEarlyWarningConfig({ ...earlyWarningConfig, bocpdHazardRate: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">پایداری HMM</span>
              <input
                type="number"
                step={0.02}
                value={earlyWarningConfig.hmmStayProb}
                onChange={(e) =>
                  onChangeEarlyWarningConfig({ ...earlyWarningConfig, hmmStayProb: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">برش Elevated</span>
              <input
                type="number"
                step={0.02}
                value={earlyWarningConfig.alertThresholdElevated}
                onChange={(e) =>
                  onChangeEarlyWarningConfig({ ...earlyWarningConfig, alertThresholdElevated: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">حاشیه هیسترزیس</span>
              <input
                type="number"
                step={0.02}
                value={earlyWarningConfig.hysteresisExitMargin}
                onChange={(e) =>
                  onChangeEarlyWarningConfig({ ...earlyWarningConfig, hysteresisExitMargin: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">نگهداری حداقل (کندل)</span>
              <input
                type="number"
                step={1}
                value={earlyWarningConfig.minHoldBars}
                onChange={(e) =>
                  onChangeEarlyWarningConfig({ ...earlyWarningConfig, minHoldBars: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-4 pt-1 text-xs text-slate-300">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={earlyWarningConfig.useOrderflowIfAvailable}
                onChange={(e) =>
                  onChangeEarlyWarningConfig({ ...earlyWarningConfig, useOrderflowIfAvailable: e.target.checked })
                }
              />
              <span>استفاده از جریان سفارش بومی (Taker) در صورت وجود</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={earlyWarningConfig.useMultiAssetIfAvailable}
                onChange={(e) =>
                  onChangeEarlyWarningConfig({ ...earlyWarningConfig, useMultiAssetIfAvailable: e.target.checked })
                }
              />
              <span>استفاده از شاخص همبستگی چندنمادی</span>
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}
