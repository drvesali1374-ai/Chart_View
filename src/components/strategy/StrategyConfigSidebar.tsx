import { useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  ChevronDown,
  ChevronUp,
  Pin,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import type { TimeframeId } from '../../types/market';
import type {
  AmbiguousBarPolicy,
  BacktestAccountConfig,
  ExecutionMode,
  StrategyDefinition,
  StrategyParamGroup,
  StrategyPreset,
} from '../../types/strategy';
import type { DatasetWithCompat } from '../../services/api';

interface StrategyConfigSidebarProps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  strategies: Array<StrategyDefinition<any>>;
  selectedStrategyId: string;
  onSelectStrategy: (id: string) => void;

  datasets: DatasetWithCompat[];
  selectedDatasetId: string;
  onSelectDataset: (id: string) => void;
  timeframe: TimeframeId;
  onSelectTimeframe: (tf: TimeframeId) => void;

  rangeStartLocal: string;
  rangeEndLocal: string;
  onChangeRangeStartLocal: (val: string) => void;
  onChangeRangeEndLocal: (val: string) => void;
  onApplyRangePreset: (preset: 'all' | '7d' | '30d' | '90d') => void;

  params: Record<string, unknown>;
  onChangeParam: (key: string, value: unknown) => void;
  onResetParams: () => void;
  onResetPromotedBaseline?: () => Promise<void> | void;

  account: BacktestAccountConfig;
  onChangeAccount: (next: BacktestAccountConfig) => void;

  presets: StrategyPreset[];
  selectedPresetId: string;
  onSelectPresetId: (id: string) => void;
  onSavePreset: (name: string) => Promise<void>;
  onLoadPreset: (preset: StrategyPreset) => void;
  onDeletePreset: (id: string) => Promise<void>;
  storageError?: string | null;

  validationErrors: string[];
  isRunning: boolean;
  hasResult: boolean;
  onRunBacktest: () => void;
  onPinRun: () => void;
  onGoToDataManager?: () => void;
}

