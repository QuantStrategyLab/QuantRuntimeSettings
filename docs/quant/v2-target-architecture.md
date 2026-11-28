# V2 Target Architecture — Frozen Three-Bucket Core, Bayesian Confidence Layer, and Fixed AI Sentinel Boundaries

- **Status date:** `2026-11-29`
- **Authorization posture:** Design blueprint only (`live=OFF`, `paper=OFF`, `kelly=OFF`, `stop_loss_return=OFF`, `no_admission=True`, `no_order=True`, `no_capital=True`). Grants no live, paper, order, or capital allocation authority, and writes nothing to Monday `SHADOW` (`CLK-01`) or `policy v0` control budgets, holdings, or orders.
- **Related documents:** [v2-regime-compounding-results.md](v2-regime-compounding-results.md) | [experiment-ledger.md](experiment-ledger.md) | [paper-readiness.md](paper-readiness.md) | [breadth-preregistration.md](breadth-preregistration.md)

---

## 1. Design Premise & Historical Research Freeze

This blueprint adopts the design premise that low-frequency personal-account ETF returns are primarily driven by four durable risk premia: broad equity growth, quality/value factor ballast, low-correlation diversifiers (gold and short Treasuries), and slow trend-following drawdown control. Cumulative historical evaluations already stand at `K_trials >= 133` ([experiment-ledger.md](experiment-ledger.md) `L-001`–`L-059`), and `L-059` recorded **`NOT_MET_JOINTLY`** (`Regime_SPYSMA200_Mod135` kept 20y real-ETF `abs(MaxDD)` at `28.10%` `<= 30%`, but trailed whole-share `QQQ` DCA by `-0.8%` at `0%` WHT over the reused `2017–2026` window; independent forward OOS validation remains pending).

To avoid compounding multiple-testing overfitting through further historical parameter tuning, this document freezes the **strategy skeleton**, **Bayesian update scope**, and **AI sentinel boundaries**. No further historical parameter search is authorized; all subsequent validation proceeds strictly via forward-only observation once explicitly authorized.

---

## 2. Layer 1 — Frozen Three-Bucket Strategy Architecture

Capital is partitioned into three non-overlapping logical or physical buckets with independent accounting, TWR tracking, and drawdown limits:

