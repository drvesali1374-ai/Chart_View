import { Eye, EyeOff, Lock, Settings, Trash2, Unlock, X } from 'lucide-react';
import type { DrawingObject } from '../types/market';

export const DRAWING_TOOL_NAMES: Record<DrawingObject['type'], string> = {
  hline: 'خط افقی',
  vline: 'خط عمودی',
  trendline: 'خط روند',
  ray: 'نیم‌خط (Ray)',
  price_segment: 'پاره خط قیمتی',
  rectangle: 'مستطیل محدوده',
  ruler: 'خط‌کش اندازه‌گیری',
};

interface DrawingInspectorPanelProps {
  drawings: DrawingObject[];
  selectedDrawingId: string | null;
  settingsDrawingId: string | null;
  onSelectDrawing: (id: string | null) => void;
  onOpenSettings: (id: string) => void;
  onUpdateDrawing: (drawing: DrawingObject, commitUndo?: boolean) => void;
  onDeleteDrawing: (id: string) => void;
  onClose: () => void;
}

export function DrawingInspectorPanel({
  drawings,
  selectedDrawingId,
  settingsDrawingId,
  onSelectDrawing,
  onOpenSettings,
  onUpdateDrawing,
  onDeleteDrawing,
  onClose,
}: DrawingInspectorPanelProps) {
  return (
    <aside
      aria-label="پنل مدیریت اشیای نمودار"
      className="w-72 shrink-0 border-r border-slate-800 bg-[#0e1420] flex flex-col h-full overflow-hidden"
    >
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
      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {drawings.length === 0 ? (
          <p className="text-xs text-slate-400 text-center py-6">
            هنوز ابزاری روی این نمودار رسم نشده است.
          </p>
        ) : (
          drawings.map((d) => {
            const isSel = d.id === selectedDrawingId;
            const isSettingsOpen = d.id === settingsDrawingId;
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
                    {d.label ? `${DRAWING_TOOL_NAMES[d.type]} · ${d.label}` : DRAWING_TOOL_NAMES[d.type]}
                  </span>
                </button>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label={`تنظیمات ${DRAWING_TOOL_NAMES[d.type]}`}
                    title="تنظیمات ابزار"
                    onClick={() => {
                      onSelectDrawing(d.id);
                      onOpenSettings(d.id);
                    }}
                    className={`p-1 rounded hover:bg-slate-800 cursor-pointer ${
                      isSettingsOpen ? 'text-sky-400 bg-sky-500/15' : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    <Settings className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={d.visible ? `مخفی کردن ${DRAWING_TOOL_NAMES[d.type]}` : `نمایش ${DRAWING_TOOL_NAMES[d.type]}`}
                    onClick={() => onUpdateDrawing({ ...d, visible: !d.visible, updatedAt: Date.now() }, true)}
                    className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
                  >
                    {d.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    aria-label={d.locked ? `باز کردن قفل ${DRAWING_TOOL_NAMES[d.type]}` : `قفل کردن ${DRAWING_TOOL_NAMES[d.type]}`}
                    onClick={() => onUpdateDrawing({ ...d, locked: !d.locked, updatedAt: Date.now() }, true)}
                    className={`p-1 rounded hover:bg-slate-800 cursor-pointer ${
                      d.locked ? 'text-amber-400' : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    {d.locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    aria-label={`حذف ${DRAWING_TOOL_NAMES[d.type]}`}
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
    </aside>
  );
}
