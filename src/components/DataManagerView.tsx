import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  LineChart,
  Pause,
  Play,
  RefreshCw,
  Search,
  Square,
  Trash2,
  WifiOff,
} from 'lucide-react';
import type {
  Candle,
  DisplayTimezone,
  ExchangeId,
  IngestionJob,
  MarketType,
  TimeframeId,
} from '../types/market';
import { formatPrice, formatTimestamp } from '../core/coordinates';
import { diffInTimeframeBars, getTimeframeMs } from '../core/timeframes';
import {
  cancelJob,
  deleteDatasetById,
  fetchDatasetCandles,
  fetchIngestionPlan,
  fillDatasetGaps,
  getDatasetExportUrl,
  pauseJob,
  resumeJob,
  startIngestionJob,
  type DatasetWithCompat,
  type ExchangeInfo,
  type IngestionPlanInfo,
  type SystemStatusInfo,
} from '../services/api';

import type { WorkspacePersistedState } from '../types/strategy';
import { OfflineBackupPanel } from './OfflineBackupPanel';

interface DataManagerViewProps {
  exchanges: ExchangeInfo[];
  datasets: DatasetWithCompat[];
  jobs: IngestionJob[];
  selectedDatasetId: string | null;
  onSelectDataset: (id: string) => void;
  onOpenInChart: (datasetId: string) => void;
  onRefreshAll: () => Promise<void>;
  initialDataState?: WorkspacePersistedState['dataManager'];
  onDataStateChange?: (patch: NonNullable<WorkspacePersistedState['dataManager']>) => void;
  onDatasetDeleted?: (datasetId: string) => void;
  systemStatus?: SystemStatusInfo | null;
  onRefreshConnectivity?: () => Promise<void>;
  onBackupOrImportCompleted?: () => Promise<void>;
}

const PRESET_RANGES = [
  { id: '24h', label: '۲۴ ساعت اخیر', hours: 24 },
  { id: '3d', label: '۳ روز اخیر', hours: 72 },
  { id: '7d', label: '۷ روز اخیر', hours: 168 },
  { id: '30d', label: '۳۰ روز اخیر', hours: 720 },
  { id: '90d', label: '۹۰ روز اخیر', hours: 2160 },
  { id: 'custom', label: 'بازه سفارشی', hours: 0 },
] as const;

function toLocalDatetimeInputValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

