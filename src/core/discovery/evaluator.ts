import type { Candle, DatasetDataTier, StrategyKeyLevelSegment, StrategyOverlayDataset, TimeframeId } from '../../types/market';
import type {
  CompareOp,
  ConditionLeaf,
  ConditionNode,
  DiscoveryEquityPoint,
  DiscoveryTrade,
  ExitDistanceMode,
  ExitRuleSpec,
  FeatureId,
  RegimeGateMode,
  StrategySpec,
} from '../../types/discovery';
import { ORDERFLOW_NATIVE_FEATURES } from '../../types/discovery';
import { ALL_FEATURE_IDS, buildFeatureMatrix, FEATURE_CATALOG, type FeatureMatrix } from './features';

const VALID_FEATURES = new Set<FeatureId>(ALL_FEATURE_IDS);
const VALID_OPS = new Set<CompareOp>(['gt', 'gte', 'lt', 'lte', 'cross_above', 'cross_below']);
const VALID_REGIME_GATES = new Set<RegimeGateMode>([
  'any',
  'trending',
  'ranging',
  'low_vol',
  'high_vol',
  'mid_or_high_vol',
]);

export function collectReferencedFeatures(node: ConditionNode | null | undefined, out = new Set<FeatureId>()): Set<FeatureId> {
  if (!node) return out;
  if (node.type === 'leaf') {
    out.add(node.feature);
  } else if (Array.isArray(node.conditions)) {
    for (const child of node.conditions) collectReferencedFeatures(child, out);
  }
  return out;
}

export function getSpecReferencedFeatures(spec: StrategySpec): FeatureId[] {
  const set = new Set<FeatureId>();
  collectReferencedFeatures(spec.noTradeFilter, set);
  collectReferencedFeatures(spec.longSetup, set);
  collectReferencedFeatures(spec.shortSetup, set);
  collectReferencedFeatures(spec.longEntry, set);
  collectReferencedFeatures(spec.shortEntry, set);
  collectReferencedFeatures(spec.longExit?.conditionalExit, set);
  collectReferencedFeatures(spec.shortExit?.conditionalExit, set);
  if (spec.regimeAdaptive?.enabled) {
    collectReferencedFeatures(spec.regimeAdaptive.trendLongExit?.conditionalExit, set);
    collectReferencedFeatures(spec.regimeAdaptive.trendShortExit?.conditionalExit, set);
    collectReferencedFeatures(spec.regimeAdaptive.rangeLongExit?.conditionalExit, set);
    collectReferencedFeatures(spec.regimeAdaptive.rangeShortExit?.conditionalExit, set);
  }
  return Array.from(set);
}

export function specRequiresNativeOrderflow(spec: StrategySpec): boolean {
  return getSpecReferencedFeatures(spec).some((f) => ORDERFLOW_NATIVE_FEATURES.has(f));
}

export function inferTpMode(rule: ExitRuleSpec): ExitDistanceMode {
  if (rule.tpMode === 'atr' || rule.tpMode === 'pct' || rule.tpMode === 'none') {
    return rule.tpMode;
  }
  if (rule.tpAtrMult !== null && rule.tpAtrMult !== undefined) return 'atr';
  if (rule.tpPct !== null && rule.tpPct !== undefined) return 'pct';
  return 'none';
}

export function inferSlMode(rule: ExitRuleSpec): ExitDistanceMode {
  if (rule.slMode === 'atr' || rule.slMode === 'pct' || rule.slMode === 'none') {
    return rule.slMode;
  }
  if (rule.slAtrMult !== null && rule.slAtrMult !== undefined) return 'atr';
  if (rule.slPct !== null && rule.slPct !== undefined) return 'pct';
  return 'none';
}

/**
 * Strictly separates ATR-multiple vs Fixed-% TP/SL calculation.
 * Never mixes both via Math.min.
 */
export function resolveExitDistances(
  rule: ExitRuleSpec,
  fillPrice: number,
  entryAtr: number
): {
  tpDist: number | null;
  slDist: number | null;
  tpMode: ExitDistanceMode;
  slMode: ExitDistanceMode;
} {
  const tpMode = inferTpMode(rule);
  const slMode = inferSlMode(rule);

  let tpDist: number | null = null;
  if (tpMode === 'atr' && rule.tpAtrMult !== null && rule.tpAtrMult !== undefined && rule.tpAtrMult > 0) {
    tpDist = rule.tpAtrMult * entryAtr;
  } else if (tpMode === 'pct' && rule.tpPct !== null && rule.tpPct !== undefined && rule.tpPct > 0) {
    tpDist = (fillPrice * rule.tpPct) / 100;
  }

  let slDist: number | null = null;
  if (slMode === 'atr' && rule.slAtrMult !== null && rule.slAtrMult !== undefined && rule.slAtrMult > 0) {
    slDist = rule.slAtrMult * entryAtr;
  } else if (slMode === 'pct' && rule.slPct !== null && rule.slPct !== undefined && rule.slPct > 0) {
    slDist = (fillPrice * rule.slPct) / 100;
  }

  return { tpDist, slDist, tpMode, slMode };
}

