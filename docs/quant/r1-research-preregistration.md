# R1 research batch pre-registration (improvement candidates outside V2)

> English canonical copy of the frozen `QuantInternalOps` pre-registration (`2026-12-02`, including Amendment 1). Internal-repository links are plain-text references and the substance is unchanged. The Chinese source is kept as [r1-research-preregistration.zh-CN.md](r1-research-preregistration.zh-CN.md).

- **Status:** **frozen** (Owner confirmed `2026-12-02`). Afterwards this file only gains result links; hypotheses, variants and gates do not change.
- **Scope:** an independent research batch that **does not change V2**. V2 freezes at `V2-S0` and proceeds to `PAPER` / `PILOT_LIVE` as planned. R1 conclusions go to two places only: a bucket-D candidate (followed by a `12`-month forward observation and Owner sign-off), or a V3 proposal at the annual architecture review. Historical backtests do not promote a variant automatically (`quant-master-blueprint.zh-CN.md` chapter 5, item 3).
- **Counting:** each variant counts once in `K_trials` (currently `>= 135`, per `experiment-ledger.md`), with results recorded as `R1-*` rows. No variants may be added after seeing results; an invalid run (program defect) is recorded with its reason and rerun.

## 1. Data and execution conventions (shared by every hypothesis)

1. **Sample split:** design period `1999-01-01`–`2014-12-31`; out-of-sample `2015-01-01`–`2026-11-27`, run **once** and not revisited. Design results only confirm that the implementation is correct; they are not used to choose variants.
2. **No look-ahead:** signals use data up to and including the close of day `t`; trades execute at the `t+1` open; the monthly rebalance date is the close of the last `XNYS` session of each month. Adjusted prices are used only for return accounting; signal thresholds must not use dividends or splits published later. Every window statistic uses a rolling window; full-sample standardisation is forbidden.
3. **Survivorship and proxies:** before an ETF's inception, use an index or a same-class ETF proxy (the `L-059` panel convention) and record the replacement date for each symbol; every result is reported with a real-ETF-only window as well.
4. **Costs and constraints:** `15 bps` one-way; whole shares; no financing; maximum notional exposure `1.0` (a leveraged ETF counts at its own share exposure, with no additional leverage).
5. **Taxes:** report pre-tax and the after-tax results under the public `NONE` and `CN` presets (`v2-risk-tier-design.md` section 5).
6. **Benchmark:** every variant is compared with a **passive portfolio at the same risk budget** (`QQQ + SHY`, calibrated by the same method to the same budget) and with V2 balanced.

## 2. Hypotheses and variants (4 hypotheses, at most 13 variants)

**H1 volatility-scaled weights inside bucket A** (Moreira & Muir 2017 volatility management; risk parity)
- H1a: keep the V2 signal and bucket-A components unchanged; weight the four sleeves `QLD / QQQ / GLD / dual momentum` inversely to their `63`-day realised volatility (monthly).
- H1b: portfolio-level volatility target. The annualised target is bucket A's realised volatility over the design period (computed once and frozen); scale `λ` by `21`-day realised volatility, capped at `1.0`.
- H1c: H1b with a `63`-day window.

**H2 bull-market leverage overlay (TQQQ)** — the highest risk; stricter gates (section 3)
- H2a: when `SPY > SMA200` and `QQQ` `21`-day realised volatility is below its design-period median, replace the bucket-A `QLD` sleeve with **the same risk budget** in `TQQQ` (TQQQ notional = QLD notional × 2/3); if either condition fails, return to `QLD`.
- H2b: same as H2a, but the condition also requires `QQQ > SMA200`, and the overlay is capped at `10%` of the portfolio.

**H3 dual-momentum robustness (a health check, not a rule change)**
- H3a: lookback perturbations: `{3,6,12}`, `{1,3,6}`, `{6,12}` replacing `{1,3,6,12}`.
- H3b: pool perturbations: drop one of the five assets at a time (5 cases), and add `EFA` or `TLT` once each (2 cases).
- H3c: select the top `1` or top `3` instead of the top `2`.
- H3 counts as one hypothesis and is judged by its worst and median results; its purpose is a PBO (CSCV) and parameter-stability check on `Regime_SPYSMA200_Mod135`. It **produces no new candidate**.

