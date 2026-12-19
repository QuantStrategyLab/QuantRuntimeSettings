# `cashflow_method` Fixture Provenance

These JSON fixtures are synthetic PAPER payloads captured from `QuantStrategyLab/QuantRuntimeSettings` PR #712 (`dfb000246fb0a311621cec257ec07442a4c331a9`) with no real accounts and no outbound calls.

- `dietz-api.json`, `old-api.json`: authenticated synthetic HTTP -> SQLite -> API responses captured from the product API.
- `twr-core.json`, `unknown-core.json`, `two-currency-core.json`, `stale-core.json`: outputs generated directly from `performanceBlocks` / `applyCashflowPerformance`.

Frontend tests read these fixtures only for display rendering; the frontend does not recompute balances or returns.