function validateConditionNode(node: unknown, path: string, errors: string[], depth = 0): void {
  if (depth > 4) {
    errors.push(`${path}: عمق درخت شرط بیش از حد مجاز است`);
    return;
  }
  if (!node || typeof node !== 'object') {
    errors.push(`${path}: ساختار شرط نامعتبر است`);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (obj.type === 'leaf') {
    const feature = String(obj.feature ?? '') as FeatureId;
    if (!VALID_FEATURES.has(feature)) {
      errors.push(`${path}: ویژگی ناشناخته یا غیرمجاز "${feature}"`);
    }
    const op = String(obj.op ?? '') as CompareOp;
    if (!VALID_OPS.has(op)) {
      errors.push(`${path}: عملگر مقایسه نامعتبر "${op}"`);
    }
    const val = Number(obj.value);
    if (!Number.isFinite(val) || Math.abs(val) > 10_000) {
      errors.push(`${path}: مقدار آستانه عددی نامعتبر است`);
    }
    return;
  }
  if (obj.type === 'group') {
    if (obj.combinator !== 'all' && obj.combinator !== 'any') {
      errors.push(`${path}: ترکیب‌گر باید all یا any باشد`);
    }
    if (!Array.isArray(obj.conditions) || obj.conditions.length === 0 || obj.conditions.length > 8) {
      errors.push(`${path}: تعداد زیرشرط‌های گروه باید بین ۱ تا ۸ باشد`);
      return;
    }
    obj.conditions.forEach((child, idx) =>
      validateConditionNode(child, `${path}.conditions[${idx}]`, errors, depth + 1)
    );
    return;
  }
  errors.push(`${path}: نوع گره شرط باید leaf یا group باشد`);
}

function validateExitRule(exit: unknown, path: string, errors: string[]): void {
  if (!exit || typeof exit !== 'object') {
    errors.push(`${path}: قوانین خروج نامعتبر است`);
    return;
  }
  const e = exit as Record<string, unknown>;
  const checkOptRange = (key: string, min: number, max: number) => {
    const raw = e[key];
    if (raw === null || raw === undefined) return;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min || n > max) {
      errors.push(`${path}.${key}: باید بین ${min} تا ${max} باشد`);
    }
  };
  if (e.tpMode !== undefined && e.tpMode !== 'atr' && e.tpMode !== 'pct' && e.tpMode !== 'none') {
    errors.push(`${path}.tpMode نامعتبر است`);
  }
  if (e.slMode !== undefined && e.slMode !== 'atr' && e.slMode !== 'pct' && e.slMode !== 'none') {
    errors.push(`${path}.slMode نامعتبر است`);
  }
  checkOptRange('tpAtrMult', 0.25, 25);
  checkOptRange('slAtrMult', 0.25, 15);
  checkOptRange('tpPct', 0.1, 100);
  checkOptRange('slPct', 0.1, 50);
  checkOptRange('breakevenTriggerAtrMult', 0.2, 15);
  checkOptRange('breakevenOffsetAtrMult', -0.5, 3);
  checkOptRange('partialTpAtrMult', 0.25, 15);
  checkOptRange('partialTpClosePct', 10, 90);
  checkOptRange('trailingAtrMult', 0.35, 15);
  checkOptRange('trailingActivateAtrMult', 0, 15);
  checkOptRange('maxHoldBars', 1, 500);
  if (e.conditionalExit !== null && e.conditionalExit !== undefined) {
    validateConditionNode(e.conditionalExit, `${path}.conditionalExit`, errors, 0);
  }
  const hasAnyExit =
    e.tpAtrMult !== null ||
    e.slAtrMult !== null ||
    e.tpPct !== null ||
    e.slPct !== null ||
    e.trailingAtrMult !== null ||
    e.maxHoldBars !== null ||
    e.conditionalExit !== null;
  if (!hasAnyExit) {
    errors.push(`${path}: حداقل یک سازوکار خروج (TP/SL/Trailing/Time Stop/شرطی) الزامی است`);
  }
}

