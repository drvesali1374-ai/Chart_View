import type { Candle, DatasetDataTier, MarketType, TimeframeId } from '../../types/market';
import type {
  ConditionLeaf,
  ConditionNode,
  ExitDistanceMode,
  ExitRuleSpec,
  FeatureId,
  PromotedStrategy,
  RegimeGateMode,
  StrategySpec,
} from '../../types/discovery';
import type {
  BacktestAccountConfig,
  EquityPoint,
  StrategyBacktestResult,
  StrategyCycle,
  StrategyDefinition,
  StrategyParamField,
  StrategyParamGroup,
  StrategyTrade,
} from '../../types/strategy';
import {
  backtestStrategySpec,
  describeStrategySpecFa,
  inferSlMode,
  inferTpMode,
} from '../discovery/evaluator';
import { FEATURE_CATALOG, type FeatureDomain } from '../discovery/features';
import { computeStrategyAnalytics } from './analytics';

interface LeafBinding {
  paramKey: string;
  section: 'longSetup' | 'shortSetup' | 'longEntry' | 'shortEntry' | 'noTradeFilter';
  path: number[];
  feature: FeatureId;
  defaultValue: number;
}

function domainToParamGroup(domain: FeatureDomain): StrategyParamGroup {
  switch (domain) {
    case 'htf_levels':
      return 'htf_levels';
    case 'psychology':
      return 'psychology';
    case 'trend':
      return 'trend';
    default:
      return 'filters';
  }
}

function inferNumericStepAndBounds(feature: FeatureId, value: number): { min: number; max: number; step: number } {
  const meta = FEATURE_CATALOG[feature];
  const [lo0, hi0] = meta?.typicalRange ?? [-5, 5];
  const lo = Math.min(lo0, value - Math.max(1, Math.abs(value) * 0.6));
  const hi = Math.max(hi0, value + Math.max(1, Math.abs(value) * 0.6));
  const span = Math.max(0.2, hi - lo);
  if (feature === 'utcHour' || feature === 'compressionBars' || feature === 'failedBreakoutCount24' || feature === 'htfNearestResTouches' || feature === 'htfNearestSupTouches') {
    return { min: Math.floor(lo), max: Math.ceil(hi), step: 1 };
  }
  if (feature === 'rsi14' || feature === 'htfNearestResStrength' || feature === 'htfNearestSupStrength' || feature === 'htfBarsSinceTouch') {
    return { min: Math.round(lo), max: Math.round(hi), step: 2 };
  }
  const step = span <= 1.5 ? 0.05 : span <= 4 ? 0.1 : span <= 12 ? 0.25 : 0.5;
  return {
    min: Number(lo.toFixed(2)),
    max: Number(hi.toFixed(2)),
    step,
  };
}

function collectLeafBindings(
  node: ConditionNode | null | undefined,
  section: LeafBinding['section'],
  path: number[],
  out: LeafBinding[]
): void {
  if (!node) return;
  if (node.type === 'leaf') {
    const paramKey = `cond_${section}_${path.join('_') || '0'}`;
    out.push({
      paramKey,
      section,
      path,
      feature: node.feature,
      defaultValue: node.value,
    });
    return;
  }
  node.conditions.forEach((child, idx) => {
    collectLeafBindings(child, section, [...path, idx], out);
  });
}

function cloneNodeWithParamOverrides(
  node: ConditionNode | null | undefined,
  section: LeafBinding['section'],
  path: number[],
  params: Record<string, unknown>
): ConditionNode | null {
  if (!node) return null;
  if (node.type === 'leaf') {
    const paramKey = `cond_${section}_${path.join('_') || '0'}`;
    const raw = params[paramKey];
    const nextVal = raw !== undefined && raw !== null && Number.isFinite(Number(raw)) ? Number(raw) : node.value;
    return {
      ...node,
      value: nextVal,
    } satisfies ConditionLeaf;
  }
  return {
    ...node,
    conditions: node.conditions
      .map((child, idx) => cloneNodeWithParamOverrides(child, section, [...path, idx], params))
      .filter((c): c is ConditionNode => c !== null),
  };
}

