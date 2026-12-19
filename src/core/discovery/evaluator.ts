import type { Candle, DatasetDataTier, StrategyOverlayDataset, TimeframeId } from '../../types/market';
import type {
  CompareOp,
  ConditionLeaf,
  ConditionNode,
  DiscoveryEquityPoint,
  DiscoveryTrade,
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
  collectReferencedFeatures(spec.longEntry, set);
  collectReferencedFeatures(spec.shortEntry, set);
  collectReferencedFeatures(spec.longExit?.conditionalExit, set);
  collectReferencedFeatures(spec.shortExit?.conditionalExit, set);
  return Array.from(set);
}

export function specRequiresNativeOrderflow(spec: StrategySpec): boolean {
  return getSpecReferencedFeatures(spec).some((f) => ORDERFLOW_NATIVE_FEATURES.has(f));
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
  checkOptRange('tpAtrMult', 0.3, 25);
  checkOptRange('slAtrMult', 0.3, 15);
  checkOptRange('tpPct', 0.1, 100);
  checkOptRange('slPct', 0.1, 50);
  checkOptRange('trailingAtrMult', 0.4, 15);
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
  if (s.schemaVersion !== 1) errors.push('schemaVersion باید 1 باشد');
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

export function evalCondition(node: ConditionNode | null, fm: FeatureMatrix, t: number): boolean {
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

export interface BacktestSpecResult {
  blockedReason: string | null;
  initialCapital: number;
  finalEquity: number;
  totalCostsPaid: number;
  trades: DiscoveryTrade[];
  equityCurve: DiscoveryEquityPoint[];
  ambiguousBarsCount: number;
  dataTier: DatasetDataTier;
}

/**
 * Strictly causal deterministic backtest runner for declarative StrategySpec blueprints.
 * - Evaluates signals on CLOSED bar `t`.
 * - Executes entries and conditional exits on NEXT bar open `t + 1` (with adverse slippage).
 * - Resolves ambiguous same-bar TP/SL touches conservatively as SL.
 * - Never executes arbitrary code / eval.
 */
export function backtestStrategySpec(input: {
  candles: Candle[];
  spec: StrategySpec;
  dataTier: DatasetDataTier;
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
        'این کاندید از ویژگی‌های جریان سفارش بومی (Taker Imbalance) استفاده می‌کند و روی داده ohlcv_only مسدود است (جایگزینی با CLV مجاز نیست).',
      initialCapital,
      finalEquity: initialCapital,
      totalCostsPaid: 0,
      trades: [],
      equityCurve: [],
      ambiguousBarsCount: 0,
      dataTier,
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
    qty: number;
    notionalValue: number;
    entryFee: number;
    entryAtr: number;
    slPrice: number | null;
    tpPrice: number | null;
    initialRiskPerUnit: number | null;
    bestPrice: number;
    trailingActive: boolean;
    entryRegime: 'low_vol' | 'mid_vol' | 'high_vol';
    entrySession: '00-08' | '08-16' | '16-24';
  }

  let pos: OpenPos | null = null;
  let pendingEntry: { direction: 'long' | 'short'; signalBarIdx: number } | null = null;
  let pendingExitReason: DiscoveryTrade['exitReason'] | null = null;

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
    const exitNotional = fillPrice * pos.qty;
    const exitFee = exitNotional * feeRate;
    const grossPnl =
      pos.direction === 'long'
        ? (fillPrice - pos.entryPrice) * pos.qty
        : (pos.entryPrice - fillPrice) * pos.qty;
    const costPaid = pos.entryFee + exitFee;
    const netPnl = grossPnl - costPaid;
    const equityBefore = equity;
    equity += netPnl;
    totalCostsPaid += costPaid;
    if (ambiguousBar) ambiguousBarsCount++;

    const rMult =
      pos.initialRiskPerUnit && pos.initialRiskPerUnit > 0
        ? (pos.direction === 'long' ? fillPrice - pos.entryPrice : pos.entryPrice - fillPrice) /
            pos.initialRiskPerUnit -
          costPaid / (pos.initialRiskPerUnit * pos.qty)
        : null;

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
      qty: pos.qty,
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

    const exitRule: ExitRuleSpec = direction === 'long' ? spec.longExit : spec.shortExit;

    // Resolve SL & TP distances
    let slDist: number | null = null;
    if (exitRule.slAtrMult !== null) slDist = exitRule.slAtrMult * entryAtr;
    if (exitRule.slPct !== null) {
      const dPct = (fillPrice * exitRule.slPct) / 100;
      slDist = slDist === null ? dPct : Math.min(slDist, dPct);
    }

    let tpDist: number | null = null;
    if (exitRule.tpAtrMult !== null) tpDist = exitRule.tpAtrMult * entryAtr;
    if (exitRule.tpPct !== null) {
      const dPct = (fillPrice * exitRule.tpPct) / 100;
      tpDist = tpDist === null ? dPct : Math.min(tpDist, dPct);
    }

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
      qty,
      notionalValue: notional,
      entryFee,
      entryAtr,
      slPrice,
      tpPrice,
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

    // 3. Intra-bar SL/TP/Trailing evaluation on existing position
    if (pos) {
      const rule = pos.direction === 'long' ? spec.longExit : spec.shortExit;
      let hitSl = false;
      let hitTp = false;
      let slExitPrice = pos.slPrice;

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
      } else if (hitTp && pos.tpPrice !== null) {
        closePosition(t, pos.tpPrice, 'tp', false);
      } else {
        // Update trailing stop strictly AFTER checking current bar's prior SL
        if (rule.trailingAtrMult !== null) {
          const activateDist = (rule.trailingActivateAtrMult ?? 0) * pos.entryAtr;
          if (pos.direction === 'long') {
            if (c.high > pos.bestPrice) pos.bestPrice = c.high;
            if (pos.bestPrice - pos.entryPrice >= activateDist) {
              const candSl = pos.bestPrice - rule.trailingAtrMult * pos.entryAtr;
              if (pos.slPrice === null || candSl > pos.slPrice) {
                pos.slPrice = candSl;
                pos.trailingActive = true;
              }
            }
          } else {
            if (c.low < pos.bestPrice) pos.bestPrice = c.low;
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

    // 4. Mark-to-market equity snapshot
    let mtmEquity = equity;
    if (pos) {
      const unreal =
        pos.direction === 'long'
          ? (c.close - pos.entryPrice) * pos.qty
          : (pos.entryPrice - c.close) * pos.qty;
      mtmEquity = equity + unreal - pos.entryFee;
    }
    if (mtmEquity > peakEquity) peakEquity = mtmEquity;
    const ddPct = peakEquity > 0 ? ((peakEquity - mtmEquity) / peakEquity) * 100 : 0;
    // Downsample curve points gently for massive series (max ~240 points)
    if (t % Math.max(1, Math.floor(n / 220)) === 0 || t === n - 1) {
      equityCurve.push({
        timeMs: c.closeTime,
        barIdx: t,
        equity: mtmEquity,
        drawdownPct: Math.max(0, ddPct),
      });
    }

    // 5. Evaluate CLOSED bar `t` signals for execution at `t + 1` open
    if (t >= n - 1) continue;

    if (pos) {
      const rule = pos.direction === 'long' ? spec.longExit : spec.shortExit;
      const barsHeld = t - pos.entryBarIdx + 1;
      if (rule.maxHoldBars !== null && barsHeld >= rule.maxHoldBars) {
        pendingExitReason = 'time_stop';
      } else if (rule.conditionalExit && evalCondition(rule.conditionalExit, fm, t)) {
        pendingExitReason = 'conditional_exit';
      }
    }

    // Evaluate entry conditions
    const blockedByNoTrade = spec.noTradeFilter ? evalCondition(spec.noTradeFilter, fm, t) : false;
    const regimeOk = passesRegimeGate(spec.regimeGate, fm, t);
    const cooldownOk = t - lastExitBarIdx >= spec.sizing.cooldownBars;
    const dayKey = Math.floor(candles[t + 1].openTime / 86_400_000);
    const dailyOk =
      spec.sizing.maxDailyTrades === null ||
      (tradesByUtcDay.get(dayKey) ?? 0) < spec.sizing.maxDailyTrades;

    if (!blockedByNoTrade && regimeOk && cooldownOk && dailyOk && (!pos || spec.sizing.allowReverse)) {
      const longSig =
        (spec.directionMode === 'both' || spec.directionMode === 'long_only') &&
        spec.longEntry !== null &&
        evalCondition(spec.longEntry, fm, t);
      const shortSig =
        (spec.directionMode === 'both' || spec.directionMode === 'short_only') &&
        spec.shortEntry !== null &&
        evalCondition(spec.shortEntry, fm, t);

      if (longSig && !shortSig) {
        pendingEntry = { direction: 'long', signalBarIdx: t };
      } else if (shortSig && !longSig) {
        pendingEntry = { direction: 'short', signalBarIdx: t };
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

export function describeConditionFa(node: ConditionNode | null): string {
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
  if (exit.tpAtrMult !== null) parts.push(`TP = ${exit.tpAtrMult.toFixed(2)}×ATR`);
  if (exit.tpPct !== null) parts.push(`TP = ${exit.tpPct.toFixed(2)}%`);
  if (exit.slAtrMult !== null) parts.push(`SL = ${exit.slAtrMult.toFixed(2)}×ATR`);
  if (exit.slPct !== null) parts.push(`SL = ${exit.slPct.toFixed(2)}%`);
  if (exit.trailingAtrMult !== null) {
    parts.push(`Trailing = ${exit.trailingAtrMult.toFixed(2)}×ATR`);
  }
  if (exit.maxHoldBars !== null) parts.push(`Time Stop = ${exit.maxHoldBars} کندل`);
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
  longEntryText: string;
  shortEntryText: string;
  longExitText: string;
  shortExitText: string;
  sizingText: string;
} {
  return {
    regimeLabel: REGIME_GATE_LABELS_FA[spec.regimeGate] ?? spec.regimeGate,
    noTradeText: spec.noTradeFilter ? describeConditionFa(spec.noTradeFilter) : 'بدون فیلتر عدم معامله',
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
 * Converts a candidate's trades into a StrategyOverlayDataset compatible with ChartWorkspace.
 */
export function buildCandidateChartOverlay(input: {
  candidateId: string;
  candidateName: string;
  symbol: string;
  timeframe: TimeframeId;
  trades: DiscoveryTrade[];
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
    },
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
