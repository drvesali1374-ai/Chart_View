import type { Candle, DatasetDataTier, TimeframeId } from '../../types/market';
import type {
  InteractionBinMeta,
  InteractionCellResult,
  InteractionExplorerResult,
  InteractionFeatureId,
  ResearchDecisionLabel,
  ResearchFailureReason,
  ResearchNarrative,
} from '../../types/research';
import { computeSupplementaryFieldsSummary, getTimeframeMs } from '../timeframes';
import {
  computeBhFdrQValues,
  computeEffectiveSampleSize,
  formatHorizonLabel,
  twoSidedNormalPValue,
} from './eventStudy';
import {
  computeClv,
  computePathEfficiency,
  computePriorWindowMedian,
  computePriorWindowPercentileRank,
  computeTakerImbalance,
  computeWilderAtr,
  quantileSorted,
  type UsableFloatArray,
} from './features';

export const INTERACTION_FEATURE_META: Record<
  InteractionFeatureId,
  { labelFa: string; requiresOrderflow?: boolean; isCategorical?: boolean }
> = {
  volTermRatio: { labelFa: 'نسبت نوسان ATR(8)/ATR(48)' },
  atrPercentile: { labelFa: 'صدک نوسان ATR(48) (۹۶ کندل)' },
  activityRatio: { labelFa: 'نسبت فعالیت به میانه ۹۶ کندل' },
  pathEfficiency: { labelFa: 'کارایی مسیر Kaufman ER(12)' },
  clv: { labelFa: 'موقعیت کلوز CLV' },
  absBodyAtr: { labelFa: 'اندازه بدنه کندل |Body|/ATR(48)' },
  takerImbalance: { labelFa: 'عدم‌تعادل خرید/فروش تیکر (بومی)', requiresOrderflow: true },
  utcSession: { labelFa: 'بازه زمانی ۸ ساعته UTC', isCategorical: true },
};

function roundNum(val: number, digits = 4): number {
  return Number.isFinite(val) ? Number(val.toFixed(digits)) : 0;
}

function mean(arr: number[]): number {
  if (arr.length === 0) return 0;
  let s = 0;
  for (const v of arr) s += v;
  return s / arr.length;
}

function sampleStd(arr: number[]): number | null {
  if (arr.length < 2) return null;
  const m = mean(arr);
  let ss = 0;
  for (const v of arr) {
    const d = v - m;
    ss += d * d;
  }
  return Math.sqrt(ss / (arr.length - 1));
}

function computeFeatureSeries(
  candles: Candle[],
  feature: InteractionFeatureId
): { values: UsableFloatArray; blockedReason: string | null; note: string | null } {
  const n = candles.length;
  if (feature === 'utcSession') {
    const vals = candles.map((c) => {
      const h = new Date(c.openTime).getUTCHours();
      if (h < 8) return 0;
      if (h < 16) return 1;
      return 2;
    });
    return { values: vals, blockedReason: null, note: null };
  }

  if (feature === 'takerImbalance') {
    const supp = computeSupplementaryFieldsSummary(candles);
    if (supp.quoteVolume.status !== 'native' || supp.takerBuyQuoteVolume.status !== 'native') {
      return {
        values: new Array(n).fill(null),
        blockedReason:
          'فیلدهای بومی quoteVolume و takerBuyQuoteVolume کامل نیستند؛ استفاده از takerImbalance بدون داده بومی مسدود است (جایگزینی با CLV مجاز نیست).',
        note: null,
      };
    }
    return { values: candles.map((c) => computeTakerImbalance(c)), blockedReason: null, note: null };
  }

  if (feature === 'clv') {
    return { values: candles.map((c) => computeClv(c)), blockedReason: null, note: null };
  }

  if (feature === 'pathEfficiency') {
    return {
      values: candles.map((_, t) => computePathEfficiency(candles, t, 12)),
      blockedReason: null,
      note: null,
    };
  }

  const atr8 = computeWilderAtr(candles, 8);
  const atr48 = computeWilderAtr(candles, 48);

  if (feature === 'volTermRatio') {
    const vals = candles.map((_, t) => {
      const a8 = atr8[t];
      const a48 = atr48[t];
      if (a8 === null || a48 === null || a48 <= 0) return null;
      return a8 / a48;
    });
    return { values: vals, blockedReason: null, note: null };
  }

  if (feature === 'atrPercentile') {
    const vals = candles.map((_, t) =>
      computePriorWindowPercentileRank(atr48, t, 96, atr48[t], 20)
    );
    return { values: vals, blockedReason: null, note: null };
  }

  if (feature === 'absBodyAtr') {
    const vals = candles.map((c, t) => {
      const prevAtr = t > 0 ? atr48[t - 1] : null;
      if (prevAtr === null || prevAtr <= 0) return null;
      return Math.abs(c.close - c.open) / prevAtr;
    });
    return { values: vals, blockedReason: null, note: null };
  }

  // activityRatio
  const supp = computeSupplementaryFieldsSummary(candles);
  const hasNativeTrades = supp.tradesCount.status === 'native';
  const rawAct: UsableFloatArray = candles.map((c) =>
    hasNativeTrades
      ? c.tradesCount !== undefined && c.tradesCount !== null && Number.isFinite(c.tradesCount)
        ? c.tradesCount
        : null
      : c.volume
  );
  const vals = candles.map((_, t) => {
    const cur = rawAct[t];
    const med = computePriorWindowMedian(rawAct, t, 96, 20);
    if (cur === null || med === null || med <= 0) return null;
    return cur / med;
  });
  return {
    values: vals,
    blockedReason: null,
    note: hasNativeTrades
      ? null
      : 'فیلد tradesCount کامل نیست؛ در شاخص activityRatio به‌طور شفاف از volume استفاده شد.',
  };
}

