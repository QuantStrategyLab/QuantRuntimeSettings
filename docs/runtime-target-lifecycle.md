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
