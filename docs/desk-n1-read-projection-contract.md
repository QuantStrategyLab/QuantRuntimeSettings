# Desk N1 read projection contract (five areas, v2)

Status: approved design delta v1 for the N1 read-only adaptation of five Desk
areas, recorded here as the repository copy of that delta. The v1 Desk API
contract it overrides is frozen byte-identically in
[`desk-api-contract-v1-frozen.md`](desk-api-contract-v1-frozen.md). Only the
five routes below are affected; every v1 schema, fixture, global `Mode`/`Read`
definition and existing `/api/...` route keeps its behaviour.

## 1. Scope and compatibility

- Five new GET routes, each answering a new `qsl.desk.{ribbon,overview,accounts,switch_strategies,performance}.v2`
  payload. These routes did not exist before, so no served API changes shape.
- Compatibility of the shared runtime-daily reader (`todaySummary`): without
  the `schedule` opt-in its default output shape is unchanged and carries no
  `schedule` key. Its values are not frozen: the approved completeness
  correction (a row is complete only when the reader's `read_summary` says so)
  and the chronological correction (the oldest observation is the earliest
  instant, not the first string) intentionally change values that were wrong
  before. The same holds for the Desk projections' chronological instant picks.
- Schemas: `schemas/desk/n1-*.json` (unique `$id` each; `n1-common.json` is a
  shared helper, not a response). Golden fixtures:
  `tests/fixtures/desk/n1-<area>.<ok|degraded|partial|empty>.json`.
- Frontend: `src/desk/contract/n1.ts` (local N1 types) and `src/desk/api/n1.ts`
  (strict v2 guards plus v1 mock normalisation). Live accepts strict v2 only; a
  v1 live body is a contract mismatch. A v1 fixture is normalised to N1 only
  under `source=mock`, and the page keeps its fixture label.
- The global `Mode = dry_run|paper|live` and the v1 `Read` stay unchanged.

## 2. N1 Read and coverage

`N1Read<T>` is a closed object:

| status | required keys | notes |
| --- | --- | --- |
| `known` | `value`, `observed_at` (UTC `Z`), `coverage` | coverage state `complete` or `verified_empty` |
| `stale` | `value`, `observed_at`, `age_seconds` ≥ 0, `coverage` | shown greyed with its age; never promoted to known |
| `partial` | `value`, `observed_at`, `coverage` | coverage state `partial`; `value` is the verified subset, unknown count members are `null`, never 0 |
| `unknown` | `reason`, `coverage`; optional `observed_at` (null) | carries **no** `value` key |

`coverage = {state: complete|partial|unavailable|verified_empty, included, total|null, reasons[]}`.
`included`/`total` count evidenced sources or identities; an unknown total is
`null`, never a guessed account count.

Reasons: the v1 `ReadReason` set (`never_read`, `read_failed`, `kv_daily_limit`,
`source_unavailable`, `identity_unverified`, `not_supported`) plus the local
`insufficient_history`, `coverage_incomplete`, `mixed_currency`,
`time_basis_unavailable`. Where a failed read below is described as
`read_failed`, exhausted KV get or list quotas use `kv_daily_limit` instead.

Verified empty: only when every required source was read successfully, the
identity/filter scope is explicit and zero rows were confirmed. A failed,
unsupported or unimplemented source never yields verified empty. A partial
list with `value: []` still shows incomplete coverage, never "no records".

The UI shows a full count only for known (or explicitly stale) reads. Partial
shows the verified subset with its coverage; `null` renders `?`. Unknown
renders `?` plus the reason. Real observation time comes from the source;
`generated_at` never refreshes stale data. A configuration snapshot read now
claims only that the configuration was read, never a runtime observation.

## 3. Time domains

- `generated_at` and every instant are ISO-8601 UTC `Z`. Offset inputs are
  normalised by their real instant; zone-less or invalid instants are rejected
  or become unknown.
- Every N1 success carries `time_basis: {view_timezone, source_domains:[{source_key, timezone}]}`.
  `source_key` is a fixed, non-sensitive source name. Rows with a business date
  carry `source_business_date` and `source_timezone`.
- Desk ribbon `date` is a **UTC day** (`date_basis: "utc_day"`); `?date=` must be
  a real calendar date not after today, otherwise 400.
- runtime-daily stays America/New_York; legacy performance and account daily
  history stay Asia/Shanghai. Business dates are not mechanically converted.
- Ribbon tape entries are placed by their stored instant. A UTC day overlaps at
  most two New York business days; only those stored records are read.
- Overview `runs_today` uses the runtime-daily New York business day and names
  it; a UTC-day run count is never divided by a New York schedule count.

## 4. Routes and sources

All routes: existing `deskAuth` allowed session, same-origin client,
`Cache-Control: no-store`; non-GET methods are refused through the existing
`DeskError` path. Exact path matching keeps the existing switch targets,
readbacks, credentials and alert-delivery routes intact.

### A. `GET /api/desk/switch/targets/{id}/strategies`

- Sources: saved account options, strategy profile catalog, supported-domain
  mapping. Unknown target: 404. The path id is decoded exactly once.
- `domain`: known only when exactly one supported domain is proven; none or
  several stay unknown (never "the first one").
- Rows keep profile/label/domain/allowed modes/lifecycle stage. `eligibility`
  (`eligible|no_live|blocked`) is known only where the configuration and catalog
  checks prove it, with a fixed `reason` code; otherwise unknown. Rows are not
  filtered; any unknown row makes the list partial.
- `catalog_revision` = `{kind: projection_fingerprint, algorithm: sha256, value}`:
  SHA-256 of canonical JSON (sorted keys, profiles sorted, modes de-duplicated
  and sorted, no timestamps/selectors/tokens/full config) over the source schema
  id, public target id/platform/domain, supported domains and the row
  projection. It is not a Git commit or runtime version and is unknown when the
  catalog read is incomplete.
- `switchable = {allowed: false, reason_code: "switch_not_connected"}`. All
  switch write routes keep their existing 409 boundary.

### B. `GET /api/desk/ribbon[?date=YYYY-MM-DD]`

- Sources: saved account options and stored runtime-daily records through the
  existing read-only `todaySummary` builder.
- `console_state.mode`: fixed unknown/not_supported (no single trusted global
  runtime mode source; promotion to `known` is deferred until UI and contract
  adoption land together). `gateways`: v1 Read unknown/not_supported, no probing.
- Control plane vs observation plane separation:
  - Account options may carry optional `observation_role` (`active`, `paused`,
    `snapshot_only`, `archived`) and boolean `snapshot_only`. Combining
    `observation_role: "active"` with `snapshot_only: true` is rejected
    fail-closed by both schema and normalizer validation. Targets resolved
    as `paused`, `snapshot_only`, or `archived` belong to the observation plane
    and are excluded from scheduled trading control denominators (`tape`,
    `next_run`, and `fleet_mode_summary` `cohort_count`/`observed_count`/
    `missing_count`/`stale_count`).
  - `fleet_mode_summary.cohort_basis` reports `"scheduled_control_targets"` when
    observation-plane targets are excluded (and `"all_configured_targets"` when
    every configured target is active). `fleet_mode_summary.conflict_count` and
    `runtime_binding_conflict` reasons continue to scan **all** configured
    targets across both planes (including zero-control-cohort and missing-snapshot
    branches) so duplicate runtime bindings fail closed.
  - When zero scheduled control targets exist and no runtime-daily rows are
    present, `tape` returns `unknown("time_basis_unavailable")` instead of
    fabricating request `readAt` as an observation instant.
- `alert_badge`: fixed unknown/not_supported (no alerts store); the UI shows
  `?`, never 0, and hides it behind the lock.
- `sessions`: US/HK/CN slots, every state unknown with null times.
- `next_run`: the next scheduled observation from stored runtime-daily
  schedules, through an explicit opt-in on the existing reader:
  `todaySummary(..., { schedule: true })` adds a `schedule` field
  (`state`, `business_date`, `timezone`, `next_due_at`) to each row. Without
  the option the default output shape is unchanged and no `schedule` key is
  present (see §1 for the intentional value corrections). Only the read for
  the current New York business day opts in; no additional storage read or
  write is made and no schedule is collected.
  - A candidate is a fully read, complete record (fresh or stale) whose
    schedule belongs to that business day in `America/New_York`, whose state is
    not `unevaluable`, that carries no `schedule_unverified` or
    `target_disabled` diagnostic, and whose `next_due_at` is still after the
    request time. A timestamp already past at request time is not an upcoming
    run.
  - Every configured account has a candidate: `known` with the earliest
    `{target_id, kind: "scheduled_run", due_at}` (or `stale` with its age when
    any candidate record is stale). `observed_at` is the oldest candidate
    record observation.
  - Some accounts have one: `partial` with the earliest observed candidate.
    It is not the global next run, and the UI labels it as such.
  - None: unknown (`read_failed`, `coverage_incomplete` or
    `source_unavailable`). Missing, conflicting, disabled, unevaluable and
    schedule-unverified records stay unknown; a null `next_due_at` never proves
    that no run is due.
  - A `?date=` UTC day reads the New York business days it overlaps, up to New
    York today. UTC midnight comes before New York midnight (19:00 EST, 20:00
    EDT), so until New York midnight yesterday's UTC slice still overlaps the
    current New York business day: it reads today's record with the opt-in and
    its `next_run` follows the rules above. Only a UTC day that no longer
    overlaps the current New York business day reads no record of it; its
    `next_run` is unknown (`source_unavailable`). The DST change moves the
    boundary instant, never the rule.
  - Overview `runs_today.expected` and `pending` stay null: neighbouring
    schedule instants are not a full-day occurrence count, and recorded runs
    may include retries or manual runs.
- `freshness`: from the oldest displayed stored observation and the source
  stale threshold, never from `generated_at`.
- Tape mapping per stored run: a `finished_at` instant gives `state: done`,
  otherwise `unknown`; `runtimeDailyRunIssue(run) == "failure"` gives outcome
  `error`; unconfirmed runs give outcome `null`; confirmed `filled` gives
  `filled`; confirmed `no_submission|no_signal|no_rebalance` gives `no_op`.
  Transport acceptance is never read as execution success. Tape coverage
  counts configured accounts whose relevant business days were fully read; at
  most 100 entries (truncation makes it partial). An empty tape with no fully
  read account names `coverage_incomplete` when a record was read (it carries
  its own observation instant) but is incomplete, `read_failed` on a failed
  read, and `source_unavailable` only when no record was read. A missing record
  is never coverage, on a weekend too. Tape `observed_at` is the oldest stored
  observation of every record that was read, stale incomplete ones included;
  the request time is never substituted.

### C. `GET /api/desk/accounts`

- Sources: saved account options, stored account-facts snapshots (existing
  `account_facts_list`), stored credential-maintenance record (existing
  `credential_maintenance_read`).
- Brokers keep platform and masked target references only; a configuration
  key is never presented as an account number.
- `connectivity`, `heartbeat`, `last_order`: unknown/not_supported.
- `config`: when verified current-revision, identity-bound stored readbacks
  (`readback_9a`) are available on the read path:
  - `readback_9a.status === "match"` across every broker target projects
    `state: "synced"`, `drift_count: known(0, checked_at, complete)` and
    `checked_at: readback_9a.observed_at`.
  - `readback_9a.status === "drift"` projects `state: "drift"`,
    `checked_at: readback_9a.observed_at`, and `drift_count` as `known` when
    every target in the broker has a definitive current comparison, or
    `partial` (`coverage_incomplete`) when one or more sibling targets remain
    uncompared/incomplete.
  - When `readback_9a` is absent, `config.state` stays `"unknown"` and
    `drift_count` stays `unknown("not_supported")`; when present snapshots
    predate the current revision/identity or lack complete coverage, `state`
    stays `"unknown"` (`source_unavailable` / `coverage_incomplete`, or
    `time_basis_unavailable` if an observation instant is missing) with
    `checked_at: null`.
- `data_freshness`: oldest bound stored observation; any missing one makes it
  unavailable.

### D. `GET /api/desk/performance[?range=&scope=]`

- `range` ∈ `1M|3M|6M|YTD|1Y|ALL`, Desk default `6M`; `scope` default and only
  value `all`. `scope=strategy` → 422 `scope_not_supported`; any other scope,
  `target_id`, unknown key or invalid range → 400. Legacy `/api/performance/*`
  ranges and their `ALL` default are unchanged.
- Window: end = trusted now as an Asia/Shanghai business date; start steps
  back 1/3/6/12 calendar months with month-end clamping, closed interval;
  `YTD` = Jan 1; `ALL` = first stored qualifying date. Examples:
  2024-08-31 6M → 2024-02-29; 2025-08-31 6M → 2025-02-28; 2025-03-31 1M → 2025-02-28.
- `history.retention_days = 366`; `first_date`/`truncated_by` come from real
  stored coverage. A window before retention/inception is partial.
- Sources: saved account options and stored account-facts snapshots (with the
  shared [account mapping authority](account-mapping-authority.md) management
  cohort read over the physically read-only `account_management_read` preamble
  path `/internal/account-management-read`, dispatched before `initializeStorage`)
  plus stored daily history (existing `account_facts_history_read`) through the
  existing builders.
- When management cohort metadata is present, the live non-paper cohort is
  restricted to known `managed` non-paper accounts. Any unknown non-paper
  management status maps onto the frozen Desk vocabulary as
  `coverage_incomplete` (yielding `status: "unavailable"`, never `partial`), and
  a known empty managed live cohort maps to `no_non_paper_accounts`.
- `equity` (indexed to 100 at the first qualified point, `drawdown_ratio` from
  the running peak, `gap_semantics: break_before_observation`) is offered only
  for an identity-bound, single-currency, complete cohort with known external
  cash flows. The stored snapshots carry no qualified cash-flow source, so
  asset change is never presented as a return series: the curve and its
  derived risk ratios stay unknown in that case. Mixed currencies are
  `mixed_currency`. Observation-plane targets whose history source is
  unsupported (`observation_role !== "active"` with `failure: "not_supported"`)
  stay visible in
  `return_basis.per_target` as `"unavailable"` without poisoning the active
  cohort curve to `coverage_incomplete`; if only unsupported observation-plane
  targets exist, `equity` stays `unknown("not_supported")`. Explicitly active
  unsupported targets (`observation_role: "active"`) and any read or identity
  failure still fail closed.
- `sharpe`, `sortino`, `volatility_ann_ratio`, `time_under_water_days`,
  `vs_benchmark_pts`, `scorecard`, `contribution`, `monthly`: unknown/not_supported.
  The UI has no computed fallback; CAGR has no N1 source.

### E. `GET /api/desk/overview`

The v2 overview and its performance series scope the portfolio to configured
targets outside `desired_state: dormant`. The book, totals, run coverage,
fleet votes and freshness all use that scope. Missing or stale observations
still affect eligible targets. All configured targets participate in runtime
binding checks, including dormant siblings.

The optional `dormant` array groups declared dormant targets by platform,
including targets without a runtime or a private account binding.
Each group gives a display label, count and any available `last_nav` entries
with native amount, currency and observation time. Home shows them together
and applies the amount mask. They never enter a sum or a freshness clock.
An empty array means no dormant targets. Older responses and unreadable
configuration may omit the field.

- Only the configured [pilot](pilot-runtime-control.md) book row includes
  `pilot_stop`. The SELECT-only read returns the durable `halted` flag,
  `stop_revision` and `reason`, or null when unverified. The compatible
  `observation_role` field can reflect a delayed KV update.

- Composed in-process from the same projections (no HTTP fan-out): account
  facts, daily history, the current New York runtime-daily day and the
  credential record.
- No server FX: a combined NAV only for a single-currency, identity-verified,
  complete non-paper cohort (`reporting_currency` = that currency). Mixed
  currencies: `status: unavailable`, `nav: null`, `fx` unknown, coverage reason
  `mixed_currency`, `excluded_reasons: [fx_unavailable]`, display-only USD
  convention. Missing accounts make the totals partial. Aggregatability does
  not decide freshness: a mixed-currency cohort keeps these unavailable totals
  while `freshness` still reports its displayed observations (below). When
  management cohort metadata is present, non-paper totals include only known
  `managed` non-paper accounts; `management_status_unknown` yields
  `status: "unavailable"` with `coverage_incomplete` (never `partial`), and a
  known empty managed live cohort maps to `no_non_paper_accounts`.
- A stored daily record counts as covered only when its source coverage is
  complete (fresh or stale alike); a stale, incomplete record is never a
  verified empty tape or a counted run.
- Runtime-daily completeness comes from the reader: a row is complete only
  when the reader's `read_summary.status` is `complete` (a legacy body without
  `read_summary` falls back to the record's own kind/status/completeness and
  diagnostics). An accepted record whose outer read is incomplete is never a
  known-null `last_run` or a covered zero.
