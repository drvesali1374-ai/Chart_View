import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CandlestickChart,
  Crosshair,
  Layers,
  Lock,
  Magnet,
  Maximize2,
  Minimize2,
  Minus,
  MoveRight,
  Redo2,
  Ruler,
  SeparatorVertical,
  Settings,
  Square,
  Trash2,
  TrendingUp,
  Undo2,
  Unlock,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  AdaptiveChartOverlayData,
  AdaptiveOverlayVisibility,
  Candle,
  ChartDisplayMode,
  DisplayTimezone,
  DrawingObject,
  DrawingToolType,
  StrategyOverlayDataset,
  StrategyOverlayVisibility,
  TimeframeId,
} from '../types/market';
import type {
  TrendForecastOverlayData,
  TrendForecastOverlayVisibility,
} from '../types/trendForensics';
import { formatPrice, formatTimestamp } from '../core/coordinates';
import { getTimeframeMs } from '../core/timeframes';
import {
  fetchDatasetCandles,
  fetchDrawings,
  saveDrawingsRemote,
  type DatasetWithCompat,
} from '../services/api';
import {
  TradingChartCanvas,
  type HoveredCandleInfo,
  type TradingChartHandle,
} from './TradingChartCanvas';
import { DRAWING_TOOL_NAMES, DrawingInspectorPanel } from './DrawingInspectorPanel';
import { DrawingSettingsPanel } from './DrawingSettingsPanel';

import type {
  BacktestAccountConfig,
  WorkspacePersistedState,
} from '../types/strategy';

export interface ChartFocusRequest {
  datasetId: string;
  timeframe: TimeframeId;
  startTimeMs: number;
  endTimeMs: number;
  cycleId?: string | null;
  nonce: number;
}

interface ChartWorkspaceProps {
  datasets: DatasetWithCompat[];
  selectedDatasetId: string | null;
  onSelectDataset: (id: string) => void;
  onGoToDataManager: () => void;
  strategyOverlay?: {
    datasetId: string;
    timeframe: TimeframeId;
    overlay: StrategyOverlayDataset;
  } | null;
  adaptiveOverlay?: {
    datasetId: string;
    timeframe: TimeframeId;
    overlay: AdaptiveChartOverlayData;
  } | null;
  trendForecastOverlay?: {
    datasetId: string;
    timeframe: TimeframeId;
    overlay: TrendForecastOverlayData;
  } | null;
  focusRequest?: ChartFocusRequest | null;
  onHighlightCycle?: (cycleId: string | null) => void;
  onGoToStrategy?: () => void;
  onGoToAdaptive?: () => void;
  onGoToTrendForensics?: () => void;
  initialChartState?: WorkspacePersistedState['chartWorkspace'];
  onChartStateChange?: (patch: NonNullable<WorkspacePersistedState['chartWorkspace']>) => void;
  onDrawingsSynced?: (datasetId: string, drawings: DrawingObject[]) => void;
}

const DRAWING_TOOLS: Array<{
  id: DrawingToolType;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'cursor', label: 'نشانگر و انتخاب', icon: Crosshair },
  { id: 'trendline', label: 'خط روند (Trendline)', icon: TrendingUp },
  { id: 'ray', label: 'نیم‌خط (Ray)', icon: ArrowUpRight },
  { id: 'hline', label: 'خط افقی (Horizontal)', icon: Minus },
  { id: 'vline', label: 'خط عمودی (Vertical)', icon: SeparatorVertical },
  { id: 'price_segment', label: 'خط افقی محدود (Segment)', icon: MoveRight },
  { id: 'rectangle', label: 'مستطیل محدوده (Zone)', icon: Square },
  { id: 'ruler', label: 'خط‌کش اندازه‌گیری (Ruler)', icon: Ruler },
];

