import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Download,
  FolderArchive,
  HardDrive,
  Power,
  RefreshCw,
  RotateCcw,
  Upload,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  getFullBackupExportUrl,
  importDatasetPackageRemote,
  importFullBackupRemote,
  listLocalBackupFilesRemote,
  saveLocalBackupRemote,
  shutdownServerRemote,
  type LocalBackupFileEntry,
  type SystemStatusInfo,
} from '../services/api';

interface OfflineBackupPanelProps {
  systemStatus: SystemStatusInfo | null;
  onRefreshConnectivity: () => Promise<void>;
  onBackupOrImportCompleted: (notice?: string) => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function OfflineBackupPanel({
  systemStatus,
  onRefreshConnectivity,
  onBackupOrImportCompleted,
}: OfflineBackupPanelProps) {
  const [checkingNet, setCheckingNet] = useState(false);
  const [localFiles, setLocalFiles] = useState<LocalBackupFileEntry[]>([]);
  const [backupsDir, setBackupsDir] = useState<string>('');
  const [loadingFiles, setLoadingFiles] = useState(false);

  const [datasetImportMode, setDatasetImportMode] = useState<'merge' | 'overwrite' | 'skip'>('merge');
  const [backupRestoreMode, setBackupRestoreMode] = useState<'merge' | 'replace'>('merge');
  const [pendingReplaceFileName, setPendingReplaceFileName] = useState<string | null>(null);
  const [pendingReplaceUpload, setPendingReplaceUpload] = useState<unknown | null>(null);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [panelNotice, setPanelNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [confirmShutdown, setConfirmShutdown] = useState(false);
  const [shutdownDone, setShutdownDone] = useState(false);

  const datasetFileRef = useRef<HTMLInputElement | null>(null);
  const backupFileRef = useRef<HTMLInputElement | null>(null);

  const refreshLocalBackups = useCallback(async () => {
    setLoadingFiles(true);
    try {
      const res = await listLocalBackupFilesRemote();
      setLocalFiles(res.files);
      setBackupsDir(res.backupsDir);
    } catch {
      // Ignore transient errors
    } finally {
      setLoadingFiles(false);
    }
  }, []);

  useEffect(() => {
    void refreshLocalBackups();
  }, [refreshLocalBackups]);

  const handleCheckConnectivity = async () => {
    setCheckingNet(true);
    try {
      await onRefreshConnectivity();
    } finally {
      setCheckingNet(false);
    }
  };

  const handleSaveLocalBackup = async () => {
    setBusyAction('save-local');
    setPanelNotice(null);
    try {
      const res = await saveLocalBackupRemote();
      await refreshLocalBackups();
      setPanelNotice({
        kind: 'ok',
        text: `فایل پشتیبان محلی با نام ${res.file.fileName} (${formatBytes(res.file.sizeBytes)}) ذخیره شد.`,
      });
    } catch (err) {
      setPanelNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'خطا در ذخیره فایل پشتیبان',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDatasetFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setBusyAction('import-dataset');
    setPanelNotice(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const res = await importDatasetPackageRemote(parsed, datasetImportMode);
      const warnSuffix = res.warnings.length > 0 ? ` (${res.warnings[0]})` : '';
      const msg =
        res.action === 'skipped'
          ? `مجموعه داده ${res.dataset.symbol} از قبل موجود بود و بدون تغییر رد شد.`
          : `بسته داده ${res.dataset.symbol} (${res.dataset.baseTimeframe}) با ${res.importedCandles.toLocaleString('en-US')} کندل و ${res.importedDrawings} ترسیم وارد شد.${warnSuffix}`;
      await onBackupOrImportCompleted();
      setPanelNotice({ kind: 'ok', text: msg });
    } catch (err) {
      setPanelNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'فایل بسته داده معتبر نیست یا در وارد کردن خطا رخ داد.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const executeBackupRestore = async (payload: { backup?: unknown; fileName?: string }, mode: 'merge' | 'replace') => {
    setBusyAction('restore-backup');
    setPanelNotice(null);
    try {
      const res = await importFullBackupRemote(payload, mode);
      setPendingReplaceFileName(null);
      setPendingReplaceUpload(null);
      await refreshLocalBackups();
      await onBackupOrImportCompleted();
      const safetyNote = res.safetyBackupFile
        ? ` | بکاپ اضطراری پیشین: ${res.safetyBackupFile}`
        : '';
      setPanelNotice({
        kind: 'ok',
        text: `بازیابی کامل انجام شد: ${res.restoredDatasets} مجموعه داده، ${res.restoredCandles.toLocaleString('en-US')} کندل، ${res.restoredDrawings} ترسیم و ${res.restoredPresets} تنظیمات استراتژی.${safetyNote}`,
      });
    } catch (err) {
      setPanelNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'خطا در بازیابی فایل پشتیبان کامل',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleBackupFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setPanelNotice(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      if (backupRestoreMode === 'replace') {
        setPendingReplaceFileName(null);
        setPendingReplaceUpload(parsed);
        return;
      }
      await executeBackupRestore({ backup: parsed }, backupRestoreMode);
    } catch (err) {
      setPanelNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'فایل پشتیبان معتبر نیست.',
      });
    }
  };

  const handleRestoreLocalFile = (fileName: string) => {
    if (backupRestoreMode === 'replace') {
      setPendingReplaceUpload(null);
      setPendingReplaceFileName(fileName);
      return;
    }
    void executeBackupRestore({ fileName }, backupRestoreMode);
  };

  const handleShutdownServer = async () => {
    setBusyAction('shutdown');
    try {
      await shutdownServerRemote();
      setShutdownDone(true);
      setConfirmShutdown(false);
      setPanelNotice({
        kind: 'ok',
        text: 'سرور محلی به‌صورت ایمن متوقف شد و پایگاه داده بسته شد. اکنون می‌توانید این تب مرورگر را ببندید.',
      });
    } catch (err) {
      setPanelNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'خطا در توقف سرور محلی',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const isOnline = systemStatus?.connectivity.online ?? true;

  return (
    <section className="xl:col-span-12 rounded-xl border border-slate-800 bg-[#111827] p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-lg bg-slate-800/80 text-sky-300 shrink-0">
            <HardDrive className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-slate-100">
                مدیریت انتقال داده، پشتیبان‌گیری کامل و وضعیت اجرا
              </h2>
              {systemStatus?.offlineMode && (
                <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  نسخه مستقل آفلاین
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              خروجی و ورودی تکی مجموعه داده‌ها، تهیه بکاپ کامل برنامه (داده‌ها، ترسیم‌ها، تنظیمات استراتژی و پریست‌ها) و بازیابی ایمن
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs ${
              isOnline
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
            }`}
          >
            {isOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
            <span>{isOnline ? 'متصل به اینترنت' : 'حالت آفلاین (بدون اینترنت)'}</span>
            {systemStatus?.connectivity.latencyMs !== null && systemStatus?.connectivity.latencyMs !== undefined && (
              <span dir="ltr" className="font-mono-tabular text-[11px] opacity-80">
                ({systemStatus.connectivity.latencyMs}ms)
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => void handleCheckConnectivity()}
            disabled={checkingNet}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0b0f17] hover:bg-slate-800 text-xs text-slate-200 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checkingNet ? 'animate-spin' : ''}`} />
            <span>بررسی مجدد اتصال</span>
          </button>

          {systemStatus?.offlineMode && !shutdownDone && (
            confirmShutdown ? (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleShutdownServer()}
                  disabled={busyAction === 'shutdown'}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-xs font-semibold text-white cursor-pointer"
                >
                  <Power className="w-3.5 h-3.5" />
                  <span>تأیید توقف سرور</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmShutdown(false)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-700 text-xs text-slate-300 hover:text-white cursor-pointer"
                >
                  انصراف
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmShutdown(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-xs text-rose-200 cursor-pointer"
              >
                <Power className="w-3.5 h-3.5" />
                <span>بستن امن سرور محلی</span>
              </button>
            )
          )}
        </div>
      </div>

      {systemStatus && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 rounded-lg border border-slate-800/80 bg-[#0b0f17] p-3 text-xs">
          <div className="min-w-0">
            <div className="text-slate-400 mb-0.5">مسیر پایگاه داده محلی (User Data):</div>
            <div dir="ltr" className="font-mono-tabular text-slate-200 truncate" title={systemStatus.dbPath}>
              {systemStatus.dbPath}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-slate-400 mb-0.5">مسیر پوشه پشتیبان‌ها (Backups):</div>
            <div dir="ltr" className="font-mono-tabular text-slate-200 truncate" title={backupsDir || systemStatus.backupsDir}>
              {backupsDir || systemStatus.backupsDir}
            </div>
          </div>
          <div className="flex items-center justify-between md:justify-end gap-4">
            <div>
              <div className="text-slate-400 mb-0.5">حجم داده‌های ذخیره‌شده:</div>
              <div className="font-mono-tabular text-slate-100">
                {systemStatus.datasetCount} مجموعه · {systemStatus.candleCount.toLocaleString('en-US')} کندل
              </div>
            </div>
          </div>
        </div>
      )}

      {panelNotice && (
        <div
          role={panelNotice.kind === 'err' ? 'alert' : 'status'}
          className={`flex items-center gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
            panelNotice.kind === 'ok'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
          }`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{panelNotice.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="rounded-xl border border-slate-800 bg-[#0b0f17] p-4 space-y-3.5">
          <div className="flex items-center gap-2">
            <FolderArchive className="w-4 h-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-slate-100">
              وارد کردن بسته مجموعه داده (.cvdata.json)
            </h3>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            فایل خروجی هر نماد (شامل کندل‌ها، فراداده و اشیای ترسیمی همان نمودار) را می‌توان بین نسخه آنلاین و آفلاین یا لپ‌تاپ دیگر جابه‌جا کرد. برای خروجی گرفتن هر نماد از دکمه <strong className="text-slate-200">خروجی</strong> در جدول بالا استفاده کنید.
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <div className="flex-1 min-w-[180px]">
              <label htmlFor="dataset-import-mode" className="block text-[11px] text-slate-400 mb-1">
                روش برخورد با داده هم‌شناسه
              </label>
              <select
                id="dataset-import-mode"
                value={datasetImportMode}
                onChange={(e) => setDatasetImportMode(e.target.value as 'merge' | 'overwrite' | 'skip')}
                className="w-full rounded-lg border border-slate-700 bg-[#111827] px-2.5 py-1.5 text-xs text-slate-100"
              >
                <option value="merge">ادغام کندل‌ها با داده موجود</option>
                <option value="overwrite">جایگزینی کامل مجموعه داده قبلی</option>
                <option value="skip">رد کردن در صورت وجود قبلی</option>
              </select>
            </div>

            <div className="pt-4">
              <input
                ref={datasetFileRef}
                type="file"
                accept=".json,.cvdata.json,application/json"
                onChange={(e) => void handleDatasetFileSelected(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => datasetFileRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 px-3.5 py-2 text-xs font-medium text-sky-200 disabled:opacity-50 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{busyAction === 'import-dataset' ? 'در حال وارد کردن...' : 'انتخاب و وارد کردن فایل داده'}</span>
              </button>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0b0f17] p-4 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Archive className="w-4 h-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-slate-100">
                پشتیبان‌گیری و بازیابی کامل برنامه (.cvbackup.json)
              </h3>
            </div>
            <div className="flex items-center gap-2">
              <a
                href={getFullBackupExportUrl()}
                download
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#111827] hover:bg-slate-800 px-3 py-1.5 text-xs text-slate-200"
              >
                <Download className="w-3.5 h-3.5" />
                <span>دانلود بکاپ کامل</span>
              </a>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleSaveLocalBackup()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 px-3 py-1.5 text-xs font-medium text-emerald-200 disabled:opacity-50 cursor-pointer"
              >
                <HardDrive className="w-3.5 h-3.5" />
                <span>{busyAction === 'save-local' ? 'در حال ذخیره...' : 'ذخیره در پوشه Backups'}</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex-1 min-w-[200px]">
              <label htmlFor="backup-restore-mode" className="block text-[11px] text-slate-400 mb-1">
                حالت بازیابی پشتیبان
              </label>
              <select
                id="backup-restore-mode"
                value={backupRestoreMode}
                onChange={(e) => {
                  setBackupRestoreMode(e.target.value as 'merge' | 'replace');
                  setPendingReplaceFileName(null);
                  setPendingReplaceUpload(null);
                }}
                className="w-full rounded-lg border border-slate-700 bg-[#111827] px-2.5 py-1.5 text-xs text-slate-100"
              >
                <option value="merge">ادغام ایمن با داده‌ها و تنظیمات فعلی</option>
                <option value="replace">جایگزینی کامل (با تهیه بکاپ اضطراری قبل از جایگزینی)</option>
              </select>
            </div>

            <div className="pt-4">
              <input
                ref={backupFileRef}
                type="file"
                accept=".json,.cvbackup.json,application/json"
                onChange={(e) => void handleBackupFileSelected(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => backupFileRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#111827] hover:bg-slate-800 px-3.5 py-2 text-xs text-slate-200 disabled:opacity-50 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>بازیابی از فایل روی سیستم</span>
              </button>
            </div>
          </div>

          {(pendingReplaceUpload || pendingReplaceFileName) && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-200">
              <span>
                در حالت جایگزینی کامل، تمام داده‌های فعلی با نسخه پشتیبان جایگزین می‌شوند (ابتدا یک بکاپ اضطراری در پوشه Backups ذخیره می‌شود). ادامه می‌دهید؟
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => {
                    if (pendingReplaceUpload) {
                      void executeBackupRestore({ backup: pendingReplaceUpload }, 'replace');
                    } else if (pendingReplaceFileName) {
                      void executeBackupRestore({ fileName: pendingReplaceFileName }, 'replace');
                    }
                  }}
                  className="px-3 py-1 rounded bg-amber-500 text-slate-950 font-semibold cursor-pointer"
                >
                  تأیید جایگزینی کامل
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPendingReplaceUpload(null);
                    setPendingReplaceFileName(null);
                  }}
                  className="px-2.5 py-1 rounded border border-amber-400/40 text-amber-200 cursor-pointer"
                >
                  انصراف
                </button>
              </div>
            </div>
          )}

          <div className="border-t border-slate-800 pt-3">
            <div className="flex items-center justify-between text-[11px] text-slate-400 mb-2">
              <span>فایل‌های پشتیبان موجود در پوشه محلی ({localFiles.length})</span>
              <button
                type="button"
                onClick={() => void refreshLocalBackups()}
                disabled={loadingFiles}
                className="text-sky-300 hover:text-sky-200 cursor-pointer"
              >
                به‌روزرسانی لیست
              </button>
            </div>
            {localFiles.length === 0 ? (
              <p className="text-xs text-slate-500 py-2">
                هنوز فایل پشتیبانی در پوشه Backups ذخیره نشده است.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-36 overflow-y-auto pl-1">
                {localFiles.map((f) => (
                  <div
                    key={f.fileName}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#111827] px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <span dir="ltr" className="font-mono-tabular text-slate-200 truncate">
                        {f.fileName}
                      </span>
                      <span dir="ltr" className="font-mono-tabular text-[11px] text-slate-500">
                        {formatBytes(f.sizeBytes)}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => handleRestoreLocalFile(f.fileName)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>بازیابی</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