**H4 multi-asset time-series trend module** (Moskowitz-Ooi-Pedersen 2012; Hurst-Ooi-Pedersen century of trend) — a bucket-D "managed futures" candidate
- Fixed liquid-ETF universe: `SPY, EFA, EEM, IEF, TLT, GLD, DBC, VNQ` (index proxies before inception).
- H4a: each asset is held when its `12`-month time-series momentum is positive and `SHY` otherwise; equal-risk weights (inverse `63`-day volatility); monthly rebalance.
- H4b: same as H4a, with the signal averaged over `1/3/6/12` months.
- H4 is evaluated on its own and also reported as a bucket-D overlay at `5% / 10% / 20%` on V2 balanced (report only; no ratio is chosen).

## 3. Gates (all must hold for a "candidate")

1. **Out-of-sample:** the OOS `|MaxDD|` does not exceed the matching risk tier's `DD_budget`, and the `252d` bootstrap `P80` drawdown does not exceed the budget.
2. **Excess:** the after-tax (`CN` preset) annualised return versus the **same-risk passive portfolio** is positive, and the `90%` block-bootstrap confidence lower bound is `> 0`.
3. **Multiple testing:** the deflated Sharpe ratio (DSR, using the then-current `K_trials`) is `> 0.95`; CSCV over all variants inside each hypothesis gives a probability of backtest overfitting `PBO < 0.2`.
4. **Robustness:** gates 1–2 still hold under adjacent parameters (H1 window ±1 step; H2 volatility threshold at the design-period 40th / 60th percentile).
5. **Extra H2 gate:** in the `2000–2002`, `2008`, `2020-02`–`2020-03` and `2022` stress windows, the extra drawdown versus V2 balanced does not exceed `5` percentage points; if the TQQQ sleeve loses more than `8%` of portfolio NAV in any window, the variant fails.

A failing variant is recorded as it is; no re-tuning and no rerun.

## 4. Outputs

- `QuantRuntimeSettings/docs/quant/experiment-ledger.md`: one `R1-H*` row per variant (data digest, windows, parameters, design and out-of-sample metrics, pre-tax and after-tax, DSR, PBO, pass/fail), with `K_trials` increased for each.
- A one-page conclusion: which variants become candidates (and where they go: bucket-D forward observation / V3 proposal) and which fail.
- No change to `v2_policy_v1.json` and no change to the V2 signal code.

## 5. Execution order

Run on the MacBook after `L-062` completes (the protected dataset is local); the Tiingo free key is read at runtime and never written to disk. Run H3 first (the health check on the existing rule), then H1, H4 and H2. After each hypothesis, show the results to the Owner before starting the next one.

## Amendment 1 (`2026-12-02`, Owner-authorised; registered before H1, H2 and H4 started)

Background: H3 is complete (`R1-H3`, `K_trials` 136 → 148). The two variants below are added **before** the corresponding hypothesis starts and do not depend on any H2/H4 result seen so far; each counts once in `K_trials`. The existing variants, sample split and all section-3 gates are unchanged.

- **H2c (relaxed TQQQ overlay):** drop the "`QQQ` `21`-day realised volatility below its design-period median" condition from H2a. When `SPY > SMA200` and `QQQ > SMA200`, replace the bucket-A `QLD` sleeve with the same risk budget in `TQQQ` (TQQQ notional = QLD notional × 2/3), with the overlay capped at `10%` of the portfolio; if either condition fails, return to `QLD`. The section-3 item-5 stress gates are **not** relaxed (extra drawdown `<= 5` percentage points; a TQQQ sleeve loss above `8%` of NAV in any stress window fails the variant).
- **H4c (add Japan, Korea, India):** same rule as H4a (`12`-month time-series momentum, otherwise `SHY`, inverse `63`-day volatility equal-risk weights, monthly rebalance), with the H4 eight-asset universe extended by `EWJ`, `EWY` and `INDA` (11 assets). Before inception, use the corresponding MSCI country index (USD) as the proxy and record each replacement date; `INDA` listed in `2012-02`, so all earlier coverage is proxy and the real-ETF-only window must be reported separately. Also report the bucket-D `5% / 10% / 20%` overlay on V2 balanced (report only; no ratio is chosen).

The variant cap moves from 13 to 15.
