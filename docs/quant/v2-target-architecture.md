# V2 Target Architecture — Full-Lifecycle Capital Ladder, Multi-Asset Scope, Bayesian Governance, and Fixed AI Sentinel Boundaries

- **Status date:** `2026-11-29`
- **Authorization posture:** Design blueprint only (`live=OFF`, `paper=OFF`, `kelly=OFF`, `stop_loss_return=OFF`, `no_admission=True`, `no_order=True`, `no_capital=True`). Grants no live, paper, order, or capital allocation authority, and writes nothing to Monday `SHADOW` (`CLK-01`), the `policy v0` control pipeline, or any existing frozen services.
- **Related documents:** [v2-regime-compounding-results.md](v2-regime-compounding-results.md) | [experiment-ledger.md](experiment-ledger.md) | [paper-readiness.md](paper-readiness.md) | [breadth-preregistration.md](breadth-preregistration.md)

---

## 1. Design Premise & Historical Research Freeze

This blueprint defines a single, permanent full-lifecycle architecture so capital growth unlocks pre-specified operational tiers rather than triggering repeated strategy redesigns. Cumulative historical evaluations already stand at `K_trials >= 133` ([experiment-ledger.md](experiment-ledger.md) `L-001`–`L-059`), and `L-059` recorded **`NOT_MET_JOINTLY`** (`Regime_SPYSMA200_Mod135` kept 20y real-ETF `abs(MaxDD)` at `28.10%` `<= 30%`, but trailed whole-share `QQQ` DCA by `-0.8%` at `0%` WHT over the reused `2017–2026` window; independent forward OOS validation remains pending).

No further historical backtest parameter search is authorized. All subsequent validation proceeds strictly via forward-only observation once explicitly authorized.

---

## 2. System-Wide Asset-Class & Platform Disposition

To prevent scope creep across existing repositories, every asset class in the organization has an explicit, fixed disposition:

| Asset Class / Platform Family | Current Disposition | Governance Boundary |
| --- | --- | --- |
| **US Equities & ETFs** (`InteractiveBrokersPlatform`, `CharlesSchwabPlatform`, `LongBridgePlatform`, `UsEquityStrategies`, `UsEquitySnapshotPipelines`) | **Active core track** (`SHADOW` / isolated `PAPER` preparation; `live=OFF`, `paper=OFF`) | Sole asset class eligible for Layer 1 buckets below; all existing frozen services remain untouched. |
| **Crypto / Tokens** (`BinancePlatform`, `CryptoLivePoolPipelines`) | **Dormant until post-`HORIZON` (Phase 14+)** | Zero active trading or capital. 24/7 market structure, exchange custody/counterparty risk, and distinct fee/funding mechanics keep crypto strictly outside Layer 1 US-equity buckets; any future reactivation requires an independent pre-registration, custody risk gate, and Owner sign-off after Phase 14. |
| **HK Equities** (`HkEquitySnapshotPipelines`) | **Research snapshot only (non-live, non-admitted)** | Not part of Layer 1 buckets; maintained only as read-only snapshot infrastructure. |
| **A-Shares (`cn_equity`)** | **Permanently frozen / disabled** | Never enabled. |

---

## 3. Layer 0 & Layer 1 — Permanent Four-Slot Capital-Ladder Architecture

### Layer 0 — Off-System Emergency Reserve (Permanent Isolation)
Personal emergency cash and money-market reserves stay **permanently outside** the quantitative system, are excluded from all allocation denominators, and never top up strategy drawdowns. Short Treasuries (`SHY`) inside Bucket A rotate back into equities on trend signals and therefore do not substitute for Layer 0 reserves.

### Layer 1 — Frozen Four-Slot Skeleton
Allocation denominator is strictly **Layer 1 investable NAV (after Layer 0, including idle cash inside buckets)**. Bucket C always holds `0%` capital. Governance default starting weights are **`A / B / D = 70% / 30% / 0%`** (not claimed as return-optimal; chosen as a stable governance default):

| Slot | Target Range (Default) | Fixed Specification | Operational & Risk Rules |
| --- | --- | --- | --- |
| **Bucket A · Trend-Compounding Core** | Remainder (`70%`) | `Regime_SPYSMA200_Mod135`: `35% QLD` + `10% QQQ` + `20% GLD` + `35% 1x DualMom` (two `17.5%` slots ranking `{QQQ, SPY, XLK, IEF, GLD}` by average `1/3/6/12m` total return, each gated against `SHY` `6m` return). Month-end `SPY SMA200 ±2%` fixed hysteresis (`QuantPlatformKit` `evaluate_sma_hysteresis_regime`): below lower band routes the `45%` equity core (`35% QLD + 10% QQQ`) to `SHY`; inside `±2%` holds prior state; above upper band restores the `45%` equity core. | Month-end close signal; subsequent rebalances execute at `t+1 Open`; duplicate target tickers merged prior to whole-share flooring. **`±2%` band is permanently fixed** (no volatility-adaptive widening). |
| **Bucket B · Quality/Value Ballast** | `25%–35%` (`30%`) | Ultra-low-turnover buy-and-hold allocation to **one** pre-selected quality or value ETF (e.g., `QUAL`, `SCHD`, or `AVUV`; remains equity risk, deliberately avoiding `QQQM` Nasdaq-100 overlap with Bucket A). | Cashflow-only top-ups; no tactical market timing. Unaffordable partial shares stay in cash and are logged honestly. |
| **Bucket C · Control & Benchmark Yardstick** | `0%` (Read-only) | Read-only reference to the separate pre-registered `policy v0` control record ([paper-readiness.md](paper-readiness.md), pending Owner sign-off, `paper=OFF`) plus matched-cashflow passive `SPY` and `QQQ` comparators (`QuantPlatformKit` `evaluate_matched_cashflow_dca_benchmark`). | Never shares orders, budgets, or holdings with Monday `SHADOW` or `policy v0` control pipelines. |
| **Bucket D · Pre-Wired Alpha Satellite Slot** | `0%` default; `5%` start after approval, hard cap `<= 20%` | Permanently allowed to stay empty (`0%`). Eligible for evaluation only at Tier 3 (`$50k+`). Two permitted module types (either or split): (1) **Individual Momentum Stocks** (`10–20` names, direct single-stock cap `<= 2%` of total Layer 1 NAV); (2) **Managed Futures Diversifier** (e.g., `DBMF`, noting underlying equity/rate/commodity/FX futures exposure). | **Hard admission & handling rules:** Momentum must demonstrate continuous whole-share buildability across `>= 10` stocks without dropping high-price winners, PIT data (including delistings/halts), and post-cost/tax alpha; Managed Futures must demonstrate whole-portfolio drawdown reduction. Both require **>= 12 months** frozen forward observation before first review. Halted positions retain budget and stale-mark; passive limit breaches block adds and restore on the next compliant window. |

