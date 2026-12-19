import { useMemo, useState } from 'react';
import { AlertTriangle, Eye, GitCompare, Lock, Trash2, X } from 'lucide-react';
import type {
  CrossDatasetResult,
  EventStudyResult,
  HypothesisStatus,
  InteractionExplorerResult,
  NullMarketReport,
  R7AResult,
  R7BResult,
  ResearchDecisionLabel,
  ResearchHypothesis,
  ResearchLedgerStats,
  ResearchRunRecord,
} from '../../types/research';
import {
  BlockStabilityChart,
  DeltaBarsChart,
  HorizonComparisonChart,
  InteractionHeatmap,
  MfeMaeRangeChart,
  NarrativeCard,
  SlippageStressChart,
} from './ResearchCharts';
import {
  FAILURE_REASON_LABELS,
  FAMILY_LABELS,
  HYPOTHESIS_STATUS_META,
  fmtPct,
  formatUtcDateTime,
  getDecisionStyle,
} from './researchUi';

interface ResearchLedgerTabProps {
  hypotheses: ResearchHypothesis[];
  runs: ResearchRunRecord[];
  stats?: ResearchLedgerStats | null;
  onUpdateHypothesisStatus?: (id: string, status: HypothesisStatus) => Promise<void>;
  onDeleteHypothesis: (id: string) => Promise<void>;
  onDeleteRun: (id: string) => Promise<void>;
  onEvaluateFinalHoldout: (sourceRunId: string, candidateSummary: string) => Promise<void>;
}

