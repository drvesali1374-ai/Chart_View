import type { Candle, MarketType, TimeframeId } from '../../types/market';
import type {
  BacktestAccountConfig,
  GeneralOptimizationRun,
  GeneralOptimizerAttributionEntry,
  GeneralOptimizerCandidateResult,
  GeneralOptimizerObjective,
  GeneralOptimizerParamSelection,
  StrategyAnalyticsSummary,
  StrategyParamField,
  StrategyParamGroup,
} from '../../types/strategy';
import { executeRegisteredStrategy, getStrategyDefinition } from './registry';

export type OptimizationMetricKey =
  | 'netProfitPercent'
  | 'profitFactor'
  | 'returnOverMaxDrawdown'
  | 'winRate'
  | 'cycleSuccessRate'
  | 'expectancyPerTrade';

export interface SweepCandidateResult {
  id: string;
  param1Key: string;
  param1Value: number;
  param2Key?: string;
  param2Value?: number;
  params: Record<string, unknown>;
  summary: StrategyAnalyticsSummary;
  score: number;
}

export interface WalkForwardWindowResult {
  windowIndex: number;
  label: string;
  startTimeMs: number;
  endTimeMs: number;
  candlesCount: number;
  summary: StrategyAnalyticsSummary;
}

export function extractObjectiveScore(
  summary: StrategyAnalyticsSummary,
  metric: OptimizationMetricKey
): number {
  const val = summary[metric];
  if (typeof val !== 'number') return 0;
  if (!Number.isFinite(val)) {
    return val > 0 ? 999 : -999;
  }
  return val;
}

export function buildNumericSweepRange(min: number, max: number, step: number, maxPoints = 12): number[] {
  if (step <= 0 || max < min) return [min];
  const values: number[] = [];
  for (let v = min; v <= max + step * 1e-6 && values.length < maxPoints; v += step) {
    values.push(Number(v.toFixed(4)));
  }
  if (values.length === 0) values.push(min);
  return values;
}

