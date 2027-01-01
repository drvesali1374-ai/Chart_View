import { Activity, CandlestickChart, Cpu, Database, FlaskConical, Radar, Sparkles } from 'lucide-react';

export type ActiveSection =
  | 'data'
  | 'chart'
  | 'strategy'
  | 'research'
  | 'discovery'
  | 'adaptive'
  | 'trend_forensics';

interface TopNavProps {
  activeSection: ActiveSection;
  onSelectSection: (section: ActiveSection) => void;
  onPrimaryAction: () => void;
}

export function TopNav({ activeSection, onSelectSection, onPrimaryAction }: TopNavProps) {
  const ctaLabel =
    activeSection === 'data'
      ? 'نمودار'
      : activeSection === 'chart'
        ? 'استراتژی'
        : activeSection === 'strategy'
          ? 'کشف استراتژی'
          : activeSection === 'research'
            ? 'کشف استراتژی'
            : activeSection === 'discovery'
              ? 'سیستم تطبیقی'
              : activeSection === 'adaptive'
                ? 'تحلیل روند'
                : 'نمودار';

  return (
    <header className="min-h-14 shrink-0 border-b border-slate-800/90 bg-[#0e1420] px-3 sm:px-5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-x-3 gap-y-1 sm:gap-4 py-2 sm:py-0">
      {/* Zone 1: Brand wordmark */}
      <div className="flex items-center shrink-0">
        <span className="text-sm sm:text-lg font-bold tracking-tight text-slate-50 whitespace-nowrap shrink-0">
          Chart View
        </span>
      </div>

      {/* Zone 2: Concise single-line navigation links */}
      <nav
        aria-label="بخش‌های اصلی"
        className="order-3 sm:order-2 w-full sm:w-auto flex items-center justify-between sm:justify-start gap-2 sm:gap-4 min-w-0 overflow-x-auto pb-1 sm:pb-0"
      >
        <button
          type="button"
          onClick={() => onSelectSection('data')}
          className={`relative flex items-center gap-1 sm:gap-1.5 py-1.5 text-[11px] sm:text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
            activeSection === 'data'
              ? 'text-sky-400'
              : 'text-slate-400 hover:text-slate-100'
          }`}
        >
          <Database className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" aria-hidden="true" />
          <span className="sm:hidden">داده‌ها</span>
          <span className="hidden sm:inline">دریافت و مدیریت داده‌ها</span>
          {activeSection === 'data' && (
            <span className="absolute inset-x-0 -bottom-[15px] h-0.5 bg-sky-400" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onSelectSection('chart')}
          className={`relative flex items-center gap-1 sm:gap-1.5 py-1.5 text-[11px] sm:text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
            activeSection === 'chart'
              ? 'text-sky-400'
              : 'text-slate-400 hover:text-slate-100'
          }`}
        >
          <CandlestickChart className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" aria-hidden="true" />
          <span className="sm:hidden">نمودار</span>
          <span className="hidden sm:inline">نمودار قیمت</span>
          {activeSection === 'chart' && (
            <span className="absolute inset-x-0 -bottom-[15px] h-0.5 bg-sky-400" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onSelectSection('strategy')}
          className={`relative flex items-center gap-1 sm:gap-1.5 py-1.5 text-[11px] sm:text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
            activeSection === 'strategy'
              ? 'text-sky-400'
              : 'text-slate-400 hover:text-slate-100'
          }`}
        >
          <Activity className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" aria-hidden="true" />
          <span className="sm:hidden">استراتژی</span>
          <span className="hidden sm:inline">استراتژی و بک‌تست</span>
          {activeSection === 'strategy' && (
            <span className="absolute inset-x-0 -bottom-[15px] h-0.5 bg-sky-400" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onSelectSection('research')}
          className={`relative flex items-center gap-1 sm:gap-1.5 py-1.5 text-[11px] sm:text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
            activeSection === 'research'
              ? 'text-sky-400'
              : 'text-slate-400 hover:text-slate-100'
          }`}
        >
          <FlaskConical className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" aria-hidden="true" />
          <span className="sm:hidden">پژوهش</span>
          <span className="hidden sm:inline">آزمایشگاه پژوهش</span>
          {activeSection === 'research' && (
            <span className="absolute inset-x-0 -bottom-[15px] h-0.5 bg-sky-400" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onSelectSection('discovery')}
          className={`relative flex items-center gap-1 sm:gap-1.5 py-1.5 text-[11px] sm:text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
            activeSection === 'discovery'
              ? 'text-violet-400'
              : 'text-slate-400 hover:text-slate-100'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" aria-hidden="true" />
          <span className="sm:hidden">کشف</span>
          <span className="hidden sm:inline">کشف استراتژی</span>
          {activeSection === 'discovery' && (
            <span className="absolute inset-x-0 -bottom-[15px] h-0.5 bg-violet-400" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onSelectSection('adaptive')}
          className={`relative flex items-center gap-1 sm:gap-1.5 py-1.5 text-[11px] sm:text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
            activeSection === 'adaptive'
              ? 'text-emerald-400'
              : 'text-slate-400 hover:text-slate-100'
          }`}
        >
          <Cpu className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" aria-hidden="true" />
          <span className="sm:hidden">تطبیقی</span>
          <span className="hidden sm:inline">سیستم تطبیقی</span>
          {activeSection === 'adaptive' && (
            <span className="absolute inset-x-0 -bottom-[15px] h-0.5 bg-emerald-400" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onSelectSection('trend_forensics')}
          className={`relative flex items-center gap-1 sm:gap-1.5 py-1.5 text-[11px] sm:text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
            activeSection === 'trend_forensics'
              ? 'text-cyan-400'
              : 'text-slate-400 hover:text-slate-100'
          }`}
        >
          <Radar className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" aria-hidden="true" />
          <span className="sm:hidden">روند</span>
          <span className="hidden sm:inline">تحلیل روند</span>
          {activeSection === 'trend_forensics' && (
            <span className="absolute inset-x-0 -bottom-[15px] h-0.5 bg-cyan-400" />
          )}
        </button>
      </nav>

      {/* Zone 3: Single primary action */}
      <div className="order-2 sm:order-3 flex items-center shrink-0">
        <button
          type="button"
          onClick={onPrimaryAction}
          className="px-2.5 sm:px-4 py-1.5 text-xs sm:text-sm font-medium rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {ctaLabel}
        </button>
      </div>
    </header>
  );
}
