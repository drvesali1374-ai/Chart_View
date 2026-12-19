import { GitBranch, ArrowLeft } from 'lucide-react';
import type { StrategyCandidate } from '../../types/discovery';
import { ARCHETYPE_LABELS_FA } from '../../core/discovery/generator';

interface Props {
  candidates: StrategyCandidate[];
  onInspect: (candidateId: string) => void;
}

export function EvolutionTreeTab({ candidates, onInspect }: Props) {
  if (candidates.length === 0) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-10 text-center text-sm text-slate-400">
        هنوز کاندیدی برای نمایش شجره‌نامه تکامل تولید نشده است. یک جلسه کشف را آغاز کنید.
      </div>
    );
  }

  const byId = new Map<string, StrategyCandidate>();
  for (const c of candidates) byId.set(c.id, c);

  const generations = [...new Set(candidates.map((c) => c.generation))].sort((a, b) => a - b);

  return (
    <div className="space-y-5">
      {generations.map((gen) => {
        const list = candidates
          .filter((c) => c.generation === gen)
          .sort((a, b) => b.score - a.score);
        return (
          <div key={gen} className="space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-300 border-b border-slate-800 pb-1.5">
              <GitBranch className="w-4 h-4 text-violet-400" />
              <span>نسل {gen} {gen === 1 ? '(ایده‌پردازی و معماری‌های پایه)' : '(جهش هدفمند و ترکیب)'}</span>
              <span className="text-slate-500 font-normal">({list.length} کاندید)</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {list.map((c) => {
                const parent = c.parentId ? byId.get(c.parentId) : null;
                const statusColor =
                  c.status === 'validated' || c.status === 'promoted'
                    ? 'border-emerald-500/40 bg-emerald-500/5'
                    : c.status === 'rejected'
                      ? 'border-rose-500/30 bg-rose-500/5'
                      : 'border-amber-500/30 bg-amber-500/5';
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => onInspect(c.id)}
                    className={`text-right rounded-lg border p-3 transition-colors hover:border-violet-400/70 cursor-pointer ${statusColor}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-xs font-semibold text-slate-100 leading-snug">{c.name}</div>
                      <span className="text-[11px] font-mono text-slate-300 shrink-0" dir="ltr">
                        {c.score}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1">
                      {ARCHETYPE_LABELS_FA[c.rootArchetype]}
                    </div>
                    {parent && (
                      <div className="text-[11px] text-violet-300/90 mt-1.5 flex items-center gap-1 truncate">
                        <span>والد: {parent.name}</span>
                        <ArrowLeft className="w-3 h-3 shrink-0" />
                        <span className="font-mono" dir="ltr">{parent.score}</span>
                      </div>
                    )}
                    <div className="text-[11px] text-slate-300 mt-1.5 line-clamp-2">
                      تغییر: <bdi dir="auto">{c.diffSummary || '—'}</bdi>
                    </div>
                    <div className="flex items-center justify-between text-[11px] font-mono mt-2 pt-2 border-t border-slate-800/70 text-slate-300" dir="ltr">
                      <span>Disc: {c.discoveryMetrics?.netReturnPct ?? '—'}%</span>
                      <span>Val: {c.validationMetrics?.netReturnPct ?? '—'}%</span>
                      <span>T: {c.discoveryMetrics?.tradeCount ?? 0}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
