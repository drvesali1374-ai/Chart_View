import { Archive, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { TrendModel, TrendModelMetrics, TrendModelVersion } from '../../types/trendForensics';
import { MODEL_ALGORITHM_LABELS_FA } from '../../core/trendForensics/defaults';
import { ModelStatusBadge, formatFaTime } from './TrendForensicsHelpers';
import { fetchTrendModelDetailRemote } from '../../services/trendForensicsApi';

interface TrendPatternLibraryProps {
  models: TrendModel[];
  onArchiveToggle: (model: TrendModel) => Promise<void>;
  onDeleteModel: (id: string) => Promise<void>;
  onGoToApply: (modelId: string) => void;
}

export function TrendPatternLibrary({
  models,
  onArchiveToggle,
  onDeleteModel,
  onGoToApply,
}: TrendPatternLibraryProps) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [detail, setDetail] = useState<{
    model: TrendModel;
    versions: TrendModelVersion[];
    metrics: TrendModelMetrics[];
  } | null>(null);

  const openDetail = async (id: string) => {
    const res = await fetchTrendModelDetailRemote(id);
    setDetail(res);
  };

  return (
    <div className="space-y-4">
      {models.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-[#111827] p-8 text-center text-xs text-slate-400">
          هنوز مدلی در کتابخانه ذخیره نشده است. از تب «ژنوم‌های روند»، یک الگوی کشف‌شده را به‌عنوان مدل ذخیره کنید.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {models.map((m) => (
            <div key={m.id} className="rounded-xl border border-slate-800 bg-[#111827] p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={() => void openDetail(m.id)}
                    className="text-sm font-semibold text-slate-100 hover:text-sky-400 cursor-pointer text-right"
                  >
                    {m.name}
                  </button>
                  <div className="mt-0.5 text-[11px] text-slate-400">
                    {MODEL_ALGORITHM_LABELS_FA[m.algorithm]} · نسخه {m.activeVersion} · {m.sourceSymbol} ({m.sourceTimeframe})
                  </div>
                </div>
                <ModelStatusBadge status={m.status} />
              </div>

              <div className="grid grid-cols-3 gap-2 text-[11px]">
                <div className="rounded-lg bg-slate-900/70 p-2">
                  <div className="text-slate-500">جهت</div>
                  <div className={m.direction === 'bullish' ? 'text-emerald-400 mt-0.5' : 'text-rose-400 mt-0.5'}>
                    {m.direction === 'bullish' ? 'صعودی' : 'نزولی'}
                  </div>
                </div>
                <div className="rounded-lg bg-slate-900/70 p-2">
                  <div className="text-slate-500">Precision / F1</div>
                  <div className="text-slate-200 tabular-nums mt-0.5">
                    {m.validationSummary?.precision !== null && m.validationSummary?.precision !== undefined
                      ? `${(m.validationSummary.precision * 100).toFixed(0)}%`
                      : '—'}{' '}
                    /{' '}
                    {m.validationSummary?.f1 !== null && m.validationSummary?.f1 !== undefined
                      ? m.validationSummary.f1.toFixed(2)
                      : '—'}
                  </div>
                </div>
                <div className="rounded-lg bg-slate-900/70 p-2">
                  <div className="text-slate-500">کالیبراسیون</div>
                  <div className="text-slate-300 mt-0.5">
                    {m.validationSummary?.isCalibrated ? 'احتمال کالیبره' : 'فقط امتیاز خام'}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onGoToApply(m.id)}
                    className="rounded-lg bg-sky-500 hover:bg-sky-400 px-3 py-1 text-xs font-medium text-slate-950 cursor-pointer"
                  >
                    اعمال روی نماد
                  </button>
                  <button
                    type="button"
                    onClick={() => void openDetail(m.id)}
                    className="rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-2.5 py-1 text-xs text-slate-200 cursor-pointer"
                  >
                    جزئیات و نسخه‌ها
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void onArchiveToggle(m)}
                    aria-label="آرشیو"
                    className="text-slate-500 hover:text-amber-400 cursor-pointer p-1"
                  >
                    <Archive className="w-3.5 h-3.5" />
                  </button>
                  {confirmDeleteId === m.id ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          void onDeleteModel(m.id);
                          setConfirmDeleteId(null);
                        }}
                        className="rounded bg-rose-600 px-2 py-0.5 text-[11px] text-white cursor-pointer"
                      >
                        تایید حذف
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded bg-slate-700 px-2 py-0.5 text-[11px] text-slate-200 cursor-pointer"
                      >
                        انصراف
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(m.id)}
                      aria-label="حذف مدل"
                      className="text-slate-500 hover:text-rose-400 cursor-pointer p-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {detail && (
        <div className="rounded-xl border border-sky-500/40 bg-[#0e1420] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold text-sky-300">{detail.model.name} — نسخه‌های تغییرناپذیر</div>
            <button
              type="button"
              onClick={() => setDetail(null)}
              className="text-xs text-slate-400 hover:text-slate-100 cursor-pointer"
            >
              بستن
            </button>
          </div>
          <div className="text-xs text-slate-400 font-mono">
            Fingerprint: {detail.model.modelFingerprint} · DataTier: {detail.model.sourceDataTier}
          </div>
          <div className="space-y-1.5">
            {detail.versions.map((v) => (
              <div key={v.id} className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
                <span className="text-slate-200">نسخه v{v.version} ({v.isImmutable ? 'تغییرناپذیر' : 'پیش‌نویس'}) · {formatFaTime(v.createdAt)}</span>
                <span className="text-slate-400">{v.calibration.noteFa}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
