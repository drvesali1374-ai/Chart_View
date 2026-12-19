import type { DatasetDataTier } from '../../types/market';
import type {
  ResearchDecisionLabel,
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

export const FAMILY_LABELS: Record<ResearchFamilyId, string> = {
  R1_taker_flow: 'R1 · شاخص‌های جانشین جریان سفارش (Taker-Flow Proxies)',
  R2_compression: 'R2 · فشردگی نوسان و مدت‌زمان',
  R3_path_efficiency: 'R3 · کارایی مسیر و کاهش شتاب',
  R4_post_shock: 'R4 · رفتار پس از شوک قیمتی',
  R7A_notrade_filter: 'R7-A · فیلتر عدم ورود (No-Trade Filter)',
  R7B_exit_diagnostic: 'R7-B · ارزیابی تشخیصی خروج (Diagnostic)',
  null_market: 'Null-Market · کالیبراسیون بازار پوچ',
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
};

export function fmtPct(val: number | null | undefined, digits = 3): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val > 0 ? '+' : ''}${val.toFixed(digits)}%`;
}
