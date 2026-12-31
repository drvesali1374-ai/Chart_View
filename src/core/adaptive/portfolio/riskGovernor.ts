import type { EarlyWarningPoint, RiskGovernorConfig } from '../../../types/adaptive';

export interface RiskGovernorAdjustment {
  adjustedWeights: Record<string, number>;
  clamped: boolean;
  reasonFa: string | null;
}

/**
 * Portfolio-level Risk Governor:
 * Always runs AFTER Router weighting and BEFORE shared-capital portfolio execution.
 * Enforces single-strategy caps, portfolio exposure/leverage cap, conflict dampening,
 * transition no-trade cash defense, and drawdown circuit breakers.
 */
export function applyRiskGovernorToWeights(input: {
  weights: Record<string, number>;
  prevWeights: Record<string, number>;
  directionsByStrategy: Record<string, number>;
  earlyWarning: EarlyWarningPoint;
  currentPortfolioDrawdownPct: number;
  config: RiskGovernorConfig;
}): RiskGovernorAdjustment {
  const adjusted: Record<string, number> = { ...input.weights };
  const sids = Object.keys(adjusted);
  const reasons: string[] = [];
  let clamped = false;

  const singleCap = Math.max(0.05, Math.min(1.0, input.config.maxSingleStrategyExposurePct / 100));
  for (const sid of sids) {
    if (adjusted[sid] > singleCap) {
      adjusted[sid] = singleCap;
      clamped = true;
      reasons.push(`سقف مواجهه تک‌استراتژی (${input.config.maxSingleStrategyExposurePct}%)`);
    }
    if (adjusted[sid] < 0) adjusted[sid] = 0;
  }

  // Handle opposing concurrent strategy signals if configured to dampen conflicts
  if (input.config.conflictResolutionMode === 'dampen_conflicts') {
    let longW = 0;
    let shortW = 0;
    for (const sid of sids) {
      const dir = input.directionsByStrategy[sid] ?? 0;
      if (dir > 0) longW += adjusted[sid];
      else if (dir < 0) shortW += adjusted[sid];
    }
    if (longW > 0.12 && shortW > 0.12) {
      const overlap = Math.min(longW, shortW);
      const damp = Math.max(0.55, 1 - overlap * 0.65);
      for (const sid of sids) {
        if ((input.directionsByStrategy[sid] ?? 0) !== 0) {
          adjusted[sid] *= damp;
        }
      }
      clamped = true;
      reasons.push('تعدیل تضاد هم‌زمان Long/Short');
    }
  }

  // Drawdown Circuit Breakers
  const dd = input.currentPortfolioDrawdownPct;
  if (dd >= input.config.hardStopDrawdownPct) {
    for (const sid of sids) adjusted[sid] *= 0.15;
    clamped = true;
    reasons.push(`توقف اضطراری افت سرمایه (DD ${dd.toFixed(1)}% ≥ ${input.config.hardStopDrawdownPct}%)`);
  } else if (dd >= input.config.maxPortfolioDrawdownPct) {
    for (const sid of sids) adjusted[sid] *= 0.50;
    clamped = true;
    reasons.push(`محدودسازی ریسک در افت سرمایه (DD ${dd.toFixed(1)}%)`);
  }

  // Extreme transition uncertainty capital preservation rule
  if (
    input.earlyWarning.changeProbability >= input.config.noTradeTransitionThreshold &&
    input.earlyWarning.regime === 'transition_uncertainty'
  ) {
    for (const sid of sids) adjusted[sid] *= 0.35;
    clamped = true;
    reasons.push(`پناه نقدی موقت در ابهام شدید گذار (${Math.round(input.earlyWarning.changeProbability * 100)}%)`);
  }

  // Total exposure / leverage ceiling
  const maxExp = Math.min(input.config.maxPortfolioExposurePct / 100, input.config.maxLeverage);
  const sumW = sids.reduce((acc, sid) => acc + adjusted[sid], 0);
  if (sumW > maxExp && sumW > 1e-8) {
    const scale = maxExp / sumW;
    for (const sid of sids) adjusted[sid] *= scale;
    clamped = true;
    reasons.push(`اعمال سقف اهرم و مواجهه کل (${(maxExp * 100).toFixed(0)}%)`);
  }

  // Turnover throttle per rebalance step
  const maxTurn = Math.max(0.05, input.config.maxDailyTurnoverPct / 100);
  let turn = 0;
  for (const sid of sids) turn += Math.abs(adjusted[sid] - (input.prevWeights[sid] ?? adjusted[sid]));
  if (turn > maxTurn && turn > 1e-8) {
    const blend = maxTurn / turn;
    for (const sid of sids) {
      const prev = input.prevWeights[sid] ?? adjusted[sid];
      adjusted[sid] = prev + (adjusted[sid] - prev) * blend;
    }
    clamped = true;
    reasons.push(`محدودیت گردش وزن (${input.config.maxDailyTurnoverPct}%)`);
  }

  // Clean rounding
  for (const sid of sids) {
    adjusted[sid] = Number(Math.max(0, adjusted[sid]).toFixed(4));
  }

  return {
    adjustedWeights: adjusted,
    clamped,
    reasonFa: reasons.length > 0 ? reasons.join(' | ') : null,
  };
}