function buildTertileBinsFromDiscovery(
  values: UsableFloatArray,
  feature: InteractionFeatureId
): InteractionBinMeta[] {
  if (feature === 'utcSession') {
    return [
      { index: 0, label: '00–08 UTC', lowBound: 0, highBound: 0 },
      { index: 1, label: '08–16 UTC', lowBound: 1, highBound: 1 },
      { index: 2, label: '16–24 UTC', lowBound: 2, highBound: 2 },
    ];
  }

  const valid = values.filter((v): v is number => v !== null && Number.isFinite(v)).sort((a, b) => a - b);
  if (valid.length < 30) {
    return [
      { index: 0, label: 'پایین', lowBound: null, highBound: null },
      { index: 1, label: 'میانی', lowBound: null, highBound: null },
      { index: 2, label: 'بالا', lowBound: null, highBound: null },
    ];
  }
  const q1 = quantileSorted(valid, 1 / 3);
  const q2 = quantileSorted(valid, 2 / 3);
  return [
    { index: 0, label: `پایین (≤ ${q1.toFixed(2)})`, lowBound: null, highBound: q1 },
    { index: 1, label: `میانی (${q1.toFixed(2)} تا ${q2.toFixed(2)})`, lowBound: q1, highBound: q2 },
    { index: 2, label: `بالا (> ${q2.toFixed(2)})`, lowBound: q2, highBound: null },
  ];
}

function assignBin(value: number | null, bins: InteractionBinMeta[], feature: InteractionFeatureId): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  if (feature === 'utcSession') {
    if (value === 0 || value === 1 || value === 2) return value;
    return null;
  }
  const b0 = bins[0];
  const b1 = bins[1];
  if (b0.highBound === null || b1.highBound === null) return null;
  if (value <= b0.highBound) return 0;
  if (value <= b1.highBound) return 1;
  return 2;
}

function hasCleanFuture(candles: Candle[], t: number, h: number, tfMs: number): boolean {
  if (t < 0 || t + h >= candles.length) return false;
  if (candles[t].status !== 'complete' || candles[t].close <= 0) return false;
  for (let k = 1; k <= h; k++) {
    const bar = candles[t + k];
    if (bar.status !== 'complete') return false;
    if (bar.openTime - candles[t + k - 1].openTime > tfMs * 1.15) return false;
  }
  return true;
}

export interface RunInteractionExplorerParams {
  discoveryCandles: Candle[];
  validationCandles: Candle[];
  timeframe: TimeframeId;
  dataTier: DatasetDataTier;
  featureA: InteractionFeatureId;
  featureB: InteractionFeatureId;
  horizonBars: number;
  directionMode?: 'signed_long' | 'magnitude';
}

