import type {
  ConditionNode,
  ExitDistanceMode,
  ExitRuleSpec,
  FeatureId,
  RegimeGateMode,
  StrategyArchetype,
  StrategySpec,
} from '../../types/discovery';
import { ORDERFLOW_NATIVE_FEATURES } from '../../types/discovery';
import { getSpecReferencedFeatures, inferSlMode, inferTpMode } from './evaluator';
import { FEATURE_CATALOG, type FeatureDomain } from './features';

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

export const ALL_LINEAGE_TAGS = [
  'htf_structure_retest',
  'psychology_crowd_fade',
  'trend_pullback_stateful',
  'compression_expansion',
  'regime_adaptive_policy',
  'orderflow_absorption',
] as const;

export type LineageTag = (typeof ALL_LINEAGE_TAGS)[number];

export const LINEAGE_LABELS_FA: Record<LineageTag, string> = {
  htf_structure_retest: 'ساختار HTF و پولبک سطوح',
  psychology_crowd_fade: 'روان‌شناسی جمعیت و تله معامله‌گران',
  trend_pullback_stateful: 'روند و Setup→Trigger مرحله‌ای',
  compression_expansion: 'فشردگی نوسان و انبساط',
  regime_adaptive_policy: 'سیاست تطبیقی روند/رنج',
  orderflow_absorption: 'جذب سفارش بومی (Orderflow)',
};

export const ARCHETYPE_LABELS_FA: Record<StrategyArchetype, string> = {
  trend_continuation: 'ادامه روند و پولبک',
  breakout_expansion: 'شکست و گسترش دامنه',
  failed_breakout_reversion: 'بازگشت فیک بریک‌اوت / سوئیپ',
  mean_reversion_zscore: 'بازگشت به میانگین آماری (Z-Score)',
  volatility_squeeze_release: 'رهایی از فشردگی نوسان',
  momentum_exhaustion_fade: 'فرسودگی مومنتوم و کارایی مسیر',
  orderflow_imbalance: 'عدم تعادل جریان سفارش (Taker)',
  wick_rejection_reversal: 'برگشت با شدو و ریجکشن',
  regime_adaptive_hybrid: 'ترکیبی تطبیقی با رژیم',
  session_momentum: 'مومنتوم سشن‌محور',
  custom_composite: 'ترکیب تکامل‌یافته',
};

export interface GeneratedDraft {
  name: string;
  archetype: StrategyArchetype;
  lineageTag: LineageTag;
  hypothesis: string;
  rationale: string;
  spec: StrategySpec;
}

function makeAtrExitRule(
  rng: () => number,
  style: 'trend' | 'reversion' | 'breakout',
  withAdvanced = true
): ExitRuleSpec {
  const tp =
    style === 'trend'
      ? rRange(rng, 2.2, 4.0)
      : style === 'reversion'
      ? rRange(rng, 1.4, 2.6)
      : rRange(rng, 2.0, 3.6);
  const sl =
    style === 'trend'
      ? rRange(rng, 1.2, 2.1)
      : style === 'reversion'
      ? rRange(rng, 1.1, 1.9)
      : rRange(rng, 1.2, 1.9);
  const useBe = withAdvanced && rng() > 0.35;
  const usePartial = withAdvanced && rng() > 0.5 && tp >= 2.0;
  const useTrail = style !== 'reversion' && rng() > 0.45;
  return {
    tpMode: 'atr',
    slMode: 'atr',
    tpAtrMult: tp,
    slAtrMult: sl,
    tpPct: null,
    slPct: null,
    breakevenTriggerAtrMult: useBe ? rRange(rng, 0.75, 1.35) : null,
    breakevenOffsetAtrMult: useBe ? 0.05 : null,
    partialTpAtrMult: usePartial ? rRange(rng, 0.9, Math.max(1.0, tp * 0.58)) : null,
    partialTpClosePct: usePartial ? pick(rng, [40, 50, 60] as const) : null,
    trailingAtrMult: useTrail ? rRange(rng, 1.5, 2.6) : null,
    trailingActivateAtrMult: useTrail ? rRange(rng, 0.9, 1.5) : null,
    maxHoldBars: style === 'trend' ? rInt(rng, 28, 72) : style === 'reversion' ? rInt(rng, 14, 36) : rInt(rng, 20, 48),
    conditionalExit: null,
  };
}

