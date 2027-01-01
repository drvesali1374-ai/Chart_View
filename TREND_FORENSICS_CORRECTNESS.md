# Trend Forensics v14.1 — Correctness Architecture

This document records the exact methodological invariants enforced by `trend-forensics-v14.1`.

## 1. Anti-Lookahead & Causal Timestamp Contract
- **Label-Only Detectors** (`trend_scanning`, `change_point`, `triple_barrier`):
  - Always set `firstDetectionAt = null`, `firstKnownAt = null`, `firstKnownIdx = null`.
  - Only `eventStartAt`, `eventEndAt`, and `labelKnownAt` (after all evaluated future horizons close) are populated.
  - Incomplete tail events are marked `censored = true` with `labelKnownAt = null`.
- **Causal Detector** (`directional_change`):
  - Records `firstDetectionAt` / `firstKnownAt` at the exact closed candle where price crosses the reversal threshold (`>= eventStartAt`).
- **Pre-Trend Feature Matrix**: Computed strictly using bars `<= t` (verified by future-mutation invariance test in `src/core/trendForensics/trendForensics.test.ts`).

## 2. Split Timeline & Holdout Isolation
- `buildSplitTimeline()` partitions the series into explicit roles: `discovery`, `purged`, `validation`, `embargo`, and `holdout`.
- Discovery and Validation are **never** concatenated across Purge/Embargo gaps.
- Dynamic purge length respects `labelHorizonBars`.
- `guardResearchCandlesAccess()` in `server/researchDataAccessGuard.ts`:
  - `discovery_and_validation`: strips Holdout bars out of memory before analysis.
  - `final_holdout_evaluation`: throws unless `allowHoldoutGate === true`, and logs every allowed and blocked attempt in append-only `holdout_access_logs`.
- `trend_final_holdout_evaluations` uses `INSERT OR IGNORE` so once a `(splitId, modelId, modelVersion)` evaluation is recorded, it is immutable and survives backup/replace operations.

## 3. Matched Controls & Two-Tier Transparency
- **Tier 1 (Exact/Strict)**: Non-trend bars strictly outside `[retrospectiveStartIdx - cooldown, retrospectiveEndIdx + cooldown]`, matched on causal ATR volatility tertile, UTC session block, and relative volume band inside the exact same split role.
- **Tier 2 (Onset-Disjoint Relaxed Fallback)**: Continuous zigzag methods (such as Directional Change) partition `~98%–99.6%` of bars peak-to-trough. When Tier 1 contains fewer than `max(8, events.length)` free bars, Tier 2 admits non-directional (`pathEfficiency < 0.45`) bars strictly outside every event's onset window (`[start - guard, min(end, start + guard)]`) inside the same split role. Every Tier 2 match is explicitly labeled `relaxedStratum = true`, counted separately in `relaxedStratumCount`, and disclosed in `reasonDroppedFa`.

## 4. Statistical Rigor
- **Effective Sample Size (`N_eff`)**: Overlap-spacing cap combined with Bartlett lag-1 autocorrelation adjustment.
- **Hypothesis Testing**: Exact Student-t two-sided p-value with Welch-Satterthwaite degrees of freedom, block bootstrap CI, and Benjamini-Hochberg FDR (`q-value`) across the documented feature family.
- **Matrix Profile**: Chunked full-history scanning across the allowed non-holdout window (`processedBars / totalBars`, `chunkCount`, `overlapBars`).
- **Null-Market 3-State Verdict**:
  - `PASS`: `realFdrSurvivorsCount > 0` AND strictly above `max(nullCiHigh, nullAvg * 1.5)`.
  - `INCONCLUSIVE`: fewer than 2 valid seeds OR `real === 0 && nullAvg === 0` (no discriminative power — never reported as `PASS`).
  - `FAIL`: otherwise.

## 5. Model Integrity, Calibration & Outcome Resolution
- `assertScalerCompatible()` verifies both locked `featureOrdering` and `scalerVersion === 'robust-iqr-v2'`.
- `validateModelArtifact()` verifies algorithm-specific parameters before persistence or scoring.
- `rawScore` is never mixed with calibrated probability; uncalibrated models return `calibratedProbability = null`.
- OOF calibration uses Platt scaling or Isotonic PAV on out-of-fold validation predictions.
- Same-bar TP + SL hits resolve to `AMBIGUOUS` by default (configurable to `conservative_stop_first`).
- `rocAuc` and `prAuc` return `null` whenever `hasFullConfusionMatrix === false`.
- Same-symbol re-runs are explicitly flagged `isSameSymbolReproduction = true` and never presented as Cross-Symbol transfer.

## 6. Operational Guarantees
- 9-stage cooperative async runner persists stage payloads in `trend_job_checkpoints` keyed by `configFingerprint`.
- Orphaned `running` jobs are recovered cleanly on server startup (`recoverOrphanedTrendForensicsRuns`).
- `listAllPendingTrendPredictions` removes the legacy 500-row cap via batched SQL scans.
- `listTrendPredictionsPaginated` performs SQL-side filtering, sorting, counting, and pagination.
