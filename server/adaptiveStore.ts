import type { AdaptiveOptimizationResult, AdaptiveRunResult } from '../src/types/adaptive';
import { getDb, parseJsonColumn, runInTransaction } from './db';

export function saveAdaptiveRun(run: AdaptiveRunResult): AdaptiveRunResult {
  runInTransaction((db) => {
    db.prepare(
      `INSERT OR REPLACE INTO adaptive_runs (
        id, run_name, dataset_id, symbol, timeframe, split_segment,
        algorithm_version, summary_json, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      run.id,
      run.runName,
      run.summary.datasetId,
      run.summary.symbol,
      run.summary.timeframe,
      run.summary.splitSegment,
      run.algorithmVersion,
      JSON.stringify(run.summary),
      JSON.stringify(run),
      run.createdAt
    );
  });
  return run;
}

export function listAdaptiveRuns(limit = 40): AdaptiveRunResult[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT payload_json, id FROM adaptive_runs ORDER BY created_at DESC LIMIT ?')
    .all(Math.max(1, Math.min(200, limit))) as Array<{ id: string; payload_json: string }>;
  return rows.map((r) => parseJsonColumn<AdaptiveRunResult>(r.payload_json, `adaptive_runs(${r.id})`));
}

export function getAdaptiveRun(id: string): AdaptiveRunResult | null {
  const db = getDb();
  const row = db.prepare('SELECT payload_json FROM adaptive_runs WHERE id = ?').get(id) as
    | { payload_json: string }
    | undefined;
  if (!row) return null;
  return parseJsonColumn<AdaptiveRunResult>(row.payload_json, `adaptive_runs(${id})`);
}

export function deleteAdaptiveRun(id: string): void {
  runInTransaction((db) => {
    db.prepare('DELETE FROM adaptive_runs WHERE id = ?').run(id);
  });
}

export function saveAdaptiveOptimization(opt: AdaptiveOptimizationResult): AdaptiveOptimizationResult {
  runInTransaction((db) => {
    db.prepare(
      `INSERT OR REPLACE INTO adaptive_optimizations (
        id, scope, dataset_id, symbol, timeframe, algorithm_version, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      opt.id,
      opt.scope,
      opt.datasetId,
      opt.symbol,
      opt.timeframe,
      opt.algorithmVersion,
      JSON.stringify(opt),
      opt.createdAt
    );
  });
  return opt;
}

export function listAdaptiveOptimizations(limit = 30): AdaptiveOptimizationResult[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT payload_json, id FROM adaptive_optimizations ORDER BY created_at DESC LIMIT ?')
    .all(Math.max(1, Math.min(100, limit))) as Array<{ id: string; payload_json: string }>;
  return rows.map((r) =>
    parseJsonColumn<AdaptiveOptimizationResult>(r.payload_json, `adaptive_optimizations(${r.id})`)
  );
}

export function deleteAdaptiveOptimization(id: string): void {
  runInTransaction((db) => {
    db.prepare('DELETE FROM adaptive_optimizations WHERE id = ?').run(id);
  });
}
