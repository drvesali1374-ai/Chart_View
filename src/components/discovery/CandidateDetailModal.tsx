import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CandlestickChart,
  CheckCircle2,
  Code2,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Sliders,
  Sparkles,
  X,
} from 'lucide-react';
import type { StrategyOverlayDataset, TimeframeId } from '../../types/market';
import type {
  CandidateMetrics,
  ParetoCandidateSummary,
  PromotedStrategy,
  StrategyCandidate,
} from '../../types/discovery';
import {
  evaluateCandidateHoldoutRemote,
  evaluateDiscoveryCandidateRemote,
  fetchCandidateOverlayRemote,
  fetchDiscoveryCandidateDetail,
  optimizeCandidateTpSlRemote,
  promoteCandidateRemote,
} from '../../services/api';
import { ARCHETYPE_LABELS_FA } from '../../core/discovery/generator';
import { BlockReturnsBarChart, EquityDrawdownSvgChart } from './DiscoveryCharts';

interface Props {
  candidateId: string;
  onClose: () => void;
  onUpdated: (cand: StrategyCandidate) => void;
  onPromoted: (promoted?: PromotedStrategy) => void;
  onOpenPromotedInStrategy?: (promoted: PromotedStrategy) => void;
  onOpenOverlayOnChart: (payload: {
    datasetId: string;
    timeframe: TimeframeId;
    overlay: StrategyOverlayDataset;
  }) => void;
}

