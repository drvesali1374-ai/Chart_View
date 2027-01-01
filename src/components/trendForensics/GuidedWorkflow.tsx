import { useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  HelpCircle,
  Lock,
  ShieldAlert,
} from 'lucide-react';
import type {
  ResearchJourneyState,
  ResearchJourneyStep,
  TrendForensicsTabId,
} from '../../types/trendForensics';

export const FORENSICS_GLOSSARY: Record<string, string> = {
  'BH-FDR': 'اصلاح نرخ کشف کاذب Benjamini-Hochberg برای جلوگیری از معنادار شدن تصادفی در اثر آزمون ده‌ها ویژگی هم‌زمان.',
  'N_eff': 'حجم نمونه مؤثر پس از کسر همبستگی پیاپی (Autocorrelation) و هم‌پوشانی پنجره‌های زمانی.',
  "Cohen's d": 'اندازه اثر استانداردشده بین گروه روند و کنترل هم‌تراز؛ مقادیر نزدیک به ۰ یعنی تفاوت ناچیز.',
  "Cliff's Δ": 'اندازه اثر ناپارامتری مقاوم در برابر داده‌های پرت (بین ۱- تا ۱+).',
  'Purge Gap': 'شکاف پاک‌سازی بین Discovery و Validation به اندازه افق برچسب‌گذاری تا نشت اطلاعات رخ ندهد.',
  'Embargo': 'بازه قرنطینه بلافاصله پس از مرز تقسیم داده برای حذف اثر ویژگی‌های پنجره غلتان.',
  'Frozen Holdout': 'بخش قفل‌شده تاریخچه که تنها یک‌بار با مدل منجمد و تأیید صریح ارزیابی می‌شود.',
  'Label-Only': 'روشی که برای برچسب‌گذاری تاریخچه از کندل‌های آینده استفاده می‌کند و هرگز در زمان واقعی علّی نیست.',
  'Raw Score': 'امتیاز شباهت خام مدل؛ هرگز نباید با احتمال کالیبره‌شده اشتباه گرفته یا جایگزین شود.',
  'OOF Calibration': 'کالیبراسیون احتمال (Platt / Isotonic PAV) روی بخش جداگانه برون‌نمونه داخل Validation.',
  'Zero-Shot': 'اجرای مستقیم مدل منجمد روی نماد مقصد بدون هیچ تغییر در وزن‌ها یا آستانه.',
  'Target Threshold Adaptation': 'تنظیم فقط آستانه تصمیم‌گیری روی Discovery نماد مقصد (بدون آموزش مجدد وزن‌ها).',
  'Null-Market': 'مقایسه تعداد یافته‌های واقعی با بازارهای کاملاً تصادفی چندبذر؛ اگر هر دو ۰ باشند نتیجه INCONCLUSIVE است.',
};

const STEP_STATUS_META: Record<
  ResearchJourneyStep['status'],
  { label: string; cls: string }
