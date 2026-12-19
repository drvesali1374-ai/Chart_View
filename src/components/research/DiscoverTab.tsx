import { useState } from 'react';
import { AlertTriangle, Compass, Play, Sparkles } from 'lucide-react';
import type { TimeframeId } from '../../types/market';
import type {
  DirectionExpectation,
  InteractionCellResult,
  InteractionExplorerResult,
  InteractionFeatureId,
  ResearchDatasetProvenance,
  ResearchEventFamilyId,
} from '../../types/research';
import { INTERACTION_FEATURE_META } from '../../core/research/discovery';
import { InteractionHeatmap, NarrativeCard } from './ResearchCharts';
import { fmtPct, getDecisionStyle } from './researchUi';

interface DiscoverTabProps {
  datasetId: string;
  timeframe: TimeframeId;
  provenance: ResearchDatasetProvenance | null;
  latestInteraction: InteractionExplorerResult | null;
  running: boolean;
  onRunInteraction: (payload: {
    featureA: InteractionFeatureId;
    featureB: InteractionFeatureId;
    horizonBars: number;
    directionMode: 'signed_long' | 'magnitude';
  }) => Promise<void>;
  onPromoteCandidate: (payload: {
    familyId: ResearchEventFamilyId;
    title: string;
    directionExpectation: DirectionExpectation;
    invalidationRule: string;
    notes: string;
  }) => Promise<void>;
}

const FEATURE_OPTIONS: InteractionFeatureId[] = [
  'volTermRatio',
  'atrPercentile',
  'activityRatio',
  'pathEfficiency',
  'clv',
  'absBodyAtr',
  'takerImbalance',
  'utcSession',
];

