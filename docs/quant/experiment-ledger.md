# Phase 2 YARDSTICK — Experiment Ledger (Q4-3)

**Status date:** 2026-12-02 (`L-060`–`L-062` recorded; `R1-H3`, `R1-H1`, and `R1-H4` recorded; next available ID `L-063`)
**Phase:** 2 (`YARDSTICK`, batch `Y3` / `PILOT`) — documents and empirical ledger record only (`live=OFF`, `kelly=OFF`, `stop_loss_return=OFF`).
**Ledger owner:** `coordinator` (`Q4-3`, apparatus; outcomes reflect pre-registered bars verbatim)
**Related documents:** [frozen-baselines.md](frozen-baselines.md) | [pilot-preregistration.md](pilot-preregistration.md) | [pilot-results.md](pilot-results.md) | [definitions-contract.md](definitions-contract.md) | [cost-model.md](cost-model.md) | [rebase-register.md](rebase-register.md) | [decisions-rebase.md](decisions-rebase.md) | [sizing-unit.md](sizing-unit.md)

## Authorization state

Standing boundaries are unchanged: live trading is **OFF**, Kelly is **research-only** and **computed-not-applied**, and the stop-loss **return rule** is **OFF**.

No new trial was run in this batch. There was no parameter search, no rerun of the `SOXL` exploration and no third `B5` run. The two replays recorded in [frozen-baselines.md](frozen-baselines.md) §5 are reproduction checks of recorded baseline targets; they are not hypothesis trials and are not entered here (see §6 for the rule that decides this).

## 1. Purpose and counting rule

Multiple-testing correction needs a denominator. [definitions-contract.md](definitions-contract.md) §5.1 defines `K_trials` as the cumulative count of distinct hypothesis, parameter or variant evaluations run against overlapping sample histories, seeded at `K_trials ≥ 23` (`2` `B5` + `21` `SOXL`), with no decrement permitted. This ledger is the record behind that number.

