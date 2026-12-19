import type {
  CandidateStatus,
  DiscoveryEvent,
  DiscoverySession,
  PromotedStrategy,
  StrategyCandidate,
} from '../src/types/discovery';
import { getDb, parseJsonColumn, runInTransaction } from './db';

function rowToSession(r: Record<string, unknown>): DiscoverySession {
  return {
    id: String(r.id),
    name: String(r.name),
    status: String(r.status) as DiscoverySession['status'],
    mode: String(r.mode) as DiscoverySession['mode'],
    datasetId: String(r.dataset_id),
    crossDatasetIds: parseJsonColumn<string[]>(
      String(r.cross_dataset_ids_json),
      `discovery_sessions(${r.id}).cross_dataset_ids`
    ),
    timeframe: String(r.timeframe) as DiscoverySession['timeframe'],
    config: parseJsonColumn<DiscoverySession['config']>(
      String(r.config_json),
      `discovery_sessions(${r.id}).config`
    ),
    progress: parseJsonColumn<DiscoverySession['progress']>(
      String(r.progress_json),
      `discovery_sessions(${r.id}).progress`
    ),
    lastError: r.last_error === null || r.last_error === undefined ? null : String(r.last_error),
    startedAt: r.started_at === null || r.started_at === undefined ? null : Number(r.started_at),
    updatedAt: Number(r.updated_at),
    finishedAt: r.finished_at === null || r.finished_at === undefined ? null : Number(r.finished_at),
    createdAt: Number(r.created_at),
  };
}