### Capital-Ladder Tiers & Multi-Broker Progression

| Capital Tier | Activated Slots & Broker Topology | Threshold Discipline |
| --- | --- | --- |
| **Tier 1 (`$1,500 <= NAV < $15,000`)** | Logical bucketing (`A / B / D = 70% / 30% / 0%`) inside one dedicated, authorized account (separate from existing frozen services and the `policy v0` control account). | Crossing into a tier grants eligibility only; dropping back pauses expansion without forced liquidation or repeated account transfers. |
| **Tier 2 (`$15,000 <= NAV < $50,000`)** | Same `A / B` weights (`D = 0%`). Physical multi-broker separation (e.g., API-automated Bucket A on one broker; ultra-low-turnover Bucket B on a zero-commission long-term brokerage) permitted only when it lowers fees or improves operational isolation. | Bucket D candidates may run read-only forward observation only. |
| **Tier 3 (`NAV >= $50,000`)** | Unlocks **evaluation eligibility** for Bucket D (starts at `5%` only after `>= 12m` pre-registered forward evidence + Owner approval; hard cap `<= 20%`; check combined industry concentration between Bucket A leveraged ETFs and Bucket D momentum holdings). | No automatic promotion on capital threshold alone. |

### Multi-Tier Forward Verification Protocol (Shadow & Dedicated Paper)
- **Simultaneous 3-tier friction comparison:** Three read-only shadow ledgers (`$1.5k`, `$15k`, `$50k`) consume identical signals, timestamps, and quotes (plus a modeled `$300/month` cashflow assumption) to measure whole-share rounding, idle cash, and modeled fees without cross-tier interference.
- **Broker execution verification:** A dedicated `DU*` Paper account (strictly isolated from Monday `SHADOW`, `policy v0`, and all existing frozen services) executes **at most one capital tier at a time** so shared cash, order aggregation, and IBKR top-of-book paper fills do not contaminate attribution across tiers. Simulated paper fills are tracked separately from shadow estimates and any future authorized live fills.

---

## 4. Layer 2 — Quarterly Source-Separated Bayesian Confidence Layer

- **Permitted (Governance Scoring & Slow De-Risking Only):** Initialize conservative priors for net excess return vs. matched-cashflow benchmarks, drawdown frequency, and execution cost drift. Update posteriors **quarterly**, strictly **separated by observation source** (`SHADOW` theoretical fills, `PAPER` simulated fills, and `live` actual fills — disabled channels contribute zero samples). Posterior breaches emit yellow/red alerts recommending weight reduction, contribution pause, or bucket suspension for Owner decision.
- **Strictly Prohibited:** No online mutation of `SMA200` window, `±2%` band, `DualMom` lookbacks, or target weights.

---

## 5. Layer 3 — Fixed AI Sentinel Boundaries

AI tooling (`QuantInternalOps`, `WATCH`, `FUSE`, `QuantPlatformKit` risk modules) is permanently restricted to **three fixed sentinel functions**:

1. **Execution & Cost Reconciliation:** Reconcile fills (active authorized channels only) against theoretical `t+1 Open` reference prices, track spread/slippage/commission drift (`OI-COST-3/4`), and verify ex-date splits, dividends, withholding tax, and idle cash.
2. **Safety, `FUSE`, and Isolation Guardrails:** Verify `FUSE` latch integrity, flow-adjusted `HWM`, account/bucket isolation, and fail-closed zero exposure (`is_valid=False` -> `0.0`) on missing or invalid inputs.
3. **Structural Assumption-Drift Radar:** Monitor external structural premises (e.g., `QLD` financing/expense spread blowouts, ETF liquidity/delisting risk, sustained correlation breakdown, or Bayesian confidence breaches) and deliver concise Owner briefs.

### Data Protection & Explicit Prohibitions
- **Protected storage boundary:** Raw account identifiers, order ledgers, and fill records stay strictly in protected private storage; public summaries use redacted aggregates only.
- **No market forecasting, discretionary signal overrides, autonomous parameter tuning, or autonomous order/switch execution (`live`, `paper`, `kelly`, `stop_loss_return`).**
- **Annual review cadence only:** Any structural change to Layer 1 requires forward OOS evidence and explicit Owner sign-off.
