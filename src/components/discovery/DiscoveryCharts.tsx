import type { DiscoveryEquityPoint } from '../../types/discovery';

export function EquityDrawdownSvgChart({
  curve,
  initialCapital = 10_000,
  height = 180,
}: {
  curve: DiscoveryEquityPoint[];
  initialCapital?: number;
  height?: number;
}) {
  if (!curve || curve.length < 2) {
    return (
      <div className="h-32 flex items-center justify-center rounded-lg border border-slate-800 bg-slate-950/60 text-xs text-slate-500">
        داده کافی برای رسم منحنی سرمایه موجود نیست.
      </div>
    );
  }

  const w = 680;
  const h = height;
  const eqH = Math.round(h * 0.66);
  const ddTop = eqH + 14;
  const ddH = h - ddTop - 16;
  const padL = 52;
  const padR = 14;
  const padT = 10;
  const plotW = w - padL - padR;

  const eqVals = curve.map((p) => p.equity);
  const minEq = Math.min(initialCapital, ...eqVals);
  const maxEq = Math.max(initialCapital, ...eqVals);
  const eqSpan = Math.max(1, maxEq - minEq);
  const maxDd = Math.max(2, ...curve.map((p) => p.drawdownPct));

  const xOf = (idx: number) => padL + (idx / Math.max(1, curve.length - 1)) * plotW;
  const yEq = (v: number) => padT + (1 - (v - minEq) / eqSpan) * (eqH - padT - 6);
  const yDd = (v: number) => ddTop + (v / maxDd) * ddH;

  const eqPath = curve
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yEq(p.equity).toFixed(1)}`)
    .join(' ');
  const eqArea = `${eqPath} L ${xOf(curve.length - 1).toFixed(1)} ${(eqH - 6).toFixed(1)} L ${padL} ${(eqH - 6).toFixed(1)} Z`;

  const ddPath = [
    `M ${padL} ${ddTop}`,
    ...curve.map((p, i) => `L ${xOf(i).toFixed(1)} ${yDd(p.drawdownPct).toFixed(1)}`),
    `L ${xOf(curve.length - 1).toFixed(1)} ${ddTop} Z`,
  ].join(' ');

  const positive = curve[curve.length - 1].equity >= initialCapital;
  const lineColor = positive ? '#34d399' : '#f87171';
  const fillColor = positive ? 'rgba(52,211,153,0.14)' : 'rgba(248,113,113,0.14)';
  const baseLineY = yEq(initialCapital);

  return (
    <div dir="ltr" className="w-full rounded-lg border border-slate-800/90 bg-slate-950/70 p-2">
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto block" role="img" aria-label="Equity and drawdown curve">
        {/* Equity baseline */}
        <line
          x1={padL}
          x2={w - padR}
          y1={baseLineY}
          y2={baseLineY}
          stroke="#475569"
          strokeWidth="1"
          strokeDasharray="4 4"
        />
        {/* Equity area & line */}
        <path d={eqArea} fill={fillColor} />
        <path d={eqPath} fill="none" stroke={lineColor} strokeWidth="2" />

        {/* Drawdown area */}
        <line x1={padL} x2={w - padR} y1={ddTop} y2={ddTop} stroke="#334155" strokeWidth="1" />
        <path d={ddPath} fill="rgba(244,63,94,0.28)" stroke="#fb7185" strokeWidth="1" />

        {/* Labels */}
        <text x={padL - 6} y={padT + 8} textAnchor="end" fontSize="10" fill="#94a3b8">
          {Math.round(maxEq).toLocaleString()}
        </text>
        <text x={padL - 6} y={eqH - 6} textAnchor="end" fontSize="10" fill="#94a3b8">
          {Math.round(minEq).toLocaleString()}
        </text>
        <text x={padL - 6} y={ddTop + 9} textAnchor="end" fontSize="9" fill="#94a3b8">
          0%
        </text>
        <text x={padL - 6} y={ddTop + ddH} textAnchor="end" fontSize="9" fill="#fb7185">
          -{maxDd.toFixed(1)}%
        </text>
        <text x={padL} y={h - 2} fontSize="9" fill="#64748b">
          Drawdown (%)
        </text>
      </svg>
    </div>
  );
}

export function BlockReturnsBarChart({ blocks }: { blocks: number[] }) {
  if (!blocks || blocks.length === 0) return null;
  const maxAbs = Math.max(1, ...blocks.map((v) => Math.abs(v)));
  return (
    <div dir="ltr" className="grid grid-cols-4 gap-2 pt-1">
      {blocks.map((val, idx) => {
        const pctHeight = Math.min(100, Math.round((Math.abs(val) / maxAbs) * 100));
        const pos = val >= 0;
        return (
          <div key={idx} className="flex flex-col items-center gap-1 rounded border border-slate-800/80 bg-slate-950/60 p-2">
            <div className="h-12 w-full flex items-end justify-center">
              <div
                className={`w-8 rounded-t transition-all ${pos ? 'bg-emerald-500/75' : 'bg-rose-500/75'}`}
                style={{ height: `${Math.max(8, pctHeight)}%` }}
              />
            </div>
            <span className={`text-[11px] font-mono ${pos ? 'text-emerald-300' : 'text-rose-300'}`}>
              {pos ? '+' : ''}
              {val.toFixed(1)}%
            </span>
            <span className="text-[10px] text-slate-500">Q{idx + 1}</span>
          </div>
        );
      })}
    </div>
  );
}
