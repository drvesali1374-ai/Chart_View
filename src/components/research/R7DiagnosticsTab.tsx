import { useState } from 'react';
import { AlertTriangle, Filter, Play, Plus, Split, Trash2 } from 'lucide-react';
import type { TimeframeId } from '../../types/market';
import type {
  R7AFilterFeature,
  R7AResult,
  R7BCustomExitSpec,
  R7BResult,
} from '../../types/research';
import { DeltaBarsChart } from './ResearchCharts';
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
    compareValidation: boolean;
  }) => Promise<void>;
  onRunR7B: (payload: {
    strategyId: 'trend_staged_v1' | 'fake_breakout_v1';
    splitSegment: 'discovery' | 'validation';
    customExits: R7BCustomExitSpec[];
  }) => Promise<void>;
}

const DEFAULT_THRESHOLDS: Record<R7AFilterFeature, { op: 'lte' | 'gte'; thr: number }> = {
  volTermRatio: { op: 'lte', thr: 0.75 },
  atrPercentile: { op: 'lte', thr: 0.2 },
  activityRatio: { op: 'lte', thr: 0.6 },
  takerImbalance: { op: 'lte', thr: -0.25 },
  pathEfficiency: { op: 'lte', thr: 0.25 },
  clv: { op: 'lte', thr: -0.3 },
  shockBodyAtr: { op: 'gte', thr: 2.5 },
};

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
  const [compareValidation, setCompareValidation] = useState(true);

  // Configurable R7-B custom exits
  const [customExits, setCustomExits] = useState<R7BCustomExitSpec[]>([]);
  const [newExitKind, setNewExitKind] = useState<'time_stop' | 'atr_brackets'>('time_stop');
  const [newMaxHold, setNewMaxHold] = useState(16);
  const [newTpMult, setNewTpMult] = useState(2.5);
  const [newSlMult, setNewSlMult] = useState(1.2);
  const [selectedFundingVariantId, setSelectedFundingVariantId] = useState<string>('');

  const handleFeatureChange = (next: R7AFilterFeature) => {
    setFeature(next);
    setOperator(DEFAULT_THRESHOLDS[next].op);
    setThreshold(DEFAULT_THRESHOLDS[next].thr);
  };

  const handleAddCustomExit = () => {
    if (customExits.length >= 4) return;
    if (newExitKind === 'time_stop') {
      setCustomExits((prev) => [
        ...prev,
        {
          id: `custom_ts_${Date.now()}`,
          label: `خروج زمانی سفارشی (${newMaxHold} کندل)`,
          kind: 'time_stop',
          maxHoldBars: newMaxHold,
        },
      ]);
    } else {
      setCustomExits((prev) => [
        ...prev,
        {
          id: `custom_atr_${Date.now()}`,
          label: `TP/SL سفارشی (${newTpMult}× / ${newSlMult}× ATR)`,
          kind: 'atr_brackets',
          tpAtrMult: newTpMult,
          slAtrMult: newSlMult,
        },
      ]);
    }
  };

  const fundingVariant =
    latestR7B?.variants.find((v) => v.variantId === selectedFundingVariantId) ?? latestR7B?.variants[0] ?? null;

  return (
    <div className="space-y-4">
      {/* Separation boundary banner */}
      <div className="rounded-lg border border-sky-500/30 bg-sky-500/5 px-3.5 py-2 text-xs text-sky-200">
        <strong>مرز معماری پژوهش و استراتژی:</strong> این بخش صرفاً خروجی معاملات استراتژی‌های فعلی (
        <span className="font-mono">trend_staged_v1</span> و <span className="font-mono">fake_breakout_v1</span>) را
        به‌صورت فقط‌خواندنی تشخیص می‌دهد و هیچ تغییری در منطق اجرایی یا نتایج بک‌تست اصلی آن‌ها ایجاد نمی‌کند.
      </div>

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
              R7-A · فیلتر عدم ورود (No-Trade Filter) با ویژگی‌های پژوهشی
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              حذف معاملاتی که شرایط علّی کندل پیش از ورود (
              <span dir="ltr" className="inline-block font-mono">
                entryBarIdx - 1
              </span>
              ) را رد می‌کنند؛ همراه با گزارش کامل سودهای ازدست‌رفته.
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
                compareValidation: splitSegment === 'discovery' && compareValidation,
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
              <option value="takerImbalance">عدم‌تعادل خرید/فروش تیکر بومی (R1)</option>
              <option value="pathEfficiency">کارایی مسیر Kaufman ER(12) (R3)</option>
              <option value="clv">موقعیت کلوز CLV (R4)</option>
              <option value="shockBodyAtr">شوک بدنه |Body|/ATR(48) (R4)</option>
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

        {splitSegment === 'discovery' && (
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={compareValidation}
              onChange={(e) => setCompareValidation(e.target.checked)}
              className="accent-sky-500"
            />
            <span>مقایسه خودکار همین فیلتر ثابت روی بازه Validation (بدون دسترسی به Holdout)</span>
          </label>
        )}

        {latestR7A && (
          <div className="space-y-3 pt-2 border-t border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-slate-300">{latestR7A.featureLabel}</div>
              <span className={`px-2.5 py-0.5 rounded text-xs font-semibold ${getDecisionStyle(latestR7A.decision).className}`}>
                {latestR7A.decision}
              </span>
            </div>

            {latestR7A.warnings.length > 0 && (
              <div className="space-y-1">
                {latestR7A.warnings.map((w, idx) => (
                  <div key={idx} className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
                    {w}
                  </div>
                ))}
              </div>
            )}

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

            {latestR7A.decision !== 'BLOCKED' && (
              <DeltaBarsChart
                title="مقایسه اثر فیلتر بر سود و زیان معاملات"
                items={[
                  { label: 'PnL پایه', value: latestR7A.initialNetPnlValue },
                  { label: 'PnL پس از فیلتر', value: latestR7A.keptNetPnlValue },
                  { label: 'بهبود خالص (Δ)', value: latestR7A.netImprovementValue },
                  { label: 'سود ازدست‌رفته', value: -latestR7A.missedProfitablePnlValue },
                  { label: 'ضرر پیشگیری‌شده', value: Math.abs(latestR7A.avoidedLossPnlValue) },
                ]}
              />
            )}

            {latestR7A.validationComparison && (
              <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/5 p-3 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-emerald-200">
                    نتیجه خارج از نمونه (Validation) با همین آستانه ثابت:
                  </span>
                  <span className={`px-2 py-0.5 rounded text-[11px] ${getDecisionStyle(latestR7A.validationComparison.decision).className}`}>
                    {latestR7A.validationComparison.decision}
                  </span>
                </div>
                <div className="text-slate-300 tabular-nums flex flex-wrap gap-4">
                  <span>
                    معاملات: {latestR7A.validationComparison.initialTradesCount} →{' '}
                    {latestR7A.validationComparison.keptTradesCount}
                  </span>
                  <span dir="ltr">
                    ΔPnL:{' '}
                    <strong
                      className={
                        latestR7A.validationComparison.netImprovementValue >= 0
                          ? 'text-emerald-300'
                          : 'text-rose-300'
                      }
                    >
                      {latestR7A.validationComparison.netImprovementValue >= 0 ? '+' : ''}
                      {latestR7A.validationComparison.netImprovementValue.toFixed(2)}
                    </strong>
                  </span>
                  <span>
                    WinRate: {latestR7A.validationComparison.initialWinRatePct}% →{' '}
                    {latestR7A.validationComparison.keptWinRatePct}%
                  </span>
                </div>
              </div>
            )}

            {latestR7A.fundingSensitivity.length > 0 && (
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
            )}
          </div>
        )}
      </div>

      {/* R7-B Card */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-4">
        <div className="rounded-lg border border-amber-500/45 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
          <div>
            <strong>ارزیابی تشخیصی خلاف‌واقع خروج — نه بک‌تست کامل:</strong> در این ماژول تعامل چرخه‌ها، ورودهای پله‌ای
            (P2/P3) و مارجین بازشبیه‌سازی نمی‌شوند و کندل‌های مبهم (TP+SL همزمان) با اولویت SL محاسبه می‌گردند. برای
            مقایسه نهایی به بک‌تست کامل در چرخه اجرایی نیاز است.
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
            onClick={() => void onRunR7B({ strategyId, splitSegment, customExits })}
            className="h-9 px-4 rounded-lg border border-amber-500/50 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" />
            اجرای R7-B
          </button>
        </div>

        {/* Custom exit spec builder */}
        <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3 space-y-2.5 text-xs">
          <div className="text-slate-300 font-medium">افزودن حالت خروج سفارشی (اختیاری، حداکثر ۴ مورد)</div>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">نوع خروج</label>
              <select
                value={newExitKind}
                onChange={(e) => setNewExitKind(e.target.value as 'time_stop' | 'atr_brackets')}
                className="h-8 rounded border border-slate-700 bg-[#0e1420] px-2 text-slate-100"
              >
                <option value="time_stop">خروج زمانی (Time Stop)</option>
                <option value="atr_brackets">TP/SL پویا (ATR Brackets)</option>
              </select>
            </div>
            {newExitKind === 'time_stop' ? (
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">حداکثر کندل نگهداری</label>
                <input
                  type="number"
                  min={2}
                  max={200}
                  value={newMaxHold}
                  onChange={(e) => setNewMaxHold(Number(e.target.value))}
                  className="w-24 h-8 rounded border border-slate-700 bg-[#0e1420] px-2 text-slate-100 tabular-nums"
                />
              </div>
            ) : (
              <>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">ضریب TP (×ATR)</label>
                  <input
                    type="number"
                    min={0.5}
                    max={10}
                    step={0.1}
                    value={newTpMult}
                    onChange={(e) => setNewTpMult(Number(e.target.value))}
                    className="w-24 h-8 rounded border border-slate-700 bg-[#0e1420] px-2 text-slate-100 tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">ضریب SL (×ATR)</label>
                  <input
                    type="number"
                    min={0.3}
                    max={6}
                    step={0.1}
                    value={newSlMult}
                    onChange={(e) => setNewSlMult(Number(e.target.value))}
                    className="w-24 h-8 rounded border border-slate-700 bg-[#0e1420] px-2 text-slate-100 tabular-nums"
                  />
                </div>
              </>
            )}
            <button
              type="button"
              disabled={customExits.length >= 4}
              onClick={handleAddCustomExit}
              className="h-8 px-3 rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer disabled:opacity-40"
            >
              <Plus className="w-3.5 h-3.5" /> افزودن
            </button>
          </div>
          {customExits.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {customExits.map((x) => (
                <span
                  key={x.id}
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded border border-slate-700 bg-[#0e1420] text-[11px] text-slate-200"
                >
                  {x.label}
                  <button
                    type="button"
                    onClick={() => setCustomExits((prev) => prev.filter((item) => item.id !== x.id))}
                    className="text-slate-400 hover:text-rose-300 cursor-pointer"
                    aria-label="حذف حالت خروج"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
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

            <DeltaBarsChart
              title="مقایسه تغییر خلاف‌واقع سود/زیان (ΔPnL) برای هر قاعده خروج"
              items={latestR7B.variants.map((v) => ({
                label: v.label,
                value: v.deltaNetPnlValue,
              }))}
            />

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
                    <tr
                      key={v.variantId}
                      onClick={() => setSelectedFundingVariantId(v.variantId)}
                      className={`cursor-pointer ${
                        fundingVariant?.variantId === v.variantId
                          ? 'bg-amber-500/10'
                          : 'hover:bg-slate-800/30'
                      }`}
                    >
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

            {/* R7-B Funding Sensitivity Table (previously computed in backend but missing from UI!) */}
            {fundingVariant && fundingVariant.fundingSensitivity.length > 0 && (
              <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-200">
                    جدول حساسیت Funding برای «{fundingVariant.label}» (صرفاً سناریو، نه نرخ تاریخی واقعی)
                  </span>
                  <span className="text-[11px] text-slate-400">برای دیدن سناریوی هر حالت روی ردیف آن کلیک کنید</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-[11px] border-collapse tabular-nums">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400 text-right">
                        <th className="py-1.5 px-2">سناریوی Funding</th>
                        <th className="py-1.5 px-2">اثر Funding</th>
                        <th className="py-1.5 px-2">PnL پس از Funding</th>
                        <th className="py-1.5 px-2">بازده (%)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {fundingVariant.fundingSensitivity.map((f) => (
                        <tr key={f.ratePer8hPct}>
                          <td className="py-1.5 px-2 text-slate-300">{f.label}</td>
                          <td className="py-1.5 px-2 text-slate-300" dir="ltr">
                            {f.totalFundingImpactValue.toFixed(2)}
                          </td>
                          <td className="py-1.5 px-2 text-slate-100" dir="ltr">
                            {f.netPnlValueAfterFunding.toFixed(2)}
                          </td>
                          <td className="py-1.5 px-2 text-sky-300" dir="ltr">
                            {fmtPct(f.netReturnPctAfterFunding, 2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
