// Pure helpers: guards, parsing and Chinese reply rendering for the read-only bot.
// Replies are built only from fixed strings and projection fields. User input is
// never echoed, amounts are never printed and account identifiers are never shown.
import {
  COMMANDS, DEFAULT_TIME_ZONE, LIST_LIMIT, MAX_COMMAND_CHARS, NOT_READ, REPLY_MAX_CHARS,
} from "./constants.js";

const OK = new Set(["known", "stale", "partial"]);
const OUTCOME = { filled: "已成交", no_op: "无操作", error: "失败" };
const MODE = { dry_run: "演练", paper: "模拟盘", live: "实盘" };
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
  return value === null ? "未知" : `${(value * 100).toFixed(2)}%`;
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
  if (!shown || (id && shown.toLowerCase() === id.toLowerCase())) return "未知";
  return shown;
}

/** Oldest valid instant among the candidates, as epoch ms; null when none. */
export function oldestInstant(candidates) {
  const times = candidates.map((value) => Date.parse(value)).filter(Number.isFinite);
  return times.length ? Math.min(...times) : null;
}

export function formatAsOf(ms, timeZone = DEFAULT_TIME_ZONE) {
  if (!Number.isFinite(ms)) return "数据截至：未知";
  let zone = timeZone;
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); } catch { zone = DEFAULT_TIME_ZONE; }
  const text = new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).format(new Date(ms));
  return `数据截至：${text}（${zone}）`;
}

/** The one reply formatter: the data-as-of line is always last and its length is reserved. */
export function finishReply(lines, asOf, timeZone, maxChars = REPLY_MAX_CHARS) {
  const footer = asOf === NOT_READ ? "数据截至：本机器人未读取数据" : formatAsOf(asOf, timeZone);
  const room = maxChars - footer.length - 1;
  let body = lines.join("\n");
  if (body.length > room) body = `${body.slice(0, room - 1)}…`;
  return `${body}\n${footer}`;
}

const platformOrdinals = (rows) => {
  const seen = new Map();
  return rows.map((row) => {
    const name = label(row.platform_label ?? row.label, "账户");
    const next = (seen.get(name) || 0) + 1;
    seen.set(name, next);
    return `${name} #${next}`;
  });
};

export function helpText() {
  return [
    "可用命令（只读）：",
    "/status 总体状态", "/positions 各账户概览", "/performance 收益与回撤",
    "/approvals 待处理审批提醒", "/alerts 近期告警", "/help 本说明",
  ].join("\n");
}

export const hintText = () => "无法识别的内容。发送 /help 查看可用命令。";

function drawdownNow(overview) {
  const series = readValue(overview.equity_curve)?.drawdown;
  return num(Array.isArray(series) ? series.at(-1) : null);
}

export function renderStatus(overview, ribbon) {
  const totals = overview?.totals || {};
  const lines = ["【总体状态】"];
  const fresh = overview?.freshness?.data_status;
  lines.push(`数据状态：${{ ready: "正常", stale: "已过期", unavailable: "不可用" }[fresh] || "未知"}`);
  lines.push(`覆盖账户：${totals.coverage?.included ?? "?"}/${totals.coverage?.total ?? "?"}`);
  const day = totals.day_change?.ratio;
  lines.push(`当日净值变化：${percent(day)}`);
  const drawdown = drawdownNow(overview || {});
  lines.push(`当前回撤：${drawdown === null ? "未知" : percent(drawdown)}`);
  const runs = readValue(totals.runs_today);
  lines.push(`今日运行：已完成 ${Number.isFinite(runs?.done) ? runs.done : "未知"}`);
  const tape = readValue(ribbon?.tape);
  const failed = Array.isArray(tape) ? tape.filter((entry) => entry.outcome === "error").length : null;
  lines.push(`近期失败运行：${failed === null ? "未知" : failed}`);
  return { lines, asOf: oldestInstant([overview?.snapshot_at, overview?.generated_at].filter(Boolean)) };
}

