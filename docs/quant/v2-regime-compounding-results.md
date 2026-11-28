# V2 Zero-3x Multi-Asset Regime & Compounding Audit (`t+1` Rebalance Execution + Unadjusted Whole-Share DCA + Multi-Block Bootstrap)

- **Status date:** `2026-11-29`
- **Authorization posture:** Research observation only (`live=OFF`, `paper=OFF`, `no_admission=True`, `no_order=True`, `no_capital=True`). Grants no live, paper, order, or capital allocation authority.
- **Related documents:** [pilot-results.md](pilot-results.md) | [breadth-screening-results.md](breadth-screening-results.md) | [experiment-ledger.md](experiment-ledger.md) | [paper-readiness.md](paper-readiness.md)

---

## 1. Strategic Motivation & Post-Audit Corrections (`L-059`)

Following `PREREG-R5` (`L-051`/`L-052`) and Phase 11 `BREADTH` sensitivity diagnostics (`L-056`), we evaluated whether replacing `3x`-leveraged `TQQQ`/`SOXL` cores with a **`1x` Core (`QQQ`/`SPY`) + `GLD` + `1x` Dual Momentum + Conditional `2x` (`QLD`) `SMA200 ±2%` Regime Switch** could beat matched-cashflow `SPY`/`QQQ` DCA while capping drawdowns at `abs(MaxDD) <= 30%`.

An independent adversarial audit (`L-059`) identified five material flaws in the initial `L-057`/`L-058` scripts: (1) month-end signal generation with same-close rebalance attributed the overnight gap to new weights, (2) 10y whole-share DCA floored shares against split/dividend-adjusted prices, (3) `27y` CSCV `PBO > 0.70` was misread as evidence against shortening `SMA200`, (4) in-sample Half-Kelly was overstated as a position safety proof, and (5) `21d` strategy-return bootstrapping severed multi-quarter bear-market regime persistence. All numbers below reflect the **corrected re-validation** (continuous backtests + unadjusted whole-share DCA + companion joint-underlying multi-block bootstrap).

