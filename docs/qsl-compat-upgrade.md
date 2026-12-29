# Compatibility and dependency pins

| Source | Meaning |
| --- | --- |
| `qsl.toml` | Bundle selected by this repository |
| `compat/bundles/<bundle>.toml` | Compatibility target for participating repositories |
| `compat/repo-tiers.toml` | Repository classification |
| `internal_dependency_matrix.json` | Saved dependency snapshot of consumer files |
| `QuantPlatformKit/QPK_PIN` | Candidate pin in the library checkout |

A generated projection or candidate pin cannot prove which revision a
consumer installed. Inspect its dependency files and lock together.
The weekly exception workflow reads the selected bundle and runs
`python/scripts/qslctl.py report`. Its frozen scope checks the declared
revisions. Its current scope checks the participating main branches.

With the consumer checkouts beside this repository, run

```sh
python3 python/scripts/check_internal_dependency_matrix.py --projects-root .. --json --require-consumer-files
```

A missing consumer makes the comparison incomplete. CI enforces strict
comparison when the saved matrix changes.