function leaf(
  feature: FeatureId,
  op: 'gt' | 'gte' | 'lt' | 'lte' | 'cross_above' | 'cross_below',
  value: number
): ConditionNode {
  return { type: 'leaf', feature, op, value };
}

function allOf(...conditions: ConditionNode[]): ConditionNode {
  return { type: 'group', combinator: 'all', conditions };
}

function anyOf(...conditions: ConditionNode[]): ConditionNode {
  return { type: 'group', combinator: 'any', conditions };
}

export function getSpecDistinctDomains(spec: StrategySpec): FeatureDomain[] {
  const feats = getSpecReferencedFeatures(spec);
  const domains = new Set<FeatureDomain>();
  for (const f of feats) {
    const meta = FEATURE_CATALOG[f];
    if (meta) domains.add(meta.domain);
  }
  return Array.from(domains);
}

/**
 * Computes a structural fingerprint to prevent duplicate / saturated candidate generation.
 */
export function computeSpecFingerprint(spec: StrategySpec): string {
  const feats = [...getSpecReferencedFeatures(spec)].sort().join(',');
  const tpM: ExitDistanceMode = inferTpMode(spec.longExit);
  const slM: ExitDistanceMode = inferSlMode(spec.longExit);
  return [
    spec.archetype,
    spec.lineageTag ?? '',
    spec.directionMode,
    spec.regimeGate,
    spec.longSetup ? 'st' : 'ns',
    spec.regimeAdaptive?.enabled ? 'ra' : 'nr',
    feats,
    `${tpM}/${slM}`,
    spec.longExit.breakevenTriggerAtrMult ? 'be' : 'nb',
    spec.longExit.partialTpAtrMult ? 'pt' : 'np',
    spec.longExit.trailingAtrMult ? 'tr' : 'fx',
    spec.longExit.conditionalExit ? 'ce' : 'nc',
  ].join('|');
}

/**
 * Independent Compositional Policy Assembler (zero Gemini dependency).
 * Builds structured strategies combining:
 * - Setup phase + Trigger phase (causal stateful window)
 * - Cross-domain confirmation (HTF S/R, Market Psychology, Volume, Volatility, Trend)
 * - Explicit ATR/Pct exit management with BE, Partial TP, Trailing & Regime-Adaptive options
 */
