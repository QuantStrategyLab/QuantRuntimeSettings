// The only bot module with outbound network access. Three fixed calls:
//   1. the AI gateway (OpenAI-compatible chat completions), by HTTPS origin and caller secret when both
//      are set, otherwise by service binding,
//   2. GitHub issue search (GET, read-only token, fixed host),
//   3. Telegram sendMessage (fixed host, the bot token is part of the URL and is never logged).
// Failures return fixed codes. No error text, URL, header or body is ever logged or returned.
import { PR_LABEL, PR_LIMIT, PR_ORGS } from "./constants.js";

const GATEWAY_TIMEOUT_MS = 20_000; // for the whole call, including the grant
const GATEWAY_CALLER = "qsl-telegram-console";
const SIDE_TIMEOUT_MS = 8_000;

const secret = (value) => (typeof value === "string" ? value.trim() : "");

/** The configured gateway origin, or "" unless a bare HTTPS origin and the caller secret are both set. */
function gatewayOrigin(env) {
  if (!secret(env.QSL_TELEGRAM_GATEWAY_SECRET)) return "";
  try {
    const url = new URL(secret(env.AI_GATEWAY_URL));
    return url.protocol === "https:" && url.href === `${url.origin}/` ? url.origin : "";
  } catch { return ""; }
}

export const gatewayConfigured = (env) => Boolean(gatewayOrigin(env)) || typeof env.AI_GATEWAY?.fetch === "function";
export const sendConfigured = (env) => /^[0-9]{3,20}:[A-Za-z0-9_-]{20,80}$/.test(secret(env.TELEGRAM_BOT_TOKEN));

function parseArguments(raw) {
  if (raw && typeof raw === "object") return raw;
  try { const parsed = JSON.parse(raw || "{}"); return parsed && typeof parsed === "object" ? parsed : {}; } catch { return {}; }
}

/** The model the gateway says it used, or "". */
const servedModel = (served) => (/^[A-Za-z0-9._-]{1,60}$/.test(served?.model ?? "") ? `${served.model}${served.fallback ? " (fallback)" : ""}` : "");

/** One POST to the gateway origin. A redirect is returned as a failed response and never followed. */
const gatewayPost = (origin, path, headers, body, signal) => fetch(`${origin}${path}`, { method: "POST", headers, body, signal, redirect: "manual" });

/** The caller secret buys a short-lived grant, and only the grant accompanies the model call. */
async function callByOrigin(env, origin, body, signal) {
  const issued = await gatewayPost(origin, "/v1/token/machine", {
    Authorization: `Bearer ${secret(env.QSL_TELEGRAM_GATEWAY_SECRET)}`, "x-caller-id": GATEWAY_CALLER,
  }, undefined, signal);
  if (!issued.ok) return issued;
  const { token: grant } = await issued.json();
  return gatewayPost(origin, "/v1/chat/completions", { Authorization: `Bearer ${grant}`, "Content-Type": "application/json" }, body, signal);
}

/**
 * One model call. request: { model, messages, tools, maxOutput }.
 * Failures return { ok:false } with a code only for quota exhaustion.
 * Success returns { ok:true, text, message, calls, usage } where
 * calls = [{ id, name }] (arguments are ignored: every tool takes none) and usage is
 * { input, output } in model units, or null when the gateway reports none.
 */
export async function callGateway(env, request) {
  if (!gatewayConfigured(env)) return { ok: false };
  const origin = gatewayOrigin(env);
  const body = { model: request.model, messages: request.messages, max_tokens: request.maxOutput, temperature: 0 };
  if (request.tools.length) { body.tools = request.tools; body.tool_choice = "auto"; }
  try {
    const signal = AbortSignal.timeout(GATEWAY_TIMEOUT_MS);
    // The binding selects the Worker and caller identity. Only the path is routed.
    const response = origin ? await callByOrigin(env, origin, JSON.stringify(body), signal) : await env.AI_GATEWAY.fetch(new Request("https://gateway.invalid/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    }));
    const data = await response.json();
    if (data?.error?.type === "quota_exhausted") return { ok: false, code: "quota_exhausted" };
    if (!response.ok || data?.error) return { ok: false };
    const message = data?.choices?.[0]?.message;
    if (!message || typeof message !== "object") return { ok: false };
    const calls = (Array.isArray(message.tool_calls) ? message.tool_calls : [])
      .map((call) => ({ id: String(call?.id ?? ""), name: String(call?.function?.name ?? ""), args: parseArguments(call?.function?.arguments) }))
      .filter((call) => call.id && call.name);
    const input = data?.usage?.prompt_tokens;
    const output = data?.usage?.completion_tokens;
    const usage = Number.isFinite(input) && Number.isFinite(output) ? { input, output } : null;
    const text = typeof message.content === "string" ? message.content : "";
    return { ok: true, text, calls, usage, model: servedModel(data.gateway), message: { role: "assistant", content: text || null, ...(calls.length ? { tool_calls: message.tool_calls } : {}) } };
  } catch { return { ok: false }; }
}

/** Open PRs across the two organizations. Resolves { status, items } with raw search items. */
export async function searchOpenPullRequests(env) {
  const credential = secret(env.ASSISTANT_GITHUB_READ_TOKEN);
  if (!credential) return { status: "not_configured", items: [] };
  const url = new URL("https://api.github.com/search/issues");
  url.searchParams.set("q", `is:pr is:open label:${PR_LABEL} ${PR_ORGS.map((org) => `org:${org}`).join(" ")}`);
  url.searchParams.set("sort", "updated");
  url.searchParams.set("per_page", String(PR_LIMIT));
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json", Authorization: `Bearer ${credential}`,
        "User-Agent": "qsl-telegram-assistant", "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(SIDE_TIMEOUT_MS),
    });
    if (!response.ok) return { status: "error", items: [] };
    const data = await response.json();
    return { status: "ok", items: Array.isArray(data?.items) ? data.items.slice(0, PR_LIMIT) : [] };
  } catch { return { status: "error", items: [] }; }
}

/** Resolves true when Telegram accepted the message. */
export async function sendTelegramMessage(env, chatId, text) {
  if (!sendConfigured(env)) return false;
  try {
    const response = await fetch(`https://api.telegram.org/bot${secret(env.TELEGRAM_BOT_TOKEN)}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(SIDE_TIMEOUT_MS),
    });
    return response.ok;
  } catch { return false; }
}