function rowToCandidate(r: Record<string, unknown>): StrategyCandidate {
  return {
    id: String(r.id),
    sessionId: r.session_id ? String(r.session_id) : null,
    parentId: r.parent_id ? String(r.parent_id) : null,
    secondaryParentId: r.secondary_parent_id ? String(r.secondary_parent_id) : null,
    rootArchetype: String(r.root_archetype) as StrategyCandidate['rootArchetype'],
    generation: Number(r.generation),
    name: String(r.name),
    hypothesis: String(r.hypothesis),
    rationale: String(r.rationale),
    diffSummary: String(r.diff_summary),
    origin: String(r.origin) as StrategyCandidate['origin'],
    spec: parseJsonColumn<StrategyCandidate['spec']>(
      String(r.spec_json),
      `strategy_candidates(${r.id}).spec`
    ),
    datasetId: String(r.dataset_id),
    timeframe: String(r.timeframe) as StrategyCandidate['timeframe'],
    dataTier: String(r.data_tier) as StrategyCandidate['dataTier'],
    status: String(r.status) as CandidateStatus,
    statusReasons: parseJsonColumn<string[]>(
      String(r.status_reasons_json),
      `strategy_candidates(${r.id}).status_reasons`
    ),
    discoveryMetrics: r.discovery_metrics_json
      ? parseJsonColumn<StrategyCandidate['discoveryMetrics']>(
          String(r.discovery_metrics_json),
          `strategy_candidates(${r.id}).discovery_metrics`
        )
      : null,
    validationMetrics: r.validation_metrics_json
      ? parseJsonColumn<StrategyCandidate['validationMetrics']>(
          String(r.validation_metrics_json),
          `strategy_candidates(${r.id}).validation_metrics`
        )
      : null,
    holdoutMetrics: r.holdout_metrics_json
      ? parseJsonColumn<StrategyCandidate['holdoutMetrics']>(
          String(r.holdout_metrics_json),
          `strategy_candidates(${r.id}).holdout_metrics`
        )
      : null,
    crossDatasetResults: parseJsonColumn<StrategyCandidate['crossDatasetResults']>(
      String(r.cross_dataset_json),
      `strategy_candidates(${r.id}).cross_dataset`
    ),
    diagnosis: r.diagnosis_json
      ? parseJsonColumn<StrategyCandidate['diagnosis']>(
          String(r.diagnosis_json),
          `strategy_candidates(${r.id}).diagnosis`
        )
      : null,
    score: Number(r.score),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function rowToEvent(r: Record<string, unknown>): DiscoveryEvent {
  return {
    id: String(r.id),
    sessionId: String(r.session_id),
    level: String(r.level) as DiscoveryEvent['level'],
    phase: String(r.phase) as DiscoveryEvent['phase'],
    message: String(r.message),
    candidateId: r.candidate_id ? String(r.candidate_id) : null,
    createdAt: Number(r.created_at),
  };
}

function rowToPromoted(r: Record<string, unknown>): PromotedStrategy {
  return {
    id: String(r.id),
    candidateId: String(r.candidate_id),
    name: String(r.name),
    description: String(r.description),
    archetype: String(r.archetype) as PromotedStrategy['archetype'],
    spec: parseJsonColumn<PromotedStrategy['spec']>(
      String(r.spec_json),
      `promoted_strategies(${r.id}).spec`
    ),
    sourceDatasetId: String(r.source_dataset_id),
    sourceTimeframe: String(r.source_timeframe) as PromotedStrategy['sourceTimeframe'],
    sourceDataTier: String(r.source_data_tier) as PromotedStrategy['sourceDataTier'],
    validationSnapshot: r.validation_snapshot_json
      ? parseJsonColumn<PromotedStrategy['validationSnapshot']>(
          String(r.validation_snapshot_json),
          `promoted_strategies(${r.id}).validation_snapshot`
        )
      : null,
    promotedAt: Number(r.promoted_at),
    status: String(r.status) as PromotedStrategy['status'],
  };
}

/**
 * Safely marks any orphaned `running` sessions as `paused` on server boot
 * so interrupted autonomous runs can always be inspected and resumed cleanly.
 */
export function recoverOrphanedDiscoverySessions(): number {
  let recovered = 0;
  runInTransaction((db) => {
    const info = db
      .prepare(
        `UPDATE discovery_sessions
         SET status = 'paused', updated_at = ?, last_error = COALESCE(last_error, 'سرور مجدداً راه‌اندازی شد؛ جلسه آماده ادامه است.')
         WHERE status = 'running'`
      )
      .run(Date.now());
    recovered = Number(info.changes ?? 0);
  });
  return recovered;
}

export function listDiscoverySessions(): DiscoverySession[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM discovery_sessions ORDER BY created_at DESC LIMIT 100')
    .all() as Array<Record<string, unknown>>;
  return rows.map(rowToSession);
}

export function getDiscoverySession(id: string): DiscoverySession | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM discovery_sessions WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? rowToSession(row) : null;
}

export function upsertDiscoverySession(session: DiscoverySession): void {
  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO discovery_sessions (
        id, name, status, mode, dataset_id, cross_dataset_ids_json, timeframe,
        config_json, progress_json, last_error, started_at, updated_at, finished_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        status = excluded.status,
        mode = excluded.mode,
        dataset_id = excluded.dataset_id,
        cross_dataset_ids_json = excluded.cross_dataset_ids_json,
        timeframe = excluded.timeframe,
        config_json = excluded.config_json,
        progress_json = excluded.progress_json,
        last_error = excluded.last_error,
        started_at = excluded.started_at,
        updated_at = excluded.updated_at,
        finished_at = excluded.finished_at`
    ).run(
      session.id,
      session.name,
      session.status,
      session.mode,
      session.datasetId,
      JSON.stringify(session.crossDatasetIds ?? []),
      session.timeframe,
      JSON.stringify(session.config),
      JSON.stringify(session.progress),
      session.lastError ?? null,
      session.startedAt ?? null,
      session.updatedAt,
      session.finishedAt ?? null,
      session.createdAt
    );
  });
}

export function deleteDiscoverySession(id: string): void {
  runInTransaction((db) => {
    db.prepare('DELETE FROM discovery_events WHERE session_id = ?').run(id);
    db.prepare('DELETE FROM strategy_candidates WHERE session_id = ?').run(id);
    db.prepare('DELETE FROM discovery_sessions WHERE id = ?').run(id);
  });
}

export function appendDiscoveryEvent(event: DiscoveryEvent): void {
  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO discovery_events (
        id, session_id, level, phase, message, candidate_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      event.id,
      event.sessionId,
      event.level,
      event.phase,
      event.message,
      event.candidateId ?? null,
      event.createdAt
    );
  });
}

export function listDiscoveryEvents(sessionId: string, limit = 150): DiscoveryEvent[] {
  const db = getDb();
  const safeLimit = Math.max(1, Math.min(500, limit));
  const rows = db
    .prepare(
      'SELECT * FROM discovery_events WHERE session_id = ? ORDER BY created_at DESC LIMIT ?'
    )
    .all(sessionId, safeLimit) as Array<Record<string, unknown>>;
  return rows.map(rowToEvent);
}

export function upsertStrategyCandidate(candidate: StrategyCandidate): void {
  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO strategy_candidates (
        id, session_id, parent_id, secondary_parent_id, root_archetype, generation,
        name, hypothesis, rationale, diff_summary, origin, spec_json,
        dataset_id, timeframe, data_tier, status, status_reasons_json,
        discovery_metrics_json, validation_metrics_json, holdout_metrics_json,
        cross_dataset_json, diagnosis_json, score, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        hypothesis = excluded.hypothesis,
        rationale = excluded.rationale,
        diff_summary = excluded.diff_summary,
        spec_json = excluded.spec_json,
        status = excluded.status,
        status_reasons_json = excluded.status_reasons_json,
        discovery_metrics_json = excluded.discovery_metrics_json,
        validation_metrics_json = excluded.validation_metrics_json,
        holdout_metrics_json = excluded.holdout_metrics_json,
        cross_dataset_json = excluded.cross_dataset_json,
        diagnosis_json = excluded.diagnosis_json,
        score = excluded.score,
        updated_at = excluded.updated_at`
    ).run(
      candidate.id,
      candidate.sessionId ?? null,
      candidate.parentId ?? null,
      candidate.secondaryParentId ?? null,
      candidate.rootArchetype,
      candidate.generation,
      candidate.name,
      candidate.hypothesis,
      candidate.rationale,
      candidate.diffSummary,
      candidate.origin,
      JSON.stringify(candidate.spec),
      candidate.datasetId,
      candidate.timeframe,
      candidate.dataTier,
      candidate.status,
      JSON.stringify(candidate.statusReasons ?? []),
      candidate.discoveryMetrics ? JSON.stringify(candidate.discoveryMetrics) : null,
      candidate.validationMetrics ? JSON.stringify(candidate.validationMetrics) : null,
      candidate.holdoutMetrics ? JSON.stringify(candidate.holdoutMetrics) : null,
      JSON.stringify(candidate.crossDatasetResults ?? []),
      candidate.diagnosis ? JSON.stringify(candidate.diagnosis) : null,
      Number.isFinite(candidate.score) ? candidate.score : -100,
      candidate.createdAt,
      candidate.updatedAt
    );
  });
}

