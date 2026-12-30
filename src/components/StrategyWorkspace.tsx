import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  ExternalLink,
  Layers,
  ListChecks,
  Maximize2,
  Minimize2,
  Play,
  Sliders,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { formatPrice, formatTimestamp } from '../core/coordinates';
import {
  mergeFakeBreakoutParams,
  validateAuxTimeframeCompatibility,
} from '../core/strategies/fakeBreakoutStrategy';
import {
  backtestResultToOverlayDataset,
  executeRegisteredStrategy,
  getStrategyDefinition,
  listRegisteredStrategies,
} from '../core/strategies/registry';
import {
  DEFAULT_ACCOUNT_CONFIG,
  mergeTrendStagedParams,
} from '../core/strategies/trendStagedStrategy';
import type {
  SweepCandidateResult,
  WalkForwardWindowResult,
} from '../core/strategies/optimizer';
import {
  deleteOptimizationRunRemote,
  deletePinnedRunRemote,
  deleteStrategyPresetRemote,
  fetchDatasetCandles,
  fetchPinnedRuns,
  fetchStrategyPresets,
  resetPromotedStrategyConfigRemote,
  saveOptimizationRunRemote,
  savePinnedRunRemote,
  saveStrategyPresetRemote,
  type DatasetWithCompat,
} from '../services/api';
import type { PromotedStrategy } from '../types/discovery';
import type {
  Candle,
  StrategyOverlayDataset,
  StrategyOverlayVisibility,
  TimeframeId,
} from '../types/market';
import type {
  BacktestAccountConfig,
  BreakLifecycleRecord,
  GeneralOptimizationRun,
  PersistedOptimizerConfig,
  PinnedStrategyRun,
  StrategyActiveConfig,
  StrategyBacktestResult,
  StrategyCycle,
  StrategyPreset,
  WorkspacePersistedState,
} from '../types/strategy';
import {
  TradingChartCanvas,
  type HoveredCandleInfo,
  type TradingChartHandle,
} from './TradingChartCanvas';
import type { ChartFocusRequest } from './ChartWorkspace';
import { StrategyConfigSidebar } from './strategy/StrategyConfigSidebar';
import { EquityCurveChart } from './strategy/EquityCurveChart';
import { StrategyAnalyticsView } from './strategy/StrategyAnalyticsView';
import { StrategyCyclesTable } from './strategy/StrategyCyclesTable';
import {
  createDefaultOptimizerConfig,
  StrategyOptimizerView,
} from './strategy/StrategyOptimizerView';

type StrategySubTab = 'overview' | 'analytics' | 'cycles' | 'optimizer';

interface StrategyWorkspaceProps {
  datasets: DatasetWithCompat[];
  selectedDatasetId: string | null;
  onSelectDataset: (id: string) => void;
  onGoToDataManager: () => void;
  onSyncOverlay: (
    payload: {
      datasetId: string;
      timeframe: TimeframeId;
      overlay: StrategyOverlayDataset;
    } | null
  ) => void;
  onOpenInMainChart: (focus?: Omit<ChartFocusRequest, 'nonce'>) => void;
  promotedStrategies?: PromotedStrategy[];
  requestedStrategySelection?: {
    strategyId: string;
    datasetId?: string;
    timeframe?: TimeframeId;
    nonce: number;
  } | null;
  initialWorkspaceState?: WorkspacePersistedState;
  initialStrategyConfigs?: Record<string, StrategyActiveConfig>;
  initialPresets?: StrategyPreset[];
  initialPinnedRuns?: PinnedStrategyRun[];
  initialOptimizationRuns?: GeneralOptimizationRun[];
  onWorkspaceStateChange?: (patch: WorkspacePersistedState) => void;
  onStrategyConfigChange?: (config: StrategyActiveConfig) => void;
  onPresetSaved?: (preset: StrategyPreset) => void;
  onPresetDeleted?: (id: string) => void;
  onPinnedRunSaved?: (run: PinnedStrategyRun) => void;
  onPinnedRunDeleted?: (id: string) => void;
}

