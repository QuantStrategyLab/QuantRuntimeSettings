# Console KV discovery

The directory Durable Object serializes key registration and bounded discovery.
Its manifest identifies records. The original source still determines identity,
freshness and authority. A failed or incomplete scan cannot establish an empty
queue or zero activity.

`GET /api/admin/kv-directory` exposes status and timing without disclosing
keys, cursors or raw provider errors. The status command reads existing
metadata. Ordinary dispatch can initialize storage under
[ADR 0002](../../docs/adr/0002-observation-and-identity-boundaries.md).

Scheduled maintenance and an authenticated same-origin admin POST can advance
a scan. A complete manifest can serve readers while reconciliation continues.
The directory tracks missed keys across complete scans and backs off after
failures. A quota error cannot justify marking an incomplete directory complete.

[The implementation](kv_directory.js) defines the recognized prefixes and
the limits for `KV_DIRECTORY_RECONCILE_SECONDS`, `KV_DIRECTORY_PAGE_DELAY_SECONDS`,
`KV_DIRECTORY_RETRY_SECONDS` and `KV_DIRECTORY_MAX_KEYS`.
Run `node tests/kv_directory_validation.mjs` from the repository root.