/**
 * Strictly causal 2D Feature Interaction Explorer.
 * - Bins are fit ONLY on Discovery and frozen for Validation out-of-sample check.
 * - Never accesses Holdout.
 * - Applies Benjamini-Hochberg FDR across all tested matrix cells.
 * - Labels discoveries strictly as candidate hypotheses for review, never proven strategies.
 */
export function runInteractionExplorer(params: RunInteractionExplorerParams): InteractionExplorerResult {
  const {
    discoveryCandles,
    validationCandles,
    timeframe,
    dataTier,
    featureA,
    featureB,
    directionMode = 'signed_long',
  } = params;
  const h = Math.max(1, Math.min(96, Math.trunc(params.horizonBars)));
  const tfMs = getTimeframeMs(timeframe);
  const horizonLabel = formatHorizonLabel(timeframe, h);
  const banner = 'کشف اکتشافی روابط دو‌به‌دو — هر یافته صرفاً فرضیه کاندید برای بررسی است و نه استراتژی اثبات‌شده';

  const discA = computeFeatureSeries(discoveryCandles, featureA);
  const discB = computeFeatureSeries(discoveryCandles, featureB);
  const warnings: string[] = [];
  if (discA.note) warnings.push(discA.note);
  if (discB.note) warnings.push(discB.note);
  if (dataTier === 'synthetic_test') {
    warnings.push('این کاوش روی داده مصنوعی (Simulator) اجرا شده است و یافته‌های آن فاقد اعتبار معاملاتی واقعی است.');
  }

  const blockedReason = discA.blockedReason ?? discB.blockedReason;
  if (blockedReason) {
    return {
      familyId: 'interaction_discovery',
      banner,
      featureA,
      featureALabel: INTERACTION_FEATURE_META[featureA].labelFa,
      featureB,
      featureBLabel: INTERACTION_FEATURE_META[featureB].labelFa,
      timeframe,
      horizonBars: h,
      horizonLabel,
      dataTier,
      directionMode,
      binsA: [],
      binsB: [],
      cells: [],
      totalTrialsCount: 0,
      discoveryBarsEvaluated: discoveryCandles.length,
      validationBarsEvaluated: validationCandles.length,
      blockedReason,
      candidatesCount: 0,
      warnings: [...warnings, blockedReason],
      decision: 'BLOCKED',
      failureReasons: ['missing_orderflow_fields'],
      narrative: {
        headlineFa: 'کاوش تعامل ویژگی‌ها به‌دلیل نبود فیلد بومی سفارش مسدود شد.',
        confidenceLevel: 'none',
        confidenceLabelFa: 'مسدود',
        strengths: ['سیستم از جایگزینی CLV به‌جای داده‌های بومی جلوگیری کرد.'],
        weaknesses: [blockedReason],
        recommendationFa: 'یک مجموعه داده Binance Futures بومی انتخاب کنید یا ویژگی دیگری برگزینید.',
      },
    };
  }

  const binsA = buildTertileBinsFromDiscovery(discA.values, featureA);
  const binsB = buildTertileBinsFromDiscovery(discB.values, featureB);

  const discBaseReturns: number[] = [];
  const discCellBuckets = new Map<string, Array<{ idx: number; ret: number }>>();

  for (let t = 0; t < discoveryCandles.length - h; t++) {
    if (!hasCleanFuture(discoveryCandles, t, h, tfMs)) continue;
    const ra = assignBin(discA.values[t], binsA, featureA);
    const rb = assignBin(discB.values[t], binsB, featureB);
    if (ra === null || rb === null) continue;
    const rawRet = ((discoveryCandles[t + h].close - discoveryCandles[t].close) / discoveryCandles[t].close) * 100;
    const valRet = directionMode === 'magnitude' ? Math.abs(rawRet) : rawRet;
    discBaseReturns.push(valRet);
    const key = `${ra}:${rb}`;
    let list = discCellBuckets.get(key);
    if (!list) {
      list = [];
      discCellBuckets.set(key, list);
    }
    list.push({ idx: t, ret: valRet });
  }
  const discOverallMean = mean(discBaseReturns);

  // Validation series using FROZEN bins from Discovery (zero leakage!)
  const valA = computeFeatureSeries(validationCandles, featureA);
  const valB = computeFeatureSeries(validationCandles, featureB);
  const valBaseReturns: number[] = [];
  const valCellBuckets = new Map<string, Array<{ idx: number; ret: number }>>();

  for (let t = 0; t < validationCandles.length - h; t++) {
    if (!hasCleanFuture(validationCandles, t, h, tfMs)) continue;
    const ra = assignBin(valA.values[t], binsA, featureA);
    const rb = assignBin(valB.values[t], binsB, featureB);
    if (ra === null || rb === null) continue;
    const rawRet =
      ((validationCandles[t + h].close - validationCandles[t].close) / validationCandles[t].close) * 100;
    const valRet = directionMode === 'magnitude' ? Math.abs(rawRet) : rawRet;
    valBaseReturns.push(valRet);
    const key = `${ra}:${rb}`;
    let list = valCellBuckets.get(key);
    if (!list) {
      list = [];
      valCellBuckets.set(key, list);
    }
    list.push({ idx: t, ret: valRet });
  }
  const valOverallMean = mean(valBaseReturns);

  const cells: InteractionCellResult[] = [];
  for (let r = 0; r < binsA.length; r++) {
    for (let c = 0; c < binsB.length; c++) {
      const key = `${r}:${c}`;
      const dList = discCellBuckets.get(key) ?? [];
      const vList = valCellBuckets.get(key) ?? [];

      const dRets = dList.map((x) => x.ret);
      const dMean = mean(dRets);
      const dDiff = dList.length > 0 ? dMean - discOverallMean : 0;
      const dNeff = computeEffectiveSampleSize(
        dList.map((x) => x.idx),
        h
      );
      const sd = sampleStd(dRets);
      const se = sd !== null && dNeff > 1 ? roundNum(sd / Math.sqrt(dNeff), 4) : null;
      const pVal = se !== null && se > 0 ? twoSidedNormalPValue(Math.abs(dDiff) / se) : null;

      const vNeff = computeEffectiveSampleSize(
        vList.map((x) => x.idx),
        h
      );
      const vDiff = vList.length > 0 ? roundNum(mean(vList.map((x) => x.ret)) - valOverallMean, 4) : null;
      const signConsistentOos =
        vDiff !== null && dList.length >= 10 && vList.length >= 8
          ? (dDiff > 0 && vDiff > 0) || (dDiff < 0 && vDiff < 0)
          : null;

      cells.push({
        rowBin: r,
        colBin: c,
        rowLabel: binsA[r].label,
        colLabel: binsB[c].label,
        nEvents: dList.length,
        nEff: dNeff,
        meanReturnPct: roundNum(dMean, 4),
        diffVsControlPct: roundNum(dDiff, 4),
        simpleSePct: se,
        simplePValueApprox: pVal,
        bhFdrQValue: null,
        valNEvents: vList.length > 0 ? vList.length : null,
        valNEff: vList.length > 0 ? vNeff : null,
        valDiffVsControlPct: vDiff,
        signConsistentOos,
        isCandidate: false,
        candidateDirection: null,
      });
    }
  }

  // Benjamini-Hochberg FDR across all tested matrix cells
  const qs = computeBhFdrQValues(cells.map((cell) => cell.simplePValueApprox));
  let candidatesCount = 0;
  for (let i = 0; i < cells.length; i++) {
    cells[i].bhFdrQValue = qs[i];
    const cell = cells[i];
    const passesCandidate =
      dataTier !== 'synthetic_test' &&
      cell.nEvents >= 25 &&
      cell.nEff >= 12 &&
      cell.bhFdrQValue !== null &&
      cell.bhFdrQValue <= 0.15 &&
      cell.signConsistentOos === true &&
      Math.abs(cell.diffVsControlPct) > 0.03;

    if (passesCandidate) {
      cell.isCandidate = true;
      cell.candidateDirection =
        directionMode === 'magnitude' ? null : cell.diffVsControlPct >= 0 ? 'long' : 'short';
      candidatesCount++;
    }
  }

  const totalTrialsCount = cells.filter((c) => c.simplePValueApprox !== null).length;
  const failureReasons: ResearchFailureReason[] = [];
  if (dataTier === 'synthetic_test') failureReasons.push('synthetic_data_only');
  if (candidatesCount === 0) failureReasons.push('high_fdr_multiple_testing');

  let decision: ResearchDecisionLabel = 'INCONCLUSIVE';
  if (dataTier === 'synthetic_test') {
    decision = 'INCONCLUSIVE';
  } else if (candidatesCount > 0) {
    decision = 'INCONCLUSIVE'; // Never auto-PASS from exploratory scan; strictly candidate hypothesis!
  } else {
    decision = 'KILL';
  }

  const bestCandidate = [...cells]
    .filter((c) => c.isCandidate)
    .sort((a, b) => Math.abs(b.diffVsControlPct) - Math.abs(a.diffVsControlPct))[0];

  const narrative: ResearchNarrative =
    candidatesCount > 0 && bestCandidate
      ? {
          headlineFa: `${candidatesCount} سلول کاندید با هم‌جهتی Discovery و Validation یافت شد (قوی‌ترین: ${bestCandidate.rowLabel} × ${bestCandidate.colLabel}).`,
          confidenceLevel: 'medium',
          confidenceLabelFa: 'کاندید اکتشافی (نیازمند آزمون مستقل)',
          strengths: [
            `در آزمون چندگانه ${totalTrialsCount} سلول با کنترل BH-FDR (q ≤ 0.15) باقی ماند.`,
            `علامت اختلاف در بازه Validation هم‌جهت با Discovery بود (Disc: ${bestCandidate.diffVsControlPct >= 0 ? '+' : ''}${bestCandidate.diffVsControlPct.toFixed(3)}% | Val: ${bestCandidate.valDiffVsControlPct !== null && bestCandidate.valDiffVsControlPct >= 0 ? '+' : ''}${bestCandidate.valDiffVsControlPct?.toFixed(3) ?? '—'}%).`,
          ],
          weaknesses: [
            'کشف خودکار در ماتریس ۲ بعدی همچنان در معرض انتخاب بیش‌ازحد (Selection Bias) است.',
            'برای اعتبار واقعی، این سلول باید به‌صورت یک فرضیه جدید روی نماد دیگری آزمایش شود.',
          ],
          recommendationFa: 'سلول منتخب را به‌عنوان فرضیه کاندید در دفتر پژوهش ثبت و روی نماد دوم راستی‌آزمایی کنید.',
        }
      : {
          headlineFa:
            dataTier === 'synthetic_test'
              ? 'ماتریس تعامل روی داده مصنوعی محاسبه شد؛ هیچ کاندید واقعی ثبت نشد.'
              : 'هیچ ترکیبی از این دو ویژگی از فیلتر BH-FDR و هم‌جهتی Validation عبور نکرد.',
          confidenceLevel: 'none',
          confidenceLabelFa: 'بدون رابطه کاندید معتبر',
          strengths: [`کنترل آزمون چندگانه روی ${totalTrialsCount} سلول مانع تولید فرضیه کاذب شد.`],
          weaknesses: ['اختلاف بازده سلول‌ها یا پس از تعدیل BH-FDR معنادار نبود یا در Validation معکوس شد.'],
          recommendationFa: 'این جفت ویژگی را در افق فعلی کنار بگذارید یا تنها با توجیه اقتصادی مشخص جفت دیگری امتحان کنید.',
        };

  return {
    familyId: 'interaction_discovery',
    banner,
    featureA,
    featureALabel: INTERACTION_FEATURE_META[featureA].labelFa,
    featureB,
    featureBLabel: INTERACTION_FEATURE_META[featureB].labelFa,
    timeframe,
    horizonBars: h,
    horizonLabel,
    dataTier,
    directionMode,
    binsA,
    binsB,
    cells,
    totalTrialsCount,
    discoveryBarsEvaluated: discoveryCandles.length,
    validationBarsEvaluated: validationCandles.length,
    blockedReason: null,
    candidatesCount,
    warnings,
    decision,
    failureReasons,
    narrative,
  };
}