export function validateStrategySpec(raw: unknown): {
  valid: boolean;
  errors: string[];
  spec?: StrategySpec;
} {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, errors: ['StrategySpec باید یک شیء JSON معتبر باشد'] };
  }
  const s = raw as Record<string, unknown>;
  if (s.schemaVersion !== 1 && s.schemaVersion !== 2) errors.push('schemaVersion باید 1 یا 2 باشد');
  if (typeof s.name !== 'string' || s.name.trim().length < 2) errors.push('نام استراتژی الزامی است');
  if (s.directionMode !== 'both' && s.directionMode !== 'long_only' && s.directionMode !== 'short_only') {
    errors.push('directionMode باید both / long_only / short_only باشد');
  }
  const emaFast = Number(s.emaFastPeriod);
  const emaSlow = Number(s.emaSlowPeriod);
  const donchian = Number(s.donchianPeriod);
  const atrPeriod = Number(s.atrPeriod);
  if (!Number.isFinite(emaFast) || emaFast < 3 || emaFast > 80) errors.push('emaFastPeriod باید بین ۳ تا ۸۰ باشد');
  if (!Number.isFinite(emaSlow) || emaSlow <= emaFast || emaSlow > 200) {
    errors.push('emaSlowPeriod باید بزرگ‌تر از emaFastPeriod و حداکثر ۲۰۰ باشد');
  }
  if (!Number.isFinite(donchian) || donchian < 5 || donchian > 120) errors.push('donchianPeriod باید بین ۵ تا ۱۲۰ باشد');
  if (!Number.isFinite(atrPeriod) || atrPeriod < 5 || atrPeriod > 60) errors.push('atrPeriod باید بین ۵ تا ۶۰ باشد');
  if (!VALID_REGIME_GATES.has(s.regimeGate as RegimeGateMode)) errors.push('regimeGate نامعتبر است');

  if (s.noTradeFilter !== null && s.noTradeFilter !== undefined) {
    validateConditionNode(s.noTradeFilter, 'noTradeFilter', errors);
  }
  if (s.longSetup !== null && s.longSetup !== undefined) {
    validateConditionNode(s.longSetup, 'longSetup', errors);
  }
  if (s.shortSetup !== null && s.shortSetup !== undefined) {
    validateConditionNode(s.shortSetup, 'shortSetup', errors);
  }
  if (s.setupValidBars !== null && s.setupValidBars !== undefined) {
    const svb = Number(s.setupValidBars);
    if (!Number.isFinite(svb) || svb < 1 || svb > 48) {
      errors.push('setupValidBars باید بین ۱ تا ۴۸ کندل باشد');
    }
  }
  if (s.directionMode === 'both' || s.directionMode === 'long_only') {
    if (!s.longEntry) errors.push('شرط ورود Long در این حالت جهت الزامی است');
    else validateConditionNode(s.longEntry, 'longEntry', errors);
  }
  if (s.directionMode === 'both' || s.directionMode === 'short_only') {
    if (!s.shortEntry) errors.push('شرط ورود Short در این حالت جهت الزامی است');
    else validateConditionNode(s.shortEntry, 'shortEntry', errors);
  }

  validateExitRule(s.longExit, 'longExit', errors);
  validateExitRule(s.shortExit, 'shortExit', errors);

  if (s.regimeAdaptive && typeof s.regimeAdaptive === 'object') {
    const ra = s.regimeAdaptive as Record<string, unknown>;
    if (ra.trendLongExit) validateExitRule(ra.trendLongExit, 'regimeAdaptive.trendLongExit', errors);
    if (ra.trendShortExit) validateExitRule(ra.trendShortExit, 'regimeAdaptive.trendShortExit', errors);
    if (ra.rangeLongExit) validateExitRule(ra.rangeLongExit, 'regimeAdaptive.rangeLongExit', errors);
    if (ra.rangeShortExit) validateExitRule(ra.rangeShortExit, 'regimeAdaptive.rangeShortExit', errors);
  }

  const sz = s.sizing as Record<string, unknown> | undefined;
  if (!sz || typeof sz !== 'object') {
    errors.push('تنظیمات sizing الزامی است');
  } else {
    if (sz.mode !== 'fixed_equity_pct' && sz.mode !== 'atr_risk_pct') {
      errors.push('sizing.mode باید fixed_equity_pct یا atr_risk_pct باشد');
    }
    const fixedPct = Number(sz.fixedSizePct);
    const riskPct = Number(sz.riskPerTradePct);
    const maxPct = Number(sz.maxNotionalPct);
    const cooldown = Number(sz.cooldownBars);
    if (!Number.isFinite(fixedPct) || fixedPct <= 0 || fixedPct > 200) errors.push('fixedSizePct نامعتبر است');
    if (!Number.isFinite(riskPct) || riskPct <= 0 || riskPct > 10) errors.push('riskPerTradePct باید بین ۰ تا ۱۰ باشد');
    if (!Number.isFinite(maxPct) || maxPct <= 0 || maxPct > 300) errors.push('maxNotionalPct نامعتبر است');
    if (!Number.isFinite(cooldown) || cooldown < 0 || cooldown > 100) errors.push('cooldownBars نامعتبر است');
  }

  const fee = Number(s.feeBpsPerSide);
  const slip = Number(s.slippageBpsPerSide);
  if (!Number.isFinite(fee) || fee < 0 || fee > 100) errors.push('feeBpsPerSide نامعتبر است');
  if (!Number.isFinite(slip) || slip < 0 || slip > 100) errors.push('slippageBpsPerSide نامعتبر است');

  if (errors.length > 0) return { valid: false, errors };
  return { valid: true, errors: [], spec: raw as StrategySpec };
}

function evalLeaf(leaf: ConditionLeaf, fm: FeatureMatrix, t: number): boolean {
  const series = fm.values[leaf.feature];
  const cur = series[t];
  if (cur === null || !Number.isFinite(cur)) return false;
  switch (leaf.op) {
    case 'gt':
      return cur > leaf.value;
    case 'gte':
      return cur >= leaf.value;
    case 'lt':
      return cur < leaf.value;
    case 'lte':
      return cur <= leaf.value;
    case 'cross_above': {
      if (t < 1) return false;
      const prev = series[t - 1];
      if (prev === null || !Number.isFinite(prev)) return false;
      return prev <= leaf.value && cur > leaf.value;
    }
    case 'cross_below': {
      if (t < 1) return false;
      const prev = series[t - 1];
      if (prev === null || !Number.isFinite(prev)) return false;
      return prev >= leaf.value && cur < leaf.value;
    }
    default:
      return false;
  }
}

export function evalCondition(node: ConditionNode | null | undefined, fm: FeatureMatrix, t: number): boolean {
  if (!node) return false;
  if (node.type === 'leaf') return evalLeaf(node, fm, t);
  if (node.combinator === 'all') {
    return node.conditions.every((c) => evalCondition(c, fm, t));
  }
  return node.conditions.some((c) => evalCondition(c, fm, t));
}

function passesRegimeGate(gate: RegimeGateMode, fm: FeatureMatrix, t: number): boolean {
  switch (gate) {
    case 'any':
      return true;
    case 'trending': {
      const er = fm.values.pathEfficiency24[t];
      return er !== null && er >= 0.30;
    }
    case 'ranging': {
      const er = fm.values.pathEfficiency24[t];
      return er !== null && er <= 0.32;
    }
    case 'low_vol':
      return fm.volRegime[t] === 'low';
    case 'high_vol':
      return fm.volRegime[t] === 'high';
    case 'mid_or_high_vol':
      return fm.volRegime[t] === 'mid' || fm.volRegime[t] === 'high';
    default:
      return true;
  }
}

function pickActiveExitRule(
  spec: StrategySpec,
  direction: 'long' | 'short',
  fm: FeatureMatrix,
  signalBarIdx: number
): ExitRuleSpec {
  const fallback = direction === 'long' ? spec.longExit : spec.shortExit;
  const ra = spec.regimeAdaptive;
  if (!ra?.enabled) return fallback;
  const thr = ra.trendThreshold ?? 0.30;
  const metricVal =
    ra.trendMetric === 'regimeTrendScore'
      ? Math.abs(fm.values.regimeTrendScore[signalBarIdx] ?? 0)
      : (fm.values.pathEfficiency24[signalBarIdx] ?? 0);
  const isTrending = metricVal >= thr;
  if (direction === 'long') {
    return (isTrending ? ra.trendLongExit : ra.rangeLongExit) ?? fallback;
  }
  return (isTrending ? ra.trendShortExit : ra.rangeShortExit) ?? fallback;
}

