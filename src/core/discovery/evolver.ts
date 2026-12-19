import type {
  CandidateDiagnosis,
  CandidateOrigin,
  ConditionNode,
  RegimeGateMode,
  StrategySpec,
} from '../../types/discovery';
import { createPrng } from './generator';

export interface EvolutionProposal {
  name: string;
  hypothesis: string;
  rationale: string;
  diffSummary: string;
  origin: CandidateOrigin;
  spec: StrategySpec;
}

function cloneSpec(spec: StrategySpec): StrategySpec {
  return JSON.parse(JSON.stringify(spec)) as StrategySpec;
}

function appendFilterCondition(node: ConditionNode | null, extra: ConditionNode): ConditionNode {
  if (!node) return extra;
  if (node.type === 'group' && node.combinator === 'all') {
    if (node.conditions.length >= 6) return node;
    return { ...node, conditions: [...node.conditions, extra] };
  }
  return { type: 'group', combinator: 'all', conditions: [node, extra] };
}

function loosenThresholds(node: ConditionNode | null, factor: number): ConditionNode | null {
  if (!node) return null;
  if (node.type === 'leaf') {
    if (node.feature === 'sweepHighRejection' || node.feature === 'sweepLowRejection' || node.feature === 'utcHour') {
      return { ...node };
    }
    const nextVal =
      node.feature === 'rsi14'
        ? node.op === 'lt' || node.op === 'lte'
          ? Math.min(48, node.value + 4 * factor)
          : Math.max(52, node.value - 4 * factor)
        : node.value * (1 - 0.16 * factor);
    return { ...node, value: Number(nextVal.toFixed(3)) };
  }
  return { ...node, conditions: node.conditions.map((c) => loosenThresholds(c, factor)!) as ConditionNode[] };
}

function pruneLastFilter(node: ConditionNode | null): ConditionNode | null {
  if (!node || node.type !== 'group' || node.conditions.length <= 2) return node;
  return { ...node, conditions: node.conditions.slice(0, -1) };
}

/**
 * Diagnostic-guided structural mutator.
 * Targets the exact diagnosed weakness rather than blindly jittering random numbers.
 */
