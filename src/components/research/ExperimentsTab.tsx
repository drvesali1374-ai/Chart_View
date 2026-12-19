import { useState } from 'react';
import { AlertTriangle, FlaskConical, Play, ShieldCheck, Sparkles } from 'lucide-react';
import type { TimeframeId } from '../../types/market';
import type {
  DirectionExpectation,
  EventStudyResult,
  NullMarketReport,
  ResearchDatasetProvenance,
  ResearchEventFamilyId,
  ResearchHypothesis,
} from '../../types/research';
import {
  FAILURE_REASON_LABELS,
  FAMILY_LABELS,
  fmtPct,
  getDecisionStyle,
} from './researchUi';

interface ExperimentsTabProps {
  datasetId: string;
  timeframe: TimeframeId;
  provenance: ResearchDatasetProvenance | null;
  hypotheses: ResearchHypothesis[];
  latestEventStudy: EventStudyResult | null;
  latestNullMarket: NullMarketReport | null;
  running: boolean;
  onCreateHypothesis: (payload: {
    familyId: ResearchEventFamilyId;
    parentHypothesisId: string | null;
    title: string;
    directionExpectation: DirectionExpectation;
    invalidationRule: string;
    notes: string;
    feeBpsPerSide: number;
    slippageBpsPerSide: number;
  }) => Promise<void>;
  onRunEventStudy: (payload: {
    hypothesisId: string | null;
    familyId: ResearchEventFamilyId;
    splitSegment: 'discovery' | 'validation';
    includeSensitivity: boolean;
    feeBpsPerSide: number;
    slippageBpsPerSide: number;
  }) => Promise<void>;
  onRunNullMarket: (barsPerSeed: number) => Promise<void>;
}

const EVENT_FAMILIES: ResearchEventFamilyId[] = [
  'R1_taker_flow',
  'R2_compression',
  'R3_path_efficiency',
  'R4_post_shock',
];

