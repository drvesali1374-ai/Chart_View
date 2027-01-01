import type {
  TrendEvent,
  TrendExperiment,
  TrendFeatureSnapshot,
  TrendFinalHoldoutEvaluation,
  TrendForensicsRun,
  TrendGenome,
  TrendHypothesis,
  TrendJobCheckpoint,
  TrendModel,
  TrendModelDeployment,
  TrendModelMetrics,
  TrendModelVersion,
  TrendPatternRecord,
  TrendPrediction,
  TrendPredictionOutcome,
} from '../src/types/trendForensics';
import { getDb, parseJsonColumn, runInTransaction } from './db';

/** Recover any orphaned `running` Trend Forensics jobs after server restart. */
export function recoverOrphanedTrendForensicsRuns(): number {
  let recovered = 0;
  runInTransaction((db) => {
    const res = db
      .prepare(
        `UPDATE trend_forensics_runs
         SET status = 'paused',
             current_step_fa = 'متوقف‌شده در اثر راه‌اندازی مجدد سرور (قابل ازسرگیری)',
             updated_at = ?
         WHERE status = 'running'`
      )
      .run(Date.now());
    recovered = Number(res.changes ?? 0);
  });
  return recovered;
}

export function upsertTrendForensicsRun(run: TrendForensicsRun): void {
  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO trend_forensics_runs (
        id, name, dataset_id, symbol, timeframe, status, progress_pct, current_step_fa,
        config_json, summary_json, payload_json, error_message, started_at, updated_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        status = excluded.status,
        progress_pct = excluded.progress_pct,
        current_step_fa = excluded.current_step_fa,
        config_json = excluded.config_json,
        summary_json = excluded.summary_json,
        payload_json = excluded.payload_json,
        error_message = excluded.error_message,
        updated_at = excluded.updated_at,
        completed_at = excluded.completed_at`
    ).run(
      run.id,
      run.name,
      run.datasetId,
      run.symbol,
      run.timeframe,
      run.status,
      Math.round(run.progressPct),
      run.currentStepFa,
      JSON.stringify(run.config),
      run.summary ? JSON.stringify(run.summary) : null,
      JSON.stringify(run),
      run.errorMessage,
      run.startedAt,
      run.updatedAt,
      run.completedAt
    );
  });
}

export function saveTrendForensicsRunArtifacts(params: {
  run: TrendForensicsRun;
  events: TrendEvent[];
  snapshots: TrendFeatureSnapshot[];
  genomes: TrendGenome[];
  patterns: TrendPatternRecord[];
  hypotheses: TrendHypothesis[];
  experiments?: TrendExperiment[];
}): void {
  const { run, events, snapshots, genomes, patterns, hypotheses, experiments = [] } = params;
  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO trend_forensics_runs (
        id, name, dataset_id, symbol, timeframe, status, progress_pct, current_step_fa,
        config_json, summary_json, payload_json, error_message, started_at, updated_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        status = excluded.status,
        progress_pct = excluded.progress_pct,
        current_step_fa = excluded.current_step_fa,
        config_json = excluded.config_json,
        summary_json = excluded.summary_json,
        payload_json = excluded.payload_json,
        error_message = excluded.error_message,
        updated_at = excluded.updated_at,
        completed_at = excluded.completed_at`
    ).run(
      run.id,
      run.name,
      run.datasetId,
      run.symbol,
      run.timeframe,
      run.status,
      Math.round(run.progressPct),
      run.currentStepFa,
      JSON.stringify(run.config),
      run.summary ? JSON.stringify(run.summary) : null,
      JSON.stringify(run),
      run.errorMessage,
      run.startedAt,
      run.updatedAt,
      run.completedAt
    );

    const insertEvent = db.prepare(
      `INSERT OR REPLACE INTO trend_events (
        id, run_id, dataset_id, symbol, timeframe, direction,
        retro_start_time, first_known_at, retro_end_time, end_confirmed_at,
        move_pct, move_atr, agreement_count, consensus_confidence, split_segment,
        genome_id, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const ev of events) {
      insertEvent.run(
        ev.id,
        ev.runId,
        ev.datasetId,
        ev.symbol,
        ev.timeframe,
        ev.direction,
        ev.retrospectiveStartTime,
        ev.firstKnownAt ?? 0,
        ev.retrospectiveEndTime,
        ev.endConfirmedAt,
        ev.movePct,
        ev.moveAtr,
        ev.agreementCount,
        ev.consensusConfidence,
        ev.splitSegment,
        ev.genomeId ?? null,
        JSON.stringify(ev)
      );
    }

    const insertSnap = db.prepare(
      `INSERT OR REPLACE INTO trend_feature_snapshots (
        id, run_id, event_id, is_control, direction, stage, offset_bars,
        bar_idx, bar_time_ms, observed_close_time_ms, split_segment, features_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const s of snapshots) {
      insertSnap.run(
        s.id,
        s.runId,
        s.eventId,
        s.isControl ? 1 : 0,
        s.direction,
        s.stage,
        s.offsetBars,
        s.barIdx,
        s.barTimeMs,
        s.observedCloseTimeMs,
        s.splitSegment,
        JSON.stringify(s.features)
      );
    }

    const insertGenome = db.prepare(
      `INSERT OR REPLACE INTO trend_genomes (
        id, run_id, name, direction, clustering_method, member_count,
        validity_status, fingerprint, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const g of genomes) {
      insertGenome.run(
        g.id,
        g.runId,
        g.name,
        g.direction,
        g.clusteringMethod,
        g.memberCount,
        g.validityStatus,
        g.fingerprint,
        JSON.stringify(g),
        g.createdAt
      );
    }

    const insertPat = db.prepare(
      `INSERT OR REPLACE INTO trend_patterns (
        id, run_id, name, direction, kind, source_genome_id,
        support_count, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const p of patterns) {
      insertPat.run(
        p.id,
        p.runId,
        p.name,
        p.direction,
        p.kind,
        p.sourceGenomeId,
        p.supportCount,
        JSON.stringify(p),
        p.createdAt
      );
    }

    const insertHyp = db.prepare(
      `INSERT OR REPLACE INTO trend_hypotheses (
        id, run_id, source, direction, stage, status, title_fa, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const h of hypotheses) {
      insertHyp.run(
        h.id,
        h.runId,
        h.source,
        h.direction,
        h.stage,
        h.status,
        h.titleFa,
        JSON.stringify(h),
        h.createdAt
      );
    }

    const insertExp = db.prepare(
      `INSERT OR IGNORE INTO trend_experiments (
        id, run_id, hypothesis_id, trial_index, dataset_id, symbol, timeframe,
        config_hash, outcome, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const ex of experiments) {
      insertExp.run(
        ex.id,
        ex.runId,
        ex.hypothesisId,
        ex.trialIndex,
        ex.datasetId,
        ex.symbol,
        ex.timeframe,
        ex.configHash,
        ex.outcome,
        JSON.stringify(ex),
        ex.createdAt
      );
    }
  });
}

export function listTrendForensicsRuns(datasetId?: string, limit = 40): TrendForensicsRun[] {
  const db = getDb();
  const rows = datasetId
    ? (db
        .prepare('SELECT payload_json FROM trend_forensics_runs WHERE dataset_id = ? ORDER BY started_at DESC LIMIT ?')
        .all(datasetId, limit) as Array<{ payload_json: string }>)
    : (db
        .prepare('SELECT payload_json FROM trend_forensics_runs ORDER BY started_at DESC LIMIT ?')
        .all(limit) as Array<{ payload_json: string }>);
  return rows.map((r) => parseJsonColumn<TrendForensicsRun>(r.payload_json, 'trend_forensics_runs'));
}

export function getTrendForensicsRun(runId: string): TrendForensicsRun | null {
  const db = getDb();
  const row = db
    .prepare('SELECT payload_json FROM trend_forensics_runs WHERE id = ?')
    .get(runId) as { payload_json: string } | undefined;
  return row ? parseJsonColumn<TrendForensicsRun>(row.payload_json, 'trend_forensics_runs') : null;
}

export function deleteTrendForensicsRun(runId: string): boolean {
  let deleted = false;
  runInTransaction((db) => {
    const res = db.prepare('DELETE FROM trend_forensics_runs WHERE id = ?').run(runId);
    deleted = Number(res.changes ?? 0) > 0;
  });
  return deleted;
}

export function listTrendEvents(params: {
  runId?: string;
  datasetId?: string;
  direction?: 'bullish' | 'bearish';
  limit?: number;
}): TrendEvent[] {
  const db = getDb();
  const clauses: string[] = [];
  const args: Array<string | number> = [];
  if (params.runId) {
    clauses.push('run_id = ?');
    args.push(params.runId);
  }
  if (params.datasetId) {
    clauses.push('dataset_id = ?');
    args.push(params.datasetId);
  }
  if (params.direction) {
    clauses.push('direction = ?');
    args.push(params.direction);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = Math.min(500, Math.max(1, params.limit ?? 200));
  const rows = db
    .prepare(`SELECT payload_json FROM trend_events ${where} ORDER BY retro_start_time DESC LIMIT ?`)
    .all(...args, limit) as Array<{ payload_json: string }>;
  return rows.map((r) => parseJsonColumn<TrendEvent>(r.payload_json, 'trend_events'));
}

export function listTrendGenomes(params: { runId?: string; direction?: 'bullish' | 'bearish' }): TrendGenome[] {
  const db = getDb();
  const clauses: string[] = [];
  const args: string[] = [];
  if (params.runId) {
    clauses.push('run_id = ?');
    args.push(params.runId);
  }
  if (params.direction) {
    clauses.push('direction = ?');
    args.push(params.direction);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT payload_json FROM trend_genomes ${where} ORDER BY created_at DESC, member_count DESC LIMIT 120`)
    .all(...args) as Array<{ payload_json: string }>;
  return rows.map((r) => parseJsonColumn<TrendGenome>(r.payload_json, 'trend_genomes'));
}

export function getTrendGenome(genomeId: string): TrendGenome | null {
  const db = getDb();
  const row = db
    .prepare('SELECT payload_json FROM trend_genomes WHERE id = ?')
    .get(genomeId) as { payload_json: string } | undefined;
  return row ? parseJsonColumn<TrendGenome>(row.payload_json, 'trend_genomes') : null;
}

export function listTrendPatterns(runId?: string): TrendPatternRecord[] {
  const db = getDb();
  const rows = runId
    ? (db.prepare('SELECT payload_json FROM trend_patterns WHERE run_id = ? ORDER BY created_at DESC LIMIT 200').all(runId) as Array<{ payload_json: string }>)
    : (db.prepare('SELECT payload_json FROM trend_patterns ORDER BY created_at DESC LIMIT 200').all() as Array<{ payload_json: string }>);
  return rows.map((r) => parseJsonColumn<TrendPatternRecord>(r.payload_json, 'trend_patterns'));
}

export function listTrendHypotheses(limit = 120): TrendHypothesis[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT payload_json FROM trend_hypotheses ORDER BY created_at DESC LIMIT ?')
    .all(limit) as Array<{ payload_json: string }>;
  return rows.map((r) => parseJsonColumn<TrendHypothesis>(r.payload_json, 'trend_hypotheses'));
}

export function getTrendHypothesis(id: string): TrendHypothesis | null {
  const db = getDb();
  const row = db
    .prepare('SELECT payload_json FROM trend_hypotheses WHERE id = ?')
    .get(id) as { payload_json: string } | undefined;
  return row ? parseJsonColumn<TrendHypothesis>(row.payload_json, 'trend_hypotheses') : null;
}

export function upsertTrendHypotheses(hyps: TrendHypothesis[]): void {
  if (hyps.length === 0) return;
  runInTransaction((db) => {
    const stmt = db.prepare(
      `INSERT INTO trend_hypotheses (
        id, run_id, source, direction, stage, status, title_fa, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        title_fa = excluded.title_fa,
        payload_json = excluded.payload_json`
    );
    for (const h of hyps) {
      stmt.run(h.id, h.runId, h.source, h.direction, h.stage, h.status, h.titleFa, JSON.stringify(h), h.createdAt);
    }
  });
}

export function appendTrendExperiments(experiments: TrendExperiment[]): void {
  if (experiments.length === 0) return;
  runInTransaction((db) => {
    const stmt = db.prepare(
      `INSERT OR IGNORE INTO trend_experiments (
        id, run_id, hypothesis_id, trial_index, dataset_id, symbol, timeframe,
        config_hash, outcome, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const ex of experiments) {
      stmt.run(
        ex.id,
        ex.runId,
        ex.hypothesisId,
        ex.trialIndex,
        ex.datasetId,
        ex.symbol,
        ex.timeframe,
        ex.configHash,
        ex.outcome,
        JSON.stringify(ex),
        ex.createdAt
      );
    }
  });
}

export function countTotalTrendExperiments(): number {
  const db = getDb();
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM trend_experiments').get() as { cnt: number };
  return Number(row?.cnt ?? 0);
}

export function listTrendExperiments(limit = 120): TrendExperiment[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT payload_json FROM trend_experiments ORDER BY created_at DESC LIMIT ?')
    .all(limit) as Array<{ payload_json: string }>;
  return rows.map((r) => parseJsonColumn<TrendExperiment>(r.payload_json, 'trend_experiments'));
}

export function upsertTrendModelWithVersion(model: TrendModel, version: TrendModelVersion): void {
  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO trend_models (
        id, name, direction, algorithm, status, latest_version, active_version,
        source_symbol, source_timeframe, source_data_tier, model_fingerprint,
        payload_json, created_at, updated_at, archived_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        status = excluded.status,
        latest_version = excluded.latest_version,
        active_version = excluded.active_version,
        model_fingerprint = excluded.model_fingerprint,
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at,
        archived_at = excluded.archived_at`
    ).run(
      model.id,
      model.name,
      model.direction,
      model.algorithm,
      model.status,
      model.latestVersion,
      model.activeVersion,
      model.sourceSymbol,
      model.sourceTimeframe,
      model.sourceDataTier,
      model.modelFingerprint,
      JSON.stringify(model),
      model.createdAt,
      model.updatedAt,
      model.archivedAt
    );

    // Immutable version: INSERT OR IGNORE prevents overwriting an existing version record
    db.prepare(
      `INSERT OR IGNORE INTO trend_model_versions (
        id, model_id, version, direction, algorithm, feature_schema_version,
        model_fingerprint, is_immutable, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      version.id,
      version.modelId,
      version.version,
      version.direction,
      version.algorithm,
      version.featureSchemaVersion,
      version.modelFingerprint,
      JSON.stringify(version),
      version.createdAt
    );
  });
}

export function updateTrendModelMeta(model: TrendModel): void {
  runInTransaction((db) => {
    db.prepare(
      `UPDATE trend_models
       SET name = ?, status = ?, active_version = ?, payload_json = ?, updated_at = ?, archived_at = ?
       WHERE id = ?`
    ).run(model.name, model.status, model.activeVersion, JSON.stringify(model), model.updatedAt, model.archivedAt, model.id);
  });
}

export function deleteTrendModel(modelId: string): boolean {
  let deleted = false;
  runInTransaction((db) => {
    const res = db.prepare('DELETE FROM trend_models WHERE id = ?').run(modelId);
    deleted = Number(res.changes ?? 0) > 0;
  });
  return deleted;
}

export function listTrendModels(includeArchived = false): TrendModel[] {
  const db = getDb();
  const rows = includeArchived
    ? (db.prepare('SELECT payload_json FROM trend_models ORDER BY updated_at DESC').all() as Array<{ payload_json: string }>)
    : (db.prepare('SELECT payload_json FROM trend_models WHERE archived_at IS NULL ORDER BY updated_at DESC').all() as Array<{ payload_json: string }>);
  return rows.map((r) => parseJsonColumn<TrendModel>(r.payload_json, 'trend_models'));
}

export function getTrendModel(modelId: string): TrendModel | null {
  const db = getDb();
  const row = db
    .prepare('SELECT payload_json FROM trend_models WHERE id = ?')
    .get(modelId) as { payload_json: string } | undefined;
  return row ? parseJsonColumn<TrendModel>(row.payload_json, 'trend_models') : null;
}

export function listTrendModelVersions(modelId: string): TrendModelVersion[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT payload_json FROM trend_model_versions WHERE model_id = ? ORDER BY version DESC')
    .all(modelId) as Array<{ payload_json: string }>;
  return rows.map((r) => parseJsonColumn<TrendModelVersion>(r.payload_json, 'trend_model_versions'));
}

export function getTrendModelVersion(modelId: string, version?: number): TrendModelVersion | null {
  const db = getDb();
  const row = version
    ? (db
        .prepare('SELECT payload_json FROM trend_model_versions WHERE model_id = ? AND version = ?')
        .get(modelId, version) as { payload_json: string } | undefined)
    : (db
        .prepare('SELECT payload_json FROM trend_model_versions WHERE model_id = ? ORDER BY version DESC LIMIT 1')
        .get(modelId) as { payload_json: string } | undefined);
  return row ? parseJsonColumn<TrendModelVersion>(row.payload_json, 'trend_model_versions') : null;
}

export function upsertTrendDeployment(dep: TrendModelDeployment): void {
  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO trend_model_deployments (
        id, model_id, model_version, dataset_id, symbol, timeframe, transfer_mode,
        active, payload_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        active = excluded.active,
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at`
    ).run(
      dep.id,
      dep.modelId,
      dep.modelVersion,
      dep.datasetId,
      dep.symbol,
      dep.timeframe,
      dep.transferMode,
      dep.active ? 1 : 0,
      JSON.stringify(dep),
      dep.createdAt,
      dep.updatedAt
    );
  });
}

export function listTrendDeployments(datasetId?: string): TrendModelDeployment[] {
  const db = getDb();
  const rows = datasetId
    ? (db.prepare('SELECT payload_json FROM trend_model_deployments WHERE dataset_id = ? ORDER BY updated_at DESC').all(datasetId) as Array<{ payload_json: string }>)
    : (db.prepare('SELECT payload_json FROM trend_model_deployments ORDER BY updated_at DESC LIMIT 200').all() as Array<{ payload_json: string }>);
  return rows.map((r) => parseJsonColumn<TrendModelDeployment>(r.payload_json, 'trend_model_deployments'));
}

export function insertTrendPredictions(preds: TrendPrediction[]): number {
  if (preds.length === 0) return 0;
  let inserted = 0;
  runInTransaction((db) => {
    const stmt = db.prepare(
      `INSERT OR IGNORE INTO trend_predictions (
        id, deployment_id, model_id, model_version, dataset_id, symbol, timeframe,
        direction, transfer_mode, trigger_bar_idx, trigger_time_ms, status,
        raw_score, calibrated_probability, is_synthetic_data,
        evaluation_scope, is_same_symbol,
        payload_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const p of preds) {
      const res = stmt.run(
        p.id,
        p.deploymentId,
        p.modelId,
        p.modelVersion,
        p.datasetId,
        p.symbol,
        p.timeframe,
        p.direction,
        p.transferMode,
        p.triggerBarIdx,
        p.triggerTimeMs,
        p.status,
        p.rawScore,
        p.calibratedProbability,
        p.isSyntheticData ? 1 : 0,
        p.evaluationScope ?? null,
        p.isSameSymbolReproduction ? 1 : 0,
        JSON.stringify(p),
        p.createdAt,
        p.updatedAt
      );
      inserted += Number(res.changes ?? 0);
    }
  });
  return inserted;
}

