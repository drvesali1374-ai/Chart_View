import { useMemo, useState } from 'react';
import { Globe2, Play } from 'lucide-react';
import type {
  AdaptiveRunResult,
  AdaptiveSystemConfig,
  MultiSymbolValidationEntry,
} from '../../types/adaptive';
import { runAdaptiveMultiSymbolRemote, type DatasetWithCompat } from '../../services/api';

interface AdaptiveOverviewTabProps {
  run: AdaptiveRunResult | null;
  datasets: DatasetWithCompat[];
  config: AdaptiveSystemConfig;
}

export function AdaptiveOverviewTab({ run, datasets, config }: AdaptiveOverviewTabProps) {
  const [selectedMultiIds, setSelectedMultiIds] = useState<string[]>(() =>
    datasets.slice(0, 3).map((d) => d.id)
  );
  const [multiEntries, setMultiEntries] = useState<MultiSymbolValidationEntry[]>([]);
  const [multiLoading, setMultiLoading] = useState(false);
  const [multiError, setMultiError] = useState<string | null>(null);

  const equitySvg = useMemo(() => {
    if (!run || run.portfolioEquityCurve.length < 2) return null;
    const pts = run.portfolioEquityCurve;
    const step = Math.max(1, Math.floor(pts.length / 180));
    const sampled = pts.filter((_, idx) => idx % step === 0 || idx === pts.length - 1);

    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of sampled) {
      minY = Math.min(minY, p.equity, p.equalWeightEquity);
      maxY = Math.max(maxY, p.equity, p.equalWeightEquity);
    }
    const pad = Math.max(50, (maxY - minY) * 0.08);
    minY -= pad;
    maxY += pad;

    const w = 680;
    const h = 210;
    const toX = (i: number) => (i / Math.max(1, sampled.length - 1)) * w;
    const toY = (v: number) => h - ((v - minY) / Math.max(1e-6, maxY - minY)) * (h - 24) - 12;

    const hybridPath = sampled
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(p.equity).toFixed(1)}`)
      .join(' ');
    const equalPath = sampled
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(p.equalWeightEquity).toFixed(1)}`)
      .join(' ');

    return { w, h, hybridPath, equalPath, minY, maxY };
  }, [run]);

  const handleRunMultiSymbol = async () => {
    if (selectedMultiIds.length === 0) return;
    setMultiLoading(true);
    setMultiError(null);
    try {
      const res = await runAdaptiveMultiSymbolRemote({
        datasetIds: selectedMultiIds,
        config,
      });
      setMultiEntries(res);
    } catch (err) {
      setMultiError(err instanceof Error ? err.message : 'خطا در ارزیابی چندنمادی');
    } finally {
      setMultiLoading(false);
    }
  };

  if (!run) {
    return (
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-8 text-center text-sm text-slate-400">
        هنوز اجرایی برای نمایش وجود ندارد. از نوار بالا یک دیتاست انتخاب کنید و دکمه «اجرای تحلیل تطبیقی» را بزنید.
      </div>
    );
  }

  const s = run.summary;
  const healthGain = Number(
    (s.portfolioMetrics.netReturnPct - s.withoutHealthMetrics.netReturnPct).toFixed(2)
  );
  const ddDiff = Number(
    (s.withoutHealthMetrics.maxDrawdownPct - s.portfolioMetrics.maxDrawdownPct).toFixed(2)
  );

  return (
    <div className="space-y-4">
      {/* KPI Summary Grid (Clean single-elevation flat dark cards) */}
      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-3">
        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-3">
          <div className="text-[11px] text-slate-400">بازده خالص پورتفولیو</div>
          <div
            dir="ltr"
            className={`mt-1 text-lg font-mono-tabular font-bold ${
              s.portfolioMetrics.netReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {s.portfolioMetrics.netReturnPct >= 0 ? '+' : ''}
            {s.portfolioMetrics.netReturnPct}%
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 font-mono-tabular">
            Sharpe {s.portfolioMetrics.sharpeRatio} · PF {s.portfolioMetrics.profitFactor}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-3">
          <div className="text-[11px] text-slate-400">حداکثر افت سرمایه (Max DD)</div>
          <div dir="ltr" className="mt-1 text-lg font-mono-tabular font-bold text-amber-300">
            -{s.portfolioMetrics.maxDrawdownPct}%
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 font-mono-tabular">
            Return/DD: {s.portfolioMetrics.returnOverMaxDd}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-3">
          <div className="text-[11px] text-slate-400">مقایسه با وزن برابر ثابت</div>
          <div
            dir="ltr"
            className={`mt-1 text-lg font-mono-tabular font-bold ${
              s.portfolioMetrics.netReturnPct - s.equalWeightMetrics.netReturnPct >= 0
                ? 'text-sky-300'
                : 'text-rose-400'
            }`}
          >
            {(s.portfolioMetrics.netReturnPct - s.equalWeightMetrics.netReturnPct) >= 0 ? '+' : ''}
            {(s.portfolioMetrics.netReturnPct - s.equalWeightMetrics.netReturnPct).toFixed(2)}%
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 font-mono-tabular">
            Equal: {s.equalWeightMetrics.netReturnPct}% (DD -{s.equalWeightMetrics.maxDrawdownPct}%)
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-3">
          <div className="text-[11px] text-slate-400">اثر ابلیشن Health Monitor</div>
          <div
            dir="ltr"
            className={`mt-1 text-lg font-mono-tabular font-bold ${
              healthGain >= 0 || ddDiff >= 0 ? 'text-emerald-400' : 'text-amber-300'
            }`}
          >
            {healthGain >= 0 ? '+' : ''}
            {healthGain}%
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 font-mono-tabular">
            کاهش DD: {ddDiff >= 0 ? `+${ddDiff}%` : `${ddDiff}%`}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-3">
          <div className="text-[11px] text-slate-400">دقت هشدار زودهنگام (Ensemble)</div>
          <div dir="ltr" className="mt-1 text-lg font-mono-tabular font-bold text-slate-100">
            F1 {s.bestDetectorF1} · AUC {s.bestDetectorPrAuc}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 font-mono-tabular">
            {s.warningAlertsCount} هشدار · {s.regimeShiftsCount} تغییر رژیم
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-3">
          <div className="text-[11px] text-slate-400">میانگین نقدینگی و گردش</div>
          <div dir="ltr" className="mt-1 text-lg font-mono-tabular font-bold text-slate-100">
            Cash {s.portfolioMetrics.avgCashPct}%
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 font-mono-tabular">
            Turnover {s.portfolioMetrics.avgTurnoverPctPerDay}%/d · هزینه {s.portfolioMetrics.totalTurnoverCostPct}%
          </div>
        </div>
      </div>

      {/* Equity Curve Comparison SVG */}
      {equitySvg && (
        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                منحنی سرمایه واقعی پورتفولیو تطبیقی در برابر خط پایه وزن برابر
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                شبیه‌سازی مشترک سرمایه با احتساب کارمزد معاملات، اسلیپیج، هزینه جابجایی وزن (Turnover) و Risk Governor
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs">
              <span className="inline-flex items-center gap-1.5 text-sky-300">
                <span className="w-3 h-0.5 bg-sky-400 inline-block" /> روتر منتخب ({s.portfolioMetrics.netReturnPct}%)
              </span>
              <span className="inline-flex items-center gap-1.5 text-slate-400">
                <span className="w-3 h-0.5 bg-slate-500 inline-block border-t border-dashed border-slate-400" /> وزن ثابت برابر ({s.equalWeightMetrics.netReturnPct}%)
              </span>
            </div>
          </div>

          <svg viewBox={`0 0 ${equitySvg.w} ${equitySvg.h}`} className="w-full h-52 overflow-visible">
            <line x1={0} y1={equitySvg.h - 12} x2={equitySvg.w} y2={equitySvg.h - 12} stroke="#1e293b" strokeWidth={1} />
            <line x1={0} y1={12} x2={equitySvg.w} y2={12} stroke="#1e293b" strokeWidth={1} strokeDasharray="3 3" />
            <path d={equitySvg.equalPath} fill="none" stroke="#64748b" strokeWidth={1.6} strokeDasharray="5 4" />
            <path d={equitySvg.hybridPath} fill="none" stroke="#38bdf8" strokeWidth={2.2} />
          </svg>
        </div>
      )}

      {/* Full Benchmark Table (7 Allocation Methods + Ablation + Standalone Strategies) */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-100">
            جدول بنچمارک جامع: روتر تطبیقی، روش‌های رقیب تخصیص، ابلیشن سلامت و استراتژی‌های مستقل
          </h3>
          <span className="text-xs text-slate-400 font-mono-tabular">
            {run.dataQuality.symbol} · {run.dataQuality.timeframe} · {run.summary.barsAnalyzed} کندل بسته
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead className="bg-slate-900/80 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-2.5 px-3 font-medium">مدل / استراتژی</th>
                <th className="py-2.5 px-3 font-medium">نوع</th>
                <th className="py-2.5 px-3 font-medium">بازده %</th>
                <th className="py-2.5 px-3 font-medium">PF</th>
                <th className="py-2.5 px-3 font-medium">WR %</th>
                <th className="py-2.5 px-3 font-medium">امیدریاضی R</th>
                <th className="py-2.5 px-3 font-medium">Sharpe</th>
                <th className="py-2.5 px-3 font-medium">Max DD %</th>
                <th className="py-2.5 px-3 font-medium">Return/DD</th>
                <th className="py-2.5 px-3 font-medium">گردش %/روز</th>
                <th className="py-2.5 px-3 font-medium">مواجهه %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {run.benchmarkComparisons.map((row) => {
                const isSelected = row.kind === 'proposed_router';
                const isAblation = row.kind === 'ablation';
                return (
                  <tr
                    key={row.id}
                    className={
                      isSelected
                        ? 'bg-sky-500/10 text-slate-100 font-medium'
                        : isAblation
                          ? 'bg-amber-500/5 text-slate-200'
                          : 'hover:bg-slate-900/50 text-slate-300'
                    }
                  >
                    <td className="py-2 px-3 whitespace-nowrap">{row.labelFa}</td>
                    <td className="py-2 px-3 whitespace-nowrap text-[11px] text-slate-400">
                      {row.kind === 'proposed_router'
                        ? 'منتخب'
                        : row.kind === 'ablation'
                          ? 'ابلیشن'
                          : row.kind === 'baseline_allocator'
                            ? 'تخصیص رقیب'
                            : 'تک‌استراتژی'}
                    </td>
                    <td
                      dir="ltr"
                      className={`py-2 px-3 font-mono-tabular ${
                        row.netReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {row.netReturnPct >= 0 ? '+' : ''}
                      {row.netReturnPct}%
                    </td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">{row.profitFactor}</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">{row.winRatePct}%</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">{row.expectancyR}</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">{row.sharpeRatio}</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular text-amber-300">-{row.maxDrawdownPct}%</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">{row.returnOverMaxDd}</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular text-slate-400">{row.avgTurnoverPctPerDay}%</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular text-slate-400">{row.avgExposurePct}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Strategy PnL Contribution + Pairwise Correlation Matrix */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4">
          <h3 className="text-sm font-semibold text-slate-100 mb-3">
            سهم هر استراتژی از بازده کل پورتفولیو
          </h3>
          <div className="space-y-2.5">
            {run.strategyPool.map((m) => {
              const contrib = run.summary.portfolioMetrics.pnlContributionByStrategy?.[m.strategyId] ?? 0;
              return (
                <div key={m.strategyId} className="flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0 truncate text-slate-200">{m.strategyName}</div>
                  <div className="flex items-center gap-3 shrink-0">
                    <div className="w-36 h-2 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full ${contrib >= 0 ? 'bg-emerald-500' : 'bg-rose-500'}`}
                        style={{ width: `${Math.min(100, Math.abs(contrib) * 5)}%` }}
                      />
                    </div>
                    <span
                      dir="ltr"
                      className={`w-16 text-left font-mono-tabular ${
                        contrib >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {contrib >= 0 ? '+' : ''}
                      {contrib}%
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 overflow-x-auto">
          <h3 className="text-sm font-semibold text-slate-100 mb-3">
            ماتریس همبستگی بازده استراتژی‌های سایه (کاهش تمرکز هم‌جهت)
          </h3>
          <table className="w-full text-[11px] text-right">
            <thead>
              <tr className="text-slate-400 border-b border-slate-800">
                <th className="py-1.5 px-2">استراتژی</th>
                {run.strategyPool.map((m) => (
                  <th key={m.strategyId} className="py-1.5 px-2 font-mono-tabular truncate max-w-[90px]">
                    {m.strategyId.replace('adaptive_', '').replace('_v1', '')}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {run.strategyPool.map((rMeta) => (
                <tr key={rMeta.strategyId}>
                  <td className="py-1.5 px-2 text-slate-300 font-mono-tabular">
                    {rMeta.strategyId.replace('adaptive_', '').replace('_v1', '')}
                  </td>
                  {run.strategyPool.map((cMeta) => {
                    const corr = run.strategyReturnCorrelation[rMeta.strategyId]?.[cMeta.strategyId] ?? 0;
                    return (
                      <td
                        key={cMeta.strategyId}
                        dir="ltr"
                        className={`py-1.5 px-2 font-mono-tabular ${
                          rMeta.strategyId === cMeta.strategyId
                            ? 'text-slate-500'
                            : Math.abs(corr) >= 0.55
                              ? 'text-amber-300 font-semibold'
                              : 'text-slate-300'
                        }`}
                      >
                        {corr.toFixed(2)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Multi-Symbol & Multi-Market Validation Runner */}
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Globe2 className="w-4 h-4 text-sky-400" />
              <span>اعتبارسنجی هم‌زمان روی چند نماد و تایم‌فریم (بدون دست‌زدن به Holdout)</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              اطمینان از اینکه معماری فقط روی یک نماد یا یک شرایط خاص عمل نمی‌کند
            </p>
          </div>
          <button
            type="button"
            disabled={multiLoading || selectedMultiIds.length === 0}
            onClick={() => void handleRunMultiSymbol()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-xs font-semibold text-slate-950 whitespace-nowrap cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{multiLoading ? 'در حال ارزیابی...' : 'اجرای اعتبارسنجی چندنمادی'}</span>
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
          {datasets.map((ds) => {
            const active = selectedMultiIds.includes(ds.id);
            return (
              <button
                key={ds.id}
                type="button"
                onClick={() =>
                  setSelectedMultiIds((prev) =>
                    prev.includes(ds.id) ? prev.filter((x) => x !== ds.id) : [...prev, ds.id]
                  )
                }
                className={`px-2.5 py-1 rounded-md border text-xs font-mono-tabular whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-sky-500/20 border-sky-500/50 text-sky-300'
                    : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {ds.symbol} ({ds.baseTimeframe})
              </button>
            );
          })}
        </div>

        {multiError && <div className="text-xs text-rose-400">{multiError}</div>}

        {multiEntries.length > 0 && (
          <div className="overflow-x-auto border border-slate-800 rounded-lg">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-900/90 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2 px-3">نماد / تایم‌فریم</th>
                  <th className="py-2 px-3">سطح داده</th>
                  <th className="py-2 px-3">تعداد کندل</th>
                  <th className="py-2 px-3">بازده روتر</th>
                  <th className="py-2 px-3">Sharpe</th>
                  <th className="py-2 px-3">Max DD</th>
                  <th className="py-2 px-3">Equal Weight</th>
                  <th className="py-2 px-3">بهترین مستقل</th>
                  <th className="py-2 px-3">EW F1</th>
                  <th className="py-2 px-3">تأخیر EW</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {multiEntries.map((e) => (
                  <tr key={e.datasetId} className="text-slate-200">
                    <td className="py-2 px-3 font-mono-tabular">{e.symbol} ({e.timeframe})</td>
                    <td className="py-2 px-3 text-[11px] text-slate-400">{e.dataTier}</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">{e.barsCount}</td>
                    <td dir="ltr" className={`py-2 px-3 font-mono-tabular ${e.hybridReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {e.hybridReturnPct >= 0 ? '+' : ''}{e.hybridReturnPct}%
                    </td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">{e.hybridSharpe}</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular text-amber-300">-{e.hybridMaxDdPct}%</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">{e.equalWeightReturnPct}%</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">{e.bestStandaloneReturnPct}%</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">{e.ewBestF1}</td>
                    <td dir="ltr" className="py-2 px-3 font-mono-tabular">{e.ewMeanDelayBars ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
