import crypto from 'crypto';
import type { Candle, TimeframeId } from '../src/types/market';
import type {
  CostAssumption,
  DirectionExpectation,
  HoldoutAccessLog,
  HypothesisStatus,
  ResearchDecisionLabel,
  ResearchFailureReason,
  ResearchFamilyId,
  ResearchHypothesis,
  ResearchLedgerStats,
  ResearchRunConfig,
  ResearchRunPayload,
  ResearchRunRecord,
  ResearchRunSummary,
  ResearchSplit,
  SplitSegment,
} from '../src/types/research';
import { getDb, parseJsonColumn, runInTransaction, StorageError } from './db';

export function getPurgeBarsForTimeframe(timeframe: TimeframeId): number {
  if (timeframe === '1h' || timeframe === '2h' || timeframe === '4h' || timeframe === '6h' || timeframe === '12h' || timeframe === '1D' || timeframe === '3D' || timeframe === '1W' || timeframe === '1M') {
    return 6;
  }
  if (timeframe === '30m') return 12;
  return 24;
}

interface SplitRow {
  id: string;
  dataset_id: string;
  timeframe: string;
  purge_bars: number;
  discovery_start_ms: number;
  discovery_end_ms: number;
  validation_start_ms: number;
  validation_end_ms: number;
  holdout_start_ms: number;
  holdout_end_ms: number;
  discovery_bars: number;
  validation_bars: number;
  holdout_bars: number;
  holdout_consumed: number;
  consumed_at: number | null;
  created_at: number;
}

function rowToSplit(row: SplitRow): ResearchSplit {
  return {
    id: row.id,
    datasetId: row.dataset_id,
    timeframe: row.timeframe as TimeframeId,
    purgeBars: Number(row.purge_bars),
    discoveryStartMs: Number(row.discovery_start_ms),
    discoveryEndMs: Number(row.discovery_end_ms),
    validationStartMs: Number(row.validation_start_ms),
    validationEndMs: Number(row.validation_end_ms),
    holdoutStartMs: Number(row.holdout_start_ms),
    holdoutEndMs: Number(row.holdout_end_ms),
    discoveryBars: Number(row.discovery_bars),
    validationBars: Number(row.validation_bars),
    holdoutBars: Number(row.holdout_bars),
    holdoutConsumed: Boolean(row.holdout_consumed),
    consumedAt: row.consumed_at === null ? null : Number(row.consumed_at),
    createdAt: Number(row.created_at),
  };
}

export function getResearchSplit(datasetId: string, timeframe: TimeframeId): ResearchSplit | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM research_splits WHERE dataset_id = ? AND timeframe = ?')
    .get(datasetId, timeframe) as SplitRow | undefined;
  return row ? rowToSplit(row) : null;
}

export function listResearchSplits(datasetId?: string): ResearchSplit[] {
  const db = getDb();
  const rows = datasetId
    ? (db
        .prepare('SELECT * FROM research_splits WHERE dataset_id = ? ORDER BY created_at DESC')
        .all(datasetId) as unknown as SplitRow[])
    : (db.prepare('SELECT * FROM research_splits ORDER BY created_at DESC').all() as unknown as SplitRow[]);
  return rows.map(rowToSplit);
}

/**
 * Computes and persists a fixed chronological 60/20/20 temporal split with purge buffer
 * between Discovery|Validation and Validation|Holdout.
 * Refuses to overwrite an existing split whose Holdout has already been consumed.
 */