function buildPredictionWhere(params: {
  datasetId?: string;
  modelId?: string;
  status?: string;
  direction?: string;
  evaluationScope?: string;
  transferMode?: string;
  search?: string;
}): { where: string; args: Array<string | number> } {
  const clauses: string[] = [];
  const args: Array<string | number> = [];
  if (params.datasetId) {
    clauses.push('dataset_id = ?');
    args.push(params.datasetId);
  }
  if (params.modelId) {
    clauses.push('model_id = ?');
    args.push(params.modelId);
  }
  if (params.status && params.status !== 'ALL') {
    clauses.push('status = ?');
    args.push(params.status);
  }
  if (params.direction && params.direction !== 'ALL') {
    clauses.push('direction = ?');
    args.push(params.direction);
  }
  if (params.evaluationScope && params.evaluationScope !== 'ALL') {
    clauses.push('evaluation_scope = ?');
    args.push(params.evaluationScope);
  }
  if (params.transferMode && params.transferMode !== 'ALL') {
    clauses.push('transfer_mode = ?');
    args.push(params.transferMode);
  }
  if (params.search && params.search.trim()) {
    const q = `%${params.search.trim().toLowerCase()}%`;
    clauses.push('(LOWER(symbol) LIKE ? OR LOWER(id) LIKE ? OR LOWER(model_id) LIKE ?)');
    args.push(q, q, q);
  }
  return {
    where: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    args,
  };
}

