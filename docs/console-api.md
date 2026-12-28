# Console API

[worker.js](../web/strategy-switch-console/worker.js) dispatches requests.
The [operation registry](../web/strategy-switch-console/application/read_contracts.js)
lists every route condition, method, handler, effect and scope. The groups
below describe how callers use those routes.

## Sessions and permissions

`/login` starts GitHub sign-in. `/callback` completes it. `GET /api/session`
reports the session and `POST /api/logout` clears it. The Worker checks the
allowlist and admin role for protected operations. A verification session is
read-only. Browser commands require the route's origin and permission checks.
Machine publishers use the credentials and bindings for their own routes.

## Desk reads

| GET path | Interpretation |
| --- | --- |
| `/api/desk/ribbon` | Schedule and market observations |
| `/api/desk/overview` | Account and operating state with evidence coverage |
| `/api/desk/accounts` | Account balances, positions and source status |
| `/api/desk/portfolio` | Portfolio report for the requested service |
| `/api/desk/performance` | Account history and return coverage |
| `/api/desk/credentials` | Credential metadata and availability |
| `/api/desk/switch/targets` | Eligible target identities |
| `/api/desk/switch/targets/:id/strategies` | Target-specific choices |
| `/api/desk/pilot/status` | Service status and command receipts |
| `/api/desk/readbacks` | Recorded readbacks |
| `/api/desk/alerts/delivery` | Bounded delivery evidence and missing-source reasons |

Use the [Desk contract](desk-n1-read-projection-contract.md) to interpret
coverage. A partial read covers only the returned subset. A missing amount,
execution count, price, method version or rate stays unknown. Never invent FX
rates or sum mixed currencies. `/api/overview-fx` supplies indicative rates
only. See [performance](console-performance-charts.md).

## Settings and control

- `GET /api/config` and `GET /api/strategies/summary` describe configuration.
  Execution evidence describes the observed settings. It cannot establish a fill.
- `GET /api/account-settings`, `/api/account-settings/diff` and
  `/api/account-settings/history` show drafts and revisions. Use the server's
  identity and revision when saving through `POST /api/account-settings` or
  `POST /api/account-settings/draft`. Read back after a conflict.
  [Management apply](account-mapping-authority.md) is a separate operation.
- `GET /api/decisions-inbox` combines decision sources. Check source errors
  before treating an empty page as an empty queue. Follow `next_cursor` with
  the same query. `/api/owner-decisions/history` and `/api/audit-events` expose
  bounded history. Promotion tickets, decisions and application receipts carry
  separate identities.
- `POST /api/switch` requests a switch. `POST /api/runtime-stop` requests a
  stop. `GET /api/runtime-stop` reads its status. `GET /api/runtime/readback`
  reports observed state. Follow the [pilot procedure](pilot-runtime-control.md)
  for service-specific pause, stop and recovery requirements.

## Producers and evidence

| Route family | Source or consumer |
| --- | --- |
| `/api/account-facts/sync` and `/api/account-facts/history/sync` | Bound account snapshots and history |
| `/api/account-facts/period-return/sync`, `/api/account-facts/external-flow/sync`, `/api/account-facts/executions/sync` | Native returns, cash flows and executions |
| `/api/runtime-daily/sync` | Daily reports read by `/api/runtime/today` |
| `/api/internal/sync-execution-evidence-source` and `/api/internal/sync-runtime-target-lifecycle-source` | Adapter observations and target monitoring |
| `/api/internal/sync-pilot-status` and `/api/internal/pilot/runtime-control` | Pilot evidence and control readback |
| `/api/internal/sync-m0-research-ledger` | Weekly research publication |
| `/api/internal/digest-portfolio-context` | Portfolio context for the Cloud Run digest |
| `/api/internal/quarterly-review` | Qualified review intervals |

The historical `/api/notifications/send-log` reader looks for prior Actions
receipts. It can report missing or expired evidence. It cannot confirm Cloud Run
delivery. The Desk delivery view does not infer that Telegram received a message.

See the [console schema](../web/strategy-switch-console/contracts/console-api.schema.json),
[Desk schemas](../schemas/desk/README.md) and [producer checks](producer-receiver-contract.md).
The [observation rules](adr/0002-observation-and-identity-boundaries.md) explain
why the HTTP method alone does not establish whether a request can write.
