# Display names

`platform-config.json` supplies strategy, domain, platform and sender labels.
`display-names.config.json` supplies legacy names, account aliases and lanes.
Run the generator from the repository root after editing the inputs.

```sh
python3 python/scripts/build_display_names.py
python3 python/scripts/build_display_names.py --check
```

The [generator](../python/scripts/build_display_names.py) writes snapshots
for Python and the console. Its optional `--repos-root` also targets sibling
source checkouts. Keep private display overrides in protected configuration.

Labels have no authority over account identity, strategy selection, broker
credentials, storage keys or notification deduplication. Validate the full
binding before attaching an account label to a digest record.
