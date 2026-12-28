# Synthetic console development

Install the locked frontend dependencies, then run:

```sh
npm ci --prefix web/strategy-switch-console/frontend
npm run dev:synthetic --prefix web/strategy-switch-console/frontend
```

Open `http://127.0.0.1:4173/v2/?qa=ready`. The server listens only on loopback,
does not load `.env` files or the Worker, and serves invented accounts and
proposals. It does not fetch market data, use credentials, or forward requests.
All API writes return 405; unknown API reads return 503. Sign-in is unavailable.

The page is the Meridian Desk. `/api/session` carries `server_time` and
`time_zone`, and `/api/desk/*` (ribbon, overview, accounts, portfolio, performance,
credentials, switch targets and their strategies, alert delivery) serves the
Desk's own fixtures through the same normalisers the runtime guards expect, so
the page renders without a Worker. `/api/overview-fx` and read-only
`/api/account-settings` are served for the same page. `/api/desk/alerts` and `/api/desk/logs` have no route and return 503; the
Desk shows them as not connected and never renders fixtures for them.

Scenarios, one at a time (a scenario stays active until the next navigation
with a `qa` parameter):

- `ready`: signed in, all Desk reads fresh.
- `reader`: signed in without admin rights. `anonymous`: signed out, so the
  Desk shows its sign-in card. `session-error`: the session read fails and the
  Desk shows "Cannot confirm access".
- `source-stale`, `api-stale` or `degraded`: every `/api/desk/*` read returns
  its degraded fixture (stale and unknown reads).
- `source-error` or `desk-fail`: every `/api/desk/*` read returns 503.
- `pilot-running`: PAPER, LIVE and the intraday part run normally.
  `pilot-intraday-paused`, `pilot-intraday-shadow` and
  `pilot-intraday-unreadable` change the intraday part only.
  `pilot-live-unconfirmed`: a LIVE stop without confirmation. In every other
  scenario the trading state is unknown.
- `config-error`, `no-accounts`, `many-decisions` and the `performance*`
  scenarios only affect the legacy `/api/*` fixtures used by the Worker tests.

Check the four areas, browser Back/Forward, light/dark themes, keyboard focus
and 360/390px mobile widths. Review the dev request log at
`/__qa/requests` to confirm no API writes were accepted. Stop with Ctrl-C.

This dev server is not included in the production bundle. It verifies rendering
and read-only interaction, not backend authorization, real balances, order
submission, or production recovery.
