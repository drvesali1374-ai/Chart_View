import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Layers, Play, Sparkles, Square, Trash2 } from 'lucide-react';
import {
  buildNumericSweepRange,
  runGeneralMultiStageOptimizationAsync,
  runParameterSweepAsync,
  runWalkForwardStability,
  type OptimizationMetricKey,
  type SweepCandidateResult,
  type WalkForwardWindowResult,
} from '../../core/strategies/optimizer';
import type { Candle, MarketType, TimeframeId } from '../../types/market';
import type {
  BacktestAccountConfig,
  GeneralOptimizationRun,
  GeneralOptimizerObjective,
  PersistedOptimizerConfig,
  PinnedStrategyRun,
  StrategyBacktestResult,
  StrategyDefinition,
  StrategyParamGroup,
} from '../../types/strategy';
import { EquityCurveChart } from './EquityCurveChart';

interface StrategyOptimizerViewProps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  strategyDef: StrategyDefinition<any>;
  datasetId: string;
  symbol: string;
  exchange: string;
  marketType: MarketType;
  timeframe: TimeframeId;
  candles: Candle[];
  auxCandles?: Candle[];
  auxDataError?: string | null;
  baseParams: Record<string, unknown>;
  account: BacktestAccountConfig;
  currentResult: StrategyBacktestResult | null;
  pinnedRuns: PinnedStrategyRun[];
  config: PersistedOptimizerConfig;
  onChangeConfig: (next: PersistedOptimizerConfig) => void;
  sweepResults: SweepCandidateResult[];
  onChangeSweepResults: (next: SweepCandidateResult[]) => void;
  wfResults: WalkForwardWindowResult[];
  onChangeWfResults: (next: WalkForwardWindowResult[]) => void;
  onApplyParams: (nextParams: Record<string, unknown>) => void;
  onLoadPinnedRun: (run: PinnedStrategyRun) => void;
  onDeletePinnedRun: (id: string) => Promise<void>;
  optimizationRuns?: GeneralOptimizationRun[];
  onSaveOptimizationRun?: (run: GeneralOptimizationRun) => Promise<void> | void;
  onDeleteOptimizationRun?: (id: string) => Promise<void> | void;
}

export const DEFAULT_OPTIMIZER_RANGES: Record<string, { min: number; max: number; step: number }> = {
  // Trend-Staged
  minBars: { min: 6, max: 24, step: 3 },
  maxBars: { min: 25, max: 70, step: 15 },
  minMovePercent: { min: 1.0, max: 4.5, step: 0.5 },
  gapBars: { min: 2, max: 14, step: 3 },
  entryWindowMultiplier: { min: 1, max: 5, step: 0.5 },
  tpPercentM: { min: 30, max: 110, step: 20 },
  slPercentK: { min: 15, max: 55, step: 10 },
  pos1SizePct: { min: 10, max: 30, step: 5 },
  pos2SizePct: { min: 15, max: 45, step: 10 },
  pos3SizePct: { min: 20, max: 60, step: 10 },
  // Fake Breakout
  atrPeriod: { min: 7, max: 28, step: 7 },
  rsiPeriod: { min: 7, max: 21, step: 7 },
  avgVolPeriod: { min: 20, max: 80, step: 20 },
  lookback: { min: 20, max: 80, step: 15 },
  rsiLongThreshold: { min: 20, max: 45, step: 5 },
  rsiShortThreshold: { min: 55, max: 80, step: 5 },
  volMultLong: { min: 0.1, max: 1.5, step: 0.2 },
  volMultShort: { min: 0.1, max: 1.5, step: 0.2 },
  breakAtrMultiplierLong: { min: 0.1, max: 0.8, step: 0.1 },
  breakAtrMultiplierShort: { min: 0.1, max: 0.8, step: 0.1 },
  breakSequenceLifetime: { min: 10, max: 60, step: 10 },
  tpLongMult: { min: 10, max: 35, step: 5 },
  slLongMult: { min: 3, max: 12, step: 3 },
  tpShortMult: { min: 12, max: 40, step: 6 },
  slShortMult: { min: 2, max: 10, step: 2 },
  longFixedTp: { min: 2, max: 12, step: 2 },
  longFixedSl: { min: 2, max: 10, step: 2 },
  shortFixedTp: { min: 2, max: 12, step: 2 },
  shortFixedSl: { min: 2, max: 10, step: 2 },
  p2TpLongMult: { min: 10, max: 35, step: 5 },
  p2SlLongMult: { min: 3, max: 12, step: 3 },
  p2TpShortMult: { min: 12, max: 40, step: 6 },
  p2SlShortMult: { min: 2, max: 10, step: 2 },
  p2LongFixedTp: { min: 2, max: 12, step: 2 },
  p2LongFixedSl: { min: 2, max: 10, step: 2 },
  p2ShortFixedTp: { min: 2, max: 12, step: 2 },
  p2ShortFixedSl: { min: 2, max: 10, step: 2 },
  p3TpLongMult: { min: 10, max: 35, step: 5 },
  p3SlLongMult: { min: 3, max: 12, step: 3 },
  p3TpShortMult: { min: 12, max: 40, step: 6 },
  p3SlShortMult: { min: 2, max: 10, step: 2 },
  p3LongFixedTp: { min: 2, max: 12, step: 2 },
  p3LongFixedSl: { min: 2, max: 10, step: 2 },
  p3ShortFixedTp: { min: 2, max: 12, step: 2 },
  p3ShortFixedSl: { min: 2, max: 10, step: 2 },
  positionSizePct: { min: 10, max: 50, step: 10 },
  // Key Price Levels
  keyLevelLookbackBars: { min: 40, max: 200, step: 40 },
  keyLevelMinTouches: { min: 2, max: 5, step: 1 },
  keyLevelClusterTolerancePct: { min: 0.1, max: 0.8, step: 0.15 },
  keyLevelMaxCount: { min: 2, max: 8, step: 2 },
  // Auxiliary Fake Breakout
  auxAtrPeriod: { min: 7, max: 21, step: 7 },
  auxRsiPeriod: { min: 7, max: 21, step: 7 },
  auxLookback: { min: 15, max: 60, step: 15 },
  auxBreakAtrMultiplierLong: { min: 0.1, max: 0.6, step: 0.1 },
  auxBreakAtrMultiplierShort: { min: 0.1, max: 0.6, step: 0.1 },
};

