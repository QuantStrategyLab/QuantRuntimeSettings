# Observation and identity boundaries

Status: accepted

## Context

Ordinary Durable Object dispatch can initialize storage before a handler runs.
Some reads can import risk settings, migrate a checkpoint, reconcile a stop
receipt or settle credential rotation. A GET alone cannot guarantee a read-only
operation. A configured account list also cannot prove that all retained
account identities have been enumerated.

## Decision

- **R1** Give observations read capabilities end to end, including error paths,
  cold schemas and deferred work.
- **R2** Use explicit, versioned commands for initialization, persistent repairs
  and migrations.
- **R3** Resolve account identity independently of display labels, instances
  and targets.
- **R4** Declare the scope, bounds and completeness of every projection.
- **R5** Use independent retained-state readers for administrative inspection.

[The registry](../../web/strategy-switch-console/application/read_contracts.js)
classifies public methods and internal actions. A transaction with reads alone
can be an observation. A claim, acknowledgement, reservation or durable audit
write is a command.

The [exception register](../../tests/fixtures/read-contract-exceptions.json)
records the affected operations, helpers, checks and inclusive UTC expiry dates.
Exceptions apply only to their listed paths. An excepted read is unsuitable
for a strict administrative inventory. The inventory, management readback
and fixed Desk read paths dispatch before ordinary storage initialization.

## Consequences

Run `node tests/read_contract_boundaries_validation.mjs` from the repository
root. The check compares dispatch branches and delegates with reviewed forms,
checks exception coverage and expiry, and probes for storage effects.
An unclassified branch, a stale entry or an expired exception fails validation.

Keep original evidence, pending identities, authorization checks and stop
controls intact. A complete scan can contain stale observations. A fresh
subset may omit retained state. Neither recovers deleted history.
