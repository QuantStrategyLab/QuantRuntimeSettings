# Pilot runtime control

The Worker setting `RUNTIME_CONTROL_PILOT_ACCOUNT_KEY` selects one existing live
IBKR account by its exact key. The Desk target ID is `ibkr/<target-name>`.
The KV role key uses `ibkr/<account-key>`. Keep the account and target bindings
stable. With no pilot configured, strict reads fail and ordinary role handling
continues. A new pilot starts without a permit. It needs a recorded stop and
an explicitly approved resume.

## Pilot service controls

On the Desk, the Owner can choose **Pause** or **Emergency stop** for PAPER
or LIVE. For an emergency, run **Cancel All** in the broker app immediately.
Stopping a service does not cancel open orders. PAPER sends one relay
request. One tap on either LIVE button starts the relay and the durable
runtime stop independently, without a confirmation step.
Each has its own UUID. Both buttons and the independent GitHub link stay
available when status or receipt reads fail.

Each part shows one sentence, when it was last checked, and every warning
that needs a person. Permits, jobs, times, codes and receipts are under
**Details**. **Running normally** requires a current permit, enabled jobs,
complete evidence and no warning.

- **Stopping, not finished yet. Treat trading as possibly on** means the
  request is in flight. Relay acceptance alone cannot confirm that the
  service stopped.
- **Stopping, not finished yet. An order that was already sent can still go
  through** means an order already authorized can still reach the broker or
  fill. Legacy PAPER success covers immediate controls
  only. It cannot establish final drain.
- **Stopped**, or **Paused** after a pause, requires fresh joint QIO evidence for the stop, including
  disabled permit, paused jobs and two zero samples after drain. QIO
  verifies the timeout, free lease and absence of attempts. LIVE must also
  match the current disabled runtime revision, request and kind.
- **Stop not confirmed. Act now** requires independent verification in the
  broker app. Check the controls and jobs. Treat missing delivery, a
  partial stop or no matching result after three minutes as unconfirmed.

Polling never sends a command. To retry, choose **Pause** or **Emergency
stop** again to create a new UUID. For independent access, open
**Backup stop on GitHub** (`pilot-stop.yml`), select protected `main`, and check the
service and kind against the incident before dispatch. Use the protected
workflow history for exact identifiers. The Desk describes requests by
environment, action, time and status.
Publication may lag the stop. Missing evidence cannot establish delivery.

After an emergency, run **Cancel All** in the broker app immediately.
Tap **I ran Cancel All** to record confirmation on the server. On PAPER,
choose **Check zero now** for a fresh pair of samples. Verify working
orders, pilot working orders and pending reservations in both samples.
Both timestamps must follow confirmation and differ by at least 60 seconds.
All six counts must be zero with no reasons. Missing data, a different
check UUID, automatic samples or nonzero counts keep the incident open.
Investigate and request a fresh check when appropriate. Reset alone cannot
close an incident. LIVE requires independent broker verification.

**Request resume** requires a current PAPER pause and a run awaiting
resume. An emergency latch blocks resume even after a later pause.
Wait for a confirmed stop and drain orders before **Reset PAPER**.
Check the Cancel All box again for an emergency. After a successful
reset, acceptance restarts with the old data retained and PAPER stopped.
Reset the broker PAPER account and verify flat positions, cash and net
value before capture. For an unknown reset, investigate the original
decision UUID before **Reconcile reset**. Reconciliation requests a
review of existing evidence. It does not retry the rollout.

Open the decision PR from Telegram. Review the manifest and its exact
expiry. In the GitHub app the Owner adds `owner-approved` once, waits
for checks and squash merges without edits before expiry. Resume, reset
and reconciliation allow up to 24 hours. For initial registration or
after reset, choose **Capture registration** during an open market
session other than the month's first trading day. Review the candidate
and merge before that session closes. Check the decision outcome on Desk.

All commands require a same-origin administrator POST with a JSON object.
Use lowercase UUIDs. Replaying the same request with the same ID returns
its receipt without dispatching again. If receipt storage fails during a
LIVE claim, the relay still sends the original UUID for QIO deduplication
and the Desk treats delivery as unknown. A newer PAPER stop supersedes the
previous stop for new decisions. Each new resume, reset, reconciliation or
zero check is gated again in the receipt transaction before dispatch.
Stop dispatch does not read the summary.

