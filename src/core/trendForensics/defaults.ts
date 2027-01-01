import type {
  NullMarketStatus,
  TrendClusteringMethodId,
  TrendForensicsConfig,
  TrendModelAlgorithmId,
  TrendModelStatus,
  TrendPredictionStatus,
  TrendSegmentationMethodId,
  TrendSegmentationMethodMeta,
  TrendStageId,
  TrendTransferMode,
} from '../../types/trendForensics';

export const TREND_FORENSICS_SCHEMA_VERSION = 2;
export const TREND_SCALER_VERSION = 'robust-iqr-v2';
export const TREND_FORENSICS_ALGORITHM_VERSION = 'trend-forensics-v14.1';

export const SEGMENTATION_METHOD_META: Record<TrendSegmentationMethodId, TrendSegmentationMethodMeta> = {
  directional_change: {
    method: 'directional_change',
    labelFa: 'تغییر جهت (Directional Change)',
    causalDetection: true,
    historicalLabelOnly: false,
    requiresFutureBars: false,
    outcomeResolutionMethod: false,
    algorithmNoteFa: 'تنها روش علّی در تشخیص زنده: لحظه عبور قیمت از آستانه معکوس‌شدن ATR به‌عنوان firstDetectionAt ثبت می‌شود.',
  },
  trend_scanning: {
    method: 'trend_scanning',
    labelFa: 'Trend Scanning (OLS t-stat)',
    causalDetection: false,
    historicalLabelOnly: true,
    requiresFutureBars: true,
    outcomeResolutionMethod: false,
    algorithmNoteFa: 'برچسب‌گذار گذشته‌نگر (Label-Only): از تمام افق‌های آینده برای انتخاب بیشترین |t-stat| استفاده می‌کند و هرگز firstDetectionAt تنظیم نمی‌کند.',
  },
  change_point: {
    method: 'change_point',
    labelFa: 'نقطه تغییر (Binary Segmentation)',
    causalDetection: false,
    historicalLabelOnly: true,
    requiresFutureBars: true,
    outcomeResolutionMethod: false,
    algorithmNoteFa: 'تقسیم‌بندی دودویی گذشته‌نگر (Binary Segmentation) روی بازدهی لگاریتمی؛ PELT کامل نیست و فقط برای برچسب‌گذاری تاریخی به کار می‌رود.',
  },
  triple_barrier: {
    method: 'triple_barrier',
    labelFa: 'سد سه‌گانه (Triple Barrier)',
    causalDetection: false,
    historicalLabelOnly: true,
    requiresFutureBars: true,
    outcomeResolutionMethod: true,
    algorithmNoteFa: 'روش برچسب‌گذاری نتیجه با افق آینده (Label-Only): برای ارزیابی پیامد تاریخی به کار می‌رود و هرگز سیگنال ورود علّی تولید نمی‌کند.',
  },
};

export const DEFAULT_TREND_FORENSICS_CONFIG: TrendForensicsConfig = {
  segmentation: {
    enabledMethods: [
      'trend_scanning',
      'directional_change',
      'change_point',
      'triple_barrier',
    ],
    trendScanningHorizons: [6, 12, 24],
    trendScanningMinTStat: 2.0,
    directionalChangeAtrMult: 2.2,
    directionalChangeMinPct: 0.35,
    changePointPenalty: 3.2,
    minSegmentBars: 5,
    tripleBarrierAtrMult: 2.0,
    tripleBarrierMaxBars: 24,
    consensusMinAgreement: 2,
    consensusToleranceBars: 8,
    minEventMovePct: 0.4,
    minEventMoveAtr: 1.2,
  },
  preTrendOffsets: [-24, -12, -6, -3, -1],
  sequenceWindowBars: 16,
  clusteringMethod: 'kmeans',
  clusterCount: 3,
  motifLengths: [8, 16],
  matchingThreshold: 0.62,
  cooldownBars: 10,
  forecastHorizonBars: 24,
  successAtrTarget: 1.8,
  failureAtrStop: 1.2,
  ambiguousBarPolicy: 'AMBIGUOUS',
  bootstrapResamples: 200,
  fdrAlpha: 0.1,
  seed: 421337,
  auxDatasetIds: [],
  runNullMarketCheck: true,
  strictDataTier: true,
  splitSegment: 'discovery_plus_validation',
};

