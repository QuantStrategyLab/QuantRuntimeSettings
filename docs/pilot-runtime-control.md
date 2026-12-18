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
Stopping a service does not cancel open orders.

The cards show the relay phase and run ID for the current page. An
`accepted` receipt confirms dispatch only. Verify the stop independently.
After an accepted PAPER pause, **Request resume** asks for a decision PR.
Review the Telegram link and approve in the GitHub app. LIVE and emergency
stops have no resume action here.

Both commands require a same-origin administrator POST. Send `service`
(`paper` or `live`), `kind` (`pause` or `emergency`) and an optional
`request_id` to `/api/desk/pilot/stop`. For `/api/desk/pilot/resume-paper`, send the
accepted PAPER pause's `request_id` as `stop_request_id` and optionally
supply a new `decision_id`. Use lowercase UUIDs. Replaying a request with
the same ID returns its receipt without dispatching again. A newer PAPER
stop supersedes the pause.

For setup, restrict the `pilot-ops-relay` environment to the `main` branch.
Set its protected variable `PILOT_OPS_QIO_REPOSITORY` to the operations
repository in `owner/repository` format. Store a token with Actions write
access to that repository only in the environment secret
`PILOT_OPS_QIO_DISPATCH_TOKEN`. The Worker uses its existing console
dispatch token. The relay targets only `pilot-stop.yml` and
`pilot-decision-open.yml` on `main`.

## Administrative changes

Send a same-origin administrator POST to `/api/desk/observation-roles` with
`target_kind="desk"`, `target_id="ibkr/<target-name>"`, a fresh UUID
`request_id` and `observation_role`. Legacy callers that omit `target_kind`
or specify `"account_key"` address `ibkr/<account-key>`. Names and keys are
matched only in the requested namespace. Ambiguous matches fail.

A `paused` or `snapshot_only` change commits the next account stop revision
and its audit record before updating the KV role. A plain `active` request for a stopped account returns a
`pilot_resume_required` challenge with the current stop revision. For an account
that is not stopped it returns `pilot_not_halted`; when the stop state cannot be
confirmed it returns `pilot_stop_unconfirmed`. Resume still requires a valid
revision and explicit authorization. Only after
reconciliation, incident closure and recovery approval, send `active` with
`action="resume"`, that integer `expected_stop_revision`, `reconciled=true`
and `incident_closed=true`. Resume increments the revision too.

The Durable Object serializes KV writes per account after each transaction.
A later stop can commit while an older write is pending. Success requires
a matching KV readback and a still-current revision. An exact replay of the
latest request verifies the mirror without rewriting it. Conflicting or
superseded IDs fail. HTTP 503 `pilot_role_write_unconfirmed` reports the
committed revision and `role_written=false` if a newer transition intervenes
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

The strict permit endpoint supports only the designated LIVE account. A Stage A
PAPER path uses its own simulated identity and isolated permit, and until that
wiring is complete a LIVE permit must not be substituted.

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
