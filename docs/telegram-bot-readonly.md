# Telegram queries

`POST /telegram/webhook` accepts bounded updates with a matching webhook
secret, owner user and private chat. The Worker checks `TELEGRAM_WEBHOOK_SECRET`,
`OWNER_TELEGRAM_USER_ID` and `QSL_GLOBAL_TELEGRAM_CHAT_ID` before serving a
request. Keep these values private.

| Command | Reply |
| --- | --- |
| `/status` | Operating state and available coverage |
| `/positions` | Account and strategy summaries |
| `/performance` | Return and drawdown observations |
| `/approvals` | Direction to the console |
| `/alerts` | Attention items and failed runs |
| `/help` | Command menu |

The [handler](../web/strategy-switch-console/application/telegram_bot/http.js)
uses a non-admin reader. When configured, the assistant can answer free-text
questions from bounded observations. It cannot approve, dispatch, trade or
change settings. Use the console for authenticated controls and readback.
The [digest sender](unified-daily-notification.md) runs independently.
