import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  Download,
  ExternalLink,
  Focus,
  Search,
} from 'lucide-react';
import { formatPrice, formatTimestamp } from '../../core/coordinates';
import type { DisplayTimezone } from '../../types/market';
import type {
  CycleEndReason,
  StrategyBacktestResult,
  StrategyCycle,
  StrategyTrade,
} from '../../types/strategy';

interface StrategyCyclesTableProps {
  result: StrategyBacktestResult;
  timezone?: DisplayTimezone;
  selectedCycleId?: string | null;
  onFocusCycleInPreview: (cycle: StrategyCycle) => void;
  onOpenCycleInMainChart: (cycle: StrategyCycle) => void;
}

const CYCLE_REASON_LABELS: Record<CycleEndReason, string> = {
  tp_hit: 'حد سود (TP)',
  sl_3_failed: '۳ حد ضرر (3×SL)',
  time_expired: 'اتمام مهلت ۲×L',
  reversed_by_cycle: 'معکوس با چرخه جدید',
  open_at_end: 'باز در انتهای داده',
  no_next_bar: 'نبود کندل بعدی',
};

const TRADE_EXIT_LABELS: Record<StrategyTrade['exitReason'], string> = {
  tp: 'TP',
  sl: 'SL',
  reversed_by_cycle: 'REV',
  open: 'OPEN',
};

