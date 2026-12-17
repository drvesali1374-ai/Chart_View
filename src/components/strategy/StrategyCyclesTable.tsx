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
import type { BreakLifecycleStatus, DisplayTimezone } from '../../types/market';
import type {
  BreakLifecycleRecord,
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
  onFocusBreakInPreview?: (brk: BreakLifecycleRecord) => void;
  onOpenBreakInMainChart?: (brk: BreakLifecycleRecord) => void;
}

const CYCLE_REASON_LABELS: Record<CycleEndReason, string> = {
  tp_hit: 'حد سود (TP)',
  sl_3_failed: '۳ حد ضرر (3×SL)',
  time_expired: 'اتمام مهلت ورود',
  reversed_by_cycle: 'معکوس با چرخه جدید',
  aux_fake_breakout: 'خروج کمکی (Aux)',
  open_at_end: 'باز در انتهای داده',
  no_next_bar: 'نبود کندل بعدی',
};

const BREAK_STATUS_LABELS: Record<BreakLifecycleStatus, string> = {
  signal_generated: 'سیگنال صادر شد',
  rejected_filters: 'رد شده در فیلتر',
  waiting_expired: 'منقضی بدون بازیابی',
  replaced_opposite: 'جایگزین با جهت معکوس',
  legacy_cross: 'کراس Legacy',
  open_waiting: 'در انتظار بازیابی',
};

const AUX_OUTCOME_LABELS: Record<string, { label: string; cls: string }> = {
  triggered_exit: { label: 'خروج معامله اجرا شد', cls: 'text-cyan-300 font-semibold' },
  ignored_no_open_trade: { label: 'رد: معامله بازی نبود', cls: 'text-slate-400' },
  ignored_policy_mismatch: { label: 'رد: مغایرت قانون خروج', cls: 'text-amber-300' },
  ignored_already_closed: { label: 'رد: قبلاً با TP/SL بسته شد', cls: 'text-slate-400' },
  unfilled_insufficient_data: { label: 'عدم اجرا: نبود کندل واقعی بعدی', cls: 'text-rose-300' },
};

const TRADE_EXIT_LABELS: Record<StrategyTrade['exitReason'], string> = {
  tp: 'TP',
  sl: 'SL',
  reversed_by_cycle: 'REV',
  aux_fake_breakout: 'AUX',
  open: 'OPEN',
};

const TRADE_TRIGGER_LABELS: Record<NonNullable<StrategyTrade['entryTriggerReason']>, string> = {
  initial_signal: 'سیگنال اولیه',
  sl_followup_immediate: 'حد ضرر قبلی · فوری',
  sl_followup_next_candle: 'حد ضرر قبلی · کندل بعد',
};

const TRADE_SOURCE_TAG: Record<NonNullable<StrategyTrade['tpSource']>, string> = {
  atr_mult: 'ATR',
  fixed_pct: '%',
};