const STATUS_BADGE: Record<StrategyCandidate['status'], { label: string; cls: string }> = {
  draft: { label: 'پیشنویس', cls: 'bg-slate-700/60 text-slate-200 border-slate-600' },
  testing: { label: 'در حال آزمون', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/35' },
  validated: { label: 'اعتبارسنجی‌شده', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' },
  needs_more_testing: { label: 'نیازمند آزمایش بیشتر', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/35' },
  rejected: { label: 'ردشده', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/35' },
  promoted: { label: 'تأیید و افزوده‌شده', cls: 'bg-violet-500/20 text-violet-200 border-violet-500/40' },
};

function MetricCard({ label, val, sub, tone }: { label: string; val: string; sub?: string; tone?: 'pos' | 'neg' | 'neutral' }) {
  const color =
    tone === 'pos' ? 'text-emerald-300' : tone === 'neg' ? 'text-rose-300' : 'text-slate-100';
  return (
    <div className="rounded-lg border border-slate-800/90 bg-slate-950/60 px-3 py-2">
      <div className="text-[11px] text-slate-400">{label}</div>
      <div className={`text-sm font-semibold font-mono mt-0.5 ${color}`}>
        <bdi dir="ltr">{val}</bdi>
      </div>
      {sub && <div className="text-[10px] text-slate-500 mt-0.5">{sub}</div>}
    </div>
  );
}

export function CandidateDetailModal({
  candidateId,
  onClose,
  onUpdated,
  onPromoted,
  onOpenPromotedInStrategy,
  onOpenOverlayOnChart,
}: Props) {
  const [candidate, setCandidate] = useState<StrategyCandidate | null>(null);
  const [explanation, setExplanation] = useState<{
    regimeLabel: string;
    noTradeText: string;
    longSetupText?: string;
    shortSetupText?: string;
    longEntryText: string;
    shortEntryText: string;
    longExitText: string;
    shortExitText: string;
    sizingText: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [showRawJson, setShowRawJson] = useState(false);
  const [activeSplit, setActiveSplit] = useState<'discovery' | 'validation' | 'holdout'>('discovery');
  const [confirmPromoteOverride, setConfirmPromoteOverride] = useState(false);
  const [confirmHoldout, setConfirmHoldout] = useState(false);
  const [paretoWinners, setParetoWinners] = useState<ParetoCandidateSummary[] | null>(null);
  const [lastPromoted, setLastPromoted] = useState<PromotedStrategy | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void fetchDiscoveryCandidateDetail(candidateId)
      .then((res) => {
        if (cancelled) return;
        setCandidate(res.candidate);
        setExplanation(res.explanationFa);
        if (res.candidate.validationMetrics && !res.candidate.validationMetrics.blockedReason) {
          setActiveSplit('discovery');
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'خطا در بارگذاری جزئیات');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [candidateId]);

  const handleReevaluate = async () => {
    if (!candidate) return;
    setBusy('eval');
    setError(null);
    setMessage(null);
    try {
      const updated = await evaluateDiscoveryCandidateRemote(candidate.id);
      setCandidate(updated);
      onUpdated(updated);
      setMessage('اعتبارسنجی مجدد با موفقیت انجام شد (Frozen Holdout دست‌نخورده باقی ماند).');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در اعتبارسنجی مجدد');
    } finally {
      setBusy(null);
    }
  };

  const handleOpenOnChart = async () => {
    if (!candidate) return;
    setBusy('overlay');
    setError(null);
    try {
      const seg = activeSplit === 'validation' ? 'validation' : 'discovery';
      const res = await fetchCandidateOverlayRemote(candidate.id, seg);
      onOpenOverlayOnChart(res);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در نمایش روی نمودار');
    } finally {
      setBusy(null);
    }
  };

  const handlePromote = async () => {
    if (!candidate) return;
    const isVal = candidate.status === 'validated' || candidate.status === 'promoted';
    if (!isVal && !confirmPromoteOverride) {
      setConfirmPromoteOverride(true);
      return;
    }
    setBusy('promote');
    setError(null);
    setMessage(null);
    try {
      const prom = await promoteCandidateRemote(candidate.id, {
        name: candidate.name,
        allowOverride: !isVal,
      });
      const refreshed = { ...candidate, status: 'promoted' as const };
      setCandidate(refreshed);
      setLastPromoted(prom);
      onUpdated(refreshed);
      onPromoted(prom);
      setConfirmPromoteOverride(false);
      setMessage('این استراتژی با موفقیت به فهرست استراتژی‌های مستقل و بخش Strategy & Backtest اضافه شد (بدون تغییر در Trend Staged و Fake Breakout).');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تأیید استراتژی');
    } finally {
      setBusy(null);
    }
  };

  const handleOptimizeTpSl = async () => {
    if (!candidate) return;
    setBusy('pareto');
    setError(null);
    setMessage(null);
    try {
      const res = await optimizeCandidateTpSlRemote(candidate.id, true);
      setParetoWinners(res.paretoWinners);
      if (res.newCandidate) {
        onUpdated(res.newCandidate);
        setMessage('بهینه‌سازی مستقل TP/SL (ATR و درصدی ثابت) روی Discovery انجام شد و کاندید بهینه‌شده متعادل نیز ذخیره گردید.');
      } else {
        setMessage('بهینه‌سازی مستقل TP/SL (ATR و درصدی ثابت) روی Discovery تکمیل شد.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بهینه‌سازی TP/SL');
    } finally {
      setBusy(null);
    }
  };

  const handleRunHoldout = async () => {
    if (!candidate) return;
    if (!confirmHoldout) {
      setConfirmHoldout(true);
      return;
    }
    setBusy('holdout');
    setError(null);
    setMessage(null);
    try {
      const updated = await evaluateCandidateHoldoutRemote(candidate.id);
      setCandidate(updated);
      onUpdated(updated);
      setActiveSplit('holdout');
      setConfirmHoldout(false);
      setMessage('ارزیابی نهایی یک‌باره Holdout اجرا و در تاریخچه ممیزی قفل شد.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در اجرای Holdout');
      setConfirmHoldout(false);
    } finally {
      setBusy(null);
    }
  };

  const metrics: CandidateMetrics | null = candidate
    ? activeSplit === 'validation'
      ? candidate.validationMetrics
      : activeSplit === 'holdout'
        ? candidate.holdoutMetrics
        : candidate.discoveryMetrics
    : null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="بازرسی جزئیات کاندید استراتژی"
    >
      <div className="w-full max-w-5xl max-h-[92vh] flex flex-col rounded-xl border border-slate-700/80 bg-[#0e1420] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-800 bg-slate-950/60">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-bold text-slate-100 truncate">
                {candidate?.name ?? 'در حال بارگذاری...'}
              </h2>
              {candidate && (
                <span className={`px-2 py-0.5 text-[11px] rounded border ${STATUS_BADGE[candidate.status].cls}`}>
                  {STATUS_BADGE[candidate.status].label}
                </span>
              )}
              {candidate && (
                <span className="px-2 py-0.5 text-[11px] rounded bg-slate-800 text-slate-300">
                  نسل {candidate.generation} · {ARCHETYPE_LABELS_FA[candidate.rootArchetype]}
                </span>
              )}
            </div>
            {candidate && (
              <p className="text-xs text-slate-400 mt-1 truncate">
                <bdi dir="ltr">{candidate.id}</bdi> · {candidate.datasetId} · <bdi dir="ltr">{candidate.timeframe}</bdi> · نوع داده: {candidate.dataTier}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="بستن پنجره جزئیات"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {loading && <div className="text-sm text-slate-400 py-8 text-center">در حال بارگذاری اطلاعات کاندید...</div>}

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
          {message && (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{message}</span>
            </div>
          )}

          {candidate && !loading && (
            <>
              {/* Action bar */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handleOpenOnChart()}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <CandlestickChart className="w-3.5 h-3.5" />
                  نمایش معاملات روی نمودار قیمت
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handleReevaluate()}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${busy === 'eval' ? 'animate-spin' : ''}`} />
                  اعتبارسنجی مجدد
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handleOptimizeTpSl()}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Sparkles className={`w-3.5 h-3.5 ${busy === 'pareto' ? 'animate-pulse' : ''}`} />
                  {busy === 'pareto' ? 'در حال جستجوی پارتو TP/SL...' : 'بهینه‌سازی مستقل TP/SL (پارتو)'}
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handlePromote()}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg bg-violet-500 hover:bg-violet-400 text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {confirmPromoteOverride
                    ? 'تأیید نهایی افزودن دستی (Override)'
                    : candidate.status === 'promoted'
                      ? 'ثبت مجدد به‌عنوان استراتژی مستقل'
                      : 'تأیید و افزودن به استراتژی‌های مستقل'}
                </button>
                {lastPromoted && onOpenPromotedInStrategy && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenPromotedInStrategy(lastPromoted);
                      onClose();
                    }}
                    className="px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center gap-1.5 cursor-pointer"
                  >
                    <Sliders className="w-3.5 h-3.5" />
                    باز کردن در Strategy & Backtest
                  </button>
                )}
                {candidate.status === 'validated' && !candidate.holdoutMetrics && (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleRunHoldout()}
                    className="px-3 py-1.5 text-xs font-medium rounded-lg border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <ShieldOff className="w-3.5 h-3.5" />
                    {confirmHoldout ? 'تأیید مصرف یک‌باره Holdout؟' : 'ارزیابی نهایی Holdout (یک‌بار)'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowRawJson((v) => !v)}
                  className="mr-auto px-2.5 py-1.5 text-xs rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 flex items-center gap-1 cursor-pointer"
                >
                  <Code2 className="w-3.5 h-3.5" />
                  {showRawJson ? 'نمایش خوانای فارسی' : 'مشاهده Blueprint JSON'}
                </button>
              </div>

              {/* Independent TP/SL Pareto Options (Discovery + 1x Validation) */}
              {paretoWinners && paretoWinners.length > 0 && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3.5 space-y-2.5">
                  <div className="text-xs font-bold text-emerald-200 flex items-center gap-2">
                    <Sparkles className="w-4 h-4" />
                    ۳ گزینه پارتوی بهینه‌سازی مستقل TP/SL (مقایسه ATR و درصدی ثابت روی Discovery + راستی‌آزمایی Validation)
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                    {paretoWinners.map((pw) => (
                      <div key={pw.optionId} className="rounded-lg border border-slate-800 bg-slate-950/75 p-2.5 space-y-1.5 text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-100">{pw.labelFa}</span>
                          <span dir="ltr" className="font-mono text-slate-400">Plateau {pw.plateauRobustnessPct}%</span>
                        </div>
                        <div className="text-[10.5px] text-emerald-300/90 leading-snug">
                          L: {pw.longExitSummary} | S: {pw.shortExitSummary}
                        </div>
                        <div className="grid grid-cols-2 gap-1.5 pt-1">
                          <div className="rounded bg-slate-900/80 p-1.5">
                            <div className="text-slate-400 text-[10px]">Discovery</div>
                            <div dir="ltr" className={`font-mono font-semibold ${pw.discoveryReturnPct >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                              {pw.discoveryReturnPct >= 0 ? '+' : ''}{pw.discoveryReturnPct}% · WR {pw.discoveryWinRatePct}%
                            </div>
                            <div dir="ltr" className="font-mono text-[10px] text-slate-400">
                              PF {pw.discoveryProfitFactor} · DD -{pw.discoveryMaxDrawdownPct}%
                            </div>
                          </div>
                          <div className="rounded bg-slate-900/80 p-1.5">
                            <div className="text-slate-400 text-[10px]">Validation</div>
                            {pw.validationReturnPct !== null ? (
                              <>
                                <div dir="ltr" className={`font-mono font-semibold ${pw.validationReturnPct >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                                  {pw.validationReturnPct >= 0 ? '+' : ''}{pw.validationReturnPct}% · WR {pw.validationWinRatePct ?? 0}%
                                </div>
                                <div dir="ltr" className="font-mono text-[10px] text-slate-400">
                                  PF {pw.validationProfitFactor ?? 0} · DD -{pw.validationMaxDrawdownPct ?? 0}%
                                </div>
                              </>
                            ) : (
                              <div className="text-slate-500">—</div>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Status rationale & lineage */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3 space-y-1.5">
                  <div className="text-xs font-semibold text-slate-200">فرضیه و دلیل خلق / جهش</div>
                  <p className="text-xs text-slate-300 leading-relaxed">{candidate.hypothesis}</p>
                  <p className="text-[11px] text-slate-400">دلیل: {candidate.rationale}</p>
                  <div className="text-[11px] text-violet-300 pt-1">
                    تغییر نسبت به والد: <bdi dir="ltr">{candidate.diffSummary || 'معماری پایه'}</bdi>
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3 space-y-1.5">
                  <div className="text-xs font-semibold text-slate-200">دلایل حکم ارزیابی (امتیاز: {candidate.score})</div>
                  <ul className="space-y-1 text-xs text-slate-300 list-disc list-inside">
                    {candidate.statusReasons.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* Split selector for metrics */}
              <div className="flex items-center gap-2 border-b border-slate-800 pb-2">
                {(['discovery', 'validation', 'holdout'] as const).map((seg) => {
                  const available =
                    seg === 'discovery'
                      ? Boolean(candidate.discoveryMetrics)
                      : seg === 'validation'
                        ? Boolean(candidate.validationMetrics)
                        : Boolean(candidate.holdoutMetrics);
                  const lbl =
                    seg === 'discovery'
                      ? 'داده اکتشاف (Discovery)'
                      : seg === 'validation'
                        ? 'اعتبارسنجی خارج از نمونه (Validation)'
                        : 'Holdout نهایی (قفل‌شده)';
                  return (
                    <button
                      key={seg}
                      type="button"
                      disabled={!available}
                      onClick={() => setActiveSplit(seg)}
                      className={`px-3 py-1 text-xs rounded-lg border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                        activeSplit === seg
                          ? 'border-sky-500/50 bg-sky-500/15 text-sky-300 font-medium'
                          : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {lbl}
                    </button>
                  );
                })}
              </div>

              {/* Metrics + Equity chart */}
              {metrics && !metrics.blockedReason ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5">
                    <MetricCard
                      label="بازده خالص پس از هزینه"
                      val={`${metrics.netReturnPct >= 0 ? '+' : ''}${metrics.netReturnPct}%`}
                      tone={metrics.netReturnPct > 0 ? 'pos' : 'neg'}
                    />
                    <MetricCard
                      label="Profit Factor"
                      val={String(metrics.profitFactor)}
                      tone={metrics.profitFactor >= 1.15 ? 'pos' : metrics.profitFactor < 1 ? 'neg' : 'neutral'}
                    />
                    <MetricCard
                      label="امیدریاضی (R)"
                      val={`${metrics.expectancyR >= 0 ? '+' : ''}${metrics.expectancyR}R`}
                      tone={metrics.expectancyR > 0 ? 'pos' : 'neg'}
                    />
                    <MetricCard
                      label="حداکثر افت سرمایه"
                      val={`-${metrics.maxDrawdownPct}%`}
                      tone={metrics.maxDrawdownPct <= 15 ? 'neutral' : 'neg'}
                    />
                    <MetricCard
                      label="تعداد معاملات / نرخ برد"
                      val={`${metrics.tradeCount} / ${metrics.winRatePct}%`}
                      sub={`سهم کارمزد: ${metrics.feeDragPctOfGross}%`}
                    />
                    <MetricCard
                      label="پایداری بلوک‌ها / R²"
                      val={`${metrics.blockStabilityPct}% / ${metrics.equityQualityR2}`}
                    />
                  </div>

                  <EquityDrawdownSvgChart curve={metrics.equityCurve} initialCapital={metrics.initialCapital} />

                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                    {/* Block stability */}
                    <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                      <div className="text-xs font-semibold text-slate-200 mb-2">بازده در ۴ بلوک زمانی</div>
                      <BlockReturnsBarChart blocks={metrics.blockReturnsPct} />
                    </div>
                    {/* Long vs Short */}
                    <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3 space-y-2">
                      <div className="text-xs font-semibold text-slate-200">تفکیک Long / Short</div>
                      <div className="text-xs flex justify-between text-slate-300 border-b border-slate-800/70 pb-1.5">
                        <span>Long ({metrics.longStats.tradeCount} معامله)</span>
                        <span className={metrics.longStats.netProfitPct >= 0 ? 'text-emerald-300 font-mono' : 'text-rose-300 font-mono'}>
                          <bdi dir="ltr">{metrics.longStats.netProfitPct}% (PF={metrics.longStats.profitFactor})</bdi>
                        </span>
                      </div>
                      <div className="text-xs flex justify-between text-slate-300">
                        <span>Short ({metrics.shortStats.tradeCount} معامله)</span>
                        <span className={metrics.shortStats.netProfitPct >= 0 ? 'text-emerald-300 font-mono' : 'text-rose-300 font-mono'}>
                          <bdi dir="ltr">{metrics.shortStats.netProfitPct}% (PF={metrics.shortStats.profitFactor})</bdi>
                        </span>
                      </div>
                      {metrics.paramSensitivity && (
                        <div className="pt-2 border-t border-slate-800/70 text-[11px] text-slate-400">
                          مقاومت پارامتری همسایگی:{' '}
                          <span className={metrics.paramSensitivity.fragile ? 'text-rose-300 font-semibold' : 'text-emerald-300 font-semibold'}>
                            {metrics.paramSensitivity.robustnessPct}% ({metrics.paramSensitivity.profitableVariants}/{metrics.paramSensitivity.testedVariants})
                          </span>
                        </div>
                      )}
                    </div>
                    {/* Cost stress */}
                    <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3 space-y-1.5">
                      <div className="text-xs font-semibold text-slate-200">آزمون فشار کارمزد و اسلیپیج</div>
                      {metrics.costStress.map((cs) => (
                        <div key={cs.multiplier} className="text-xs flex justify-between text-slate-300">
                          <span>
                            هزینه {cs.multiplier}×{' '}
                            <span dir="ltr" className="font-mono">
                              ({cs.feeBpsPerSide}+{cs.slippageBpsPerSide} bps)
                            </span>
                          </span>
                          <span className={cs.netReturnPct >= 0 ? 'text-emerald-300 font-mono' : 'text-rose-300 font-mono'}>
                            <bdi dir="ltr">{cs.netReturnPct}% (PF={cs.profitFactor})</bdi>
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                  {metrics?.blockedReason ?? 'داده‌ای برای این بخش ثبت نشده است.'}
                </div>
              )}

              {/* Strategy Rules or JSON */}
              <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3.5 space-y-2.5">
                <div className="text-xs font-semibold text-slate-200">
                  {showRawJson ? 'طرحواره امن StrategySpec (JSON)' : 'توضیح خوانای قواعد ورود، خروج و ریسک'}
                </div>
                {showRawJson ? (
                  <pre dir="ltr" className="text-[11px] font-mono text-slate-300 bg-slate-950 p-3 rounded border border-slate-800 overflow-x-auto max-h-64">
                    {JSON.stringify(candidate.spec, null, 2)}
                  </pre>
                ) : explanation ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
                    {explanation.longSetupText && (
                      <div className="rounded bg-slate-900/70 p-2.5 border border-slate-800/80">
                        <span className="text-emerald-300 font-semibold block mb-1">ستاپ زمینه‌ساز Long:</span>
                        <span className="text-slate-300 leading-relaxed">{explanation.longSetupText}</span>
                      </div>
                    )}
                    {explanation.shortSetupText && (
                      <div className="rounded bg-slate-900/70 p-2.5 border border-slate-800/80">
                        <span className="text-rose-300 font-semibold block mb-1">ستاپ زمینه‌ساز Short:</span>
                        <span className="text-slate-300 leading-relaxed">{explanation.shortSetupText}</span>
                      </div>
                    )}
                    <div className="rounded bg-slate-900/70 p-2.5 border border-slate-800/80">
                      <span className="text-emerald-400 font-semibold block mb-1">ماشه ورود خرید (Long Trigger):</span>
                      <span className="text-slate-300 leading-relaxed">{explanation.longEntryText}</span>
                    </div>
                    <div className="rounded bg-slate-900/70 p-2.5 border border-slate-800/80">
                      <span className="text-rose-400 font-semibold block mb-1">ماشه ورود فروش (Short Trigger):</span>
                      <span className="text-slate-300 leading-relaxed">{explanation.shortEntryText}</span>
                    </div>
                    <div className="rounded bg-slate-900/70 p-2.5 border border-slate-800/80">
                      <span className="text-sky-400 font-semibold block mb-1">مدیریت خروج Long:</span>
                      <span className="text-slate-300">{explanation.longExitText}</span>
                    </div>
                    <div className="rounded bg-slate-900/70 p-2.5 border border-slate-800/80">
                      <span className="text-sky-400 font-semibold block mb-1">مدیریت خروج Short:</span>
                      <span className="text-slate-300">{explanation.shortExitText}</span>
                    </div>
                    <div className="rounded bg-slate-900/70 p-2.5 border border-slate-800/80">
                      <span className="text-amber-400 font-semibold block mb-1">رژیم و فیلتر عدم معامله:</span>
                      <span className="text-slate-300">
                        {explanation.regimeLabel} | {explanation.noTradeText}
                      </span>
                    </div>
                    <div className="rounded bg-slate-900/70 p-2.5 border border-slate-800/80">
                      <span className="text-violet-400 font-semibold block mb-1">مدیریت سرمایه و ریسک:</span>
                      <span className="text-slate-300">{explanation.sizingText}</span>
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Weakness Diagnosis */}
              {candidate.diagnosis && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3 space-y-1.5">
                    <div className="text-xs font-semibold text-emerald-300">نقاط قوت تشخیص‌داده‌شده</div>
                    {candidate.diagnosis.strengths.length === 0 ? (
                      <p className="text-xs text-slate-400">نقطه قوت بارزی ثبت نشده است.</p>
                    ) : (
                      <ul className="text-xs text-slate-300 space-y-1 list-disc list-inside">
                        {candidate.diagnosis.strengths.map((s, i) => (
                          <li key={i}>{s}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div className="rounded-lg border border-rose-500/25 bg-rose-500/5 p-3 space-y-1.5">
                    <div className="text-xs font-semibold text-rose-300">نقاط ضعف و پیشنهاد جهش</div>
                    {candidate.diagnosis.weaknesses.length === 0 ? (
                      <p className="text-xs text-slate-400">ضعف ساختاری عمده‌ای شناسایی نشد.</p>
                    ) : (
                      <ul className="text-xs text-slate-300 space-y-1.5">
                        {candidate.diagnosis.weaknesses.map((w, i) => (
                          <li key={i} className="border-b border-slate-800/50 pb-1 last:border-b-0">
                            <span className="font-semibold text-rose-200">{w.label}:</span> {w.evidence}
                            <div className="text-[11px] text-amber-300/90 mt-0.5">← {w.suggestedMutation}</div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}

              {/* Cross-Dataset Results */}
              {candidate.crossDatasetResults.length > 0 && (
                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <div className="text-xs font-semibold text-slate-200 mb-2">راستی‌آزمایی میان‌نمادی (Cross-Dataset)</div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="text-slate-400 border-b border-slate-800">
                        <tr>
                          <th className="py-1.5 text-right">نماد</th>
                          <th className="py-1.5 text-right">تایم‌فریم</th>
                          <th className="py-1.5 text-right">معاملات</th>
                          <th className="py-1.5 text-right">بازده</th>
                          <th className="py-1.5 text-right">PF</th>
                          <th className="py-1.5 text-right">نتیجه</th>
                        </tr>
                      </thead>
                      <tbody>
                        {candidate.crossDatasetResults.map((x) => (
                          <tr key={x.datasetId} className="border-b border-slate-800/50 last:border-b-0">
                            <td className="py-1.5 font-mono">{x.symbol}</td>
                            <td className="py-1.5 font-mono">{x.timeframe}</td>
                            <td className="py-1.5 font-mono">{x.tradeCount}</td>
                            <td className={`py-1.5 font-mono ${x.netReturnPct >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                              <bdi dir="ltr">{x.netReturnPct}%</bdi>
                            </td>
                            <td className="py-1.5 font-mono">{x.profitFactor}</td>
                            <td className="py-1.5">
                              {x.blockedReason ? (
                                <span className="text-amber-300">مسدود</span>
                              ) : x.passed ? (
                                <span className="text-emerald-300">موفق</span>
                              ) : (
                                <span className="text-rose-300">ضعیف</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Trades Sample Table */}
              {metrics && metrics.tradesSample.length > 0 && (
                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <div className="text-xs font-semibold text-slate-200 mb-2">
                    نمونه معاملات ثبت‌شده ({metrics.tradesSample.length} از {metrics.tradeCount})
                  </div>
                  <div className="overflow-x-auto max-h-56">
                    <table className="w-full text-[11px]">
                      <thead className="text-slate-400 border-b border-slate-800 sticky top-0 bg-slate-950">
                        <tr>
                          <th className="py-1.5 px-2 text-right">جهت</th>
                          <th className="py-1.5 px-2 text-right">ورود</th>
                          <th className="py-1.5 px-2 text-right">خروج</th>
                          <th className="py-1.5 px-2 text-right">دلیل خروج</th>
                          <th className="py-1.5 px-2 text-right">کندل</th>
                          <th className="py-1.5 px-2 text-right">بازده روی سرمایه</th>
                          <th className="py-1.5 px-2 text-right">R</th>
                        </tr>
                      </thead>
                      <tbody>
                        {metrics.tradesSample.slice(0, 40).map((t) => (
                          <tr key={t.id} className="border-b border-slate-800/40 last:border-b-0">
                            <td className={`py-1 px-2 font-semibold ${t.direction === 'long' ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {t.direction === 'long' ? 'Long' : 'Short'}
                            </td>
                            <td className="py-1 px-2 font-mono">{t.entryPrice.toFixed(2)}</td>
                            <td className="py-1 px-2 font-mono">{t.exitPrice.toFixed(2)}</td>
                            <td className="py-1 px-2 font-mono text-slate-300">{t.exitReason}</td>
                            <td className="py-1 px-2 font-mono">{t.holdingBars}</td>
                            <td className={`py-1 px-2 font-mono ${t.netReturnPctOnEquity >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                              <bdi dir="ltr">{t.netReturnPctOnEquity.toFixed(2)}%</bdi>
                            </td>
                            <td className="py-1 px-2 font-mono">
                              <bdi dir="ltr">{t.rMultiple !== null ? t.rMultiple.toFixed(2) : '—'}</bdi>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
