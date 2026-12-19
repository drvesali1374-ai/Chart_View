# Chart View – Research Lab Plan v1.1 (Finalized Product Architecture)

Branch: `chart-view-research-lab-v10` (built on `chart-view-research-lab-v9`)

## 1. Core Guarantees & Strict Research-vs-Strategy Boundary
- **Zero modification** to existing production strategies (`trend_staged_v1` and `fake_breakout_v1`).
- **Explicit `NULL` contract across ALL adapters & storage**:
  - `parseOptionalNum()` in `server/exchanges.ts` rejects `null`, `undefined`, empty/whitespace strings, booleans, and non-numeric strings as explicit `null` while preserving genuine `0`. Applied uniformly to Binance, Bybit, KuCoin, and OKX adapters.
  - SQLite v2 stores `quote_volume`, `trades_count`, `taker_buy_base_volume`, and `taker_buy_quote_volume` as nullable columns with no `DEFAULT 0`.
  - `aggregateCandles()` emits a supplementary field **only** when every sub-bar has it (`presentCount === sourceBarsCount`).
- **Backup & Holdout monotonic integrity (`server/storage.ts`, schemaVersion 2)**:
  - Full backups include `researchSplits`, `holdoutAccessLogs`, `researchHypotheses`, and `researchRuns` (including persisted `runConfig`).
  - Restoring an older backup in `replace` mode preserves `holdout_consumed = 1` monotonically (`MAX(existing, incoming)`) and **never** deletes `holdout_access_logs`.
- **Data Tiering**: `orderflow_native` | `ohlcv_only` | `synthetic_test`. Simulator datasets are strictly capped and never receive research `PASS`.
- **Strict Anti-Lookahead**: All rolling quantiles/medians/ATRs use causal closed `status === 'complete'` bars up to `t` (windows `[t-W .. t-1]`). Control matching excludes overlapping future windows.
- **No CLV Substitution**: `R1` and `takerImbalance` (in Interaction Explorer and R7-A) refuse to run (`BLOCKED`) unless native order-flow fields are present on 100% of bars.

## 2. Finalized Modules (v1.1)
- **Horizons & Purge Buffers**:
  - `15m -> {4, 12, 24}` bars (`purgeBars = 24`), `30m -> purgeBars = 12`, `1h/4h/1D+ -> purgeBars = 6`.
- **Control Stratification & Effective Sample Size**:
  - Causal `ATR(48)[t-1]` tertiles × UTC 8h session block (`00-08`, `08-16`, `16-24`).
  - Greedy forward cooldown `N_eff(h)` alongside raw `N`.
- **Benjamini-Hochberg FDR (`q-value`) & Trial Tracking**:
  - Computes approximate two-sided p-values (`|diff| / Simple SE`) and monotonic step-up BH-FDR `q-values` across horizon groups within a run.
  - Persistent Ledger tracks cumulative exploratory trials and raises a multiple-testing warning when exploratory trials accumulate (`>= 12` / `>= 30`).
- **Event Studies (`R1–R4`) + Plain-Language Guides & Narratives**:
  - `R1_taker_flow`: **شاخص‌های جانشین جریان سفارش (Taker-Flow Proxies)** (`takerImb = (2*tbq - qv) / qv` vs causal `P80/P20`, plus `clvDiv` diagnostic).
  - `R2_compression`: `ATR(8)/ATR(48) <= 0.75` split by activity (`tradesCount` or explicit `volume` degradation) and duration.
  - `R3_path_efficiency`: Kaufman `ER` (`W=12`, sensitivity `8, 16`) on normalized impulses (`>= 2.0 ATR`).
  - `R4_post_shock`: Body `>= 2.5 ATR(48)[t-1]` split by direction and `signedCLV` + `1x/2x/3x` slippage stress.
  - Plain-language Persian guide cards, confidence narratives, Strategy Handoff Spec preview on Validation `PASS`, and offline-safe inline SVG charts (Horizon comparison, MFE/MAE P25–P75 range, Block Stability, Slippage Stress).
- **Feature Interaction Explorer (`DiscoverTab`, `src/core/research/discovery.ts`)**:
  - Causal 2D `A × B` heatmap across 8 features (with strict native guard on `takerImbalance`).
  - Bins are fit **only on Discovery** and frozen for out-of-sample Validation verification.
  - BH-FDR `q <= 0.15` control across all cells. Every finding is strictly labeled **candidate hypothesis**, never a proven strategy.
  - One-click registration as a candidate hypothesis in the Ledger.
