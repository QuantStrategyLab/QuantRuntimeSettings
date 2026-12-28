# Account-identity inventory reader

The account-identity inventory reader enumerates the retained account-identity
state of the strategy-switch console's two named Durable Objects without writing
anything. It produces private identity and provenance projections, counts and
completeness receipts. An offline assembler turns a collected export into a
private mapping and a sanitized summary.

The reader is an observation tool. Its output grants no trading, settings,
approval, control or deployment authority. Reading a pending operation never
settles, retries or renews it.

## Scope

| Store | Covered by | Notes |
| --- | --- | --- |
| SQL tables in `runtime-instances` and `console-kv-directory-v1` | `schema`, `sql`, `finalize` sections | A fixed server-side table allowlist. Unknown tables are named and counted, not paged. |
| Durable Object KV in both objects | `do_kv` section | Every retained key, with an identity projection per known family; unknown keys are named and flagged without their values. |
| Worker KV namespace | Optional `kv` section, or the provider API | Direct `list`/`get` only. Values are fetched only for reviewed identity-bearing families. |
| Deployed configuration bindings | Optional `env` section | Only `STRATEGY_SWITCH_ACCOUNT_OPTIONS_JSON`. |
| External files, GCS archives, publisher configuration | Not covered | Needs owner-supplied evidence. The assembler reports this group as `external_evidence_required`. |

## Route contract

`GET /api/admin/account-identity-inventory` is dispatched by the Worker before
every ordinary console handler.

- Authentication uses the existing signed console session (`readSession`), which
  only verifies the cookie and reads the auth configuration. An expired or
  altered cookie returns `401`; a signed-in non-admin returns `403`. There is no
  login redirect and no cookie refresh.
- Only `GET` is accepted. A cross-origin `Origin` or a `Sec-Fetch-Site` other
  than `same-origin`/`none` is rejected. There are no CORS headers.
- Every response carries `Cache-Control: private, no-store`.
- No frontend page mounts this route. Fetch it directly; do not load
  `/api/config`, the inbox, settings, fresh readback, controls or credential
  pages to collect an inventory.

| `section` | Parameters | Result |
| --- | --- | --- |
| `manifest` | none | Allowlisted objects, tables, page bounds and which optional sections are enabled. |
| `schema` | `object` | Schema manifest: `schema_state` (`schema_absent`, `partial`, `current`), per-table presence, exact missing and unexpected columns, primary key, row and null-key counts, other schema objects, alarm. Returns a sealed `scan` token. |
| `sql` | `object`, `table`, `page_size`, then `scan` or `cursor` | One page of identity projections ordered by the full primary key. |
| `do_kv` | `object`, `page_size`, then `scan` or `cursor` | One page of DO-KV entries in key order. |
| `finalize` | `object`, `scan` | Re-reads schema and counts and reports whether the object is still identical to the scan baseline. |
| `kv` | `page_size`, `cursor` | One Worker KV listing page. Disabled unless `ACCOUNT_IDENTITY_INVENTORY_KV_ENABLED` is `true`. |
| `env` | none | The account options binding. Disabled unless `ACCOUNT_IDENTITY_INVENTORY_ENV_ENABLED` is `true`. |

`object` is `runtime` (the `runtime-instances` object) or `directory` (the
`console-kv-directory-v1` object). `page_size` is 1–500 for SQL and DO-KV
(default 100) and 1–100 for KV (default 50). Unknown parameters, repeated
parameters, unknown sections, objects or tables, caller-supplied SQL and
caller-selected environment names are rejected with fixed error codes. Errors
never echo stored values, statements, cookies or provider text.

## Collection runbook

Run only against a deployed version that contains this reader, with an admin
console session, and write the output to protected storage.

1. Request `section=manifest`.
2. For each object (`runtime`, `directory`):
   1. Request `section=schema&object=<object>` and keep the returned `scan`.
   2. For every present table in the paging allowlist, request `section=sql`
      with `table`, `page_size` and `scan`, then follow `cursor` until it is
      `null`.
   3. Request `section=do_kv` with `scan`, then follow `cursor`.
   4. Request `section=finalize&object=<object>&scan=<scan>`. On a `409` or
      `stable: false`, discard that object's pages and restart it.
3. If enabled, collect two complete `section=kv` passes and one `section=env`
   response.
4. Save every request and response as one export file:

```json
{
  "format": "qsl_account_identity_inventory_export.v1",
  "responses": [
    { "request": { "section": "schema", "object": "runtime" }, "status": 200, "body": { "...": "..." } }
  ]
}
```

5. Assemble offline:

```bash
node web/strategy-switch-console/inspect_account_identity_inventory.mjs "$PRIVATE_EXPORT" \
  --private-out "$PROTECTED_DIR"/mapping.json --summary-out "$PROTECTED_DIR"/summary.json
```

The assembler makes no network request. It checks page chains and terminal
receipts, duplicate keys, and page totals against schema and finalize counts.