export function countTrendPredictions(params: {
  datasetId?: string;
  modelId?: string;
  status?: string;
  direction?: string;
  evaluationScope?: string;
  transferMode?: string;
  search?: string;
} = {}): number {
  const db = getDb();
  const { where, args } = buildPredictionWhere(params);
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM trend_predictions ${where}`)
    .get(...args) as { cnt: number };
  return Number(row?.cnt ?? 0);
}

export function listTrendPredictions(params: {
  datasetId?: string;
  modelId?: string;
  status?: string;
  direction?: string;
  evaluationScope?: string;
  transferMode?: string;
  limit?: number;
}): TrendPrediction[] {
  const db = getDb();
  const { where, args } = buildPredictionWhere(params);
  const limit = Math.min(2000, Math.max(1, params.limit ?? 200));
  const rows = db
    .prepare(`SELECT payload_json FROM trend_predictions ${where} ORDER BY trigger_time_ms DESC LIMIT ?`)
    .all(...args, limit) as Array<{ payload_json: string }>;
  return rows.map((r) => parseJsonColumn<TrendPrediction>(r.payload_json, 'trend_predictions'));
}

export function listTrendPredictionsPaginated(params: {
  datasetId?: string;
  modelId?: string;
  status?: string;
  direction?: string;
  evaluationScope?: string;
  transferMode?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}): {
  predictions: TrendPrediction[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
} {
  const db = getDb();
  const { where, args } = buildPredictionWhere(params);
  const pageSize = Math.min(200, Math.max(5, Math.floor(params.pageSize ?? 50)));
  const countRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM trend_predictions ${where}`)
    .get(...args) as { cnt: number };
  const total = Number(countRow?.cnt ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(totalPages, Math.max(1, Math.floor(params.page ?? 1)));
  const offset = (page - 1) * pageSize;

  const rows = db
    .prepare(`SELECT payload_json FROM trend_predictions ${where} ORDER BY trigger_time_ms DESC LIMIT ? OFFSET ?`)
    .all(...args, pageSize, offset) as Array<{ payload_json: string }>;
  return {
    predictions: rows.map((r) => parseJsonColumn<TrendPrediction>(r.payload_json, 'trend_predictions')),
    total,
    page,
    pageSize,
    totalPages,
  };
}