export interface BacktestSpecResult {
  blockedReason: string | null;
  initialCapital: number;
  finalEquity: number;
  totalCostsPaid: number;
  trades: DiscoveryTrade[];
  equityCurve: DiscoveryEquityPoint[];
  ambiguousBarsCount: number;
  dataTier: DatasetDataTier;
  htfSegments: StrategyKeyLevelSegment[];
}

/**
 * Strictly causal deterministic backtest runner for declarative StrategySpec blueprints.
 * - Evaluates setups and triggers on CLOSED bar `t`.
 * - Resolves TP/SL strictly per explicit tpMode/slMode (`atr` vs `pct` vs `none`).
 * - Supports partial TP, breakeven stop move, trailing stop, time stop, and regime-adaptive exits.
 * - Executes entries and conditional exits on NEXT bar open `t + 1` (with adverse slippage).
 * - Resolves ambiguous same-bar TP/SL touches conservatively as SL.
 */
export function backtestStrategySpec(input: {
  candles: Candle[];
  spec: StrategySpec;
  dataTier: DatasetDataTier;
  timeframe?: TimeframeId;
  initialCapital?: number;
  costMultiplier?: number;
  precomputedMatrix?: FeatureMatrix;
}): BacktestSpecResult {
  const { spec, dataTier } = input;
  const initialCapital = input.initialCapital ?? 10_000;
  const costMult = input.costMultiplier ?? 1;

  // Hard guard: strictly refuse to run orderflow-native specs on non-native datasets!
  const needsOrderflow = specRequiresNativeOrderflow(spec);
  if (needsOrderflow && dataTier !== 'orderflow_native') {
    return {
      blockedReason:
        'این کاندید از ویژگی‌های جریان سفارش بومی (Taker Imbalance / Orderflow Absorption) استفاده می‌کند و روی داده ohlcv_only مسدود است (جایگزینی با CLV مجاز نیست).',
      initialCapital,
      finalEquity: initialCapital,
      totalCostsPaid: 0,
      trades: [],
      equityCurve: [],
      ambiguousBarsCount: 0,
      dataTier,
      htfSegments: [],
    };
  }

  // Only closed bars
  const candles = input.candles.filter((c) => c.status !== 'forming');
  const n = candles.length;
  if (n < 60) {
    return {
      blockedReason: null,
      initialCapital,
      finalEquity: initialCapital,
      totalCostsPaid: 0,
      trades: [],
      equityCurve: [],
      ambiguousBarsCount: 0,
      dataTier,
      htfSegments: [],
    };
  }

  const fm =
    input.precomputedMatrix && input.precomputedMatrix.length === n
      ? input.precomputedMatrix
      : buildFeatureMatrix(candles, {
          emaFastPeriod: spec.emaFastPeriod,
          emaSlowPeriod: spec.emaSlowPeriod,
          donchianPeriod: spec.donchianPeriod,
          atrPeriod: spec.atrPeriod,
          dataTier,
          timeframe: input.timeframe ?? '5m',
          htfConfig: spec.htfConfig ?? null,
        });

  if (needsOrderflow && !fm.hasNativeOrderflow) {
    return {
      blockedReason:
        'پوشش فیلدهای بومی takerBuyQuoteVolume/quoteVolume در این بازه کافی نیست (حداقل ۵۰٪ کندل‌ها الزامی است).',
      initialCapital,
      finalEquity: initialCapital,
      totalCostsPaid: 0,
      trades: [],
      equityCurve: [],
      ambiguousBarsCount: 0,
      dataTier,
      htfSegments: fm.htfSegments,
    };
  }

  const feeRate = Math.max(0, (spec.feeBpsPerSide * costMult) / 10_000);
  const slipRate = Math.max(0, (spec.slippageBpsPerSide * costMult) / 10_000);

  let equity = initialCapital;
  let peakEquity = initialCapital;
  let totalCostsPaid = 0;
  let ambiguousBarsCount = 0;
  let lastExitBarIdx = -9999;
  const tradesByUtcDay = new Map<number, number>();
  const trades: DiscoveryTrade[] = [];
  const equityCurve: DiscoveryEquityPoint[] = [];

  interface OpenPos {
    direction: 'long' | 'short';
    signalBarIdx: number;
    entryBarIdx: number;
    signalTimeMs: number;
    entryTimeMs: number;
    entryPrice: number;
    initialQty: number;
    remainingQty: number;
    notionalValue: number;
    entryFee: number;
    realizedPartialGross: number;
    realizedPartialExitFee: number;
    partialTaken: boolean;
    partialPrice: number | null;
    partialCloseFraction: number;
    breakevenMoved: boolean;
    entryAtr: number;
    slPrice: number | null;
    tpPrice: number | null;
    activeRule: ExitRuleSpec;
    initialRiskPerUnit: number | null;
    bestPrice: number;
    trailingActive: boolean;
    entryRegime: 'low_vol' | 'mid_vol' | 'high_vol';
    entrySession: '00-08' | '08-16' | '16-24';
  }

  let pos: OpenPos | null = null;
  let pendingEntry: { direction: 'long' | 'short'; signalBarIdx: number } | null = null;
  let pendingExitReason: DiscoveryTrade['exitReason'] | null = null;
  let longSetupArmedUntil = -1;
  let shortSetupArmedUntil = -1;

  const closePosition = (
    exitBarIdx: number,
    rawExitPrice: number,
    exitReason: DiscoveryTrade['exitReason'],
    ambiguousBar = false
  ) => {
    if (!pos) return;
    const fillPrice =
      pos.direction === 'long'
        ? rawExitPrice * (1 - slipRate)
        : rawExitPrice * (1 + slipRate);
    const exitNotional = fillPrice * pos.remainingQty;
    const remainingExitFee = exitNotional * feeRate;
    const remainingGross =
      pos.direction === 'long'
        ? (fillPrice - pos.entryPrice) * pos.remainingQty
        : (pos.entryPrice - fillPrice) * pos.remainingQty;

    const grossPnl = pos.realizedPartialGross + remainingGross;
    const costPaid = pos.entryFee + pos.realizedPartialExitFee + remainingExitFee;
    const netPnl = grossPnl - costPaid;
    const equityBefore = equity;
    equity += netPnl;
    totalCostsPaid += costPaid;
    if (ambiguousBar) ambiguousBarsCount++;

    const denomRisk =
      pos.initialRiskPerUnit && pos.initialRiskPerUnit > 0
        ? pos.initialRiskPerUnit * pos.initialQty
        : null;
    const rMult = denomRisk !== null ? netPnl / denomRisk : null;

    trades.push({
      id: `dt_${trades.length + 1}_${pos.entryBarIdx}`,
      direction: pos.direction,
      signalBarIdx: pos.signalBarIdx,
      entryBarIdx: pos.entryBarIdx,
      exitBarIdx,
      signalTimeMs: pos.signalTimeMs,
      entryTimeMs: pos.entryTimeMs,
      exitTimeMs: candles[exitBarIdx].closeTime,
      entryPrice: pos.entryPrice,
      exitPrice: fillPrice,
      qty: pos.initialQty,
      notionalValue: pos.notionalValue,
      slPrice: pos.slPrice,
      tpPrice: pos.tpPrice,
      exitReason,
      grossPnl,
      costPaid,
      netPnl,
      netReturnPctOnEquity: equityBefore > 0 ? (netPnl / equityBefore) * 100 : 0,
      rMultiple: rMult !== null && Number.isFinite(rMult) ? rMult : null,
      holdingBars: Math.max(1, exitBarIdx - pos.entryBarIdx),
      ambiguousBar,
      entryRegime: pos.entryRegime,
      entrySession: pos.entrySession,
    });

    lastExitBarIdx = exitBarIdx;
    pos = null;
  };

  const openPositionAtBar = (
    barIdx: number,
    direction: 'long' | 'short',
    signalBarIdx: number
  ): OpenPos | null => {
    if (equity <= initialCapital * 0.05) return null; // ruined account guard
    const c = candles[barIdx];
    const entryAtr = fm.atr[signalBarIdx] ?? c.open * 0.008;
    const fillPrice =
      direction === 'long' ? c.open * (1 + slipRate) : c.open * (1 - slipRate);
    if (!Number.isFinite(fillPrice) || fillPrice <= 0) return null;

    const activeRule = pickActiveExitRule(spec, direction, fm, signalBarIdx);
    const { slDist, tpDist } = resolveExitDistances(activeRule, fillPrice, entryAtr);

    // Sizing
    const maxNotional = (equity * spec.sizing.maxNotionalPct) / 100;
    let notional = (equity * spec.sizing.fixedSizePct) / 100;
    if (spec.sizing.mode === 'atr_risk_pct' && slDist && slDist > 0) {
      const riskAmount = (equity * spec.sizing.riskPerTradePct) / 100;
      const units = riskAmount / slDist;
      notional = Math.min(maxNotional, units * fillPrice);
    } else {
      notional = Math.min(maxNotional, notional);
    }
    if (!Number.isFinite(notional) || notional <= 0) return null;

    const qty = notional / fillPrice;
    const entryFee = notional * feeRate;
    const slPrice =
      slDist !== null && slDist > 0
        ? direction === 'long'
          ? fillPrice - slDist
          : fillPrice + slDist
        : null;
    const tpPrice =
      tpDist !== null && tpDist > 0
        ? direction === 'long'
          ? fillPrice + tpDist
          : fillPrice - tpDist
        : null;

    let partialPrice: number | null = null;
    let partialCloseFraction = 0;
    if (
      activeRule.partialTpAtrMult &&
      activeRule.partialTpAtrMult > 0 &&
      activeRule.partialTpClosePct &&
      activeRule.partialTpClosePct > 0
    ) {
      const pDist = activeRule.partialTpAtrMult * entryAtr;
      if (tpDist === null || pDist < tpDist * 0.92) {
        partialPrice = direction === 'long' ? fillPrice + pDist : fillPrice - pDist;
        partialCloseFraction = Math.min(0.85, Math.max(0.1, activeRule.partialTpClosePct / 100));
      }
    }

    const dayKey = Math.floor(c.openTime / 86_400_000);
    tradesByUtcDay.set(dayKey, (tradesByUtcDay.get(dayKey) ?? 0) + 1);

    const rawRegime = fm.volRegime[signalBarIdx];
    const mappedRegime: 'low_vol' | 'mid_vol' | 'high_vol' =
      rawRegime === 'low' ? 'low_vol' : rawRegime === 'high' ? 'high_vol' : 'mid_vol';

    return {
      direction,
      signalBarIdx,
      entryBarIdx: barIdx,
      signalTimeMs: candles[signalBarIdx].closeTime,
      entryTimeMs: c.openTime,
      entryPrice: fillPrice,
      initialQty: qty,
      remainingQty: qty,
      notionalValue: notional,
      entryFee,
      realizedPartialGross: 0,
      realizedPartialExitFee: 0,
      partialTaken: false,
      partialPrice,
      partialCloseFraction,
      breakevenMoved: false,
      entryAtr,
      slPrice,
      tpPrice,
      activeRule,
      initialRiskPerUnit: slDist !== null && slDist > 0 ? slDist : entryAtr,
      bestPrice: fillPrice,
      trailingActive: false,
      entryRegime: mappedRegime,
      entrySession: fm.session[signalBarIdx],
    };
  };

  for (let t = 0; t < n; t++) {
    const c = candles[t];

    // 1. Execute queued exits at bar open
    if (pos && pendingExitReason) {
      closePosition(t, c.open, pendingExitReason, false);
      pendingExitReason = null;
    }

    // 2. Execute queued entries at bar open
    if (pendingEntry) {
      if (!pos) {
        pos = openPositionAtBar(t, pendingEntry.direction, pendingEntry.signalBarIdx);
      } else if (spec.sizing.allowReverse && pos.direction !== pendingEntry.direction) {
        closePosition(t, c.open, 'reversed', false);
        pos = openPositionAtBar(t, pendingEntry.direction, pendingEntry.signalBarIdx);
      }
      pendingEntry = null;
    }

    // 3. Intra-bar SL/Partial/TP/Breakeven/Trailing evaluation on existing position
    if (pos) {
      const rule = pos.activeRule;
      let hitSl = false;
      let hitTp = false;
      const slExitPrice = pos.slPrice;

      if (pos.direction === 'long') {
        if (pos.slPrice !== null && c.low <= pos.slPrice) hitSl = true;
        if (pos.tpPrice !== null && c.high >= pos.tpPrice) hitTp = true;
      } else {
        if (pos.slPrice !== null && c.high >= pos.slPrice) hitSl = true;
        if (pos.tpPrice !== null && c.low <= pos.tpPrice) hitTp = true;
      }

      if (hitSl && hitTp && slExitPrice !== null) {
        // Conservative ambiguous resolution -> SL first
        closePosition(t, slExitPrice, pos.trailingActive ? 'trailing_sl' : 'sl', true);
      } else if (hitSl && slExitPrice !== null) {
        closePosition(t, slExitPrice, pos.trailingActive ? 'trailing_sl' : 'sl', false);
      } else {
        // Check Partial TP cleanly if SL wasn't hit
        if (!pos.partialTaken && pos.partialPrice !== null && pos.partialCloseFraction > 0) {
          const hitPartial =
            pos.direction === 'long' ? c.high >= pos.partialPrice : c.low <= pos.partialPrice;
          if (hitPartial) {
            const fillPartial =
              pos.direction === 'long'
                ? pos.partialPrice * (1 - slipRate)
                : pos.partialPrice * (1 + slipRate);
            const closeQty = pos.remainingQty * pos.partialCloseFraction;
            pos.realizedPartialGross +=
              pos.direction === 'long'
                ? (fillPartial - pos.entryPrice) * closeQty
                : (pos.entryPrice - fillPartial) * closeQty;
            pos.realizedPartialExitFee += fillPartial * closeQty * feeRate;
            pos.remainingQty -= closeQty;
            pos.partialTaken = true;
          }
        }

        if (hitTp && pos.tpPrice !== null) {
          closePosition(t, pos.tpPrice, 'tp', false);
        } else {
          // Track favorable extreme strictly for next-bar Breakeven / Trailing SL
          if (pos.direction === 'long') {
            if (c.high > pos.bestPrice) pos.bestPrice = c.high;
          } else {
            if (c.low < pos.bestPrice) pos.bestPrice = c.low;
          }

          // Breakeven transfer
          if (
            !pos.breakevenMoved &&
            rule.breakevenTriggerAtrMult !== null &&
            rule.breakevenTriggerAtrMult !== undefined &&
            rule.breakevenTriggerAtrMult > 0
          ) {
            const trigDist = rule.breakevenTriggerAtrMult * pos.entryAtr;
            const offsetDist = (rule.breakevenOffsetAtrMult ?? 0.05) * pos.entryAtr;
            if (pos.direction === 'long' && pos.bestPrice - pos.entryPrice >= trigDist) {
              const beSl = pos.entryPrice + offsetDist;
              if (pos.slPrice === null || beSl > pos.slPrice) {
                pos.slPrice = beSl;
              }
              pos.breakevenMoved = true;
            } else if (pos.direction === 'short' && pos.entryPrice - pos.bestPrice >= trigDist) {
              const beSl = pos.entryPrice - offsetDist;
              if (pos.slPrice === null || beSl < pos.slPrice) {
                pos.slPrice = beSl;
              }
              pos.breakevenMoved = true;
            }
          }

          // Trailing stop update strictly AFTER checking current bar's prior SL
          if (rule.trailingAtrMult !== null && rule.trailingAtrMult !== undefined) {
            const activateDist = (rule.trailingActivateAtrMult ?? 0) * pos.entryAtr;
            if (pos.direction === 'long') {
              if (pos.bestPrice - pos.entryPrice >= activateDist) {
                const candSl = pos.bestPrice - rule.trailingAtrMult * pos.entryAtr;
                if (pos.slPrice === null || candSl > pos.slPrice) {
                  pos.slPrice = candSl;
                  pos.trailingActive = true;
                }
              }
            } else {
              if (pos.entryPrice - pos.bestPrice >= activateDist) {
                const candSl = pos.bestPrice + rule.trailingAtrMult * pos.entryAtr;
                if (pos.slPrice === null || candSl < pos.slPrice) {
                  pos.slPrice = candSl;
                  pos.trailingActive = true;
                }
              }
            }
          }
        }
      }
    }

    // 4. Mark-to-market equity snapshot
    let mtmEquity = equity;
    if (pos) {
      const unreal =
        pos.direction === 'long'
          ? (c.close - pos.entryPrice) * pos.remainingQty
          : (pos.entryPrice - c.close) * pos.remainingQty;
      mtmEquity = equity + pos.realizedPartialGross + unreal - pos.entryFee - pos.realizedPartialExitFee;
    }
    if (mtmEquity > peakEquity) peakEquity = mtmEquity;
    const ddPct = peakEquity > 0 ? ((peakEquity - mtmEquity) / peakEquity) * 100 : 0;
    if (t % Math.max(1, Math.floor(n / 220)) === 0 || t === n - 1) {
      equityCurve.push({
        timeMs: c.closeTime,
        barIdx: t,
        equity: mtmEquity,
        drawdownPct: Math.max(0, ddPct),
      });
    }

    // 5. Evaluate CLOSED bar `t` setups & triggers for execution at `t + 1` open
    if (t >= n - 1) continue;

    if (spec.longSetup) {
      if (evalCondition(spec.longSetup, fm, t)) {
        longSetupArmedUntil = t + Math.max(1, spec.setupValidBars ?? 4);
      }
    }
    if (spec.shortSetup) {
      if (evalCondition(spec.shortSetup, fm, t)) {
        shortSetupArmedUntil = t + Math.max(1, spec.setupValidBars ?? 4);
      }
    }

    if (pos) {
      const rule = pos.activeRule;
      const barsHeld = t - pos.entryBarIdx + 1;
      if (rule.maxHoldBars !== null && rule.maxHoldBars !== undefined && barsHeld >= rule.maxHoldBars) {
        pendingExitReason = 'time_stop';
      } else if (rule.conditionalExit && evalCondition(rule.conditionalExit, fm, t)) {
        pendingExitReason = 'conditional_exit';
      }
    }

    const blockedByNoTrade = spec.noTradeFilter ? evalCondition(spec.noTradeFilter, fm, t) : false;
    const regimeOk = passesRegimeGate(spec.regimeGate, fm, t);
    const cooldownOk = t - lastExitBarIdx >= spec.sizing.cooldownBars;
    const dayKey = Math.floor(candles[t + 1].openTime / 86_400_000);
    const dailyOk =
      spec.sizing.maxDailyTrades === null ||
      (tradesByUtcDay.get(dayKey) ?? 0) < spec.sizing.maxDailyTrades;

    if (!blockedByNoTrade && regimeOk && cooldownOk && dailyOk && (!pos || spec.sizing.allowReverse)) {
      const longSetupOk = !spec.longSetup || t <= longSetupArmedUntil;
      const shortSetupOk = !spec.shortSetup || t <= shortSetupArmedUntil;

      const longSig =
        longSetupOk &&
        (spec.directionMode === 'both' || spec.directionMode === 'long_only') &&
        spec.longEntry !== null &&
        evalCondition(spec.longEntry, fm, t);
      const shortSig =
        shortSetupOk &&
        (spec.directionMode === 'both' || spec.directionMode === 'short_only') &&
        spec.shortEntry !== null &&
        evalCondition(spec.shortEntry, fm, t);

      if (longSig && !shortSig) {
        pendingEntry = { direction: 'long', signalBarIdx: t };
        longSetupArmedUntil = -1;
      } else if (shortSig && !longSig) {
        pendingEntry = { direction: 'short', signalBarIdx: t };
        shortSetupArmedUntil = -1;
      }
    }
  }

  // Close open position at end of data
  if (pos) {
    closePosition(n - 1, candles[n - 1].close, 'end_of_data', false);
    if (equityCurve.length > 0) {
      equityCurve[equityCurve.length - 1].equity = equity;
    }
  }

  return {
    blockedReason: null,
    initialCapital,
    finalEquity: equity,
    totalCostsPaid,
    trades,
    equityCurve,
    ambiguousBarsCount,
    dataTier,
    htfSegments: fm.htfSegments,
  };
}

