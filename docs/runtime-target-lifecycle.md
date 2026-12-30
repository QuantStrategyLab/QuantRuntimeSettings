# Runtime target lifecycle

[The lifecycle action](../actions/publish-runtime-target-lifecycle/action.yml)
publishes `qsl_runtime_target_lifecycle_source_snapshot.v1` to
`POST /api/internal/sync-runtime-target-lifecycle-source`.
`GET /api/runtime-target-lifecycle` exposes the read model. The snapshot
binds one target to its intended lane, deployment evidence and monitor results.

An enabled target needs runtime and execution monitoring. A deliberately
disabled target still needs no-order verification. A failed check can park
the observation. It cannot change a target's settings or permissions.

Deployment observation time is independent of publication time. A new
publication cannot refresh old evidence. A completed deployment workflow,
a missing observation or a saved disable flag cannot confirm a stop.
Use the [pilot controls](pilot-runtime-control.md) for stop verification.

[Execution evidence](../actions/publish-runtime-execution-evidence/action.yml)
has its own snapshot and storage prefix. Both publishers use the protected
execution-evidence credential. Cycle health uses separate admission and source
routes. A lifecycle record grants no order authority.

## Retire a legacy program

Add the exact target ID to `retired_runtime_targets` in
[`platform-config.json`](../platform-config.json) and regenerate the
[console projections](../README.md#change-settings). Omitting the list or
using an empty list keeps the previous behavior. Validation accepts IDs from
`targets` and the [public lifecycle bindings](../web/strategy-switch-console/account-options.example.json).
Unknown IDs fail validation.

Keep `runtime_status_target_id` on the private account option. It links the
account to the retirement even when its account key differs from the target
name. The console ignores stored lifecycle records for that ID and reports
`no_runtime` with reason `runtime_target_retired`. It excludes the program
from fleet mode and daily run coverage. Diagnosis, rechecks and legacy
stop or resume requests are unavailable.

Account facts, history, returns and the portfolio run keep their own sources.
Use the portfolio controls for an emergency stop. Listing a target here
does not stop a service or confirm a stop.
