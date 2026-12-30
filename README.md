# QuantRuntimeSettings

QuantRuntimeSettings holds the versioned settings, validators and web console
for one software-run portfolio. The console and Telegram show operating state.
Cloud schedulers start trading jobs. Broker adapters report account facts and
handle execution.

- **Core** uses frozen rules for monthly fund allocation. The code calls it V2.
- **Intraday** takes long or short Nasdaq 100 exposure through leveraged ETFs.
  It has a small fixed share and closes positions every evening.
- **Trend** holds one trend-following fund at a small fixed share.

Each part can be off, shadow (records only), paper (broker practice account)
or live. A deterministic gate decides whether an operation is allowed. AI
review is advisory. A label, switch or `live_configured` flag grants no authority.

Older services still report balances and positions for the daily digest.
Their own strategy schedules are paused. They still need deployment, settings
sync, monitoring and stop controls.

## Install and check

Use Python 3.12 and Node 22. Run from the repository root in a virtual environment.

```sh
python3 -m pip install -e ./python build
python3 python/scripts/build_display_names.py --check
python3 python/scripts/build_config.py --check
python3 python/scripts/runtime_settings.py validate
python3 -m unittest discover -s python/tests -v
npm ci --prefix web/strategy-switch-console
npm ci --prefix web/strategy-switch-console/frontend
npm run test:operations --prefix web/strategy-switch-console
node tests/read_contract_boundaries_validation.mjs
```

The [validation workflow](.github/workflows/validate.yml) lists the remaining
Worker, account-fact and browser checks.

## Run locally

```sh
python3 python/scripts/runtime_settings.py render --redact-values
npm run dev:synthetic --prefix web/strategy-switch-console/frontend
```

Open [the synthetic Desk](http://127.0.0.1:4173/v2/?qa=ready). It uses local
fixtures. See the [Worker guide](web/strategy-switch-console/README.md) for
the build, routes and storage boundaries.

## Change settings

Edit `platform-config.json` for public catalog and target settings.
To retire a legacy scheduler, add its lifecycle ID to
[`retired_runtime_targets`](docs/runtime-target-lifecycle.md). Keep the
account and its balance reporting configured.
`display-names.config.json` supplies display overrides. Regenerate the
projections and review the diff.

```sh
python3 python/scripts/build_display_names.py
python3 python/scripts/build_config.py
git diff --check
```

Keep private bindings, accounts, credentials and operating records out of Git.
This repository must never generate market signals, place orders, certify
accounting results or authorize investment. A saved setting needs independent
runtime readback. A stop request alone cannot prove that orders have stopped.
See [pilot controls](docs/pilot-runtime-control.md) and the
[documentation index](docs/README.md).

## Contributing

Read [Contributing](CONTRIBUTING.md), the [code of conduct](CODE_OF_CONDUCT.md)
and [agent instructions](AGENTS.md). Report issues involving credentials or
execution risks through the [security policy](SECURITY.md).

## License

[MIT](LICENSE)
