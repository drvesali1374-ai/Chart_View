# Trend Forensics v14.1 — Changelog (Correctness & Guided Workflow)

Base branch: `chart-view-trend-forensics-v14` (`f2a684848a1508d8529546d9b08f3124ba4e2b04`)  
Release branch: `chart-view-trend-forensics-v14.1-correctness`

## 1. Scientific & Statistical Correctness Fixes
- **Causal vs Label-Only Separation (`src/core/trendForensics/segmentation/trendSegmentation.ts`, `snapshots/anatomy.ts`)**
  - Enforced `firstDetectionAt = null`, `firstKnownAt = null`, `firstKnownIdx = null` strictly on retrospective label-only detectors (`trend_scanning`, `change_point`, `triple_barrier`).
  - Only `directional_change` emits causal `firstDetectionAt` / `firstKnownAt` at the exact reversal-threshold candle.
  - Guarded `early_trigger` anatomy snapshot emission on `ev.firstKnownIdx !== null`.
- **Non-Concatenating Split Timeline (`src/core/trendForensics/timeline/splitTimeline.ts`)**
  - Built explicit `SplitTimeline` roles (`discovery`, `validation`, `purged`, `embargo`, `holdout`) so Discovery and Validation are never concatenated across Purge/Embargo gaps.
  - Dynamic purge honors `labelHorizonBars` and blocks leaking horizons at split boundaries.
- **Exact Student-t, `N_eff`, Chunked Matrix Profile & Scaler Lock (`discoveryStats.ts`, `genomeEngine.ts`)**
  - Added exact Student-t two-sided p-values and autocorrelation/overlap-aware `estimateAutocorrEffectiveN`.
  - Upgraded Matrix Profile to chunked full-history coverage (`processedBars / totalBars`, `chunkCount`, `overlapBars`).
  - Fixed `assertScalerCompatible` to throw loudly on both `featureOrdering` mismatches AND `scalerVersion !== TREND_SCALER_VERSION`.
- **Matched Controls Transparency (`src/core/trendForensics/controls/matchedControls.ts`)**
  - Discovered during live benchmarking that continuous zigzag detectors (especially `directional_change`) cover `98.2%–99.6%` of bars back-to-back, causing naive full-interval exclusion to return `0` controls.
  - Implemented a two-tier split-safe control pool: strict interval-free pool first, followed (only when sparse) by an onset-disjoint, non-directional fallback pool strictly inside the same split role and explicitly flagged `relaxedStratum = true` in `matchedControlsQuality` (`exactStratumCount` vs `relaxedStratumCount` and `reasonDroppedFa`).
- **Calibration, Ambiguous Bars & Null-Market Honesty (`patternModels.ts`, `outcomeResolver.ts`, `orchestrator.ts`)**
  - Added Platt scaling and Isotonic PAV calibration strictly separated from `rawScore`.
  - Default same-bar TP+SL policy is `AMBIGUOUS` (with `conservative_stop_first` option), and `hasFullConfusionMatrix` stays `false` when negative alerts are uncounted (`rocAuc = null`, `prAuc = null`).
  - Null-Market 3-state verdict (`PASS` / `FAIL` / `INCONCLUSIVE`): `0 vs 0` FDR survivors now strictly returns `INCONCLUSIVE` (`passedSanityCheck = false`).
  - Added `validateModelArtifact` before saving/scoring.

## 2. Server Persistence, Holdout Guard & Pipeline (Schema v7)
- **Schema v7 (`server/db.ts`)**: Added `trend_final_holdout_evaluations`, `trend_job_checkpoints`, and extended `holdout_access_logs` & `trend_predictions`.
- **Holdout Access Guard (`server/researchDataAccessGuard.ts`)**: Enforces mandatory `AccessScope` checks across routes, ingestion, and resolver; blocks unconfirmed Holdout access and appends immutable `holdout_access_logs` entries.
- **9-Stage Cooperative Checkpointed Pipeline (`server/trendForensicsRunner.ts`)**: True async stages with `setImmediate` yields, persisted stage payloads keyed by `configFingerprint`, real pause/resume/cancel, and startup orphan recovery (`recoverOrphanedTrendForensicsRuns`).
- **Immutable Final Holdout & Backup/Replace Safety (`server/trendForensicsStore.ts`, `server/trendForensicsRoutes.ts`)**: `INSERT OR IGNORE` prevents overwriting Final Holdout evaluations; backup replace preserves `trend_final_holdout_evaluations` and `holdout_access_logs` monotonically.
- **Unbounded Pending Resolver & SQL Pagination (`server/trendForensicsResolver.ts`, `server/trendForensicsStore.ts`)**: Removed the 500-row pending scan cap via batched offset scanning (`listAllPendingTrendPredictions`) and added SQL-backed pagination/filtering for `GET /predictions`.

## 3. Guided 11-Step Workflow, Chart Overlays & Cleanup
- **Guided UI (`src/components/trendForensics/GuidedWorkflow.tsx`)**: Added non-blocking 11-step `ResearchJourneyBar` (wrapped on desktop so all 11 steps remain visible with proper RTL step numbers), collapsible `ContextualStageGuide` per tab, 13-term Persian glossary tooltips, prerequisites checklist, and `TruthfulStatusBadge`.
- **Visual Polish Across Tabs & Chart (`strategyLayer.ts`, `Trend*.tsx`)**:
  - Distinct markers on chart: causal `detection` (solid diamond), label-only `trend_event` (dashed hollow circle), `prediction` (triangle + violet `?` for `AMBIGUOUS`), target/stop brackets on focused prediction, and glowing focus ring.
  - Forecast tab highlights `isSameSymbolReproduction`, supports `target_threshold_adaptation`, true server-side pagination/filters, Final Frozen Holdout confirmation gate, and Audit Log viewer.
  - Deleted 6 unused temporary `Paste_*` / `____*.txt` assets from `public/assets/aistudio/`.
- **Protected Strategy Isolation**: Zero modifications to `src/core/strategies/trendStagedStrategy.ts` or `src/core/strategies/fakeBreakoutStrategy.ts`.
