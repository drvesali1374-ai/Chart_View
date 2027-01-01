import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type {
  AdaptiveChartOverlayData,
  DrawingObject,
  IngestionJob,
  StrategyOverlayDataset,
  TimeframeId,
} from './types/market';
import type {
  GeneralOptimizationRun,
  PinnedStrategyRun,
  StrategyActiveConfig,
  StrategyPreset,
  WorkspacePersistedState,
} from './types/strategy';
import type { PromotedStrategy } from './types/discovery';
import type { TrendForecastOverlayData } from './types/trendForensics';
import {
  checkConnectivityRemote,
  fetchDatasetCandles,
  fetchDatasets,
  fetchExchanges,
  fetchJobs,
  fetchPromotedStrategiesRemote,
  fetchSystemStatus,
  fetchWorkspaceBootstrap,
  patchWorkspaceStateRemote,
  restoreStorageCandlesRemote,
  restoreStorageMetadataRemote,
  saveStrategyActiveConfigRemote,
  type DatasetWithCompat,
  type ExchangeInfo,
  type SystemStatusInfo,
} from './services/api';
import { syncPromotedStrategies } from './core/strategies/registry';
import { getPromotedStrategyId } from './core/strategies/promotedAdapter';
import {
  getVaultDatasetCandleVersion,
  mirrorDatasetCandles,
  mirrorDrawings,
  mirrorPinnedRun,
  mirrorPreset,
  mirrorStrategyConfig,
  mirrorWorkspaceState,
  readVaultRestorePayloadIfNeeded,
  removeVaultDataset,
  removeVaultPinnedRun,
  removeVaultPreset,
  setVaultEpoch,
  syncVaultFromServerSnapshot,
} from './services/localVault';
import { TopNav, type ActiveSection } from './components/TopNav';
import { DataManagerView } from './components/DataManagerView';
import { ChartWorkspace, type ChartFocusRequest } from './components/ChartWorkspace';
import { StrategyWorkspace } from './components/StrategyWorkspace';
import { ResearchLabView } from './components/research/ResearchLabView';
import { DiscoveryView } from './components/discovery/DiscoveryView';
import { AdaptiveSystemView } from './components/adaptive/AdaptiveSystemView';
import { TrendForensicsView } from './components/trendForensics/TrendForensicsView';

const RESTORE_CANDLE_CHUNK_SIZE = 2000;