export function StrategyConfigSidebar({
  strategies,
  selectedStrategyId,
  onSelectStrategy,
  datasets,
  selectedDatasetId,
  onSelectDataset,
  timeframe,
  onSelectTimeframe,
  rangeStartLocal,
  rangeEndLocal,
  onChangeRangeStartLocal,
  onChangeRangeEndLocal,
  onApplyRangePreset,
  params,
  onChangeParam,
  onResetParams,
  onResetPromotedBaseline,
  account,
  onChangeAccount,
  presets,
  selectedPresetId,
  onSelectPresetId,
  onSavePreset,
  onLoadPreset,
  onDeletePreset,
  storageError = null,
  validationErrors,
  isRunning,
  hasResult,
  onRunBacktest,
  onPinRun,
  onGoToDataManager,
}: StrategyConfigSidebarProps) {
  const [showAccountSection, setShowAccountSection] = useState(true);
  const [presetName, setPresetName] = useState('');
  const [savingPreset, setSavingPreset] = useState(false);
  const [resettingPromoted, setResettingPromoted] = useState(false);
  const [presetActionError, setPresetActionError] = useState<string | null>(null);

  const strategyDef = strategies.find((s) => s.id === selectedStrategyId) ?? strategies[0];
  const selectedDataset = datasets.find((d) => d.id === selectedDatasetId) ?? null;

  const groupedFields: Array<{
    group: StrategyParamGroup;
    title: string;
  }> = [
    { group: 'setup_trigger', title: 'معماری Setup و Trigger' },
    { group: 'key_levels', title: 'منبع سطح مرجع و سطوح مهم قیمتی' },
    { group: 'htf_levels', title: 'سطوح و فضای تایم‌فریم بالاتر (HTF)' },
    { group: 'psychology', title: 'فیلترهای روان‌شناسی بازار و تله جمعیت' },
    { group: 'indicators', title: 'اندیکاتورها و بازه بررسی' },
    { group: 'breakout', title: 'منطق شکست معنادار و چرخه بازیابی' },
    { group: 'filters', title: 'فیلترهای تایید سیگنال (حجم / RSI / HTF)' },
    { group: 'trend', title: 'شناسایی روند' },
    {
      group: 'risk',
      title:
        selectedStrategyId === 'fake_breakout_v1'
          ? 'مدیریت حد سود و حد ضرر (پوزیشن اول P1)'
          : 'مدیریت حد سود و حد ضرر',
    },
    { group: 'exit_management', title: 'مدیریت خروج، BE، Partial TP و Trailing' },
    { group: 'stage_p2', title: 'پوزیشن دوم (P2 — پس از حد ضرر P1)' },
    { group: 'stage_p3', title: 'پوزیشن سوم (P3 — پس از حد ضرر P2)' },
    {
      group: 'sizing',
      title:
        selectedStrategyId === 'fake_breakout_v1' || strategyDef?.isPromoted
          ? 'مدیریت حجم پوزیشن'
          : 'ضریب حجم پوزیشن‌ها (P1/P2/P3)',
    },
    { group: 'aux_breakout', title: 'فیک بریک‌اوت کمکی (مدیریت خروج)' },
  ];

  const isTargetPairMissing = (key: string): boolean => {
    if (selectedStrategyId !== 'fake_breakout_v1') return false;
    const isEmpty = (k: string) => {
      const val = params[k];
      return val === null || val === undefined || val === '';
    };
    const p1Pairs: Array<[string, string]> = [
      ['tpLongMult', 'longFixedTp'],
      ['slLongMult', 'longFixedSl'],
      ['tpShortMult', 'shortFixedTp'],
      ['slShortMult', 'shortFixedSl'],
    ];
    const p2Pairs: Array<[string, string]> = [
      ['p2TpLongMult', 'p2LongFixedTp'],
      ['p2SlLongMult', 'p2LongFixedSl'],
      ['p2TpShortMult', 'p2ShortFixedTp'],
      ['p2SlShortMult', 'p2ShortFixedSl'],
    ];
    const p3Pairs: Array<[string, string]> = [
      ['p3TpLongMult', 'p3LongFixedTp'],
      ['p3SlLongMult', 'p3LongFixedSl'],
      ['p3TpShortMult', 'p3ShortFixedTp'],
      ['p3SlShortMult', 'p3ShortFixedSl'],
    ];
    for (const [a, b] of p1Pairs) {
      if ((key === a || key === b) && isEmpty(a) && isEmpty(b)) return true;
    }
    if (Boolean(params.enableP2)) {
      for (const [a, b] of p2Pairs) {
        if ((key === a || key === b) && isEmpty(a) && isEmpty(b)) return true;
      }
    }
    if (Boolean(params.enableP2) && Boolean(params.enableP3)) {
      for (const [a, b] of p3Pairs) {
        if ((key === a || key === b) && isEmpty(a) && isEmpty(b)) return true;
      }
    }
    return false;
  };

  const handleSavePresetClick = async () => {
    const trimmed = presetName.trim();
    if (!trimmed || savingPreset) return;
    setSavingPreset(true);
    setPresetActionError(null);
    try {
      await onSavePreset(trimmed);
      setPresetName('');
    } catch (err) {
      setPresetActionError(err instanceof Error ? err.message : 'خطا در ذخیره‌سازی پریست');
    } finally {
      setSavingPreset(false);
    }
  };

  return (
    <aside className="w-full lg:w-[340px] shrink-0 bg-[#0e1420] border-b lg:border-b-0 lg:border-l border-slate-800 flex flex-col lg:min-h-0">
      <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <SlidersHorizontal className="w-4 h-4 text-sky-400 shrink-0" />
          <h2 className="text-sm font-semibold text-slate-100 truncate">تنظیمات استراتژی و بک‌تست</h2>
        </div>
        <button
          type="button"
          onClick={onResetParams}
          className="text-[11px] text-slate-400 hover:text-sky-300 cursor-pointer whitespace-nowrap"
        >
          بازنشانی
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
        {/* 1. Strategy selector */}
        <section className="space-y-1.5">
          <label htmlFor="strategy-select" className="block text-xs font-medium text-slate-300">
            استراتژی معاملاتی
          </label>
          <select
            id="strategy-select"
            value={selectedStrategyId}
            onChange={(e) => onSelectStrategy(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 py-2 text-xs text-slate-100 focus:outline-none focus:border-sky-500"
          >
            {strategies.map((st) => (
              <option key={st.id} value={st.id}>
                {st.name}
              </option>
            ))}
          </select>
          {strategyDef?.description && (
            <p className="text-[11px] leading-relaxed text-slate-400">{strategyDef.description}</p>
          )}
          {strategyDef?.isPromoted && onResetPromotedBaseline && (
            <button
              type="button"
              disabled={resettingPromoted}
              onClick={() => {
                setResettingPromoted(true);
                void Promise.resolve(onResetPromotedBaseline()).finally(() =>
                  setResettingPromoted(false)
                );
              }}
              className="w-full mt-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-violet-500/35 bg-violet-500/10 hover:bg-violet-500/20 px-2.5 py-1.5 text-[11px] font-medium text-violet-200 cursor-pointer disabled:opacity-50 transition-colors"
            >
              <RotateCcw className={`w-3.5 h-3.5 ${resettingPromoted ? 'animate-spin' : ''}`} />
              <span>بازگشت به نسخه تأییدشده پایه</span>
            </button>
          )}
        </section>

        {/* 2. Dataset & Timeframe & Range */}
        <section className="space-y-2.5 pt-3 border-t border-slate-800/80">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-200">داده و بازه تاریخی</span>
            {selectedDataset && (
              <span className="text-[11px] font-mono-tabular text-slate-400">
                {selectedDataset.candleCount.toLocaleString('en-US')} کندل پایه
              </span>
            )}
          </div>

          <div>
            <label htmlFor="strategy-dataset-select" className="block text-[11px] text-slate-400 mb-1">
              مجموعه داده دریافت‌شده
            </label>
            <select
              id="strategy-dataset-select"
              dir="ltr"
              value={selectedDatasetId}
              onChange={(e) => onSelectDataset(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-sky-500"
            >
              {datasets.map((ds) => (
                <option key={ds.id} value={ds.id}>
                  {ds.symbol} ({ds.exchange} · {(ds.marketType ?? 'spot').toUpperCase()} · {ds.baseTimeframe})
                </option>
              ))}
            </select>
          </div>

          {selectedDataset && (
            <div>
              <span className="block text-[11px] text-slate-400 mb-1">تایم‌فریم اجرا</span>
              <div
                dir="ltr"
                className="flex flex-wrap items-center gap-1 bg-[#0b0f17] border border-slate-800 rounded-lg p-1"
              >
                {selectedDataset.compatibleTimeframes.map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => onSelectTimeframe(tf)}
                    className={`px-2 py-1 rounded text-[11px] font-mono-tabular cursor-pointer transition-colors ${
                      timeframe === tf
                        ? 'bg-sky-500 text-slate-950 font-semibold'
                        : 'text-slate-300 hover:text-white hover:bg-slate-800'
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] text-slate-400">محدوده زمانی بک‌تست (UTC)</span>
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'all', label: 'همه' },
                    { id: '7d', label: '۷ر' },
                    { id: '30d', label: '۳۰ر' },
                    { id: '90d', label: '۹۰ر' },
                  ] as const
                ).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => onApplyRangePreset(p.id)}
                    className="px-1.5 py-0.5 rounded border border-slate-700 bg-[#0b0f17] hover:border-sky-500/60 text-[10px] text-slate-300 cursor-pointer"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-1 gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="bt-start-time" className="text-[11px] text-slate-400 shrink-0">
                  از:
                </label>
                <input
                  id="bt-start-time"
                  type="datetime-local"
                  dir="ltr"
                  value={rangeStartLocal}
                  onChange={(e) => onChangeRangeStartLocal(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-[#0b0f17] px-2 py-1 text-[11px] font-mono-tabular text-slate-200 focus:outline-none focus:border-sky-500"
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="bt-end-time" className="text-[11px] text-slate-400 shrink-0">
                  تا:
                </label>
                <input
                  id="bt-end-time"
                  type="datetime-local"
                  dir="ltr"
                  value={rangeEndLocal}
                  onChange={(e) => onChangeRangeEndLocal(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-[#0b0f17] px-2 py-1 text-[11px] font-mono-tabular text-slate-200 focus:outline-none focus:border-sky-500"
                />
              </div>
            </div>
          </div>
        </section>

        {/* 3. Dynamic Parameter Groups */}
        {strategyDef &&
          groupedFields.map((grp) => {
            const fields = strategyDef.parameterSchema.filter(
              (f) => f.group === grp.group && (!f.visibleWhen || f.visibleWhen(params))
            );
            if (fields.length === 0) return null;
            return (
              <section key={grp.group} className="space-y-2.5 pt-3 border-t border-slate-800/80">
                <h3 className="text-xs font-semibold text-slate-200">{grp.title}</h3>
                <div className="grid grid-cols-1 gap-2">
                  {fields.map((field) => {
                    const value = params[field.key];
                    if (field.type === 'select') {
                      const isAuxTfField = field.key === 'auxTimeframe';
                      const auxTfIncompatible =
                        isAuxTfField &&
                        selectedDataset !== null &&
                        !selectedDataset.compatibleTimeframes.includes(
                          String(value ?? '') as TimeframeId
                        );
                      return (
                        <div key={field.key} className="space-y-1">
                          <label
                            htmlFor={`param-${field.key}`}
                            title={field.description}
                            className="block text-[11px] text-slate-300"
                          >
                            {field.label}
                          </label>
                          <select
                            id={`param-${field.key}`}
                            value={String(value ?? '')}
                            onChange={(e) => onChangeParam(field.key, e.target.value)}
                            className={`w-full rounded-lg border px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none ${
                              auxTfIncompatible
                                ? 'border-rose-500/60 bg-rose-950/20 focus:border-rose-400'
                                : 'border-slate-700 bg-[#0b0f17] focus:border-sky-500'
                            }`}
                          >
                            {field.options?.map((opt) => {
                              const incompat =
                                isAuxTfField &&
                                selectedDataset !== null &&
                                !selectedDataset.compatibleTimeframes.includes(
                                  opt.value as TimeframeId
                                );
                              return (
                                <option key={opt.value} value={opt.value}>
                                  {incompat ? `${opt.label} (ناسازگار با پایه ${selectedDataset.baseTimeframe})` : opt.label}
                                </option>
                              );
                            })}
                          </select>
                          {auxTfIncompatible && selectedDataset && (
                            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 space-y-1.5 text-[10.5px] text-amber-200">
                              <div className="flex items-start gap-1.5">
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-300" />
                                <span>
                                  تایم‌فریم کمکی ({String(value)}) کوچک‌تر از داده پایه ({selectedDataset.baseTimeframe}) است و کندل مصنوعی ساخته نمی‌شود.
                                </span>
                              </div>
                              {onGoToDataManager && (
                                <button
                                  type="button"
                                  onClick={onGoToDataManager}
                                  className="px-2 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 font-medium cursor-pointer"
                                >
                                  دریافت داده پایه {String(value)} از صرافی
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    }

                    if (field.type === 'boolean') {
                      const checked = Boolean(value);
                      const isDisabled = Boolean(field.disabledWhen?.(params));
                      return (
                        <div key={field.key} className="space-y-1">
                          <label
                            htmlFor={`param-${field.key}`}
                            title={field.description}
                            className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 ${
                              isDisabled
                                ? 'border-slate-800/60 bg-[#0b0f17]/40 opacity-55 cursor-not-allowed'
                                : 'border-slate-800/90 bg-[#0b0f17]/70 cursor-pointer hover:border-slate-700'
                            }`}
                          >
                            <span className="text-[11px] text-slate-300 leading-tight">
                              {field.label}
                            </span>
                            <input
                              id={`param-${field.key}`}
                              type="checkbox"
                              checked={isDisabled ? false : checked}
                              disabled={isDisabled}
                              onChange={(e) => onChangeParam(field.key, e.target.checked)}
                              className="h-4 w-4 accent-sky-500 cursor-pointer disabled:cursor-not-allowed shrink-0"
                            />
                          </label>
                          {isDisabled && field.key === 'enableP3' && (
                            <p className="text-[10.5px] text-slate-400 px-1">
                              برای فعال‌سازی پوزیشن سوم (P3)، ابتدا پوزیشن دوم (P2) را فعال کنید.
                            </p>
                          )}
                        </div>
                      );
                    }

                    if (field.type === 'nullable_number') {
                      const isNull = value === null || value === undefined || value === '';
                      const pairMissing = isTargetPairMissing(field.key);
                      return (
                        <div key={field.key} className="flex items-center justify-between gap-2">
                          <label
                            htmlFor={`param-${field.key}`}
                            title={field.description}
                            className={`text-[11px] leading-tight ${
                              pairMissing ? 'text-rose-300' : 'text-slate-300'
                            }`}
                          >
                            {field.label}
                          </label>
                          <div className="flex items-center gap-1 shrink-0">
                            <input
                              id={`param-${field.key}`}
                              type="number"
                              dir="ltr"
                              min={field.min}
                              max={field.max}
                              step={field.step ?? 0.1}
                              placeholder={field.nullablePlaceholder ?? 'خالی'}
                              value={isNull ? '' : Number(value)}
                              onChange={(e) => {
                                const raw = e.target.value.trim();
                                if (raw === '') {
                                  onChangeParam(field.key, null);
                                  return;
                                }
                                const parsed = Number(raw);
                                onChangeParam(
                                  field.key,
                                  Number.isFinite(parsed) ? parsed : null
                                );
                              }}
                              className={`w-[88px] rounded border px-2 py-1 text-xs font-mono-tabular text-slate-100 text-right placeholder:text-slate-500 focus:outline-none ${
                                pairMissing
                                  ? 'border-rose-500/70 bg-rose-950/20 focus:border-rose-400'
                                  : 'border-slate-700 bg-[#0b0f17] focus:border-sky-500'
                              }`}
                            />
                            {!isNull ? (
                              <button
                                type="button"
                                aria-label={`پاک کردن ${field.label}`}
                                title="پاک کردن مقدار"
                                onClick={() => onChangeParam(field.key, null)}
                                className="text-[10px] text-slate-400 hover:text-rose-300 w-8 text-center cursor-pointer"
                              >
                                ×
                              </button>
                            ) : field.suffix ? (
                              <span
                                dir="ltr"
                                className="text-[10.5px] font-mono-tabular text-slate-500 w-8 text-left whitespace-nowrap"
                              >
                                {field.suffix}
                              </span>
                            ) : (
                              <span className="w-8" />
                            )}
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div key={field.key} className="flex items-center justify-between gap-2">
                        <label
                          htmlFor={`param-${field.key}`}
                          title={field.description}
                          className="text-[11px] text-slate-300 leading-tight"
                        >
                          {field.label}
                        </label>
                        <div className="flex items-center gap-1 shrink-0">
                          <input
                            id={`param-${field.key}`}
                            type="number"
                            dir="ltr"
                            min={field.min}
                            max={field.max}
                            step={field.step ?? 1}
                            value={Number(value ?? 0)}
                            onChange={(e) => {
                              const parsed = Number(e.target.value);
                              onChangeParam(field.key, Number.isFinite(parsed) ? parsed : 0);
                            }}
                            className="w-[88px] rounded border border-slate-700 bg-[#0b0f17] px-2 py-1 text-xs font-mono-tabular text-slate-100 text-right focus:outline-none focus:border-sky-500"
                          />
                          {field.suffix && (
                            <span
                              dir="ltr"
                              className="text-[10.5px] font-mono-tabular text-slate-400 w-8 text-left whitespace-nowrap"
                            >
                              {field.suffix}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}

        {/* 4. Account & Simulator Settings */}
        <section className="pt-3 border-t border-slate-800/80 space-y-2">
          <button
            type="button"
            onClick={() => setShowAccountSection((v) => !v)}
            className="w-full flex items-center justify-between text-xs font-semibold text-slate-200 cursor-pointer"
          >
            <span>مدیریت سرمایه و شبیه‌ساز اجرا</span>
            {showAccountSection ? (
              <ChevronUp className="w-4 h-4 text-slate-400" />
            ) : (
              <ChevronDown className="w-4 h-4 text-slate-400" />
            )}
          </button>

          {showAccountSection && (
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="acc-capital" className="text-[11px] text-slate-300">
                  سرمایه اولیه ($)
                </label>
                <input
                  id="acc-capital"
                  type="number"
                  dir="ltr"
                  min={10}
                  step={100}
                  value={account.initialCapital}
                  onChange={(e) =>
                    onChangeAccount({
                      ...account,
                      initialCapital: Math.max(10, Number(e.target.value) || 10000),
                    })
                  }
                  className="w-28 rounded border border-slate-700 bg-[#0b0f17] px-2 py-1 text-xs font-mono-tabular text-slate-100 text-right focus:outline-none focus:border-sky-500"
                />
              </div>

              <div className="flex items-center justify-between gap-2">
                <label htmlFor="acc-comm" className="text-[11px] text-slate-300">
                  کارمزد هر طرف (%)
                </label>
                <input
                  id="acc-comm"
                  type="number"
                  dir="ltr"
                  min={0}
                  max={5}
                  step={0.01}
                  value={account.commissionPct}
                  onChange={(e) =>
                    onChangeAccount({
                      ...account,
                      commissionPct: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-28 rounded border border-slate-700 bg-[#0b0f17] px-2 py-1 text-xs font-mono-tabular text-slate-100 text-right focus:outline-none focus:border-sky-500"
                />
              </div>

              <div className="flex items-center justify-between gap-2">
                <label htmlFor="acc-slip" className="text-[11px] text-slate-300">
                  لغزش قیمت / Slippage (%)
                </label>
                <input
                  id="acc-slip"
                  type="number"
                  dir="ltr"
                  min={0}
                  max={5}
                  step={0.01}
                  value={account.slippagePct}
                  onChange={(e) =>
                    onChangeAccount({
                      ...account,
                      slippagePct: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-28 rounded border border-slate-700 bg-[#0b0f17] px-2 py-1 text-xs font-mono-tabular text-slate-100 text-right focus:outline-none focus:border-sky-500"
                />
              </div>

              <div className="flex items-center justify-between gap-2">
                <label htmlFor="acc-qty-step" className="text-[11px] text-slate-300">
                  گام دقت حجم (Qty Step)
                </label>
                <input
                  id="acc-qty-step"
                  type="number"
                  dir="ltr"
                  min={0.000001}
                  step={0.0001}
                  value={account.qtyStep}
                  onChange={(e) =>
                    onChangeAccount({
                      ...account,
                      qtyStep: Math.max(0.000001, Number(e.target.value) || 0.0001),
                    })
                  }
                  className="w-28 rounded border border-slate-700 bg-[#0b0f17] px-2 py-1 text-xs font-mono-tabular text-slate-100 text-right focus:outline-none focus:border-sky-500"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="acc-exec-mode" className="block text-[11px] text-slate-300">
                  مدل اجرای چرخه‌های هم‌زمان
                </label>
                <select
                  id="acc-exec-mode"
                  value={account.executionMode}
                  onChange={(e) =>
                    onChangeAccount({
                      ...account,
                      executionMode: e.target.value as ExecutionMode,
                    })
                  }
                  className="w-full rounded border border-slate-700 bg-[#0b0f17] px-2 py-1.5 text-[11px] text-slate-100 focus:outline-none focus:border-sky-500"
                >
                  <option value="net_tv">پوزیشن خالص TradingView (بستن معکوس در چرخه جدید)</option>
                  <option value="isolated_hedge">ایزوله / هج مستقل (نگهداری هم‌زمان هر چرخه)</option>
                </select>
              </div>

              <div className="space-y-1">
                <label htmlFor="acc-ambig-policy" className="block text-[11px] text-slate-300">
                  برخورد هم‌زمان TP و SL در یک کندل
                </label>
                <select
                  id="acc-ambig-policy"
                  value={account.ambiguousBarPolicy}
                  onChange={(e) =>
                    onChangeAccount({
                      ...account,
                      ambiguousBarPolicy: e.target.value as AmbiguousBarPolicy,
                    })
                  }
                  className="w-full rounded border border-slate-700 bg-[#0b0f17] px-2 py-1.5 text-[11px] text-slate-100 focus:outline-none focus:border-sky-500"
                >
                  <option value="tv_ohlc">استاندارد TradingView (OHLC کندل)</option>
                  <option value="conservative_sl">محافظه‌کارانه (اولویت حد ضرر)</option>
                  <option value="optimistic_tp">خوش‌بینانه (اولویت حد سود)</option>
                </select>
              </div>
            </div>
          )}
        </section>

        {/* 5. Presets Save/Load */}
        <section className="pt-3 border-t border-slate-800/80 space-y-2">
          <span className="block text-xs font-semibold text-slate-200">پریست‌های ذخیره‌شده</span>
          {presets.length > 0 && (
            <div className="flex items-center gap-1.5">
              <select
                aria-label="انتخاب پریست ذخیره‌شده"
                value={presets.some((p) => p.id === selectedPresetId) ? selectedPresetId : ''}
                onChange={(e) => {
                  const id = e.target.value;
                  onSelectPresetId(id);
                  const found = presets.find((p) => p.id === id);
                  if (found) onLoadPreset(found);
                }}
                className="flex-1 rounded border border-slate-700 bg-[#0b0f17] px-2 py-1.5 text-xs text-slate-100"
              >
                <option value="">بارگذاری پریست...</option>
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {selectedPresetId && presets.some((p) => p.id === selectedPresetId) && (
                <button
                  type="button"
                  title="حذف پریست"
                  onClick={() => {
                    const id = selectedPresetId;
                    setPresetActionError(null);
                    void onDeletePreset(id)
                      .then(() => {
                        onSelectPresetId('');
                      })
                      .catch((err) => {
                        setPresetActionError(
                          err instanceof Error ? err.message : 'خطا در حذف پریست'
                        );
                      });
                  }}
                  className="p-1.5 rounded border border-slate-700 text-slate-400 hover:text-rose-400 hover:border-rose-500/40 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          <div className="flex items-center gap-1.5">
            <input
              type="text"
              placeholder="نام پریست جدید..."
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              className="flex-1 min-w-0 rounded border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
            />
            <button
              type="button"
              disabled={!presetName.trim() || savingPreset}
              onClick={handleSavePresetClick}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-xs text-slate-200 disabled:opacity-40 cursor-pointer shrink-0"
            >
              <BookmarkPlus className="w-3.5 h-3.5" />
              <span>ذخیره</span>
            </button>
          </div>

          {(presetActionError || storageError) && (
            <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">
              {presetActionError || storageError}
            </div>
          )}
        </section>

        {validationErrors.length > 0 && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 space-y-1">
            {validationErrors.map((err, i) => (
              <p key={i} className="text-[11px] text-rose-200">
                • {err}
              </p>
            ))}
          </div>
        )}
      </div>

      {/* Bottom Sticky Run Bar */}
      <div className="p-3 border-t border-slate-800 bg-[#0b0f17] flex items-center gap-2">
        <button
          type="button"
          disabled={isRunning || validationErrors.length > 0 || !selectedDataset}
          onClick={onRunBacktest}
          className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-45 text-xs font-bold text-slate-950 transition-colors cursor-pointer"
        >
          <Play className="w-3.5 h-3.5" />
          <span>{isRunning ? 'در حال شبیه‌سازی...' : 'اجرای بک‌تست'}</span>
        </button>

        {hasResult && (
          <button
            type="button"
            title="پین کردن نتیجه فعلی برای مقایسه"
            onClick={onPinRun}
            className="inline-flex items-center gap-1 px-3 py-2.5 rounded-lg border border-slate-700 bg-[#111827] hover:border-sky-500/60 text-xs text-slate-200 cursor-pointer shrink-0"
          >
            <Pin className="w-3.5 h-3.5 text-sky-400" />
            <span>پین</span>
          </button>
        )}
      </div>
    </aside>
  );
}