export function renderPositions(overview, targets) {
  const rows = readValue(overview?.book) || [];
  const labels = platformOrdinals(rows);
  const lines = ["【账户概览】（不含金额与账号）"];
  rows.slice(0, LIST_LIMIT).forEach((row, index) => {
    const mode = readValue(row.mode);
    const strategy = readValue(row.strategy);
    const outcome = readValue(row.last_run)?.outcome;
    const parts = [
      `模式 ${MODE[mode] || "未知"}`,
      `策略 ${strategyLabel(strategy)}`,
      `当日 ${percent(row.day_change?.ratio)}`,
      `最近运行 ${OUTCOME[outcome] || "未知"}`,
    ];
    lines.push(`${labels[index]}：${parts.join("，")}`);
  });
  if (rows.length > LIST_LIMIT) lines.push(`另有 ${rows.length - LIST_LIMIT} 个账户未列出`);
  if (!rows.length) lines.push("暂无可读账户。");
  if (Array.isArray(targets)) lines.push(`已配置切换目标：${targets.length} 个（本机器人不可操作）`);
  const times = [overview?.snapshot_at, ...rows.map((row) => row.nav?.observed_at)].filter(Boolean);
  return { lines, asOf: oldestInstant(times) };
}

export function renderPerformance(performance) {
  const risk = performance?.risk || {};
  const lines = [`【收益与回撤】区间 ${/^[A-Za-z0-9]{1,4}$/.test(performance?.range || "") ? performance.range : "未知"}`];
  const items = [["区间收益", "return_ratio"], ["最大回撤", "max_drawdown_ratio"],
    ["最佳单日", "best_day_ratio"], ["最差单日", "worst_day_ratio"]];
  for (const [label, key] of items) lines.push(`${label}：${percent(readValue(risk[key]))}`);
  const basis = performance?.return_basis?.kind;
  if (basis === "nav_change_unadjusted") lines.push("口径：净值变化（未剔除出入金）");
  const times = items.map(([, key]) => readTime(risk[key])).filter(Boolean);
  return { lines, asOf: oldestInstant(times.length ? times : [performance?.generated_at].filter(Boolean)) };
}

/** Phase 1: no data read. A fixed reminder and the console link. */
export function renderApprovals(consoleUrl) {
  const lines = ["【待处理审批】", "机器人在当前阶段不读取审批队列，请在控制台查看待处理项。"];
  if (consoleUrl) lines.push(`控制台：${consoleUrl}`);
  return { lines, asOf: NOT_READ };
}

export function renderAlerts(ribbon, overview) {
  const lines = ["【近期告警】"];
  const needs = readValue(overview?.needs_you);
  const badge = ribbon?.alert_badge;
  lines.push(badge?.status === "unknown" ? "告警总数：暂不支持统计" : `告警总数：${readValue(badge) ?? "未知"}`);
  lines.push(`需要你关注：${Array.isArray(needs) ? needs.length : "未知"} 项`);
  const tape = readValue(ribbon?.tape);
  const failed = Array.isArray(tape) ? tape.filter((entry) => entry.outcome === "error") : null;
  lines.push(`失败运行：${failed === null ? "未知" : failed.length} 次`);
  (failed || []).slice(0, LIST_LIMIT).forEach((entry) => {
    lines.push(`- ${label(entry.label, "运行")} 于 ${trim(entry.at).slice(0, 16).replace("T", " ")} UTC 失败`);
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
  budget_day: "今日提问次数已达上限，明天再试；命令（/status 等）仍可使用。",
  budget_month: "本月 AI 助手预算已用完，命令（/status 等）仍可使用。",
  budget_question: "这个问题用掉了本次预算上限，无法给出完整回答。请把问题拆小一点。",
  gateway_error: "AI 助手暂时不可用，请稍后再试，或使用 /help 中的命令。",
  timeout: "AI 助手响应超时，请稍后再试，或使用 /help 中的命令。",
  empty: "没能生成回答，请换个问法，或使用 /help 中的命令。",
  not_configured: "AI 助手尚未配置。可使用 /help 中的命令。",
});
