# quant-runtime-settings

Install from the repository root with `python3 -m pip install -e ./python`.
The package exposes `qsl-development-research-review`. It validates a review
message against a producer revision and uses a local state file to deduplicate
receipts. Run `qsl-development-research-review --help` for the input options.

The [settings CLI](scripts/runtime_settings.py) runs from the checkout.
Use `python3 python/scripts/runtime_settings.py validate` to check the targets.
See the [repository guide](../README.md) for generation and tests.