export function StrategyCyclesTable({
  result,
  timezone = 'UTC',
  selectedCycleId = null,
  onFocusCycleInPreview,
  onOpenCycleInMainChart,
}: StrategyCyclesTableProps) {
  const [viewMode, setViewMode] = useState<'cycles' | 'trades'>('cycles');
  const [searchQuery, setSearchQuery] = useState('');
  const [directionFilter, setDirectionFilter] = useState<'all' | 'bullish' | 'bearish'>('all');
  const [classFilter, setClassFilter] = useState<'all' | 'A' | 'B' | 'C'>('all');
  const [reasonFilter, setReasonFilter] = useState<'all' | CycleEndReason>('all');
  const [outcomeFilter, setOutcomeFilter] = useState<'all' | 'profit' | 'loss'>('all');
  const [expandedCycleIds, setExpandedCycleIds] = useState<Record<string, boolean>>({});

  const filteredCycles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return result.cycles.filter((c) => {
      if (directionFilter !== 'all' && c.trend.direction !== directionFilter) return false;
      if (classFilter !== 'all' && c.endCandleClass !== classFilter) return false;
      if (reasonFilter !== 'all' && c.endReason !== reasonFilter) return false;
      if (outcomeFilter === 'profit' && c.totalNetPnl <= 0) return false;
      if (outcomeFilter === 'loss' && c.totalNetPnl >= 0) return false;
      if (q) {
        const matchNum = String(c.cycleNumber).includes(q) || `t${c.cycleNumber}`.includes(q);
        const matchTime = formatTimestamp(c.trend.startTimeMs, timezone).toLowerCase().includes(q);
        if (!matchNum && !matchTime) return false;
      }
      return true;
    });
  }, [result.cycles, directionFilter, classFilter, reasonFilter, outcomeFilter, searchQuery, timezone]);

  const filteredTrades = useMemo(() => {
    const allowedCycleIds = new Set(filteredCycles.map((c) => c.id));
    return result.trades.filter((t) => allowedCycleIds.has(t.cycleId));
  }, [result.trades, filteredCycles]);

  const toggleExpand = (id: string) => {
    setExpandedCycleIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleExportCsv = () => {
    const rows: string[] = [];
    if (viewMode === 'trades') {
      rows.push(
        [
          'TradeID',
          'CycleNumber',
          'Position',
          'Direction',
          'CandleClass',
          'SignalTimeUTC',
          'EntryTimeUTC',
          'EntryPrice',
          'Qty',
          'EquityAtDecision',
          'TP',
          'SL',
          'ExitTimeUTC',
          'ExitPrice',
          'ExitReason',
          'NetPnL',
          'Commission',
          'HoldingBars',
        ].join(',')
      );
      for (const t of filteredTrades) {
        rows.push(
          [
            t.id,
            t.cycleNumber,
            `P${t.positionNumber}`,
            t.direction,
            t.signalCandleClass,
            new Date(t.signalTimeMs).toISOString(),
            new Date(t.entryTimeMs).toISOString(),
            t.entryPrice,
            t.qty,
            t.equityAtDecision.toFixed(2),
            t.tpPrice,
            t.slPrice,
            t.exitTimeMs ? new Date(t.exitTimeMs).toISOString() : '',
            t.exitPrice ?? '',
            t.exitReason,
            t.netPnl.toFixed(4),
            t.commissionPaid.toFixed(4),
            t.holdingBars,
          ].join(',')
        );
      }
    } else {
      rows.push(
        [
          'CycleNumber',
          'Direction',
          'StartTimeUTC',
          'EndTimeUTC',
          'L',
          'R',
          'D_Pct',
          'EndClass',
          'PositionsOpened',
          'EndReason',
          'TotalNetPnL',
        ].join(',')
      );
      for (const c of filteredCycles) {
        rows.push(
          [
            `T${c.cycleNumber}`,
            c.trend.direction,
            new Date(c.trend.startTimeMs).toISOString(),
            new Date(c.trend.endTimeMs).toISOString(),
            c.L,
            c.R,
            c.D.toFixed(4),
            c.endCandleClass,
            c.positionsOpened,
            c.endReason,
            c.totalNetPnl.toFixed(4),
          ].join(',')
        );
      }
    }

    const blob = new Blob(['\uFEFF' + rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${result.symbol}_${result.timeframe}_${viewMode}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-3">
      {/* Filter & Controls Toolbar */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center bg-[#0b0f17] border border-slate-800 rounded-lg p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setViewMode('cycles')}
              className={`px-3 py-1 rounded cursor-pointer ${
                viewMode === 'cycles' ? 'bg-sky-500 text-slate-950 font-semibold' : 'text-slate-300'
              }`}
            >
              چرخه‌ها ({filteredCycles.length})
            </button>
            <button
              type="button"
              onClick={() => setViewMode('trades')}
              className={`px-3 py-1 rounded cursor-pointer ${
                viewMode === 'trades' ? 'bg-sky-500 text-slate-950 font-semibold' : 'text-slate-300'
              }`}
            >
              معاملات ({filteredTrades.length})
            </button>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute right-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="جست‌وجو (#T یا تاریخ)..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-40 rounded-lg border border-slate-700 bg-[#0b0f17] pr-8 pl-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
            />
          </div>

          <select
            aria-label="فیلتر جهت روند"
            value={directionFilter}
            onChange={(e) => setDirectionFilter(e.target.value as 'all' | 'bullish' | 'bearish')}
            className="rounded-lg border border-slate-700 bg-[#0b0f17] px-2 py-1 text-xs text-slate-200"
          >
            <option value="all">همه جهت‌ها</option>
            <option value="bullish">روند صعودی</option>
            <option value="bearish">روند نزولی</option>
          </select>

          <select
            aria-label="فیلتر کلاس کندل"
            value={classFilter}
            onChange={(e) => setClassFilter(e.target.value as 'all' | 'A' | 'B' | 'C')}
            className="rounded-lg border border-slate-700 bg-[#0b0f17] px-2 py-1 text-xs text-slate-200"
          >
            <option value="all">همه کلاس‌ها</option>
            <option value="A">کلاس A</option>
            <option value="B">کلاس B</option>
            <option value="C">کلاس C</option>
          </select>

          <select
            aria-label="فیلتر نتیجه چرخه"
            value={reasonFilter}
            onChange={(e) => setReasonFilter(e.target.value as 'all' | CycleEndReason)}
            className="rounded-lg border border-slate-700 bg-[#0b0f17] px-2 py-1 text-xs text-slate-200"
          >
            <option value="all">همه وضعیت‌ها</option>
            <option value="tp_hit">حد سود (TP)</option>
            <option value="sl_3_failed">۳ حد ضرر (3×SL)</option>
            <option value="time_expired">اتمام مهلت ۲×L</option>
            <option value="reversed_by_cycle">معکوس با چرخه جدید</option>
            <option value="open_at_end">باز در انتها</option>
          </select>

          <select
            aria-label="فیلتر سود یا زیان"
            value={outcomeFilter}
            onChange={(e) => setOutcomeFilter(e.target.value as 'all' | 'profit' | 'loss')}
            className="rounded-lg border border-slate-700 bg-[#0b0f17] px-2 py-1 text-xs text-slate-200"
          >
            <option value="all">سود و زیان</option>
            <option value="profit">فقط سودده</option>
            <option value="loss">فقط زیان‌ده</option>
          </select>
        </div>

        <button
          type="button"
          onClick={handleExportCsv}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0b0f17] hover:border-sky-500/60 text-xs text-slate-200 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5 text-sky-400" />
          <span>خروجی CSV</span>
        </button>
      </div>

      {/* Table Body */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] overflow-x-auto">
        {viewMode === 'cycles' ? (
          <table className="w-full text-right border-collapse min-w-[820px]">
            <thead>
              <tr className="text-[11px] text-slate-400 bg-[#0b0f17]/80 border-b border-slate-800">
                <th className="px-3 py-2.5 font-medium">چرخه</th>
                <th className="px-3 py-2.5 font-medium">جهت روند</th>
                <th className="px-3 py-2.5 font-medium text-left">زمان شروع تا پایان</th>
                <th className="px-3 py-2.5 font-medium text-left">طول L</th>
                <th className="px-3 py-2.5 font-medium text-left">نوسان D% / R</th>
                <th className="px-3 py-2.5 font-medium text-center">کلاس کندل</th>
                <th className="px-3 py-2.5 font-medium text-center">پوزیشن‌ها</th>
                <th className="px-3 py-2.5 font-medium">پایان چرخه</th>
                <th className="px-3 py-2.5 font-medium text-left">PnL خالص</th>
                <th className="px-3 py-2.5 font-medium text-left">مشاهده روی نمودار</th>
              </tr>
            </thead>
            <tbody>
              {filteredCycles.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-8 text-center text-xs text-slate-400">
                    هیچ چرخه‌ای با فیلترهای انتخاب‌شده یافت نشد.
                  </td>
                </tr>
              ) : (
                filteredCycles.map((cycle) => {
                  const isExpanded = Boolean(expandedCycleIds[cycle.id]);
                  const isSelected = selectedCycleId === cycle.id;
                  return (
                    <React.Fragment key={cycle.id}>
                      <tr
                        onClick={() => toggleExpand(cycle.id)}
                        className={`border-t border-slate-800/70 cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-sky-500/10'
                            : 'hover:bg-slate-800/35'
                        }`}
                      >
                        <td className="px-3 py-2 text-xs font-mono-tabular font-bold text-slate-100">
                          <span className="inline-flex items-center gap-1.5">
                            {isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5 text-sky-400" />
                            ) : (
                              <ChevronLeft className="w-3.5 h-3.5 text-slate-500" />
                            )}
                            <span dir="ltr">#T{cycle.cycleNumber}</span>
                          </span>
                        </td>
                        <td className="px-3 py-2 text-xs">
                          <span
                            className={`font-semibold ${
                              cycle.trend.direction === 'bullish'
                                ? 'text-emerald-400'
                                : 'text-rose-400'
                            }`}
                          >
                            {cycle.trend.direction === 'bullish' ? 'صعودی ↑' : 'نزولی ↓'}
                          </span>
                        </td>
                        <td
                          dir="ltr"
                          className="px-3 py-2 text-[11px] font-mono-tabular text-slate-300 text-left whitespace-nowrap"
                        >
                          {formatTimestamp(cycle.trend.startTimeMs, timezone)} →{' '}
                          {formatTimestamp(cycle.trend.endTimeMs, timezone)}
                        </td>
                        <td dir="ltr" className="px-3 py-2 text-xs font-mono-tabular text-slate-200 text-left">
                          {cycle.L}
                        </td>
                        <td dir="ltr" className="px-3 py-2 text-xs font-mono-tabular text-slate-300 text-left">
                          {cycle.D.toFixed(2)}% · {formatPrice(cycle.R)}
                        </td>
                        <td className="px-3 py-2 text-xs font-mono-tabular font-bold text-center">
                          <span
                            className={
                              cycle.endCandleClass === 'A'
                                ? 'text-amber-300'
                                : cycle.endCandleClass === 'B'
                                  ? 'text-sky-300'
                                  : 'text-slate-300'
                            }
                          >
                            {cycle.endCandleClass}
                          </span>
                        </td>
                        <td dir="ltr" className="px-3 py-2 text-xs font-mono-tabular text-slate-200 text-center">
                          {cycle.positionsOpened} / 3
                        </td>
                        <td className="px-3 py-2 text-xs">
                          <span
                            className={
                              cycle.endReason === 'tp_hit'
                                ? 'text-emerald-400'
                                : cycle.endReason === 'sl_3_failed'
                                  ? 'text-rose-400'
                                  : cycle.endReason === 'reversed_by_cycle'
                                    ? 'text-purple-300'
                                    : 'text-amber-300'
                            }
                          >
                            {CYCLE_REASON_LABELS[cycle.endReason]}
                          </span>
                        </td>
                        <td
                          dir="ltr"
                          className={`px-3 py-2 text-xs font-mono-tabular font-semibold text-left ${
                            cycle.totalNetPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {cycle.totalNetPnl >= 0 ? '+' : '-'}$
                          {Math.abs(cycle.totalNetPnl).toFixed(2)}
                        </td>
                        <td className="px-3 py-2 text-left">
                          <div
                            className="inline-flex items-center gap-1"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              title="نمایش در نمودار همین بخش"
                              onClick={() => onFocusCycleInPreview(cycle)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-[#0b0f17] hover:border-sky-500 text-[11px] text-sky-300 cursor-pointer"
                            >
                              <Focus className="w-3 h-3" />
                              <span>نمای نزدیک</span>
                            </button>
                            <button
                              type="button"
                              title="باز کردن روی نمودار اصلی تمام‌صفحه"
                              onClick={() => onOpenCycleInMainChart(cycle)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-[#0b0f17] hover:border-emerald-500 text-[11px] text-emerald-300 cursor-pointer"
                            >
                              <ExternalLink className="w-3 h-3" />
                              <span>نمودار اصلی</span>
                            </button>
                          </div>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-[#0b0f17]/80 border-t border-slate-800/60">
                          <td colSpan={10} className="px-5 py-3 space-y-2.5">
                            <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-400">
                              <span>
                                حد ۲۵٪ دامنه R:{' '}
                                <strong dir="ltr" className="font-mono-tabular text-slate-200">
                                  {formatPrice(cycle.threshold25)}
                                </strong>
                              </span>
                              <span>
                                پنجره مجاز ۲×L:{' '}
                                <strong className="font-mono-tabular text-slate-200">
                                  {cycle.windowBarsAllowed} کندل (ایندکس {cycle.windowStartBarIdx} تا{' '}
                                  {cycle.windowEndBarIdx})
                                </strong>
                              </span>
                              <span>
                                سقف/کف روند:{' '}
                                <strong dir="ltr" className="font-mono-tabular text-slate-200">
                                  {formatPrice(cycle.trend.minPrice)} .. {formatPrice(cycle.trend.maxPrice)}
                                </strong>
                              </span>
                            </div>

                            {cycle.trades.length === 0 ? (
                              <div className="text-xs text-amber-300">
                                هیچ پوزیشنی برای این چرخه ثبت نشده است ({CYCLE_REASON_LABELS[cycle.endReason]}).
                              </div>
                            ) : (
                              <div className="rounded-lg border border-slate-800 overflow-x-auto">
                                <table className="w-full text-right border-collapse">
                                  <thead>
                                    <tr className="text-[10px] text-slate-400 bg-[#111827]">
                                      <th className="px-2.5 py-1.5">پله</th>
                                      <th className="px-2.5 py-1.5">کلاس تصمیم</th>
                                      <th className="px-2.5 py-1.5">جهت</th>
                                      <th className="px-2.5 py-1.5 text-left">زمان ورود</th>
                                      <th className="px-2.5 py-1.5 text-left">قیمت ورود</th>
                                      <th className="px-2.5 py-1.5 text-left">حجم</th>
                                      <th className="px-2.5 py-1.5 text-left">Equity تصمیم</th>
                                      <th className="px-2.5 py-1.5 text-left">TP / SL</th>
                                      <th className="px-2.5 py-1.5 text-left">قیمت خروج</th>
                                      <th className="px-2.5 py-1.5 text-center">وضعیت</th>
                                      <th className="px-2.5 py-1.5 text-left">PnL خالص</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {cycle.trades.map((t) => (
                                      <tr key={t.id} className="border-t border-slate-800/60 text-[11px]">
                                        <td className="px-2.5 py-1.5 font-mono-tabular font-bold text-slate-200">
                                          P{t.positionNumber}
                                        </td>
                                        <td className="px-2.5 py-1.5 font-mono-tabular text-amber-300">
                                          {t.signalCandleClass}
                                        </td>
                                        <td
                                          className={`px-2.5 py-1.5 font-semibold ${
                                            t.direction === 'long' ? 'text-emerald-400' : 'text-rose-400'
                                          }`}
                                        >
                                          {t.direction === 'long' ? 'Long' : 'Short'}
                                        </td>
                                        <td dir="ltr" className="px-2.5 py-1.5 font-mono-tabular text-slate-300 text-left">
                                          {formatTimestamp(t.entryTimeMs, timezone)}
                                        </td>
                                        <td dir="ltr" className="px-2.5 py-1.5 font-mono-tabular text-slate-100 text-left">
                                          {formatPrice(t.entryPrice)}
                                        </td>
                                        <td dir="ltr" className="px-2.5 py-1.5 font-mono-tabular text-slate-300 text-left">
                                          {t.qty} ({t.sizePct}%)
                                        </td>
                                        <td dir="ltr" className="px-2.5 py-1.5 font-mono-tabular text-slate-300 text-left">
                                          ${t.equityAtDecision.toFixed(2)}
                                        </td>
                                        <td dir="ltr" className="px-2.5 py-1.5 font-mono-tabular text-slate-300 text-left">
                                          {formatPrice(t.tpPrice)} / {formatPrice(t.slPrice)}
                                        </td>
                                        <td dir="ltr" className="px-2.5 py-1.5 font-mono-tabular text-slate-200 text-left">
                                          {t.exitPrice !== undefined ? formatPrice(t.exitPrice) : '—'}
                                        </td>
                                        <td className="px-2.5 py-1.5 font-mono-tabular text-center">
                                          <span
                                            className={
                                              t.exitReason === 'tp'
                                                ? 'text-emerald-400 font-semibold'
                                                : t.exitReason === 'sl'
                                                  ? 'text-rose-400 font-semibold'
                                                  : 'text-amber-300'
                                            }
                                          >
                                            {TRADE_EXIT_LABELS[t.exitReason]}
                                          </span>
                                        </td>
                                        <td
                                          dir="ltr"
                                          className={`px-2.5 py-1.5 font-mono-tabular font-semibold text-left ${
                                            t.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                          }`}
                                        >
                                          {t.netPnl >= 0 ? '+' : '-'}${Math.abs(t.netPnl).toFixed(2)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        ) : (
          <table className="w-full text-right border-collapse min-w-[880px]">
            <thead>
              <tr className="text-[11px] text-slate-400 bg-[#0b0f17]/80 border-b border-slate-800">
                <th className="px-3 py-2.5 font-medium">چرخه / پله</th>
                <th className="px-3 py-2.5 font-medium">کلاس</th>
                <th className="px-3 py-2.5 font-medium">جهت</th>
                <th className="px-3 py-2.5 font-medium text-left">زمان ورود</th>
                <th className="px-3 py-2.5 font-medium text-left">قیمت ورود</th>
                <th className="px-3 py-2.5 font-medium text-left">TP / SL</th>
                <th className="px-3 py-2.5 font-medium text-left">زمان خروج</th>
                <th className="px-3 py-2.5 font-medium text-left">قیمت خروج</th>
                <th className="px-3 py-2.5 font-medium text-center">خروج</th>
                <th className="px-3 py-2.5 font-medium text-left">PnL خالص</th>
              </tr>
            </thead>
            <tbody>
              {filteredTrades.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-8 text-center text-xs text-slate-400">
                    هیچ معامله‌ای با فیلترهای انتخاب‌شده یافت نشد.
                  </td>
                </tr>
              ) : (
                filteredTrades.map((t) => (
                  <tr key={t.id} className="border-t border-slate-800/70 hover:bg-slate-800/30 text-xs">
                    <td dir="ltr" className="px-3 py-2 font-mono-tabular font-semibold text-slate-200 text-right">
                      #T{t.cycleNumber} · P{t.positionNumber}
                    </td>
                    <td className="px-3 py-2 font-mono-tabular text-amber-300">{t.signalCandleClass}</td>
                    <td className={`px-3 py-2 font-semibold ${t.direction === 'long' ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {t.direction === 'long' ? 'Long' : 'Short'}
                    </td>
                    <td dir="ltr" className="px-3 py-2 text-[11px] font-mono-tabular text-slate-300 text-left">
                      {formatTimestamp(t.entryTimeMs, timezone)}
                    </td>
                    <td dir="ltr" className="px-3 py-2 font-mono-tabular text-slate-100 text-left">
                      {formatPrice(t.entryPrice)}
                    </td>
                    <td dir="ltr" className="px-3 py-2 text-[11px] font-mono-tabular text-slate-300 text-left">
                      {formatPrice(t.tpPrice)} / {formatPrice(t.slPrice)}
                    </td>
                    <td dir="ltr" className="px-3 py-2 text-[11px] font-mono-tabular text-slate-400 text-left">
                      {t.exitTimeMs ? formatTimestamp(t.exitTimeMs, timezone) : '—'}
                    </td>
                    <td dir="ltr" className="px-3 py-2 font-mono-tabular text-slate-200 text-left">
                      {t.exitPrice !== undefined ? formatPrice(t.exitPrice) : '—'}
                    </td>
                    <td className="px-3 py-2 font-mono-tabular text-center">
                      <span
                        className={
                          t.exitReason === 'tp'
                            ? 'text-emerald-400 font-semibold'
                            : t.exitReason === 'sl'
                              ? 'text-rose-400 font-semibold'
                              : 'text-amber-300'
                        }
                      >
                        {TRADE_EXIT_LABELS[t.exitReason]}
                      </span>
                    </td>
                    <td
                      dir="ltr"
                      className={`px-3 py-2 font-mono-tabular font-semibold text-left ${
                        t.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {t.netPnl >= 0 ? '+' : '-'}${Math.abs(t.netPnl).toFixed(2)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
