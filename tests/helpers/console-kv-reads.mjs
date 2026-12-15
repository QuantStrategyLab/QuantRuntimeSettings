import { deskReadResponse } from "../../web/strategy-switch-console/application/runtime_instances/desk_n1_readback.js";
import worker, { __test } from "../../web/strategy-switch-console/worker.js";
import { KvDirectory } from "../../web/strategy-switch-console/kv_directory.js";

export function countingKv(values) {
  const counts = { get: 0, list: 0, keys: [] };
  return {
    counts,
    reset() { counts.get = counts.list = counts.keys.length = 0; },
    async get(key) {
      counts.get++;
      const keys = Array.isArray(key) ? key : [key];
      counts.keys.push(...keys);
      if (keys.some(k => this.fail?.(k))) throw Error("KV get() limit exceeded for the day.");
      if (Array.isArray(key)) return new Map(keys.map(k => [k, values.get(k) ?? null]));
      return values.get(key) ?? null;
    },
    async getWithMetadata(key) { return { value: await this.get(key), metadata: null }; },
    async put(key, value) { values.set(key, value); },
    async list({ prefix = "" } = {}) {
      counts.list++;
      if (this.failList) throw Error("KV list() limit exceeded for the day.");
      return { keys: [...values.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true };
    },
  };
}

function fixture() {
  const options = Array.from({ length: 10 }, (_, i) => ({
    key: `account-${i}`, label: `Account ${i}`, target_name: `account-${i}`, service_name: "synthetic-service",
    deployment_selector: `deployment-${i}`, account_scope: "live", account_selector: `U10000${i}`,
  }));
  const bindings = options.map((o, i) => ({
    platform: "ibkr", account_key: o.key, account_scope: o.account_scope, target_name: o.target_name,
    service_name: o.service_name, deployment_selector: o.deployment_selector, account_selector: o.account_selector,
    target_id: `target-${i}`, source_binding: { kind: "deployment_runtime_account", id: (i + 1).toString(16).repeat(64) },
  }));
  const registry = bindings.map((f, i) => ({
    account_key: f.account_key, target_id: f.target_id, source_binding_id: f.source_binding.id,
    strategy_profile: "synthetic-strategy", target_key: `synthetic-service|synthetic-strategy|live|${(i + 1).toString(16).repeat(32)}`,
  }));
  const values = new Map([
    ["account_facts_bindings", JSON.stringify({ schema_version: "qsl_account_facts_bindings.v1", bindings })],
    ["runtime_daily_bindings", JSON.stringify({ schema_version: "qsl_runtime_daily_bindings.v1", bindings: registry })],
    ["runtime_target_lifecycle_source:fixture", "{}"],
  ]);
  return { options, values };
}

function instances(options, directory) {
  return { idFromName: name => name, get: name => ({
    async fetch(url, init = {}) {
      const cmd = JSON.parse(init.body || "{}");
      if (name === "console-kv-directory-v1") {
        if (cmd.action === "read") return deskReadResponse(new Request(url, init), {
          readDirectory: (prefix, limit) => directory.command({ action: "read", prefix, limit }),
        });
        return Response.json(await directory.command(cmd));
      }
      const state = { initialized: true, account_options: { ibkr: options }, revision: 1 };
      if (!cmd.action) return Response.json(state);
      if (cmd.action === "credential_maintenance_read") return Response.json({ id: "ibkr_flex", phase: "unknown" });
      if (cmd.action === "market_benchmark_read") return Response.json({ ok: true, points: [] });
      if (cmd.action === "account_settings_read") return Response.json({
        ...state, risk: { revision: 1 }, platform: cmd.platform, key: cmd.key, config: options.find(o => o.key === cmd.key),
      });
      return Response.json({ ok: true, observations: [], days: [], declarations: [], readbacks: {} });
    },
  }) };
}

export async function consoleFixture() {
  const { options, values } = fixture();
  const kv = countingKv(values);
  const env = {
    STRATEGY_SWITCH_CONFIG: kv,
    RUNTIME_DAILY_READ_MODEL_ENABLED: "true", ACCOUNT_FACTS_READ_MODEL_ENABLED: "true",
    SESSION_SECRET: "synthetic-session", STRATEGY_SWITCH_ADMIN_LOGINS: "reader",
    TELEGRAM_WEBHOOK_SECRET: "synthetic-webhook-secret-value", OWNER_TELEGRAM_USER_ID: "1001",
    QSL_GLOBAL_TELEGRAM_CHAT_ID: "2002", RUNTIME_SETTINGS_DISPATCH_TOKEN: "synthetic-dispatch",
  };
  const storage = new Map();
  const directory = new KvDirectory({
    async get(k) { return structuredClone(storage.get(k)); },
    async put(k, v) { storage.set(k, structuredClone(v)); },
  }, kv, env);
  env.STRATEGY_SWITCH_RUNTIME_INSTANCES = instances(options, directory);
  const cookie = await __test.makeSession("reader", [], env);
  async function run(path) {
    kv.reset();
    const pending = [];
    const ctx = { waitUntil(task) { pending.push(task); } };
    if (path === "scheduled") {
      await worker.scheduled({}, env, ctx);
      await Promise.all(pending);
      return;
    }
    const bot = path === "/status";
    const request = new Request("https://fixture.invalid" + (bot ? "/telegram/webhook" : path), bot ? {
      method: "POST", headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": env.TELEGRAM_WEBHOOK_SECRET },
      body: JSON.stringify({ update_id: 1, message: { message_id: 1, from: { id: 1001, is_bot: false },
        chat: { id: 2002, type: "private" }, text: "/status" } }),
    } : { headers: { Cookie: `qsl_switch_session=${cookie}` } });
    const res = await worker.fetch(request, env, ctx);
    await Promise.all(pending);
    return { status: res.status, body: await res.json() };
  }
  return { run, kv, values };
}
