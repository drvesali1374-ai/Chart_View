import { Eye, EyeOff, Lock, Trash2, Unlock, X } from 'lucide-react';
import type { DisplayTimezone, DrawingObject, TimeframeId } from '../types/market';
import { formatPrice, formatTimestamp } from '../core/coordinates';

interface DrawingInspectorPanelProps {
  drawings: DrawingObject[];
  selectedDrawingId: string | null;
  activeTimeframe: TimeframeId;
  compatibleTimeframes: TimeframeId[];
  timezone: DisplayTimezone;
  onSelectDrawing: (id: string | null) => void;
  onUpdateDrawing: (drawing: DrawingObject, commitUndo?: boolean) => void;
  onDeleteDrawing: (id: string) => void;
  onClose: () => void;
}

const COLOR_SWATCHES = ['#38bdf8', '#10b981', '#f43f5e', '#f59e0b', '#a855f7', '#f8fafc'];

const TOOL_NAMES: Record<DrawingObject['type'], string> = {
  hline: 'خط افقی',
  vline: 'خط عمودی',
  trendline: 'خط روند',
  ray: 'نیم‌خط (Ray)',
  price_segment: 'پاره خط قیمتی',
  rectangle: 'مستطیل محدوده',
  ruler: 'خط‌کش اندازه‌گیری',
};