function toUtcDatetimeLocal(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(
    d.getUTCHours()
  )}:${pad(d.getUTCMinutes())}`;
}

function fromUtcDatetimeLocal(val: string): number | null {
  if (!val) return null;
  const parsed = Date.parse(val.endsWith('Z') ? val : `${val}:00Z`);
  return Number.isFinite(parsed) ? parsed : null;
}

function compactEquitySample(
  equityCurve: StrategyBacktestResult['equityCurve'],
  maxPoints = 200
): PinnedStrategyRun['compactEquity'] {
  if (equityCurve.length === 0) return [];
  if (equityCurve.length <= maxPoints) {
    return equityCurve.map((p) => ({
      timeMs: p.timeMs,
      equity: p.equity,
      drawdownPercent: p.drawdownPercent,
    }));
  }
  const step = (equityCurve.length - 1) / (maxPoints - 1);
  const out: PinnedStrategyRun['compactEquity'] = [];
  for (let i = 0; i < maxPoints; i++) {
    const p = equityCurve[Math.round(i * step)];
    out.push({ timeMs: p.timeMs, equity: p.equity, drawdownPercent: p.drawdownPercent });
  }
  return out;
}

function resolveParamsForStrategy(
  strategyId: string,
  rawParams: Record<string, unknown> | undefined
): Record<string, unknown> {
  if (strategyId === 'fake_breakout_v1') {
    return mergeFakeBreakoutParams(rawParams);
  }
  if (strategyId === 'trend_staged_v1') {
    return mergeTrendStagedParams(rawParams);
  }
  const def = getStrategyDefinition(strategyId);
  return { ...def.defaultParams, ...(rawParams ?? {}) };
}

function buildDefaultStrategyConfig(strategyId: string): StrategyActiveConfig {
  const def = getStrategyDefinition(strategyId);
  return {
    strategyId,
    params: { ...def.defaultParams },
    account: { ...DEFAULT_ACCOUNT_CONFIG },
    selectedPresetId: null,
    optimizerConfig: createDefaultOptimizerConfig(def),
    updatedAt: Date.now(),
  };
}

function buildInitialConfigsMap(
  initialConfigs?: Record<string, StrategyActiveConfig>
): Record<string, StrategyActiveConfig> {
  const map: Record<string, StrategyActiveConfig> = {};
  for (const st of listRegisteredStrategies()) {
    const saved = initialConfigs?.[st.id];
    const baseOpt = createDefaultOptimizerConfig(st);
    map[st.id] = {
      strategyId: st.id,
      params: resolveParamsForStrategy(st.id, saved?.params),
      account: { ...DEFAULT_ACCOUNT_CONFIG, ...(saved?.account ?? {}) },
      selectedPresetId: saved?.selectedPresetId ?? null,
      optimizerConfig: saved?.optimizerConfig
        ? { ...baseOpt, ...saved.optimizerConfig }
        : baseOpt,
      updatedAt: saved?.updatedAt ?? Date.now(),
    };
  }
  return map;
}

const DEFAULT_OVERLAY_VISIBILITY: StrategyOverlayVisibility = {
  showTrends: true,
  showDecisionCandles: true,
  showPositions: true,
  showTpSl: true,
  showDailyLevels: true,
  showBreaks: true,
  showRecoveriesAndFilters: true,
  showKeyLevels: true,
  showAuxSignals: true,
  showAuxExits: true,
};

export function StrategyWorkspace({
  datasets,
  selectedDatasetId,
  onSelectDataset,
  onGoToDataManager,
  onSyncOverlay,
  onOpenInMainChart,
  promotedStrategies = [],
  requestedStrategySelection = null,
  initialWorkspaceState,
  initialStrategyConfigs,
  initialPresets = [],
  initialPinnedRuns = [],
  initialOptimizationRuns = [],
  onWorkspaceStateChange,
  onStrategyConfigChange,
  onPresetSaved,
  onPresetDeleted,
  onPinnedRunSaved,
  onPinnedRunDeleted,
}: StrategyWorkspaceProps) {
  const strategies = useMemo(() => listRegisteredStrategies(), [promotedStrategies]);
  const readyDatasets = useMemo(
    () => datasets.filter((d) => d.candleCount > 0),
    [datasets]
  );

  const activeDataset = useMemo(
    () =>
      readyDatasets.find((d) => d.id === selectedDatasetId) ??
      readyDatasets[0] ??
      null,
    [readyDatasets, selectedDatasetId]
  );

  const [selectedStrategyId, setSelectedStrategyId] = useState<string>(() => {
    const savedId = initialWorkspaceState?.selectedStrategyId;
    if (savedId && strategies.some((s) => s.id === savedId)) return savedId;
    return strategies[0].id;
  });
  const strategyDef = useMemo(
    () => getStrategyDefinition(selectedStrategyId),
    [selectedStrategyId, strategies]
  );

  const [timeframe, setTimeframe] = useState<TimeframeId>(() => {
    const savedTf = initialWorkspaceState?.strategyWorkspace?.timeframe;
    if (savedTf && activeDataset?.compatibleTimeframes.includes(savedTf)) {
      return savedTf;
    }
    return activeDataset?.baseTimeframe ?? '5m';
  });
  const [rawCandles, setRawCandles] = useState<Candle[]>([]);
  const [candlesLoading, setCandlesLoading] = useState(false);
  const [candlesError, setCandlesError] = useState<string | null>(null);

  const [auxRawCandles, setAuxRawCandles] = useState<Candle[]>([]);
  const [auxLoadedKey, setAuxLoadedKey] = useState<string>('');
  const [auxCandlesLoading, setAuxCandlesLoading] = useState(false);
  const [auxCandlesError, setAuxCandlesError] = useState<string | null>(null);

  const [rangeStartLocal, setRangeStartLocal] = useState(() => {
    const ms = initialWorkspaceState?.strategyWorkspace?.rangeStartMs;
    return typeof ms === 'number' && Number.isFinite(ms) ? toUtcDatetimeLocal(ms) : '';
  });
  const [rangeEndLocal, setRangeEndLocal] = useState(() => {
    const ms = initialWorkspaceState?.strategyWorkspace?.rangeEndMs;
    return typeof ms === 'number' && Number.isFinite(ms) ? toUtcDatetimeLocal(ms) : '';
  });
  const rangeLocalRef = useRef({ start: rangeStartLocal, end: rangeEndLocal });
  rangeLocalRef.current = { start: rangeStartLocal, end: rangeEndLocal };
  const lastDatasetIdForRangeRef = useRef<string | null>(activeDataset?.id ?? null);

  const [strategyConfigsMap, setStrategyConfigsMap] = useState<
    Record<string, StrategyActiveConfig>
  >(() => buildInitialConfigsMap(initialStrategyConfigs));

  const currentConfig = useMemo(
    () =>
      strategyConfigsMap[selectedStrategyId] ??
      buildDefaultStrategyConfig(selectedStrategyId),
    [strategyConfigsMap, selectedStrategyId]
  );
  const params = currentConfig.params;
  const account = currentConfig.account;
  const selectedPresetId = currentConfig.selectedPresetId ?? '';
  const optimizerConfig: PersistedOptimizerConfig =
    currentConfig.optimizerConfig ?? createDefaultOptimizerConfig(strategyDef);

  const updateCurrentStrategyConfig = useCallback(
    (updater: (prev: StrategyActiveConfig) => StrategyActiveConfig) => {
      setStrategyConfigsMap((prevMap) => {
        const prevCfg =
          prevMap[selectedStrategyId] ?? buildDefaultStrategyConfig(selectedStrategyId);
        const nextCfg = {
          ...updater(prevCfg),
          strategyId: selectedStrategyId,
          updatedAt: Date.now(),
        };
        onStrategyConfigChange?.(nextCfg);
        return {
          ...prevMap,
          [selectedStrategyId]: nextCfg,
        };
      });
    },
    [selectedStrategyId, onStrategyConfigChange]
  );

  const [optimizerResultsMap, setOptimizerResultsMap] = useState<
    Record<
      string,
      {
        sweepResults: SweepCandidateResult[];
        wfResults: WalkForwardWindowResult[];
      }
    >
  >({});

  const currentOptimizerResults = optimizerResultsMap[selectedStrategyId] ?? {
    sweepResults: [],
    wfResults: [],
  };

  const [allPresets, setAllPresets] = useState<StrategyPreset[]>(initialPresets);
  const [allPinnedRuns, setAllPinnedRuns] = useState<PinnedStrategyRun[]>(initialPinnedRuns);
  const [allOptimizationRuns, setAllOptimizationRuns] =
    useState<GeneralOptimizationRun[]>(initialOptimizationRuns);
  const [storageError, setStorageError] = useState<string | null>(null);

  // Sync newly promoted strategies into strategyConfigsMap & handle explicit external selection
  useEffect(() => {
    setStrategyConfigsMap((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const st of strategies) {
        if (!next[st.id]) {
          const saved = initialStrategyConfigs?.[st.id];
          const baseOpt = createDefaultOptimizerConfig(st);
          next[st.id] = {
            strategyId: st.id,
            params: resolveParamsForStrategy(st.id, saved?.params),
            account: { ...DEFAULT_ACCOUNT_CONFIG, ...(saved?.account ?? {}) },
            selectedPresetId: saved?.selectedPresetId ?? null,
            optimizerConfig: saved?.optimizerConfig ? { ...baseOpt, ...saved.optimizerConfig } : baseOpt,
            updatedAt: saved?.updatedAt ?? Date.now(),
          };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    if (!strategies.some((s) => s.id === selectedStrategyId)) {
      setSelectedStrategyId(strategies[0].id);
      setBacktestResult(null);
    }
  }, [strategies, selectedStrategyId, initialStrategyConfigs]);

  const lastHandledReqNonceRef = useRef<number>(0);
  useEffect(() => {
    if (!requestedStrategySelection) return;
    if (requestedStrategySelection.nonce === lastHandledReqNonceRef.current) return;
    lastHandledReqNonceRef.current = requestedStrategySelection.nonce;
    if (strategies.some((s) => s.id === requestedStrategySelection.strategyId)) {
      setSelectedStrategyId(requestedStrategySelection.strategyId);
    }
    if (
      requestedStrategySelection.datasetId &&
      readyDatasets.some((d) => d.id === requestedStrategySelection.datasetId)
    ) {
      onSelectDataset(requestedStrategySelection.datasetId);
    }
    if (requestedStrategySelection.timeframe) {
      setTimeframe(requestedStrategySelection.timeframe);
    }
    setBacktestResult(null);
    setActiveTab('overview');
  }, [requestedStrategySelection, strategies, readyDatasets, onSelectDataset]);

  const presets = useMemo(
    () => allPresets.filter((p) => p.strategyId === selectedStrategyId),
    [allPresets, selectedStrategyId]
  );
  const pinnedRuns = useMemo(
    () => allPinnedRuns.filter((r) => r.strategyId === selectedStrategyId),
    [allPinnedRuns, selectedStrategyId]
  );

  const [activeTab, setActiveTab] = useState<StrategySubTab>(
    () => initialWorkspaceState?.strategyWorkspace?.activeTab ?? 'overview'
  );
  const [isRunning, setIsRunning] = useState(false);
  const [backtestResult, setBacktestResult] = useState<StrategyBacktestResult | null>(null);
  const [highlightedCycleId, setHighlightedCycleId] = useState<string | null>(null);
  const [isPreviewFullscreen, setIsPreviewFullscreen] = useState(false);
  const [overlayVisibility, setOverlayVisibility] = useState<StrategyOverlayVisibility>(() => ({
    ...DEFAULT_OVERLAY_VISIBILITY,
    ...(initialWorkspaceState?.strategyWorkspace?.overlayVisibility ?? {}),
  }));

  const previewChartRef = useRef<TradingChartHandle | null>(null);
  const [hoveredCandle, setHoveredCandle] = useState<HoveredCandleInfo>({
    candle: null,
    pointerTimeMs: null,
    pointerPrice: null,
  });

  // Sync strategy workspace UI preferences to SQLite & IndexedDB
  const didMountPersistRef = useRef(false);
  useEffect(() => {
    if (!didMountPersistRef.current) {
      didMountPersistRef.current = true;
      return;
    }
    onWorkspaceStateChange?.({
      selectedStrategyId,
      strategyWorkspace: {
        activeTab,
        timeframe,
        rangeStartMs: fromUtcDatetimeLocal(rangeStartLocal),
        rangeEndMs: fromUtcDatetimeLocal(rangeEndLocal),
        overlayVisibility: { ...overlayVisibility } as unknown as Record<string, boolean>,
      },
    });
  }, [
    selectedStrategyId,
    activeTab,
    timeframe,
    rangeStartLocal,
    rangeEndLocal,
    overlayVisibility,
    onWorkspaceStateChange,
  ]);

  // Refresh presets & pinned runs on strategy change without wiping existing items on error
  useEffect(() => {
    let cancelled = false;
    setStorageError(null);

    fetchStrategyPresets(selectedStrategyId)
      .then((list) => {
        if (cancelled) return;
        setAllPresets((prev) => [
          ...list,
          ...prev.filter((p) => p.strategyId !== selectedStrategyId),
        ]);
      })
      .catch((err) => {
        if (!cancelled) {
          setStorageError(
            err instanceof Error ? err.message : 'خطا در بازیابی پریست‌های ذخیره‌شده'
          );
        }
      });

    fetchPinnedRuns(selectedStrategyId)
      .then((list) => {
        if (cancelled) return;
        setAllPinnedRuns((prev) => [
          ...list,
          ...prev.filter((r) => r.strategyId !== selectedStrategyId),
        ]);
      })
      .catch((err) => {
        if (!cancelled) {
          setStorageError(
            err instanceof Error ? err.message : 'خطا در بازیابی اجراهای ذخیره‌شده'
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedStrategyId]);

  // Keep timeframe valid when dataset changes
  useEffect(() => {
    if (!activeDataset) return;
    if (!activeDataset.compatibleTimeframes.includes(timeframe)) {
      setTimeframe(activeDataset.baseTimeframe);
    }
  }, [activeDataset?.id]);

  // Load full candles for backtest whenever activeDataset or timeframe changes
  useEffect(() => {
    if (!activeDataset) {
      setRawCandles([]);
      return;
    }
    const activeTf = activeDataset.compatibleTimeframes.includes(timeframe)
      ? timeframe
      : activeDataset.baseTimeframe;
    let cancelled = false;
    setCandlesLoading(true);
    setCandlesError(null);

    fetchDatasetCandles({
      datasetId: activeDataset.id,
      timeframe: activeTf,
      order: 'asc',
    })
      .then((res) => {
        if (cancelled) return;
        setRawCandles(res.candles);
        const datasetChanged =
          lastDatasetIdForRangeRef.current !== null &&
          lastDatasetIdForRangeRef.current !== activeDataset.id;
        lastDatasetIdForRangeRef.current = activeDataset.id;

        if (res.candles.length > 0) {
          const dataMin = res.candles[0].openTime;
          const dataMax = res.candles[res.candles.length - 1].closeTime;
          const curStart = fromUtcDatetimeLocal(rangeLocalRef.current.start);
          const curEnd = fromUtcDatetimeLocal(rangeLocalRef.current.end);
          const hasValidOverlappingRange =
            !datasetChanged &&
            curStart !== null &&
            curEnd !== null &&
            curEnd >= dataMin &&
            curStart <= dataMax;

          if (!hasValidOverlappingRange) {
            setRangeStartLocal(toUtcDatetimeLocal(dataMin));
            setRangeEndLocal(toUtcDatetimeLocal(dataMax));
          }
        } else {
          setRangeStartLocal('');
          setRangeEndLocal('');
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setCandlesError(err instanceof Error ? err.message : 'خطا در دریافت کندل‌ها');
        setRawCandles([]);
      })
      .finally(() => {
        if (!cancelled) setCandlesLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeDataset?.id, activeDataset?.version, timeframe]);

  // Load real auxiliary candles when Auxiliary Fake Breakout is enabled and auxTimeframe !== primary timeframe
  const auxEnabled = selectedStrategyId === 'fake_breakout_v1' && Boolean(params.enableAuxExit);
  const auxTimeframe = ((params.auxTimeframe as TimeframeId | undefined) ?? '15m') as TimeframeId;
  const activePrimaryTf: TimeframeId = activeDataset
    ? activeDataset.compatibleTimeframes.includes(timeframe)
      ? timeframe
      : activeDataset.baseTimeframe
    : timeframe;

  const auxCompatError = useMemo(() => {
    if (!auxEnabled || !activeDataset) return null;
    return validateAuxTimeframeCompatibility(activeDataset.baseTimeframe, auxTimeframe);
  }, [auxEnabled, activeDataset, auxTimeframe]);

  useEffect(() => {
    if (!activeDataset || !auxEnabled || auxCompatError || auxTimeframe === activePrimaryTf) {
      setAuxRawCandles([]);
      setAuxLoadedKey('');
      setAuxCandlesError(null);
      setAuxCandlesLoading(false);
      return;
    }

    const reqKey = `${activeDataset.id}:${auxTimeframe}:${activeDataset.version}`;
    let cancelled = false;
    setAuxCandlesLoading(true);
    setAuxCandlesError(null);

    fetchDatasetCandles({
      datasetId: activeDataset.id,
      timeframe: auxTimeframe,
      order: 'asc',
    })
      .then((res) => {
        if (cancelled) return;
        setAuxRawCandles(res.candles);
        setAuxLoadedKey(reqKey);
      })
      .catch((err) => {
        if (cancelled) return;
        setAuxCandlesError(err instanceof Error ? err.message : 'خطا در دریافت کندل‌های تایم‌فریم کمکی');
        setAuxRawCandles([]);
        setAuxLoadedKey('');
      })
      .finally(() => {
        if (!cancelled) setAuxCandlesLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeDataset?.id, activeDataset?.version, auxEnabled, auxCompatError, auxTimeframe, activePrimaryTf]);

  // Escape exits embedded chart fullscreen cleanly
  useEffect(() => {
    if (!isPreviewFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsPreviewFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isPreviewFullscreen]);

  const handleApplyRangePreset = useCallback(
    (preset: 'all' | '7d' | '30d' | '90d') => {
      if (rawCandles.length === 0) return;
      const minMs = rawCandles[0].openTime;
      const maxMs = rawCandles[rawCandles.length - 1].closeTime;
      if (preset === 'all') {
        setRangeStartLocal(toUtcDatetimeLocal(minMs));
        setRangeEndLocal(toUtcDatetimeLocal(maxMs));
        return;
      }
      const days = preset === '7d' ? 7 : preset === '30d' ? 30 : 90;
      const start = Math.max(minMs, maxMs - days * 86_400_000);
      setRangeStartLocal(toUtcDatetimeLocal(start));
      setRangeEndLocal(toUtcDatetimeLocal(maxMs));
    },
    [rawCandles]
  );

  const slicedCandles = useMemo(() => {
    if (rawCandles.length === 0) return [];
    const startMs = fromUtcDatetimeLocal(rangeStartLocal);
    const endMs = fromUtcDatetimeLocal(rangeEndLocal);
    return rawCandles.filter((c) => {
      if (startMs !== null && c.openTime < startMs) return false;
      if (endMs !== null && c.openTime > endMs) return false;
      return true;
    });
  }, [rawCandles, rangeStartLocal, rangeEndLocal]);

  const slicedAuxCandles = useMemo(() => {
    if (!auxEnabled || slicedCandles.length === 0) return undefined;
    if (auxTimeframe === activePrimaryTf) return slicedCandles;
    if (!activeDataset) return undefined;
    const expectedKey = `${activeDataset.id}:${auxTimeframe}:${activeDataset.version}`;
    if (auxLoadedKey !== expectedKey || auxRawCandles.length === 0) return undefined;
    const minOpen = slicedCandles[0].openTime;
    const maxClose = slicedCandles[slicedCandles.length - 1].closeTime;
    return auxRawCandles.filter((c) => c.openTime >= minOpen && c.openTime <= maxClose);
  }, [
    auxEnabled,
    auxTimeframe,
    activePrimaryTf,
    activeDataset,
    auxLoadedKey,
    auxRawCandles,
    slicedCandles,
  ]);

  const validation = useMemo(() => {
    const base = strategyDef.validateParams(params);
    const merged = [...base.errors];
    if (auxCompatError) merged.push(auxCompatError);
    if (auxCandlesError) merged.push(auxCandlesError);
    return { valid: merged.length === 0, errors: merged };
  }, [strategyDef, params, auxCompatError, auxCandlesError]);

  const runWithParams = useCallback(
    async (nextParams: Record<string, unknown>, nextAccount: BacktestAccountConfig) => {
      if (!activeDataset || slicedCandles.length === 0) return;
      const v = strategyDef.validateParams(nextParams);
      if (!v.valid) return;

      const activeTf = activeDataset.compatibleTimeframes.includes(timeframe)
        ? timeframe
        : activeDataset.baseTimeframe;

      let resolvedAuxCandles: Candle[] | undefined;
      if (strategyDef.id === 'fake_breakout_v1' && Boolean(nextParams.enableAuxExit)) {
        const nextAuxTf = ((nextParams.auxTimeframe as TimeframeId | undefined) ?? '15m') as TimeframeId;
        const compatErr = validateAuxTimeframeCompatibility(activeDataset.baseTimeframe, nextAuxTf);
        if (compatErr) return;

        if (nextAuxTf === activeTf) {
          resolvedAuxCandles = slicedCandles;
        } else {
          const expectedKey = `${activeDataset.id}:${nextAuxTf}:${activeDataset.version}`;
          const minOpen = slicedCandles[0].openTime;
          const maxClose = slicedCandles[slicedCandles.length - 1].closeTime;
          if (auxLoadedKey === expectedKey && auxRawCandles.length > 0) {
            resolvedAuxCandles = auxRawCandles.filter(
              (c) => c.openTime >= minOpen && c.openTime <= maxClose
            );
          } else {
            setAuxCandlesLoading(true);
            try {
              const fetched = await fetchDatasetCandles({
                datasetId: activeDataset.id,
                timeframe: nextAuxTf,
                order: 'asc',
              });
              setAuxRawCandles(fetched.candles);
              setAuxLoadedKey(expectedKey);
              resolvedAuxCandles = fetched.candles.filter(
                (c) => c.openTime >= minOpen && c.openTime <= maxClose
              );
            } finally {
              setAuxCandlesLoading(false);
            }
          }
        }
      }

      setIsRunning(true);
      try {
        const res = executeRegisteredStrategy({
          strategyId: strategyDef.id,
          datasetId: activeDataset.id,
          symbol: activeDataset.symbol,
          exchange: activeDataset.exchange,
          marketType: activeDataset.marketType ?? 'spot',
          timeframe: activeTf,
          candles: slicedCandles,
          auxCandles: resolvedAuxCandles,
          params: nextParams,
          account: nextAccount,
        });
        setBacktestResult(res);
        setHighlightedCycleId(null);

        const overlay = backtestResultToOverlayDataset(res, {
          visible: true,
          showTrends: overlayVisibility.showTrends,
          showDecisionCandles: overlayVisibility.showDecisionCandles,
          showPositions: overlayVisibility.showPositions,
          showTpSl: overlayVisibility.showTpSl,
          showDailyLevels: overlayVisibility.showDailyLevels ?? true,
          showBreaks: overlayVisibility.showBreaks ?? true,
          showRecoveriesAndFilters: overlayVisibility.showRecoveriesAndFilters ?? true,
          showKeyLevels: overlayVisibility.showKeyLevels ?? true,
          showAuxSignals: overlayVisibility.showAuxSignals ?? true,
          showAuxExits: overlayVisibility.showAuxExits ?? true,
        });
        onSyncOverlay({
          datasetId: activeDataset.id,
          timeframe: activeTf,
          overlay,
        });
      } finally {
        setIsRunning(false);
      }
    },
    [
      activeDataset,
      slicedCandles,
      strategyDef,
      timeframe,
      overlayVisibility,
      onSyncOverlay,
      auxLoadedKey,
      auxRawCandles,
    ]
  );

  const handleRunBacktest = useCallback(() => {
    void runWithParams(params, account);
  }, [runWithParams, params, account]);

  const previewOverlays = useMemo(() => {
    if (!backtestResult) return [];
    return [
      backtestResultToOverlayDataset(backtestResult, {
        visible: true,
        highlightedCycleId,
        showTrends: overlayVisibility.showTrends,
        showDecisionCandles: overlayVisibility.showDecisionCandles,
        showPositions: overlayVisibility.showPositions,
        showTpSl: overlayVisibility.showTpSl,
        showDailyLevels: overlayVisibility.showDailyLevels ?? true,
        showBreaks: overlayVisibility.showBreaks ?? true,
        showRecoveriesAndFilters: overlayVisibility.showRecoveriesAndFilters ?? true,
        showKeyLevels: overlayVisibility.showKeyLevels ?? true,
        showAuxSignals: overlayVisibility.showAuxSignals ?? true,
        showAuxExits: overlayVisibility.showAuxExits ?? true,
      }),
    ];
  }, [backtestResult, highlightedCycleId, overlayVisibility]);

  const handleSavePreset = async (name: string) => {
    const now = Date.now();
    const preset: StrategyPreset = {
      id: `pst_${now}_${Math.random().toString(36).slice(2, 6)}`,
      strategyId: strategyDef.id,
      name,
      params,
      account,
      createdAt: now,
      updatedAt: now,
    };
    const saved = await saveStrategyPresetRemote(preset);
    setAllPresets((prev) => [saved, ...prev.filter((p) => p.id !== saved.id)]);
    updateCurrentStrategyConfig((prev) => ({ ...prev, selectedPresetId: saved.id }));
    onPresetSaved?.(saved);
  };

  const handleDeletePreset = async (id: string) => {
    await deleteStrategyPresetRemote(id);
    setAllPresets((prev) => prev.filter((p) => p.id !== id));
    updateCurrentStrategyConfig((prev) => ({
      ...prev,
      selectedPresetId: prev.selectedPresetId === id ? null : prev.selectedPresetId,
    }));
    onPresetDeleted?.(id);
  };

  const handlePinRun = async () => {
    if (!backtestResult) return;
    const now = Date.now();
    const stageTag = backtestResult.params.enableP2
      ? backtestResult.params.enableP3
        ? ' + P2/P3'
        : ' + P2'
      : '';
    const mult = Number(backtestResult.params.entryWindowMultiplier ?? 2);
    const label =
      backtestResult.strategyId === 'fake_breakout_v1'
        ? `${backtestResult.symbol} ${backtestResult.timeframe} · ${
            backtestResult.params.levelSourceMode === 'key_price_levels' ? 'KeyLvl' : 'PDHL'
          } · ${String(backtestResult.params.breakDetectionMethod ?? 'Wick')}${stageTag}${
            backtestResult.params.enableAuxExit
              ? ` + Aux(${String(backtestResult.params.auxTimeframe ?? '15m')})`
              : ''
          }`
        : strategyDef.isPromoted
          ? `${backtestResult.symbol} ${backtestResult.timeframe} · ${strategyDef.shortName}`
          : `${backtestResult.symbol} ${backtestResult.timeframe} · M${String(
              backtestResult.params.tpPercentM ?? ''
            )}/K${String(backtestResult.params.slPercentK ?? '')} · N${String(
              backtestResult.params.minMovePercent ?? ''
            )}% · ${mult}×L`;
    const run: PinnedStrategyRun = {
      id: `run_${now}_${Math.random().toString(36).slice(2, 6)}`,
      label,
      strategyId: backtestResult.strategyId,
      strategyName: backtestResult.strategyName,
      datasetId: backtestResult.datasetId,
      symbol: backtestResult.symbol,
      exchange: backtestResult.exchange,
      marketType: backtestResult.marketType,
      timeframe: backtestResult.timeframe,
      rangeStartMs: backtestResult.rangeStartMs,
      rangeEndMs: backtestResult.rangeEndMs,
      params: backtestResult.params,
      account: backtestResult.account,
      summary: backtestResult.summary,
      compactEquity: compactEquitySample(backtestResult.equityCurve),
      createdAt: now,
    };
    setStorageError(null);
    try {
      const saved = await savePinnedRunRemote(run);
      setAllPinnedRuns((prev) => [saved, ...prev.filter((r) => r.id !== saved.id)]);
      onPinnedRunSaved?.(saved);
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : 'خطا در ذخیره‌سازی اجرای پین‌شده');
    }
  };

  const handleDeletePinnedRun = async (id: string) => {
    setStorageError(null);
    try {
      await deletePinnedRunRemote(id);
      setAllPinnedRuns((prev) => prev.filter((r) => r.id !== id));
      onPinnedRunDeleted?.(id);
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : 'خطا در حذف اجرای پین‌شده');
    }
  };

  const handleFocusCycleInPreview = (cycle: StrategyCycle) => {
    setHighlightedCycleId(cycle.id);
    setActiveTab('overview');
    const lastTradeExit =
      cycle.trades.reduce((maxT, t) => Math.max(maxT, t.exitTimeMs ?? t.entryTimeMs), cycle.endTimeMs);
    requestAnimationFrame(() => {
      previewChartRef.current?.focusTimeRange(cycle.trend.startTimeMs, lastTradeExit);
    });
  };

  const handleOpenCycleInMainChart = (cycle: StrategyCycle) => {
    if (!backtestResult) return;
    const lastTradeExit =
      cycle.trades.reduce((maxT, t) => Math.max(maxT, t.exitTimeMs ?? t.entryTimeMs), cycle.endTimeMs);
    onOpenInMainChart({
      datasetId: backtestResult.datasetId,
      timeframe: backtestResult.timeframe,
      startTimeMs: cycle.trend.startTimeMs,
      endTimeMs: lastTradeExit,
      cycleId: cycle.id,
    });
  };

  const handleFocusBreakInPreview = (brk: BreakLifecycleRecord) => {
    const linkedTrade = brk.tradeId
      ? backtestResult?.trades.find((t) => t.id === brk.tradeId)
      : undefined;
    const highlightId = linkedTrade?.cycleId ?? brk.id;
    const rangeEnd = linkedTrade
      ? Math.max(brk.endTimeMs, linkedTrade.exitTimeMs ?? linkedTrade.entryTimeMs)
      : brk.endTimeMs;
    setHighlightedCycleId(highlightId);
    setActiveTab('overview');
    requestAnimationFrame(() => {
      previewChartRef.current?.focusTimeRange(brk.breakTimeMs, rangeEnd);
    });
  };

  const handleOpenBreakInMainChart = (brk: BreakLifecycleRecord) => {
    if (!backtestResult) return;
    const linkedTrade = brk.tradeId
      ? backtestResult.trades.find((t) => t.id === brk.tradeId)
      : undefined;
    const highlightId = linkedTrade?.cycleId ?? brk.id;
    const rangeEnd = linkedTrade
      ? Math.max(brk.endTimeMs, linkedTrade.exitTimeMs ?? linkedTrade.entryTimeMs)
      : brk.endTimeMs;
    onOpenInMainChart({
      datasetId: backtestResult.datasetId,
      timeframe: backtestResult.timeframe,
      startTimeMs: brk.breakTimeMs,
      endTimeMs: rangeEnd,
      cycleId: highlightId,
    });
  };

  if (readyDatasets.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center bg-[#0b0f17] p-6">
        <div className="max-w-md text-center space-y-4 rounded-xl border border-slate-800 bg-[#111827] p-8">
          <h2 className="text-lg font-semibold text-slate-100">
            هیچ مجموعه داده آماده‌ای برای بک‌تست وجود ندارد
          </h2>
          <p className="text-sm text-slate-400">
            ابتدا در بخش «دریافت و مدیریت داده‌ها» تاریخچه قیمت یک نماد را دریافت کنید تا بتوانید استراتژی‌ها را روی آن اجرا و تحلیل کنید.
          </p>
          <button
            type="button"
            onClick={onGoToDataManager}
            className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-sm font-semibold text-slate-950 cursor-pointer"
          >
            رفتن به دریافت داده‌ها
          </button>
        </div>
      </div>
    );
  }

  const s = backtestResult?.summary ?? null;
  const activeBar = hoveredCandle.candle ?? slicedCandles[slicedCandles.length - 1] ?? null;

  return (
    <div className="flex-1 flex flex-col lg:flex-row min-h-0 w-full max-w-full bg-[#0b0f17] overflow-y-auto lg:overflow-hidden">
      {/* Configuration Sidebar */}
      <StrategyConfigSidebar
        strategies={strategies}
        selectedStrategyId={selectedStrategyId}
        onSelectStrategy={(id) => {
          setSelectedStrategyId(id);
          setBacktestResult(null);
        }}
        datasets={readyDatasets}
        selectedDatasetId={activeDataset?.id ?? ''}
        onSelectDataset={(id) => {
          onSelectDataset(id);
          setBacktestResult(null);
        }}
        timeframe={timeframe}
        onSelectTimeframe={(tf) => {
          setTimeframe(tf);
          setBacktestResult(null);
        }}
        rangeStartLocal={rangeStartLocal}
        rangeEndLocal={rangeEndLocal}
        onChangeRangeStartLocal={setRangeStartLocal}
        onChangeRangeEndLocal={setRangeEndLocal}
        onApplyRangePreset={handleApplyRangePreset}
        params={params}
        onChangeParam={(k, v) =>
          updateCurrentStrategyConfig((prev) => {
            if (selectedStrategyId === 'fake_breakout_v1' && k === 'enableP2' && !v) {
              return {
                ...prev,
                params: { ...prev.params, enableP2: false, enableP3: false },
              };
            }
            return { ...prev, params: { ...prev.params, [k]: v } };
          })
        }
        onResetParams={() =>
          updateCurrentStrategyConfig((prev) => ({
            ...prev,
            params: { ...strategyDef.defaultParams },
            selectedPresetId: null,
          }))
        }
        onResetPromotedBaseline={
          strategyDef.isPromoted
            ? async () => {
                setStorageError(null);
                try {
                  const resetCfg = await resetPromotedStrategyConfigRemote(strategyDef.id);
                  setStrategyConfigsMap((prev) => ({
                    ...prev,
                    [strategyDef.id]: resetCfg,
                  }));
                  onStrategyConfigChange?.(resetCfg);
                  setBacktestResult(null);
                } catch (err) {
                  setStorageError(
                    err instanceof Error ? err.message : 'خطا در بازگشت به نسخه تأییدشده پایه'
                  );
                }
              }
            : undefined
        }
        account={account}
        onChangeAccount={(nextAccount) =>
          updateCurrentStrategyConfig((prev) => ({ ...prev, account: nextAccount }))
        }
        presets={presets}
        selectedPresetId={selectedPresetId}
        onSelectPresetId={(id) =>
          updateCurrentStrategyConfig((prev) => ({
            ...prev,
            selectedPresetId: id || null,
          }))
        }
        onSavePreset={handleSavePreset}
        onLoadPreset={(p) => {
          const resolved = resolveParamsForStrategy(strategyDef.id, p.params);
          updateCurrentStrategyConfig((prev) => ({
            ...prev,
            params: resolved,
            account: { ...DEFAULT_ACCOUNT_CONFIG, ...p.account },
            selectedPresetId: p.id,
          }));
        }}
        onDeletePreset={handleDeletePreset}
        storageError={storageError}
        validationErrors={validation.errors}
        isRunning={isRunning || candlesLoading || auxCandlesLoading}
        hasResult={Boolean(backtestResult)}
        onRunBacktest={handleRunBacktest}
        onPinRun={handlePinRun}
        onGoToDataManager={onGoToDataManager}
      />

      {/* Main Analytical Workspace */}
      <div className="flex-1 flex flex-col min-w-0 lg:min-h-0 lg:overflow-hidden">
        {/* Top Sub-Navigation & Dataset Context Bar */}
        <div className="shrink-0 border-b border-slate-800 bg-[#0e1420] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 bg-[#0b0f17] border border-slate-800 rounded-lg p-0.5 text-xs overflow-x-auto">
            {(
              [
                { id: 'overview', label: 'نمای کلی و نمودار', icon: Activity },
                { id: 'analytics', label: 'تحلیل عمیق آمارها', icon: BarChart3 },
                { id: 'cycles', label: 'چرخه‌ها و معاملات', icon: ListChecks },
                { id: 'optimizer', label: 'بهینه‌سازی و مقایسه', icon: Sliders },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md whitespace-nowrap cursor-pointer transition-colors ${
                    active
                      ? 'bg-sky-500 text-slate-950 font-semibold'
                      : 'text-slate-300 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span dir="ltr" className="font-mono-tabular text-slate-300">
              {activeDataset?.symbol} · {timeframe} · {slicedCandles.length.toLocaleString('en-US')} bars
            </span>
            {backtestResult && (
              <button
                type="button"
                onClick={() =>
                  onOpenInMainChart({
                    datasetId: backtestResult.datasetId,
                    timeframe: backtestResult.timeframe,
                    startTimeMs: backtestResult.rangeStartMs,
                    endTimeMs: backtestResult.rangeEndMs,
                    cycleId: highlightedCycleId,
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 text-xs cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>نمایش در نمودار اصلی</span>
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Workspace Content */}
        <div className="flex-1 lg:overflow-y-auto p-3 sm:p-4 space-y-4">
          {candlesError && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-xs text-rose-200">
              {candlesError}
            </div>
          )}

          {backtestResult && backtestResult.warnings.length > 0 && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 flex items-start gap-2 text-xs text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                {backtestResult.warnings.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
              </div>
            </div>
          )}

          {storageError && (
            <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
              {storageError}
            </div>
          )}

          {/* Keep Optimizer always mounted while on Strategy workspace so sweeps & config never reset */}
          <div className={activeTab === 'optimizer' ? '' : 'hidden'}>
            <StrategyOptimizerView
              strategyDef={strategyDef}
              datasetId={activeDataset?.id ?? ''}
              symbol={activeDataset?.symbol ?? ''}
              exchange={activeDataset?.exchange ?? ''}
              marketType={activeDataset?.marketType ?? 'spot'}
              timeframe={timeframe}
              candles={slicedCandles}
              auxCandles={slicedAuxCandles}
              auxDataError={auxCompatError ?? auxCandlesError}
              baseParams={params}
              account={account}
              currentResult={backtestResult}
              pinnedRuns={pinnedRuns}
              config={optimizerConfig}
              onChangeConfig={(nextOpt) =>
                updateCurrentStrategyConfig((prev) => ({
                  ...prev,
                  optimizerConfig: nextOpt,
                }))
              }
              sweepResults={currentOptimizerResults.sweepResults}
              onChangeSweepResults={(nextResults) =>
                setOptimizerResultsMap((prev) => ({
                  ...prev,
                  [selectedStrategyId]: {
                    ...(prev[selectedStrategyId] ?? { sweepResults: [], wfResults: [] }),
                    sweepResults: nextResults,
                  },
                }))
              }
              wfResults={currentOptimizerResults.wfResults}
              onChangeWfResults={(nextWf) =>
                setOptimizerResultsMap((prev) => ({
                  ...prev,
                  [selectedStrategyId]: {
                    ...(prev[selectedStrategyId] ?? { sweepResults: [], wfResults: [] }),
                    wfResults: nextWf,
                  },
                }))
              }
              onApplyParams={(nextParams) => {
                const resolved = resolveParamsForStrategy(strategyDef.id, nextParams);
                updateCurrentStrategyConfig((prev) => ({
                  ...prev,
                  params: resolved,
                  selectedPresetId: null,
                }));
                void runWithParams(resolved, account);
                setActiveTab('overview');
              }}
              onLoadPinnedRun={(run) => {
                const resolved = resolveParamsForStrategy(strategyDef.id, run.params);
                const resolvedAccount = { ...DEFAULT_ACCOUNT_CONFIG, ...run.account };
                updateCurrentStrategyConfig((prev) => ({
                  ...prev,
                  params: resolved,
                  account: resolvedAccount,
                }));
                void runWithParams(resolved, resolvedAccount);
                setActiveTab('overview');
              }}
              onDeletePinnedRun={handleDeletePinnedRun}
              optimizationRuns={allOptimizationRuns.filter((r) => r.strategyId === selectedStrategyId)}
              onSaveOptimizationRun={async (run) => {
                setStorageError(null);
                try {
                  const saved = await saveOptimizationRunRemote(run);
                  setAllOptimizationRuns((prev) => [
                    saved,
                    ...prev.filter((x) => x.id !== saved.id),
                  ]);
                } catch (err) {
                  setStorageError(
                    err instanceof Error ? err.message : 'خطا در ذخیره نتیجه بهینه‌سازی'
                  );
                }
              }}
              onDeleteOptimizationRun={async (id) => {
                setStorageError(null);
                try {
                  await deleteOptimizationRunRemote(id);
                  setAllOptimizationRuns((prev) => prev.filter((x) => x.id !== id));
                } catch (err) {
                  setStorageError(
                    err instanceof Error ? err.message : 'خطا در حذف سابقه بهینه‌سازی'
                  );
                }
              }}
            />
          </div>

          {activeTab === 'optimizer' ? null : !backtestResult ? (
            <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-8 text-center space-y-4">
              <h3 className="text-base font-semibold text-slate-100">
                آماده اجرای بک‌تست استراتژی «{strategyDef.shortName}»
              </h3>
              <p className="text-xs text-slate-400 max-w-xl mx-auto leading-relaxed">
                بازه زمانی و پارامترهای استراتژی در پنل سمت راست تنظیم شده‌اند (
                {slicedCandles.length.toLocaleString('en-US')} کندل آماده تحلیل).{' '}
                {strategyDef.id === 'fake_breakout_v1'
                  ? 'برای مشاهده سطوح سقف و کف روز قبل (تهران UTC+3:30)، شکست‌های معنادار، چرخه بازیابی، فیلترهای حجم/RSI/HTF و معاملات روی دکمه زیر کلیک کنید.'
                  : strategyDef.isPromoted
                    ? 'برای مشاهده معاملات، سطوح تایم‌فریم بالاتر (HTF)، مدیریت BE/Partial TP/Trailing و تحلیل آماری کامل استراتژی ارتقایافته روی دکمه زیر کلیک کنید.'
                    : 'برای مشاهده روندهای شناسایی‌شده، کندل‌های کلاس A/B/C، معاملات مرحله‌ای P1/P2/P3 و گزارش کامل آماری روی دکمه زیر کلیک کنید.'}
              </p>
              <button
                type="button"
                disabled={candlesLoading || slicedCandles.length === 0 || validation.errors.length > 0}
                onClick={handleRunBacktest}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-45 text-xs font-bold text-slate-950 cursor-pointer"
              >
                <Play className="w-4 h-4" />
                <span>{candlesLoading ? 'در حال بارگذاری کندل‌ها...' : 'اجرای بک‌تست روی بازه انتخابی'}</span>
              </button>
            </div>
          ) : activeTab === 'overview' && s ? (
            <>
              {/* 6-Metric KPI Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2.5">
                {(s.fakeBreakoutStats
                  ? [
                      {
                        label: 'بازده خالص',
                        value: `${s.netProfitPercent >= 0 ? '+' : ''}${s.netProfitPercent.toFixed(2)}%`,
                        sub: `${s.netProfit >= 0 ? '+' : '-'}$${Math.abs(s.netProfit).toFixed(2)}`,
                        tone: s.netProfit >= 0 ? 'text-emerald-400' : 'text-rose-400',
                      },
                      {
                        label: 'ضریب سودآوری (PF)',
                        value: Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : '∞',
                        sub: `Payoff ${s.payoffRatio.toFixed(2)}`,
                        tone: 'text-sky-300',
                      },
                      {
                        label: 'حداکثر افت سرمایه',
                        value: `-${s.maxDrawdownPercent.toFixed(2)}%`,
                        sub: `-$${s.maxDrawdownValue.toFixed(2)}`,
                        tone: 'text-rose-400',
                      },
                      {
                        label: 'نرخ برد معاملات',
                        value: `${s.winRate.toFixed(1)}%`,
                        sub: `${s.winningTrades} برد از ${s.totalClosedTrades}`,
                        tone: 'text-emerald-300',
                      },
                      {
                        label: 'شکست‌های معنادار',
                        value: `${s.fakeBreakoutStats.totalMeaningfulBreaks}`,
                        sub:
                          s.fakeBreakoutStats.levelSourceMode === 'key_price_levels'
                            ? `سطوح مهم: ${s.fakeBreakoutStats.keyLevelsDetectedCount ?? 0} · L${s.fakeBreakoutStats.longBreaks}/S${s.fakeBreakoutStats.shortBreaks}`
                            : `${s.fakeBreakoutStats.longBreaks} Long · ${s.fakeBreakoutStats.shortBreaks} Short`,
                        tone: 'text-slate-100',
                      },
                      {
                        label: s.fakeBreakoutStats.auxEnabled
                          ? 'سیگنال و خروج کمکی'
                          : s.fakeBreakoutStats.multiStageEnabled
                            ? 'سیگنال و چرخه P1..P3'
                            : 'سیگنال‌های تاییدشده',
                        value: `${s.fakeBreakoutStats.signalsGenerated}`,
                        sub: s.fakeBreakoutStats.auxEnabled
                          ? `خروج کمکی: ${s.fakeBreakoutStats.auxExitsTriggered ?? 0}${
                              s.fakeBreakoutStats.multiStageEnabled
                                ? ` · P1:${s.fakeBreakoutStats.p1Count ?? 0}/P2:${s.fakeBreakoutStats.p2Count ?? 0}/P3:${s.fakeBreakoutStats.p3Count ?? 0}`
                                : ` · تبدیل ${s.fakeBreakoutStats.signalConversionRate.toFixed(1)}%`
                            }`
                          : s.fakeBreakoutStats.multiStageEnabled
                            ? `P1:${s.fakeBreakoutStats.p1Count ?? 0} · P2:${s.fakeBreakoutStats.p2Count ?? 0} · P3:${s.fakeBreakoutStats.p3Count ?? 0}`
                            : `تبدیل ${s.fakeBreakoutStats.signalConversionRate.toFixed(1)}% · رد ${s.fakeBreakoutStats.rejectedByFilters}`,
                        tone: s.fakeBreakoutStats.auxEnabled ? 'text-cyan-300' : 'text-amber-300',
                      },
                    ]
                  : [
                      {
                        label: 'بازده خالص',
                        value: `${s.netProfitPercent >= 0 ? '+' : ''}${s.netProfitPercent.toFixed(2)}%`,
                        sub: `${s.netProfit >= 0 ? '+' : '-'}$${Math.abs(s.netProfit).toFixed(2)}`,
                        tone: s.netProfit >= 0 ? 'text-emerald-400' : 'text-rose-400',
                      },
                      {
                        label: 'ضریب سودآوری (PF)',
                        value: Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : '∞',
                        sub: `Payoff ${s.payoffRatio.toFixed(2)}`,
                        tone: 'text-sky-300',
                      },
                      {
                        label: 'حداکثر افت سرمایه',
                        value: `-${s.maxDrawdownPercent.toFixed(2)}%`,
                        sub: `-$${s.maxDrawdownValue.toFixed(2)}`,
                        tone: 'text-rose-400',
                      },
                      {
                        label: 'موفقیت چرخه‌ها (TP)',
                        value: `${s.cycleSuccessRate.toFixed(1)}%`,
                        sub: `${s.cyclesEndedByTp} از ${s.totalCycles} چرخه`,
                        tone: 'text-emerald-300',
                      },
                      {
                        label: 'نرخ برد معاملات',
                        value: `${s.winRate.toFixed(1)}%`,
                        sub: `${s.winningTrades} برد از ${s.totalClosedTrades}`,
                        tone: 'text-slate-100',
                      },
                      {
                        label: 'روندهای شناسایی‌شده',
                        value: `${s.totalTrends}`,
                        sub: `${s.bullishTrends} صعودی · ${s.bearishTrends} نزولی`,
                        tone: 'text-slate-200',
                      },
                    ]
                ).map((kpi) => (
                  <div key={kpi.label} className="rounded-xl border border-slate-800 bg-[#0e1420] px-3 py-2.5 space-y-1">
                    <div className="text-[11px] text-slate-400">{kpi.label}</div>
                    <div dir="ltr" className={`text-base font-mono-tabular font-bold ${kpi.tone} text-right`}>
                      {kpi.value}
                    </div>
                    <div
                      dir={kpi.sub.startsWith('P1:') ? 'ltr' : undefined}
                      className="text-[10.5px] font-mono-tabular text-slate-400 text-right truncate"
                      title={kpi.sub}
                    >
                      {kpi.sub}
                    </div>
                  </div>
                ))}
              </div>

              {/* Embedded Interactive Strategy Chart */}
              <div
                data-testid="strategy-embedded-chart-container"
                className={
                  isPreviewFullscreen
                    ? 'fixed inset-0 z-50 !m-0 bg-[#0b0f17] flex flex-col overflow-hidden'
                    : 'rounded-xl border border-slate-800 bg-[#0e1420] overflow-hidden flex flex-col'
                }
              >
                <div className="px-3 py-2 border-b border-slate-800 bg-[#111827] flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
                      <Layers className="w-3.5 h-3.5 text-sky-400" />
                      <span>نمودار تعاملی استراتژی</span>
                    </span>
                    <div className="flex flex-wrap items-center gap-1 border-r border-slate-800 pr-2 mr-1">
                      {(backtestResult.strategyId === 'fake_breakout_v1'
                        ? ([
                            { key: 'showDailyLevels', label: 'سطوح روز قبل' },
                            { key: 'showKeyLevels', label: 'سطوح مهم' },
                            { key: 'showBreaks', label: 'شکست‌ها' },
                            { key: 'showRecoveriesAndFilters', label: 'بازیابی و فیلتر' },
                            { key: 'showPositions', label: 'ورود/خروج' },
                            { key: 'showTpSl', label: 'ناحیه TP/SL' },
                            { key: 'showAuxSignals', label: 'سیگنال کمکی' },
                            { key: 'showAuxExits', label: 'خروج کمکی' },
                          ] as const)
                        : backtestResult.strategyId.startsWith('promoted_')
                          ? ([
                              { key: 'showKeyLevels', label: 'سطوح مهم / HTF' },
                              { key: 'showPositions', label: 'ورود/خروج معاملات' },
                              { key: 'showTpSl', label: 'ناحیه TP/SL' },
                            ] as const)
                          : ([
                              { key: 'showTrends', label: 'روندها' },
                              { key: 'showDecisionCandles', label: 'کندل A/B/C' },
                              { key: 'showPositions', label: 'ورود/خروج P1..P3' },
                              { key: 'showTpSl', label: 'ناحیه TP/SL' },
                            ] as const)
                      ).map((tog) => {
                        const isActive = overlayVisibility[tog.key] !== false;
                        return (
                          <button
                            key={tog.key}
                            type="button"
                            onClick={() =>
                              setOverlayVisibility((prev) => ({
                                ...prev,
                                [tog.key]: !(prev[tog.key] !== false),
                              }))
                            }
                            className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                              isActive
                                ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                                : 'text-slate-500 hover:text-slate-300 border border-slate-800'
                            }`}
                          >
                            {tog.label}
                          </button>
                        );
                      })}
                      {highlightedCycleId && (
                        <button
                          type="button"
                          onClick={() => setHighlightedCycleId(null)}
                          className="px-2 py-0.5 rounded text-[11px] text-amber-300 bg-amber-500/15 border border-amber-500/35 cursor-pointer"
                        >
                          پاک کردن هایلایت
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="بزرگ‌نمایی"
                      onClick={() => previewChartRef.current?.zoomIn()}
                      className="p-1 rounded text-slate-300 hover:bg-slate-800 cursor-pointer"
                    >
                      <ZoomIn className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="کوچک‌نمایی"
                      onClick={() => previewChartRef.current?.zoomOut()}
                      className="p-1 rounded text-slate-300 hover:bg-slate-800 cursor-pointer"
                    >
                      <ZoomOut className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      data-testid="strategy-chart-fullscreen-btn"
                      aria-label={isPreviewFullscreen ? 'خروج از تمام‌صفحه' : 'نمایش تمام‌صفحه نمودار'}
                      onClick={() => setIsPreviewFullscreen((v) => !v)}
                      className={`inline-flex items-center gap-1 px-1.5 py-1 rounded text-[11px] cursor-pointer transition-colors ${
                        isPreviewFullscreen
                          ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                          : 'text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      {isPreviewFullscreen ? (
                        <Minimize2 className="w-3.5 h-3.5" />
                      ) : (
                        <Maximize2 className="w-3.5 h-3.5" />
                      )}
                      <span className="hidden sm:inline">
                        {isPreviewFullscreen ? 'خروج' : 'تمام‌صفحه'}
                      </span>
                    </button>
                  </div>
                </div>

                <div
                  className={
                    isPreviewFullscreen
                      ? 'relative flex-1 min-h-0 w-full bg-[#0b0f17]'
                      : 'relative h-[460px] w-full bg-[#0b0f17]'
                  }
                >
                  {activeBar && (
                    <div
                      dir="ltr"
                      className="pointer-events-none absolute top-2 left-2 z-10 flex flex-wrap items-center gap-2 rounded bg-[#0e1420]/85 border border-slate-800 px-2 py-1 text-[11px] font-mono-tabular"
                    >
                      <span className="font-bold text-slate-100">
                        {backtestResult.symbol} · {backtestResult.timeframe}
                      </span>
                      <span className="text-slate-300">O {formatPrice(activeBar.open)}</span>
                      <span className="text-emerald-400">H {formatPrice(activeBar.high)}</span>
                      <span className="text-rose-400">L {formatPrice(activeBar.low)}</span>
                      <span className={activeBar.close >= activeBar.open ? 'text-emerald-400' : 'text-rose-400'}>
                        C {formatPrice(activeBar.close)}
                      </span>
                      <span className="text-slate-400">{formatTimestamp(activeBar.openTime, 'UTC')}</span>
                    </div>
                  )}

                  <TradingChartCanvas
                    ref={previewChartRef}
                    datasetId={`${backtestResult.datasetId}_bt`}
                    candles={slicedCandles}
                    gaps={activeDataset?.gaps ?? []}
                    timeframe={backtestResult.timeframe}
                    displayMode="candles"
                    timezone="UTC"
                    activeTool="cursor"
                    snapEnabled={false}
                    drawings={[]}
                    selectedDrawingId={null}
                    strategyOverlays={previewOverlays}
                    onSelectDrawing={() => {}}
                    onCreateDrawing={() => {}}
                    onUpdateDrawing={() => {}}
                    onHoverChange={setHoveredCandle}
                    onAutoScaleChange={() => {}}
                    onToolComplete={() => {}}
                  />
                </div>
              </div>

              {/* Equity & Drawdown Chart */}
              <EquityCurveChart
                equityCurve={backtestResult.equityCurve}
                initialCapital={backtestResult.account.initialCapital}
              />
            </>
          ) : activeTab === 'analytics' ? (
            <StrategyAnalyticsView result={backtestResult} />
          ) : (
            <StrategyCyclesTable
              result={backtestResult}
              selectedCycleId={highlightedCycleId}
              onFocusCycleInPreview={handleFocusCycleInPreview}
              onOpenCycleInMainChart={handleOpenCycleInMainChart}
              onFocusBreakInPreview={handleFocusBreakInPreview}
              onOpenBreakInMainChart={handleOpenBreakInMainChart}
            />
          )}
        </div>
      </div>
    </div>
  );
}