// ============================================================
// Human-Readable Persian Explanation Helpers
// ============================================================

const OP_LABELS_FA: Record<CompareOp, string> = {
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  cross_above: 'عبور رو به بالا از',
  cross_below: 'عبور رو به پایین از',
};

export function describeConditionFa(node: ConditionNode | null | undefined): string {
  if (!node) return '—';
  if (node.type === 'leaf') {
    const label = FEATURE_CATALOG[node.feature]?.labelFa ?? node.feature;
    const valStr = Number.isInteger(node.value) ? String(node.value) : node.value.toFixed(2);
    return `${label} ${OP_LABELS_FA[node.op]} ${valStr}`;
  }
  const sep = node.combinator === 'all' ? ' و ' : ' یا ';
  const inner = node.conditions.map((c) => describeConditionFa(c)).join(sep);
  return node.conditions.length > 1 ? `(${inner})` : inner;
}

export function describeExitFa(exit: ExitRuleSpec): string {
  const parts: string[] = [];
  const tpMode = inferTpMode(exit);
  const slMode = inferSlMode(exit);
  if (tpMode === 'atr' && exit.tpAtrMult !== null) parts.push(`TP = ${exit.tpAtrMult.toFixed(2)}×ATR`);
  else if (tpMode === 'pct' && exit.tpPct !== null) parts.push(`TP = ${exit.tpPct.toFixed(2)}%`);
  if (slMode === 'atr' && exit.slAtrMult !== null) parts.push(`SL = ${exit.slAtrMult.toFixed(2)}×ATR`);
  else if (slMode === 'pct' && exit.slPct !== null) parts.push(`SL = ${exit.slPct.toFixed(2)}%`);
  if (exit.partialTpAtrMult && exit.partialTpClosePct) {
    parts.push(`Partial TP = ${exit.partialTpClosePct}% @ ${exit.partialTpAtrMult.toFixed(2)}×ATR`);
  }
  if (exit.breakevenTriggerAtrMult) {
    parts.push(`BE @ ${exit.breakevenTriggerAtrMult.toFixed(2)}×ATR`);
  }
  if (exit.trailingAtrMult !== null && exit.trailingAtrMult !== undefined) {
    parts.push(`Trailing = ${exit.trailingAtrMult.toFixed(2)}×ATR`);
  }
  if (exit.maxHoldBars !== null && exit.maxHoldBars !== undefined) {
    parts.push(`Time Stop = ${exit.maxHoldBars} کندل`);
  }
  if (exit.conditionalExit) parts.push(`خروج شرطی: ${describeConditionFa(exit.conditionalExit)}`);
  return parts.length > 0 ? parts.join(' | ') : '—';
}

