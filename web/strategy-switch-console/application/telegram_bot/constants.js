// Telegram bot, phase 1 (read-only). Shared constants only; no behaviour.
export const TELEGRAM_WEBHOOK_PATH = "/telegram/webhook";
export const TELEGRAM_SECRET_HEADER = "X-Telegram-Bot-Api-Secret-Token";

// Inbound limits. A private-chat command update is far below 4 KiB.
export const MAX_UPDATE_BYTES = 8192;
export const MAX_COMMAND_CHARS = 64;
export const RATE_LIMIT_MAX = 12;
export const RATE_LIMIT_WINDOW_MS = 60_000;

// The fixed menu. Every other text, and every non-text update, gets the fixed hint.
export const COMMANDS = Object.freeze(["status", "positions", "performance", "approvals", "alerts", "help"]);
export const DEFAULT_TIME_ZONE = "Asia/Shanghai";
export const REPLY_MAX_CHARS = 1500;
export const LIST_LIMIT = 8;

// Fixed identity of the in-process read caller. It is not a login session and
// carries no cookie, OAuth grant, readonly_verify marker or internal token.
export const BOT_READ_SESSION = Object.freeze({
  allowed: true, admin: false, login: "telegram_owner_bot", source: "telegram_bot",
});

export const AUDIT_EVENT = "telegram_webhook";

// Marker for replies that carry no data read by the bot.
export const NOT_READ = "not_read";
