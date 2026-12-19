# M0 Research Publisher Envelope v1

`python/scripts/build_m0_research_publisher_envelope.py` is the **offline** publisher builder for the M0 research ledger. It reads one closed `qsl_m0_research_source_snapshot.v1` file and invokes `m0_research_ledger` to produce `qsl_m0_research_ledger.v1`. It does not import selectors, platform configs, schedulers, brokers, strategy switches, or execution code.

The output is a strict `qsl_m0_research_publisher_envelope.v1` document:

```json
{
  "schema_version": "qsl_m0_research_publisher_envelope.v1",
  "producer": {
    "repository": "QuantStrategyLab/QuantRuntimeSettings",
    "revision": "<40-char immutable git revision>"
  },
  "source_artifact": {
    "repository": "QuantStrategyLab/QuantAdvisorResearch",
    "revision": "<40-char immutable git revision>",
    "run_id": "<immutable run id>",
    "artifact_id": "<immutable artifact id>",
    "sha256": "<SHA-256 of the exact input snapshot bytes>"
  },
  "ledger_sha256": "<SHA-256 of canonical ledger JSON>",
  "ledger": { "...": "qsl_m0_research_ledger.v1" }
}
```

`producer` and `source_artifact` accept only the fields shown above (no tokens, accounts, platforms, strategies, weights, positions, orders, or runtime targets). `ledger_sha256` is the SHA-256 of compact sorted UTF-8 canonical JSON (`allow_nan=false`). `generated_at` and `computed_at` must match as whole-second UTC `Z` timestamps so identical inputs always produce byte-identical envelopes.

Although offline snapshot inputs may be up to 2 MiB, the final canonical envelope body must not exceed **262,144 bytes (256 KiB)** (measured on the exact UTF-8 JSON body without any trailing newline). Oversized envelopes fail closed with `publisher_envelope_size_exceeded` before writing locally or making any network call, matching the Worker ingress cap.

## Offline build (default)

```bash
python3 python/scripts/build_m0_research_publisher_envelope.py \
  --source-snapshot /safe/input/m0-source.json \
  --output /safe/output/m0-envelope.json \
  --source-artifact-repository QuantStrategyLab/QuantAdvisorResearch \
  --source-artifact-revision 0123456789abcdef0123456789abcdef01234567 \
  --source-artifact-run-id 123456789 \
  --source-artifact-id m0-source-snapshot \
  --source-artifact-sha256 "$(sha256sum /safe/input/m0-source.json | awk '{print $1}')" \
  --producer-repository QuantStrategyLab/QuantRuntimeSettings \
  --producer-revision 89abcdef0123456789abcdef0123456789abcdef \
  --now 2026-08-29T12:00:00Z
```

Default mode writes only to `--output`, makes no network requests, and reads no environment variables. Inputs are capped at 2 MiB, duplicate JSON keys are rejected, and raw input bytes must match `--source-artifact-sha256`.

## Explicit publish (`--publish`)

Publishing is opt-in. Only when `--publish` is passed **and** both dedicated environment variables are set does the builder POST once to the HTTPS endpoint after writing the local file:

```bash
export QSL_M0_RESEARCH_LEDGER_PUBLISH_URL='https://research-console.example/api/internal/sync-m0-research-ledger'
export QSL_M0_RESEARCH_LEDGER_PUBLISH_TOKEN='dedicated-publisher-token'

python3 python/scripts/build_m0_research_publisher_envelope.py ... --publish
```

The URL must be HTTPS with no userinfo, query, or fragment. The bearer token is read only from `QSL_M0_RESEARCH_LEDGER_PUBLISH_TOKEN` and never written to envelopes, stdout, errors, or logs. Missing variables or HTTP errors fail closed. Receivers independently revalidate schema, metadata, `ledger_sha256`, and the fixed `research_only` / `no_order` policy; receiving or displaying research never authorizes shadow, paper, or live execution.

## Scheduled publication of verified QAR reports

`.github/workflows/publish-m0-research-ledger.yml` is the sole cross-repository M0 publishing entry point. It runs Sundays at 20:20 UTC (after the 12:30 UTC QAR weekly run and 13:00 UTC site build) and accepts only a successful scheduled `main` QAR artifact from the last 12 hours; otherwise it fails closed without republishing stale data. `workflow_dispatch` supports recovery/replay by requiring an explicit successful QAR `Weekly Intelligent Advisory Review` run ID.

The workflow must run on `refs/heads/main` using the `main`-only GitHub Environment `m0-research-publisher`, reading exclusively from:

- Repository: `QuantStrategyLab/QuantAdvisorResearch`
- Workflow: `Weekly Intelligent Advisory Review` (ID `285971223`)
- Artifact: `weekly-model-recommendations`
- Entry: single file `m0_research_source_snapshot_YYYY-MM-DD.json`

Before downloading, the workflow uses a short-lived GitHub App installation token to verify run ID, success conclusion, workflow identity, `head_repository`, `head_branch=main`, allowed event (`schedule` or `workflow_dispatch`), immutable `head_sha`, and artifact binding. After download it rejects unsafe ZIP paths, missing/multiple snapshots, snapshots over 2 MiB, invalid schema/source ID, or invalid report digests, then passes the computed raw-byte SHA-256 to the builder for independent re-verification.

### Required Environment bindings (`m0-research-publisher`)

| GitHub setting | Builder env var | Purpose |
| --- | --- | --- |
| var `M0_RESEARCH_SYNC_URL` | `QSL_M0_RESEARCH_LEDGER_PUBLISH_URL` | HTTPS ledger receiver URL |
| secret `M0_RESEARCH_SYNC_TOKEN` | `QSL_M0_RESEARCH_LEDGER_PUBLISH_TOKEN` | Dedicated receiver bearer token |
| var `QAR_ARTIFACT_READER_APP_ID` | — | Private GitHub App ID installed only on QAR (`Actions: Read-only`) |
| secret `QAR_ARTIFACT_READER_APP_PRIVATE_KEY` | — | PEM private key for the reader App |

Keep all four scoped to `m0-research-publisher` (never repository-level). Keep `M0_RESEARCH_SYNC_TOKEN` mirrored as a dedicated secret in `runtime-strategy-switch` for Worker deployment; rotate by updating `runtime-strategy-switch` and deploying the Worker first, then updating `m0-research-publisher` and publishing a verified ledger. Requests send `User-Agent: QSL-M0-Research-Publisher/1.0`. Replaying an identical `source_artifact.sha256` returns `200` with `replayed: true` without rewriting KV; duplicate runs with different artifacts or regressive timestamps return `409`.
