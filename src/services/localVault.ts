import type { Candle, DatasetMetadata, DrawingObject } from '../types/market';
import type {
  PinnedStrategyRun,
  StrategyActiveConfig,
  StrategyPreset,
  WorkspacePersistedState,
} from '../types/strategy';

const DB_NAME = 'chart_view_vault';
const DB_VERSION = 1;

const STORES = {
  meta: 'meta',
  datasets: 'datasets',
  candles: 'candles',
  drawings: 'drawings',
  presets: 'presets',
  pinnedRuns: 'pinnedRuns',
  strategyConfigs: 'strategyConfigs',
  workspaceState: 'workspaceState',
} as const;

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openVaultDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORES.meta)) {
          db.createObjectStore(STORES.meta, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORES.datasets)) {
          db.createObjectStore(STORES.datasets, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORES.candles)) {
          db.createObjectStore(STORES.candles, { keyPath: 'datasetId' });
        }
        if (!db.objectStoreNames.contains(STORES.drawings)) {
          db.createObjectStore(STORES.drawings, { keyPath: 'datasetId' });
        }
        if (!db.objectStoreNames.contains(STORES.presets)) {
          db.createObjectStore(STORES.presets, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORES.pinnedRuns)) {
          db.createObjectStore(STORES.pinnedRuns, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORES.strategyConfigs)) {
          db.createObjectStore(STORES.strategyConfigs, { keyPath: 'strategyId' });
        }
        if (!db.objectStoreNames.contains(STORES.workspaceState)) {
          db.createObjectStore(STORES.workspaceState, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbGetAll<T>(db: IDBDatabase, storeName: string): Promise<T[]> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as T[]) ?? []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

function idbGet<T>(db: IDBDatabase, storeName: string, key: IDBValidKey): Promise<T | undefined> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

function idbPut(db: IDBDatabase, storeName: string, value: unknown): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function idbDelete(db: IDBDatabase, storeName: string, key: IDBValidKey): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function idbReplaceAll(db: IDBDatabase, storeName: string, items: unknown[]): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      store.clear();
      for (const item of items) {
        store.put(item);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getVaultEpoch(): Promise<string | null> {
  const db = await openVaultDb();
  if (!db) return null;
  const row = await idbGet<{ key: string; value: string }>(db, STORES.meta, 'db_epoch');
  return row?.value ?? null;
}

export async function setVaultEpoch(epoch: string): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  await idbPut(db, STORES.meta, { key: 'db_epoch', value: epoch });
}

export async function mirrorDatasetCandles(
  datasetId: string,
  version: number,
  candles: Candle[]
): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  await idbPut(db, STORES.candles, { datasetId, version, candles });
}

export async function getVaultDatasetCandleVersion(datasetId: string): Promise<number | null> {
  const db = await openVaultDb();
  if (!db) return null;
  const row = await idbGet<{ datasetId: string; version: number }>(db, STORES.candles, datasetId);
  return row ? row.version : null;
}

export async function mirrorDrawings(datasetId: string, drawings: DrawingObject[]): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  await idbPut(db, STORES.drawings, { datasetId, drawings });
}

export async function mirrorPreset(preset: StrategyPreset): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  await idbPut(db, STORES.presets, preset);
}

export async function removeVaultPreset(id: string): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  await idbDelete(db, STORES.presets, id);
}

export async function mirrorPinnedRun(run: PinnedStrategyRun): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  await idbPut(db, STORES.pinnedRuns, run);
}

export async function removeVaultPinnedRun(id: string): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  await idbDelete(db, STORES.pinnedRuns, id);
}

export async function removeVaultDataset(datasetId: string): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  await Promise.all([
    idbDelete(db, STORES.datasets, datasetId),
    idbDelete(db, STORES.candles, datasetId),
    idbDelete(db, STORES.drawings, datasetId),
  ]);
}

export async function mirrorStrategyConfig(config: StrategyActiveConfig): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  await idbPut(db, STORES.strategyConfigs, config);
}

export async function mirrorWorkspaceState(state: WorkspacePersistedState): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  await idbPut(db, STORES.workspaceState, { key: 'singleton', state });
}

