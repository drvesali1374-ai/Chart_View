import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ChevronsRight } from 'lucide-react';
import type {
  Candle,
  ChartDisplayMode,
  DataGap,
  DisplayTimezone,
  DomainAnchor,
  DrawingObject,
  DrawingToolType,
  StrategyOverlayDataset,
  TimeframeId,
} from '../types/market';
import {
  barIndexToX,
  calculateRulerMetrics,
  computeAutoPriceBounds,
  computeCrosshairPosition,
  findCandleIndexAtOrBefore,
  fitAllCandlesViewport,
  focusTimeRangeViewport,
  formatDurationMs,
  formatPrice,
  formatTimestamp,
  getPlotDimensions,
  getVisibleCandleRange,
  hitTestDrawing,
  jumpToLatestViewport,
  normalizeDrawingStyle,
  priceToY,
  scalePriceBounds,
  timeToX,
  xToBarIndex,
  xToTime,
  yToPrice,
  zoomViewportAtX,
  type ChartViewport,
} from '../core/coordinates';
import { renderStrategyOverlays } from '../core/strategyLayer';

export interface TradingChartHandle {
  fitAll: () => void;
  jumpToLatest: () => void;
  focusTimeRange: (startMs: number, endMs: number) => void;
  resetAutoScale: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
}

export interface HoveredCandleInfo {
  candle: Candle | null;
  pointerTimeMs: number | null;
  pointerPrice: number | null;
}

interface TradingChartCanvasProps {
  datasetId: string;
  candles: Candle[];
  gaps: DataGap[];
  timeframe: TimeframeId;
  displayMode: ChartDisplayMode;
  timezone: DisplayTimezone;
  activeTool: DrawingToolType;
  snapEnabled: boolean;
  drawings: DrawingObject[];
  selectedDrawingId: string | null;
  strategyOverlays?: StrategyOverlayDataset[];
  focusTarget?: { startTimeMs: number; endTimeMs: number; nonce: number } | null;
  onSelectDrawing: (id: string | null) => void;
  onCreateDrawing: (drawing: Omit<DrawingObject, 'id' | 'createdAt' | 'updatedAt'>) => void;
  onUpdateDrawing: (drawing: DrawingObject, commitUndo?: boolean) => void;
  onHoverChange: (info: HoveredCandleInfo) => void;
  onAutoScaleChange: (auto: boolean) => void;
  onToolComplete: () => void;
  onNeedOlderData?: () => void;
}

function niceStep(range: number, maxTicks: number): number {
  if (range <= 0 || !Number.isFinite(range)) return 1;
  const rough = range / Math.max(2, maxTicks);
  const mag = Math.pow(10, Math.floor(Math.log10(rough)));
  const norm = rough / mag;
  let step = 1;
  if (norm >= 5) step = 10;
  else if (norm >= 2.5) step = 5;
  else if (norm >= 2) step = 2.5;
  else if (norm >= 1) step = 2;
  return step * mag;
}

function applyDash(ctx: CanvasRenderingContext2D, style: 'solid' | 'dashed' | 'dotted') {
  if (style === 'dashed') ctx.setLineDash([7, 5]);
  else if (style === 'dotted') ctx.setLineDash([2, 4]);
  else ctx.setLineDash([]);
}

