import type {
  ConditionNode,
  ExitRuleSpec,
  FeatureId,
  RegimeGateMode,
  StrategyArchetype,
  StrategySpec,
} from '../../types/discovery';
import { ORDERFLOW_NATIVE_FEATURES } from '../../types/discovery';
import { getSpecReferencedFeatures } from './evaluator';

/** Seeded deterministic PRNG (Mulberry32) */
export function createPrng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)];
}

function rRange(rng: () => number, min: number, max: number, decimals = 2): number {
  const val = min + rng() * (max - min);
  const f = Math.pow(10, decimals);
  return Math.round(val * f) / f;
}

function rInt(rng: () => number, min: number, max: number): number {
  return Math.floor(min + rng() * (max - min + 1));
}

export const ALL_ARCHETYPES: StrategyArchetype[] = [
  'trend_continuation',
  'breakout_expansion',
  'failed_breakout_reversion',
  'mean_reversion_zscore',
  'volatility_squeeze_release',
  'momentum_exhaustion_fade',
  'orderflow_imbalance',
  'wick_rejection_reversal',
  'regime_adaptive_hybrid',
  'session_momentum',
];

export const ARCHETYPE_LABELS_FA: Record<StrategyArchetype, string> = {
  trend_continuation: 'ادامه روند و پولبک',
  breakout_expansion: 'شکست و گسترش دامنه',
  failed_breakout_reversion: 'بازگشت فیک بریک‌اوت / سوئیپ',
  mean_reversion_zscore: 'بازگشت به میانگین آماری (Z-Score)',
  volatility_squeeze_release: 'رهایی از فشردگی نوسان',
  momentum_exhaustion_fade: 'فرسودگی مومنتوم و کارایی مسیر',
  orderflow_imbalance: 'عدم تعادل جریان سفارش (Taker)',
  wick_rejection_reversal: 'برگشت با شدو و ریجکشن',
  regime_adaptive_hybrid: 'ترکیبی تطبیق‌یافته با رژیم',
  session_momentum: 'مومنتوم سشن‌محور',
  custom_composite: 'ترکیب تکامل‌یافته',
};

export interface GeneratedDraft {
  name: string;
  archetype: StrategyArchetype;
  hypothesis: string;
  rationale: string;
  spec: StrategySpec;
}

function baseExit(rng: () => number, style: 'trend' | 'reversion' | 'breakout'): ExitRuleSpec {
  if (style === 'trend') {
    return {
      tpAtrMult: rRange(rng, 2.4, 4.2),
      slAtrMult: rRange(rng, 1.3, 2.2),
      tpPct: null,
      slPct: null,
      trailingAtrMult: rng() > 0.45 ? rRange(rng, 1.8, 2.8) : null,
      trailingActivateAtrMult: rng() > 0.5 ? rRange(rng, 0.8, 1.5) : 1.0,
      maxHoldBars: rInt(rng, 28, 72),
      conditionalExit: null,
    };
  }
  if (style === 'reversion') {
    return {
      tpAtrMult: rRange(rng, 1.5, 2.6),
      slAtrMult: rRange(rng, 1.2, 2.0),
      tpPct: null,
      slPct: null,
      trailingAtrMult: null,
      trailingActivateAtrMult: null,
      maxHoldBars: rInt(rng, 14, 36),
      conditionalExit: null,
    };
  }
  return {
    tpAtrMult: rRange(rng, 2.2, 3.8),
    slAtrMult: rRange(rng, 1.2, 2.0),
    tpPct: null,
    slPct: null,
    trailingAtrMult: rng() > 0.5 ? rRange(rng, 1.6, 2.5) : null,
    trailingActivateAtrMult: 1.0,
    maxHoldBars: rInt(rng, 20, 48),
    conditionalExit: null,
  };
}

function leaf(feature: FeatureId, op: 'gt' | 'gte' | 'lt' | 'lte' | 'cross_above' | 'cross_below', value: number): ConditionNode {
  return { type: 'leaf', feature, op, value };
}