export function DrawingInspectorPanel({
  drawings,
  selectedDrawingId,
  activeTimeframe,
  compatibleTimeframes,
  timezone,
  onSelectDrawing,
  onUpdateDrawing,
  onDeleteDrawing,
  onClose,
}: DrawingInspectorPanelProps) {
  const selected = drawings.find((d) => d.id === selectedDrawingId) ?? null;

  const updateSelected = (patch: Partial<DrawingObject>, commit = true) => {
    if (!selected) return;
    onUpdateDrawing({ ...selected, ...patch, updatedAt: Date.now() }, commit);
  };

  const updateSelectedStyle = (stylePatch: Partial<DrawingObject['style']>, commit = true) => {
    if (!selected) return;
    onUpdateDrawing(
      {
        ...selected,
        style: { ...selected.style, ...stylePatch },
        updatedAt: Date.now(),
      },
      commit
    );
  };

  return (
    <aside className="w-72 shrink-0 border-r border-slate-800 bg-[#0e1420] flex flex-col h-full overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
        <h2 className="text-sm font-semibold text-slate-100">ابزارها و اشیای نمودار</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="بستن پنل اشیا"
          className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Object Tree List */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2 border-b border-slate-800">
        {drawings.length === 0 ? (
          <p className="text-xs text-slate-400 text-center py-6">
            هنوز ابزاری روی این نمودار رسم نشده است.
          </p>
        ) : (
          drawings.map((d) => {
            const isSel = d.id === selectedDrawingId;
            return (
              <div
                key={d.id}
                className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs transition-colors ${
                  isSel
                    ? 'border-sky-500/60 bg-sky-500/10 text-slate-100'
                    : 'border-slate-800 bg-[#0b0f17] text-slate-300 hover:border-slate-700'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectDrawing(d.id)}
                  className="flex items-center gap-2 min-w-0 flex-1 text-right cursor-pointer"
                >
                  <span
                    className="w-2.5 h-2.5 rounded-sm shrink-0"
                    style={{ backgroundColor: d.style.color }}
                  />
                  <span className="truncate font-medium">
                    {d.label ? `${TOOL_NAMES[d.type]} · ${d.label}` : TOOL_NAMES[d.type]}
                  </span>
                </button>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label={d.visible ? `مخفی کردن ${TOOL_NAMES[d.type]}` : `نمایش ${TOOL_NAMES[d.type]}`}
                    onClick={() => onUpdateDrawing({ ...d, visible: !d.visible, updatedAt: Date.now() }, true)}
                    className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
                  >
                    {d.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    aria-label={d.locked ? `باز کردن قفل ${TOOL_NAMES[d.type]}` : `قفل کردن ${TOOL_NAMES[d.type]}`}
                    onClick={() => onUpdateDrawing({ ...d, locked: !d.locked, updatedAt: Date.now() }, true)}
                    className={`p-1 rounded hover:bg-slate-800 cursor-pointer ${
                      d.locked ? 'text-amber-400' : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    {d.locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    aria-label={`حذف ${TOOL_NAMES[d.type]}`}
                    onClick={() => onDeleteDrawing(d.id)}
                    className="p-1 rounded text-slate-400 hover:text-rose-400 hover:bg-slate-800 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Selected Drawing Properties Editor */}
      {selected && (
        <div className="p-4 space-y-4 overflow-y-auto max-h-[55%] bg-[#111827]">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-200">
              تنظیمات {TOOL_NAMES[selected.type]}
            </span>
            <button
              type="button"
              onClick={() => onDeleteDrawing(selected.id)}
              className="text-xs text-rose-400 hover:text-rose-300 cursor-pointer"
            >
              حذف ابزار
            </button>
          </div>

          <div>
            <label htmlFor="drawing-label-input" className="block text-[11px] text-slate-400 mb-1">
              برچسب اختیاری
            </label>
            <input
              id="drawing-label-input"
              type="text"
              value={selected.label ?? ''}
              onChange={(e) => updateSelected({ label: e.target.value }, false)}
              onBlur={() => updateSelected({ label: selected.label }, true)}
              placeholder="مثلاً: محدوده حمایت کلیدی"
              className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <span className="block text-[11px] text-slate-400 mb-1.5">رنگ</span>
            <div className="flex items-center gap-2">
              {COLOR_SWATCHES.map((col) => (
                <button
                  key={col}
                  type="button"
                  aria-label={`انتخاب رنگ ${col}`}
                  onClick={() => updateSelectedStyle({ color: col, fillColor: col })}
                  className={`w-5 h-5 rounded-full border cursor-pointer ${
                    selected.style.color === col ? 'border-white scale-110' : 'border-slate-700'
                  }`}
                  style={{ backgroundColor: col }}
                />
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="drawing-width-select" className="block text-[11px] text-slate-400 mb-1">
                ضخامت خط
              </label>
              <select
                id="drawing-width-select"
                value={selected.style.lineWidth}
                onChange={(e) => updateSelectedStyle({ lineWidth: Number(e.target.value) })}
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 text-xs text-slate-100"
              >
                <option value={1}>1px</option>
                <option value={1.5}>1.5px</option>
                <option value={2}>2px</option>
                <option value={3}>3px</option>
                <option value={4}>4px</option>
              </select>
            </div>

            <div>
              <label htmlFor="drawing-style-select" className="block text-[11px] text-slate-400 mb-1">
                نوع خط
              </label>
              <select
                id="drawing-style-select"
                value={selected.style.lineStyle}
                onChange={(e) =>
                  updateSelectedStyle({
                    lineStyle: e.target.value as DrawingObject['style']['lineStyle'],
                  })
                }
                className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 text-xs text-slate-100"
              >
                <option value="solid">ممتد (Solid)</option>
                <option value="dashed">خط‌چین (Dashed)</option>
                <option value="dotted">نقطه‌چین (Dotted)</option>
              </select>
            </div>
          </div>

          {selected.type === 'rectangle' && (
            <div>
              <label htmlFor="drawing-opacity-range" className="block text-[11px] text-slate-400 mb-1">
                شفافیت پس‌زمینه ({Math.round(selected.style.fillOpacity * 100)}%)
              </label>
              <input
                id="drawing-opacity-range"
                type="range"
                min={0.05}
                max={0.6}
                step={0.05}
                value={selected.style.fillOpacity}
                onChange={(e) => updateSelectedStyle({ fillOpacity: Number(e.target.value) })}
                className="w-full accent-sky-500"
              />
            </div>
          )}

          {/* Timeframe Visibility Scope */}
          <div>
            <span className="block text-[11px] text-slate-400 mb-1.5">
              نمایش در تایم‌فریم‌ها
            </span>
            <div className="flex gap-1.5 mb-2">
              <button
                type="button"
                onClick={() => updateSelected({ visibleTimeframes: 'all' })}
                className={`flex-1 py-1 rounded text-[11px] font-medium cursor-pointer ${
                  selected.visibleTimeframes === 'all'
                    ? 'bg-sky-500 text-slate-950'
                    : 'bg-slate-800 text-slate-300'
                }`}
              >
                همه تایم‌فریم‌ها
              </button>
              <button
                type="button"
                onClick={() => updateSelected({ visibleTimeframes: [activeTimeframe] })}
                className={`flex-1 py-1 rounded text-[11px] font-medium cursor-pointer ${
                  selected.visibleTimeframes !== 'all'
                    ? 'bg-sky-500 text-slate-950'
                    : 'bg-slate-800 text-slate-300'
                }`}
              >
                انتخابی
              </button>
            </div>
            {selected.visibleTimeframes !== 'all' && (
              <div className="flex flex-wrap gap-1" dir="ltr">
                {compatibleTimeframes.map((tf) => {
                  const active = selected.visibleTimeframes.includes(tf);
                  return (
                    <button
                      key={tf}
                      type="button"
                      onClick={() => {
                        const curr =
                          selected.visibleTimeframes === 'all' ? [] : selected.visibleTimeframes;
                        const next = active ? curr.filter((t) => t !== tf) : [...curr, tf];
                        updateSelected({ visibleTimeframes: next.length > 0 ? next : [activeTimeframe] });
                      }}
                      className={`px-2 py-0.5 rounded text-[10px] font-mono-tabular cursor-pointer ${
                        active ? 'bg-sky-500/25 text-sky-300 border border-sky-500/50' : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {tf}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Domain Anchors Readout */}
          <div className="border-t border-slate-800 pt-2.5 space-y-1 text-[11px] font-mono-tabular text-slate-400" dir="ltr">
            {selected.anchors.map((a, idx) => (
              <div key={idx} className="flex items-center justify-between">
                <span>P{idx + 1}:</span>
                <span className="text-slate-300">
                  {formatPrice(a.price)} @ {formatTimestamp(a.timeMs, timezone)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </aside>
  );
}