export function ExperimentsTab({
  datasetId,
  timeframe,
  provenance,
  hypotheses,
  latestEventStudy,
  latestNullMarket,
  running,
  onCreateHypothesis,
  onRunEventStudy,
  onRunNullMarket,
}: ExperimentsTabProps) {
  const [familyId, setFamilyId] = useState<ResearchEventFamilyId>('R2_compression');
  const [splitSegment, setSplitSegment] = useState<'discovery' | 'validation'>('discovery');
  const [selectedHypothesisId, setSelectedHypothesisId] = useState<string>('');
  const [includeSensitivity, setIncludeSensitivity] = useState(true);
  const [feeBps, setFeeBps] = useState(4);
  const [slippageBps, setSlippageBps] = useState(2);

  // Pre-registration hypothesis card form
  const [showHypForm, setShowHypForm] = useState(false);
  const [hTitle, setHTitle] = useState('');
  const [hDir, setHDir] = useState<DirectionExpectation>('volatility_expansion');
  const [hParent, setHParent] = useState('');
  const [hInvalid, setHInvalid] = useState('عدم اختلاف معنادار با کنترل یا شکست پس از هزینه 1x');
  const [hNotes, setHNotes] = useState('');

  const handleSaveHyp = async () => {
    if (!hTitle.trim()) return;
    await onCreateHypothesis({
      familyId,
      parentHypothesisId: hParent || null,
      title: hTitle.trim(),
      directionExpectation: hDir,
      invalidationRule: hInvalid.trim(),
      notes: hNotes.trim(),
      feeBpsPerSide: feeBps,
      slippageBpsPerSide: slippageBps,
    });
    setHTitle('');
    setHNotes('');
    setShowHypForm(false);
  };

  const r1Blocked = familyId === 'R1_taker_flow' && provenance && !provenance.r1Eligible;

  return (
    <div className="space-y-4">
      {/* Runner & Hypothesis Pre-registration */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              اجرای مطالعه رویداد (Event Study) — خانواده‌های R1 تا R4
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              اجرا صرفاً روی بازه Discovery یا Validation مجاز است؛ ویژگی‌ها تماماً علّی (بدون Lookahead) و گروه‌های
              کنترل هم‌تراز با ATR(48)[t-1] و بازه UTC هستند.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowHypForm((v) => !v)}
            className="h-8 px-3 rounded-lg border border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 text-xs text-sky-300 flex items-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {showHypForm ? 'بستن فرم فرضیه' : 'ثبت فرضیه پیش‌ثبت‌شده'}
          </button>
        </div>

        {showHypForm && (
          <div className="rounded-lg border border-slate-700/80 bg-[#0b0f17] p-3 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="md:col-span-2">
                <label className="block text-xs text-slate-400 mb-1">عنوان فرضیه</label>
                <input
                  value={hTitle}
                  onChange={(e) => setHTitle(e.target.value)}
                  placeholder="مثال: فشردگی کم‌فعالیت پیش از انبساط نوسان BTC 15m"
                  className="w-full h-9 rounded-lg border border-slate-700 bg-[#0e1420] px-3 text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">جهت مورد انتظار</label>
                <select
                  value={hDir}
                  onChange={(e) => setHDir(e.target.value as DirectionExpectation)}
                  className="w-full h-9 rounded-lg border border-slate-700 bg-[#0e1420] px-2 text-xs text-slate-100"
                >
                  <option value="continuation">ادامه‌دهنده (Continuation)</option>
                  <option value="mean_reversion">بازگشت به میانگین</option>
                  <option value="volatility_expansion">انبساط نوسان</option>
                  <option value="diagnostic">تشخیصی</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1">فرضیه والد (اختیاری)</label>
                <select
                  value={hParent}
                  onChange={(e) => setHParent(e.target.value)}
                  className="w-full h-9 rounded-lg border border-slate-700 bg-[#0e1420] px-2 text-xs text-slate-100"
                >
                  <option value="">بدون والد (فرضیه اصلی)</option>
                  {hypotheses.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.title} ({h.id})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">شرط رد فرضیه (Invalidation Rule)</label>
                <input
                  value={hInvalid}
                  onChange={(e) => setHInvalid(e.target.value)}
                  className="w-full h-9 rounded-lg border border-slate-700 bg-[#0e1420] px-3 text-xs text-slate-100"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => void handleSaveHyp()}
                disabled={!hTitle.trim()}
                className="h-8 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                ذخیره کارت فرضیه
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div className="md:col-span-2">
            <label className="block text-xs text-slate-400 mb-1">خانواده پژوهش</label>
            <select
              value={familyId}
              onChange={(e) => setFamilyId(e.target.value as ResearchEventFamilyId)}
              className="w-full h-9 rounded-lg border border-slate-700 bg-[#0b0f17] px-3 text-xs text-slate-100"
            >
              {EVENT_FAMILIES.map((f) => (
                <option key={f} value={f}>
                  {FAMILY_LABELS[f]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1">بازه زمانی (Holdout قفل است)</label>
            <select
              value={splitSegment}
              onChange={(e) => setSplitSegment(e.target.value as 'discovery' | 'validation')}
              className="w-full h-9 rounded-lg border border-slate-700 bg-[#0b0f17] px-3 text-xs text-slate-100"
            >
              <option value="discovery">Discovery (۶۰٪ اول)</option>
              <option value="validation">Validation (۲۰٪ میانی)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1">فرضیه متصل (اختیاری)</label>
            <select
              value={selectedHypothesisId}
              onChange={(e) => setSelectedHypothesisId(e.target.value)}
              className="w-full h-9 rounded-lg border border-slate-700 bg-[#0b0f17] px-3 text-xs text-slate-100"
            >
              <option value="">اجرای آزاد</option>
              {hypotheses.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.title}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
            <label className="flex items-center gap-1.5">
              <span>کارمزد یک‌طرفه (bps):</span>
              <input
                type="number"
                min={0}
                max={50}
                step={0.5}
                value={feeBps}
                onChange={(e) => setFeeBps(Number(e.target.value))}
                className="w-16 h-7 rounded border border-slate-700 bg-[#0b0f17] px-2 text-xs text-slate-100 tabular-nums"
              />
            </label>
            <label className="flex items-center gap-1.5">
              <span>اسلیپیج یک‌طرفه (bps):</span>
              <input
                type="number"
                min={0}
                max={50}
                step={0.5}
                value={slippageBps}
                onChange={(e) => setSlippageBps(Number(e.target.value))}
                className="w-16 h-7 rounded border border-slate-700 bg-[#0b0f17] px-2 text-xs text-slate-100 tabular-nums"
              />
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={includeSensitivity}
                onChange={(e) => setIncludeSensitivity(e.target.checked)}
                className="accent-sky-500"
              />
              <span>بررسی حساسیت محدود از پیش‌تعریف‌شده</span>
            </label>
          </div>

          <button
            type="button"
            disabled={running || !datasetId}
            onClick={() =>
              void onRunEventStudy({
                hypothesisId: selectedHypothesisId || null,
                familyId,
                splitSegment,
                includeSensitivity,
                feeBpsPerSide: feeBps,
                slippageBpsPerSide: slippageBps,
              })
            }
            className="h-9 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" />
            {running ? 'در حال اجرا...' : `اجرای ${familyId.split('_')[0]} روی ${timeframe}`}
          </button>
        </div>

        {r1Blocked && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
            <span>
              <strong>R1 در این دیتاست مسدود خواهد شد:</strong> {provenance?.r1BlockReason} (اجرا همچنان قابل ثبت در
              دفتر آزمایش به‌عنوان <span className="font-mono">BLOCKED</span> است.)
            </span>
          </div>
        )}
      </div>

      {/* Latest Event Study Result */}
      {latestEventStudy && (
        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">{latestEventStudy.familyLabel}</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                بازه: <span className="text-slate-200 font-mono">{latestEventStudy.splitSegment}</span> · تایم‌فریم:{' '}
                <span className="text-slate-200 font-mono">{latestEventStudy.timeframe}</span> · کندل کامل:{' '}
                <span className="tabular-nums">{latestEventStudy.usableCompleteBars.toLocaleString()}</span>
              </p>
            </div>
            <span
              className={`px-3 py-1 rounded-md text-xs font-semibold ${
                getDecisionStyle(latestEventStudy.decision).className
              }`}
            >
              {latestEventStudy.decision}
            </span>
          </div>

          {latestEventStudy.warnings.length > 0 && (
            <div className="space-y-1.5">
              {latestEventStudy.warnings.map((w, idx) => (
                <div
                  key={idx}
                  className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
                >
                  {w}
                </div>
              ))}
            </div>
          )}

          {latestEventStudy.failureReasons.length > 0 && (
            <div className="flex flex-wrap gap-2 text-[11px]">
              {latestEventStudy.failureReasons.map((fr) => (
                <span
                  key={fr}
                  className="px-2 py-0.5 rounded border border-rose-500/30 bg-rose-500/10 text-rose-200"
                >
                  {FAILURE_REASON_LABELS[fr] ?? fr}
                </span>
              ))}
            </div>
          )}

          <div className="space-y-3">
            {latestEventStudy.groups.map((grp) => (
              <div key={grp.groupId} className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-slate-100">{grp.groupLabel}</div>
                  <span className={`px-2 py-0.5 rounded text-[11px] font-medium ${getDecisionStyle(grp.decision).className}`}>
                    {grp.decision}
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-[11px] border-collapse tabular-nums">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400 text-right">
                        <th className="py-1.5 px-2">افق</th>
                        <th className="py-1.5 px-2">N / N_eff</th>
                        <th className="py-1.5 px-2">بازده رخداد</th>
                        <th className="py-1.5 px-2">کنترل هم‌تراز</th>
                        <th className="py-1.5 px-2">اختلاف با کنترل</th>
                        <th className="py-1.5 px-2">Simple SE</th>
                        <th className="py-1.5 px-2">Rank IC</th>
                        <th className="py-1.5 px-2">MFE میانه [P25..P75]</th>
                        <th className="py-1.5 px-2">MAE میانه [P25..P75]</th>
                        <th className="py-1.5 px-2">پایداری بلوک</th>
                        <th className="py-1.5 px-2">خالص 1x/2x/3x</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {grp.horizons.map((h) => {
                        const isMag = grp.directionBias === 'magnitude';
                        const diff = isMag ? h.absDiffVsControlPct : h.diffVsControlPct;
                        return (
                          <tr key={h.horizonBars} className="hover:bg-slate-800/30">
                            <td className="py-1.5 px-2 text-slate-200 whitespace-nowrap">{h.horizonLabel}</td>
                            <td className="py-1.5 px-2 text-slate-300 whitespace-nowrap">
                              <span dir="ltr" className="inline-block">
                                {h.nEvents} / <span className="text-sky-300">{h.nEff}</span>
                              </span>
                            </td>
                            <td className="py-1.5 px-2 text-slate-200">
                              <span dir="ltr" className="inline-block">
                                {isMag ? fmtPct(h.absMeanReturnPct) : fmtPct(h.meanReturnPct)}
                              </span>
                            </td>
                            <td className="py-1.5 px-2 text-slate-400">
                              <span dir="ltr" className="inline-block">
                                {isMag ? fmtPct(h.controlAbsMeanReturnPct) : fmtPct(h.controlMeanReturnPct)}
                              </span>
                            </td>
                            <td
                              className={`py-1.5 px-2 font-semibold ${
                                diff > 0 ? 'text-emerald-300' : diff < 0 ? 'text-rose-300' : 'text-slate-300'
                              }`}
                            >
                              <span dir="ltr" className="inline-block">
                                {fmtPct(diff)}
                              </span>
                            </td>
                            <td className="py-1.5 px-2 text-slate-400">
                              <span dir="ltr" className="inline-block">
                                {h.simpleSePct ?? '—'}
                              </span>
                            </td>
                            <td className="py-1.5 px-2 text-slate-300">
                              <span dir="ltr" className="inline-block">
                                {h.rankIc ?? '—'}
                              </span>
                            </td>
                            <td className="py-1.5 px-2 text-emerald-300/90 whitespace-nowrap">
                              <span dir="ltr" className="inline-block">
                                {fmtPct(h.mfeMedianPct, 2)} [{h.mfeP25Pct.toFixed(2)}..{h.mfeP75Pct.toFixed(2)}]
                              </span>
                            </td>
                            <td className="py-1.5 px-2 text-rose-300/90 whitespace-nowrap">
                              <span dir="ltr" className="inline-block">
                                {fmtPct(h.maeMedianPct, 2)} [{h.maeP25Pct.toFixed(2)}..{h.maeP75Pct.toFixed(2)}]
                              </span>
                            </td>
                            <td className="py-1.5 px-2 text-slate-200">
                              <span dir="ltr" className="inline-block">
                                {h.blockStabilityPct}%
                              </span>
                            </td>
                            <td className="py-1.5 px-2 text-slate-300 whitespace-nowrap">
                              <span dir="ltr" className="inline-block">
                                {h.slippageStress.map((s) => s.netMeanAfterCostPct.toFixed(2)).join(' / ')}%
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>

          {latestEventStudy.sensitivityChecks.length > 0 && (
            <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3">
              <h4 className="text-xs font-semibold text-slate-200 mb-2">نتیجه حساسیت محدود (پیش‌تعریف‌شده)</h4>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                {latestEventStudy.sensitivityChecks.map((sc, i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between gap-2 rounded border border-slate-800 px-2.5 py-1.5"
                  >
                    <div>
                      <div className="text-slate-200">{sc.label}</div>
                      <div className="text-[11px] text-slate-400">
                        <span dir="ltr" className="inline-block">
                          N={sc.nEvents} / N_eff={sc.nEff}
                        </span>{' '}
                        ·{' '}
                        <span dir="ltr" className="inline-block">
                          Δ={fmtPct(sc.diffVsControlPct)}
                        </span>
                      </div>
                    </div>
                    <span className={`px-2 py-0.5 rounded text-[11px] ${getDecisionStyle(sc.decision).className}`}>
                      {sc.decision}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <p className="text-[11px] text-slate-500 border-t border-slate-800/70 pt-2">
            {latestEventStudy.methodologyNote}
          </p>
        </div>
      )}

      {/* Null-Market 2-Mode Calibration */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-1.5">
              <FlaskConical className="w-4 h-4 text-sky-400" />
              کالیبراسیون بازار پوچ (Null-Market Test)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              آزمون کنترل منفی با ۲ مدل (گام تصادفی و خوشه‌بندی نوسان GARCH-like) برای تفکیک خطای جهتی از اثر اندازه نوسان.
            </p>
          </div>
          <button
            type="button"
            disabled={running}
            onClick={() => void onRunNullMarket(1200)}
            className="h-8 px-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-xs text-emerald-300 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            اجرای کالیبراسیون (۵ Seed ثابت)
          </button>
        </div>

        {latestNullMarket && (
          <div className="space-y-3">
            <div
              className={`rounded-lg border px-3 py-2 text-xs ${
                latestNullMarket.overallVerdict === 'clean'
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                  : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
              }`}
            >
              {latestNullMarket.explanation}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              {latestNullMarket.modes.map((m) => (
                <div key={m.mode} className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3 space-y-1.5 tabular-nums">
                  <div className="font-semibold text-slate-100">{m.modeLabel}</div>
                  <div className="text-slate-300">
                    بررسی‌های جهتی: <span className="text-sky-300">{m.directionalFalsePasses}</span> PASS کاذب از{' '}
                    {m.directionalTotalChecks} (
                    <span dir="ltr" className="inline-block">
                      max |Δ| = {m.directionalMaxAbsDiffPct}%
                    </span>
                    )
                  </div>
                  <div className="text-slate-400">
                    بررسی‌های اندازه/نوسان (R2): {m.magnitudePositiveChecks} مثبت از {m.magnitudeTotalChecks} (میانگین{' '}
                    <span dir="ltr" className="inline-block">
                      Δ|Ret| = {fmtPct(m.magnitudeMeanDiffPct)}
                    </span>
                    )
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