export async function runParameterSweepAsync(input: {
  strategyId: string;
  datasetId: string;
  symbol: string;
  exchange: string;
  marketType: MarketType;
  timeframe: TimeframeId;
  candles: Candle[];
  auxCandles?: Candle[];
  baseParams: Record<string, unknown>;
  account: BacktestAccountConfig;
  param1Key: string;
  param1Values: number[];
  param2Key?: string;
  param2Values?: number[];
  objective: OptimizationMetricKey;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}): Promise<SweepCandidateResult[]> {
  const p2Vals =
    input.param2Key && input.param2Values && input.param2Values.length > 0
      ? input.param2Values
      : [undefined];

  const combos: Array<{ v1: number; v2?: number }> = [];
  for (const v1 of input.param1Values) {
    for (const v2 of p2Vals) {
      combos.push({ v1, v2 });
    }
  }

  const results: SweepCandidateResult[] = [];
  const total = combos.length;

  for (let i = 0; i < combos.length; i++) {
    if (input.signal?.aborted) break;
    const { v1, v2 } = combos[i];
    const params: Record<string, unknown> = {
      ...input.baseParams,
      [input.param1Key]: v1,
    };
    if (input.param2Key && v2 !== undefined) {
      params[input.param2Key] = v2;
    }

    if (params.minBars !== undefined && params.maxBars !== undefined) {
      const minB = Number(params.minBars);
      const maxB = Number(params.maxBars);
      if (Number.isFinite(minB) && Number.isFinite(maxB) && maxB < minB) continue;
    }

    const bt = executeRegisteredStrategy({
      strategyId: input.strategyId,
      datasetId: input.datasetId,
      symbol: input.symbol,
      exchange: input.exchange,
      marketType: input.marketType,
      timeframe: input.timeframe,
      candles: input.candles,
      auxCandles: input.auxCandles,
      params,
      account: input.account,
    });

    results.push({
      id: `opt_${i}_${v1}_${v2 ?? 'none'}`,
      param1Key: input.param1Key,
      param1Value: v1,
      param2Key: input.param2Key,
      param2Value: v2,
      params,
      summary: bt.summary,
      score: extractObjectiveScore(bt.summary, input.objective),
    });

    if (input.onProgress) input.onProgress(i + 1, total);

    if (i % 4 === 3) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  return results.sort((a, b) => b.score - a.score);
}

export function runWalkForwardStability(input: {
  strategyId: string;
  datasetId: string;
  symbol: string;
  exchange: string;
  marketType: MarketType;
  timeframe: TimeframeId;
  candles: Candle[];
  auxCandles?: Candle[];
  params: Record<string, unknown>;
  account: BacktestAccountConfig;
  segmentsCount?: number;
}): WalkForwardWindowResult[] {
  const count = Math.max(2, Math.min(6, input.segmentsCount ?? 4));
  if (input.candles.length < count * 15) return [];

  const chunkSize = Math.floor(input.candles.length / count);
  const windows: WalkForwardWindowResult[] = [];

  for (let i = 0; i < count; i++) {
    const startIdx = i * chunkSize;
    const endIdx = i === count - 1 ? input.candles.length : (i + 1) * chunkSize;
    const slice = input.candles.slice(startIdx, endIdx);
    if (slice.length === 0) continue;

    const sliceStart = slice[0].openTime;
    const sliceEnd = slice[slice.length - 1].closeTime;
    const auxSlice = input.auxCandles
      ? input.auxCandles.filter((c) => c.openTime >= sliceStart && c.closeTime <= sliceEnd)
      : undefined;

    const bt = executeRegisteredStrategy({
      strategyId: input.strategyId,
      datasetId: input.datasetId,
      symbol: input.symbol,
      exchange: input.exchange,
      marketType: input.marketType,
      timeframe: input.timeframe,
      candles: slice,
      auxCandles: auxSlice,
      params: input.params,
      account: input.account,
    });

    windows.push({
      windowIndex: i + 1,
      label: `بازه ${i + 1} از ${count}`,
      startTimeMs: sliceStart,
      endTimeMs: sliceEnd,
      candlesCount: slice.length,
      summary: bt.summary,
    });
  }

  return windows;
}

// =========================================================================
// General Multi-Strategy Multi-Stage Optimizer (Works across ALL strategies)
// =========================================================================

const EXIT_RISK_GROUPS = new Set<StrategyParamGroup>([
  'risk',
  'exit_management',
  'sizing',
  'stage_p2',
  'stage_p3',
]);

function compactSummary(s: StrategyAnalyticsSummary): GeneralOptimizerCandidateResult['discoverySummary'] {
  const round2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : 0);
  return {
    netProfitPercent: round2(s.netProfitPercent),
    profitFactor: round2(Math.min(10, s.profitFactor)),
    winRate: round2(s.winRate),
    maxDrawdownPercent: round2(s.maxDrawdownPercent),
    returnOverMaxDrawdown: round2(Math.min(50, s.returnOverMaxDrawdown)),
    totalClosedTrades: s.totalClosedTrades,
    expectancyPerTrade: round2(s.expectancyPerTrade),
  };
}

function scoreGeneralSummary(
  s: GeneralOptimizerCandidateResult['discoverySummary'],
  payoffRatio: number,
  objective: GeneralOptimizerObjective
): number {
  if (s.totalClosedTrades < 6) return -100 + s.totalClosedTrades;
  switch (objective) {
    case 'max_winrate_constrained': {
      // Prevent tiny-TP/huge-SL negative expectancy WR gaming
      if (s.netProfitPercent <= 0 || s.profitFactor < 1.03 || payoffRatio < 0.40) {
        return s.netProfitPercent * 0.5 - 20;
      }
      return s.winRate + Math.min(15, s.netProfitPercent * 0.4) - Math.max(0, s.maxDrawdownPercent - 18) * 0.8;
    }
    case 'max_risk_adjusted': {
      const ratio = s.netProfitPercent / Math.max(1.5, s.maxDrawdownPercent);
      return ratio * 15 + Math.min(10, (s.profitFactor - 1) * 12) + Math.min(5, Math.log10(s.totalClosedTrades + 1) * 2);
    }
    case 'profit_factor': {
      return (s.profitFactor - 1) * 35 + s.netProfitPercent * 0.5 - Math.max(0, s.maxDrawdownPercent - 15) * 0.6;
    }
    case 'balanced_stability':
    default: {
      return (
        s.netProfitPercent * 1.1 +
        (s.profitFactor - 1) * 20 +
        (s.winRate >= 45 && s.netProfitPercent > 0 ? Math.min(6, (s.winRate - 45) * 0.2) : 0) +
        Math.min(6, Math.log10(s.totalClosedTrades + 1) * 3) -
        Math.max(0, s.maxDrawdownPercent - 10) * 0.85
      );
    }
  }
}

