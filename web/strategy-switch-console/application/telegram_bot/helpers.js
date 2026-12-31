// Pure helpers: guards, parsing and fixed English reply rendering for the read-only bot.
// Replies are built only from fixed strings and projection fields. User input is
// never echoed and amounts are never printed. The bot answers only its owner, so accounts carry their names.
import {
  COMMANDS, DEFAULT_TIME_ZONE, LIST_LIMIT, MAX_COMMAND_CHARS, NOT_READ, REPLY_MAX_CHARS, timeZoneLabel,
} from "./constants.js";

const OK = new Set(["known", "stale", "partial"]);
const OUTCOME = { filled: "filled", no_op: "no-op", error: "failed" };
const MODE = { dry_run: "dry run", paper: "paper", live: "live" };
const trim = (value) => (typeof value === "string" ? value.trim() : "");

/** First value of a possibly comma-separated id list (the digest chat id may be a list). */
export function firstId(value) {
  return trim(String(value ?? "")).split(",")[0].trim();
}

/** Constant-time string equality over SHA-256 digests; never short-circuits on content. */
export async function safeEqual(left, right) {
  const encode = (text) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  const [a, b] = (await Promise.all([encode(left), encode(right)])).map((buf) => new Uint8Array(buf));
  let diff = left.length === right.length ? 0 : 1;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** Owner gate over the decoded update: only a private-or-configured chat and the owner's user id. */
export function ownerMatch(update, ownerUserId, ownerChatId) {
  const message = update?.message;
  const from = message?.from;
  if (!message || typeof message !== "object" || !from || from.is_bot === true) return false;
  return String(from.id) === ownerUserId && String(message.chat?.id) === ownerChatId;
}

/** Returns a menu command name, "unknown" for other text, or null for a non-text update. */
export function parseCommand(message) {
  const text = message?.text;
  if (typeof text !== "string") return null;
  if (text.length > MAX_COMMAND_CHARS) return "unknown";
  const match = /^\/([a-z]{1,16})(?:@[A-Za-z0-9_]{1,32})?(?:\s.*)?$/s.exec(text.trim());
  return match && COMMANDS.includes(match[1]) ? match[1] : "unknown";
}

/** In-isolate sliding window. Best effort by design: a KV counter would be a write. */
export function createRateLimiter(max, windowMs, clock = Date.now) {
  let hits = [];
  return () => {
    const now = clock();
    hits = hits.filter((at) => now - at < windowMs);
    if (hits.length >= max) return false;
    hits.push(now);
    return true;
  };
}

export const readValue = (read) => (read && OK.has(read.status) ? read.value : undefined);
export const readTime = (read) => (read && OK.has(read.status) && read.observed_at ? read.observed_at : null);
/** The Desk emits decimals as strings ("0.014925"); plain finite numbers are accepted too. */
export function num(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !/^-?\d{1,15}(?:\.\d{1,12})?$/.test(value)) return null;
  return Number(value);
}
export const percent = (ratio) => {
  const value = num(ratio);
  return value === null ? "unknown" : `${(value * 100).toFixed(2)}%`;
};

/**
 * Same display-label rule as the digest (python display_names.safe_display_text):
 * labels only, never anything that looks like an account, broker or storage id.
 */
export function safeDisplayText(value) {
  if (typeof value !== "string") return "";
  const text = value.split(/\s+/).filter(Boolean).join(" ");
  if (!text || /[\p{C}\p{Zl}\p{Zp}]/u.test(text) || text.includes("://")
    || /[Dd]?[Uu][0-9]{5,}/.test(text) || /^\p{Nd}+$/u.test(text) || /\d{5,}/.test(text)
    || /\d(?:[\s.-]*\d){4,}/.test(text) || /^[0-9a-fA-F-]{12,}$/.test(text)) return "";
  return [...text].slice(0, 70).join("");
}
const label = (value, fallback) => safeDisplayText(value) || fallback;

/**
 * The Desk back-fills an unknown strategy's label with its raw profile id. Only a label that is
 * exactly that id (case aside) is treated as unknown; configured display names show normally.
 */
export function strategyLabel(strategy) {
  const shown = safeDisplayText(strategy?.label);
  const id = trim(strategy?.profile);
  if (!shown || (id && shown.toLowerCase() === id.toLowerCase())) return "unknown";
  return shown;
}

/** Oldest valid instant among the candidates, as epoch ms; null when none. */
export function oldestInstant(candidates) {
  const times = candidates.map((value) => Date.parse(value)).filter(Number.isFinite);
  return times.length ? Math.min(...times) : null;
}