- `runs_today`: partial at most (`expected`/`pending` null without a verified
  schedule source). `done` and the denominator count scheduled control targets
  (`observation_role === "active"`); absent rows for observation-plane targets
  (`paused`/`snapshot_only`/`archived`) do not degrade coverage, while present
  failed or incomplete observation rows still surface `read_failed` or
  `coverage_incomplete`. With zero scheduled control targets (or no covered
  scheduled record) it is unknown `read_failed` when any read failed,
  `coverage_incomplete` when a record was read but is incomplete, and
  `source_unavailable` otherwise; `config_drift`: unknown/not_supported; a
  known count read may not hide a `null` member.
- `book`: per-target masked rows; strategy/mode/runtime are not inferred from
  configuration; NAV only from a bound stored snapshot. `last_run` is an N1
  Read: known `null` only when the stored daily record was read completely and
  holds no finished run; a failed, missing or unbound record is unknown and
  never rendered as "no run". A fresh record that was read but is incomplete
  gives its latest finished run as `partial` (coverage `0/1`,
  `coverage_incomplete`: a later run may be missing); a stale incomplete record
  (a partial read carries no age) or one without a finished run is
  unknown/`coverage_incomplete`.
  `runs_today` still counts only complete records.
- `book[].sparkline_30d` (frozen contract §3.3): the stored net-asset strings
  of the last 30 stored days (Asia/Shanghai history domain) from the same
  `account_facts_history_read` series the curve uses (no second read), oldest
  first, in the NAV's own currency, with the series' own calendar `gap_dates`
  inside the drawn window. Never interpolated and never a return. An unread,
  identity-unverified, currency-mismatched or non-cohort (paper) history, or
  fewer than two points, gives `points: []`.
