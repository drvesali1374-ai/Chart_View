# Trend Forensics v14.1 — Verification & Test Report

Date: 2027-01-01  
Branch: `chart-view-trend-forensics-v14.1-correctness` (from `f2a684848a1508d8529546d9b08f3124ba4e2b04`)

## 1. Exact Verification Commands & Results
1. **TypeScript Lint (`tsc --noEmit`)**: `lint_applet` -> **PASS** (exit code 0, 0 errors).
2. **Production Build (`vite build`)**: `compile_applet` -> **PASS** (`Build succeeded - the applet is compiled`).
3. **Full Unit & Regression Suite**: `npm test` -> **PASS** (**101/101 tests passed, 0 failed** in ~6.9s, covering all Trend Staged, Fake Breakout, Timeframe Aggregation, Data Gaps, Research, Adaptive, Chart, and Trend Forensics v14 + v14.1 tests).
4. **Server Integration Suite**: `npx tsx --test server/trendForensics.integration.test.ts` -> **PASS** (**4/4 tests passed, 0 failed** in ~0.3s: schema v7 migration, Holdout Guard blocking & append-only audit logs, checkpoints + orphan recovery + immutable Final Holdout across backup/replace, SQL pagination + batched >500 pending scan on 620 rows).
5. **Protected Strategy Isolation**: Verified `src/core/strategies/trendStagedStrategy.ts` and `src/core/strategies/fakeBreakoutStrategy.ts` have **zero diff** against `chart-view-trend-forensics-v14`.
6. **Headless Browser Verification (`playwright-cli`, Chromium)**:
   - Desktop `1440×900`: Loaded Trend Forensics, inspected 11-step Guided Journey, ran live 9-stage checkpointed Discovery on `BTCUSDT (5m)`, verified Pause/Cancel controls, verified `Null-Market` badge, `Holdout/Purge/Embargo` counts, `24 علّی · 25 تاریخی`, `49/49 (0 دقیق)` transparent matched controls, `100% (1290/1290)` Matrix Profile coverage, saved Genome #3 as Model, ran Forecast with explicit `isSameSymbolReproduction` warning, verified `Raw / کالیبره: 0.63 / کالیبره‌نشده`, clicked `فوکوس` -> confirmed glowing focus ring + Target/Stop dashed lines + hollow `Label-Only` circle + solid causal diamond on Chart.
   - Mobile `390×844`: `scrollW: 390, innerW: 390, overflow: false`.
   - Browser Console: **0 errors, 0 warnings**.
   - Visual polish applied after screenshot inspection: wrapped 11-step stepper (`flex-wrap`) so Step 11 is never clipped on desktop, fixed RTL step number badge (`dir="ltr"`), clarified missing second real symbol badge wording.

## 2. Benchmark Results (Honest Data Disclosure)
### Container Database Inventory (`data/chart_view.db`)
- Only **`simulator_spot_BTCUSDT_5m`** (`2,017` complete synthetic 5m bars, `2026-12-25T15:35Z` → `2027-01-01T15:35Z`) is present in this container's SQLite DB.
- **`binance_futures_XRPUSDT_5m` is NOT present** in `data/chart_view.db` in this container, so no real-exchange XRPUSDT benchmark could be executed in this environment. Results below are strictly **synthetic** and must NOT be presented as real market performance.

### Synthetic `simulator_spot_BTCUSDT_5m` Pipeline Benchmarks
| TF | Bars | Events | Causal (DC) | Matched Controls (Exact / Relaxed) | Matrix Profile Coverage | Pre-FDR / BH-FDR | Genomes | Null-Market Verdict |
|---|---:|---:|---:|---|---|---:|---:|---|
| `5m` | 2,017 | 85 | 44 | 85/85 (0 exact, 85 relaxed onset-disjoint) | 2,017/2,017 (7 chunks) | 14 / 9 | 6 | `PASS` (9 vs 0.0 avg) |
| `15m` | 671 | 31 | 29 | 31/31 (0 exact, 31 relaxed onset-disjoint) | 671/671 (3 chunks) | 29 / 22 | 4 | `PASS` (22 vs 1.67 avg, CI high 4.93) |
| `1h` | 167 | 21 | 21 | 0/21 (insufficient non-trend pool) | 167/167 (1 chunk) | 0 / 0 | 5 | `INCONCLUSIVE` (0 vs 0) |

## 3. Honest 4-State Acceptance Matrix
Distinguishing **Implemented**, **Tested & Verified**, and **Documented**:

| Area | Status | Notes |
|---|---|---|
| Causal vs Label-Only detector separation | **PASS** | Implemented, unit-tested, and visually verified on UI/Chart |
| SplitTimeline (non-concatenating, dynamic Purge/Embargo) | **PASS** | Implemented, unit-tested, and verified on live Discovery run |
| Exact Student-t, `N_eff`, chunked Matrix Profile & strict scaler version lock | **PASS** | Implemented, fixed `scalerVersion` check, unit-tested (101/101) |
| Matched Controls transparency (exact vs onset-disjoint relaxed) | **PASS** | Fixed 0-controls bug on dense DC zigzags; explicitly flagged `relaxedStratumCount` |
| Platt / Isotonic PAV calibration & `AMBIGUOUS` resolution | **PASS** | Implemented, unit-tested, and verified raw score never labeled probability |
| Null-Market 3-state verdict (`0 vs 0` = `INCONCLUSIVE`) | **PASS** | Verified in unit tests and `1h` benchmark (`INCONCLUSIVE`, `passed=false`) |
| Schema v7, Holdout Guard, append-only Audit Logs & immutable Final Holdout | **PASS** | Verified in `server/trendForensics.integration.test.ts` (4/4) & live DB migration |
| 9-stage Checkpointed Pipeline & Orphan Recovery | **PASS** | Verified in integration tests and live browser Discovery run |
| Server-side Prediction Ledger Pagination & >500 Pending Scan | **PASS** | Integration-tested with 620 rows; UI filters verified live |
| Guided 11-step Workflow, Contextual Guides & Glossary | **PASS** | Implemented, visually verified, wrapped stepper + RTL numbering polished |
| Real Chart Focus Overlay (Genome spans & Prediction Target/Stop brackets) | **PASS** | Verified visually in `r4-chart-focus.png` |
| Online & Offline Builds (`build:offline`, no `Paste_*` files) | **PASS** | Built and verified clean offline bundle |
| Protected Strategies Untouched (`trendStagedStrategy.ts`, `fakeBreakoutStrategy.ts`) | **PASS** | Verified zero diff against base branch |
| Real-Exchange XRPUSDT Benchmark & Cross-Symbol Validation | **BLOCKED** | Container `data/chart_view.db` contains only synthetic `BTCUSDT`; real `XRPUSDT` and a second real symbol must be ingested locally to execute real Cross-Symbol validation |

## 4. Known Honest Limitations
- Single synthetic dataset in container DB limits live Cross-Symbol testing (`BLOCKED` until two real symbols are ingested).
- Continuous zigzag segmentation (`directional_change`) leaves almost no full-interval-free bars; Tier 2 onset-disjoint non-directional fallback is explicitly disclosed via `relaxedStratumCount` and `reasonDroppedFa`.
- `detectTrendScanning` uses OLS `t-stat` on price levels (documented as a label-only retrospective detector with elevated coverage on trending/RW series).
