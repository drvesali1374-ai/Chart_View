import { Trash2, X } from 'lucide-react';
import type { DisplayTimezone, DrawingObject, TimeframeId } from '../types/market';
import { formatPrice, formatTimestamp, normalizeDrawingStyle } from '../core/coordinates';
import { DRAWING_TOOL_NAMES } from './DrawingInspectorPanel';

interface DrawingSettingsPanelProps {
  drawing: DrawingObject;
  activeTimeframe: TimeframeId;
  compatibleTimeframes: TimeframeId[];
  timezone: DisplayTimezone;
  onUpdateDrawing: (drawing: DrawingObject, commitUndo?: boolean) => void;
  onDeleteDrawing: (id: string) => void;
  onClose: () => void;
}

const COLOR_SWATCHES = ['#38bdf8', '#10b981', '#f43f5e', '#f59e0b', '#a855f7', '#f8fafc'];
const LINE_WIDTH_OPTIONS = [1, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6];

export function DrawingSettingsPanel({
  drawing,
  activeTimeframe,
  compatibleTimeframes,
  timezone,
  onUpdateDrawing,
  onDeleteDrawing,
  onClose,
}: DrawingSettingsPanelProps) {
  const style = normalizeDrawingStyle(drawing.style);

  const updateDrawing = (patch: Partial<DrawingObject>, commit = true) => {
    onUpdateDrawing({ ...drawing, ...patch, updatedAt: Date.now() }, commit);
  };

  const updateStyle = (stylePatch: Partial<DrawingObject['style']>, commit = true) => {
    onUpdateDrawing(
      {
        ...drawing,
        style: { ...style, ...stylePatch },
        updatedAt: Date.now(),
      },
      commit
    );
  };

  const hasFill = drawing.type === 'rectangle' || drawing.type === 'ruler';

  return (
    <aside
      aria-label="تنظیمات ابزار ترسیمی"
      className="w-72 shrink-0 border-r border-slate-800 bg-[#111827] flex flex-col h-full overflow-hidden shadow-2xl"
    >
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800 bg-[#0e1420]">
        <h2 className="text-sm font-semibold text-slate-100">
          تنظیمات {DRAWING_TOOL_NAMES[drawing.type]}
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="بستن تنظیمات ابزار"
          className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <div>
          <label htmlFor="drawing-label-input" className="block text-[11px] text-slate-400 mb-1">
            برچسب اختیاری
          </label>
          <input
            id="drawing-label-input"
            type="text"
            value={drawing.label ?? ''}
            onChange={(e) => updateDrawing({ label: e.target.value }, false)}
            onBlur={() => updateDrawing({ label: drawing.label }, true)}
            placeholder="مثلاً: محدوده حمایت کلیدی"
            className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-sky-500"
          />
        </div>

        <div>
          <span className="block text-[11px] text-slate-400 mb-1.5">رنگ خط و محدوده</span>
          <div className="flex items-center gap-2">
            {COLOR_SWATCHES.map((col) => (
              <button
                key={col}
                type="button"
                aria-label={`انتخاب رنگ ${col}`}
                onClick={() => updateStyle({ color: col, fillColor: col })}
                className={`w-5 h-5 rounded-full border cursor-pointer ${
                  style.color === col ? 'border-white scale-110' : 'border-slate-700'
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
              value={style.lineWidth}
              onChange={(e) => updateStyle({ lineWidth: Number(e.target.value) })}
              className="w-full rounded-md border border-slate-700 bg-[#0b0f17] px-2 py-1 text-xs font-mono-tabular text-slate-100"
            >
              {LINE_WIDTH_OPTIONS.map((w) => (
                <option key={w} value={w}>
                  {w}px
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="drawing-style-select" className="block text-[11px] text-slate-400 mb-1">
              نوع خط
            </label>
            <select
              id="drawing-style-select"
              value={style.lineStyle}
              onChange={(e) =>
                updateStyle({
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

        <div>
          <label htmlFor="drawing-stroke-opacity-range" className="block text-[11px] text-slate-400 mb-1">
            شفافیت خط / حاشیه ({Math.round((style.strokeOpacity ?? 1) * 100)}%)
          </label>
          <input
            id="drawing-stroke-opacity-range"
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={style.strokeOpacity ?? 1}
            onChange={(e) => updateStyle({ strokeOpacity: Number(e.target.value) })}
            className="w-full accent-sky-500"
          />
        </div>

        {hasFill && (
          <div>
            <label htmlFor="drawing-fill-opacity-range" className="block text-[11px] text-slate-400 mb-1">
              شفافیت پس‌زمینه ({Math.round(style.fillOpacity * 100)}%)
            </label>
            <input
              id="drawing-fill-opacity-range"
              type="range"
              min={0}
              max={0.8}
              step={0.05}
              value={style.fillOpacity}
              onChange={(e) => updateStyle({ fillOpacity: Number(e.target.value) })}
              className="w-full accent-sky-500"
            />
          </div>
        )}

        <div>
          <span className="block text-[11px] text-slate-400 mb-1.5">نمایش در تایم‌فریم‌ها</span>
          <div className="flex gap-1.5 mb-2">
            <button
              type="button"
              onClick={() => updateDrawing({ visibleTimeframes: 'all' })}
              className={`flex-1 py-1 rounded text-[11px] font-medium cursor-pointer ${
                drawing.visibleTimeframes === 'all'
                  ? 'bg-sky-500 text-slate-950'
                  : 'bg-slate-800 text-slate-300'
              }`}
            >
              همه تایم‌فریم‌ها
            </button>
            <button
              type="button"
              onClick={() => updateDrawing({ visibleTimeframes: [activeTimeframe] })}
              className={`flex-1 py-1 rounded text-[11px] font-medium cursor-pointer ${
                drawing.visibleTimeframes !== 'all'
                  ? 'bg-sky-500 text-slate-950'
                  : 'bg-slate-800 text-slate-300'
              }`}
            >
              انتخابی
            </button>
          </div>
          {drawing.visibleTimeframes !== 'all' && (
            <div className="flex flex-wrap gap-1" dir="ltr">
              {compatibleTimeframes.map((tf) => {
                const active = drawing.visibleTimeframes.includes(tf);
                return (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => {
                      const curr =
                        drawing.visibleTimeframes === 'all' ? [] : drawing.visibleTimeframes;
                      const next = active ? curr.filter((t) => t !== tf) : [...curr, tf];
                      updateDrawing({ visibleTimeframes: next.length > 0 ? next : [activeTimeframe] });
                    }}
                    className={`px-2 py-0.5 rounded text-[10px] font-mono-tabular cursor-pointer ${
                      active
                        ? 'bg-sky-500/25 text-sky-300 border border-sky-500/50'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {tf}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div
          className="border-t border-slate-800 pt-2.5 space-y-1 text-[11px] font-mono-tabular text-slate-400"
          dir="ltr"
        >
          {drawing.anchors.map((a, idx) => (
            <div key={idx} className="flex items-center justify-between">
              <span>P{idx + 1}:</span>
              <span className="text-slate-300">
                {formatPrice(a.price)} @ {formatTimestamp(a.timeMs, timezone)}
              </span>
            </div>
          ))}
        </div>

        <div className="pt-2 border-t border-slate-800 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
          >
            بستن تنظیمات
          </button>
          <button
            type="button"
            onClick={() => onDeleteDrawing(drawing.id)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 text-xs text-rose-300 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>حذف</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
