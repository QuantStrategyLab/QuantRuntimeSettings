// POST /telegram/webhook: read-only QSL bot (phase 1 commands, phase 2 assistant).
//
// Trust: the secret header plus the Owner's Telegram user id and chat id, all
// from worker configuration. Everything else is rejected with one identical
// empty 200 and an audit line that carries a reason code and no message content.
// Commands: the reply is the webhook response body. Reads are the existing GET-only
// Desk projections (reads.js), called in-process with a fixed bot identity.
// Assistant: free text is answered after the webhook returns (ctx.waitUntil) and sent with
// sendMessage. This file names no network, token or storage primitive; those live in
// transport.js and budget_store.js and are reached only through the `io` object below.
import {
  ASSISTANT_REPLY_MAX_CHARS, AUDIT_ASSISTANT_EVENT, AUDIT_EVENT, MAX_UPDATE_BYTES, NOT_READ, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS,
  TELEGRAM_SECRET_HEADER,
} from "./constants.js";
import {
  ASSISTANT_MESSAGES, createRateLimiter, finishReply, firstId, helpText, hintText, ownerMatch, parseCommand,
  readValue, renderAlerts, resolveDisplayTimeZone, renderApprovals, renderPerformance, renderPositions, renderStatus, safeEqual,
} from "./helpers.js";
import { shortAccountName } from "../desk/account_name.js";
import { answerQuestion } from "./assistant.js";
import { admit, parseAssistantConfig } from "./budget.js";
import { addCost, budgetStoreAvailable, loadBudget, reserveQuestion } from "./budget_store.js";
import { readers } from "./reads.js";
import { callGateway, gatewayConfigured, searchOpenPullRequests, sendConfigured, sendTelegramMessage } from "./transport.js";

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

const DEFAULT_IO = Object.freeze({
  callGateway, searchOpenPullRequests, sendTelegramMessage, loadBudget, reserveQuestion, addCost,
});

function auditAssistant(code, details, now) {
  // Fixed vocabulary and counters only: never the question, the answer, ids or secrets.
  console.log(JSON.stringify({ event: AUDIT_ASSISTANT_EVENT, outcome: code, ...details, at: new Date(now).toISOString() }));
}

const assistantReady = (env, deps) => gatewayConfigured(env) && sendConfigured(env) && budgetStoreAvailable(env)
  && typeof deps.ctx?.waitUntil === "function";

/** One assistant turn after the webhook returns. Gateway quota exhaustion skips delivery. */
async function assistantTurn(request, env, deps, question, chatId) {
  const io = { ...DEFAULT_IO, ...(deps.io || {}) };
  const clock = deps.now || Date.now;
  const timeZone = resolveDisplayTimeZone(env.OWNER_DISPLAY_TIME_ZONE);
  let reply = { text: ASSISTANT_MESSAGES.gateway_error, asOf: NOT_READ };
  let code = "error";
  let counters = { micros: 0, toolCalls: 0, modelCalls: 0 };
  try {
    const config = parseAssistantConfig(env);
    const state = await io.loadBudget(env, clock(), timeZone);
    const gate = state ? admit(state, config) : "not_configured";
    if (gate) {
      reply = { text: ASSISTANT_MESSAGES[gate], asOf: NOT_READ };
      code = gate;
    } else {
      await io.reserveQuestion(env, state);
      const result = await answerQuestion({
        question, config, state, now: clock, read: readers(request, env, deps),
        pullRequests: () => io.searchOpenPullRequests(env),
        callModel: (call) => io.callGateway(env, call),
      });
      counters = { micros: result.micros, toolCalls: result.toolCalls, modelCalls: result.modelCalls };
      if (result.code === "quota_exhausted") reply = null;
      await io.addCost(env, state, result.micros);
      if (reply) reply = { text: result.model ? `${result.text}\nModel: ${result.model}` : result.text, asOf: result.asOf };
      code = result.code;
    }
  } catch { code = "error"; }
  const sent = reply !== null && await io.sendTelegramMessage(env, chatId, finishReply([reply.text], reply.asOf, timeZone, ASSISTANT_REPLY_MAX_CHARS));
  auditAssistant(code, { sent, cost_micros: counters.micros, tool_calls: counters.toolCalls, model_calls: counters.modelCalls }, clock());
}

const unavailable = (title) => ({ lines: [title, "Data is temporarily unavailable. Try again later."], asOf: null });

async function commandReply(command, request, env, deps) {
  const read = readers(request, env, deps);
  const consoleUrl = new URL("/?page=decisions", request.url).href;
  if (command === "help") return { lines: [helpText()], asOf: NOT_READ };
  if (command === "approvals") return renderApprovals(consoleUrl);
  if (command === "status") {
    const [overview, ribbon] = await Promise.all([read.overview(), read.ribbon()]);
    return overview ? renderStatus(overview, ribbon) : unavailable("[Status]");
  }
  if (command === "positions") {
    const [overview, targets, accounts] = await Promise.all([read.overview(), read.targets(), read.accounts()]);
    if (!overview) return unavailable("[Accounts]");
    const view = renderPositions(overview, targets?.targets, shortAccountName);
    const brokers = readValue(accounts?.brokers);
    const action = Array.isArray(brokers) ? brokers.filter((b) => b.credential?.requires_action === true).length : null;
    if (action) view.lines.push(`Brokers needing credential action: ${action}`);
    return view;
  }
  if (command === "performance") {
    const performance = await read.performance();
    return performance ? renderPerformance(performance) : unavailable("[Performance]");
  }
  const [overview, ribbon] = await Promise.all([read.overview(), read.ribbon()]);
  return overview || ribbon ? renderAlerts(ribbon, overview) : unavailable("[Alerts]");
}

function reply(chatId, text) {
  return new Response(JSON.stringify({ method: "sendMessage", chat_id: chatId, text, disable_web_page_preview: true }), {
    status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/**
 * deps.desk(session): Desk N1 dependencies bound to that read-only session.
 * deps.options(env): the account options loader (configuration read).
 * deps.ctx: the Worker execution context (waitUntil), needed only by the assistant.
 * deps.handlers, deps.io, deps.limiter, deps.now: test seams only.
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
  const freeText = command === "unknown" && !update.message.text.trim().startsWith("/") ? update.message.text.trim() : "";
  if (freeText && assistantReady(env, deps)) {
    deps.ctx.waitUntil(assistantTurn(request, env, deps, freeText, ownerChat));
    audit("served", "assistant_started", now);
    return silent();
  }
  if (command === null || command === "unknown") {
    audit("served", command === null ? "non_text" : "unknown", now);
    return reply(ownerChat, finishReply([hintText()], NOT_READ));
  }
  let view;
  try { view = await commandReply(command, request, env, deps); } catch { view = unavailable("[Query]"); }
  audit("served", command, now);
  return reply(ownerChat, finishReply(view.lines, view.asOf, resolveDisplayTimeZone(env.OWNER_DISPLAY_TIME_ZONE)));
}
