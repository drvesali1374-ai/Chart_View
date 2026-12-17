import type { BucketPerformanceStats, StrategyBacktestResult } from '../../types/strategy';

interface StrategyAnalyticsViewProps {
  result: StrategyBacktestResult;
}

function fmtUsd(val: number): string {
  const sign = val > 0 ? '+' : val < 0 ? '-' : '';
  return `${sign}$${Math.abs(val).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function fmtPct(val: number, signed = true): string {
  const sign = signed && val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2)}%`;
}

function fmtPf(pf: number): string {
  if (!Number.isFinite(pf)) return '∞';
  return pf.toFixed(2);
}

const LEVEL_SOURCE_LABELS: Record<string, string> = {
  prev_day_hl: 'سقف و کف روز قبل (UTC+3:30)',
  key_price_levels: 'سطوح مهم قیمتی (Key Levels)',
};

const AUX_POLICY_LABELS: Record<string, string> = {
  opposite_only: 'فقط سیگنال مخالف جهت معامله',
  any_signal: 'هر سیگنال معتبر کمکی',
  opposite_or_in_profit_any: 'مخالف همه‌وقت / هم‌جهت در سود',
};

function BucketRow({ bucket }: { bucket: BucketPerformanceStats }) {
  return (
    <tr className="border-t border-slate-800/70 hover:bg-slate-800/30">
      <td className="px-3 py-2 text-xs font-medium text-slate-200">{bucket.label}</td>
      <td className="px-3 py-2 text-xs font-mono-tabular text-slate-300 text-left" dir="ltr">
        {bucket.count}
      </td>
      <td className="px-3 py-2 text-xs font-mono-tabular text-emerald-400 text-left" dir="ltr">
        {bucket.wins}
      </td>
      <td className="px-3 py-2 text-xs font-mono-tabular text-rose-400 text-left" dir="ltr">
        {bucket.losses}
      </td>
      <td className="px-3 py-2 text-xs font-mono-tabular text-amber-300 text-left" dir="ltr">
        {bucket.reversed}
      </td>
      <td className="px-3 py-2 text-xs font-mono-tabular text-slate-200 text-left" dir="ltr">
        {bucket.winRate.toFixed(1)}%
      </td>
      <td
        className={`px-3 py-2 text-xs font-mono-tabular font-semibold text-left ${
          bucket.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
        }`}
        dir="ltr"
      >
        {fmtUsd(bucket.netPnl)}
      </td>
      <td className="px-3 py-2 text-xs font-mono-tabular text-slate-300 text-left" dir="ltr">
        {fmtUsd(bucket.avgPnl)}
      </td>
      <td className="px-3 py-2 text-xs font-mono-tabular text-sky-300 text-left" dir="ltr">
        {fmtPf(bucket.profitFactor)}
      </td>
    </tr>
  );
}