export default function App() {
  const [activeSection, setActiveSection] = useState<ActiveSection>('data');
  const [exchanges, setExchanges] = useState<ExchangeInfo[]>([]);
  const [datasets, setDatasets] = useState<DatasetWithCompat[]>([]);
  const [jobs, setJobs] = useState<IngestionJob[]>([]);
  const [selectedDatasetId, setSelectedDatasetId] = useState<string | null>(null);
  const [initialLoaded, setInitialLoaded] = useState(false);

  const [initialWorkspaceState, setInitialWorkspaceState] = useState<WorkspacePersistedState>({});
  const [initialStrategyConfigs, setInitialStrategyConfigs] = useState<
    Record<string, StrategyActiveConfig>
  >({});
  const [initialPresets, setInitialPresets] = useState<StrategyPreset[]>([]);
  const [initialPinnedRuns, setInitialPinnedRuns] = useState<PinnedStrategyRun[]>([]);
  const [initialOptimizationRuns, setInitialOptimizationRuns] = useState<GeneralOptimizationRun[]>([]);
  const [promotedStrategies, setPromotedStrategies] = useState<PromotedStrategy[]>([]);
  const [requestedStrategySelection, setRequestedStrategySelection] = useState<{
    strategyId: string;
    datasetId?: string;
    timeframe?: TimeframeId;
    nonce: number;
  } | null>(null);
  const [persistenceAlert, setPersistenceAlert] = useState<string | null>(null);
  const [systemStatus, setSystemStatus] = useState<SystemStatusInfo | null>(null);
  const [workspaceRevision, setWorkspaceRevision] = useState(0);

  const [activeStrategyOverlay, setActiveStrategyOverlay] = useState<{
    datasetId: string;
    timeframe: TimeframeId;
    overlay: StrategyOverlayDataset;
  } | null>(null);
  const [activeAdaptiveOverlay, setActiveAdaptiveOverlay] = useState<{
    datasetId: string;
    timeframe: TimeframeId;
    overlay: AdaptiveChartOverlayData;
  } | null>(null);
  const [activeTrendOverlay, setActiveTrendOverlay] = useState<{
    datasetId: string;
    timeframe: TimeframeId;
    overlay: TrendForecastOverlayData;
  } | null>(null);
  const [chartFocusRequest, setChartFocusRequest] = useState<ChartFocusRequest | null>(null);

  const workspaceStateRef = useRef<WorkspacePersistedState>({});
  const workspaceSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingWorkspacePatchRef = useRef<WorkspacePersistedState>({});
  const strategyConfigTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const mirroredDatasetVersionsRef = useRef<Map<string, number>>(new Map());

  const mirrorCompletedDatasetsToVault = useCallback(async (dsList: DatasetWithCompat[]) => {
    for (const ds of dsList) {
      if (ds.candleCount <= 0) continue;
      if (ds.status === 'fetching') continue;
      if (mirroredDatasetVersionsRef.current.get(ds.id) === ds.version) continue;
      try {
        const cachedVer = await getVaultDatasetCandleVersion(ds.id);
        if (cachedVer === ds.version) {
          mirroredDatasetVersionsRef.current.set(ds.id, ds.version);
          continue;
        }
        const series = await fetchDatasetCandles({
          datasetId: ds.id,
          timeframe: ds.baseTimeframe,
          order: 'asc',
        });
        await mirrorDatasetCandles(ds.id, ds.version, series.candles);
        mirroredDatasetVersionsRef.current.set(ds.id, ds.version);
      } catch {
        // Vault mirror failure is non-fatal
      }
    }
  }, []);

  const refreshAll = useCallback(async () => {
    const [dsList, jobList] = await Promise.all([fetchDatasets(), fetchJobs()]);
    setDatasets(dsList);
    setJobs(jobList);
    setSelectedDatasetId((prev) => {
      if (prev && dsList.some((d) => d.id === prev)) return prev;
      return dsList[0]?.id ?? null;
    });
    void mirrorCompletedDatasetsToVault(dsList);
    return { dsList, jobList };
  }, [mirrorCompletedDatasetsToVault]);

  useEffect(() => {
    let cancelled = false;

    async function bootstrap() {
      try {
        const [exList, boot, dsList, jobList, sysStatus, promList] = await Promise.all([
          fetchExchanges(),
          fetchWorkspaceBootstrap(),
          fetchDatasets(),
          fetchJobs(),
          fetchSystemStatus().catch(() => null),
          fetchPromotedStrategiesRemote().catch(() => [] as PromotedStrategy[]),
        ]);

        if (cancelled) return;
        syncPromotedStrategies(promList);
        setPromotedStrategies(promList);

        let activeBoot = boot;
        let activeDatasets = dsList;

        // Check if container disk was reset while browser IndexedDB vault holds user data
        const restorePayload = await readVaultRestorePayloadIfNeeded({
          serverDbEpoch: boot.dbEpoch,
          serverDatasets: dsList,
          serverPresets: boot.presets,
          serverPinnedRuns: boot.pinnedRuns,
          serverStrategyConfigs: boot.strategyConfigs,
          serverDrawingsByDataset: boot.drawingsByDataset,
        });

        if (restorePayload) {
          const restoreRes = await restoreStorageMetadataRemote({
            datasets: restorePayload.datasets,
            drawingsByDataset: restorePayload.drawingsByDataset,
            presets: restorePayload.presets,
            pinnedRuns: restorePayload.pinnedRuns,
            strategyConfigs: restorePayload.strategyConfigs,
            workspaceState: restorePayload.workspaceState,
          });
          for (const [dsId, candles] of Object.entries(restorePayload.candlesByDataset)) {
            for (let i = 0; i < candles.length; i += RESTORE_CANDLE_CHUNK_SIZE) {
              await restoreStorageCandlesRemote(
                dsId,
                candles.slice(i, i + RESTORE_CANDLE_CHUNK_SIZE)
              );
            }
          }
          await setVaultEpoch(restoreRes.dbEpoch);
          const [refreshedBoot, refreshedDs] = await Promise.all([
            fetchWorkspaceBootstrap(),
            fetchDatasets(),
          ]);
          activeBoot = refreshedBoot;
          activeDatasets = refreshedDs;
        }

        if (cancelled) return;

        setExchanges(exList);
        setDatasets(activeDatasets);
        setJobs(jobList);
        if (sysStatus) setSystemStatus(sysStatus);

        const ws = activeBoot.workspaceState ?? {};
        workspaceStateRef.current = ws;
        setInitialWorkspaceState(ws);
        setInitialStrategyConfigs(activeBoot.strategyConfigs ?? {});
        setInitialPresets(activeBoot.presets ?? []);
        setInitialPinnedRuns(activeBoot.pinnedRuns ?? []);
        setInitialOptimizationRuns(activeBoot.optimizationRuns ?? []);

        if (
          ws.activeSection === 'data' ||
          ws.activeSection === 'chart' ||
          ws.activeSection === 'strategy' ||
          ws.activeSection === 'research' ||
          ws.activeSection === 'discovery' ||
          ws.activeSection === 'adaptive'
        ) {
          setActiveSection(ws.activeSection);
        }

        const preferredDataset =
          ws.selectedDatasetId && activeDatasets.some((d) => d.id === ws.selectedDatasetId)
            ? ws.selectedDatasetId
            : activeDatasets[0]?.id ?? null;
        setSelectedDatasetId(preferredDataset);

        if (activeBoot.warnings.length > 0) {
          setPersistenceAlert(activeBoot.warnings.join(' | '));
        }

        setInitialLoaded(true);

        // Keep IndexedDB mirror aligned with server SQLite snapshot
        void syncVaultFromServerSnapshot({
          dbEpoch: activeBoot.dbEpoch,
          datasets: activeDatasets,
          drawingsByDataset: activeBoot.drawingsByDataset ?? {},
          presets: activeBoot.presets ?? [],
          pinnedRuns: activeBoot.pinnedRuns ?? [],
          strategyConfigs: activeBoot.strategyConfigs ?? {},
          workspaceState: ws,
        }).then(() => mirrorCompletedDatasetsToVault(activeDatasets));
      } catch (err) {
        if (cancelled) return;
        setPersistenceAlert(
          err instanceof Error
            ? `خطا در بازیابی وضعیت از پایگاه داده: ${err.message}`
            : 'خطا در بازیابی وضعیت از پایگاه داده'
        );
        setInitialLoaded(true);
      }
    }

    void bootstrap();
    return () => {
      cancelled = true;
      if (workspaceSaveTimerRef.current) clearTimeout(workspaceSaveTimerRef.current);
      for (const t of Object.values(strategyConfigTimersRef.current)) {
        clearTimeout(t);
      }
    };
  }, [mirrorCompletedDatasetsToVault]);

  // Poll while any ingestion job is active
  const hasRunningJob = jobs.some((j) => j.status === 'running' || j.status === 'queued');
  useEffect(() => {
    if (!hasRunningJob) return;
    const timer = setInterval(() => {
      void refreshAll().catch(() => {});
    }, 900);
    return () => clearInterval(timer);
  }, [hasRunningJob, refreshAll]);

  const queueWorkspacePatch = useCallback((patch: WorkspacePersistedState) => {
    const merged: WorkspacePersistedState = {
      ...workspaceStateRef.current,
      ...patch,
      ...(patch.strategyWorkspace
        ? {
            strategyWorkspace: {
              ...(workspaceStateRef.current.strategyWorkspace ?? {}),
              ...patch.strategyWorkspace,
            },
          }
        : {}),
      ...(patch.chartWorkspace
        ? {
            chartWorkspace: {
              ...(workspaceStateRef.current.chartWorkspace ?? {}),
              ...patch.chartWorkspace,
            },
          }
        : {}),
      ...(patch.dataManager
        ? {
            dataManager: {
              ...(workspaceStateRef.current.dataManager ?? {}),
              ...patch.dataManager,
            },
          }
        : {}),
      ...(patch.adaptiveWorkspace
        ? {
            adaptiveWorkspace: {
              ...(workspaceStateRef.current.adaptiveWorkspace ?? {}),
              ...patch.adaptiveWorkspace,
            },
          }
        : {}),
      ...(patch.trendForensicsWorkspace
        ? {
            trendForensicsWorkspace: {
              ...(workspaceStateRef.current.trendForensicsWorkspace ?? {}),
              ...patch.trendForensicsWorkspace,
            },
          }
        : {}),
    };
    workspaceStateRef.current = merged;
    void mirrorWorkspaceState(merged);

    pendingWorkspacePatchRef.current = {
      ...pendingWorkspacePatchRef.current,
      ...patch,
      ...(patch.strategyWorkspace
        ? {
            strategyWorkspace: {
              ...(pendingWorkspacePatchRef.current.strategyWorkspace ?? {}),
              ...patch.strategyWorkspace,
            },
          }
        : {}),
      ...(patch.chartWorkspace
        ? {
            chartWorkspace: {
              ...(pendingWorkspacePatchRef.current.chartWorkspace ?? {}),
              ...patch.chartWorkspace,
            },
          }
        : {}),
      ...(patch.dataManager
        ? {
            dataManager: {
              ...(pendingWorkspacePatchRef.current.dataManager ?? {}),
              ...patch.dataManager,
            },
          }
        : {}),
      ...(patch.adaptiveWorkspace
        ? {
            adaptiveWorkspace: {
              ...(pendingWorkspacePatchRef.current.adaptiveWorkspace ?? {}),
              ...patch.adaptiveWorkspace,
            },
          }
        : {}),
      ...(patch.trendForensicsWorkspace
        ? {
            trendForensicsWorkspace: {
              ...(pendingWorkspacePatchRef.current.trendForensicsWorkspace ?? {}),
              ...patch.trendForensicsWorkspace,
            },
          }
        : {}),
    };

    if (workspaceSaveTimerRef.current) {
      clearTimeout(workspaceSaveTimerRef.current);
    }
    workspaceSaveTimerRef.current = setTimeout(() => {
      const toSend = pendingWorkspacePatchRef.current;
      pendingWorkspacePatchRef.current = {};
      void patchWorkspaceStateRemote(toSend).catch((err) => {
        setPersistenceAlert(
          err instanceof Error ? `خطا در ذخیره وضعیت فضای کاری: ${err.message}` : 'خطا در ذخیره وضعیت'
        );
      });
    }, 300);
  }, []);

  const handleStrategyConfigChange = useCallback((config: StrategyActiveConfig) => {
    void mirrorStrategyConfig(config);
    const prevTimer = strategyConfigTimersRef.current[config.strategyId];
    if (prevTimer) clearTimeout(prevTimer);
    strategyConfigTimersRef.current[config.strategyId] = setTimeout(() => {
      void saveStrategyActiveConfigRemote(config.strategyId, {
        params: config.params,
        account: config.account,
        selectedPresetId: config.selectedPresetId ?? null,
        optimizerConfig: config.optimizerConfig ?? null,
      }).catch((err) => {
        setPersistenceAlert(
          err instanceof Error
            ? `خطا در ذخیره تنظیمات استراتژی: ${err.message}`
            : 'خطا در ذخیره تنظیمات استراتژی'
        );
      });
    }, 300);
  }, []);

  const handleSelectSection = useCallback(
    (section: ActiveSection) => {
      setActiveSection(section);
      queueWorkspacePatch({ activeSection: section });
    },
    [queueWorkspacePatch]
  );

  const handleSelectDataset = useCallback(
    (datasetId: string) => {
      setSelectedDatasetId(datasetId);
      queueWorkspacePatch({ selectedDatasetId: datasetId });
    },
    [queueWorkspacePatch]
  );

  const handleOpenInChart = (datasetId: string) => {
    handleSelectDataset(datasetId);
    handleSelectSection('chart');
  };

  const handleOpenStrategyInMainChart = useCallback(
    (focus?: Omit<ChartFocusRequest, 'nonce'>) => {
      if (focus) {
        handleSelectDataset(focus.datasetId);
        setChartFocusRequest({
          ...focus,
          nonce: Date.now(),
        });
      }
      handleSelectSection('chart');
    },
    [handleSelectDataset, handleSelectSection]
  );

  const handleDrawingsSynced = useCallback((datasetId: string, drawings: DrawingObject[]) => {
    void mirrorDrawings(datasetId, drawings);
  }, []);

  const handleDatasetDeleted = useCallback((datasetId: string) => {
    mirroredDatasetVersionsRef.current.delete(datasetId);
    void removeVaultDataset(datasetId);
  }, []);

  const handleRefreshConnectivity = useCallback(async () => {
    try {
      const connectivity = await checkConnectivityRemote();
      const updated = await fetchSystemStatus().catch(() => null);
      if (updated) {
        setSystemStatus(updated);
      } else {
        setSystemStatus((prev) => (prev ? { ...prev, connectivity } : prev));
      }
    } catch {
      // Non-fatal
    }
  }, []);

  const refreshPromotedStrategies = useCallback(async () => {
    try {
      const promList = await fetchPromotedStrategiesRemote();
      syncPromotedStrategies(promList);
      setPromotedStrategies(promList);
    } catch {
      // non-fatal
    }
  }, []);

  const handleOpenPromotedInStrategy = useCallback(
    async (promoted: PromotedStrategy) => {
      try {
        const promList = await fetchPromotedStrategiesRemote();
        syncPromotedStrategies(promList);
        setPromotedStrategies(promList);
      } catch {
        syncPromotedStrategies([promoted]);
        setPromotedStrategies((prev) => [promoted, ...prev.filter((p) => p.id !== promoted.id)]);
      }
      const targetStrategyId = getPromotedStrategyId(promoted.id);
      if (promoted.sourceDatasetId && datasets.some((d) => d.id === promoted.sourceDatasetId)) {
        setSelectedDatasetId(promoted.sourceDatasetId);
        queueWorkspacePatch({
          selectedDatasetId: promoted.sourceDatasetId,
          selectedStrategyId: targetStrategyId,
          activeSection: 'strategy',
        });
      } else {
        queueWorkspacePatch({
          selectedStrategyId: targetStrategyId,
          activeSection: 'strategy',
        });
      }
      setRequestedStrategySelection({
        strategyId: targetStrategyId,
        datasetId: promoted.sourceDatasetId,
        timeframe: promoted.sourceTimeframe,
        nonce: Date.now(),
      });
      setActiveSection('strategy');
    },
    [datasets, queueWorkspacePatch]
  );

  const handleBackupOrImportCompleted = useCallback(async () => {
    mirroredDatasetVersionsRef.current.clear();
    const [boot, dsList, jobList, sysStatus, promList] = await Promise.all([
      fetchWorkspaceBootstrap(),
      fetchDatasets(),
      fetchJobs(),
      fetchSystemStatus().catch(() => null),
      fetchPromotedStrategiesRemote().catch(() => [] as PromotedStrategy[]),
    ]);
    syncPromotedStrategies(promList);
    setPromotedStrategies(promList);
    setDatasets(dsList);
    setJobs(jobList);
    if (sysStatus) setSystemStatus(sysStatus);

    const ws = boot.workspaceState ?? {};
    workspaceStateRef.current = ws;
    setInitialWorkspaceState(ws);
    setInitialStrategyConfigs(boot.strategyConfigs ?? {});
    setInitialPresets(boot.presets ?? []);
    setInitialPinnedRuns(boot.pinnedRuns ?? []);
    setInitialOptimizationRuns(boot.optimizationRuns ?? []);
    setSelectedDatasetId((prev) => {
      if (prev && dsList.some((d) => d.id === prev)) return prev;
      return dsList[0]?.id ?? null;
    });

    await syncVaultFromServerSnapshot({
      dbEpoch: boot.dbEpoch,
      datasets: dsList,
      drawingsByDataset: boot.drawingsByDataset ?? {},
      presets: boot.presets ?? [],
      pinnedRuns: boot.pinnedRuns ?? [],
      strategyConfigs: boot.strategyConfigs ?? {},
      workspaceState: ws,
    });
    void mirrorCompletedDatasetsToVault(dsList);
    setWorkspaceRevision((v) => v + 1);
  }, [mirrorCompletedDatasetsToVault]);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0b0f17] text-slate-100 overflow-hidden">
      <TopNav
        activeSection={activeSection}
        onSelectSection={handleSelectSection}
        onPrimaryAction={() =>
          handleSelectSection(
            activeSection === 'data'
              ? 'chart'
              : activeSection === 'chart'
                ? 'strategy'
                : activeSection === 'strategy'
                  ? 'discovery'
                  : activeSection === 'research'
                    ? 'discovery'
                    : activeSection === 'discovery'
                      ? 'adaptive'
                      : 'chart'
          )
        }
      />

      {persistenceAlert && (
        <div
          role="alert"
          className="shrink-0 flex items-center justify-between gap-3 bg-amber-500/15 border-b border-amber-500/35 px-4 py-2 text-xs text-amber-200"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-300" />
            <span className="truncate">{persistenceAlert}</span>
          </div>
          <button
            type="button"
            aria-label="بستن پیام خطا"
            onClick={() => setPersistenceAlert(null)}
            className="p-0.5 text-amber-300 hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {!initialLoaded ? (
        <div className="flex-1 flex items-center justify-center text-sm text-slate-400">
          در حال آماده‌سازی محیط تحلیل بازار...
        </div>
      ) : (
        <>
          {activeSection === 'data' && (
            <DataManagerView
              exchanges={exchanges}
              datasets={datasets}
              jobs={jobs}
              selectedDatasetId={selectedDatasetId}
              onSelectDataset={handleSelectDataset}
              onOpenInChart={handleOpenInChart}
              onRefreshAll={async () => {
                await refreshAll();
              }}
              initialDataState={initialWorkspaceState.dataManager}
              onDataStateChange={(patch) => queueWorkspacePatch({ dataManager: patch })}
              onDatasetDeleted={handleDatasetDeleted}
              systemStatus={systemStatus}
              onRefreshConnectivity={handleRefreshConnectivity}
              onBackupOrImportCompleted={handleBackupOrImportCompleted}
            />
          )}
          {activeSection === 'chart' && (
            <ChartWorkspace
              key={`chart-${workspaceRevision}`}
              datasets={datasets}
              selectedDatasetId={selectedDatasetId}
              onSelectDataset={handleSelectDataset}
              onGoToDataManager={() => handleSelectSection('data')}
              strategyOverlay={activeStrategyOverlay}
              adaptiveOverlay={activeAdaptiveOverlay}
              trendForecastOverlay={activeTrendOverlay}
              focusRequest={chartFocusRequest}
              onGoToStrategy={() => handleSelectSection('strategy')}
              onGoToAdaptive={() => handleSelectSection('adaptive')}
              onGoToTrendForensics={() => handleSelectSection('trend_forensics')}
              initialChartState={initialWorkspaceState.chartWorkspace}
              onChartStateChange={(patch) => queueWorkspacePatch({ chartWorkspace: patch })}
              onDrawingsSynced={handleDrawingsSynced}
            />
          )}
          <div className={activeSection === 'strategy' ? 'flex-1 flex min-h-0 overflow-hidden' : 'hidden'}>
            <StrategyWorkspace
              key={`strategy-${workspaceRevision}`}
              datasets={datasets}
              selectedDatasetId={selectedDatasetId}
              onSelectDataset={handleSelectDataset}
              onGoToDataManager={() => handleSelectSection('data')}
              onSyncOverlay={setActiveStrategyOverlay}
              onOpenInMainChart={handleOpenStrategyInMainChart}
              promotedStrategies={promotedStrategies}
              requestedStrategySelection={requestedStrategySelection}
              initialWorkspaceState={initialWorkspaceState}
              initialStrategyConfigs={initialStrategyConfigs}
              initialPresets={initialPresets}
              initialPinnedRuns={initialPinnedRuns}
              initialOptimizationRuns={initialOptimizationRuns}
              onWorkspaceStateChange={queueWorkspacePatch}
              onStrategyConfigChange={handleStrategyConfigChange}
              onPresetSaved={(preset) => void mirrorPreset(preset)}
              onPresetDeleted={(id) => void removeVaultPreset(id)}
              onPinnedRunSaved={(run) => void mirrorPinnedRun(run)}
              onPinnedRunDeleted={(id) => void removeVaultPinnedRun(id)}
            />
          </div>
          {activeSection === 'research' && (
            <ResearchLabView
              datasets={datasets}
              jobs={jobs}
              selectedDatasetId={selectedDatasetId}
              onSelectDataset={handleSelectDataset}
              onRefreshDatasets={() => void refreshAll()}
            />
          )}
          {activeSection === 'discovery' && (
            <DiscoveryView
              datasets={datasets}
              selectedDatasetId={selectedDatasetId}
              onPromotedChanged={refreshPromotedStrategies}
              onOpenPromotedInStrategy={(p) => void handleOpenPromotedInStrategy(p)}
              onOpenOverlayOnChart={(payload) => {
                setActiveStrategyOverlay(payload);
                handleSelectDataset(payload.datasetId);
                const trades = payload.overlay.trades ?? [];
                if (trades.length > 0) {
                  const focusSlice = trades.slice(-Math.min(trades.length, 6));
                  const minT = Math.min(...focusSlice.map((t) => t.entryTimeMs));
                  const maxT = Math.max(
                    ...focusSlice.map((t) => t.exitTimeMs ?? t.entryTimeMs)
                  );
                  setChartFocusRequest({
                    datasetId: payload.datasetId,
                    timeframe: payload.timeframe,
                    startTimeMs: minT,
                    endTimeMs: maxT,
                    nonce: Date.now(),
                  });
                } else {
                  setChartFocusRequest({
                    datasetId: payload.datasetId,
                    timeframe: payload.timeframe,
                    startTimeMs: 0,
                    endTimeMs: 0,
                    nonce: Date.now(),
                  });
                }
                handleSelectSection('chart');
              }}
            />
          )}
          <div className={activeSection === 'adaptive' ? 'flex-1 flex min-h-0 overflow-hidden' : 'hidden'}>
            <AdaptiveSystemView
              datasets={datasets}
              selectedDatasetId={selectedDatasetId}
              promotedStrategies={promotedStrategies}
              initialAdaptiveState={initialWorkspaceState.adaptiveWorkspace}
              onSelectDataset={handleSelectDataset}
              onAdaptiveStateChange={(patch) => queueWorkspacePatch({ adaptiveWorkspace: patch })}
              onSendOverlayToChart={(payload) => {
                setActiveAdaptiveOverlay(payload);
                handleSelectDataset(payload.datasetId);
                const markers = payload.overlay.markers;
                if (markers.length > 0) {
                  const recent = markers.slice(-Math.min(markers.length, 6));
                  setChartFocusRequest({
                    datasetId: payload.datasetId,
                    timeframe: payload.timeframe,
                    startTimeMs: Math.min(...recent.map((m) => m.timeMs)),
                    endTimeMs: Math.max(...recent.map((m) => m.timeMs)),
                    nonce: Date.now(),
                  });
                }
                handleSelectSection('chart');
              }}
            />
          </div>
          <div className={activeSection === 'trend_forensics' ? 'flex-1 flex min-h-0 overflow-hidden' : 'hidden'}>
            <TrendForensicsView
              datasets={datasets}
              selectedDatasetId={selectedDatasetId}
              initialState={initialWorkspaceState.trendForensicsWorkspace}
              onStateChange={(patch) => queueWorkspacePatch({ trendForensicsWorkspace: patch })}
              onSendOverlayToChart={(payload) => {
                setActiveTrendOverlay({
                  datasetId: payload.datasetId,
                  timeframe: payload.timeframe,
                  overlay: payload.overlay,
                });
                handleSelectDataset(payload.datasetId);
                if (
                  typeof payload.focusStartMs === 'number' &&
                  typeof payload.focusEndMs === 'number' &&
                  payload.focusEndMs >= payload.focusStartMs &&
                  payload.focusStartMs > 0
                ) {
                  setChartFocusRequest({
                    datasetId: payload.datasetId,
                    timeframe: payload.timeframe,
                    startTimeMs: payload.focusStartMs,
                    endTimeMs: payload.focusEndMs,
                    nonce: Date.now(),
                  });
                } else if (payload.overlay.markers.length > 0) {
                  const recent = payload.overlay.markers.slice(-Math.min(payload.overlay.markers.length, 10));
                  setChartFocusRequest({
                    datasetId: payload.datasetId,
                    timeframe: payload.timeframe,
                    startTimeMs: Math.min(...recent.map((m) => m.firstKnownAtMs)),
                    endTimeMs: Math.max(...recent.map((m) => m.firstKnownAtMs)),
                    nonce: Date.now(),
                  });
                }
                handleSelectSection('chart');
              }}
            />
          </div>
        </>
      )}
    </div>
  );
}
