# M0 Research Ledger v1

`qsl_m0_research_source_snapshot.v1` and `qsl_m0_research_ledger.v1` define the read-only boundary between `QuantAdvisorResearch` and runtime settings.

They accept only closed, validated `qsl.m0_research_hypothesis.v1` entries produced by the advisory research system. This is not a strategy selection, allocation, runtime target, platform routing, or order contract; the implementation does not import the QPK selector and never invokes schedulers, brokers, or execution components.

## Source snapshot

Each source snapshot summarizes one upstream advisory report:

```text
schema_version: qsl_m0_research_source_snapshot.v1
source_id: stable transport source identifier
source_report_digest: advisory report SHA-256
generated_at / computed_at / data_status
hypotheses: [qsl.m0_research_hypothesis.v1, ...]
errors: [safe error code, ...]
```

Every hypothesis in a snapshot must:

- match the closed M0 field set with `authority=research_only`, `no_order=true`, and `permitted_next_step=research_validation_only`;
- carry a valid 7-day expiry, consistent `as_of` and generation timestamps, and source report / source item SHA-256 digests;
- match the enclosing snapshot's `source_report_digest`; and
- omit accounts, positions, weights, orders, routes, platforms, runtimes, secrets, and execution fields.

Snapshots must not relabel expired ideas as fresh signals. A `ready` source must supply timestamps and a report digest with empty `errors`; an `unavailable` source must carry no hypotheses. Source, subject, theme, and hypothesis identifiers use the same character set as `QuantAdvisorResearch` and reject `=`. M0 v5/v6 provenance pairs are closed:

- v5 requires `model_recommendations.v5` and `source_input_digest=null`;
- v6 requires `model_recommendations.v6` and a SHA-256 `source_input_digest`.

## Aggregation behavior

`aggregate_m0_research_sources(snapshots, now=...)` is a deterministic pure function:

1. Validate every source; invalid sources emit safe error codes without contaminating valid ledger entries.
2. Merge identical observations by `(subject.kind, subject.identifier, source_report_digest)` while preserving all `source_ids`.
3. Reject conflicting payloads for the same subject and source digest fail-closed as `m0_source_subject_collision`.
4. Keep observations from different reports for the same subject separate. Flag `horizon_conflict.status=conflict` only when **current fresh** observations disagree on `primary_horizon`. Project expired observations separately as `historical_stale_horizon_drift` (`drift` only when a fresh baseline exists and a stale horizon differs; an all-stale subject reports `unavailable` rather than inventing a current conflict). Both fields inform manual research triage and are never trading signals.
5. Derive `fresh`, `stale`, or `unknown` from `now` and `expires_at`; a `stale` source is never promoted to `fresh`.
6. Reject any source whose `generated_at` or `computed_at` is later than `now` fail-closed as `m0_source_future_timestamp`.

The output ledger always fixes:

```text
authority: research_only
no_order: true
permitted_next_step: research_validation_only
```

The console can display subjects, provenance, expiry, and horizon conflicts without gaining strategy-switch, platform-control, or execution authority. Promoting any idea into a research task requires the separate P1–P3 intake flow with bound data, backtests, and audit evidence.
