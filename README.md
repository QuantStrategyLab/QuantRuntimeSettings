# QuantRuntimeSettings

[Documentation index](docs/README.md) — architecture scope, dated design overview and console tasks.

> Investing involves risk. This project does not provide investment advice and is for education, research, and engineering review only.

## What this repository is

QuantRuntimeSettings is a QuantStrategyLab runtime settings package. It defines schemas and tooling for versioned runtime settings shared across QuantStrategyLab platforms.

It supports the system but does not decide which strategy should be live. Strategy eligibility remains in the strategy and snapshot repositories; broker execution remains in the platform repositories.

## Configuration

Set these non-secret repository variables before running the affected workflows. Export the same names for standalone scripts. Promotion root records and externally pinned root digests remain authoritative.

| Variable | Purpose | Required | Default |
|---|---|---|---|
| `MARKET_BENCHMARK_SYNC_URL` | Complete benchmark sync endpoint | Benchmark sync | none |
| `STRATEGY_SWITCH_CONSOLE_URL` | HTTPS console origin | Review credential check and Firstrade preparation | none |
| `DIGEST_GCP_PROJECT_ID` | Digest cloud project | Digest workflow | none |
| `DIGEST_GCP_WORKLOAD_IDENTITY_SERVICE_ACCOUNT` | Digest cloud identity | Digest workflow | none |
| `DIGEST_CANDIDATES_READER_SERVICE_ACCOUNT` | Candidate store reader identity | Optional | `DIGEST_GCP_WORKLOAD_IDENTITY_SERVICE_ACCOUNT` |
| `DIGEST_CANDIDATES_GCS_URI` | Candidate store prefix | Store preflight; optional otherwise | empty |
| `QSL_PROMOTION_ROOT_PROJECTS_JSON` | JSON object mapping platform IDs to their existing trust-root project IDs | Strategy switch and signature verification | none |
| `QSL_CONFIG_OVERLAY_PATH` | Path to a non-secret JSON overlay merged onto `platform-config.json` | Optional | none |
| `QSL_CONFIG_OVERLAY_JSON` | Inline non-secret JSON overlay merged onto `platform-config.json` | Optional | none |


### Runtime intent and readback

`platform-config.json` maps lifecycle IDs in `targets` to `desired_state` (`managed` or `dormant`). Under `managed` (the default), every configured platform is controlled dynamically from the Strategy Switch Console via `observation_role` (`paused`, `snapshot_only`, or `active`), failing closed to `paused` when unset, and paused targets stay out of active coverage/freshness warnings. When a target is explicitly set to `desired_state: dormant`, the Python writers reject enabling it or turning off dry-run protection, including through aliases and service inventories. The [Owner artifact schema](schemas/owner-runtime-authorization.json) documents optional signed authorization envelopes for dormant transitions.

