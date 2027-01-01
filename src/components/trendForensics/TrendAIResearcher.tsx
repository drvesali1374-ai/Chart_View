import { Cpu, FlaskConical, ShieldCheck, Sparkles } from 'lucide-react';
import { useState } from 'react';
import type { TrendExperiment, TrendHypothesis, TrendNullMarketReport } from '../../types/trendForensics';
import {
  proposeTrendHypothesesRemote,
  runTrendNullMarketRemote,
  testTrendHypothesisRemote,
} from '../../services/trendForensicsApi';
import { NullMarketBadge, formatFaTime } from './TrendForensicsHelpers';

interface TrendAIResearcherProps {
  activeRunId?: string;
  aiConfigured: boolean;
  hypotheses: TrendHypothesis[];
  experiments: TrendExperiment[];
  onRefresh: () => Promise<void>;
}

const HYP_STATUS_META: Record<string, { label: string; cls: string }> = {
  not_tested: { label: 'آزمون‌نشده', cls: 'border-slate-700 bg-slate-900 text-slate-400' },
  hypothesis: { label: 'فرضیه خام', cls: 'border-slate-700 bg-slate-900 text-slate-400' },
  test_running: { label: 'در حال آزمون', cls: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300' },
  supported: { label: 'پشتیبانی‌شده (FDR)', cls: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' },
  rejected: { label: 'ردشده', cls: 'border-rose-500/40 bg-rose-500/10 text-rose-300' },
  inconclusive: { label: 'نامشخص', cls: 'border-amber-500/40 bg-amber-500/10 text-amber-200' },
  draft: { label: 'پیش‌نویس', cls: 'border-slate-700 bg-slate-900 text-slate-400' },
};

export function TrendAIResearcher({
  activeRunId,
  aiConfigured,
  hypotheses,
  experiments,
  onRefresh,
}: TrendAIResearcherProps) {
  const [busy, setBusy] = useState<'offline' | 'gemini' | 'null' | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nullReport, setNullReport] = useState<TrendNullMarketReport | null>(null);

  const runPropose = async (mode: 'offline' | 'gemini') => {
    setBusy(mode);
    setError(null);
    try {
      await proposeTrendHypothesesRemote({ runId: activeRunId, mode });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تولید فرضیه');
    } finally {
      setBusy(null);
    }
  };

  const runNull = async () => {
    setBusy('null');
    setError(null);
    try {
      const report = await runTrendNullMarketRemote(activeRunId);
      setNullReport(report);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در آزمون بازار تصادفی');
    } finally {
      setBusy(null);
    }
  };

  const handleTestHypothesis = async (hypId: string) => {
    setTestingId(hypId);
    setError(null);
    try {
      await testTrendHypothesisRemote(hypId);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در اجرای آزمون قطعی فرضیه');
    } finally {
      setTestingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-800 bg-[#111827] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="text-sm font-medium text-slate-100">پژوهشگر آفلاین قطعی و Gemini (با طرحواره مشترک فرضیه)</div>
          <p className="text-xs text-slate-400">
            فرضیه‌های هوش مصنوعی همواره با وضعیت «آزمون‌نشده» ثبت می‌شوند و تنها با آزمون قطعی به وضعیت نهایی می‌رسند.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void runPropose('offline')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-slate-950 cursor-pointer"
          >
            <Cpu className="w-3.5 h-3.5" />
            {busy === 'offline' ? 'در حال تحلیل...' : 'پیشنهاد فرضیه آفلاین'}
          </button>
          <button
            type="button"
            disabled={busy !== null || !aiConfigured}
            onClick={() => void runPropose('gemini')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/15 hover:bg-violet-500/25 disabled:opacity-40 px-3 py-1.5 text-xs text-violet-300 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {busy === 'gemini' ? 'در حال پرس‌وجو...' : 'پیشنهاد با Gemini'}
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void runNull()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-3 py-1.5 text-xs text-slate-200 cursor-pointer"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            {busy === 'null' ? 'در حال اجرا...' : 'آزمون Null-Market (۶ بذر)'}
          </button>
        </div>
      </div>

      {error && <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{error}</div>}
      {nullReport && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs space-y-1.5 ${
            nullReport.status === 'PASS'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
              : nullReport.status === 'INCONCLUSIVE'
                ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
          }`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <NullMarketBadge status={nullReport.status ?? (nullReport.passedSanityCheck ? 'PASS' : 'FAIL')} />
            <span className="tabular-nums text-[11px] opacity-85">
              واقعی: {nullReport.realFdrSurvivorsCount} · میانگین تصادفی: {nullReport.nullAvgFdrSurvivorsCount}
              {nullReport.nullCiHigh !== undefined ? ` (CI بالا=${nullReport.nullCiHigh})` : ''}
              {nullReport.succeededSeeds !== undefined ? ` · بذرهای موفق: ${nullReport.succeededSeeds}/${nullReport.runsCount}` : ''}
            </span>
          </div>
          <div>{nullReport.summaryFa}</div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {hypotheses.map((h) => {
          const st = HYP_STATUS_META[h.status] ?? HYP_STATUS_META.not_tested;
          return (
            <div key={h.id} className="rounded-xl border border-slate-800 bg-[#111827] p-4 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="text-sm font-semibold text-slate-100">{h.titleFa}</div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className={`rounded border px-1.5 py-0.5 text-[10px] whitespace-nowrap ${st.cls}`}>
                    {st.label}
                  </span>
                  <span className={`rounded px-2 py-0.5 text-[10px] whitespace-nowrap ${h.source === 'gemini_ai' ? 'bg-violet-500/20 text-violet-300' : 'bg-sky-500/20 text-sky-300'}`}>
                    {h.source === 'gemini_ai' ? 'Gemini AI' : 'موتور آفلاین'}
                  </span>
                </div>
              </div>
              <p className="text-xs text-slate-300 leading-5">{h.statementFa}</p>
              <div className="text-[11px] text-slate-400">{h.rationaleFa}</div>
              {h.testResultSummary && (
                <div className="rounded-lg bg-slate-900/70 border border-slate-800 px-2.5 py-1.5 text-[11px] text-slate-300">
                  {h.testResultSummary.noteFa}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-800/80">
                <div className="text-[10px] text-amber-300/90">{h.expectedMechanismFa}</div>
                <button
                  type="button"
                  disabled={testingId === h.id}
                  onClick={() => void handleTestHypothesis(h.id)}
                  className="inline-flex items-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 disabled:opacity-50 px-2.5 py-1 text-[11px] text-cyan-200 cursor-pointer whitespace-nowrap"
                >
                  <FlaskConical className="w-3 h-3" />
                  {testingId === h.id ? 'در حال آزمون...' : 'اجرای آزمون قطعی'}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {experiments.length > 0 && (
        <div className="rounded-xl border border-slate-800 bg-[#111827] overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-800 text-xs font-medium text-slate-300">
            دفتر کل آزمون‌ها (Trial Ledger — {experiments.length} ثبت اخیر)
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-900/70 text-slate-400">
                <tr>
                  <th className="px-3 py-2 font-medium">#</th>
                  <th className="px-3 py-2 font-medium">آزمون</th>
                  <th className="px-3 py-2 font-medium">Cohen’s d</th>
                  <th className="px-3 py-2 font-medium">FDR q</th>
                  <th className="px-3 py-2 font-medium">نتیجه</th>
                  <th className="px-3 py-2 font-medium">زمان</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {experiments.slice(0, 20).map((ex) => (
                  <tr key={ex.id}>
                    <td className="px-3 py-2 tabular-nums text-slate-500">{ex.trialIndex}</td>
                    <td className="px-3 py-2 text-slate-200">{ex.nameFa}</td>
                    <td className="px-3 py-2 tabular-nums text-slate-300">{ex.effectSize ?? '—'}</td>
                    <td className="px-3 py-2 tabular-nums text-slate-300">{ex.fdrQValue ?? '—'}</td>
                    <td className="px-3 py-2 text-slate-300">
                      {ex.outcome === 'supported' ? 'تایید FDR' : ex.outcome === 'rejected' ? 'ردشده' : 'نامشخص'}
                    </td>
                    <td className="px-3 py-2 text-slate-400">{formatFaTime(ex.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