function allOf(...conditions: ConditionNode[]): ConditionNode {
  return { type: 'group', combinator: 'all', conditions };
}

/**
 * Computes a structural fingerprint to prevent duplicate / saturated candidate generation.
 */
export function computeSpecFingerprint(spec: StrategySpec): string {
  const feats = [...getSpecReferencedFeatures(spec)].sort().join(',');
  return [
    spec.archetype,
    spec.directionMode,
    spec.regimeGate,
    feats,
    spec.longExit.trailingAtrMult ? 'tr' : 'fx',
    spec.longExit.conditionalExit ? 'ce' : 'nc',
  ].join('|');
}

export function generateArchetypeCandidate(input: {
  archetype: StrategyArchetype;
  seed: number;
  feeBpsPerSide: number;
  slippageBpsPerSide: number;
  allowOrderflow: boolean;
  seqIndex?: number;
}): GeneratedDraft {
  const rng = createPrng(input.seed);
  const idx = input.seqIndex ?? 1;
  const archetype =
    input.archetype === 'orderflow_imbalance' && !input.allowOrderflow
      ? 'momentum_exhaustion_fade'
      : input.archetype;

  const emaFast = rInt(rng, 8, 16);
  const emaSlow = rInt(rng, Math.max(emaFast + 10, 26), 54);
  const donchian = rInt(rng, 14, 30);
  const atrPeriod = pick(rng, [12, 14, 18] as const);
  const baseSizing = {
    mode: rng() > 0.35 ? ('atr_risk_pct' as const) : ('fixed_equity_pct' as const),
    fixedSizePct: rRange(rng, 18, 35, 0),
    riskPerTradePct: rRange(rng, 0.7, 1.4, 2),
    maxNotionalPct: 100,
    cooldownBars: rInt(rng, 2, 6),
    allowReverse: false,
    maxDailyTrades: pick(rng, [4, 6, 8, null] as const),
  };

  let name = '';
  let hypothesis = '';
  let rationale = '';
  let regimeGate: RegimeGateMode = 'any';
  let noTradeFilter: ConditionNode | null = null;
  let longEntry: ConditionNode;
  let shortEntry: ConditionNode;
  let longExit: ExitRuleSpec;
  let shortExit: ExitRuleSpec;

  switch (archetype) {
    case 'trend_continuation': {
      const slopeThr = rRange(rng, 0.04, 0.16);
      const rsiPullL = rRange(rng, 42, 54, 0);
      const rsiPullS = rRange(rng, 46, 58, 0);
      regimeGate = pick(rng, ['any', 'trending', 'mid_or_high_vol'] as const);
      longEntry = allOf(
        leaf('emaFastSlowPct', 'gt', rRange(rng, 0.05, 0.25)),
        leaf('emaSlowSlopePct', 'gt', slopeThr),
        leaf('rsi14', 'gt', rsiPullL),
        leaf('rsi14Slope3', 'gt', 1.5),
        leaf('clv', 'gt', 0.15)
      );
      shortEntry = allOf(
        leaf('emaFastSlowPct', 'lt', -rRange(rng, 0.05, 0.25)),
        leaf('emaSlowSlopePct', 'lt', -slopeThr),
        leaf('rsi14', 'lt', rsiPullS),
        leaf('rsi14Slope3', 'lt', -1.5),
        leaf('clv', 'lt', -0.15)
      );
      longExit = { ...baseExit(rng, 'trend'), conditionalExit: leaf('emaFastSlowPct', 'cross_below', 0) };
      shortExit = { ...baseExit(rng, 'trend'), conditionalExit: leaf('emaFastSlowPct', 'cross_above', 0) };
      noTradeFilter = leaf('atrPercentile', 'lt', 0.12);
      name = `ادامه روند EMA+RSI #${idx}`;
      hypothesis = 'در بازارهای دارای شیب EMA معتبر، بازگشت کوتاه‌مدت مومنتوم (RSI) و بسته شدن قوی (CLV) احتمال ادامه حرکت را بالا می‌برد.';
      rationale = 'تولید معماری پایه روند-محور مستقل از Trend Staged با خروج شرطی کراس میانگین.';
      break;
    }

    case 'breakout_expansion': {
      const volThr = rRange(rng, 1.15, 1.85);
      const brkAtr = rRange(rng, 0.05, 0.35);
      regimeGate = pick(rng, ['any', 'mid_or_high_vol'] as const);
      longEntry = allOf(
        leaf('breakoutHighAtr', 'gt', brkAtr),
        leaf('volumeRatio20', 'gt', volThr),
        leaf('pathEfficiency12', 'gt', rRange(rng, 0.28, 0.45))
      );
      shortEntry = allOf(
        leaf('breakoutLowAtr', 'gt', brkAtr),
        leaf('volumeRatio20', 'gt', volThr),
        leaf('pathEfficiency12', 'gt', rRange(rng, 0.28, 0.45))
      );
      longExit = baseExit(rng, 'breakout');
      shortExit = baseExit(rng, 'breakout');
      noTradeFilter = leaf('compressionBars', 'gt', 14);
      name = `شکست دونچیان و حجم #${idx}`;
      hypothesis = 'شکست معتبر سقف/کف کانال هم‌زمان با جهش حجم و کارایی مسیر بالا معمولاً ادامه حرکت جهت‌دار ایجاد می‌کند.';
      rationale = 'معماری Breakout مستقل از Fake Breakout برای سنجش رفتار ادامه‌دار پس از شکست.';
      break;
    }

    case 'failed_breakout_reversion': {
      const volThr = rRange(rng, 1.05, 1.6);
      longEntry = allOf(
        leaf('sweepLowRejection', 'gte', 1),
        leaf('clv', 'gt', rRange(rng, 0.1, 0.4)),
        leaf('volumeRatio20', 'gt', volThr)
      );
      shortEntry = allOf(
        leaf('sweepHighRejection', 'gte', 1),
        leaf('clv', 'lt', -rRange(rng, 0.1, 0.4)),
        leaf('volumeRatio20', 'gt', volThr)
      );
      longExit = { ...baseExit(rng, 'reversion'), conditionalExit: leaf('donchianPos', 'gt', 0.65) };
      shortExit = { ...baseExit(rng, 'reversion'), conditionalExit: leaf('donchianPos', 'lt', 0.35) };
      name = `بازگشت سوئیپ نقدینگی #${idx}`;
      hypothesis = 'پس از شکست ناموفق سقف/کف کانال و بسته شدن قوی در خلاف جهت شکست (Rejection)، قیمت تمایل به بازگشت به درون دامنه دارد.';
      rationale = 'الگوی سوئیپ نقدینگی بر مبنای ویژگی‌های علّی دونچیان و CLV بدون استفاده از کدهای fake_breakout_v1.';
      break;
    }

    case 'mean_reversion_zscore': {
      const zThr = rRange(rng, 1.65, 2.45);
      const rsiLo = rRange(rng, 24, 34, 0);
      const rsiHi = rRange(rng, 66, 76, 0);
      regimeGate = pick(rng, ['any', 'ranging'] as const);
      longEntry = allOf(
        leaf('zScoreClose20', 'lt', -zThr),
        leaf('rsi14', 'lt', rsiLo),
        leaf('clv', 'gt', -0.2)
      );
      shortEntry = allOf(
        leaf('zScoreClose20', 'gt', zThr),
        leaf('rsi14', 'gt', rsiHi),
        leaf('clv', 'lt', 0.2)
      );
      longExit = { ...baseExit(rng, 'reversion'), conditionalExit: leaf('zScoreClose20', 'cross_above', 0) };
      shortExit = { ...baseExit(rng, 'reversion'), conditionalExit: leaf('zScoreClose20', 'cross_below', 0) };
      noTradeFilter = leaf('pathEfficiency24', 'gt', 0.58);
      name = `بازگشت به میانگین Z-Score #${idx}`;
      hypothesis = 'در شرایط غیررونددار، انحراف شدید قیمت از میانگین (Z-Score) همراه با اشباع RSI فرصت بازگشت به میانگین را می‌سازد.';
      rationale = 'معماری کاملاً آماری با فیلتر ممانعت از ورود در روندهای تند (ER>0.58).';
      break;
    }

    case 'volatility_squeeze_release': {
      const bbMax = rRange(rng, 0.2, 0.35);
      const bodyMin = rRange(rng, 0.45, 0.9);
      longEntry = allOf(
        leaf('bbWidthPercentile', 'lt', bbMax),
        leaf('bodyAtr', 'gt', bodyMin),
        leaf('clv', 'gt', 0.35),
        leaf('volumeRatio20', 'gt', rRange(rng, 1.15, 1.6))
      );
      shortEntry = allOf(
        leaf('bbWidthPercentile', 'lt', bbMax),
        leaf('bodyAtr', 'lt', -bodyMin),
        leaf('clv', 'lt', -0.35),
        leaf('volumeRatio20', 'gt', rRange(rng, 1.15, 1.6))
      );
      longExit = baseExit(rng, 'breakout');
      shortExit = baseExit(rng, 'breakout');
      name = `رهایی از فشردگی نوسان #${idx}`;
      hypothesis = 'پس از قرارگیری عرض باند بولینگر در صدک‌های پایین، نخستین کندل پرقدرت هم‌جهت با حجم بالا آغاز موج انبساط نوسان است.';
      rationale = 'مکانیزم انبساط نوسان (Volatility Compression → Release) مستقل از R2.';
      break;
    }

    case 'momentum_exhaustion_fade': {
      const erMin = rRange(rng, 0.38, 0.55);
      const decelThr = rRange(rng, 0.4, 1.1);
      longEntry = allOf(
        leaf('roc24Pct', 'lt', -rRange(rng, 1.0, 2.8)),
        leaf('pathEfficiency24', 'gt', erMin),
        leaf('deceleration12', 'gt', decelThr),
        leaf('clv', 'gt', 0.2)
      );
      shortEntry = allOf(
        leaf('roc24Pct', 'gt', rRange(rng, 1.0, 2.8)),
        leaf('pathEfficiency24', 'gt', erMin),
        leaf('deceleration12', 'lt', -decelThr),
        leaf('clv', 'lt', -0.2)
      );
      longExit = baseExit(rng, 'reversion');
      shortExit = baseExit(rng, 'reversion');
      name = `فرسودگی مومنتوم و کندشدن #${idx}`;
      hypothesis = 'هنگامی که پس از یک حرکت مستقیم ۲۴ کندلی، شتاب نزولی/صعودی معکوس شود، احتمال اصلاح یا برگشت کوتاه‌مدت افزایش می‌یابد.';
      rationale = 'استفاده از مشتق دوم مومنتوم (deceleration12) و کارایی مسیر کافمن.';
      break;
    }

    case 'orderflow_imbalance': {
      const zTaker = rRange(rng, 1.25, 2.1);
      const imbThr = rRange(rng, 0.08, 0.22);
      longEntry = allOf(
        leaf('takerImbalanceZ20', 'gt', zTaker),
        leaf('takerImbalanceMa3', 'gt', imbThr),
        leaf('clv', 'gt', 0.1),
        leaf('emaSlowSlopePct', 'gt', -0.1)
      );
      shortEntry = allOf(
        leaf('takerImbalanceZ20', 'lt', -zTaker),
        leaf('takerImbalanceMa3', 'lt', -imbThr),
        leaf('clv', 'lt', -0.1),
        leaf('emaSlowSlopePct', 'lt', 0.1)
      );
      longExit = { ...baseExit(rng, 'trend'), conditionalExit: leaf('takerImbalanceMa3', 'cross_below', -0.05) };
      shortExit = { ...baseExit(rng, 'trend'), conditionalExit: leaf('takerImbalanceMa3', 'cross_above', 0.05) };
      noTradeFilter = leaf('volumeRatio20', 'lt', 0.65);
      name = `جریان سفارش بومی Taker #${idx}`;
      hypothesis = 'عدم تعادل پایدار در خرید/فروش تهاجمی (Taker Buy Quote Volume) همراه با تأیید کلوز، نشانه ورود جریان پول فعال است.';
      rationale = 'فقط روی داده‌های orderflow_native مجاز است و در ohlcv_only مسدود می‌شود.';
      break;
    }

    case 'wick_rejection_reversal': {
      const wickThr = rRange(rng, 0.45, 0.65);
      const rangeLo = rRange(rng, 0.18, 0.35);
      longEntry = allOf(
        leaf('lowerWickRatio', 'gt', wickThr),
        leaf('rangePos48', 'lt', rangeLo),
        leaf('volumeRatio20', 'gt', rRange(rng, 1.0, 1.5))
      );
      shortEntry = allOf(
        leaf('upperWickRatio', 'gt', wickThr),
        leaf('rangePos48', 'gt', 1 - rangeLo),
        leaf('volumeRatio20', 'gt', rRange(rng, 1.0, 1.5))
      );
      longExit = baseExit(rng, 'reversion');
      shortExit = baseExit(rng, 'reversion');
      name = `ریجکشن شدو در انتهای دامنه #${idx}`;
      hypothesis = 'شدوی بلند رد قیمت در نزدیکی سقف یا کف ۴۸ کندلی همراه با حجم فعال، نشانه جذب سفارش و برگشت احتمالی است.';
      rationale = 'استراتژی مبتنی بر ساختار هندسی کندل (Price Action) بدون وابستگی به میانگین‌های متحرک.';
      break;
    }

    case 'regime_adaptive_hybrid': {
      const zThr = rRange(rng, 1.4, 2.1);
      const erCut = rRange(rng, 0.25, 0.38);
      longEntry = {
        type: 'group',
        combinator: 'any',
        conditions: [
          allOf(leaf('pathEfficiency24', 'gt', erCut), leaf('emaFastSlowPct', 'gt', 0.12), leaf('clv', 'gt', 0.2)),
          allOf(leaf('pathEfficiency24', 'lte', erCut), leaf('zScoreClose20', 'lt', -zThr), leaf('lowerWickRatio', 'gt', 0.35)),
        ],
      };
      shortEntry = {
        type: 'group',
        combinator: 'any',
        conditions: [
          allOf(leaf('pathEfficiency24', 'gt', erCut), leaf('emaFastSlowPct', 'lt', -0.12), leaf('clv', 'lt', -0.2)),
          allOf(leaf('pathEfficiency24', 'lte', erCut), leaf('zScoreClose20', 'gt', zThr), leaf('upperWickRatio', 'gt', 0.35)),
        ],
      };
      longExit = baseExit(rng, 'trend');
      shortExit = baseExit(rng, 'trend');
      noTradeFilter = leaf('atrPercentile', 'lt', 0.1);
      name = `هیبرید تطبیقی رژیم #${idx}`;
      hypothesis = 'ترکیب دو منطق متضاد با سوئیچ رژیم: ادامه روند در کارایی مسیر بالا و بازگشت به میانگین در بازارهای رنج.';
      rationale = 'آزمایش معماری دومدلی (Regime-Switching) با فیلتر کافمن.';
      break;
    }

    case 'session_momentum':
    default: {
      const rocThr = rRange(rng, 0.35, 1.1);
      const volThr = rRange(rng, 1.05, 1.55);
      longEntry = allOf(
        leaf('utcHour', 'gte', 7),
        leaf('utcHour', 'lte', 19),
        leaf('roc6Pct', 'gt', rocThr),
        leaf('volumeRatio20', 'gt', volThr),
        leaf('priceVsEmaAtr', 'gt', 0.2)
      );
      shortEntry = allOf(
        leaf('utcHour', 'gte', 7),
        leaf('utcHour', 'lte', 19),
        leaf('roc6Pct', 'lt', -rocThr),
        leaf('volumeRatio20', 'gt', volThr),
        leaf('priceVsEmaAtr', 'lt', -0.2)
      );
      longExit = baseExit(rng, 'breakout');
      shortExit = baseExit(rng, 'breakout');
      name = `مومنتوم سشن نقدینگی (London/NY) #${idx}`;
      hypothesis = 'حرکات شتاب‌دار در ساعات پرنقدینگی اروپا و آمریکا (۰۷ تا ۱۹ UTC) پایداری بیشتری نسبت به سشن کم‌رمق شبانه دارند.';
      rationale = 'استراتژی مبتنی بر رفتار زمانی-ساختاری بازار کریپتو فیوچرز.';
      break;
    }
  }

  return {
    name,
    archetype,
    hypothesis,
    rationale,
    spec: {
      schemaVersion: 1,
      name,
      archetype,
      description: hypothesis,
      directionMode: 'both',
      emaFastPeriod: emaFast,
      emaSlowPeriod: emaSlow,
      donchianPeriod: donchian,
      atrPeriod,
      regimeGate,
      noTradeFilter,
      longEntry,
      shortEntry,
      longExit,
      shortExit,
      sizing: baseSizing,
      feeBpsPerSide: input.feeBpsPerSide,
      slippageBpsPerSide: input.slippageBpsPerSide,
    },
  };
}