/** Batched cursor/offset scan across ALL pending predictions (no silent 500-row cap!). */
export function listAllPendingTrendPredictions(datasetId?: string, batchSize = 500): TrendPrediction[] {
  const db = getDb();
  const out: TrendPrediction[] = [];
  const step = Math.max(50, Math.min(1000, batchSize));
  let offset = 0;
  const where = datasetId ? "WHERE status = 'PENDING' AND dataset_id = ?" : "WHERE status = 'PENDING'";
  while (true) {
    const rows = (
      datasetId
        ? db
            .prepare(`SELECT payload_json FROM trend_predictions ${where} ORDER BY trigger_time_ms ASC, id ASC LIMIT ? OFFSET ?`)
            .all(datasetId, step, offset)
        : db
            .prepare(`SELECT payload_json FROM trend_predictions ${where} ORDER BY trigger_time_ms ASC, id ASC LIMIT ? OFFSET ?`)
            .all(step, offset)
    ) as Array<{ payload_json: string }>;
    if (rows.length === 0) break;
    for (const r of rows) {
      out.push(parseJsonColumn<TrendPrediction>(r.payload_json, 'trend_predictions'));
    }
    if (rows.length < step) break;
    offset += rows.length;
  }
  return out;
}

export function listTrendOutcomes(predictionIds?: string[]): TrendPredictionOutcome[] {
  const db = getDb();
  if (predictionIds && predictionIds.length === 0) return [];
  if (predictionIds && predictionIds.length > 0) {
    const placeholders = predictionIds.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT payload_json FROM trend_prediction_outcomes WHERE prediction_id IN (${placeholders})`)
      .all(...predictionIds) as Array<{ payload_json: string }>;
    return rows.map((r) => parseJsonColumn<TrendPredictionOutcome>(r.payload_json, 'trend_prediction_outcomes'));
  }
  const rows = db
    .prepare('SELECT payload_json FROM trend_prediction_outcomes ORDER BY resolved_at DESC LIMIT 1000')
    .all() as Array<{ payload_json: string }>;
  return rows.map((r) => parseJsonColumn<TrendPredictionOutcome>(r.payload_json, 'trend_prediction_outcomes'));
}

/** Idempotently save a resolved outcome and update prediction status ONLY if still PENDING. */
export function commitResolvedOutcomes(outcomes: TrendPredictionOutcome[]): number {
  if (outcomes.length === 0) return 0;
  let saved = 0;
  runInTransaction((db) => {
    const ins = db.prepare(
      `INSERT OR IGNORE INTO trend_prediction_outcomes (
        id, prediction_id, resolved_status, resolved_bar_idx, resolved_time_ms,
        lead_time_retro_bars, lead_time_first_known_bars, mfe_atr, mae_atr,
        payload_json, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const getPred = db.prepare('SELECT status, payload_json FROM trend_predictions WHERE id = ?');
    const updPred = db.prepare('UPDATE trend_predictions SET status = ?, payload_json = ?, updated_at = ? WHERE id = ? AND status = \'PENDING\'');

    for (const o of outcomes) {
      const existing = getPred.get(o.predictionId) as { status: string; payload_json: string } | undefined;
      if (!existing || existing.status !== 'PENDING') continue;
      const res = ins.run(
        o.id,
        o.predictionId,
        o.resolvedStatus,
        o.resolvedBarIdx,
        o.resolvedTimeMs,
        o.leadTimeFromRetroBars,
        o.leadTimeFromFirstKnownBars,
        o.mfeAtr,
        o.maeAtr,
        JSON.stringify(o),
        o.resolvedAt
      );
      if (Number(res.changes ?? 0) > 0) {
        const predObj = parseJsonColumn<TrendPrediction>(existing.payload_json, 'trend_predictions');
        predObj.status = o.resolvedStatus;
        predObj.updatedAt = o.resolvedAt;
        updPred.run(o.resolvedStatus, JSON.stringify(predObj), o.resolvedAt, o.predictionId);
        saved++;
      }
    }
  });
  return saved;
}