export function createOrResetResearchSplit(
  datasetId: string,
  timeframe: TimeframeId,
  candles: Candle[],
  forceReset = false
): ResearchSplit {
  const existing = getResearchSplit(datasetId, timeframe);
  if (existing && !forceReset) {
    return existing;
  }
  if (existing && existing.holdoutConsumed) {
    throw new StorageError(
      'بازه Holdout این مجموعه داده قبلاً مصرف (Consumed) شده و بازنشانی تقسیم‌بندی برای حفظ اعتبار علمی مجاز نیست.',
      'HOLDOUT_ALREADY_CONSUMED'
    );
  }

  const complete = candles.filter((c) => c.status === 'complete').sort((a, b) => a.openTime - b.openTime);
  const purgeBars = getPurgeBarsForTimeframe(timeframe);
  const minRequired = 60 + purgeBars * 2;
  if (complete.length < minRequired) {
    throw new StorageError(
      `تعداد کندل‌های کامل (${complete.length}) برای تقسیم‌بندی زمانی ۶۰/۲۰/۲۰ با بافر Purge=${purgeBars} کافی نیست (حداقل ${minRequired} کندل نیاز است).`,
      'INSUFFICIENT_CANDLES'
    );
  }

  const n = complete.length;
  const rawDiscEnd = Math.floor(n * 0.6);
  const rawValEnd = Math.floor(n * 0.8);

  const discStartIdx = 0;
  const discEndIdx = Math.max(discStartIdx + 10, rawDiscEnd - purgeBars);
  const valStartIdx = Math.min(n - 1, rawDiscEnd);
  const valEndIdx = Math.max(valStartIdx + 10, rawValEnd - purgeBars);
  const holdStartIdx = Math.min(n - 1, rawValEnd);
  const holdEndIdx = n - 1;

  if (discEndIdx <= discStartIdx || valEndIdx <= valStartIdx || holdEndIdx <= holdStartIdx) {
    throw new StorageError('بازه کندل‌ها پس از اعمال بافر Purge بیش از حد کوتاه است.', 'INSUFFICIENT_CANDLES');
  }

  const split: ResearchSplit = {
    id: existing?.id ?? `spl_${crypto.randomBytes(6).toString('hex')}`,
    datasetId,
    timeframe,
    purgeBars,
    discoveryStartMs: complete[discStartIdx].openTime,
    discoveryEndMs: complete[discEndIdx].openTime,
    validationStartMs: complete[valStartIdx].openTime,
    validationEndMs: complete[valEndIdx].openTime,
    holdoutStartMs: complete[holdStartIdx].openTime,
    holdoutEndMs: complete[holdEndIdx].openTime,
    discoveryBars: discEndIdx - discStartIdx + 1,
    validationBars: valEndIdx - valStartIdx + 1,
    holdoutBars: holdEndIdx - holdStartIdx + 1,
    holdoutConsumed: false,
    consumedAt: null,
    createdAt: Date.now(),
  };

  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO research_splits (
        id, dataset_id, timeframe, purge_bars,
        discovery_start_ms, discovery_end_ms,
        validation_start_ms, validation_end_ms,
        holdout_start_ms, holdout_end_ms,
        discovery_bars, validation_bars, holdout_bars,
        holdout_consumed, consumed_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?)
      ON CONFLICT(dataset_id, timeframe) DO UPDATE SET
        purge_bars = excluded.purge_bars,
        discovery_start_ms = excluded.discovery_start_ms,
        discovery_end_ms = excluded.discovery_end_ms,
        validation_start_ms = excluded.validation_start_ms,
        validation_end_ms = excluded.validation_end_ms,
        holdout_start_ms = excluded.holdout_start_ms,
        holdout_end_ms = excluded.holdout_end_ms,
        discovery_bars = excluded.discovery_bars,
        validation_bars = excluded.validation_bars,
        holdout_bars = excluded.holdout_bars,
        created_at = excluded.created_at`
    ).run(
      split.id,
      split.datasetId,
      split.timeframe,
      split.purgeBars,
      split.discoveryStartMs,
      split.discoveryEndMs,
      split.validationStartMs,
      split.validationEndMs,
      split.holdoutStartMs,
      split.holdoutEndMs,
      split.discoveryBars,
      split.validationBars,
      split.holdoutBars,
      split.createdAt
    );
  });

  return getResearchSplit(datasetId, timeframe)!;
}

/**
 * Server-side temporal split guard.
 * Strictly blocks Holdout access on normal/exploratory execution paths.
 */
export function sliceCandlesForSplit(
  allCandles: Candle[],
  split: ResearchSplit,
  segment: SplitSegment,
  options?: { allowFinalHoldoutGate?: boolean }
): Candle[] {
  if (segment === 'holdout' && !options?.allowFinalHoldoutGate) {
    throw new StorageError(
      'دسترسی به بازه Frozen Holdout در مسیرهای اکتشافی و عادی مسدود است. فقط از طریق درگاه ارزیابی نهایی (Final Holdout) مجاز است.',
      'HOLDOUT_BLOCKED'
    );
  }

  let startMs = split.discoveryStartMs;
  let endMs = split.discoveryEndMs;
  if (segment === 'validation') {
    startMs = split.validationStartMs;
    endMs = split.validationEndMs;
  } else if (segment === 'holdout') {
    startMs = split.holdoutStartMs;
    endMs = split.holdoutEndMs;
  }

  return allCandles.filter((c) => c.openTime >= startMs && c.openTime <= endMs);
}

/**
 * Permanently logs a Final Holdout access and marks the split's Holdout as CONSUMED.
 */
export function recordHoldoutAccessAndConsume(params: {
  splitId: string;
  datasetId: string;
  timeframe: TimeframeId;
  hypothesisId: string | null;
  runId: string | null;
  candidateSummary: string;
}): HoldoutAccessLog {
  const now = Date.now();
  const log: HoldoutAccessLog = {
    id: `hlog_${crypto.randomBytes(6).toString('hex')}`,
    splitId: params.splitId,
    datasetId: params.datasetId,
    timeframe: params.timeframe,
    hypothesisId: params.hypothesisId,
    runId: params.runId,
    candidateSummary: params.candidateSummary.slice(0, 600),
    accessedAt: now,
  };

  runInTransaction((db) => {
    db.prepare(
      'UPDATE research_splits SET holdout_consumed = 1, consumed_at = COALESCE(consumed_at, ?) WHERE id = ?'
    ).run(now, params.splitId);
    db.prepare(
      `INSERT INTO holdout_access_logs (
        id, split_id, dataset_id, timeframe, hypothesis_id, run_id, candidate_summary, accessed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      log.id,
      log.splitId,
      log.datasetId,
      log.timeframe,
      log.hypothesisId,
      log.runId,
      log.candidateSummary,
      log.accessedAt
    );
  });

  return log;
}

