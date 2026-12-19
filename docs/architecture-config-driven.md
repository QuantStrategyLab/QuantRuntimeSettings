# Configuration-Driven Architecture

See [README.md](README.md) for the documentation index and [ARCHITECTURE.md](ARCHITECTURE.md) for the current package layout.

## Three-layer configuration model

Platform metadata, market domains, and strategy profile capabilities live in `platform-config.json` rather than hardcoded lists across the Worker and frontend:

```text
platform-config.json (single source of truth: platforms, domains, strategies)
  -> python/scripts/build_platform_config.py (build-time asset generation)
  -> Worker GET /api/config (runtime delivery to the console frontend)
```

Adding a platform, strategy profile, or market domain updates the catalog and regenerates derived console assets (`python python/scripts/build_platform_config.py`); frontend controls and backend capability checks derive behavior from the declared capability flags. Modifying the catalog does not mutate existing account settings or deployed targets.

## Retired production option overlay

The production option overlay no longer has selectable profile defaults. Switch requests omitting its mode use `current` and write no option variables. Explicit `enabled` requests are rejected with a migration message; `disabled` writes false switches and clears legacy option values. Existing nonempty option recipes, budgets, or enabled flags must be migrated deliberately; these configuration checks do not inspect or resolve broker positions, orders, assignment, or settlement obligations.

## Frozen strategy selection

Setting `frozen: true` on a strategy in `platform-config.json` excludes it from new account drafts, runtime-instance choices, and switch requests across all execution modes, even if a stored KV catalog predates the field. Historical facts, stop controls, and the disabled-target migration path remain available; legacy continuity remains restricted to reconciliation or risk reduction under its existing baseline checks.

## Private infrastructure inputs

- Notification inventory uses `notifications.quant_sentinel.gcp_projects_ref` backed by private `QSL_NOTIFICATION_GCP_PROJECTS_JSON` (JSON array of project IDs); the console projection never exposes it.
- Digest permission and artifact evidence workflows require secrets `GCP_PROJECT_ID`, `GCP_WORKLOAD_IDENTITY_PROVIDER`, and `GCP_WORKLOAD_IDENTITY_SERVICE_ACCOUNT` (plus `DIGEST_STORE_BUCKET` for the permission probe); missing inputs stop before cloud auth.
- The Worker requires private binding `HK_STOP_GCP_PROJECT_ID` with exact project match before accepting an HK stop result.
- Daily setup health diagnostics use `STRATEGY_SWITCH_CONSOLE_URL`; missing or invalid values leave the observation unknown without altering the setup decision.
- The human-run promotion signer requires explicit `GCP_PROJECT_ID` and verifies private root records against an independently pinned digest; see [promotion roots](p0_control_roots/gcp/README.md).