export const TREND_STAGE_LABELS_FA: Record<TrendStageId, { label: string; desc: string }> = {
  pre_trend: {
    label: 'پیش از روند',
    desc: 'تصویر کاملاً علّی بازار در چند کندل پیش از آغاز روند (مثلاً -24 تا -1)',
  },
  early_trigger: {
    label: 'ماشه اولیه',
    desc: 'نقطه شکست یا تغییر رفتار که اولین نشانه قابل مشاهده آغاز روند را ایجاد می‌کند',
  },
  initial_impulse: {
    label: 'شتاب اولیه',
    desc: 'اولین حرکت جهت‌دار پس از تایید اولیه روند',
  },
  trend_development: {
    label: 'توسعه روند',
    desc: 'بخش میانی روند که ساختار سقف/کف‌های متوالی و مومنتوم شکل می‌گیرد',
  },
  maturity_exhaustion: {
    label: 'بلوغ و فرسایش',
    desc: 'نشانه‌های کاهش سرعت، واگرایی حجم یا بزرگ شدن سایه‌های خلاف جهت پیش از پایان',
  },
  termination_reversal: {
    label: 'پایان / بازگشت',
    desc: 'لحظه‌ای که روند پایان می‌یابد یا حرکت خلاف جهت آن را باطل می‌کند',
  },
};

export const SEGMENTATION_METHOD_LABELS_FA: Record<TrendSegmentationMethodId, string> = {
  trend_scanning: 'Trend Scanning (OLS t-stat · Label-Only)',
  directional_change: 'تغییر جهت (Directional Change · علّی)',
  change_point: 'نقطه تغییر (Binary Segmentation · Label-Only)',
  triple_barrier: 'سد سه‌گانه (Triple Barrier · Label-Only)',
};

export const CLUSTERING_METHOD_LABELS_FA: Record<TrendClusteringMethodId, string> = {
  kmeans: 'K-Means (مراکز خوشه)',
  hierarchical: 'سلسله‌مراتبی (Hierarchical)',
  kmedoids: 'K-Medoids (نمونه واقعی)',
  cosine: 'شباهت کسینوسی (Cosine)',
};

export const MODEL_ALGORITHM_LABELS_FA: Record<TrendModelAlgorithmId, string> = {
  prototype_matching: 'تطبیق نمونه مرجع (Prototype)',
  sequence_dtw: 'تطبیق توالی زمانی (DTW)',
  rule_based: 'مبتنی بر قانون (Rule-Based)',
  logistic_regression: 'رگرسیون لجستیک منظم',
  shallow_decision_tree: 'درخت تصمیم کم‌عمق',
};

export const MODEL_STATUS_LABELS_FA: Record<TrendModelStatus, string> = {
  draft: 'پیش‌نویس',
  research_candidate: 'کاندید پژوهشی',
  validation_passed: 'تایید اعتبارسنجی',
  frozen_ready: 'آماده Holdout',
  deployed: 'مستقر روی نماد',
  retired: 'بازنشسته',
  rejected: 'ردشده',
};

export const PREDICTION_STATUS_LABELS_FA: Record<TrendPredictionStatus, string> = {
  PENDING: 'در انتظار نتیجه',
  SUCCESS: 'موفق',
  FAILED: 'ناموفق',
  NEUTRAL: 'خنثی',
  EXPIRED: 'منقضی',
  INVALIDATED: 'باطل‌شده',
  AMBIGUOUS: 'مبهم (برخورد همزمان)',
};

