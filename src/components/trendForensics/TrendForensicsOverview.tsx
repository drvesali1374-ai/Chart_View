import { AlertTriangle, CheckCircle2, Pause, Play, ShieldAlert, Square, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { TrendForensicsRun, TrendKnowledgeSignal } from '../../types/trendForensics';
import { InfoTooltip, formatFaTime } from './TrendForensicsHelpers';

interface TrendForensicsOverviewProps {
  runs: TrendForensicsRun[];
  activeRun: TrendForensicsRun | null;
  knowledgeEnabled: boolean;
  knowledgeSignals: TrendKnowledgeSignal[];
  knowledgeNoteFa: string;
  onSelectRun: (runId: string) => void;
  onPauseRun: (runId: string) => void;
  onResumeRun: (runId: string) => void;
  onCancelRun: (runId: string) => void;
  onDeleteRun: (runId: string) => void;
  onToggleKnowledgeAdapter: (enabled: boolean) => void;
  onJumpToTab: (tab: 'events' | 'anatomy' | 'genomes' | 'library' | 'forecast') => void;
}

export function TrendForensicsOverview({
  runs,
  activeRun,
  knowledgeEnabled,
  knowledgeSignals,
  knowledgeNoteFa,
  onSelectRun,
  onPauseRun,
  onResumeRun,
  onCancelRun,
  onDeleteRun,
  onToggleKnowledgeAdapter,
  onJumpToTab,
}: TrendForensicsOverviewProps) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const sum = activeRun?.summary;

  return (
    <div className="space-y-4">
      {activeRun && (activeRun.status === 'running' || activeRun.status === 'paused' || activeRun.status === 'failed') && (
        <div className="rounded-xl border border-slate-700/80 bg-[#111827] p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-medium text-slate-100">
              {activeRun.name} — {activeRun.currentStepFa}
            </div>
            <div className="flex items-center gap-1.5">
              {activeRun.status === 'running' && (
                <button
                  type="button"
                  onClick={() => onPauseRun(activeRun.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-300 cursor-pointer"
                >
                  <Pause className="w-3.5 h-3.5" /> توقف موقت
                </button>
              )}
              {activeRun.status === 'paused' && (
                <button
                  type="button"
                  onClick={() => onResumeRun(activeRun.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-300 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" /> ازسرگیری
                </button>
              )}
              {(activeRun.status === 'running' || activeRun.status === 'paused') && (
                <button
                  type="button"
                  onClick={() => onCancelRun(activeRun.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-xs text-rose-300 cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" /> لغو
                </button>
              )}
            </div>
          </div>
          <div className="h-2 w-full rounded-full bg-slate-800 overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${activeRun.status === 'failed' ? 'bg-rose-500' : 'bg-sky-400'}`}
              style={{ width: `${Math.max(4, activeRun.progressPct)}%` }}
            />
          </div>
          {activeRun.errorMessage && (
            <div className="text-xs text-rose-300">{activeRun.errorMessage}</div>
          )}
        </div>
      )}

      {!activeRun || !sum ? (
        <div className="rounded-xl border border-slate-800 bg-[#111827] p-8 text-center space-y-2">
          <div className="text-base font-semibold text-slate-200">هنوز تحلیلی برای این مجموعه داده اجرا نشده است</div>
          <p className="text-xs text-slate-400 max-w-xl mx-auto leading-6">
            دکمه «تحلیل تاریخچه» در بالای صفحه را بزنید تا موتور چندروشی، روندهای واقعی صعودی و نزولی را کشف کند،
            آناتومی ۶ مرحله‌ای آن‌ها را با کنترل‌های هم‌تراز مقایسه کند و خانواده‌های رفتاری (ژنوم روند) را بسازد.
          </p>
        </div>
      ) : (
        <>
          {sum.warningsFa.length > 0 && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 space-y-1.5">
              {sum.warningsFa.map((w, idx) => (
                <div key={idx} className="flex items-start gap-2 text-xs text-amber-200 leading-5">
                  <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-amber-400" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {/* Clean KPI Strip */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-800 bg-[#111827] p-3.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>روندهای اجماعی</span>
                <InfoTooltip text="تعداد روندهایی که حداقل دو روش تشخیصی مستقل روی وقوع آن‌ها هم‌نظر بوده‌اند." />
              </div>
              <div className="mt-1.5 text-2xl font-bold text-slate-50 tabular-nums">{sum.totalConsensusEvents}</div>
              <div className="mt-1 text-[11px] text-slate-400">
                <span className="text-emerald-400">{sum.bullishEventsCount} صعودی</span> ·{' '}
                <span className="text-rose-400">{sum.bearishEventsCount} نزولی</span>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#111827] p-3.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>یافته‌های عبوری از FDR</span>
                <InfoTooltip text="تعداد ویژگی‌های پیش از روند که پس از اصلاح چندآزمونی Benjamini-Hochberg همچنان معنادار مانده‌اند." />
              </div>
              <div className="mt-1.5 text-2xl font-bold text-sky-400 tabular-nums">{sum.fdrSurvivorsCount}</div>
              <div className="mt-1 text-[11px] text-slate-400">از {sum.featuresEvaluatedCount} ویژگی علّی</div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#111827] p-3.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>ژنوم‌ها و موتیف‌ها</span>
                <InfoTooltip text="خانواده‌های تکرارشونده کشف‌شده در بخش Discovery بدون دست‌زدن به Holdout." />
              </div>
              <div className="mt-1.5 text-2xl font-bold text-violet-400 tabular-nums">{sum.genomesCount}</div>
              <div className="mt-1 text-[11px] text-slate-400">
                {sum.motifsCount} موتیف · {sum.discordsCount} دیسکورد · {sum.shapeletsCount} شپلت
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#111827] p-3.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>آزمون Null-Market</span>
                <InfoTooltip text="مقایسه یافته‌های واقعی با بازارهای کاملاً تصادفی (Random Walk) برای جلوگیری از توهم الگو." />
              </div>
              <div className="mt-1.5 flex items-center gap-1.5 text-sm font-semibold">
                {sum.nullMarketPassed === true ? (
                  <span className="text-emerald-400 inline-flex items-center gap-1">
                    <CheckCircle2 className="w-4 h-4" /> موفق
                  </span>
                ) : sum.nullMarketPassed === false ? (
                  <span className="text-rose-400 inline-flex items-center gap-1">
                    <ShieldAlert className="w-4 h-4" /> هشدار
                  </span>
                ) : (
                  <span className="text-slate-400">اجرانشده</span>
                )}
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                {sum.holdoutLockedBars} کندل Holdout قفل شده
              </div>
            </div>
          </div>

          {/* Quick workflow links */}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => onJumpToTab('events')} className="rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-3 py-1.5 text-xs text-slate-200 cursor-pointer">
              بررسی روندهای واقعی
            </button>
            <button type="button" onClick={() => onJumpToTab('anatomy')} className="rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-3 py-1.5 text-xs text-slate-200 cursor-pointer">
              آناتومی ۶ مرحله‌ای
            </button>
            <button type="button" onClick={() => onJumpToTab('genomes')} className="rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-3 py-1.5 text-xs text-slate-200 cursor-pointer">
              ژنوم‌ها و ذخیره مدل
            </button>
            <button type="button" onClick={() => onJumpToTab('forecast')} className="rounded-lg border border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 px-3 py-1.5 text-xs text-sky-300 cursor-pointer">
              اعمال روی نماد دیگر و دفتر پیش‌بینی
            </button>
          </div>
        </>
      )}

      {/* Controlled read-only Adaptive v13 Knowledge Adapter */}
      <div className="rounded-xl border border-slate-800 bg-[#111827] p-4 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-slate-100">اتصال اختیاری فقط‌خواندنی به سیستم تطبیقی v13</span>
            <InfoTooltip text="به‌طور پیش‌فرض غیرفعال است. تنها مدل‌های تاییدشده را بدون هیچ‌گونه معامله خودکار نمایش می‌دهد." />
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={knowledgeEnabled}
              onChange={(e) => onToggleKnowledgeAdapter(e.target.checked)}
              className="accent-emerald-500"
            />
            {knowledgeEnabled ? 'فعال (فقط‌خواندنی)' : 'غیرفعال (پیش‌فرض امن)'}
          </label>
        </div>
        <div className="text-xs text-slate-400">{knowledgeNoteFa}</div>
        {knowledgeEnabled && knowledgeSignals.length > 0 && (
          <div className="pt-2 space-y-1 text-xs text-slate-300">
            {knowledgeSignals.slice(0, 4).map((sig, i) => (
              <div key={i} className="flex items-center justify-between rounded-lg bg-slate-900/80 px-3 py-1.5 border border-slate-800">
                <span>{sig.modelName} v{sig.modelVersion} ({sig.direction === 'bullish' ? 'صعودی' : 'نزولی'})</span>
                <span className="tabular-nums text-emerald-300">امتیاز خام: {sig.rawScore.toFixed(2)}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Run History */}
      {runs.length > 0 && (
        <div className="rounded-xl border border-slate-800 bg-[#111827] overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-800 text-xs font-medium text-slate-300">تاریخچه اجراها</div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-900/70 text-slate-400">
                <tr>
                  <th className="px-3 py-2 font-medium">نام اجرا</th>
                  <th className="px-3 py-2 font-medium">نماد / TF</th>
                  <th className="px-3 py-2 font-medium">وضعیت</th>
                  <th className="px-3 py-2 font-medium">روندها</th>
                  <th className="px-3 py-2 font-medium">تاریخ</th>
                  <th className="px-3 py-2 font-medium">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {runs.map((r) => (
                  <tr
                    key={r.id}
                    className={`hover:bg-slate-800/40 ${activeRun?.id === r.id ? 'bg-sky-500/5' : ''}`}
                  >
                    <td className="px-3 py-2 text-slate-200">
                      <button type="button" onClick={() => onSelectRun(r.id)} className="hover:text-sky-400 cursor-pointer text-right">
                        {r.name}
                      </button>
                    </td>
                    <td className="px-3 py-2 text-slate-300 tabular-nums">{r.symbol} · {r.timeframe}</td>
                    <td className="px-3 py-2 text-slate-300">{r.status === 'completed' ? 'تکمیل‌شده' : r.status}</td>
                    <td className="px-3 py-2 tabular-nums text-slate-300">{r.summary?.totalConsensusEvents ?? '—'}</td>
                    <td className="px-3 py-2 text-slate-400">{formatFaTime(r.startedAt)}</td>
                    <td className="px-3 py-2">
                      {confirmDeleteId === r.id ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              onDeleteRun(r.id);
                              setConfirmDeleteId(null);
                            }}
                            className="rounded bg-rose-600 px-2 py-0.5 text-[11px] text-white cursor-pointer"
                          >
                            حذف
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded bg-slate-700 px-2 py-0.5 text-[11px] text-slate-200 cursor-pointer"
                          >
                            انصراف
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(r.id)}
                          aria-label="حذف اجرا"
                          className="text-slate-500 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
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