export function assembleCompositionalCandidate(input: {
  lineageTag: LineageTag;
  seed: number;
  feeBpsPerSide: number;
  slippageBpsPerSide: number;
  allowOrderflow: boolean;
  seqIndex?: number;
}): GeneratedDraft {
  const rng = createPrng(input.seed);
  const idx = input.seqIndex ?? 1;
  const lineageTag: LineageTag =
    input.lineageTag === 'orderflow_absorption' && !input.allowOrderflow
      ? 'psychology_crowd_fade'
      : input.lineageTag;

  const emaFast = rInt(rng, 8, 16);
  const emaSlow = rInt(rng, Math.max(emaFast + 10, 26), 54);
  const donchian = rInt(rng, 14, 30);
  const atrPeriod = pick(rng, [12, 14, 18] as const);

  const sizing = {
    mode: rng() > 0.3 ? ('atr_risk_pct' as const) : ('fixed_equity_pct' as const),
    fixedSizePct: rRange(rng, 18, 35, 0),
    riskPerTradePct: rRange(rng, 0.75, 1.45, 2),
    maxNotionalPct: 100,
    cooldownBars: rInt(rng, 2, 6),
    allowReverse: false,
    maxDailyTrades: pick(rng, [4, 6, 8, null] as const),
  };

  let archetype: StrategyArchetype = 'custom_composite';
  let name = '';
  let hypothesis = '';
  let rationale = '';
  let regimeGate: RegimeGateMode = 'any';
  let noTradeFilter: ConditionNode | null = null;
  let longSetup: ConditionNode | null = null;
  let shortSetup: ConditionNode | null = null;
  let setupValidBars: number | null = null;
  let longEntry: ConditionNode;
  let shortEntry: ConditionNode;
  let longExit: ExitRuleSpec;
  let shortExit: ExitRuleSpec;
  let regimeAdaptive: StrategySpec['regimeAdaptive'] = null;

  switch (lineageTag) {
    case 'htf_structure_retest': {
      archetype = rng() > 0.5 ? 'custom_composite' : 'wick_rejection_reversal';
      const roomMin = rRange(rng, 1.2, 2.2);
      const strengthMin = rInt(rng, 28, 52);
      const htfBiasMin = rRange(rng, -0.1, 0.15);
      setupValidBars = rInt(rng, 3, 6);

      // Setup: Price at HTF Support/Resistance or Bullish/Bearish Breakout-Retest with room to opposite HTF boundary
      longSetup = anyOf(
        allOf(leaf('htfAtSupport', 'gte', 1), leaf('htfNearestSupStrength', 'gte', strengthMin)),
        leaf('htfBreakoutRetestBull', 'gte', 1)
      );
      shortSetup = anyOf(
        allOf(leaf('htfAtResistance', 'gte', 1), leaf('htfNearestResStrength', 'gte', strengthMin)),
        leaf('htfBreakoutRetestBear', 'gte', 1)
      );

      // Trigger: Cross-domain confirmation (Price Action + HTF Trend + Room-to-Run + Volume/Psychology)
      longEntry = allOf(
        leaf('htfRoomToLongAtr', 'gt', roomMin),
        leaf('htfTrend1h', 'gt', htfBiasMin),
        leaf('clv', 'gt', rRange(rng, 0.15, 0.45)),
        leaf('volumeRatio20', 'gt', rRange(rng, 0.9, 1.25))
      );
      shortEntry = allOf(
        leaf('htfRoomToShortAtr', 'gt', roomMin),
        leaf('htfTrend1h', 'lt', -htfBiasMin),
        leaf('clv', 'lt', -rRange(rng, 0.15, 0.45)),
        leaf('volumeRatio20', 'gt', rRange(rng, 0.9, 1.25))
      );

      noTradeFilter = leaf('indecisionChurnScore', 'gt', rRange(rng, 3.2, 4.5));
      longExit = makeAtrExitRule(rng, 'trend', true);
      shortExit = makeAtrExitRule(rng, 'trend', true);
      name = `واکنش و پولبک سطوح HTF #${idx}`;
      hypothesis =
        'واکنش معتبر قیمت روی حمایت/مقاومت تایم‌فریم بالاتر (1h/4h/1D) با فضای کافی تا سطح مقابل و تایید کلوز و حجم، نرخ برد پایدارتری ایجاد می‌کند.';
      rationale = 'ترکیب چنددامنه‌ای (HTF S/R + Microstructure + Volume) با معماری Setup→Trigger علّی.';
      break;
    }

    case 'psychology_crowd_fade': {
      archetype = rng() > 0.5 ? 'failed_breakout_reversion' : 'momentum_exhaustion_fade';
      const trapMin = rRange(rng, 0.9, 1.8);
      const exhaustMin = rRange(rng, 1.2, 2.2);
      const greedThr = rRange(rng, 1.2, 2.1);

      // Setup: Crowd trap or emotional exhaustion climax
      setupValidBars = rInt(rng, 2, 5);
      longSetup = anyOf(
        leaf('trappedSellersScore', 'gt', trapMin),
        allOf(leaf('panicSellIntensity', 'gt', exhaustMin), leaf('exhaustionCapitulationScore', 'gt', 1.4))
      );
      shortSetup = anyOf(
        leaf('trappedBuyersScore', 'gt', trapMin),
        allOf(leaf('greedChaseZ', 'gt', greedThr), leaf('exhaustionCapitulationScore', 'gt', 1.4))
      );

      // Trigger: Confirmation from Effort/Result + Reversal candle + HTF room check
      longEntry = allOf(
        leaf('clv', 'gt', rRange(rng, 0.15, 0.45)),
        leaf('htfRoomToLongAtr', 'gt', rRange(rng, 0.9, 1.6)),
        leaf('effortVsResult', 'gt', -0.2)
      );
      shortEntry = allOf(
        leaf('clv', 'lt', -rRange(rng, 0.15, 0.45)),
        leaf('htfRoomToShortAtr', 'gt', rRange(rng, 0.9, 1.6)),
        leaf('effortVsResult', 'lt', 0.2)
      );

      noTradeFilter = leaf('failedBreakoutCount24', 'gt', rInt(rng, 4, 6));
      longExit = { ...makeAtrExitRule(rng, 'reversion', true), conditionalExit: leaf('zScoreClose20', 'cross_above', 0.2) };
      shortExit = { ...makeAtrExitRule(rng, 'reversion', true), conditionalExit: leaf('zScoreClose20', 'cross_below', -0.2) };
      name = `شکار تله جمعیت و کاپیتولاسیون #${idx}`;
      hypothesis =
        'پس از به تله افتادن خریداران/فروشندگان یا اوج ترس/طمع در مجاورت سطوح، بازگشت قیمت هم‌راستا با جذب حجم مزیت آماری بالاتری ایجاد می‌کند.';
      rationale = 'سنتز ویژگی‌های روان‌شناسی بازار (Trapped Traders, Panic/Greed, Effort-vs-Result) + فضای حرکت HTF.';
      break;
    }

    case 'trend_pullback_stateful': {
      archetype = 'trend_continuation';
      regimeGate = pick(rng, ['any', 'trending', 'mid_or_high_vol'] as const);
      setupValidBars = rInt(rng, 4, 8);
      const rsiPullL = rRange(rng, 40, 50, 0);
      const rsiPullS = rRange(rng, 50, 60, 0);

      // Setup: Macro trend alignment + healthy pullback without deep structural breakdown
      longSetup = allOf(
        leaf('emaFastSlowPct', 'gt', rRange(rng, 0.05, 0.2)),
        leaf('htfTrend4h', 'gte', -0.05),
        leaf('rsi14', 'lt', rsiPullL)
      );
      shortSetup = allOf(
        leaf('emaFastSlowPct', 'lt', -rRange(rng, 0.05, 0.2)),
        leaf('htfTrend4h', 'lte', 0.05),
        leaf('rsi14', 'gt', rsiPullS)
      );

      // Trigger: Momentum turn + positive CLV + HTF room-to-run
      longEntry = allOf(
        leaf('rsi14Slope3', 'gt', rRange(rng, 1.5, 4.0)),
        leaf('clv', 'gt', 0.2),
        leaf('htfRoomToLongAtr', 'gt', rRange(rng, 1.1, 2.0))
      );
      shortEntry = allOf(
        leaf('rsi14Slope3', 'lt', -rRange(rng, 1.5, 4.0)),
        leaf('clv', 'lt', -0.2),
        leaf('htfRoomToShortAtr', 'gt', rRange(rng, 1.1, 2.0))
      );

      noTradeFilter = leaf('atrPercentile', 'lt', 0.12);
      longExit = { ...makeAtrExitRule(rng, 'trend', true), conditionalExit: leaf('emaFastSlowPct', 'cross_below', 0) };
      shortExit = { ...makeAtrExitRule(rng, 'trend', true), conditionalExit: leaf('emaFastSlowPct', 'cross_above', 0) };
      name = `روند مرحله‌ای Setup→Trigger #${idx}`;
      hypothesis =
        'جداسازی فاز تشخیص روند و اصلاح (Setup) از لحظه چرخش مومنتوم (Trigger) ضمن بررسی روند 4h، سیگنال‌های فیک میانه پولبک را فیلتر می‌کند.';
      rationale = 'سیاست مرحله‌ای مستقل با Setup پابرجا تا ۸ کندل، تایید HTF و خروج شرطی + BE/Trailing.';
      break;
    }

    case 'compression_expansion': {
      archetype = rng() > 0.45 ? 'volatility_squeeze_release' : 'breakout_expansion';
      const bbMax = rRange(rng, 0.25, 0.42);
      const volThr = rRange(rng, 1.05, 1.45);
      setupValidBars = rInt(rng, 3, 6);

      longSetup = anyOf(leaf('bbWidthPercentile', 'lt', bbMax), leaf('compressionBars', 'gte', 3));
      shortSetup = anyOf(leaf('bbWidthPercentile', 'lt', bbMax), leaf('compressionBars', 'gte', 3));

      longEntry = allOf(
        leaf('bodyAtr', 'gt', rRange(rng, 0.3, 0.68)),
        leaf('volumeRatio20', 'gt', volThr),
        leaf('htfRoomToLongAtr', 'gt', rRange(rng, 0.9, 1.65)),
        leaf('levelAcceptanceScore', 'gt', -0.25)
      );
      shortEntry = allOf(
        leaf('bodyAtr', 'lt', -rRange(rng, 0.3, 0.68)),
        leaf('volumeRatio20', 'gt', volThr),
        leaf('htfRoomToShortAtr', 'gt', rRange(rng, 0.9, 1.65)),
        leaf('levelAcceptanceScore', 'gt', -0.25)
      );

      noTradeFilter = leaf('postSpikeFollowThrough', 'lt', -0.9);
      longExit = makeAtrExitRule(rng, 'breakout', true);
      shortExit = makeAtrExitRule(rng, 'breakout', true);
      name = `فشردگی و شکست با فضای HTF #${idx}`;
      hypothesis =
        'خروج از فشردگی نوسان (BB Width پایین) فقط زمانی باکیفیت است که پذیرش سطح و فضای باز کافی تا مانع HTF بعدی وجود داشته باشد.';
      rationale = 'سیاست انبساط نوسان ترکیب‌شده با پذیرش شکست، اسپایک حجم و فیلتر فالو-ترو.';
      break;
    }

    case 'regime_adaptive_policy': {
      archetype = 'regime_adaptive_hybrid';
      const erCut = rRange(rng, 0.26, 0.36);
      const zThr = rRange(rng, 1.35, 2.05);

      longEntry = anyOf(
        allOf(leaf('pathEfficiency24', 'gt', erCut), leaf('emaFastSlowPct', 'gt', 0.1), leaf('clv', 'gt', 0.2), leaf('htfRoomToLongAtr', 'gt', 1.1)),
        allOf(leaf('pathEfficiency24', 'lte', erCut), leaf('zScoreClose20', 'lt', -zThr), leaf('htfAtSupport', 'gte', 1))
      );
      shortEntry = anyOf(
        allOf(leaf('pathEfficiency24', 'gt', erCut), leaf('emaFastSlowPct', 'lt', -0.1), leaf('clv', 'lt', -0.2), leaf('htfRoomToShortAtr', 'gt', 1.1)),
        allOf(leaf('pathEfficiency24', 'lte', erCut), leaf('zScoreClose20', 'gt', zThr), leaf('htfAtResistance', 'gte', 1))
      );

      const trendExit = makeAtrExitRule(rng, 'trend', true);
      const rangeExit = makeAtrExitRule(rng, 'reversion', true);
      longExit = trendExit;
      shortExit = trendExit;
      regimeAdaptive = {
        enabled: true,
        trendMetric: 'pathEfficiency24',
        trendThreshold: erCut,
        trendLongExit: trendExit,
        trendShortExit: trendExit,
        rangeLongExit: rangeExit,
        rangeShortExit: rangeExit,
      };
      noTradeFilter = leaf('atrPercentile', 'lt', 0.1);
      name = `سیاست دوگانه روند/رنج تطبیقی #${idx}`;
      hypothesis =
        'سیاست خروج در رژیم رونددار (تارگت کشیده‌تر + Trailing) و رژیم رنج (تارگت سریع‌تر در حمایت/مقاومت HTF) باید متفاوت باشد.';
      rationale = 'سیاست تطبیقی با تفکیک قوانین خروج بر مبنای کافمن ER24.';
      break;
    }

    case 'orderflow_absorption':
    default: {
      archetype = 'orderflow_imbalance';
      const zTaker = rRange(rng, 1.1, 1.9);
      longSetup = anyOf(leaf('orderflowAbsorption', 'gt', 0.6), leaf('takerImbalanceZ20', 'gt', zTaker));
      shortSetup = anyOf(leaf('orderflowAbsorption', 'lt', -0.6), leaf('takerImbalanceZ20', 'lt', -zTaker));
      setupValidBars = rInt(rng, 2, 4);

      longEntry = allOf(
        leaf('takerImbalanceMa3', 'gt', rRange(rng, 0.05, 0.16)),
        leaf('clv', 'gt', 0.12),
        leaf('htfRoomToLongAtr', 'gt', 1.0)
      );
      shortEntry = allOf(
        leaf('takerImbalanceMa3', 'lt', -rRange(rng, 0.05, 0.16)),
        leaf('clv', 'lt', -0.12),
        leaf('htfRoomToShortAtr', 'gt', 1.0)
      );

      noTradeFilter = leaf('volumeRatio20', 'lt', 0.7);
      longExit = { ...makeAtrExitRule(rng, 'trend', true), conditionalExit: leaf('takerImbalanceMa3', 'cross_below', -0.05) };
      shortExit = { ...makeAtrExitRule(rng, 'trend', true), conditionalExit: leaf('takerImbalanceMa3', 'cross_above', 0.05) };
      name = `جذب سفارش و عدم تعادل Taker #${idx}`;
      hypothesis =
        'جذب سفارش بومی روی سطوح همراه با برتری Taker Buy/Sell و فضای حرکت HTF، ورود جریان نقدینگی واقعی را آشکار می‌کند.';
      rationale = 'فقط روی داده‌های orderflow_native مجاز است (ترکیب Orderflow Absorption + HTF Room).';
      break;
    }
  }

  return {
    name,
    archetype,
    lineageTag,
    hypothesis,
    rationale,
    spec: {
      schemaVersion: 2,
      name,
      archetype,
      lineageTag,
      description: hypothesis,
      directionMode: 'both',
      emaFastPeriod: emaFast,
      emaSlowPeriod: emaSlow,
      donchianPeriod: donchian,
      atrPeriod,
      regimeGate,
      noTradeFilter,
      longSetup,
      shortSetup,
      setupValidBars,
      longEntry,
      shortEntry,
      longExit,
      shortExit,
      sizing,
      regimeAdaptive,
      feeBpsPerSide: input.feeBpsPerSide,
      slippageBpsPerSide: input.slippageBpsPerSide,
    },
  };
}

