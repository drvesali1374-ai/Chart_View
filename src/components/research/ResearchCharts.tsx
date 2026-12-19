import { CheckCircle2, Info, ShieldAlert, TrendingUp } from 'lucide-react';
import type {
  BlockSignEntry,
  HorizonMetrics,
  InteractionCellResult,
  InteractionExplorerResult,
  ResearchNarrative,
  SlippageStressEntry,
} from '../../types/research';
import { fmtPct } from './researchUi';

export function NarrativeCard({ narrative }: { narrative: ResearchNarrative }) {
  const badgeStyle =
    narrative.confidenceLevel === 'high'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
      : narrative.confidenceLevel === 'medium'
      ? 'bg-sky-500/15 text-sky-300 border-sky-500/40'
      : narrative.confidenceLevel === 'low'
      ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
      : 'bg-slate-700/60 text-slate-300 border-slate-600';

  return (
    <div className="rounded-lg border border-slate-700/80 bg-[#0b0f17] p-3.5 space-y-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-slate-100">
          <Info className="w-4 h-4 text-sky-400 shrink-0" />
          <span>برداشت ساده: {narrative.headlineFa}</span>
        </div>
        <span className={`px-2 py-0.5 rounded border text-[11px] font-medium ${badgeStyle}`}>
          {narrative.confidenceLabelFa}
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="space-y-1">
          <div className="text-[11px] font-semibold text-emerald-300 flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" /> نقاط قوت
          </div>
          {narrative.strengths.length === 0 ? (
            <p className="text-[11px] text-slate-500">نقطه قوت آماری شاخصی ثبت نشد.</p>
          ) : (
            <ul className="space-y-0.5 text-[11px] text-slate-300 pr-4 list-disc">
              {narrative.strengths.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="space-y-1">
          <div className="text-[11px] font-semibold text-amber-300 flex items-center gap-1">
            <ShieldAlert className="w-3.5 h-3.5" /> محدودیت‌ها و هشدارها
          </div>
          {narrative.weaknesses.length === 0 ? (
            <p className="text-[11px] text-slate-500">هشدار مهمی برای این بازه دیده نشد.</p>
          ) : (
            <ul className="space-y-0.5 text-[11px] text-slate-300 pr-4 list-disc">
              {narrative.weaknesses.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="border-t border-slate-800 pt-2 text-[11px] text-sky-200 flex items-start gap-1.5">
        <TrendingUp className="w-3.5 h-3.5 mt-0.5 shrink-0 text-sky-400" />
        <span>
          <strong>پیشنهاد قدم بعدی:</strong> {narrative.recommendationFa}
        </span>
      </div>
    </div>
  );
}

/**
 * Grouped bar chart comparing Event Return vs Matched Control Return across horizons.
 */
export function HorizonComparisonChart({
  horizons,
  isMagnitude,
}: {
  horizons: HorizonMetrics[];
  isMagnitude: boolean;
}) {
  if (horizons.length === 0) return null;
  const values = horizons.flatMap((h) =>
    isMagnitude
      ? [h.absMeanReturnPct, h.controlAbsMeanReturnPct]
      : [h.meanReturnPct, h.controlMeanReturnPct]
  );
  const maxAbs = Math.max(0.05, ...values.map((v) => Math.abs(v)));
  const minVal = isMagnitude ? 0 : -maxAbs * 1.15;
  const maxVal = maxAbs * 1.15;
  const range = Math.max(0.01, maxVal - minVal);

  const w = 360;
  const h = 150;
  const padTop = 18;
  const padBot = 30;
  const plotH = h - padTop - padBot;
  const zeroY = padTop + ((maxVal - 0) / range) * plotH;
  const colW = w / Math.max(1, horizons.length);

  const yPos = (val: number) => padTop + ((maxVal - val) / range) * plotH;

  return (
    <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-2.5">
      <div className="flex items-center justify-between text-[11px] mb-1">
        <span className="text-slate-300 font-medium">
          {isMagnitude ? 'میانگین اندازه حرکت |Ret| در برابر کنترل' : 'بازده میانگین رخداد در برابر کنترل هم‌تراز'}
        </span>
        <div className="flex items-center gap-2 text-[10px] text-slate-400">
          <span className="flex items-center gap-1">
            <span className="inline-block w-2 h-2 rounded-sm bg-sky-400" /> رخداد
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block w-2 h-2 rounded-sm bg-slate-500" /> کنترل
          </span>
        </div>
      </div>
      <div dir="ltr">
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-36">
        <line x1={8} y1={zeroY} x2={w - 8} y2={zeroY} stroke="#334155" strokeDasharray="3 2" />
        {horizons.map((hm, i) => {
          const ev = isMagnitude ? hm.absMeanReturnPct : hm.meanReturnPct;
          const ct = isMagnitude ? hm.controlAbsMeanReturnPct : hm.controlMeanReturnPct;
          const cx = i * colW + colW / 2;
          const barW = Math.min(26, colW * 0.28);

          const evY = yPos(ev);
          const evTop = Math.min(evY, zeroY);
          const evH = Math.max(2, Math.abs(zeroY - evY));

          const ctY = yPos(ct);
          const ctTop = Math.min(ctY, zeroY);
          const ctH = Math.max(2, Math.abs(zeroY - ctY));

          return (
            <g key={hm.horizonBars}>
              <rect
                x={cx - barW - 2}
                y={evTop}
                width={barW}
                height={evH}
                rx={2}
                fill={ev >= ct ? '#38bdf8' : '#f43f5e'}
              />
              <rect x={cx + 2} y={ctTop} width={barW} height={ctH} rx={2} fill="#64748b" />
              <text x={cx - barW / 2 - 2} y={Math.max(10, evTop - 3)} textAnchor="middle" fill="#cbd5e1" fontSize={8.5}>
                {ev.toFixed(2)}%
              </text>
              <text x={cx + barW / 2 + 2} y={Math.max(10, ctTop - 3)} textAnchor="middle" fill="#94a3b8" fontSize={8}>
                {ct.toFixed(2)}%
              </text>
              <text x={cx} y={h - 10} textAnchor="middle" fill="#94a3b8" fontSize={9}>
                {hm.horizonBars}b
              </text>
            </g>
          );
        })}
        </svg>
      </div>
    </div>
  );
}

/**
 * Horizontal MFE (green) vs MAE (red) P25-P75 range whisker chart with median markers.
 */
export function MfeMaeRangeChart({ horizon }: { horizon: HorizonMetrics }) {
  const maxAbs = Math.max(
    0.2,
    Math.abs(horizon.mfeP75Pct),
    Math.abs(horizon.maeP25Pct),
    Math.abs(horizon.mfeMedianPct),
    Math.abs(horizon.maeMedianPct)
  );
  const w = 360;
  const h = 110;
  const center = w / 2;
  const halfSpan = w / 2 - 28;
  const xMap = (v: number) => center + (v / (maxAbs * 1.1)) * halfSpan;

  const maeLo = xMap(Math.min(horizon.maeP25Pct, horizon.maeP75Pct));
  const maeHi = xMap(Math.max(horizon.maeP25Pct, horizon.maeP75Pct));
  const maeMed = xMap(horizon.maeMedianPct);

  const mfeLo = xMap(Math.min(horizon.mfeP25Pct, horizon.mfeP75Pct));
  const mfeHi = xMap(Math.max(horizon.mfeP25Pct, horizon.mfeP75Pct));
  const mfeMed = xMap(horizon.mfeMedianPct);

  return (
    <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-2.5">
      <div className="flex items-center justify-between text-[11px] mb-1">
        <span className="text-slate-300 font-medium">بازه حرکت مطلوب/نامطلوب (MFE / MAE · P25–P75)</span>
        <span className="text-[10px] text-slate-400" dir="ltr">
          {horizon.horizonBars}b
        </span>
      </div>
      <div dir="ltr">
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-24">
        <line x1={center} y1={14} x2={center} y2={h - 20} stroke="#334155" strokeDasharray="3 2" />
        {/* MFE Row */}
        <line x1={mfeLo} y1={34} x2={mfeHi} y2={34} stroke="#10b981" strokeWidth={8} strokeLinecap="round" opacity={0.45} />
        <circle cx={mfeMed} cy={34} r={5} fill="#34d399" stroke="#0b0f17" strokeWidth={1.5} />
        <text x={mfeHi + 5} y={37} fill="#6ee7b7" fontSize={8.5}>
          MFE med {horizon.mfeMedianPct.toFixed(2)}%
        </text>
        {/* MAE Row */}
        <line x1={maeLo} y1={68} x2={maeHi} y2={68} stroke="#f43f5e" strokeWidth={8} strokeLinecap="round" opacity={0.45} />
        <circle cx={maeMed} cy={68} r={5} fill="#fb7185" stroke="#0b0f17" strokeWidth={1.5} />
        <text x={Math.max(8, maeLo - 6)} y={86} textAnchor="start" fill="#fda4af" fontSize={8.5}>
          MAE med {horizon.maeMedianPct.toFixed(2)}%
        </text>
        <text x={center} y={h - 5} textAnchor="middle" fill="#64748b" fontSize={8.5}>
          0%
        </text>
        </svg>
      </div>
    </div>
  );
}

/**
 * Chronological block sign stability chart.
 */
export function BlockStabilityChart({
  blocks,
  stabilityPct,
}: {
  blocks: BlockSignEntry[];
  stabilityPct: number;
}) {
  if (blocks.length === 0) return null;
  const maxAbs = Math.max(0.05, ...blocks.map((b) => Math.abs(b.diffVsControlPct)));
  const w = 360;
  const h = 110;
  const padTop = 18;
  const padBot = 24;
  const plotH = h - padTop - padBot;
  const zeroY = padTop + plotH / 2;
  const slotW = (w - 24) / Math.max(1, blocks.length);

  return (
    <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-2.5">
      <div className="flex items-center justify-between text-[11px] mb-1">
        <span className="text-slate-300 font-medium">پایداری علامت در بلوک‌های زمانی</span>
        <span
          className={`text-[10px] font-semibold ${
            stabilityPct >= 75 ? 'text-emerald-300' : stabilityPct >= 60 ? 'text-amber-300' : 'text-rose-300'
          }`}
          dir="ltr"
        >
          {stabilityPct}%
        </span>
      </div>
      <div dir="ltr">
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-24">
        <line x1={10} y1={zeroY} x2={w - 10} y2={zeroY} stroke="#334155" />
        {blocks.map((b, i) => {
          const cx = 12 + i * slotW + slotW / 2;
          const bw = Math.min(34, slotW * 0.58);
          const barH = Math.max(3, (Math.abs(b.diffVsControlPct) / (maxAbs * 1.15)) * (plotH / 2));
          const y = b.diffVsControlPct >= 0 ? zeroY - barH : zeroY;
          return (
            <g key={b.blockIndex}>
              <rect
                x={cx - bw / 2}
                y={y}
                width={bw}
                height={barH}
                rx={2}
                fill={b.diffVsControlPct >= 0 ? '#10b981' : '#f43f5e'}
              />
              <text
                x={cx}
                y={b.diffVsControlPct >= 0 ? Math.max(10, y - 3) : Math.min(h - 14, y + barH + 9)}
                textAnchor="middle"
                fill="#cbd5e1"
                fontSize={8}
              >
                {b.diffVsControlPct >= 0 ? '+' : ''}
                {b.diffVsControlPct.toFixed(2)}%
              </text>
              <text x={cx} y={h - 4} textAnchor="middle" fill="#64748b" fontSize={8}>
                B{b.blockIndex} ({b.nEvents})
              </text>
            </g>
          );
        })}
        </svg>
      </div>
    </div>
  );
}

/**
 * Slippage stress decay bars (1x / 2x / 3x).
 */
export function SlippageStressChart({ stress }: { stress: SlippageStressEntry[] }) {
  if (stress.length === 0) return null;
  const maxAbs = Math.max(0.05, ...stress.map((s) => Math.abs(s.netMeanAfterCostPct)));
  const w = 360;
  const h = 110;
  const padTop = 18;
  const padBot = 24;
  const plotH = h - padTop - padBot;
  const zeroY = padTop + plotH / 2;
  const slotW = (w - 24) / Math.max(1, stress.length);

  return (
    <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-2.5">
      <div className="flex items-center justify-between text-[11px] mb-1">
        <span className="text-slate-300 font-medium">حساسیت به کارمزد و اسلیپیج (1× / 2× / 3×)</span>
      </div>
      <div dir="ltr">
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-24">
        <line x1={10} y1={zeroY} x2={w - 10} y2={zeroY} stroke="#334155" />
        {stress.map((s, i) => {
          const cx = 12 + i * slotW + slotW / 2;
          const bw = Math.min(44, slotW * 0.55);
          const barH = Math.max(3, (Math.abs(s.netMeanAfterCostPct) / (maxAbs * 1.15)) * (plotH / 2));
          const y = s.netMeanAfterCostPct >= 0 ? zeroY - barH : zeroY;
          return (
            <g key={s.multiplier}>
              <rect
                x={cx - bw / 2}
                y={y}
                width={bw}
                height={barH}
                rx={2}
                fill={s.netMeanAfterCostPct > 0 ? '#10b981' : '#f43f5e'}
              />
              <text
                x={cx}
                y={s.netMeanAfterCostPct >= 0 ? Math.max(10, y - 3) : Math.min(h - 14, y + barH + 9)}
                textAnchor="middle"
                fill="#e2e8f0"
                fontSize={8.5}
              >
                {s.netMeanAfterCostPct >= 0 ? '+' : ''}
                {s.netMeanAfterCostPct.toFixed(2)}%
              </text>
              <text x={cx} y={h - 4} textAnchor="middle" fill="#94a3b8" fontSize={8.5}>
                {s.multiplier}× (-{s.roundTripCostPct.toFixed(2)}%)
              </text>
            </g>
          );
        })}
        </svg>
      </div>
    </div>
  );
}

/**
 * Simple horizontal comparison bar chart for R7-A / R7-B deltas.
 */
export function DeltaBarsChart({
  title,
  items,
}: {
  title: string;
  items: Array<{ label: string; value: number; unit?: string }>;
}) {
  if (items.length === 0) return null;
  const maxAbs = Math.max(1, ...items.map((x) => Math.abs(x.value)));

  return (
    <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-3 space-y-2">
      <div className="text-[11px] font-medium text-slate-300">{title}</div>
      <div className="space-y-1.5">
        {items.map((item, idx) => {
          const pct = Math.min(100, (Math.abs(item.value) / maxAbs) * 100);
          const isZero = Math.abs(item.value) < 1e-6;
          const pos = item.value > 0;
          return (
            <div key={idx} className="grid grid-cols-[185px_1fr_80px] items-center gap-2 text-[11px]">
              <span className="text-slate-300 truncate" title={item.label}>
                <bdi>{item.label}</bdi>
              </span>
              <div className="h-3 rounded bg-slate-800 overflow-hidden relative">
                <div
                  className={`h-full rounded transition-all ${
                    isZero ? 'bg-slate-500/70' : pos ? 'bg-emerald-500/80' : 'bg-rose-500/80'
                  }`}
                  style={{ width: `${isZero ? 2 : Math.max(2, pct)}%` }}
                />
              </div>
              <span
                dir="ltr"
                className={`text-left tabular-nums font-medium ${
                  isZero ? 'text-slate-400' : pos ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                {item.value >= 0 ? '+' : ''}
                {item.value.toFixed(2)}
                {item.unit ?? ''}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Interactive 2D heatmap for Feature Interaction Discovery.
 */
export function InteractionHeatmap({
  result,
  selectedCellKey,
  onSelectCell,
}: {
  result: InteractionExplorerResult;
  selectedCellKey: string | null;
  onSelectCell: (cell: InteractionCellResult) => void;
}) {
  if (result.cells.length === 0) return null;
  const maxAbs = Math.max(0.05, ...result.cells.map((c) => Math.abs(c.diffVsControlPct)));

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-separate border-spacing-1.5 text-xs">
        <thead>
          <tr>
            <th className="p-2 text-[11px] font-medium text-slate-400 text-right align-bottom min-w-[130px]">
              <div>{result.featureALabel} ↓</div>
              <div className="text-sky-400 mt-0.5">{result.featureBLabel} ←</div>
            </th>
            {result.binsB.map((b) => (
              <th key={b.index} className="p-2 text-[11px] font-medium text-slate-300 text-center bg-[#0b0f17] rounded-lg border border-slate-800">
                <bdi dir="ltr">{b.label}</bdi>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.binsA.map((a) => (
            <tr key={a.index}>
              <td className="p-2 text-[11px] font-medium text-slate-300 bg-[#0b0f17] rounded-lg border border-slate-800">
                <bdi dir="ltr">{a.label}</bdi>
              </td>
              {result.binsB.map((b) => {
                const cell = result.cells.find((c) => c.rowBin === a.index && c.colBin === b.index);
                if (!cell) return <td key={b.index} />;
                const key = `${cell.rowBin}:${cell.colBin}`;
                const active = selectedCellKey === key;
                const intensity = Math.min(0.6, (Math.abs(cell.diffVsControlPct) / maxAbs) * 0.55);
                const bg =
                  cell.nEvents === 0
                    ? 'rgba(30,41,59,0.5)'
                    : cell.diffVsControlPct >= 0
                    ? `rgba(16,185,129,${intensity.toFixed(2)})`
                    : `rgba(244,63,94,${intensity.toFixed(2)})`;

                return (
                  <td key={b.index} className="p-0">
                    <button
                      type="button"
                      onClick={() => onSelectCell(cell)}
                      style={{ backgroundColor: bg }}
                      className={`w-full rounded-lg border p-2.5 text-center transition-all cursor-pointer tabular-nums ${
                        active
                          ? 'border-sky-400 ring-1 ring-sky-400'
                          : cell.isCandidate
                          ? 'border-amber-400/80'
                          : 'border-slate-700/70 hover:border-slate-500'
                      }`}
                    >
                      <div className="flex items-center justify-center gap-1 text-xs font-bold text-slate-100">
                        {cell.isCandidate && <span className="text-amber-300">★</span>}
                        <span dir="ltr">{fmtPct(cell.diffVsControlPct, 2)}</span>
                      </div>
                      <div className="text-[10px] text-slate-200/90 mt-0.5" dir="ltr">
                        N={cell.nEvents} / N_eff={cell.nEff}
                      </div>
                      <div className="text-[10px] text-slate-300/80 mt-0.5 flex items-center justify-center gap-1.5" dir="ltr">
                        <span>q={cell.bhFdrQValue !== null ? cell.bhFdrQValue.toFixed(2) : '—'}</span>
                        {cell.valDiffVsControlPct !== null && (
                          <span
                            className={
                              cell.signConsistentOos ? 'text-emerald-200 font-semibold' : 'text-rose-200'
                            }
                          >
                            Val:{cell.valDiffVsControlPct >= 0 ? '+' : ''}
                            {cell.valDiffVsControlPct.toFixed(2)}%
                          </span>
                        )}
                      </div>
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
