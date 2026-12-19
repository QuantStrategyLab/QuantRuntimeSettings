# Runtime report to execution-evidence projection

`python/scripts/execution_evidence_projection.py` builds the input contract for
the Strategy Switch Console's read-only execution-evidence board. It is shared
across all platform runtimes; it has no broker adapter, trading API, account,
order, position, capital, credential, or network-publishing capability.

Only an eligible `runtime_report.v1` record is projected. Eligibility requires:

- an allowed platform and strategy domain;
- a self-attested `runtime_release_receipt` with a 40-character strategy
  revision;
- an internally consistent target lane (`paper` or `live`) and `dry_run`
  value; and
- a valid report timestamp.

The projection deliberately copies none of `summary`, `diagnostics`,
`artifacts`, or runtime error text. Its deployment identifier is a stable
digest, so service and account-like labels are not exposed in the console.

An eligible report proves only that this runtime loaded the displayed strategy
revision for the configured lane. It does **not** prove market-data quality,
broker acceptance, submitted orders, fills, positions, or capital usage. For
that reason every projected record sets `target_data` and `target_execution` to
`pending` and uses `parked` with
`target_execution_evidence_missing`. The projection never emits an autonomous
paper/shadow recommendation or a live approval.

## Optional execution receipt

Runtimes may attach `qsl_execution_receipt.v1` to `runtime_report.v1`. Only nine fixed outcomes are allowed: not due, no orders, risk blocked, submitted, broker acknowledged, partially filled, filled, reconciliation required, or failed, together with the minimal broker confirmation state and timestamp. The receipt never contains account IDs, order IDs, symbols, prices, quantities, holdings, capital, raw error text, or credentials.

The projector accepts a receipt only when its platform, strategy, 40-character revision, execution lane, content digest, and time window match the enclosing runtime report. Missing, legacy, tampered, or mismatched receipts are never inferred as success: missing stays `pending`, failed or reconciliation-required becomes `unavailable`, and valid receipts mark only that the reported outcome was recorded (`verified`). In all cases the recommendation remains `parked` and grants no paper, canary, or live authority.

Reports older than its bounded freshness window (36 hours by default), or more
than five minutes in the future, are discarded. The output's `generated_at`
retains the oldest accepted report timestamp rather than the collector time, so
collection cannot make old evidence appear current.

The script writes a local JSON file only. The reusable composite Action at
`actions/publish-runtime-execution-evidence` performs the optional publishing
step. Its caller must first authenticate with its existing GitHub OIDC
workload identity, and must provide a distinct
`EXECUTION_EVIDENCE_SYNC_TOKEN` through the protected Actions secret store.
The Action lists at most 100 recent report objects, reads no report outside the
configured platform prefix, and POSTs only the generated snapshot to
`/api/internal/sync-execution-evidence-source`. It does not need or create a
long-lived GCP key. Credentials and runtime-report object URLs must never be
added to this repository or emitted to logs.

The Action requests a receipt with a fresh, opaque
`X-QSL-Execution-Evidence-Receipt` identifier. The receiver echoes it as
`receipt_id` after saving the snapshot and includes it in the existing
best-effort audit entry. The Action validates the HTTP status and matches the
identifier, source, schema, deployment count, and report timestamp against the
upload. It logs only the status, count, and opaque identifier. A zero count
means an empty projection. An unverified or missing receipt leaves the upload
outcome uncertain. The Action does not retry that upload.

Deploy the compatible receiver before changing a caller to the new Action
version. Requests without the receipt header keep the previous response and
audit format. The audit remains bounded and can omit a successful upload.

## Producer adoption boundary

The execution receipt is a shared contract; platforms must not guess fills to appear complete. Each runtime translates only directly observed, verifiable fields, and all strategies and plugins reuse the same platform adapter.

| Platform runtime | Highest publishable fact | Never inferred |
| --- | --- | --- |
| IBKR | Partial or complete fills from explicit reconciliation; otherwise submitted or reconciliation required | Local execution markers or Gateway connectivity do not prove fills |
| LongBridge | Submitted or reconciliation required | `action_done` does not prove broker acknowledgement or fills |
| Charles Schwab | Accepted order remains reconciliation required | Order acceptance does not prove fills |
| Firstrade | Submitted, risk/funding blocked, or reconciliation required | Strategy cycle stage does not prove fills |
| Binance | Explicit API status (acknowledged, partially filled, or filled) | Intent, notification, state write, or timeout does not prove fills |

Network errors, timeouts, and partial results degrade conservatively to `reconciliation_required` or `failed/not_observed`, never to "no orders submitted". If a runtime target lacks a complete self-attested `strategy_release`, the producer may continue running its existing strategy but must omit the receipt; the console displays missing evidence and grants no recovery, scaling, canary, or live authority.

QMT is disabled/dry-run and Alpaca handles research/data only, so neither is an active execution-receipt producer. Until a platform has a controlled broker execution lane, a 40-character release attestation, and read-only report publication, the console displays it as non-executable or not applicable.

To onboard a new platform, strategy, or plugin:

1. Use `resolve_execution_receipt_fact` and `attach_runtime_execution_receipt` from `QuantPlatformKit` with directly observed facts only.
2. Include a self-attested release in the runtime report matching `RUNTIME_TARGET_JSON`.
3. Add positive and negative unit tests for the adapter without modifying orders, positions, permissions, or environment settings.
4. Publish read-only snapshots using the pinned `publish-runtime-execution-evidence` Action in this repository.
5. Verify that the console receipt matches the source report before following the separate paper, canary, or live admission process.
