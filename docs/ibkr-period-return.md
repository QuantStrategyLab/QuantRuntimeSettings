# IBKR native interval return

`POST /api/account-facts/period-return/sync` accepts a bound
`ibkr_account_period_return.v1` observation. The receiver checks the
IBKR credential, target, source binding, account scope and native identity.
It checks that `ChangeInNAV.twr` in percent divided by 100 equals the
reported ratio exactly.

The Durable Object keeps the latest interval per account. It rejects stale
writes and conflicting values at the same instant. A changed binding hides
the old interval. `GET /api/account-facts` exposes the verified interval,
method, currency and return without the native identifier.

Use the value only for its stated dates. A historical interval cannot supply
a missing daily series or explain a cash flow. Run
`node tests/ibkr_period_return_validation.mjs` from the repository root.
