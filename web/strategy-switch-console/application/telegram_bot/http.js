// POST /telegram/webhook: read-only QSL bot, phase 1.
//
// Trust: the secret header plus the Owner's Telegram user id and chat id, all
// from worker configuration. Everything else is rejected with one identical
// empty 200 and an audit line that carries a reason code and no message content.
// Reads: existing GET-only Desk projections, called in-process with a fixed
// bot identity. No write handler, session, token or outbound fetch is used; the
// reply is the webhook response body, so the worker never holds the bot token.
import { deskAccountsResponse } from "../desk/accounts.js";
import { deskOverviewResponse } from "../desk/overview.js";
import { deskPerformanceResponse } from "../desk/performance.js";
import { deskRibbonResponse } from "../desk/ribbon.js";
import { deskSwitchTargetsResponse } from "../desk/switch_targets.js";
import {
  AUDIT_EVENT, BOT_READ_SESSION, MAX_UPDATE_BYTES, NOT_READ, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS,
  TELEGRAM_SECRET_HEADER,
} from "./constants.js";
import {
  createRateLimiter, finishReply, firstId, helpText, hintText, ownerMatch, parseCommand,
  readValue, renderAlerts, renderApprovals, renderPerformance, renderPositions, renderStatus, safeEqual,
} from "./helpers.js";

const defaultLimiter = createRateLimiter(RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS);

const silent = () => new Response("", { status: 200, headers: { "Cache-Control": "no-store" } });

function audit(outcome, detail, now) {
  // Fixed vocabulary only: never message text, ids, headers or secrets.
  console.log(JSON.stringify({ event: AUDIT_EVENT, outcome, detail, at: new Date(now).toISOString() }));
}

async function readBounded(request) {
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > MAX_UPDATE_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_UPDATE_BYTES) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  return new TextDecoder().decode(await new Blob(chunks).arrayBuffer());
}

async function getJson(handler, request, env, deps, path) {
  try {
    const response = await handler(new Request(new URL(path, request.url), { method: "GET" }), env, deps);
    return response.ok ? await response.json() : null;
  } catch { return null; }
}

const HANDLERS = Object.freeze({
  ribbon: deskRibbonResponse, overview: deskOverviewResponse, accounts: deskAccountsResponse,
  performance: deskPerformanceResponse, targets: deskSwitchTargetsResponse,
});

function readers(request, env, deps) {
  const desk = deps.desk(BOT_READ_SESSION);
  const handler = { ...HANDLERS, ...(deps.handlers || {}) };
  const targetDeps = { auth: async () => BOT_READ_SESSION, options: deps.options };
  const get = (name, path, handlerDeps = desk) => () => getJson(handler[name], request, env, handlerDeps, path);
  return {
    ribbon: get("ribbon", "/api/desk/ribbon"), overview: get("overview", "/api/desk/overview"),
    accounts: get("accounts", "/api/desk/accounts"), performance: get("performance", "/api/desk/performance"),
    targets: get("targets", "/api/desk/switch/targets", targetDeps),
  };
}

const unavailable = (title) => ({ lines: [title, "数据暂时不可用，请稍后再试。"], asOf: null });

async function commandReply(command, request, env, deps) {
  const read = readers(request, env, deps);
  const consoleUrl = new URL("/?page=decisions", request.url).href;
  if (command === "help") return { lines: [helpText()], asOf: NOT_READ };
  if (command === "approvals") return renderApprovals(consoleUrl);
  if (command === "status") {
    const [overview, ribbon] = await Promise.all([read.overview(), read.ribbon()]);
    return overview ? renderStatus(overview, ribbon) : unavailable("【总体状态】");
  }
  if (command === "positions") {
    const [overview, targets, accounts] = await Promise.all([read.overview(), read.targets(), read.accounts()]);
    if (!overview) return unavailable("【账户概览】");
    const view = renderPositions(overview, targets?.targets);
    const brokers = readValue(accounts?.brokers);
    const action = Array.isArray(brokers) ? brokers.filter((b) => b.credential?.requires_action === true).length : null;
    if (action) view.lines.push(`凭据需要处理的券商：${action} 个`);
    return view;
  }
  if (command === "performance") {
    const performance = await read.performance();
    return performance ? renderPerformance(performance) : unavailable("【收益与回撤】");
  }
  const [overview, ribbon] = await Promise.all([read.overview(), read.ribbon()]);
  return overview || ribbon ? renderAlerts(ribbon, overview) : unavailable("【近期告警】");
}

function reply(chatId, text) {
  return new Response(JSON.stringify({ method: "sendMessage", chat_id: chatId, text, disable_web_page_preview: true }), {
    status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/**
 * deps.desk(session): Desk N1 dependencies bound to that read-only session.
 * deps.options(env): the account options loader (configuration read).
 * deps.handlers, deps.limiter, deps.now: test seams only.
 */
export async function telegramWebhookResponse(request, env, deps) {
  const now = (deps.now || Date.now)();
  const secret = firstId(env.TELEGRAM_WEBHOOK_SECRET);
  const ownerUser = firstId(env.OWNER_TELEGRAM_USER_ID);
  const ownerChat = firstId(env.QSL_GLOBAL_TELEGRAM_CHAT_ID);
  const reject = (detail) => { audit("rejected", detail, now); return silent(); };
  if (!secret || !ownerUser || !ownerChat) return reject("not_configured");
  if (request.method !== "POST") return reject("method");
  const presented = request.headers.get(TELEGRAM_SECRET_HEADER);
  if (typeof presented !== "string" || !(await safeEqual(presented, secret))) return reject("secret");
  let raw;
  try { raw = await readBounded(request); } catch { return reject("body"); }
  if (raw === null) return reject("size");
  let update;
  try { update = JSON.parse(raw); } catch { return reject("json"); }
  if (!ownerMatch(update, ownerUser, ownerChat)) return reject("owner");
  if (!(deps.limiter || defaultLimiter)()) return reject("rate");
  const command = parseCommand(update.message);
  if (command === null || command === "unknown") {
    audit("served", command === null ? "non_text" : "unknown", now);
    return reply(ownerChat, finishReply([hintText()], NOT_READ));
  }
  let view;
  try { view = await commandReply(command, request, env, deps); } catch { view = unavailable("【查询】"); }
  audit("served", command, now);
  return reply(ownerChat, finishReply(view.lines, view.asOf, env.CONSOLE_TIME_ZONE));
}
