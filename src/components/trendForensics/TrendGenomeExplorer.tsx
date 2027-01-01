import { useState } from 'react';
import { BookmarkPlus } from 'lucide-react';
import type {
  TrendGenome,
  TrendModelAlgorithmId,
  TrendMotifOrDiscord,
  TrendShapelet,
} from '../../types/trendForensics';
import { MODEL_ALGORITHM_LABELS_FA } from '../../core/trendForensics/defaults';
import { MiniSparkline, formatFaTime } from './TrendForensicsHelpers';

interface TrendGenomeExplorerProps {
  genomes: TrendGenome[];
  motifsAndDiscords: TrendMotifOrDiscord[];
  shapelets: TrendShapelet[];
  onSaveAsModel: (genome: TrendGenome, algorithm: TrendModelAlgorithmId) => Promise<void>;
  onOpenGenomeOnChart: (genome: TrendGenome, focusTimeMs: number) => void;
}

export function TrendGenomeExplorer({
  genomes,
  motifsAndDiscords,
  shapelets,
  onSaveAsModel,
  onOpenGenomeOnChart,
}: TrendGenomeExplorerProps) {
  const [selectedAlg, setSelectedAlg] = useState<TrendModelAlgorithmId>('prototype_matching');
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const handleSave = async (g: TrendGenome) => {
    setSavingId(g.id);
    setSavedNotice(null);
    try {
      await onSaveAsModel(g, selectedAlg);
      setSavedNotice(`مدل «${g.name}» با الگوریتم ${MODEL_ALGORITHM_LABELS_FA[selectedAlg]} در کتابخانه ذخیره شد.`);
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#111827] px-4 py-2.5">
        <div className="text-xs text-slate-300">
          {genomes.length} خانواده رفتاری (ژنوم روند) شناسایی شده است. برای ذخیره به‌عنوان مدل پیش‌بینی، الگوریتم را انتخاب کنید:
        </div>
        <select
          value={selectedAlg}
          onChange={(e) => setSelectedAlg(e.target.value as TrendModelAlgorithmId)}
          className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-200"
        >
          {Object.entries(MODEL_ALGORITHM_LABELS_FA).map(([id, label]) => (
            <option key={id} value={id}>{label}</option>
          ))}
        </select>
      </div>

      {savedNotice && (
        <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-300">
          {savedNotice}
        </div>
      )}

      {genomes.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-[#111827] p-8 text-center text-xs text-slate-400">
          هنوز ژنوم روندی استخراج نشده است. ابتدا یک تحلیل تاریخچه با تعداد روند کافی اجرا کنید.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {genomes.map((g) => (
            <div key={g.id} className="flex flex-col rounded-xl border border-slate-800 bg-[#111827] p-4 gap-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className={`text-sm font-semibold ${g.direction === 'bullish' ? 'text-emerald-300' : 'text-rose-300'}`}>
                      {g.name}
                    </span>
                    <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 whitespace-nowrap">
                      {g.validityStatus === 'validated'
                        ? 'اعتبارسنجی‌شده'
                        : g.validityStatus === 'structurally_consistent'
                          ? 'سازگار ساختاری'
                          : g.validityStatus === 'candidate'
                            ? 'کاندید'
                            : g.validityStatus === 'weak'
                              ? 'ضعیف'
                              : 'اکتشافی'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-400 leading-5">{g.descriptionFa}</p>
                </div>
                <MiniSparkline
                  values={g.representativeSequence}
                  color={g.direction === 'bullish' ? '#10b981' : '#f43f5e'}
                  width={110}
                  height={38}
                />
              </div>

              <div className="grid grid-cols-3 gap-2 text-[11px]">
                <div className="rounded-lg bg-slate-900/70 p-2">
                  <div className="text-slate-500">نمونه / N_eff</div>
                  <div className="text-slate-200 tabular-nums mt-0.5">{g.memberCount} / {g.effectiveSampleSize}</div>
                </div>
                <div className="rounded-lg bg-slate-900/70 p-2">
                  <div className="text-slate-500">میانگین حرکت</div>
                  <div className="text-slate-200 tabular-nums mt-0.5">{g.discoveryStats.avgMovePct}% ({g.discoveryStats.avgMoveAtr} ATR)</div>
                </div>
                <div className="rounded-lg bg-slate-900/70 p-2">
                  <div className="text-slate-500">پایداری / انسجام</div>
                  <div className="text-slate-200 tabular-nums mt-0.5">
                    {g.validationStats
                      ? `${g.validationStats.directionConsistencyPct}% (${g.validationStats.eventCount})`
                      : '—'}
                  </div>
                </div>
              </div>

              {/* Sample instances */}
              <div className="space-y-1">
                <div className="text-[11px] text-slate-400">نمونه‌های واقعی (کلیک برای نمایش span روی نمودار):</div>
                <div className="flex flex-wrap gap-1.5">
                  {g.instances.slice(0, 4).map((inst) => {
                    const t = inst.firstKnownAt ?? inst.retrospectiveStartTime;
                    return (
                      <button
                        key={inst.eventId}
                        type="button"
                        onClick={() => onOpenGenomeOnChart(g, t)}
                        className="rounded-md border border-slate-700 bg-slate-900 hover:border-cyan-500/50 px-2 py-1 text-[10px] text-slate-300 tabular-nums cursor-pointer"
                      >
                        {formatFaTime(t)}
                        {inst.firstKnownAt === null ? ' (Label)' : ''} · {inst.movePct.toFixed(1)}%
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-auto flex items-center justify-between pt-2 border-t border-slate-800/80">
                <span className="text-[10px] text-slate-500 font-mono">FP: {g.fingerprint.slice(0, 8)}</span>
                <button
                  type="button"
                  disabled={savingId === g.id}
                  onClick={() => void handleSave(g)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-slate-950 cursor-pointer"
                >
                  <BookmarkPlus className="w-3.5 h-3.5" />
                  {savingId === g.id ? 'در حال ذخیره...' : 'ذخیره به‌عنوان مدل الگو'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Motifs, Discords & Shapelets */}
      {(motifsAndDiscords.length > 0 || shapelets.length > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          {motifsAndDiscords.map((m) => (
            <div key={m.id} className="rounded-xl border border-slate-800 bg-[#111827] p-3 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-200">{m.kind === 'motif' ? 'موتیف تکرارشونده' : 'دیسکورد / الگوی نادر'}</div>
                <div className="text-[11px] text-slate-400 mt-0.5 leading-4">{m.descriptionFa}</div>
              </div>
              <MiniSparkline values={m.normalizedPattern} color={m.kind === 'motif' ? '#38bdf8' : '#f59e0b'} width={84} height={30} />
            </div>
          ))}
          {shapelets.map((s) => (
            <div key={s.id} className="rounded-xl border border-slate-800 bg-[#111827] p-3 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-medium text-violet-300">شپلت تمایزگر</div>
                <div className="text-[11px] text-slate-400 mt-0.5 leading-4">{s.descriptionFa}</div>
              </div>
              <MiniSparkline values={s.values} color="#a78bfa" width={84} height={30} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