export function listHoldoutAccessLogs(datasetId?: string): HoldoutAccessLog[] {
  const db = getDb();
  const rows = datasetId
    ? (db
        .prepare('SELECT * FROM holdout_access_logs WHERE dataset_id = ? ORDER BY accessed_at DESC')
        .all(datasetId) as Array<{
        id: string;
        split_id: string;
        dataset_id: string;
        timeframe: string;
        hypothesis_id: string | null;
        run_id: string | null;
        candidate_summary: string;
        accessed_at: number;
      }>)
    : (db
        .prepare('SELECT * FROM holdout_access_logs ORDER BY accessed_at DESC')
        .all() as Array<{
        id: string;
        split_id: string;
        dataset_id: string;
        timeframe: string;
        hypothesis_id: string | null;
        run_id: string | null;
        candidate_summary: string;
        accessed_at: number;
      }>);

  return rows.map((r) => ({
    id: r.id,
    splitId: r.split_id,
    datasetId: r.dataset_id,
    timeframe: r.timeframe as TimeframeId,
    hypothesisId: r.hypothesis_id,
    runId: r.run_id,
    candidateSummary: r.candidate_summary,
    accessedAt: Number(r.accessed_at),
  }));
}

interface HypothesisRow {
  id: string;
  family_id: string;
  parent_hypothesis_id: string | null;
  title: string;
  direction_expectation: string;
  horizon_bars_json: string;
  invalidation_rule: string;
  cost_assumption_json: string;
  notes: string;
  status: string;
  created_at: number;
  updated_at: number;
}

