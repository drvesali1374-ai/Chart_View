import type { Candle, StrategyOverlayDataset, TimeframeId } from '../types/market';
import { getPlotDimensions, priceToY, timeToX, type ChartViewport } from './coordinates';

/**
 * Decoupled Strategy, Daily Levels, Break/Recovery, Decision Candle, Signal, and Trade Overlay Renderer.
 * Renders strategy outputs in canonical (timeMs, price) domain coordinates
 * across every timeframe without leaking lookahead or distorting main candles.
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

    const isFakeBreakout = overlay.strategyId === 'fake_breakout_v1';
    const vis = overlay.visibility ?? {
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
    const highlightCycleId = overlay.highlightedCycleId ?? null;

    // 1A. Fake Breakout: Previous Daily High / Low / Close (Tehran UTC+3:30) Step Lines
    if (
      isFakeBreakout &&
      vis.showDailyLevels !== false &&
      overlay.dailyLevels &&
      overlay.dailyLevels.length > 0
    ) {
      let prevXEnd: number | null = null;
      let prevYHigh: number | null = null;
      let prevYLow: number | null = null;

      for (const seg of overlay.dailyLevels) {
        const x1 = timeToX(seg.startTimeMs, candles, timeframe, vp);
        const x2 = timeToX(seg.endTimeMs, candles, timeframe, vp);
        if (Math.max(x1, x2) < -60 || Math.min(x1, x2) > plotWidth + 60) {
          prevXEnd = x2;
          prevYHigh = priceToY(seg.prevDailyHigh, vp);
          prevYLow = priceToY(seg.prevDailyLow, vp);
          continue;
        }

        const yHigh = priceToY(seg.prevDailyHigh, vp);
        const yLow = priceToY(seg.prevDailyLow, vp);
        const spanW = x2 - x1;

        // Subtle day-band fill between PDH and PDL
        ctx.fillStyle = 'rgba(56, 189, 248, 0.025)';
        ctx.fillRect(x1, Math.min(yHigh, yLow), Math.max(2, spanW), Math.abs(yLow - yHigh));

        // Previous Daily High (Resistance / Short Fake Breakout Zone)
        ctx.strokeStyle = 'rgba(251, 113, 133, 0.72)';
        ctx.lineWidth = 1.25;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        if (prevXEnd !== null && prevYHigh !== null && Math.abs(x1 - prevXEnd) < vp.barSpacing * 4) {
          ctx.moveTo(prevXEnd, prevYHigh);
          ctx.lineTo(x1, prevYHigh);
          ctx.lineTo(x1, yHigh);
        } else {
          ctx.moveTo(x1, yHigh);
        }
        ctx.lineTo(x2, yHigh);
        ctx.stroke();

        // Previous Daily Low (Support / Long Fake Breakout Zone)
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.72)';
        ctx.beginPath();
        if (prevXEnd !== null && prevYLow !== null && Math.abs(x1 - prevXEnd) < vp.barSpacing * 4) {
          ctx.moveTo(prevXEnd, prevYLow);
          ctx.lineTo(x1, prevYLow);
          ctx.lineTo(x1, yLow);
        } else {
          ctx.moveTo(x1, yLow);
        }
        ctx.lineTo(x2, yLow);
        ctx.stroke();

        // Previous Day Close (muted dotted reference)
        if (seg.prevDayClose !== null) {
          const yClose = priceToY(seg.prevDayClose, vp);
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.32)';
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 4]);
          ctx.beginPath();
          ctx.moveTo(x1, yClose);
          ctx.lineTo(x2, yClose);
          ctx.stroke();
        }
        ctx.setLineDash([]);

        if (spanW >= 72) {
          ctx.font = '600 9.5px "JetBrains Mono", monospace';
          ctx.textAlign = 'left';
          const tagX = Math.max(4, x1 + 4);
          if (yHigh >= 14 && yHigh <= plotHeight - 6) {
            ctx.fillStyle = 'rgba(251, 113, 133, 0.85)';
            ctx.fillText('PDH', tagX, yHigh - 4);
          }
          if (yLow >= 14 && yLow <= plotHeight - 6) {
            ctx.fillStyle = 'rgba(52, 211, 153, 0.85)';
            ctx.fillText('PDL', tagX, yLow + 11);
          }
        }

        prevXEnd = x2;
        prevYHigh = yHigh;
        prevYLow = yLow;
      }
    }

    // 1A2. Fake Breakout: Causal Key Price Levels (Touch-Cluster Support & Resistance)
    if (
      isFakeBreakout &&
      vis.showKeyLevels !== false &&
      overlay.keyLevels &&
      overlay.keyLevels.length > 0
    ) {
      const highlightedBreak =
        highlightCycleId && overlay.breakEvents
          ? overlay.breakEvents.find(
              (b) => b.cycleId === highlightCycleId || b.id === highlightCycleId
            )
          : undefined;

      for (const kl of overlay.keyLevels) {
        const x1 = timeToX(kl.startTimeMs, candles, timeframe, vp);
        const x2 = timeToX(kl.endTimeMs, candles, timeframe, vp);
        if (Math.max(x1, x2) < -60 || Math.min(x1, x2) > plotWidth + 60) continue;

        const yMid = priceToY(kl.price, vp);
        const yMin = priceToY(kl.minPrice, vp);
        const yMax = priceToY(kl.maxPrice, vp);
        const spanW = Math.max(4, x2 - x1);

        const matchesHighlight =
          highlightedBreak !== undefined &&
          highlightedBreak.breakTimeMs >= kl.startTimeMs &&
          highlightedBreak.breakTimeMs <= kl.endTimeMs &&
          Math.abs(highlightedBreak.brokenLevel - kl.price) / Math.max(1e-12, kl.price) <= 0.025;

        const baseColor =
          kl.role === 'support'
            ? '#14b8a6'
            : kl.role === 'resistance'
              ? '#f97316'
              : '#eab308';
        const bandColor =
          kl.role === 'support'
            ? matchesHighlight
              ? 'rgba(20, 184, 166, 0.16)'
              : 'rgba(20, 184, 166, 0.06)'
            : kl.role === 'resistance'
              ? matchesHighlight
                ? 'rgba(249, 115, 22, 0.16)'
                : 'rgba(249, 115, 22, 0.06)'
              : matchesHighlight
                ? 'rgba(234, 179, 8, 0.16)'
                : 'rgba(234, 179, 8, 0.06)';

        // Optional causal extraction window bracket when highlighted
        if (matchesHighlight && kl.windowEndTimeMs > kl.windowStartTimeMs) {
          const wx1 = timeToX(kl.windowStartTimeMs, candles, timeframe, vp);
          const wx2 = timeToX(kl.windowEndTimeMs, candles, timeframe, vp);
          ctx.fillStyle = 'rgba(56, 189, 248, 0.06)';
          ctx.fillRect(wx1, 0, Math.max(4, wx2 - wx1), plotHeight);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.4)';
          ctx.setLineDash([2, 3]);
          ctx.lineWidth = 1;
          ctx.strokeRect(wx1, Math.min(yMin, yMax) - 6, Math.max(4, wx2 - wx1), Math.abs(yMin - yMax) + 12);
          ctx.setLineDash([]);
        }

        // Tolerance cluster zone fill
        ctx.fillStyle = bandColor;
        ctx.fillRect(x1, Math.min(yMax, yMin), spanW, Math.max(2, Math.abs(yMin - yMax)));

        // Center price line
        ctx.strokeStyle = matchesHighlight
          ? '#38bdf8'
          : kl.brokenAtLeastOnce
            ? baseColor
            : `${baseColor}b8`;
        ctx.lineWidth = matchesHighlight ? 2 : kl.brokenAtLeastOnce ? 1.5 : 1.1;
        ctx.setLineDash(matchesHighlight ? [] : [7, 4]);
        ctx.beginPath();
        ctx.moveTo(x1, yMid);
        ctx.lineTo(x2, yMid);
        ctx.stroke();
        ctx.setLineDash([]);

        if ((spanW >= 54 || matchesHighlight) && yMid >= 14 && yMid <= plotHeight - 10) {
          const tagX = Math.max(4, Math.min(plotWidth - 95, x1 + 4));
          const rolePrefix = kl.role === 'support' ? 'KL-S' : kl.role === 'resistance' ? 'KL-R' : 'KL';
          ctx.font = '600 9.5px "JetBrains Mono", monospace';
          ctx.textAlign = 'left';
          ctx.fillStyle = matchesHighlight ? '#38bdf8' : baseColor;
          ctx.fillText(
            `${rolePrefix} · ${kl.touchCount}×`,
            tagX,
            kl.role === 'resistance' ? yMid - 4 : yMid + 11
          );
        }
      }
    }

    // 1B. Fake Breakout: Meaningful Breaks, Lifecycles, Recoveries & Filter Rejections
    if (
      isFakeBreakout &&
      vis.showBreaks !== false &&
      overlay.breakEvents &&
      overlay.breakEvents.length > 0
    ) {
      for (const br of overlay.breakEvents) {
        const isHighlighted =
          highlightCycleId !== null && (highlightCycleId === br.cycleId || highlightCycleId === br.id);
        const xBreak = timeToX(br.breakTimeMs, candles, timeframe, vp);
        const xEnd = timeToX(br.recoveryTimeMs ?? br.endTimeMs, candles, timeframe, vp);
        if (Math.max(xBreak, xEnd) < -60 || Math.min(xBreak, xEnd) > plotWidth + 60) continue;

        const yBreak = priceToY(br.breakPrice, vp);
        const yLevel = priceToY(br.brokenLevel, vp);
        const isLong = br.direction === 'long';
        const dirColor = isLong ? '#34d399' : '#fb7185';

        // Highlight halo if selected from table
        if (isHighlighted) {
          const left = Math.min(xBreak, xEnd) - vp.barSpacing * 0.6;
          const right = Math.max(xBreak, xEnd) + vp.barSpacing * 0.6;
          const top = Math.min(yBreak, yLevel) - 18;
          const bot = Math.max(yBreak, yLevel) + 18;
          ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.5;
          ctx.fillRect(left, top, Math.max(12, right - left), Math.max(24, bot - top));
          ctx.strokeRect(left, top, Math.max(12, right - left), Math.max(24, bot - top));
        }

        // Connector from broken PDH/PDL level to break extremity
        ctx.strokeStyle = isHighlighted ? '#38bdf8' : isLong ? 'rgba(52, 211, 153, 0.5)' : 'rgba(251, 113, 133, 0.5)';
        ctx.lineWidth = isHighlighted ? 1.8 : 1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(xBreak, yLevel);
        ctx.lineTo(xBreak, yBreak);
        ctx.stroke();
        ctx.setLineDash([]);

        // Break Diamond Marker
        ctx.fillStyle = dirColor;
        ctx.strokeStyle = '#0b0f17';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        const r = isHighlighted ? 5.5 : 4;
        ctx.moveTo(xBreak, yBreak - r);
        ctx.lineTo(xBreak + r, yBreak);
        ctx.lineTo(xBreak, yBreak + r);
        ctx.lineTo(xBreak - r, yBreak);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        if (vp.barSpacing >= 6 || isHighlighted) {
          ctx.font = '600 9px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.fillStyle = dirColor;
          ctx.fillText(
            `B#${br.breakNumber}`,
            xBreak,
            isLong ? yBreak + 13 : yBreak - 8
          );
        }

        // Recovery / Filter Verdict / Expiry Span
        if (vis.showRecoveriesAndFilters !== false) {
          if (br.recoveryTimeMs !== undefined && br.recoveryPrice !== undefined) {
            const xRec = timeToX(br.recoveryTimeMs, candles, timeframe, vp);
            const yRec = priceToY(br.recoveryPrice, vp);
            const passed = br.status === 'signal_generated';

            if (Math.abs(xRec - xBreak) >= 2) {
              ctx.strokeStyle = passed
                ? 'rgba(56, 189, 248, 0.7)'
                : 'rgba(245, 158, 11, 0.55)';
              ctx.lineWidth = isHighlighted ? 1.8 : 1.1;
              ctx.setLineDash([3, 3]);
              ctx.beginPath();
              ctx.moveTo(xBreak, yLevel);
              ctx.lineTo(xRec, yRec);
              ctx.stroke();
              ctx.setLineDash([]);
            }

            // Recovery / Filter Verdict Circle
            ctx.fillStyle = passed ? '#38bdf8' : '#f59e0b';
            ctx.strokeStyle = '#0b0f17';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.arc(xRec, yRec, isHighlighted ? 5 : 3.8, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            if (vp.barSpacing >= 5 || isHighlighted) {
              ctx.font = '700 9px "JetBrains Mono", monospace';
              ctx.textAlign = 'center';
              ctx.fillStyle = passed ? '#38bdf8' : '#fbbf24';
              const tag = passed
                ? 'OK'
                : [
                    br.volumePassed === false ? 'V' : '',
                    br.rsiPassed === false ? 'R' : '',
                    br.htfPassed === false ? 'H' : '',
                  ]
                    .filter(Boolean)
                    .join('/');
              ctx.fillText(passed ? 'SIG' : `REJ:${tag || '?'}`, xRec, isLong ? yRec - 9 : yRec + 14);
            }
          } else if (br.status === 'waiting_expired' || br.status === 'replaced_opposite') {
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.38)';
            ctx.lineWidth = 1;
            ctx.setLineDash([2, 4]);
            ctx.beginPath();
            ctx.moveTo(xBreak, yLevel);
            ctx.lineTo(xEnd, yLevel);
            ctx.stroke();
            ctx.setLineDash([]);

            if (vp.barSpacing >= 6 || isHighlighted) {
              ctx.font = '600 9px "JetBrains Mono", monospace';
              ctx.textAlign = 'left';
              ctx.fillStyle = br.status === 'replaced_opposite' ? '#c084fc' : '#94a3b8';
              ctx.fillText(br.status === 'replaced_opposite' ? 'RPL' : 'EXP', xEnd + 3, yLevel + 3);
            }
          }
        }
      }
    }

    // 1B2. Fake Breakout: Auxiliary Fake Breakout Signals Overlay
    if (
      isFakeBreakout &&
      vis.showAuxSignals !== false &&
      overlay.auxSignals &&
      overlay.auxSignals.length > 0
    ) {
      for (const aux of overlay.auxSignals) {
        const isTriggered = aux.outcome === 'triggered_exit';
        if (vp.barSpacing < 2.2 && !isTriggered) continue;

        const xSig = timeToX(aux.signalOpenTimeMs, candles, timeframe, vp);
        if (xSig < -40 || xSig > plotWidth + 40) continue;

        const ySig = priceToY(aux.signalPrice, vp);
        const isLong = aux.direction === 'long';
        const tint =
          aux.outcome === 'triggered_exit'
            ? '#22d3ee'
            : aux.outcome === 'unfilled_insufficient_data'
              ? '#ef4444'
              : aux.outcome === 'ignored_no_open_trade'
                ? '#64748b'
                : '#f59e0b';

        ctx.save();
        ctx.globalAlpha = isTriggered ? 0.98 : 0.72;
        ctx.fillStyle = '#0b0f17';
        ctx.strokeStyle = tint;
        ctx.lineWidth = isTriggered ? 1.8 : 1.2;
        ctx.beginPath();
        ctx.arc(xSig, ySig, isTriggered ? 4.5 : 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        if (vp.barSpacing >= 4.5 || isTriggered) {
          ctx.font = '700 8.5px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.fillStyle = tint;
          const dirTag = isLong ? 'AUX-L' : 'AUX-S';
          ctx.fillText(dirTag, xSig, isLong ? ySig + 14 : ySig - 9);
        }
        ctx.restore();
      }
    }

    // 1C. Trend-Staged: Render Identified Trend Zones (skip for Fake Breakout)
    if (!isFakeBreakout && vis.showTrends && overlay.trends && overlay.trends.length > 0) {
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

    // 2. Render Trade Positions & TP/SL Zones (Shared for both strategies)
    const hasMultiStageFakeBreakout =
      isFakeBreakout && overlay.trades.some((t) => (t.positionNumber ?? 1) > 1);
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
        const tpSlSpanW =
          isFakeBreakout && !isHighlighted
            ? Math.min(spanW, Math.max(24, vp.barSpacing * 16))
            : spanW;
        const drawZoneFill = !isFakeBreakout || isHighlighted;

        if (trade.takeProfit !== undefined) {
          const yTp = priceToY(trade.takeProfit, vp);
          if (drawZoneFill) {
            ctx.fillStyle = isHighlighted
              ? 'rgba(16, 185, 129, 0.18)'
              : 'rgba(16, 185, 129, 0.08)';
            ctx.fillRect(xEntry, Math.min(yEntry, yTp), tpSlSpanW, Math.abs(yTp - yEntry));
          }
          ctx.strokeStyle = isHighlighted
            ? 'rgba(16, 185, 129, 0.95)'
            : isFakeBreakout
              ? 'rgba(16, 185, 129, 0.45)'
              : 'rgba(16, 185, 129, 0.55)';
          ctx.setLineDash([4, 3]);
          ctx.lineWidth = isHighlighted ? 1.5 : 1;
          ctx.beginPath();
          ctx.moveTo(xEntry, yTp);
          ctx.lineTo(xEntry + tpSlSpanW, yTp);
          ctx.stroke();
        }

        if (trade.stopLoss !== undefined) {
          const ySl = priceToY(trade.stopLoss, vp);
          if (drawZoneFill) {
            ctx.fillStyle = isHighlighted
              ? 'rgba(244, 63, 94, 0.18)'
              : 'rgba(244, 63, 94, 0.08)';
            ctx.fillRect(xEntry, Math.min(yEntry, ySl), tpSlSpanW, Math.abs(ySl - yEntry));
          }
          ctx.strokeStyle = isHighlighted
            ? 'rgba(244, 63, 94, 0.95)'
            : isFakeBreakout
              ? 'rgba(244, 63, 94, 0.45)'
              : 'rgba(244, 63, 94, 0.55)';
          ctx.setLineDash([4, 3]);
          ctx.lineWidth = isHighlighted ? 1.5 : 1;
          ctx.beginPath();
          ctx.moveTo(xEntry, ySl);
          ctx.lineTo(xEntry + tpSlSpanW, ySl);
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }

      if (vis.showPositions) {
        // Entry -> Exit connector line
        const isWin = (trade.pnlValue ?? trade.pnlPercent ?? 0) >= 0;
        ctx.save();
        if (isFakeBreakout && !isHighlighted) {
          ctx.globalAlpha = 0.28;
        }
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = isHighlighted ? 2.2 : isFakeBreakout ? 1.05 : 1.4;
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
        ctx.restore();

        // Entry directional marker (Triangle) + Label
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
          const posNum = trade.positionNumber ?? 1;
          const pTag = isFakeBreakout
            ? hasMultiStageFakeBreakout
              ? `P${posNum}·${isLong ? 'L' : 'S'}`
              : isLong
                ? 'LONG'
                : 'SHORT'
            : `P${posNum}`;
          const labelY = isLong
            ? yEntry + 16
            : hasMultiStageFakeBreakout && trade.entryTriggerReason === 'sl_followup_immediate'
              ? yEntry - 20
              : yEntry - 9;
          ctx.font = '700 10px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.fillStyle = isLong ? '#34d399' : '#fb7185';
          ctx.fillText(pTag, xEntry, labelY);
        }

        // Exit badge (TP / SL / REV / AUX)
        if (trade.exitTimeMs !== undefined && trade.exitPrice !== undefined) {
          const isAuxExit = trade.exitReason === 'aux_fake_breakout';
          if (!isAuxExit || vis.showAuxExits !== false) {
            if (isAuxExit && trade.auxSignalCloseTimeMs !== undefined && trade.auxSignalPrice !== undefined) {
              const xAuxSig = timeToX(trade.auxSignalCloseTimeMs, candles, timeframe, vp);
              const yAuxSig = priceToY(trade.auxSignalPrice, vp);
              ctx.save();
              ctx.strokeStyle = 'rgba(34, 211, 238, 0.75)';
              ctx.lineWidth = isHighlighted ? 1.6 : 1.1;
              ctx.setLineDash([2, 2]);
              ctx.beginPath();
              ctx.moveTo(xAuxSig, yAuxSig);
              ctx.lineTo(xEnd, yExit);
              ctx.stroke();
              ctx.setLineDash([]);
              ctx.restore();
            }

            const exitColor =
              trade.exitReason === 'tp'
                ? '#10b981'
                : trade.exitReason === 'reversed_by_cycle'
                  ? '#a855f7'
                  : isAuxExit
                    ? '#22d3ee'
                    : '#f43f5e';
            ctx.fillStyle = exitColor;
            ctx.strokeStyle = '#0b0f17';
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            ctx.rect(xEnd - 4, yExit - 4, 8, 8);
            ctx.fill();
            ctx.stroke();

            if (vp.barSpacing >= 4 || isHighlighted || isAuxExit) {
              const baseExitLabel =
                trade.exitReason === 'tp'
                  ? 'TP'
                  : trade.exitReason === 'reversed_by_cycle'
                    ? 'REV'
                    : isAuxExit
                      ? 'AUX'
                      : 'SL';
              const exitLabel = hasMultiStageFakeBreakout
                ? `P${trade.positionNumber ?? 1}:${baseExitLabel}`
                : baseExitLabel;
              ctx.font = '700 9px "JetBrains Mono", monospace';
              ctx.textAlign = 'center';
              ctx.fillStyle = exitColor;
              ctx.fillText(exitLabel, xEnd, yExit - 8);
            }
          }
        }
      }
    }

    // 3. Trend-Staged: Render Decision Candle Badges (A / B / C)
    if (!isFakeBreakout && vis.showDecisionCandles && overlay.decisionCandles && overlay.decisionCandles.length > 0) {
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

    // 4. Adaptive Intelligence Layer: Subtle Regime Background Spans + Uncluttered T/R/H Markers
    if (overlay.adaptiveOverlay) {
      const ad = overlay.adaptiveOverlay;
      const adVis = overlay.adaptiveVisibility ?? {
        showTransitionAlerts: true,
        showRegimeShifts: true,
        showHealthEvents: true,
        showRegimeSpans: false,
      };

      if (adVis.showRegimeSpans && ad.regimeSpans.length > 0) {
        const spanTint = (regime: string) => {
          switch (regime) {
            case 'quiet_trend':
              return 'rgba(16, 185, 129, 0.045)';
            case 'strong_volatile_trend':
              return 'rgba(56, 189, 248, 0.055)';
            case 'choppy_high_vol':
              return 'rgba(245, 158, 11, 0.055)';
            case 'transition_uncertainty':
              return 'rgba(244, 63, 94, 0.065)';
            default:
              return 'rgba(148, 163, 184, 0.025)';
          }
        };
        for (const sp of ad.regimeSpans) {
          const x1 = timeToX(sp.startTimeMs, candles, timeframe, vp);
          const x2 = timeToX(sp.endTimeMs, candles, timeframe, vp);
          if (Math.max(x1, x2) < -20 || Math.min(x1, x2) > plotWidth + 20) continue;
          ctx.fillStyle = spanTint(sp.regime);
          ctx.fillRect(x1, 0, Math.max(2, x2 - x1), plotHeight);
        }
      }

      if (ad.markers.length > 0) {
        let lastLabelX = -100;
        for (const mk of ad.markers) {
          if (mk.kind === 'transition_alert' && !adVis.showTransitionAlerts) continue;
          if (mk.kind === 'regime_shift' && !adVis.showRegimeShifts) continue;
          if (mk.kind === 'health_transition' && !adVis.showHealthEvents) continue;

          const x = timeToX(mk.timeMs, candles, timeframe, vp);
          if (x < -16 || x > plotWidth + 16) continue;

          // Prevent crowded marker overlap when zoomed out (always keep critical health/transition spikes)
          const minSpacing = mk.severity === 'critical' ? 12 : 20;
          if (Math.abs(x - lastLabelX) < minSpacing && mk.severity !== 'critical') continue;
          lastLabelX = x;

          // Anchor neatly below top OHLC HUD bar or near bottom rail so candle bodies & HUD stay unobstructed
          const yRail =
            mk.kind === 'transition_alert'
              ? 48
              : mk.kind === 'regime_shift'
                ? 68
                : plotHeight - 26;

          const bg =
            mk.kind === 'transition_alert'
              ? mk.severity === 'critical'
                ? '#f43f5e'
                : '#f59e0b'
              : mk.kind === 'regime_shift'
                ? '#38bdf8'
                : mk.severity === 'critical'
                  ? '#fb7185'
                  : '#a855f7';

          ctx.save();
          ctx.strokeStyle = `${bg}44`;
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(x, yRail);
          ctx.lineTo(x, mk.kind === 'health_transition' ? yRail - 18 : yRail + 18);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.fillStyle = '#0b0f17';
          ctx.strokeStyle = bg;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.roundRect(x - 7, yRail - 7, 14, 14, 3);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = bg;
          ctx.font = '700 9px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(mk.code, x, yRail + 0.5);
          ctx.restore();
        }
      }
    }

    // 5. Independent Trend Forensics Forecast Overlay (Bull/Bear Predictions + Real Events + Retro vs Causal Lead Time)
    if (overlay.trendForecastOverlay) {
      const tf = overlay.trendForecastOverlay;
      const tfVis = overlay.trendForecastVisibility ?? {
        showPredictions: true,
        showPending: true,
        showSuccess: true,
        showFailed: true,
        showNeutralExpired: true,
        showBullish: true,
        showBearish: true,
        showRealTrends: true,
        showRetroMarkers: true,
        showGenomeSpans: false,
        selectedModelId: 'all' as const,
      };

      if ((tfVis.showGenomeSpans || tf.focusedGenomeId) && tf.genomeSpans.length > 0) {
        for (const sp of tf.genomeSpans) {
          if (sp.direction === 'bullish' && !tfVis.showBullish) continue;
          if (sp.direction === 'bearish' && !tfVis.showBearish) continue;
          const isFocused = Boolean(tf.focusedGenomeId && sp.genomeId === tf.focusedGenomeId);
          if (!tfVis.showGenomeSpans && !isFocused) continue;
          const x1 = timeToX(sp.startTimeMs, candles, timeframe, vp);
          const x2 = timeToX(sp.endTimeMs, candles, timeframe, vp);
          if (Math.max(x1, x2) < -20 || Math.min(x1, x2) > plotWidth + 20) continue;
          ctx.fillStyle = isFocused
            ? sp.direction === 'bullish'
              ? 'rgba(16, 185, 129, 0.16)'
              : 'rgba(244, 63, 94, 0.16)'
            : sp.direction === 'bullish'
              ? 'rgba(16, 185, 129, 0.055)'
              : 'rgba(244, 63, 94, 0.055)';
          ctx.fillRect(x1, 0, Math.max(3, x2 - x1), plotHeight);
          if (isFocused) {
            ctx.strokeStyle = sp.direction === 'bullish' ? 'rgba(52, 211, 153, 0.7)' : 'rgba(251, 113, 133, 0.7)';
            ctx.lineWidth = 1.5;
            ctx.strokeRect(x1, 0, Math.max(3, x2 - x1), plotHeight);
          }
        }
      }

      for (const mk of tf.markers) {
        if (mk.direction === 'bullish' && !tfVis.showBullish) continue;
        if (mk.direction === 'bearish' && !tfVis.showBearish) continue;
        if ((mk.kind === 'trend_event' || mk.kind === 'detection') && !tfVis.showRealTrends) continue;
        if (mk.kind === 'prediction') {
          if (!tfVis.showPredictions) continue;
          if (tfVis.selectedModelId !== 'all' && mk.modelId !== tfVis.selectedModelId) continue;
          if (mk.status === 'PENDING' && !tfVis.showPending) continue;
          if (mk.status === 'SUCCESS' && !tfVis.showSuccess) continue;
          if (mk.status === 'FAILED' && !tfVis.showFailed) continue;
          if (
            (mk.status === 'NEUTRAL' || mk.status === 'EXPIRED' || mk.status === 'INVALIDATED' || mk.status === 'AMBIGUOUS') &&
            !tfVis.showNeutralExpired
          ) {
            continue;
          }
        }

        const isFocused = Boolean(
          tf.focusedMarkerId && (mk.id === tf.focusedMarkerId || mk.predictionId === tf.focusedMarkerId || mk.eventId === tf.focusedMarkerId)
        );
        const xCausal = timeToX(mk.firstKnownAtMs, candles, timeframe, vp);
        const y = Math.max(18, Math.min(plotHeight - 18, priceToY(mk.price, vp)));
        if (xCausal < -30 || xCausal > plotWidth + 30) continue;

        // Draw Lead Time connector between retrospectiveStartTime and firstKnownAt
        if (tfVis.showRetroMarkers && mk.retrospectiveStartTimeMs) {
          const xRetro = timeToX(mk.retrospectiveStartTimeMs, candles, timeframe, vp);
          if (Math.abs(xRetro - xCausal) >= 3) {
            ctx.save();
            ctx.strokeStyle = mk.direction === 'bullish' ? 'rgba(16, 185, 129, 0.45)' : 'rgba(244, 63, 94, 0.45)';
            ctx.lineWidth = isFocused ? 1.8 : 1.1;
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(xRetro, y);
            ctx.lineTo(xCausal, y);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.fillStyle = mk.direction === 'bullish' ? 'rgba(16, 185, 129, 0.7)' : 'rgba(244, 63, 94, 0.7)';
            ctx.beginPath();
            ctx.arc(xRetro, y, 3, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
        }

        // Draw target/stop brackets for focused prediction marker
        if (isFocused && mk.kind === 'prediction' && mk.endTimeMs) {
          const xEnd = Math.min(plotWidth - 4, Math.max(xCausal + 20, timeToX(mk.endTimeMs, candles, timeframe, vp)));
          ctx.save();
          ctx.setLineDash([4, 3]);
          ctx.lineWidth = 1.25;
          if (typeof mk.targetPrice === 'number' && Number.isFinite(mk.targetPrice)) {
            const yt = Math.max(8, Math.min(plotHeight - 8, priceToY(mk.targetPrice, vp)));
            ctx.strokeStyle = 'rgba(16, 185, 129, 0.85)';
            ctx.beginPath();
            ctx.moveTo(xCausal, yt);
            ctx.lineTo(xEnd, yt);
            ctx.stroke();
          }
          if (typeof mk.stopPrice === 'number' && Number.isFinite(mk.stopPrice)) {
            const ys = Math.max(8, Math.min(plotHeight - 8, priceToY(mk.stopPrice, vp)));
            ctx.strokeStyle = 'rgba(244, 63, 94, 0.85)';
            ctx.beginPath();
            ctx.moveTo(xCausal, ys);
            ctx.lineTo(xEnd, ys);
            ctx.stroke();
          }
          ctx.restore();
        }

        ctx.save();
        if (isFocused) {
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(xCausal, y, 13, 0, Math.PI * 2);
          ctx.stroke();
        }

        if (mk.kind === 'trend_event') {
          // Label-only retrospective event: hollow dashed circle
          ctx.strokeStyle = mk.direction === 'bullish' ? '#2dd4bf' : '#fb7185';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([2, 2]);
          ctx.beginPath();
          ctx.arc(xCausal, y, 5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        } else if (mk.kind === 'detection') {
          // Causal live detection: solid diamond
          ctx.fillStyle = mk.direction === 'bullish' ? '#14b8a6' : '#fb7185';
          ctx.strokeStyle = '#0b0f17';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(xCausal, y - 6);
          ctx.lineTo(xCausal + 5.5, y);
          ctx.lineTo(xCausal, y + 6);
          ctx.lineTo(xCausal - 5.5, y);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        } else {
          const color =
            mk.status === 'SUCCESS'
              ? '#10b981'
              : mk.status === 'FAILED'
                ? '#f43f5e'
                : mk.status === 'PENDING'
                  ? '#f59e0b'
                  : mk.status === 'AMBIGUOUS'
                    ? '#a78bfa'
                    : '#94a3b8';
          const up = mk.direction === 'bullish';
          const yOff = up ? y + 14 : y - 14;
          const tipY = up ? yOff - 7 : yOff + 7;

          ctx.fillStyle = color;
          ctx.strokeStyle = isFocused ? '#38bdf8' : '#0b0f17';
          ctx.lineWidth = isFocused ? 1.8 : 1.2;
          ctx.beginPath();
          ctx.moveTo(xCausal, tipY);
          ctx.lineTo(xCausal - 6, yOff + (up ? 3 : -3));
          ctx.lineTo(xCausal + 6, yOff + (up ? 3 : -3));
          ctx.closePath();
          ctx.fill();
          ctx.stroke();

          // Small status glyph for instant PENDING/SUCCESS/FAILED/AMBIGUOUS scanning
          const badge =
            mk.status === 'SUCCESS'
              ? '✓'
              : mk.status === 'FAILED'
                ? '✕'
                : mk.status === 'PENDING'
                  ? '…'
                  : mk.status === 'AMBIGUOUS'
                    ? '?'
                    : '·';
          ctx.fillStyle = '#f8fafc';
          ctx.font = '700 8px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(badge, xCausal, up ? yOff + 10 : yOff - 10);
        }
        ctx.restore();
      }
    }
  }

  ctx.restore();
}
