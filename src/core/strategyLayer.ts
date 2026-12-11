import type { Candle, StrategyOverlayDataset, TimeframeId } from '../types/market';
import { getPlotDimensions, priceToY, timeToX, type ChartViewport } from './coordinates';

/**
 * Decoupled Strategy, Signal, and Trade Position Overlay Renderer.
 * Renders strategy outputs in canonical (timeMs, price) domain coordinates
 * so signals, entries, exits, and TP/SL bands remain aligned across all timeframes.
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

    // 1. Render Trade Positions (Entry -> Exit, TP/SL zones)
    for (const trade of overlay.trades) {
      const xEntry = timeToX(trade.entryTimeMs, candles, timeframe, vp);
      const xEnd = timeToX(trade.exitTimeMs ?? lastTime, candles, timeframe, vp);
      const yEntry = priceToY(trade.entryPrice, vp);
      const yExit =
        trade.exitPrice !== undefined ? priceToY(trade.exitPrice, vp) : yEntry;

      if (Math.max(xEntry, xEnd) < -40 || Math.min(xEntry, xEnd) > plotWidth + 40) {
        continue;
      }

      const spanW = Math.max(8, xEnd - xEntry);

      // Take Profit zone
      if (trade.takeProfit !== undefined) {
        const yTp = priceToY(trade.takeProfit, vp);
        ctx.fillStyle = 'rgba(16, 185, 129, 0.12)';
        ctx.fillRect(xEntry, Math.min(yEntry, yTp), spanW, Math.abs(yTp - yEntry));
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.6)';
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(xEntry, yTp);
        ctx.lineTo(xEntry + spanW, yTp);
        ctx.stroke();
      }

      // Stop Loss zone
      if (trade.stopLoss !== undefined) {
        const ySl = priceToY(trade.stopLoss, vp);
        ctx.fillStyle = 'rgba(244, 63, 94, 0.12)';
        ctx.fillRect(xEntry, Math.min(yEntry, ySl), spanW, Math.abs(ySl - yEntry));
        ctx.strokeStyle = 'rgba(244, 63, 94, 0.6)';
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(xEntry, ySl);
        ctx.lineTo(xEntry + spanW, ySl);
        ctx.stroke();
      }

      // Entry -> Exit connector
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle =
        trade.pnlPercent !== undefined
          ? trade.pnlPercent >= 0
            ? '#10b981'
            : '#f43f5e'
          : '#38bdf8';
      ctx.beginPath();
      ctx.moveTo(xEntry, yEntry);
      ctx.lineTo(xEnd, yExit);
      ctx.stroke();
      ctx.setLineDash([]);

      // Entry marker
      ctx.fillStyle = trade.direction === 'long' ? '#10b981' : '#f43f5e';
      ctx.beginPath();
      ctx.arc(xEntry, yEntry, 4.5, 0, Math.PI * 2);
      ctx.fill();

      // Exit marker
      if (trade.exitTimeMs !== undefined && trade.exitPrice !== undefined) {
        ctx.strokeStyle = '#f8fafc';
        ctx.lineWidth = 1.5;
        ctx.fillStyle = (trade.pnlPercent ?? 0) >= 0 ? '#10b981' : '#f43f5e';
        ctx.beginPath();
        ctx.rect(xEnd - 4, yExit - 4, 8, 8);
        ctx.fill();
        ctx.stroke();
      }
    }

    // 2. Render Strategy Signal Markers
    for (const sig of overlay.signals) {
      const x = timeToX(sig.signalTimeMs, candles, timeframe, vp);
      if (x < -30 || x > plotWidth + 30) continue;
      const y = priceToY(sig.signalPrice, vp);
      const isLong = sig.direction === 'long';

      ctx.fillStyle = isLong ? '#22c55e' : '#ef4444';
      ctx.beginPath();
      if (isLong) {
        ctx.moveTo(x, y + 6);
        ctx.lineTo(x - 6, y + 17);
        ctx.lineTo(x + 6, y + 17);
      } else {
        ctx.moveTo(x, y - 6);
        ctx.lineTo(x - 6, y - 17);
        ctx.lineTo(x + 6, y - 17);
      }
      ctx.closePath();
      ctx.fill();

      if (sig.label) {
        ctx.font = '600 10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(sig.label, x, isLong ? y + 29 : y - 22);
      }
    }
  }

  ctx.restore();
}
