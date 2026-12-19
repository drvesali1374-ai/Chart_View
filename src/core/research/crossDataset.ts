import type {
  CrossDatasetEntry,
  CrossDatasetResult,
  ResearchDecisionLabel,
  ResearchEventFamilyId,
  ResearchFailureReason,
  ResearchNarrative,
} from '../../types/research';

export function summarizeCrossDatasetResults(params: {
  sourceFamilyId: ResearchEventFamilyId;
  familyLabel: string;
  targetGroupId: string;
  targetGroupLabel: string;
  splitSegment: 'discovery' | 'validation';
  entries: CrossDatasetEntry[];
}): CrossDatasetResult {
  const { sourceFamilyId, familyLabel, targetGroupId, targetGroupLabel, splitSegment, entries } = params;
  const evaluated = entries.filter((e) => e.decision !== 'BLOCKED' && e.nEvents > 0);
  const blockedCount = entries.filter((e) => e.decision === 'BLOCKED').length;
  const passedCount = evaluated.filter((e) => e.decision === 'PASS').length;
  const positiveCount = evaluated.filter((e) => e.diffVsControlPct > 0).length;
  const negativeCount = evaluated.filter((e) => e.diffVsControlPct < 0).length;
  const totalNEff = evaluated.reduce((a, b) => a + b.nEff, 0);

  const dominantCount = Math.max(positiveCount, negativeCount);
  const signAgreementPct =
    evaluated.length > 0 ? Number(((dominantCount / evaluated.length) * 100).toFixed(1)) : 0;
  const meanDiffVsControlPct =
    evaluated.length > 0
      ? Number((evaluated.reduce((a, b) => a + b.diffVsControlPct, 0) / evaluated.length).toFixed(4))
      : 0;

  const warnings: string[] = [];
  if (entries.some((e) => e.dataTier === 'synthetic_test')) {
    warnings.push('یک یا چند مجموعه داده مصنوعی (Simulator) هستند و نمی‌توانند برای اعتبارسنجی واقعی به‌کار روند.');
  }
  if (blockedCount > 0) {
    warnings.push(`${blockedCount} مجموعه داده به‌دلیل نبود فیلد بومی سفارش مسدود شدند.`);
  }
  if (evaluated.length < 2) {
    warnings.push('برای راستی‌آزمایی واقعی میان نمادها حداقل ۲ مجموعه داده واقعی لازم است.');
  }

  const failureReasons: ResearchFailureReason[] = [];
  const hasRealCount = evaluated.filter((e) => e.dataTier !== 'synthetic_test').length;
  if (hasRealCount < 2) failureReasons.push('insufficient_n');
  if (evaluated.length >= 2 && signAgreementPct < 75) failureReasons.push('mixed_cross_dataset_sign');
  if (entries.some((e) => e.dataTier === 'synthetic_test')) failureReasons.push('synthetic_data_only');

  let decision: ResearchDecisionLabel = 'INCONCLUSIVE';
  if (hasRealCount < 2) {
    decision = 'INCONCLUSIVE';
  } else if (positiveCount === evaluated.length && passedCount >= Math.ceil(evaluated.length / 2) && meanDiffVsControlPct > 0) {
    decision = 'PASS';
  } else if (meanDiffVsControlPct <= 0 || signAgreementPct < 60) {
    decision = 'KILL';
  } else {
    decision = 'INCONCLUSIVE';
  }

  const narrative: ResearchNarrative =
    decision === 'PASS'
      ? {
          headlineFa: `یافته در تمام ${evaluated.length} مجموعه داده واقعی هم‌جهت و مثبت بود.`,
          confidenceLevel: hasRealCount >= 3 ? 'high' : 'medium',
          confidenceLabelFa: hasRealCount >= 3 ? 'تأیید میان‌نمادی قوی' : 'هم‌جهت در ۲ نماد',
          strengths: [
            `هم‌جهتی علامت بین نمادها ${signAgreementPct}% است (میانگین Δ: +${meanDiffVsControlPct.toFixed(3)}%).`,
            `مجموع حجم نمونه مؤثر میان‌نمادی: N_eff = ${totalNEff}.`,
          ],
          weaknesses: blockedCount > 0 ? [`${blockedCount} نماد فاقد داده بومی کامل بودند.`] : [],
          recommendationFa: 'این یافته نامزد خوبی برای بررسی دقیق‌تر روی Validation یا تست تشخیصی R7-A است.',
        }
      : decision === 'KILL'
      ? {
          headlineFa: 'علامت یا جهت اثر در نمادهای مختلف یکدست نبود.',
          confidenceLevel: 'none',
          confidenceLabelFa: 'ناسازگاری میان‌نمادی',
          strengths: [],
          weaknesses: [
            `از ${evaluated.length} نماد بررسی‌شده، ${positiveCount} مثبت و ${negativeCount} منفی بودند (هم‌جهتی ${signAgreementPct}%).`,
            `میانگین اختلاف با کنترل: ${meanDiffVsControlPct >= 0 ? '+' : ''}${meanDiffVsControlPct.toFixed(3)}%.`,
          ],
          recommendationFa: 'از تعمیم دادن این الگو به کل بازار خودداری کنید؛ احتمالاً ویژه یک نماد یا تصادفی است.',
        }
      : {
          headlineFa: 'داده واقعی کافی برای نتیجه‌گیری قطعی میان‌نمادی در دسترس نیست.',
          confidenceLevel: 'low',
          confidenceLabelFa: 'ناکافی / نامشخص',
          strengths: evaluated.length > 0 ? [`هم‌جهتی اولیه روی نمادهای بررسی‌شده: ${signAgreementPct}%.`] : [],
          weaknesses: warnings.length > 0 ? warnings : ['تعداد نمادهای واقعی کافی نیست.'],
          recommendationFa: 'حداقل ۲ یا ۳ نماد واقعی Binance Futures (مثلاً BTCUSDT، ETHUSDT، SOLUSDT) اضافه و دوباره بررسی کنید.',
        };

  return {
    familyId: 'cross_dataset_validation',
    sourceFamilyId,
    familyLabel,
    targetGroupId,
    targetGroupLabel,
    splitSegment,
    entries,
    evaluatedCount: evaluated.length,
    positiveCount,
    negativeCount,
    passedCount,
    blockedCount,
    signAgreementPct,
    meanDiffVsControlPct,
    totalNEff,
    decision,
    failureReasons: [...new Set(failureReasons)],
    warnings,
    narrative,
  };
}
