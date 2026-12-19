# QuantStrategyLab Developer Standards

## Architecture overview

```text
QuantRuntimeSettings (configuration + Strategy Switch Console)
├── platform-config.json              <- Single source of truth (edit here)
├── python/scripts/build_platform_config.py <- Asset generator
├── web/strategy-switch-console/      <- Cloudflare Worker + Desk frontend
└── .github/workflows/                <- CI checks; manual workflow_dispatch deploy

Strategy repositories (independent)
├── CnEquityStrategies                -> cn_equity domain
├── UsEquityStrategies                -> us_equity domain
├── HkEquityStrategies                -> hk_equity domain
└── CryptoStrategies                  -> crypto domain

Execution platforms (independent)
└── IBKR / Charles Schwab / Firstrade / LongBridge -> us_equity, hk_equity
```

## Configuration workflow

All platform metadata, market domains, and strategy profile capabilities are declared in `platform-config.json`. Never hardcode platform names, colors, repositories, account options, or capability lists in `web/strategy-switch-console/frontend/src` or `worker.js`, and never hand-edit generated files such as `strategy_profiles_asset.js` or `config.js`.

### Adding or updating a platform, strategy, or domain

1. Edit the corresponding section (`platforms`, `strategies`, or `domains`) in `platform-config.json`.
   - Platform `capabilities` flags (`margin_policy`, `reserved_cash`, `income_layer`, `option_overlay`, `dca`) drive console controls automatically.
   - Strategy `features` flags (`income_layer`, `option_overlay`, `dca`, `combo`) control strategy-specific options.
2. Regenerate derived assets and validate locally:

```bash
python3 python/scripts/build_platform_config.py
python3 python/scripts/build_platform_config.py --check
python3 python/scripts/runtime_settings.py validate
```

3. Open a pull request against `main`. CI (`validate.yml`) runs `--check`, schema validation, frontend build, and tests, and verifies generated files match git HEAD.
4. Console deployment runs only via explicit manual `workflow_dispatch` on `deploy-strategy-switch-console.yml` after separate owner approval; merging to `main` never auto-deploys.

## Concept map

| Concept | Definition | Consumer | Role |
| --- | --- | --- | --- |
| **Platform** | `platform-config.json > platforms` | Console tabs, account dropdowns, strategy filter | Execution broker/exchange |
| **Domain** | `platform-config.json > domains` | Strategy category tags, supported markets | Market domain |
| **Strategy** | `platform-config.json > strategies` | Strategy selector and control visibility | Strategy profile |
| **Capability** | `platforms.*.capabilities` | `platformSupports*` helpers | Platform-level capability declaration |
| **Feature** | `strategies.*.features` | Control visibility | Strategy-level feature declaration |