const validZone = (zone) => { try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; } };
/** Owner display zone: the configured value when it is a valid IANA name, else America/New_York. */
export function resolveDisplayTimeZone(configured) {
  const raw = typeof configured === "string" ? configured.trim() : "";
  return raw && raw.length <= 64 && validZone(raw) ? raw : DEFAULT_TIME_ZONE;
}

export function formatAsOf(ms, timeZone = DEFAULT_TIME_ZONE) {
  if (!Number.isFinite(ms)) return "Data as of: unknown";
  let zone = timeZone;
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); } catch { zone = DEFAULT_TIME_ZONE; }
  const text = new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).format(new Date(ms));
  return `Data as of: ${text} (${timeZoneLabel(zone)})`;
}

/** The one reply formatter: the data-as-of line is always last and its length is reserved. */
export function finishReply(lines, asOf, timeZone, maxChars = REPLY_MAX_CHARS) {
  const footer = asOf === NOT_READ ? "Data as of: not read by this bot" : formatAsOf(asOf, timeZone);
  const room = maxChars - footer.length - 1;
  let body = lines.join("\n");
  if (body.length > room) body = `${body.slice(0, room - 1)}…`;
  return `${body}\n${footer}`;
}

/** The account's own name; a number only tells accounts without one apart. */
export const accountLabels = (rows, nameOf) => {
  const seen = new Map();
  return rows.map((row) => {
    const name = label(row.platform_label ?? row.label, "Account");
    const own = nameOf(row.account_ref);
    if (own) return `${name} ${own}`;
    const next = (seen.get(name) || 0) + 1;
    seen.set(name, next);
    return `${name} #${next}`;
  });
};

export function helpText() {
  return [
    "Available commands (read-only):",
    "/status overall status", "/positions account overview", "/performance returns and drawdown",
    "/approvals pending approvals reminder", "/alerts recent alerts", "/help this help",
  ].join("\n");
}

export const hintText = () => "Unrecognized input. Send /help for the available commands.";

function drawdownNow(overview) {
  const series = readValue(overview.equity_curve)?.drawdown;
  return num(Array.isArray(series) ? series.at(-1) : null);
}

function quotaNotice(lines, overview, ribbon, performance) {
  const sources = [overview?.totals, overview?.totals?.runs_today, overview?.book, overview?.equity_curve,
    overview?.fleet_mode_summary, ribbon?.tape, ribbon?.next_run, ribbon?.fleet_mode_summary, performance?.equity];
  for (const row of overview?.book?.value || []) sources.push(row.nav);
  for (const read of sources) {
    if (read?.reason === "kv_daily_limit" || read?.coverage?.reasons?.includes("kv_daily_limit")
        || read?.reasons?.includes("kv_daily_limit")) {
      lines.push("Daily KV read limit reached. Some data is unavailable.");
      return;
    }
  }
}

export function renderStatus(overview, ribbon) {
  const totals = overview?.totals || {};
  const lines = ["[Status]"];
  quotaNotice(lines, overview, ribbon);
  const fresh = overview?.freshness?.data_status;
  lines.push(`Data status: ${{ ready: "ok", stale: "stale", unavailable: "unavailable" }[fresh] || "unknown"}`);
  lines.push(`Accounts covered: ${totals.coverage?.included ?? "?"}/${totals.coverage?.total ?? "?"}`);
  const day = totals.day_change?.ratio;
  lines.push(`Day NAV change: ${percent(day)}`);
  const drawdown = drawdownNow(overview || {});
  lines.push(`Current drawdown: ${drawdown === null ? "unknown" : percent(drawdown)}`);
  const runs = readValue(totals.runs_today);
  lines.push(`Runs today: done ${Number.isFinite(runs?.done) ? runs.done : "unknown"}`);
  const tape = readValue(ribbon?.tape);
  const failed = Array.isArray(tape) ? tape.filter((entry) => entry.outcome === "error").length : null;
  lines.push(`Recent failed runs: ${failed === null ? "unknown" : failed}`);
  return { lines, asOf: oldestInstant([overview?.snapshot_at, overview?.generated_at].filter(Boolean)) };
}