export function saveTrendModelMetrics(metrics: TrendModelMetrics): void {
  runInTransaction((db) => {
    db.prepare(
      `INSERT OR REPLACE INTO trend_model_metrics (
        id, model_id, model_version, dataset_id, timeframe, split_segment,
        transfer_mode, payload_json, evaluated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      metrics.id,
      metrics.modelId,
      metrics.modelVersion,
      metrics.datasetId,
      metrics.timeframe,
      metrics.splitSegment,
      metrics.transferMode,
      JSON.stringify(metrics),
      metrics.evaluatedAt
    );
  });
}

export function listTrendModelMetrics(modelId?: string): TrendModelMetrics[] {
  const db = getDb();
  const rows = modelId
    ? (db.prepare('SELECT payload_json FROM trend_model_metrics WHERE model_id = ? ORDER BY evaluated_at DESC LIMIT 80').all(modelId) as Array<{ payload_json: string }>)
    : (db.prepare('SELECT payload_json FROM trend_model_metrics ORDER BY evaluated_at DESC LIMIT 120').all() as Array<{ payload_json: string }>);
  return rows.map((r) => parseJsonColumn<TrendModelMetrics>(r.payload_json, 'trend_model_metrics'));
}

// ── v14.1 Job Checkpoints CRUD ─────────────────────────────────────────────
export function upsertJobCheckpoint(cp: TrendJobCheckpoint & { stagePayload?: unknown }): void {
  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO trend_job_checkpoints (
        id, run_id, stage_name, stage_index, total_stages, status,
        fingerprint, payload_json, started_at, completed_at, error_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(run_id, stage_name) DO UPDATE SET
        status = excluded.status,
        fingerprint = excluded.fingerprint,
        payload_json = excluded.payload_json,
        completed_at = excluded.completed_at,
        error_message = excluded.error_message`
    ).run(
      cp.id,
      cp.runId,
      cp.stageName,
      cp.stageIndex,
      cp.totalStages,
      cp.status,
      cp.fingerprint,
      cp.stagePayload !== undefined ? JSON.stringify(cp.stagePayload) : null,
      cp.startedAt,
      cp.completedAt,
      cp.errorMessage
    );
  });
}