export function listStrategyCandidates(filters?: {
  sessionId?: string;
  status?: CandidateStatus;
  limit?: number;
}): StrategyCandidate[] {
  const db = getDb();
  const limit = Math.max(1, Math.min(500, filters?.limit ?? 200));
  if (filters?.sessionId && filters?.status) {
    const rows = db
      .prepare(
        'SELECT * FROM strategy_candidates WHERE session_id = ? AND status = ? ORDER BY score DESC, created_at DESC LIMIT ?'
      )
      .all(filters.sessionId, filters.status, limit) as Array<Record<string, unknown>>;
    return rows.map(rowToCandidate);
  }
  if (filters?.sessionId) {
    const rows = db
      .prepare(
        'SELECT * FROM strategy_candidates WHERE session_id = ? ORDER BY generation ASC, score DESC LIMIT ?'
      )
      .all(filters.sessionId, limit) as Array<Record<string, unknown>>;
    return rows.map(rowToCandidate);
  }
  if (filters?.status) {
    const rows = db
      .prepare(
        'SELECT * FROM strategy_candidates WHERE status = ? ORDER BY score DESC, created_at DESC LIMIT ?'
      )
      .all(filters.status, limit) as Array<Record<string, unknown>>;
    return rows.map(rowToCandidate);
  }
  const rows = db
    .prepare('SELECT * FROM strategy_candidates ORDER BY score DESC, created_at DESC LIMIT ?')
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map(rowToCandidate);
}

export function getStrategyCandidate(id: string): StrategyCandidate | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM strategy_candidates WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? rowToCandidate(row) : null;
}

export function deleteStrategyCandidate(id: string): void {
  runInTransaction((db) => {
    db.prepare('DELETE FROM strategy_candidates WHERE id = ?').run(id);
  });
}

export function listPromotedStrategies(): PromotedStrategy[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM promoted_strategies ORDER BY promoted_at DESC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(rowToPromoted);
}

export function getPromotedStrategy(id: string): PromotedStrategy | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM promoted_strategies WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? rowToPromoted(row) : null;
}

export function upsertPromotedStrategy(item: PromotedStrategy): void {
  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO promoted_strategies (
        id, candidate_id, name, description, archetype, spec_json,
        source_dataset_id, source_timeframe, source_data_tier,
        validation_snapshot_json, promoted_at, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        description = excluded.description,
        spec_json = excluded.spec_json,
        status = excluded.status`
    ).run(
      item.id,
      item.candidateId,
      item.name,
      item.description,
      item.archetype,
      JSON.stringify(item.spec),
      item.sourceDatasetId,
      item.sourceTimeframe,
      item.sourceDataTier,
      item.validationSnapshot ? JSON.stringify(item.validationSnapshot) : null,
      item.promotedAt,
      item.status
    );
  });
}

export function deletePromotedStrategy(id: string): void {
  runInTransaction((db) => {
    db.prepare('DELETE FROM promoted_strategies WHERE id = ?').run(id);
  });
}
