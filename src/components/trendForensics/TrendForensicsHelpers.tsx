import { HelpCircle } from 'lucide-react';
import { useState } from 'react';
import type { TrendModelStatus, TrendPredictionStatus } from '../../types/trendForensics';
import { MODEL_STATUS_LABELS_FA, PREDICTION_STATUS_LABELS_FA } from '../../core/trendForensics/defaults';

export function InfoTooltip({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-flex items-center">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        aria-label={text}
        className="text-slate-500 hover:text-sky-400 transition-colors cursor-pointer"
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>
      {open && (
        <span className="absolute z-50 bottom-full mb-1.5 right-0 w-56 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-[11px] leading-5 text-slate-200 shadow-xl pointer-events-none">
          {text}
        </span>
      )}
    </span>
  );
}

export function MiniSparkline({
  values,
  color = '#38bdf8',
  width = 120,
  height = 34,
}: {
  values: number[];
  color?: string;
  width?: number;
  height?: number;
}) {
  if (!values || values.length < 2) {
    return <span className="text-[10px] text-slate-500">—</span>;
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(1e-6, max - min);
  const pts = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * (width - 4) + 2;
      const y = height - 3 - ((v - min) / span) * (height - 6);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg width={width} height={height} className="overflow-visible shrink-0" aria-hidden="true">
      <polyline fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" points={pts} />
    </svg>
  );
}

export function PredictionStatusBadge({ status }: { status: TrendPredictionStatus }) {
  const cls =
    status === 'SUCCESS'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
      : status === 'FAILED'
        ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
        : status === 'PENDING'
          ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
          : status === 'AMBIGUOUS'
            ? 'bg-violet-500/15 text-violet-300 border-violet-500/35'
            : 'bg-slate-700/40 text-slate-300 border-slate-600/40';
  return (
    <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${cls}`}>
      {PREDICTION_STATUS_LABELS_FA[status] ?? status}
    </span>
  );
}

export function NullMarketBadge({ status }: { status?: 'PASS' | 'FAIL' | 'INCONCLUSIVE' | null }) {
  if (status === 'PASS') {
    return (
      <span className="inline-flex items-center rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-300">
        موفق (PASS)
      </span>
    );
  }
  if (status === 'FAIL') {
    return (
      <span className="inline-flex items-center rounded-md border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-xs font-semibold text-rose-300">
        ناموفق (FAIL)
      </span>
    );
  }
  if (status === 'INCONCLUSIVE') {
    return (
      <span className="inline-flex items-center rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-200">
        نامشخص (INCONCLUSIVE)
      </span>
    );
  }
  return <span className="text-slate-400 text-xs">اجرانشده</span>;
}

export function ModelStatusBadge({ status }: { status: TrendModelStatus }) {
  const cls =
    status === 'validation_passed' || status === 'deployed' || status === 'frozen_ready'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
      : status === 'research_candidate'
        ? 'bg-sky-500/15 text-sky-300 border-sky-500/35'
        : status === 'rejected'
          ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
          : 'bg-slate-700/40 text-slate-300 border-slate-600/40';
  return (
    <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${cls}`}>
      {MODEL_STATUS_LABELS_FA[status] ?? status}
    </span>
  );
}

export function formatFaTime(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  try {
    return new Date(ms).toLocaleString('fa-IR', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return new Date(ms).toISOString().slice(5, 16);
  }
}
