import { AlertTriangle, CheckCircle2, Lock, RefreshCw, ShieldAlert, Unlock } from 'lucide-react';
import type { TimeframeId } from '../../types/market';
import type {
  HoldoutAccessLog,
  ResearchDatasetProvenance,
  ResearchSplit,
} from '../../types/research';
import type { DatasetWithCompat } from '../../services/api';
import { formatUtcDateTime, getDataTierMeta } from './researchUi';

interface DatasetsSplitTabProps {
  datasets: DatasetWithCompat[];
  selectedDatasetId: string;
  timeframe: TimeframeId;
  provenance: ResearchDatasetProvenance | null;
  split: ResearchSplit | null;
  holdoutLogs: HoldoutAccessLog[];
  loading: boolean;
  onSelectDataset: (id: string) => void;
  onSelectTimeframe: (tf: TimeframeId) => void;
  onCreateSplit: (forceReset: boolean) => void;
  onRefresh: () => void;
}

export function DatasetsSplitTab({
  datasets,
  selectedDatasetId,
  timeframe,
  provenance,
  split,
  holdoutLogs,
  loading,
  onSelectDataset,
  onSelectTimeframe,
  onCreateSplit,
  onRefresh,
}: DatasetsSplitTabProps) {
  const activeDs = datasets.find((d) => d.id === selectedDatasetId);
  const compatTfs = activeDs?.compatibleTimeframes ?? (['15m', '1h'] as TimeframeId[]);
  const tierMeta = getDataTierMeta(provenance?.dataTier);

  const suppRows = provenance
    ? [
        { key: 'quoteVolume', label: 'حجم دلاری (quoteVolume)', data: provenance.supplementaryFields.quoteVolume },
        { key: 'tradesCount', label: 'تعداد معاملات (tradesCount)', data: provenance.supplementaryFields.tradesCount },
        {
          key: 'takerBuyBaseVolume',
          label: 'خرید تیکر پایه (takerBuyBaseVolume)',
          data: provenance.supplementaryFields.takerBuyBaseVolume,
        },
        {
          key: 'takerBuyQuoteVolume',
          label: 'خرید تیکر دلاری (takerBuyQuoteVolume)',
          data: provenance.supplementaryFields.takerBuyQuoteVolume,
        },
      ]
    : [];

  return (
    <div className="space-y-4">
      {/* Dataset & Timeframe selector */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 flex flex-wrap items-end gap-4">
        <div className="flex-1 min-w-[240px]">
          <label className="block text-xs text-slate-400 mb-1.5">مجموعه داده مبنا</label>
          <select
            value={selectedDatasetId}
            onChange={(e) => onSelectDataset(e.target.value)}
            className="w-full h-9 rounded-lg border border-slate-700 bg-[#0b0f17] px-3 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
          >
            {datasets.length === 0 && <option value="">هیچ مجموعه داده‌ای موجود نیست</option>}
            {datasets.map((ds) => (
              <option key={ds.id} value={ds.id}>
                {ds.symbol} · {ds.exchange} ({ds.marketType ?? 'spot'}) · پایه {ds.baseTimeframe} ·{' '}
                {ds.candleCount.toLocaleString()} کندل
              </option>
            ))}
          </select>
        </div>

        <div className="w-40">
          <label className="block text-xs text-slate-400 mb-1.5">تایم‌فریم پژوهش</label>
          <select
            value={timeframe}
            onChange={(e) => onSelectTimeframe(e.target.value as TimeframeId)}
            className="w-full h-9 rounded-lg border border-slate-700 bg-[#0b0f17] px-3 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
          >
            {compatTfs.map((tf) => (
              <option key={tf} value={tf}>
                {tf}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={loading || !selectedDatasetId}
          className="h-9 px-3 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          بروزرسانی بررسی
        </button>
      </div>

      {/* Provenance & Tier Card */}
      {provenance && (
        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                منشأ داده و پوشش فیلدهای تکمیلی ({provenance.symbol} · {provenance.baseTimeframe})
              </h3>
              <p className="text-xs text-slate-400 mt-0.5 tabular-nums">
                {provenance.completeCount.toLocaleString()} کندل کامل / {provenance.candleCount.toLocaleString()} کل ·
                پوشش پیوستگی {provenance.coveragePercent}% · شکاف: {provenance.gapCount}
              </p>
            </div>
            <span className={`px-2.5 py-1 rounded-md text-xs font-medium ${tierMeta.className}`}>
              {tierMeta.label}
            </span>
          </div>

          {provenance.isSyntheticWarning && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
              <span>
                این مجموعه داده از <strong>Simulator</strong> است و صرفاً برای تست مهندسی و بررسی نبود Lookahead
                کاربرد دارد. برای پژوهش واقعی روی داده‌های Binance USDT-M Perpetual Futures کار کنید.
              </span>
            </div>
          )}

          {/* Eligibility banners */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div
              className={`rounded-lg border px-3 py-2.5 text-xs flex items-start gap-2 ${
                provenance.r1Eligible
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                  : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
              }`}
            >
              {provenance.r1Eligible ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
              ) : (
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
              )}
              <div>
                <div className="font-semibold">
                  وضعیت R1 (Taker-Flow Proxies): {provenance.r1Eligible ? 'مجاز (Native)' : 'مسدود (Blocked)'}
                </div>
                <div className="mt-0.5 opacity-90">
                  {provenance.r1Eligible
                    ? 'هر دو فیلد quoteVolume و takerBuyQuoteVolume با پوشش ۱۰۰٪ بومی موجودند.'
                    : provenance.r1BlockReason}
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-slate-700/80 bg-[#0b0f17] px-3 py-2.5 text-xs text-slate-300">
              <div className="font-semibold text-slate-100">
                پروکسی فعالیت در R2: <span className="text-sky-400 font-mono">{provenance.r2ActivityProxy}</span>
              </div>
              <div className="mt-0.5 text-slate-400">
                {provenance.r2DegradationNote ??
                  'فیلد tradesCount به‌صورت کامل (native) موجود است و مستقیم استفاده می‌شود.'}
              </div>
            </div>
          </div>

          {/* 4-Field exact table distinguishing 0 vs null */}
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400 text-right">
                  <th className="py-2 px-2 font-medium">فیلد</th>
                  <th className="py-2 px-2 font-medium">وضعیت</th>
                  <th className="py-2 px-2 font-medium">پوشش</th>
                  <th className="py-2 px-2 font-medium">غیرصفر</th>
                  <th className="py-2 px-2 font-medium">صفر واقعی (0)</th>
                  <th className="py-2 px-2 font-medium">ناموجود (NULL)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 tabular-nums">
                {suppRows.map((row) => (
                  <tr key={row.key} className="hover:bg-slate-800/30">
                    <td className="py-2 px-2 text-slate-200">{row.label}</td>
                    <td className="py-2 px-2">
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                          row.data.status === 'native'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : row.data.status === 'partial'
                            ? 'bg-amber-500/15 text-amber-300'
                            : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        {row.data.status}
                      </span>
                    </td>
                    <td className="py-2 px-2 text-slate-200">{row.data.coveragePercent}%</td>
                    <td className="py-2 px-2 text-slate-300">{row.data.nonZeroCount.toLocaleString()}</td>
                    <td className="py-2 px-2 text-sky-300">{row.data.zeroCount.toLocaleString()}</td>
                    <td className="py-2 px-2 text-amber-300">{row.data.nullCount.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Temporal Split 60/20/20 & Holdout Lock */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              تقسیم‌بندی زمانی ثابت ۶۰ / ۲۰ / ۲۰ با بافر Purge و قفل Holdout
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              بازه Holdout در تمام اجراهای اکتشافی (Discovery / Validation) از سمت سرور مسدود است.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {!split ? (
              <button
                type="button"
                onClick={() => onCreateSplit(false)}
                disabled={loading || !selectedDatasetId}
                className="h-8 px-3 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                ایجاد تقسیم‌بندی زمانی
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onCreateSplit(true)}
                disabled={loading || split.holdoutConsumed}
                className="h-8 px-3 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                بازمحاسبه (تا پیش از مصرف Holdout)
              </button>
            )}
          </div>
        </div>

        {!split ? (
          <div className="rounded-lg border border-dashed border-slate-700 p-6 text-center text-xs text-slate-400">
            هنوز تقسیم‌بندی زمانی برای این مجموعه داده و تایم‌فریم ثبت نشده است. هنگام اولین اجرای آزمایش یا با
            کلیک روی دکمه بالا ساخته می‌شود.
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="rounded-lg border border-sky-500/30 bg-sky-500/5 p-3">
                <div className="flex items-center justify-between mb-1">
                  <span className="font-semibold text-sky-300">Discovery (۶۰٪)</span>
                  <span className="text-slate-400 tabular-nums">{split.discoveryBars.toLocaleString()} کندل</span>
                </div>
                <div className="text-slate-300 tabular-nums">{formatUtcDateTime(split.discoveryStartMs)}</div>
                <div className="text-slate-400 tabular-nums">تا {formatUtcDateTime(split.discoveryEndMs)}</div>
              </div>

              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3">
                <div className="flex items-center justify-between mb-1">
                  <span className="font-semibold text-emerald-300">Validation (۲۰٪)</span>
                  <span className="text-slate-400 tabular-nums">{split.validationBars.toLocaleString()} کندل</span>
                </div>
                <div className="text-slate-300 tabular-nums">{formatUtcDateTime(split.validationStartMs)}</div>
                <div className="text-slate-400 tabular-nums">تا {formatUtcDateTime(split.validationEndMs)}</div>
              </div>

              <div
                className={`rounded-lg border p-3 ${
                  split.holdoutConsumed
                    ? 'border-rose-500/40 bg-rose-500/10'
                    : 'border-amber-500/35 bg-amber-500/5'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span
                    className={`font-semibold flex items-center gap-1 ${
                      split.holdoutConsumed ? 'text-rose-300' : 'text-amber-300'
                    }`}
                  >
                    {split.holdoutConsumed ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                    Holdout (۲۰٪) · {split.holdoutConsumed ? 'مصرف‌شده' : 'قفل‌شده'}
                  </span>
                  <span className="text-slate-400 tabular-nums">{split.holdoutBars.toLocaleString()} کندل</span>
                </div>
                <div className="text-slate-300 tabular-nums">{formatUtcDateTime(split.holdoutStartMs)}</div>
                <div className="text-slate-400 tabular-nums">تا {formatUtcDateTime(split.holdoutEndMs)}</div>
              </div>
            </div>

            <div className="text-[11px] text-slate-400">
              بافر Purge در هر دو مرز: <span className="text-slate-200 font-mono">{split.purgeBars}</span> کندل کامل
              {split.holdoutConsumed && split.consumedAt && (
                <span className="mr-3 text-rose-300">
                  · تاریخ مصرف دائمی: {formatUtcDateTime(split.consumedAt)}
                </span>
              )}
            </div>

            {holdoutLogs.length > 0 && (
              <div className="rounded-lg border border-rose-500/30 bg-[#0b0f17] p-3">
                <h4 className="text-xs font-semibold text-rose-300 mb-2">
                  دفتر ثبت دائمی دسترسی‌های Holdout (غیرقابل بازگشت)
                </h4>
                <div className="space-y-1.5 text-xs">
                  {holdoutLogs.map((log) => (
                    <div
                      key={log.id}
                      className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/70 pb-1.5 last:border-b-0 last:pb-0"
                    >
                      <span className="text-slate-200">{log.candidateSummary}</span>
                      <span className="text-slate-400 tabular-nums">{formatUtcDateTime(log.accessedAt)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