- `freshness`/`data_age_seconds`: from the oldest displayed bound stored
  observation, whenever a fresh bound non-paper observation is displayed,
  whether or not the cohort aggregates (mixed currencies included); when every
  displayed fact is stale, it is `stale` with that age, never unavailable.
  Without a displayed identity-bound observation it stays unavailable. A stale
  NAV is rendered with its stale label and age.
- `needs_you` includes credential maintenance and one `config_drift` item
  per dormant target with verified runtime drift or a stored active role.
  Multiple signals for the same target produce one item. The v1 five-item
  cap does not apply. Pending decisions are outside this partial read.
- `drawdown`, exposures: `null` (no risk thresholds or three-tier runtime).

### F. Portfolio report

`GET /api/desk/portfolio` requires a Desk session and takes no parameters.
`qsl.desk.portfolio.v2` returns the last closed XNYS session and two
`portfolios`, LIVE and PAPER. LIVE uses the current non-dormant roster,
excluding disabled and display-only accounts and duplicate deployments.
Unknown membership or identity blocks the affected total. A paused account
with missing facts cannot silently leave the cohort. The read uses one
bound history per account, one bounded market read on the same SELECT-only
Desk path and the two pilot summaries. No portfolio series is stored.

PAPER is the practice run of the trading program. It never sums practice
accounts, whose balances have nothing to do with the program. Pilot status v1
optionally carries `services.paper.close` with `date`, `start` (first session
of the run), `value`, `flow` (all external cash since the start) and `held`
symbols. An optional `shares` object gives the share count of every held
symbol. The Worker keeps these official closes per service, apart from the
status record, and a later `start` begins a new history. An invalid close is
dropped without losing the status. The broker statement for a close arrives
after the next session has opened, so PAPER counts as current until 90 minutes
into that session. `accounts` is 1 for a reported program, 0 without any
close and `null` when the history cannot be read.

