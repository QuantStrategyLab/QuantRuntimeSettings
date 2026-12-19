# Documentation index

[English README](../README.md)

## Architecture and applicability

| Document | Scope and reading order |
| --- | --- |
| [Package architecture](ARCHITECTURE.md) | Primary entry for the configuration package, generated targets, tooling, web application and runtime-authority boundary. Read against the revision you consume; this is not deployed-state evidence. |
| [Organization architecture](qsl-org-architecture.md) | Complementary repository governance: compatibility bundles, tiers/rings, dependency checks and release boundaries. It does not replace the package architecture or certify runtime health. |
| [ADR 0001: console read contracts](adr/0001-console-read-contracts.md) | Baseline console read contract boundaries. |
| [ADR 0002: observation and identity boundaries](adr/0002-observation-and-identity-boundaries.md) | Accepted rules R1–R5 for console reads, account identity and projection scope, with the finite exception register and what the decision does not change. It changes no request behaviour and certifies no current path as compliant. |
| [Configuration-driven architecture](architecture-config-driven.md) | Three-layer configuration model (`platform-config.json` -> build generator -> Worker `/api/config`), retired option overlay, frozen strategy selection, and private infrastructure inputs. |
| [Developer standards](developer-standards.md) | Configuration-driven contributor workflow for adding platforms, strategies, and domains. |
| [Compatibility and upgrade checklist](qsl-compat-upgrade.md) | Central compatibility bundles, repo tiers/rings, `check_qsl_compat.py`, and dependency matrix boundaries. |
| [Version control and pin workflow](qsl-version-control.md) | Cross-repository pin cadence and release workflow. |

## Conventions

| Document | Scope |
| --- | --- |
| [GCP resource naming convention](gcp-resource-naming-convention.md) | Names and labels for new GCP resources (buckets, Cloud Run, Scheduler, secrets, service accounts), the Google-managed name allowlist and the tiered policy for existing resources. Convention only; it authorizes no rename, migration or cloud change. |
| [Canonical naming registry](canonical-naming-registry.md) | Closed platform slugs (`schwab`, `firstrade`, `ibkr`, `longbridge`, `binance`), `{platform}:{env}:{slot}` account tuples, `{market}_{asset}_{family}_{horizon}` strategy IDs, `obs_*`/`risk_*` plugin prefixes, 1:1 risk-tier mapping, and non-breaking `legacy_aliases`. Convention and registry only; authorizes no rename, migration, or runtime change. |

## Console by task

