import { useMemo } from 'react';
import type {
  AdaptiveRunResult,
  RiskGovernorConfig,
  RouterConfig,
  RouterMethodId,
} from '../../types/adaptive';
import { ROUTER_METHOD_LABELS_FA } from '../../core/adaptive/defaults';

interface RouterAllocationTabProps {
  run: AdaptiveRunResult | null;
  routerConfig: RouterConfig;
  riskGovernor: RiskGovernorConfig;
  onChangeRouterConfig: (next: RouterConfig) => void;
  onChangeRiskGovernor: (next: RiskGovernorConfig) => void;
}

const STRATEGY_COLORS = ['#38bdf8', '#10b981', '#f59e0b', '#a855f7', '#ec4899', '#14b8a6'];

export function RouterAllocationTab({
  run,
  routerConfig,
  riskGovernor,
  onChangeRouterConfig,
  onChangeRiskGovernor,
}: RouterAllocationTabProps) {
  const stackedSvg = useMemo(() => {
    if (!run || run.routerSeries.length < 2 || run.strategyPool.length === 0) return null;
    const pts = run.routerSeries;
    const step = Math.max(1, Math.floor(pts.length / 160));
    const sampled = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
    const w = 680;
    const h = 190;
    const sids = run.strategyPool.map((m) => m.strategyId);

    const cumBottom = new Array<number>(sampled.length).fill(0);
    const paths = sids.map((sid, sIdx) => {
      const topPts: Array<{ x: number; y: number }> = [];
      const botPts: Array<{ x: number; y: number }> = [];
      for (let i = 0; i < sampled.length; i++) {
        const x = (i / Math.max(1, sampled.length - 1)) * w;
        const wgt = Math.max(0, sampled[i].weights[sid] ?? 0);
        const low = cumBottom[i];
        const high = Math.min(1.2, low + wgt);
        cumBottom[i] = high;
        topPts.push({ x, y: h - high * (h - 14) - 6 });
        botPts.push({ x, y: h - low * (h - 14) - 6 });
      }
      const d = [
        ...topPts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`),
        ...botPts.reverse().map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`),
        'Z',
      ].join(' ');
      return {
        sid,
        name: run.strategyPool[sIdx].strategyName,
        color: STRATEGY_COLORS[sIdx % STRATEGY_COLORS.length],
        d,
      };
    });

    return { w, h, paths };
  }, [run]);

  const latestRouter = run?.routerSeries[run.routerSeries.length - 1] ?? null;

  return (
    <div className="space-y-4">
      {/* Stacked Area Weight Transition Chart */}
      {stackedSvg && (
        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                تکامل نرم وزن استراتژی‌ها در طول زمان (Stacked Area Allocation)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                فضای تیره بالای نمودار سهم نقدینگی دفاعی (Cash Reserve) در زمان افزایش ابهام گذار را نشان می‌دهد
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px]">
              {stackedSvg.paths.map((p) => (
                <span key={p.sid} className="inline-flex items-center gap-1.5 text-slate-200">
                  <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ backgroundColor: p.color }} />
                  {p.name}
                </span>
              ))}
            </div>
          </div>

          <svg viewBox={`0 0 ${stackedSvg.w} ${stackedSvg.h}`} className="w-full h-48 bg-[#0b0f17] rounded-lg border border-slate-800/70">
            {stackedSvg.paths.map((p) => (
              <path key={p.sid} d={p.d} fill={p.color} fillOpacity={0.78} />
            ))}
          </svg>
        </div>
      )}

      {/* Current Allocation Breakdown */}
      {run && latestRouter && (
        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-100">
              تخصیص نهایی روتر و دلایل تصمیم‌گیری
            </h3>
            <div className="flex items-center gap-3 text-xs font-mono-tabular text-slate-300">
              <span>نقدینگی: {(latestRouter.cashWeight * 100).toFixed(1)}%</span>
              <span>مواجهه ناخالص: {latestRouter.grossExposurePct}%</span>
              <span>مصرف بودجه ریسک: {latestRouter.riskUtilizationPct}%</span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
            {run.strategyPool.map((m, idx) => {
              const wPct = (latestRouter.weights[m.strategyId] ?? 0) * 100;
              const edgeR = latestRouter.expectedEdgeByStrategy[m.strategyId] ?? 0;
              const hMult = latestRouter.healthMultiplierByStrategy[m.strategyId] ?? 1;
              const regAff = latestRouter.regimeContributionByStrategy[m.strategyId] ?? 0;
              return (
                <div key={m.strategyId} className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-100 truncate">{m.strategyName}</span>
                    <span
                      dir="ltr"
                      className="text-sm font-mono-tabular font-bold"
                      style={{ color: STRATEGY_COLORS[idx % STRATEGY_COLORS.length] }}
                    >
                      {wPct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-slate-400 truncate">{m.archetypeLabelFa}</div>
                  <div className="mt-2 grid grid-cols-3 gap-1 text-[11px] font-mono-tabular text-slate-300">
                    <span>Edge {edgeR.toFixed(2)}R</span>
                    <span>Reg {(regAff * 100).toFixed(0)}%</span>
                    <span>Health {Math.round(hMult * 100)}%</span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#0b0f17] px-3 py-2 text-xs text-slate-300">
            <span className="text-slate-400 ml-2">توضیح آخرین تصمیم:</span>
            {latestRouter.reasonForAllocationChangeFa}
          </div>
        </div>
      )}

      {/* Router & RiskGovernor Tunable Parameters */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
          <h3 className="text-sm font-semibold text-slate-100">تنظیمات روتر تخصیص استراتژی</h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            <label className="space-y-1 col-span-2 sm:col-span-3">
              <span className="block text-slate-400">روش تخصیص اصلی (Router Method)</span>
              <select
                value={routerConfig.method}
                onChange={(e) => onChangeRouterConfig({ ...routerConfig, method: e.target.value as RouterMethodId })}
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-slate-100"
              >
                {(Object.keys(ROUTER_METHOD_LABELS_FA) as RouterMethodId[]).map((m) => (
                  <option key={m} value={m}>
                    {ROUTER_METHOD_LABELS_FA[m]}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">نرمی تغییر (EMA Alpha)</span>
              <input
                type="number"
                step={0.04}
                value={routerConfig.allocationSmoothingAlpha}
                onChange={(e) =>
                  onChangeRouterConfig({ ...routerConfig, allocationSmoothingAlpha: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">دوره تعدیل (کندل)</span>
              <input
                type="number"
                step={1}
                value={routerConfig.rebalanceEveryBars}
                onChange={(e) =>
                  onChangeRouterConfig({ ...routerConfig, rebalanceEveryBars: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">باند هیسترزیس (%)</span>
              <input
                type="number"
                step={0.5}
                value={routerConfig.minRebalanceDeltaPct}
                onChange={(e) =>
                  onChangeRouterConfig({ ...routerConfig, minRebalanceDeltaPct: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">حساسیت به گذار</span>
              <input
                type="number"
                step={0.05}
                value={routerConfig.transitionSensitivity}
                onChange={(e) =>
                  onChangeRouterConfig({ ...routerConfig, transitionSensitivity: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">جریمه همبستگی</span>
              <input
                type="number"
                step={0.05}
                value={routerConfig.correlationPenalty}
                onChange={(e) =>
                  onChangeRouterConfig({ ...routerConfig, correlationPenalty: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">حداقل نقدینگی (Cash)</span>
              <input
                type="number"
                step={0.02}
                value={routerConfig.minCashReservePct}
                onChange={(e) =>
                  onChangeRouterConfig({ ...routerConfig, minCashReservePct: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-4 space-y-3">
          <h3 className="text-sm font-semibold text-slate-100">حاکمیت ریسک پورتفولیو (Risk Governor)</h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            <label className="space-y-1">
              <span className="block text-slate-400">سقف مواجهه کل (%)</span>
              <input
                type="number"
                step={5}
                value={riskGovernor.maxPortfolioExposurePct}
                onChange={(e) =>
                  onChangeRiskGovernor({ ...riskGovernor, maxPortfolioExposurePct: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">سقف یک استراتژی (%)</span>
              <input
                type="number"
                step={5}
                value={riskGovernor.maxSingleStrategyExposurePct}
                onChange={(e) =>
                  onChangeRiskGovernor({ ...riskGovernor, maxSingleStrategyExposurePct: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">حداکثر اهرم مجاز</span>
              <input
                type="number"
                step={0.1}
                value={riskGovernor.maxLeverage}
                onChange={(e) =>
                  onChangeRiskGovernor({ ...riskGovernor, maxLeverage: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">محدودیت DD نرم (%)</span>
              <input
                type="number"
                step={1}
                value={riskGovernor.maxPortfolioDrawdownPct}
                onChange={(e) =>
                  onChangeRiskGovernor({ ...riskGovernor, maxPortfolioDrawdownPct: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">توقف اضطراری DD (%)</span>
              <input
                type="number"
                step={1}
                value={riskGovernor.hardStopDrawdownPct}
                onChange={(e) =>
                  onChangeRiskGovernor({ ...riskGovernor, hardStopDrawdownPct: Number(e.target.value) })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 font-mono-tabular text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-slate-400">حل تضاد هم‌زمان</span>
              <select
                value={riskGovernor.conflictResolutionMode}
                onChange={(e) =>
                  onChangeRiskGovernor({
                    ...riskGovernor,
                    conflictResolutionMode: e.target.value as RiskGovernorConfig['conflictResolutionMode'],
                  })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 text-slate-100"
              >
                <option value="net_positions">خالص‌سازی جهت (Netting)</option>
                <option value="dampen_conflicts">تعدیل وزن‌های متضاد</option>
              </select>
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}