const OBJECTIVE_LABELS: Record<OptimizationMetricKey, string> = {
  netProfitPercent: 'درصد سود خالص (%)',
  profitFactor: 'ضریب سودآوری (Profit Factor)',
  returnOverMaxDrawdown: 'نسبت بازده به Max Drawdown',
  winRate: 'نرخ برد معاملات (%)',
  cycleSuccessRate: 'نرخ موفقیت چرخه‌ها (%)',
  expectancyPerTrade: 'امید ریاضی هر معامله ($)',
};

export function createDefaultOptimizerConfig(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  strategyDef: StrategyDefinition<any>
): PersistedOptimizerConfig {
  const numericFields = strategyDef.parameterSchema.filter(
    (f) => f.type === 'number' || f.type === 'nullable_number'
  );
  const param1Key =
    strategyDef.id === 'fake_breakout_v1'
      ? 'breakAtrMultiplierLong'
      : numericFields.some((f) => f.key === 'tpPercentM')
        ? 'tpPercentM'
        : numericFields[0]?.key ?? 'tpPercentM';
  const param2Key =
    strategyDef.id === 'fake_breakout_v1'
      ? 'rsiLongThreshold'
      : numericFields.some((f) => f.key === 'slPercentK')
        ? 'slPercentK'
        : numericFields[1]?.key ?? 'slPercentK';
  const r1 = DEFAULT_OPTIMIZER_RANGES[param1Key] ?? { min: 1, max: 10, step: 1 };
  const r2 = DEFAULT_OPTIMIZER_RANGES[param2Key] ?? { min: 1, max: 10, step: 1 };
  return {
    param1Key,
    p1Min: r1.min,
    p1Max: r1.max,
    p1Step: r1.step,
    useParam2: true,
    param2Key,
    p2Min: r2.min,
    p2Max: r2.max,
    p2Step: r2.step,
    objective: 'netProfitPercent',
    wfSegments: 4,
    updatedAt: Date.now(),
  };
}

const PARAM_GROUP_LABELS_FA: Record<StrategyParamGroup, string> = {
  setup_trigger: 'معماری Setup/Trigger',
  key_levels: 'سطوح مهم/مرجع',
  htf_levels: 'سطوح HTF',
  psychology: 'روان‌شناسی و تله جمعیت',
  indicators: 'اندیکاتورها',
  breakout: 'شکست و بازیابی',
  filters: 'فیلترهای ورود',
  trend: 'تشخیص روند',
  risk: 'TP / SL',
  exit_management: 'مدیریت خروج (BE/Trail)',
  stage_p2: 'مرحله P2',
  stage_p3: 'مرحله P3',
  sizing: 'مدیریت حجم',
  aux_breakout: 'خروج کمکی',
};

const GENERAL_OBJECTIVE_LABELS: Record<GeneralOptimizerObjective, string> = {
  balanced_stability: 'تعادل سودآوری و پایداری',
  max_winrate_constrained: 'بیشترین وین‌ریت (با امیدریاضی مثبت)',
  max_risk_adjusted: 'بیشترین بازده به افت سرمایه (Ret/DD)',
  profit_factor: 'بیشترین Profit Factor',
};