function buildCandidatesForField(
  field: StrategyParamField,
  curValue: unknown,
  custom?: GeneralOptimizerParamSelection
): Array<string | number | boolean | null> {
  if (custom?.discreteValues && custom.discreteValues.length > 0) {
    return custom.discreteValues;
  }
  if (field.type === 'select' && field.options) {
    return field.options.map((o) => o.value);
  }
  if (field.type === 'boolean') {
    return [true, false];
  }
  const baseVal = Number(curValue);
  if (field.type === 'nullable_number') {
    const fallback = Number.isFinite(baseVal) && baseVal > 0 ? baseVal : (field.min ?? 1) + (field.step ?? 0.5);
    const step = field.step ?? 0.5;
    const min = field.min ?? 0.2;
    const max = field.max ?? fallback * 3;
    const vals: Array<number | null> = [
      null,
      Number(Math.max(min, fallback - step).toFixed(3)),
      Number(Math.min(max, Math.max(min, fallback)).toFixed(3)),
      Number(Math.min(max, fallback + step).toFixed(3)),
    ];
    return Array.from(new Set(vals));
  }
  // Numeric parameter
  const min = custom?.min ?? field.min ?? (Number.isFinite(baseVal) ? baseVal * 0.5 : 1);
  const max = custom?.max ?? field.max ?? (Number.isFinite(baseVal) ? baseVal * 1.5 : 10);
  const step = custom?.step ?? field.step ?? Math.max(0.05, Number(((max - min) / 6).toFixed(3)));
  if (custom?.min !== undefined || custom?.max !== undefined || custom?.step !== undefined) {
    return buildNumericSweepRange(min, max, step, 7);
  }
  const center = Number.isFinite(baseVal) ? baseVal : (min + max) / 2;
  const rawList = [
    Math.max(min, center - 2 * step),
    Math.max(min, center - step),
    center,
    Math.min(max, center + step),
    Math.min(max, center + 2 * step),
  ].map((v) => Number(v.toFixed(4)));
  return Array.from(new Set(rawList));
}

function diffChangedKeys(base: Record<string, unknown>, candidate: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(base), ...Object.keys(candidate)]);
  const changed: string[] = [];
  for (const k of keys) {
    if (base[k] !== candidate[k]) changed.push(k);
  }
  return changed;
}