export const TradingChartCanvas = React.forwardRef<TradingChartHandle, TradingChartCanvasProps>(
  function TradingChartCanvas(
    {
      datasetId,
      candles,
      gaps,
      timeframe,
      displayMode,
      timezone,
      activeTool,
      snapEnabled,
      drawings,
      selectedDrawingId,
      strategyOverlays = [],
      focusTarget = null,
      onSelectDrawing,
      onCreateDrawing,
      onUpdateDrawing,
      onHoverChange,
      onAutoScaleChange,
      onToolComplete,
      onNeedOlderData,
    },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    const [autoScaleActive, setAutoScaleActive] = useState(true);

    const vpRef = useRef<ChartViewport>({
      width: 1000,
      height: 600,
      priceAxisWidth: 78,
      timeAxisHeight: 30,
      barSpacing: 10,
      rightOffsetBar: 100,
      autoScale: true,
      minPrice: 0,
      maxPrice: 100,
    });

    const setAutoScaleState = (next: boolean) => {
      vpRef.current.autoScale = next;
      setAutoScaleActive(next);
      onAutoScaleChange(next);
    };

    const pointerRef = useRef<{ x: number; y: number; inside: boolean }>({
      x: 0,
      y: 0,
      inside: false,
    });

    const draftRef = useRef<{
      tool: Exclude<DrawingToolType, 'cursor'>;
      anchors: DomainAnchor[];
      isDragging: boolean;
    } | null>(null);

    const dragRef = useRef<
      | { kind: 'none' }
      | { kind: 'pan'; startX: number; startY: number; startRightBar: number; startMinP: number; startMaxP: number }
      | { kind: 'price_axis'; startY: number; startMinP: number; startMaxP: number }
      | { kind: 'time_axis'; startX: number; startSpacing: number; startRightBar: number }
      | {
          kind: 'drawing_anchor';
          drawing: DrawingObject;
          anchorIndex: number;
          initialDrawing: DrawingObject;
        }
      | {
          kind: 'drawing_body';
          drawing: DrawingObject;
          startTimeMs: number;
          startPrice: number;
          initialAnchors: DomainAnchor[];
        }
    >({ kind: 'none' });

    // Store latest props in refs so RAF render loop never tears down
    const propsRef = useRef({
      datasetId,
      candles,
      gaps,
      timeframe,
      displayMode,
      timezone,
      activeTool,
      snapEnabled,
      drawings,
      selectedDrawingId,
      strategyOverlays,
    });
    propsRef.current = {
      datasetId,
      candles,
      gaps,
      timeframe,
      displayMode,
      timezone,
      activeTool,
      snapEnabled,
      drawings,
      selectedDrawingId,
      strategyOverlays,
    };

    const rafIdRef = useRef<number | null>(null);
    const lastDatasetRef = useRef<string>('');
    const lastTimeframeRef = useRef<TimeframeId>(timeframe);
    const prevFirstOpenTimeRef = useRef<number | null>(null);
    const prevLastOpenTimeRef = useRef<number | null>(null);
    const lastAppliedFocusNonceRef = useRef<number>(0);
    const onNeedOlderDataRef = useRef(onNeedOlderData);
    onNeedOlderDataRef.current = onNeedOlderData;

    const scheduleRender = () => {
      if (rafIdRef.current !== null) return;
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null;
        drawFrame();
      });
    };

    const maybeRequestOlderData = () => {
      const cs = propsRef.current.candles;
      if (cs.length === 0 || !onNeedOlderDataRef.current) return;
      const { startIdx } = getVisibleCandleRange(cs, vpRef.current);
      if (startIdx <= 12) {
        onNeedOlderDataRef.current();
      }
    };

    // Reset/preserve viewport cleanly when dataset, timeframe, or progressive candle chunks change
    useEffect(() => {
      if (candles.length === 0) {
        prevFirstOpenTimeRef.current = null;
        prevLastOpenTimeRef.current = null;
        scheduleRender();
        return;
      }

      const datasetChanged = lastDatasetRef.current !== datasetId;
      const timeframeChanged = lastTimeframeRef.current !== timeframe;
      const newFirst = candles[0].openTime;
      const newLast = candles[candles.length - 1].openTime;

      if (datasetChanged) {
        lastDatasetRef.current = datasetId;
        lastTimeframeRef.current = timeframe;
        vpRef.current = jumpToLatestViewport(candles, vpRef.current, 110);
        setAutoScaleState(true);
      } else if (timeframeChanged) {
        // Keep the center visible timestamp anchored when switching timeframes!
        const { plotWidth } = getPlotDimensions(vpRef.current);
        const oldCenterBar = xToBarIndex(plotWidth / 2, vpRef.current);
        const prevTf = lastTimeframeRef.current;
        const centerTime = xToTime(plotWidth / 2, candles, prevTf, vpRef.current);
        lastTimeframeRef.current = timeframe;

        const nearestIdx = findCandleIndexAtOrBefore(candles, centerTime);
        if (nearestIdx >= 0 && oldCenterBar >= 0) {
          const barsFromCenter = plotWidth / 2 / vpRef.current.barSpacing;
          vpRef.current = {
            ...vpRef.current,
            rightOffsetBar: Math.min(candles.length + 12, nearestIdx + barsFromCenter),
          };
        } else {
          vpRef.current = jumpToLatestViewport(candles, vpRef.current, 110);
        }

        if (vpRef.current.autoScale) {
          const { startIdx, endIdx } = getVisibleCandleRange(candles, vpRef.current);
          const bounds = computeAutoPriceBounds(candles, startIdx, endIdx);
          vpRef.current.minPrice = bounds.minPrice;
          vpRef.current.maxPrice = bounds.maxPrice;
        }
      } else {
        // Same dataset & timeframe: check if older history was prepended at index 0
        if (
          prevFirstOpenTimeRef.current !== null &&
          newFirst < prevFirstOpenTimeRef.current
        ) {
          const oldFirstIdx = findCandleIndexAtOrBefore(candles, prevFirstOpenTimeRef.current);
          if (oldFirstIdx > 0) {
            vpRef.current.rightOffsetBar += oldFirstIdx;
          }
        }
        // If viewport was following the live right edge when new tail candles appended, keep tracking right edge
        if (
          prevLastOpenTimeRef.current !== null &&
          newLast > prevLastOpenTimeRef.current
        ) {
          const addedTailIdx = findCandleIndexAtOrBefore(candles, prevLastOpenTimeRef.current);
          const oldLenEstimate = addedTailIdx >= 0 ? addedTailIdx + 1 : candles.length;
          const tailDelta = candles.length - oldLenEstimate;
          if (tailDelta > 0 && vpRef.current.rightOffsetBar >= oldLenEstimate - 2) {
            vpRef.current.rightOffsetBar += tailDelta;
          }
        }

        if (vpRef.current.autoScale) {
          const { startIdx, endIdx } = getVisibleCandleRange(candles, vpRef.current);
          const bounds = computeAutoPriceBounds(candles, startIdx, endIdx);
          vpRef.current.minPrice = bounds.minPrice;
          vpRef.current.maxPrice = bounds.maxPrice;
        }
      }

      if (focusTarget && focusTarget.nonce !== lastAppliedFocusNonceRef.current) {
        lastAppliedFocusNonceRef.current = focusTarget.nonce;
        vpRef.current = focusTimeRangeViewport(
          candles,
          timeframe,
          focusTarget.startTimeMs,
          focusTarget.endTimeMs,
          vpRef.current
        );
        setAutoScaleState(true);
      }

      prevFirstOpenTimeRef.current = newFirst;
      prevLastOpenTimeRef.current = newLast;
      scheduleRender();
    }, [datasetId, timeframe, candles, focusTarget?.nonce]);

    // Trigger redraw on style/tool/drawings changes
    useEffect(() => {
      scheduleRender();
    }, [displayMode, timezone, drawings, selectedDrawingId, strategyOverlays, gaps, activeTool]);

    // Observe container resize
    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;

      const updateSize = () => {
        const rect = container.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          vpRef.current.width = rect.width;
          vpRef.current.height = rect.height;
          if (vpRef.current.autoScale && propsRef.current.candles.length > 0) {
            const { startIdx, endIdx } = getVisibleCandleRange(
              propsRef.current.candles,
              vpRef.current
            );
            const bounds = computeAutoPriceBounds(propsRef.current.candles, startIdx, endIdx);
            vpRef.current.minPrice = bounds.minPrice;
            vpRef.current.maxPrice = bounds.maxPrice;
          }
          scheduleRender();
        }
      };

      updateSize();
      const observer = new ResizeObserver(updateSize);
      observer.observe(container);
      return () => {
        observer.disconnect();
        if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current);
      };
    }, []);

    useImperativeHandle(ref, () => ({
      fitAll() {
        vpRef.current = fitAllCandlesViewport(propsRef.current.candles, vpRef.current);
        setAutoScaleState(true);
        scheduleRender();
      },
      jumpToLatest() {
        vpRef.current = jumpToLatestViewport(propsRef.current.candles, vpRef.current, 110);
        scheduleRender();
      },
      focusTimeRange(startMs: number, endMs: number) {
        vpRef.current = focusTimeRangeViewport(
          propsRef.current.candles,
          propsRef.current.timeframe,
          startMs,
          endMs,
          vpRef.current
        );
        setAutoScaleState(true);
        scheduleRender();
      },
      resetAutoScale() {
        const c = propsRef.current.candles;
        const { startIdx, endIdx } = getVisibleCandleRange(c, vpRef.current);
        const bounds = computeAutoPriceBounds(c, startIdx, endIdx);
        vpRef.current.minPrice = bounds.minPrice;
        vpRef.current.maxPrice = bounds.maxPrice;
        setAutoScaleState(true);
        scheduleRender();
      },
      zoomIn() {
        const { plotWidth } = getPlotDimensions(vpRef.current);
        vpRef.current = zoomViewportAtX(vpRef.current, plotWidth / 2, 1.25);
        if (vpRef.current.autoScale) {
          const { startIdx, endIdx } = getVisibleCandleRange(propsRef.current.candles, vpRef.current);
          const bounds = computeAutoPriceBounds(propsRef.current.candles, startIdx, endIdx);
          vpRef.current.minPrice = bounds.minPrice;
          vpRef.current.maxPrice = bounds.maxPrice;
        }
        scheduleRender();
      },
      zoomOut() {
        const { plotWidth } = getPlotDimensions(vpRef.current);
        vpRef.current = zoomViewportAtX(vpRef.current, plotWidth / 2, 0.8);
        if (vpRef.current.autoScale) {
          const { startIdx, endIdx } = getVisibleCandleRange(propsRef.current.candles, vpRef.current);
          const bounds = computeAutoPriceBounds(propsRef.current.candles, startIdx, endIdx);
          vpRef.current.minPrice = bounds.minPrice;
          vpRef.current.maxPrice = bounds.maxPrice;
        }
        scheduleRender();
      },
    }));

    function snapAnchor(x: number, y: number): DomainAnchor {
      const { candles: cs, timeframe: tf, snapEnabled: snap } = propsRef.current;
      const vp = vpRef.current;
      const rawTime = xToTime(x, cs, tf, vp);
      const rawPrice = yToPrice(y, vp);

      if (!snap || cs.length === 0) {
        return { timeMs: rawTime, price: rawPrice };
      }

      const barIdx = Math.max(0, Math.min(cs.length - 1, Math.round(xToBarIndex(x, vp))));
      const nearest = cs[barIdx];
      const candidates = [nearest.open, nearest.high, nearest.low, nearest.close];
      let bestPrice = rawPrice;
      let bestDist = Infinity;
      for (const p of candidates) {
        const d = Math.abs(priceToY(p, vp) - y);
        if (d < bestDist) {
          bestDist = d;
          bestPrice = p;
        }
      }
      return {
        timeMs: nearest.openTime,
        price: bestDist < 28 ? bestPrice : rawPrice,
      };
    }

    function drawFrame() {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const vp = vpRef.current;
      const dpr = Math.min(2.5, window.devicePixelRatio || 1);
      const targetW = Math.round(vp.width * dpr);
      const targetH = Math.round(vp.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      const {
        candles: cs,
        gaps: gapList,
        timeframe: tf,
        displayMode: mode,
        timezone: tz,
        drawings: drawingList,
        selectedDrawingId: selId,
        strategyOverlays: overlays,
      } = propsRef.current;

      const { plotWidth, plotHeight } = getPlotDimensions(vp);

      // Background
      ctx.fillStyle = '#0b0f17';
      ctx.fillRect(0, 0, vp.width, vp.height);

      // Clip to plot area for grid, gaps, candles, overlays, and drawings
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, plotWidth, plotHeight);
      ctx.clip();

      // 1. Horizontal Price Grid
      const priceRange = vp.maxPrice - vp.minPrice;
      const priceStep = niceStep(priceRange, Math.floor(plotHeight / 52));
      const firstPriceTick = Math.ceil(vp.minPrice / priceStep) * priceStep;

      ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
      ctx.lineWidth = 1;
      for (let p = firstPriceTick; p <= vp.maxPrice; p += priceStep) {
        const y = Math.round(priceToY(p, vp)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(plotWidth, y);
        ctx.stroke();
      }

      // 2. Vertical Time Grid (adaptive non-overlapping spacing)
      const { startIdx, endIdx } = getVisibleCandleRange(cs, vp);
      const minLabelGapPx = 115;
      const barStep = Math.max(1, Math.ceil(minLabelGapPx / Math.max(0.5, vp.barSpacing)));

      const timeTicks: Array<{ x: number; timeMs: number }> = [];
      if (cs.length > 0 && endIdx >= startIdx) {
        const alignedFirst = Math.floor(startIdx / barStep) * barStep;
        for (let i = Math.max(0, alignedFirst); i <= endIdx; i += barStep) {
          const x = barIndexToX(i, vp);
          if (x >= 0 && x <= plotWidth) {
            timeTicks.push({ x, timeMs: cs[i].openTime });
            ctx.beginPath();
            ctx.moveTo(Math.round(x) + 0.5, 0);
            ctx.lineTo(Math.round(x) + 0.5, plotHeight);
            ctx.stroke();
          }
        }
      }

      // 3. Gap Highlight Bands
      if (gapList.length > 0 && cs.length > 0) {
        for (const g of gapList) {
          const gx1 = timeToX(g.startTime, cs, tf, vp);
          const gx2 = timeToX(g.endTime, cs, tf, vp);
          if (gx2 < 0 || gx1 > plotWidth) continue;
          const xStart = Math.max(0, Math.min(gx1, gx2));
          const width = Math.max(3, Math.abs(gx2 - gx1));
          ctx.fillStyle =
            g.classification === 'market_closed_or_illiquid'
              ? 'rgba(148, 163, 184, 0.06)'
              : 'rgba(245, 158, 11, 0.09)';
          ctx.fillRect(xStart, 0, width, plotHeight);
        }
      }

      // 4. Volume Histogram (bottom 18% of plot)
      if (cs.length > 0 && endIdx >= startIdx) {
        let maxVol = 0;
        for (let i = startIdx; i <= endIdx; i++) {
          if (cs[i].volume > maxVol) maxVol = cs[i].volume;
        }
        if (maxVol > 0) {
          const volHeight = plotHeight * 0.16;
          const visibleCount = endIdx - startIdx + 1;
          const step = visibleCount > plotWidth * 1.5 ? Math.ceil(visibleCount / plotWidth) : 1;
          const barW = Math.max(1, Math.min(18, vp.barSpacing * step * 0.68));

          for (let i = startIdx; i <= endIdx; i += step) {
            const c = cs[i];
            const x = barIndexToX(i, vp);
            const h = (c.volume / maxVol) * volHeight;
            ctx.fillStyle =
              c.close >= c.open ? 'rgba(16, 185, 129, 0.22)' : 'rgba(244, 63, 94, 0.22)';
            ctx.fillRect(x - barW / 2, plotHeight - h, barW, h);
          }
        }
      }

      // 5. Price Series (Candles or Line/Area with LOD decimation for 100k+ bars)
      if (cs.length > 0 && endIdx >= startIdx) {
        const visibleCount = endIdx - startIdx + 1;

        if (mode === 'candles') {
          const lodStride =
            visibleCount > plotWidth * 1.6
              ? Math.max(1, Math.floor(visibleCount / plotWidth))
              : 1;
          const candleBodyW = Math.max(1.2, Math.min(22, vp.barSpacing * lodStride * 0.72));

          for (let i = startIdx; i <= endIdx; i += lodStride) {
            let open = cs[i].open;
            let high = cs[i].high;
            let low = cs[i].low;
            let close = cs[i].close;
            let status = cs[i].status;

            if (lodStride > 1) {
              const bucketEnd = Math.min(endIdx, i + lodStride - 1);
              close = cs[bucketEnd].close;
              for (let j = i + 1; j <= bucketEnd; j++) {
                if (cs[j].high > high) high = cs[j].high;
                if (cs[j].low < low) low = cs[j].low;
                if (cs[j].status !== 'complete') status = cs[j].status;
              }
            }

            const centerX = barIndexToX(i + (lodStride - 1) * 0.5, vp);
            const yHigh = priceToY(high, vp);
            const yLow = priceToY(low, vp);
            const yOpen = priceToY(open, vp);
            const yClose = priceToY(close, vp);

            const isBull = close >= open;
            const color = isBull ? '#10b981' : '#f43f5e';
            const topY = Math.min(yOpen, yClose);
            const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));

            // Wick
            ctx.strokeStyle = color;
            ctx.lineWidth = Math.max(1, Math.min(1.6, candleBodyW * 0.18));
            ctx.beginPath();
            ctx.moveTo(centerX, yHigh);
            ctx.lineTo(centerX, yLow);
            ctx.stroke();

            // Body
            if (status === 'incomplete') {
              // Incomplete aggregated candle rendered hollow + amber dashed outline
              ctx.fillStyle = isBull ? 'rgba(16, 185, 129, 0.25)' : 'rgba(244, 63, 94, 0.25)';
              ctx.fillRect(centerX - candleBodyW / 2, topY, candleBodyW, bodyH);
              ctx.strokeStyle = '#f59e0b';
              ctx.lineWidth = 1;
              ctx.strokeRect(centerX - candleBodyW / 2, topY, candleBodyW, bodyH);
            } else {
              ctx.fillStyle = color;
              ctx.fillRect(centerX - candleBodyW / 2, topY, candleBodyW, bodyH);
            }
          }
        } else {
          // Line / Area mode
          const stride =
            visibleCount > plotWidth * 1.5
              ? Math.max(1, Math.floor(visibleCount / plotWidth))
              : 1;
          ctx.beginPath();
          let firstX = 0;
          let lastX = 0;
          for (let i = startIdx; i <= endIdx; i += stride) {
            const x = barIndexToX(i, vp);
            const y = priceToY(cs[i].close, vp);
            if (i === startIdx) {
              firstX = x;
              ctx.moveTo(x, y);
            } else {
              ctx.lineTo(x, y);
            }
            lastX = x;
          }
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 2;
          ctx.stroke();

          if (mode === 'area') {
            ctx.lineTo(lastX, plotHeight);
            ctx.lineTo(firstX, plotHeight);
            ctx.closePath();
            const grad = ctx.createLinearGradient(0, 0, 0, plotHeight);
            grad.addColorStop(0, 'rgba(56, 189, 248, 0.28)');
            grad.addColorStop(1, 'rgba(56, 189, 248, 0.01)');
            ctx.fillStyle = grad;
            ctx.fill();
          }
        }

        // Last price horizontal guide line
        const latest = cs[cs.length - 1];
        const yLatest = priceToY(latest.close, vp);
        if (yLatest >= 0 && yLatest <= plotHeight) {
          ctx.save();
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = latest.close >= latest.open ? 'rgba(16, 185, 129, 0.5)' : 'rgba(244, 63, 94, 0.5)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(0, yLatest);
          ctx.lineTo(plotWidth, yLatest);
          ctx.stroke();
          ctx.restore();
        }
      }

      // 6. Future Strategy Overlays (Signals, Entries, Exits, TP/SL)
      renderStrategyOverlays(ctx, overlays, cs, tf, vp);

      // 7. Persistent User Drawings
      const drawSingleObject = (d: DrawingObject, isDraft = false) => {
        if (!d.visible) return;
        if (d.visibleTimeframes !== 'all' && !d.visibleTimeframes.includes(tf)) return;

        const pts = d.anchors.map((a) => ({
          x: timeToX(a.timeMs, cs, tf, vp),
          y: priceToY(a.price, vp),
        }));
        if (pts.length === 0) return;

        const style = normalizeDrawingStyle(d.style);

        ctx.save();

        const strokePath = (drawFn: () => void) => {
          if (style.strokeOpacity <= 0) return;
          ctx.save();
          ctx.globalAlpha = style.strokeOpacity;
          ctx.strokeStyle = style.color;
          ctx.lineWidth = style.lineWidth;
          applyDash(ctx, style.lineStyle);
          drawFn();
          ctx.restore();
        };

        if (d.type === 'hline') {
          const y = pts[0].y;
          strokePath(() => {
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(plotWidth, y);
            ctx.stroke();
          });
          if (d.label) {
            ctx.fillStyle = style.color;
            ctx.font = '500 11px "Vazirmatn", sans-serif';
            ctx.fillText(d.label, 10, y - 6);
          }
        } else if (d.type === 'vline') {
          const x = pts[0].x;
          strokePath(() => {
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, plotHeight);
            ctx.stroke();
          });
        } else if (d.type === 'price_segment' && pts.length >= 2) {
          strokePath(() => {
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            ctx.lineTo(pts[1].x, pts[0].y);
            ctx.stroke();
          });
        } else if (d.type === 'trendline' && pts.length >= 2) {
          strokePath(() => {
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            ctx.lineTo(pts[1].x, pts[1].y);
            ctx.stroke();
          });
        } else if (d.type === 'ray' && pts.length >= 2) {
          const dx = pts[1].x - pts[0].x;
          const dy = pts[1].y - pts[0].y;
          const len = Math.hypot(dx, dy);
          strokePath(() => {
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            if (len > 1e-3) {
              const ext = Math.max(plotWidth, plotHeight) * 4;
              ctx.lineTo(pts[0].x + (dx / len) * ext, pts[0].y + (dy / len) * ext);
            } else {
              ctx.lineTo(pts[1].x, pts[1].y);
            }
            ctx.stroke();
          });
        } else if (d.type === 'rectangle' && pts.length >= 2) {
          const rx = Math.min(pts[0].x, pts[1].x);
          const ry = Math.min(pts[0].y, pts[1].y);
          const rw = Math.abs(pts[1].x - pts[0].x);
          const rh = Math.abs(pts[1].y - pts[0].y);
          if (style.fillOpacity > 0) {
            ctx.save();
            ctx.globalAlpha = style.fillOpacity;
            ctx.fillStyle = style.fillColor || style.color;
            ctx.fillRect(rx, ry, rw, rh);
            ctx.restore();
          }
          strokePath(() => {
            ctx.strokeRect(rx, ry, rw, rh);
          });
          if (d.label) {
            ctx.fillStyle = style.color;
            ctx.font = '500 11px "Vazirmatn", sans-serif';
            ctx.fillText(d.label, rx + 6, ry + 15);
          }
        } else if (d.type === 'ruler' && pts.length >= 2) {
          const rx = Math.min(pts[0].x, pts[1].x);
          const ry = Math.min(pts[0].y, pts[1].y);
          const rw = Math.abs(pts[1].x - pts[0].x);
          const rh = Math.abs(pts[1].y - pts[0].y);
          const metrics = calculateRulerMetrics(d.anchors[0], d.anchors[1], tf);
          const positive = metrics.priceDiff >= 0;

          if (style.fillOpacity > 0) {
            ctx.save();
            ctx.globalAlpha = style.fillOpacity;
            ctx.fillStyle = style.fillColor || style.color || (positive ? '#10b981' : '#f43f5e');
            ctx.fillRect(rx, ry, rw, rh);
            ctx.restore();
          }

          strokePath(() => {
            ctx.strokeRect(rx, ry, rw, rh);
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            ctx.lineTo(pts[1].x, pts[1].y);
            ctx.stroke();
          });

          // Info pill box inside or below ruler (always full opacity for crisp readability)
          const text1 = `${positive ? '+' : ''}${formatPrice(metrics.priceDiff)} (${
            positive ? '+' : ''
          }${metrics.percentDiff.toFixed(2)}%)`;
          const text2 = `${metrics.barCount} bars · ${formatDurationMs(metrics.timeDiffMs)}`;
          ctx.font = '600 11px "JetBrains Mono", monospace';
          const boxW = Math.max(ctx.measureText(text1).width, ctx.measureText(text2).width) + 18;
          const boxH = 38;
          const boxX = Math.max(8, Math.min(plotWidth - boxW - 8, rx + rw / 2 - boxW / 2));
          const boxY = Math.max(8, Math.min(plotHeight - boxH - 8, ry + rh + 6));

          ctx.fillStyle = '#0f172a';
          ctx.fillRect(boxX, boxY, boxW, boxH);
          ctx.strokeStyle = style.color || (positive ? '#10b981' : '#f43f5e');
          ctx.setLineDash([]);
          ctx.lineWidth = 1;
          ctx.strokeRect(boxX, boxY, boxW, boxH);

          ctx.fillStyle = positive ? '#34d399' : '#fb7185';
          ctx.textAlign = 'center';
          ctx.fillText(text1, boxX + boxW / 2, boxY + 15);
          ctx.fillStyle = '#cbd5e1';
          ctx.fillText(text2, boxX + boxW / 2, boxY + 30);
        }

        // Selection handles (always crisp at full opacity)
        if (!isDraft && d.id === selId) {
          ctx.setLineDash([]);
          for (const p of pts) {
            ctx.fillStyle = '#0b0f17';
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
        }

        ctx.restore();
      };

      for (const d of drawingList) {
        drawSingleObject(d, false);
      }

      if (draftRef.current && draftRef.current.anchors.length >= 2) {
        drawSingleObject(
          {
            id: 'draft',
            datasetId: propsRef.current.datasetId,
            symbol: '',
            type: draftRef.current.tool,
            anchors: draftRef.current.anchors,
            style: {
              color: draftRef.current.tool === 'ruler' ? '#10b981' : '#38bdf8',
              lineWidth: 1.5,
              lineStyle: 'solid',
              strokeOpacity: 1,
              fillOpacity: 0.16,
            },
            locked: false,
            visible: true,
            visibleTimeframes: 'all',
            createdAt: 0,
            updatedAt: 0,
          },
          true
        );
      }

      // 8. Crosshair Lines inside plot
      // Vertical line snaps strictly to the nearest candle center; horizontal line tracks pointer Y freely.
      const ptr = pointerRef.current;
      const crosshairSnap =
        ptr.inside && ptr.x >= 0 && ptr.x <= plotWidth && ptr.y >= 0 && ptr.y <= plotHeight
          ? computeCrosshairPosition(ptr.x, ptr.y, cs, tf, vp)
          : null;

      if (crosshairSnap) {
        ctx.save();
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        if (crosshairSnap.snappedX >= 0 && crosshairSnap.snappedX <= plotWidth) {
          const vx = Math.round(crosshairSnap.snappedX) + 0.5;
          ctx.moveTo(vx, 0);
          ctx.lineTo(vx, plotHeight);
        }
        const hy = Math.round(crosshairSnap.y) + 0.5;
        ctx.moveTo(0, hy);
        ctx.lineTo(plotWidth, hy);
        ctx.stroke();
        ctx.restore();
      }

      ctx.restore(); // End plot clip

      // 9. Right Price Axis
      ctx.fillStyle = '#0e1420';
      ctx.fillRect(plotWidth, 0, vp.priceAxisWidth, vp.height);
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotWidth + 0.5, 0);
      ctx.lineTo(plotWidth + 0.5, vp.height);
      ctx.stroke();

      ctx.font = '500 11px "JetBrains Mono", monospace';
      ctx.fillStyle = '#94a3b8';
      ctx.textAlign = 'left';
      for (let p = firstPriceTick; p <= vp.maxPrice; p += priceStep) {
        const y = priceToY(p, vp);
        if (y >= 10 && y <= plotHeight - 10) {
          ctx.fillText(formatPrice(p), plotWidth + 8, y + 4);
        }
      }

      // Horizontal line price tags on axis
      for (const d of drawingList) {
        if (!d.visible || (d.type !== 'hline' && d.type !== 'price_segment')) continue;
        if (d.visibleTimeframes !== 'all' && !d.visibleTimeframes.includes(tf)) continue;
        const p = d.anchors[0]?.price;
        if (p === undefined) continue;
        const y = priceToY(p, vp);
        if (y >= 8 && y <= plotHeight - 8) {
          ctx.fillStyle = d.style.color;
          ctx.fillRect(plotWidth + 2, y - 9, vp.priceAxisWidth - 4, 18);
          ctx.fillStyle = '#0b0f17';
          ctx.font = '600 10px "JetBrains Mono", monospace';
          ctx.fillText(formatPrice(p), plotWidth + 7, y + 3.5);
        }
      }

      // Latest candle price tag on axis
      if (cs.length > 0) {
        const latest = cs[cs.length - 1];
        const yLatest = priceToY(latest.close, vp);
        if (yLatest >= 8 && yLatest <= plotHeight - 8) {
          ctx.fillStyle = latest.close >= latest.open ? '#10b981' : '#f43f5e';
          ctx.fillRect(plotWidth + 2, yLatest - 10, vp.priceAxisWidth - 4, 20);
          ctx.fillStyle = '#0b0f17';
          ctx.font = '700 11px "JetBrains Mono", monospace';
          ctx.fillText(formatPrice(latest.close), plotWidth + 7, yLatest + 4);
        }
      }

      // Crosshair price badge
      if (ptr.inside && ptr.y >= 0 && ptr.y <= plotHeight) {
        const hoverPrice = yToPrice(ptr.y, vp);
        ctx.fillStyle = '#334155';
        ctx.fillRect(plotWidth + 2, ptr.y - 10, vp.priceAxisWidth - 4, 20);
        ctx.fillStyle = '#f8fafc';
        ctx.font = '600 11px "JetBrains Mono", monospace';
        ctx.fillText(formatPrice(hoverPrice), plotWidth + 7, ptr.y + 4);
      }

      // 10. Bottom Time Axis
      ctx.fillStyle = '#0e1420';
      ctx.fillRect(0, plotHeight, plotWidth, vp.timeAxisHeight);
      ctx.strokeStyle = '#1e293b';
      ctx.beginPath();
      ctx.moveTo(0, plotHeight + 0.5);
      ctx.lineTo(plotWidth, plotHeight + 0.5);
      ctx.stroke();

      ctx.font = '500 11px "JetBrains Mono", monospace';
      ctx.fillStyle = '#94a3b8';
      ctx.textAlign = 'center';
      for (const tick of timeTicks) {
        const label = formatTimestamp(tick.timeMs, tz).slice(5); // MM-DD HH:mm
        ctx.fillText(label, tick.x, plotHeight + 19);
      }

      // Crosshair time badge (strictly synchronized with snapped candle)
      if (crosshairSnap && cs.length > 0) {
        const label = formatTimestamp(crosshairSnap.timeMs, tz);
        const w = ctx.measureText(label).width + 16;
        const clampedX = Math.max(0, Math.min(plotWidth, crosshairSnap.snappedX));
        const bx = Math.max(2, Math.min(plotWidth - w - 2, clampedX - w / 2));
        ctx.fillStyle = '#334155';
        ctx.fillRect(bx, plotHeight + 4, w, 22);
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(label, bx + w / 2, plotHeight + 19);
      }

      // 11. Bottom-Right Axis Corner Intersection
      ctx.fillStyle = '#0e1420';
      ctx.fillRect(plotWidth, plotHeight, vp.priceAxisWidth, vp.timeAxisHeight);
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotWidth + 0.5, plotHeight);
      ctx.lineTo(plotWidth + 0.5, vp.height);
      ctx.moveTo(plotWidth, plotHeight + 0.5);
      ctx.lineTo(vp.width, plotHeight + 0.5);
      ctx.stroke();

      ctx.restore();
    }

    const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const vp = vpRef.current;
      const { plotWidth, plotHeight } = getPlotDimensions(vp);
      const {
        candles: cs,
        timeframe: tf,
        activeTool: tool,
        drawings: drawingList,
        datasetId: dsId,
      } = propsRef.current;

      canvas.setPointerCapture(e.pointerId);

      // Right price axis drag -> vertical scaling
      if (x > plotWidth && y <= plotHeight) {
        dragRef.current = {
          kind: 'price_axis',
          startY: y,
          startMinP: vp.minPrice,
          startMaxP: vp.maxPrice,
        };
        return;
      }

      // Bottom time axis drag -> horizontal scaling
      if (y > plotHeight && x <= plotWidth) {
        dragRef.current = {
          kind: 'time_axis',
          startX: x,
          startSpacing: vp.barSpacing,
          startRightBar: vp.rightOffsetBar,
        };
        return;
      }

      if (x > plotWidth || y > plotHeight) return;

      // Active drawing tool creation
      if (tool !== 'cursor') {
        const anchor = snapAnchor(x, y);

        if (tool === 'hline' || tool === 'vline') {
          onCreateDrawing({
            datasetId: dsId,
            symbol: '',
            type: tool,
            anchors: [anchor],
            style: {
              color: '#38bdf8',
              lineWidth: 1.5,
              lineStyle: 'solid',
              strokeOpacity: 1,
              fillOpacity: 0.15,
            },
            locked: false,
            visible: true,
            visibleTimeframes: 'all',
          });
          onToolComplete();
          return;
        }

        if (!draftRef.current) {
          draftRef.current = {
            tool,
            anchors: [anchor, { ...anchor }],
            isDragging: true,
          };
          scheduleRender();
          return;
        } else {
          // Second click completes two-point drawing
          const finalAnchors = [draftRef.current.anchors[0], anchor];
          if (tool === 'price_segment') {
            finalAnchors[1] = { timeMs: anchor.timeMs, price: finalAnchors[0].price };
          }
          onCreateDrawing({
            datasetId: dsId,
            symbol: '',
            type: tool,
            anchors: finalAnchors,
            style: {
              color: tool === 'ruler' ? '#10b981' : '#38bdf8',
              lineWidth: 1.5,
              lineStyle: 'solid',
              strokeOpacity: 1,
              fillOpacity: 0.16,
            },
            locked: false,
            visible: true,
            visibleTimeframes: 'all',
          });
          draftRef.current = null;
          onToolComplete();
          scheduleRender();
          return;
        }
      }

      // Cursor mode: check drawings top-to-bottom for selection or handle drag
      for (let i = drawingList.length - 1; i >= 0; i--) {
        const d = drawingList[i];
        const hit = hitTestDrawing(d, x, y, cs, tf, vp);
        if (hit.hit) {
          onSelectDrawing(d.id);
          if (!d.locked) {
            if (hit.anchorIndex !== null) {
              dragRef.current = {
                kind: 'drawing_anchor',
                drawing: d,
                anchorIndex: hit.anchorIndex,
                initialDrawing: structuredClone(d),
              };
            } else {
              dragRef.current = {
                kind: 'drawing_body',
                drawing: d,
                startTimeMs: xToTime(x, cs, tf, vp),
                startPrice: yToPrice(y, vp),
                initialAnchors: structuredClone(d.anchors),
              };
            }
          }
          return;
        }
      }

      // Empty plot click: deselect drawing and start pan
      onSelectDrawing(null);
      dragRef.current = {
        kind: 'pan',
        startX: x,
        startY: y,
        startRightBar: vp.rightOffsetBar,
        startMinP: vp.minPrice,
        startMaxP: vp.maxPrice,
      };
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const vp = vpRef.current;
      const { plotWidth, plotHeight } = getPlotDimensions(vp);
      const { candles: cs, timeframe: tf } = propsRef.current;

      pointerRef.current = { x, y, inside: true };

      // Update draft drawing preview
      if (draftRef.current) {
        const anchor = snapAnchor(x, y);
        if (draftRef.current.tool === 'price_segment') {
          anchor.price = draftRef.current.anchors[0].price;
        }
        draftRef.current.anchors[1] = anchor;
        scheduleRender();
      }

      const drag = dragRef.current;
      if (drag.kind === 'pan') {
        const dx = x - drag.startX;
        const dy = y - drag.startY;
        const deltaBars = dx / vp.barSpacing;
        vp.rightOffsetBar = drag.startRightBar - deltaBars;

        if (!vp.autoScale || Math.abs(dy) > 4 && e.shiftKey) {
          if (vp.autoScale && e.shiftKey) {
            setAutoScaleState(false);
          }
          const span = drag.startMaxP - drag.startMinP;
          const deltaPrice = (dy / Math.max(1, plotHeight)) * span;
          vp.minPrice = drag.startMinP + deltaPrice;
          vp.maxPrice = drag.startMaxP + deltaPrice;
        }

        if (vp.autoScale && cs.length > 0) {
          const { startIdx, endIdx } = getVisibleCandleRange(cs, vp);
          const bounds = computeAutoPriceBounds(cs, startIdx, endIdx);
          vp.minPrice = bounds.minPrice;
          vp.maxPrice = bounds.maxPrice;
        }
        maybeRequestOlderData();
        scheduleRender();
      } else if (drag.kind === 'price_axis') {
        const dy = y - drag.startY;
        const factor = Math.exp(dy * 0.006);
        const tempVp: ChartViewport = {
          ...vp,
          minPrice: drag.startMinP,
          maxPrice: drag.startMaxP,
        };
        const scaled = scalePriceBounds(tempVp, factor);
        vp.minPrice = scaled.minPrice;
        vp.maxPrice = scaled.maxPrice;
        setAutoScaleState(false);
        scheduleRender();
      } else if (drag.kind === 'time_axis') {
        const dx = x - drag.startX;
        const factor = Math.exp(-dx * 0.005);
        vp.barSpacing = Math.max(1.2, Math.min(64, drag.startSpacing * factor));
        if (vp.autoScale && cs.length > 0) {
          const { startIdx, endIdx } = getVisibleCandleRange(cs, vp);
          const bounds = computeAutoPriceBounds(cs, startIdx, endIdx);
          vp.minPrice = bounds.minPrice;
          vp.maxPrice = bounds.maxPrice;
        }
        maybeRequestOlderData();
        scheduleRender();
      } else if (drag.kind === 'drawing_anchor') {
        const anchor = snapAnchor(x, y);
        const updated = structuredClone(drag.initialDrawing);
        updated.anchors[drag.anchorIndex] = anchor;
        if (updated.type === 'price_segment' && updated.anchors.length >= 2) {
          updated.anchors[0].price = anchor.price;
          updated.anchors[1].price = anchor.price;
        }
        drag.drawing = updated;
        onUpdateDrawing(updated, false);
      } else if (drag.kind === 'drawing_body') {
        const currTime = xToTime(x, cs, tf, vp);
        const currPrice = yToPrice(y, vp);
        const dt = currTime - drag.startTimeMs;
        const dp = currPrice - drag.startPrice;
        const updated: DrawingObject = {
          ...drag.drawing,
          anchors: drag.initialAnchors.map((a) => ({
            timeMs: a.timeMs + dt,
            price: a.price + dp,
          })),
          updatedAt: Date.now(),
        };
        drag.drawing = updated;
        onUpdateDrawing(updated, false);
      } else {
        // Hover OHLCV update strictly synchronized with snapped candle
        if (x >= 0 && x <= plotWidth && y >= 0 && y <= plotHeight && cs.length > 0) {
          const snap = computeCrosshairPosition(x, y, cs, tf, vp);
          onHoverChange({
            candle: snap.candle,
            pointerTimeMs: snap.timeMs,
            pointerPrice: snap.price,
          });
        }
        scheduleRender();
      }
    };

    const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (canvas && canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }

      const rect = canvas?.getBoundingClientRect();
      const x = rect ? e.clientX - rect.left : 0;
      const y = rect ? e.clientY - rect.top : 0;

      // Support drag-to-draw for two-point tools if pointer moved noticeably
      if (draftRef.current && draftRef.current.isDragging) {
        const p0 = draftRef.current.anchors[0];
        const p1 = snapAnchor(x, y);
        const px0 = timeToX(p0.timeMs, propsRef.current.candles, propsRef.current.timeframe, vpRef.current);
        const py0 = priceToY(p0.price, vpRef.current);
        const movedEnough = Math.hypot(x - px0, y - py0) > 14;
        draftRef.current.isDragging = false;
        if (movedEnough) {
          const finalAnchors = [p0, p1];
          if (draftRef.current.tool === 'price_segment') {
            finalAnchors[1] = { timeMs: p1.timeMs, price: p0.price };
          }
          onCreateDrawing({
            datasetId: propsRef.current.datasetId,
            symbol: '',
            type: draftRef.current.tool,
            anchors: finalAnchors,
            style: {
              color: draftRef.current.tool === 'ruler' ? '#10b981' : '#38bdf8',
              lineWidth: 1.5,
              lineStyle: 'solid',
              strokeOpacity: 1,
              fillOpacity: 0.16,
            },
            locked: false,
            visible: true,
            visibleTimeframes: 'all',
          });
          draftRef.current = null;
          onToolComplete();
          scheduleRender();
        }
      }

      if (dragRef.current.kind === 'drawing_anchor' || dragRef.current.kind === 'drawing_body') {
        onUpdateDrawing(dragRef.current.drawing, true);
      }
      dragRef.current = { kind: 'none' };
    };

    const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const vp = vpRef.current;
      const { plotWidth } = getPlotDimensions(vp);
      const anchorX = Math.max(0, Math.min(plotWidth, x));

      if (e.shiftKey) {
        const factor = e.deltaY > 0 ? 1.12 : 0.89;
        vpRef.current = scalePriceBounds(vp, factor);
        setAutoScaleState(false);
      } else {
        const factor = e.deltaY < 0 ? 1.14 : 0.88;
        vpRef.current = zoomViewportAtX(vp, anchorX, factor);
        if (vpRef.current.autoScale && propsRef.current.candles.length > 0) {
          const { startIdx, endIdx } = getVisibleCandleRange(
            propsRef.current.candles,
            vpRef.current
          );
          const bounds = computeAutoPriceBounds(propsRef.current.candles, startIdx, endIdx);
          vpRef.current.minPrice = bounds.minPrice;
          vpRef.current.maxPrice = bounds.maxPrice;
        }
        maybeRequestOlderData();
      }
      scheduleRender();
    };

    const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const { plotWidth } = getPlotDimensions(vpRef.current);
      if (x > plotWidth) {
        const c = propsRef.current.candles;
        const { startIdx, endIdx } = getVisibleCandleRange(c, vpRef.current);
        const bounds = computeAutoPriceBounds(c, startIdx, endIdx);
        vpRef.current.minPrice = bounds.minPrice;
        vpRef.current.maxPrice = bounds.maxPrice;
        setAutoScaleState(true);
        scheduleRender();
      }
    };

    const handleToggleAutoScale = () => {
      if (vpRef.current.autoScale) {
        setAutoScaleState(false);
        scheduleRender();
      } else {
        const c = propsRef.current.candles;
        const { startIdx, endIdx } = getVisibleCandleRange(c, vpRef.current);
        const bounds = computeAutoPriceBounds(c, startIdx, endIdx);
        vpRef.current.minPrice = bounds.minPrice;
        vpRef.current.maxPrice = bounds.maxPrice;
        setAutoScaleState(true);
        scheduleRender();
      }
    };

    return (
      <div
        ref={containerRef}
        className="relative w-full h-full overflow-hidden select-none touch-none"
        dir="ltr"
      >
        <canvas
          ref={canvasRef}
          data-testid="trading-chart-canvas"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={() => {
            pointerRef.current.inside = false;
            onHoverChange({ candle: null, pointerTimeMs: null, pointerPrice: null });
            scheduleRender();
          }}
          onWheel={handleWheel}
          onDoubleClick={handleDoubleClick}
          className={`block w-full h-full ${
            activeTool === 'cursor' ? 'cursor-crosshair' : 'cursor-cell'
          }`}
        />

        {candles.length > 0 && (
          <button
            type="button"
            data-testid="chart-jump-latest-btn"
            onClick={() => {
              vpRef.current = jumpToLatestViewport(propsRef.current.candles, vpRef.current, 110);
              scheduleRender();
            }}
            title="پرش به آخرین کندل (مستقل از Auto Scale)"
            aria-label="پرش به آخرین کندل"
            className="absolute right-[88px] bottom-[40px] z-10 w-7 h-7 rounded-md bg-slate-900/85 hover:bg-slate-800 text-slate-300 hover:text-sky-300 border border-slate-700/80 hover:border-sky-500/50 backdrop-blur-sm flex items-center justify-center transition-colors shadow-sm"
          >
            <ChevronsRight className="w-4 h-4" />
          </button>
        )}

        <div className="absolute right-0 bottom-0 w-[78px] h-[30px] flex items-center justify-center z-10 border-t border-l border-slate-800/90 bg-[#0e1420]">
          <button
            type="button"
            data-testid="chart-auto-scale-btn"
            onClick={handleToggleAutoScale}
            aria-pressed={autoScaleActive}
            title={
              autoScaleActive
                ? 'Auto Scale فعال است — کلیک برای مقیاس دستی قیمت'
                : 'Auto Scale غیرفعال است — کلیک برای فعال‌سازی مقیاس خودکار'
            }
            className={`h-[20px] min-w-[26px] px-1.5 rounded text-[11px] font-mono font-bold transition-colors border ${
              autoScaleActive
                ? 'bg-sky-500/20 text-sky-300 border-sky-400/60 hover:bg-sky-500/30'
                : 'bg-slate-800/80 text-slate-400 border-slate-700 hover:text-slate-200 hover:border-slate-500'
            }`}
          >
            A
          </button>
        </div>
      </div>
    );
  }
);
