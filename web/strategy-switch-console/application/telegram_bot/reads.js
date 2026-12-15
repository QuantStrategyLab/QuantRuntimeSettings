// The only module of the bot that imports Desk handlers: the five read-only GET projections,
// called in-process with the fixed bot identity. Shared by the phase-1 commands and the assistant tools.
import { deskAccountsResponse } from "../desk/accounts.js";
import { deskOverviewResponse } from "../desk/overview.js";
import { deskPerformanceResponse } from "../desk/performance.js";
import { deskRibbonResponse } from "../desk/ribbon.js";
import { deskSwitchTargetsResponse } from "../desk/switch_targets.js";
import { BOT_READ_SESSION } from "./constants.js";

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

/** Each reader resolves to the projection JSON, or null when the read fails. */
export function readers(request, env, deps) {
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
