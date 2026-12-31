# Dependency pins

| Source | Meaning |
| --- | --- |
| `qsl.toml` in a consumer | Pins the consumer declares |
| `internal_dependency_matrix.json` | Saved dependency snapshot of consumer files |
| `QuantPlatformKit/QPK_PIN` | Candidate pin in the library checkout |

A generated projection or candidate pin cannot prove which revision a
consumer installed. Inspect its dependency files and lock together.
Each platform repository checks in its own CI that its manifest, lock and
`qsl.toml` agree.

With the consumer checkouts beside this repository, run

```sh
python3 python/scripts/check_internal_dependency_matrix.py --projects-root .. --json --require-consumer-files
```

A missing consumer makes the comparison incomplete. CI enforces strict
comparison when the saved matrix changes.
