import type { Candle, StrategyOverlayDataset, TimeframeId } from '../types/market';
import { getPlotDimensions, priceToY, timeToX, type ChartViewport } from './coordinates';

/**
 * Decoupled Strategy, Trend, Decision Candle, Signal, and Trade Overlay Renderer.
 * Renders strategy outputs in canonical (timeMs, price) domain coordinates
 * so trends, A/B/C candle tags, P1/P2/P3 entries, TP/SL bands, and exit reasons
 * stay aligned across every timeframe.
 */
export function renderStrategyOverlays(
  ctx: CanvasRenderingContext2D,
  overlays: StrategyOverlayDataset[],
  candles: Candle[],
  timeframe: TimeframeId,
  vp: ChartViewport
) {
  if (!overlays || overlays.length === 0 || candles.length === 0) return;

  const { plotWidth, plotHeight } = getPlotDimensions(vp);
  const lastTime = candles[candles.length - 1].closeTime;

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, plotWidth, plotHeight);
  ctx.clip();

  for (const overlay of overlays) {
    if (!overlay.visible) continue;

    const vis = overlay.visibility ?? {
      showTrends: true,
      showDecisionCandles: true,
      showPositions: true,
      showTpSl: true,
    };
    const highlightCycleId = overlay.highlightedCycleId ?? null;

    // 1. Render Identified Trend Zones
    if (vis.showTrends && overlay.trends && overlay.trends.length > 0) {
      for (const tr of overlay.trends) {
        const x1 = timeToX(tr.startTimeMs, candles, timeframe, vp);
        const x2 = timeToX(tr.endTimeMs, candles, timeframe, vp);
        if (Math.max(x1, x2) < -60 || Math.min(x1, x2) > plotWidth + 60) continue;

        const isHighlighted = highlightCycleId === tr.cycleId;
        const leftX = Math.min(x1, x2) - vp.barSpacing * 0.35;
        const rightX = Math.max(x1, x2) + vp.barSpacing * 0.35;
        const width = Math.max(6, rightX - leftX);

        const yTop = priceToY(tr.maxPrice, vp);
        const yBot = priceToY(tr.minPrice, vp);
        const height = Math.max(4, yBot - yTop);
        const isBull = tr.direction === 'bullish';

        // Translucent directional zone box
        ctx.fillStyle = isBull
          ? isHighlighted
            ? 'rgba(16, 185, 129, 0.16)'
            : 'rgba(16, 185, 129, 0.06)'
          : isHighlighted
            ? 'rgba(244, 63, 94, 0.16)'
            : 'rgba(244, 63, 94, 0.06)';
        ctx.fillRect(leftX, yTop, width, height);

        ctx.strokeStyle = isHighlighted
          ? '#38bdf8'
          : isBull
            ? 'rgba(16, 185, 129, 0.42)'
            : 'rgba(244, 63, 94, 0.42)';
        ctx.lineWidth = isHighlighted ? 1.75 : 1;
        ctx.setLineDash(isHighlighted ? [] : [4, 3]);
        ctx.strokeRect(leftX, yTop, width, height);

        // Diagonal trend vector
        const yStart = priceToY(tr.startPrice, vp);
        const yEnd = priceToY(tr.endPrice, vp);
        ctx.strokeStyle = isBull ? 'rgba(52, 211, 153, 0.7)' : 'rgba(251, 113, 133, 0.7)';
        ctx.lineWidth = isHighlighted ? 2 : 1.25;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        ctx.moveTo(x1, yStart);
        ctx.lineTo(x2, yEnd);
        ctx.stroke();
        ctx.setLineDash([]);

        // Trend info badge when box is wide enough or highlighted
        if (width >= 48 || isHighlighted) {
          const dirArrow = isBull ? '↑' : '↓';
          const label = `#T${tr.trendNumber} ${dirArrow} L=${tr.lengthBars} · ${tr.movePercent.toFixed(1)}%`;
          ctx.font = '600 10px "JetBrains Mono", monospace';
          const tw = ctx.measureText(label).width + 10;
          const labelX = Math.max(4, Math.min(plotWidth - tw - 4, leftX));
          const labelY = Math.max(16, yTop - 4);
          ctx.fillStyle = 'rgba(14, 20, 32, 0.88)';
          ctx.fillRect(labelX, labelY - 13, tw, 15);
          ctx.fillStyle = isBull ? '#34d399' : '#fb7185';
          ctx.textAlign = 'left';
          ctx.fillText(label, labelX + 5, labelY - 2);
        }
      }
    }

    // 2. Render Trade Positions & TP/SL Zones
    for (const trade of overlay.trades) {
      const xEntry = timeToX(trade.entryTimeMs, candles, timeframe, vp);
      const xEnd = timeToX(trade.exitTimeMs ?? lastTime, candles, timeframe, vp);
      if (Math.max(xEntry, xEnd) < -50 || Math.min(xEntry, xEnd) > plotWidth + 50) {
        continue;
      }

      const yEntry = priceToY(trade.entryPrice, vp);
      const yExit = trade.exitPrice !== undefined ? priceToY(trade.exitPrice, vp) : yEntry;
      const isHighlighted = highlightCycleId !== null && trade.cycleId === highlightCycleId;
      const spanW = Math.max(8, xEnd - xEntry);

      // TP / SL zones & horizontal dashed lines
      if (vis.showTpSl) {
        if (trade.takeProfit !== undefined) {
          const yTp = priceToY(trade.takeProfit, vp);
          ctx.fillStyle = isHighlighted
            ? 'rgba(16, 185, 129, 0.18)'
            : 'rgba(16, 185, 129, 0.08)';
          ctx.fillRect(xEntry, Math.min(yEntry, yTp), spanW, Math.abs(yTp - yEntry));
          ctx.strokeStyle = isHighlighted
            ? 'rgba(16, 185, 129, 0.95)'
            : 'rgba(16, 185, 129, 0.55)';
          ctx.setLineDash([4, 3]);
          ctx.lineWidth = isHighlighted ? 1.5 : 1;
          ctx.beginPath();
          ctx.moveTo(xEntry, yTp);
          ctx.lineTo(xEntry + spanW, yTp);
          ctx.stroke();
        }

        if (trade.stopLoss !== undefined) {
          const ySl = priceToY(trade.stopLoss, vp);
          ctx.fillStyle = isHighlighted
            ? 'rgba(244, 63, 94, 0.18)'
            : 'rgba(244, 63, 94, 0.08)';
          ctx.fillRect(xEntry, Math.min(yEntry, ySl), spanW, Math.abs(ySl - yEntry));
          ctx.strokeStyle = isHighlighted
            ? 'rgba(244, 63, 94, 0.95)'
            : 'rgba(244, 63, 94, 0.55)';
          ctx.setLineDash([4, 3]);
          ctx.lineWidth = isHighlighted ? 1.5 : 1;
          ctx.beginPath();
          ctx.moveTo(xEntry, ySl);
          ctx.lineTo(xEntry + spanW, ySl);
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }

      if (vis.showPositions) {
        // Entry -> Exit connector line
        const isWin = (trade.pnlValue ?? trade.pnlPercent ?? 0) >= 0;
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = isHighlighted ? 2.2 : 1.4;
        ctx.strokeStyle =
          trade.exitReason === 'open'
            ? '#38bdf8'
            : trade.exitReason === 'reversed_by_cycle'
              ? '#a855f7'
              : isWin
                ? '#10b981'
                : '#f43f5e';
        ctx.beginPath();
        ctx.moveTo(xEntry, yEntry);
        ctx.lineTo(xEnd, yExit);
        ctx.stroke();
        ctx.setLineDash([]);

        // Entry directional marker (Triangle) + P1/P2/P3 label
        const isLong = trade.direction === 'long';
        const markerColor = isLong ? '#10b981' : '#f43f5e';
        ctx.fillStyle = markerColor;
        ctx.beginPath();
        if (isLong) {
          ctx.moveTo(xEntry, yEntry - 6);
          ctx.lineTo(xEntry - 5.5, yEntry + 5);
          ctx.lineTo(xEntry + 5.5, yEntry + 5);
        } else {
          ctx.moveTo(xEntry, yEntry + 6);
          ctx.lineTo(xEntry - 5.5, yEntry - 5);
          ctx.lineTo(xEntry + 5.5, yEntry - 5);
        }
        ctx.closePath();
        ctx.fill();

        if (isHighlighted) {
          ctx.strokeStyle = '#f8fafc';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }

        if (vp.barSpacing >= 3.5 || isHighlighted) {
          const pTag = `P${trade.positionNumber ?? 1}`;
          ctx.font = '700 10px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.fillStyle = isLong ? '#34d399' : '#fb7185';
          ctx.fillText(pTag, xEntry, isLong ? yEntry + 16 : yEntry - 9);
        }

        // Exit badge (TP / SL / REV)
        if (trade.exitTimeMs !== undefined && trade.exitPrice !== undefined) {
          const exitColor =
            trade.exitReason === 'tp'
              ? '#10b981'
              : trade.exitReason === 'reversed_by_cycle'
                ? '#a855f7'
                : '#f43f5e';
          ctx.fillStyle = exitColor;
          ctx.strokeStyle = '#0b0f17';
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.rect(xEnd - 4, yExit - 4, 8, 8);
          ctx.fill();
          ctx.stroke();

          if (vp.barSpacing >= 4 || isHighlighted) {
            const exitLabel =
              trade.exitReason === 'tp'
                ? 'TP'
                : trade.exitReason === 'reversed_by_cycle'
                  ? 'REV'
                  : 'SL';
            ctx.font = '700 9px "JetBrains Mono", monospace';
            ctx.textAlign = 'center';
            ctx.fillStyle = exitColor;
            ctx.fillText(exitLabel, xEnd, yExit - 8);
          }
        }
      }
    }

    // 3. Render Decision Candle Badges (A / B / C)
    if (vis.showDecisionCandles && overlay.decisionCandles && overlay.decisionCandles.length > 0) {
      for (const dm of overlay.decisionCandles) {
        const isHighlighted = highlightCycleId === dm.cycleId;
        if (vp.barSpacing < 4 && !isHighlighted) continue;

        const x = timeToX(dm.timeMs, candles, timeframe, vp);
        if (x < -20 || x > plotWidth + 20) continue;

        const placeAbove = dm.evaluatedSide === 'upper';
        const anchorY = placeAbove ? priceToY(dm.high, vp) - 16 : priceToY(dm.low, vp) + 16;
        const clampedY = Math.max(12, Math.min(plotHeight - 12, anchorY));

        const bg =
          dm.candleClass === 'A'
            ? '#f59e0b'
            : dm.candleClass === 'B'
              ? '#38bdf8'
              : '#64748b';

        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.roundRect(x - 7, clampedY - 7, 14, 14, 3);
        ctx.fill();

        if (isHighlighted) {
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }

        ctx.fillStyle = '#0b0f17';
        ctx.font = '700 9.5px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(dm.candleClass, x, clampedY + 0.5);
        ctx.textBaseline = 'alphabetic';
      }
    }
  }

  ctx.restore();
}