function buildFlatDefaultParams(spec: StrategySpec, bindings: LeafBinding[]): Record<string, unknown> {
  const longTpMode = inferTpMode(spec.longExit);
  const longSlMode = inferSlMode(spec.longExit);
  const shortTpMode = inferTpMode(spec.shortExit);
  const shortSlMode = inferSlMode(spec.shortExit);

  const defaults: Record<string, unknown> = {
    directionMode: spec.directionMode,
    regimeGate: spec.regimeGate,
    emaFastPeriod: spec.emaFastPeriod,
    emaSlowPeriod: spec.emaSlowPeriod,
    donchianPeriod: spec.donchianPeriod,
    atrPeriod: spec.atrPeriod,
    setupValidBars: spec.setupValidBars ?? 4,
    // Long exit
    longTpMode,
    longSlMode,
    longTpAtrMult: spec.longExit.tpAtrMult ?? 2.4,
    longSlAtrMult: spec.longExit.slAtrMult ?? 1.5,
    longTpPct: spec.longExit.tpPct ?? 1.2,
    longSlPct: spec.longExit.slPct ?? 0.8,
    longBreakevenAtr: spec.longExit.breakevenTriggerAtrMult ?? null,
    longPartialTpAtr: spec.longExit.partialTpAtrMult ?? null,
    longPartialTpPct: spec.longExit.partialTpClosePct ?? 50,
    longTrailingAtr: spec.longExit.trailingAtrMult ?? null,
    longMaxHoldBars: spec.longExit.maxHoldBars ?? null,
    // Short exit
    shortTpMode,
    shortSlMode,
    shortTpAtrMult: spec.shortExit.tpAtrMult ?? 2.4,
    shortSlAtrMult: spec.shortExit.slAtrMult ?? 1.5,
    shortTpPct: spec.shortExit.tpPct ?? 1.2,
    shortSlPct: spec.shortExit.slPct ?? 0.8,
    shortBreakevenAtr: spec.shortExit.breakevenTriggerAtrMult ?? null,
    shortPartialTpAtr: spec.shortExit.partialTpAtrMult ?? null,
    shortPartialTpPct: spec.shortExit.partialTpClosePct ?? 50,
    shortTrailingAtr: spec.shortExit.trailingAtrMult ?? null,
    shortMaxHoldBars: spec.shortExit.maxHoldBars ?? null,
    // Sizing
    sizingMode: spec.sizing.mode,
    fixedSizePct: spec.sizing.fixedSizePct,
    riskPerTradePct: spec.sizing.riskPerTradePct,
    maxNotionalPct: spec.sizing.maxNotionalPct,
    cooldownBars: spec.sizing.cooldownBars,
    allowReverse: spec.sizing.allowReverse,
  };

  for (const b of bindings) {
    defaults[b.paramKey] = b.defaultValue;
  }
  return defaults;
}

