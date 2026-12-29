# Desk response schemas

[The manifest](manifest.json) maps Desk responses to schemas and synthetic
fixtures. Register the draft 2020-12 schemas by `$id` before compilation.
[Common types](common.json) define shared reads and enums.
[The N1 contract](../../docs/desk-n1-read-projection-contract.md) explains
coverage and missing observations.

An empty fixture represents a verified empty result. A degraded response can
contain stale or unavailable data. A schema for a request or response does
not enable a command.

Run `npm run test:contracts --prefix web/strategy-switch-console` from the
repository root after installing the Worker dependencies.