> = {
  ready: { label: 'آماده', cls: 'border-sky-500/40 bg-sky-500/10 text-sky-300' },
  running: { label: 'در حال اجرا', cls: 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200' },
  completed: { label: 'تکمیل‌شده', cls: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' },
  paused: { label: 'متوقف‌شده', cls: 'border-amber-500/40 bg-amber-500/10 text-amber-300' },
  failed: { label: 'ناموفق', cls: 'border-rose-500/40 bg-rose-500/10 text-rose-300' },
  cancelled: { label: 'لغوشده', cls: 'border-slate-600/50 bg-slate-800/70 text-slate-300' },
  inconclusive: { label: 'نامشخص', cls: 'border-amber-500/40 bg-amber-500/10 text-amber-200' },
  insufficient_data: { label: 'داده ناکافی', cls: 'border-rose-500/35 bg-rose-500/10 text-rose-200' },
  blocked_holdout: { label: 'Holdout قفل', cls: 'border-violet-500/40 bg-violet-500/10 text-violet-300' },
  pending_eval: { label: 'در انتظار ارزیابی', cls: 'border-amber-500/40 bg-amber-500/10 text-amber-300' },
  validated: { label: 'تاییدشده', cls: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200' },
  not_tested: { label: 'آزمون‌نشده', cls: 'border-slate-700 bg-slate-900 text-slate-400' },
};

export function TruthfulStatusBadge({
  status,
  customLabel,
}: {
  status: ResearchJourneyStep['status'];
  customLabel?: string;
}) {
  const meta = STEP_STATUS_META[status] ?? STEP_STATUS_META.not_tested;
  return (
    <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-medium whitespace-nowrap ${meta.cls}`}>
      {customLabel ?? meta.label}
    </span>
  );
}

export function GlossaryTerm({ term }: { term: keyof typeof FORENSICS_GLOSSARY | string }) {
  const [open, setOpen] = useState(false);
  const text = FORENSICS_GLOSSARY[term] ?? '';
  if (!text) return <span>{term}</span>;
  return (
    <span className="relative inline-flex items-center gap-0.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        className="inline-flex items-center gap-0.5 border-b border-dotted border-slate-500 hover:border-sky-400 hover:text-sky-300 cursor-pointer"
      >
        <span>{term}</span>
        <HelpCircle className="w-3 h-3 opacity-70" />
      </button>
      {open && (
        <span className="absolute z-50 bottom-full mb-1.5 right-0 w-60 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-[11px] leading-5 text-slate-200 shadow-2xl pointer-events-none text-right">
          {text}
        </span>
      )}
    </span>
  );
}

const CONTEXTUAL_GUIDES: Record<
  TrendForensicsTabId,
  {
    titleFa: string;
    doesFa: string;
    prereqFa: string;
    checkFa: string;
    nextFa: string;
  }
> = {
  overview: {
    titleFa: 'راهنمای نمای کلی و Discovery',
    doesFa: 'داده بسته‌شده را از دروازه Holdout عبور می‌دهد، SplitTimeline بدون الحاق می‌سازد و ۹ مرحله کشف روند را با چک‌پوینت اجرا می‌کند.',
    prereqFa: 'حداقل ۴۰ کندل بسته‌شده واقعی (برای آمار معتبر ۲۰۰+ کندل توصیه می‌شود).',
    checkFa: 'تعداد کندل واقعی، Purge/Embargo، وضعیت سه‌حالته Null-Market (PASS/FAIL/INCONCLUSIVE) و هشدارهای داده.',
    nextFa: 'پس از اتمام اجرا به «آناتومی ۶ مرحله» یا «روندهای واقعی» بروید.',
  },
  events: {
    titleFa: 'راهنمای روندهای واقعی',
    doesFa: 'رویدادهای اجماعی را نمایش می‌دهد و زمان کشف علّی (DC) را از برچسب‌های تاریخی Label-Only جدا می‌کند.',
    prereqFa: 'یک اجرای Discovery تکمیل‌شده.',
    checkFa: 'ستون «زمان کشف علّی»؛ وقتی برچسب Label-Only نمایش داده می‌شود یعنی آن رویداد در لحظه قابل‌تشخیص علّی نبوده است.',
    nextFa: 'روی «مشاهده» کلیک کنید تا رویداد روی نمودار بررسی شود.',
  },
  anatomy: {
    titleFa: 'راهنمای آناتومی ۶ مرحله و آمار',
    doesFa: 'ویژگی‌های پیش و حین روند را با کنترل‌های هم‌تراز غیرهم‌پوشان از طریق Welch-t، N_eff و BH-FDR مقایسه می‌کند.',
    prereqFa: 'اجرای Discovery با تعداد کافی رویداد و کنترل هم‌تراز.',
    checkFa: 'مقادیر q-value پس از FDR، حجم نمونه مؤثر N_eff، و پایداری بلوکی. همبستگی مساوی با علیّت نیست.',
    nextFa: 'یافته‌های پایدار را در «ژنوم و الگوها» یا «پژوهشگر و AI» دنبال کنید.',
  },
  genomes: {
    titleFa: 'راهنمای ژنوم، موتیف و شپلت',
    doesFa: 'روندهای مشابه را خوشه‌بندی می‌کند و پوشش واقعی Matrix Profile روی کل تاریخچه را گزارش می‌دهد.',
    prereqFa: 'حداقل ۴ رویداد در هر جهت و تکمیل Discovery.',
    checkFa: 'تفاوت «سازگار ساختاری» با «اعتبارسنجی‌شده»، توزیع واقعی مراحل، و پوشش % اسکن Matrix Profile.',
    nextFa: 'ژنوم مناسب را با کلیک روی نمودار ببینید یا به عنوان Model ذخیره کنید.',
  },
  library: {
    titleFa: 'راهنمای کتابخانه مدل‌های منجمد',
    doesFa: 'نسخه‌های تغییرناپذیر مدل‌های ساخته‌شده از اعضای واقعی ژنوم و کنترل‌های هم‌تراز را نگهداری می‌کند.',
    prereqFa: 'ذخیره حداقل یک مدل از تب «ژنوم و الگوها».',
    checkFa: 'اثرانگشت مدل (FP)، وضعیت کالیبراسیون OOF و معیارهای Validation.',
    nextFa: 'مدل را به تب «پیش‌بینی و دفتر کل» بفرستید.',
  },
  forecast: {
    titleFa: 'راهنمای سازگاری، پیش‌بینی و Holdout نهایی',
    doesFa: 'سازگاری مدل با نماد مقصد را می‌سنجد، پیش‌بینی‌های جدید را در Prediction Ledger صفحه‌بندی‌شده ثبت می‌کند و درگاه تغییرناپذیر Final Holdout را مدیریت می‌کند.',
    prereqFa: 'وجود مدل ذخیره‌شده. برای ارزیابی انتقال واقعی به نماد واقعی دوم نیاز است.',
    checkFa: 'گزارش سازگاری، تفکیک Raw Score از احتمال کالیبره، حالت AMBIGUOUS، و عدم اختلاط بازتولید همان نماد با Cross-Symbol.',
    nextFa: 'پس از حل‌وفصل Outcomes، در صورت تایید صریح می‌توانید یک‌بار Final Holdout Evaluation را اجرا کنید.',
  },
  researcher: {
    titleFa: 'راهنمای پژوهشگر و آزمون قطعی فرضیه',
    doesFa: 'فرضیه‌های ساختاریافته آفلاین یا Gemini تولید می‌کند (همیشه با وضعیت اولیه «آزمون‌نشده» برای AI) و امکان آزمون قطعی آن‌ها را می‌دهد.',
    prereqFa: 'وجود یک اجرای Discovery برای تولید و آزمون فرضیه‌ها.',
    checkFa: 'دفتر کل آزمون‌ها (Trial Ledger) برای کنترل Multiple Testing و وضعیت دقیق هر فرضیه.',
    nextFa: 'روی «اجرای آزمون قطعی» کنار هر فرضیه کلیک کنید.',
  },
  optimizer: {
    titleFa: 'راهنمای بهینه‌ساز چندهدفه (Pareto)',
    doesFa: 'پیکربندی‌های تشخیص روند را تنها روی Discovery و Validation (بدون لمس Holdout) ارزیابی می‌کند.',
    prereqFa: 'دیتاست انتخاب‌شده با کندل‌های بسته‌شده کافی.',
    checkFa: 'فاصله Overfit Gap و پایداری بلوکی کاندیداها روی جبهه پارتو.',
    nextFa: 'پیکربندی متوازن را اعمال و دوباره Discovery اجرا کنید.',
  },
};

export function ContextualStageGuide({ tab }: { tab: TrendForensicsTabId }) {
  const [expanded, setExpanded] = useState(false);
  const g = CONTEXTUAL_GUIDES[tab];
  return (
    <div className="mb-3 rounded-xl border border-slate-800/90 bg-[#0e1524] overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-3.5 py-2 flex items-center justify-between gap-2 text-xs text-slate-200 hover:bg-slate-800/40 cursor-pointer"
      >
        <span className="inline-flex items-center gap-2 font-medium">
          <BookOpen className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
          <span>راهنمای این مرحله: {g.titleFa}</span>
        </span>
        {expanded ? <ChevronUp className="w-3.5 h-3.5 text-slate-400" /> : <ChevronDown className="w-3.5 h-3.5 text-slate-400" />}
      </button>
      {expanded && (
        <div className="px-3.5 pb-3 pt-1 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2.5 text-[11px] leading-5 border-t border-slate-800/80">
          <div className="rounded-lg bg-slate-900/70 p-2">
            <div className="text-cyan-300 font-medium mb-0.5">چکار می‌کند؟</div>
            <div className="text-slate-300">{g.doesFa}</div>
          </div>
          <div className="rounded-lg bg-slate-900/70 p-2">
            <div className="text-amber-300 font-medium mb-0.5">پیش‌نیازها</div>
            <div className="text-slate-300">{g.prereqFa}</div>
          </div>
          <div className="rounded-lg bg-slate-900/70 p-2">
            <div className="text-emerald-300 font-medium mb-0.5">چه نتایجی را بررسی کنید؟</div>
            <div className="text-slate-300">{g.checkFa}</div>
          </div>
          <div className="rounded-lg bg-slate-900/70 p-2">
            <div className="text-violet-300 font-medium mb-0.5">قدم بعدی</div>
            <div className="text-slate-300">{g.nextFa}</div>
          </div>
        </div>
      )}
    </div>
  );
}

export function ResearchJourneyBar({
  journey,
  activeTab,
  onNavigateTab,
}: {
  journey: ResearchJourneyState | null;
  activeTab: TrendForensicsTabId;
  onNavigateTab: (tab: TrendForensicsTabId) => void;
}) {
  const [showPrereqs, setShowPrereqs] = useState(false);
  if (!journey) return null;

  return (
    <div className="border-b border-slate-800/90 bg-[#0b101b] px-4 sm:px-6 py-2 space-y-2">
      {/* Compact Primary Next Action + Prerequisites Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs min-w-0">
          <span className="text-slate-400 font-medium shrink-0">مسیر پژوهش (۱۱ مرحله):</span>
          {!journey.hasSecondRealSymbol && (
            <span className="inline-flex items-center gap-1 rounded border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-200">
              <ShieldAlert className="w-3 h-3" />
              تست Cross-Symbol واقعی محدود (نماد واقعی دوم موجود نیست)
            </span>
          )}
          {journey.holdoutConsumed && (
            <span className="inline-flex items-center gap-1 rounded border border-violet-500/35 bg-violet-500/10 px-2 py-0.5 text-[10px] text-violet-200">
              <Lock className="w-3 h-3" />
              {journey.finalHoldoutCount} ارزیابی نهایی Holdout ثبت‌شده
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowPrereqs((v) => !v)}
            className="rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-2.5 py-1 text-[11px] text-slate-300 cursor-pointer"
          >
            پیش‌نیازها ({journey.prerequisites.filter((p) => p.status === 'ready').length}/{journey.prerequisites.length})
          </button>
          <button
            type="button"
            onClick={() => onNavigateTab(journey.nextAction.tab)}
            title={journey.nextAction.reasonFa}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500/20 border border-cyan-500/45 hover:bg-cyan-500/30 px-2.5 py-1 text-[11px] font-medium text-cyan-200 cursor-pointer whitespace-nowrap"
          >
            <span>قدم بعدی: {journey.nextAction.labelFa}</span>
            <ArrowLeft className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Non-blocking 11-step wrapped stepper so all steps stay visible without desktop clipping */}
      <div className="flex flex-wrap items-center gap-1.5 pb-0.5">
        {journey.steps.map((st) => {
          const isCurrentTab = st.tab === activeTab && st.status !== 'not_tested';
          const done = st.status === 'completed' || st.status === 'validated';
          return (
            <button
              key={st.id}
              type="button"
              onClick={() => onNavigateTab(st.tab)}
              title={st.disabledReasonFa || st.detailFa}
              className={`shrink-0 inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[10px] transition-colors cursor-pointer ${
                isCurrentTab
                  ? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-200'
                  : done
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                    : st.status === 'failed'
                      ? 'border-rose-500/35 bg-rose-500/10 text-rose-200'
                      : 'border-slate-800 bg-slate-900/70 text-slate-400 hover:text-slate-200'
              }`}
            >
              {done ? (
                <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
              ) : (
                <Circle className="w-2.5 h-2.5 opacity-60 shrink-0" />
              )}
              <span dir="ltr" className="tabular-nums rounded bg-slate-800/80 px-1 text-[9px] text-slate-300">
                {st.order}
              </span>
              <span className="whitespace-nowrap">{st.titleFa}</span>
            </button>
          );
        })}
      </div>

      {showPrereqs && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-1">
          {journey.prerequisites.map((p) => (
            <div key={p.key} className="rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-1.5 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-200">{p.labelFa}</span>
                <TruthfulStatusBadge
                  status={
                    p.status === 'ready'
                      ? 'completed'
                      : p.status === 'invalid'
                        ? 'failed'
                        : p.status === 'insufficient'
                          ? 'insufficient_data'
                          : p.status === 'needs_review'
                            ? 'inconclusive'
                            : 'not_tested'
                  }
                  customLabel={
                    p.status === 'ready'
                      ? 'آماده'
                      : p.status === 'needs_review'
                        ? 'نیازمند بررسی'
                        : p.status === 'invalid'
                          ? 'نامعتبر/هشدار'
                          : p.status === 'insufficient'
                            ? 'ناکافی'
                            : 'انجام‌نشده'
                  }
                />
              </div>
              <div className="text-slate-400 mt-0.5 leading-4">{p.detailFa}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
