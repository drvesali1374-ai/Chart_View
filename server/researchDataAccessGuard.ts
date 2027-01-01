import crypto from 'crypto';
import type { Candle, TimeframeId } from '../src/types/market';
import type { ResearchSplit } from '../src/types/research';
import type { AccessScope, TrendHoldoutAuditEntry } from '../src/types/trendForensics';
import { getDb, runInTransaction, StorageError } from './db';
import { createOrResetResearchSplit } from './researchStore';

export interface GuardedCandlesResult {
  split: ResearchSplit;
  candles: Candle[];
  holdoutLockedBars: number;
  holdoutCutoffMs: number;
  auditLogId: string | null;
}

/**
 * Append-only audit logger for BOTH authorized and blocked Holdout access attempts.
 * Never swallows errors silently on authorized Holdout accesses.
 */
export function logHoldoutGuardEvent(params: {
  splitId: string;
  datasetId: string;
  timeframe: TimeframeId;
  scope: AccessScope;
  action: string;
  allowed: boolean;
  reasonFa: string;
  modelId?: string | null;
  modelVersion?: number | null;
  modelFingerprint?: string | null;
  runId?: string | null;
}): string {
  const id = `hlog_${crypto.randomBytes(6).toString('hex')}`;
  const now = Date.now();
  const candidateSummary = `${params.allowed ? 'ALLOWED' : 'BLOCKED'} [${params.scope}] ${params.action}: ${params.reasonFa}`.slice(0, 600);
  runInTransaction((db) => {
    db.prepare(
      `INSERT INTO holdout_access_logs (
        id, split_id, dataset_id, timeframe, hypothesis_id, run_id, candidate_summary, accessed_at,
        scope, action, allowed, reason_fa, model_id, model_version, model_fingerprint
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      params.splitId,
      params.datasetId,
      params.timeframe,
      null,
      params.runId ?? null,
      candidateSummary,
      now,
      params.scope,
      params.action.slice(0, 120),
      params.allowed ? 1 : 0,
      params.reasonFa.slice(0, 400),
      params.modelId ?? null,
      params.modelVersion ?? null,
      params.modelFingerprint ?? null
    );
  });
  return id;
}

export function listTrendHoldoutAuditLogs(datasetId?: string, limit = 150): TrendHoldoutAuditEntry[] {
  const db = getDb();
  const rows = datasetId
    ? (db
        .prepare(
          `SELECT id, split_id, dataset_id, timeframe, scope, action, allowed, reason_fa,
                  model_id, model_version, model_fingerprint, run_id, accessed_at, candidate_summary
           FROM holdout_access_logs
           WHERE dataset_id = ?
           ORDER BY accessed_at DESC LIMIT ?`
        )
        .all(datasetId, limit) as Array<Record<string, unknown>>)
    : (db
        .prepare(
          `SELECT id, split_id, dataset_id, timeframe, scope, action, allowed, reason_fa,
                  model_id, model_version, model_fingerprint, run_id, accessed_at, candidate_summary
           FROM holdout_access_logs
           ORDER BY accessed_at DESC LIMIT ?`
        )
        .all(limit) as Array<Record<string, unknown>>);

  return rows.map((r) => ({
    id: String(r.id),
    splitId: String(r.split_id),
    datasetId: String(r.dataset_id),
    timeframe: String(r.timeframe) as TimeframeId,
    scope: (r.scope ? String(r.scope) : 'final_holdout_evaluation') as AccessScope,
    action: r.action ? String(r.action) : 'legacy_holdout_access',
    allowed: r.allowed === undefined || r.allowed === null ? true : Number(r.allowed) === 1,
    reasonFa: r.reason_fa ? String(r.reason_fa) : String(r.candidate_summary ?? ''),
    modelId: r.model_id ? String(r.model_id) : null,
    modelVersion: r.model_version !== null && r.model_version !== undefined ? Number(r.model_version) : null,
    modelFingerprint: r.model_fingerprint ? String(r.model_fingerprint) : null,
    runId: r.run_id ? String(r.run_id) : null,
    accessedAt: Number(r.accessed_at),
  }));
}

/**
 * Central ResearchDataAccessGuard.
 * Single point of truth preventing Discovery, Validation, Tuning, Feature Context,
 * Background Resolvers, or Ingestion hooks from ever reading Frozen Holdout candles.
 */
export function guardResearchCandlesAccess(params: {
  datasetId: string;
  timeframe: TimeframeId;
  allCandles: Candle[];
  scope: AccessScope;
  action: string;
  allowHoldoutGate?: boolean;
  modelId?: string | null;
  modelVersion?: number | null;
  modelFingerprint?: string | null;
  runId?: string | null;
  /** Cutoff timestamp after which genuinely new live candles arrived post-dataset snapshot. */
  liveForwardAfterMs?: number | null;
}): GuardedCandlesResult {
  const closed = params.allCandles
    .filter((c) => c.status !== 'forming' && Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.openTime - b.openTime);

  const split = createOrResetResearchSplit(params.datasetId, params.timeframe, closed);
  const holdoutCutoffMs = split.holdoutStartMs;
  const holdoutLockedBars = closed.filter((c) => c.openTime >= holdoutCutoffMs).length;

  if (params.scope === 'final_holdout_evaluation') {
    if (!params.allowHoldoutGate || !params.modelId || !params.modelFingerprint) {
      logHoldoutGuardEvent({
        splitId: split.id,
        datasetId: params.datasetId,
        timeframe: params.timeframe,
        scope: params.scope,
        action: params.action,
        allowed: false,
        reasonFa: 'دسترسی به بازه Holdout بدون تایید درگاه ارزیابی نهایی یا اثرانگشت مدل منجمد مسدود شد.',
        modelId: params.modelId,
        modelVersion: params.modelVersion,
        modelFingerprint: params.modelFingerprint,
        runId: params.runId,
      });
      throw new StorageError(
        'دسترسی به بازه Frozen Holdout مسدود است (نیازمند مدل منجمد و درگاه Final Holdout Evaluation).',
        'HOLDOUT_BLOCKED'
      );
    }

    const auditLogId = logHoldoutGuardEvent({
      splitId: split.id,
      datasetId: params.datasetId,
      timeframe: params.timeframe,
      scope: params.scope,
      action: params.action,
      allowed: true,
      reasonFa: `ارزیابی نهایی Holdout روی مدل منجمد ${params.modelId} v${params.modelVersion ?? 1} انجام شد.`,
      modelId: params.modelId,
      modelVersion: params.modelVersion,
      modelFingerprint: params.modelFingerprint,
      runId: params.runId,
    });

    return {
      split,
      candles: closed,
      holdoutLockedBars,
      holdoutCutoffMs,
      auditLogId,
    };
  }

  if (params.scope === 'live_forward') {
    // Strictly allow ONLY genuinely post-holdout-end live candles (never historical holdout window)
    const liveCutoff = Math.max(split.holdoutEndMs, params.liveForwardAfterMs ?? split.holdoutEndMs);
    const liveTail = closed.filter((c) => c.openTime > liveCutoff);
    return {
      split,
      candles: liveTail,
      holdoutLockedBars,
      holdoutCutoffMs,
      auditLogId: null,
    };
  }

  if (params.scope === 'discovery_only') {
    const discOnly = closed.filter((c) => c.openTime <= split.discoveryEndMs);
    return {
      split,
      candles: discOnly,
      holdoutLockedBars,
      holdoutCutoffMs,
      auditLogId: null,
    };
  }

  // 'discovery_and_validation' and 'feature_context_only': physically exclude Holdout!
  // Keeps Purge & Embargo bars intact inside the timeline so SplitTimeline preserves true indices!
  const noHoldout = closed.filter((c) => c.openTime < holdoutCutoffMs);
  return {
    split,
    candles: noHoldout,
    holdoutLockedBars,
    holdoutCutoffMs,
    auditLogId: null,
  };
}
