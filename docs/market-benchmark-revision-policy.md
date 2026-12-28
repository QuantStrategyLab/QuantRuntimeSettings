# Market benchmark history

`GET /api/market-benchmark` reports `inception_date` as the earliest valid
persisted index observation. ETF rows alone leave this value `null`.
Invalid observations cannot establish inception.

## Frozen closes

The sync producer appends completed sessions. An exact replay keeps the
stored close. For `yahoo_chart_v8`, a same-source relative difference of at
most 0.0001 (0.01%) also keeps the stored value. A larger difference or
source conflict blocks the entire batch, including new observations.

For a historical window, `Sync Market Benchmark Closes` accepts `from_date`
and `through_date` together. Both are inclusive New York dates before today.
The pair overrides `range` and excludes `apply_revision`. A historical set
requires at least one candidate and accepts at most 64. Historical sync uses
the same frozen keys and sync credential.

## Portfolio report inputs

The scheduled `performance` run publishes `raw.*`, `split.*` and `dividend.*`
observations in date order, up to 21 complete observations per request.
Raw prices reverse subsequent splits in the response. Dividends are gross
amounts per old share on the ex-date. Only completed XNYS sessions with
valid bars qualify for explicit no-action entries.

The close policy covers raw prices. A changed split or dividend retains
the stored value and appears in `differences` while new days can append.
These series are separate from the public price curves. Price closes alone
cannot establish a total return.

## Approved revisions

`revision_proposal` produces a proposal without writing. With `apply_revision`
the workflow rebuilds the proposal and requires a matching
`approved_proposal_sha256`. The default `apply_dry_run=true` logs hashes
and counts. An approved write uses `POST /api/market-benchmark/revision`
with the dedicated `MARKET_BENCHMARK_REVISION_TOKEN`. The endpoint returns
503 when the token is absent. It checks replacement values against the
approved proposal, updates matching rows and appends to
`market_benchmark_revision_ledger`. Reapplying the same proposal returns 409.