Lifecycle v1 accepts optional deployment fields. The effective switches are nullable booleans. `gate_sources` reports `plain`, `qsl_prefixed` or `both_conflicting`. Execution and read-only jobs carry a role and an `enabled`, `paused` or `unknown` state. Coverage reports `identity_verified`, `serving_revision_confirmed`, `jobs_complete` and `required_execution_roles`. The [GCP reader](docs/runtime-target-lifecycle.md#deployment-readback-optional-backwards-compatible) checks both variable spellings and classifies Scheduler jobs by platform and HTTP path.

Desk joins through a unique protected `runtime_status_target_id`. Both source and deployment timestamps must be within two hours. Old snapshots still load. Missing evidence yields UNKNOWN unless trusted fresh evidence already proves DRIFT. A missing required job proves drift only after complete enumeration. Inventory-only targets show No runtime. Even matching gates leave a stop unconfirmed pending independent checks of triggers, in-flight work and open orders.

### US equity session configuration

`platform-config.json.domains.us_equity` defines configurable trading sessions. All times use `market_timezone` (`America/New_York`), including daylight saving time changes.

| Key | Purpose | Default |
|---|---|---|
| `trade_date_boundary` | Local time used to separate trading dates | `20:00` |
| `maintenance_pause` | Start and end of the daily maintenance pause | `["20:00", "21:00"]` |
| `sessions` | Each session's `start`, `end`, and boolean `enabled` flag | `overnight` 21:00–04:00, `pre` 04:00–09:30, `regular` 09:30–16:00, `post` 16:00–20:00 |

Only `regular.enabled` defaults to `true`; all extended sessions default to `false`. An end time earlier than its start crosses midnight. These keys prepare configuration for US equity 23x5; these keys do not connect platform consumers or change existing trading or scheduling behavior. `scheduling.profiles` keeps its existing schema. Optional overlays (`QSL_CONFIG_OVERLAY_PATH` or `QSL_CONFIG_OVERLAY_JSON`) may assign `us_23x5_*` scheduler profiles using Sun–Fri cron fields (`0-5`, `0,1-5`, or `1-5`) for live IBKR US targets while checked-in defaults keep Mon–Fri (`1-5`).

## QSL architecture role

- **Layer**: `ops/tooling`.
- **Responsibility**: central runtime settings and compatibility control plane.
- **Owns**: platform-config.json, compat bundles, dependency matrix, switch tooling.
- **Consumes**: all runtime platforms and internal dependency consumers.
- **Must not**: submit broker orders or replace strategy evidence gates.

## Design boundary

- Keep contracts stable and versioned where downstream repositories depend on them.
- Prefer backward-compatible changes unless a coordinated migration is planned.
- Keep secrets and environment-specific settings outside the shared library code.
- Document changes that affect multiple platforms or strategy packages.

## Status

Experimental. This repository stores versioned runtime settings for the platform repositories. It does not place orders or authorize trading: settings such as `default_execution_mode`, `live_configured`, strategy lifecycle labels, and green CI results describe configuration only. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how settings reach a runtime.

AI and monitoring systems can create only an immutable, no-order `qsl.research_task.v1` request for offline research; it binds evidence digests without activating a candidate. See the [research task contract](docs/qsl-research-task-v1.md).

## Current account asset totals

The account-facts read model deduplicates IBKR, Schwab and Firstrade snapshots using broker-native identity already checked against the protected binding. Native identities stay in Worker memory. Each public account row exposes only `aggregation_status` (`included`, `duplicate`, `conflict`, or `unverified`). The latest verified observation contributes once; conflicting amounts at the same observation time or conflicting live/paper classifications contribute nothing. Older snapshots cannot block a newer valid observation. LongBridge channel identity remains insufficient for physical deduplication.

`totals.status=by_currency` requires every non-paper account to have fresh, bound data, verified physical identity and complete net assets. When a management cohort is configured, only confirmed managed and deduplicated non-paper accounts are counted; unknown ownership or no managed accounts makes totals unavailable. Without a configured cohort, the original non-paper account rule applies. Currencies are never converted implicitly. `cash_balance` and `available_cash` remain separate nullable totals; missing cash does not invalidate known assets or become zero. The dashboard uses complete totals only for the same current configuration and unexpired snapshot; otherwise it retains the explicitly partial available-asset sum. These projections do not authorize trading or establish investment returns.

The [portfolio report](docs/desk-n1-read-projection-contract.md#f-portfolio-report) uses complete USD closes for LIVE and PAPER separately. It shows the last complete session, net return after booked flows, and matched investments in QQQ, SPY and a monthly QQQ/SHY mix. The daily digest and quarterly review use the same history.

## Repository layout

- `python/`: Python tooling (scripts, tests, pyproject.toml) — validation, code generation, deployment scripts.
- `web/`: JavaScript web app (Cloudflare Workers strategy switch console).
- `compat/`: QSL compatibility manifests (bundle matrix and repo tier rules).
- `schemas/`: JSON Schema files shared by both Python and JS.
- `tests/`: JavaScript unit/integration tests.
- `.github/workflows/`: CI, scheduled jobs, release, or deployment workflows.
- `docs/ARCHITECTURE.md`: Detailed architecture documentation.

## QSL compatibility manifest

This repository is the central manifest source for QSL compatibility checks.

- `qsl.toml`: current repo QSL metadata (`tier`, `upgrade_ring`, `bundle`).
- `scripts/check_qsl_compat.py`: validate a repo's QSL compliance in `pyproject.toml`/`uv.lock` against central bundle.
- `python/scripts/qslctl.py`: unified QSL version-control CLI for repo checks, workspace checks, ring reports/plans, and matrix generation.
- `scripts/render_qsl_dependency_graph.py`: render dependency graph for review.
- `compat/bundles/2026.08.0.toml`: current compatibility bundle baseline (CalVer).
- `compat/repo-tiers.toml`: repo tier and upgrade ring policy notes.
- [QSL compatibility docs](docs/qsl-compat-upgrade.md)

## Quick start

```bash
python3 python/scripts/runtime_settings.py validate
python3 -m unittest discover -s python/tests -v
```

## Account domain validation

Runtime targets may include an optional `account_domain` identity and policy. Its platform must match the target, policy timestamps must be UTC, and non-dry-run execution mode must match the capital kind. Existing targets without a domain remain valid. `python3 python/scripts/qslctl.py validate-account-domain PATH` validates a standalone domain offline; structural validation does not establish account identity, policy freshness, or trading authority. Consumers must adopt a compatible QuantPlatformKit revision before relying on this field.

## Manual Strategy Switch

`.github/workflows/manual-strategy-switch.yml` provides a central manual switch entrypoint. It builds a transient runtime target from workflow inputs, validates it with `python/scripts/runtime_settings.py`, and writes GitHub variables into the target platform repository.

This is a legacy settings-change path. It does not create or broaden runtime execution authority, and it must not be used to infer permission while the status above is not runtime-wired.

Recommended flow:

1. Run once with `apply=false` to preview the assignments.
2. Check `repository`, `environment`, `strategy_profile`, `service_name`, `execution_mode`, and plugin mounts.
3. Authorized writes require the signed Promotion Manifest and `confirm_apply=APPLY`. Keep `trigger_platform_sync=false`. Platform sync requires separate review.

Notes:

- This is a GitHub Actions `workflow_dispatch` form, not a public web app. The default `apply=false` mode only previews assignments and writes nothing remotely.
- LongBridge defaults to environment-scoped variables; `target_name=sg` resolves to `longbridge-sg`. When a repository-level multi-service target list exists, the same switch also updates its exact service entry.
- Multi-service targets use `service_name` as their primary identity. Multiple services may share one `account_scope`; a switch never selects a sibling service by account scope.
- `CLOUD_RUN_SERVICE_TARGETS_JSON` supports both a bare array and an object with `targets`. New services require the explicit `allow_create` mode.
- Schwab defaults to repository-scoped variables.
- Firstrade defaults to repository-scoped variables; `target_name=live` uses `firstrade-quant-service` and `account_scope=US`.
- IBKR `service_targets_mode=auto` patches the exact existing service entry inside `CLOUD_RUN_SERVICE_TARGETS_JSON`; account scope is only a fallback for a legacy entry with no service identity. Other services are preserved and an unknown target fails closed. Use `allow_create` only when intentionally provisioning a new target.
- Cross-repository variable writes and workflow dispatches require a `RUNTIME_SETTINGS_GH_TOKEN` secret in this repository with sufficient target-repository variable/workflow permissions. The workflow does not fall back to the default `github.token` for remote writes.
- LongBridge, IBKR, Schwab, and Firstrade `service_targets_mode=auto` checks the target repository's multi-service inventory, so even preview mode requires `RUNTIME_SETTINGS_GH_TOKEN`.
- Current views omit retired trading platforms and strategy profiles. Existing daily records retain their original balances and currency totals. The LongBridge HK account remains supported.
- [Pilot runtime control](docs/pilot-runtime-control.md) pairs a LIVE permit stop with a durable runtime stop and reserves resume for the QIO executor on the IBKR account selected by `RUNTIME_CONTROL_PILOT_ACCOUNT_KEY`. The strict permit endpoint supports only that LIVE account; Stage A PAPER uses a separate simulated identity and isolated permit, which is not covered until that wiring is complete. Ordinary reads retain their existing role defaults.
- The [pilot status panel](docs/pilot-runtime-control.md#pilot-status-panel) explains unknown call counts and withholds the next step when PAPER decision history is incomplete.
- The Strategy Switch Console (`web/strategy-switch-console/`) provides a three-mode per-account observation/control switch (`snapshot_only` read-only / `paused` / `active`) backed by fail-closed `GET /api/internal/runtime-control-config`. Its Worker, Durable Object, and frontend presentation modules live under `application/worker/runtime_support/`, `application/runtime_instances/durable_object/`, and `frontend/src/presentation/` with thin facade barrels at `runtime_support.js`, `durable_object.js`, and `presentation.ts`.
- QMT remains dry-run only and has no live deployment configuration. Its generated target can stage repository variables, but `trigger_platform_sync=true` is rejected.
- Every strategy must retain a domain-matched, no-order `dry_run` route. The health report separately proves declared and default-buildable routes, parking profiles with missing required runtime artifacts instead of fabricating inputs; this is not paper trading. See [Universal Dry-run Coverage V1](docs/qsl-universal-dry-run-coverage-v1.md).
- `plugin_mode=none` is the safe default. `auto` remains only as a compatibility alias for `none`; strategy names must not auto-mount a `latest_signal.json` artifact. Legacy `custom` mounts are disabled and cannot bypass strategy-binding and candidate-verification checks through the manual form. A future runtime plugin must be referenced by a frozen candidate artifact and recomputable at runtime; see the [Strategy Plugin Contract V2](docs/qsl-strategy-plugin-contract-v2.md).
- The workflow is bound to the `runtime-strategy-switch` GitHub Environment. For a personal system, required reviewers are optional; prefer storing `RUNTIME_SETTINGS_GH_TOKEN` as an Environment secret and rely on preview, confirmation text, and a least-privilege token for day-to-day safety.
- Follow the simplified permission-control plan before enabling real switches: [docs/manual-strategy-switch-permission-control.md](docs/manual-strategy-switch-permission-control.md).

## Useful docs

- [Internal dependency pin policy](docs/internal-dependency-pin-policy.md)
- [Fork guide for the strategy switch console](docs/strategy-switch-fork-guide.md)
- [Strategy switch console Worker](web/strategy-switch-console/README.md)
- [Strategy switch admin backend](docs/strategy-switch-admin-backend.md)
- [Manual strategy switch permission-control plan](docs/manual-strategy-switch-permission-control.md)
- [Display and notification names](docs/display-names.md)
- [Documentation index](docs/README.md)

## Community and security

- See [CONTRIBUTING.md](CONTRIBUTING.md) for pull request scope, local verification, and documentation expectations.
- Follow [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for maintainer and contributor conduct.
- Report credential, automation, broker, exchange, or cloud-resource vulnerabilities through [SECURITY.md](SECURITY.md); do not open public issues for secrets or live-execution risk.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). AI assistants and maintainers follow [AGENTS.md](AGENTS.md).

## License

See [LICENSE](LICENSE).