export function mutateCandidateSpec(input: {
  parentSpec: StrategySpec;
  parentName: string;
  diagnosis: CandidateDiagnosis;
  generation: number;
  seed: number;
  allowOrderflow: boolean;
}): EvolutionProposal {
  const rng = createPrng(input.seed);
  const spec = cloneSpec(input.parentSpec);
  const changes: string[] = [];
  let rationale = '';

  const topWeakness = input.diagnosis.weaknesses[0]?.code;

  switch (topWeakness) {
    case 'long_underperforming': {
      spec.directionMode = 'short_only';
      changes.push('directionMode: both → short_only');
      rationale = 'حذف سمت خرید (Long) به دلیل زیان مستمر و تمرکز بر سمت سودآور Short.';
      break;
    }

    case 'short_underperforming': {
      spec.directionMode = 'long_only';
      changes.push('directionMode: both → long_only');
      rationale = 'حذف سمت فروش (Short) به دلیل عملکرد ضعیف و تمرکز بر سمت سودآور Long.';
      break;
    }

    case 'low_vol_drag': {
      const nextGate: RegimeGateMode = spec.regimeGate === 'any' ? 'mid_or_high_vol' : 'high_vol';
      changes.push(`regimeGate: ${spec.regimeGate} → ${nextGate}`);
      spec.regimeGate = nextGate;
      rationale = 'مسدودسازی معاملات در رژیم نوسان پایین جهت حذف سیگنال‌های کم‌رمق.';
      break;
    }

    case 'high_vol_drag': {
      spec.noTradeFilter = { type: 'leaf', feature: 'atrPercentile', op: 'gt', value: 0.85 };
      if (spec.longExit.slAtrMult !== null) {
        const nextSl = Number(Math.min(4.0, spec.longExit.slAtrMult * 1.2).toFixed(2));
        spec.longExit.slAtrMult = nextSl;
        spec.shortExit.slAtrMult = nextSl;
        changes.push(`slAtrMult → ${nextSl}`);
      }
      changes.push('noTradeFilter: atrPercentile > 0.85');
      rationale = 'اضافه‌کردن فیلتر عدم معامله در نوسان‌های افراطی و افزایش حاشیه SL.';
      break;
    }

    case 'fee_wipeout': {
      const nextTp = Number(Math.min(6.0, (spec.longExit.tpAtrMult ?? 2.2) * 1.35).toFixed(2));
      const nextSl = Number(Math.min(4.0, (spec.longExit.slAtrMult ?? 1.4) * 1.25).toFixed(2));
      spec.longExit.tpAtrMult = nextTp;
      spec.longExit.slAtrMult = nextSl;
      spec.shortExit.tpAtrMult = nextTp;
      spec.shortExit.slAtrMult = nextSl;
      spec.sizing.cooldownBars = Math.min(20, spec.sizing.cooldownBars + 4);
      changes.push(`TP=${nextTp}×ATR`, `SL=${nextSl}×ATR`, `cooldown=${spec.sizing.cooldownBars}`);
      rationale = 'افزایش هدف سود/ضرر و کول‌داون برای کاهش اثر کارمزد و اسلیپیج در هر معامله.';
      break;
    }

    case 'tight_sl_whipsaw': {
      const nextSl = Number(Math.min(4.5, (spec.longExit.slAtrMult ?? 1.3) * 1.4).toFixed(2));
      spec.longExit.slAtrMult = nextSl;
      spec.shortExit.slAtrMult = nextSl;
      if (spec.longEntry) spec.longEntry = appendFilterCondition(spec.longEntry, { type: 'leaf', feature: 'volumeRatio20', op: 'gt', value: 1.05 });
      if (spec.shortEntry) spec.shortEntry = appendFilterCondition(spec.shortEntry, { type: 'leaf', feature: 'volumeRatio20', op: 'gt', value: 1.05 });
      changes.push(`SL=${nextSl}×ATR`, 'افزودن تأیید حجم (volumeRatio20 > 1.05)');
      rationale = 'گشادتر کردن حد ضرر و افزودن فیلتر حجم جهت جلوگیری از خروج سریع با نویز.';
      break;
    }

    case 'high_drawdown': {
      spec.sizing.mode = 'atr_risk_pct';
      spec.sizing.riskPerTradePct = Number(Math.max(0.4, spec.sizing.riskPerTradePct * 0.7).toFixed(2));
      const trail = Number((1.8 + rng() * 0.7).toFixed(2));
      spec.longExit.trailingAtrMult = trail;
      spec.shortExit.trailingAtrMult = trail;
      spec.longExit.trailingActivateAtrMult = 1.0;
      spec.shortExit.trailingActivateAtrMult = 1.0;
      changes.push(`atr_risk_pct=${spec.sizing.riskPerTradePct}%`, `trailing=${trail}×ATR`);
      rationale = 'تغییر سایزینگ به ریسک ثابت مبتنی بر ATR و افزودن Trailing Stop برای مهار Drawdown.';
      break;
    }

    case 'insufficient_trades': {
      spec.longEntry = loosenThresholds(spec.longEntry, 1.0);
      spec.shortEntry = loosenThresholds(spec.shortEntry, 1.0);
      if (spec.regimeGate !== 'any') {
        changes.push(`regimeGate: ${spec.regimeGate} → any`);
        spec.regimeGate = 'any';
      }
      spec.noTradeFilter = null;
      changes.push('تسهیل آستانه‌های ورود و حذف فیلترهای محدودکننده');
      rationale = 'افزایش تعداد نمونه‌های آماری معاملات جهت دستیابی به ارزیابی معتبرتر.';
      break;
    }

    case 'exit_drag_time_stop': {
      const nextHold = Math.min(120, Math.round((spec.longExit.maxHoldBars ?? 24) * 1.6));
      const nextTp = Number(Math.max(1.2, (spec.longExit.tpAtrMult ?? 2.8) * 0.85).toFixed(2));
      spec.longExit.maxHoldBars = nextHold;
      spec.shortExit.maxHoldBars = nextHold;
      spec.longExit.tpAtrMult = nextTp;
      spec.shortExit.tpAtrMult = nextTp;
      changes.push(`maxHoldBars=${nextHold}`, `TP=${nextTp}×ATR`);
      rationale = 'تعدیل زمان نگهداری و هدف سود جهت کاهش بسته شدن زودهنگام معاملات با Time Stop.';
      break;
    }

    case 'parameter_fragility':
    case 'oos_degradation': {
      spec.longEntry = pruneLastFilter(spec.longEntry);
      spec.shortEntry = pruneLastFilter(spec.shortEntry);
      spec.sizing.cooldownBars = Math.min(12, spec.sizing.cooldownBars + 2);
      changes.push('ساده‌سازی شروط ورود (Pruning)', `cooldown=${spec.sizing.cooldownBars}`);
      rationale = 'کاهش پیچیدگی شروط ورود جهت کاهش بیش‌برازش و افزایش تعمیم‌پذیری خارج از نمونه.';
      break;
    }

    case 'block_instability':
    default: {
      const choice = Math.floor(rng() * 4);
      if (choice === 0) {
        spec.regimeGate = spec.regimeGate === 'trending' ? 'ranging' : 'trending';
        changes.push(`regimeGate → ${spec.regimeGate}`);
        rationale = 'آزمایش تطبیق با رژیم کارایی مسیر (ER24) برای افزایش پایداری در بلوک‌های زمانی.';
      } else if (choice === 1 && input.allowOrderflow) {
        if (spec.longEntry) spec.longEntry = appendFilterCondition(spec.longEntry, { type: 'leaf', feature: 'takerImbalanceMa3', op: 'gt', value: 0.03 });
        if (spec.shortEntry) spec.shortEntry = appendFilterCondition(spec.shortEntry, { type: 'leaf', feature: 'takerImbalanceMa3', op: 'lt', value: -0.03 });
        changes.push('افزودن تأییدیه جریان سفارش بومی (takerImbalanceMa3)');
        rationale = 'تأیید ورود با جریان سفارش واقعی خرید/فروش تهاجمی (Taker).';
      } else if (choice === 2) {
        const trail = Number((1.7 + rng() * 1.1).toFixed(2));
        spec.longExit.trailingAtrMult = trail;
        spec.shortExit.trailingAtrMult = trail;
        spec.longExit.trailingActivateAtrMult = 1.0;
        spec.shortExit.trailingActivateAtrMult = 1.0;
        changes.push(`افزودن Trailing=${trail}×ATR`);
        rationale = 'آزمایش مدیریت خروج متحرک برای قفل کردن سود در امواج ادامه‌دار.';
      } else {
        const nextTp = Number(Math.max(1.4, Math.min(5.0, (spec.longExit.tpAtrMult ?? 2.4) * (0.85 + rng() * 0.45))).toFixed(2));
        const nextSl = Number(Math.max(1.0, Math.min(3.5, (spec.longExit.slAtrMult ?? 1.5) * (0.88 + rng() * 0.35))).toFixed(2));
        spec.longExit.tpAtrMult = nextTp;
        spec.longExit.slAtrMult = nextSl;
        spec.shortExit.tpAtrMult = nextTp;
        spec.shortExit.slAtrMult = nextSl;
        changes.push(`تنظیم TP=${nextTp}×ATR, SL=${nextSl}×ATR`);
        rationale = 'بهینه‌سازی کنترل‌شده نسبت ریسک/ریوارد مبتنی بر ATR.';
      }
      break;
    }
  }

  const shortBase = input.parentName.replace(/\s*·\s*نسل\s*\d+.*$/, '').slice(0, 34);
  const name = `${shortBase} · نسل ${input.generation}`;
  spec.name = name;

  return {
    name,
    hypothesis: input.parentSpec.description,
    rationale,
    diffSummary: changes.join(' | '),
    origin: 'local_mutator',
    spec,
  };
}

