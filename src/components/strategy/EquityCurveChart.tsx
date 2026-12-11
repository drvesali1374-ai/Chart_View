import { useMemo, useState } from 'react';
import type { EquityPoint, PinnedStrategyRun } from '../../types/strategy';

interface EquityCurveChartProps {
  equityCurve: EquityPoint[];
  initialCapital: number;
  pinnedRuns?: PinnedStrategyRun[];
  comparisonMode?: boolean;
}

const COMPARE_COLORS = ['#38bdf8', '#22c55e', '#f59e0b', '#a855f7', '#fb7185'];

function downsamplePoints<T>(items: T[], maxPoints = 500): T[] {
  if (items.length <= maxPoints) return items;
  const step = (items.length - 1) / (maxPoints - 1);
  const result: T[] = [];
  for (let i = 0; i < maxPoints; i++) {
    result.push(items[Math.round(i * step)]);
  }
  return result;
}

export function EquityCurveChart({
  equityCurve,
  initialCapital,
  pinnedRuns = [],
  comparisonMode = false,
}: EquityCurveChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const sampled = useMemo(() => downsamplePoints(equityCurve, 480), [equityCurve]);

  const width = 920;
  const eqHeight = comparisonMode ? 240 : 190;
  const ddHeight = comparisonMode ? 0 : 88;
  const gap = comparisonMode ? 0 : 14;
  const totalHeight = eqHeight + gap + ddHeight;
  const padLeft = 18;
  const padRight = 68;
  const padTop = 14;
  const plotWidth = width - padLeft - padRight;

  const stats = useMemo(() => {
    if (sampled.length === 0) {
      return { minEq: initialCapital * 0.9, maxEq: initialCapital * 1.1, maxDd: 5 };
    }
    let minEq = initialCapital;
    let maxEq = initialCapital;
    let maxDd = 1;
    for (const pt of sampled) {
      if (pt.equity < minEq) minEq = pt.equity;
      if (pt.equity > maxEq) maxEq = pt.equity;
      if (pt.drawdownPercent > maxDd) maxDd = pt.drawdownPercent;
    }
    if (comparisonMode) {
      for (const run of pinnedRuns) {
        for (const pt of run.compactEquity) {
          if (pt.equity < minEq) minEq = pt.equity;
          if (pt.equity > maxEq) maxEq = pt.equity;
        }
      }
    }
    const pad = Math.max((maxEq - minEq) * 0.08, initialCapital * 0.01);
    return {
      minEq: minEq - pad,
      maxEq: maxEq + pad,
      maxDd: Math.max(maxDd * 1.12, 1),
    };
  }, [sampled, initialCapital, comparisonMode, pinnedRuns]);

  const toX = (idx: number, len: number) => {
    if (len <= 1) return padLeft;
    return padLeft + (idx / (len - 1)) * plotWidth;
  };

  const toEqY = (val: number) => {
    const span = Math.max(1e-9, stats.maxEq - stats.minEq);
    const usable = eqHeight - padTop - 16;
    return padTop + (1 - (val - stats.minEq) / span) * usable;
  };

  const toDdY = (ddPct: number) => {
    const top = eqHeight + gap + 6;
    const usable = ddHeight - 20;
    return top + Math.min(1, Math.max(0, ddPct / stats.maxDd)) * usable;
  };

  const equityPath = useMemo(() => {
    if (sampled.length === 0) return '';
    return sampled
      .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${toX(i, sampled.length).toFixed(1)} ${toEqY(pt.equity).toFixed(1)}`)
      .join(' ');
  }, [sampled, stats]);

  const areaPath = useMemo(() => {
    if (sampled.length === 0) return '';
    const baseY = toEqY(initialCapital).toFixed(1);
    const firstX = toX(0, sampled.length).toFixed(1);
    const lastX = toX(sampled.length - 1, sampled.length).toFixed(1);
    return `${equityPath} L ${lastX} ${baseY} L ${firstX} ${baseY} Z`;
  }, [equityPath, sampled.length, initialCapital, stats]);

  const ddPath = useMemo(() => {
    if (sampled.length === 0 || comparisonMode) return '';
    const topY = (eqHeight + gap + 6).toFixed(1);
    const line = sampled
      .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${toX(i, sampled.length).toFixed(1)} ${toDdY(pt.drawdownPercent).toFixed(1)}`)
      .join(' ');
    const firstX = toX(0, sampled.length).toFixed(1);
    const lastX = toX(sampled.length - 1, sampled.length).toFixed(1);
    return `${line} L ${lastX} ${topY} L ${firstX} ${topY} Z`;
  }, [sampled, comparisonMode, stats]);

  const hoveredPt = hoverIdx !== null ? sampled[hoverIdx] ?? null : null;
  const lastPt = sampled[sampled.length - 1] ?? null;
  const activePt = hoveredPt ?? lastPt;
  const activeReturnPct =
    activePt && initialCapital > 0 ? ((activePt.equity - initialCapital) / initialCapital) * 100 : 0;

  if (sampled.length === 0) {
    return (
      <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-6 text-center text-xs text-slate-400">
        داده‌ای برای رسم منحنی سرمایه وجود ندارد.
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-slate-800 bg-[#0e1420] p-3 sm:p-4 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-3">
          <span className="font-semibold text-slate-200">
            {comparisonMode ? 'مقایسه منحنی سرمایه اجراهای پین‌شده' : 'منحنی سرمایه (Equity) و افت سرمایه (Drawdown)'}
          </span>
          {activePt && !comparisonMode && (
            <div dir="ltr" className="flex flex-wrap items-center gap-3 font-mono-tabular text-[11px]">
              <span className="text-slate-400">
                {new Date(activePt.timeMs).toISOString().slice(0, 16).replace('T', ' ')} UTC
              </span>
              <span className="text-slate-100 font-semibold">
                Eq ${activePt.equity.toLocaleString('en-US', { maximumFractionDigits: 2 })}
              </span>
              <span className={activeReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                {activeReturnPct >= 0 ? '+' : ''}
                {activeReturnPct.toFixed(2)}%
              </span>
              <span className="text-rose-400">DD -{activePt.drawdownPercent.toFixed(2)}%</span>
            </div>
          )}
        </div>

        {comparisonMode && (
          <div className="flex flex-wrap items-center gap-3 text-[11px]">
            <span className="inline-flex items-center gap-1.5 text-slate-200">
              <span className="w-2.5 h-0.5 bg-sky-400 inline-block" />
              اجرای فعلی
            </span>
            {pinnedRuns.map((r, i) => (
              <span key={r.id} className="inline-flex items-center gap-1.5 text-slate-300">
                <span
                  className="w-2.5 h-0.5 inline-block"
                  style={{ backgroundColor: COMPARE_COLORS[(i + 1) % COMPARE_COLORS.length] }}
                />
                {r.label}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="w-full overflow-hidden">
        <svg
          viewBox={`0 0 ${width} ${totalHeight}`}
          className="w-full h-auto select-none"
          onMouseLeave={() => setHoverIdx(null)}
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const relX = ((e.clientX - rect.left) / rect.width) * width;
            const norm = Math.max(0, Math.min(1, (relX - padLeft) / plotWidth));
            const idx = Math.round(norm * (sampled.length - 1));
            setHoverIdx(idx);
          }}
        >
          <defs>
            <linearGradient id="eqFillGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* Horizontal grid lines for equity */}
          {[0, 0.25, 0.5, 0.75, 1].map((f) => {
            const val = stats.minEq + (stats.maxEq - stats.minEq) * (1 - f);
            const y = toEqY(val);
            return (
              <g key={f}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={padLeft + plotWidth}
                  y2={y}
                  stroke="#1e293b"
                  strokeWidth="1"
                />
                <text
                  x={padLeft + plotWidth + 6}
                  y={y + 3}
                  fill="#94a3b8"
                  fontSize="10"
                  fontFamily="ui-monospace, monospace"
                >
                  ${val.toFixed(val >= 1000 ? 0 : 1)}
                </text>
              </g>
            );
          })}

          {/* Initial Capital baseline */}
          <line
            x1={padLeft}
            y1={toEqY(initialCapital)}
            x2={padLeft + plotWidth}
            y2={toEqY(initialCapital)}
            stroke="#475569"
            strokeWidth="1"
            strokeDasharray="4 4"
          />

          {/* Main Equity fill & curve */}
          {!comparisonMode && <path d={areaPath} fill="url(#eqFillGrad)" />}
          <path d={equityPath} fill="none" stroke="#38bdf8" strokeWidth="2" />

          {/* Optional Comparison Curves */}
          {comparisonMode &&
            pinnedRuns.map((run, runIdx) => {
              const pts = downsamplePoints(run.compactEquity, 300);
              if (pts.length === 0) return null;
              const d = pts
                .map(
                  (pt, i) =>
                    `${i === 0 ? 'M' : 'L'} ${toX(i, pts.length).toFixed(1)} ${toEqY(pt.equity).toFixed(1)}`
                )
                .join(' ');
              return (
                <path
                  key={run.id}
                  d={d}
                  fill="none"
                  stroke={COMPARE_COLORS[(runIdx + 1) % COMPARE_COLORS.length]}
                  strokeWidth="1.75"
                  opacity="0.9"
                />
              );
            })}

          {/* Drawdown Sub-plot */}
          {!comparisonMode && (
            <g>
              <line
                x1={padLeft}
                y1={eqHeight + gap + 6}
                x2={padLeft + plotWidth}
                y2={eqHeight + gap + 6}
                stroke="#1e293b"
                strokeWidth="1"
              />
              <path d={ddPath} fill="rgba(244, 63, 94, 0.25)" stroke="#f43f5e" strokeWidth="1.2" />
              <text
                x={padLeft + plotWidth + 6}
                y={eqHeight + gap + 15}
                fill="#94a3b8"
                fontSize="9"
                fontFamily="ui-monospace, monospace"
              >
                DD 0%
              </text>
              <text
                x={padLeft + plotWidth + 6}
                y={totalHeight - 6}
                fill="#fb7185"
                fontSize="9"
                fontFamily="ui-monospace, monospace"
              >
                -{stats.maxDd.toFixed(1)}%
              </text>
            </g>
          )}

          {/* Hover Vertical Crosshair */}
          {hoverIdx !== null && sampled[hoverIdx] && (
            <g>
              <line
                x1={toX(hoverIdx, sampled.length)}
                y1={padTop}
                x2={toX(hoverIdx, sampled.length)}
                y2={totalHeight - 4}
                stroke="#64748b"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              <circle
                cx={toX(hoverIdx, sampled.length)}
                cy={toEqY(sampled[hoverIdx].equity)}
                r="4"
                fill="#38bdf8"
                stroke="#0b0f17"
                strokeWidth="1.5"
              />
            </g>
          )}
        </svg>
      </div>
    </div>
  );
}