export function DataManagerView({
  exchanges,
  datasets,
  jobs,
  selectedDatasetId,
  onSelectDataset,
  onOpenInChart,
  onRefreshAll,
  initialDataState,
  onDataStateChange,
  onDatasetDeleted,
  systemStatus = null,
  onRefreshConnectivity,
  onBackupOrImportCompleted,
}: DataManagerViewProps) {
  // Ingestion form state
  const [exchange, setExchange] = useState<ExchangeId>(
    () => (initialDataState?.exchange as ExchangeId | undefined) ?? 'binance'
  );
  const [marketType, setMarketType] = useState<MarketType>(
    () => initialDataState?.marketType ?? 'spot'
  );
  const [symbol, setSymbol] = useState(() => initialDataState?.symbol ?? 'BTCUSDT');
  const [timeframe, setTimeframe] = useState<TimeframeId>(
    () => initialDataState?.timeframe ?? '5m'
  );
  const [rangePreset, setRangePreset] = useState<(typeof PRESET_RANGES)[number]['id']>(
    () => (initialDataState?.rangePreset as (typeof PRESET_RANGES)[number]['id']) ?? '3d'
  );
  const [customStart, setCustomStart] = useState(() =>
    toLocalDatetimeInputValue(Date.now() - 3 * 86_400_000)
  );
  const [customEnd, setCustomEnd] = useState(() => toLocalDatetimeInputValue(Date.now()));
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Dataset inspection & table state
  const [inspectTf, setInspectTf] = useState<TimeframeId>(
    () => initialDataState?.inspectTf ?? '5m'
  );
  const [tableOrder, setTableOrder] = useState<'desc' | 'asc'>(
    () => initialDataState?.tableOrder ?? 'desc'
  );
  const [tablePage, setTablePage] = useState(0);
  const [tableRows, setTableRows] = useState<Candle[]>([]);
  const [tableTotal, setTableTotal] = useState(0);
  const [tableLoading, setTableLoading] = useState(false);
  const [tableError, setTableError] = useState<string | null>(null);
  const [searchTime, setSearchTime] = useState('');
  const [displayTz, setDisplayTz] = useState<DisplayTimezone>(
    () => initialDataState?.displayTz ?? 'UTC'
  );
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [ingestionPlan, setIngestionPlan] = useState<IngestionPlanInfo | null>(null);

  const pageSize = 25;

  const currentExchange = useMemo(
    () => exchanges.find((e) => e.id === exchange) ?? exchanges[0],
    [exchanges, exchange]
  );

  const selectedDataset = useMemo(
    () => datasets.find((d) => d.id === selectedDatasetId) ?? datasets[0] ?? null,
    [datasets, selectedDatasetId]
  );

  const effectiveInspectTf = useMemo(() => {
    if (!selectedDataset) return inspectTf;
    return selectedDataset.compatibleTimeframes.includes(inspectTf)
      ? inspectTf
      : selectedDataset.baseTimeframe;
  }, [selectedDataset, inspectTf]);

  const didMountDataPersistRef = React.useRef(false);
  useEffect(() => {
    if (!didMountDataPersistRef.current) {
      didMountDataPersistRef.current = true;
      return;
    }
    onDataStateChange?.({
      exchange,
      marketType,
      symbol,
      timeframe,
      rangePreset,
      inspectTf,
      tableOrder,
      displayTz,
    });
  }, [
    exchange,
    marketType,
    symbol,
    timeframe,
    rangePreset,
    inspectTf,
    tableOrder,
    displayTz,
    onDataStateChange,
  ]);

  // Keep inspect timeframe valid when switching dataset without clobbering compatible restored inspectTf
  useEffect(() => {
    if (!selectedDataset) return;
    if (!selectedDataset.compatibleTimeframes.includes(inspectTf)) {
      setInspectTf(selectedDataset.baseTimeframe);
    }
    setTablePage(0);
  }, [selectedDataset?.id]);

  // Keep symbol & marketType consistent when switching exchange
  const handleExchangeChange = (nextId: ExchangeId) => {
    setExchange(nextId);
    const info = exchanges.find((e) => e.id === nextId);
    if (info) {
      if (info.popularSymbols.length > 0) {
        setSymbol(info.popularSymbols[0]);
      }
      if (!info.supportedTimeframes.includes(timeframe)) {
        setTimeframe(info.supportedTimeframes[0]);
      }
      if (info.supportedMarketTypes?.length && !info.supportedMarketTypes.includes(marketType)) {
        setMarketType(info.supportedMarketTypes[0]);
      }
    }
  };

  // Compute time window & estimation (calendar-accurate for 1M)
  const { startMs, endMs, estimatedBars, estimatedBatches } = useMemo(() => {
    const now = Date.now();
    let s = now - 72 * 3_600_000;
    let e = now;
    if (rangePreset === 'custom') {
      const parsedS = Date.parse(customStart);
      const parsedE = Date.parse(customEnd);
      s = Number.isFinite(parsedS) ? parsedS : now - 72 * 3_600_000;
      e = Number.isFinite(parsedE) ? parsedE : now;
    } else {
      const preset = PRESET_RANGES.find((p) => p.id === rangePreset);
      if (preset) {
        s = now - preset.hours * 3_600_000;
        e = now;
      }
    }
    const bars =
      e > s
        ? Math.max(0, Math.ceil(diffInTimeframeBars(s, e, timeframe)))
        : Math.max(0, Math.ceil((e - s) / getTimeframeMs(timeframe)));
    const limit = currentExchange?.maxBatchSize ?? 1000;
    const batches = Math.max(1, Math.ceil(bars / limit));
    return { startMs: s, endMs: e, estimatedBars: bars, estimatedBatches: batches };
  }, [rangePreset, customStart, customEnd, timeframe, currentExchange]);

  // Compute incremental missing-range plan & local smaller-TF reuse suggestion
  useEffect(() => {
    const cleanSym = symbol.trim();
    if (!cleanSym || endMs <= startMs) {
      setIngestionPlan(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      fetchIngestionPlan({
        exchange,
        marketType,
        symbol: cleanSym,
        timeframe,
        startTime: startMs,
        endTime: endMs,
      })
        .then((plan) => {
          if (!cancelled) setIngestionPlan(plan);
        })
        .catch(() => {
          if (!cancelled) setIngestionPlan(null);
        });
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [exchange, marketType, symbol, timeframe, startMs, endMs, datasets.length]);

  // Fetch paginated candles for selected dataset
  useEffect(() => {
    if (!selectedDataset) {
      setTableRows([]);
      setTableTotal(0);
      return;
    }

    let cancelled = false;
    setTableLoading(true);
    setTableError(null);

    const parsedSearchMs = searchTime.trim() ? Date.parse(searchTime.trim()) : NaN;
    fetchDatasetCandles({
      datasetId: selectedDataset.id,
      timeframe: effectiveInspectTf,
      offset: tablePage * pageSize,
      limit: pageSize,
      order: tableOrder,
      startTime: Number.isFinite(parsedSearchMs) ? parsedSearchMs : undefined,
    })
      .then((res) => {
        if (cancelled) return;
        setTableRows(res.candles);
        setTableTotal(res.total);
      })
      .catch((err) => {
        if (!cancelled) {
          setTableError(err instanceof Error ? err.message : 'خطا در خواندن جدول کندل‌ها');
          setTableRows([]);
          setTableTotal(0);
        }
      })
      .finally(() => {
        if (!cancelled) setTableLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    selectedDataset?.id,
    selectedDataset?.version,
    effectiveInspectTf,
    tablePage,
    tableOrder,
    searchTime,
  ]);

  const handleSubmitIngestion = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setActionMsg(null);

    const cleanSym = symbol.trim();
    if (!cleanSym) {
      setFormError('لطفاً نماد معاملاتی را وارد کنید.');
      return;
    }
    if (endMs <= startMs) {
      setFormError('زمان پایان باید بعد از زمان شروع باشد.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await startIngestionJob({
        exchange,
        marketType,
        symbol: cleanSym,
        timeframe,
        startTime: startMs,
        endTime: endMs,
      });
      onSelectDataset(res.dataset.id);
      await onRefreshAll();
      setActionMsg(`دریافت تاریخچه ${res.dataset.symbol} (${marketType}) در تایم‌فریم ${timeframe} آغاز شد.`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'خطا در شروع دریافت');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleJobAction = async (jobId: string, action: 'pause' | 'resume' | 'cancel') => {
    try {
      if (action === 'pause') await pauseJob(jobId);
      if (action === 'resume') await resumeJob(jobId);
      if (action === 'cancel') await cancelJob(jobId);
      await onRefreshAll();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'خطا در اجرای عملیات');
    }
  };

  const handleFillGaps = async (datasetId: string) => {
    try {
      await fillDatasetGaps(datasetId);
      await onRefreshAll();
      setActionMsg('عملیات تکمیل بازه‌های ناقص آغاز شد.');
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'خطا در تکمیل شکاف‌ها');
    }
  };

  const handleDeleteDataset = async (datasetId: string) => {
    try {
      await deleteDatasetById(datasetId);
      setConfirmDeleteId(null);
      onDatasetDeleted?.(datasetId);
      await onRefreshAll();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'خطا در حذف مجموعه داده');
    }
  };

  const totalPages = Math.max(1, Math.ceil(tableTotal / pageSize));

  return (
    <div className="flex-1 overflow-y-auto bg-[#0b0f17] px-4 sm:px-6 py-5">
      <div className="max-w-[1600px] mx-auto grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Right Sidebar (RTL first column): Ingestion Form + Jobs Queue */}
        <aside className="xl:col-span-4 space-y-6">
          <section className="rounded-xl border border-slate-800 bg-[#111827] p-5">
            <div className="flex items-center justify-between gap-3 mb-4">
              <h2 className="text-base font-semibold text-slate-100">
                دریافت تاریخچه قیمت از صرافی
              </h2>
              {currentExchange && (
                <span className="text-xs text-slate-400 tabular-nums">
                  سقف دسته: {currentExchange.maxBatchSize.toLocaleString('en-US')}
                </span>
              )}
            </div>

            <form onSubmit={handleSubmitIngestion} className="space-y-4">
              <div>
                <label htmlFor="exchange-select" className="block text-xs font-medium text-slate-300 mb-1.5">
                  منبع داده (صرافی)
                </label>
                <select
                  id="exchange-select"
                  value={exchange}
                  onChange={(e) => handleExchangeChange(e.target.value as ExchangeId)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-sky-500"
                >
                  {exchanges.map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      {ex.name}
                    </option>
                  ))}
                </select>
                {currentExchange && (
                  <p className="mt-1.5 text-xs text-slate-400 leading-relaxed">
                    {currentExchange.description}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="symbol-input" className="block text-xs font-medium text-slate-300 mb-1.5">
                    نماد معاملاتی
                  </label>
                  <input
                    id="symbol-input"
                    type="text"
                    dir="ltr"
                    value={symbol}
                    onChange={(e) => setSymbol(e.target.value)}
                    placeholder="BTCUSDT"
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-sky-500"
                  />
                </div>

                <div>
                  <label htmlFor="market-type-select" className="block text-xs font-medium text-slate-300 mb-1.5">
                    نوع بازار
                  </label>
                  <select
                    id="market-type-select"
                    dir="ltr"
                    value={marketType}
                    onChange={(e) => setMarketType(e.target.value as MarketType)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-sky-500"
                  >
                    {(currentExchange?.supportedMarketTypes ?? ['spot']).map((mt) => (
                      <option key={mt} value={mt}>
                        {mt.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="base-tf-select" className="block text-xs font-medium text-slate-300 mb-1.5">
                    تایم‌فریم پایه
                  </label>
                  <select
                    id="base-tf-select"
                    dir="ltr"
                    value={timeframe}
                    onChange={(e) => setTimeframe(e.target.value as TimeframeId)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-sky-500"
                  >
                    {(currentExchange?.supportedTimeframes ?? ['5m', '15m', '1h']).map((tf) => (
                      <option key={tf} value={tf}>
                        {tf}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {currentExchange && (
                <div className="flex flex-wrap gap-1.5">
                  {currentExchange.popularSymbols.map((sym) => (
                    <button
                      key={sym}
                      type="button"
                      onClick={() => setSymbol(sym)}
                      dir="ltr"
                      className={`px-2.5 py-1 rounded-md text-xs font-mono-tabular transition-colors cursor-pointer ${
                        symbol.toUpperCase() === sym.toUpperCase()
                          ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                          : 'bg-slate-800/70 text-slate-300 hover:bg-slate-800 border border-slate-700/60'
                      }`}
                    >
                      {sym}
                    </button>
                  ))}
                </div>
              )}

              <div>
                <span className="block text-xs font-medium text-slate-300 mb-1.5">بازه زمانی دریافت</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {PRESET_RANGES.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => setRangePreset(preset.id)}
                      className={`px-2 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        rangePreset === preset.id
                          ? 'bg-sky-500 text-slate-950'
                          : 'bg-slate-800/80 text-slate-300 hover:bg-slate-700/80'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              {rangePreset === 'custom' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div>
                    <label htmlFor="custom-start" className="block text-xs text-slate-400 mb-1">
                      از تاریخ و زمان
                    </label>
                    <input
                      id="custom-start"
                      type="datetime-local"
                      dir="ltr"
                      value={customStart}
                      onChange={(e) => setCustomStart(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-sky-500"
                    />
                  </div>
                  <div>
                    <label htmlFor="custom-end" className="block text-xs text-slate-400 mb-1">
                      تا تاریخ و زمان
                    </label>
                    <input
                      id="custom-end"
                      type="datetime-local"
                      dir="ltr"
                      value={customEnd}
                      onChange={(e) => setCustomEnd(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-sky-500"
                    />
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between text-xs text-slate-400 border-t border-slate-800 pt-3">
                <span>تخمین تعداد کندل پایه:</span>
                <span className="font-mono-tabular text-slate-200">
                  {estimatedBars.toLocaleString('en-US')} کندل · {estimatedBatches.toLocaleString('en-US')} درخواست
                </span>
              </div>

              {ingestionPlan && (
                <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3 space-y-2 text-xs">
                  {ingestionPlan.reusedBarsCount > 0 || ingestionPlan.missingBarsCount === 0 ? (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-300">بهینه‌سازی دریافت افزایشی:</span>
                      <span className="font-mono-tabular text-emerald-300">
                        {ingestionPlan.reusedBarsCount.toLocaleString('en-US')} کندل ذخیره موجود ·{' '}
                        {ingestionPlan.missingBarsCount === 0
                          ? '۰ درخواست جدید'
                          : `${ingestionPlan.estimatedRequests} درخواست باقی‌مانده`}
                      </span>
                    </div>
                  ) : null}

                  {ingestionPlan.compatibleLocalBaseDataset && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-sky-200 bg-sky-500/10 border border-sky-500/25 rounded px-2.5 py-2">
                      <span>{ingestionPlan.compatibleLocalBaseDataset.note}</span>
                      <button
                        type="button"
                        onClick={() =>
                          onOpenInChart(ingestionPlan.compatibleLocalBaseDataset!.datasetId)
                        }
                        className="px-2 py-0.5 rounded bg-sky-500/25 hover:bg-sky-500/35 text-sky-100 font-medium cursor-pointer"
                      >
                        باز کردن در نمودار
                      </button>
                    </div>
                  )}

                  {ingestionPlan.alternativeSources.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-slate-400">
                        سایر منابع سازگار (در صورت محدودیت یا نیاز به سرعت بالاتر):
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {ingestionPlan.alternativeSources.map((alt) => (
                          <button
                            key={alt.exchangeId}
                            type="button"
                            onClick={() => handleExchangeChange(alt.exchangeId)}
                            className="px-2 py-1 rounded border border-slate-700 bg-slate-900 hover:border-sky-500/50 text-[11px] text-slate-200 cursor-pointer"
                          >
                            {alt.exchangeName} ({alt.normalizedSymbol})
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {systemStatus && !systemStatus.connectivity.online && exchange !== 'simulator' && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  <WifiOff className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    دسترسی اینترنت برقرار نیست. داده‌های ذخیره شده قبلی و شبیه‌ساز محلی بدون نیاز به اینترنت کار می‌کنند، اما دریافت جدید از صرافی نیازمند اتصال اینترنت است.
                  </span>
                </div>
              )}

              {formError && (
                <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {formError}
                </div>
              )}

              {actionMsg && (
                <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-300">
                  {actionMsg}
                </div>
              )}

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full flex items-center justify-center gap-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-60 px-4 py-2.5 text-sm font-semibold text-slate-950 transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                <span>{isSubmitting ? 'در حال ثبت درخواست...' : 'شروع دریافت پیوسته تاریخچه'}</span>
              </button>
            </form>
          </section>

          {/* Ingestion Jobs Queue */}
          <section className="rounded-xl border border-slate-800 bg-[#111827] p-5">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h2 className="text-base font-semibold text-slate-100">
                صف و وضعیت دریافت‌ها
              </h2>
              <button
                type="button"
                onClick={() => void onRefreshAll()}
                aria-label="به‌روزرسانی لیست عملیات"
                className="p-1.5 rounded-md text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            </div>

            {jobs.length === 0 ? (
              <p className="text-xs text-slate-400 py-4 text-center">
                هنوز عملیات دریافت فعالی ثبت نشده است.
              </p>
            ) : (
              <div className="space-y-3 max-h-[380px] overflow-y-auto pl-1">
                {jobs.slice(0, 8).map((job) => {
                  const statusLabel =
                    job.status === 'running'
                      ? 'در حال دریافت'
                      : job.status === 'completed'
                      ? 'تکمیل شده'
                      : job.status === 'paused'
                      ? 'متوقف موقت'
                      : job.status === 'failed'
                      ? 'خطا (قابل ادامه)'
                      : 'لغو شده';
                  const statusColor =
                    job.status === 'completed'
                      ? 'text-emerald-400'
                      : job.status === 'running'
                      ? 'text-sky-400'
                      : job.status === 'failed'
                      ? 'text-rose-400'
                      : 'text-amber-400';

                  return (
                    <div
                      key={job.id}
                      className="border-b border-slate-800/80 pb-3 last:border-b-0 last:pb-0 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs">
                          <span dir="ltr" className="font-mono-tabular font-semibold text-slate-100">
                            {job.symbol}
                          </span>
                          <span className="text-slate-500">·</span>
                          <span dir="ltr" className="font-mono-tabular text-sky-300 uppercase">
                            {job.marketType ?? 'spot'}
                          </span>
                          <span className="text-slate-500">·</span>
                          <span dir="ltr" className="font-mono-tabular text-slate-300">
                            {job.timeframe}
                          </span>
                          <span className="text-slate-500">·</span>
                          <span className="text-slate-400">{job.exchange}</span>
                        </div>
                        <span className={`text-xs font-medium ${statusColor}`}>{statusLabel}</span>
                      </div>

                      <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                        <div
                          className={`h-full transition-all duration-300 ${
                            job.status === 'failed'
                              ? 'bg-rose-500'
                              : job.status === 'completed'
                              ? 'bg-emerald-500'
                              : 'bg-sky-500'
                          }`}
                          style={{ width: `${job.progressPercent}%` }}
                        />
                      </div>

                      <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono-tabular">
                        <span>
                          {job.savedBars.toLocaleString('en-US')} ذخیره · {job.requestsSucceeded} موفق
                          {job.retriesCount > 0 ? ` · ${job.retriesCount} تلاش مجدد` : ''}
                        </span>
                        <span>{job.progressPercent}%</span>
                      </div>

                      {job.lastError && (
                        <p className="text-[11px] text-rose-300 bg-rose-500/10 rounded px-2 py-1">
                          {job.lastError}
                        </p>
                      )}

                      {job.logs.length > 0 && (
                        <p className="text-[11px] text-slate-400 truncate">
                          {job.logs[job.logs.length - 1].message}
                        </p>
                      )}

                      {(job.status === 'running' || job.status === 'paused' || job.status === 'failed') && (
                        <div className="flex items-center gap-2 pt-1">
                          {job.status === 'running' && (
                            <button
                              type="button"
                              onClick={() => void handleJobAction(job.id, 'pause')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                            >
                              <Pause className="w-3 h-3" />
                              <span>توقف موقت</span>
                            </button>
                          )}
                          {(job.status === 'paused' || job.status === 'failed') && (
                            <button
                              type="button"
                              onClick={() => void handleJobAction(job.id, 'resume')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-sky-500/20 hover:bg-sky-500/30 text-xs text-sky-300 cursor-pointer"
                            >
                              <Play className="w-3 h-3" />
                              <span>ادامه از نقطه توقف</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleJobAction(job.id, 'cancel')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 hover:bg-rose-500/20 text-xs text-slate-300 hover:text-rose-300 cursor-pointer"
                          >
                            <Square className="w-3 h-3" />
                            <span>لغو</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </aside>

        {/* Left Main Area: Stored Datasets + Inspector + Candle Table */}
        <main className="xl:col-span-8 space-y-6 min-w-0">
          {/* Stored Datasets Selector */}
          <section className="rounded-xl border border-slate-800 bg-[#111827] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  مجموعه داده‌های ذخیره‌شده
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  داده‌های پایه بدون وابستگی به تنظیمات نمایش نگهداری می‌شوند و برای نمودار و تایم‌فریم‌های بالاتر آماده مصرف هستند.
                </p>
              </div>
              <span className="text-xs text-slate-400 font-mono-tabular">
                {datasets.length} مجموعه داده
              </span>
            </div>

            {datasets.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-700 p-8 text-center">
                <p className="text-sm text-slate-300 mb-1">هنوز تاریخچه‌ای ذخیره نشده است.</p>
                <p className="text-xs text-slate-400">
                  از فرم سمت راست یک صرافی و نماد را انتخاب کرده و دریافت تاریخچه را آغاز کنید.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-[11px] text-slate-400">
                      <th className="py-2.5 px-2 font-medium">نماد و صرافی</th>
                      <th className="py-2.5 px-2 font-medium">تایم‌فریم</th>
                      <th className="py-2.5 px-2 font-medium">کندل‌ها</th>
                      <th className="py-2.5 px-2 font-medium">پوشش و سلامت</th>
                      <th className="py-2.5 px-2 font-medium">بازه زمانی موجود</th>
                      <th className="py-2.5 px-2 font-medium text-left">عملیات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-xs">
                    {datasets.map((ds) => {
                      const isSelected = selectedDataset?.id === ds.id;
                      const hasGaps = ds.gaps.length > 0;

                      return (
                        <tr
                          key={ds.id}
                          onClick={() => onSelectDataset(ds.id)}
                          className={`transition-colors cursor-pointer ${
                            isSelected ? 'bg-sky-500/10' : 'hover:bg-slate-800/40'
                          }`}
                        >
                          <td className="py-2.5 px-2 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span dir="ltr" className="font-mono-tabular font-semibold text-slate-100">
                                {ds.symbol}
                              </span>
                              <span dir="ltr" className="text-[10px] font-mono-tabular uppercase px-1.5 py-0.5 rounded bg-slate-800 text-sky-300">
                                {ds.marketType ?? 'spot'}
                              </span>
                              <span className="text-slate-500">·</span>
                              <span className="text-slate-400">{ds.exchange}</span>
                            </div>
                          </td>
                          <td className="py-2.5 px-2 whitespace-nowrap">
                            <span dir="ltr" className="font-mono-tabular text-sky-300">
                              {ds.baseTimeframe}
                            </span>
                          </td>
                          <td className="py-2.5 px-2 whitespace-nowrap font-mono-tabular text-slate-200">
                            {ds.candleCount.toLocaleString('en-US')}
                          </td>
                          <td className="py-2.5 px-2 whitespace-nowrap">
                            <div className="flex items-center gap-1">
                              {hasGaps ? (
                                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
                              ) : (
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                              )}
                              <span className="font-mono-tabular text-slate-200">
                                {ds.quality.coveragePercent}%
                              </span>
                              {hasGaps && (
                                <span className="text-amber-300">({ds.gaps.length} شکاف)</span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-2 font-mono-tabular text-[11px] text-slate-400 leading-tight" dir="ltr">
                            {ds.firstCandleTime ? (
                              <div className="whitespace-nowrap">
                                <div>{formatTimestamp(ds.firstCandleTime, displayTz)} →</div>
                                <div>{formatTimestamp(ds.lastCandleTime ?? ds.firstCandleTime, displayTz)}</div>
                              </div>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td
                            className="py-2.5 px-2 whitespace-nowrap text-left"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => onOpenInChart(ds.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 font-medium cursor-pointer"
                              >
                                <LineChart className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>نمودار</span>
                              </button>

                              <a
                                href={getDatasetExportUrl(ds.id)}
                                download
                                title="خروجی بسته داده (.cvdata.json)"
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-700 bg-[#0b0f17] hover:bg-slate-800 text-slate-300 text-xs"
                              >
                                <Download className="w-3 h-3" aria-hidden="true" />
                                <span>خروجی</span>
                              </a>

                              {confirmDeleteId === ds.id ? (
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteDataset(ds.id)}
                                  className="px-2 py-1 rounded-md bg-rose-500 text-white text-xs font-medium cursor-pointer"
                                >
                                  تأیید حذف
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  aria-label={`حذف ${ds.symbol}`}
                                  onClick={() => setConfirmDeleteId(ds.id)}
                                  className="p-1.5 rounded-md text-slate-400 hover:text-rose-400 hover:bg-slate-800 cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Selected Dataset Detailed Inspector */}
          {selectedDataset && (
            <section className="rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <div className="flex items-center gap-2.5">
                    <h3 dir="ltr" className="text-lg font-bold font-mono-tabular text-slate-100">
                      {selectedDataset.symbol}
                    </h3>
                    <span dir="ltr" className="text-xs font-mono-tabular uppercase px-2 py-0.5 rounded bg-slate-800 text-sky-300">
                      {selectedDataset.marketType ?? 'spot'}
                    </span>
                    <span className="text-slate-500">·</span>
                    <span className="text-sm text-slate-300">{selectedDataset.exchange}</span>
                    <span className="text-slate-500">·</span>
                    <span dir="ltr" className="text-sm font-mono-tabular text-sky-400">
                      Base {selectedDataset.baseTimeframe}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 mt-1">
                    تایم‌فریم‌های قابل تولید از داده پایه:{' '}
                    <span dir="ltr" className="font-mono-tabular text-slate-200">
                      {selectedDataset.compatibleTimeframes.join(' · ')}
                    </span>
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <select
                    aria-label="منطقه زمانی جدول"
                    value={displayTz}
                    onChange={(e) => setDisplayTz(e.target.value as DisplayTimezone)}
                    className="rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    <option value="UTC">زمان UTC</option>
                    <option value="Asia/Tehran">تهران (IRST)</option>
                    <option value="Local">محلی مرورگر</option>
                  </select>

                  <a
                    href={getDatasetExportUrl(selectedDataset.id)}
                    download
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0b0f17] hover:bg-slate-800 text-xs text-slate-200"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>خروجی (.cvdata.json)</span>
                  </a>

                  <button
                    type="button"
                    onClick={() => onOpenInChart(selectedDataset.id)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-xs font-semibold text-slate-950 cursor-pointer"
                  >
                    <LineChart className="w-4 h-4" />
                    <span>باز کردن نمودار</span>
                  </button>
                </div>
              </div>

              {/* 4-column KPI Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 border-b border-slate-800 pb-4">
                <div>
                  <div className="text-xs text-slate-400">تعداد کندل پایه</div>
                  <div className="text-lg font-semibold font-mono-tabular text-slate-100 mt-1">
                    {selectedDataset.quality.totalCandles.toLocaleString('en-US')}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-400">درصد پوشش زمانی</div>
                  <div className="text-lg font-semibold font-mono-tabular text-emerald-400 mt-1">
                    {selectedDataset.quality.coveragePercent}%
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-400">کندل کامل / در حال تشکیل</div>
                  <div className="text-lg font-semibold font-mono-tabular text-slate-100 mt-1">
                    {selectedDataset.quality.completeCandles.toLocaleString('en-US')} /{' '}
                    {selectedDataset.quality.formingCandles}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-400">تکرار حذف‌شده / شکاف</div>
                  <div className="text-lg font-semibold font-mono-tabular text-slate-100 mt-1">
                    {selectedDataset.quality.duplicateCandlesRemoved} / {selectedDataset.gaps.length}
                  </div>
                </div>
              </div>

              {selectedDataset.quality.dataTier && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-slate-400">سطح داده پژوهشی:</span>
                  <span
                    className={`px-2 py-0.5 rounded font-mono ${
                      selectedDataset.quality.dataTier === 'orderflow_native'
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/35'
                        : selectedDataset.quality.dataTier === 'synthetic_test'
                        ? 'bg-amber-500/15 text-amber-300 border border-amber-500/35'
                        : 'bg-slate-700/70 text-slate-200 border border-slate-600/70'
                    }`}
                  >
                    {selectedDataset.quality.dataTier}
                  </span>
                  {selectedDataset.quality.supplementaryFields && (
                    <span className="text-slate-400 tabular-nums">
                      · quoteVolume: {selectedDataset.quality.supplementaryFields.quoteVolume.status} (
                      {selectedDataset.quality.supplementaryFields.quoteVolume.coveragePercent}%) · takerBuyQuote:{' '}
                      {selectedDataset.quality.supplementaryFields.takerBuyQuoteVolume.status} (
                      {selectedDataset.quality.supplementaryFields.takerBuyQuoteVolume.coveragePercent}%) · tradesCount:{' '}
                      {selectedDataset.quality.supplementaryFields.tradesCount.status}
                    </span>
                  )}
                </div>
              )}

              {/* Gap Analysis Section */}
              {selectedDataset.gaps.length > 0 && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-medium text-amber-300">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>
                        تشخیص {selectedDataset.gaps.length} شکاف زمانی ({selectedDataset.quality.totalMissingBars.toLocaleString('en-US')} کندل مفقود)
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleFillGaps(selectedDataset.id)}
                      className="px-3 py-1 rounded-md bg-amber-500/20 hover:bg-amber-500/30 text-xs font-medium text-amber-200 cursor-pointer"
                    >
                      تلاش برای تکمیل بازه‌های ناقص
                    </button>
                  </div>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto">
                    {selectedDataset.gaps.map((g) => (
                      <div
                        key={g.id}
                        className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300 border-t border-amber-500/15 pt-1.5"
                      >
                        <span>
                          {g.classification === 'market_closed_or_illiquid'
                            ? 'احتمال نبود معامله / توقف بازار'
                            : g.classification === 'api_gap'
                            ? 'شکاف داده / خطای API'
                            : 'محدوده مرزی ناقص'}{' '}
                          — {g.note}
                        </span>
                        <span dir="ltr" className="font-mono-tabular text-amber-200">
                          {formatTimestamp(g.startTime, displayTz)} → {formatTimestamp(g.endTime, displayTz)} ({g.missingBars} bars)
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Candle Data Table Controls */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor="inspect-tf-select" className="text-xs text-slate-400">
                    پیش‌نمایش در تایم‌فریم:
                  </label>
                  <select
                    id="inspect-tf-select"
                    dir="ltr"
                    value={effectiveInspectTf}
                    onChange={(e) => {
                      setInspectTf(e.target.value as TimeframeId);
                      setTablePage(0);
                    }}
                    className="rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
                  >
                    {selectedDataset.compatibleTimeframes.map((tf) => (
                      <option key={tf} value={tf}>
                        {tf}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={() => {
                      setTableOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'));
                      setTablePage(0);
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-700 bg-[#0b0f17] text-xs text-slate-300 hover:text-slate-100 cursor-pointer"
                  >
                    <ArrowDownUp className="w-3.5 h-3.5" />
                    <span>{tableOrder === 'desc' ? 'جدیدترین ابتدا' : 'قدیمی‌ترین ابتدا'}</span>
                  </button>
                </div>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    dir="ltr"
                    aria-label="جستجو بر اساس تاریخ"
                    value={searchTime}
                    onChange={(e) => {
                      setSearchTime(e.target.value);
                      setTablePage(0);
                    }}
                    placeholder="From date (2026-12-08)"
                    className="w-56 rounded-lg border border-slate-700 bg-[#0b0f17] pl-8 pr-3 py-1.5 text-xs font-mono-tabular text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
                  />
                </div>
              </div>

              {/* Candle Data Table */}
              <div className="overflow-x-auto border border-slate-800 rounded-lg">
                <table className="w-full text-left border-collapse" dir="ltr">
                  <thead>
                    <tr className="bg-[#0b0f17] border-b border-slate-800 text-[11px] text-slate-400">
                      <th className="py-2 px-3 font-medium">Open Time ({displayTz})</th>
                      <th className="py-2 px-3 font-medium text-right">Open</th>
                      <th className="py-2 px-3 font-medium text-right">High</th>
                      <th className="py-2 px-3 font-medium text-right">Low</th>
                      <th className="py-2 px-3 font-medium text-right">Close</th>
                      <th className="py-2 px-3 font-medium text-right">Volume</th>
                      <th className="py-2 px-3 font-medium text-right">Trades</th>
                      <th className="py-2 px-3 font-medium text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 text-xs font-mono-tabular">
                    {tableLoading ? (
                      <tr>
                        <td colSpan={8} className="py-6 text-center text-slate-400">
                          در حال بارگذاری کندل‌ها...
                        </td>
                      </tr>
                    ) : tableError ? (
                      <tr>
                        <td colSpan={8} className="py-6 text-center text-rose-300">
                          {tableError}
                        </td>
                      </tr>
                    ) : tableRows.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-6 text-center text-slate-400">
                          رکوردی یافت نشد.
                        </td>
                      </tr>
                    ) : (
                      tableRows.map((c) => {
                        const bullish = c.close >= c.open;
                        return (
                          <tr key={c.openTime} className="hover:bg-slate-800/35">
                            <td className="py-2 px-3 text-slate-300 whitespace-nowrap">
                              {formatTimestamp(c.openTime, displayTz)}
                            </td>
                            <td className="py-2 px-3 text-right text-slate-200">
                              {formatPrice(c.open)}
                            </td>
                            <td className="py-2 px-3 text-right text-slate-200">
                              {formatPrice(c.high)}
                            </td>
                            <td className="py-2 px-3 text-right text-slate-200">
                              {formatPrice(c.low)}
                            </td>
                            <td
                              className={`py-2 px-3 text-right font-medium ${
                                bullish ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {formatPrice(c.close)}
                            </td>
                            <td className="py-2 px-3 text-right text-slate-300">
                              {c.volume.toLocaleString('en-US', { maximumFractionDigits: 4 })}
                            </td>
                            <td className="py-2 px-3 text-right text-slate-400">
                              {c.tradesCount !== undefined && c.tradesCount !== null
                                ? c.tradesCount.toLocaleString('en-US')
                                : '—'}
                            </td>
                            <td className="py-2 px-3 text-right whitespace-nowrap">
                              {c.status === 'complete' ? (
                                <span className="text-emerald-400">Complete</span>
                              ) : c.status === 'forming' ? (
                                <span className="inline-flex items-center gap-1 text-sky-400">
                                  <Clock className="w-3 h-3" />
                                  Forming ({c.sourceBarsCount}/{c.expectedBarsCount})
                                </span>
                              ) : (
                                <span className="text-amber-400">
                                  Incomplete ({c.sourceBarsCount}/{c.expectedBarsCount})
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Pagination Footer */}
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="font-mono-tabular">
                  مجموع: {tableTotal.toLocaleString('en-US')} کندل · صفحه {tablePage + 1} از {totalPages}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={tablePage === 0}
                    onClick={() => setTablePage((p) => Math.max(0, p - 1))}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 bg-[#0b0f17] text-slate-300 disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                    <span>قبلی</span>
                  </button>
                  <button
                    type="button"
                    disabled={tablePage + 1 >= totalPages}
                    onClick={() => setTablePage((p) => Math.min(totalPages - 1, p + 1))}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 bg-[#0b0f17] text-slate-300 disabled:opacity-40 cursor-pointer"
                  >
                    <span>بعدی</span>
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </section>
          )}
        </main>

        <OfflineBackupPanel
          systemStatus={systemStatus}
          onRefreshConnectivity={async () => {
            if (onRefreshConnectivity) await onRefreshConnectivity();
          }}
          onBackupOrImportCompleted={async () => {
            if (onBackupOrImportCompleted) {
              await onBackupOrImportCompleted();
            } else {
              await onRefreshAll();
            }
          }}
        />
      </div>
    </div>
  );
}
