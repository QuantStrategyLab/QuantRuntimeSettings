# QSL Telegram bot (read-only)

The existing QSL digest and alert bot answers six read-only commands through a
webhook on the console Worker. It never calls a broker or changes console settings.
The assistant writes only its budget counters. The governance (AgentOps) bot is separate.

## Commands

| Command | Reply |
| --- | --- |
| `/status` | Data state, coverage, day NAV change, drawdown, runs today, recent failed runs |
| `/positions` | One line per account: mode, strategy, day change, last run (no amounts, no account ids) |
| `/performance` | Range return, max drawdown, best and worst day |
| `/approvals` | A fixed reminder and the console link; the bot reads no approval data in phase 1 |
| `/alerts` | Attention items and recent failed runs |
| `/help` | The menu |

Every reply ends with a "data as of" line ("not read by bot" for replies without a data read), and no reply echoes user input. Labels pass the same display filter as the digest; an unsafe or unknown label becomes a fixed word.
Slash text that is not a command gets one fixed hint; other free text goes to the assistant when it is configured (see below), and gets the same hint when it is not. The alert store does not exist yet, so the
alert count reads "not supported" and `/alerts` is built from failed runs and
overview attention items.

## Trust model

- `POST /telegram/webhook`, secret header `X-Telegram-Bot-Api-Secret-Token`
  compared in constant time with `TELEGRAM_WEBHOOK_SECRET`.
- Only `OWNER_TELEGRAM_USER_ID` in the chat `QSL_GLOBAL_TELEGRAM_CHAT_ID`
  (the digest chat id, first value of a list) is served.
- Every other request gets an identical empty 200 and one audit log line with a
  reason code only (`secret`, `owner`, `size`, `json`, `method`, `rate`,
  `not_configured`), no content, ids or secrets. Worker logging is disabled by
  default, so lines appear in `wrangler tail`.
- Updates are limited to 8 KiB and 12 per minute per Worker instance (best
  effort, in memory: a shared counter would be a write).
- Command replies are the webhook response body. Only the assistant makes outbound requests and holds the bot token (see below).
- Reads call the five Desk GET projections in-process with a fixed bot identity.
  No OAuth session, `readonly_verify` or internal token is used.
  `tests/telegram_bot_extract_validation.mjs` fails if the module imports or names
  any write handler, session reader, token or network primitive.

## Worker configuration

| Name | Kind | Notes |
| --- | --- | --- |
| `TELEGRAM_WEBHOOK_SECRET` | Worker secret | New. 1 to 256 chars of `A-Z a-z 0-9 _ -`, for example `openssl rand -hex 32`. |
| `OWNER_TELEGRAM_USER_ID` | Worker secret | New. The Owner's Telegram user id. |
| `QSL_GLOBAL_TELEGRAM_CHAT_ID` | Worker secret | The digest chat id (first value of a list). The bot answers only this chat and replies to it. The deploy workflow does not map this name, so set it with `wrangler secret put`; no workflow change is needed. |
| `OWNER_DISPLAY_TIME_ZONE` | Worker var | Optional IANA zone for the "Data as of" line and the daily question budget. Invalid or unset: `America/New_York` (shown as ET). |

Commands need no bot token; the Owner's shell uses it once for `setWebhook`, and the assistant needs it as a Worker secret. If any of the first three is missing the
route answers every request with the silent empty 200.

## Token name unification

`TELEGRAM_BOT_TOKEN` is the canonical bot token name. The digest scripts still
read `TELEGRAM_TOKEN` and `TG_TOKEN`; unifying the name is a separate follow-up
that changes the scripts and their workflows together.

Do not retire the old names yet. The production sender
`python/scripts/cloud_run_daily_digest.py` still reads only `TELEGRAM_TOKEN`
(and `snapshot_completeness.py` the same), and it is deliberately not migrated in
this change. Keep the old `TELEGRAM_TOKEN` configuration until that sender is
migrated and a digest run has passed with the new name.

Owner steps for the rename, in order (workflows are not edited here):

1. Confirm the GitHub secret `TELEGRAM_BOT_TOKEN` is the same bot as `TELEGRAM_TOKEN`.
   Today it feeds `TG_TOKEN` (the legacy Binance name) and may be a different bot.
