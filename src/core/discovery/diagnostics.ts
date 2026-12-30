import type {
  CandidateDiagnosis,
  CandidateMetrics,
  CrossDatasetCandidateEntry,
  WeaknessCode,
} from '../../types/discovery';

export function diagnoseCandidate(input: {
  discovery: CandidateMetrics;
  validation?: CandidateMetrics | null;
  crossDataset?: CrossDatasetCandidateEntry[];
}): CandidateDiagnosis {
  const { discovery, validation } = input;
  const crossDataset = input.crossDataset ?? [];
  const strengths: string[] = [];
  const weaknesses: CandidateDiagnosis['weaknesses'] = [];

  const addWeak = (
    code: WeaknessCode,
    severity: 'low' | 'medium' | 'high',
    label: string,
    evidence: string,
    suggestedMutation: string
  ) => {
    weaknesses.push({ code, severity, label, evidence, suggestedMutation });
  };

  if (discovery.blockedReason) {
    addWeak(
      'blocked_missing_orderflow',
      'high',
      'مسدود به دلیل نبود داده بومی سفارش',
      discovery.blockedReason,
      'حذف ویژگی‌های orderflow یا اجرا روی داده Binance Futures با coverage کامل.'
    );
    return {
      strengths: [],
      weaknesses,
      summary: 'کاندید به دلیل کمبود فیلدهای بومی مسدود شد (جایگزینی با CLV انجام نمی‌شود).',
      recommendedAction: 'abandon',
    };
  }

  // Strengths
  if (discovery.profitFactor >= 1.25 && discovery.netReturnPct > 0) {
    strengths.push(`بازده مثبت و Profit Factor قابل‌قبول (${discovery.profitFactor}) در Discovery.`);
  }
  if (discovery.expectancyR >= 0.08 && discovery.winRatePct >= 48) {
    strengths.push(`ترکیب سالم وین‌ریت (${discovery.winRatePct}%) و امیدریاضی (+${discovery.expectancyR}R).`);
  } else if (discovery.expectancyR >= 0.1) {
    strengths.push(`امیدریاضی مثبت قوی به ازای هر واحد ریسک (+${discovery.expectancyR}R).`);
  }
  if (discovery.blockStabilityPct >= 75) {
    strengths.push(`پایداری زمانی مناسب (${discovery.blockStabilityPct}% بلوک‌های زمانی سودآور).`);
  }
  if (discovery.maxDrawdownPct <= 10 && discovery.tradeCount >= 15) {
    strengths.push(`کنترل مناسب افت سرمایه (حداکثر DD برابر ${discovery.maxDrawdownPct}%).`);
  }
  const cost2x = discovery.costStress.find((c) => c.multiplier === 2);
  if (cost2x && cost2x.netReturnPct > 0) {
    strengths.push(`مقاوم در برابر ۲ برابر شدن کارمزد و اسلیپیج (${cost2x.netReturnPct}%).`);
  }
  if (validation && !validation.blockedReason && validation.netReturnPct > 0 && validation.profitFactor >= 1.08) {
    strengths.push(`تأیید جهت و سودآوری در داده خارج از نمونه Validation (${validation.netReturnPct}%).`);
  }

  // Weaknesses
  if (discovery.dataTier === 'synthetic_test') {
    addWeak(
      'synthetic_data_only',
      'high',
      'مجموعه داده مصنوعی',
      'این آزمایش روی داده Simulator انجام شده و نمی‌تواند مبنای تصمیم واقعی باشد.',
      'اجرا روی داده واقعی Binance/Bybit.'
    );
  }

  if (discovery.tradeCount < 15) {
    addWeak(
      'insufficient_trades',
      'high',
      'کمبود تعداد معاملات',
      `تنها ${discovery.tradeCount} معامله ثبت شده است (حداقل مطلوب ۱۵+).`,
      'شل‌کردن آستانه‌های ورود، افزایش پنجره Setup یا حذف فیلترهای هم‌زمان اضافی.'
    );
  }

  if (discovery.expectancyR < 0 && discovery.tradeCount >= 10) {
    addWeak(
      'negative_expectancy',
      'high',
      'امیدریاضی منفی پس از هزینه',
      `امیدریاضی برابر ${discovery.expectancyR}R، وین‌ریت ${discovery.winRatePct}% و بازده خالص ${discovery.netReturnPct}%.`,
      'افزودن فیلتر روان‌شناسی ضدتعقیب (FOMO)، بررسی فضای باز HTF یا تغییر روش TP/SL.'
    );
  }

  if (discovery.feeDragPctOfGross > 35 || (cost2x && discovery.netReturnPct > 0 && cost2x.netReturnPct < -1.5)) {
    addWeak(
      'fee_wipeout',
      'high',
      'حساسیت شدید به کارمزد و اسلیپیج',
      `سهم هزینه از سود/زیان ناخالص ${discovery.feeDragPctOfGross}% (در هزینه ۲× بازده: ${cost2x?.netReturnPct ?? '—'}%).`,
      'افزایش TP/SL بر حسب ATR، افزودن کول‌داون بیشتر یا کاهش معاملات فرکانس‌بالا.'
    );
  }

  if (discovery.maxDrawdownPct > 18) {
    addWeak(
      'high_drawdown',
      'high',
      'افت سرمایه بالا',
      `حداکثر Drawdown به ${discovery.maxDrawdownPct}% رسیده است.`,
      'تبدیل سایزینگ به ATR-Risk ثابت و افزودن Breakeven / Trailing Stop.'
    );
  }

  // Long vs Short asymmetry
  if (discovery.longStats.tradeCount >= 6 && discovery.shortStats.tradeCount >= 6) {
    if (discovery.longStats.netProfitPct < -2 && discovery.shortStats.netProfitPct > 1) {
      addWeak(
        'long_underperforming',
        'medium',
        'عملکرد ضعیف سمت خرید (Long)',
        `Long: ${discovery.longStats.netProfitPct}% (PF=${discovery.longStats.profitFactor}) در برابر Short: ${discovery.shortStats.netProfitPct}%`,
        'محدود کردن به Short-Only یا بازطراحی TP/SL سمت Long.'
      );
    } else if (discovery.shortStats.netProfitPct < -2 && discovery.longStats.netProfitPct > 1) {
      addWeak(
        'short_underperforming',
        'medium',
        'عملکرد ضعیف سمت فروش (Short)',
        `Short: ${discovery.shortStats.netProfitPct}% (PF=${discovery.shortStats.profitFactor}) در برابر Long: ${discovery.longStats.netProfitPct}%`,
        'محدود کردن به Long-Only یا بازطراحی TP/SL سمت Short.'
      );
    }
  }

  // Regime losses
  const lowReg = discovery.regimeStats.find((r) => r.regime === 'low_vol');
  const highReg = discovery.regimeStats.find((r) => r.regime === 'high_vol');
  if (lowReg && lowReg.tradeCount >= 5 && lowReg.netProfitPct < -2.0) {
    addWeak(
      'low_vol_drag',
      'medium',
      'زیان در رژیم نوسان پایین',
      `در نوسان پایین ${lowReg.netProfitPct}% بازده (${lowReg.tradeCount} معامله).`,
      'اعمال گیت رژیم mid_or_high_vol یا فیلتر عدم معامله atrPercentile پایین.'
    );
  }
  if (highReg && highReg.tradeCount >= 5 && highReg.netProfitPct < -2.5) {
    addWeak(
      'high_vol_drag',
      'medium',
      'زیان در رژیم نوسان شدید',
      `در نوسان بالا ${highReg.netProfitPct}% بازده (${highReg.tradeCount} معامله).`,
      'افزودن فیلتر عدم معامله برای atrPercentile > 0.85 یا گشادتر کردن SL بر حسب ATR.'
    );
  }

  // Losing UTC session
  const worstSession = [...discovery.sessionStats]
    .filter((s) => s.tradeCount >= 5)
    .sort((a, b) => a.netProfitPct - b.netProfitPct)[0];
  if (worstSession && worstSession.netProfitPct < -3.0) {
    addWeak(
      'losing_session',
      'low',
      `افت عملکرد در سشن UTC ${worstSession.session}`,
      `${worstSession.netProfitPct}% بازده در ${worstSession.tradeCount} معامله.`,
      'افزودن فیلتر ساعتی یا بررسی حساسیت به نقدینگی سشن.'
    );
  }

  // Tight SL whipsaw
  const slCount = discovery.tradesSample.filter((t) => t.exitReason === 'sl').length;
  const timeStopCount = discovery.tradesSample.filter((t) => t.exitReason === 'time_stop').length;
  if (discovery.tradesSample.length >= 10 && slCount / discovery.tradesSample.length > 0.62 && discovery.avgHoldingBars < 5) {
    addWeak(
      'tight_sl_whipsaw',
      'medium',
      'خروج سریع با حد ضرر (Whipsaw)',
      `${Math.round((slCount / discovery.tradesSample.length) * 100)}% معاملات با میانگین نگهداری ${discovery.avgHoldingBars} کندل SL شده‌اند.`,
      'افزایش ضریب SL، فعال‌سازی Breakeven و چک فضای حرکت HTF.'
    );
  }
  if (discovery.tradesSample.length >= 10 && timeStopCount / discovery.tradesSample.length > 0.55) {
    addWeak(
      'exit_drag_time_stop',
      'low',
      'تعداد بالای خروج زمانی (Time Stop)',
      `${Math.round((timeStopCount / discovery.tradesSample.length) * 100)}% معاملات با Time Stop بسته شده‌اند.`,
      'فعال‌سازی Partial TP، کاهش ضریب TP یا افزایش maxHoldBars.'
    );
  }

  if (discovery.blockStabilityPct < 50 && discovery.tradeCount >= 15) {
    addWeak(
      'block_instability',
      'medium',
      'ناپایداری در طول زمان',
      `تنها ${discovery.blockStabilityPct}% بلوک‌های زمانی مثبت بوده‌اند.`,
      'فعال‌سازی سیاست تطبیقی روند/رنج یا فیلتر روان‌شناسی جمعیت.'
    );
  }

  if (discovery.paramSensitivity?.fragile) {
    addWeak(
      'parameter_fragility',
      'high',
      'شکنندگی پارامتری (احتمال Overfit)',
      `تنها ${discovery.paramSensitivity.robustnessPct}% از همسایگی‌های پارامتری سودآور باقی مانده‌اند.`,
      'ساده‌سازی شروط ورود و بررسی ثبات پلاتو در TP/SL.'
    );
  }

  if (
    validation &&
    !validation.blockedReason &&
    validation.tradeCount >= 8 &&
    discovery.netReturnPct > 1 &&
    validation.netReturnPct < -1
  ) {
    addWeak(
      'oos_degradation',
      'high',
      'افت شدید در Validation (خارج از نمونه)',
      `Discovery: +${discovery.netReturnPct}% در برابر Validation: ${validation.netReturnPct}%.`,
      'ساده‌سازی منطق، کاهش بیش‌برازش یا تغییر فرضیه اصلی.'
    );
  }

  const crossEval = crossDataset.filter((c) => !c.blockedReason && c.tradeCount >= 5);
  if (crossEval.length > 0 && crossEval.every((c) => c.netReturnPct < -0.5)) {
    addWeak(
      'cross_dataset_fail',
      'medium',
      'عدم تعمیم به نمادهای دیگر',
      `در تمامی ${crossEval.length} نماد کمکی بازده منفی ثبت شد.`,
      'آزمایش منطق عمومی‌تر یا سطوح ساختاری HTF.'
    );
  }

  const highCount = weaknesses.filter((w) => w.severity === 'high').length;
  let recommendedAction: CandidateDiagnosis['recommendedAction'] = 'evolve';
  if (
    highCount === 0 &&
    discovery.tradeCount >= 15 &&
    discovery.netReturnPct > 0 &&
    validation &&
    !validation.blockedReason &&
    validation.netReturnPct > 0
  ) {
    recommendedAction = 'promote_candidate';
  } else if (discovery.netReturnPct < -6 || (discovery.profitFactor < 0.72 && discovery.tradeCount >= 20)) {
    recommendedAction = 'abandon';
  } else if (discovery.tradeCount < 12) {
    recommendedAction = 'needs_more_data';
  }

  const summary =
    weaknesses.length === 0
      ? 'عملکرد متوازن و بدون ضعف عمده در آزمایش فعلی.'
      : `مهم‌ترین ضعف تشخیص‌داده‌شده: ${weaknesses[0].label} (${weaknesses[0].suggestedMutation})`;

  return { strengths, weaknesses, summary, recommendedAction };
}