export function StrategyOptimizerView({
  strategyDef,
  datasetId,
  symbol,
  exchange,
  marketType,
  timeframe,
  candles,
  auxCandles,
  auxDataError = null,
  baseParams,
  account,
  currentResult,
  pinnedRuns,
  config,
  onChangeConfig,
  sweepResults,
  onChangeSweepResults,
  wfResults,
  onChangeWfResults,
  onApplyParams,
  onLoadPinnedRun,
  onDeletePinnedRun,
  optimizationRuns = [],
  onSaveOptimizationRun,
  onDeleteOptimizationRun,
}: StrategyOptimizerViewProps) {
  const numericFields = useMemo(
    () =>
      strategyDef.parameterSchema.filter(
        (f) => f.type === 'number' || f.type === 'nullable_number'
      ),
    [strategyDef]
  );

  const availableGroups = useMemo(() => {
    const seen = new Set<StrategyParamGroup>();
    const list: StrategyParamGroup[] = [];
    for (const f of strategyDef.parameterSchema) {
      if (!seen.has(f.group)) {
        seen.add(f.group);
        list.push(f.group);
      }
    }
    return list;
  }, [strategyDef]);

  const [selectedGroups, setSelectedGroups] = useState<StrategyParamGroup[]>(availableGroups);
  useEffect(() => {
    setSelectedGroups(availableGroups);
    setActiveGeneralRun(null);
  }, [strategyDef.id, availableGroups]);

  const [generalObjective, setGeneralObjective] =
    useState<GeneralOptimizerObjective>('balanced_stability');
  const [generalBudget, setGeneralBudget] = useState(110);
  const [generalRunning, setGeneralRunning] = useState(false);
  const [generalProgress, setGeneralProgress] = useState<{
    done: number;
    total: number;
    stageLabel: string;
  }>({ done: 0, total: 0, stageLabel: '' });
  const [activeGeneralRun, setActiveGeneralRun] = useState<GeneralOptimizationRun | null>(null);
  const generalAbortRef = useRef<AbortController | null>(null);

  const displayedGeneralRun = activeGeneralRun ?? optimizationRuns[0] ?? null;

  const {
    param1Key,
    p1Min,
    p1Max,
    p1Step,
    useParam2,
    param2Key,
    p2Min,
    p2Max,
    p2Step,
    wfSegments,
  } = config;
  const objective = (config.objective as OptimizationMetricKey) || 'netProfitPercent';

  const [sweeping, setSweeping] = useState(false);
  const [sweepProgress, setSweepProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: 0,
  });
  const abortRef = useRef<AbortController | null>(null);

  const patchConfig = (patch: Partial<PersistedOptimizerConfig>) => {
    onChangeConfig({
      ...config,
      ...patch,
      updatedAt: Date.now(),
    });
  };

  const handleParam1Change = (key: string) => {
    const defRange = DEFAULT_OPTIMIZER_RANGES[key];
    patchConfig({
      param1Key: key,
      ...(defRange
        ? { p1Min: defRange.min, p1Max: defRange.max, p1Step: defRange.step }
        : {}),
    });
  };

  const handleParam2Change = (key: string) => {
    const defRange = DEFAULT_OPTIMIZER_RANGES[key];
    patchConfig({
      param2Key: key,
      ...(defRange
        ? { p2Min: defRange.min, p2Max: defRange.max, p2Step: defRange.step }
        : {}),
    });
  };

  const handleRunSweep = async () => {
    if (candles.length === 0 || sweeping || auxDataError) return;
    const p1Vals = buildNumericSweepRange(p1Min, p1Max, p1Step, 10);
    const p2Vals =
      useParam2 && param2Key !== param1Key
        ? buildNumericSweepRange(p2Min, p2Max, p2Step, 10)
        : undefined;

    const controller = new AbortController();
    abortRef.current = controller;
    setSweeping(true);
    setSweepProgress({ done: 0, total: p1Vals.length * (p2Vals?.length ?? 1) });

    try {
      const results = await runParameterSweepAsync({
        strategyId: strategyDef.id,
        datasetId,
        symbol,
        exchange,
        marketType,
        timeframe,
        candles,
        auxCandles,
        baseParams,
        account,
        param1Key,
        param1Values: p1Vals,
        param2Key: p2Vals ? param2Key : undefined,
        param2Values: p2Vals,
        objective,
        signal: controller.signal,
        onProgress: (done, total) => setSweepProgress({ done, total }),
      });
      onChangeSweepResults(results);
    } finally {
      setSweeping(false);
      abortRef.current = null;
    }
  };

  const handleRunWalkForward = () => {
    if (candles.length === 0 || auxDataError) return;
    const windows = runWalkForwardStability({
      strategyId: strategyDef.id,
      datasetId,
      symbol,
      exchange,
      marketType,
      timeframe,
      candles,
      auxCandles,
      params: baseParams,
      account,
      segmentsCount: wfSegments,
    });
    onChangeWfResults(windows);
  };

  const handleRunGeneralOptimization = async () => {
    if (candles.length === 0 || generalRunning || auxDataError || selectedGroups.length === 0) return;
    const controller = new AbortController();
    generalAbortRef.current = controller;
    setGeneralRunning(true);
    setGeneralProgress({ done: 0, total: generalBudget, stageLabel: 'شروع ارزیابی پایه...' });
    try {
      const run = await runGeneralMultiStageOptimizationAsync({
        strategyId: strategyDef.id,
        datasetId,
        symbol,
        exchange,
        marketType,
        timeframe,
        candles,
        auxCandles,
        baseParams,
        account,
        selectedGroups,
        objective: generalObjective,
        maxEvaluationsBudget: generalBudget,
        signal: controller.signal,
        onProgress: (done, total, stageLabel) =>
          setGeneralProgress({ done, total, stageLabel }),
      });
      setActiveGeneralRun(run);
      await onSaveOptimizationRun?.(run);
    } finally {
      setGeneralRunning(false);
      generalAbortRef.current = null;
    }
  };

  // Build 2D Heatmap structure if sweepResults has param2
  const heatmapData = useMemo(() => {
    if (sweepResults.length === 0 || !sweepResults[0].param2Key) return null;
    const p1Set = Array.from(new Set(sweepResults.map((r) => r.param1Value))).sort((a, b) => a - b);
    const p2Set = Array.from(
      new Set(sweepResults.map((r) => r.param2Value).filter((v): v is number => v !== undefined))
    ).sort((a, b) => a - b);
    const map = new Map<string, SweepCandidateResult>();
    let minScore = Infinity;
    let maxScore = -Infinity;
    for (const r of sweepResults) {
      map.set(`${r.param1Value}_${r.param2Value}`, r);
      if (r.score < minScore) minScore = r.score;
      if (r.score > maxScore) maxScore = r.score;
    }
    return { p1Set, p2Set, map, minScore, maxScore };
  }, [sweepResults]);

  const p1Label = numericFields.find((f) => f.key === param1Key)?.label ?? param1Key;
  const p2Label = numericFields.find((f) => f.key === param2Key)?.label ?? param2Key;

  return (
    <div className="space-y-5">
      {/* 0. General Multi-Stage Optimizer (Works across ALL built-in & promoted strategies) */}
      <section className="rounded-xl border border-violet-500/30 bg-[#0e1420] p-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-violet-400" />
              بهینه‌سازی چندمرحله‌ای هوشمند ({strategyDef.shortName})
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              تقسیم خودکار ۷۰٪ Discovery و ۳۰٪ Validation بدون لمس داده تست · مرحله ۱ (خروج/ریسک) ← مرحله ۲ (فیلترها/ستاپ) ← مرحله ۳ (هم‌افزایی دوپارامتری) + خروجی ۳ گزینه‌ای پارتو
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="هدف بهینه‌سازی چندمرحله‌ای"
              value={generalObjective}
              onChange={(e) => setGeneralObjective(e.target.value as GeneralOptimizerObjective)}
              className="rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-xs text-slate-100"
            >
              {Object.entries(GENERAL_OBJECTIVE_LABELS).map(([k, lbl]) => (
                <option key={k} value={k}>
                  {lbl}
                </option>
              ))}
            </select>
            <div className="flex items-center gap-1 rounded-lg border border-slate-700 bg-[#0b0f17] px-2 py-1 text-xs">
              <span className="text-[11px] text-slate-400">بودجه:</span>
              <input
                type="number"
                dir="ltr"
                min={30}
                max={240}
                step={10}
                value={generalBudget}
                onChange={(e) =>
                  setGeneralBudget(Math.max(30, Math.min(240, Number(e.target.value) || 80)))
                }
                className="w-14 bg-transparent font-mono-tabular text-slate-100 text-center focus:outline-none"
              />
            </div>
            {generalRunning ? (
              <button
                type="button"
                onClick={() => generalAbortRef.current?.abort()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/20 border border-rose-500/40 text-xs text-rose-200 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                <span>توقف ({generalProgress.done}/{generalProgress.total})</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={candles.length < 80 || Boolean(auxDataError) || selectedGroups.length === 0}
                onClick={() => void handleRunGeneralOptimization()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-violet-500 hover:bg-violet-400 disabled:opacity-40 text-xs font-semibold text-white cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>اجرای بهینه‌سازی چندمرحله‌ای</span>
              </button>
            )}
          </div>
        </div>

        {/* Selectable Parameter Groups */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>گروه‌های پارامتری مجاز برای جستجو:</span>
            <button
              type="button"
              onClick={() =>
                setSelectedGroups(
                  selectedGroups.length === availableGroups.length ? [] : availableGroups
                )
              }
              className="text-sky-400 hover:underline cursor-pointer"
            >
              {selectedGroups.length === availableGroups.length ? 'لغو همه' : 'انتخاب همه'}
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {availableGroups.map((grp) => {
              const active = selectedGroups.includes(grp);
              return (
                <button
                  key={grp}
                  type="button"
                  onClick={() =>
                    setSelectedGroups((prev) =>
                      prev.includes(grp) ? prev.filter((g) => g !== grp) : [...prev, grp]
                    )
                  }
                  className={`px-2.5 py-1 rounded-lg border text-[11px] cursor-pointer transition-colors ${
                    active
                      ? 'border-violet-500/50 bg-violet-500/15 text-violet-200 font-medium'
                      : 'border-slate-800 bg-[#0b0f17] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {PARAM_GROUP_LABELS_FA[grp] ?? grp}
                </button>
              );
            })}
          </div>
        </div>

        {generalRunning && (
          <div className="rounded-lg border border-sky-500/35 bg-sky-500/10 px-3 py-2 text-xs text-sky-200 flex items-center justify-between gap-2">
            <span>{generalProgress.stageLabel}</span>
            <span dir="ltr" className="font-mono-tabular">
              {generalProgress.done} / {generalProgress.total}
            </span>
          </div>
        )}

        {displayedGeneralRun && (
          <div className="space-y-4 pt-2 border-t border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2 text-slate-300">
                <Layers className="w-3.5 h-3.5 text-violet-400" />
                <span>
                  نتیجه بهینه‌سازی روی <bdi dir="ltr" className="font-mono-tabular">{displayedGeneralRun.symbol} {displayedGeneralRun.timeframe}</bdi>
                </span>
                <span className="text-[11px] text-slate-400 font-mono-tabular" dir="ltr">
                  ({displayedGeneralRun.evaluationsCount} evals · {displayedGeneralRun.durationMs}ms)
                </span>
              </div>
              <div className="text-[11px] text-slate-400 font-mono-tabular" dir="ltr">
                Base Disc: {displayedGeneralRun.baselineDiscovery.netProfitPercent}% (WR {displayedGeneralRun.baselineDiscovery.winRate}%, PF {displayedGeneralRun.baselineDiscovery.profitFactor})
                {displayedGeneralRun.baselineValidation
                  ? ` | Base Val: ${displayedGeneralRun.baselineValidation.netProfitPercent}% (WR ${displayedGeneralRun.baselineValidation.winRate}%)`
                  : ''}
              </div>
            </div>

            {displayedGeneralRun.warnings.length > 0 && (
              <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                {displayedGeneralRun.warnings.join(' · ')}
              </div>
            )}

            {/* 3 Pareto Objective Highlights */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {displayedGeneralRun.paretoHighlights.map((item) => {
                const c = item.candidate;
                const d = c.discoverySummary;
                const v = c.validationSummary;
                return (
                  <div
                    key={item.objective}
                    className="rounded-xl border border-slate-800 bg-[#0b0f17] p-3 space-y-2 flex flex-col justify-between"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-violet-200">{item.label}</span>
                        <span dir="ltr" className="text-[10.5px] font-mono-tabular text-slate-400">
                          Plateau {c.plateauStabilityPct}%
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-[11px] pt-1">
                        <div className="rounded border border-slate-800/80 bg-[#0e1420] p-2">
                          <div className="text-slate-400">Discovery (70%)</div>
                          <div dir="ltr" className={`font-mono-tabular font-semibold ${d.netProfitPercent >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                            {d.netProfitPercent >= 0 ? '+' : ''}{d.netProfitPercent}% · WR {d.winRate}%
                          </div>
                          <div dir="ltr" className="font-mono-tabular text-[10px] text-slate-400">
                            PF {d.profitFactor} · DD -{d.maxDrawdownPercent}% · N={d.totalClosedTrades}
                          </div>
                        </div>
                        <div className="rounded border border-slate-800/80 bg-[#0e1420] p-2">
                          <div className="text-slate-400">Validation (30%)</div>
                          {v ? (
                            <>
                              <div dir="ltr" className={`font-mono-tabular font-semibold ${v.netProfitPercent >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                                {v.netProfitPercent >= 0 ? '+' : ''}{v.netProfitPercent}% · WR {v.winRate}%
                              </div>
                              <div dir="ltr" className="font-mono-tabular text-[10px] text-slate-400">
                                PF {v.profitFactor} · DD -{v.maxDrawdownPercent}% · N={v.totalClosedTrades}
                              </div>
                            </>
                          ) : (
                            <div className="text-slate-500">داده ناکافی</div>
                          )}
                        </div>
                      </div>
                      {c.changedKeys.length > 0 && (
                        <div className="text-[10.5px] text-slate-400 truncate" title={c.changedKeys.join(', ')}>
                          تغییرات ({c.changedKeys.length}):{' '}
                          <span dir="ltr" className="font-mono-tabular text-slate-300">
                            {c.changedKeys.slice(0, 4).join(', ')}
                            {c.changedKeys.length > 4 ? '…' : ''}
                          </span>
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => onApplyParams(c.params)}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-300 text-xs font-medium cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>اعمال این گزینه به استراتژی</span>
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Parameter Attribution */}
            {displayedGeneralRun.attribution.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-slate-200">
                  سهم پارامترها و هم‌افزایی‌ها (Parameter Attribution)
                </div>
                <div className="overflow-x-auto rounded-lg border border-slate-800">
                  <table className="w-full text-right text-[11px] border-collapse">
                    <thead>
                      <tr className="bg-[#0b0f17] text-slate-400">
                        <th className="px-2.5 py-1.5">پارامتر</th>
                        <th className="px-2.5 py-1.5">نوع</th>
                        <th className="px-2.5 py-1.5 text-left">پایه ← بهینه</th>
                        <th className="px-2.5 py-1.5 text-left">Δ امتیاز</th>
                        <th className="px-2.5 py-1.5 text-left">Δ وین‌ریت</th>
                        <th className="px-2.5 py-1.5 text-left">Δ بازده</th>
                      </tr>
                    </thead>
                    <tbody>
                      {displayedGeneralRun.attribution.slice(0, 8).map((a) => (
                        <tr key={a.paramKey} className="border-t border-slate-800/70">
                          <td className="px-2.5 py-1.5 text-slate-200">{a.label}</td>
                          <td className="px-2.5 py-1.5 text-slate-400">
                            {a.effectType === 'interaction' ? 'برهم‌کنش' : 'تکی'}
                          </td>
                          <td dir="ltr" className="px-2.5 py-1.5 font-mono-tabular text-slate-300 text-left">
                            {String(a.baselineValue ?? '—')} → {String(a.bestValue ?? '—')}
                          </td>
                          <td dir="ltr" className="px-2.5 py-1.5 font-mono-tabular text-emerald-300 text-left">
                            +{a.deltaObjective}
                          </td>
                          <td dir="ltr" className={`px-2.5 py-1.5 font-mono-tabular text-left ${a.deltaWinRatePct >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                            {a.deltaWinRatePct >= 0 ? '+' : ''}{a.deltaWinRatePct}%
                          </td>
                          <td dir="ltr" className={`px-2.5 py-1.5 font-mono-tabular text-left ${a.deltaReturnPct >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                            {a.deltaReturnPct >= 0 ? '+' : ''}{a.deltaReturnPct}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Saved Run History */}
            {optimizationRuns.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-400">
                  سوابق ذخیره‌شده بهینه‌سازی ({optimizationRuns.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {optimizationRuns.slice(0, 8).map((r) => (
                    <div
                      key={r.id}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] ${
                        displayedGeneralRun.id === r.id
                          ? 'border-violet-500/50 bg-violet-500/15 text-violet-200'
                          : 'border-slate-800 bg-[#0b0f17] text-slate-300'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setActiveGeneralRun(r)}
                        className="cursor-pointer font-mono-tabular"
                        dir="ltr"
                      >
                        {r.symbol} {r.timeframe} · {r.bestCandidate?.discoverySummary.netProfitPercent ?? 0}%
                      </button>
                      {onDeleteOptimizationRun && (
                        <button
                          type="button"
                          aria-label="حذف سابقه"
                          onClick={() => void onDeleteOptimizationRun(r.id)}
                          className="text-slate-500 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 1. Parameter Sweep / Grid Optimizer */}
      <section className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              بهینه‌سازی پارامترها (۱ بعدی و ۲ بعدی + Heatmap)
            </h3>
            <p className="text-[11px] text-slate-400">
              بررسی تمام ترکیب‌های پارامتری روی {candles.length.toLocaleString('en-US')} کندل بازه فعلی
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              aria-label="شاخص هدف بهینه‌سازی"
              value={objective}
              onChange={(e) => patchConfig({ objective: e.target.value as OptimizationMetricKey })}
              className="rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-xs text-slate-100"
            >
              {Object.entries(OBJECTIVE_LABELS).map(([k, lbl]) => (
                <option key={k} value={k}>
                  هدف: {lbl}
                </option>
              ))}
            </select>
            {sweeping ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/20 border border-rose-500/40 text-xs text-rose-200 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                <span>توقف ({sweepProgress.done}/{sweepProgress.total})</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={candles.length === 0 || Boolean(auxDataError)}
                onClick={handleRunSweep}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-xs font-semibold text-slate-950 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>شروع بهینه‌سازی</span>
              </button>
            )}
          </div>
        </div>

        {auxDataError && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            {auxDataError}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-slate-200">پارامتر اول</span>
              <select
                value={param1Key}
                onChange={(e) => handleParam1Change(e.target.value)}
                className="rounded border border-slate-700 bg-[#0e1420] px-2 py-1 text-xs text-slate-100"
              >
                {numericFields.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <label className="space-y-1 text-[11px] text-slate-400">
                <span>شروع</span>
                <input
                  type="number"
                  dir="ltr"
                  step="any"
                  value={p1Min}
                  onChange={(e) => patchConfig({ p1Min: Number(e.target.value) })}
                  className="w-full rounded border border-slate-700 bg-[#0e1420] px-2 py-1 text-xs font-mono-tabular text-slate-100"
                />
              </label>
              <label className="space-y-1 text-[11px] text-slate-400">
                <span>پایان</span>
                <input
                  type="number"
                  dir="ltr"
                  step="any"
                  value={p1Max}
                  onChange={(e) => patchConfig({ p1Max: Number(e.target.value) })}
                  className="w-full rounded border border-slate-700 bg-[#0e1420] px-2 py-1 text-xs font-mono-tabular text-slate-100"
                />
              </label>
              <label className="space-y-1 text-[11px] text-slate-400">
                <span>گام</span>
                <input
                  type="number"
                  dir="ltr"
                  step="any"
                  value={p1Step}
                  onChange={(e) => patchConfig({ p1Step: Number(e.target.value) })}
                  className="w-full rounded border border-slate-700 bg-[#0e1420] px-2 py-1 text-xs font-mono-tabular text-slate-100"
                />
              </label>
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 font-medium text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useParam2}
                  onChange={(e) => patchConfig({ useParam2: e.target.checked })}
                  className="accent-sky-500"
                />
                <span>پارامتر دوم (Heatmap ۲ بعدی)</span>
              </label>
              {useParam2 && (
                <select
                  value={param2Key}
                  onChange={(e) => handleParam2Change(e.target.value)}
                  className="rounded border border-slate-700 bg-[#0e1420] px-2 py-1 text-xs text-slate-100"
                >
                  {numericFields
                    .filter((f) => f.key !== param1Key)
                    .map((f) => (
                      <option key={f.key} value={f.key}>
                        {f.label}
                      </option>
                    ))}
                </select>
              )}
            </div>
            {useParam2 ? (
              <div className="grid grid-cols-3 gap-2">
                <label className="space-y-1 text-[11px] text-slate-400">
                  <span>شروع</span>
                  <input
                    type="number"
                    dir="ltr"
                    step="any"
                    value={p2Min}
                    onChange={(e) => patchConfig({ p2Min: Number(e.target.value) })}
                    className="w-full rounded border border-slate-700 bg-[#0e1420] px-2 py-1 text-xs font-mono-tabular text-slate-100"
                  />
                </label>
                <label className="space-y-1 text-[11px] text-slate-400">
                  <span>پایان</span>
                  <input
                    type="number"
                    dir="ltr"
                    step="any"
                    value={p2Max}
                    onChange={(e) => patchConfig({ p2Max: Number(e.target.value) })}
                    className="w-full rounded border border-slate-700 bg-[#0e1420] px-2 py-1 text-xs font-mono-tabular text-slate-100"
                  />
                </label>
                <label className="space-y-1 text-[11px] text-slate-400">
                  <span>گام</span>
                  <input
                    type="number"
                    dir="ltr"
                    step="any"
                    value={p2Step}
                    onChange={(e) => patchConfig({ p2Step: Number(e.target.value) })}
                    className="w-full rounded border border-slate-700 bg-[#0e1420] px-2 py-1 text-xs font-mono-tabular text-slate-100"
                  />
                </label>
              </div>
            ) : (
              <p className="text-[11px] text-slate-500 pt-2">
                حالت ۱ بعدی فعال است — برای مشاهده ماتریس حساسیت دوپارامتری، گزینه بالا را فعال کنید.
              </p>
            )}
          </div>
        </div>

        {/* Heatmap Grid */}
        {heatmapData && (
          <div className="space-y-2">
            <div className="text-xs font-medium text-slate-300">
              ماتریس حساسیت ({p1Label} × {p2Label}) بر اساس {OBJECTIVE_LABELS[objective]}
            </div>
            <div className="overflow-x-auto">
              <table dir="ltr" className="w-full border-collapse text-[11px] font-mono-tabular">
                <thead>
                  <tr>
                    <th className="p-1.5 border border-slate-800 bg-[#0b0f17] text-slate-400">
                      {param1Key} \ {param2Key}
                    </th>
                    {heatmapData.p2Set.map((v2) => (
                      <th key={v2} className="p-1.5 border border-slate-800 bg-[#0b0f17] text-slate-300">
                        {v2}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {heatmapData.p1Set.map((v1) => (
                    <tr key={v1}>
                      <td className="p-1.5 border border-slate-800 bg-[#0b0f17] text-slate-300 font-semibold text-center">
                        {v1}
                      </td>
                      {heatmapData.p2Set.map((v2) => {
                        const cell = heatmapData.map.get(`${v1}_${v2}`);
                        if (!cell) {
                          return (
                            <td key={v2} className="p-1.5 border border-slate-800 text-center text-slate-600">
                              —
                            </td>
                          );
                        }
                        const span = Math.max(1e-6, heatmapData.maxScore - heatmapData.minScore);
                        const norm = (cell.score - heatmapData.minScore) / span;
                        const bg =
                          cell.score >= 0
                            ? `rgba(16, 185, 129, ${(0.12 + norm * 0.42).toFixed(2)})`
                            : `rgba(244, 63, 94, ${(0.15 + (1 - norm) * 0.35).toFixed(2)})`;
                        return (
                          <td
                            key={v2}
                            onClick={() => onApplyParams(cell.params)}
                            title="برای اعمال این ترکیب کلیک کنید"
                            style={{ backgroundColor: bg }}
                            className="p-1.5 border border-slate-800 text-center text-slate-100 cursor-pointer hover:ring-1 hover:ring-sky-400"
                          >
                            {cell.score.toFixed(2)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Top Ranked Sweep Results */}
        {sweepResults.length > 0 && (
          <div className="overflow-x-auto rounded-lg border border-slate-800">
            <table className="w-full text-right border-collapse min-w-[700px]">
              <thead>
                <tr className="text-[11px] text-slate-400 bg-[#0b0f17]">
                  <th className="px-3 py-2">#</th>
                  <th className="px-3 py-2 text-left">{param1Key}</th>
                  {sweepResults[0].param2Key && (
                    <th className="px-3 py-2 text-left">{sweepResults[0].param2Key}</th>
                  )}
                  <th className="px-3 py-2 text-left">بازده (%)</th>
                  <th className="px-3 py-2 text-left">Profit Factor</th>
                  <th className="px-3 py-2 text-left">Max DD (%)</th>
                  <th className="px-3 py-2 text-left">Win Rate</th>
                  <th className="px-3 py-2 text-left">چرخه‌ها / معاملات</th>
                  <th className="px-3 py-2 text-left">اقدام</th>
                </tr>
              </thead>
              <tbody>
                {sweepResults.slice(0, 12).map((r, idx) => (
                  <tr key={r.id} className="border-t border-slate-800/70 hover:bg-slate-800/30 text-xs">
                    <td className="px-3 py-1.5 font-mono-tabular text-slate-400">{idx + 1}</td>
                    <td dir="ltr" className="px-3 py-1.5 font-mono-tabular text-slate-100 text-left">
                      {r.param1Value}
                    </td>
                    {r.param2Key && (
                      <td dir="ltr" className="px-3 py-1.5 font-mono-tabular text-slate-100 text-left">
                        {r.param2Value}
                      </td>
                    )}
                    <td
                      dir="ltr"
                      className={`px-3 py-1.5 font-mono-tabular font-semibold text-left ${
                        r.summary.netProfitPercent >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {r.summary.netProfitPercent >= 0 ? '+' : ''}
                      {r.summary.netProfitPercent.toFixed(2)}%
                    </td>
                    <td dir="ltr" className="px-3 py-1.5 font-mono-tabular text-sky-300 text-left">
                      {Number.isFinite(r.summary.profitFactor) ? r.summary.profitFactor.toFixed(2) : '∞'}
                    </td>
                    <td dir="ltr" className="px-3 py-1.5 font-mono-tabular text-rose-400 text-left">
                      -{r.summary.maxDrawdownPercent.toFixed(2)}%
                    </td>
                    <td dir="ltr" className="px-3 py-1.5 font-mono-tabular text-slate-200 text-left">
                      {r.summary.winRate.toFixed(1)}%
                    </td>
                    <td dir="ltr" className="px-3 py-1.5 font-mono-tabular text-slate-400 text-left">
                      {r.summary.totalCycles} / {r.summary.totalClosedTrades}
                    </td>
                    <td className="px-3 py-1.5 text-left">
                      <button
                        type="button"
                        onClick={() => onApplyParams(r.params)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 text-[11px] cursor-pointer"
                      >
                        <Check className="w-3 h-3" />
                        <span>اعمال</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 2. Walk-Forward Time-Window Stability Check */}
      <section className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              بررسی پایداری در زیربازه‌های زمانی (Walk-Forward Split)
            </h3>
            <p className="text-[11px] text-slate-400">
              تقسیم بازه تاریخی به بخش‌های مستقل برای اطمینان از پایداری پارامترهای فعلی در شرایط مختلف بازار
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              aria-label="تعداد زیربازه‌ها"
              value={wfSegments}
              onChange={(e) => patchConfig({ wfSegments: Number(e.target.value) })}
              className="rounded-lg border border-slate-700 bg-[#0b0f17] px-2 py-1.5 text-xs text-slate-200"
            >
              {[3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>
                  {n} بازه زمانی
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={candles.length < 60 || Boolean(auxDataError)}
              onClick={handleRunWalkForward}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#111827] hover:border-sky-500 text-xs text-sky-300 cursor-pointer disabled:opacity-40"
            >
              <Play className="w-3.5 h-3.5" />
              <span>تحلیل پایداری</span>
            </button>
          </div>
        </div>

        {wfResults.length > 0 && (
          <div className="overflow-x-auto rounded-lg border border-slate-800">
            <table className="w-full text-right border-collapse min-w-[650px]">
              <thead>
                <tr className="text-[11px] text-slate-400 bg-[#0b0f17]">
                  <th className="px-3 py-2">بازه</th>
                  <th className="px-3 py-2 text-left">بازه تاریخی (UTC)</th>
                  <th className="px-3 py-2 text-left">کندل‌ها</th>
                  <th className="px-3 py-2 text-left">چرخه‌ها</th>
                  <th className="px-3 py-2 text-left">موفقیت چرخه</th>
                  <th className="px-3 py-2 text-left">نرخ برد</th>
                  <th className="px-3 py-2 text-left">بازده (%)</th>
                  <th className="px-3 py-2 text-left">Max DD (%)</th>
                  <th className="px-3 py-2 text-left">Profit Factor</th>
                </tr>
              </thead>
              <tbody>
                {wfResults.map((w) => (
                  <tr key={w.windowIndex} className="border-t border-slate-800/70 text-xs">
                    <td className="px-3 py-2 font-medium text-slate-200">{w.label}</td>
                    <td dir="ltr" className="px-3 py-2 text-[11px] font-mono-tabular text-slate-400 text-left">
                      {new Date(w.startTimeMs).toISOString().slice(0, 10)} →{' '}
                      {new Date(w.endTimeMs).toISOString().slice(0, 10)}
                    </td>
                    <td dir="ltr" className="px-3 py-2 font-mono-tabular text-slate-300 text-left">
                      {w.candlesCount}
                    </td>
                    <td dir="ltr" className="px-3 py-2 font-mono-tabular text-slate-300 text-left">
                      {w.summary.totalCycles}
                    </td>
                    <td dir="ltr" className="px-3 py-2 font-mono-tabular text-sky-300 text-left">
                      {w.summary.cycleSuccessRate.toFixed(1)}%
                    </td>
                    <td dir="ltr" className="px-3 py-2 font-mono-tabular text-slate-200 text-left">
                      {w.summary.winRate.toFixed(1)}%
                    </td>
                    <td
                      dir="ltr"
                      className={`px-3 py-2 font-mono-tabular font-semibold text-left ${
                        w.summary.netProfitPercent >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {w.summary.netProfitPercent >= 0 ? '+' : ''}
                      {w.summary.netProfitPercent.toFixed(2)}%
                    </td>
                    <td dir="ltr" className="px-3 py-2 font-mono-tabular text-rose-400 text-left">
                      -{w.summary.maxDrawdownPercent.toFixed(2)}%
                    </td>
                    <td dir="ltr" className="px-3 py-2 font-mono-tabular text-sky-300 text-left">
                      {Number.isFinite(w.summary.profitFactor) ? w.summary.profitFactor.toFixed(2) : '∞'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 3. Pinned Runs Comparison */}
      <section className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">
            مقایسه اجراهای پین‌شده ({pinnedRuns.length})
          </h3>
          <p className="text-[11px] text-slate-400">
            از دکمه «پین» در نوار تنظیمات استفاده کنید تا نتایج مختلف را در کنار هم مقایسه کنید.
          </p>
        </div>

        {currentResult && pinnedRuns.length > 0 && (
          <EquityCurveChart
            equityCurve={currentResult.equityCurve}
            initialCapital={currentResult.account.initialCapital}
            pinnedRuns={pinnedRuns}
            comparisonMode={true}
          />
        )}

        {pinnedRuns.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 p-5 text-center text-xs text-slate-500">
            هنوز هیچ اجرایی پین نشده است.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-800">
            <table className="w-full text-right border-collapse min-w-[820px]">
              <thead>
                <tr className="text-[11px] text-slate-400 bg-[#0b0f17]">
                  <th className="px-3 py-2">عنوان اجرا</th>
                  <th className="px-3 py-2 text-left">نماد / تایم‌فریم</th>
                  <th className="px-3 py-2">منبع / مدیریت خروج</th>
                  <th className="px-3 py-2 text-left">بازده (%)</th>
                  <th className="px-3 py-2 text-left">سود خالص ($)</th>
                  <th className="px-3 py-2 text-left">Profit Factor</th>
                  <th className="px-3 py-2 text-left">Max DD (%)</th>
                  <th className="px-3 py-2 text-left">چرخه‌ها / TP</th>
                  <th className="px-3 py-2 text-left">اقدام</th>
                </tr>
              </thead>
              <tbody>
                {pinnedRuns.map((run) => {
                  const fbStats = run.summary.fakeBreakoutStats;
                  const levelMode =
                    fbStats?.levelSourceMode ??
                    (run.params?.levelSourceMode as string | undefined);
                  const auxEnabled =
                    fbStats?.auxEnabled ?? Boolean(run.params?.enableAuxExit);
                  const auxTf =
                    fbStats?.auxTimeframe ?? (run.params?.auxTimeframe as string | undefined);
                  const auxCount = fbStats?.auxExitsTriggered ?? fbStats?.auxExitCount ?? 0;

                  return (
                    <tr key={run.id} className="border-t border-slate-800/70 text-xs">
                      <td className="px-3 py-2 font-medium text-slate-100">{run.label}</td>
                      <td dir="ltr" className="px-3 py-2 font-mono-tabular text-slate-300 text-left">
                        {run.symbol} · {run.timeframe}
                      </td>
                      <td className="px-3 py-2 text-[11px]">
                        {run.strategyId === 'fake_breakout_v1' ? (
                          <div className="flex flex-wrap items-center gap-1">
                            <span
                              className={`px-1.5 py-0.5 rounded border ${
                                levelMode === 'key_price_levels'
                                  ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                                  : 'bg-slate-800 border-slate-700 text-slate-300'
                              }`}
                            >
                              {levelMode === 'key_price_levels' ? 'سطوح مهم' : 'روز قبل'}
                            </span>
                            {auxEnabled ? (
                              <span className="px-1.5 py-0.5 rounded border bg-cyan-500/15 border-cyan-500/35 text-cyan-300 font-mono-tabular">
                                کمکی {auxTf ?? ''} ({auxCount}×)
                              </span>
                            ) : (
                              <span className="px-1.5 py-0.5 rounded border bg-slate-900 border-slate-800 text-slate-500">
                                بدون کمکی
                              </span>
                            )}
                            {(Boolean(fbStats?.multiStageEnabled) || Boolean(run.params?.enableP2)) && (
                              <span className="px-1.5 py-0.5 rounded border bg-sky-500/15 border-sky-500/35 text-sky-300 font-mono-tabular">
                                {Boolean(fbStats?.p3Enabled) || Boolean(run.params?.enableP3)
                                  ? 'P1→P2→P3'
                                  : 'P1→P2'}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">
                            روند مرحله‌ای ({String(run.params?.trendSearchMethod ?? 'no_overlap')})
                          </span>
                        )}
                      </td>
                      <td
                        dir="ltr"
                        className={`px-3 py-2 font-mono-tabular font-semibold text-left ${
                          run.summary.netProfitPercent >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {run.summary.netProfitPercent >= 0 ? '+' : ''}
                        {run.summary.netProfitPercent.toFixed(2)}%
                      </td>
                      <td dir="ltr" className="px-3 py-2 font-mono-tabular text-slate-200 text-left">
                        ${run.summary.netProfit.toFixed(2)}
                      </td>
                      <td dir="ltr" className="px-3 py-2 font-mono-tabular text-sky-300 text-left">
                        {Number.isFinite(run.summary.profitFactor)
                          ? run.summary.profitFactor.toFixed(2)
                          : '∞'}
                      </td>
                      <td dir="ltr" className="px-3 py-2 font-mono-tabular text-rose-400 text-left">
                        -{run.summary.maxDrawdownPercent.toFixed(2)}%
                      </td>
                      <td dir="ltr" className="px-3 py-2 font-mono-tabular text-slate-300 text-left">
                        {run.summary.totalCycles} / {run.summary.cyclesEndedByTp}
                      </td>
                      <td className="px-3 py-2 text-left">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onLoadPinnedRun(run)}
                            className="px-2 py-0.5 rounded bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 text-[11px] cursor-pointer"
                          >
                            بارگذاری
                          </button>
                          <button
                            type="button"
                            title="حذف"
                            onClick={() => void onDeletePinnedRun(run.id)}
                            className="p-1 rounded text-slate-400 hover:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