2. Migrate `cloud_run_daily_digest.py` and `snapshot_completeness.py` to the new name.
3. In `daily-digest-notify.yml` and `digest-bot-identity.yml`, pass
   `TELEGRAM_BOT_TOKEN: ${{ secrets.TELEGRAM_BOT_TOKEN }}` and drop `TG_TOKEN`;
   in `platform-health-monitor.yml`, rename the `TELEGRAM_TOKEN` env mapping the same way.
4. After a green digest run, retire the `TELEGRAM_TOKEN` secret.

## Setup (Owner)

Set the Worker secrets, reading the values without echoing them:

```bash
set +x
cd web/strategy-switch-console
read -r -s -p 'Webhook secret: ' V; echo; printf '%s' "$V" | npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
read -r -s -p 'Owner user id: ' V; echo; printf '%s' "$V" | npx wrangler secret put OWNER_TELEGRAM_USER_ID
read -r -s -p 'Owner chat id (the digest chat id): ' V; echo; printf '%s' "$V" | npx wrangler secret put QSL_GLOBAL_TELEGRAM_CHAT_ID
unset V
```

Then deploy normally and register the webhook once. The
token and the secret go to curl through its configuration on stdin
(`--config -`), so they never appear in argv, process listings or shell
history; shell tracing is off and history is disabled for the session:

```bash
set +x; set +o history
read -r -s -p 'Bot token: ' BOT_TOKEN; echo
read -r -s -p 'Webhook secret: ' WEBHOOK_SECRET; echo
read -r -p 'Console host (no scheme): ' CONSOLE_HOST
printf '%s\n' \
  "url = \"https://api.telegram.org/bot${BOT_TOKEN}/setWebhook\"" \
  "data-urlencode = \"url=https://${CONSOLE_HOST}/telegram/webhook\"" \
  "data-urlencode = \"secret_token=${WEBHOOK_SECRET}\"" \
  'data-urlencode = "allowed_updates=[\"message\"]"' \
  'data-urlencode = "drop_pending_updates=true"' \
  | curl -sS --config -
unset BOT_TOKEN WEBHOOK_SECRET CONSOLE_HOST; set -o history
```

`printf` is a shell builtin, so the values are not in any process argument list.
The Telegram response does not contain the token. Registering a webhook disables
`getUpdates` for this bot; the push-only digest and alerts use `sendMessage` and
are unaffected. To roll back, call `deleteWebhook` the same way and remove the
two Worker secrets.

## Assistant (natural-language questions)

Free text from the Owner (same secret, user and chat checks as the commands) is answered by an LLM
that can only call a fixed allowlist of read-only tools. The commands stay as shortcuts.

| Tool | Reads |
| --- | --- |
| `get_overview` | Overview projection: NAV, day change, drawdown, one row per account |
| `get_accounts` | Accounts projection: broker data freshness, credential action flag |
| `get_performance` | Performance projection: return, max drawdown, best and worst day |
| `get_ribbon` | Ribbon projection: recent runs and failures |
| `get_alerts` | Attention items and failed runs (from overview and ribbon) |
| `get_data_freshness` | Account-facts freshness (overview, accounts, ribbon) |
| `list_pending_prs` | Open PRs labelled `needs-human` (the AgentOps autoland signal that a PR waits for the Owner) in `QuantStrategyLab` and `CodeGovernanceLab`: repo#number, title, tier (from a `tier:`, `risk:` or `decision:` label when present, else `unknown`; the exact decision-card label is unverified). Answers "not configured" without a GitHub token. |
| `ask_larger_model` | Not a data tool: lets the small model hand the question to the larger model, once |

Rules the Worker enforces, not the model:

- Tools take no arguments; an unknown tool name is refused without a read and still counts against the budget.
- The assistant modules (`assistant.js`, `tools.js`, `budget.js`) import only constants and helpers. Desk handlers are imported only by `reads.js`, the network only by `transport.js` (three fixed calls: the gateway, GitHub issue search, Telegram `sendMessage`), storage writes only by `budget_store.js` (two counters). `tests/telegram_bot_extract_validation.mjs` checks the import graph, the call set, the hosts and the key prefix, with canaries.
- Amounts are shown (Owner decision for this private chat). Account ids, targets and raw profile ids are never sent to the model, and ids in the model text are masked again before sending. Every answer ends with a "data as of" line: the oldest observation among the tools used, or "not read by bot" when none was called.
- Tool output is wrapped as untrusted data. The English system prompt forbids following it, claiming missing capabilities, or acting: action requests are answered with "I can't do that, it's read-only". The assistant replies in English.
- Budgets (all enforced before each model call): 4 tool calls per question, 700 output units per call, 40,000 units and 7 model calls per question, 25 s per question, a daily question cap and a monthly cost-estimate cap. Over a cap the Owner gets a fixed message and the model is not called. Counters are two KV keys under `telegram_ai_budget:` in the console config namespace (day in the owner display time zone, TTL 3 days; month, TTL 40 days). If they cannot be read the assistant fails closed. A concurrent-write race can undercount by one question; the caps are cost guards, not accounting.
- Delivery: the webhook returns an empty 200 at once and the answer is sent with `sendMessage` from `ctx.waitUntil`, because tool use outlasts a webhook reply. This needs `TELEGRAM_BOT_TOKEN` as a Worker secret (phase 1 did not). The token is read only in `transport.js`, goes only into the Telegram URL, and no log line, error or reply contains it. Audit lines carry an outcome code and counters only, never the question or answer.
- If the gateway, the bot token, the KV binding or the execution context is missing, free text gets the fixed hint as before.

### Gateway and limits

The console calls `POST /v1/chat/completions` through the `AI_GATEWAY` Cloudflare
Service Binding. The gateway's `QslTelegramAssistant` entrypoint supplies the
`QSL_TELEGRAM_ASSISTANT` identity for the registered caller `qsl-telegram-assistant`.
The request carries no credentials or caller header.

Each question starts with `model: "cheap_text"`. The `ask_larger_model` tool can
switch the rest of that question to `quality_text` once. The gateway selects the
provider for each scenario. If it returns `error.type` equal to `quota_exhausted`,
the assistant stops without retrying or sending a Telegram message. The daily
question count and estimated cost of earlier calls still apply. The console's
own daily and monthly limits continue to produce fixed replies.

| Name | Kind | Default | Notes |
| --- | --- | --- | --- |
| `AI_GATEWAY` | Service Binding | Wrangler template | Named entrypoint on the gateway Worker in the same account. |
| `TELEGRAM_BOT_TOKEN` | Worker secret | none | The same bot as the webhook. |
| `ASSISTANT_GITHUB_READ_TOKEN` | Worker secret | none | Optional; read-only, search only. |
| `AI_PRICE_SMALL` / `AI_PRICE_LARGE` | Worker var | `0.10/0.50` / `3/15` | Estimated USD per million input/output units for `cheap_text` and `quality_text`, respectively. |
| `AI_DAILY_QUESTION_CAP` | Worker var | `30` | |
| `AI_MONTHLY_COST_CAP_USD` | Worker var | `15` | |

Cost estimate with the default prices (an estimate from usage numbers, not a bill): a typical question with two tool calls is about 7,000 input and 500 output units, about 0.001 USD. One question can cost at most about 0.006 USD on the small model and about 0.17 USD if it escalates. At 10 small-model questions a day the month is well under 1 USD; the 15 USD monthly cap bounds the worst case where every question escalates.

### Owner setup (assistant)

Values are read without echo and passed on stdin; never put them in arguments, files or history:

```bash
set +x; set +o history
cd web/strategy-switch-console
read -r -s -p 'Telegram bot token: ' V; echo; printf '%s' "$V" | npx wrangler secret put TELEGRAM_BOT_TOKEN
read -r -s -p 'GitHub read-only token (optional, Enter to skip): ' V; echo
[ -n "$V" ] && printf '%s' "$V" | npx wrangler secret put ASSISTANT_GITHUB_READ_TOKEN
unset V; set -o history
```

A normal Worker deployment applies the binding in `wrangler.toml.example`.
A frontend-only release inherits existing bindings. Set budget variables only
to override the defaults. The optional GitHub token needs read access to pull
requests and metadata in the two organizations. Without the gateway binding,
free text gets the command hint and slash commands keep working.

## Known limits

- `/approvals` performs no data read. The owner queue sources read through the console session, which the bot must not reuse, so the bot dependency object carries no session reader. A bot-scoped queue reader is deferred (Owner decision).
- Commands show no amounts or account identifiers; accounts appear as
  `<platform> #<n>`. The assistant shows amounts but never identifiers.
- The assistant has no conversation memory: each question is answered alone.
