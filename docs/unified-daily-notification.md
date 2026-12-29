# Daily portfolio digest

[The digest image](../python/Dockerfile.digest) runs
[cloud_run_daily_digest.py](../python/scripts/cloud_run_daily_digest.py).
The cloud scheduler invokes the service. Broker adapters publish daily
balances, positions and activity even when their own trading schedules
are paused. The service combines protected candidate records with the
expected target bindings. It does not query workflow conclusions.

## HTTP requests

- `GET /health` reports readiness and whether delivery is enabled.
- `POST /preview` renders without sending and returns status only.
- `POST /daily-digest` handles scheduled delivery and the deadline check.

POST requests carry an empty body. The service validates the schedule,
report date, cutover and delivery settings before a real send.
`DIGEST_EXPECTED_TARGETS_JSON` supplies the roster. Keep candidate and
delivery locations, recipient scope, Telegram credentials and account
mappings in protected configuration.

## Evidence and retries

A missing binding, failed read or stale record limits coverage. Missing
fills cannot prove zero trades. Commission and price remain unknown when
the broker has not reported them. A configured portfolio context endpoint
reads `/api/internal/digest-portfolio-context`.

The sender reserves a protected record by recipient scope and report date.
An accepted record suppresses a duplicate. If the prior attempt cannot be
confirmed, inspect its receipt before taking action. The 08:30 Singapore
time check requires an accepted, on-time report. A separate alert can flag
an unconfirmed report. Telegram acceptance cannot establish that a person
read the message.

## Compatibility

The aggregator reads candidate evidence. The workflow allowlists,
`include_github` option and `--no-github` flag are retired. The local
aggregator CLI can still project a sanitized receipt. The console's
historical workflow log is separate from the delivery store.

Run `python3 -m unittest discover -s python/tests -p 'test_cloud_run_daily_digest.py'`
from the repository root. These tests inject storage and transport.
