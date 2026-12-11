import fs from 'fs';
import path from 'path';
import type {
  Candle,
  DatasetMetadata,
  DrawingObject,
  IngestionJob,
} from '../src/types/market';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const CANDLES_DIR = path.join(DATA_DIR, 'candles');
const DATASETS_FILE = path.join(DATA_DIR, 'datasets.json');
const JOBS_FILE = path.join(DATA_DIR, 'jobs.json');
const DRAWINGS_FILE = path.join(DATA_DIR, 'drawings.json');

let tempCounter = 0;

// In-memory cache of loaded candle series to avoid repeated JSON.parse on 100k+ datasets
const candlesCache = new Map<string, Candle[]>();

// Per-key async serialization locks to prevent overlapping read-modify-write races
const keyLocks = new Map<string, Promise<unknown>>();

export async function withStorageLock<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
  const prev = keyLocks.get(key) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(() => fn());
  keyLocks.set(key, next);
  try {
    return await next;
  } finally {
    if (keyLocks.get(key) === next) {
      keyLocks.delete(key);
    }
  }
}

function ensureStorageDirs() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(CANDLES_DIR)) fs.mkdirSync(CANDLES_DIR, { recursive: true });
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf-8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath: string, data: unknown) {
  ensureStorageDirs();
  tempCounter = (tempCounter + 1) % 1_000_000;
  const tmp = `${filePath}.${process.pid}.${tempCounter}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf-8');
  fs.renameSync(tmp, filePath);
}

function normalizeDatasetRecord(d: DatasetMetadata): DatasetMetadata {
  return {
    ...d,
    marketType: d.marketType ?? 'spot',
  };
}

function normalizeJobRecord(j: IngestionJob): IngestionJob {
  return {
    ...j,
    marketType: j.marketType ?? 'spot',
  };
}

export function listDatasets(): DatasetMetadata[] {
  ensureStorageDirs();
  return readJsonFile<DatasetMetadata[]>(DATASETS_FILE, []).map(normalizeDatasetRecord);
}

export function getDataset(id: string): DatasetMetadata | undefined {
  return listDatasets().find((d) => d.id === id);
}

export function upsertDataset(dataset: DatasetMetadata): void {
  const normalized = normalizeDatasetRecord(dataset);
  const all = listDatasets();
  const idx = all.findIndex((d) => d.id === normalized.id);
  if (idx >= 0) {
    all[idx] = normalized;
  } else {
    all.unshift(normalized);
  }
  writeJsonAtomic(DATASETS_FILE, all);
}

export function deleteDataset(id: string): void {
  const remaining = listDatasets().filter((d) => d.id !== id);
  writeJsonAtomic(DATASETS_FILE, remaining);

  candlesCache.delete(id);
  const candlePath = path.join(CANDLES_DIR, `${id}.json`);
  if (fs.existsSync(candlePath)) {
    fs.unlinkSync(candlePath);
  }

  const jobs = listJobs().filter((j) => j.datasetId !== id);
  writeJsonAtomic(JOBS_FILE, jobs);

  const drawingsMap = readJsonFile<Record<string, DrawingObject[]>>(DRAWINGS_FILE, {});
  if (drawingsMap[id]) {
    delete drawingsMap[id];
    writeJsonAtomic(DRAWINGS_FILE, drawingsMap);
  }
}

export function loadCandles(datasetId: string): Candle[] {
  ensureStorageDirs();
  const cached = candlesCache.get(datasetId);
  if (cached) return cached;

  const candlePath = path.join(CANDLES_DIR, `${datasetId}.json`);
  const parsed = readJsonFile<Candle[]>(candlePath, []);
  if (candlesCache.size > 16) {
    const firstKey = candlesCache.keys().next().value;
    if (firstKey) candlesCache.delete(firstKey);
  }
  candlesCache.set(datasetId, parsed);
  return parsed;
}

export function saveCandles(datasetId: string, candles: Candle[]): void {
  ensureStorageDirs();
  candlesCache.set(datasetId, candles);
  const candlePath = path.join(CANDLES_DIR, `${datasetId}.json`);
  writeJsonAtomic(candlePath, candles);
}

export function listJobs(): IngestionJob[] {
  ensureStorageDirs();
  return readJsonFile<IngestionJob[]>(JOBS_FILE, []).map(normalizeJobRecord);
}

export function getJob(jobId: string): IngestionJob | undefined {
  return listJobs().find((j) => j.id === jobId);
}

export function upsertJob(job: IngestionJob): void {
  const normalized = normalizeJobRecord(job);
  const jobs = listJobs();
  const idx = jobs.findIndex((j) => j.id === normalized.id);
  if (idx >= 0) {
    jobs[idx] = normalized;
  } else {
    jobs.unshift(normalized);
  }
  writeJsonAtomic(JOBS_FILE, jobs);
}

export function getDrawings(datasetId: string): DrawingObject[] {
  ensureStorageDirs();
  const map = readJsonFile<Record<string, DrawingObject[]>>(DRAWINGS_FILE, {});
  return map[datasetId] ?? [];
}

export function saveDrawings(datasetId: string, drawings: DrawingObject[]): void {
  ensureStorageDirs();
  const map = readJsonFile<Record<string, DrawingObject[]>>(DRAWINGS_FILE, {});
  map[datasetId] = drawings;
  writeJsonAtomic(DRAWINGS_FILE, map);
}

export function clearStorageCacheForTests(): void {
  candlesCache.clear();
}