/**
 * Generates an initial diverse batch covering distinct archetypes while respecting
 * existing memory fingerprints so repeated runs explore genuinely new hypotheses.
 */
export function generateDiversePopulation(input: {
  count: number;
  seed: number;
  feeBpsPerSide: number;
  slippageBpsPerSide: number;
  allowOrderflow: boolean;
  focusArchetypes?: StrategyArchetype[];
  avoidFingerprints?: Set<string>;
}): GeneratedDraft[] {
  const pool =
    input.focusArchetypes && input.focusArchetypes.length > 0
      ? input.focusArchetypes
      : ALL_ARCHETYPES.filter((a) => input.allowOrderflow || a !== 'orderflow_imbalance');

  const avoid = new Set(input.avoidFingerprints ?? []);
  const drafts: GeneratedDraft[] = [];
  const rng = createPrng(input.seed);

  // Shuffle archetypes deterministically so every initial run spans distinct families
  const shuffled = [...pool];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  let attempts = 0;
  while (drafts.length < input.count && attempts < input.count * 4) {
    const arch = shuffled[attempts % shuffled.length];
    const draftSeed = (input.seed + attempts * 7919 + 131) >>> 0;
    const draft = generateArchetypeCandidate({
      archetype: arch,
      seed: draftSeed,
      feeBpsPerSide: input.feeBpsPerSide,
      slippageBpsPerSide: input.slippageBpsPerSide,
      allowOrderflow: input.allowOrderflow,
      seqIndex: drafts.length + 1,
    });

    // Guard native orderflow if disabled
    const refsNative = getSpecReferencedFeatures(draft.spec).some((f) =>
      ORDERFLOW_NATIVE_FEATURES.has(f)
    );
    if (!input.allowOrderflow && refsNative) {
      attempts++;
      continue;
    }

    const fp = computeSpecFingerprint(draft.spec);
    if (drafts.length < pool.length && avoid.has(fp) && attempts < pool.length * 2) {
      attempts++;
      continue;
    }
    avoid.add(fp);
    drafts.push(draft);
    attempts++;
  }

  return drafts;
}
