# QSL Compatibility and Upgrade Checklist (Central Manifest)

This repository defines the QSL central compatibility manifest and upgrade policy.

## File layout

- `compat/bundles/*.toml`: Calendar-versioned bundles (current: `2026.08.0`) recording pinned internal repository commits.
- `compat/repo-tiers.toml`: Repository tiers (`core`, `strategy-lib`, `pipeline`, `runtime`, `ops`) and upgrade ring rules.
- `qsl.toml`: Repository metadata (`tier`, `compat`/`bundle`, `upgrade_ring`).
- `scripts/check_qsl_compat.py`: Runs from any repository root in `frozen` scope by default:
  - Rejects `@main`, short SHAs, and unmanaged `requirements.txt` / `constraints.txt` (unless `allow_legacy=true`).
  - Checks that internal dependency refs match `compat/bundles/<bundle>.toml`.
  - `--scope current` validates managed git refs in `pyproject.toml`, `uv.lock`, and applicable legacy files against `qsl.requires`. Legacy files listed in `live_constraint_files` are treated as pin metadata only when they mirror `qsl-pins.txt` entry-for-entry (exact source and full SHA); missing, malformed, or mismatched mirrors fail. Undeclared deps, short SHAs, `main`, manifest/lock conflicts, unmanaged sources, and forbidden dependency directions are always rejected.
- `scripts/render_qsl_dependency_graph.py`: Prints the repository dependency graph in Markdown or text.

## Onboarding a repository

1. Add `qsl.toml` at the repository root:

```toml
[qsl]
bundle = "2026.08.0"
compat = "2026.08.0"
tier = "ops/tooling"
upgrade_ring = "ring_e"
allow_legacy = false
enforce_bundle = true
```

2. Pin all `QuantStrategyLab` internal git dependencies by full 40-character SHA in `pyproject.toml` and `uv.lock`.

3. Run local verification:

```bash
python scripts/check_qsl_compat.py --repo-root . --non-strict
python scripts/check_qsl_compat.py --repo-root . --scope current --non-strict
python scripts/render_qsl_dependency_graph.py --repo-root . --format md
```

Notes:

- Strict mode is the default: short/invalid SHAs, bundle pin mismatches, and `@main` exit nonzero.
- Transitional repos may temporarily set `enforce_bundle = false` (downgrades drift and short SHAs to warnings; `@main` always remains an error). Use `legacy_reason`, `owner`, `expires_at`, and `next_action` to track temporary exceptions.
- `--non-strict` is for local preview only, never a release gate.

## Source-of-truth boundaries and controlled upgrades

Never treat a single SHA in documentation as "the version running on every platform". Compatibility targets, saved snapshots, and live workspace scans have distinct meanings:

| Purpose | Source | Meaning |
| --- | --- | --- |
| Compatibility target | `compat/bundles/<bundle>.toml` | Published compatibility bundle used for strict checks and rollback baselines. |
| Saved dependency snapshot | `internal_dependency_matrix.json` | Refs captured at snapshot generation time; does not prove full org coverage, latest `main`, or live deployment. |
| Live workspace projection | `generate-matrix --projects-root ...` | Actual dependency files in the scanned directory; verify scope and checked-out revisions before comparing. |
| Next QPK candidate | `QuantPlatformKit/QPK_PIN` | Staged rollout candidate only; does not mean any platform has upgraded. |

`QPK_PIN` changes pass candidate install/dependency checks in a pin-only PR first, followed by downstream PRs in `strategy -> consumer -> aggregate bundle` order using `upgrade-affected` (upgrades lagging affected repos only; rejects downgrades; skips execution repos on docs/CI-only changes). Each downstream PR must pass its own CI and triggers no deployment or trading. Check the consumer's manifest/lockfile for merged deps, and actual deployment records for running versions. See [internal-dependency-pin-policy.md](internal-dependency-pin-policy.md).

After syncing downstream checkouts, verify or refresh the saved matrix:

```bash
python3 python/scripts/qslctl.py generate-matrix --projects-root .. --check --strict
python3 python/scripts/qslctl.py generate-matrix --projects-root .. --sync
python3 python/scripts/qslctl.py plan --projects-root .. --json --strict
python3 python/scripts/check_internal_dependency_matrix.py --projects-root .. --strict --require-consumer-files
```

The matrix checker reports differences by default; `--strict` fails on issues, and `--require-consumer-files` turns `missing_files` into issues. `plan --strict` treats every `QuantStrategyLab` checkout under the workspace as active inventory, fails on repos missing `qsl.toml`, and emits a deterministic `HUMAN_REQUIRED` decision table whenever consumer refs diverge from the published bundle without rewriting the bundle.

## Converging transition warnings

1. Locate drift or `@main` issues with `--non-strict`.
2. Keep `enforce_bundle = false` only for time-bounded migrations.
3. Restore `enforce_bundle = true` and clear all transition warnings before release.