export function ChartWorkspace({
  datasets,
  selectedDatasetId,
  onSelectDataset,
  onGoToDataManager,
  strategyOverlay = null,
  adaptiveOverlay = null,
  trendForecastOverlay = null,
  focusRequest = null,
  onGoToStrategy,
  onGoToAdaptive,
  onGoToTrendForensics,
  initialChartState,
  onChartStateChange,
  onDrawingsSynced,
}: ChartWorkspaceProps) {
  const chartRef = useRef<TradingChartHandle | null>(null);

  const selectedDataset = useMemo(
    () => datasets.find((d) => d.id === selectedDatasetId) ?? datasets[0] ?? null,
    [datasets, selectedDatasetId]
  );

  const [strategyLayerEnabled, setStrategyLayerEnabled] = useState(
    () => initialChartState?.strategyLayerEnabled ?? true
  );
  const [strategyVisibility, setStrategyVisibility] = useState<StrategyOverlayVisibility>(() => ({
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
    ...(initialChartState?.strategyVisibility ?? {}),
  }));
  const [adaptiveLayerEnabled, setAdaptiveLayerEnabled] = useState(true);
  const [adaptiveVisibility, setAdaptiveVisibility] = useState<AdaptiveOverlayVisibility>(() => ({
    showTransitionAlerts: initialChartState?.adaptiveVisibility?.showTransitionAlerts ?? true,
    showRegimeShifts: initialChartState?.adaptiveVisibility?.showRegimeShifts ?? true,
    showHealthEvents: initialChartState?.adaptiveVisibility?.showHealthEvents ?? true,
    showRegimeSpans: initialChartState?.adaptiveVisibility?.showRegimeSpans ?? false,
  }));
  const [trendForecastLayerEnabled, setTrendForecastLayerEnabled] = useState(true);
  const [trendForecastVisibility, setTrendForecastVisibility] = useState<TrendForecastOverlayVisibility>(() => {
    const saved = initialChartState?.trendForecastVisibility ?? {};
    const bool = (k: keyof TrendForecastOverlayVisibility, fallback: boolean) =>
      typeof saved[k] === 'boolean' ? (saved[k] as boolean) : fallback;
    return {
      showPredictions: bool('showPredictions', true),
      showPending: bool('showPending', true),
      showSuccess: bool('showSuccess', true),
      showFailed: bool('showFailed', true),
      showNeutralExpired: bool('showNeutralExpired', true),
      showBullish: bool('showBullish', true),
      showBearish: bool('showBearish', true),
      showRealTrends: bool('showRealTrends', true),
      showRetroMarkers: bool('showRetroMarkers', true),
      showGenomeSpans: bool('showGenomeSpans', false),
      selectedModelId: typeof saved.selectedModelId === 'string' ? saved.selectedModelId : 'all',
    };
  });

  const [timeframe, setTimeframe] = useState<TimeframeId>(() => {
    const saved = initialChartState?.timeframe;
    if (saved && selectedDataset?.compatibleTimeframes.includes(saved)) {
      return saved;
    }
    return selectedDataset?.baseTimeframe ?? '5m';
  });
  const [candles, setCandles] = useState<Candle[]>([]);
  const [candlesLoading, setCandlesLoading] = useState(false);
  const [candlesError, setCandlesError] = useState<string | null>(null);
  const [hasMoreBefore, setHasMoreBefore] = useState(false);

  const candlesRef = useRef<Candle[]>([]);
  candlesRef.current = candles;
  const loadedSeriesKeyRef = useRef<string>('');
  const loadingOlderRef = useRef(false);

  const [displayMode, setDisplayMode] = useState<ChartDisplayMode>(
    () => initialChartState?.displayMode ?? 'candles'
  );
  const [timezone, setTimezone] = useState<DisplayTimezone>(
    () => initialChartState?.timezone ?? 'UTC'
  );
  const [activeTool, setActiveTool] = useState<DrawingToolType>('cursor');
  const [snapEnabled, setSnapEnabled] = useState(
    () => initialChartState?.snapEnabled ?? false
  );
  const [inspectorOpen, setInspectorOpen] = useState(
    () => initialChartState?.inspectorOpen ?? false
  );
  const [isChartFullscreen, setIsChartFullscreen] = useState(false);

  // Persistent drawings + Undo/Redo stacks + decoupled selection vs settings target
  const [hovered, setHovered] = useState<HoveredCandleInfo>({
    candle: null,
    pointerTimeMs: null,
    pointerPrice: null,
  });

  const [drawings, setDrawings] = useState<DrawingObject[]>([]);
  const [drawingsError, setDrawingsError] = useState<string | null>(null);
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [settingsDrawingId, setSettingsDrawingId] = useState<string | null>(null);
  const [undoStack, setUndoStack] = useState<DrawingObject[][]>([]);
  const [redoStack, setRedoStack] = useState<DrawingObject[][]>([]);
  const drawingsRef = useRef<DrawingObject[]>([]);
  drawingsRef.current = drawings;

  const didMountChartPersistRef = useRef(false);
  useEffect(() => {
    if (!didMountChartPersistRef.current) {
      didMountChartPersistRef.current = true;
      return;
    }
    onChartStateChange?.({
      timeframe,
      displayMode,
      timezone,
      snapEnabled,
      strategyLayerEnabled,
      strategyVisibility: { ...strategyVisibility } as unknown as Record<string, boolean>,
      adaptiveVisibility: { ...adaptiveVisibility } as unknown as Record<string, boolean>,
      trendForecastVisibility: { ...trendForecastVisibility } as unknown as Record<string, boolean | string>,
      inspectorOpen,
    });
  }, [
    timeframe,
    displayMode,
    timezone,
    snapEnabled,
    strategyLayerEnabled,
    strategyVisibility,
    adaptiveVisibility,
    trendForecastVisibility,
    inspectorOpen,
    onChartStateChange,
  ]);

  // Keep timeframe valid when dataset changes (or apply focusRequest timeframe)
  useEffect(() => {
    if (!selectedDataset) return;
    if (
      focusRequest &&
      focusRequest.datasetId === selectedDataset.id &&
      selectedDataset.compatibleTimeframes.includes(focusRequest.timeframe)
    ) {
      setTimeframe(focusRequest.timeframe);
      return;
    }
    if (!selectedDataset.compatibleTimeframes.includes(timeframe)) {
      setTimeframe(selectedDataset.baseTimeframe);
    }
  }, [selectedDataset?.id, focusRequest?.nonce]);

  // Windowed initial load + incremental tail sync on dataset.version change
  useEffect(() => {
    if (!selectedDataset) {
      setCandles([]);
      setHasMoreBefore(false);
      loadedSeriesKeyRef.current = '';
      return;
    }

    const activeTf = selectedDataset.compatibleTimeframes.includes(timeframe)
      ? timeframe
      : selectedDataset.baseTimeframe;
    const seriesKey = `${selectedDataset.id}:${activeTf}`;
    const isSameSeries = loadedSeriesKeyRef.current === seriesKey && candlesRef.current.length > 0;

    let cancelled = false;

    if (!isSameSeries) {
      setCandlesLoading(true);
      setCandlesError(null);
      const needsFullForFocus =
        Boolean(focusRequest) &&
        focusRequest!.datasetId === selectedDataset.id &&
        focusRequest!.timeframe === activeTf;

      fetchDatasetCandles(
        needsFullForFocus
          ? {
              datasetId: selectedDataset.id,
              timeframe: activeTf,
              order: 'asc',
            }
          : {
              datasetId: selectedDataset.id,
              timeframe: activeTf,
              tail: true,
              limit: 2500,
            }
      )
        .then((res) => {
          if (cancelled) return;
          loadedSeriesKeyRef.current = seriesKey;
          setCandles(res.candles);
          setHasMoreBefore(needsFullForFocus ? false : Boolean(res.hasMoreBefore));
        })
        .catch((err) => {
          if (cancelled) return;
          setCandlesError(err instanceof Error ? err.message : 'خطا در بارگذاری کندل‌ها');
          setCandles([]);
          setHasMoreBefore(false);
        })
        .finally(() => {
          if (!cancelled) setCandlesLoading(false);
        });
    } else {
      // Incremental update: only request tail bars since the last loaded bar minus 1 bar overlap
      const lastLoaded = candlesRef.current[candlesRef.current.length - 1];
      const since = Math.max(0, lastLoaded.openTime - getTimeframeMs(activeTf));
      fetchDatasetCandles({
        datasetId: selectedDataset.id,
        timeframe: activeTf,
        afterTime: since,
      })
        .then((res) => {
          if (cancelled || res.candles.length === 0) return;
          setCandles((prev) => {
            if (prev.length === 0) return res.candles;
            const firstUpdateTime = res.candles[0].openTime;
            const cutoffIdx = prev.findIndex((c) => c.openTime >= firstUpdateTime);
            const prefix = cutoffIdx >= 0 ? prev.slice(0, cutoffIdx) : prev;
            return [...prefix, ...res.candles];
          });
        })
        .catch(() => {
          // Ignore transient tail-poll errors without disrupting current chart
        });
    }

    return () => {
      cancelled = true;
    };
  }, [selectedDataset?.id, selectedDataset?.version, timeframe]);

  // Progressive older-history loading when user pans/zooms near the left edge
  const handleNeedOlderData = useCallback(() => {
    if (!selectedDataset || !hasMoreBefore || loadingOlderRef.current || candlesRef.current.length === 0) {
      return;
    }
    const activeTf = selectedDataset.compatibleTimeframes.includes(timeframe)
      ? timeframe
      : selectedDataset.baseTimeframe;
    const oldestOpenTime = candlesRef.current[0].openTime;
    const reqKey = `${selectedDataset.id}:${activeTf}`;
    loadingOlderRef.current = true;

    fetchDatasetCandles({
      datasetId: selectedDataset.id,
      timeframe: activeTf,
      beforeTime: oldestOpenTime,
      limit: 2500,
    })
      .then((res) => {
        if (loadedSeriesKeyRef.current !== reqKey) return;
        setHasMoreBefore(Boolean(res.hasMoreBefore));
        if (res.candles.length > 0) {
          setCandles((prev) => {
            if (prev.length === 0) return res.candles;
            const existingFirst = prev[0].openTime;
            const olderOnly = res.candles.filter((c) => c.openTime < existingFirst);
            return olderOnly.length > 0 ? [...olderOnly, ...prev] : prev;
          });
        }
      })
      .catch(() => {})
      .finally(() => {
        loadingOlderRef.current = false;
      });
  }, [selectedDataset, hasMoreBefore, timeframe]);

  useEffect(() => {
    if (!focusRequest || !selectedDataset) return;
    if (focusRequest.datasetId !== selectedDataset.id) return;

    const activeTf = selectedDataset.compatibleTimeframes.includes(timeframe)
      ? timeframe
      : selectedDataset.baseTimeframe;
    if (activeTf !== focusRequest.timeframe) return;
    if (candlesLoading || candles.length === 0) return;

    const firstLoaded = candles[0].openTime;
    if (focusRequest.startTimeMs < firstLoaded && hasMoreBefore) {
      let cancelled = false;
      setCandlesLoading(true);
      fetchDatasetCandles({
        datasetId: selectedDataset.id,
        timeframe: activeTf,
        order: 'asc',
      })
        .then((res) => {
          if (cancelled) return;
          setCandles(res.candles);
          setHasMoreBefore(false);
        })
        .finally(() => {
          if (!cancelled) setCandlesLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }
  }, [focusRequest, selectedDataset, timeframe, candles, candlesLoading, hasMoreBefore]);

  const readyFocusTarget = useMemo(() => {
    if (!focusRequest || !selectedDataset || candlesLoading || candles.length === 0) return null;
    if (focusRequest.datasetId !== selectedDataset.id) return null;
    const activeTf = selectedDataset.compatibleTimeframes.includes(timeframe)
      ? timeframe
      : selectedDataset.baseTimeframe;
    if (activeTf !== focusRequest.timeframe) return null;
    if (focusRequest.startTimeMs < candles[0].openTime && hasMoreBefore) return null;
    return {
      startTimeMs: focusRequest.startTimeMs,
      endTimeMs: focusRequest.endTimeMs,
      nonce: focusRequest.nonce,
    };
  }, [focusRequest, selectedDataset, timeframe, candles, candlesLoading, hasMoreBefore]);

  const activeOverlays = useMemo(() => {
    const out: StrategyOverlayDataset[] = [];
    if (
      strategyOverlay &&
      selectedDataset &&
      strategyOverlay.datasetId === selectedDataset.id &&
      strategyLayerEnabled
    ) {
      out.push({
        ...strategyOverlay.overlay,
        visible: true,
        visibility: strategyVisibility,
        highlightedCycleId: focusRequest?.cycleId ?? strategyOverlay.overlay.highlightedCycleId ?? null,
      });
    }
    if (
      adaptiveOverlay &&
      selectedDataset &&
      adaptiveOverlay.datasetId === selectedDataset.id &&
      adaptiveLayerEnabled
    ) {
      out.push({
        strategyId: 'adaptive_overlay_v1',
        strategyName: adaptiveOverlay.overlay.runName,
        color: '#38bdf8',
        visible: true,
        visibility: {
          showTrends: false,
          showDecisionCandles: false,
          showPositions: false,
          showTpSl: false,
        },
        trends: [],
        decisionCandles: [],
        signals: [],
        trades: [],
        adaptiveOverlay: adaptiveOverlay.overlay,
        adaptiveVisibility,
      });
    }
    if (
      trendForecastOverlay &&
      selectedDataset &&
      trendForecastOverlay.datasetId === selectedDataset.id &&
      trendForecastLayerEnabled
    ) {
      out.push({
        strategyId: 'trend_forecast_overlay_v1',
        strategyName: trendForecastOverlay.overlay.labelFa,
        color: '#22d3ee',
        visible: true,
        visibility: {
          showTrends: false,
          showDecisionCandles: false,
          showPositions: false,
          showTpSl: false,
        },
        trends: [],
        decisionCandles: [],
        signals: [],
        trades: [],
        trendForecastOverlay: trendForecastOverlay.overlay,
        trendForecastVisibility,
      });
    }
    return out;
  }, [
    strategyOverlay,
    adaptiveOverlay,
    trendForecastOverlay,
    selectedDataset,
    strategyLayerEnabled,
    adaptiveLayerEnabled,
    trendForecastLayerEnabled,
    strategyVisibility,
    adaptiveVisibility,
    trendForecastVisibility,
    focusRequest?.cycleId,
  ]);

  // Load saved drawings for dataset
  useEffect(() => {
    if (!selectedDataset) {
      setDrawings([]);
      setDrawingsError(null);
      setUndoStack([]);
      setRedoStack([]);
      setSelectedDrawingId(null);
      setSettingsDrawingId(null);
      return;
    }
    let cancelled = false;
    setDrawingsError(null);
    fetchDrawings(selectedDataset.id)
      .then((list) => {
        if (!cancelled) {
          setDrawings(list);
          setUndoStack([]);
          setRedoStack([]);
          setSelectedDrawingId(null);
          setSettingsDrawingId(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDrawingsError(
            err instanceof Error ? err.message : 'خطا در بازیابی ترسیم‌های نمودار'
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDataset?.id]);

  const persistDrawings = useCallback(
    (dsId: string, list: DrawingObject[]) => {
      setDrawingsError(null);
      void saveDrawingsRemote(dsId, list)
        .then(() => {
          onDrawingsSynced?.(dsId, list);
        })
        .catch((err) => {
          setDrawingsError(
            err instanceof Error ? err.message : 'خطا در ذخیره‌سازی ترسیم‌ها روی پایگاه داده'
          );
        });
    },
    [onDrawingsSynced]
  );

  const commitDrawingsChange = useCallback(
    (next: DrawingObject[]) => {
      if (!selectedDataset) return;
      setUndoStack((prev) => [...prev.slice(-29), drawingsRef.current]);
      setRedoStack([]);
      setDrawings(next);
      persistDrawings(selectedDataset.id, next);
    },
    [selectedDataset, persistDrawings]
  );

  const handleCreateDrawing = useCallback(
    (draft: Omit<DrawingObject, 'id' | 'createdAt' | 'updatedAt'>) => {
      if (!selectedDataset) return;
      const now = Date.now();
      const created: DrawingObject = {
        ...draft,
        id: `drw_${now}_${Math.random().toString(36).slice(2, 7)}`,
        datasetId: selectedDataset.id,
        symbol: selectedDataset.symbol,
        createdAt: now,
        updatedAt: now,
      };
      const next = [...drawingsRef.current, created];
      commitDrawingsChange(next);
      setSelectedDrawingId(created.id);
    },
    [selectedDataset, commitDrawingsChange]
  );

  const handleUpdateDrawing = useCallback(
    (updated: DrawingObject, commitUndo = true) => {
      if (!selectedDataset) return;
      if (commitUndo) {
        setUndoStack((prev) => [...prev.slice(-29), drawingsRef.current]);
        setRedoStack([]);
      }
      const next = drawingsRef.current.map((d) => (d.id === updated.id ? updated : d));
      setDrawings(next);
      if (commitUndo) {
        persistDrawings(selectedDataset.id, next);
      }
    },
    [selectedDataset, persistDrawings]
  );

  const handleDeleteDrawing = useCallback(
    (id: string) => {
      const next = drawingsRef.current.filter((d) => d.id !== id);
      commitDrawingsChange(next);
      if (selectedDrawingId === id) setSelectedDrawingId(null);
      if (settingsDrawingId === id) setSettingsDrawingId(null);
    },
    [commitDrawingsChange, selectedDrawingId, settingsDrawingId]
  );

  const handleUndo = useCallback(() => {
    if (!selectedDataset || undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((r) => [...r, drawingsRef.current]);
    setDrawings(prev);
    persistDrawings(selectedDataset.id, prev);
  }, [selectedDataset, undoStack, persistDrawings]);

  const handleRedo = useCallback(() => {
    if (!selectedDataset || redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((u) => [...u, drawingsRef.current]);
    setDrawings(next);
    persistDrawings(selectedDataset.id, next);
  }, [selectedDataset, redoStack, persistDrawings]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      } else if (e.key === 'Escape') {
        if (isChartFullscreen) {
          setIsChartFullscreen(false);
        }
        setActiveTool('cursor');
        setSelectedDrawingId(null);
        setSettingsDrawingId(null);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedDrawingId) {
        e.preventDefault();
        handleDeleteDrawing(selectedDrawingId);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo, handleDeleteDrawing, selectedDrawingId, isChartFullscreen]);

  if (!selectedDataset) {
    return (
      <div className="flex-1 flex items-center justify-center bg-[#0b0f17] p-6">
        <div className="max-w-md text-center space-y-4 rounded-xl border border-slate-800 bg-[#111827] p-8">
          <h2 className="text-lg font-semibold text-slate-100">هیچ مجموعه داده‌ای برای نمایش وجود ندارد</h2>
          <p className="text-sm text-slate-400">
            ابتدا در بخش «دریافت و مدیریت داده‌ها» تاریخچه قیمت یک نماد را از صرافی دریافت کنید تا نمودار تعاملی آن ساخته شود.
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

  const activeCandle = hovered.candle ?? candles[candles.length - 1] ?? null;
  const candleChangePct =
    activeCandle && activeCandle.open !== 0
      ? ((activeCandle.close - activeCandle.open) / activeCandle.open) * 100
      : 0;

  return (
    <div
      data-testid="main-chart-workspace"
      className={
        isChartFullscreen
          ? 'fixed inset-0 z-50 bg-[#0b0f17] flex flex-col overflow-hidden'
          : 'flex-1 flex flex-col min-h-0 w-full max-w-full bg-[#0b0f17] overflow-hidden'
      }
    >
      {/* Top Chart Toolbar */}
      <div className="shrink-0 border-b border-slate-800 bg-[#0e1420] px-2.5 sm:px-4 py-2 flex flex-wrap items-center justify-between gap-2 max-w-full overflow-hidden">
        {/* Dataset + Dynamic Compatible Timeframes */}
        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
          <label htmlFor="chart-dataset-select" className="sr-only">
            انتخاب نماد و مجموعه داده
          </label>
          <select
            id="chart-dataset-select"
            dir="ltr"
            value={selectedDataset.id}
            onChange={(e) => onSelectDataset(e.target.value)}
            className="max-w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-xs font-mono-tabular font-semibold text-slate-100 focus:outline-none focus:border-sky-500"
          >
            {datasets.map((ds) => (
              <option key={ds.id} value={ds.id}>
                {ds.symbol} ({ds.exchange} · {(ds.marketType ?? 'spot').toUpperCase()} · {ds.baseTimeframe})
              </option>
            ))}
          </select>

          {/* Dynamic Timeframes derived strictly from dataset.baseTimeframe */}
          <div
            role="group"
            aria-label="تایم‌فریم‌های مجاز نمودار"
            dir="ltr"
            className="flex items-center gap-0.5 bg-[#0b0f17] border border-slate-800 rounded-lg p-0.5 overflow-x-auto max-w-full"
          >
            {selectedDataset.compatibleTimeframes.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => setTimeframe(tf)}
                className={`px-2 py-1 rounded text-xs font-mono-tabular transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  timeframe === tf
                    ? 'bg-sky-500 text-slate-950 font-semibold'
                    : 'text-slate-300 hover:text-white hover:bg-slate-800'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>

        {/* Display Mode, Timezone & Viewport Actions */}
        <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full">
          {/* Chart Type */}
          <div className="flex items-center bg-[#0b0f17] border border-slate-800 rounded-lg p-0.5">
            <button
              type="button"
              aria-label="نمودار کندلی"
              onClick={() => setDisplayMode('candles')}
              className={`px-2 py-1 rounded text-xs flex items-center gap-1 cursor-pointer ${
                displayMode === 'candles' ? 'bg-slate-800 text-sky-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <CandlestickChart className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">کندل</span>
            </button>
            <button
              type="button"
              aria-label="نمودار خطی"
              onClick={() => setDisplayMode('line')}
              className={`px-2 py-1 rounded text-xs flex items-center gap-1 cursor-pointer ${
                displayMode === 'line' ? 'bg-slate-800 text-sky-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Activity className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">خطی</span>
            </button>
            <button
              type="button"
              aria-label="نمودار مساحتی"
              onClick={() => setDisplayMode('area')}
              className={`px-2 py-1 rounded text-xs flex items-center gap-1 cursor-pointer ${
                displayMode === 'area' ? 'bg-slate-800 text-sky-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <TrendingUp className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">مساحتی</span>
            </button>
          </div>

          <select
            aria-label="منطقه زمانی نمودار"
            value={timezone}
            onChange={(e) => setTimezone(e.target.value as DisplayTimezone)}
            className="rounded-lg border border-slate-700 bg-[#0b0f17] px-2 py-1.5 text-xs text-slate-200"
          >
            <option value="UTC">UTC</option>
            <option value="Asia/Tehran">تهران</option>
            <option value="Local">محلی</option>
          </select>

          <div className="flex items-center gap-1 sm:border-r sm:border-slate-800 sm:pr-2 sm:mr-1">
            <button
              type="button"
              aria-label="بزرگ‌نمایی"
              onClick={() => chartRef.current?.zoomIn()}
              className="p-1.5 rounded-md text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label="کوچک‌نمایی"
              onClick={() => chartRef.current?.zoomOut()}
              className="p-1.5 rounded-md text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <button
              type="button"
              data-testid="main-chart-fullscreen-btn"
              aria-label={isChartFullscreen ? 'خروج از تمام‌صفحه' : 'نمایش تمام‌صفحه نمودار'}
              onClick={() => setIsChartFullscreen((v) => !v)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs whitespace-nowrap cursor-pointer transition-colors ${
                isChartFullscreen
                  ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                  : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              {isChartFullscreen ? (
                <Minimize2 className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
              <span className="hidden md:inline">
                {isChartFullscreen ? 'خروج از تمام‌صفحه' : 'تمام‌صفحه'}
              </span>
            </button>
          </div>

          <div className="flex items-center gap-1 sm:border-r sm:border-slate-800 sm:pr-2 sm:mr-1">
            <button
              type="button"
              aria-label="بازگشت (Undo)"
              disabled={undoStack.length === 0}
              onClick={handleUndo}
              className="p-1.5 rounded-md text-slate-300 hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label="تکرار (Redo)"
              disabled={redoStack.length === 0}
              onClick={handleRedo}
              className="p-1.5 rounded-md text-slate-300 hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
            >
              <Redo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setInspectorOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs whitespace-nowrap cursor-pointer ${
                inspectorOpen
                  ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                  : 'text-slate-300 hover:bg-slate-800 border border-slate-800'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>اشیا ({drawings.length})</span>
            </button>

            {strategyOverlay && selectedDataset && strategyOverlay.datasetId === selectedDataset.id && (
              <div className="flex items-center gap-1 sm:border-r sm:border-slate-800 sm:pr-2 sm:mr-1">
                <button
                  type="button"
                  onClick={() => setStrategyLayerEnabled((v) => !v)}
                  className={`px-2 py-1 rounded-md text-xs whitespace-nowrap cursor-pointer ${
                    strategyLayerEnabled
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'text-slate-400 hover:bg-slate-800 border border-slate-800'
                  }`}
                >
                  لایه استراتژی
                </button>
                {strategyLayerEnabled &&
                  (strategyOverlay.overlay.strategyId === 'fake_breakout_v1' ? (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          setStrategyVisibility((v) => ({
                            ...v,
                            showDailyLevels: !(v.showDailyLevels !== false),
                          }))
                        }
                        className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                          strategyVisibility.showDailyLevels !== false
                            ? 'bg-slate-800 text-slate-100'
                            : 'text-slate-500 hover:text-slate-300'
                        }`}
                      >
                        سطوح روزانه
                      </button>
                      {(strategyOverlay.overlay.keyLevels?.length ?? 0) > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setStrategyVisibility((v) => ({
                              ...v,
                              showKeyLevels: !(v.showKeyLevels !== false),
                            }))
                          }
                          className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                            strategyVisibility.showKeyLevels !== false
                              ? 'bg-slate-800 text-teal-300'
                              : 'text-slate-500 hover:text-slate-300'
                          }`}
                        >
                          سطوح مهم
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setStrategyVisibility((v) => {
                            const next = !(v.showBreaks !== false);
                            return {
                              ...v,
                              showBreaks: next,
                              showRecoveriesAndFilters: next,
                            };
                          })
                        }
                        className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                          strategyVisibility.showBreaks !== false
                            ? 'bg-slate-800 text-slate-100'
                            : 'text-slate-500 hover:text-slate-300'
                        }`}
                      >
                        شکست و بازیابی
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setStrategyVisibility((v) => ({
                            ...v,
                            showPositions: !v.showPositions,
                            showTpSl: !v.showPositions,
                          }))
                        }
                        className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                          strategyVisibility.showPositions
                            ? 'bg-slate-800 text-slate-100'
                            : 'text-slate-500 hover:text-slate-300'
                        }`}
                      >
                        معاملات
                      </button>
                      {((strategyOverlay.overlay.auxSignals?.length ?? 0) > 0 ||
                        strategyOverlay.overlay.trades.some((t) => t.exitReason === 'aux_fake_breakout')) && (
                        <button
                          type="button"
                          onClick={() =>
                            setStrategyVisibility((v) => {
                              const next = !(v.showAuxSignals !== false);
                              return {
                                ...v,
                                showAuxSignals: next,
                                showAuxExits: next,
                              };
                            })
                          }
                          className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                            strategyVisibility.showAuxSignals !== false
                              ? 'bg-slate-800 text-cyan-300'
                              : 'text-slate-500 hover:text-slate-300'
                          }`}
                        >
                          خروج کمکی
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          setStrategyVisibility((v) => ({ ...v, showTrends: !v.showTrends }))
                        }
                        className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                          strategyVisibility.showTrends
                            ? 'bg-slate-800 text-slate-100'
                            : 'text-slate-500 hover:text-slate-300'
                        }`}
                      >
                        روندها
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setStrategyVisibility((v) => ({
                            ...v,
                            showDecisionCandles: !v.showDecisionCandles,
                          }))
                        }
                        className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                          strategyVisibility.showDecisionCandles
                            ? 'bg-slate-800 text-slate-100'
                            : 'text-slate-500 hover:text-slate-300'
                        }`}
                      >
                        A/B/C
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setStrategyVisibility((v) => ({
                            ...v,
                            showPositions: !v.showPositions,
                            showTpSl: !v.showPositions,
                          }))
                        }
                        className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                          strategyVisibility.showPositions
                            ? 'bg-slate-800 text-slate-100'
                            : 'text-slate-500 hover:text-slate-300'
                        }`}
                      >
                        معاملات
                      </button>
                    </>
                  ))}
                {onGoToStrategy && (
                  <button
                    type="button"
                    onClick={onGoToStrategy}
                    className="px-2 py-1 rounded-md text-[11px] text-sky-300 hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                  >
                    گزارش استراتژی
                  </button>
                )}
              </div>
            )}

            {adaptiveOverlay && selectedDataset && adaptiveOverlay.datasetId === selectedDataset.id && (
              <div className="flex items-center gap-1 sm:border-r sm:border-slate-800 sm:pr-2 sm:mr-1">
                <button
                  type="button"
                  onClick={() => setAdaptiveLayerEnabled((v) => !v)}
                  className={`px-2 py-1 rounded-md text-xs whitespace-nowrap cursor-pointer ${
                    adaptiveLayerEnabled
                      ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                      : 'text-slate-400 hover:bg-slate-800 border border-slate-800'
                  }`}
                >
                  لایه تطبیقی
                </button>
                {adaptiveLayerEnabled && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        setAdaptiveVisibility((v) => ({
                          ...v,
                          showTransitionAlerts: !v.showTransitionAlerts,
                        }))
                      }
                      className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                        adaptiveVisibility.showTransitionAlerts
                          ? 'bg-slate-800 text-amber-300'
                          : 'text-slate-500 hover:text-slate-300'
                      }`}
                    >
                      گذار (T)
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setAdaptiveVisibility((v) => ({
                          ...v,
                          showRegimeShifts: !v.showRegimeShifts,
                        }))
                      }
                      className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                        adaptiveVisibility.showRegimeShifts
                          ? 'bg-slate-800 text-sky-300'
                          : 'text-slate-500 hover:text-slate-300'
                      }`}
                    >
                      رژیم (R)
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setAdaptiveVisibility((v) => ({
                          ...v,
                          showHealthEvents: !v.showHealthEvents,
                        }))
                      }
                      className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                        adaptiveVisibility.showHealthEvents
                          ? 'bg-slate-800 text-purple-300'
                          : 'text-slate-500 hover:text-slate-300'
                      }`}
                    >
                      سلامت (H)
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setAdaptiveVisibility((v) => ({
                          ...v,
                          showRegimeSpans: !v.showRegimeSpans,
                        }))
                      }
                      className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                        adaptiveVisibility.showRegimeSpans
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-500 hover:text-slate-300'
                      }`}
                    >
                      پس‌زمینه رژیم
                    </button>
                  </>
                )}
                {onGoToAdaptive && (
                  <button
                    type="button"
                    onClick={onGoToAdaptive}
                    className="px-2 py-1 rounded-md text-[11px] text-sky-300 hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                  >
                    داشبورد تطبیقی
                  </button>
                )}
              </div>
            )}
            {trendForecastOverlay &&
              selectedDataset &&
              trendForecastOverlay.datasetId === selectedDataset.id && (
                <div className="flex items-center flex-wrap gap-1 sm:border-r sm:border-slate-800 sm:pr-2 sm:mr-1">
                  <button
                    type="button"
                    onClick={() => setTrendForecastLayerEnabled((v) => !v)}
                    className={`px-2 py-1 rounded-md text-xs whitespace-nowrap cursor-pointer ${
                      trendForecastLayerEnabled
                        ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                        : 'text-slate-400 hover:bg-slate-800 border border-slate-800'
                    }`}
                  >
                    لایه پیش‌بینی روند
                  </button>
                  {trendForecastLayerEnabled && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          setTrendForecastVisibility((v) => ({ ...v, showPredictions: !v.showPredictions }))
                        }
                        className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                          trendForecastVisibility.showPredictions
                            ? 'bg-slate-800 text-cyan-300'
                            : 'text-slate-500 hover:text-slate-300'
                        }`}
                      >
                        پیش‌بینی‌ها
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setTrendForecastVisibility((v) => ({ ...v, showSuccess: !v.showSuccess }))
                        }
                        className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                          trendForecastVisibility.showSuccess
                            ? 'bg-slate-800 text-emerald-300'
                            : 'text-slate-500 hover:text-slate-300'
                        }`}
                      >
                        موفق
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setTrendForecastVisibility((v) => ({ ...v, showFailed: !v.showFailed }))
                        }
                        className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                          trendForecastVisibility.showFailed
                            ? 'bg-slate-800 text-rose-300'
                            : 'text-slate-500 hover:text-slate-300'
                        }`}
                      >
                        ناموفق
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setTrendForecastVisibility((v) => ({ ...v, showPending: !v.showPending }))
                        }
                        className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                          trendForecastVisibility.showPending
                            ? 'bg-slate-800 text-amber-300'
                            : 'text-slate-500 hover:text-slate-300'
                        }`}
                      >
                        انتظار
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setTrendForecastVisibility((v) => ({ ...v, showRealTrends: !v.showRealTrends }))
                        }
                        className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                          trendForecastVisibility.showRealTrends
                            ? 'bg-slate-800 text-sky-300'
                            : 'text-slate-500 hover:text-slate-300'
                        }`}
                      >
                        روند واقعی
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setTrendForecastVisibility((v) => ({ ...v, showRetroMarkers: !v.showRetroMarkers }))
                        }
                        className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                          trendForecastVisibility.showRetroMarkers
                            ? 'bg-slate-800 text-slate-200'
                            : 'text-slate-500 hover:text-slate-300'
                        }`}
                      >
                        خط Lead Time
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setTrendForecastVisibility((v) => ({ ...v, showGenomeSpans: !v.showGenomeSpans }))
                        }
                        className={`px-1.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer ${
                          trendForecastVisibility.showGenomeSpans
                            ? 'bg-slate-800 text-violet-300'
                            : 'text-slate-500 hover:text-slate-300'
                        }`}
                      >
                        بازه ژنوم
                      </button>
                      {trendForecastOverlay.overlay.availableModels.length > 0 && (
                        <select
                          aria-label="فیلتر مدل پیش‌بینی"
                          value={trendForecastVisibility.selectedModelId}
                          onChange={(e) =>
                            setTrendForecastVisibility((v) => ({
                              ...v,
                              selectedModelId: e.target.value,
                            }))
                          }
                          className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-[11px] text-slate-200 max-w-[140px]"
                        >
                          <option value="all">همه مدل‌ها</option>
                          {trendForecastOverlay.overlay.availableModels.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name}
                            </option>
                          ))}
                        </select>
                      )}
                    </>
                  )}
                  {onGoToTrendForensics && (
                    <button
                      type="button"
                      onClick={onGoToTrendForensics}
                      className="px-2 py-1 rounded-md text-[11px] text-cyan-300 hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                    >
                      تحلیل روند
                    </button>
                  )}
                </div>
              )}
          </div>
        </div>
      </div>

      {/* Main Workspace Body */}
      <div className="relative flex-1 flex flex-col sm:flex-row min-h-0 w-full max-w-full overflow-hidden">
        {/* Left Drawing Toolbar (RTL right edge, or horizontal strip on mobile) */}
        <aside
          aria-label="ابزارهای ترسیمی"
          className="shrink-0 bg-[#0e1420] border-b sm:border-b-0 sm:border-l border-slate-800 px-2 py-1.5 sm:py-3 flex sm:flex-col items-center gap-1.5 overflow-x-auto sm:overflow-y-auto max-w-full"
        >
          {DRAWING_TOOLS.map((t) => {
            const Icon = t.icon;
            const active = activeTool === t.id;
            return (
              <button
                key={t.id}
                type="button"
                title={t.label}
                aria-label={t.label}
                onClick={() => setActiveTool(t.id)}
                className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                  active
                    ? 'bg-sky-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800'
                }`}
              >
                <Icon className="w-4 h-4" />
              </button>
            );
          })}

          <div className="w-px h-6 sm:w-6 sm:h-px bg-slate-800 mx-1 sm:my-1 shrink-0" />

          <button
            type="button"
            title="چسبیدن به OHLC کندل (Magnet)"
            aria-label="چسبیدن به OHLC کندل"
            onClick={() => setSnapEnabled((s) => !s)}
            className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
              snapEnabled
                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800'
            }`}
          >
            <Magnet className="w-4 h-4" />
          </button>

          {drawings.length > 0 && (
            <button
              type="button"
              title="پاک کردن تمام ترسیم‌ها"
              aria-label="پاک کردن تمام ترسیم‌ها"
              onClick={() => {
                commitDrawingsChange([]);
                setSelectedDrawingId(null);
              }}
              className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 text-slate-400 hover:text-rose-400 hover:bg-slate-800 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </aside>

        {/* Central Chart Container */}
        <div className="relative flex-1 min-w-0 min-h-[300px] bg-[#0b0f17] overflow-hidden">
          {/* Floating OHLCV Legend (cleared from 78px right price axis) */}
          <div
            dir="ltr"
            className="pointer-events-none absolute top-2.5 left-2.5 z-10 max-w-[calc(100%-92px)] flex flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-lg bg-[#0e1420]/85 backdrop-blur-sm border border-slate-800/80 px-2.5 py-1.5 text-[11px] sm:text-xs"
          >
            <span className="font-mono-tabular font-bold text-slate-100">
              {selectedDataset.symbol} · {timeframe}
            </span>
            <span className="hidden sm:inline text-slate-500 text-[11px]">
              (base {selectedDataset.baseTimeframe})
            </span>

            {activeCandle ? (
              <>
                <span className="font-mono-tabular text-slate-300">
                  O <strong className="text-slate-100">{formatPrice(activeCandle.open)}</strong>
                </span>
                <span className="font-mono-tabular text-slate-300">
                  H <strong className="text-emerald-400">{formatPrice(activeCandle.high)}</strong>
                </span>
                <span className="font-mono-tabular text-slate-300">
                  L <strong className="text-rose-400">{formatPrice(activeCandle.low)}</strong>
                </span>
                <span className="font-mono-tabular text-slate-300">
                  C{' '}
                  <strong
                    className={
                      activeCandle.close >= activeCandle.open ? 'text-emerald-400' : 'text-rose-400'
                    }
                  >
                    {formatPrice(activeCandle.close)}
                  </strong>
                </span>
                <span
                  className={`font-mono-tabular ${
                    candleChangePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {candleChangePct >= 0 ? '+' : ''}
                  {candleChangePct.toFixed(2)}%
                </span>
                <span className="hidden sm:inline font-mono-tabular text-slate-400">
                  Vol {activeCandle.volume.toLocaleString('en-US', { maximumFractionDigits: 2 })}
                </span>
                <span className="hidden md:inline font-mono-tabular text-slate-400">
                  {formatTimestamp(activeCandle.openTime, timezone)}
                </span>
                {activeCandle.status !== 'complete' && (
                  <span className="text-amber-300 font-medium">
                    [{activeCandle.status === 'forming' ? 'Forming' : 'Incomplete'}{' '}
                    {activeCandle.sourceBarsCount}/{activeCandle.expectedBarsCount}]
                  </span>
                )}
              </>
            ) : (
              <span className="text-slate-400">بدون داده</span>
            )}
          </div>

          {selectedDataset.gaps.length > 0 && (
            <div className="pointer-events-none absolute top-2.5 right-24 z-10 hidden lg:flex items-center gap-1.5 rounded-lg bg-amber-500/15 border border-amber-500/35 px-2.5 py-1 text-[11px] text-amber-200">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{selectedDataset.gaps.length} شکاف در داده پایه</span>
            </div>
          )}

          {candlesLoading && (
            <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#0b0f17]/60 text-sm text-slate-300">
              در حال پردازش و بارگذاری کندل‌های {timeframe}...
            </div>
          )}

          {drawingsError && (
            <div
              role="alert"
              className="absolute bottom-3 right-24 z-30 flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-950/90 px-3 py-1.5 text-xs text-rose-200 shadow-lg"
            >
              <span>{drawingsError}</span>
              <button
                type="button"
                onClick={() => setDrawingsError(null)}
                className="text-rose-300 hover:text-white cursor-pointer"
              >
                ×
              </button>
            </div>
          )}

          {candlesError && (
            <div className="absolute inset-0 z-20 flex items-center justify-center p-6">
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
                {candlesError}
              </div>
            </div>
          )}

          <TradingChartCanvas
            ref={chartRef}
            datasetId={selectedDataset.id}
            candles={candles}
            gaps={selectedDataset.gaps}
            timeframe={timeframe}
            displayMode={displayMode}
            timezone={timezone}
            activeTool={activeTool}
            snapEnabled={snapEnabled}
            drawings={drawings}
            selectedDrawingId={selectedDrawingId}
            strategyOverlays={activeOverlays}
            focusTarget={readyFocusTarget}
            onSelectDrawing={(id) => {
              setSelectedDrawingId(id);
            }}
            onCreateDrawing={handleCreateDrawing}
            onUpdateDrawing={handleUpdateDrawing}
            onHoverChange={setHovered}
            onAutoScaleChange={() => {}}
            onToolComplete={() => setActiveTool('cursor')}
            onNeedOlderData={handleNeedOlderData}
          />

          {/* Compact Floating Contextual Action Bar for Selected Drawing (never blocks canvas or opens panels automatically) */}
          {(() => {
            const selectedDrawing = drawings.find((d) => d.id === selectedDrawingId) ?? null;
            if (!selectedDrawing) return null;
            return (
              <div
                aria-label="نوار ابزار شیء انتخاب‌شده"
                className="absolute bottom-10 left-2.5 z-10 flex items-center gap-1 rounded-lg border border-slate-700 bg-[#0e1420]/95 backdrop-blur-sm px-2.5 py-1.5 text-xs shadow-xl"
              >
                <span
                  className="w-2.5 h-2.5 rounded-sm shrink-0"
                  style={{ backgroundColor: selectedDrawing.style.color }}
                />
                <span className="font-medium text-slate-200 px-1">
                  {DRAWING_TOOL_NAMES[selectedDrawing.type]}
                </span>
                <button
                  type="button"
                  onClick={() => setSettingsDrawingId(selectedDrawing.id)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span>تنظیمات</span>
                </button>
                <button
                  type="button"
                  aria-label={selectedDrawing.locked ? 'باز کردن قفل شیء انتخاب‌شده' : 'قفل کردن شیء انتخاب‌شده'}
                  onClick={() =>
                    handleUpdateDrawing(
                      { ...selectedDrawing, locked: !selectedDrawing.locked, updatedAt: Date.now() },
                      true
                    )
                  }
                  className={`p-1 rounded hover:bg-slate-800 cursor-pointer ${
                    selectedDrawing.locked ? 'text-amber-400' : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {selectedDrawing.locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  aria-label="حذف شیء انتخاب‌شده"
                  onClick={() => handleDeleteDrawing(selectedDrawing.id)}
                  className="p-1 rounded text-slate-400 hover:text-rose-400 hover:bg-slate-800 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })()}
        </div>

        {/* Explicit Object Settings Panel (opened only on user command; closing preserves selection) */}
        {(() => {
          const settingsDrawing = drawings.find((d) => d.id === settingsDrawingId) ?? null;
          if (!settingsDrawing) return null;
          return (
            <div className="absolute inset-y-0 left-0 z-30 md:static md:z-auto h-full">
              <DrawingSettingsPanel
                drawing={settingsDrawing}
                activeTimeframe={timeframe}
                compatibleTimeframes={selectedDataset.compatibleTimeframes}
                timezone={timezone}
                onUpdateDrawing={handleUpdateDrawing}
                onDeleteDrawing={handleDeleteDrawing}
                onClose={() => setSettingsDrawingId(null)}
              />
            </div>
          );
        })()}

        {/* Collapsible Drawings Object Manager (opened/closed strictly by toolbar "اشیا" button) */}
        {inspectorOpen && (
          <div className="absolute inset-y-0 left-0 z-30 md:static md:z-auto h-full">
            <DrawingInspectorPanel
              drawings={drawings}
              selectedDrawingId={selectedDrawingId}
              settingsDrawingId={settingsDrawingId}
              onSelectDrawing={setSelectedDrawingId}
              onOpenSettings={(id) => setSettingsDrawingId(id)}
              onUpdateDrawing={handleUpdateDrawing}
              onDeleteDrawing={handleDeleteDrawing}
              onClose={() => setInspectorOpen(false)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