export const REGIME_GATE_LABELS_FA: Record<RegimeGateMode, string> = {
  any: 'همه رژیم‌ها',
  trending: 'رونددار (ER≥0.30)',
  ranging: 'رنج و خنثی (ER≤0.32)',
  low_vol: 'نوسان پایین',
  high_vol: 'نوسان بالا',
  mid_or_high_vol: 'نوسان متوسط تا بالا',
};

export function describeStrategySpecFa(spec: StrategySpec): {
  regimeLabel: string;
  noTradeText: string;
  longSetupText: string;
  shortSetupText: string;
  longEntryText: string;
  shortEntryText: string;
  longExitText: string;
  shortExitText: string;
  sizingText: string;
} {
  return {
    regimeLabel: REGIME_GATE_LABELS_FA[spec.regimeGate] ?? spec.regimeGate,
    noTradeText: spec.noTradeFilter ? describeConditionFa(spec.noTradeFilter) : 'بدون فیلتر عدم معامله',
    longSetupText: spec.longSetup ? `${describeConditionFa(spec.longSetup)} (معتبر تا ${spec.setupValidBars ?? 4} کندل)` : 'مستقیم (بدون فاز Setup جدا)',
    shortSetupText: spec.shortSetup ? `${describeConditionFa(spec.shortSetup)} (معتبر تا ${spec.setupValidBars ?? 4} کندل)` : 'مستقیم (بدون فاز Setup جدا)',
    longEntryText:
      spec.directionMode === 'short_only' ? 'غیرفعال (فقط Short)' : describeConditionFa(spec.longEntry),
    shortEntryText:
      spec.directionMode === 'long_only' ? 'غیرفعال (فقط Long)' : describeConditionFa(spec.shortEntry),
    longExitText: spec.directionMode === 'short_only' ? '—' : describeExitFa(spec.longExit),
    shortExitText: spec.directionMode === 'long_only' ? '—' : describeExitFa(spec.shortExit),
    sizingText:
      spec.sizing.mode === 'atr_risk_pct'
        ? `ریسک ثابت ${spec.sizing.riskPerTradePct}% سرمایه بر مبنای SL (سقف اهرم/اندازه ${spec.sizing.maxNotionalPct}%)`
        : `${spec.sizing.fixedSizePct}% سرمایه در هر معامله (کول‌داون ${spec.sizing.cooldownBars} کندل)`,
  };
}