export function listJobCheckpoints(runId: string): TrendJobCheckpoint[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, run_id, stage_name, stage_index, total_stages, status,
              fingerprint, started_at, completed_at, error_message
       FROM trend_job_checkpoints
       WHERE run_id = ?
       ORDER BY stage_index ASC`
    )
    .all(runId) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    runId: String(r.run_id),
    stageName: String(r.stage_name),
    stageIndex: Number(r.stage_index),
    totalStages: Number(r.total_stages),
    status: String(r.status) as TrendJobCheckpoint['status'],
    fingerprint: String(r.fingerprint),
    startedAt: Number(r.started_at),
    completedAt: r.completed_at !== null && r.completed_at !== undefined ? Number(r.completed_at) : null,
    errorMessage: r.error_message ? String(r.error_message) : null,
  }));
}

export function getJobCheckpointPayload<T>(runId: string, stageName: string, expectedFingerprint: string): T | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT status, fingerprint, payload_json
       FROM trend_job_checkpoints
       WHERE run_id = ? AND stage_name = ?`
    )
    .get(runId, stageName) as { status: string; fingerprint: string; payload_json: string | null } | undefined;
  if (!row || row.status !== 'completed' || row.fingerprint !== expectedFingerprint || !row.payload_json) {
    return null;
  }
  return parseJsonColumn<T>(row.payload_json, `trend_job_checkpoints:${stageName}`);
}

export function deleteJobCheckpointsForRun(runId: string): void {
  runInTransaction((db) => {
    db.prepare('DELETE FROM trend_job_checkpoints WHERE run_id = ?').run(runId);
  });
}