export const NULL_MARKET_STATUS_LABELS_FA: Record<NullMarketStatus, string> = {
  PASS: 'موفق (عبور از کنترل)',
  FAIL: 'ناموفق (هشدار کشف کاذب)',
  INCONCLUSIVE: 'نامشخص (غیرقابل‌نتیجه‌گیری)',
};

export function normalizeTransferMode(mode: string | undefined): TrendTransferMode {
  if (mode === 'target_threshold_adaptation' || mode === 'target_calibrated') {
    return 'target_threshold_adaptation';
  }
  return 'zero_shot';
}

export const TRANSFER_MODE_LABELS_FA: Record<TrendTransferMode, string> = {
  zero_shot: 'انتقال مستقیم (Zero-Shot)',
  target_threshold_adaptation: 'انطباق آستانه روی مقصد (بدون کالیبراسیون احتمال)',
  target_calibrated: 'انطباق آستانه روی مقصد (نسخه قدیمی)',
};

export const VALIDATED_MODEL_STATUSES: ReadonlySet<TrendModelStatus> = new Set([
  'validation_passed',
  'frozen_ready',
  'deployed',
]);

/** Browser-safe deterministic FNV-1a 64-bit hex fingerprint for configs/models/genomes. */
export function stableFingerprint(input: unknown): string {
  const str = typeof input === 'string' ? input : JSON.stringify(input);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${p1}${p2}`;
}

export function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return val < min ? min : val > max ? max : val;
}

export function finiteMean(values: number[]): number | null {
  let sum = 0;
  let count = 0;
  for (const v of values) {
    if (Number.isFinite(v)) {
      sum += v;
      count++;
    }
  }
  return count > 0 ? sum / count : null;
}

export function finiteStd(values: number[], mean?: number | null): number | null {
  const m = mean !== undefined ? mean : finiteMean(values);
  if (m === null) return null;
  let acc = 0;
  let count = 0;
  for (const v of values) {
    if (Number.isFinite(v)) {
      const d = v - m;
      acc += d * d;
      count++;
    }
  }
  if (count < 2) return 0;
  return Math.sqrt(acc / (count - 1));
}

export function quantileSorted(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null;
  const pos = clamp(q, 0, 1) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  const frac = pos - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

export function medianOf(values: number[]): number | null {
  const clean = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  return quantileSorted(clean, 0.5);
}

export function normalizeConfig(
  raw?: Partial<TrendForensicsConfig> & {
    segmentation?: Partial<TrendForensicsConfig['segmentation']>;
  }
): TrendForensicsConfig {
  const def = DEFAULT_TREND_FORENSICS_CONFIG;
  const seg: Partial<TrendForensicsConfig['segmentation']> = raw?.segmentation ?? {};
  const methods = Array.isArray(seg.enabledMethods) && seg.enabledMethods.length > 0
    ? seg.enabledMethods.filter((m): m is TrendSegmentationMethodId =>
        m === 'trend_scanning' ||
        m === 'directional_change' ||
        m === 'change_point' ||
        m === 'triple_barrier'
      )
    : def.segmentation.enabledMethods;

  const horizons = Array.isArray(seg.trendScanningHorizons) && seg.trendScanningHorizons.length > 0
    ? seg.trendScanningHorizons.map((h) => Math.max(4, Math.min(80, Math.round(h))))
    : def.segmentation.trendScanningHorizons;

  const offsets = Array.isArray(raw?.preTrendOffsets) && raw.preTrendOffsets.length > 0
    ? Array.from(new Set(raw.preTrendOffsets.map((o) => -Math.abs(Math.max(1, Math.min(96, Math.round(o)))))))
        .sort((a, b) => a - b)
    : def.preTrendOffsets;

  return {
    segmentation: {
      enabledMethods: methods.length > 0 ? methods : def.segmentation.enabledMethods,
      trendScanningHorizons: horizons,
      trendScanningMinTStat: clamp(seg.trendScanningMinTStat ?? def.segmentation.trendScanningMinTStat, 0.8, 8),
      directionalChangeAtrMult: clamp(seg.directionalChangeAtrMult ?? def.segmentation.directionalChangeAtrMult, 0.8, 8),
      directionalChangeMinPct: clamp(seg.directionalChangeMinPct ?? def.segmentation.directionalChangeMinPct, 0.05, 10),
      changePointPenalty: clamp(seg.changePointPenalty ?? def.segmentation.changePointPenalty, 1, 20),
      minSegmentBars: Math.max(3, Math.min(40, Math.round(seg.minSegmentBars ?? def.segmentation.minSegmentBars))),
      tripleBarrierAtrMult: clamp(seg.tripleBarrierAtrMult ?? def.segmentation.tripleBarrierAtrMult, 0.8, 8),
      tripleBarrierMaxBars: Math.max(6, Math.min(120, Math.round(seg.tripleBarrierMaxBars ?? def.segmentation.tripleBarrierMaxBars))),
      consensusMinAgreement: Math.max(
        1,
        Math.min(methods.length || 4, Math.round(seg.consensusMinAgreement ?? def.segmentation.consensusMinAgreement))
      ),
      consensusToleranceBars: Math.max(2, Math.min(30, Math.round(seg.consensusToleranceBars ?? def.segmentation.consensusToleranceBars))),
      minEventMovePct: clamp(seg.minEventMovePct ?? def.segmentation.minEventMovePct, 0.05, 15),
      minEventMoveAtr: clamp(seg.minEventMoveAtr ?? def.segmentation.minEventMoveAtr, 0.4, 10),
    },
    preTrendOffsets: offsets,
    sequenceWindowBars: Math.max(6, Math.min(48, Math.round(raw?.sequenceWindowBars ?? def.sequenceWindowBars))),
    clusteringMethod:
      raw?.clusteringMethod === 'hierarchical' ||
      raw?.clusteringMethod === 'kmedoids' ||
      raw?.clusteringMethod === 'cosine'
        ? raw.clusteringMethod
        : 'kmeans',
    clusterCount: Math.max(2, Math.min(8, Math.round(raw?.clusterCount ?? def.clusterCount))),
    motifLengths: Array.isArray(raw?.motifLengths) && raw.motifLengths.length > 0
      ? raw.motifLengths.map((l) => Math.max(5, Math.min(32, Math.round(l))))
      : def.motifLengths,
    matchingThreshold: clamp(raw?.matchingThreshold ?? def.matchingThreshold, 0.25, 0.98),
    cooldownBars: Math.max(1, Math.min(100, Math.round(raw?.cooldownBars ?? def.cooldownBars))),
    forecastHorizonBars: Math.max(4, Math.min(120, Math.round(raw?.forecastHorizonBars ?? def.forecastHorizonBars))),
    successAtrTarget: clamp(raw?.successAtrTarget ?? def.successAtrTarget, 0.5, 8),
    failureAtrStop: clamp(raw?.failureAtrStop ?? def.failureAtrStop, 0.5, 6),
    bootstrapResamples: Math.max(40, Math.min(600, Math.round(raw?.bootstrapResamples ?? def.bootstrapResamples))),
    fdrAlpha: clamp(raw?.fdrAlpha ?? def.fdrAlpha, 0.01, 0.35),
    seed: Number.isFinite(raw?.seed) ? Math.round(raw!.seed!) : def.seed,
    auxDatasetIds: Array.isArray(raw?.auxDatasetIds) ? raw.auxDatasetIds.filter((s) => typeof s === 'string' && s.length > 0) : [],
    runNullMarketCheck: raw?.runNullMarketCheck !== false,
    strictDataTier: raw?.strictDataTier !== false,
    splitSegment:
      raw?.splitSegment === 'discovery' ||
      raw?.splitSegment === 'validation' ||
      raw?.splitSegment === 'discovery_plus_validation' ||
      raw?.splitSegment === 'full'
        ? raw.splitSegment
        : 'discovery_plus_validation',
  };
}
