# Desk reads and coverage

The [Desk handlers](../web/strategy-switch-console/application/desk/) combine
retained evidence. [N1 types](../web/strategy-switch-console/frontend/src/desk/contract/n1.ts)
and [response guards](../web/strategy-switch-console/frontend/src/desk/api/n1.ts)
define the live shapes. Mock normalization applies only to fixtures.

## Coverage

| Read | What a caller can use |
| --- | --- |
| `known` | A value with observation time and complete or verified-empty coverage |
| `stale` | An older value with its age and source coverage |
| `partial` | The verified subset and the reasons for missing observations |
| `unknown` | A reason and coverage without a value |

Coverage reports `included`, `total`, `state` and `reasons`. An unknown total
is null. Availability, freshness and completeness are separate. A successful
HTTP response can carry an unavailable result. Account scope comes from
the [mapping policy](account-mapping-authority.md).

## What each read covers

- `GET /api/desk/ribbon` summarizes schedules and service observations.
  `GET /api/desk/overview` combines account, runtime and attention items.
  Check the business date and source timestamps separately.
- `GET /api/desk/accounts` uses account facts and the applicable role.
  A missing account or currency prevents a complete aggregate.
- `GET /api/desk/switch/targets/:id/strategies` scopes the catalog to one
  target. A choice does not prove deployment or permission to trade.
- `GET /api/desk/performance` reports account history for the requested
  range and scope. Missing cash flows limit the [return calculation](console-performance-charts.md).
- `GET /api/desk/portfolio` reads the portfolio report. PAPER and LIVE have
  separate inputs. A paused live program retains its account history.
  The reporting cutoff allows time for the next session's statement.
- `GET /api/internal/quarterly-review?source=LIVE` also accepts `PAPER`.
  The caller needs `QUARTERLY_REVIEW_READ_TOKEN`. A missing valuation,
  cash flow or required benchmark breaks the run of complete months.
  A baseline alone does not establish a result.
- `GET /api/desk/cash-flows` returns recorded flows. Saving a flow requires
  a separate POST. Telegram reads selected Desk projections through an
  internal non-admin identity.

## Storage boundary

The fixed `/internal/desk-read` and `/internal/account-management-read`
paths run before ordinary Durable Object initialization. They cannot repair
a missing table or start a collection. A missing directory can leave the
result incomplete. See [ADR 0002](adr/0002-observation-and-identity-boundaries.md).

Run `node tests/desk_n1_projection_validation.mjs` from the repository root
to check the projections, including cold storage.
