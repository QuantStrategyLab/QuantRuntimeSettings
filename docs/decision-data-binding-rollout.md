# Decision Data Binding: Incremental Adoption

`runtime_target.decision_data` is the public-safe summary of the **frozen historical dataset** a strategy uses to compute target weights. It stays strictly separate from execution-time quotes, broker accounts, and orders: it never contains URLs, credentials, account IDs, holdings, raw bars, or private artifact locations.

## Rollout rules

1. Existing strategies keep their current data read paths; omitting `decision_data` does not alter runtime behavior.
2. Upstream P1/P3 automation attaches a verified summary via `build_runtime_switch.py --decision-data-json '<JSON>'`. The console exposes no manual input form so hashes and data cutoff dates are never hand-copied.
3. `artifact_optional` records comparability and observation metadata only; do not describe a runtime as switched until it reads and verifies that artifact directly.
4. Upgrade a target to `artifact_required` per platform only after the runtime independently reads and verifies the artifact hash and assurance state. Missing, stale, degraded, or mismatched artifacts must fail closed with no fallback to another market data feed.

## Input boundary

`--decision-data-json` accepts only non-sensitive fields: stable binding ID, digests, strategy scope, mode, non-URL source IDs, data dates, adjustment convention, and assurance status. Values are validated by both `runtime-target.schema.json` and `runtime_settings.validate_target()`.

This option grants no trading authority, submits no orders, and does not promote P1/P3 results to paper, shadow, or live. It provides a uniform auditable data identity contract across platforms, strategies, and plugins.
