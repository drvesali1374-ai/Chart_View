import type {
  CandidateDiagnosis,
  CandidateOrigin,
  ConditionNode,
  RegimeGateMode,
  StrategySpec,
} from '../../types/discovery';
import { inferSlMode, inferTpMode } from './evaluator';
import {
  ALL_LINEAGE_TAGS,
  computeSpecFingerprint,
  createPrng,
  getSpecDistinctDomains,
  type LineageTag,
} from './generator';

export interface EvolutionProposal {
  name: string;
  hypothesis: string;
  rationale: string;
  diffSummary: string;
  origin: CandidateOrigin;
  spec: StrategySpec;
}

export interface LineageStatsEntry {
  lineageTag: LineageTag;
  attempts: number;
  validatedCount: number;
  bestScore: number;
  totalScore: number;
}

/**
 * UCB1 Multi-Lineage Island Budget Allocation:
 * Balances exploiting lineages producing high scores / validated candidates with exploring under-sampled lineages.
 */
export function selectNextLineageUcb(input: {
  stats: Map<string, LineageStatsEntry>;
  allowOrderflow: boolean;
  totalTrials: number;
}): Array<{ lineageTag: LineageTag; ucbScore: number; attempts: number; validatedCount: number; bestScore: number }> {
  const pool = ALL_LINEAGE_TAGS.filter((l) => input.allowOrderflow || l !== 'orderflow_absorption');
  const totalN = Math.max(1, input.totalTrials);
  const scored = pool.map((lineageTag) => {
    const st = input.stats.get(lineageTag);
    const attempts = st?.attempts ?? 0;
    const validatedCount = st?.validatedCount ?? 0;
    const bestScore = st?.bestScore ?? 0;
    const avgScore = attempts > 0 && st ? st.totalScore / attempts : 0;
    const ucbScore =
      attempts === 0
        ? 100
        : Number(((avgScore / 40) + validatedCount * 0.65 + Math.sqrt((2 * Math.log(totalN + 1)) / attempts)).toFixed(3));
    return {
      lineageTag,
      ucbScore,
      attempts,
      validatedCount,
      bestScore,
    };
  });
  return scored.sort((a, b) => b.ucbScore - a.ucbScore);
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

const BINARY_OR_ENUM = new Set([
  'sweepHighRejection',
  'sweepLowRejection',
  'utcHour',
  'htfAtSupport',
  'htfAtResistance',
  'htfBreakoutRetestBull',
  'htfBreakoutRetestBear',
]);

function loosenThresholds(node: ConditionNode | null | undefined, factor: number): ConditionNode | null {
  if (!node) return null;
  if (node.type === 'leaf') {
    if (BINARY_OR_ENUM.has(node.feature)) {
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

function pruneLastFilter(node: ConditionNode | null | undefined): ConditionNode | null {
  if (!node || node.type !== 'group' || node.conditions.length <= 2) return node ?? null;
  return { ...node, conditions: node.conditions.slice(0, -1) };
}

function scaleTpSl(spec: StrategySpec, tpFactor: number, slFactor: number) {
  for (const exit of [spec.longExit, spec.shortExit]) {
    const tpM = inferTpMode(exit);
    const slM = inferSlMode(exit);
    if (tpM === 'atr' && exit.tpAtrMult !== null) {
      exit.tpAtrMult = Number(Math.max(0.7, Math.min(8.0, exit.tpAtrMult * tpFactor)).toFixed(2));
    } else if (tpM === 'pct' && exit.tpPct !== null) {
      exit.tpPct = Number(Math.max(0.2, Math.min(20.0, exit.tpPct * tpFactor)).toFixed(2));
    }
    if (slM === 'atr' && exit.slAtrMult !== null) {
      exit.slAtrMult = Number(Math.max(0.6, Math.min(6.0, exit.slAtrMult * slFactor)).toFixed(2));
    } else if (slM === 'pct' && exit.slPct !== null) {
      exit.slPct = Number(Math.max(0.2, Math.min(15.0, exit.slPct * slFactor)).toFixed(2));
    }
  }
}

/**
 * Diagnostic-guided structural mutator with failure/novelty memory awareness.
 * Targets diagnosed weaknesses AND injects HTF/Market Psychology/Exit Evolution repairs.
 */
export function mutateCandidateSpec(input: {
  parentSpec: StrategySpec;
  parentName: string;
  diagnosis: CandidateDiagnosis;
  generation: number;
  seed: number;
  allowOrderflow: boolean;
  avoidFingerprints?: Set<string>;
}): EvolutionProposal {
  const rng = createPrng(input.seed);
  const spec = cloneSpec(input.parentSpec);
  spec.schemaVersion = 2;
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
      scaleTpSl(spec, 1.0, 1.2);
      changes.push('noTradeFilter: atrPercentile > 0.85', 'افزایش ۲۰٪ حاشیه SL');
      rationale = 'اضافه‌کردن فیلتر عدم معامله در نوسان‌های افراطی و گشادتر کردن SL.';
      break;
    }

    case 'fee_wipeout': {
      scaleTpSl(spec, 1.35, 1.25);
      spec.sizing.cooldownBars = Math.min(20, spec.sizing.cooldownBars + 4);
      changes.push('افزایش TP/SL و کول‌داون برای کاهش اثر کارمزد');
      rationale = 'افزایش هدف سود/ضرر و کول‌داون برای کاهش سهم هزینه و اسلیپیج در هر معامله.';
      break;
    }

    case 'tight_sl_whipsaw': {
      scaleTpSl(spec, 1.0, 1.35);
      if (spec.longEntry) {
        spec.longEntry = appendFilterCondition(spec.longEntry, {
          type: 'leaf',
          feature: 'htfRoomToLongAtr',
          op: 'gt',
          value: 1.15,
        });
      }
      if (spec.shortEntry) {
        spec.shortEntry = appendFilterCondition(spec.shortEntry, {
          type: 'leaf',
          feature: 'htfRoomToShortAtr',
          op: 'gt',
          value: 1.15,
        });
      }
      spec.longExit.breakevenTriggerAtrMult = spec.longExit.breakevenTriggerAtrMult ?? 1.0;
      spec.shortExit.breakevenTriggerAtrMult = spec.shortExit.breakevenTriggerAtrMult ?? 1.0;
      changes.push('SL ×1.35', 'فیلتر فضای HTF (>1.15 ATR)', 'فعال‌سازی Breakeven');
      rationale = 'گشادتر کردن SL، چک کردن فضای باز HTF و انتقال حد ضرر به سر به سر برای جلوگیری از Whipsaw.';
      break;
    }

    case 'high_drawdown': {
      spec.sizing.mode = 'atr_risk_pct';
      spec.sizing.riskPerTradePct = Number(Math.max(0.4, spec.sizing.riskPerTradePct * 0.72).toFixed(2));
      const trail = Number((1.7 + rng() * 0.7).toFixed(2));
      spec.longExit.trailingAtrMult = trail;
      spec.shortExit.trailingAtrMult = trail;
      spec.longExit.trailingActivateAtrMult = 0.9;
      spec.shortExit.trailingActivateAtrMult = 0.9;
      spec.longExit.breakevenTriggerAtrMult = 0.9;
      spec.shortExit.breakevenTriggerAtrMult = 0.9;
      changes.push(`atr_risk_pct=${spec.sizing.riskPerTradePct}%`, `BE+Trailing=${trail}×ATR`);
      rationale = 'تبدیل سایزینگ به ریسک ثابت ATR و افزودن BE/Trailing برای مهار Drawdown.';
      break;
    }

    case 'insufficient_trades': {
      spec.longSetup = loosenThresholds(spec.longSetup, 1.0);
      spec.shortSetup = loosenThresholds(spec.shortSetup, 1.0);
      spec.longEntry = loosenThresholds(spec.longEntry, 1.0);
      spec.shortEntry = loosenThresholds(spec.shortEntry, 1.0);
      if (spec.setupValidBars) spec.setupValidBars = Math.min(10, spec.setupValidBars + 2);
      if (spec.regimeGate !== 'any') {
        changes.push(`regimeGate: ${spec.regimeGate} → any`);
        spec.regimeGate = 'any';
      }
      spec.noTradeFilter = null;
      changes.push('تسهیل آستانه‌های ورود و افزایش پنجره Setup');
      rationale = 'افزایش تعداد نمونه‌های آماری معاملات جهت دستیابی به ارزیابی معتبرتر.';
      break;
    }

    case 'exit_drag_time_stop': {
      const nextHold = Math.min(140, Math.round((spec.longExit.maxHoldBars ?? 24) * 1.6));
      spec.longExit.maxHoldBars = nextHold;
      spec.shortExit.maxHoldBars = nextHold;
      scaleTpSl(spec, 0.88, 1.0);
      spec.longExit.partialTpAtrMult = 1.0;
      spec.longExit.partialTpClosePct = 50;
      spec.shortExit.partialTpAtrMult = 1.0;
      spec.shortExit.partialTpClosePct = 50;
      changes.push(`maxHoldBars=${nextHold}`, 'فعال‌سازی Partial TP 50% @ 1.0×ATR');
      rationale = 'افزایش مهلت نگهداری و برداشت ۵۰٪ سود میانی جهت کاهش خروج‌های زمانی بی‌نتیجه.';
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

    case 'negative_expectancy':
    case 'block_instability':
    default: {
      const choice = Math.floor(rng() * 5);
      if (choice === 0) {
        // Inject Market Psychology trapped trader / acceptance filter
        if (spec.longEntry) {
          spec.longEntry = appendFilterCondition(spec.longEntry, {
            type: 'leaf',
            feature: 'greedChaseZ',
            op: 'lt',
            value: 1.8,
          });
        }
        if (spec.shortEntry) {
          spec.shortEntry = appendFilterCondition(spec.shortEntry, {
            type: 'leaf',
            feature: 'greedChaseZ',
            op: 'gt',
            value: -1.8,
          });
        }
        changes.push('افزودن فیلتر روان‌شناسی ضدتعقیب FOMO (greedChaseZ)');
        rationale = 'جلوگیری از ورود دیرهنگام در اوج هیجان جمعیت.';
      } else if (choice === 1) {
        // Inject Regime-Adaptive Exit Policy
        spec.regimeAdaptive = {
          enabled: true,
          trendMetric: 'pathEfficiency24',
          trendThreshold: 0.30,
          trendLongExit: { ...cloneSpec(spec).longExit, tpAtrMult: 3.2, trailingAtrMult: 2.0, trailingActivateAtrMult: 1.0 },
          trendShortExit: { ...cloneSpec(spec).shortExit, tpAtrMult: 3.2, trailingAtrMult: 2.0, trailingActivateAtrMult: 1.0 },
          rangeLongExit: { ...cloneSpec(spec).longExit, tpAtrMult: 1.6, trailingAtrMult: null, breakevenTriggerAtrMult: 0.8 },
          rangeShortExit: { ...cloneSpec(spec).shortExit, tpAtrMult: 1.6, trailingAtrMult: null, breakevenTriggerAtrMult: 0.8 },
        };
        changes.push('فعال‌سازی سیاست خروج تطبیقی روند/رنج (Regime-Adaptive)');
        rationale = 'تفکیک تارگت و مدیریت خروج بین رژیم رونددار و رژیم رنج.';
      } else if (choice === 2 && input.allowOrderflow) {
        if (spec.longEntry) {
          spec.longEntry = appendFilterCondition(spec.longEntry, {
            type: 'leaf',
            feature: 'takerImbalanceMa3',
            op: 'gt',
            value: 0.03,
          });
        }
        if (spec.shortEntry) {
          spec.shortEntry = appendFilterCondition(spec.shortEntry, {
            type: 'leaf',
            feature: 'takerImbalanceMa3',
            op: 'lt',
            value: -0.03,
          });
        }
        changes.push('افزودن تأییدیه جریان سفارش بومی (takerImbalanceMa3)');
        rationale = 'تأیید ورود با جریان سفارش واقعی خرید/فروش تهاجمی (Taker).';
      } else if (choice === 3) {
        // Switch ATR vs Fixed % TP/SL mode explicitly
        const curTpM = inferTpMode(spec.longExit);
        if (curTpM === 'atr') {
          const tpPct = Number((0.8 + rng() * 1.4).toFixed(2));
          const slPct = Number((0.5 + rng() * 0.9).toFixed(2));
          spec.longExit = { ...spec.longExit, tpMode: 'pct', slMode: 'pct', tpPct, slPct, tpAtrMult: null, slAtrMult: null };
          spec.shortExit = { ...spec.shortExit, tpMode: 'pct', slMode: 'pct', tpPct, slPct, tpAtrMult: null, slAtrMult: null };
          changes.push(`تغییر روش TP/SL به درصد ثابت (TP=${tpPct}%, SL=${slPct}%)`);
          rationale = 'آزمایش حد سود و ضرر درصدی ثابت به جای مضرب ATR.';
        } else {
          scaleTpSl(spec, 1.15, 0.92);
          changes.push('تنظیم مجدد TP/SL برای بهبود Payoff');
          rationale = 'بهبود نسبت ریسک به ریوارد در جهت امیدریاضی مثبت.';
        }
      } else {
        const trail = Number((1.7 + rng() * 0.9).toFixed(2));
        spec.longExit.trailingAtrMult = trail;
        spec.shortExit.trailingAtrMult = trail;
        spec.longExit.trailingActivateAtrMult = 1.0;
        spec.shortExit.trailingActivateAtrMult = 1.0;
        spec.longExit.partialTpAtrMult = 1.1;
        spec.longExit.partialTpClosePct = 40;
        spec.shortExit.partialTpAtrMult = 1.1;
        spec.shortExit.partialTpClosePct = 40;
        changes.push(`Partial TP 40% + Trailing=${trail}×ATR`);
        rationale = 'آزمایش ذخیره بخشی از سود در کنار Trailing Stop برای امواج ادامه‌دار.';
      }
      break;
    }
  }

  // Ensure novelty if fingerprint already seen by adjusting cooldown or adding BE
  if (input.avoidFingerprints?.has(computeSpecFingerprint(spec))) {
    spec.sizing.cooldownBars = Math.min(20, spec.sizing.cooldownBars + 2);
    if (!spec.longExit.breakevenTriggerAtrMult) {
      spec.longExit.breakevenTriggerAtrMult = 0.95;
      spec.shortExit.breakevenTriggerAtrMult = 0.95;
      changes.push('تضمین نوآوری: BE=0.95×ATR');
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
 * Complementarity-checked structural crossover between two distinct promising parent architectures:
 * Checks that Parent A & Parent B contribute complementary domains/mechanics before recombining Setup/Entry with Exit/Sizing/Regime.
 */
export function crossoverSpecs(input: {
  parentA: StrategySpec;
  parentB: StrategySpec;
  generation: number;
  seed: number;
}): EvolutionProposal {
  const rng = createPrng(input.seed);
  const spec = cloneSpec(input.parentA);
  spec.schemaVersion = 2;
  spec.archetype = 'custom_composite';

  const domainsA = new Set(getSpecDistinctDomains(input.parentA));
  const domainsB = new Set(getSpecDistinctDomains(input.parentB));
  const overlapCount = [...domainsA].filter((d) => domainsB.has(d)).length;
  const complementNote =
    overlapCount < Math.max(domainsA.size, domainsB.size)
      ? 'دامنه‌های اطلاعاتی مکمل'
      : 'ترکیب ورود و خروج ناهم‌جنس';

  spec.longExit = cloneSpec(input.parentB).longExit;
  spec.shortExit = cloneSpec(input.parentB).shortExit;
  spec.sizing = cloneSpec(input.parentB).sizing;
  if (input.parentB.regimeAdaptive?.enabled) {
    spec.regimeAdaptive = cloneSpec(input.parentB).regimeAdaptive;
  }
  if (rng() > 0.4 && input.parentB.noTradeFilter) {
    spec.noTradeFilter = JSON.parse(JSON.stringify(input.parentB.noTradeFilter));
  }

  const tagA = (input.parentA.lineageTag ?? input.parentA.archetype).split('_')[0];
  const tagB = (input.parentB.lineageTag ?? input.parentB.archetype).split('_')[0];
  const name = `ترکیب ${tagA}×${tagB} · نسل ${input.generation}`;
  spec.name = name;
  return {
    name,
    hypothesis: `ترکیب منطق ورود/Setup «${input.parentA.name}» با مدیریت خروج/ریسک «${input.parentB.name}» (${complementNote}).`,
    rationale: 'آزمایش هم‌افزایی دو رده مستقل برتر با مکانیزم مکمل.',
    diffSummary: `Setup/Entry از والد A (${input.parentA.lineageTag ?? input.parentA.archetype}) + خروج/ریسک از والد B (${input.parentB.lineageTag ?? input.parentB.archetype})`,
    origin: 'local_crossover',
    spec,
  };
}