export function ResearchLedgerTab({
  hypotheses,
  runs,
  stats,
  onUpdateHypothesisStatus,
  onDeleteHypothesis,
  onDeleteRun,
  onEvaluateFinalHoldout,
}: ResearchLedgerTabProps) {
  const [filterDecision, setFilterDecision] = useState<'ALL' | ResearchDecisionLabel>('ALL');
  const [filterFamily, setFilterFamily] = useState<string>('ALL');
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [inspectRun, setInspectRun] = useState<ResearchRunRecord | null>(null);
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
      {/* Trial Count & Multiple-Testing Memory Strip */}
      {stats && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs tabular-nums">
            <div className="rounded-lg border border-slate-800 bg-[#0e1420] p-2.5">
              <div className="text-[11px] text-slate-400">کل آزمایش‌ها</div>
              <div className="text-base font-bold text-slate-100 mt-0.5">{stats.totalRuns}</div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#0e1420] p-2.5">
              <div className="text-[11px] text-slate-400">اجراهای اکتشافی</div>
              <div className="text-base font-bold text-sky-300 mt-0.5">{stats.exploratoryTrialsCount}</div>
            </div>
            <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-2.5">
              <div className="text-[11px] text-emerald-300">PASS</div>
              <div className="text-base font-bold text-emerald-200 mt-0.5">{stats.runsByDecision.PASS}</div>
            </div>
            <div className="rounded-lg border border-slate-700 bg-[#0e1420] p-2.5">
              <div className="text-[11px] text-slate-300">INCONCLUSIVE</div>
              <div className="text-base font-bold text-slate-200 mt-0.5">{stats.runsByDecision.INCONCLUSIVE}</div>
            </div>
            <div className="rounded-lg border border-rose-500/25 bg-rose-500/5 p-2.5">
              <div className="text-[11px] text-rose-300">KILL</div>
              <div className="text-base font-bold text-rose-200 mt-0.5">{stats.runsByDecision.KILL}</div>
            </div>
            <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 p-2.5">
              <div className="text-[11px] text-amber-300">مصرف Holdout</div>
              <div className="text-base font-bold text-amber-200 mt-0.5">{stats.holdoutRunsCount}</div>
            </div>
          </div>

          {stats.multipleTestingWarning && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
              <span>{stats.multipleTestingWarning}</span>
            </div>
          )}
        </div>
      )}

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
              برای دیدن نمودارها و تنظیمات کامل هر آزمایش، روی دکمه «جزئیات» کلیک کنید.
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
              <option value="interaction_discovery">کشف تعامل (2D)</option>
              <option value="cross_dataset_validation">میان‌نمادی</option>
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
                          <button
                            type="button"
                            onClick={() => setInspectRun(run)}
                            className="h-7 px-2 rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 flex items-center gap-1 cursor-pointer"
                          >
                            <Eye className="w-3 h-3" />
                            جزئیات
                          </button>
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

      {/* Hypotheses list with status updater & parent/child lineage */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
        <h3 className="text-sm font-semibold text-slate-100">
          کارت‌های فرضیه پیش‌ثبت‌شده ({hypotheses.length})
        </h3>
        {hypotheses.length === 0 ? (
          <div className="text-xs text-slate-400">
            هنوز فرضیه‌ای ثبت نشده است. از تب «آزمایش‌ها و بازار پوچ» یا «کشف روابط و تعامل‌ها» می‌توانید فرضیه جدید
            ثبت کنید.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {hypotheses.map((h) => {
              const parent = h.parentHypothesisId
                ? hypotheses.find((x) => x.id === h.parentHypothesisId)
                : null;
              const childrenCount = hypotheses.filter((x) => x.parentHypothesisId === h.id).length;
              const linkedRunsCount = runs.filter((r) => r.hypothesisId === h.id).length;
              const statusMeta = HYPOTHESIS_STATUS_META[h.status] ?? HYPOTHESIS_STATUS_META.active;
              return (
                <div key={h.id} className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-100">{h.title}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {h.familyId} · {linkedRunsCount} اجرا
                        {childrenCount > 0 ? ` · ${childrenCount} فرضیه فرزند` : ''}
                      </div>
                      {parent && (
                        <div className="text-[10px] text-sky-300 mt-0.5">والد: {parent.title}</div>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {onUpdateHypothesisStatus ? (
                        <select
                          value={h.status}
                          onChange={(e) => void onUpdateHypothesisStatus(h.id, e.target.value as HypothesisStatus)}
                          className={`h-6 px-1.5 rounded text-[10px] font-medium cursor-pointer bg-[#0e1420] border ${statusMeta.className}`}
                        >
                          <option value="draft">پیش‌نویس</option>
                          <option value="active">در حال بررسی</option>
                          <option value="passed">تأیید‌شده</option>
                          <option value="killed">ردشده</option>
                          <option value="inconclusive">نامشخص</option>
                        </select>
                      ) : (
                        <span className={`px-2 py-0.5 rounded text-[10px] ${statusMeta.className}`}>
                          {statusMeta.label}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => void onDeleteHypothesis(h.id)}
                        className="p-1 text-slate-500 hover:text-rose-300 cursor-pointer"
                        aria-label="حذف فرضیه"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-400">شرط رد: {h.invalidationRule || '—'}</div>
                  {h.notes && <div className="text-[11px] text-slate-500 line-clamp-2">{h.notes}</div>}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Run Detail Inspection Modal */}
      {inspectRun && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-xl border border-slate-700 bg-[#0e1420] p-5 space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">{inspectRun.summary.headline}</h3>
                <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                  {inspectRun.id} · {inspectRun.familyId} · {inspectRun.datasetId} · {inspectRun.timeframe} ·{' '}
                  {inspectRun.splitSegment} · {formatUtcDateTime(inspectRun.createdAt)}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className={`px-2.5 py-0.5 rounded text-xs font-semibold ${getDecisionStyle(inspectRun.decisionLabel).className}`}>
                  {inspectRun.decisionLabel}
                </span>
                <button
                  type="button"
                  onClick={() => setInspectRun(null)}
                  className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
                  aria-label="بستن جزئیات"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {inspectRun.config && (
              <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-2.5 text-[11px] text-slate-300 font-mono" dir="ltr">
                Config: {JSON.stringify(inspectRun.config)}
              </div>
            )}

            {/* Dynamic payload rendering */}
            {inspectRun.familyId === 'interaction_discovery' && (
              <div className="space-y-3">
                <NarrativeCard narrative={(inspectRun.payload as InteractionExplorerResult).narrative} />
                <InteractionHeatmap
                  result={inspectRun.payload as InteractionExplorerResult}
                  selectedCellKey={null}
                  onSelectCell={() => undefined}
                />
              </div>
            )}

            {inspectRun.familyId === 'cross_dataset_validation' && (
              <div className="space-y-3">
                <NarrativeCard narrative={(inspectRun.payload as CrossDatasetResult).narrative} />
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse tabular-nums">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400 text-right">
                        <th className="py-1.5 px-2">نماد</th>
                        <th className="py-1.5 px-2">N / N_eff</th>
                        <th className="py-1.5 px-2">Δ</th>
                        <th className="py-1.5 px-2">وضعیت</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {(inspectRun.payload as CrossDatasetResult).entries.map((e) => (
                        <tr key={e.datasetId}>
                          <td className="py-1.5 px-2 text-slate-200">
                            {e.symbol} ({e.exchange})
                          </td>
                          <td className="py-1.5 px-2 text-slate-300" dir="ltr">
                            {e.nEvents} / {e.nEff}
                          </td>
                          <td className="py-1.5 px-2 text-slate-200" dir="ltr">
                            {fmtPct(e.diffVsControlPct)}
                          </td>
                          <td className="py-1.5 px-2">{e.decision}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {(inspectRun.familyId === 'R1_taker_flow' ||
              inspectRun.familyId === 'R2_compression' ||
              inspectRun.familyId === 'R3_path_efficiency' ||
              inspectRun.familyId === 'R4_post_shock') && (() => {
              const ev = inspectRun.payload as EventStudyResult;
              const grp = ev.groups?.find((g) => g.decision === 'PASS') ?? ev.groups?.[0];
              const h = grp?.horizons[Math.min(1, (grp?.horizons.length ?? 1) - 1)];
              return (
                <div className="space-y-3">
                  {ev.narrative && <NarrativeCard narrative={ev.narrative} />}
                  {grp && h && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <HorizonComparisonChart
                        horizons={grp.horizons}
                        isMagnitude={grp.directionBias === 'magnitude'}
                      />
                      <MfeMaeRangeChart horizon={h} />
                      <BlockStabilityChart blocks={h.blockSigns} stabilityPct={h.blockStabilityPct} />
                      <SlippageStressChart stress={h.slippageStress} />
                    </div>
                  )}
                </div>
              );
            })()}

            {inspectRun.familyId === 'R7A_notrade_filter' && (() => {
              const r7a = inspectRun.payload as R7AResult;
              return (
                <DeltaBarsChart
                  title={`${r7a.featureLabel} — ${r7a.strategyId}`}
                  items={[
                    { label: 'PnL پایه', value: r7a.initialNetPnlValue },
                    { label: 'PnL فیلترشده', value: r7a.keptNetPnlValue },
                    { label: 'بهبود خالص', value: r7a.netImprovementValue },
                  ]}
                />
              );
            })()}

            {inspectRun.familyId === 'R7B_exit_diagnostic' && (() => {
              const r7b = inspectRun.payload as R7BResult;
              return (
                <div className="space-y-2">
                  <div className="text-xs text-amber-300 font-semibold">{r7b.banner}</div>
                  <DeltaBarsChart
                    title="ΔPnL حالت‌های خروج خلاف‌واقع"
                    items={r7b.variants.map((v) => ({ label: v.label, value: v.deltaNetPnlValue }))}
                  />
                </div>
              );
            })()}

            {inspectRun.familyId === 'null_market' && (
              <div className="text-xs text-slate-200 leading-relaxed">
                {(inspectRun.payload as NullMarketReport).explanation}
              </div>
            )}
          </div>
        </div>
      )}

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
              با <strong>همان پارامترها و هزینه‌های ثبت‌شده</strong> اجرا شده، به‌طور <strong>دائمی</strong> در پایگاه
              داده ثبت و این بازه برای همیشه <span className="text-rose-300 font-mono">consumed</span> علامت‌گذاری
              می‌شود.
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
