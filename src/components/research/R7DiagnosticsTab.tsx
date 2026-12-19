import { useState } from 'react';
import { AlertTriangle, Filter, Play, Split } from 'lucide-react';
import type { TimeframeId } from '../../types/market';
import type {
  R7AFilterFeature,
  R7AResult,
  R7BResult,
} from '../../types/research';
import { fmtPct, getDecisionStyle } from './researchUi';

interface R7DiagnosticsTabProps {
  datasetId: string;
  timeframe: TimeframeId;
  latestR7A: R7AResult | null;
  latestR7B: R7BResult | null;
  running: boolean;
  onRunR7A: (payload: {
    strategyId: 'trend_staged_v1' | 'fake_breakout_v1';
    splitSegment: 'discovery' | 'validation';
    feature: R7AFilterFeature;
    operator: 'lte' | 'gte';
    threshold: number;
  }) => Promise<void>;
  onRunR7B: (payload: {
    strategyId: 'trend_staged_v1' | 'fake_breakout_v1';
    splitSegment: 'discovery' | 'validation';
  }) => Promise<void>;
}

export function R7DiagnosticsTab({
  datasetId,
  timeframe,
  latestR7A,
  latestR7B,
  running,
  onRunR7A,
  onRunR7B,
}: R7DiagnosticsTabProps) {
  const [strategyId, setStrategyId] = useState<'trend_staged_v1' | 'fake_breakout_v1'>('trend_staged_v1');
  const [splitSegment, setSplitSegment] = useState<'discovery' | 'validation'>('discovery');
  const [feature, setFeature] = useState<R7AFilterFeature>('volTermRatio');
  const [operator, setOperator] = useState<'lte' | 'gte'>('lte');
  const [threshold, setThreshold] = useState(0.75);

  const handleFeatureChange = (next: R7AFilterFeature) => {
    setFeature(next);
    if (next === 'volTermRatio') setThreshold(0.75);
    else if (next === 'atrPercentile') setThreshold(0.2);
    else setThreshold(0.6);
  };

  return (
    <div className="space-y-4">
      {/* Shared controls */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 flex flex-wrap items-end gap-4">
        <div className="min-w-[220px]">
          <label className="block text-xs text-slate-400 mb-1.5">استراتژی پایه (بدون تغییر در کد آن)</label>
          <select
            value={strategyId}
            onChange={(e) => setStrategyId(e.target.value as 'trend_staged_v1' | 'fake_breakout_v1')}
            className="w-full h-9 rounded-lg border border-slate-700 bg-[#0b0f17] px-3 text-xs text-slate-100"
          >
            <option value="trend_staged_v1">تشخیص روند و ورود سه‌مرحله‌ای (trend_staged_v1)</option>
            <option value="fake_breakout_v1">فیک بریک‌اوت (fake_breakout_v1)</option>
          </select>
        </div>

        <div className="w-44">
          <label className="block text-xs text-slate-400 mb-1.5">بازه بررسی</label>
          <select
            value={splitSegment}
            onChange={(e) => setSplitSegment(e.target.value as 'discovery' | 'validation')}
            className="w-full h-9 rounded-lg border border-slate-700 bg-[#0b0f17] px-3 text-xs text-slate-100"
          >
            <option value="discovery">Discovery (۶۰٪ اول)</option>
            <option value="validation">Validation (۲۰٪ میانی)</option>
          </select>
        </div>

        <div className="text-xs text-slate-400 mr-auto">
          تایم‌فریم فعال: <span className="text-slate-100 font-mono">{timeframe}</span>
        </div>
      </div>

      {/* R7-A Card */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-1.5">
              <Filter className="w-4 h-4 text-sky-400" />
              R7-A · فیلتر عدم ورود (No-Trade Filter) روی معاملات پایه
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              حذف معاملاتی که شرایط علّی کندل پیش از ورود (entryBarIdx - 1) را رد می‌کنند؛ همراه با گزارش کامل سودهای
              ازدست‌رفته.
            </p>
          </div>
          <button
            type="button"
            disabled={running || !datasetId}
            onClick={() =>
              void onRunR7A({
                strategyId,
                splitSegment,
                feature,
                operator,
                threshold,
              })
            }
            className="h-9 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" />
            اجرای R7-A
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div>
            <label className="block text-slate-400 mb-1">ویژگی فیلتر</label>
            <select
              value={feature}
              onChange={(e) => handleFeatureChange(e.target.value as R7AFilterFeature)}
              className="w-full h-9 rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 text-slate-100"
            >
              <option value="volTermRatio">فشردگی نوسان ATR(8)/ATR(48)</option>
              <option value="atrPercentile">صدک نوسان ATR(48)</option>
              <option value="activityRatio">نسبت فعالیت (tradesCount / volume)</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">شرط حذف معامله</label>
            <select
              value={operator}
              onChange={(e) => setOperator(e.target.value as 'lte' | 'gte')}
              className="w-full h-9 rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 text-slate-100"
            >
              <option value="lte">حذف وقتی مقدار &lt;= آستانه</option>
              <option value="gte">حذف وقتی مقدار &gt;= آستانه</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">مقدار آستانه</label>
            <input
              type="number"
              step={0.05}
              value={threshold}
              onChange={(e) => setThreshold(Number(e.target.value))}
              className="w-full h-9 rounded-lg border border-slate-700 bg-[#0b0f17] px-3 text-slate-100 tabular-nums"
            />
          </div>
        </div>

        {latestR7A && (
          <div className="space-y-3 pt-2 border-t border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-slate-300">{latestR7A.featureLabel}</div>
              <span className={`px-2.5 py-0.5 rounded text-xs font-semibold ${getDecisionStyle(latestR7A.decision).className}`}>
                {latestR7A.decision}
              </span>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs tabular-nums">
              <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-2.5">
                <div className="text-slate-400">معاملات اولیه / نگه‌داشته</div>
                <div className="text-sm font-semibold text-slate-100 mt-1">
                  {latestR7A.initialTradesCount} / {latestR7A.keptTradesCount}
                </div>
                <div className="text-[11px] text-slate-400">حذف‌شده: {latestR7A.removedTradesCount}</div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-2.5">
                <div className="text-slate-400">تغییر خالص PnL</div>
                <div
                  className={`text-sm font-semibold mt-1 ${
                    latestR7A.netImprovementValue >= 0 ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  <span dir="ltr" className="inline-block">
                    {latestR7A.netImprovementValue >= 0 ? '+' : ''}
                    {latestR7A.netImprovementValue.toFixed(2)}
                  </span>
                </div>
                <div className="text-[11px] text-slate-400">
                  اولیه:{' '}
                  <span dir="ltr" className="inline-block">
                    {latestR7A.initialNetPnlValue.toFixed(2)}
                  </span>{' '}
                  | جدید:{' '}
                  <span dir="ltr" className="inline-block">
                    {latestR7A.keptNetPnlValue.toFixed(2)}
                  </span>
                </div>
              </div>
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/5 p-2.5">
                <div className="text-rose-300">فرصت‌های سودده ازدست‌رفته</div>
                <div className="text-sm font-semibold text-rose-200 mt-1">
                  {latestR7A.missedProfitableTradesCount} معامله
                </div>
                <div className="text-[11px] text-rose-300/80">
                  سود ازدست‌رفته:{' '}
                  <span dir="ltr" className="inline-block">
                    +{latestR7A.missedProfitablePnlValue.toFixed(2)}
                  </span>
                </div>
              </div>
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2.5">
                <div className="text-emerald-300">ضررهای پیشگیری‌شده</div>
                <div className="text-sm font-semibold text-emerald-200 mt-1">
                  {latestR7A.avoidedLossTradesCount} معامله
                </div>
                <div className="text-[11px] text-emerald-300/80">
                  مبلغ:{' '}
                  <span dir="ltr" className="inline-block">
                    {latestR7A.avoidedLossPnlValue.toFixed(2)}
                  </span>
                </div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-[11px] border-collapse tabular-nums">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400 text-right">
                    <th className="py-1.5 px-2">سناریوی Funding (تخمین حساسیت)</th>
                    <th className="py-1.5 px-2">اثر Funding</th>
                    <th className="py-1.5 px-2">PnL پس از Funding</th>
                    <th className="py-1.5 px-2">بازده (%)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {latestR7A.fundingSensitivity.map((f) => (
                    <tr key={f.ratePer8hPct}>
                      <td className="py-1.5 px-2 text-slate-300">{f.label}</td>
                      <td className="py-1.5 px-2 text-slate-300">
                        <span dir="ltr" className="inline-block">
                          {f.totalFundingImpactValue.toFixed(2)}
                        </span>
                      </td>
                      <td className="py-1.5 px-2 text-slate-100">
                        <span dir="ltr" className="inline-block">
                          {f.netPnlValueAfterFunding.toFixed(2)}
                        </span>
                      </td>
                      <td className="py-1.5 px-2 text-sky-300">
                        <span dir="ltr" className="inline-block">
                          {fmtPct(f.netReturnPctAfterFunding, 2)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* R7-B Card */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-4">
        <div className="rounded-lg border border-amber-500/45 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
          <div>
            <strong>ارزیابی تشخیصی خلاف‌واقع خروج — نه بک‌تست کامل:</strong> در این ماژول تعامل چرخه‌ها، ورودهای پله‌ای
            (P2/P3) و مارجین بازشبیه‌سازی نمی‌شوند و کندل‌های مبهم (TP+SL همزمان) با اولویت SL محاسبه می‌گردند.
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-1.5">
              <Split className="w-4 h-4 text-amber-400" />
              R7-B · مقایسه تشخیصی خروج زمانی و TP/SL پویا بر مبنای ATR
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              روی فهرست معاملات بسته استراتژی انتخاب‌شده در بازه {splitSegment}.
            </p>
          </div>
          <button
            type="button"
            disabled={running || !datasetId}
            onClick={() => void onRunR7B({ strategyId, splitSegment })}
            className="h-9 px-4 rounded-lg border border-amber-500/50 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" />
            اجرای R7-B
          </button>
        </div>

        {latestR7B && (
          <div className="space-y-3 pt-2 border-t border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-amber-300">{latestR7B.banner}</span>
              <span className="text-slate-400 tabular-nums">
                معاملات بررسی‌شده: {latestR7B.totalTradesEvaluated} · کندل‌های مبهم (SL اولویت):{' '}
                {latestR7B.totalAmbiguousBarsResolvedSl}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400 text-right">
                    <th className="py-2 px-2">حالت خروج</th>
                    <th className="py-2 px-2">کندل مبهم</th>
                    <th className="py-2 px-2">مجموع R پایه → جدید (ΔR)</th>
                    <th className="py-2 px-2">PnL پایه → جدید (ΔPnL)</th>
                    <th className="py-2 px-2">میانگین ماندگاری (کندل)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {latestR7B.variants.map((v) => (
                    <tr key={v.variantId} className="hover:bg-slate-800/30">
                      <td className="py-2 px-2">
                        <div className="text-slate-100 font-medium">{v.label}</div>
                        <div className="text-[11px] text-slate-400">{v.exitRuleSummary}</div>
                      </td>
                      <td className="py-2 px-2 text-amber-300">{v.ambiguousBarsCount}</td>
                      <td className="py-2 px-2">
                        <span dir="ltr" className="inline-block">
                          {v.baselineTotalR.toFixed(2)} → {v.counterfactualTotalR.toFixed(2)}{' '}
                          <span className={v.deltaTotalR >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
                            ({v.deltaTotalR >= 0 ? '+' : ''}
                            {v.deltaTotalR.toFixed(2)}R)
                          </span>
                        </span>
                      </td>
                      <td className="py-2 px-2">
                        <span dir="ltr" className="inline-block">
                          {v.baselineNetPnlValue.toFixed(2)} → {v.counterfactualNetPnlValue.toFixed(2)}{' '}
                          <span className={v.deltaNetPnlValue >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
                            ({v.deltaNetPnlValue >= 0 ? '+' : ''}
                            {v.deltaNetPnlValue.toFixed(2)})
                          </span>
                        </span>
                      </td>
                      <td className="py-2 px-2 text-slate-300">
                        <span dir="ltr" className="inline-block">
                          {v.avgHoldBarsBaseline} → {v.avgHoldBarsCounterfactual}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