- Daily `points` require every member's verified USD balance at or after the
  session close. No FX conversion or carry-forward applies. `as_of` is the
  last complete valuation date. `current` compares it with `session`.
  `accounts: null` means unknown scope. `gaps` counts internal breaks.
- `start` is the first complete retained close. Optional `PORTFOLIO_LIVE_START`
  and `PORTFOLIO_PAPER_START` pin an ISO session until it ages out of the
  366-day window. The index starts at 1. At each verified close it multiplies
  by (value minus all intervening signed flows) divided by the last verified
  value. `linked_across_gap` marks a link over missing closes. Each point's
  cash fields cover that session alone. Benchmarks invest flows on their
  own sessions even when the portfolio has no valuation. `earned` is the
  USD gain net of flows. `peak` tracks the index and `drawdown` is the
  positive fractional loss from that peak.
- Every point also carries `dia` and `iwm` beside `spy`. These are plain
  comparisons: a missing DIA or IWM price never restarts the report.
- `holdings` splits the latest value of a portfolio, and of each account in
  `GET /api/desk/overview`, into named groups. `PORTFOLIO_HOLDING_GROUPS`
  replaces the default groups with a JSON list of `id`, `label`, `tone` and
  `symbols`. Symbols outside every group appear as "Other", and so do assets
  that an account inventory leaves out. Only reported cash is called "Cash". One unknown position value or currency makes the whole
  split null. For PAPER it needs `shares` in the official close and the stored
  prices of that day.