**Hard-target verdict:** **No single candidate simultaneously passed both joint criteria** (`20y` continuous `abs(MaxDD) <= 30%` AND beating both matched-cashflow whole-share `SPY` and `QQQ` DCA over the `2017–2026` evaluation window):
- `Regime_SPYSMA200_Mod135` kept 20y real-ETF `abs(MaxDD)` at **`28.10%`** (`t+1 Open`) and beat whole-share `SPY` DCA by **`+21.4%`** (`0%` WHT) / **`+23.6%`** (`30%` WHT), but trailed whole-share `QQQ` DCA by **`-0.8%`** / **`-0.6%`**.
- `Mod135_Static` beat both whole-share `SPY` (`+35.2%`) and `QQQ` (`+10.4%`), but breached the drawdown budget (`-46.27%` 20y MaxDD).
- `Regime_QQQSMA200_Mod135` lagged whole-share `QQQ` DCA by **`-14.7%`** (`0%` WHT) and reached **`-32.13%`** 20y MaxDD after the combined timing, unadjusted whole-share, and dividend corrections.
- A custom `13612W` 6-asset `BAA`-style variant (`L-057`, using `SHY` cash substitute rather than Keller & Keuning's exact 4-asset `SMA(12)` + `BIL` specification) trailed `SPY`/`QQQ`; that result applies strictly to the custom variant rather than the published canonical `BAA-Agg`.

---

## 2. 20-Year Real-ETF Evaluation (`2007-01-03` – `2026-11-27`, Strictly Zero Proxy Days)

Evaluated across pre-2007 real ETFs (`SPY`, `QQQ`, `QLD`, `XLK`, `GLD`, `IEF`, `SHY`) with an explicit zero-proxy assertion inside `2007-01-03..2026-11-27`, causal `2006` warmup for `SMA200`/`DualMom`, and **`3x` conservative turnover cost (`15 bps` one-way)**. **Initial-day & rebalance timing disclosure:** day 0 begins invested in the causal prior-close target weights (paying initial `15 bps` cost and earning day-0 close-to-close return); all subsequent month-end `t` signals execute strictly on `t+1 Open` (overnight `close_t -> open_{t+1}` to prior weights, intraday `open_{t+1} -> close_{t+1}` to new weights) or `t+1 Close` (prior weights held through all of `t+1`).

| Portfolio (`3x` cost = `15 bps` one-way) | 20y CAGR (`t+1 Open` / `t+1 Close`) | 20y Sharpe (`t+1 Open`) | 20y MaxDD (`t+1 Open` / `t+1 Close`) | `2008 GFC` DD | `2020 COVID` DD | `2022` DD | `2017–2026` Window CAGR / DD (`t+1 Open`) | Ann. Turnover | Peak Equity Equiv. Exposure (`Open` / `Close`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `B1_SPY` (`100% SPY`) | `+10.57%` / `+10.57%` | `0.611` | `-55.19%` / `-55.19%` | `-55.2%` | `-33.7%` | `-24.5%` | `+14.44%` / `-33.7%` | `0.0%` | `100.0%` / `100.0%` |
| `B2_QQQ` (`100% QQQ`) | `+15.52%` / `+15.52%` | `0.758` | `-53.40%` / `-53.40%` | `-53.4%` | `-28.6%` | `-34.8%` | `+19.60%` / `-35.1%` | `0.0%` | `100.0%` / `100.0%` |
| `V2_1x_Static` (`45% QQQ + 20% GLD + 35% DM`) | `+12.85%` / `+12.70%` | `0.867` | `-29.35%` / `-29.26%` | `-29.3%` | `-22.8%` | `-25.5%` | `+16.56%` / `-26.0%` | `123.3%` | `82.4%` / `82.6%` |
| `Mod135_Static` (`35% QLD + 10% QQQ + 20% GLD + 35% DM`) | `+16.51%` / `+16.44%` | `0.800` | `-46.27%` / `-46.53%` | `-46.3%` | `-32.1%` | `-37.1%` | `+21.22%` / `-37.6%` | `132.3%` | `121.2%` / `121.6%` |
| **`Regime_SPYSMA200_Mod135`** (`SPY SMA200 ±2%`) | **`+15.15%`** / **`+15.09%`** | **`0.852`** | **`-28.10%`** / **`-27.32%`** | **`-16.0%`** | **`-19.1%`** | `-27.5%` | `+18.92%` / `-28.1%` | `161.4%` | `121.2%` / `121.6%` |
| `Regime_QQQSMA200_Mod135` (`QQQ SMA200 ±2%`) | `+13.19%` / `+13.00%` | `0.733` | `-32.13%` / `-31.28%` | `-22.8%` | `-32.1%` | `-22.2%` | `+16.61%` / `-32.1%` | `172.3%` | `121.2%` / `121.6%` |

---

## 3. 10-Year Reused Historical Evaluation Window — Unadjusted Whole-Share DCA (`2017-01-03` – `2026-11-27`)

Simulated over the reused `2017–2026` historical evaluation window (independent forward OOS tracking remains pending) with **`$1,500` initial + `$300/month` (`$36,900` total contributed)** using reconstructed historical **unadjusted pre-split sticker `Open`/`Close` prices**, ex-date stock splits, cash dividends credited as available on ex-date (`0%` gross and `30%` withholding sensitivity), `t+1 Open` fills, `10 bps` one-way spread/slippage, modeled tiered commission (`max($0.35, min($0.0035/sh, 1%))`), and **ticker-level target merging prior to whole-share flooring**:

| Portfolio (`t+1 Open`, `$36,900` contributed) | Ending Equity (`0%` WHT / `30%` WHT) | Total Fees (`0%` WHT) | Net Divs (`0%` / `30%`) | Mean Idle Cash (`0%` WHT) | Zero-Share Slot Rate | vs Whole `SPY` (`0%` / `30%`) | vs Whole `QQQ` (`0%` / `30%`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `B1_SPY` | `$79,097` / `$76,918` | `$33.25` | `$4,133` / `$2,836` | `1.4%` | `0.0%` | Benchmark | `-18.3%` / `-19.6%` |
| `B2_QQQ` | `$96,859` / `$95,699` | `$35.70` | `$2,158` / `$1,497` | `0.8%` | `0.0%` | `+22.5%` / `+24.4%` | Benchmark |
| `V2_1x_Static` | `$86,604` / `$85,492` | `$108.68` | `$1,771` / `$1,225` | `1.8%` | `0.0%` | `+9.5%` / `+11.1%` | `-10.6%` / `-10.7%` |
| `Mod135_Static` | `$106,918` / `$106,149` | `$143.37` | `$1,560` / `$1,087` | `2.0%` | `0.0%` | `+35.2%` / `+38.0%` | `+10.4%` / `+10.9%` |
| **`Regime_SPYSMA200_Mod135`** | **`$96,061` / `$95,084`** | `$141.87` | `$1,823` / `$1,264` | `2.0%` | `0.0%` | **`+21.4%` / `+23.6%`** | `-0.8%` / `-0.6%` |
| `Regime_QQQSMA200_Mod135` | `$82,657` / `$81,841` | `$146.82` | `$1,932` / `$1,344` | `2.0%` | `0.0%` | `+4.5%` / `+6.4%` | `-14.7%` / `-14.5%` |

*(At `30%` WHT, `B1_SPY` and `B2_QQQ` mean idle cash are `1.3%` and `0.9%`, respectively; all four V2 portfolios remain at `1.8%`–`2.0%`.)*

---

## 4. 27-Year Pre-ETF Synthetic Dot-Com Stress Test (`2000-03-27` – `2026-11-27`)

Evaluated from the `2000-03-27` Nasdaq-100 closing peak (`t+1 Open` subsequent rebalances, `15 bps` one-way). **Pre-ETF synthetic proxy disclosure:** strictly a stress diagnostic, not real-ETF history (`SHY`/`IEF` prior to `2002-07-30` use lagged `^IRX.shift(1).ffill()` with zero `.bfill()`, removing intermediate bond duration risk; `GLD` prior to `2004-11-18` uses `GC=F` clipped at `±25%` or cash; `QLD` prior to `2006-06-22` uses synthetic `2 * r_QQQ - (0.0095/252 + irx_lag)`):

| Portfolio (from `2000-03-27` NDX Close Peak, `t+1 Open`) | 27y CAGR | 27y Sharpe | 27y MaxDD | `1.0x` Principal Recovery | Ann. Turnover |
| --- | ---: | ---: | ---: | ---: | ---: |
| `B1_SPY` | `+7.89%` | `0.492` | `-55.19%` | `6.6 yr` | `0.0%` |
| `B2_QQQ` | `+7.33%` | `0.400` | `-82.96%` | `14.9 yr` | `0.0%` |
| `V2_1x_Static` | `+8.97%` | `0.609` | `-51.49%` | `7.5 yr` | `123.1%` |
| `Mod135_Static` | `+9.43%` | `0.491` | `-76.54%` | `11.9 yr` | `133.6%` |
| `Regime_SPYSMA200_Mod135` (`SPY` gate) | `+11.42%` | `0.659` | `-44.77%` | `5.7 yr` | `154.0%` |
| `Regime_QQQSMA200_Mod135` (`QQQ` gate) | `+10.67%` | `0.618` | `-39.62%` | `3.3 yr` | `170.8%` |

---

## 5. Statistical & Joint Underlying Multi-Block Bootstrap Diagnostics

- **12-Cell `QQQ`-Gated `SMA × band` Plateau (`t+1 Open`, excess return over `SHY`, `QuantPlatformKit` gates):**
  - `20y` real-ETF (`2007–2026`): **CSCV `PBO = 0.1037`**, family-local **`DSR (SMA200 ±2%, K_family = 12) = 0.9947`** (`COMPUTED`).
  - `27y` synthetic stress (`2000–2026`): **CSCV `PBO = 0.7209`**, family-local **`DSR (SMA200 ±2%, K_family = 12) = 0.9913`** (`COMPUTED`).
  - **Scope warning:** High `27y` `PBO` (`0.7209`) shows that parameter-rank selection inside the 12-cell grid is unstable across regimes; it does **not** prove `SMA200 ±2%` is optimal or superior to shorter windows. Family-local `DSR` covers only `K_family = 12` and does **not** establish global significance across the cumulative ledger floor (`K_trials >= 133`).
- **Companion Joint Underlying Multi-Block Bootstrap (`400` paths × `10y`, sampled from the `27y` spliced underlying return series, re-executing `DualMom` + `SMA200 ±2%` on a fixed `21`-trading-day cadence at `t+1 Open`, `15 bps` one-way, `seed = 20261129`):**

| Block Length | `SPY`-Gate Median 10y CAGR (P5) | `SPY`-Gate Median DD (P95 Worst) | `P(SPY-Gate > SPY)` / `P(> QQQ)` | `QQQ`-Gate Median 10y CAGR (P5) | `QQQ`-Gate P95 Worst DD | Passive `SPY` P5 / `QQQ` P5 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `21d` | `+7.45%` (`-2.89%`) | `-39.55%` (`-58.62%`) | `46.2%` / `45.0%` | `+7.04%` (`-3.44%`) | `-57.37%` | `-1.10%` / `-3.53%` |
| `63d` | `+7.63%` (`-2.15%`) | `-40.20%` (`-59.51%`) | `48.0%` / `41.8%` | `+8.40%` (`-1.22%`) | `-54.28%` | `+0.04%` / `-2.89%` |
| `126d` | `+8.90%` (`-2.57%`) | `-37.82%` (`-59.63%`) | `51.7%` / `40.8%` | `+10.38%` (`-0.31%`) | `-53.24%` | `-0.49%` / `-4.62%` |
| `252d` | `+10.27%` (`-0.32%`) | `-33.36%` (`-52.76%`) | `70.0%` / `56.8%` | `+10.86%` (`+1.39%`) | `-46.97%` | `-1.99%` / `-4.85%` |

- **Block-length sensitivity takeaway:** Results are highly sensitive to block length: at `63d`, `SPY`-gate beats `SPY` in `48.0%` of paths (while `QQQ`-gate beats `SPY` in `52.5%`); at `126d`, `SPY`-gate beats `QQQ` in `40.8%` of paths; and even at `252d`, median 10y MaxDD remains `-33.36%` (`SPY`-gate) and `-31.87%` (`QQQ`-gate), both exceeding the `30%` drawdown budget.
- **Exposure & Half-Kelly disclosure:** Running `Mod135` at outer `1.0x` still embeds `35% × 2x = 70%` daily-reset `QLD` equity exposure, reaching peak ETF-multiple equivalent equity exposure of **`121.2%`** (`t+1 Open`) / **`121.6%`** (`t+1 Close`) when `DualMom` holds two equity slots (`+` drift). Historical in-sample Half-Kelly estimates (`L-058`) are retained strictly as historical diagnostics and are **not** a drawdown or safety guarantee.

---

## 6. Explicit Limitations & Non-Admission Posture

1. **Ex-Post Universe Selection & Cumulative `K_trials >= 133`:** Focusing core/ballast exposures on US mega-cap tech (`QQQ`/`QLD`) and gold (`GLD`) reflects ex-post multi-decade asset-class leadership; global DSR across all `133` ledger trials remains unverified pending pre-registered forward OOS tracking.
2. **Flash-Crash & Century-Bubble Boundaries:** Monthly `SMA200` lags 3-week shocks (`2020` COVID `-19.1%` to `-32.1%`), and an immediate Dot-Com peak entry still suffers `-39.62%` (`QQQ` gate) to `-44.77%` (`SPY` gate) drawdown.
3. **Single-Stock Alpha (Pillar 3) Excluded:** Deliberately omitted until survivorship-bias-free Point-in-Time equity history (including delisted securities) or real-time `SHADOW`/`PAPER` forward evidence is accumulated.
