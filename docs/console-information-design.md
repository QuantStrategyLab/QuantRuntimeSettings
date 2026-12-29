# Desk interface

The Desk has four areas on one page. [The router](../web/strategy-switch-console/frontend/src/desk/router.ts)
maps links to Overview, Accounts, Settings and Activity. Overview brings
together portfolio results, items that need attention and service controls.
Account detail keeps the source and observation time with the value.

Use English UI copy. Support light and dark themes. Keep unavailable, stale
and partial observations distinct from confirmed zero values. Display labels
must never select a broker account or authorize a command.

Run `npm run test:operations --prefix web/strategy-switch-console` from the
repository root. `npm run check:style-guards --prefix web/strategy-switch-console/frontend`
reports hardcoded colours as warnings.