export function generateArchetypeCandidate(input: {
  archetype: StrategyArchetype;
  seed: number;
  feeBpsPerSide: number;
  slippageBpsPerSide: number;
  allowOrderflow: boolean;
  seqIndex?: number;
}): GeneratedDraft {
  // Map legacy archetypes cleanly onto compositional lineages while preserving requested archetype label
  const mapToLineage: Record<StrategyArchetype, LineageTag> = {
    trend_continuation: 'trend_pullback_stateful',
    breakout_expansion: 'compression_expansion',
    failed_breakout_reversion: 'psychology_crowd_fade',
    mean_reversion_zscore: 'psychology_crowd_fade',
    volatility_squeeze_release: 'compression_expansion',
    momentum_exhaustion_fade: 'psychology_crowd_fade',
    orderflow_imbalance: input.allowOrderflow ? 'orderflow_absorption' : 'psychology_crowd_fade',
    wick_rejection_reversal: 'htf_structure_retest',
    regime_adaptive_hybrid: 'regime_adaptive_policy',
    session_momentum: 'htf_structure_retest',
    custom_composite: 'htf_structure_retest',
  };
  const draft = assembleCompositionalCandidate({
    lineageTag: mapToLineage[input.archetype] ?? 'htf_structure_retest',
    seed: input.seed,
    feeBpsPerSide: input.feeBpsPerSide,
    slippageBpsPerSide: input.slippageBpsPerSide,
    allowOrderflow: input.allowOrderflow,
    seqIndex: input.seqIndex,
  });
  return {
    ...draft,
    archetype:
      input.archetype === 'orderflow_imbalance' && !input.allowOrderflow
        ? 'momentum_exhaustion_fade'
        : input.archetype,
    spec: {
      ...draft.spec,
      archetype:
        input.archetype === 'orderflow_imbalance' && !input.allowOrderflow
          ? 'momentum_exhaustion_fade'
          : input.archetype,
    },
  };
}

