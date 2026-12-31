import type { Candle } from '../../../types/market';
import type {
  HealthMonitorConfig,
  ShadowStrategySeries,
  ShadowTradeRecord,
  StrategyHealthEvent,
  StrategyHealthSnapshot,
  StrategyHealthStatus,
} from '../../../types/adaptive';

export interface HealthMonitorTimelineResult {
  snapshotsByStrategy: Record<string, StrategyHealthSnapshot[]>;
  events: StrategyHealthEvent[];
  falsePauseDiagnosticNoteFa: string;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Non-parametric two-sample ADWIN-style z-statistic comparing the recent sub-window of closed
 * trade R-multiples against the older baseline sub-window in the buffer.
 */
function computeAdwinRShiftZ(rHistory: number[]): number {
  const m = rHistory.length;
  if (m < 10) return 0;
  let maxDropZ = 0;
  for (let split = Math.max(5, Math.floor(m * 0.4)); split <= m - 4; split++) {
    const older = rHistory.slice(0, split);
    const newer = rHistory.slice(split);
    const meanOld = older.reduce((s, v) => s + v, 0) / older.length;
    const meanNew = newer.reduce((s, v) => s + v, 0) / newer.length;
    // Only alarm on downward performance degradation
    if (meanNew >= meanOld) continue;
    const varOld =
      older.reduce((s, v) => s + (v - meanOld) * (v - meanOld), 0) / Math.max(1, older.length - 1);
    const varNew =
      newer.reduce((s, v) => s + (v - meanNew) * (v - meanNew), 0) / Math.max(1, newer.length - 1);
    const se = Math.sqrt(Math.max(0.08, varOld / older.length + varNew / newer.length));
    const z = (meanOld - meanNew) / se;
    if (z > maxDropZ) maxDropZ = z;
  }
  return Number(maxDropZ.toFixed(3));
}

/**
 * Engine 3: Strategy Health Monitor.
 * Runs strictly causally bar-by-bar over each strategy's Shadow Trade outcomes & shadow equity curve.
 * Uses CUSUM (on loss severity), Page-Hinkley (on expectancy drift), ADWIN sub-window z-test,
 * and hysteresis state machine with `minTradesForPause` & `cooldownBars` to avoid over-reacting
 * to normal 3-5 trade random loss streaks.
 */
export function runStrategyHealthMonitor(
  shadowPool: ShadowStrategySeries[],
  candles: Candle[],
  config: HealthMonitorConfig
): HealthMonitorTimelineResult {
  const n = candles.length;
  const snapshotsByStrategy: Record<string, StrategyHealthSnapshot[]> = {};
  const events: StrategyHealthEvent[] = [];

  for (const s of shadowPool) {
    const timeline: StrategyHealthSnapshot[] = new Array(n);
    // Group closed trades by exact causal exitBarIndex
    const exitsAtBar = new Map<number, ShadowTradeRecord[]>();
    for (const tr of s.trades) {
      const list = exitsAtBar.get(tr.exitBarIndex) ?? [];
      list.push(tr);
      exitsAtBar.set(tr.exitBarIndex, list);
    }

    const rHistory: number[] = [];
    const pnlPctHistory: number[] = [];
    let cumPerfDeviationR = 0;
    let cusumLoss = 0;
    let phMean = 0;
    let phCum = 0;
    let phMax = 0;

    let shadowPeakEq = s.equityCurve[0] ?? 10_000;
    let ddDurationBars = 0;

    let status: StrategyHealthStatus = 'healthy';
    let pausedAtBar = -9999;
    let tradesSincePause = 0;
    let recoveryPositiveWins = 0;
    let lastHealthScore = 80;
    let lastReasonFa = 'وضعیت اولیه سالم — در انتظار نمونه معاملات سایه کافی';

    for (let t = 0; t < n; t++) {
      const eq = s.equityCurve[t] ?? shadowPeakEq;
      if (eq >= shadowPeakEq) {
        shadowPeakEq = eq;
        ddDurationBars = 0;
      } else {
        ddDurationBars++;
      }
      const ddPct = shadowPeakEq > 0 ? Math.max(0, ((shadowPeakEq - eq) / shadowPeakEq) * 100) : 0;

      const closingNow = exitsAtBar.get(t);
      if (closingNow && closingNow.length > 0) {
        for (const tr of closingNow) {
          rHistory.push(tr.rMultiple);
          pnlPctHistory.push(tr.netPnlPct);
          cumPerfDeviationR += tr.rMultiple;

          // Loss CUSUM: focuses on unexpected negative R deviations below -0.15R
          const lossSurprise = -tr.rMultiple - 0.15;
          cusumLoss = clamp(cusumLoss + lossSurprise, 0, config.cusumLossThreshold * 2.5);

          // Page-Hinkley downward drift of R-multiple
          const count = rHistory.length;
          phMean = count === 1 ? tr.rMultiple : phMean + (tr.rMultiple - phMean) / Math.min(40, count);
          const expectedFloor = Math.max(-0.05, phMean * 0.5);
          phCum += expectedFloor - tr.rMultiple - 0.08;
          if (phCum > phMax) phMax = phCum;
          const phDrop = Math.max(0, phCum);
          if (tr.rMultiple > 0.6 && phCum > 0) {
            phCum = Math.max(0, phCum - 0.35);
          }
          phMax = phDrop;

          if (status === 'paused' || status === 'recovery') {
            tradesSincePause++;
            if (tr.rMultiple > 0) recoveryPositiveWins++;
          }
        }
      }

      const closedTotal = rHistory.length;
      const winSliceR = rHistory.slice(-config.rollingTradeWindow);
      const winSlicePct = pnlPctHistory.slice(-config.rollingTradeWindow);
      const rollCount = winSliceR.length;

      const rollExpR = rollCount > 0 ? winSliceR.reduce((a, b) => a + b, 0) / rollCount : 0;
      let gp = 0;
      let gl = 0;
      let winCnt = 0;
      for (let k = 0; k < rollCount; k++) {
        if (winSlicePct[k] > 0) {
          gp += winSlicePct[k];
          winCnt++;
        } else if (winSlicePct[k] < 0) {
          gl += Math.abs(winSlicePct[k]);
        }
      }
      const rollPf = gl > 1e-6 ? gp / gl : gp > 0 ? 3.5 : 1.0;
      const rollWr = rollCount > 0 ? (winCnt / rollCount) * 100 : 50;
      const recentWindowForAdwin = rHistory.slice(-Math.max(18, config.rollingTradeWindow * 2));
      const adwinZ = computeAdwinRShiftZ(recentWindowForAdwin);

      const statConf = clamp(closedTotal / Math.max(1, config.minTradesForPause), 0, 1);

      // Compute continuous Health Score 0..100
      let score = 74;
      if (rollCount >= 4) {
        const pfTerm = clamp((rollPf - 1.0) * 22, -24, 22);
        const expTerm = clamp(rollExpR * 28, -28, 20);
        const cusumPen = clamp((cusumLoss / Math.max(1, config.cusumLossThreshold)) * 22, 0, 28);
        const phPen = clamp((phMax / Math.max(1, config.pageHinkleyThreshold)) * 18, 0, 22);
        const adwinPen = adwinZ >= config.adwinSensitivityZ ? clamp((adwinZ - config.adwinSensitivityZ) * 12 + 8, 8, 24) : 0;
        const ddPen = clamp(ddPct * 1.35 + Math.max(0, ddDurationBars - 90) * 0.04, 0, 24);
        // Scale penalties gently before minTradesForPause so tiny sample streaks don't destroy score
        const sampleDamp = 0.45 + 0.55 * statConf;
        score = clamp(72 + pfTerm + expTerm - sampleDamp * (cusumPen + phPen + adwinPen) - ddPen * 0.8, 0, 100);
      } else {
        score = clamp(76 - ddPct * 1.2, 40, 95);
      }
      lastHealthScore = 0.35 * lastHealthScore + 0.65 * score;
      const hScore = Number(lastHealthScore.toFixed(1));

      // State Machine with Hysteresis + minTradesForPause + Cooldown
      const prevStatus: StrategyHealthStatus = status;
      let reasonFa = lastReasonFa;
      const canPauseBySample = closedTotal >= config.minTradesForPause;

      if (status === 'healthy') {
        if (hScore <= config.pauseHealthThreshold && canPauseBySample) {
          status = 'paused';
          pausedAtBar = t;
          tradesSincePause = 0;
          recoveryPositiveWins = 0;
          reasonFa = `توقف موقت به‌علت افت شدید سلامت (${hScore})، CUSUM=${cusumLoss.toFixed(1)} و زوال امیدریاضی`;
        } else if (hScore <= config.degradedHealthThreshold && closedTotal >= 6) {
          status = 'degraded';
          reasonFa = `کاهش تدریجی وزن در وضعیت افت (${hScore})؛ Expectancy=${rollExpR.toFixed(2)}R`;
        } else if (hScore <= config.watchHealthThreshold && closedTotal >= 4) {
          status = 'watch';
          reasonFa = `تحت نظر به‌دلیل نوسان یا افت اولیه (${hScore})`;
        } else {
          reasonFa = rollCount >= 4 ? `عملکرد پایدار (PF=${rollPf.toFixed(2)}, Exp=${rollExpR.toFixed(2)}R)` : lastReasonFa;
        }
      } else if (status === 'watch') {
        if (hScore <= config.pauseHealthThreshold && canPauseBySample) {
          status = 'paused';
          pausedAtBar = t;
          tradesSincePause = 0;
          recoveryPositiveWins = 0;
          reasonFa = `ورود به توقف موقت پس از تداوم افت (${hScore})`;
        } else if (hScore <= config.degradedHealthThreshold && closedTotal >= 6) {
          status = 'degraded';
          reasonFa = `تغییر وضعیت از زیرنظر به افت عملکرد (${hScore})`;
        } else if (hScore >= config.watchHealthThreshold + 6) {
          status = 'healthy';
          reasonFa = `بازگشت به سلامت کامل (${hScore})`;
        }
      } else if (status === 'degraded') {
        if (hScore <= config.pauseHealthThreshold && canPauseBySample) {
          status = 'paused';
          pausedAtBar = t;
          tradesSincePause = 0;
          recoveryPositiveWins = 0;
          reasonFa = `توقف موقت؛ کاهش شدید سلامت (${hScore}) و عبور از آستانه زوال`;
        } else if (hScore >= config.recoveryHealthThreshold) {
          status = 'recovery';
          recoveryPositiveWins = 0;
          reasonFa = `بهبود تدریجی امتیاز سلامت (${hScore}) — شروع فاز بازیابی`;
        }
      } else if (status === 'paused') {
        const cooldownElapsed = t - pausedAtBar >= config.cooldownBars;
        if (
          cooldownElapsed &&
          tradesSincePause >= Math.max(2, Math.floor(config.recoveryMinTrades / 2)) &&
          (hScore >= config.degradedHealthThreshold + 4 || recoveryPositiveWins >= 2)
        ) {
          status = 'recovery';
          reasonFa = `سپری‌شدن کول‌داون و بهبود معاملات سایه — ورود به بازیابی تدریجی`;
        }
      } else if (status === 'recovery') {
        if (hScore <= config.pauseHealthThreshold) {
          status = 'paused';
          pausedAtBar = t;
          tradesSincePause = 0;
          recoveryPositiveWins = 0;
          reasonFa = `بازگشت مجدد به توقف به‌علت شکست بازیابی (${hScore})`;
        } else if (hScore >= config.recoveryHealthThreshold && recoveryPositiveWins >= config.recoveryMinTrades) {
          status = 'healthy';
          cusumLoss *= 0.35;
          phCum = Math.max(0, phCum * 0.35);
          reasonFa = `تکمیل موفقیت‌آمیز بازیابی پس از ${recoveryPositiveWins} معامله سایه مثبت`;
        }
      }

      if (status !== prevStatus) {
        events.push({
          id: `hev_${s.meta.strategyId}_${t}`,
          strategyId: s.meta.strategyId,
          strategyName: s.meta.strategyName,
          barIndex: t,
          timeMs: candles[t].closeTime,
          fromStatus: prevStatus,
          toStatus: status,
          healthScore: hScore,
          closedTradesAtEvent: closedTotal,
          rollingExpectancyR: Number(rollExpR.toFixed(3)),
          drawdownPct: Number(ddPct.toFixed(2)),
          reasonFa,
        });
        lastReasonFa = reasonFa;
      }

      const mult =
        status === 'healthy'
          ? 1.0
          : status === 'watch'
            ? 0.85
            : status === 'degraded'
              ? config.degradedWeightMultiplier
              : status === 'recovery'
                ? config.recoveryWeightMultiplier
                : 0.0;

      timeline[t] = {
        strategyId: s.meta.strategyId,
        strategyName: s.meta.strategyName,
        barIndex: t,
        timeMs: candles[t].closeTime,
        status,
        healthScore: hScore,
        weightMultiplier: Number(mult.toFixed(3)),
        closedTradesTotal: closedTotal,
        rollingTradesCount: rollCount,
        rollingExpectancyR: Number(rollExpR.toFixed(3)),
        rollingProfitFactor: Number(Math.min(10, rollPf).toFixed(2)),
        rollingWinRatePct: Number(rollWr.toFixed(1)),
        currentDrawdownPct: Number(ddPct.toFixed(2)),
        drawdownDurationBars: ddDurationBars,
        cumulativePerfDeviationR: Number(cumPerfDeviationR.toFixed(2)),
        cusumLossAlarm: Number(cusumLoss.toFixed(2)),
        pageHinkleyAlarm: Number(phMax.toFixed(2)),
        adwinShiftZ: adwinZ,
        statisticalConfidence: Number(statConf.toFixed(2)),
        degradationWarning: status === 'degraded' || status === 'paused' || cusumLoss >= config.cusumLossThreshold * 0.8,
        reasonFa,
      };
    }

    snapshotsByStrategy[s.meta.strategyId] = timeline;
  }

  events.sort((a, b) => a.barIndex - b.barIndex);
  return {
    snapshotsByStrategy,
    events,
    falsePauseDiagnosticNoteFa:
      `قید minTradesForPause=${config.minTradesForPause} و cooldownBars=${config.cooldownBars} مانع از توقف اشتباه روی نوسان‌های کوتاه تصادفی می‌شوند.`,
  };
}