- [QSL Telegram bot](telegram-bot-readonly.md): read-only owner commands and natural-language assistant, webhook setup and the secret-name unification.
- [Read-only preflight baseline](console-readonly-baseline.md): pinned repository build, exact reconstruction command and pending live verification.
- [English operator guide](../web/strategy-switch-console/README.md#reading-by-task): installation/configuration, interfaces and operations grouped without moving contract text.
- [Console API](console-api.md): interface details.
- [Desk N1 read projection contract](desk-n1-read-projection-contract.md): strict N1 read payloads and projection guards.
- [Desk API contract v1 (frozen)](desk-api-contract-v1-frozen.md): frozen v1 baseline API reference.
- [Console execution evidence](console-execution-evidence.md): `execution_evidence` projection and manual version comparison.
- [Console performance charts](console-performance-charts.md): chart series, cashflow methods, and benchmark projections.
- [Console P0.2 baseline capture](console-p02-baseline-capture.md): read-only baseline capture procedure.
- [Console read troubleshooting](console-read-troubleshooting.md): diagnosing console read errors and stale states.
- [Console synthetic development](console-synthetic-development.md): local demo and synthetic fixture workflow.
- [Strategy switch architecture security review](strategy-switch-architecture-security-review.md): threat model and security review notes.
- [Account facts holdings rollout](account-facts-holdings-rollout.md): holdings rollout, native cost compatibility, and scope migration.
- [Producer-receiver contract](producer-receiver-contract.md): offline producer-to-receiver integration test boundary.
- [IBKR period return](ibkr-period-return.md): period return calculation and ingestion contract.
- [Market benchmark revision policy](market-benchmark-revision-policy.md): owner-approved benchmark revision rules.
- [Fill confirmation design](fill-confirm-design.md): fill confirmation boundary and display rules.
- [Control-plane source retirement](control-plane-source-retirement.md): retiring legacy control-plane sources safely.
- [Offline reconciliation observation](offline-reconciliation-observation.md): read-only reconciliation observation boundary.
- [Runtime control drift report](runtime-control-drift-report.md): drift inspection output schema.
- [Runtime control offline preview](runtime-control-offline-preview.md): offline preview tooling for runtime control.
- [Runtime control reference files](runtime-control-reference-files.md): reference schemas and example fixtures.
- [Snapshot completeness](snapshot-completeness.md): cloud archive checks, daily Binance detail, and approval-bound activation.
- [Account-identity inventory](account-identity-inventory.md): no-write enumeration of Durable Object account-identity state, collection runbook and offline assembly. Observation only; it grants no authority.
- [Pilot runtime control](pilot-runtime-control.md) covers strict reads, stop receipts and administrator recovery.
- [Account mapping authority](account-mapping-authority.md): eligible/display-only classification policy, evidence states, inventory adapter contract and the runtime-instance read projection.
- [English fork guide](strategy-switch-fork-guide.md): installation in a separately configured environment.
- [English permission model](manual-strategy-switch-permission-control.md).
- [Unified control console architecture V1](qsl-unified-control-console-architecture-v1.md): single human control-plane surface, source snapshots, and owner decision boundaries.
- [Console information design](console-information-design.md): overview/account/research layout, frontend rules, IBKR account naming, KV audit deduplication, and frozen research index.
- [Credential maintenance](credential-maintenance.md): shared `ibkr_flex` expiry registration, reminder deduplication, and write-only rotation endpoints.
- [Secrets and account config architecture](secrets-architecture.md): secret layering, Worker account catalogs, Gateway vs. cloud split, and rotation proxy architecture.

## Control plane, risk, and lifecycle contracts

| Document | Scope |
| --- | --- |
| [P0–P6 current state and driver policy](qsl-p0-p6-current-state-and-driver-policy.md) | P0–P6 lifecycle boundaries, component matrix, internal dependency checks, and dated evidence reference. |
| [Historical roadmap pointer](quant-roadmap.md) | Historical pointer (`HISTORICAL_POINTER_ONLY`) redirecting to the canonical P0–P6 policy. |
| [Decision data binding rollout](decision-data-binding-rollout.md) | Incremental adoption boundary for `runtime_target.decision_data`. |
| [Execution evidence runtime projection](execution-evidence-runtime-projection.md) | Shared `runtime_report.v1` and optional `qsl_execution_receipt.v1` projection boundary. |
| [M0 research ledger contract](m0-research-ledger-contract.md) | Read-only `qsl_m0_research_ledger.v1` aggregation and validation contract. |
| [M0 research publisher envelope contract](m0-research-publisher-envelope-contract.md) | Offline envelope builder and scheduled QAR artifact publisher workflow. |
| [Autonomous operating policy V2](qsl-autonomous-operating-policy-v2.md) | `PREAUTHORIZED_AUTONOMY` bounds, privilege zones, and OpenSSH/Cloud KMS verification gate. |
| [GCP P0 control root deployment V1](qsl-gcp-p0-control-root-deployment-v1.md) | Per-domain Cloud KMS P-256 public verification roots and retired shadow-control root notes. |
| [Deterministic execution gateway V1](qsl-deterministic-execution-gateway-v1.md) | Three-layer isolation, `PARKED` vs. `RECONCILE_ONLY` admission, and gateway acceptance rules. |
| [Deterministic risk gate kernel V1](qsl-deterministic-risk-gate-kernel-v1.md) | Pure in-memory `ALLOW_NEW_RISK` / `NEW_RISK_PROHIBITED` decision kernel and breaker semantics. |
| [P4/P5 unattended delivery V1](qsl-p4-p5-autonomy-delivery-v1.md) | Paper (`P4`) and shadow (`P5`) forward-observation risk controls and state machine. |
| [Lifecycle truth V1](qsl-lifecycle-truth-v1.md) | Canonical lifecycle stages, console read precedence, and monitoring vs. execution evidence. |
| [Promotion activation control plane](promotion-activation-control-plane.md) | Signed promotion manifest verification, single-use tag ledger, and variable readback. |
| [Universal dry-run coverage V1](qsl-universal-dry-run-coverage-v1.md) | Mandatory `dry_run` mode contract, buildable route coverage, and artifact freshness gate. |
| [Capital risk envelope V1](qsl-capital-risk-envelope-v1.md) | Equity-tiered sizing, volatility/drawdown scalars, and `NEW_RISK_PROHIBITED` account gate. |
| [Multi-strategy combo A→B V1](qsl-multi-strategy-combo-ab-v1.md) | Virtual combo research and multi-account aggregate risk path selection. |
| [Long-horizon risk composer V1](qsl-long-horizon-risk-composer-v1.md) | Offline Composer V1 calculation, dual-basis risk preference, and bounded private ingress. |
| [Long-horizon risk observation V2](qsl-long-horizon-risk-observation-v2.md) | Portable risk profile selection, `risk_capability`, and `benchmark_policy` v2 schema. |
| [Drift-triggered research HITL V1](qsl-drift-triggered-research-hitl-v1.md) | Production Policy A no-auto-reopt boundaries and bounded explicit research promotion gates. |
| [Research task contract V1](qsl-research-task-v1.md) | `qsl.research_task.v1` no-order research requests and dedicated console projection. |
| [Development research review V1](qsl-development-research-review-v1.md) | `qsl.development_research_review.v1` read-only consumer validation and receipt persistence. |
| [Strategy plugin contract V2](qsl-strategy-plugin-contract-v2.md) | Signal-only plugin contract, `P1`/`P2`/`P3` digest binding, and legacy mount retirement. |

## Notifications and daily digest

| Document | Scope |
| --- | --- |
| [QuantSentinel notification architecture](notifications-quant-sentinel.md) | Unified sentinel bot secret contract, daily digest behavior, `sections_v2`, and route checks. |
| [Daily digest candidates wiring](digest-candidates-wiring.md) | `qsl.digest_candidates.v1` schema, freshness rules, private store intake, and preflight. |
| [Daily digest route diagnosis](digest-route-identity.md) | Read-only `digest-bot-identity.yml` token/chat resolution checks and public projection. |
| [Daily digest display and resend](daily-digest-display-and-resend.md) | Compact no-trade formatting, missing-evidence explanations, and resend guards. |
| [Notification routine contract](notification-routine-contract.md) | Routine notification modes and alert separation contract. |
| [Routine daily digest migration](routine-daily-digest-migration.md) | Opt-in migration from immediate routine cycle notices to the daily digest. |

## Quant YARDSTICK & PILOT

| Document | Scope |
| --- | --- |
| [PILOT pre-registration (`PREREG-R5`)](quant/pilot-preregistration.md) | Pre-registered `28`-slot `PILOT` protocol, stress windows, research cost model, and simulated re-arming rules (`live=OFF`). |
| [PILOT results (`Policy v0`)](quant/pilot-results.md) | Deterministic `PREREG-R5` empirical results across unpooled synthetic and real-fund buckets, `US$1,500` viability, and candidate `policy v0`. |
| [BREADTH pre-registration (Phase 11)](quant/breadth-preregistration.md) | Research-only Phase 11 cross-asset evaluation bars (`< 0.50` tail correlation, PIT `O1`–`O9`, `OI-COST-*`, `DSR`/`PBO`, `no_admission=True`). |
| [BREADTH screening results (Phase 11)](quant/breadth-screening-results.md) | Empirical `1,773`-session (`2019-11-07`–`2026-11-27`) `< 0.50` lower-tail correlation & `DSR` screening across 16 cross-asset/sector sleeves (`live=OFF`). |
| [V2 regime & compounding results](quant/v2-regime-compounding-results.md) | Audited zero-`3x` `V2` `t+1` execution, `10y` unadjusted whole-share DCA (`0%`/`30%` WHT), `20y` zero-proxy real-ETF / `27y` synthetic stress, and joint-underlying multi-block bootstrap (`live=OFF`). |
| [Experiment ledger](quant/experiment-ledger.md) | Append-only `K_trials` registry (`L-001`–`L-062` and `R1-H3`, `K_trials = 148`). |
| [R1 research pre-registration](quant/r1-research-preregistration.md) | Frozen `R1` batch (`H1`–`H4`, Amendment 1 with `H2c`/`H4c`), variants, gates and execution order (`live=OFF`, `no_admission=True`). |
| [Quant definitions contract](quant/definitions-contract.md) | Core metric, return, and drawdown definitions used across research studies. |
| [Quant dataset specification](quant/dataset.md) | Historical dataset provenance and adjustment conventions. |
| [Quant cost model](quant/cost-model.md) | Research transaction cost, slippage, and tax assumptions. |
| [Quant sizing unit](quant/sizing-unit.md) | Whole-share and capital-scaling sizing conventions. |
| [Quant validation methodology](quant/validation.md) | Walk-forward, bootstrap, and statistical validation protocol. |
| [Quant frozen baselines](quant/frozen-baselines.md) | Frozen baseline reference metrics for comparative evaluation. |
| [Quant decisions rebase](quant/decisions-rebase.md) | Historical rebase decisions record. |
| [Quant rebase register](quant/rebase-register.md) | Index of rebased study series and parameters. |

The existing complete documents retain their interfaces and risk controls. Index links and English summaries do not authorize deployment or change data/provider rights. See [LICENSE](../LICENSE).