- **Cross-Dataset Multi-Symbol Validation (`src/core/research/crossDataset.ts`)**:
  - Evaluates the same `R1–R4` configuration across multiple real datasets, reporting sign agreement %, `totalNEff`, and honest `PASS`/`KILL`/`INCONCLUSIVE`.
- **Null-Market Calibration**:
  - Deterministic Mulberry32 PRNG (`random_walk` and `volatility_clustered_rw`), supporting `5m`/`15m`/`30m`/`1h`/`4h`, separating directional vs magnitude false-pass checks.
- **R7 Diagnostics (`R7-A` & `R7-B`)**:
  - `R7-A`: No-Trade post-filter evaluated causally on `entryBarIdx - 1` across 7 research-derived features (`volTermRatio`, `atrPercentile`, `activityRatio`, `takerImbalance`, `pathEfficiency`, `clv`, `shockBodyAtr`) with optional **Validation out-of-sample comparison** and Funding sensitivity scenarios.
  - `R7-B`: **ارزیابی تشخیصی خلاف‌واقع خروج — نه بک‌تست کامل** — includes configurable custom exit specs (up to 4), conservative `SL`-first resolution for ambiguous same-bar TP/SL, visual delta chart, and rendered interactive **Funding sensitivity table** (scenarios only).
- **Research Ledger Memory & Inspection**:
  - Run Detail inspection modal rendering full persisted charts/heatmap/config.
  - Hypothesis status updates (`PATCH`), parent/child lineage, and trial-count summary strip.
- **Binance USDT-M Perpetual Futures Quick Queue**:
  - One-click download queue inside Research Lab (`BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `BNBUSDT`, `XRPUSDT` · `15m`/`1h`/`4h` · `3m`/`6m`/`1y`/`2y`/`3y`) wired to the existing `/api/jobs` engine.

## 3. Temporal Split Guard & Final Holdout Replay
- Fixed chronological `60 / 20 / 20` split with purge gaps at both boundaries.
- Exploratory routes (`/runs/execute`, `/r7/run`, `/discover/interactions`, `/cross-validate`) enforce `HTTP 403 HOLDOUT_BLOCKED` on Holdout.
- Final Holdout route (`/api/research/holdout/evaluate`) checks `holdoutConsumed` (`HTTP 403 HOLDOUT_ALREADY_CONSUMED`), blocks `synthetic_test` (`HTTP 400`), **replays the exact saved `sourceRun.config` (`costAssumption` + `options`)**, logs permanently to `holdout_access_logs`, and irreversibly sets `holdout_consumed = 1`.

## 4. Trust Criteria & Step-by-Step Workflow
1. **Queue / verify real data** (`orderflow_native` Binance Futures for R1; `ohlcv_only` acceptable for R2–R4).
2. **Create 60/20/20 Temporal Split** (do not reset or consume Holdout during exploration).
3. **Run R1–R4 on Discovery** (inspect narrative, MFE/MAE, Block Stability, Slippage Stress, and `q-FDR`).
4. **Explore 2D interactions** (`Discovery → Validation` frozen bins) and register promising cells as candidate hypotheses.
5. **Validate on Validation & Cross-Dataset** across at least 2–3 real symbols (`signAgreementPct`, `N_eff`).
6. **Optional diagnostic check on R7-A / R7-B** (always verify out-of-sample on Validation; treat Funding rows strictly as sensitivity scenarios).
7. **Only once**, unlock **Final Holdout** for the single frozen candidate hypothesis.

## 5. Honestly Out-of-Scope Limitations
- No ML / Meta-Labeling / DSR / PBO / Moving-Block Bootstrap / rolling Purged Walk-Forward.
- No Dollar Bars, Hurst/Variance Ratio, or Graph DB.
- No real historical Funding Rate / Open Interest / Liquidation Exchange APIs (Funding tables are constant-rate sensitivity scenarios only).
- R7-B is a counterfactual exit diagnostic on the baseline trade list — **not** a full execution/cycle-chaining/margin backtest.
- `simplePValueApprox` and `bhFdrQValue` use approximate normal `Simple SE` and do not replace autocorrelation-robust block bootstrap for overlapping-return inference.
