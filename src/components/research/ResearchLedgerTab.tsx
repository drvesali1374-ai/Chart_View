import { useMemo, useState } from 'react';
import { GitCompare, Lock, Trash2 } from 'lucide-react';
import type {
  ResearchDecisionLabel,
  ResearchHypothesis,
  ResearchRunRecord,
} from '../../types/research';
import {
  FAILURE_REASON_LABELS,
  FAMILY_LABELS,
  formatUtcDateTime,
  getDecisionStyle,
} from './researchUi';

interface ResearchLedgerTabProps {
  hypotheses: ResearchHypothesis[];
  runs: ResearchRunRecord[];
  onDeleteHypothesis: (id: string) => Promise<void>;
  onDeleteRun: (id: string) => Promise<void>;
  onEvaluateFinalHoldout: (sourceRunId: string, candidateSummary: string) => Promise<void>;
}

export function ResearchLedgerTab({
  hypotheses,
  runs,
  onDeleteHypothesis,
  onDeleteRun,
  onEvaluateFinalHoldout,
}: ResearchLedgerTabProps) {
  const [filterDecision, setFilterDecision] = useState<'ALL' | ResearchDecisionLabel>('ALL');
  const [filterFamily, setFilterFamily] = useState<string>('ALL');
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [holdoutModalRun, setHoldoutModalRun] = useState<ResearchRunRecord | null>(null);
  const [holdoutConfirmChecked, setHoldoutConfirmChecked] = useState(false);
  const [holdoutSummaryText, setHoldoutSummaryText] = useState('');
  const [submittingHoldout, setSubmittingHoldout] = useState(false);

  const filteredRuns = useMemo(() => {
    return runs.filter((r) => {
      if (filterDecision !== 'ALL' && r.decisionLabel !== filterDecision) return false;
      if (filterFamily !== 'ALL' && r.familyId !== filterFamily) return false;
      return true;
    });
  }, [runs, filterDecision, filterFamily]);

  const toggleCompare = (id: string) => {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 2) return [prev[1], id];
      return [...prev, id];
    });
  };

  const comparedRuns = compareIds
    .map((id) => runs.find((r) => r.id === id))
    .filter((r): r is ResearchRunRecord => Boolean(r));

  const handleConfirmHoldout = async () => {
    if (!holdoutModalRun || !holdoutConfirmChecked) return;
    setSubmittingHoldout(true);
    try {
      await onEvaluateFinalHoldout(
        holdoutModalRun.id,
        holdoutSummaryText.trim() || `ارزیابی نهایی برای ${holdoutModalRun.summary.headline}`
      );
      setHoldoutModalRun(null);
      setHoldoutConfirmChecked(false);
      setHoldoutSummaryText('');
    } finally {
      setSubmittingHoldout(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Side-by-side comparison */}
      {comparedRuns.length === 2 && (
        <div className="rounded-xl border border-sky-500/40 bg-[#0e1420] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-sky-300 flex items-center gap-1.5">
              <GitCompare className="w-4 h-4" />
              مقایسه کنارهم دو آزمایش انتخاب‌شده
            </h3>
            <button
              type="button"
              onClick={() => setCompareIds([])}
              className="text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              بستن مقایسه
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {comparedRuns.map((r) => (
              <div key={r.id} className="rounded-lg border border-slate-700 bg-[#0b0f17] p-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-100">{FAMILY_LABELS[r.familyId] ?? r.familyId}</span>
                  <span className={`px-2 py-0.5 rounded text-[11px] ${getDecisionStyle(r.decisionLabel).className}`}>
                    {r.decisionLabel}
                  </span>
                </div>
                <div className="text-slate-300">{r.summary.headline}</div>
                <div className="text-slate-400 tabular-nums">
                  {r.summary.primaryMetricLabel}:{' '}
                  <span dir="ltr" className="text-sky-300 inline-block">
                    {r.summary.primaryMetricValue}
                  </span>{' '}
                  ·{' '}
                  <span dir="ltr" className="inline-block">
                    N={r.summary.nEvents} / N_eff={r.summary.nEff}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 tabular-nums">
                  {r.datasetId} · {r.timeframe} · {r.splitSegment} · {r.dataTier}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Saved Runs Ledger */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              دفتر ثبت آزمایش‌ها ({filteredRuns.length} گزارش)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              برای مقایسه دو اجرا، تیک مقایسه را در کنار دو ردیف بزنید.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={filterDecision}
              onChange={(e) => setFilterDecision(e.target.value as 'ALL' | ResearchDecisionLabel)}
              className="h-8 rounded-lg border border-slate-700 bg-[#0b0f17] px-2 text-slate-200"
            >
              <option value="ALL">همه وضعیت‌ها</option>
              <option value="PASS">PASS</option>
              <option value="INCONCLUSIVE">INCONCLUSIVE</option>
              <option value="KILL">KILL</option>
              <option value="BLOCKED">BLOCKED</option>
            </select>

            <select
              value={filterFamily}
              onChange={(e) => setFilterFamily(e.target.value)}
              className="h-8 rounded-lg border border-slate-700 bg-[#0b0f17] px-2 text-slate-200"
            >
              <option value="ALL">همه خانواده‌ها</option>
              <option value="R1_taker_flow">R1</option>
              <option value="R2_compression">R2</option>
              <option value="R3_path_efficiency">R3</option>
              <option value="R4_post_shock">R4</option>
              <option value="R7A_notrade_filter">R7-A</option>
              <option value="R7B_exit_diagnostic">R7-B</option>
              <option value="null_market">Null-Market</option>
            </select>
          </div>
        </div>

        {filteredRuns.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-700 p-6 text-center text-xs text-slate-400">
            هنوز آزمایشی مطابق فیلتر انتخاب‌شده ثبت نشده است.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse tabular-nums">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400 text-right">
                  <th className="py-2 px-2">مقایسه</th>
                  <th className="py-2 px-2">خانواده / نتیجه</th>
                  <th className="py-2 px-2">بازه / داده</th>
                  <th className="py-2 px-2">شاخص اصلی</th>
                  <th className="py-2 px-2">وضعیت</th>
                  <th className="py-2 px-2">دلایل رد / محدودیت</th>
                  <th className="py-2 px-2">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filteredRuns.map((run) => {
                  const canHoldout =
                    (run.familyId === 'R1_taker_flow' ||
                      run.familyId === 'R2_compression' ||
                      run.familyId === 'R3_path_efficiency' ||
                      run.familyId === 'R4_post_shock') &&
                    run.splitSegment === 'validation' &&
                    run.dataTier !== 'synthetic_test';
                  return (
                    <tr key={run.id} className="hover:bg-slate-800/30">
                      <td className="py-2 px-2">
                        <input
                          type="checkbox"
                          checked={compareIds.includes(run.id)}
                          onChange={() => toggleCompare(run.id)}
                          className="accent-sky-500 cursor-pointer"
                          aria-label={`مقایسه ${run.id}`}
                        />
                      </td>
                      <td className="py-2 px-2">
                        <div className="text-slate-100 font-medium">{run.summary.headline}</div>
                        <div className="text-[11px] text-slate-400">
                          {run.familyId} · {formatUtcDateTime(run.createdAt)}
                        </div>
                      </td>
                      <td className="py-2 px-2">
                        <div className="text-slate-200 font-mono">{run.splitSegment}</div>
                        <div className="text-[11px] text-slate-400">
                          {run.timeframe} · {run.dataTier}
                        </div>
                      </td>
                      <td className="py-2 px-2">
                        <div className="text-sky-300 font-semibold">
                          <span dir="ltr" className="inline-block">
                            {run.summary.primaryMetricValue}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400">
                          <span dir="ltr" className="inline-block">
                            N={run.summary.nEvents} / N_eff={run.summary.nEff}
                          </span>
                        </div>
                      </td>
                      <td className="py-2 px-2">
                        <span className={`px-2 py-0.5 rounded text-[11px] font-medium ${getDecisionStyle(run.decisionLabel).className}`}>
                          {run.decisionLabel}
                        </span>
                      </td>
                      <td className="py-2 px-2 max-w-[200px]">
                        <div className="flex flex-wrap gap-1">
                          {run.failureReasons.length === 0 ? (
                            <span className="text-slate-500">—</span>
                          ) : (
                            run.failureReasons.slice(0, 3).map((fr) => (
                              <span
                                key={fr}
                                className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] text-slate-300"
                              >
                                {FAILURE_REASON_LABELS[fr] ?? fr}
                              </span>
                            ))
                          )}
                        </div>
                      </td>
                      <td className="py-2 px-2 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          {canHoldout && (
                            <button
                              type="button"
                              onClick={() => {
                                setHoldoutModalRun(run);
                                setHoldoutConfirmChecked(false);
                                setHoldoutSummaryText('');
                              }}
                              className="h-7 px-2 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-[11px] text-amber-200 flex items-center gap-1 cursor-pointer"
                            >
                              <Lock className="w-3 h-3" />
                              Holdout
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void onDeleteRun(run.id)}
                            className="p-1.5 rounded text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 cursor-pointer"
                            aria-label="حذف گزارش"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Hypotheses list */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
        <h3 className="text-sm font-semibold text-slate-100">
          کارت‌های فرضیه پیش‌ثبت‌شده ({hypotheses.length})
        </h3>
        {hypotheses.length === 0 ? (
          <div className="text-xs text-slate-400">
            هنوز فرضیه‌ای ثبت نشده است. از تب «آزمایش‌ها و بازار پوچ» می‌توانید فرضیه جدید پیش‌ثبت کنید.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {hypotheses.map((h) => (
              <div key={h.id} className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3 space-y-1">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-100">{h.title}</div>
                    <div className="text-[11px] text-slate-400">
                      {h.familyId}
                      {h.parentHypothesisId ? ` · والد: ${h.parentHypothesisId}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onDeleteHypothesis(h.id)}
                    className="p-1 text-slate-500 hover:text-rose-300 cursor-pointer"
                    aria-label="حذف فرضیه"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="text-[11px] text-slate-400">شرط رد: {h.invalidationRule || '—'}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Irreversible Final Holdout Modal */}
      {holdoutModalRun && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-xl border border-rose-500/50 bg-[#0e1420] p-5 space-y-4">
            <div className="flex items-center gap-2 text-rose-300 font-semibold text-sm">
              <Lock className="w-4 h-4" />
              هشدار مصرف دائمی Frozen Holdout
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              اجرای نهایی روی Holdout برای <strong>{holdoutModalRun.datasetId}</strong> ({holdoutModalRun.timeframe})
              به‌طور <strong>دائمی</strong> در پایگاه داده ثبت شده و این بازه برای همیشه{' '}
              <span className="text-rose-300 font-mono">consumed</span> علامت‌گذاری می‌شود.
            </p>
            <div>
              <label className="block text-xs text-slate-400 mb-1">خلاصه کاندید نهایی (در لاگ دائمی ذخیره می‌شود)</label>
              <input
                value={holdoutSummaryText}
                onChange={(e) => setHoldoutSummaryText(e.target.value)}
                placeholder="مثال: R3 high ER candidate validated"
                className="w-full h-9 rounded-lg border border-slate-700 bg-[#0b0f17] px-3 text-xs text-slate-100"
              />
            </div>
            <label className="flex items-start gap-2 text-xs text-amber-200 cursor-pointer">
              <input
                type="checkbox"
                checked={holdoutConfirmChecked}
                onChange={(e) => setHoldoutConfirmChecked(e.target.checked)}
                className="mt-0.5 accent-rose-500"
              />
              <span>آگاه هستم که این عمل غیرقابل بازگشت است و فقط یک‌بار باید برای کاندید نهایی انجام شود.</span>
            </label>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setHoldoutModalRun(null)}
                className="h-8 px-3 rounded-lg border border-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="button"
                disabled={!holdoutConfirmChecked || submittingHoldout}
                onClick={() => void handleConfirmHoldout()}
                className="h-8 px-4 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-40"
              >
                {submittingHoldout ? 'در حال اجرا...' : 'تأیید و مصرف دائمی Holdout'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