export async function runGeneralMultiStageOptimizationAsync(input: {
  strategyId: string;
  datasetId: string;
  symbol: string;
  exchange: string;
  marketType: MarketType;
  timeframe: TimeframeId;
  candles: Candle[];
  auxCandles?: Candle[];
  baseParams: Record<string, unknown>;
  account: BacktestAccountConfig;
  selectedGroups: StrategyParamGroup[];
  customRanges?: GeneralOptimizerParamSelection[];
  objective: GeneralOptimizerObjective;
  maxEvaluationsBudget?: number;
  onProgress?: (done: number, total: number, stageLabel: string) => void;
  signal?: AbortSignal;
}): Promise<GeneralOptimizationRun> {
  const startedAt = performance.now();
  const def = getStrategyDefinition(input.strategyId);
  const closedCandles = input.candles.filter((c) => c.status !== 'forming');
  const splitIdx = Math.max(60, Math.floor(closedCandles.length * 0.7));
  const discoveryCandles = closedCandles.slice(0, splitIdx);
  const validationCandles = closedCandles.slice(splitIdx);
  const warnings: string[] = [];

  if (validationCandles.length < 40) {
    warnings.push('طول داده Validation کوتاه است؛ نتایج خارج از نمونه را با احتیاط تفسیر کنید.');
  }

  const auxDisc = input.auxCandles?.filter(
    (c) => discoveryCandles.length > 0 && c.openTime >= discoveryCandles[0].openTime && c.closeTime <= discoveryCandles[discoveryCandles.length - 1].closeTime
  );
  const auxVal = input.auxCandles?.filter(
    (c) => validationCandles.length > 0 && c.openTime >= validationCandles[0].openTime && c.closeTime <= validationCandles[validationCandles.length - 1].closeTime
  );

  const runOnSlice = (slice: Candle[], auxSlice: Candle[] | undefined, params: Record<string, unknown>) =>
    executeRegisteredStrategy({
      strategyId: input.strategyId,
      datasetId: input.datasetId,
      symbol: input.symbol,
      exchange: input.exchange,
      marketType: input.marketType,
      timeframe: input.timeframe,
      candles: slice,
      auxCandles: auxSlice,
      params,
      account: input.account,
    });

  const baseDiscBt = runOnSlice(discoveryCandles, auxDisc, input.baseParams);
  const baseValBt = validationCandles.length >= 40 ? runOnSlice(validationCandles, auxVal, input.baseParams) : null;
  const baselineDiscSummary = compactSummary(baseDiscBt.summary);
  const baselineValSummary = baseValBt ? compactSummary(baseValBt.summary) : null;
  const baselineScore = scoreGeneralSummary(baselineDiscSummary, baseDiscBt.summary.payoffRatio, input.objective);

  const selectedSet = new Set(input.selectedGroups);
  const customMap = new Map((input.customRanges ?? []).map((c) => [c.key, c]));

  const eligibleFields = def.parameterSchema.filter((f) => {
    if (!selectedSet.has(f.group)) return false;
    const cust = customMap.get(f.key);
    if (cust && !cust.enabled) return false;
    if (f.visibleWhen && !f.visibleWhen(input.baseParams)) return false;
    if (f.disabledWhen && f.disabledWhen(input.baseParams)) return false;
    return true;
  });

  const stage1Fields = eligibleFields.filter((f) => EXIT_RISK_GROUPS.has(f.group));
  const stage2Fields = eligibleFields.filter((f) => !EXIT_RISK_GROUPS.has(f.group));
  const budget = Math.max(20, Math.min(240, input.maxEvaluationsBudget ?? 110));

  interface TrialRecord {
    params: Record<string, unknown>;
    stageLabel: string;
    discSummary: GeneralOptimizerCandidateResult['discoverySummary'];
    payoffRatio: number;
    score: number;
    changedKeys: string[];
  }

  const seenParamJson = new Set<string>();
  const allTrials: TrialRecord[] = [];
  const singleFieldAttributions = new Map<string, GeneralOptimizerAttributionEntry>();
  let evalCount = 0;

  const evaluateCandidate = (params: Record<string, unknown>, stageLabel: string): TrialRecord | null => {
    if (input.signal?.aborted || evalCount >= budget) return null;
    if (params.minBars !== undefined && params.maxBars !== undefined && Number(params.maxBars) < Number(params.minBars)) {
      return null;
    }
    if (params.emaFastPeriod !== undefined && params.emaSlowPeriod !== undefined && Number(params.emaSlowPeriod) <= Number(params.emaFastPeriod)) {
      return null;
    }
    const key = JSON.stringify(params);
    if (seenParamJson.has(key)) return null;
    seenParamJson.add(key);

    evalCount++;
    const bt = runOnSlice(discoveryCandles, auxDisc, params);
    const discSummary = compactSummary(bt.summary);
    const score = scoreGeneralSummary(discSummary, bt.summary.payoffRatio, input.objective);
    const rec: TrialRecord = {
      params,
      stageLabel,
      discSummary,
      payoffRatio: bt.summary.payoffRatio,
      score,
      changedKeys: diffChangedKeys(input.baseParams, params),
    };
    allTrials.push(rec);
    return rec;
  };

  // Evaluate baseline first
  evaluateCandidate({ ...input.baseParams }, 'پایه');

  const estTotal = Math.min(budget, Math.max(12, eligibleFields.length * 4 + 12));
  let anchorParams = { ...input.baseParams };
  let anchorScore = baselineScore;

  // Stage 1: Coordinate sweep on Exit/Risk/Sizing fields
  for (const field of stage1Fields) {
    if (input.signal?.aborted || evalCount >= budget) break;
    const values = buildCandidatesForField(field, anchorParams[field.key], customMap.get(field.key));
    let bestFieldVal = anchorParams[field.key];
    let bestFieldRec: TrialRecord | null = null;

    for (const v of values) {
      const nextParams = { ...anchorParams, [field.key]: v };
      const rec = evaluateCandidate(nextParams, 'مرحله ۱ (خروج و ریسک)');
      if (rec && (!bestFieldRec || rec.score > bestFieldRec.score)) {
        bestFieldRec = rec;
        bestFieldVal = v;
      }
      if (input.onProgress) input.onProgress(evalCount, estTotal, 'مرحله ۱: بهینه‌سازی TP/SL و مدیریت ریسک');
      if (evalCount % 4 === 0) await new Promise((r) => setTimeout(r, 0));
    }

    if (bestFieldRec && bestFieldRec.score > anchorScore) {
      singleFieldAttributions.set(field.key, {
        paramKey: field.key,
        label: field.label,
        bestValue: bestFieldVal,
        baselineValue: input.baseParams[field.key],
        deltaObjective: Number((bestFieldRec.score - anchorScore).toFixed(2)),
        deltaWinRatePct: Number((bestFieldRec.discSummary.winRate - baselineDiscSummary.winRate).toFixed(2)),
        deltaReturnPct: Number((bestFieldRec.discSummary.netProfitPercent - baselineDiscSummary.netProfitPercent).toFixed(2)),
        effectType: 'single',
      });
      anchorParams = { ...bestFieldRec.params };
      anchorScore = bestFieldRec.score;
    }
  }

  // Stage 2: Coordinate sweep on Entry / Filters / HTF / Psychology fields
  for (const field of stage2Fields) {
    if (input.signal?.aborted || evalCount >= budget) break;
    const values = buildCandidatesForField(field, anchorParams[field.key], customMap.get(field.key));
    let bestFieldVal = anchorParams[field.key];
    let bestFieldRec: TrialRecord | null = null;

    for (const v of values) {
      const nextParams = { ...anchorParams, [field.key]: v };
      const rec = evaluateCandidate(nextParams, 'مرحله ۲ (فیلترها و سیگنال)');
      if (rec && (!bestFieldRec || rec.score > bestFieldRec.score)) {
        bestFieldRec = rec;
        bestFieldVal = v;
      }
      if (input.onProgress) input.onProgress(evalCount, estTotal, 'مرحله ۲: بهینه‌سازی آستانه‌ها و فیلترها');
      if (evalCount % 4 === 0) await new Promise((r) => setTimeout(r, 0));
    }

    if (bestFieldRec && bestFieldRec.score > anchorScore) {
      singleFieldAttributions.set(field.key, {
        paramKey: field.key,
        label: field.label,
        bestValue: bestFieldVal,
        baselineValue: input.baseParams[field.key],
        deltaObjective: Number((bestFieldRec.score - anchorScore).toFixed(2)),
        deltaWinRatePct: Number((bestFieldRec.discSummary.winRate - baselineDiscSummary.winRate).toFixed(2)),
        deltaReturnPct: Number((bestFieldRec.discSummary.netProfitPercent - baselineDiscSummary.netProfitPercent).toFixed(2)),
        effectType: 'single',
      });
      anchorParams = { ...bestFieldRec.params };
      anchorScore = bestFieldRec.score;
    }
  }

  // Stage 3: Joint Pairwise Interaction Fine-Tuning of Top 2 Numeric Impact Parameters
  const topImpactKeys = [...singleFieldAttributions.values()]
    .sort((a, b) => b.deltaObjective - a.deltaObjective)
    .map((a) => eligibleFields.find((f) => f.key === a.paramKey))
    .filter((f): f is StrategyParamField => Boolean(f && f.type === 'number'))
    .slice(0, 2);

  if (topImpactKeys.length === 2 && !input.signal?.aborted && evalCount < budget) {
    const [fA, fB] = topImpactKeys;
    const stepA = fA.step ?? 0.2;
    const stepB = fB.step ?? 0.2;
    const valA = Number(anchorParams[fA.key]);
    const valB = Number(anchorParams[fB.key]);
    const gridA = [-stepA, 0, stepA].map((d) =>
      Number(Math.max(fA.min ?? -1e9, Math.min(fA.max ?? 1e9, valA + d)).toFixed(4))
    );
    const gridB = [-stepB, 0, stepB].map((d) =>
      Number(Math.max(fB.min ?? -1e9, Math.min(fB.max ?? 1e9, valB + d)).toFixed(4))
    );
    for (const a of gridA) {
      for (const b of gridB) {
        if (evalCount >= budget || input.signal?.aborted) break;
        const rec = evaluateCandidate({ ...anchorParams, [fA.key]: a, [fB.key]: b }, 'مرحله ۳ (هم‌افزایی دوپارامتری)');
        if (rec && rec.score > anchorScore) {
          singleFieldAttributions.set(`${fA.key}+${fB.key}`, {
            paramKey: `${fA.key}+${fB.key}`,
            label: `برهم‌کنش: ${fA.label} × ${fB.label}`,
            bestValue: `${a} × ${b}`,
            baselineValue: `${input.baseParams[fA.key]} × ${input.baseParams[fB.key]}`,
            deltaObjective: Number((rec.score - anchorScore).toFixed(2)),
            deltaWinRatePct: Number((rec.discSummary.winRate - baselineDiscSummary.winRate).toFixed(2)),
            deltaReturnPct: Number((rec.discSummary.netProfitPercent - baselineDiscSummary.netProfitPercent).toFixed(2)),
            effectType: 'interaction',
          });
          anchorParams = { ...rec.params };
          anchorScore = rec.score;
        }
        if (input.onProgress) input.onProgress(evalCount, Math.max(evalCount, estTotal), 'مرحله ۳: بررسی اثر متقابل پارامترها');
      }
    }
  }

  // Sort finalists on Discovery and verify Plateau Stability + out-of-sample Validation ONCE
  const sortedTrials = [...allTrials].sort((a, b) => b.score - a.score);
  const finalists = sortedTrials.slice(0, 6);

  const computePlateauForParams = (candidateParams: Record<string, unknown>, changed: string[]): number => {
    const numericChanged = changed
      .map((k) => eligibleFields.find((f) => f.key === k))
      .filter((f): f is StrategyParamField => Boolean(f && f.type === 'number'))
      .slice(0, 2);
    if (numericChanged.length === 0) return 100;
    let totalChecks = 0;
    let passChecks = 0;
    for (const f of numericChanged) {
      const step = f.step ?? 0.2;
      const cur = Number(candidateParams[f.key]);
      for (const dir of [-1, 1]) {
        const nextVal = Number(Math.max(f.min ?? -1e9, Math.min(f.max ?? 1e9, cur + dir * step)).toFixed(4));
        totalChecks++;
        const bt = runOnSlice(discoveryCandles, auxDisc, { ...candidateParams, [f.key]: nextVal });
        if (bt.summary.netProfitPercent > 0 && bt.summary.totalClosedTrades >= 6) {
          passChecks++;
        }
      }
    }
    return totalChecks > 0 ? Math.round((passChecks / totalChecks) * 100) : 100;
  };

  const toCandidateResult = (rec: TrialRecord, rank: number): GeneralOptimizerCandidateResult => {
    const valBt = validationCandles.length >= 40 ? runOnSlice(validationCandles, auxVal, rec.params) : null;
    return {
      rank,
      params: rec.params,
      changedKeys: rec.changedKeys,
      stageLabel: rec.stageLabel,
      discoveryScore: Number(rec.score.toFixed(2)),
      plateauStabilityPct: computePlateauForParams(rec.params, rec.changedKeys),
      discoverySummary: rec.discSummary,
      validationSummary: valBt ? compactSummary(valBt.summary) : null,
    };
  };

  const topCandidates = finalists.map((t, idx) => toCandidateResult(t, idx + 1));

  // Build Pareto highlights across all 3 core objectives from Discovery pool
  const paretoObjectives: Array<{ objective: GeneralOptimizerObjective; label: string }> = [
    { objective: 'max_winrate_constrained', label: 'بیشترین وین‌ریت (با امیدریاضی مثبت)' },
    { objective: 'balanced_stability', label: 'تعادل سودآوری و پایداری' },
    { objective: 'max_risk_adjusted', label: 'بیشترین بازده به افت سرمایه (Ret/DD)' },
  ];

  const paretoHighlights = paretoObjectives.map(({ objective, label }) => {
    const bestForObj = [...allTrials].sort(
      (a, b) =>
        scoreGeneralSummary(b.discSummary, b.payoffRatio, objective) -
        scoreGeneralSummary(a.discSummary, a.payoffRatio, objective)
    )[0];
    return {
      objective,
      label,
      candidate: toCandidateResult(bestForObj ?? sortedTrials[0], 1),
    };
  });

  const attribution = [...singleFieldAttributions.values()]
    .sort((a, b) => b.deltaObjective - a.deltaObjective)
    .slice(0, 12);

  return {
    id: `gopt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    strategyId: def.id,
    strategyName: def.name,
    datasetId: input.datasetId,
    symbol: input.symbol,
    timeframe: input.timeframe,
    objective: input.objective,
    selectedGroups: input.selectedGroups,
    evaluationsCount: evalCount,
    durationMs: Math.round(performance.now() - startedAt),
    baselineDiscovery: baselineDiscSummary,
    baselineValidation: baselineValSummary,
    bestCandidate: topCandidates[0] ?? null,
    topCandidates,
    paretoHighlights,
    attribution,
    warnings,
    createdAt: Date.now(),
  };
}