- `/api/desk/pilot/stop` takes `service` (`paper`, `live` or `intraday`), `kind`
  (`pause` or `emergency`) and an optional `request_id`. `intraday` accepts
  only `pause`.
- `/api/desk/pilot/resume-paper` takes the latest QIO PAPER pause's
  `request_id` as `stop_request_id` and an optional `decision_id`. For the
  intraday sleeve, add `service` with the value `intraday` and the ID of its
  latest pause.
- `/api/desk/pilot/reset-paper` takes the latest QIO PAPER stop's
  `request_id` as `stop_request_id`, a boolean `cancel_all` and an optional
  `decision_id`. An emergency requires `true`.
- `/api/desk/pilot/cancel-all` takes only the emergency stop `request_id`.
  The first confirmation sets `confirmed_at`. A replay returns that time.
- `/api/desk/pilot/zero-check` takes the original PAPER emergency stop
  `request_id` and a distinct fresh `check_id` after confirmation.
- `/api/desk/pilot/reconcile-reset` takes the original console
  `reset_decision_id`, a boolean `cancel_all` and an optional new
  `decision_id`. Attest again for an emergency.
- `/api/desk/pilot/register-capture` takes only an optional `decision_id`.

For setup, restrict the `pilot-ops-relay` environment to the `main` branch.
Set its protected variable `PILOT_OPS_QIO_REPOSITORY` to the operations
repository in `owner/repository` format. Set the Worker variable
`PILOT_STOP_REPOSITORY` to the same value for the independent GitHub link.
If no valid value has been read, the link searches GitHub for the workflow.
Verify the operations repository before opening it. Store a token
with Actions write access to that repository only in the environment
secret `PILOT_OPS_QIO_DISPATCH_TOKEN`. The Worker uses its existing console
dispatch token. On `main`, the relay sends stops to `pilot-stop.yml`,
resume requests to `pilot-decision-open.yml`, PAPER checks to
`pilot-zero-check.yml` and `reset-paper`, `reconcile-reset` and
`register-capture` to `pilot-redeploy-open.yml`. Enable the corresponding
QIO workflows on protected main before using these controls.

## Pilot status panel

The scheduled QIO pilot monitor reads protected evidence and posts a
`qsl.pilot_status_summary.v1` JSON summary to
`POST /api/internal/sync-pilot-status`. Set the same dedicated
`PILOT_STATUS_SYNC_TOKEN` in the Worker secrets and the monitor's protected
secret store. Send it as a Bearer token. Never reuse a console or dispatch
token. The body limit is 16 KiB. Include only PAPER or LIVE observations,
or both, with UTC timestamps. Use reason codes of at most 48 characters,
with uppercase or lowercase words separated by underscores. Only stop and
check UUIDs and the verified permit generation and runtime revision are supported for
correlation. Omit account, order and job identifiers, links, digests and
account amounts outside the intraday summary.

The v1 extensions are independently optional. Each service may supply
`current`, up to three `stops` in publication order and up to five `calls`
in descending receipt time. Each call shows only time, outcome, up to
three public reasons and one to four distinct order lifecycle states.
An empty timeline cannot rule out submission. LIVE accepts the legacy `halted` snapshot or the new
`permit_enabled` snapshot and can include permit and check evidence.
Stop results accept `stop_sent`, `draining`, `stopped`, `not_confirmed`
and legacy `stop_unconfirmed`. A stop can include UTC `settle_until`
and `runtime_revision`. Joint drain includes that key even for PAPER
(null without a runtime control). Each stop UUID appears at most once per service.
Conflicting evidence retains the emergency and unconfirmed result.
`current` and snapshots provide dated observations. Legacy records remain
readable with unknown PAPER controls. Only `monitor.counter_state=checked`
establishes measured counts. The other states are `not_checked` and `read_failed`.

The three required fields `missing_calls`, `failed_calls` and `alerts_today`
accept integers together or nulls together. Nulls require `read_failed`
or `not_checked`. The Desk shows **Unknown** and explains whether the
read failed, no check was due (including non-trading days), or an older
record omitted the state. Only checked counts appear as numbers.
PAPER may report `decisions_complete`. When false, both `awaiting`
fields are null and resume is unavailable. Readable outcomes stay visible.

PAPER alone can include `controls`. All its fields are required together.
QIO evaluates the full history before truncating display lists.