export function StrategyCyclesTable({
  result,
  timezone = 'UTC',
  selectedCycleId = null,
  onFocusCycleInPreview,
  onOpenCycleInMainChart,
  onFocusBreakInPreview,
  onOpenBreakInMainChart,
}: StrategyCyclesTableProps) {
  const isFakeBreakout = Boolean(result.breakLifecycles);
  const auxBreakLifecycles = result.auxBreakLifecycles ?? [];

  const [viewMode, setViewMode] = useState<'cycles' | 'trades' | 'aux_breaks'>('cycles');
  const effectiveViewMode =
    viewMode === 'aux_breaks' && (!isFakeBreakout || auxBreakLifecycles.length === 0)
      ? 'cycles'
      : viewMode;
  const [searchQuery, setSearchQuery] = useState('');
  const [directionFilter, setDirectionFilter] = useState<'all' | 'bullish' | 'bearish'>('all');
  const [classFilter, setClassFilter] = useState<'all' | 'A' | 'B' | 'C'>('all');
  const [reasonFilter, setReasonFilter] = useState<'all' | CycleEndReason>('all');
  const [breakStatusFilter, setBreakStatusFilter] = useState<'all' | BreakLifecycleStatus>('all');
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

  const filteredBreaks = useMemo(() => {
    if (!result.breakLifecycles) return [];
    const q = searchQuery.trim().toLowerCase();
    return result.breakLifecycles.filter((b) => {
      if (directionFilter === 'bullish' && b.direction !== 'long') return false;
      if (directionFilter === 'bearish' && b.direction !== 'short') return false;
      if (breakStatusFilter !== 'all' && b.status !== breakStatusFilter) return false;
      if (outcomeFilter === 'profit' && (b.tradeNetPnl ?? 0) <= 0) return false;
      if (outcomeFilter === 'loss' && (b.tradeNetPnl ?? 0) >= 0) return false;
      if (q) {
        const matchNum = String(b.breakNumber).includes(q) || `b${b.breakNumber}`.includes(q);
        const matchTime = formatTimestamp(b.breakTimeMs, timezone).toLowerCase().includes(q);
        if (!matchNum && !matchTime) return false;
      }
      return true;
    });
  }, [result.breakLifecycles, directionFilter, breakStatusFilter, outcomeFilter, searchQuery, timezone]);

  const filteredAuxBreaks = useMemo(() => {
    if (!auxBreakLifecycles.length) return [];
    const q = searchQuery.trim().toLowerCase();
    return auxBreakLifecycles.filter((b) => {
      if (directionFilter === 'bullish' && b.direction !== 'long') return false;
      if (directionFilter === 'bearish' && b.direction !== 'short') return false;
      if (breakStatusFilter !== 'all' && b.status !== breakStatusFilter) return false;
      if (q) {
        const matchNum = String(b.breakNumber).includes(q) || `a${b.breakNumber}`.includes(q);
        const matchTime = formatTimestamp(b.breakTimeMs, timezone).toLowerCase().includes(q);
        const matchTrade = b.targetTradeId?.toLowerCase().includes(q) ?? false;
        if (!matchNum && !matchTime && !matchTrade) return false;
      }
      return true;
    });
  }, [auxBreakLifecycles, directionFilter, breakStatusFilter, searchQuery, timezone]);

  const tradeById = useMemo(
    () => new Map(result.trades.map((t) => [t.id, t])),
    [result.trades]
  );
  const cycleById = useMemo(
    () => new Map(result.cycles.map((c) => [c.id, c])),
    [result.cycles]
  );

  const filteredTrades = useMemo(() => {
    if (isFakeBreakout) {
      if (
        breakStatusFilter === 'all' &&
        !searchQuery.trim() &&
        directionFilter === 'all' &&
        outcomeFilter === 'all'
      ) {
        return result.trades;
      }
      const allowedCycleIds = new Set<string>();
      for (const b of filteredBreaks) {
        const cid = b.cycleId ?? (b.tradeId ? tradeById.get(b.tradeId)?.cycleId : undefined);
        if (cid) allowedCycleIds.add(cid);
      }
      return result.trades.filter((t) => allowedCycleIds.has(t.cycleId));
    }
    const allowedCycleIds = new Set(filteredCycles.map((c) => c.id));
    return result.trades.filter((t) => allowedCycleIds.has(t.cycleId));
  }, [
    isFakeBreakout,
    result.trades,
    tradeById,
    filteredCycles,
    filteredBreaks,
    breakStatusFilter,
    searchQuery,
    directionFilter,
    outcomeFilter,
  ]);

  const toggleExpand = (id: string) => {
    setExpandedCycleIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleExportCsv = () => {
    const rows: string[] = [];
    if (effectiveViewMode === 'trades') {
      rows.push(
        [
          'TradeID',
          'CycleNumber',
          'Position',
          'EntryTriggerReason',
          'Direction',
          'SignalTimeUTC',
          'SignalPrice',
          'EntryTimeUTC',
          'EntryPrice',
          'Qty',
          'EquityAtDecision',
          'TP',
          'TpSource',
          'SL',
          'SlSource',
          'ExitTimeUTC',
          'ExitPrice',
          'ExitReason',
          'NetPnL',
          'Commission',
          'HoldingBars',
          'AuxTimeframe',
          'AuxSignalCloseUTC',
          'AuxPolicy',
        ].join(',')
      );
      for (const t of filteredTrades) {
        rows.push(
          [
            t.id,
            t.cycleNumber,
            `P${t.positionNumber}`,
            t.entryTriggerReason ?? 'initial_signal',
            t.direction,
            new Date(t.signalTimeMs).toISOString(),
            t.signalPrice ?? '',
            new Date(t.entryTimeMs).toISOString(),
            t.entryPrice,
            t.qty,
            t.equityAtDecision.toFixed(2),
            t.tpPrice,
            t.tpSource ?? '',
            t.slPrice,
            t.slSource ?? '',
            t.exitTimeMs ? new Date(t.exitTimeMs).toISOString() : '',
            t.exitPrice ?? '',
            t.exitReason,
            t.netPnl.toFixed(4),
            t.commissionPaid.toFixed(4),
            t.holdingBars,
            t.auxExitDetails?.auxTimeframe ?? '',
            t.auxExitDetails?.auxSignalCloseTimeMs
              ? new Date(t.auxExitDetails.auxSignalCloseTimeMs).toISOString()
              : '',
            t.auxExitDetails?.auxExitPolicy ?? '',
          ].join(',')
        );
      }
    } else if (effectiveViewMode === 'aux_breaks' && isFakeBreakout) {
      rows.push(
        [
          'AuxBreakNumber',
          'Direction',
          'LevelSource',
          'TouchCount',
          'Method',
          'BreakTimeUTC',
          'BrokenLevel',
          'BreakPrice',
          'DistanceATR',
          'Status',
          'RecoveryTimeUTC',
          'SignalPrice',
          'AuxSignalOutcome',
          'TargetTradeId',
          'AuxExecutionTimeUTC',
          'AuxExecutionPrice',
        ].join(',')
      );
      for (const b of filteredAuxBreaks) {
        rows.push(
          [
            `A${b.breakNumber}`,
            b.direction,
            b.levelSourceMode ?? 'prev_day_hl',
            b.levelTouchCount ?? '',
            b.detectionMethod,
            new Date(b.breakTimeMs).toISOString(),
            b.brokenLevel,
            b.breakPrice,
            b.breakDistanceAtr.toFixed(4),
            b.status,
            b.recoveryTimeMs ? new Date(b.recoveryTimeMs).toISOString() : '',
            b.signalPrice ?? '',
            b.auxSignalOutcome ?? '',
            b.targetTradeId ?? '',
            b.auxExecutionTimeMs ? new Date(b.auxExecutionTimeMs).toISOString() : '',
            b.auxExecutionPrice ?? '',
          ].join(',')
        );
      }
    } else if (isFakeBreakout) {
      rows.push(
        [
          'BreakNumber',
          'Direction',
          'LevelSource',
          'TouchCount',
          'Method',
          'BreakTimeUTC',
          'BrokenLevel',
          'BreakPrice',
          'DistanceATR',
          'DistancePct',
          'Status',
          'RecoveryTimeUTC',
          'RecoveryBars',
          'VolumePassed',
          'RsiPassed',
          'RsiValue',
          'HtfPassed',
          'SignalPrice',
          'EntryPrice',
          'TP',
          'SL',
          'TradeExitReason',
          'TradeNetPnL',
        ].join(',')
      );
      for (const b of filteredBreaks) {
        rows.push(
          [
            `B${b.breakNumber}`,
            b.direction,
            b.levelSourceMode ?? 'prev_day_hl',
            b.levelTouchCount ?? '',
            b.detectionMethod,
            new Date(b.breakTimeMs).toISOString(),
            b.brokenLevel,
            b.breakPrice,
            b.breakDistanceAtr.toFixed(4),
            b.breakDistancePct.toFixed(4),
            b.status,
            b.recoveryTimeMs ? new Date(b.recoveryTimeMs).toISOString() : '',
            b.recoveryBars ?? '',
            b.volumePassed ?? '',
            b.rsiPassed ?? '',
            b.rsiValue !== undefined && b.rsiValue !== null ? b.rsiValue.toFixed(2) : '',
            b.htfPassed ?? '',
            b.signalPrice ?? '',
            b.entryPrice ?? '',
            b.tpPrice ?? '',
            b.slPrice ?? '',
            b.tradeExitReason ?? '',
            b.tradeNetPnl !== undefined ? b.tradeNetPnl.toFixed(4) : '',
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
    a.download = `${result.symbol}_${result.timeframe}_${
      isFakeBreakout && effectiveViewMode === 'cycles' ? 'breaks' : effectiveViewMode
    }.csv`;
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
                effectiveViewMode === 'cycles' ? 'bg-sky-500 text-slate-950 font-semibold' : 'text-slate-300'
              }`}
            >
              {isFakeBreakout
                ? `چرخه‌های شکست (${filteredBreaks.length})`
                : `چرخه‌ها (${filteredCycles.length})`}
            </button>
            <button
              type="button"
              onClick={() => setViewMode('trades')}
              className={`px-3 py-1 rounded cursor-pointer ${
                effectiveViewMode === 'trades' ? 'bg-sky-500 text-slate-950 font-semibold' : 'text-slate-300'
              }`}
            >
              معاملات ({filteredTrades.length})
            </button>
            {isFakeBreakout && auxBreakLifecycles.length > 0 && (
              <button
                type="button"
                data-testid="cycles-aux-breaks-tab"
                onClick={() => setViewMode('aux_breaks')}
                className={`px-3 py-1 rounded cursor-pointer ${
                  effectiveViewMode === 'aux_breaks'
                    ? 'bg-cyan-400 text-slate-950 font-semibold'
                    : 'text-cyan-300 hover:bg-slate-800/60'
                }`}
              >
                شکست‌های کمکی ({filteredAuxBreaks.length})
              </button>
            )}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute right-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder={isFakeBreakout ? 'جست‌وجو (#B یا تاریخ)...' : 'جست‌وجو (#T یا تاریخ)...'}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-40 rounded-lg border border-slate-700 bg-[#0b0f17] pr-8 pl-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
            />
          </div>

          <select
            aria-label="فیلتر جهت"
            value={directionFilter}
            onChange={(e) => setDirectionFilter(e.target.value as 'all' | 'bullish' | 'bearish')}
            className="rounded-lg border border-slate-700 bg-[#0b0f17] px-2 py-1 text-xs text-slate-200"
          >
            <option value="all">همه جهت‌ها</option>
            <option value="bullish">{isFakeBreakout ? 'شکست کف / Long' : 'روند صعودی'}</option>
            <option value="bearish">{isFakeBreakout ? 'شکست سقف / Short' : 'روند نزولی'}</option>
          </select>

          {!isFakeBreakout ? (
            <>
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
                <option value="time_expired">
                  اتمام مهلت ({Number(result.params?.entryWindowMultiplier ?? 2)}×L)
                </option>
                <option value="reversed_by_cycle">معکوس با چرخه جدید</option>
                <option value="open_at_end">باز در انتها</option>
              </select>
            </>
          ) : (
            <select
              aria-label="فیلتر وضعیت چرخه شکست"
              value={breakStatusFilter}
              onChange={(e) => setBreakStatusFilter(e.target.value as 'all' | BreakLifecycleStatus)}
              className="rounded-lg border border-slate-700 bg-[#0b0f17] px-2 py-1 text-xs text-slate-200"
            >
              <option value="all">همه وضعیت‌ها</option>
              <option value="signal_generated">سیگنال صادرشده</option>
              <option value="rejected_filters">ردشده در فیلتر</option>
              <option value="waiting_expired">منقضی بدون بازیابی</option>
              <option value="replaced_opposite">جایگزین معکوس</option>
              <option value="open_waiting">در انتظار بازیابی</option>
            </select>
          )}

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
        {effectiveViewMode === 'aux_breaks' && isFakeBreakout ? (
          <table className="w-full text-right border-collapse min-w-[960px]">
            <thead>
              <tr className="text-[11px] text-slate-400 bg-[#0b0f17]/80 border-b border-slate-800">
                <th className="px-3 py-2.5 font-medium">شکست کمکی</th>
                <th className="px-3 py-2.5 font-medium">جهت</th>
                <th className="px-3 py-2.5 font-medium text-left">زمان شکست / بازیابی</th>
                <th className="px-3 py-2.5 font-medium text-left">سطح مرجع / قیمت</th>
                <th className="px-3 py-2.5 font-medium text-center">فیلترها (V/R/H)</th>
                <th className="px-3 py-2.5 font-medium">وضعیت و نتیجه کمکی</th>
                <th className="px-3 py-2.5 font-medium text-left">اجرای خروج (Next Open)</th>
                <th className="px-3 py-2.5 font-medium text-left">مشاهده روی نمودار</th>
              </tr>
            </thead>
            <tbody>
              {filteredAuxBreaks.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-xs text-slate-400">
                    هیچ شکست کمکی با فیلترهای انتخاب‌شده یافت نشد.
                  </td>
                </tr>
              ) : (
                filteredAuxBreaks.map((brk) => {
                  const outcomeInfo = brk.auxSignalOutcome
                    ? AUX_OUTCOME_LABELS[brk.auxSignalOutcome]
                    : null;
                  const isKeyLvl = brk.levelSourceMode === 'key_price_levels';
                  return (
                    <tr key={brk.id} className="border-t border-slate-800/70 hover:bg-slate-800/35">
                      <td className="px-3 py-2 text-xs font-mono-tabular font-bold text-cyan-300">
                        <span dir="ltr">#A{brk.breakNumber}</span>
                        {isKeyLvl && (
                          <span className="mr-1.5 px-1 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[10px] font-normal">
                            KL {brk.levelTouchCount ?? 0}×
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-xs">
                        <span
                          className={`font-semibold ${
                            brk.direction === 'long' ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {brk.direction === 'long'
                            ? isKeyLvl
                              ? 'Long ↑ (Sup)'
                              : 'Long ↑ (PDL)'
                            : isKeyLvl
                              ? 'Short ↓ (Res)'
                              : 'Short ↓ (PDH)'}
                        </span>
                      </td>
                      <td
                        dir="ltr"
                        className="px-3 py-2 text-[11px] font-mono-tabular text-slate-300 text-left whitespace-nowrap"
                      >
                        {formatTimestamp(brk.breakTimeMs, timezone)}
                        {brk.recoveryTimeMs ? ` → ${formatTimestamp(brk.recoveryTimeMs, timezone)}` : ''}
                      </td>
                      <td dir="ltr" className="px-3 py-2 text-xs font-mono-tabular text-slate-200 text-left">
                        {formatPrice(brk.brokenLevel)} / {formatPrice(brk.breakPrice)}
                      </td>
                      <td dir="ltr" className="px-3 py-2 text-[11px] font-mono-tabular text-center">
                        {brk.volumePassed === undefined ? (
                          <span className="text-slate-500">—</span>
                        ) : (
                          <span className="inline-flex items-center gap-1">
                            <span className={brk.volumePassed ? 'text-emerald-400' : 'text-rose-400'}>
                              V{brk.volumePassed ? '✓' : '×'}
                            </span>
                            <span className={brk.rsiPassed ? 'text-emerald-400' : 'text-rose-400'}>
                              R{brk.rsiPassed ? '✓' : '×'}
                            </span>
                            <span className={brk.htfPassed ? 'text-emerald-400' : 'text-rose-400'}>
                              H{brk.htfPassed ? '✓' : '×'}
                            </span>
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-xs">
                        <div className="space-y-0.5">
                          <div className="text-[11px] text-slate-300">{BREAK_STATUS_LABELS[brk.status]}</div>
                          {outcomeInfo && <div className={`text-[11px] ${outcomeInfo.cls}`}>{outcomeInfo.label}</div>}
                        </div>
                      </td>
                      <td dir="ltr" className="px-3 py-2 text-[11px] font-mono-tabular text-slate-200 text-left">
                        {brk.auxExecutionTimeMs && brk.auxExecutionPrice !== undefined ? (
                          <div>
                            <div className="text-cyan-300">
                              {formatPrice(brk.auxExecutionPrice)} @ {formatTimestamp(brk.auxExecutionTimeMs, timezone)}
                            </div>
                            {brk.targetTradeId && (
                              <div className="text-[10px] text-slate-400">{brk.targetTradeId}</div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-left">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => onFocusBreakInPreview?.(brk)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-[#0b0f17] hover:border-sky-500 text-[11px] text-sky-300 cursor-pointer"
                          >
                            <Focus className="w-3 h-3" />
                            <span>نمای نزدیک</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenBreakInMainChart?.(brk)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-[#0b0f17] hover:border-emerald-500 text-[11px] text-emerald-300 cursor-pointer"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>نمودار اصلی</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        ) : effectiveViewMode === 'cycles' && isFakeBreakout ? (
          <table className="w-full text-right border-collapse min-w-[920px]">
            <thead>
              <tr className="text-[11px] text-slate-400 bg-[#0b0f17]/80 border-b border-slate-800">
                <th className="px-3 py-2.5 font-medium">شکست</th>
                <th className="px-3 py-2.5 font-medium">جهت</th>
                <th className="px-3 py-2.5 font-medium text-left">زمان شکست / پایان</th>
                <th className="px-3 py-2.5 font-medium text-left">سطح مرجع / قیمت</th>
                <th className="px-3 py-2.5 font-medium text-left">عمق (ATR)</th>
                <th className="px-3 py-2.5 font-medium text-center">فیلترها (V/R/H)</th>
                <th className="px-3 py-2.5 font-medium">وضعیت چرخه</th>
                <th className="px-3 py-2.5 font-medium text-left">PnL خالص</th>
                <th className="px-3 py-2.5 font-medium text-left">مشاهده روی نمودار</th>
              </tr>
            </thead>
            <tbody>
              {filteredBreaks.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-xs text-slate-400">
                    هیچ چرخه شکست جعلی با فیلترهای انتخاب‌شده یافت نشد.
                  </td>
                </tr>
              ) : (
                filteredBreaks.map((brk) => {
                  const isExpanded = Boolean(expandedCycleIds[brk.id]);
                  const trade = brk.tradeId ? tradeById.get(brk.tradeId) : undefined;
                  const cycleId = brk.cycleId ?? trade?.cycleId;
                  const cycle = cycleId ? cycleById.get(cycleId) : undefined;
                  const cycleTrades = cycle?.trades ?? (trade ? [trade] : []);
                  const focusId = cycleId ?? brk.id;
                  const isSelected = selectedCycleId === focusId || selectedCycleId === brk.id;
                  const isKeyLvl = brk.levelSourceMode === 'key_price_levels';
                  const auxClosedTrade = cycleTrades.find((ct) => ct.auxExitDetails);
                  const lastCycleTrade = cycleTrades[cycleTrades.length - 1];
                  return (
                    <React.Fragment key={brk.id}>
                      <tr
                        onClick={() => toggleExpand(brk.id)}
                        className={`border-t border-slate-800/70 cursor-pointer transition-colors ${
                          isSelected ? 'bg-sky-500/10' : 'hover:bg-slate-800/35'
                        }`}
                      >
                        <td className="px-3 py-2 text-xs font-mono-tabular font-bold text-slate-100">
                          <span className="inline-flex items-center gap-1.5">
                            {isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5 text-sky-400" />
                            ) : (
                              <ChevronLeft className="w-3.5 h-3.5 text-slate-500" />
                            )}
                            <span dir="ltr">#B{brk.breakNumber}</span>
                            {cycleTrades.length > 1 && (
                              <span
                                dir="ltr"
                                className="px-1 py-0.5 rounded bg-sky-500/15 text-sky-300 text-[10px] font-semibold"
                              >
                                P1→P{cycleTrades.length}
                              </span>
                            )}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-xs">
                          <span
                            className={`font-semibold ${
                              brk.direction === 'long' ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {brk.direction === 'long'
                              ? isKeyLvl
                                ? 'Long ↑ (Sup)'
                                : 'Long ↑ (PDL)'
                              : isKeyLvl
                                ? 'Short ↓ (Res)'
                                : 'Short ↓ (PDH)'}
                          </span>
                        </td>
                        <td
                          dir="ltr"
                          className="px-3 py-2 text-[11px] font-mono-tabular text-slate-300 text-left whitespace-nowrap"
                        >
                          {formatTimestamp(brk.breakTimeMs, timezone)}
                          {brk.recoveryTimeMs ? ` → ${formatTimestamp(brk.recoveryTimeMs, timezone)}` : ''}
                        </td>
                        <td dir="ltr" className="px-3 py-2 text-xs font-mono-tabular text-slate-200 text-left">
                          {formatPrice(brk.brokenLevel)} / {formatPrice(brk.breakPrice)}
                          {isKeyLvl && (
                            <span className="ml-1.5 px-1 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[10px]">
                              KL {brk.levelTouchCount ?? 0}×
                            </span>
                          )}
                        </td>
                        <td dir="ltr" className="px-3 py-2 text-xs font-mono-tabular text-slate-300 text-left">
                          {brk.breakDistanceAtr.toFixed(2)}× ({brk.breakDistancePct.toFixed(2)}%)
                        </td>
                        <td dir="ltr" className="px-3 py-2 text-[11px] font-mono-tabular text-center">
                          {brk.volumePassed === undefined ? (
                            <span className="text-slate-500">—</span>
                          ) : (
                            <span className="inline-flex items-center gap-1">
                              <span className={brk.volumePassed ? 'text-emerald-400' : 'text-rose-400'}>
                                V{brk.volumePassed ? '✓' : '×'}
                              </span>
                              <span className={brk.rsiPassed ? 'text-emerald-400' : 'text-rose-400'}>
                                R{brk.rsiPassed ? '✓' : '×'}
                              </span>
                              <span className={brk.htfPassed ? 'text-emerald-400' : 'text-rose-400'}>
                                H{brk.htfPassed ? '✓' : '×'}
                              </span>
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-xs">
                          <div className="space-y-0.5">
                            <span
                              className={
                                brk.status === 'signal_generated'
                                  ? 'text-emerald-400 font-semibold'
                                  : brk.status === 'rejected_filters'
                                    ? 'text-amber-300'
                                    : brk.status === 'replaced_opposite'
                                      ? 'text-purple-300'
                                      : 'text-slate-400'
                              }
                            >
                              {BREAK_STATUS_LABELS[brk.status]}
                            </span>
                            {lastCycleTrade && (
                              <div dir="ltr" className="text-[10px] font-mono-tabular text-slate-400">
                                {cycleTrades
                                  .map((ct) => `P${ct.positionNumber}:${TRADE_EXIT_LABELS[ct.exitReason]}`)
                                  .join(' → ')}
                              </div>
                            )}
                          </div>
                        </td>
                        <td
                          dir="ltr"
                          className={`px-3 py-2 text-xs font-mono-tabular font-semibold text-left ${
                            brk.tradeNetPnl === undefined
                              ? 'text-slate-500'
                              : brk.tradeNetPnl >= 0
                                ? 'text-emerald-400'
                                : 'text-rose-400'
                          }`}
                        >
                          {brk.tradeNetPnl === undefined
                            ? '—'
                            : `${brk.tradeNetPnl >= 0 ? '+' : '-'}$${Math.abs(brk.tradeNetPnl).toFixed(2)}`}
                        </td>
                        <td className="px-3 py-2 text-left">
                          <div
                            className="inline-flex items-center gap-1"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              title="نمایش در نمودار همین بخش"
                              onClick={() => onFocusBreakInPreview?.(brk)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-[#0b0f17] hover:border-sky-500 text-[11px] text-sky-300 cursor-pointer"
                            >
                              <Focus className="w-3 h-3" />
                              <span>نمای نزدیک</span>
                            </button>
                            <button
                              type="button"
                              title="باز کردن روی نمودار اصلی تمام‌صفحه"
                              onClick={() => onOpenBreakInMainChart?.(brk)}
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
                          <td colSpan={9} className="px-5 py-3 space-y-2">
                            <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-400">
                              <span>
                                روش تشخیص:{' '}
                                <strong dir="ltr" className="font-mono-tabular text-slate-200">
                                  {brk.detectionMethod} ({brk.mode})
                                </strong>
                              </span>
                              <span>
                                ATR لحظه شکست:{' '}
                                <strong dir="ltr" className="font-mono-tabular text-slate-200">
                                  {formatPrice(brk.atrAtBreak)}
                                </strong>
                              </span>
                              {brk.recoveryBars !== undefined && (
                                <span>
                                  فاصله تا بازیابی:{' '}
                                  <strong className="font-mono-tabular text-slate-200">
                                    {brk.recoveryBars} کندل
                                  </strong>
                                </span>
                              )}
                              {brk.rsiValue !== undefined && brk.rsiValue !== null && (
                                <span>
                                  RSI هم‌تراز:{' '}
                                  <strong dir="ltr" className="font-mono-tabular text-slate-200">
                                    {brk.rsiValue.toFixed(2)}
                                  </strong>
                                </span>
                              )}
                              {brk.volumeRatio !== undefined && brk.volumeRatio !== null && (
                                <span>
                                  نسبت حجم:{' '}
                                  <strong dir="ltr" className="font-mono-tabular text-slate-200">
                                    {brk.volumeRatio.toFixed(2)}× SMA
                                  </strong>
                                </span>
                              )}
                              {brk.signalPrice !== undefined && (
                                <span>
                                  قیمت مرجع سیگنال (Close):{' '}
                                  <strong dir="ltr" className="font-mono-tabular text-sky-300">
                                    {formatPrice(brk.signalPrice)}
                                  </strong>
                                </span>
                              )}
                              {brk.entryPrice !== undefined && (
                                <span>
                                  قیمت اجرای شبیه‌ساز (Next Open):{' '}
                                  <strong dir="ltr" className="font-mono-tabular text-emerald-300">
                                    {formatPrice(brk.entryPrice)}
                                  </strong>
                                </span>
                              )}
                              {brk.tpPrice !== undefined && brk.slPrice !== undefined && (
                                <span>
                                  TP / SL:{' '}
                                  <strong dir="ltr" className="font-mono-tabular text-slate-200">
                                    {formatPrice(brk.tpPrice)} ({brk.tpSource === 'fixed_pct' ? '%' : 'ATR'}) /{' '}
                                    {formatPrice(brk.slPrice)} ({brk.slSource === 'fixed_pct' ? '%' : 'ATR'})
                                  </strong>
                                </span>
                              )}
                              {isKeyLvl && (
                                <span>
                                  سطح مهم ({brk.levelTouchCount ?? 0} برخورد · امتیاز{' '}
                                  {(brk.levelImportanceScore ?? 0).toFixed(2)})
                                </span>
                              )}
                            </div>
                            {cycleTrades.length > 0 && (
                              <div className="rounded-lg border border-slate-800 overflow-x-auto">
                                <table className="w-full text-right border-collapse">
                                  <thead>
                                    <tr className="text-[10px] text-slate-400 bg-[#111827]">
                                      <th className="px-2.5 py-1.5">مرحله</th>
                                      <th className="px-2.5 py-1.5">محرک ورود</th>
                                      <th className="px-2.5 py-1.5">جهت</th>
                                      <th className="px-2.5 py-1.5 text-left">زمان ورود</th>
                                      <th className="px-2.5 py-1.5 text-left">قیمت ورود</th>
                                      <th className="px-2.5 py-1.5 text-left">TP / SL</th>
                                      <th className="px-2.5 py-1.5 text-left">قیمت خروج</th>
                                      <th className="px-2.5 py-1.5 text-center">وضعیت</th>
                                      <th className="px-2.5 py-1.5 text-left">PnL خالص</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {cycleTrades.map((ct) => (
                                      <tr key={ct.id} className="border-t border-slate-800/60 text-[11px]">
                                        <td className="px-2.5 py-1.5 font-mono-tabular font-bold text-sky-300">
                                          P{ct.positionNumber}
                                        </td>
                                        <td className="px-2.5 py-1.5 text-slate-300">
                                          {TRADE_TRIGGER_LABELS[ct.entryTriggerReason ?? 'initial_signal']}
                                        </td>
                                        <td
                                          className={`px-2.5 py-1.5 font-semibold ${
                                            ct.direction === 'long' ? 'text-emerald-400' : 'text-rose-400'
                                          }`}
                                        >
                                          {ct.direction === 'long' ? 'Long' : 'Short'}
                                        </td>
                                        <td dir="ltr" className="px-2.5 py-1.5 font-mono-tabular text-slate-300 text-left">
                                          {formatTimestamp(ct.entryTimeMs, timezone)}
                                        </td>
                                        <td dir="ltr" className="px-2.5 py-1.5 font-mono-tabular text-slate-100 text-left">
                                          {formatPrice(ct.entryPrice)}
                                        </td>
                                        <td dir="ltr" className="px-2.5 py-1.5 font-mono-tabular text-slate-300 text-left">
                                          {formatPrice(ct.tpPrice)}
                                          {ct.tpSource && ` (${TRADE_SOURCE_TAG[ct.tpSource]})`} /{' '}
                                          {formatPrice(ct.slPrice)}
                                          {ct.slSource && ` (${TRADE_SOURCE_TAG[ct.slSource]})`}
                                        </td>
                                        <td dir="ltr" className="px-2.5 py-1.5 font-mono-tabular text-slate-200 text-left">
                                          {ct.exitPrice !== undefined ? formatPrice(ct.exitPrice) : '—'}
                                        </td>
                                        <td className="px-2.5 py-1.5 font-mono-tabular text-center">
                                          <span
                                            className={
                                              ct.exitReason === 'tp'
                                                ? 'text-emerald-400 font-semibold'
                                                : ct.exitReason === 'sl'
                                                  ? 'text-rose-400 font-semibold'
                                                  : ct.exitReason === 'aux_fake_breakout'
                                                    ? 'text-cyan-300 font-semibold'
                                                    : 'text-amber-300'
                                            }
                                          >
                                            {TRADE_EXIT_LABELS[ct.exitReason]}
                                          </span>
                                        </td>
                                        <td
                                          dir="ltr"
                                          className={`px-2.5 py-1.5 font-mono-tabular font-semibold text-left ${
                                            ct.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                          }`}
                                        >
                                          {ct.netPnl >= 0 ? '+' : '-'}${Math.abs(ct.netPnl).toFixed(2)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                            {auxClosedTrade?.auxExitDetails && (
                              <div className="rounded-md border border-cyan-500/30 bg-cyan-950/20 px-3 py-2 text-[11px] text-cyan-200 flex flex-wrap items-center gap-3">
                                <span className="font-semibold text-cyan-300">
                                  خروج پوزیشن P{auxClosedTrade.positionNumber} با فیک بریک‌اوت کمکی:
                                </span>
                                <span dir="ltr" className="font-mono-tabular">
                                  Aux TF: {auxClosedTrade.auxExitDetails.auxTimeframe} ·{' '}
                                  {auxClosedTrade.auxExitDetails.auxSignalDirection.toUpperCase()} @{' '}
                                  {formatPrice(auxClosedTrade.auxExitDetails.auxBrokenLevel)}
                                </span>
                                <span dir="ltr" className="font-mono-tabular">
                                  بسته شدن سیگنال کمکی: {formatTimestamp(auxClosedTrade.auxExitDetails.auxSignalCloseTimeMs, timezone)} ({formatPrice(auxClosedTrade.auxExitDetails.auxSignalPrice)})
                                </span>
                                <span dir="ltr" className="font-mono-tabular">
                                  اجرا (Next Open): {formatTimestamp(auxClosedTrade.auxExitDetails.auxExecutionTimeMs, timezone)} ({formatPrice(auxClosedTrade.auxExitDetails.auxExecutionPrice)})
                                </span>
                              </div>
                            )}
                            {brk.rejectionReasons.length > 0 && (
                              <div className="text-[11px] text-amber-300 space-y-0.5">
                                {brk.rejectionReasons.map((r, idx) => (
                                  <div key={idx}>• {r}</div>
                                ))}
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
        ) : effectiveViewMode === 'cycles' ? (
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
                                پنجره مجاز ورود ({cycle.entryWindowMultiplier ?? Number(result.params?.entryWindowMultiplier ?? 2)}×L):{' '}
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
                <th className="px-3 py-2.5 font-medium">{isFakeBreakout ? 'چرخه / مرحله' : 'چرخه / پله'}</th>
                {!isFakeBreakout && <th className="px-3 py-2.5 font-medium">کلاس</th>}
                <th className="px-3 py-2.5 font-medium">جهت</th>
                <th className="px-3 py-2.5 font-medium text-left">زمان ورود</th>
                <th className="px-3 py-2.5 font-medium text-left">
                  {isFakeBreakout ? 'قیمت ورود / مرجع' : 'قیمت ورود'}
                </th>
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
                  <td colSpan={isFakeBreakout ? 9 : 10} className="px-4 py-8 text-center text-xs text-slate-400">
                    هیچ معامله‌ای با فیلترهای انتخاب‌شده یافت نشد.
                  </td>
                </tr>
              ) : (
                filteredTrades.map((t) => (
                  <tr key={t.id} className="border-t border-slate-800/70 hover:bg-slate-800/30 text-xs">
                    <td className="px-3 py-2 font-mono-tabular font-semibold text-slate-200 text-right">
                      {isFakeBreakout ? (
                        <div className="inline-flex flex-col items-start gap-0.5">
                          <span dir="ltr">
                            #B{t.cycleNumber} · P{t.positionNumber}
                          </span>
                          {t.positionNumber > 1 && t.entryTriggerReason && (
                            <span className="text-[10px] font-normal text-sky-300">
                              {TRADE_TRIGGER_LABELS[t.entryTriggerReason]}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span dir="ltr">
                          #T{t.cycleNumber} · P{t.positionNumber}
                        </span>
                      )}
                    </td>
                    {!isFakeBreakout && (
                      <td className="px-3 py-2 font-mono-tabular text-amber-300">{t.signalCandleClass}</td>
                    )}
                    <td className={`px-3 py-2 font-semibold ${t.direction === 'long' ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {t.direction === 'long' ? 'Long' : 'Short'}
                    </td>
                    <td dir="ltr" className="px-3 py-2 text-[11px] font-mono-tabular text-slate-300 text-left">
                      {formatTimestamp(t.entryTimeMs, timezone)}
                    </td>
                    <td dir="ltr" className="px-3 py-2 font-mono-tabular text-slate-100 text-left">
                      {formatPrice(t.entryPrice)}
                      {isFakeBreakout && t.triggeredBySlPrice !== undefined ? (
                        <span className="text-[10px] text-amber-300">
                          {' '}
                          (SL {formatPrice(t.triggeredBySlPrice)})
                        </span>
                      ) : (
                        isFakeBreakout &&
                        t.signalPrice !== undefined && (
                          <span className="text-[10px] text-slate-400">
                            {' '}
                            (sig {formatPrice(t.signalPrice)})
                          </span>
                        )
                      )}
                    </td>
                    <td dir="ltr" className="px-3 py-2 text-[11px] font-mono-tabular text-slate-300 text-left">
                      {formatPrice(t.tpPrice)}
                      {t.tpSource ? ` (${TRADE_SOURCE_TAG[t.tpSource]})` : ''} /{' '}
                      {formatPrice(t.slPrice)}
                      {t.slSource ? ` (${TRADE_SOURCE_TAG[t.slSource]})` : ''}
                    </td>
                    <td dir="ltr" className="px-3 py-2 text-[11px] font-mono-tabular text-slate-400 text-left">
                      {t.exitTimeMs ? formatTimestamp(t.exitTimeMs, timezone) : '—'}
                    </td>
                    <td dir="ltr" className="px-3 py-2 font-mono-tabular text-slate-200 text-left">
                      {t.exitPrice !== undefined ? formatPrice(t.exitPrice) : '—'}
                    </td>
                    <td className="px-3 py-2 font-mono-tabular text-center">
                      <div className="inline-flex flex-col items-center">
                        <span
                          className={
                            t.exitReason === 'tp'
                              ? 'text-emerald-400 font-semibold'
                              : t.exitReason === 'sl'
                                ? 'text-rose-400 font-semibold'
                                : t.exitReason === 'aux_fake_breakout'
                                  ? 'text-cyan-300 font-semibold'
                                  : 'text-amber-300'
                          }
                        >
                          {TRADE_EXIT_LABELS[t.exitReason]}
                        </span>
                        {t.auxExitDetails && (
                          <span dir="ltr" className="text-[10px] text-cyan-400/90">
                            {t.auxExitDetails.auxTimeframe} · {t.auxExitDetails.auxSignalDirection}
                          </span>
                        )}
                      </div>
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