export function renderPositions(overview, targets, nameOf = () => "") {
  const rows = readValue(overview?.book) || [];
  const labels = accountLabels(rows, nameOf);
  const lines = ["[Accounts] (no amounts)"];
  quotaNotice(lines, overview);
  rows.slice(0, LIST_LIMIT).forEach((row, index) => {
    const mode = readValue(row.mode);
    const strategy = readValue(row.strategy);
    const outcome = readValue(row.last_run)?.outcome;
    const parts = row.observed_reason === "runtime_target_retired"
      ? ["balances only", `day ${percent(row.day_change?.ratio)}`]
      : [
        `mode ${MODE[mode] || "unknown"}`,
        `strategy ${strategyLabel(strategy)}`,
        `day ${percent(row.day_change?.ratio)}`,
        `last run ${OUTCOME[outcome] || "unknown"}`,
      ];
    lines.push(`${labels[index]}: ${parts.join(", ")}`);
  });
  if (rows.length > LIST_LIMIT) lines.push(`${rows.length - LIST_LIMIT} more accounts not listed`);
  if (!rows.length) lines.push("No readable accounts.");
  if (Array.isArray(targets)) lines.push(`Configured switch targets: ${targets.length} (not operable by this bot)`);
  const times = [overview?.snapshot_at, ...rows.map((row) => row.nav?.observed_at)].filter(Boolean);
  return { lines, asOf: oldestInstant(times) };
}

export function renderPerformance(performance) {
  const risk = performance?.risk || {};
  const lines = [`[Performance] range ${/^[A-Za-z0-9]{1,4}$/.test(performance?.range || "") ? performance.range : "unknown"}`];
  quotaNotice(lines, null, null, performance);
  const items = [["Range return", "return_ratio"], ["Max drawdown", "max_drawdown_ratio"],
    ["Best day", "best_day_ratio"], ["Worst day", "worst_day_ratio"]];
  for (const [label, key] of items) lines.push(`${label}: ${percent(readValue(risk[key]))}`);
  const basis = performance?.return_basis?.kind;
  if (basis === "nav_change_unadjusted") lines.push("Basis: NAV change (not adjusted for deposits and withdrawals)");
  const times = items.map(([, key]) => readTime(risk[key])).filter(Boolean);
  return { lines, asOf: oldestInstant(times.length ? times : [performance?.generated_at].filter(Boolean)) };
}

/** Phase 1: no data read. A fixed reminder and the console link. */
export function renderApprovals(consoleUrl) {
  const lines = ["[Approvals]", "This bot does not read the approval queue. Check the console for pending items."];
  if (consoleUrl) lines.push(`Console: ${consoleUrl}`);
  return { lines, asOf: NOT_READ };
}

export function renderAlerts(ribbon, overview) {
  const lines = ["[Alerts]"];
  quotaNotice(lines, overview, ribbon);
  const needs = readValue(overview?.needs_you);
  const badge = ribbon?.alert_badge;
  lines.push(badge?.status === "unknown" ? "Alert count: not supported" : `Alert count: ${readValue(badge) ?? "unknown"}`);
  lines.push(`Needs your attention: ${Array.isArray(needs) ? needs.length : "unknown"} items`);
  const tape = readValue(ribbon?.tape);
  const failed = Array.isArray(tape) ? tape.filter((entry) => entry.outcome === "error") : null;
  lines.push(`Failed runs: ${failed === null ? "unknown" : failed.length}`);
  (failed || []).slice(0, LIST_LIMIT).forEach((entry) => {
    lines.push(`- ${label(entry.label, "Run")} failed at ${trim(entry.at).slice(0, 16).replace("T", " ")} UTC`);
  });
  const times = [readTime(ribbon?.tape), readTime(overview?.needs_you), ribbon?.generated_at].filter(Boolean);
  return { lines, asOf: oldestInstant(times) };
}

/**
 * Defense in depth for model text: account and broker identifiers never leave the Worker, even if a
 * tool result or the model produced one. Amounts are allowed (Owner decision) and are not touched.
 */
export function maskIds(text) {
  return String(text ?? "")
    .replace(/\b[A-Za-z]{1,3}\d{6,}\b/g, "[masked]")
    .replace(/\b[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\b/g, "[masked]")
    .replace(/\b[0-9a-fA-F]{16,}\b/g, "[masked]")
    .replace(/(?<![\d.,])\d{10,}(?![\d.,])/g, "[masked]");
}

// Fixed assistant replies. No model text, no user input and no error detail.
export const ASSISTANT_MESSAGES = Object.freeze({
  budget_day: "The daily question limit is reached. Try again tomorrow; commands such as /status still work.",
  budget_month: "The monthly assistant budget is used up; commands such as /status still work.",
  budget_question: "This question used up its budget and could not be answered fully. Try a smaller question.",
  gateway_error: "The assistant is temporarily unavailable. Try again later or use the commands in /help.",
  timeout: "The assistant timed out. Try again later or use the commands in /help.",
  empty: "No answer was produced. Rephrase the question or use the commands in /help.",
  not_configured: "The assistant is not configured. Use the commands in /help.",
});