export function DiscoverTab({
  datasetId,
  timeframe,
  provenance,
  latestInteraction,
  running,
  onRunInteraction,
  onPromoteCandidate,
}: DiscoverTabProps) {
  const [featureA, setFeatureA] = useState<InteractionFeatureId>('volTermRatio');
  const [featureB, setFeatureB] = useState<InteractionFeatureId>('activityRatio');
  const [horizonBars, setHorizonBars] = useState<number>(timeframe === '1h' ? 3 : 12);
  const [directionMode, setDirectionMode] = useState<'signed_long' | 'magnitude'>('signed_long');
  const [selectedCell, setSelectedCell] = useState<InteractionCellResult | null>(null);
  const [promoting, setPromoting] = useState(false);

  const needsOrderflow = featureA === 'takerImbalance' || featureB === 'takerImbalance';
  const orderflowBlocked = needsOrderflow && provenance && !provenance.r1Eligible;

  const handlePromote = async (cell: InteractionCellResult) => {
    if (!latestInteraction) return;
    setPromoting(true);
    try {
      const mappedFamily: ResearchEventFamilyId =
        latestInteraction.featureA === 'takerImbalance' || latestInteraction.featureB === 'takerImbalance'
          ? 'R1_taker_flow'
          : latestInteraction.featureA === 'volTermRatio' || latestInteraction.featureB === 'volTermRatio'
          ? 'R2_compression'
          : latestInteraction.featureA === 'pathEfficiency' || latestInteraction.featureB === 'pathEfficiency'
          ? 'R3_path_efficiency'
          : 'R4_post_shock';

      await onPromoteCandidate({
        familyId: mappedFamily,
        title: `کاندید تعامل: ${latestInteraction.featureALabel} [${cell.rowLabel}] × ${latestInteraction.featureBLabel} [${cell.colLabel}]`,
        directionExpectation:
          latestInteraction.directionMode === 'magnitude'
            ? 'volatility_expansion'
            : cell.diffVsControlPct >= 0
            ? 'continuation'
            : 'mean_reversion',
        invalidationRule: `بازگشت علامت در Validation یا نماد دوم (q-FDR > 0.15) در افق ${latestInteraction.horizonBars} کندل`,
        notes: `استخراج‌شده از کاوش دو‌به‌دو (${datasetId} / ${timeframe}) — Disc Δ=${fmtPct(
          cell.diffVsControlPct
        )}, Val Δ=${fmtPct(cell.valDiffVsControlPct)}, N_eff=${cell.nEff}, BH-FDR q=${
          cell.bhFdrQValue ?? '—'
        }. صرفاً فرضیه کاندید برای بررسی مستقل است.`,
      });
    } finally {
      setPromoting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-200 flex items-start gap-2.5">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
        <div>
          <strong>کشف اکتشافی روابط دو‌به‌دو — هر یافته صرفاً فرضیه کاندید برای بررسی است و نه استراتژی اثبات‌شده.</strong>{' '}
          مرز سه‌ک‌ها (Tertiles) فقط روی <strong>Discovery</strong> ساخته و روی <strong>Validation</strong> به‌صورت
          خارج از نمونه (بدون دسترسی به Holdout) آزمایش می‌شوند. همه سلول‌ها با کنترل آزمون چندگانه{' '}
          <span dir="ltr" className="inline-block font-mono">
            BH-FDR (q ≤ 0.15)
          </span>{' '}
          غربال می‌گردند.
        </div>
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-1.5">
              <Compass className="w-4 h-4 text-sky-400" />
              ماتریس کاوش تعامل دو ویژگی (Feature Interaction Explorer)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              تمام ویژگی‌ها به‌صورت علّی (بدون Lookahead) محاسبه می‌شوند و هیچ مدلی با پیچیدگی ML یا Overfitting
              سیاه‌جعبه به‌کار نمی‌رود.
            </p>
          </div>
          <button
            type="button"
            disabled={running || !datasetId || featureA === featureB}
            onClick={() => {
              setSelectedCell(null);
              void onRunInteraction({ featureA, featureB, horizonBars, directionMode });
            }}
            className="h-9 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" />
            {running ? (
              'در حال کاوش...'
            ) : (
              <span>
                اجرای کاوش <span dir="ltr" className="inline-block">Discovery → Validation</span>
              </span>
            )}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="block text-slate-400 mb-1">ویژگی ردیف (A)</label>
            <select
              value={featureA}
              onChange={(e) => setFeatureA(e.target.value as InteractionFeatureId)}
              className="w-full h-9 rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 text-slate-100"
            >
              {FEATURE_OPTIONS.map((id) => (
                <option key={id} value={id}>
                  {INTERACTION_FEATURE_META[id].labelFa}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">ویژگی ستون (B)</label>
            <select
              value={featureB}
              onChange={(e) => setFeatureB(e.target.value as InteractionFeatureId)}
              className="w-full h-9 rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 text-slate-100"
            >
              {FEATURE_OPTIONS.map((id) => (
                <option key={id} value={id}>
                  {INTERACTION_FEATURE_META[id].labelFa}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">افق آینده (کندل)</label>
            <input
              type="number"
              min={1}
              max={96}
              value={horizonBars}
              onChange={(e) => setHorizonBars(Number(e.target.value))}
              className="w-full h-9 rounded-lg border border-slate-700 bg-[#0b0f17] px-3 text-slate-100 tabular-nums"
            />
          </div>

          <div>
            <label className="block text-slate-400 mb-1">معیار بررسی</label>
            <select
              value={directionMode}
              onChange={(e) => setDirectionMode(e.target.value as 'signed_long' | 'magnitude')}
              className="w-full h-9 rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 text-slate-100"
            >
              <option value="signed_long">بازده جهت‌دار (Signed Return)</option>
              <option value="magnitude">اندازه حرکت / انبساط نوسان (|Ret|)</option>
            </select>
          </div>
        </div>

        {featureA === featureB && (
          <div className="text-xs text-rose-300">لطفاً دو ویژگی متفاوت انتخاب کنید.</div>
        )}
        {orderflowBlocked && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            هشدار: مجموعه داده انتخابی فاقد فیلدهای بومی سفارش است و اجرای{' '}
            <span className="font-mono">takerImbalance</span> مسدود خواهد شد (جایگزینی با CLV انجام نمی‌شود).
          </div>
        )}
      </div>

      {latestInteraction && (
        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-slate-100">
                {latestInteraction.featureALabel} × {latestInteraction.featureBLabel}
              </h4>
              <p className="text-xs text-slate-400 mt-0.5 tabular-nums">
                افق: {latestInteraction.horizonLabel} · تعداد آزمون در ماتریس:{' '}
                <span className="text-slate-200">{latestInteraction.totalTrialsCount}</span> · کاندیدهای عبورکرده:{' '}
                <span className="text-amber-300 font-semibold">{latestInteraction.candidatesCount}</span>
              </p>
            </div>
            <span className={`px-2.5 py-1 rounded-md text-xs font-semibold ${getDecisionStyle(latestInteraction.decision).className}`}>
              {latestInteraction.decision}
            </span>
          </div>

          <NarrativeCard narrative={latestInteraction.narrative} />

          {latestInteraction.warnings.length > 0 && (
            <div className="space-y-1.5">
              {latestInteraction.warnings.map((w, idx) => (
                <div
                  key={idx}
                  className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
                >
                  {w}
                </div>
              ))}
            </div>
          )}

          {latestInteraction.cells.length > 0 && (
            <>
              <div className="text-[11px] text-slate-400">
                روی هر سلول کلیک کنید تا جزئیات کامل آن را ببینید. سلول‌های دارای ستاره{' '}
                <span className="text-amber-300 font-bold">★</span> از فیلتر{' '}
                <span dir="ltr" className="inline-block font-mono">
                  N≥25, N_eff≥12, q≤0.15
                </span>{' '}
                و هم‌جهتی Discovery و Validation عبور کرده‌اند (همچنان نیازمند تأیید روی نماد دوم).
              </div>

              <InteractionHeatmap
                result={latestInteraction}
                selectedCellKey={selectedCell ? `${selectedCell.rowBin}:${selectedCell.colBin}` : null}
                onSelectCell={setSelectedCell}
              />

              {selectedCell && (
                <div className="rounded-lg border border-sky-500/40 bg-[#0b0f17] p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="space-y-1">
                    <div className="font-semibold text-slate-100">
                      {selectedCell.isCandidate && <span className="text-amber-300 ml-1">★ کاندید</span>}
                      {selectedCell.rowLabel} × {selectedCell.colLabel}
                    </div>
                    <div className="text-slate-300 tabular-nums flex flex-wrap gap-x-4 gap-y-1">
                      <span dir="ltr">
                        Disc Δ: <strong>{fmtPct(selectedCell.diffVsControlPct)}</strong>
                      </span>
                      <span dir="ltr">
                        Val Δ: <strong>{fmtPct(selectedCell.valDiffVsControlPct)}</strong>
                      </span>
                      <span dir="ltr">
                        N={selectedCell.nEvents} / N_eff={selectedCell.nEff}
                      </span>
                      <span dir="ltr">
                        BH-FDR q={selectedCell.bhFdrQValue ?? '—'}
                      </span>
                      <span>
                        هم‌جهتی خارج از نمونه:{' '}
                        <strong
                          className={
                            selectedCell.signConsistentOos === true
                              ? 'text-emerald-300'
                              : selectedCell.signConsistentOos === false
                              ? 'text-rose-300'
                              : 'text-slate-400'
                          }
                        >
                          {selectedCell.signConsistentOos === true
                            ? 'بله (هم‌جهت)'
                            : selectedCell.signConsistentOos === false
                            ? 'خیر (معکوس)'
                            : 'نمونه کم'}
                        </strong>
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={promoting}
                    onClick={() => void handlePromote(selectedCell)}
                    className="h-8 px-3 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    ثبت به‌عنوان فرضیه کاندید
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