| Bucket | Role | Fixed Specification | Rebalance & Execution Discipline |
| --- | --- | --- | --- |
| **Bucket A · Trend-Compounding Core** | Primary growth engine with drawdown control | Blueprint rule `Regime_SPYSMA200_Mod135`: `35% QLD` + `10% QQQ` + `20% GLD` + `35% 1x DualMom` (each of two `17.5%` slots ranks `{QQQ, SPY, XLK, IEF, GLD}` by equal-weight average `1/3/6/12m` total return and allocates to `SHY` if the chosen asset's `6m` return trails `SHY`). Month-end `SPY SMA200 ±2%` fixed hysteresis gate (`QuantPlatformKit` `evaluate_sma_hysteresis_regime`): below lower band routes the `45%` equity core (`35% QLD + 10% QQQ`) to `SHY`; inside the `±2%` band holds prior state; above upper band restores the `45%` equity core. | Month-end close signal, subsequent rebalance at `t+1 Open`, duplicate target tickers merged prior to whole-share flooring. **`±2%` band is permanently fixed** (no volatility-adaptive widening). |
| **Bucket B · Quality/Value Ballast** | Low-turnover fundamental anchor (quality + value + low-beta) | Ultra-low-turnover buy-and-hold allocation to broad quality/value/dividend ETFs (e.g., `QUAL`, `SCHD`, `AVUV`). Deliberately avoids duplicating Bucket A's Nasdaq-100 growth concentration (`QQQM`), while optional broad-market `VOO` remains distinct from quality/value diversification. Single-stock fundamental screening remains deferred until survivorship-bias-free Point-in-Time (PIT) fundamentals and delisted price history are available. | Buy-and-hold / cashflow-only top-ups; no tactical market timing. |
| **Bucket C · Control & Benchmark Yardstick** | Read-only benchmark and control comparison surface | Read-only reference to the separate pre-registered `policy v0` control record ([paper-readiness.md](paper-readiness.md), pending Owner sign-off and `paper=OFF`) alongside matched-cashflow passive `SPY` and `QQQ` comparators (`QuantPlatformKit` `evaluate_matched_cashflow_dca_benchmark`). Bucket A and Bucket B never share orders, budgets, or holdings with the Monday `SHADOW` or `policy v0` control pipelines. | Read-only comparison only; follows pre-registered `PREREG-R5` / `paper-readiness.md` gates. |

### Broker & Account Allocation Mode

Both deployment topologies are supported without altering strategy logic:
- **Small-capital logical bucketing:** When individual bucket capital is small, enforce logical per-bucket budget caps inside a dedicated, authorized account (separate from frozen live services and separate from the `policy v0` control account) with merged-ticker whole-share sizing. In the audited `2017–2026` reused-window whole-share DCA simulation (`$1,500` initial + `$300/month`, `0%` WHT), `Regime_SPYSMA200_Mod135` recorded `2.0%` mean idle cash and `0.0%` zero-share slots ([v2-regime-compounding-results.md](v2-regime-compounding-results.md) §3).
- **Scaled multi-broker physical separation:** Once per-bucket capital is large enough that whole-share rounding friction is negligible across separate accounts, buckets may be separated physically across distinct broker platforms (e.g., API-automated Bucket A on IBKR; ultra-low-turnover Bucket B on a zero-commission long-term brokerage) for operational isolation, independent NAV statements, and single-broker outage resilience.

---

## 3. Layer 2 — Slow Bayesian Confidence Layer (Permitted vs. Prohibited)

Bayesian updating operates strictly at the **portfolio governance and confidence-scoring level**, never on signal parameters:

- **Permitted (Forward-OOS Confidence & Slow De-Risking Only):**
  - Initialize each bucket with conservative prior distributions for net excess return vs. matched-cashflow benchmarks, drawdown frequency, and execution cost drift.
  - Update posteriors monthly or quarterly using **only authorized, bucket-specific forward observations**, tracked **separately by source** (`SHADOW` theoretical fills, `PAPER` simulated fills, and `live` actual fills — never pooled as identical realized samples; disabled channels contribute zero observations).
  - When posterior confidence drops below pre-registered yellow/red thresholds (persistent underperformance, sustained slippage drift, or drawdown-budget breach), emit a governance alert recommending **weight reduction, contribution pause, or bucket suspension** for Owner review.
- **Strictly Prohibited:**
  - **No online parameter mutation:** Bayesian routines must never modify `SMA200` lookback length, `±2%` hysteresis width, `DualMom` lookback windows, or asset weights automatically.

---

## 4. Layer 3 — Fixed AI Sentinel Boundaries

AI tooling (`QuantInternalOps`, `WATCH`, `FUSE`, `QuantPlatformKit` risk modules) is permanently scoped to **three fixed sentinel functions** and nothing else:

1. **Execution & Cost Reconciliation:** Reconcile broker fills (within authorized active channels only) against theoretical `t+1 Open` reference prices, track bid-ask spread / slippage / commission drift (`OI-COST-3/4`), and verify ex-date splits, cash dividends, withholding tax, and idle cash ratios.
2. **Safety, `FUSE`, and Isolation Guardrails:** Continuously verify `FUSE` latch integrity, flow-adjusted High-Water Mark (`HWM`), account/bucket isolation (separate from frozen live services and control pipelines), and fail-closed zero-exposure behavior on missing or corrupted data (`is_valid=False` -> `0.0`).
3. **Structural Assumption-Drift Radar:** Monitor external structural premises (e.g., `QLD` expense/financing spread blowouts, ETF liquidity/delisting risk, sustained breakdown in equity-gold correlation, or Bayesian posterior confidence breaches) and deliver concise diagnostic briefs to the Owner.

### Data Protection & Explicit AI Prohibitions

- **Protected storage boundary:** Raw account identifiers, order ledgers, and fill records stay strictly in protected private storage; any public repository summary or issue tracker update contains redacted aggregates only.
- **No market forecasting or discretionary signal overrides.**
- **No autonomous parameter tuning or strategy rewriting.**
- **No autonomous order submission, capital expansion, or switch activation (`live`, `paper`, `kelly`, `stop_loss_return`).**
- **Annual review cadence only:** Structural changes to Layer 1 require explicit Owner sign-off backed by forward OOS evidence, never ad-hoc backtest re-optimization.
