# Cash-flow fixture provenance

`dietz-api.json` and `old-api.json` contain synthetic authenticated responses
from the local Worker and SQLite harness. `twr-core.json`, `unknown-core.json`,
`two-currency-core.json` and `stale-core.json` cover performance calculations.
The frontend uses these records to test rendering without broker calls.
