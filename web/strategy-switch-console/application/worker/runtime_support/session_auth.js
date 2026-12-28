// Session, logout and worker entry-point helpers extracted from runtime_support.js.
import { PLATFORM_CONFIG } from "../../../config.js";
import { readSession, isReadonlyVerifyMutation, READONLY_VERIFY_MUTATION_ERROR } from "../../auth/session.js";
import { decisionFields } from "../../console_api/presentation.js";
import { createDeskAuth } from "../../desk/http.js";
import { HttpError } from "../../http_error.js";
import { supportedBrokerEnvironmentsForPlatform } from "../../research_promotion/tickets.js";
import { runtimeInstanceCommand, runtimeInstanceFields } from "../../runtime_instances/command.js";
import { cleanChoice, cleanSlug } from "../../schema_validators.js";
import { SUPPORTED_PLATFORMS } from "../../strategy_and_account_normalizers/constants.js";
import { cleanAccountOption, normalizeBrokerEnvironment } from "../../strategy_and_account_normalizers/helpers.js";
import { buildAdminState } from "./account_settings.js";
import { loadLegacyAccountOptionsConfig, loadStrategyProfilesConfig } from "./config_store.js";
import { json, requireSameOrigin } from "./http_utils.js";
import { assertStrategyAllowedForAccount } from "./switch_inputs.js";

