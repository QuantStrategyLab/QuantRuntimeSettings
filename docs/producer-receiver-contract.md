# Broker account-fact contract

[The contract workflow](../.github/workflows/producer-receiver-contract.yml)
selects pinned InteractiveBrokersPlatform and CharlesSchwabPlatform sources.
[The generator](../tests/generate_producer_contract.py) runs their projection
and stripping code against synthetic inputs. The workflow compares repeated
output before exercising the Worker.

[The receiver check](../tests/producer_receiver_contract_validation.mjs)
uses local Miniflare storage. It checks identity, acceptance and rejection,
persistence, balance history and holdings coverage. A stripped publication
can omit holdings. Missing positions cannot establish that an account is flat.

With the pinned sources checked out beside this repository and Worker
dependencies installed, run

```sh
node tests/producer_receiver_contract_validation.mjs ../InteractiveBrokersPlatform ../CharlesSchwabPlatform
```

A passing fixture check establishes compatibility for those inputs only.
It cannot prove publication to an account or a successful deployment.