- `as_of` is a UTC timestamp. `permit` is `enabled`, `disabled`,
  `may_be_enabled` or `unknown`. `jobs` is `paused`, `enabled`, `mixed` or `unknown`.
- `resume_allowed`, `reset_allowed`, `reconcile_reset_allowed`,
  `cancel_all_required`, `open_emergency` and `zero_check_pending` are booleans.
- `awaiting` is `registration`, `resume`, `reset`, `reconcile` or null.

The Desk uses the QIO flags for proposals and zero checks. A new request
can only suppress actions until a fresh observation arrives. The original
emergency receipt and server confirmation identify a recheck. A reset
receipt identifies a reconciliation even if the relay phase is still
reserved or accepted. Neither a missing row nor a reset proves zero.

PAPER may carry `intraday`, the summary of the intraday sleeve or null when
it cannot be read. It holds `mode`, `state`, `paused`, `stop_request_id`,
`sampled_at`, `generated_at`, `position_value`, `today`, `since_start`,
`last_problem` from a fixed list and `last_trade`. These amounts belong to
the sleeve alone. Its timestamps carry a UTC offset and stand still outside
the session. Malformed sleeve evidence is stored as null and never rejects
the core status. A sleeve pause or resume does not change the core state.

The Desk shows the sleeve inside PAPER with its own **Pause**, which also
closes its position. A pause counts as finished when a later report has
`paused` true and the state `stopped`. Weekdays from 09:19 to 16:10 New York
time, a sample older than 15 minutes makes the state unknown. Outside
these hours an old sample is normal. **Request resume** appears only after a
proven pause, or after a pause sent outside these hours. It then waits for the
approval card. An absent field reads **Not reported yet**, null reads
**Cannot be read**. The amounts carry no currency, so the Desk shows none.

`monitor.delivery` and the optional heartbeat's `delivery` carry pending
and failed counts, nullable `oldest_pending_seconds` and the count
`overdue` at run start. A heartbeat includes UTC `checked_at`. Recovered
reservations can still appear in the overdue count. Verify alert delivery
independently if overdue or the pending age is unknown.

Administrator sessions read `GET /api/desk/pilot/status` without triggering
collection or repair. The short-lived `__readonly_verify` session can also
read it. The Desk then shows the panel with every command disabled, and the
Worker rejects every pilot command from that session. Each service retains its own generation time in KV.
Publish serially because KV reads can lag. An older or conflicting update
to a visible record returns 409. The Desk marks missing or invalid records
unknown. In `qsl.desk.pilot_status.v1`, `complete` means both records are
available. Each covers at most the five latest decisions. The page freshness
indicator includes pilot generation and monitor age. Current state becomes
unknown when either the summary or control evidence is older than 15
minutes, including outside the session. A newer console request for that
service also makes the state unknown and potentially enabled. The Desk
shows the last evidence time. Stop access remains available.

The independent `ops` projection uses SELECT-only Durable Object reads.
A missing table means no receipts yet. A failed read returns null.
Per service `latest_request_at` covers every retained request, including
reservations and Cancel All confirmations, and is null for an empty store.
The display includes the three newest console stops, the latest emergency if older, and the latest
check per confirmed emergency. `ops.<service>.complete` is false when the
three-stop window overflows. PAPER shows up to five decision requests,
reserving one slot for the latest non-rejected reset if needed.
When configured, `ops.live.runtime` contains the current durable control
or null on read failure. Decision outcomes carry no UUID, so verify the exact original decision
in GitHub. No observation creates a table or claims a request.

Approval warnings start at 14 days left. These observations grant no
authority to stop, resume or trade.

## Administrative changes

Send a same-origin administrator POST to `/api/desk/observation-roles` with
`target_kind="desk"`, `target_id="ibkr/<target-name>"`, a fresh UUID
`request_id` and `observation_role`. Legacy callers that omit `target_kind`
or specify `"account_key"` address `ibkr/<account-key>`. Names and keys are
matched only in the requested namespace. Ambiguous matches fail.

A `paused` or `snapshot_only` change commits the next account stop revision
and its audit record before updating the KV role. The pilot account
rejects both `active` and `action="resume"` on this route. The generic
runtime enable command also rejects the pilot. Other accounts keep
their existing role controls.

## QIO runtime control

