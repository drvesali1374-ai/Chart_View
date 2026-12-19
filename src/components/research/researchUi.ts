import type { DatasetDataTier } from '../../types/market';
import type {
  HypothesisStatus,
  ResearchDecisionLabel,
  ResearchEventFamilyId,
  ResearchFailureReason,
  ResearchFamilyId,
} from '../../types/research';

export function formatUtcDateTime(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
    d.getUTCDate()
  ).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(
    d.getUTCMinutes()
  ).padStart(2, '0')} UTC`;
}

export function getDecisionStyle(decision: ResearchDecisionLabel): {
  label: string;
  className: string;
} {
  switch (decision) {
    case 'PASS':
      return {
        label: 'PASS',
        className: 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/40',
      };
    case 'KILL':
      return {
        label: 'KILL',
        className: 'bg-rose-500/15 text-rose-300 border border-rose-500/40',
      };
    case 'BLOCKED':
      return {
        label: 'BLOCKED',
        className: 'bg-amber-500/15 text-amber-300 border border-amber-500/40',
      };
    default:
      return {
        label: 'INCONCLUSIVE',
        className: 'bg-slate-700/60 text-slate-200 border border-slate-600/80',
      };
  }
}

export function getDataTierMeta(tier: DatasetDataTier | undefined): {
  label: string;
  className: string;
} {
  switch (tier) {
    case 'orderflow_native':
      return {
        label: 'orderflow_native (جریان سفارش بومی)',
        className: 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/35',
      };
    case 'synthetic_test':
      return {
        label: 'synthetic_test (مصنوعی / تست مهندسی)',
        className: 'bg-amber-500/15 text-amber-300 border border-amber-500/35',
      };
    default:
      return {
        label: 'ohlcv_only (فقط OHLCV / بدون Order Flow کامل)',
        className: 'bg-slate-700/70 text-slate-200 border border-slate-600/70',
      };
  }
}

export const HYPOTHESIS_STATUS_META: Record<
  HypothesisStatus,
  { label: string; className: string }
> = {
  draft: { label: 'پیش‌نویس', className: 'bg-slate-700/60 text-slate-300 border border-slate-600' },
  active: { label: 'در حال بررسی', className: 'bg-sky-500/15 text-sky-300 border border-sky-500/40' },
  passed: { label: 'تأیید‌شده', className: 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/40' },
  killed: { label: 'ردشده (KILL)', className: 'bg-rose-500/15 text-rose-300 border border-rose-500/40' },
  inconclusive: { label: 'نامشخص', className: 'bg-amber-500/15 text-amber-300 border border-amber-500/40' },
};

export const FAMILY_LABELS: Record<ResearchFamilyId, string> = {
  R1_taker_flow: 'R1 · شاخص‌های جانشین جریان سفارش (Taker-Flow Proxies)',
  R2_compression: 'R2 · فشردگی نوسان و مدت‌زمان',
  R3_path_efficiency: 'R3 · کارایی مسیر و کاهش شتاب',
  R4_post_shock: 'R4 · رفتار پس از شوک قیمتی',
  R7A_notrade_filter: 'R7-A · فیلتر عدم ورود (No-Trade Filter)',
  R7B_exit_diagnostic: 'R7-B · ارزیابی تشخیصی خروج (Diagnostic)',
  null_market: 'Null-Market · کالیبراسیون بازار پوچ',
  interaction_discovery: 'کشف تعامل دو‌به‌دو (Interaction Discovery)',
  cross_dataset_validation: 'راستی‌آزمایی میان‌نمادی (Cross-Dataset)',
};

export const FAMILY_GUIDE: Record<
  ResearchEventFamilyId,
  {
    dataUsed: string;
    whatItTests: string;
    outputMeaning: string;
    passCriteria: string;
  }
> = {
  R1_taker_flow: {
    dataUsed: 'نیازمند فیلدهای بومی quoteVolume و takerBuyQuoteVolume (جایگزینی با CLV مسدود است).',
    whatItTests: 'بررسی می‌کند آیا فشار خرید یا فروش تهاجمی شدید (در مقایسه با صدک پنجره گذشته) بازده جهت‌دار بعدی را تغییر می‌دهد یا خیر.',
    outputMeaning: 'اختلاف مثبت با گروه کنترل در خرید بالا (Long) یا فروش بالا (Short) نشان‌دهنده احتمال ادامه حرکت است.',
    passCriteria: 'N >= 30، N_eff >= 15، اختلاف >= 2.0× Simple SE، پایداری بلوکی >= 60٪ و سود خالص مثبت پس از هزینه 1×.',
  },
  R2_compression: {
    dataUsed: 'OHLCV + فیلد tradesCount (در صورت نبود tradesCount به‌طور شفاف از volume استفاده می‌شود).',
    whatItTests: 'اندازه‌گیری اینکه فشردگی نوسان ATR(8)/ATR(48) همراه با فعالیت کم/زیاد یا مدت‌زمان کوتاه/طولانی منجر به انبساط بعدی دامنه حرکت می‌شود یا نه.',
    outputMeaning: 'این خانواده «اندازه حرکت» (|Ret|) را نسبت به کنترل هم‌تراز می‌سنجد؛ پس خروجی آن جهت ورود نیست بلکه نشانه رژیم بازار است.',
    passCriteria: 'N >= 30، N_eff >= 15، اختلاف |Ret| > +0.05% نسبت به کنترل و پایداری علامت >= 60٪ در بلوک‌های زمانی.',
  },
  R3_path_efficiency: {
    dataUsed: 'OHLCV خالص (کاملاً علّی با ATR(48)[t-1] و Kaufman Efficiency Ratio).',
    whatItTests: 'بررسی می‌کند پس از یک حرکت قوی (بزرگ‌تر از چند برابر ATR)، مسیرهای «مستقیم و کارآمد» در مقایسه با مسیرهای «پرنوسان» ادامه می‌یابند یا برمی‌گردند.',
    outputMeaning: 'تفاوت گروه ER بالا و ER پایین نشان می‌دهد کیفیت مسیر حرکت قبلی روی احتمال تداوم یا بازگشت قیمت اثر دارد یا خیر.',
    passCriteria: 'N >= 30، N_eff >= 15، اختلاف >= 2.0× Simple SE، پایداری بلوکی >= 60٪ و سود خالص مثبت پس از هزینه 1×.',
  },
  R4_post_shock: {
    dataUsed: 'OHLCV خالص (بدنه کندل نسبت به ATR(48)[t-1] و موقعیت بسته شدن CLV).',
    whatItTests: 'آزمایش رفتار قیمت پس از یک شوک بزرگ: آیا شوک با کلوز قوی ادامه می‌یابد و شوک با رد شدن قیمت (Reject) بازگشت می‌دهد؟',
    outputMeaning: 'اگر گروه Strong پس از کسر هزینه مثبت باشد الگوی تداوم محتمل است؛ اگر گروه Reject مثبت باشد الگوی بازگشت پس از شوک تقویت می‌شود.',
    passCriteria: 'N >= 30، N_eff >= 15، اختلاف >= 2.0× Simple SE، پایداری بلوکی >= 60٪ و سود خالص مثبت پس از هزینه 1×.',
  },
};

export const FAILURE_REASON_LABELS: Record<ResearchFailureReason, string> = {
  insufficient_n: 'تعداد رخداد کم (N < 30)',
  insufficient_neff: 'نمونه مؤثر کم (N_eff < 15)',
  missing_orderflow_fields: 'فقدان takerBuyQuoteVolume',
  partial_orderflow_fields: 'پوشش ناقص فیلدهای Order Flow',
  weak_edge_vs_control: 'اختلاف ضعیف با گروه کنترل',
  unstable_across_blocks: 'ناپایداری علامت در بلوک‌های زمانی',
  failed_cost_stress: 'شکست پس از هزینه معامله (1×)',
  synthetic_data_only: 'داده مصنوعی (غیرمعتبر برای Alpha)',
  lookahead_guard_blocked: 'مسدودشده توسط محافظ Lookahead',
  holdout_already_consumed: 'Holdout قبلاً مصرف شده',
  small_validation_effect: 'اثر کوچک در Validation',
  high_fdr_multiple_testing: 'ردشده توسط کنترل آزمون چندگانه (BH-FDR)',
  mixed_cross_dataset_sign: 'علامت متناقض بین نمادها',
};

export function fmtPct(val: number | null | undefined, digits = 3): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val > 0 ? '+' : ''}${val.toFixed(digits)}%`;
}
