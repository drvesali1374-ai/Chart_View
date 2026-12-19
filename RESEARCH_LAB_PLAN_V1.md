# Chart View – Research Lab Plan v1.0 (Implemented Architecture)

Branch: `chart-view-research-lab-v9` (branched from `chart-view-offline-v8`)

## 1. Core Design Guarantees
- **Zero modification** to existing strategies (`trend_staged_v1` and `fake_breakout_v1`).
- **Explicit `NULL` contract**: Missing supplementary exchange fields (`quoteVolume`, `tradesCount`, `takerBuyBaseVolume`, `takerBuyQuoteVolume`) are persisted and transmitted as SQLite `NULL` / JSON `null` — never coerced to `0`.
- **Safe aggregation (`src/core/timeframes.ts`)**: `aggregateCandles()` emits a supplementary field ONLY when `presentCount === sourceBarsCount`; partial presence emits explicit `null` to prevent dividing partial sums against full bucket volume.
- **SQLite schema v2 (`server/db.ts`)**: Safely upgrades v1 databases via idempotent `ALTER TABLE` (nullable, no `DEFAULT 0`) and adds `research_splits`, `holdout_access_logs`, `research_hypotheses`, and `research_runs`.
- **Data Tiering**: `orderflow_native` | `ohlcv_only` | `synthetic_test`. Simulator data is strictly capped and never awarded research `PASS`.
- **Strict Anti-Lookahead**: All features are strictly causal (closed `status === 'complete'` bars up to `t`). Rolling medians/quantiles use prior window `[t-W .. t-1]`. Control matching excludes any future-window overlap.
- **No CLV Substitution**: `R1` refuses to run (`BLOCKED`) unless both `quoteVolume` and `takerBuyQuoteVolume` have `status === 'native'`.

## 2. Operationalized Research Modules
- **Horizons**: `15m -> {4, 12, 24}` bars (`1h, 3h, 6h`), `1h -> {1, 3, 6}` bars.
- **Control Stratification**: `ATR(48)[t-1]` causal rolling tertiles × UTC 8h session block (`00-08`, `08-16`, `16-24`).
- **Effective Sample Size**: `N_eff(h)` via greedy forward cooldown (`>= h` bars).
- **Families**:
  - `R1_taker_flow`: **شاخص‌های جانشین جریان سفارش (Taker-Flow Proxies)** — `takerImb = (2*tbq - qv) / qv` vs causal `P80/P20`, plus `clvDiv` diagnostic.
  - `R2_compression`: `ATR(8)/ATR(48) <= 0.75` split by activity (`tradesCount` or explicit `volume` degradation) and duration (`<= 6` vs `> 6` bars).
  - `R3_path_efficiency`: Kaufman `ER` (`W=12`, sensitivity `8, 16`) on normalized impulses (`>= 2.0 ATR`) + deceleration diagnostic.
  - `R4_post_shock`: Body `>= 2.5 ATR(48)[t-1]` split by direction and `signedCLV` (`>= 0.4` vs `< 0.4`) + `1x/2x/3x` slippage stress.
  - `Null-Market`: Deterministic Mulberry32 PRNG — Mode 1 Random Walk, Mode 2 Volatility-Clustered RW (GARCH-like), explicitly separating directional vs magnitude checks.
  - `R7-A`: No-Trade filter evaluated strictly on `entryBarIdx - 1`, reporting missed profitable trades + Funding sensitivity scenarios (`0%, ±0.01%/8h, +0.03%/8h`).
  - `R7-B`: **ارزیابی تشخیصی خلاف‌واقع خروج — نه بک‌تست کامل**, resolving ambiguous same-bar TP/SL conservatively as `SL` and counting them.

## 3. Temporal Split Guard (60 / 20 / 20)
- Fixed chronological split with purge buffer (`24` bars on `15m`, `6` bars on `1h`) at both boundaries.
- Exploratory routes (`/api/research/runs/execute`, `/api/research/r7/run`) block `holdout` server-side (`HTTP 403 HOLDOUT_BLOCKED`).
- Final Holdout route (`/api/research/holdout/evaluate`) requires explicit confirmation, logs permanently to `holdout_access_logs`, and sets `holdout_consumed = 1` irreversibly.

## 4. Explicitly Out of v1 Scope
`ML`, `Meta-Labeling`, `DSR/PBO`, `Moving-Block Bootstrap`, `Holm-Bonferroni`, rolling `Purged Walk-Forward`, `R6`, `XRPUSDT`, `Spot vs Futures`, `Cross-Symbol`, real historical `Funding/OI/Liquidation API`, `Dollar Bars`, `Hurst/VR`, `Matched Market Scenarios`, Graph DB, and auto-suggesters. Funding tables are sensitivity scenarios only.