Configure dedicated Bearer tokens in protected settings. The decision
executor uses `PILOT_RUNTIME_CONTROL_TOKEN`. The readback caller uses
`PILOT_RUNTIME_CONTROL_READ_TOKEN`. Keep them distinct from one another,
the monitor sync token and all other Worker credentials. Both methods use
`/api/internal/pilot/runtime-control` without query parameters. The Worker
resolves the single configured LIVE account. PAPER skips this interface.

- POST accepts exactly `service` (live), `request_id` (fresh UUID),
  `enabled` (boolean) and `expected_revision` (positive integer).
  A change advances the revision by one, including a repeated disable.
  A stale revision returns 409 without writing, including on replay.
  Check HTTP success, `enabled` and `stop_revision` before proceeding.
- GET reads the latest durable transition without creating storage or
  repairing the mirror. It returns `service`, `kind`, `request_id`,
  `runtime_request_id`, `enabled` and `stop_revision`. For a Desk stop,
  `request_id` identifies the QIO stop and `runtime_request_id` identifies
  its separate local write. Other transitions use the writer's UUID for
  both. An enable reports `resume`. Verify service, stop UUID, kind,
  disabled state and revision each time. Missing evidence prevents
  confirmation. The strict trading read remains separate.

The Durable Object serializes KV writes per account after each transaction.
A later stop can commit while an older write is pending. Success requires
a matching KV readback and a still-current revision. An exact Desk replay of the
latest request verifies the mirror without rewriting it. Conflicting or
superseded IDs fail. HTTP 503 `pilot_role_write_unconfirmed` reports the
committed revision if a newer transition intervenes
or KV cannot be confirmed. Check the latest state before continuing.
A committed stop still blocks strict reads even if KV lags or fails.
If stop persistence is unconfirmed, follow the emergency stop procedure,
including independent central halt, target shutdown and broker reconciliation.

## Desk status

The pilot book row in `GET /api/desk/overview` includes `pilot_stop` with
`halted`, `stop_revision` and `reason` from the durable record. A null value
indicates missing or unverifiable evidence. Other accounts omit the field.
Use the matching console build with this closed schema before configuring
the pilot. A fallback or stale `paused` role alone cannot confirm a stop.
The pause button can submit a new stop even when paused is already selected.

## Strict read

Use a fresh GET to `/api/internal/runtime-control-config` with the existing
Bearer read token and query parameters `pilot=1`, `platform=ibkr`, `account`
(exact key) and `target_id` (exact Desk ID). Ordinary requests without the
pilot parameter retain the compatibility resolver.

The strict permit endpoint supports only the designated LIVE account.
PAPER requires its own isolated permit. Never substitute the LIVE permit.

This observation covers one account, its latest durable transition, its
current instance and risk binding, and one per-account KV record. It uses
the SELECT-only Desk path. It never initializes storage, imports risk data,
uses role defaults or resolves aliases. A successful response has schema
`qsl.pilot_runtime_control.v1`, `configured=true`, `ok=true`, server UTC
`as_of`, the requested identity and a `control` object with `found=true`,
`observation_role="active"`, `execution_mode="live"`, `trading_enabled=true`,
`halted=false`, `strategy_profile`, `risk_tier`, `revision`, `risk_revision`,
`stop_revision`, `updated_at`, `source="durable_object"` and
`role_source="account_observation_role"`.

Check the identity, approved strategy and risk tier, and freshness on every
read. Pin all three integer versions from the start of the batch using
`expected_revision`, `expected_risk_revision` and `expected_stop_revision`
on subsequent requests. Any mismatch, malformed response, non-200 status,
timeout or missing evidence blocks the batch. The client must independently
verify the central halt and runtime target before every submission. This
observation grants no trading authority and does not cancel orders.

`risk_tier` is the saved preference of the account: a loss limit
(`LOSS_LIMIT_15`, `_20`, `_25`, `_30`, `_35` or `_40`, the largest bearable
loss in percent) or one of the earlier names `CAPITAL_PRESERVATION`,
`BALANCED_COMPOUNDING` and `GROWTH_COMPOUNDING`. An earlier name stays
readable and is answered unchanged, but only a loss limit can be saved. A
consumer must know the loss limits before one is saved for its account. A
saved limit that differs from the signed approval fails the check above
until an approval for the new limit is signed.