/**
 * Converts a candidate's trades and optional causal HTF key levels into a StrategyOverlayDataset compatible with ChartWorkspace.
 */
export function buildCandidateChartOverlay(input: {
  candidateId: string;
  candidateName: string;
  symbol: string;
  timeframe: TimeframeId;
  trades: DiscoveryTrade[];
  htfSegments?: StrategyKeyLevelSegment[];
}): StrategyOverlayDataset {
  return {
    strategyId: `discovery_${input.candidateId}`,
    strategyName: `[کشف] ${input.candidateName}`,
    color: '#a855f7',
    visible: true,
    visibility: {
      showTrends: false,
      showDecisionCandles: false,
      showPositions: true,
      showTpSl: true,
      showKeyLevels: Boolean(input.htfSegments && input.htfSegments.length > 0),
    },
    keyLevels: input.htfSegments,
    signals: input.trades.map((tr) => ({
      id: `sig_${tr.id}`,
      strategyId: `discovery_${input.candidateId}`,
      strategyName: input.candidateName,
      symbol: input.symbol,
      sourceTimeframe: input.timeframe,
      direction: tr.direction,
      signalTimeMs: tr.signalTimeMs,
      signalPrice: tr.entryPrice,
      executionFillPrice: tr.entryPrice,
      tpPrice: tr.tpPrice ?? undefined,
      slPrice: tr.slPrice ?? undefined,
      label: tr.direction === 'long' ? 'L' : 'S',
    })),
    trades: input.trades.map((tr) => ({
      id: tr.id,
      strategyId: `discovery_${input.candidateId}`,
      strategyName: input.candidateName,
      symbol: input.symbol,
      sourceTimeframe: input.timeframe,
      direction: tr.direction,
      signalTimeMs: tr.signalTimeMs,
      entryTimeMs: tr.entryTimeMs,
      entryPrice: tr.entryPrice,
      exitTimeMs: tr.exitTimeMs,
      exitPrice: tr.exitPrice,
      takeProfit: tr.tpPrice ?? undefined,
      stopLoss: tr.slPrice ?? undefined,
      status:
        tr.exitReason === 'tp'
          ? 'closed_tp'
          : tr.exitReason === 'sl' || tr.exitReason === 'trailing_sl'
          ? 'closed_sl'
          : tr.exitReason === 'reversed'
          ? 'closed_reversed'
          : 'closed_aux',
      pnlPercent: tr.netReturnPctOnEquity,
      pnlValue: tr.netPnl,
      qty: tr.qty,
      exitReason:
        tr.exitReason === 'tp'
          ? 'tp'
          : tr.exitReason === 'sl' || tr.exitReason === 'trailing_sl'
          ? 'sl'
          : tr.exitReason === 'reversed'
          ? 'reversed_by_cycle'
          : 'aux_fake_breakout',
    })),
  };
}
