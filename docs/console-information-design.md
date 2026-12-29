# Strategy Switch Console Information Design

This document defines the information architecture, display boundaries, and design rules for the operations console. All existing account permissions, strategy gates, and confirmation flows remain unchanged, with no new services, dependencies, or charges.

## Frontend design rules

Only two frontend design requirements are mandatory for all plans and implementations:

1. **English UI:** English is the only language; the console has no language switch.
2. **Light and dark mode:** every screen works in both.

All other visual choices (layout, colour, shadows, gradients, borders, radius, grids, charts, components, and token usage) are flexible. Hardcoded colours are reported only as warnings by `npm run check:style-guards` in `web/strategy-switch-console/frontend`, which never blocks.

Blocking design checks cover only the two mandatory requirements: `tests/console_desk_shell_validation.mjs` for English-only copy, and `tests/console_tokens_css_validation.mjs` for light and dark colour tokens and their contrast. The latter also requires `tokens.css` to remain the only stylesheet declaring `:root` tokens and every `var()` in it to resolve.

The flat design specification adopted on 2026-11-01 was revoked on 2026-11-02 and no longer applies; existing pages do not need migration.

## IBKR account naming

Authenticated surfaces display an IBKR account by its validated `account_selector` (native IBKR account ID: `U` plus digits for live, `DU` plus digits for paper). When missing or invalid, the UI displays "Account ID unavailable" instead of substituting a strategy name, `key`, `label`, or `target_name`. Platform and strategy remain separate fields. Stop confirmation requires entering that account ID and blocks if unavailable. `account_alias` remains the technical key for requests, selection, grouping, and history.

## One page, four areas

The console is a single page for one owner who does not need to know the technical side. The address hash (`#/desk/<area>`) names the area, so the browser's back button works and every area can be linked. Older links (`?page=`, `?drawer=`) open the matching place.

| Area | Question it answers | Content |
| --- | --- | --- |
| Overview | Is everything in order, and how is it going? | One sentence with the state, things to do with their action, the return since the start against four indexes, where the money is, how far it is below the highest value, the next dates, and the pause and stop controls |
| Accounts | Where is the money? | The total and every account with a bar on one scale; practice accounts in a separate block; per account the trading mode, facts and cash flows |
| Settings | How much may it fall? | The bearable loss in money, the parts of the portfolio, connections and their renewal, messages, display, sign out |
| Activity | What did the system do? | A dated list of runs, bookings, manual trades and messages; the next run and data status under it |

Rules for the content:

- The first sentence is the most serious state that holds; the order is in `home/headlineModel.ts`. "Running" and "Nothing for you to do" never appear while a stop is unconfirmed, a read failed or a decision is open.
- Accounts, platforms, currencies, funds and the base currency come from the API. The page has no list of its own and shows an unknown platform like any other.
- PAPER never enters the total and is always called practice money.
- A missing value is named as missing with its reason. It is never zero, and an unread source is never reported as "nothing to do" or "normal". An amount without a reported split says so.
- The system computes what it can. A setting asks only for what it cannot know and shows the consequence in money. Strategy names, ratios and technical identifiers sit behind one "Details" level.
- A to-do says in plain words what is wrong and what to do. An unknown code gets a general sentence and appears only under "Details".
- A control exists only when a write route exists. Without a route the current value is shown read-only, or as not reported.
- The trading mode, loss tier, pause, resume and stop keep their own permissions and confirmations. "Stop trading" in the bar only leads to the controls.
- Reading, hiding amounts and refreshing never write.

## Layout and copy

- Phone: the four areas sit in one row under the bar, then the state in one sentence, then the picture. Desktop: the areas sit in the bar.
- Large type and thin lines carry the page. There are no cards, shadows or rounded corners; lines separate rows only.
- No horizontal scroll at 320 px. Touch targets are at least 44 px; focus is visible and every action works with the keyboard.
- The fills of a money bar differ in tone and pattern and are always named; a colour never carries the meaning alone.
- Loading, empty, partial, stale and failed states have their own text, and a retry where one helps.
- Say a thing once, in a full sentence, without metaphors, slogans or decorative labels.
- Colours come from `src/app/tokens.css`; copy comes from `src/desk/i18n`. Nothing is loaded from another host.

## Interaction and verification

Check the four areas at 320, 390 and 1440 px in light and dark: first load, slow load, failed read with retry, an unconfirmed stop, something to do, hidden amounts, long account names, a missing account, old data, no history yet, one close, practice before real money, every loss level, each drawer, and the keyboard alone. `npm run dev:synthetic` in the frontend folder serves these states with made-up data. Submission tests run against synthetic fixtures and never trigger live trading. Live checks are read-only.

## KV usage and heartbeat audit

Each runtime target heartbeat still writes the full latest snapshot, including source and readback timestamps; quota is not saved by skipping refreshes or extending TTLs. When only timestamps advance and normalized state is unchanged, the optional rolling audit list skips duplicate sync entries. First sync, enable/disable or strategy changes, runtime errors and recoveries, stale readback recoveries, and scheduler readback changes still append audit entries. Manual operator actions and other audit types are unaffected.

