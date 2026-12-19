import { useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  FlaskConical,
  Layers,
  Play,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { TimeframeId } from '../../types/market';
import type {
  CrossDatasetResult,
  DirectionExpectation,
  EventStudyResult,
  ExecuteResearchRunRequest,
  NullMarketReport,
  ResearchDatasetProvenance,
  ResearchEventFamilyId,
  ResearchHypothesis,
} from '../../types/research';
import type { DatasetWithCompat } from '../../services/api';
import {
  BlockStabilityChart,
  HorizonComparisonChart,
  MfeMaeRangeChart,
  NarrativeCard,
  SlippageStressChart,
} from './ResearchCharts';
import {
  FAILURE_REASON_LABELS,
  FAMILY_GUIDE,
  FAMILY_LABELS,
  fmtPct,
  getDecisionStyle,
} from './researchUi';

interface ExperimentsTabProps {
  datasets?: DatasetWithCompat[];
  datasetId: string;
  timeframe: TimeframeId;
  provenance: ResearchDatasetProvenance | null;
  hypotheses: ResearchHypothesis[];
  latestEventStudy: EventStudyResult | null;
  latestCrossDataset?: CrossDatasetResult | null;
  latestNullMarket: NullMarketReport | null;
  exploratoryTrialsCount?: number;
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
    options?: ExecuteResearchRunRequest['options'];
  }) => Promise<void>;
  onRunCrossDataset?: (payload: {
    familyId: ResearchEventFamilyId;
    datasetIds: string[];
    splitSegment: 'discovery' | 'validation';
    feeBpsPerSide: number;
    slippageBpsPerSide: number;
    options?: ExecuteResearchRunRequest['options'];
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
  datasets = [],
  datasetId,
  timeframe,
  provenance,
  hypotheses,
  latestEventStudy,
  latestCrossDataset,
  latestNullMarket,
  exploratoryTrialsCount = 0,
  running,
  onCreateHypothesis,
  onRunEventStudy,
  onRunCrossDataset,
  onRunNullMarket,
}: ExperimentsTabProps) {
  const [familyId, setFamilyId] = useState<ResearchEventFamilyId>('R2_compression');
  const [splitSegment, setSplitSegment] = useState<'discovery' | 'validation'>('discovery');
  const [selectedHypothesisId, setSelectedHypothesisId] = useState<string>('');
  const [includeSensitivity, setIncludeSensitivity] = useState(true);
  const [feeBps, setFeeBps] = useState(4);
  const [slippageBps, setSlippageBps] = useState(2);

  // Advanced parameter tuning (kept collapsible with overfitting warning)
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [r1QuantileWindow, setR1QuantileWindow] = useState(96);
  const [r1HighQuantile, setR1HighQuantile] = useState(0.8);
  const [r2RatioThreshold, setR2RatioThreshold] = useState(0.75);
  const [r2DurationSplitBars, setR2DurationSplitBars] = useState(6);
  const [r3Window, setR3Window] = useState(12);
  const [r3ImpulseAtrMult, setR3ImpulseAtrMult] = useState(2.0);
  const [r3ErThreshold, setR3ErThreshold] = useState(0.5);
  const [r4ShockAtrMult, setR4ShockAtrMult] = useState(2.5);
  const [r4StrongClvThreshold, setR4StrongClvThreshold] = useState(0.4);

  // Cross-dataset selector
  const [crossIds, setCrossIds] = useState<string[]>([]);

  // Active group selector for visual charts
  const [chartGroupIdx, setChartGroupIdx] = useState(0);

  // Pre-registration hypothesis card form
  const [showHypForm, setShowHypForm] = useState(false);
  const [hTitle, setHTitle] = useState('');
  const [hDir, setHDir] = useState<DirectionExpectation>('volatility_expansion');
  const [hParent, setHParent] = useState('');
  const [hInvalid, setHInvalid] = useState('عدم اختلاف معنادار با کنترل یا شکست پس از هزینه 1x');
  const [hNotes, setHNotes] = useState('');

  const buildCurrentOptions = (): ExecuteResearchRunRequest['options'] => {
    if (familyId === 'R1_taker_flow') return { r1QuantileWindow, r1HighQuantile };
    if (familyId === 'R2_compression') return { r2RatioThreshold, r2DurationSplitBars };
    if (familyId === 'R3_path_efficiency') return { r3Window, r3ImpulseAtrMult, r3ErThreshold };
    return { r4ShockAtrMult, r4StrongClvThreshold };
  };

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

  const toggleCrossId = (id: string) => {
    setCrossIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const r1Blocked = familyId === 'R1_taker_flow' && provenance && !provenance.r1Eligible;
  const guide = FAMILY_GUIDE[familyId];

  const activeGroup =
    latestEventStudy && latestEventStudy.groups.length > 0
      ? latestEventStudy.groups[Math.min(chartGroupIdx, latestEventStudy.groups.length - 1)]
      : null;
  const primaryHorizon = activeGroup?.horizons[Math.min(1, (activeGroup?.horizons.length ?? 1) - 1)] ?? null;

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
              اجرا صرفاً روی بازه Discovery یا Validation مجاز است؛ ویژگی‌ها تماماً علّی و گروه‌های کنترل هم‌تراز با{' '}
              <span dir="ltr" className="inline-block font-mono">
                ATR(48)[t-1]
              </span>{' '}
              و بازه UTC هستند.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {exploratoryTrialsCount >= 12 && (
              <span className="px-2 py-1 rounded border border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-200 tabular-nums">
                تعداد اجرای اکتشافی: {exploratoryTrialsCount}
              </span>
            )}
            <button
              type="button"
              onClick={() => setShowHypForm((v) => !v)}
              className="h-8 px-3 rounded-lg border border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 text-xs text-sky-300 flex items-center gap-1.5 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {showHypForm ? 'بستن فرم فرضیه' : 'ثبت فرضیه پیش‌ثبت‌شده'}
            </button>
          </div>
        </div>

        {/* Plain-language family guide card */}
        <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-[11px]">
          <div>
            <div className="text-sky-300 font-semibold mb-0.5">داده مصرفی</div>
            <div className="text-slate-300 leading-relaxed">{guide.dataUsed}</div>
          </div>
          <div>
            <div className="text-emerald-300 font-semibold mb-0.5">چه چیزی را می‌سنجد؟</div>
            <div className="text-slate-300 leading-relaxed">{guide.whatItTests}</div>
          </div>
          <div>
            <div className="text-indigo-300 font-semibold mb-0.5">معنای خروجی</div>
            <div className="text-slate-300 leading-relaxed">{guide.outputMeaning}</div>
          </div>
          <div>
            <div className="text-amber-300 font-semibold mb-0.5">معیار عبور (PASS)</div>
            <div className="text-slate-300 leading-relaxed">{guide.passCriteria}</div>
          </div>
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

        {/* Collapsible Family Parameters */}
        <div className="rounded-lg border border-slate-800/90 bg-[#0b0f17] px-3 py-2">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="w-full flex items-center justify-between text-xs text-slate-300 cursor-pointer"
          >
            <span>تنظیم پارامترهای {familyId.split('_')[0]} (با احتیاط برای جلوگیری از Overfitting)</span>
            {showAdvanced ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>

          {showAdvanced && (
            <div className="pt-3 mt-2 border-t border-slate-800 space-y-2 text-xs">
              <div className="text-[11px] text-amber-300/90">
                هر تغییر پارامتر یک آزمایش جدید در دفتر ثبت محسوب می‌شود. پارامتر انتخاب‌شده در Discovery باید بدون
                دستکاری روی Validation و نماد دوم ثابت بماند.
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {familyId === 'R1_taker_flow' && (
                  <>
                    <label className="space-y-1">
                      <span className="text-slate-400 block">پنجره صدک (کندل)</span>
                      <input
                        type="number"
                        min={24}
                        max={300}
                        value={r1QuantileWindow}
                        onChange={(e) => setR1QuantileWindow(Number(e.target.value))}
                        className="w-full h-8 rounded border border-slate-700 bg-[#0e1420] px-2 text-slate-100 tabular-nums"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-slate-400 block">صدک بالا (0.60 تا 0.95)</span>
                      <input
                        type="number"
                        min={0.6}
                        max={0.95}
                        step={0.05}
                        value={r1HighQuantile}
                        onChange={(e) => setR1HighQuantile(Number(e.target.value))}
                        className="w-full h-8 rounded border border-slate-700 bg-[#0e1420] px-2 text-slate-100 tabular-nums"
                      />
                    </label>
                  </>
                )}
                {familyId === 'R2_compression' && (
                  <>
                    <label className="space-y-1">
                      <span className="text-slate-400 block">آستانه ATR(8)/ATR(48)</span>
                      <input
                        type="number"
                        min={0.4}
                        max={1.0}
                        step={0.05}
                        value={r2RatioThreshold}
                        onChange={(e) => setR2RatioThreshold(Number(e.target.value))}
                        className="w-full h-8 rounded border border-slate-700 bg-[#0e1420] px-2 text-slate-100 tabular-nums"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-slate-400 block">مرز مدت‌زمان کوتاه/طولانی (کندل)</span>
                      <input
                        type="number"
                        min={2}
                        max={30}
                        value={r2DurationSplitBars}
                        onChange={(e) => setR2DurationSplitBars(Number(e.target.value))}
                        className="w-full h-8 rounded border border-slate-700 bg-[#0e1420] px-2 text-slate-100 tabular-nums"
                      />
                    </label>
                  </>
                )}
                {familyId === 'R3_path_efficiency' && (
                  <>
                    <label className="space-y-1">
                      <span className="text-slate-400 block">طول پنجره W (کندل)</span>
                      <input
                        type="number"
                        min={4}
                        max={32}
                        value={r3Window}
                        onChange={(e) => setR3Window(Number(e.target.value))}
                        className="w-full h-8 rounded border border-slate-700 bg-[#0e1420] px-2 text-slate-100 tabular-nums"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-slate-400 block">ضریب حرکت قوی (×ATR)</span>
                      <input
                        type="number"
                        min={1.0}
                        max={5.0}
                        step={0.25}
                        value={r3ImpulseAtrMult}
                        onChange={(e) => setR3ImpulseAtrMult(Number(e.target.value))}
                        className="w-full h-8 rounded border border-slate-700 bg-[#0e1420] px-2 text-slate-100 tabular-nums"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-slate-400 block">آستانه کارایی ER</span>
                      <input
                        type="number"
                        min={0.2}
                        max={0.9}
                        step={0.05}
                        value={r3ErThreshold}
                        onChange={(e) => setR3ErThreshold(Number(e.target.value))}
                        className="w-full h-8 rounded border border-slate-700 bg-[#0e1420] px-2 text-slate-100 tabular-nums"
                      />
                    </label>
                  </>
                )}
                {familyId === 'R4_post_shock' && (
                  <>
                    <label className="space-y-1">
                      <span className="text-slate-400 block">ضریب بدنه شوک (×ATR)</span>
                      <input
                        type="number"
                        min={1.5}
                        max={6.0}
                        step={0.25}
                        value={r4ShockAtrMult}
                        onChange={(e) => setR4ShockAtrMult(Number(e.target.value))}
                        className="w-full h-8 rounded border border-slate-700 bg-[#0e1420] px-2 text-slate-100 tabular-nums"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-slate-400 block">آستانه کلوز قوی signedCLV</span>
                      <input
                        type="number"
                        min={0.1}
                        max={0.9}
                        step={0.05}
                        value={r4StrongClvThreshold}
                        onChange={(e) => setR4StrongClvThreshold(Number(e.target.value))}
                        className="w-full h-8 rounded border border-slate-700 bg-[#0e1420] px-2 text-slate-100 tabular-nums"
                      />
                    </label>
                  </>
                )}
              </div>
            </div>
          )}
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
            onClick={() => {
              setChartGroupIdx(0);
              void onRunEventStudy({
                hypothesisId: selectedHypothesisId || null,
                familyId,
                splitSegment,
                includeSensitivity,
                feeBpsPerSide: feeBps,
                slippageBpsPerSide: slippageBps,
                options: buildCurrentOptions(),
              });
            }}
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
                {latestEventStudy.bhFdrApplied && (
                  <span className="mr-2 text-sky-300">
                    · BH-FDR روی {latestEventStudy.testsCountInRun ?? 0} آزمون
                  </span>
                )}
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

          {latestEventStudy.narrative && <NarrativeCard narrative={latestEventStudy.narrative} />}

          {/* Strategy Handoff Spec preview when Validation reaches PASS */}
          {latestEventStudy.decision === 'PASS' && latestEventStudy.splitSegment === 'validation' && (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3 text-xs text-emerald-200">
              <strong>پیش‌نویس انتقال یافته به مرحله طراحی استراتژی (جدا از کد استراتژی‌های فعلی):</strong> این یافته
              صرفاً در آزمایشگاه تأیید اولیه شده است. منطق{' '}
              <span className="font-mono">trend_staged_v1</span> و{' '}
              <span className="font-mono">fake_breakout_v1</span> دست‌نخورده باقی مانده است؛ برای گام بعدی ابتدا در
              پنل «راستی‌آزمایی میان‌نمادی» و «تشخیص استراتژی‌ها (R7)» تست کنید.
            </div>
          )}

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

          {/* Visual SVG Charts for Selected Group */}
          {activeGroup && primaryHorizon && (
            <div className="space-y-2">
              {latestEventStudy.groups.length > 1 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="text-slate-400">نمایش نمودار برای گروه:</span>
                  {latestEventStudy.groups.map((g, idx) => (
                    <button
                      key={g.groupId}
                      type="button"
                      onClick={() => setChartGroupIdx(idx)}
                      className={`px-2 py-1 rounded border cursor-pointer ${
                        idx === chartGroupIdx
                          ? 'border-sky-500 bg-sky-500/15 text-sky-200'
                          : 'border-slate-700 bg-[#0b0f17] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {g.groupLabel}
                    </button>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <HorizonComparisonChart
                  horizons={activeGroup.horizons}
                  isMagnitude={activeGroup.directionBias === 'magnitude'}
                />
                <MfeMaeRangeChart horizon={primaryHorizon} />
                <BlockStabilityChart
                  blocks={primaryHorizon.blockSigns}
                  stabilityPct={primaryHorizon.blockStabilityPct}
                />
                <SlippageStressChart stress={primaryHorizon.slippageStress} />
              </div>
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
                        <th className="py-1.5 px-2">کنترل</th>
                        <th className="py-1.5 px-2">اختلاف Δ</th>
                        <th className="py-1.5 px-2">SE / q-FDR</th>
                        <th className="py-1.5 px-2">Rank IC</th>
                        <th className="py-1.5 px-2">MFE [P25..P75]</th>
                        <th className="py-1.5 px-2">MAE [P25..P75]</th>
                        <th className="py-1.5 px-2">پایداری</th>
                        <th className="py-1.5 px-2">خالص 1×/2×/3×</th>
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
                            <td className="py-1.5 px-2 text-slate-400 whitespace-nowrap">
                              <span dir="ltr" className="inline-block">
                                {h.simpleSePct ?? '—'} /{' '}
                                <span
                                  className={
                                    h.bhFdrQValue !== null && h.bhFdrQValue !== undefined && h.bhFdrQValue <= 0.1
                                      ? 'text-emerald-300'
                                      : 'text-slate-400'
                                  }
                                >
                                  {h.bhFdrQValue !== null && h.bhFdrQValue !== undefined
                                    ? h.bhFdrQValue.toFixed(3)
                                    : '—'}
                                </span>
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

      {/* Cross-Dataset / Multi-Symbol Validation */}
      {onRunCrossDataset && datasets.length > 0 && (
        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-indigo-400" />
                راستی‌آزمایی میان‌نمادی (Cross-Dataset Validation)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                خانواده <span className="font-mono text-slate-200">{familyId}</span> را با پارامترهای فعلی روی چند
                نماد/دیتاست (در بازه {splitSegment}، بدون دست زدن به Holdout) مقایسه می‌کند.
              </p>
            </div>
            <button
              type="button"
              disabled={running || crossIds.length === 0}
              onClick={() =>
                void onRunCrossDataset({
                  familyId,
                  datasetIds: crossIds,
                  splitSegment,
                  feeBpsPerSide: feeBps,
                  slippageBpsPerSide: slippageBps,
                  options: buildCurrentOptions(),
                })
              }
              className="h-8 px-3 rounded-lg border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" />
              مقایسه روی {crossIds.length} نماد
            </button>
          </div>

          <div className="flex flex-wrap gap-2 text-xs">
            {datasets.map((ds) => {
              const checked = crossIds.includes(ds.id);
              return (
                <label
                  key={ds.id}
                  className={`px-2.5 py-1.5 rounded-lg border flex items-center gap-1.5 cursor-pointer ${
                    checked
                      ? 'border-indigo-500/60 bg-indigo-500/15 text-indigo-100'
                      : 'border-slate-800 bg-[#0b0f17] text-slate-300'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleCrossId(ds.id)}
                    className="accent-indigo-500"
                  />
                  <span>
                    {ds.symbol} ({ds.exchange} · {ds.baseTimeframe})
                  </span>
                </label>
              );
            })}
          </div>

          {latestCrossDataset && (
            <div className="space-y-3 pt-2 border-t border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-slate-200 font-semibold">
                  {latestCrossDataset.familyLabel} — گروه {latestCrossDataset.targetGroupLabel}
                </span>
                <span className={`px-2.5 py-0.5 rounded font-semibold ${getDecisionStyle(latestCrossDataset.decision).className}`}>
                  {latestCrossDataset.decision}
                </span>
              </div>
              <NarrativeCard narrative={latestCrossDataset.narrative} />
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse tabular-nums">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400 text-right">
                      <th className="py-1.5 px-2">نماد / منبع</th>
                      <th className="py-1.5 px-2">سطح داده</th>
                      <th className="py-1.5 px-2">N / N_eff</th>
                      <th className="py-1.5 px-2">اختلاف Δ</th>
                      <th className="py-1.5 px-2">خالص 1×</th>
                      <th className="py-1.5 px-2">پایداری</th>
                      <th className="py-1.5 px-2">وضعیت</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {latestCrossDataset.entries.map((e) => (
                      <tr key={e.datasetId}>
                        <td className="py-1.5 px-2 text-slate-200">
                          {e.symbol} · {e.exchange} ({e.timeframe})
                          {e.note && <div className="text-[10px] text-amber-300">{e.note}</div>}
                        </td>
                        <td className="py-1.5 px-2 text-slate-400 font-mono text-[11px]">{e.dataTier}</td>
                        <td className="py-1.5 px-2 text-slate-300" dir="ltr">
                          {e.nEvents} / {e.nEff}
                        </td>
                        <td className={`py-1.5 px-2 font-semibold ${e.diffVsControlPct >= 0 ? 'text-emerald-300' : 'text-rose-300'}`} dir="ltr">
                          {fmtPct(e.diffVsControlPct)}
                        </td>
                        <td className="py-1.5 px-2 text-slate-300" dir="ltr">
                          {fmtPct(e.netAfter1xCostPct)}
                        </td>
                        <td className="py-1.5 px-2 text-slate-300" dir="ltr">
                          {e.blockStabilityPct}%
                        </td>
                        <td className="py-1.5 px-2">
                          <span className={`px-2 py-0.5 rounded text-[11px] ${getDecisionStyle(e.decision).className}`}>
                            {e.decision}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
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