export async function credentialMaintenanceResponse(request, env, url) {
  const machine = url.pathname.startsWith("/api/internal/");
  const suffix = url.pathname.split("/").at(-1);
  let action = "credential_maintenance_read";
  if (machine) {
    const expected = typeof env.STRATEGY_SWITCH_SYNC_TOKEN === "string" ? env.STRATEGY_SWITCH_SYNC_TOKEN : "";
    // No dispatch fallback, and no alias for broker, control or session authority.
    const aliases = Object.entries(env).filter(([name, value]) => name !== "STRATEGY_SWITCH_SYNC_TOKEN" &&
      (name.endsWith("_TOKEN") || name === "SESSION_SECRET") && typeof value === "string" && value && value === expected);
    if (!expected || aliases.length) throw new HttpError("credential_maintenance_auth_unavailable", 503);
    const supplied = (request.headers.get("Authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1] || "";
    if (supplied !== expected) throw new HttpError("credential_maintenance_auth_invalid", 401);
    if (suffix === "claim" || suffix === "ack") {
      if (request.method !== "POST") throw new HttpError("method_not_allowed", 405);
      action = `credential_maintenance_${suffix}`;
    } else if (request.method !== "GET") throw new HttpError("method_not_allowed", 405);
  } else {
    const session = await readSession(request, env);
    if (!session) throw new HttpError("login required", 401);
    if (!session.allowed) throw new HttpError("allowlist required", 403);
    if (isReadonlyVerifyMutation(request, session)) {
      throw new HttpError(READONLY_VERIFY_MUTATION_ERROR, 403);
    }
    if (request.method === "POST") {
      if (!session.admin) throw new HttpError("admin required", 403);
      requireSameOrigin(request, { requireOrigin: true });
      action = "credential_maintenance_save";
    } else if (request.method !== "GET") throw new HttpError("method_not_allowed", 405);
  }
  let body;
  if (request.method === "POST") {
    const text = await request.text();
    if (text.length > 1024) throw new HttpError("invalid_credential_maintenance_request", 400);
    try { body = JSON.parse(text); } catch { throw new HttpError("invalid_credential_maintenance_request", 400); }
  }
  const result = await runtimeInstanceCommand(env, { action, body });
  return json(!machine && request.method === "GET" ? { ...result, ...decisionFields(result, "credential_maintenance") } : result);
}

export async function runtimeInstancesResponse(request, env) {
  const session = await readSession(request, env);
  if (!session) return json({ ok: false, error: "login required" }, 401);
  if (!session.admin) return json({ ok: false, error: "admin required" }, 403);
  if (request.method === "GET") return json(await runtimeInstanceCommand(env));
  if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
  requireSameOrigin(request, { requireOrigin: true });
  let raw;
  try {
    const text = await request.text();
    if (text.length > 16384) throw new Error();
    raw = JSON.parse(text);
  } catch {
    throw new HttpError("invalid_runtime_instance_request", 400);
  }
  runtimeInstanceFields(raw, ["action", "expected_revision", "platform", "key", "config", "broker_environment", "confirm"]);
  const command = { action: raw.action, expected_revision: raw.expected_revision, actor: session.login };
  if (raw.action === "initialize") {
    if (raw.confirm !== "IMPORT_EXISTING_CONFIG") throw new HttpError("runtime_instance_import_confirmation_required", 400);
    // Explicit, one-time import only. A deployment must freeze legacy writers
    // and review this input before enabling the binding and importing it.
    command.account_options = (await loadLegacyAccountOptionsConfig(env)).options || {};
  } else if (raw.action === "create" || raw.action === "edit") {
    try {
      if (!SUPPORTED_PLATFORMS.includes(raw.platform) || PLATFORM_CONFIG[raw.platform].dry_run_only) throw new Error();
      runtimeInstanceFields(raw.config, ["key", "label", "target_name", "account_selector", "deployment_selector", "account_scope", "service_name", "github_environment", "variable_scope", "cash_currency", "supported_domains", "broker_environment", "default_strategy_profile", "default_execution_mode"]);
      const option = cleanAccountOption(raw.config, raw.platform, 0);
      if (!option.account_selector || !option.deployment_selector || !option.service_name) throw new Error();
      option.default_execution_mode = raw.config.default_execution_mode || "dry_run";
      option.default_strategy_profile = cleanSlug(raw.config.default_strategy_profile, "default_strategy_profile");
      assertStrategyAllowedForAccount({ platform: raw.platform, strategy_profile: option.default_strategy_profile, execution_mode: option.default_execution_mode }, option, await loadStrategyProfilesConfig(env));
      command.platform = raw.platform;
      command.config = option;
      if (raw.action === "edit") command.key = cleanSlug(raw.key, "key");
    } catch {
      throw new HttpError("invalid_runtime_instance_config", 400);
    }
  } else if (raw.action === "set_broker_environment") {
    try {
      if (!SUPPORTED_PLATFORMS.includes(raw.platform) || PLATFORM_CONFIG[raw.platform].dry_run_only) throw new Error();
      command.platform = cleanChoice(raw.platform, SUPPORTED_PLATFORMS, "platform");
      command.key = cleanSlug(raw.key, "key");
      command.broker_environment = normalizeBrokerEnvironment(raw.broker_environment);
      if (!supportedBrokerEnvironmentsForPlatform(command.platform).includes(command.broker_environment)) throw new Error();
    } catch {
      throw new HttpError("invalid_broker_environment", 400);
    }
  } else if (raw.action === "request_retirement") {
    command.platform = raw.platform;
    command.key = raw.key;
  } else {
    throw new HttpError("unsupported_runtime_instance_action", 400);
  }
  return json(await runtimeInstanceCommand(env, command));
}

const DEFAULT_CONSOLE_TIME_ZONE = "America/New_York";

function consoleTimeZone(env) {
  const raw = typeof env?.CONSOLE_TIME_ZONE === "string" ? env.CONSOLE_TIME_ZONE.trim() : "";
  if (!raw || raw.length > 64) return DEFAULT_CONSOLE_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: raw });
    return raw;
  } catch {
    return DEFAULT_CONSOLE_TIME_ZONE;
  }
}

export async function sessionPayload(request, env) {
  const session = await readSession(request, env);
  return {
    authenticated: Boolean(session),
    login: session?.login || null,
    allowed: Boolean(session?.allowed),
    admin: Boolean(session?.admin),
    ...(session?.readonlyVerify === true && { readonly_verify: true }),
    server_time: new Date().toISOString(),
    time_zone: consoleTimeZone(env),
  };
}

export async function adminConfigResponse(request, env) {
  const session = await readSession(request, env);
  if (!session) return json({ ok: false, error: "login required" }, 401);
  if (!session.admin) return json({ ok: false, error: "admin required" }, 403);
  return json(await buildAdminState(session, env));
}

export const deskAuth = createDeskAuth({ readSession, requireSameOrigin });