This reduces unchanged single-heartbeat syncs from two KV writes to one (e.g., from 480 to 240 writes/day across 10 hourly targets on this path, without estimating total Cloudflare account usage). Actual quota alerts must be read from Cloudflare account metrics rather than test counts.

Cloudflare free KV quotas are 100,000 reads and 1,000 writes, deletes, and lists per day (resetting at 08:00 Beijing time); check trigger categories and eliminate duplicates before considering plan upgrades. See [Cloudflare KV Pricing](https://developers.cloudflare.com/kv/platform/pricing/).

## Acceptance contracts (UI-01 to UI-05, DATA-01, DATA-02)

The sections below define acceptance contracts and boundaries; they do not claim all downstream capabilities are live.

### Strategy names vs. technical identity (UI-01)

- Human-readable primary names belong in the display-name map read by `strategyDisplayName` (English labels); technical profiles/keys, immutable candidate IDs, artifact paths, and evidence digests stay immutable.
- Display names summarize instrument and approach; candidate version, source revision, parameter/config hash, role, execution lane, and evidence timestamp are displayed separately, with full technical identity placed in collapsed details. Duplicate display names must remain disambiguated while preserving access to older records.
- `candidate`, `challenger`, and `champion` are research/adoption roles; `research`, `shadow`, `paper`, and `live` are evidence or execution lanes. Selectability, saved config, and observed execution are independent facts.
- SOXL V7 is a frozen source-correctness candidate retaining a 3% cash reserve and V6 pre-registered parameters (`v7` does not imply repeated AI tuning rounds). AI authorship cannot be inferred from version numbers or `ai_extensions=disabled`.
- R5/R6 research tracks, signal candidates, strategy source revisions, and parameter config hashes are distinct identifiers; R6 retains the V7 signal under an independent single-source study/input/evaluation identity and does not inherit dual-source P1/P3 evidence.

### UI-01 display mapping and release notes

`platform-config.json` remains the single source of truth for catalog labels through the existing generator. Recalculating catalog `content_sha256` reflects label regeneration, not a frozen strategy config hash.

| Stable profile / key (unchanged) | English display name |
| --- | --- |
| `tqqq_growth_income` | NASDAQ Growth Income |
| `soxl_soxx_trend_income` | Semiconductor Trend Income |
| `soxl_soxx_core_only_p2_v7_longterm_compounding_cash_reserve` | SOXL/SOXX Core Compounding (Cash Reserve) |
| `nasdaq_sp500_smart_dca` | NASDAQ/S&P 500 DCA |
| `ibit_smart_dca` | IBIT Bitcoin DCA |
| `global_etf_rotation` | Global ETF Rotation |
| `russell_top50_leader_rotation` | Russell Top50 Leaders |
| `tecl_xlk_trend_income` | TECL/XLK Trend Income |
| `us_equity_combo` | US Core Income Combo |
| `us_equity_combo_core` | US Core Combo |
| `us_equity_combo_leveraged` | US Alpha Combo |
| `cn_industry_etf_rotation` | CN Industry ETF Rotation |
| `cn_industry_etf_rotation_aggressive` | CN ETF Rotation |
| `cn_index_etf_tactical_rotation` | CN Index ETF Tactical Rotation |
| `cn_chinext_tactical_rotation` | CN ChiNext Tactical Rotation |
| `cn_chinext_growth_momentum_quality` | CN ChiNext Growth Momentum Quality |
| `cn_dividend_quality_snapshot` | CN Dividend Quality |
| `cn_chinext_growth_momentum_quality_snapshot` | CN ChiNext Growth Quality Snapshot |
| `cn_star_growth_momentum_quality` | CN STAR Growth Momentum Quality |
| `cn_equity_combo` | CN Alpha Combo |

Because release gates do not overwrite private strategy catalogs on label-only edits, the frontend normalizes those four exact IDs from the generated asset without altering private catalog versions, parameters, or runtime adoption. Unknown IDs and other private labels stay untouched.

All 27 catalog profiles omit actual strategy source revision, research role, and observed execution lane, displaying "Unknown". Only V7's catalog `research_candidate_identity` supplies an immutable candidate ID and config digest `<frozen-config-sha256-v7>`; `lifecycle_stage`, `allowed_execution_modes`, account environment, enablement, and display names never backfill missing identity fields.

Current account config, strategy selection/drafts, decision details, and application cards share a unified display helper with full technical identity collapsed by default. Ticket, candidate, and application records read their own fields without patching gaps from today's catalog, and ticket creation timestamps are not evidence timestamps.

#### Frozen research version index (STRAT-01)

The mapping below documents fixed research source and candidate configs only; it does not attest deployment, adoption, or runtime status. The UI displays "Frozen research version" only when both candidate ID and config digest match exactly; missing source revisions remain Unknown.

| Immutable candidate ID | Chinese / English display name | Version | Frozen UES revision | Frozen config SHA-256 |
| --- | --- | --- | --- | --- |
| `soxl_soxx_core_only_p2_v7_longterm_compounding_cash_reserve` | SOXL/SOXX Core Compounding (Cash Reserve) | V7 | `<pinned-commit-sha>` | `<frozen-config-sha256-v7>` |
| `tqqq_core_only_p2_v5` | TQQQ Core Trend | V5 | `<pinned-commit-sha>` | `<frozen-config-sha256-v5>` |
| `tqqq_core_only_p2_v9_benchmark_drawdown_guard` | TQQQ Benchmark Drawdown Guard | V9 | `<pinned-commit-sha>` | `<frozen-config-sha256-v9>` |

V7 pins QPK revision `<pinned-commit-sha>`, and V5 pins `<pinned-commit-sha>`; V9 has no independent QPK pin in this index. V7's 3% figure reflects the frozen strategy's cash-reserve contract rather than live account cash readback.

R6 carries study ID `soxl_v7_twelve_basic_split_close_development_v1` and input contract `qsl.soxl-v7-twelve-single-source-r6-input.v1`. It shares the V7 signal and config under an independent single-source development evaluation identity and never inherits dual-source P1/P3 or forms champion, paper, shadow, or live conclusions.

Frozen sources (UESP `<pinned-commit-sha>`): [SOXL V7 config](https://github.com/QuantStrategyLab/UsEquitySnapshotPipelines/blob/<pinned-commit-sha>/config/soxl_soxx_core_only_p2_v7_longterm_compounding_cash_reserve.json), [TQQQ V5 config](https://github.com/QuantStrategyLab/UsEquitySnapshotPipelines/blob/<pinned-commit-sha>/config/tqqq_core_only_p2_v5.json), [TQQQ V9 config](https://github.com/QuantStrategyLab/UsEquitySnapshotPipelines/blob/<pinned-commit-sha>/config/tqqq_core_only_p2_v9_benchmark_drawdown_guard.json), [R6 study contract](https://github.com/QuantStrategyLab/UsEquitySnapshotPipelines/blob/<pinned-commit-sha>/docs/soxl_v7_r6_twelve_single_source.md).

#### Release and verification scope

Offline verification covered 12 validation suites (bilingual naming, duplicate names, legacy private labels, unknown/mismatched identities, V7/R6 axis separation, immutable request IDs, React SSR, and overview/account regressions). A limited authenticated production check confirmed the referenced asset path and one decision's collapsed identity fields; direct asset fetch returned `net::ERR_BLOCKED_BY_CLIENT`, so full online hash verification, all four renamed labels, language switching, mobile layout, a live V7 cash-reserve record, and historical research UI remain unverified and UI-01/STRAT-01 remain open.

### Platform capabilities, account entity, and trading markets (UI-02)

Entity jurisdiction, account environment, trading market, currency, trading calendar, and execution capability are represented independently. LongBridge HK accounts support US equity strategies. Account region does not determine trading permissions.

Selectable parameters come from the verified intersection of platform, real account permissions, strategy domain, instrument, and execution lane. Per-account capability sources, observation timestamps, and gaps are recorded individually; unknown permissions stay pending confirmation. Lot sizing, fractional/notional rules, paper/live availability, and calendar differences must be verified explicitly.

### Config save vs. actual adoption (UI-03)

Standard account settings saves create drafts and risk preferences only (`apply_strategy=false`, `activation=false`, `adopted=false`). An isolated profile-only confirmation path does not attest that routine settings saves apply to live runtimes. Subsequent validation follows authorized save, confirmation, runtime readback, and cycle checks without triggering live orders.

### 90-day records and history coverage (UI-04, UI-05)

The date picker currently covers the last 90 US Eastern business days, while `runtime_daily_contract.js` currently binds only one LongBridge paper/Russell target rather than proving 90-day producer retention across all accounts. Future coverage manifests must list each target's producer, account binding, market calendar, first/last record, retention policy, and gaps. `not_due`, HTTP 200, heartbeat presence, and clickable date buttons do not prove completed business cycles.

Normal no-order runs, dry-run previews, submitted/pending/filled orders, and failures are displayed distinctly; unknowns are never rendered green. Switching targets never reuses another account's cycle records and uses the applicable business-day calendar.

Account equity history currently retains up to 366 days while charts offer 3/5/10-year ranges, requiring explicit first-sample and truncation indicators with no fabricated backfill. Verification covers failed refreshes, same-timestamp retries, stale responses, unmount cleanup, currency/account switching, and gap notices.

### Qualified returns and four benchmarks (DATA-01, DATA-02)

Equity and cash snapshots are not returns. Returns are displayed only after verifying account, currency, source, period, calculation method, fees/external flows, and coverage. Broker-reported account interval TWR is not automatically a strategy return, and monthly TWR remains an interval observation rather than fabricated daily series. Missing values are never zero-filled or patched from research CSVs.

The four legend series (S&P 500, Nasdaq, Dow Jones, Russell) require explicit index/series IDs, price vs. total-return methodology, source licensing, currency, window alignment, and comparability; embedded FRED price iframes do not constitute account comparisons, and price indexes are never silently mixed with total-return series.