/**
 * Structural crossover between two distinct promising parent architectures:
 * blends entry architecture from Parent A with exit/risk/regime architecture from Parent B.
 */
export function crossoverSpecs(input: {
  parentA: StrategySpec;
  parentB: StrategySpec;
  generation: number;
  seed: number;
}): EvolutionProposal {
  const rng = createPrng(input.seed);
  const spec = cloneSpec(input.parentA);
  spec.archetype = 'custom_composite';
  spec.longExit = JSON.parse(JSON.stringify(input.parentB.longExit));
  spec.shortExit = JSON.parse(JSON.stringify(input.parentB.shortExit));
  spec.sizing = JSON.parse(JSON.stringify(input.parentB.sizing));
  if (rng() > 0.45 && input.parentB.noTradeFilter) {
    spec.noTradeFilter = JSON.parse(JSON.stringify(input.parentB.noTradeFilter));
  }
  const name = `ترکیب ${input.parentA.archetype.split('_')[0]}×${input.parentB.archetype.split('_')[0]} · نسل ${input.generation}`;
  spec.name = name;
  return {
    name,
    hypothesis: `ترکیب منطق ورود «${input.parentA.name}» با مدیریت خروج/ریسک «${input.parentB.name}».`,
    rationale: 'آزمایش هم‌افزایی دو معماری متمایز برتر از نسل قبل.',
    diffSummary: `ورود از والد A (${input.parentA.archetype}) + خروج و ریسک از والد B (${input.parentB.archetype})`,
    origin: 'local_crossover',
    spec,
  };
}