// ── v14.1 Immutable Final Holdout Evaluations CRUD ─────────────────────────
export function getFinalHoldoutEvaluation(
  splitId: string,
  modelId: string,
  modelVersion: number
): TrendFinalHoldoutEvaluation | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT payload_json FROM trend_final_holdout_evaluations
       WHERE split_id = ? AND model_id = ? AND model_version = ?`
    )
    .get(splitId, modelId, modelVersion) as { payload_json: string } | undefined;
  return row ? parseJsonColumn<TrendFinalHoldoutEvaluation>(row.payload_json, 'trend_final_holdout_evaluations') : null;
}

/** Immutable insert: NEVER overwrites an existing Final Holdout evaluation for the same split/model/version. */
export function saveFinalHoldoutEvaluation(
  ev: TrendFinalHoldoutEvaluation
): { inserted: boolean; record: TrendFinalHoldoutEvaluation } {
  const existing = getFinalHoldoutEvaluation(ev.splitId, ev.modelId, ev.modelVersion);
  if (existing) {
    return { inserted: false, record: existing };
  }
  let inserted = false;
  runInTransaction((db) => {
    const res = db
      .prepare(
        `INSERT OR IGNORE INTO trend_final_holdout_evaluations (
          id, split_id, dataset_id, symbol, timeframe, model_id, model_version,
          model_fingerprint, config_hash, threshold, calibration_method,
          predictions_count, resolved_count, audit_log_id, is_immutable,
          payload_json, evaluated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(
        ev.id,
        ev.splitId,
        ev.datasetId,
        ev.symbol,
        ev.timeframe,
        ev.modelId,
        ev.modelVersion,
        ev.modelFingerprint,
        ev.configHash,
        ev.threshold,
        ev.calibrationMethod,
        ev.predictionsCount,
        ev.resolvedCount,
        ev.auditLogId,
        JSON.stringify(ev),
        ev.evaluatedAt
      );
    inserted = Number(res.changes ?? 0) > 0;
  });
  const record = inserted ? ev : getFinalHoldoutEvaluation(ev.splitId, ev.modelId, ev.modelVersion) ?? ev;
  return { inserted, record };
}