export async function syncVaultFromServerSnapshot(snapshot: {
  dbEpoch: string;
  datasets: DatasetMetadata[];
  drawingsByDataset: Record<string, DrawingObject[]>;
  presets: StrategyPreset[];
  pinnedRuns: PinnedStrategyRun[];
  strategyConfigs: Record<string, StrategyActiveConfig>;
  workspaceState: WorkspacePersistedState;
}): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;

  const drawingRows = Object.entries(snapshot.drawingsByDataset).map(([datasetId, drawings]) => ({
    datasetId,
    drawings,
  }));

  await Promise.all([
    idbPut(db, STORES.meta, { key: 'db_epoch', value: snapshot.dbEpoch }),
    idbReplaceAll(db, STORES.datasets, snapshot.datasets),
    idbReplaceAll(db, STORES.drawings, drawingRows),
    idbReplaceAll(db, STORES.presets, snapshot.presets),
    idbReplaceAll(db, STORES.pinnedRuns, snapshot.pinnedRuns),
    idbReplaceAll(db, STORES.strategyConfigs, Object.values(snapshot.strategyConfigs)),
    idbPut(db, STORES.workspaceState, { key: 'singleton', state: snapshot.workspaceState }),
  ]);

  // Prune candle entries belonging to deleted datasets
  const activeIds = new Set(snapshot.datasets.map((d) => d.id));
  const candleRows = await idbGetAll<{ datasetId: string }>(db, STORES.candles);
  for (const row of candleRows) {
    if (!activeIds.has(row.datasetId)) {
      await idbDelete(db, STORES.candles, row.datasetId);
    }
  }
}

export interface VaultRestorePayload {
  datasets: DatasetMetadata[];
  drawingsByDataset: Record<string, DrawingObject[]>;
  presets: StrategyPreset[];
  pinnedRuns: PinnedStrategyRun[];
  strategyConfigs: StrategyActiveConfig[];
  workspaceState?: WorkspacePersistedState;
  candlesByDataset: Record<string, Candle[]>;
}

export async function readVaultRestorePayloadIfNeeded(params: {
  serverDbEpoch: string;
  serverDatasets: DatasetMetadata[];
  serverPresets: StrategyPreset[];
  serverPinnedRuns: PinnedStrategyRun[];
  serverStrategyConfigs: Record<string, StrategyActiveConfig>;
  serverDrawingsByDataset: Record<string, DrawingObject[]>;
}): Promise<VaultRestorePayload | null> {
  const db = await openVaultDb();
  if (!db) return null;

  const metaRow = await idbGet<{ key: string; value: string }>(db, STORES.meta, 'db_epoch');
  const vaultEpoch = metaRow?.value ?? null;
  if (!vaultEpoch || vaultEpoch === params.serverDbEpoch) {
    return null;
  }

  // Only attempt vault recovery when the server DB appears freshly initialized with no user artifacts
  const serverOnlyDefaultSim =
    params.serverDatasets.every((d) => d.exchange === 'simulator' && d.symbol === 'BTCUSDT') &&
    params.serverPresets.length === 0 &&
    params.serverPinnedRuns.length === 0 &&
    Object.keys(params.serverStrategyConfigs).length === 0 &&
    Object.values(params.serverDrawingsByDataset).every((arr) => arr.length === 0);

  if (!serverOnlyDefaultSim) {
    return null;
  }

  const [
    vaultDatasets,
    vaultCandleRows,
    vaultDrawingRows,
    vaultPresets,
    vaultPinnedRuns,
    vaultConfigs,
    vaultWorkspaceRow,
  ] = await Promise.all([
    idbGetAll<DatasetMetadata>(db, STORES.datasets),
    idbGetAll<{ datasetId: string; version: number; candles: Candle[] }>(db, STORES.candles),
    idbGetAll<{ datasetId: string; drawings: DrawingObject[] }>(db, STORES.drawings),
    idbGetAll<StrategyPreset>(db, STORES.presets),
    idbGetAll<PinnedStrategyRun>(db, STORES.pinnedRuns),
    idbGetAll<StrategyActiveConfig>(db, STORES.strategyConfigs),
    idbGet<{ key: string; state: WorkspacePersistedState }>(db, STORES.workspaceState, 'singleton'),
  ]);

  const hasUserArtifacts =
    vaultDatasets.some((d) => d.exchange !== 'simulator' || d.symbol !== 'BTCUSDT') ||
    vaultDatasets.length > params.serverDatasets.length ||
    vaultPresets.length > 0 ||
    vaultPinnedRuns.length > 0 ||
    vaultConfigs.length > 0 ||
    vaultDrawingRows.some((r) => r.drawings.length > 0);

  if (!hasUserArtifacts) {
    return null;
  }

  const drawingsByDataset: Record<string, DrawingObject[]> = {};
  for (const row of vaultDrawingRows) {
    drawingsByDataset[row.datasetId] = row.drawings;
  }

  const candlesByDataset: Record<string, Candle[]> = {};
  for (const row of vaultCandleRows) {
    if (Array.isArray(row.candles) && row.candles.length > 0) {
      candlesByDataset[row.datasetId] = row.candles;
    }
  }

  return {
    datasets: vaultDatasets,
    drawingsByDataset,
    presets: vaultPresets,
    pinnedRuns: vaultPinnedRuns,
    strategyConfigs: vaultConfigs,
    workspaceState: vaultWorkspaceRow?.state,
    candlesByDataset,
  };
}