Counting rules (this document's operational form of the contract definition):

1. **Unit.** One trial is one pre-specified hypothesis and parameter set evaluated once against a sample. Distinct parameter sets are distinct trials. Distinct tiers count separately whenever a tier changes a constant that the evaluation uses.
2. **When it counts.** A trial counts from the moment it **starts**. A trial that is aborted, fails or is discarded still counts. A trial entered but not started does not count and is listed as `REGISTERED`.
3. **Entered before run.** Every `PILOT` variant is entered here, with its pre-registered standard, before it is run ([pilot-preregistration.md](pilot-preregistration.md) §9 lists the planned slots).
4. **No decrement, no rewrite.** Entries are append-only. A correction is a new entry that references the old one.
5. **Lower bounds are stated as lower bounds.** Where the number of variants inside a historical run is not recorded, the entry counts it as `1` and says so.
6. **Same sample.** All entries below draw on overlapping history of the same underlying markets. Dependence between entries is not estimated here; it belongs to the `DSR`/`PBO` computation, not to the count.

## 2. Entry format

| Field | Meaning |
| --- | --- |
| `ID` | `L-nnn`, assigned in order, never reused |
| Hypothesis / parameter set | What was tested, and the exact parameter set or its identifier |
| Date | Date the trial started, with its source; `not recorded` where the sources give none |
| Data version | The Y2 dataset version reference (`Y2-DATA-1`) for any trial run on it; for historical trials, `pre-Y2` and the data the record names, if any |
| Pre-registered standard | The bar fixed before the run, with its source; `none recorded` where nothing was fixed in the sources |
| Outcome | `ADOPT`, `REJECT`, `INSUFFICIENT`, `NOT_MET`, `REGISTERED`, `ABORTED`, as recorded; never reworded to a stronger claim |
| Trials added / running count | The count this entry adds, and `K_trials` after it |

## 3. Seed entries

Running count before the first entry: `0`.

| ID | Hypothesis / parameter set | Date | Data version | Pre-registered standard | Outcome | Added | `K_trials` |
| --- | --- | --- | --- | --- | --- | ---: | ---: |
| `L-001` | `B5`, historical run: a rebalancing-reduction rule inside register item 12(a) (`half-step` and band rebalancing family). The rule's parameters are **not recoverable** from the records (`PART-B.md` §2.3: "What it is. Not recoverable."). Judged with a deflated Sharpe ratio, a probability of backtest overfitting and a cost adjustment, per the inference recorded there. | `not recorded` (no run identifier or date in the cited records) | `pre-Y2`; data not recorded | `none recorded` | `REJECT` (the standing verdict rests on this run) | `1` (lower bound) | `1` |
| `L-002` | `B5`, cost-adjusted redo, run identifier `b5-rebaseline-r2`. Same item, with a cost adjustment added. | `not recorded` (the record states "DONE (exit 0)" without a date) | `pre-Y2`; data not recorded | `none recorded` (the record reports `56` of `76` tests pass; `DSR` and `PBO` null) | `INSUFFICIENT` ("insufficient evidence; historical `B5` reject unchanged"). The redo neither confirmed nor reversed the first run; it must not be written as "rejected twice". | `1` (lower bound) | `2` |
| `L-003` to `L-023` | `SOXL` exploration, `21` scenarios, a single workflow run titled "RS04 SOXL exploratory research". Two primary pairings were tested against a pre-registered positive-increment standard. Scenario-level parameters are in the run's artifacts, which were not read in this batch. | Run created `2026-11-08` (`21:19:36 UTC`), per repository metadata (see Sources) | `pre-Y2`; data per the run, not recorded here | A **pre-registered positive-increment standard** for the two primary pairings (its numeric form is not reproduced in the cited records) | `NOT_MET` for both primary pairings; independent-split full set, strict point-in-time, forward-looking and production-adoption checks **not passed** | `21` | `23` |

Running count after the seed: **`K_trials = 23`**, matching the contract's `K_trials ≥ 23` seed. The count is a **lower bound** because `L-001` and `L-002` may each contain several variants whose number is not recorded.

### 3.1 Standing status of the seed entries

- **`B5`: terminal reject, recorded as history, never re-run.** A third baseline run is excluded and no forward comparison is proposed (`PART-C.md` §4.5 "Rows with no test"; [rebase-register.md](rebase-register.md)). `B5` is the historical research rule inside register item 12(a); the architecture-register exception also named `B5` is a different object (glossary in [rebase-register.md](rebase-register.md)).
- **`SOXL` exploration: a properly pre-registered negative result.** "Two primary pairings did not meet the pre-registered positive-increment standard", and the independent-split, strict point-in-time, forward-looking and production-adoption checks were not passed. The roadmap forbids rerunning it: "Do not rerun completed `SOXL` exploration or a third `B5` pass." The `21` scenarios count against item 13 (plugins, `Q6-1`) and against any later `SOXL` test; a new `SOXL` hypothesis has to differ in mechanism from what was explored, not in parameters (`PART-B.md` §2.3 items 13 and 16).
- Neither seed result is a verdict on a strategy's merit in this phase. They are history that raises the bar for later results.

## 4. Data version

Any trial run on the Y2 research dataset carries the dataset-version reference `Y2-DATA-1`. Y2-DATA-1 resolves in the protected identity manifest to the immutable dataset version and its eight per-file digests; the byte-order listing and digest convention are preserved there. Every trial records that immutable version; changing any file creates a new version.

The per-file entry references are `Y2-DATA-1/F1` to `Y2-DATA-1/F8`, in byte order of file name; the file-to-reference mapping is the registry in [dataset.md](dataset.md) §4. The Y2 qualifications travel with the version reference: as-retrieved reconstruction (not point-in-time inputs); `SOXL` market-close proxy with the NAV criterion unverified; modelled `Path C` index segments and modelled synthetic `3×` series; in-sample calibrated `c_spread` constants. A change to any file is a new dataset version with a new reference; trials already recorded keep the reference they ran on.

## 5. Going-forward trials

Slots planned for `PILOT` in [pilot-preregistration.md](pilot-preregistration.md) §9 (`PREREG-R5`) were executed on `2026-11-27` under owner §1 confirmation and launch approval (results summarized in [pilot-results.md](pilot-results.md)). Exploratory slots `L-024`–`L-026` (`18` registry entries) preceded `PILOT` outside the grid, advancing the `23` historical `Y3` seed entries to `K_trials = 41`. Executing all `28` `PILOT` slots (`L-027`–`L-054`, `1` registry entry each) advances running **`K_trials` to `69`**. The next free `ID` is `L-055`.

| ID | Hypothesis / parameter set | Date | Data version | Pre-registered standard | Outcome | Added | `K_trials` |
| --- | --- | --- | --- | --- | --- | ---: | ---: |
| `L-024` | `EXPL-RUN-609`: 3x vs 1x small-account cost comparison (`live_tqqq_dual_drive_45_45_proxy` and `live_soxl_soxx_trend_57_proxy`, each 3x and 1x twin × spread stress `×1/×2/×3`, 12 registry entries). **Exploratory, outside the PILOT grid** (cannot be used for `PILOT` decisions). | `2026-11-26` (workflow run `EXPL-RUN-609`, UTC) | Public daily closes (`non-Y2` ad-hoc sample; not benchmarked against `Y2-DATA-1`) | Research mandate in `UsEquitySnapshotPipelines` (`small-account-cost-comparison`); outside `PILOT` pre-registration | `NOT_MET` (**exploratory, outside the PILOT grid**; 3x proxies exceeded `30%` DD threshold) | `12` | `35` |
| `L-025` | `EXPL-RUN-610`: full `soxl_soxx_trend_income` strict replay (strict x1/x2/x3 spread stress on public daily closes). **Exploratory, outside the PILOT grid** (cannot be used for `PILOT` decisions). | `2026-11-26` (workflow run `EXPL-RUN-610`, UTC) | Public daily closes (`non-Y2` ad-hoc sample) | Research mandate in `UsEquitySnapshotPipelines` (`soxl-strict-replay`); outside `PILOT` pre-registration | `NOT_MET` (**exploratory, outside the PILOT grid**; strict DD beyond balanced budget) | `3` | `38` |
| `L-026` | `EXPL-RUN-611`: full `tqqq_growth_income` strict replay (strict x1/x2/x3 spread stress on public daily closes; executed prior to Section 13 freeze on unplanned runs; formal TQQQ evaluation remains governed by `PILOT`). **Exploratory, outside the PILOT grid** (cannot be used for `PILOT` decisions). | `2026-11-26` (workflow run `EXPL-RUN-611`, UTC) | Public daily closes (`non-Y2` ad-hoc sample) | Research mandate in `UsEquitySnapshotPipelines` (`tqqq-strict-replay`); outside `PILOT` pre-registration | `NOT_MET` (**exploratory, outside the PILOT grid**; strict DD beyond balanced budget) | `3` | `41` |
| `L-027` | `PILOT P-A`: Conservative `vol_scalar=linear` (`B_0=50,000`, `20%` band) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `K`: `≥10%` stress/WF reduction, `π_K ≤ 20%`, `λ_trip ≤ 1/yr`, `TO ≤ 50%` | `REJECT` (`gc=(g_base-g_var)/g_base=38.4% > 20%`, `λ_trip=0.00`) | `1` | `42` |
| `L-028` | `PILOT P-A`: Conservative `vol_scalar=squared` (`B_0=50,000`, `20%` band) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `K` Conservative bar | `REJECT` (`gc=45.3% > 20%`) | `1` | `43` |
| `L-029` | `PILOT P-A`: Balanced `vol_scalar=linear` (`B_0=50,000`, `20%` band) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `K`: `≥10%` stress/WF reduction, `π_K ≤ 15%`, `λ_trip ≤ 2/yr`, `TO ≤ 100%` | `REJECT` (`gc=44.4% > 15%`) | `1` | `44` |
| `L-030` | `PILOT P-A`: Balanced `vol_scalar=squared` (`B_0=50,000`, `20%` band) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `K` Balanced bar | `REJECT` (`gc=52.6% > 15%`) | `1` | `45` |
| `L-031` | `PILOT P-A`: Aggressive `vol_scalar=linear` (`B_0=50,000`, `20%` band) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `K`: `≥10%` stress/WF reduction, `π_K ≤ 10%`, `λ_trip ≤ 3/yr`, `TO ≤ 200%` | `REJECT` (`gc=50.3% > 10%`, `TO=216.8% > 200%`) | `1` | `46` |
| `L-032` | `PILOT P-A`: Aggressive `vol_scalar=squared` (`B_0=50,000`, `20%` band) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `K` Aggressive bar | `REJECT` (`gc=50.4% > 10%`, `TO=202.5% > 200%`) | `1` | `47` |
| `L-033` | `PILOT P-B`: Conservative `dd_rule=prop` + `vol=linear` (`B_0=50,000`) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `K` Conservative bar (unrounded `MDD` reduction `92.1%`) | `REJECT` (`gc=38.6% > 20%`) | `1` | `48` |
| `L-034` | `PILOT P-B`: Conservative `dd_rule=step` (`ENVELOPE-V1-DOC`) + `vol=linear` | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `K` Conservative bar (unrounded `MDD` reduction `91.2%`) | `REJECT` (`gc=38.4% > 20%`) | `1` | `49` |
| `L-035` | `PILOT P-B`: Balanced `dd_rule=prop` + `vol=linear` (`B_0=50,000`) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `K` Balanced bar (unrounded `MDD` reduction `90.0%`) | `REJECT` (`gc=45.2% > 15%`) | `1` | `50` |
| `L-036` | `PILOT P-B`: Balanced `dd_rule=step` (`ENVELOPE-V1-DOC` + `§8.1` 20d `HWM_PB` re-entry) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `K` Balanced bar (unrounded `MDD` reduction `88.9%`) | `REJECT` (`gc=44.4% > 15%`) | `1` | `51` |
| `L-037` | `PILOT P-B`: Aggressive `dd_rule=prop` + `vol=linear` (`B_0=50,000`) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `K` Aggressive bar (unrounded `MDD` reduction `83.7%`) | `REJECT` (`gc=51.7% > 10%`) | `1` | `52` |
| `L-038` | `PILOT P-B`: Aggressive `dd_rule=step` (`ENVELOPE-V1-DOC` + `§8.1` 20d `HWM_PB` re-entry) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `K` Aggressive bar (unrounded `MDD` reduction `80.0%`) | `REJECT` (`gc=50.5% > 10%`) | `1` | `53` |
| `L-039` | `PILOT P-C`: Conservative `no_trade_band=10%` (`B_0=50,000`, `§4.1` IBKR costs) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `P`: narrowest band with annual `TO ≤ 50%` | `ADOPT` (`TO=36.6% syn / 44.9% real`) | `1` | `54` |
| `L-040` | `PILOT P-C`: Conservative `no_trade_band=20%` | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `P` Conservative (`TO ≤ 50%`) | `SUPERSEDED` (`TO=33.1% syn / 41.9% real ≤ 50%`; wider than `L-039`) | `1` | `55` |
| `L-041` | `PILOT P-C`: Conservative `no_trade_band=30%` | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `P` Conservative (`TO ≤ 50%`) | `SUPERSEDED` (`TO=31.1% syn / 38.2% real ≤ 50%`; wider than `L-039`) | `1` | `56` |
| `L-042` | `PILOT P-C`: Balanced `no_trade_band=10%` (`B_0=50,000`, `§4.1` IBKR costs) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `P`: narrowest band with annual `TO ≤ 100%` | `ADOPT` (`TO=93.1% syn / 99.7% real`) | `1` | `57` |
| `L-043` | `PILOT P-C`: Balanced `no_trade_band=20%` | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `P` Balanced (`TO ≤ 100%`) | `SUPERSEDED` (`TO=85.8% syn / 92.6% real ≤ 100%`; wider than `L-042`) | `1` | `58` |
| `L-044` | `PILOT P-C`: Balanced `no_trade_band=30%` | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `P` Balanced (`TO ≤ 100%`) | `SUPERSEDED` (`TO=81.0% syn / 87.7% real ≤ 100%`; wider than `L-042`) | `1` | `59` |
| `L-045` | `PILOT P-C`: Aggressive `no_trade_band=10%` (`B_0=50,000`, `§4.1` IBKR costs) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `P` Aggressive (`TO ≤ 200%`) | `REJECT` (`TO=202.6% syn / 207.7% real > 200%`) | `1` | `60` |
| `L-046` | `PILOT P-C`: Aggressive `no_trade_band=20%` (`B_0=50,000`, `§4.1` IBKR costs) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `P`: narrowest band with annual `TO ≤ 200%` | `ADOPT` (`TO=193.4% syn / 196.0% real`) | `1` | `61` |
| `L-047` | `PILOT P-C`: Aggressive `no_trade_band=30%` | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Class `P` Aggressive (`TO ≤ 200%`) | `SUPERSEDED` (`TO=190.0% syn / 192.5% real ≤ 200%`; wider than `L-046`) | `1` | `62` |
| `L-048` | `PILOT P-D`: `XSOX–XNDX` lower-tail (`q_{0.10}`) correlation & `95%` stationary-bootstrap UCB (`b=20`, `10,000` reps, `PCG64` seed `20261127`) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Both index `95%` UCB `< 0.70` and unpooled real ETF point `< 0.70` | `REJECT` (`syn UCB=0.6385`, `real ETF pt=0.7162 ≥ 0.70`; credit `= 0`) | `1` | `63` |
| `L-049` | `PILOT P-E`: Conservative `US$1,500` whole-share execution (`§4.1` IBKR costs) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Net `g > 0` & annual cost `< 10%` of excess growth | `NOT_MET` (`real g=1.62% < 2%` T-bill; fee ratio `n/a`) | `1` | `64` |
| `L-050` | `PILOT P-E`: Conservative `US$1,500` fractional-share execution (`§4.1` IBKR costs) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Net `g > 0` & annual cost `< 10%` of excess growth | `NOT_MET` (`real fee ratio=249.4%`; `$14.63/yr` cost) | `1` | `65` |
| `L-051` | `PILOT P-E`: Balanced `US$1,500` whole-share execution (`§4.1` IBKR costs) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Net `g > 0` & annual cost `< 10%` of excess growth | `NOT_MET` (`real g=2.05%`, fee ratio `2478%`) | `1` | `66` |
| `L-052` | `PILOT P-E`: Balanced `US$1,500` fractional-share execution (`§4.1` IBKR costs) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Net `g > 0` & annual cost `< 10%` of excess growth | `NOT_MET` (`real g=3.80% > 2.05%` whole, fee ratio `111.1%`) | `1` | `67` |
| `L-053` | `PILOT P-E`: Aggressive `US$1,500` whole-share execution (`§4.1` IBKR costs) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Net `g > 0` & annual cost `< 10%` of excess growth | `NOT_MET` (`real g=4.05%`, fee ratio `149.2%`) | `1` | `68` |
| `L-054` | `PILOT P-E`: Aggressive `US$1,500` fractional-share execution (`§4.1` IBKR costs) | `2026-11-27` (`PREREG-R5`) | `Y2-DATA-1` | Net `g > 0` & annual cost `< 10%` of excess growth | `NOT_MET` (`real g=5.86% > 4.05%` whole, fee ratio `91.5%`) | `1` | `69` |
| `L-055` | `BREADTH` empirical screening (`16` sleeves: US sectors, `US_DEF_MN`, ex-US, gold `GLD`, Treasuries `IEF`/`TLT`/`TLT_TREND126`, CTA `DBMF`, commodities `DBC`; `seed=20261128`, `b=5`, `R=1000`, `q_{0.10}`) | `2026-11-28` (`breadth-screening-results.md`) | `BREADTH-DATA-20261128` (`2019-11-07`–`2026-11-27`, `1,773`d) | Lower-tail corr + `95%` stationary-bootstrap UCB `< 0.50` vs `QQQ`/`TQQQ`/`SOXL` (`DSR` `K_family=16` diagnostic only; no admission gate pass) | `PARTIAL` (`6` sleeves `GLD`, `DBMF`, `IEF`, `TLT`, `TLT_TREND126`, `US_DEF_MN` pass `< 0.50` tail bar only; all `9` long-only equity sleeves + `DBC` fail UCB `< 0.50`; cumulative `K_trials = 85` DSR/PBO pending) | `16` | `85` |
| `L-056` | `BREADTH` allocation & rebalance-schedule grid (`Core_100`, `Blend_70_15_15`, `Blend_50_25_25` × `monthly`/`quarterly`/`band_5pct`/`band_10pct`, `1x`/`3x` cost; fixed crisis windows `COVID_2020`, `RateHike_2022`, `Tariff_2025` descriptive only per §6) | `2026-11-28` (`breadth-screening-results.md` §4) | `BREADTH-DATA-20261128` (`2019-11-07`–`2026-11-27`, `1,773`d) | Exploratory rebalance/turnover & crisis sensitivity (`live=OFF`, `paper=OFF`, `no_admission=True`; cumulative DSR/admission deferred until post-`PAPER`) | `DIAGNOSTIC_ONLY` (`quarterly` & `band_10pct` cut turnover ~36–42% with higher `3x` CAGR/Sharpe; `Blend` cuts crisis MaxDD `-14.5` to `-31.4` pp; no sleeve admitted) | `12` | `97` |
| `L-057` | Zero-`3x` `V2` DCA benchmark & slow regime de-leveraging series (`Keller BAA-Agg`, `DualMom_1x_Top2`, `V2_1x`, moderate `Mod125/135/145`, `SPY/QQQ SMA200 ±2%`, `VolCap22`, `Combo` across `7y`/`20y` real-ETF/`27y` Dot-Com windows + `10y` OOS `IBKR Pro Tiered` whole-share DCA; `3x` cost `15 bps`) | `2026-11-29` (`v2-regime-compounding-results.md` §1–§3) | Real-ETF `2007`–`2026` (`5,008`d) & spliced `2000`–`2026` (`6,710`d) | Beat matched-cashflow `SPY`/`QQQ` DCA with controlled drawdown, Half-Kelly compliance, and `OOS` survival (`live=OFF`, `paper=OFF`, `no_admission=True`) | `DIAGNOSTIC_ONLY` (`BAA-Agg` rejected: `10y` OOS `+5.93%`, `777%` TO; `VolCap`/`Combo` rejected; `Regime_QQQSMA200_Mod135` & `Regime_SPYSMA200_Mod135` retained as leading `v2` candidates inside Half-Kelly) | `18` | `115` |
| `L-058` | `Regime_QQQSMA_Mod135` `12`-cell parameter plateau (`SMA ∈ {150,175,200,225}` × `band ∈ {1%,2%,3%}`) + CSCV `PBO` (`20y`/`27y`) & `DSR` (`K_family=12`) + `2,000`-path block-bootstrap (`b=21`) | `2026-11-29` (`v2-regime-compounding-results.md` §4–§5) | Real-ETF `2007`–`2026` (`5,008`d) & spliced `2000`–`2026` (`6,710`d) | Tight plateau spread, low real-ETF `PBO`, Half-Kelly `< 1.24x–1.36x`, and positive 5th-pct 10y bootstrap CAGR (`live=OFF`, `paper=OFF`, `no_admission=True`) | `DIAGNOSTIC_ONLY` (`27y` std `0.44%`, `20y` CSCV `PBO=0.0667`, `DSR=0.9992`; `27y` `PBO=0.7832` warns against shortening `SMA` below `200`; `10y` P5 CAGR `+1.87%/+2.31%`; `no_admission`) | `12` | `127` |
| `L-059` | Audited zero-`3x` `V2` clean re-validation (supersedes `L-057`/`L-058` interpretations: flags same-close fill, adjusted-price whole-share rounding, `L-057` custom `BAA` variant scope, `PBO` over-inference, and `21d` strategy-return bootstrap bias): `6` strategies × `t+1 Open`/`t+1 Close` rebalances, zero-proxy `20y` real-ETF assertion, `10y` reused-window unadjusted pre-split whole-share DCA (`0%`/`30%` WHT, merged tickers), `27y` lagged-`^IRX` stress test, `QQQ`-gated excess-return `DSR` (`K_family=12`), and companion `400`-path joint-underlying multi-block bootstrap (`21/63/126/252`d) | `2026-11-29` (`v2-regime-compounding-results.md` §1–§6) | Real-ETF `2007`–`2026` (`0` proxy days) & synthetic `2000-03-27`–`2026-11-27` | Beat matched-cashflow whole-share `SPY` & `QQQ` DCA AND keep `20y` continuous `abs(MaxDD) <= 30%` (`live=OFF`, `paper=OFF`, `no_admission=True`) | `NOT_MET_JOINTLY` (`Regime_SPYSMA200_Mod135`: `20y` `+15.15%` / `-28.10%` DD, `10y` whole DCA `$96,061` = `+21.4%` vs `SPY`, `-0.8%` vs `QQQ`, `0%` zero-share slots; `Regime_QQQSMA200_Mod135` fell to `-14.7%` vs `QQQ` & `-32.13%` DD; bootstrap sensitive to block length with `252d` median DD `-33.36%`/`-31.87%` > `30%`; `no_admission`) | `6` | `133` |
| `L-060` | `V2` bucket-B selection among `QUAL` / `SCHD` / `AVUV`: daily lower-tail (`q_{0.10}`) Pearson correlation to the `Regime_SPYSMA200_Mod135` bucket-A daily return series, with `95%` one-sided stationary-bootstrap UCB (`seed=20261128`, `b=5`, `R=1000`, copied from `L-055`); common real trading window only, no index-proxy splice | `2026-12-01` (`v2-risk-tier-design.md` §6) | `V2-DATA-20261201` (`2019-09-26`–`2026-11-27`, `1,802` return observations) | Lowest `95%` UCB; if the best two differ by `< 0.05`, the lower issuer expense ratio (`live=OFF`, `paper=OFF`, `no_admission=True`) | `ADOPT` (`SCHD`; point/UCB `QUAL 0.4366/0.6334`, `SCHD 0.2612/0.4203`, `AVUV 0.2757/0.4110`; `SCHD`–`AVUV` UCB gap `0.0093 < 0.05`; ER `SCHD 0.060%` vs `AVUV 0.25%`, issuer pages retrieved `2026-12-01`) | `1` | `134` |
| `L-061` | `V2` `λ` calibration: full A+B (`70/30`, `SCHD`) portfolio `w = λ·w_V2 + (1−λ)·SHY`, `λ ∈ {0.05,…,1.00}`, on the `L-059` joint-underlying multi-block bootstrap (`400` paths × `10y`, `t+1` fill, `15 bps` one-way, `seed=20261129`, blocks `63/126/252d`); `P80` of `abs(MaxDD)` per block, worst-of-three and monotone envelope; risk-matched passive `QQQ + SHY` calibrated identically; public `NONE`/`CN` tax presets | `2026-12-01` (`v2-risk-tier-design.md` §1.2, §5) | `V2-DATA-20261201` (`2011-10-20`–`2026-11-27`, `3,797` return observations; the common real-ETF window of all eight holdings) | Pre-registered grid rule: largest grid `λ` whose envelope `P80_worst(λ) <= DD_budget` (`15%`/`30%`/`50%`, growth capped at `1.0`); no new parameter search (`live=OFF`, `paper=OFF`, `no_admission=True`) | `ADOPT` (`CAPITAL_PRESERVATION λ=0.45`, `BALANCED_COMPOUNDING λ=0.90`, `GROWTH_COMPOUNDING λ=1.00`; balanced `CN` after-tax `252d` gap vs risk-matched benchmark `−2.10 pp`, inside the `−3 pp` red-flag bar; full curve in §5.1) | `1` | `135` |
| `L-062` | `V2` `λ` supplementary calibration on the `L-059` 27-year spliced panel extended with bucket B (supplementary to `L-061`; owner-approved `2026-12-01`): bucket B before `SCHD`'s first session uses `SPY` `adjClose` total return, then real `SCHD`; otherwise identical to `L-061` (A+B `70/30`, `λ` grid `0.05…1.00`, `400` paths × `10y`, `t+1` fill, `15 bps` one-way, blocks `63/126/252d`, `seed=20261129`; same risk-matched `QQQ + SHY` benchmark and `NONE`/`CN` presets) | `2026-12-02` (`v2-risk-tier-design.md` §1.2; supplementary to `L-061`) | `L-059` spliced panel `2000-03-28`–`2026-11-27` (`6,706` return observations); bucket-B splice `2011-10-20` (first real `SCHD` session), `2,909` `SPY` proxy sessions through `2011-10-20`, real `SCHD` returns from `2011-10-21`; A-side proxies are the `L-059` Part F1 reproduction inputs | Same pre-registered grid rule and envelope as `L-061`; tier `λ` is the smaller of the two runs; no alternative proxy tested (`live=OFF`, `paper=OFF`, `no_admission=True`) | `ADOPT` (`CAPITAL_PRESERVATION λ=0.35`, `BALANCED_COMPOUNDING λ=0.65`, `GROWTH_COMPOUNDING λ=1.00`; final min of `L-061`/`L-062` = `0.35/0.65/1.00`; balanced `CN` after-tax `252d` gap `+1.77 pp` vs risk-matched benchmark, no red-flag stop; full curve in §5.3) | `1` | `136` |
| `R1-H3a-3612` | `R1` H3a momentum lookbacks `{3,6,12}` replacing `{1,3,6,12}`; V2 bucket-A rule otherwise unchanged (pool `QQQ/SPY/XLK/IEF/GLD`, `2` slots, month-end signal, `t+1` open, `15 bps`, whole shares, exposure `<= 1.0`) | `2026-12-02` (`r1-research-preregistration.md` §2 H3) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2007-01-03`–`2026-11-27` | Robustness diagnostic with no admission bar; DSR/PBO judged at hypothesis level (`live=OFF`, `paper=OFF`, `no_admission=True`) | Original metrics INVALID (initial-capital path defect): old OOS pre `+15.71%` / `-28.04%`, CN `+12.12%` / `-31.38%`; final OOS pre `+15.64%` / `-28.05%`, CN `+12.05%` / `-31.40%`; see §5.4 | `1` | `137` |
| `R1-H3a-136` | `R1` H3a momentum lookbacks `{1,3,6}` | `2026-12-02` (`r1-research-preregistration.md` §2 H3) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2007-01-03`–`2026-11-27` | Robustness diagnostic with no admission bar; DSR/PBO judged at hypothesis level (`live=OFF`, `paper=OFF`, `no_admission=True`) | Original metrics INVALID (initial-capital path defect): old OOS pre `+15.26%` / `-26.45%`, CN `+11.76%` / `-29.62%`; final OOS pre `+15.20%` / `-26.46%`, CN `+11.70%` / `-29.64%`; see §5.4 | `1` | `138` |
| `R1-H3a-612` | `R1` H3a momentum lookbacks `{6,12}` | `2026-12-02` (`r1-research-preregistration.md` §2 H3) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2007-01-03`–`2026-11-27` | Robustness diagnostic with no admission bar; DSR/PBO judged at hypothesis level (`live=OFF`, `paper=OFF`, `no_admission=True`) | Original metrics INVALID (initial-capital path defect): old OOS pre `+15.26%` / `-28.04%`, CN `+11.75%` / `-31.32%`; final OOS pre `+15.19%` / `-28.05%`, CN `+11.68%` / `-31.33%`; see §5.4 | `1` | `139` |
| `R1-H3b-dropQQQ` | `R1` H3b pool perturbation: drop `QQQ` (`4`-asset pool) | `2026-12-02` (`r1-research-preregistration.md` §2 H3) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2007-01-03`–`2026-11-27` | Robustness diagnostic with no admission bar; DSR/PBO judged at hypothesis level (`live=OFF`, `paper=OFF`, `no_admission=True`) | Original metrics INVALID (initial-capital path defect): old OOS pre `+15.04%` / `-27.82%`, CN `+11.53%` / `-31.26%`; final OOS pre `+14.97%` / `-27.83%`, CN `+11.47%` / `-31.25%`; see §5.4 | `1` | `140` |
| `R1-H3b-dropSPY` | `R1` H3b pool perturbation: drop `SPY` (`4`-asset pool) | `2026-12-02` (`r1-research-preregistration.md` §2 H3) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2007-01-03`–`2026-11-27` | Robustness diagnostic with no admission bar; DSR/PBO judged at hypothesis level (`live=OFF`, `paper=OFF`, `no_admission=True`) | Original metrics INVALID (initial-capital path defect): old OOS pre `+15.79%` / `-28.67%`, CN `+12.18%` / `-32.10%`; final OOS pre `+15.72%` / `-28.67%`, CN `+12.13%` / `-32.10%`; see §5.4 | `1` | `141` |
| `R1-H3b-dropXLK` | `R1` H3b pool perturbation: drop `XLK` (`4`-asset pool) | `2026-12-02` (`r1-research-preregistration.md` §2 H3) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2007-01-03`–`2026-11-27` | Robustness diagnostic with no admission bar; DSR/PBO judged at hypothesis level (`live=OFF`, `paper=OFF`, `no_admission=True`) | Original metrics INVALID (initial-capital path defect): old OOS pre `+15.46%` / `-27.90%`, CN `+11.91%` / `-31.24%`; final OOS pre `+15.39%` / `-27.92%`, CN `+11.85%` / `-31.24%`; see §5.4 | `1` | `142` |
| `R1-H3b-dropIEF` | `R1` H3b pool perturbation: drop `IEF` (`4`-asset pool) | `2026-12-02` (`r1-research-preregistration.md` §2 H3) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2007-01-03`–`2026-11-27` | Robustness diagnostic with no admission bar; DSR/PBO judged at hypothesis level (`live=OFF`, `paper=OFF`, `no_admission=True`) | Original metrics INVALID (initial-capital path defect): old OOS pre `+16.04%` / `-28.04%`, CN `+12.38%` / `-31.39%`; final OOS pre `+15.97%` / `-28.04%`, CN `+12.31%` / `-31.40%`; see §5.4 | `1` | `143` |
| `R1-H3b-dropGLD` | `R1` H3b pool perturbation: drop `GLD` (`4`-asset pool) | `2026-12-02` (`r1-research-preregistration.md` §2 H3) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2007-01-03`–`2026-11-27` | Robustness diagnostic with no admission bar; DSR/PBO judged at hypothesis level (`live=OFF`, `paper=OFF`, `no_admission=True`) | Original metrics INVALID (initial-capital path defect): old OOS pre `+15.28%` / `-28.48%`, CN `+11.72%` / `-31.80%`; final OOS pre `+15.21%` / `-28.50%`, CN `+11.65%` / `-31.84%`; see §5.4 | `1` | `144` |
| `R1-H3b-addEFA` | `R1` H3b pool perturbation: add `EFA` (`6`-asset pool) | `2026-12-02` (`r1-research-preregistration.md` §2 H3) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2007-01-03`–`2026-11-27` | Robustness diagnostic with no admission bar; DSR/PBO judged at hypothesis level (`live=OFF`, `paper=OFF`, `no_admission=True`) | Original metrics INVALID (initial-capital path defect): old OOS pre `+15.43%` / `-28.04%`, CN `+11.94%` / `-31.19%`; final OOS pre `+15.38%` / `-28.04%`, CN `+11.87%` / `-31.19%`; see §5.4 | `1` | `145` |
| `R1-H3b-addTLT` | `R1` H3b pool perturbation: add `TLT` (`6`-asset pool) | `2026-12-02` (`r1-research-preregistration.md` §2 H3) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2007-01-03`–`2026-11-27` | Robustness diagnostic with no admission bar; DSR/PBO judged at hypothesis level (`live=OFF`, `paper=OFF`, `no_admission=True`) | Original metrics INVALID (initial-capital path defect): old OOS pre `+14.91%` / `-28.06%`, CN `+11.45%` / `-31.37%`; final OOS pre `+14.87%` / `-28.07%`, CN `+11.41%` / `-31.38%`; see §5.4 | `1` | `146` |
| `R1-H3c-top1` | `R1` H3c slot perturbation: select top `1` instead of top `2` | `2026-12-02` (`r1-research-preregistration.md` §2 H3) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2007-01-03`–`2026-11-27` | Robustness diagnostic with no admission bar; DSR/PBO judged at hypothesis level (`live=OFF`, `paper=OFF`, `no_admission=True`) | Original metrics INVALID (initial-capital path defect): old OOS pre `+14.10%` / `-27.69%`, CN `+10.79%` / `-31.03%`; final OOS pre `+14.04%` / `-27.69%`, CN `+10.73%` / `-31.03%`; see §5.4 | `1` | `147` |
| `R1-H3c-top3` | `R1` H3c slot perturbation: select top `3` instead of top `2` | `2026-12-02` (`r1-research-preregistration.md` §2 H3) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2007-01-03`–`2026-11-27` | Robustness diagnostic with no admission bar; DSR/PBO judged at hypothesis level (`live=OFF`, `paper=OFF`, `no_admission=True`) | Original metrics INVALID (initial-capital path defect): old OOS pre `+15.64%` / `-28.22%`, CN `+12.05%` / `-31.59%`; final OOS pre `+15.57%` / `-28.22%`, CN `+11.99%` / `-31.59%`; see §5.4 | `1` | `148` |
| `R1-H1a` | H1a: bucket-A `QLD / QQQ / GLD / dual-momentum` sleeves weighted inversely to `63`-day realised volatility, monthly; V2 signal and components unchanged | `2026-12-02` (`r1-research-preregistration.md` §2 H1) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2011-10-21`–`2026-11-27` | Gates §3.1–§3.4; H1b/H1c also report the design-period drawdown (`live=OFF`, `paper=OFF`, `no_admission=True`) | `NOT_ADOPTED` (gates 1, 2, 4 pass; gate 3 fails on family PBO `0.2566 > 0.2`; final OOS pre `+12.43%` / `-17.00%`, CN `+9.78%` / `-19.97%`; see §5.5) | `1` | `149` |
| `R1-H1b` | H1b: portfolio-level volatility target, annualised target `16.48%` = bucket-A design-period realised volatility, scaled by `21`-day realised volatility, cap `1.0` | `2026-12-02` (`r1-research-preregistration.md` §2 H1) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2011-10-21`–`2026-11-27` | Gates §3.1–§3.4; H1b/H1c also report the design-period drawdown (`live=OFF`, `paper=OFF`, `no_admission=True`) | `NOT_ADOPTED` (gates 1, 2, 4 pass; gate 3 fails on family PBO `0.2566 > 0.2`; final OOS pre `+12.18%` / `-21.54%`, CN `+9.50%` / `-24.78%`; see §5.5) | `1` | `150` |
| `R1-H1c` | H1c: H1b with a `63`-day volatility window | `2026-12-02` (`r1-research-preregistration.md` §2 H1) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2011-10-21`–`2026-11-27` | Gates §3.1–§3.4; H1b/H1c also report the design-period drawdown (`live=OFF`, `paper=OFF`, `no_admission=True`) | `NOT_ADOPTED` (gates 1, 2, 4 pass; gate 3 fails on family PBO `0.2566 > 0.2`; final OOS pre `+11.87%` / `-21.46%`, CN `+9.26%` / `-24.69%`; see §5.5) | `1` | `151` |
| `R1-H1a-42d` | H1a gate-4 neighbouring parameter set: `42`-day inverse-vol sleeves (distinct parameter evaluation per §1 & §6) | `2026-12-02` (`r1-research-preregistration.md` §3.4 H1) | `R1-DATA-20261202`; OOS `2015-01-01`–`2026-11-27` | Gate 4 neighbouring-parameter check (`live=OFF`, `paper=OFF`, `no_admission=True`) | `NOT_ADOPTED` (gate 4 pass; H1 family rejected on gate 3 PBO; see §5.5) | `1` | `152` |
| `R1-H1a-126d` | H1a gate-4 neighbouring parameter set: `126`-day inverse-vol sleeves (distinct parameter evaluation per §1 & §6) | `2026-12-02` (`r1-research-preregistration.md` §3.4 H1) | `R1-DATA-20261202`; OOS `2015-01-01`–`2026-11-27` | Gate 4 neighbouring-parameter check (`live=OFF`, `paper=OFF`, `no_admission=True`) | `NOT_ADOPTED` (gate 4 pass; H1 family rejected on gate 3 PBO; see §5.5) | `1` | `153` |
| `R1-H1bc-42d` | H1b/H1c shared gate-4 neighbouring parameter set: `42`-day portfolio vol target (deduplicated once across H1b & H1c per §1 & §6) | `2026-12-02` (`r1-research-preregistration.md` §3.4 H1) | `R1-DATA-20261202`; OOS `2015-01-01`–`2026-11-27` | Gate 4 neighbouring-parameter check (`live=OFF`, `paper=OFF`, `no_admission=True`) | `NOT_ADOPTED` (gate 4 pass; H1 family rejected on gate 3 PBO; see §5.5) | `1` | `154` |
| `R1-H1c-126d` | H1c gate-4 neighbouring parameter set: `126`-day portfolio vol target (distinct parameter evaluation per §1 & §6) | `2026-12-02` (`r1-research-preregistration.md` §3.4 H1) | `R1-DATA-20261202`; OOS `2015-01-01`–`2026-11-27` | Gate 4 neighbouring-parameter check (`live=OFF`, `paper=OFF`, `no_admission=True`) | `NOT_ADOPTED` (gate 4 pass; H1 family rejected on gate 3 PBO; see §5.5) | `1` | `155` |
| `R1-H4a` | H4a: 12-month time-series momentum (TSMOM) across 8 cross-asset ETFs, monthly, long/SHY | `2026-12-02` (`r1-research-preregistration.md` §2 H4) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2007-01-03`–`2026-11-27` | Gates §3.1–§3.3 (`live=OFF`, `paper=OFF`, `no_admission=True`; no gate 4 for H4) | `NOT_ADOPTED` (fails gate 2 CN excess `-3.61 pp`, gate 3 DSR `0.9199` / PBO `0.9927`; see §5.6) | `1` | `156` |
| `R1-H4b` | H4b: equal-weight average 1/3/6/12-month TSMOM across the 8-asset pool | `2026-12-02` (`r1-research-preregistration.md` §2 H4) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2007-01-03`–`2026-11-27` | Gates §3.1–§3.3 (`live=OFF`, `paper=OFF`, `no_admission=True`; no gate 4 for H4) | `NOT_ADOPTED` (fails gate 2 CN excess `-3.72 pp`, gate 3 DSR `0.9199` / PBO `0.9927`; see §5.6) | `1` | `157` |
| `R1-H4c` | H4c: 12-month TSMOM across 11 assets (adding `EWJ`/`EWY`/`INDA`; accepted pre-inception proxy downgrade `EWY<-EFA`, `INDA<-EEM` before `2012-02-06`) | `2026-12-02` (`r1-research-preregistration.md` §2 H4 + Amendment 1 proxy note) | `R1-DATA-20261202`; design `2000-04-03`–`2014-12-31`, OOS `2015-01-01`–`2026-11-27`, real-only `2012-02-06`–`2026-11-27` | Gates §3.1–§3.3 (`live=OFF`, `paper=OFF`, `no_admission=True`; no gate 4 for H4) | `NOT_ADOPTED` (fails gate 2 CN excess `-3.33 pp`, gate 3 DSR `0.9199` / PBO `0.9927`; see §5.6) | `1` | `158` |

### 5.1 `L-061` full `λ` curve and tier selection

Joint-underlying multi-block bootstrap: `400` paths × `10y` (`2,520` invested sessions after a `252`-session warmup), sampled from the `8`-asset daily panel `2011-10-20`–`2026-11-27` (`3,797` observations), `seed=20261129`, `t+1` fill, `15 bps` one-way. `P80` is the `80th` percentile of `abs(MaxDD)` per block; `worst` takes the maximum over the three blocks; `envelope` is the ascending-`λ` cumulative maximum. All values are `abs(MaxDD)` in percent.

| `λ` | `63d` | `126d` | `252d` | worst | envelope |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0.05 | 3.79 | 4.72 | 6.00 | 6.00 | 6.00 |
| 0.10 | 4.44 | 5.49 | 6.82 | 6.82 | 6.82 |
| 0.15 | 5.56 | 6.45 | 7.77 | 7.77 | 7.77 |
| 0.20 | 6.63 | 7.66 | 8.84 | 8.84 | 8.84 |
| 0.25 | 7.94 | 8.93 | 10.03 | 10.03 | 10.03 |
| 0.30 | 9.44 | 10.35 | 11.24 | 11.24 | 11.24 |
| 0.35 | 10.98 | 11.62 | 12.39 | 12.39 | 12.39 |
| 0.40 | 12.55 | 13.09 | 13.74 | 13.74 | 13.74 |
| 0.45 | 14.14 | 14.85 | 14.97 | 14.97 | 14.97 |
| 0.50 | 15.72 | 16.38 | 16.56 | 16.56 | 16.56 |
| 0.55 | 17.40 | 18.03 | 18.05 | 18.05 | 18.05 |
| 0.60 | 19.05 | 19.73 | 19.76 | 19.76 | 19.76 |
| 0.65 | 20.66 | 21.40 | 21.43 | 21.43 | 21.43 |
| 0.70 | 22.31 | 22.85 | 23.09 | 23.09 | 23.09 |
| 0.75 | 23.96 | 24.47 | 24.76 | 24.76 | 24.76 |
| 0.80 | 25.57 | 26.07 | 26.41 | 26.41 | 26.41 |
| 0.85 | 27.26 | 27.64 | 28.04 | 28.04 | 28.04 |
| 0.90 | 28.91 | 29.21 | 29.55 | 29.55 | 29.55 |
| 0.95 | 30.54 | 30.90 | 31.16 | 31.16 | 31.16 |
| 1.00 | 32.12 | 32.59 | 32.77 | 32.77 | 32.77 |

Tier selection (largest grid `λ` with `envelope <= DD_budget`; growth capped at `1.0`). `CAGR` and `MaxDD` are medians over the `400` paths at the `252d` block; after-tax columns use the public presets (`NONE`: `30%` dividend withholding; `CN`: `10%` withholding + `20%` capital gains on annual realised P&L). Dividends use each holding's trailing five-year average cash distribution; capital gains are applied to each path-year's positive net gain after dividends, the annual-realisation approximation permitted by §5.4, not a tax opinion. The risk-matched benchmark is passive `QQQ + SHY`, calibrated by the same rule and the same paths.

| Tier | Budget | `λ` | `P80 63/126/252` (worst) | Pre-tax CAGR / MaxDD | `NONE` CAGR / MaxDD | `CN` CAGR / MaxDD | BM `λ` (worst) | BM pre CAGR | BM `NONE` | BM `CN` | `CN` gap (`252d`) |
| --- | ---: | ---: | --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| `CAPITAL_PRESERVATION` | 15% | 0.45 | 14.14 / 14.85 / 14.97 (14.97) | +7.47% / -13.57% | +6.71% / -13.81% | +6.14% / -13.87% | 0.30 (14.38) | +6.85% | +6.12% | +5.68% | +0.46 pp |
| `BALANCED_COMPOUNDING` | 30% | 0.90 | 28.91 / 29.21 / 29.55 (29.55) | +13.41% / -26.45% | +12.84% / -27.00% | +10.91% / -26.99% | 0.80 (29.93) | +15.92% | +15.56% | +13.02% | -2.10 pp |
| `GROWTH_COMPOUNDING` | 50% | 1.00 | 32.12 / 32.59 / 32.77 (32.77) | +14.71% / -28.98% | +14.18% / -29.58% | +11.97% / -29.60% | 1.00 (35.85) | +19.45% | +19.25% | +15.93% | -3.95 pp |

Red flag: the balanced tier's `CN` after-tax annualised return trails its risk-matched benchmark by `2.10 pp` at `252d` (`1.37 pp` at `63d`, `1.98 pp` at `126d`), inside the `3 pp` bar; no issue comment is drafted. The growth tier trails by `3.95 pp` at `252d`, which is outside this red-flag rule (it applies to the balanced tier only) and is recorded as a limitation, not smoothed over.

Machine-readable curve: `~/workspace/quant-s2/v2-data/checks/l061_lambda_curve.csv` and `l061_benchmark_curve.csv` (outside Git). Full `L-061` JSON incl. per-block tax columns: `l061_calibration.json`.

### 5.2 `L-060` expense-ratio citations (retrieved `2026-12-01`)

| Candidate | Issuer page | Ratio used |
| --- | --- | --- |
| `SCHD` | <https://www.schwabassetmanagement.com/products/schd> | `0.060%` total expense ratio (fund page states data as of `11/25/2026`) |
| `AVUV` | <https://www.avantisinvestors.com/avantis-investments/en-us/avantis-us-small-cap-value-etf/> | `0.25%` net expense ratio |
| `QUAL` | <https://www.ishares.com/us/products/256101/ishares-msci-usa-quality-factor-etf> | `0.15%` expense ratio |

Tie-break applied: `SCHD 0.060% < AVUV 0.25%`, so `SCHD` wins the `< 0.05` close call. `QUAL` is not part of the tie (highest UCB).

### 5.3 `L-062` supplementary 27-year `λ` curve and final tier selection

`L-061` was calibrated on the `2011-10-20`–`2026-11-27` real common window, which contains no `2000`–`02` or `2008` bear market; §1.2 pre-registers "the same joint-underlying multi-block bootstrap as `L-059`", which used the `27`-year panel. The recorded `L-061` run stays unchanged. One supplementary run, `L-062`, repeats it on that panel so each tier's final `λ` can be the smaller of the two runs.

The panel is the `L-059` Part F1 spliced panel (`2000-03-28`–`2026-11-27`, `6,706` return observations). Its A-side inputs are the reproduction's, recorded in `checks/reproduction_L059.md`, not the older narrative: lagged FRED `DTB3` (not `^IRX`) stands in for `IEF`/`SHY` until their first real session, `GC=F` daily returns clipped at `±25%` stand in for `GLD` before `2004-11-18`, and `QLD` before `2006-06-22` is `2 × QQQ − (0.95%/yr + DTB3)`. Bucket B is the only new splice: `SPY` `adjClose` total return through `2011-10-20` (the first real `SCHD` session, `2,909` proxy sessions), real `SCHD` returns from `2011-10-21`. The proxy is a conservative stand-in for pre-inception `SCHD` coverage, not a claim that `SCHD` existed. Everything else is `L-061` verbatim: A+B `70/30`, `λ ∈ {0.05,…,1.00}`, `400` paths × `10y` (`2,520` invested sessions after a `252`-session warmup), `t+1` fill, `15 bps` one-way, blocks `63/126/252d`, `seed=20261129`, worst-of-three, monotone envelope, and the same risk-matched passive `QQQ + SHY` benchmark and public `NONE`/`CN` presets.

| `λ` | `63d` | `126d` | `252d` | worst | envelope |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0.05 | 3.19 | 4.03 | 5.18 | 5.18 | 5.18 |
| 0.10 | 4.08 | 4.80 | 5.86 | 5.86 | 5.86 |
| 0.15 | 5.68 | 6.03 | 6.75 | 6.75 | 6.75 |
| 0.20 | 7.67 | 7.94 | 8.04 | 8.04 | 8.04 |
| 0.25 | 9.82 | 10.10 | 9.60 | 10.10 | 10.10 |
| 0.30 | 12.05 | 12.23 | 11.48 | 12.23 | 12.23 |
| 0.35 | 14.26 | 14.44 | 13.42 | 14.44 | 14.44 |
| 0.40 | 16.70 | 16.68 | 15.46 | 16.70 | 16.70 |
| 0.45 | 19.14 | 19.00 | 17.58 | 19.14 | 19.14 |
| 0.50 | 21.73 | 21.18 | 19.70 | 21.73 | 21.73 |
| 0.55 | 24.11 | 23.27 | 21.71 | 24.11 | 24.11 |
| 0.60 | 26.39 | 25.46 | 23.67 | 26.39 | 26.39 |
| 0.65 | 28.53 | 27.67 | 25.58 | 28.53 | 28.53 |
| 0.70 | 30.79 | 29.96 | 27.34 | 30.79 | 30.79 |
| 0.75 | 32.86 | 32.12 | 29.30 | 32.86 | 32.86 |
| 0.80 | 35.04 | 34.31 | 31.18 | 35.04 | 35.04 |
| 0.85 | 37.38 | 36.40 | 33.01 | 37.38 | 37.38 |
| 0.90 | 39.52 | 38.41 | 34.96 | 39.52 | 39.52 |
| 0.95 | 41.62 | 40.28 | 37.01 | 41.62 | 41.62 |
| 1.00 | 43.60 | 42.27 | 38.69 | 43.60 | 43.60 |

Tier selection uses the same rule as `L-061` (largest grid `λ` with `envelope <= DD_budget`; growth capped at `1.0`). `CAGR` and `MaxDD` are medians over the `400` paths at the `252d` block.

| Tier | Budget | `λ` | `P80 63/126/252` (worst) | Pre-tax CAGR / MaxDD | `NONE` CAGR / MaxDD | `CN` CAGR / MaxDD | BM `λ` (worst) | BM pre CAGR | BM `NONE` | BM `CN` | `CN` gap (`252d`) |
| --- | ---: | ---: | --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| `CAPITAL_PRESERVATION` | 15% | 0.35 | 14.26 / 14.44 / 13.42 (14.44) | +5.08% / -10.74% | +4.28% / -11.14% | +4.15% / -11.18% | 0.15 (11.65) | +3.57% | +2.75% | +2.94% | +1.21 pp |
| `BALANCED_COMPOUNDING` | 30% | 0.65 | 28.53 / 27.67 / 25.58 (28.53) | +7.57% / -20.42% | +6.87% / -20.90% | +6.02% / -21.11% | 0.35 (28.72) | +5.43% | +4.74% | +4.25% | +1.77 pp |
| `GROWTH_COMPOUNDING` | 50% | 1.00 | 43.60 / 42.27 / 38.69 (43.60) | +10.18% / -31.95% | +9.65% / -32.22% | +8.00% / -32.75% | 0.65 (49.34) | +7.89% | +7.43% | +6.05% | +1.95 pp |

The `27`-year panel selects lower `λ` than the `L-061` real window in the two lower tiers (`0.35` vs `0.45`, `0.65` vs `0.90`) and the same `1.00` in growth, which is the expected direction once the dot-com and global-financial-crisis drawdowns enter the sample. The `L-062` curve is also above `L-061` at a given `λ`, so it binds all three tiers.

**Final per-tier `λ` = min(`L-061`, `L-062`):** `CAPITAL_PRESERVATION 0.35`, `BALANCED_COMPOUNDING 0.65`, `GROWTH_COMPOUNDING 1.00`. The `252d` `P80` at those final `λ` is `13.42%` / `25.58%` / `38.69%`; the worst-of-three envelope is `14.44%` / `28.53%` / `43.60%`. These values remain pending the `V2-S0` freeze (E3) and are not written into `v2_policy_v1.json`.

Red flag: the balanced tier's `CN` after-tax annualised return is `+1.77 pp` ahead of its risk-matched benchmark at `252d` (`+1.01 pp` at `63d`, `+1.27 pp` at `126d`), inside the `3 pp` bar; no issue comment is drafted. All three tiers are ahead on this panel, unlike the `L-061` growth-tier gap.

Limitations: the tax presets reuse the `L-061` trailing five-year dividend-yield vector unchanged, so the proxy years apply `SCHD`'s current yield rather than `SPY`'s historical one, which makes those tax columns conservative; `λ` is calibrated pre-tax and is unaffected. The panel is spliced, not observed: the `27`-year record is a stress sample for drawdown shape, not evidence that `SCHD` or the other pre-inception sleeves existed.

Machine-readable curve: `~/workspace/quant-s2/v2-data/checks/l062_lambda_curve.csv` and `l062_benchmark_curve.csv` (outside Git). Full `L-062` JSON incl. per-block tax columns and the splice audit: `l062_calibration.json`.
### 5.4 `R1-H3` dual-momentum robustness and real-ETF window

The frozen pre-registration is versioned at [r1-research-preregistration.md](r1-research-preregistration.md), the copy of record for this batch. `R1-H3` is a health check on the bucket-A dual-momentum rule at the core of `Regime_SPYSMA200_Mod135`, not a new candidate. It perturbs the momentum lookbacks, the five-asset pool and the slot count, and reports worst and median results. The baseline row is **bucket A only** (no `SCHD` bucket-B sleeve); the full `Regime_SPYSMA200_Mod135` with bucket B was evaluated in `L-059` and is the comparator, not a counted H3 variant. The `12` perturbation variants each add `1` to `K_trials`, from `136` to `148` (H3 has no gate-4 neighbouring-parameter checks). Data version reference `R1-DATA-20261202` (sanitized identifier; exact dataset/manifest digests and raw vendor payloads stay in protected provenance storage outside Git).

Correction (`2026-12-02`): the first run started the whole-share path at the first close, so entry cost and the first open-to-close return were omitted from CAGR, drawdown and the bootstrap. Every first-run H3 value is **INVALID (initial-capital path defect)**; the earlier rerun recorded here was **superseded** by the final engine (`QuantPlatformKit#843`). Final numbers come from sanitized result reference `R1-H3-RESULT-FINAL` on `R1-DATA-20261202` (exact artifact SHA-256 digests are retained in protected provenance storage per repository content boundaries).

| Variant | Old OOS pre / CN (INVALID) | Final OOS pre / CN |
| --- | ---: | ---: |
| `baseline (bucket A)` | `+15.35%` / `-28.03%` / `+11.83%` / `-31.37%` | `+15.28%` / `-28.05%` / `+11.76%` / `-31.38%` |
| `H3a-lookback-3-6-12` | `+15.71%` / `-28.04%` / `+12.12%` / `-31.38%` | `+15.64%` / `-28.05%` / `+12.05%` / `-31.40%` |
| `H3a-lookback-1-3-6` | `+15.26%` / `-26.45%` / `+11.76%` / `-29.62%` | `+15.20%` / `-26.46%` / `+11.70%` / `-29.64%` |
| `H3a-lookback-6-12` | `+15.26%` / `-28.04%` / `+11.75%` / `-31.32%` | `+15.19%` / `-28.05%` / `+11.68%` / `-31.33%` |
| `H3b-drop-QQQ` | `+15.04%` / `-27.82%` / `+11.53%` / `-31.26%` | `+14.97%` / `-27.83%` / `+11.47%` / `-31.25%` |
| `H3b-drop-SPY` | `+15.79%` / `-28.67%` / `+12.18%` / `-32.10%` | `+15.72%` / `-28.67%` / `+12.13%` / `-32.10%` |
| `H3b-drop-XLK` | `+15.46%` / `-27.90%` / `+11.91%` / `-31.24%` | `+15.39%` / `-27.92%` / `+11.85%` / `-31.24%` |
| `H3b-drop-IEF` | `+16.04%` / `-28.04%` / `+12.38%` / `-31.39%` | `+15.97%` / `-28.04%` / `+12.31%` / `-31.40%` |
| `H3b-drop-GLD` | `+15.28%` / `-28.48%` / `+11.72%` / `-31.80%` | `+15.21%` / `-28.50%` / `+11.65%` / `-31.84%` |
| `H3b-add-EFA` | `+15.43%` / `-28.04%` / `+11.94%` / `-31.19%` | `+15.38%` / `-28.04%` / `+11.87%` / `-31.19%` |
| `H3b-add-TLT` | `+14.91%` / `-28.06%` / `+11.45%` / `-31.37%` | `+14.87%` / `-28.07%` / `+11.41%` / `-31.38%` |
| `H3c-top1` | `+14.10%` / `-27.69%` / `+10.79%` / `-31.03%` | `+14.04%` / `-27.69%` / `+10.73%` / `-31.03%` |
| `H3c-top3` | `+15.64%` / `-28.22%` / `+12.05%` / `-31.59%` | `+15.57%` / `-28.22%` / `+11.99%` / `-31.59%` |

Final execution follows §1 of the frozen pre-registration: month-end close signal, `t+1` open, `15 bps` one-way, whole shares, no leverage, exposure `<= 1.0`; pre-tax and the public `NONE`/`CN` presets; dividends via trailing five-year yields and annual capital-gains realisation. The risk-matched comparator is passive `QQQ + SHY` at the `L-062` balanced benchmark `λ = 0.35`; V2 balanced is `λ = 0.65` on A+B with `SCHD` at `30%`.

The pre-registered design window is `1999-01-01`–`2014-12-31`, but the first executable signal is `2000-03-31`: the rule needs a full `12`-month momentum window, `QQQ` starts `1999-03-10`, so the thirteenth monthly close is `2000-03-31` and the first `t+1` execution is `2000-04-03`. The `1999` calendar year has no complete window; design results start at first execution. The `2015-01-01`–`2026-11-27` window is the pre-registered OOS record, but that history has already informed the `L-057`–`L-062` evaluations, so it is not a fresh holdout. The real-ETF-only window is `2007-01-03`–`2026-11-27`, when all bucket-A holdings are real ETFs (`QLD` from `2006-06-22`, `GLD` from `2004-11-18`); the V2 balanced comparator is real-only from `2011-10-21`, when `SCHD` starts.

| Variant | Design pre CAGR / MaxDD | OOS pre CAGR / MaxDD | OOS `NONE` CAGR / MaxDD | OOS `CN` CAGR / MaxDD | Real-only pre CAGR / MaxDD | Real-only `CN` CAGR / MaxDD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline (bucket A)` | `+8.24%` / `-39.12%` | `+15.28%` / `-28.05%` | `+15.07%` / `-28.32%` | `+11.76%` / `-31.38%` | `+14.88%` / `-28.08%` | `+11.60%` / `-31.42%` |
| `H3a-lookback-3-6-12` | `+8.40%` / `-39.12%` | `+15.64%` / `-28.05%` | `+15.43%` / `-28.31%` | `+12.05%` / `-31.40%` | `+15.12%` / `-28.09%` | `+11.83%` / `-31.41%` |
| `H3a-lookback-1-3-6` | `+8.41%` / `-40.20%` | `+15.20%` / `-26.46%` | `+14.98%` / `-26.72%` | `+11.70%` / `-29.64%` | `+14.96%` / `-26.49%` | `+11.68%` / `-29.69%` |
| `H3a-lookback-6-12` | `+8.28%` / `-39.12%` | `+15.19%` / `-28.05%` | `+14.97%` / `-28.32%` | `+11.68%` / `-31.33%` | `+14.95%` / `-28.09%` | `+11.68%` / `-31.38%` |
| `H3b-drop-QQQ` | `+8.56%` / `-39.03%` | `+14.97%` / `-27.83%` | `+14.73%` / `-28.08%` | `+11.47%` / `-31.25%` | `+14.96%` / `-27.87%` | `+11.69%` / `-31.31%` |
| `H3b-drop-SPY` | `+7.96%` / `-39.12%` | `+15.72%` / `-28.67%` | `+15.50%` / `-28.95%` | `+12.13%` / `-32.10%` | `+15.10%` / `-28.73%` | `+11.78%` / `-32.12%` |
| `H3b-drop-XLK` | `+8.27%` / `-39.37%` | `+15.39%` / `-27.92%` | `+15.15%` / `-28.19%` | `+11.85%` / `-31.24%` | `+15.00%` / `-27.95%` | `+11.69%` / `-31.28%` |
| `H3b-drop-IEF` | `+8.64%` / `-39.08%` | `+15.97%` / `-28.04%` | `+15.75%` / `-28.31%` | `+12.31%` / `-31.40%` | `+15.48%` / `-28.09%` | `+12.08%` / `-31.42%` |
| `H3b-drop-GLD` | `+7.98%` / `-39.12%` | `+15.21%` / `-28.50%` | `+14.95%` / `-28.81%` | `+11.65%` / `-31.84%` | `+14.81%` / `-28.55%` | `+11.52%` / `-31.87%` |
| `H3b-add-EFA` | `+8.58%` / `-39.12%` | `+15.38%` / `-28.04%` | `+15.15%` / `-28.31%` | `+11.87%` / `-31.19%` | `+14.86%` / `-28.09%` | `+11.60%` / `-31.26%` |
| `H3b-add-TLT` | `+8.51%` / `-39.12%` | `+14.87%` / `-28.07%` | `+14.65%` / `-28.32%` | `+11.41%` / `-31.38%` | `+14.86%` / `-28.09%` | `+11.63%` / `-31.42%` |
| `H3c-top1` | `+8.97%` / `-39.57%` | `+14.04%` / `-27.69%` | `+13.84%` / `-27.90%` | `+10.73%` / `-31.03%` | `+14.63%` / `-27.73%` | `+11.45%` / `-31.05%` |
| `H3c-top3` | `+8.33%` / `-39.16%` | `+15.57%` / `-28.22%` | `+15.32%` / `-28.49%` | `+11.99%` / `-31.59%` | `+15.22%` / `-28.25%` | `+11.87%` / `-31.65%` |
| `QQQ + SHY λ=0.35` | `+2.51%` / `-37.35%` | `+7.33%` / `-16.19%` | `+6.63%` / `-16.72%` | `+5.79%` / `-17.32%` | `+6.88%` / `-17.97%` | `+5.40%` / `-19.46%` |
| `V2 balanced λ=0.65` | `+5.79%` / `-24.34%` | `+10.22%` / `-17.36%` | `+9.54%` / `-17.83%` | `+8.00%` / `-19.83%` | `+10.50%` / `-17.42%` | `+8.33%` / `-19.81%` |

Final OOS ranges across the `12` perturbed variants: pre-tax CAGR `14.04%`–`15.97%` (median `15.29%`), MaxDD `-26.46%`–`-28.67%` (median `-28.04%`); `CN` after-tax CAGR `10.73%`–`12.31%` (median `11.77%`). Design-period pre-tax CAGR is `7.95%`–`8.98%` and MaxDD `-39.03%`–`-40.17%`.

Gates: DSR `0.995385` (bar `> 0.95`, pass) uses the `13` evaluated series including the baseline and `K_trials = 148`. CSCV `PBO = 0.414530` (bar `< 0.20`). H3 produces no candidate, so the PBO figure is not an admission failure; its reading is fixed below.

Reading, as approved: the rule is robust under perturbation (worst and median results above), and DSR `0.995385` passes. `PBO = 0.4145` reflects that the `12` variants are near-equivalent (CAGR range `1.9 pp`, MaxDD range `2.2 pp`), so picking the best variant would be overfitting; it does **not** show the baseline rule is overfit. No change to the V2 pool or parameters: "dropping `IEF`/`SPY` looks better" is not a basis for action.


### 5.5 `R1-H1` volatility-scaled bucket-A variants and STOP outcome

Correction (`2026-12-02`): the H1 values reported before the whole-share path fix are **INVALID (initial-capital path defect)** and are not recorded as results here. Final numbers come from the merged H1 engine (`QuantPlatformKit#845`) using sanitized result reference `R1-H1-RESULT-FINAL` on `R1-DATA-20261202` (exact artifact and dataset SHA-256 digests are retained in protected provenance storage per repository content boundaries).

H1a weights the four bucket-A sleeves by inverse `63`-day realised volatility; H1b/H1c target the bucket-A design-period volatility `16.48%` with `21`/`63`-day windows and cap `λ` at `1.0`. In every case the full portfolio adds the `SCHD` bucket-B sleeve at `30%`, residual exposure goes to `SHY`, and execution uses month-end signals, `t+1` open, `15 bps`, whole shares and the public `NONE`/`CN` tax presets. The comparator is `QQQ + SHY` at the `L-062` balanced benchmark `λ = 0.35`; V2 balanced is `λ = 0.65`. The design window is `2000-04-03`–`2014-12-31` (first executable signal), OOS `2015-01-01`–`2026-11-27`; the real-only column starts `2011-10-21`, when real `SCHD` begins, because every H1 portfolio carries the `30%` bucket-B sleeve.

| Variant | Design pre CAGR / MaxDD | OOS pre CAGR / MaxDD | OOS `NONE` CAGR / MaxDD | OOS `CN` CAGR / MaxDD | Real-only pre CAGR / MaxDD | 252d P80 (worst block) | CN excess vs benchmark (90% CI) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `H1a 63d inverse-vol sleeves` | `+7.28%` / `-24.93%` | `+12.43%` / `-17.00%` | `+11.88%` / `-17.39%` | `+9.78%` / `-19.97%` | `+12.57%` / `-17.00%` | `21.46%` | `+4.72 pp` (`+1.54`, `+7.88`) |
| `H1b 21d portfolio vol target` | `+7.17%` / `-38.13%` | `+12.18%` / `-21.54%` | `+11.59%` / `-21.96%` | `+9.50%` / `-24.78%` | `+13.05%` / `-21.56%` | `25.57%` | `+4.83 pp` (`+1.34`, `+8.30`) |
| `H1c 63d portfolio vol target` | `+7.04%` / `-38.09%` | `+11.87%` / `-21.46%` | `+11.29%` / `-21.84%` | `+9.26%` / `-24.69%` | `+12.90%` / `-21.49%` | `24.90%` | `+4.61 pp` (`+1.18`, `+7.90`) |
| `QQQ + SHY λ=0.35` | `+2.51%` / `-37.35%` | `+7.33%` / `-16.19%` | `+6.63%` / `-16.72%` | `+5.79%` / `-17.32%` | `+6.88%` / `-17.97%` | — | — |
| `V2 balanced λ=0.65` | `+5.79%` / `-24.34%` | `+10.22%` / `-17.36%` | `+9.54%` / `-17.83%` | `+8.00%` / `-19.83%` | `+9.65%` / `-17.43%` | — | — |

Gates:

| Gate | H1a | H1b | H1c |
| --- | --- | --- | --- |
| 1. OOS `abs(MaxDD) <= 30%` and `252d` P80 `<= 30%` | pass (`17.00%`, `21.46%`) | pass (`21.54%`, `25.57%`) | pass (`21.46%`, `24.90%`) |
| 2. CN excess `> 0` with `90%` CI lower `> 0` | pass (`+4.72 pp`, lower `+1.54`) | pass (`+4.83 pp`, lower `+1.34`) | pass (`+4.61 pp`, lower `+1.18`) |
| 3. DSR `> 0.95`; CSCV `PBO < 0.2` | **fail**: family DSR `0.993446`; family PBO `0.256566`; global DSR `UNCOMPUTABLE` | same family | same family |
| 4. Neighbouring parameters (H1a `42`/`126`; H1b `42`; H1c `42`/`126`) | pass (P80 `21.35%`–`21.59%`, lower `+1.36`–`+1.64`) | pass (P80 `24.58%`, lower `+1.10`) | pass (P80 `24.58%`–`26.27%`, lower `+0.50`) |

Global DSR is recorded as `UNCOMPUTABLE`: the gate is defined against the then-current `K_trials` (`155` after H1, including the `4` distinct deduplicated gate-4 neighbouring-parameter evaluations `R1-H1a-42d`, `R1-H1a-126d`, `R1-H1bc-42d`, `R1-H1c-126d`), but the ledger has no per-trial Sharpe for all historical trials, so the family figure cannot be presented as the global DSR. The family DSR (`0.993446`) and family PBO (`0.256566`) are shown separately and are not a substitute; updating `K_trials` from `151` to `155` does not change the H1 gate verdict (`NOT_ADOPTED`).

Outcome: **no H1 variant becomes a candidate**. H1a passes gates 1, 2 and 4 with the lowest OOS drawdown (`-17.00%`) and CN `+9.78%`, and is recorded as **V3 discussion material** for the annual architecture review; it does not enter bucket-D forward observation and does not change V2. H1b/H1c are not advanced; their design-period drawdowns (`-38.13%`/`-38.09%`) show the volatility target did not soften the 2000–02 stress. No V2 pool or parameter changes.


### 5.6 `R1-H4` cross-asset time-series momentum (TSMOM) and bucket-D overlay STOP outcome

`R1-H4` tests three pre-registered cross-asset TSMOM variants on `R1-DATA-20261202` (sanitized result reference `R1-H4-RESULT-FINAL`; exact dataset/manifest/result SHA-256 digests stay in protected provenance storage outside Git): `H4a` (12m TSMOM, 8 assets), `H4b` (equal-weight 1/3/6/12m TSMOM, 8 assets), and `H4c` (12m TSMOM, 11 assets adding `EWJ`/`EWY`/`INDA`). Execution uses month-end close signals, `t+1` open, `15 bps` one-way, whole shares, no leverage, and the public `NONE`/`CN` tax presets. The risk-matched comparator is passive `QQQ + SHY` at `λ = 0.35`, and V2 balanced is `λ = 0.65`.

Proxy limitation accepted for `H4c`: because the protected research panel has no MSCI single-country index series, pre-inception `EWY` uses `EFA` and pre-inception `INDA` uses `EEM` total return (recorded per date in the protected manifest). Real-only `H4c` starts `2012-02-06` (`INDA` launch), so the entire `2015-01-01`–`2026-11-27` OOS window uses 100% real ETFs; the coordinator accepts this pre-2012 proxy downgrade and records all three rows as `NOT_ADOPTED` (`K_trials` `155` → `158`).

| Variant | Design pre CAGR / MaxDD | OOS pre CAGR / MaxDD | OOS `NONE` CAGR / MaxDD | OOS `CN` CAGR / MaxDD | Real-only pre CAGR / MaxDD | 252d P80 (worst block) | CN excess vs benchmark (90% CI) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `H4a 12m TSMOM (8 assets)` | `+4.72%` / `-8.93%` | `+3.24%` / `-12.23%` | `+2.43%` / `-12.21%` | `+2.43%` / `-12.16%` | `+4.66%` / `-12.19%` | `15.24%` | `-3.61 pp` (`-6.21`, `-0.96`) |
| `H4b 1/3/6/12m avg (8 assets)` | `+4.51%` / `-8.87%` | `+3.16%` / `-8.71%` | `+2.35%` / `-10.20%` | `+2.38%` / `-9.58%` | `+4.35%` / `-8.66%` | `13.01%` | `-3.72 pp` (`-6.44`, `-1.07`) |
| `H4c 12m TSMOM (11 assets)` | `+4.05%` / `-10.41%` | `+3.57%` / `-11.50%` | `+2.75%` / `-11.66%` | `+2.68%` / `-11.52%` | `+3.36%` / `-11.50%` (from `2012-02-06`) | `15.41%` | `-3.33 pp` (`-6.00`, `-0.80`) |
| `QQQ + SHY λ=0.35` | — | `+7.33%` / `-16.19%` | `+6.63%` / `-16.72%` | `+5.79%` / `-17.32%` | — | — | — |
| `V2 balanced λ=0.65` | — | `+10.22%` / `-17.36%` | `+9.54%` / `-17.83%` | `+8.00%` / `-19.83%` | — | — | — |

Gates:

| Gate | H4a | H4b | H4c |
| --- | --- | --- | --- |
| 1. OOS `abs(MaxDD) <= 30%` and `252d` P80 `<= 30%` | pass (`12.23%`, `15.24%`) | pass (`8.71%`, `13.01%`) | pass (`11.50%`, `15.41%`) |
| 2. CN excess `> 0` with `90%` CI lower `> 0` | **fail** (`-3.61 pp`, upper `-0.96`) | **fail** (`-3.72 pp`, upper `-1.07`) | **fail** (`-3.33 pp`, upper `-0.80`) |
| 3. DSR `> 0.95`; CSCV `PBO < 0.2` | **fail** (DSR `0.9199`; PBO `0.9927`) | same family | same family |
| 4. Neighbouring parameters | not defined for H4 | — | — |

Bucket-D overlay report (on V2 balanced `λ = 0.65`, monthly rebalance, report-only without selecting a weight; `H4b` overlay rows were not generated in this batch and remain outstanding — `H4b` already fails gates 2 and 3 standalone):

| Overlay | OOS pre CAGR / MaxDD | OOS `CN` CAGR / MaxDD | Delta vs V2 balanced `CN` |
| --- | ---: | ---: | --- |
| `H4a 5%` | `+9.85%` / `-16.87%` | `+7.71%` / `-19.28%` | `-0.29 pp` return, `+0.55 pp` MaxDD relief |
| `H4a 10%` | `+9.50%` / `-16.42%` | `+7.42%` / `-18.76%` | `-0.58 pp` return, `+1.07 pp` MaxDD relief |
| `H4a 20%` | `+8.83%` / `-15.54%` | `+6.89%` / `-17.70%` | `-1.11 pp` return, `+2.13 pp` MaxDD relief |
| `H4c 5%` | `+9.87%` / `-16.86%` | `+7.71%` / `-19.22%` | `-0.29 pp` return, `+0.61 pp` MaxDD relief |
| `H4c 10%` | `+9.55%` / `-16.36%` | `+7.44%` / `-18.67%` | `-0.56 pp` return, `+1.16 pp` MaxDD relief |
| `H4c 20%` | `+8.88%` / `-15.49%` | `+6.92%` / `-17.65%` | `-1.08 pp` return, `+2.18 pp` MaxDD relief |

Outcome: **all three H4 variants are `NOT_ADOPTED`** and do not enter bucket-D forward observation. Standalone returns lag the risk-matched passive benchmark by `3.33`–`3.72 pp` after CN tax with `DSR = 0.9199` and `PBO = 0.9927`; for the reported `H4a` and `H4c` bucket-D overlays, they drag V2 balanced CN return by `0.29`–`1.11 pp` for modest drawdown relief (`H4b` overlay rows were not run). No V2 pool or parameter changes.


## 6. What is and is not a trial

- **A trial:** a hypothesis test or a parameter-set evaluation whose outcome could change a verdict, a recommendation or a constant, and that is run on history overlapping a sample already used.
- **Not a trial:** a reproduction check of a recorded target (such as the baseline replays), a data-integrity check, a determinism check, a unit test, and descriptive statistics fixed by rule (such as the stress-window dates in [pilot-preregistration.md](pilot-preregistration.md) §6). Where a case is doubtful, it is entered as a trial.

## 7. Related trial records in the strategy repository (not counted)

The `UsEquityStrategies` repository carries its own trial records. They are **not** part of the contract's seed and are **not** included in `K_trials` here; they are listed so that the coordinator can decide whether any of them belongs in the denominator.

| Record (in `UsEquityStrategies` at the commit pinned in [frozen-baselines.md](frozen-baselines.md)) | What it says |
| --- | --- |
| `docs/research/kelly_trial_ledger.json` | Data-free ledger of pre-registered Kelly sizing studies on one development sample; `cumulative_sizing_trials = 48`. |
| `docs/research/trial_registry/r_math_04.json` and its `README.md` | A read-only projection of seven local stores: nine distinct trial identities (`4` success, `2` rejected, `2` aborted, `1` started), `18` ledgers. The record states that these numbers are local inventory, must not be added to the Kelly `48`, and that the cumulative family is not frozen (`status = NEED_USER`). |
| `docs/research/tqqq-sma-trial-journal.md` | A twelve-slot `SMA`-window and cost journal for a frozen `TQQQ` `SMA` study; the entrypoint is synthetic-only and no historical attempts are backfilled. |
| `docs/research/soxl-derisk-only-202610-forward-preregistration.md` | A pre-registered `20`-session forward observation, collection not activated; historical backtests ending `2026-08-25` are marked reference only and contaminated. |

Whether these overlap the `Y2` sample, whether they are independent of `L-001` to `L-062`, `R1-H3`, `R1-H1` and `R1-H4`, and whether the Kelly `48` belongs in `K_trials` are open questions for the coordinator and, for the denominator, the owner. Until decided, `K_trials = 158` (`23` historical `Y3` seed entries + `18` exploratory registry entries across `L-024`–`L-026` + `28` `PILOT` entries across `L-027`–`L-054` + `16` `BREADTH` screening entries in `L-055` + `12` `BREADTH` allocation/rebalance entries in `L-056` + `18` `V2` DCA/regime evaluations in `L-057` + `12` plateau/bootstrap checks in `L-058` + `6` audited `t+1` clean re-validation strategies in `L-059` + `1` bucket-B selection in `L-060` + `1` `λ` calibration in `L-061` + `1` supplementary `λ` calibration in `L-062` + `12` `R1-H3` robustness variants + `3` `R1-H1` primary volatility variants + `4` deduplicated `R1-H1` gate-4 neighbouring-parameter evaluations + `3` `R1-H4` cross-asset TSMOM variants) is a running floor and any `DSR` computed from it carries that caveat.

## Sources

- `PART-B.md` §2.3 (`B5`; items 13 and 16), §2.6 item 3 ("Count the trials"), and the `[I36:n]` lines it cites, in `~/workspace/quant-s2/fable-roadmap/` and `~/workspace/quant-s2/closeout/issue36-body-old.md`: line `44`–`54` (`SOXL` exploration, `SRC-PR-1`, unique run), line `193` (do not rerun), line `200` (tally), line `237` (`b5-rebaseline-r2`). `PART-C.md` §3.3 (item 12 split, `B5` stays closed), §3.4 Phase 2 scope item 5, §4.5.
- Supplementary repository metadata, read-only (`gh run view`, `gh pr view`) for the `SOXL` exploration: workflow run `SRC-RUN-1` (locator in the protected identity manifest), conclusion `success`, created `2026-11-08T21:19:36Z`; pull request `SRC-PR-1` merged `2026-11-08T21:18:56Z`. These dates are not in `PART-B.md` or `PART-C.md`; they are added here from the repository's own records and are marked as such.
- [definitions-contract.md](definitions-contract.md) §5.1; [rebase-register.md](rebase-register.md) (historical tally and Table C).
- [dataset.md](dataset.md) §4 (protected per-file entry references; the data files stay under `~/workspace/quant-s2/yardstick/y2/`).
