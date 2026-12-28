# Strategy switch console

The Worker serves the Desk, authenticates readers, receives broker observations
and forwards authorized control requests. The page covers one portfolio.
Historical strategy identifiers still select the correct settings and receipts.

## Local development

Run from this directory with Node 22.

```sh
npm ci
npm ci --prefix frontend
npm run dev:synthetic --prefix frontend
```

Open [the synthetic Desk](http://127.0.0.1:4173/v2/?qa=ready).
`frontend/scripts/dev-synthetic.mjs` serves local fixtures and keeps simulated
changes in memory. It does not load the Worker or contact brokers.
Stop the server before running a separate browser smoke test on the same port.

```sh
npm run build --prefix frontend
npm run sync:v2-assets
npm run test:operations
node ../../tests/read_contract_boundaries_validation.mjs
node ../../tests/account_facts_validation.mjs
```

`sync:v2-assets` embeds the frontend build in `v2_asset_map.js`.
Regenerate catalog and display assets from the [repository root](../../README.md).
Review generated changes before release.

## Request handling

- [worker.js](worker.js) serves the page at `/` and static assets under `/v2/`.
  Login and callback use GitHub. A signed session identifies the viewer.
  Admin actions also check permissions. A read-only verification session cannot
  submit commands.
- [The operation registry](application/read_contracts.js) classifies routes
  and Durable Object actions. Use it with the [API guide](../../docs/console-api.md)
  and [ADR 0002](../../docs/adr/0002-observation-and-identity-boundaries.md).
- `STRATEGY_SWITCH_CONFIG` holds configuration and source snapshots.
  The `STRATEGY_SWITCH_RUNTIME_INSTANCES` binding provides serialized state
  for account settings, operations, receipts and the [KV directory](kv-directory.md).
  A missing source must remain distinguishable from a verified empty result.
- [Pilot controls](../../docs/pilot-runtime-control.md) use separate requests
  and readbacks. A dispatch acknowledgement cannot confirm a pause, cancellation
  or recovery. Keep the independent stop path available.
- [Telegram](../../docs/telegram-bot-readonly.md) reads the same projections.
  The [daily digest](../../docs/unified-daily-notification.md) runs on Cloud Run.

## Configuration boundary

[wrangler.toml.example](wrangler.toml.example) names the bindings.
Use protected configuration for session secrets, allowed logins, account
options, repository access and producer tokens. Keep private configuration,
payloads and logs out of source control. Use synthetic data for screenshots.
A build or saved draft does not change a broker schedule.
