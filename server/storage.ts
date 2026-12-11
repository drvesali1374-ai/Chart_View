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
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf-8');
  fs.renameSync(tmp, filePath);
}

export function listDatasets(): DatasetMetadata[] {
  ensureStorageDirs();
  return readJsonFile<DatasetMetadata[]>(DATASETS_FILE, []);
}

export function getDataset(id: string): DatasetMetadata | undefined {
  return listDatasets().find((d) => d.id === id);
}

export function upsertDataset(dataset: DatasetMetadata): void {
  const all = listDatasets();
  const idx = all.findIndex((d) => d.id === dataset.id);
  if (idx >= 0) {
    all[idx] = dataset;
  } else {
    all.unshift(dataset);
  }
  writeJsonAtomic(DATASETS_FILE, all);
}

export function deleteDataset(id: string): void {
  const remaining = listDatasets().filter((d) => d.id !== id);
  writeJsonAtomic(DATASETS_FILE, remaining);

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
  const candlePath = path.join(CANDLES_DIR, `${datasetId}.json`);
  return readJsonFile<Candle[]>(candlePath, []);
}

export function saveCandles(datasetId: string, candles: Candle[]): void {
  ensureStorageDirs();
  const candlePath = path.join(CANDLES_DIR, `${datasetId}.json`);
  writeJsonAtomic(candlePath, candles);
}

export function listJobs(): IngestionJob[] {
  ensureStorageDirs();
  return readJsonFile<IngestionJob[]>(JOBS_FILE, []);
}

export function getJob(jobId: string): IngestionJob | undefined {
  return listJobs().find((j) => j.id === jobId);
}

export function upsertJob(job: IngestionJob): void {
  const jobs = listJobs();
  const idx = jobs.findIndex((j) => j.id === job.id);
  if (idx >= 0) {
    jobs[idx] = job;
  } else {
    jobs.unshift(job);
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
