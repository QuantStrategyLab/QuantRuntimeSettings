# Configuration and credential storage

Git holds schemas, binding names and synthetic examples. The
[account options example](../web/strategy-switch-console/account-options.example.json)
shows the shape of the private catalog. Never copy real accounts or routes
into examples, tests or repository variables exposed in logs.

- Broker services read credentials from protected storage such as Secret Manager.
  Use the platform's workload identity for cloud access. A local IBKR Gateway
  keeps login material in the OS credential store or in memory.
- GitHub environments hold deployment secrets. Variables supply non-secret
  switches and topology. Keep private binding JSON in protected configuration.
- Worker secrets hold session material, producer tokens and the private
  `STRATEGY_SWITCH_ACCOUNT_OPTIONS_JSON` binding. Use the binding names in
  [the Worker template](../web/strategy-switch-console/wrangler.toml.example).
  Keep `.dev.vars` and private configuration out of Git.
- Browser projections show account and credential status. Never include
  secret values in a status response or diagnostic attachment.

Follow the [security policy](../SECURITY.md) for disclosures.
[Credential maintenance](credential-maintenance.md) describes the operator
checks for expiry changes and rotation.
