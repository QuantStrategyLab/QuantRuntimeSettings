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
export const DEFAULT_TIME_ZONE = "America/New_York";
/** Short label for the "Data as of" line. */
export const timeZoneLabel = (zone) => ({ "America/New_York": "ET" }[zone] || zone);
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

// Phase 2: natural-language read-only assistant. Fixed limits; the Owner-tunable
// budgets (daily question cap, monthly cost cap, models, prices) live in budget.js defaults
// and optional Worker vars.
export const AUDIT_ASSISTANT_EVENT = "telegram_assistant";
export const ASSISTANT_MAX_QUESTION_CHARS = 600;
export const ASSISTANT_MAX_TOOL_CALLS = 4;
export const ASSISTANT_MAX_OUTPUT = 700; // per model call
export const ASSISTANT_MAX_QUESTION_UNITS = 40_000; // input + output units per question, all calls
export const ASSISTANT_MAX_MODEL_CALLS = 7; // 4 tool rounds + 1 escalation + 1 final + 1 spare
export const ASSISTANT_DEADLINE_MS = 25_000;
export const ASSISTANT_REPLY_MAX_CHARS = 3500; // Telegram allows 4096
export const TOOL_RESULT_MAX_CHARS = 6000;
export const TOOL_ESCALATE = "ask_larger_model";
export const BUDGET_KEY_PREFIX = "telegram_ai_budget:";
export const PR_ORGS = Object.freeze(["QuantStrategyLab", "CodeGovernanceLab"]);
export const PR_LIMIT = 15;
export const PR_LABEL = "needs-human"; // AgentOps autoland signal: the PR waits for the Owner