export function StrategyAnalyticsView({ result }: StrategyAnalyticsViewProps) {
  const s = result.summary;

  const fb = s.fakeBreakoutStats;

  return (
    <div className="space-y-4">
      {/* Section 1: Core Financial & Risk Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-slate-800 bg-[#0e1420] overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-800 bg-[#111827] text-xs font-semibold text-slate-200">
            شاخص‌های مالی و ریسک
          </div>
          <div className="divide-y divide-slate-800/70 text-xs">
            {[
              { label: 'سرمایه اولیه', val: `$${s.initialCapital.toLocaleString('en-US')}`, cls: 'text-slate-200', ltr: true },
              { label: 'سرمایه نهایی (Final Equity)', val: `$${s.finalEquity.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, cls: 'text-slate-100 font-semibold', ltr: true },
              { label: 'سود/زیان خالص', val: `${fmtUsd(s.netProfit)} (${fmtPct(s.netProfitPercent)})`, cls: s.netProfit >= 0 ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold', ltr: true },
              { label: 'سود ناخالص / زیان ناخالص', val: `+$${s.grossProfit.toFixed(2)} / -$${s.grossLoss.toFixed(2)}`, cls: 'text-slate-300', ltr: true },
              { label: 'ضریب سودآوری (Profit Factor)', val: fmtPf(s.profitFactor), cls: 'text-sky-300 font-semibold', ltr: true },
              { label: 'امید ریاضی هر معامله (Expectancy)', val: fmtUsd(s.expectancyPerTrade), cls: s.expectancyPerTrade >= 0 ? 'text-emerald-300' : 'text-rose-300', ltr: true },
              { label: 'نسبت میانگین سود به زیان (Payoff)', val: s.payoffRatio.toFixed(2), cls: 'text-slate-200', ltr: true },
              { label: 'حداکثر افت سرمایه (Max Drawdown)', val: `-$${s.maxDrawdownValue.toFixed(2)} (-${s.maxDrawdownPercent.toFixed(2)}%)`, cls: 'text-rose-400 font-semibold', ltr: true },
              { label: 'طولانی‌ترین دوره افت (کندل)', val: `${s.maxDrawdownDurationBars} کندل`, cls: 'text-slate-300', ltr: false },
              { label: 'نسبت بازده به افت سرمایه (Ret/DD)', val: s.returnOverMaxDrawdown.toFixed(2), cls: 'text-sky-300', ltr: true },
              { label: 'مجموع کارمزد پرداخت‌شده', val: `$${s.totalCommission.toFixed(2)}`, cls: 'text-amber-300', ltr: true },
              { label: 'بیشترین برد / باخت متوالی', val: `${s.maxConsecutiveWins} برد · ${s.maxConsecutiveLosses} باخت`, cls: 'text-slate-300', ltr: false },
            ].map((row) => (
              <div key={row.label} className="px-4 py-2 flex items-center justify-between gap-2">
                <span className="text-slate-400">{row.label}</span>
                <span dir={row.ltr ? 'ltr' : 'rtl'} className={`font-mono-tabular ${row.cls}`}>
                  {row.val}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Section 2: Strategy-Specific Lifecycle & Signal Funnel */}
        {fb ? (
          <div className="rounded-xl border border-slate-800 bg-[#0e1420] overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-800 bg-[#111827] text-xs font-semibold text-slate-200">
              {fb.levelSourceMode === 'key_price_levels'
                ? 'قیف شکست، بازیابی و سطوح مهم قیمتی (Fake Breakout)'
                : 'قیف شکست، بازیابی و فیلترهای Fake Breakout'}
            </div>
            <div className="divide-y divide-slate-800/70 text-xs">
              {[
                {
                  label:
                    fb.levelSourceMode === 'key_price_levels'
                      ? 'کل شکست‌های معنادار سطوح مهم قیمتی'
                      : 'کل شکست‌های معنادار سطوح روز قبل',
                  val: `${fb.totalMeaningfulBreaks} (${fb.longBreaks} کف/Long · ${fb.shortBreaks} سقف/Short)`,
                  cls: 'text-slate-100 font-semibold',
                  ltr: false,
                },
                ...(fb.levelSourceMode === 'key_price_levels'
                  ? [
                      {
                        label: 'سطوح مهم شناسایی‌شده / میانگین برخورد',
                        val: `${fb.keyLevelsDetectedCount ?? 0} سطح · ${(fb.avgKeyLevelTouches ?? 0).toFixed(1)}×`,
                        cls: 'text-amber-300 font-semibold',
                        ltr: false,
                      },
                    ]
                  : []),
                {
                  label: 'شکست‌های بازیابی‌شده به داخل سطح',
                  val: `${fb.recoveredCount} (${fb.recoveryRate.toFixed(1)}%)`,
                  cls: 'text-sky-300 font-semibold',
                  ltr: false,
                },
                {
                  label: 'منقضی‌شده بدون بازیابی / جایگزین معکوس',
                  val: `${fb.expiredBeforeRecovery} منقضی · ${fb.replacedByOpposite} جایگزین معکوس`,
                  cls: 'text-slate-300',
                  ltr: false,
                },
                {
                  label: 'ردشده توسط فیلترهای لحظه بازیابی',
                  val: `${fb.rejectedByFilters} مورد (Vol: ${fb.rejectedByVolume} · RSI: ${fb.rejectedByRsi} · HTF: ${fb.rejectedByHtf})`,
                  cls: 'text-amber-300',
                  ltr: false,
                },
                {
                  label: 'سیگنال‌های تاییدشده (نرخ تبدیل شکست)',
                  val: `${fb.signalsGenerated} سیگنال (${fb.signalConversionRate.toFixed(1)}%)`,
                  cls: 'text-emerald-400 font-semibold',
                  ltr: false,
                },
                {
                  label: 'تفکیک سیگنال بر اساس جهت',
                  val: `Long: ${fb.longSignals} · Short: ${fb.shortSignals}`,
                  cls: 'text-slate-200',
                  ltr: true,
                },
                {
                  label: 'میانگین عمق شکست (ATR / درصد)',
                  val: `${fb.avgBreakDistanceAtr.toFixed(2)}×ATR (${fb.avgBreakDistancePct.toFixed(2)}%)`,
                  cls: 'text-slate-200',
                  ltr: true,
                },
                {
                  label: 'میانگین فاصله شکست تا بازیابی',
                  val: `${fb.avgBarsToRecovery.toFixed(1)} کندل`,
                  cls: 'text-slate-300',
                  ltr: false,
                },
                {
                  label: fb.auxEnabled
                    ? 'نتیجه معاملات (TP / SL / معکوس / کمکی / باز)'
                    : 'نتیجه معاملات (TP / SL / معکوس / باز)',
                  val: fb.auxEnabled
                    ? `TP: ${fb.tpCount} · SL: ${fb.slCount} · REV: ${fb.reversedCount} · AUX: ${fb.auxExitCount ?? 0} · OPEN: ${fb.openCount}`
                    : `TP: ${fb.tpCount} · SL: ${fb.slCount} · REV: ${fb.reversedCount} · OPEN: ${fb.openCount}`,
                  cls: 'text-slate-200',
                  ltr: true,
                },
                ...(fb.multiStageEnabled
                  ? [
                      {
                        label: 'عملکرد پوزیشن‌های چندمرحله‌ای (P1 → P2 → P3)',
                        val: `P1: ${fb.p1Count ?? 0} (TP ${fb.p1TpCount ?? 0} / SL ${fb.p1SlCount ?? 0}) · P2: ${fb.p2Count ?? 0} (TP ${fb.p2TpCount ?? 0} / SL ${fb.p2SlCount ?? 0})${
                          fb.p3Enabled || (fb.p3Count ?? 0) > 0
                            ? ` · P3: ${fb.p3Count ?? 0} (TP ${fb.p3TpCount ?? 0} / SL ${fb.p3SlCount ?? 0})`
                            : ''
                        }`,
                        cls: 'text-sky-300 font-semibold',
                        ltr: true,
                      },
                    ]
                  : []),
                {
                  label: 'میانگین مدت نگهداری معامله',
                  val: `${s.avgHoldingBars.toFixed(1)} کندل`,
                  cls: 'text-slate-300',
                  ltr: false,
                },
                {
                  label: 'نرخ برد معاملات بسته‌شده (Win Rate)',
                  val: `${s.winRate.toFixed(2)}% (${s.winningTrades}/${s.totalClosedTrades})`,
                  cls: 'text-slate-100 font-semibold',
                  ltr: true,
                },
                {
                  label: 'منبع سطح و پیکربندی تشخیص',
                  val: `${fb.levelSourceMode === 'key_price_levels' ? 'KeyLevels' : 'PrevDayHL'} · ${fb.detectionMethod} · ${fb.htfSource} · ${fb.lifecycleEnabled ? 'Lifecycle' : 'Legacy'}`,
                  cls: 'text-sky-300',
                  ltr: true,
                },
              ].map((row) => (
                <div key={row.label} className="px-4 py-2 flex items-center justify-between gap-2">
                  <span className="text-slate-400">{row.label}</span>
                  <span dir={row.ltr ? 'ltr' : 'rtl'} className={`font-mono-tabular ${row.cls}`}>
                    {row.val}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-800 bg-[#0e1420] overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-800 bg-[#111827] text-xs font-semibold text-slate-200">
              کیفیت روندها و چرخه پوزیشن‌های مرحله‌ای
            </div>
            <div className="divide-y divide-slate-800/70 text-xs">
              {[
                { label: 'کل روندهای شناسایی‌شده', val: `${s.totalTrends} (${s.bullishTrends} صعودی · ${s.bearishTrends} نزولی)`, cls: 'text-slate-100 font-semibold', ltr: false },
                { label: 'میانگین طول روند (L)', val: `${s.avgTrendLengthBars.toFixed(1)} کندل`, cls: 'text-slate-200', ltr: false },
                { label: 'میانگین درصد نوسان روند (D)', val: `${s.avgTrendMovePercent.toFixed(2)}%`, cls: 'text-slate-200', ltr: true },
                { label: 'چرخه‌های موفق با حد سود (TP)', val: `${s.cyclesEndedByTp} از ${s.totalCycles} (${s.cycleSuccessRate.toFixed(1)}%)`, cls: 'text-emerald-400 font-semibold', ltr: false },
                { label: 'تفکیک موفقیت بر اساس پله', val: `P1: ${s.cyclesEndedByTpP1} · P2: ${s.cyclesEndedByTpP2} · P3: ${s.cyclesEndedByTpP3}`, cls: 'text-sky-300', ltr: true },
                { label: 'چرخه‌های باخت ۳ پله (3×SL)', val: `${s.cyclesEndedBy3Sl}`, cls: 'text-rose-400', ltr: true },
                {
                  label: `پایان با مهلت زمانی (${Number(result.params?.entryWindowMultiplier ?? 2)}×L)`,
                  val: `${s.cyclesEndedByTimeExpired}`,
                  cls: 'text-amber-300',
                  ltr: true,
                },
                { label: 'بسته‌شده با چرخه مخالف (Reversed)', val: `${s.cyclesEndedByReversal}`, cls: 'text-purple-300', ltr: true },
                { label: 'چرخه‌های باز در انتهای داده', val: `${s.cyclesOpenAtEnd}`, cls: 'text-slate-400', ltr: true },
                { label: 'میانگین مدت نگهداری معامله', val: `${s.avgHoldingBars.toFixed(1)} کندل`, cls: 'text-slate-300', ltr: false },
                { label: 'معاملات برخورد هم‌زمان TP و SL', val: `${s.ambiguousBarTradesCount}`, cls: 'text-slate-300', ltr: true },
                { label: 'نرخ برد معاملات بسته‌شده (Win Rate)', val: `${s.winRate.toFixed(2)}% (${s.winningTrades}/${s.totalClosedTrades})`, cls: 'text-slate-100 font-semibold', ltr: true },
              ].map((row) => (
                <div key={row.label} className="px-4 py-2 flex items-center justify-between gap-2">
                  <span className="text-slate-400">{row.label}</span>
                  <span dir={row.ltr ? 'ltr' : 'rtl'} className={`font-mono-tabular ${row.cls}`}>
                    {row.val}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {fb && fb.auxEnabled && (
        <div className="rounded-xl border border-cyan-500/35 bg-[#0e1420] overflow-hidden">
          <div className="px-4 py-2.5 border-b border-cyan-500/25 bg-cyan-950/20 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-cyan-200">
              تحلیل فیک بریک‌اوت کمکی (مدیریت خروج)
            </span>
            <span dir="ltr" className="font-mono-tabular text-[11px] text-cyan-300">
              TF: {fb.auxTimeframe ?? '—'} ·{' '}
              {LEVEL_SOURCE_LABELS[fb.auxLevelSourceMode ?? 'prev_day_hl']}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x md:divide-x-reverse divide-slate-800/70 text-xs">
            <div className="divide-y divide-slate-800/70">
              {[
                {
                  label: 'قانون خروج کمکی فعال',
                  val: AUX_POLICY_LABELS[fb.auxExitPolicy ?? 'opposite_only'] ?? String(fb.auxExitPolicy ?? ''),
                  cls: 'text-cyan-200 font-medium',
                  ltr: false,
                },
                {
                  label: 'کل شکست‌ها / سیگنال‌های کمکی',
                  val: `${fb.auxBreaksTotal ?? 0} شکست · ${fb.auxSignalsTotal ?? 0} سیگنال`,
                  cls: 'text-slate-100 font-semibold',
                  ltr: false,
                },
                {
                  label: 'خروج‌های کمکی اجراشده (بستن معامله باز)',
                  val: `${fb.auxExitsTriggered ?? 0} معامله`,
                  cls: 'text-cyan-300 font-semibold',
                  ltr: false,
                },
              ].map((row) => (
                <div key={row.label} className="px-4 py-2 flex items-center justify-between gap-2">
                  <span className="text-slate-400">{row.label}</span>
                  <span dir={row.ltr ? 'ltr' : 'rtl'} className={`font-mono-tabular ${row.cls}`}>
                    {row.val}
                  </span>
                </div>
              ))}
            </div>
            <div className="divide-y divide-slate-800/70">
              {[
                {
                  label: 'سیگنال کمکی بدون معامله باز',
                  val: `${fb.auxSignalsIgnoredNoOpenTrade ?? 0}`,
                  cls: 'text-slate-300',
                },
                {
                  label: 'ردشده به دلیل مغایرت قانون جهت/سود',
                  val: `${fb.auxSignalsIgnoredPolicyMismatch ?? 0}`,
                  cls: 'text-amber-300',
                },
                {
                  label: 'بسته‌شده قبلی با TP/SL · نبود کندل واقعی بعدی',
                  val: `${fb.auxSignalsIgnoredAlreadyClosed ?? 0} قبلی · ${fb.auxUnfilledInsufficientData ?? 0} نبود کندل`,
                  cls: (fb.auxUnfilledInsufficientData ?? 0) > 0 ? 'text-rose-300' : 'text-slate-300',
                },
              ].map((row) => (
                <div key={row.label} className="px-4 py-2 flex items-center justify-between gap-2">
                  <span className="text-slate-400">{row.label}</span>
                  <span className={`font-mono-tabular ${row.cls}`}>{row.val}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Section 3: Breakdown Table */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] overflow-x-auto">
        <div className="px-4 py-2.5 border-b border-slate-800 bg-[#111827] text-xs font-semibold text-slate-200">
          {fb
            ? fb.multiStageEnabled || s.byPositionSlot.p2.count > 0 || s.byPositionSlot.p3.count > 0
              ? 'تفکیک عملکرد بر اساس مرحله ورود (P1 / P2 / P3) و جهت معامله'
              : 'تفکیک عملکرد بر اساس جهت معامله (Long / Short)'
            : 'تفکیک عملکرد بر اساس پله ورود، جهت معامله و کلاس کندل تصمیم (A / B / C)'}
        </div>
        <table className="w-full text-right border-collapse min-w-[700px]">
          <thead>
            <tr className="text-[11px] text-slate-400 bg-[#0b0f17]/70">
              <th className="px-3 py-2 font-medium">دسته</th>
              <th className="px-3 py-2 font-medium text-left">تعداد</th>
              <th className="px-3 py-2 font-medium text-left">برد</th>
              <th className="px-3 py-2 font-medium text-left">باخت</th>
              <th className="px-3 py-2 font-medium text-left">معکوس</th>
              <th className="px-3 py-2 font-medium text-left">نرخ برد</th>
              <th className="px-3 py-2 font-medium text-left">سود/زیان خالص</th>
              <th className="px-3 py-2 font-medium text-left">میانگین معامله</th>
              <th className="px-3 py-2 font-medium text-left">Profit Factor</th>
            </tr>
          </thead>
          <tbody>
            {(!fb || fb.multiStageEnabled || s.byPositionSlot.p2.count > 0 || s.byPositionSlot.p3.count > 0) && (
              <>
                <BucketRow bucket={s.byPositionSlot.p1} />
                <BucketRow bucket={s.byPositionSlot.p2} />
                {(!fb || fb.p3Enabled || s.byPositionSlot.p3.count > 0) && (
                  <BucketRow bucket={s.byPositionSlot.p3} />
                )}
                <tr className="bg-slate-900/50">
                  <td colSpan={9} className="h-px p-0" />
                </tr>
              </>
            )}
            <BucketRow bucket={s.byDirection.long} />
            <BucketRow bucket={s.byDirection.short} />
            {!fb && (
              <>
                <tr className="bg-slate-900/50">
                  <td colSpan={9} className="h-px p-0" />
                </tr>
                <BucketRow bucket={s.byDecisionClass.A} />
                <BucketRow bucket={s.byDecisionClass.B} />
                <BucketRow bucket={s.byDecisionClass.C} />
              </>
            )}
          </tbody>
        </table>
      </div>

      {/* Section 4: Chronological Monthly Breakdown */}
      {s.byPeriod.length > 0 && (
        <div className="rounded-xl border border-slate-800 bg-[#0e1420] overflow-x-auto">
          <div className="px-4 py-2.5 border-b border-slate-800 bg-[#111827] text-xs font-semibold text-slate-200">
            عملکرد ماهانه در طول دوره بک‌تست
          </div>
          <table className="w-full text-right border-collapse min-w-[600px]">
            <thead>
              <tr className="text-[11px] text-slate-400 bg-[#0b0f17]/70">
                <th className="px-3 py-2 font-medium text-left">دوره (UTC)</th>
                <th className="px-3 py-2 font-medium text-left">تعداد روند/چرخه</th>
                <th className="px-3 py-2 font-medium text-left">چرخه‌های TP</th>
                <th className="px-3 py-2 font-medium text-left">معاملات</th>
                <th className="px-3 py-2 font-medium text-left">نرخ برد</th>
                <th className="px-3 py-2 font-medium text-left">سود/زیان خالص</th>
                <th className="px-3 py-2 font-medium text-left">بازده دوره</th>
                <th className="px-3 py-2 font-medium text-left">حداکثر افت</th>
                <th className="px-3 py-2 font-medium text-left">PF</th>
              </tr>
            </thead>
            <tbody>
              {s.byPeriod.map((p) => (
                <tr key={p.periodKey} className="border-t border-slate-800/70 hover:bg-slate-800/30">
                  <td className="px-3 py-2 text-xs font-mono-tabular text-slate-200 text-left" dir="ltr">
                    {p.periodKey}
                  </td>
                  <td className="px-3 py-2 text-xs font-mono-tabular text-slate-300 text-left" dir="ltr">
                    {p.cyclesCount}
                  </td>
                  <td className="px-3 py-2 text-xs font-mono-tabular text-emerald-400 text-left" dir="ltr">
                    {p.tpCyclesCount}
                  </td>
                  <td className="px-3 py-2 text-xs font-mono-tabular text-slate-300 text-left" dir="ltr">
                    {p.tradesCount}
                  </td>
                  <td className="px-3 py-2 text-xs font-mono-tabular text-slate-200 text-left" dir="ltr">
                    {p.winRate.toFixed(1)}%
                  </td>
                  <td
                    className={`px-3 py-2 text-xs font-mono-tabular font-semibold text-left ${
                      p.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                    dir="ltr"
                  >
                    {fmtUsd(p.netPnl)}
                  </td>
                  <td
                    className={`px-3 py-2 text-xs font-mono-tabular text-left ${
                      p.returnPercent >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                    dir="ltr"
                  >
                    {fmtPct(p.returnPercent)}
                  </td>
                  <td className="px-3 py-2 text-xs font-mono-tabular text-rose-400 text-left" dir="ltr">
                    -{p.maxDrawdownPercent.toFixed(2)}%
                  </td>
                  <td className="px-3 py-2 text-xs font-mono-tabular text-sky-300 text-left" dir="ltr">
                    {fmtPf(p.profitFactor)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