function buildExitFromParams(
  base: ExitRuleSpec,
  prefix: 'long' | 'short',
  params: Record<string, unknown>
): ExitRuleSpec {
  const tpMode = (params[`${prefix}TpMode`] as ExitDistanceMode | undefined) ?? inferTpMode(base);
  const slMode = (params[`${prefix}SlMode`] as ExitDistanceMode | undefined) ?? inferSlMode(base);
  const tpAtrRaw = Number(params[`${prefix}TpAtrMult`]);
  const slAtrRaw = Number(params[`${prefix}SlAtrMult`]);
  const tpPctRaw = Number(params[`${prefix}TpPct`]);
  const slPctRaw = Number(params[`${prefix}SlPct`]);

  const nullableNum = (key: string): number | null => {
    const v = params[key];
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  const partialAtr = nullableNum(`${prefix}PartialTpAtr`);
  const partialPctRaw = Number(params[`${prefix}PartialTpPct`]);

  return {
    ...base,
    tpMode,
    slMode,
    tpAtrMult: tpMode === 'atr' && Number.isFinite(tpAtrRaw) ? tpAtrRaw : null,
    slAtrMult: slMode === 'atr' && Number.isFinite(slAtrRaw) ? slAtrRaw : null,
    tpPct: tpMode === 'pct' && Number.isFinite(tpPctRaw) ? tpPctRaw : null,
    slPct: slMode === 'pct' && Number.isFinite(slPctRaw) ? slPctRaw : null,
    breakevenTriggerAtrMult: nullableNum(`${prefix}BreakevenAtr`),
    breakevenOffsetAtrMult: nullableNum(`${prefix}BreakevenAtr`) ? 0.05 : null,
    partialTpAtrMult: partialAtr,
    partialTpClosePct: partialAtr ? (Number.isFinite(partialPctRaw) ? partialPctRaw : 50) : null,
    trailingAtrMult: nullableNum(`${prefix}TrailingAtr`),
    trailingActivateAtrMult: nullableNum(`${prefix}TrailingAtr`) ? 1.0 : base.trailingActivateAtrMult,
    maxHoldBars: nullableNum(`${prefix}MaxHoldBars`),
  };
}

export function reconstructSpecFromParams(
  baseSpec: StrategySpec,
  params: Record<string, unknown>,
  account?: BacktestAccountConfig
): StrategySpec {
  const cloned = JSON.parse(JSON.stringify(baseSpec)) as StrategySpec;
  const emaFast = Math.max(3, Math.min(80, Math.round(Number(params.emaFastPeriod ?? cloned.emaFastPeriod))));
  const emaSlow = Math.max(emaFast + 2, Math.min(200, Math.round(Number(params.emaSlowPeriod ?? cloned.emaSlowPeriod))));

  cloned.schemaVersion = 2;
  cloned.directionMode =
    (params.directionMode as StrategySpec['directionMode']) ?? cloned.directionMode;
  cloned.regimeGate = (params.regimeGate as RegimeGateMode) ?? cloned.regimeGate;
  cloned.emaFastPeriod = emaFast;
  cloned.emaSlowPeriod = emaSlow;
  cloned.donchianPeriod = Math.max(5, Math.min(120, Math.round(Number(params.donchianPeriod ?? cloned.donchianPeriod))));
  cloned.atrPeriod = Math.max(5, Math.min(60, Math.round(Number(params.atrPeriod ?? cloned.atrPeriod))));
  if (cloned.longSetup || cloned.shortSetup) {
    cloned.setupValidBars = Math.max(1, Math.min(30, Math.round(Number(params.setupValidBars ?? cloned.setupValidBars ?? 4))));
  }

  cloned.noTradeFilter = cloneNodeWithParamOverrides(cloned.noTradeFilter, 'noTradeFilter', [], params);
  cloned.longSetup = cloneNodeWithParamOverrides(cloned.longSetup, 'longSetup', [], params);
  cloned.shortSetup = cloneNodeWithParamOverrides(cloned.shortSetup, 'shortSetup', [], params);
  cloned.longEntry = cloneNodeWithParamOverrides(cloned.longEntry, 'longEntry', [], params);
  cloned.shortEntry = cloneNodeWithParamOverrides(cloned.shortEntry, 'shortEntry', [], params);

  cloned.longExit = buildExitFromParams(cloned.longExit, 'long', params);
  cloned.shortExit = buildExitFromParams(cloned.shortExit, 'short', params);

  cloned.sizing = {
    ...cloned.sizing,
    mode: (params.sizingMode as StrategySpec['sizing']['mode']) ?? cloned.sizing.mode,
    fixedSizePct: Number(params.fixedSizePct ?? cloned.sizing.fixedSizePct),
    riskPerTradePct: Number(params.riskPerTradePct ?? cloned.sizing.riskPerTradePct),
    maxNotionalPct: Number(params.maxNotionalPct ?? cloned.sizing.maxNotionalPct),
    cooldownBars: Math.max(0, Math.round(Number(params.cooldownBars ?? cloned.sizing.cooldownBars))),
    allowReverse: Boolean(params.allowReverse ?? cloned.sizing.allowReverse),
  };

  if (account) {
    cloned.feeBpsPerSide = Math.max(0, Number(account.commissionPct) * 100);
    cloned.slippageBpsPerSide = Math.max(0, Number(account.slippagePct) * 100);
  }
  return cloned;
}

export function getPromotedStrategyId(promotedId: string): string {
  return promotedId.startsWith('promoted_') ? promotedId : `promoted_${promotedId}`;
}

/**
 * Adapts a PromotedStrategy into a first-class native StrategyDefinition
 * so it integrates natively with Strategy & Backtest, Presets, Pinned Runs, Chart Overlays, and General Optimizer.
 */
export function createPromotedStrategyDefinition(promoted: PromotedStrategy): StrategyDefinition<Record<string, unknown>> {
  const strategyId = getPromotedStrategyId(promoted.id);
  const baseSpec = promoted.spec;
  const bindings: LeafBinding[] = [];
  collectLeafBindings(baseSpec.longSetup, 'longSetup', [], bindings);
  collectLeafBindings(baseSpec.shortSetup, 'shortSetup', [], bindings);
  collectLeafBindings(baseSpec.longEntry, 'longEntry', [], bindings);
  collectLeafBindings(baseSpec.shortEntry, 'shortEntry', [], bindings);
  collectLeafBindings(baseSpec.noTradeFilter, 'noTradeFilter', [], bindings);

  const defaultParams = buildFlatDefaultParams(baseSpec, bindings);
  const faSummary = describeStrategySpecFa(baseSpec);

  const parameterSchema: StrategyParamField[] = [
    {
      key: 'directionMode',
      label: 'جهت مجاز معاملات',
      group: 'setup_trigger',
      type: 'select',
      options: [
        { value: 'both', label: 'هر دو جهت (Long + Short)' },
        { value: 'long_only', label: 'فقط خرید (Long Only)' },
        { value: 'short_only', label: 'فقط فروش (Short Only)' },
      ],
    },
    {
      key: 'regimeGate',
      label: 'فیلتر رژیم بازار',
      group: 'setup_trigger',
      type: 'select',
      options: [
        { value: 'any', label: 'همه رژیم‌ها' },
        { value: 'trending', label: 'رونددار (ER≥0.30)' },
        { value: 'ranging', label: 'رنج (ER≤0.32)' },
        { value: 'low_vol', label: 'نوسان پایین' },
        { value: 'high_vol', label: 'نوسان بالا' },
        { value: 'mid_or_high_vol', label: 'نوسان متوسط تا بالا' },
      ],
    },
    ...(baseSpec.longSetup || baseSpec.shortSetup
      ? [
          {
            key: 'setupValidBars',
            label: 'اعتبار Setup (تعداد کندل)',
            group: 'setup_trigger' as StrategyParamGroup,
            type: 'number' as const,
            min: 1,
            max: 24,
            step: 1,
            suffix: 'کندل',
          },
        ]
      : []),
    { key: 'emaFastPeriod', label: 'دوره EMA سریع', group: 'indicators', type: 'number', min: 3, max: 60, step: 1 },
    { key: 'emaSlowPeriod', label: 'دوره EMA کند', group: 'indicators', type: 'number', min: 10, max: 180, step: 2 },
    { key: 'donchianPeriod', label: 'دوره دونچیان', group: 'indicators', type: 'number', min: 5, max: 100, step: 1 },
    { key: 'atrPeriod', label: 'دوره ATR', group: 'indicators', type: 'number', min: 5, max: 50, step: 1 },
  ];

  const sectionLabel: Record<LeafBinding['section'], string> = {
    longSetup: 'ستاپ Long',
    shortSetup: 'ستاپ Short',
    longEntry: 'ورود Long',
    shortEntry: 'ورود Short',
    noTradeFilter: 'عدم معامله',
  };

  for (const b of bindings) {
    // Skip binary 0/1 flags from continuous sweep unless helpful, still editable
    const featMeta = FEATURE_CATALOG[b.feature];
    const bounds = inferNumericStepAndBounds(b.feature, b.defaultValue);
    parameterSchema.push({
      key: b.paramKey,
      label: `${sectionLabel[b.section]}: ${featMeta?.labelFa ?? b.feature}`,
      group: domainToParamGroup(featMeta?.domain ?? 'momentum'),
      type: 'number',
      min: bounds.min,
      max: bounds.max,
      step: bounds.step,
    });
  }

  // Independent Long & Short TP/SL + Advanced Exit Management
  const exitMethodOpts = [
    { value: 'atr', label: 'مضرب ATR' },
    { value: 'pct', label: 'درصد ثابت (%)' },
    { value: 'none', label: 'بدون تارگت ثابت' },
  ];

  parameterSchema.push(
    { key: 'longTpMode', label: 'روش TP لانگ', group: 'risk', type: 'select', options: exitMethodOpts },
    {
      key: 'longTpAtrMult',
      label: 'حد سود Long (ATR)',
      group: 'risk',
      type: 'number',
      min: 0.4,
      max: 12,
      step: 0.1,
      suffix: '×ATR',
      visibleWhen: (p) => p.longTpMode === 'atr',
    },
    {
      key: 'longTpPct',
      label: 'حد سود Long (%)',
      group: 'risk',
      type: 'number',
      min: 0.15,
      max: 30,
      step: 0.1,
      suffix: '%',
      visibleWhen: (p) => p.longTpMode === 'pct',
    },
    { key: 'longSlMode', label: 'روش SL لانگ', group: 'risk', type: 'select', options: exitMethodOpts },
    {
      key: 'longSlAtrMult',
      label: 'حد ضرر Long (ATR)',
      group: 'risk',
      type: 'number',
      min: 0.4,
      max: 10,
      step: 0.1,
      suffix: '×ATR',
      visibleWhen: (p) => p.longSlMode === 'atr',
    },
    {
      key: 'longSlPct',
      label: 'حد ضرر Long (%)',
      group: 'risk',
      type: 'number',
      min: 0.15,
      max: 25,
      step: 0.1,
      suffix: '%',
      visibleWhen: (p) => p.longSlMode === 'pct',
    },
    { key: 'shortTpMode', label: 'روش TP شورت', group: 'risk', type: 'select', options: exitMethodOpts },
    {
      key: 'shortTpAtrMult',
      label: 'حد سود Short (ATR)',
      group: 'risk',
      type: 'number',
      min: 0.4,
      max: 12,
      step: 0.1,
      suffix: '×ATR',
      visibleWhen: (p) => p.shortTpMode === 'atr',
    },
    {
      key: 'shortTpPct',
      label: 'حد سود Short (%)',
      group: 'risk',
      type: 'number',
      min: 0.15,
      max: 30,
      step: 0.1,
      suffix: '%',
      visibleWhen: (p) => p.shortTpMode === 'pct',
    },
    { key: 'shortSlMode', label: 'روش SL شورت', group: 'risk', type: 'select', options: exitMethodOpts },
    {
      key: 'shortSlAtrMult',
      label: 'حد ضرر Short (ATR)',
      group: 'risk',
      type: 'number',
      min: 0.4,
      max: 10,
      step: 0.1,
      suffix: '×ATR',
      visibleWhen: (p) => p.shortSlMode === 'atr',
    },
    {
      key: 'shortSlPct',
      label: 'حد ضرر Short (%)',
      group: 'risk',
      type: 'number',
      min: 0.15,
      max: 25,
      step: 0.1,
      suffix: '%',
      visibleWhen: (p) => p.shortSlMode === 'pct',
    },
    // Advanced Exit Management
    { key: 'longBreakevenAtr', label: 'انتقال به سر به سر Long (ATR)', group: 'exit_management', type: 'nullable_number', min: 0.25, max: 8, step: 0.1, suffix: '×ATR' },
    { key: 'longPartialTpAtr', label: 'تارگت میانی Long (ATR)', group: 'exit_management', type: 'nullable_number', min: 0.4, max: 8, step: 0.1, suffix: '×ATR' },
    { key: 'longPartialTpPct', label: 'درصد خروج میانی Long', group: 'exit_management', type: 'number', min: 15, max: 85, step: 5, suffix: '%' },
    { key: 'longTrailingAtr', label: 'Trailing Stop Long (ATR)', group: 'exit_management', type: 'nullable_number', min: 0.4, max: 8, step: 0.1, suffix: '×ATR' },
    { key: 'longMaxHoldBars', label: 'سقف نگهداری Long (کندل)', group: 'exit_management', type: 'nullable_number', min: 2, max: 300, step: 2 },
    { key: 'shortBreakevenAtr', label: 'انتقال به سر به سر Short (ATR)', group: 'exit_management', type: 'nullable_number', min: 0.25, max: 8, step: 0.1, suffix: '×ATR' },
    { key: 'shortPartialTpAtr', label: 'تارگت میانی Short (ATR)', group: 'exit_management', type: 'nullable_number', min: 0.4, max: 8, step: 0.1, suffix: '×ATR' },
    { key: 'shortPartialTpPct', label: 'درصد خروج میانی Short', group: 'exit_management', type: 'number', min: 15, max: 85, step: 5, suffix: '%' },
    { key: 'shortTrailingAtr', label: 'Trailing Stop Short (ATR)', group: 'exit_management', type: 'nullable_number', min: 0.4, max: 8, step: 0.1, suffix: '×ATR' },
    { key: 'shortMaxHoldBars', label: 'سقف نگهداری Short (کندل)', group: 'exit_management', type: 'nullable_number', min: 2, max: 300, step: 2 },
    // Sizing
    {
      key: 'sizingMode',
      label: 'مدل حجم معامله',
      group: 'sizing',
      type: 'select',
      options: [
        { value: 'atr_risk_pct', label: 'ریسک ثابت (% بر مبنای SL)' },
        { value: 'fixed_equity_pct', label: 'درصد ثابت از سرمایه' },
      ],
    },
    { key: 'fixedSizePct', label: 'اندازه ثابت سرمایه (%)', group: 'sizing', type: 'number', min: 5, max: 100, step: 5, suffix: '%' },
    { key: 'riskPerTradePct', label: 'ریسک هر معامله (%)', group: 'sizing', type: 'number', min: 0.25, max: 5, step: 0.1, suffix: '%' },
    { key: 'maxNotionalPct', label: 'سقف حجم معامله (%)', group: 'sizing', type: 'number', min: 10, max: 200, step: 10, suffix: '%' },
    { key: 'cooldownBars', label: 'فاصله تنفس پس از خروج (کندل)', group: 'sizing', type: 'number', min: 0, max: 40, step: 1 },
    { key: 'allowReverse', label: 'معکوس‌سازی خودکار روی سیگنال مخالف', group: 'sizing', type: 'boolean' }
  );

  return {
    id: strategyId,
    name: `[ارتقایافته] ${promoted.name}`,
    shortName: promoted.name.slice(0, 26),
    version: promoted.spec.schemaVersion === 2 ? 'v2.0' : 'v1.0',
    isPromoted: true,
    promotedStrategyId: promoted.id,
    sourceCandidateId: promoted.candidateId,
    description: `${promoted.description} — رژیم: ${faSummary.regimeLabel} | Long: ${faSummary.longExitText} | Short: ${faSummary.shortExitText}`,
    parameterSchema,
    defaultParams,
    validateParams: (params) => {
      const errs: string[] = [];
      const ef = Number(params.emaFastPeriod);
      const es = Number(params.emaSlowPeriod);
      if (!Number.isFinite(ef) || ef < 3 || ef > 80) errs.push('دوره EMA سریع باید بین ۳ تا ۸۰ باشد.');
      if (!Number.isFinite(es) || es <= ef || es > 200) errs.push('دوره EMA کند باید بزرگ‌تر از سریع باشد.');
      return { valid: errs.length === 0, errors: errs };
    },
    runBacktest: ({ datasetId, symbol, exchange, marketType, timeframe, candles, params, account }) => {
      const t0 = performance.now();
      const closedCandles = candles.filter((c) => c.status !== 'forming');
      const formingBarsSkipped = candles.length - closedCandles.length;
      const spec = reconstructSpecFromParams(baseSpec, params, account);
      const dataTier: DatasetDataTier =
        exchange === 'simulator'
          ? 'synthetic_test'
          : closedCandles.some((c) => c.takerBuyQuoteVolume !== null && c.takerBuyQuoteVolume !== undefined)
          ? 'orderflow_native'
          : 'ohlcv_only';

      const res = backtestStrategySpec({
        candles: closedCandles,
        spec,
        dataTier,
        timeframe,
        initialCapital: account.initialCapital,
      });

      const warnings: string[] = [];
      if (res.blockedReason) warnings.push(res.blockedReason);

      const trades: StrategyTrade[] = res.trades.map((tr, idx) => {
        const cycleId = `prom_cyc_${idx + 1}`;
        return {
          id: tr.id,
          cycleId,
          cycleNumber: idx + 1,
          positionNumber: 1,
          direction: tr.direction,
          signalBarIdx: tr.signalBarIdx,
          signalTimeMs: tr.signalTimeMs,
          signalPrice: tr.entryPrice,
          signalCandleClass: 'C',
          entryBarIdx: tr.entryBarIdx,
          entryTimeMs: tr.entryTimeMs,
          entryPrice: tr.entryPrice,
          qty: tr.qty,
          notionalValue: tr.notionalValue,
          equityAtDecision: account.initialCapital,
          sizePct: tr.notionalValue / Math.max(1, account.initialCapital) * 100,
          tpPrice: tr.tpPrice ?? tr.entryPrice,
          slPrice: tr.slPrice ?? tr.entryPrice,
          tpSource: inferTpMode(spec.longExit) === 'pct' ? 'fixed_pct' : 'atr_mult',
          slSource: inferSlMode(spec.longExit) === 'pct' ? 'fixed_pct' : 'atr_mult',
          entryTriggerReason: 'initial_signal',
          exitBarIdx: tr.exitBarIdx,
          exitTimeMs: tr.exitTimeMs,
          exitPrice: tr.exitPrice,
          exitReason:
            tr.exitReason === 'tp'
              ? 'tp'
              : tr.exitReason === 'sl' || tr.exitReason === 'trailing_sl'
              ? 'sl'
              : tr.exitReason === 'reversed'
              ? 'reversed_by_cycle'
              : tr.exitReason === 'end_of_data'
              ? 'open'
              : 'aux_fake_breakout',
          grossPnl: tr.grossPnl,
          commissionPaid: tr.costPaid,
          netPnl: tr.netPnl,
          pnlPercentOnNotional: tr.notionalValue > 0 ? (tr.netPnl / tr.notionalValue) * 100 : 0,
          pnlPercentOnEquity: tr.netReturnPctOnEquity,
          holdingBars: tr.holdingBars,
          bothTargetsTouchedOnBar: tr.ambiguousBar,
        };
      });

      const cycles: StrategyCycle[] = trades.map((tr, idx) => ({
        id: tr.cycleId,
        cycleNumber: idx + 1,
        trend: {
          id: `prom_tr_${idx + 1}`,
          cycleId: tr.cycleId,
          trendNumber: idx + 1,
          direction: tr.direction === 'long' ? 'bullish' : 'bearish',
          startTimeMs: tr.signalTimeMs,
          endTimeMs: tr.exitTimeMs ?? tr.entryTimeMs,
          startPrice: tr.entryPrice,
          endPrice: tr.exitPrice ?? tr.entryPrice,
          minPrice: Math.min(tr.entryPrice, tr.exitPrice ?? tr.entryPrice),
          maxPrice: Math.max(tr.entryPrice, tr.exitPrice ?? tr.entryPrice),
          lengthBars: tr.holdingBars,
          movePercent: tr.pnlPercentOnNotional,
          priceRangeR: Math.abs((tr.exitPrice ?? tr.entryPrice) - tr.entryPrice),
          endCandleClass: 'C',
        },
        startBarIdx: tr.signalBarIdx,
        endBarIdx: tr.exitBarIdx ?? tr.entryBarIdx,
        L: tr.holdingBars,
        R: Math.abs((tr.exitPrice ?? tr.entryPrice) - tr.entryPrice),
        D: tr.pnlPercentOnNotional,
        threshold25: 0,
        endCandleClass: 'C',
        windowStartBarIdx: tr.signalBarIdx,
        windowEndBarIdx: tr.exitBarIdx ?? tr.entryBarIdx,
        windowBarsAllowed: tr.holdingBars,
        positionsOpened: 1,
        trades: [tr],
        decisionMarkers: [],
        status: 'completed',
        endReason: tr.exitReason === 'tp' ? 'tp_hit' : tr.exitReason === 'sl' ? 'sl_3_failed' : 'reversed_by_cycle',
        endTimeMs: tr.exitTimeMs ?? tr.entryTimeMs,
        totalNetPnl: tr.netPnl,
        totalCommission: tr.commissionPaid,
        pnlAttributable: true,
      }));

      let peak = account.initialCapital;
      const equityCurve: EquityPoint[] =
        res.equityCurve.length > 0
          ? res.equityCurve.map((pt) => {
              if (pt.equity > peak) peak = pt.equity;
              return {
                barIdx: pt.barIdx,
                timeMs: pt.timeMs,
                equity: pt.equity,
                cash: pt.equity,
                unrealizedPnl: 0,
                drawdownValue: Math.max(0, peak - pt.equity),
                drawdownPercent: pt.drawdownPct,
                netPositionUnits: 0,
              };
            })
          : [
              {
                barIdx: 0,
                timeMs: closedCandles[0]?.openTime ?? Date.now(),
                equity: account.initialCapital,
                cash: account.initialCapital,
                unrealizedPnl: 0,
                drawdownValue: 0,
                drawdownPercent: 0,
                netPositionUnits: 0,
              },
            ];

      const summary = computeStrategyAnalytics({
        cycles,
        trades,
        equityCurve,
        candles: closedCandles,
        initialCapital: account.initialCapital,
      });

      return {
        strategyId,
        strategyName: `[ارتقایافته] ${promoted.name}`,
        datasetId,
        symbol,
        exchange,
        marketType,
        timeframe,
        rangeStartMs: closedCandles[0]?.openTime ?? 0,
        rangeEndMs: closedCandles[closedCandles.length - 1]?.closeTime ?? 0,
        candlesCount: closedCandles.length,
        formingBarsSkipped,
        params: { ...defaultParams, ...params },
        account,
        trends: [],
        decisionMarkers: [],
        cycles,
        trades,
        equityCurve,
        summary,
        keyLevels: res.htfSegments,
        executionMs: Math.round(performance.now() - t0),
        warnings,
      };
    },
  };
}