function rowToHypothesis(r: HypothesisRow): ResearchHypothesis {
  return {
    id: r.id,
    familyId: r.family_id as ResearchFamilyId,
    parentHypothesisId: r.parent_hypothesis_id,
    title: r.title,
    directionExpectation: r.direction_expectation as DirectionExpectation,
    horizonBars: parseJsonColumn<number[]>(r.horizon_bars_json, `research_hypotheses(${r.id}).horizon_bars`),
    invalidationRule: r.invalidation_rule,
    costAssumption: parseJsonColumn<CostAssumption>(
      r.cost_assumption_json,
      `research_hypotheses(${r.id}).cost_assumption`
    ),
    notes: r.notes,
    status: r.status as HypothesisStatus,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export function listResearchHypotheses(): ResearchHypothesis[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM research_hypotheses ORDER BY updated_at DESC, created_at DESC')
    .all() as unknown as HypothesisRow[];
  return rows.map(rowToHypothesis);
}

export function getResearchHypothesis(id: string): ResearchHypothesis | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM research_hypotheses WHERE id = ?')
    .get(id) as HypothesisRow | undefined;
  return row ? rowToHypothesis(row) : null;
}

export function upsertResearchHypothesis(h: ResearchHypothesis): ResearchHypothesis {
  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO research_hypotheses (
        id, family_id, parent_hypothesis_id, title, direction_expectation,
        horizon_bars_json, invalidation_rule, cost_assumption_json,
        notes, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        family_id = excluded.family_id,
        parent_hypothesis_id = excluded.parent_hypothesis_id,
        title = excluded.title,
        direction_expectation = excluded.direction_expectation,
        horizon_bars_json = excluded.horizon_bars_json,
        invalidation_rule = excluded.invalidation_rule,
        cost_assumption_json = excluded.cost_assumption_json,
        notes = excluded.notes,
        status = excluded.status,
        updated_at = excluded.updated_at`
    ).run(
      h.id,
      h.familyId,
      h.parentHypothesisId ?? null,
      h.title,
      h.directionExpectation,
      JSON.stringify(h.horizonBars),
      h.invalidationRule,
      JSON.stringify(h.costAssumption),
      h.notes,
      h.status,
      h.createdAt,
      h.updatedAt
    );
  });
  return h;
}

export function deleteResearchHypothesis(id: string): void {
  runInTransaction((db) => {
    db.prepare('DELETE FROM research_hypotheses WHERE id = ?').run(id);
  });
}

interface ResearchRunRow {
  id: string;
  hypothesis_id: string | null;
  family_id: string;
  dataset_id: string;
  split_id: string | null;
  split_segment: string;
  timeframe: string;
  data_tier: string;
  decision_label: string;
  failure_reasons_json: string;
  summary_json: string;
  payload_json: string;
  created_at: number;
}

function rowToRun(r: ResearchRunRow): ResearchRunRecord {
  const summary = parseJsonColumn<ResearchRunSummary>(r.summary_json, `research_runs(${r.id}).summary`);
  return {
    id: r.id,
    hypothesisId: r.hypothesis_id,
    familyId: r.family_id as ResearchFamilyId,
    datasetId: r.dataset_id,
    splitId: r.split_id,
    splitSegment: r.split_segment as SplitSegment | 'synthetic',
    timeframe: r.timeframe as TimeframeId,
    dataTier: r.data_tier as ResearchRunRecord['dataTier'],
    decisionLabel: r.decision_label as ResearchDecisionLabel,
    failureReasons: parseJsonColumn<ResearchFailureReason[]>(
      r.failure_reasons_json,
      `research_runs(${r.id}).failure_reasons`
    ),
    summary,
    config: summary.runConfig,
    payload: parseJsonColumn<ResearchRunPayload>(r.payload_json, `research_runs(${r.id}).payload`),
    createdAt: Number(r.created_at),
  };
}

export function saveResearchRun(run: ResearchRunRecord): ResearchRunRecord {
  const summaryToStore: ResearchRunSummary = run.config
    ? { ...run.summary, runConfig: run.config }
    : run.summary;
  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO research_runs (
        id, hypothesis_id, family_id, dataset_id, split_id, split_segment,
        timeframe, data_tier, decision_label, failure_reasons_json,
        summary_json, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      run.id,
      run.hypothesisId ?? null,
      run.familyId,
      run.datasetId,
      run.splitId ?? null,
      run.splitSegment,
      run.timeframe,
      run.dataTier,
      run.decisionLabel,
      JSON.stringify(run.failureReasons),
      JSON.stringify(summaryToStore),
      JSON.stringify(run.payload),
      run.createdAt
    );
  });
  return run;
}

export function listResearchRuns(limit = 100): ResearchRunRecord[] {
  const db = getDb();
  const safeLimit = Math.max(1, Math.min(500, Math.trunc(limit)));
  const rows = db
    .prepare('SELECT * FROM research_runs ORDER BY created_at DESC LIMIT ?')
    .all(safeLimit) as unknown as ResearchRunRow[];
  return rows.map(rowToRun);
}

export function getResearchRun(id: string): ResearchRunRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM research_runs WHERE id = ?')
    .get(id) as ResearchRunRow | undefined;
  return row ? rowToRun(row) : null;
}

export function deleteResearchRun(id: string): void {
  runInTransaction((db) => {
    db.prepare('DELETE FROM research_runs WHERE id = ?').run(id);
  });
}

export function updateResearchHypothesisPartial(
  id: string,
  patch: {
    status?: HypothesisStatus;
    notes?: string;
    invalidationRule?: string;
    title?: string;
  }
): ResearchHypothesis | null {
  const existing = getResearchHypothesis(id);
  if (!existing) return null;
  const updated: ResearchHypothesis = {
    ...existing,
    status: patch.status ?? existing.status,
    notes: patch.notes !== undefined ? patch.notes.trim().slice(0, 1200) : existing.notes,
    invalidationRule:
      patch.invalidationRule !== undefined
        ? patch.invalidationRule.trim().slice(0, 500)
        : existing.invalidationRule,
    title: patch.title !== undefined && patch.title.trim() ? patch.title.trim().slice(0, 160) : existing.title,
    updatedAt: Date.now(),
  };
  return upsertResearchHypothesis(updated);
}

export function getResearchLedgerStats(datasetId?: string): ResearchLedgerStats {
  const db = getDb();
  const runRows = datasetId
    ? (db
        .prepare('SELECT family_id, decision_label, split_segment FROM research_runs WHERE dataset_id = ?')
        .all(datasetId) as Array<{ family_id: string; decision_label: string; split_segment: string }>)
    : (db
        .prepare('SELECT family_id, decision_label, split_segment FROM research_runs')
        .all() as Array<{ family_id: string; decision_label: string; split_segment: string }>);

  const hypRows = db
    .prepare('SELECT status FROM research_hypotheses')
    .all() as Array<{ status: string }>;

  const runsByFamily: Record<string, number> = {};
  const runsByDecision: Record<ResearchDecisionLabel, number> = {
    PASS: 0,
    KILL: 0,
    INCONCLUSIVE: 0,
    BLOCKED: 0,
  };
  let exploratoryTrialsCount = 0;
  let holdoutRunsCount = 0;

  for (const r of runRows) {
    runsByFamily[r.family_id] = (runsByFamily[r.family_id] ?? 0) + 1;
    if (r.decision_label in runsByDecision) {
      runsByDecision[r.decision_label as ResearchDecisionLabel] += 1;
    }
    if (r.split_segment === 'holdout') {
      holdoutRunsCount += 1;
    } else if (r.split_segment === 'discovery' || r.split_segment === 'validation') {
      exploratoryTrialsCount += 1;
    }
  }

  const hypothesesByStatus: Record<HypothesisStatus, number> = {
    draft: 0,
    active: 0,
    passed: 0,
    killed: 0,
    inconclusive: 0,
  };
  for (const h of hypRows) {
    if (h.status in hypothesesByStatus) {
      hypothesesByStatus[h.status as HypothesisStatus] += 1;
    }
  }

  let multipleTestingWarning: string | null = null;
  if (exploratoryTrialsCount >= 30) {
    multipleTestingWarning = `هشدار جدی آزمون چندگانه: تاکنون ${exploratoryTrialsCount} اجرای اکتشافی ثبت شده است. احتمال یافتن نتیجه مثبت تصادفی (False Discovery) بالاست؛ هر یافته را حتماً با Validation و نمادهای دیگر راستی‌آزمایی کنید.`;
  } else if (exploratoryTrialsCount >= 12) {
    multipleTestingWarning = `توجه به تعداد آزمایش‌ها: ${exploratoryTrialsCount} اجرای اکتشافی ثبت شده است. پیش از اعتماد به یک PASS، پایداری زمانی و q-value تعدیل‌شده (BH-FDR) را بررسی کنید.`;
  }

  return {
    totalRuns: runRows.length,
    exploratoryTrialsCount,
    holdoutRunsCount,
    runsByFamily,
    runsByDecision,
    hypothesesByStatus,
    multipleTestingWarning,
  };
}

export type { ResearchRunConfig };
