# Offline producer → receiver contracts

This offline gate executes the **real upstream projection and strip functions**,
then sends their unchanged synthetic output through QRS's authenticated sync
handler, local Miniflare SQLite persistence, read model and balance history.
It does not run either publisher CLI, use credentials, contact a broker/cloud,
change publisher stripping, deploy, merge, or establish runtime adoption.

## Pinned evidence and current result

- [IBKR bd5c1a12d9cd0df8dbd88c1eb8b058b7b849990f](https://github.com/QuantStrategyLab/InteractiveBrokersPlatform/blob/bd5c1a12d9cd0df8dbd88c1eb8b058b7b849990f/scripts/publish_account_facts_from_report.py):
  `project_ibkr_account_facts_history` plus `strip_archive_only_keys`.
  The stripped contract is accepted. The pre-strip archive contract is accepted
  with `stocks_only`; this is **future publication compatibility**, not enabled
  publication. A newer real stripped projection clears latest holdings while
  previous-day holdings remain in durable history. Null net assets remain gaps.
- [Schwab 5b563ad3609eefd9cf431ead82d0f30c586645db](https://github.com/QuantStrategyLab/CharlesSchwabPlatform/blob/5b563ad3609eefd9cf431ead82d0f30c586645db/scripts/publish_account_facts_from_reports.py):
  `project_schwab_account_facts_history` plus `strip_archive_only_keys`.
  The stripped contract is accepted, balances/history remain readable, and absent
  cash stays absent. The unchanged archive contract is now accepted: each
  projected holding carries `currency_source: "owner_confirmed"`, explicitly
  validated and preserved by QRS in latest readback and durable daily history.
  Unknown keys and malformed provenance are rejected without changing accepted
  data. A newer stripped payload clears latest holdings and retains older evidence.
  This is **future publication compatibility**, not enabled publication.

The receiver baseline is QRS
[6070efb73cde35fd5ffafd5d3da196e04b462e42](https://github.com/QuantStrategyLab/QuantRuntimeSettings/commit/6070efb73cde35fd5ffafd5d3da196e04b462e42).
It is exercised from the current checkout so future receiver changes remain
visible against these pinned producer contracts. This complements the existing
`account_facts_validation.mjs` malformed-payload and rollback coverage, rather
than replacing it or duplicating the full validator matrix.

### Schwab provenance compatibility decision

QRS accepts the optional holding field `currency_source` only for Schwab, only
with the exact value `owner_confirmed`, and only alongside an explicit `USD`
currency. It does not infer a currency or add provenance to legacy rows lacking
this field. All other unknown row keys remain invalid, and IBKR's contract is
unchanged. Optional `avg_cost` remains independently decimal-validated.

The pinned producer's `_project_positions` accepts runtime currency `None` or
`USD` and explicitly marks the resulting USD as owner-confirmed. A boundary
projection that drops this field would discard that distinction. Preserving it
requires only a narrow receiver normalization/type extension, no producer edits,
new dependencies, storage migration or changes to broker execution. Existing
Schwab holdings without provenance remain readable for backward compatibility.

Keep current publisher stripping enabled. Receiver release needs separate
approval (the console deploys only via a manual `deploy-strategy-switch-console.yml`
`workflow_dispatch`, not on merge), followed by deployed-revision/read-only health
evidence and actual restricted runtime-report evidence, before any separately
approved publisher enablement.
See [holdings rollout and rollback](account-facts-holdings-rollout.md). After new
rows have been stored, a receiver downgrade that rejects `currency_source` can
also reject retained history; retain this compatibility unless a separate
migration/downgrade plan is approved. This suite does not establish production
adoption or execute an actual receiver downgrade.

## Explicit archive-only account snapshots

`POST /api/account-facts/history/sync` accepts one original account snapshot
history object using the same platform schemas, 64 KiB bound, read-model switch
and dedicated platform `Authorization: Bearer` token as ordinary sync. It is a
separate append-only path, not a freshness exception on `/api/account-facts/sync`.
Ordinary sync retains its receiver observation window (36 hours), current-source
binding and latest-write rules; a producer may independently impose a shorter
freshness limit.

The server resolves the account from the exact target and either its current
source or a source explicitly listed in the protected binding's
`history_source_binding_ids`. It still verifies the current account option,
platform-specific scope and native identity where present. A payload cannot
declare console identity, authorize a prior source, or change the protected
binding. `externalFlow` extensions are not accepted on this archive endpoint.
No new token, environment variable or storage table is required.

Original `observation_date`, `observed_started_at` and `observed_finished_at`
remain unchanged. The observation must be a past UTC date within the existing
366-date retention window (`historyRetentionCutoff(today)` through today);
today's date is reserved for ordinary sync. An observation
completed in the future is rejected without the
normal future-clock allowance. Receipt `updated_at` is not an observation time.
Only a missing daily row is inserted. An identical normalized replay returns
`unchanged: true`; any different value, time or source on an existing day returns
409 `account_facts_daily_conflict`. This path never replaces or deletes a daily
row, prunes retention, creates or changes a latest observation, or writes external
flows, native returns or executions. Normal live ingestion retains its existing
daily selection and retention behavior.

The successful ACK preserves `platform`, `account_key`, `target_id`,
`observation_date`, `observed_finished_at`, `ok: true`, `stored: true` and the
boolean `unchanged`, adding `historical: true` and `latest_unchanged: true`.
Callers must select an approved same-account archive and retain its original
timestamps; current credentials do not qualify an arbitrary historical source.
This HTTP/storage contract does not establish archive provenance or authorize a
production backfill. Receiver release precedes any separately scoped publisher
use. Disabling or downgrading the endpoint leaves accepted daily rows readable
through the existing qualified-source history path.

`tests/account_facts_history_receiver_validation.mjs` exercises authenticated
synthetic HTTP and local SQLite for all four existing platforms, exact replay,
conflicts, source rotation, identity, date bounds and latest isolation, with no
outbound requests. It runs within the existing `account_facts_validation.mjs`
entry point. It does not fabricate a return or infer complete cashflow coverage
from historical balances.

## Bounded identity-only history diagnostics

The existing authenticated history GET supports `projection=identity` for all
four configured platforms. It retains the exact configured account match,
unique protected binding and one or two consecutive UTC dates (`from` / `to`).
`currency` remains a required three-uppercase-letter query value; this projection
does not inspect or establish that currency's financial coverage.

The Durable Object selects only date, observation time, target, source and scope
metadata, never `payload_json`. Existing Schwab fields remain: observation date
and time, current target/source/scope comparisons, and null `record_revision`.
The additive `row_present` distinguishes an absent date from a stored row;
ambiguous duplicate records remain null. `source_binding_id_trusted` means only
membership in the current or explicitly qualified historical source list; the
target and scope comparisons must be considered separately.

`stored_source_binding_sha256` is computed by the HTTP layer from a unique
present row's original lowercase 64-hex source id. The private stored source id
is never included in HTTP. Missing, malformed or ambiguous metadata does not
produce a fingerprint. The response is rebuilt from permitted fields; it does
not echo storage/error objects, native account identities or financial payloads.
Valid original UTC ISO timestamps ending in `Z` or `+00:00`, with up to six
fractional digits, are preserved. Unknown or invalid timestamps remain null.

This projection changes no write, source qualification or normal history filter.
A stored hidden day can conflict with archive replay even when ordinary GET
does not show a point. These metadata distinguish absence, identity mismatch and
unqualified source; they do not prove that a same-source row contains usable
balances for a requested currency. Such a remaining question needs a separate
bounded field-shape inspection, not a permissive overwrite.

## Reproduce

The two report templates under `tests/fixtures/producer_contract/` contain only
invented account identifiers, balances and holdings. Service/profile strings that
upstream treats as constants are contract identifiers, not evidence of access.
The source manifests record repository, exact Git revision, path and SHA-256 of
the imported file. No production source is vendored and no runtime dependency or
runtime configuration is added. Regeneration fails on a different checkout HEAD
or changed projection bytes. Deliberate pin updates require reviewing both source
and digest changes, then rerunning this test; `main` is never used in CI.

After obtaining these two repositories and checking out the exact revisions
above (network setup only), run from QRS:

```sh
npm ci --prefix web/strategy-switch-console
python3 tests/generate_producer_contract.py --ibkr ../InteractiveBrokersPlatform --schwab ../CharlesSchwabPlatform > /tmp/contract-a.json
python3 tests/generate_producer_contract.py --ibkr ../InteractiveBrokersPlatform --schwab ../CharlesSchwabPlatform > /tmp/contract-b.json
cmp /tmp/contract-a.json /tmp/contract-b.json
CLOUDFLARE_CF_FETCH_ENABLED=false node tests/producer_receiver_contract_validation.mjs ../InteractiveBrokersPlatform ../CharlesSchwabPlatform
node tests/account_facts_validation.mjs
python3 python/scripts/runtime_settings.py validate
python3 -m unittest discover -s python/tests -v
git diff --check
```

The generator's default `--now` is fixed for reproducibility. The roundtrip test
passes the current UTC time **into synthetic report generation before projection**
to exercise production freshness gates without rewriting projected output.
All report times and report-path provenance are generated consistently. Previous
observations are within the receiver's 36-hour window and on older UTC days.

Both imported scripts have stdlib-only imports and a guarded CLI entry point.
Before importing them, the generator clears the environment and installs
fail-on-call guards for sockets, HTTP and subprocess creation. It checks that no
guard was called, even if upstream catches a raised error. Receiver outbound
fetches are likewise blocked and counted. Only Miniflare's local transport is
used. CI fetch/install steps require network; projection and roundtrip assertions
are offline. Source checkout failures fail CI; they are never reported as skipped
or successful coverage. No generated account payload is uploaded as an artifact.
