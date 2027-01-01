import { useMemo, useState } from 'react';
import type { TrendEvent } from '../../types/trendForensics';
import { formatFaTime } from './TrendForensicsHelpers';

interface TrendEventExplorerProps {
  events: TrendEvent[];
  onOpenEventOnChart: (event: TrendEvent) => void;
}

export function TrendEventExplorer({ events, onOpenEventOnChart }: TrendEventExplorerProps) {
  const [dirFilter, setDirFilter] = useState<'all' | 'bullish' | 'bearish'>('all');
  const [minAgree, setMinAgree] = useState<number>(2);

  const filtered = useMemo(
    () =>
      events.filter((e) => {
        if (dirFilter !== 'all' && e.direction !== dirFilter) return false;
        if (e.agreementCount < minAgree) return false;
        return true;
      }),
    [events, dirFilter, minAgree]
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#111827] px-3.5 py-2.5">
        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => setDirFilter('all')}
            className={`rounded-md px-2.5 py-1 cursor-pointer ${dirFilter === 'all' ? 'bg-sky-500/20 text-sky-300' : 'text-slate-400 hover:bg-slate-800'}`}
          >
            همه ({events.length})
          </button>
          <button
            type="button"
            onClick={() => setDirFilter('bullish')}
            className={`rounded-md px-2.5 py-1 cursor-pointer ${dirFilter === 'bullish' ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-400 hover:bg-slate-800'}`}
          >
            صعودی ({events.filter((e) => e.direction === 'bullish').length})
          </button>
          <button
            type="button"
            onClick={() => setDirFilter('bearish')}
            className={`rounded-md px-2.5 py-1 cursor-pointer ${dirFilter === 'bearish' ? 'bg-rose-500/20 text-rose-300' : 'text-slate-400 hover:bg-slate-800'}`}
          >
            نزولی ({events.filter((e) => e.direction === 'bearish').length})
          </button>
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-400">
          حداقل توافق روش‌ها:
          <select
            value={minAgree}
            onChange={(e) => setMinAgree(Number(e.target.value))}
            className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200"
          >
            <option value={1}>۱+</option>
            <option value={2}>۲+</option>
            <option value={3}>۳+</option>
            <option value={4}>۴</option>
          </select>
        </label>
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#111827] overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">رویداد روندی با فیلتر انتخاب‌شده یافت نشد.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-900/70 text-slate-400">
                <tr>
                  <th className="px-3 py-2 font-medium">جهت</th>
                  <th className="px-3 py-2 font-medium">شروع گذشته‌نگر</th>
                  <th className="px-3 py-2 font-medium">زمان کشف علّی</th>
                  <th className="px-3 py-2 font-medium">تاخیر تایید</th>
                  <th className="px-3 py-2 font-medium">حرکت (%) / ATR</th>
                  <th className="px-3 py-2 font-medium">مدت (کندل)</th>
                  <th className="px-3 py-2 font-medium">MFE / MAE</th>
                  <th className="px-3 py-2 font-medium">توافق</th>
                  <th className="px-3 py-2 font-medium">نمودار</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {filtered.map((ev) => (
                  <tr key={ev.id} className="hover:bg-slate-800/40">
                    <td className="px-3 py-2">
                      <span className={ev.direction === 'bullish' ? 'text-emerald-400 font-medium' : 'text-rose-400 font-medium'}>
                        {ev.direction === 'bullish' ? 'صعودی' : 'نزولی'}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-slate-300 tabular-nums">{formatFaTime(ev.retrospectiveStartTime)}</td>
                    <td className="px-3 py-2 tabular-nums">
                      {ev.firstKnownAt !== null ? (
                        <span className="text-sky-300">{formatFaTime(ev.firstKnownAt)}</span>
                      ) : (
                        <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-400">
                          Label-Only
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 tabular-nums text-slate-300">
                      {ev.confirmationLagBars !== null ? `${ev.confirmationLagBars} کندل` : '—'}
                    </td>
                    <td className="px-3 py-2 tabular-nums text-slate-200">{ev.movePct.toFixed(2)}% ({ev.moveAtr.toFixed(1)} ATR)</td>
                    <td className="px-3 py-2 tabular-nums text-slate-300">{ev.durationBars}</td>
                    <td className="px-3 py-2 tabular-nums text-slate-300">
                      <span className="text-emerald-400">{ev.mfeAtr.toFixed(1)}</span> /{' '}
                      <span className="text-rose-400">{ev.maeAtr.toFixed(1)}</span>
                    </td>
                    <td className="px-3 py-2 tabular-nums text-slate-300">{ev.agreementCount}/{ev.totalMethodsEvaluated}</td>
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        onClick={() => onOpenEventOnChart(ev)}
                        className="rounded-md border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-300 hover:bg-sky-500/20 cursor-pointer whitespace-nowrap"
                      >
                        مشاهده
                      </button>
                    </td>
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