/**
 * Generates an initial diverse batch covering distinct independent lineages & archetypes,
 * checking structural fingerprints AND domain diversity so repeated runs explore genuinely new hypotheses.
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
  const avoid = new Set(input.avoidFingerprints ?? []);
  const drafts: GeneratedDraft[] = [];
  const rng = createPrng(input.seed);

  const activeLineages = ALL_LINEAGE_TAGS.filter(
    (l) => input.allowOrderflow || l !== 'orderflow_absorption'
  );
  const shuffledLineages = [...activeLineages];
  for (let i = shuffledLineages.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffledLineages[i], shuffledLineages[j]] = [shuffledLineages[j], shuffledLineages[i]];
  }

  const usedArchetypes = new Set<StrategyArchetype>();
  let attempts = 0;
  while (drafts.length < input.count && attempts < input.count * 6) {
    const draftSeed = (input.seed + attempts * 7919 + 131) >>> 0;
    let draft: GeneratedDraft;

    if (input.focusArchetypes && input.focusArchetypes.length > 0) {
      const arch = input.focusArchetypes[attempts % input.focusArchetypes.length];
      draft = generateArchetypeCandidate({
        archetype: arch,
        seed: draftSeed,
        feeBpsPerSide: input.feeBpsPerSide,
        slippageBpsPerSide: input.slippageBpsPerSide,
        allowOrderflow: input.allowOrderflow,
        seqIndex: drafts.length + 1,
      });
    } else {
      const lineage = shuffledLineages[attempts % shuffledLineages.length];
      draft = assembleCompositionalCandidate({
        lineageTag: lineage,
        seed: draftSeed,
        feeBpsPerSide: input.feeBpsPerSide,
        slippageBpsPerSide: input.slippageBpsPerSide,
        allowOrderflow: input.allowOrderflow,
        seqIndex: drafts.length + 1,
      });
    }

    const refsNative = getSpecReferencedFeatures(draft.spec).some((f) =>
      ORDERFLOW_NATIVE_FEATURES.has(f)
    );
    if (!input.allowOrderflow && refsNative) {
      attempts++;
      continue;
    }

    if (
      (!input.focusArchetypes || input.focusArchetypes.length === 0) &&
      usedArchetypes.size < activeLineages.length &&
      usedArchetypes.has(draft.archetype) &&
      attempts < input.count * 3
    ) {
      attempts++;
      continue;
    }

    // Require >= 2 distinct confirmation domains for compositional robustness
    const domains = getSpecDistinctDomains(draft.spec);
    if (domains.length < 2 && attempts < input.count * 3) {
      attempts++;
      continue;
    }

    const fp = computeSpecFingerprint(draft.spec);
    if (avoid.has(fp) && attempts < input.count * 4) {
      attempts++;
      continue;
    }
    avoid.add(fp);
    usedArchetypes.add(draft.archetype);
    drafts.push(draft);
    attempts++;
  }

  return drafts;
}