- Unknown flow coverage leaves returns null. Each read retries the link.
  Once ten further XNYS sessions have closed, an unresolved interval starts
  a new line at the first verified close after it. `restarts` counts these
  resets within retention. The chart and digest use the new `start`.
  A missing quote only interrupts the affected comparisons. They bridge at
  the next verified price if splits are known and no intervening dividend,
  flow or mix reset needs that price. Otherwise the same ten-session rule
  restarts all lines together at the next complete close.
- `external_flow.v2` adds date coverage `final` for a reconciled statement
  covering every calendar date in its inclusive window. Legacy `reported`
  events support notices only. Exact complete windows use the interval
  between balance timestamps, excluding the opening instant. A missing
  balance uses the XNYS close to partition exact flows. Each account
  books its own transfer leg once. `booked` covers the requested session.
- The reporting budgets `PORTFOLIO_LIVE_BUDGET` and `PORTFOLIO_PAPER_BUDGET`
  accept 0.30 or 0.15 for QQQ weights of 35% or 15%. SHY takes the balance.
  Without a budget, the mix is unavailable. All comparisons reinvest gross
  ex-date dividends and use the same close flows without costs. Deposits use target
  weights, withdrawals are proportional and month-end resets follow flows.
  `weekly` compares linked returns in percentage points and balances in USD
  at the last reported week-end. The verdict uses the return difference.