export function listFinalHoldoutEvaluations(filters?: {
  modelId?: string;
  datasetId?: string;
}): TrendFinalHoldoutEvaluation[] {
  const db = getDb();
  const clauses: string[] = [];
  const args: string[] = [];
  if (filters?.modelId) {
    clauses.push('model_id = ?');
    args.push(filters.modelId);
  }
  if (filters?.datasetId) {
    clauses.push('dataset_id = ?');
    args.push(filters.datasetId);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT payload_json FROM trend_final_holdout_evaluations ${where} ORDER BY evaluated_at DESC LIMIT 200`)
    .all(...args) as Array<{ payload_json: string }>;
  return rows.map((r) => parseJsonColumn<TrendFinalHoldoutEvaluation>(r.payload_json, 'trend_final_holdout_evaluations'));
}

export interface TrendForensicsBackupSlice {
  runs: TrendForensicsRun[];
  events: TrendEvent[];
  genomes: TrendGenome[];
  patterns: TrendPatternRecord[];
  hypotheses: TrendHypothesis[];
  experiments: TrendExperiment[];
  models: TrendModel[];
  modelVersions: TrendModelVersion[];
  deployments: TrendModelDeployment[];
  predictions: TrendPrediction[];
  outcomes: TrendPredictionOutcome[];
  metrics: TrendModelMetrics[];
  finalHoldoutEvaluations?: TrendFinalHoldoutEvaluation[];
  jobCheckpoints?: TrendJobCheckpoint[];
}

export function exportTrendForensicsBackupSlice(): TrendForensicsBackupSlice {
  const db = getDb();
  const grab = <T,>(sql: string, ctx: string): T[] => {
    const rows = db.prepare(sql).all() as Array<{ payload_json: string }>;
    return rows.map((r) => parseJsonColumn<T>(r.payload_json, ctx));
  };
  const cpRows = db
    .prepare(
      `SELECT id, run_id, stage_name, stage_index, total_stages, status,
              fingerprint, started_at, completed_at, error_message
       FROM trend_job_checkpoints`
    )
    .all() as Array<Record<string, unknown>>;
  const jobCheckpoints: TrendJobCheckpoint[] = cpRows.map((r) => ({
    id: String(r.id),
    runId: String(r.run_id),
    stageName: String(r.stage_name),
    stageIndex: Number(r.stage_index),
    totalStages: Number(r.total_stages),
    status: String(r.status) as TrendJobCheckpoint['status'],
    fingerprint: String(r.fingerprint),
    startedAt: Number(r.started_at),
    completedAt: r.completed_at !== null && r.completed_at !== undefined ? Number(r.completed_at) : null,
    errorMessage: r.error_message ? String(r.error_message) : null,
  }));

  return {
    runs: grab<TrendForensicsRun>('SELECT payload_json FROM trend_forensics_runs', 'trend_forensics_runs'),
    events: grab<TrendEvent>('SELECT payload_json FROM trend_events', 'trend_events'),
    genomes: grab<TrendGenome>('SELECT payload_json FROM trend_genomes', 'trend_genomes'),
    patterns: grab<TrendPatternRecord>('SELECT payload_json FROM trend_patterns', 'trend_patterns'),
    hypotheses: grab<TrendHypothesis>('SELECT payload_json FROM trend_hypotheses', 'trend_hypotheses'),
    experiments: grab<TrendExperiment>('SELECT payload_json FROM trend_experiments', 'trend_experiments'),
    models: grab<TrendModel>('SELECT payload_json FROM trend_models', 'trend_models'),
    modelVersions: grab<TrendModelVersion>('SELECT payload_json FROM trend_model_versions', 'trend_model_versions'),
    deployments: grab<TrendModelDeployment>('SELECT payload_json FROM trend_model_deployments', 'trend_model_deployments'),
    predictions: grab<TrendPrediction>('SELECT payload_json FROM trend_predictions', 'trend_predictions'),
    outcomes: grab<TrendPredictionOutcome>('SELECT payload_json FROM trend_prediction_outcomes', 'trend_prediction_outcomes'),
    metrics: grab<TrendModelMetrics>('SELECT payload_json FROM trend_model_metrics', 'trend_model_metrics'),
    finalHoldoutEvaluations: grab<TrendFinalHoldoutEvaluation>(
      'SELECT payload_json FROM trend_final_holdout_evaluations',
      'trend_final_holdout_evaluations'
    ),
    jobCheckpoints,
  };
}

export function clearTrendForensicsTablesForReplace(): void {
  runInTransaction((db) => {
    db.prepare('DELETE FROM trend_prediction_outcomes').run();
    db.prepare('DELETE FROM trend_predictions').run();
    db.prepare('DELETE FROM trend_model_deployments').run();
    db.prepare('DELETE FROM trend_model_metrics').run();
    db.prepare('DELETE FROM trend_model_versions').run();
    db.prepare('DELETE FROM trend_models').run();
    db.prepare('DELETE FROM trend_patterns').run();
    db.prepare('DELETE FROM trend_hypotheses').run();
    db.prepare('DELETE FROM trend_experiments').run();
    db.prepare('DELETE FROM trend_genomes').run();
    db.prepare('DELETE FROM trend_feature_snapshots').run();
    db.prepare('DELETE FROM trend_events').run();
    db.prepare('DELETE FROM trend_job_checkpoints').run();
    db.prepare('DELETE FROM trend_forensics_runs').run();
    // Preserve trend_final_holdout_evaluations & holdout_access_logs monotonically — NEVER erase immutable audit records!
  });
}

export function restoreTrendForensicsBackupSlice(slice: TrendForensicsBackupSlice | undefined): void {
  if (!slice) return;
  for (const r of slice.runs ?? []) upsertTrendForensicsRun(r);
  if (slice.hypotheses?.length) upsertTrendHypotheses(slice.hypotheses);
  for (const m of slice.models ?? []) {
    const versions = (slice.modelVersions ?? []).filter((v) => v.modelId === m.id);
    if (versions.length > 0) {
      for (const v of versions) upsertTrendModelWithVersion(m, v);
    }
  }
  for (const d of slice.deployments ?? []) upsertTrendDeployment(d);
  if (slice.predictions?.length) insertTrendPredictions(slice.predictions);
  if (slice.outcomes?.length) commitResolvedOutcomes(slice.outcomes);
  for (const met of slice.metrics ?? []) saveTrendModelMetrics(met);
  for (const ev of slice.finalHoldoutEvaluations ?? []) saveFinalHoldoutEvaluation(ev);
  for (const cp of slice.jobCheckpoints ?? []) upsertJobCheckpoint(cp);
  runInTransaction((db) => {
    const insEv = db.prepare(
      `INSERT OR IGNORE INTO trend_events (
        id, run_id, dataset_id, symbol, timeframe, direction,
        retro_start_time, first_known_at, retro_end_time, end_confirmed_at,
        move_pct, move_atr, agreement_count, consensus_confidence, split_segment,
        genome_id, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const ev of slice.events ?? []) {
      insEv.run(
        ev.id, ev.runId, ev.datasetId, ev.symbol, ev.timeframe, ev.direction,
        ev.retrospectiveStartTime, ev.firstKnownAt ?? 0, ev.retrospectiveEndTime, ev.endConfirmedAt,
        ev.movePct, ev.moveAtr, ev.agreementCount, ev.consensusConfidence, ev.splitSegment,
        ev.genomeId ?? null, JSON.stringify(ev)
      );
    }
    const insG = db.prepare(
      `INSERT OR IGNORE INTO trend_genomes (
        id, run_id, name, direction, clustering_method, member_count,
        validity_status, fingerprint, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const g of slice.genomes ?? []) {
      insG.run(
        g.id, g.runId, g.name, g.direction, g.clusteringMethod, g.memberCount,
        g.validityStatus, g.fingerprint, JSON.stringify(g), g.createdAt
      );
    }
    const insP = db.prepare(
      `INSERT OR IGNORE INTO trend_patterns (
        id, run_id, name, direction, kind, source_genome_id,
        support_count, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const p of slice.patterns ?? []) {
      insP.run(p.id, p.runId, p.name, p.direction, p.kind, p.sourceGenomeId, p.supportCount, JSON.stringify(p), p.createdAt);
    }
    const insEx = db.prepare(
      `INSERT OR IGNORE INTO trend_experiments (
        id, run_id, hypothesis_id, trial_index, dataset_id, symbol, timeframe,
        config_hash, outcome, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const ex of slice.experiments ?? []) {
      insEx.run(ex.id, ex.runId, ex.hypothesisId, ex.trialIndex, ex.datasetId, ex.symbol, ex.timeframe, ex.configHash, ex.outcome, JSON.stringify(ex), ex.createdAt);
    }
  });
}
