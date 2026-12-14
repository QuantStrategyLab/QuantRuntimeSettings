# QSL Telegram bot, phase 1 (read-only)

The existing QSL digest and alert bot answers six read-only commands through a
webhook on the console Worker. It never writes, never calls a broker and is a
different bot from the governance (AgentOps) bot.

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
Any other text gets one fixed hint. The alert store does not exist yet, so the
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
- The reply is the webhook response body, so the Worker needs no bot token and
  makes no outbound request.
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
| `CONSOLE_TIME_ZONE` | Worker var | Optional; already part of the console configuration, defaults to `Asia/Shanghai`. |

The Worker never holds the bot token (`TELEGRAM_BOT_TOKEN`); only the Owner's
shell uses it, once, for `setWebhook`. If any of the first three is missing the
route answers every request with the silent empty 200.

## Token name unification

`TELEGRAM_BOT_TOKEN` is the canonical bot token name. `send_daily_digest_telegram.py`
and `diagnose_digest_route_identity.py` now also accept it, consulted after
`TELEGRAM_TOKEN` and `TG_TOKEN`, so nothing changes until the wiring is renamed.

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

## Known limits

- `/approvals` performs no data read. The owner queue sources read through the console session, which the bot must not reuse, so the bot dependency object carries no session reader. A bot-scoped queue reader is deferred (Owner decision).
- Amounts and account identifiers are not shown at all; accounts appear as
  `<platform> #<n>`.