- Market sync accepts separate series such as `raw.QQQ`, `split.QQQ`,
  `dividend.QQQ` and optional `volume.QQQ` in the existing decimal `close`
  field. The performance sync supplies the as-traded close, new shares per
  old share and gross dividend per old share on the ex-date. It confirms
  split 1 and dividend 0 only on completed sessions with a valid bar.
  These series stay out of legacy price curves. See the
  [revision policy](market-benchmark-revision-policy.md#portfolio-report-inputs).
- Pilot status v1 optionally carries `services.live.portfolio` or its paper
  equivalent with `date`, `drawdown`, `dd_eff_current`, `stage` (first, full,
  second or ended), `book` (full or simplified) and nullable `manual_trades`.
  Evidence for the previous session stays valid until the statement of the
  last one is due, without its trade count. Missing, expired or older
  evidence yields unavailable. The
  existing digest context adds the LIVE summary in `portfolio_context.report`.
- `GET /api/internal/quarterly-review?source=LIVE` also accepts PAPER.
  Use a dedicated `QUARTERLY_REVIEW_READ_TOKEN` bearer with the digest
  token format. The response contains `source`, optional `budget` and
  `days` for the latest run of consecutive complete months, including
  the prior month-end baseline. A missing valuation, flow or required
  benchmark breaks a run. If no whole month qualifies, at most one
  baseline is returned. Missing evidence is omitted, including unsupported fill
  references and replay checks. Incomplete exports may yield no verdict.

## 5. Security and read boundary

- Responses carry only masked references and public profile/target ids; no
  broker account, token, environment value, private URL or raw exception.
- Errors: invalid query 400, no session 401, unknown target 404, unsupported
  scope 422. A failed or missing source is normally a 200 with an unknown or
  partial read, never a known empty. Unexpected failures use the fixed
  `read_failed`/502 response.
- The five handlers call no PUT/POST/write/dispatch/scheduler/readback-create or
  provider-collection function. Their Durable Object reads are limited to
  read-only operations: `deskN1ReadCommand` enforces the closed allowlist
  (`account_facts_list`, `account_facts_history_read`,
  `credential_maintenance_read`, `desk_readback_latest`,
  `runtime_control_pilot_read`), `GET` instance state,
  human-decision / `application_latest` reads, and `console-kv-directory-v1`
  `read` directory listings (called by `ribbon` and `overview`) all route
  through the fixed `DESK_READ_DO_PATH` (`/internal/desk-read`) preamble, and
  management views route through the physically read-only
  `account_management_read` (`/internal/account-management-read`). Both
  preambles are dispatched before `RuntimeInstances.initializeStorage()`;
  `deskN1ReadCommand` rejects any other command. Tests inject fakes that throw
  on any write and assert zero such calls.
- B0 closure ([ADR 0002](adr/0002-observation-and-identity-boundaries.md)):
  all five Desk N1 read projections now dispatch their Durable Object reads
  through `DESK_READ_DO_PATH` (`/internal/desk-read`) before
  `RuntimeInstances.initializeStorage()`. On a cold object with missing SQL
  tables, all five Worker routes return HTTP 200 projections (with cold
  directory `read` calls from `ribbon`/`overview` degrading cleanly on 503
  uninitialized directory responses), both named objects (`runtime-instances`
  and `console-kv-directory-v1`) perform zero storage writes and zero DDL, and
  `storageInitialized` stays `false`; the N1 cases are therefore
  `observation` in `read_contracts.js` and no longer appear in exception B0 in
  `tests/fixtures/read-contract-exceptions.json`. The remaining B0 debt is the
  ordinary dispatch and alarm path of other routes. Their responses are
  unchanged, and this contract is the declared scope/completeness contract the
  operation registry cites for them.

## 6. Frontend wiring

- `DeskApp` takes source freshness from the ribbon `freshness` field; the
  response time never drives data age.
- Dock badge: unknown shows `?`; TopBar shows a "mode unknown" chip; both are
  hidden behind the lock. Old callers keep their behaviour.
- TopBar next-run chip from the ribbon `next_run`: known shows the time and
  target; stale adds its age; partial says it is the earliest observed run and
  not the overall next run; unknown, null or a time already past shows
  `Next run ?`. The time is UTC; when its UTC date is not the viewer's current
  UTC day, the UTC date is shown in front of it. The chip is hidden behind the
  lock. No expected or pending count is derived from it.
- Logs reads the ribbon once when the page opens: a one-time snapshot, beside
  the shell's polled ribbon, never polled or re-read and never an added
  storage read. It says so on the page. Its next-run line keeps the whole
  read: the headline "earliest observed scheduled run" (true for a partial
  candidate too), then coverage, the stored observation instant and, when
  stale, the reported age; unknown names its reason and a null value is "not
  observed", never "none due". A local clock, anchored to the snapshot's
  `generated_at` only to place "now", turns a candidate whose due instant has
  passed into "has passed; reload to read again"; it never refreshes an
  observation or its age. Every Logs time is UTC and carries its UTC date when
  that date is not the current UTC day. Behind the lock the shell renders the
  access card, so the Logs page and its read do not exist.
- Overview Recent Signals shows the newest five tape entries, newest first; a
  loading ribbon is not shown as empty, and a populated partial or stale tape
  keeps its coverage or age note.
- Performance renders the requested window, first stored date, return basis per
  target and any truncation note whether or not a curve exists. The live path
  never calls `api.benchmarks()` (`/api/market-benchmark/performance` is not an
  approved N1 source); only fixture pages show a benchmark comparison.
- Overview/Accounts/Strategies/Performance unwrap validated reads: unknown and
  partial are never success-empty; stale is greyed. Logs adapts its one-time
  ribbon snapshot (above); its log tail keeps its fixture read.
- Strategy live eligibility is never derived from configuration alone;
  `switchable` stays false.

### Live source flip and strategies page adoption

`DESK_SOURCES` in `src/desk/api/endpoints.ts` marks the five areas (`ribbon`,
`overview`, `accounts`, `switchStrategies`, `performance`) as `live`, so their
pages read the N1 projections and carry no fixture label. Forcing mocks with
`?mock=` still normalises the v1 fixtures to N1 and keeps the fixture label.

`api.switchStrategies()` accepts only the strict `qsl.desk.switch_strategies.v2`
payload when live; a live v1 catalog is a contract mismatch. The strategies page
renders every projected row. A row whose eligibility is not a known read shows
"eligibility unknown" with its reason: it is never counted as eligible, paper
or blocked, and it cannot be selected. A partial catalog states its coverage
and an unread catalog names its reason; neither is shown as "no strategies".
The catalog revision line shows the first 12 hex digits of the projection
fingerprint, or "unknown" when the fingerprint is not a known read.

The alerts list and Logs stay fixtures. This is the source default only; it is
not evidence of a deployment or of a signed-in browser acceptance.
