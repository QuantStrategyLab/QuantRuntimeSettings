# Account mapping authority

Protected policy groups deployments by physical account and classifies each
account as `eligible` or `display_only`. Eligibility alone cannot enable
management. A saved draft has no effect until applied. No management state
grants trading, deployment or strategy approval.

## Readbacks

`GET /api/admin/account-management` requires an admin session and rejects
query parameters. The Worker reads `/internal/account-management-read` before
storage initialization. The response uses `qsl_account_management_readback.v1`.
A cold or unreadable instance can return HTTP 200 with unavailable status.
Check grouping completeness, conflicts, evidence state and applied revision.

The synchronous [live resolver](../web/strategy-switch-console/application/runtime_instances/account_management.js)
checks processing eligibility inside the Durable Object. The
[offline projection](../web/strategy-switch-console/application/runtime_instances/mapping_projection.js)
uses the [retained inventory](account-identity-inventory.md), including
records outside the active roster. Live readback cannot establish full
inventory coverage.

## Commands

- `POST /api/account-settings` stores a management draft with identity,
  membership and revision checks. The applied revision is independent.
- `POST /api/account-settings/management/apply` checks the request, current
  policy, instance, draft and applied revisions. The transaction records
  the decision across deployments of the same physical account.
- `POST /api/internal/account-mapping-policy` is a separate protected
  provisioning path. Browser settings cannot supply policy authority.

Use [the cohort rules](../web/strategy-switch-console/application/account_mapping/management_cohort.js)
for totals. Missing or conflicting membership must stay visible. An unavailable
total is not zero. Never use a display label to merge accounts or fill gaps.

Run `npm run test:operations --prefix web/strategy-switch-console` from the
repository root for policy, inventory and projection checks.
