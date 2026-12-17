import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { __test } from "../web/strategy-switch-console/worker.js";

const require = createRequire(new URL("../web/strategy-switch-console/package.json", import.meta.url));
const ajv = new (require("ajv/dist/2020").default)({ strict: false, allErrors: true });
require("ajv-formats")(ajv);
const schemaDir = new URL("../schemas/desk/", import.meta.url);
for (const file of readdirSync(schemaDir).filter(file => file.endsWith(".json") && file !== "manifest.json")) {
  ajv.addSchema(JSON.parse(readFileSync(new URL(file, schemaDir), "utf8")));
}
const conforms = (name, data) => {
  const check = ajv.getSchema(`https://schemas.example.invalid/qsl/desk/n1-${name}.json`);
  assert.ok(check(data), `${name}: ${ajv.errorsText(check.errors)}`);
};
const fixtureDir = new URL("./fixtures/desk/", import.meta.url);
const WRITE = process.env.DESK_N1_WRITE_FIXTURES === "1";
const golden = (name, scenario, body) => {
  const url = new URL(`n1-${name}.${scenario}.json`, fixtureDir);
  if (WRITE) writeFileSync(url, `${JSON.stringify(body, null, 2)}\n`);
  assert.deepEqual(body, JSON.parse(readFileSync(url, "utf8")), `n1-${name}.${scenario} golden payload drifted`);
};

// ---------------------------------------------------------------- fake world
const NOW = Date.parse("2030-01-08T15:00:00Z"); // Tue; NY 10:00, Shanghai 23:00.
const ID = (n) => String(n).repeat(64);
const READS = new Set(["account_facts_list", "account_facts_history_read", "credential_maintenance_read"]);

function account(index, { currency = "USD", amount = "1000", paper = false, staleHours = 0, identity = `fake-native-${index}` } = {}) {
  const key = `fake-${index}`;
  const option = { key, target_name: `target${index}`, service_name: `${key}-service`, deployment_selector: key,
    account_selector: "default", account_scope: "live", broker_environment: paper ? "paper" : "live", supported_domains: ["us_equity"] };
  const binding = { ...option, platform: "firstrade", account_key: key, broker_account_id: identity, target_id: key,
    source_binding: { kind: "deployment_runtime_account", id: ID(index + 1) } };
  delete binding.key; delete binding.broker_environment; delete binding.supported_domains;
  const snapshot = (date, value, finishedAt) => ({ schema_version: "firstrade_account_snapshot_history.v1",
    snapshot_schema_version: "firstrade_account_snapshot.v1", account_scope: "live", target_id: key,
    source_binding: { ...binding.source_binding, status: "bound" }, broker_account_id: identity,
    observed_started_at: new Date(Date.parse(finishedAt) - 60000).toISOString(), observed_finished_at: finishedAt,
    observation_date: date, snapshot_atomic: false, broker_reported_balances: [{ currency, net_assets: value }], cash: [] });
  const currentAt = new Date(NOW - staleHours * 3600000 - 120000).toISOString();
  return { key, option, binding, current: snapshot(currentAt.slice(0, 10), amount, currentAt), snapshot };
}

function historyDays(acct, values) {
  // One stored day per value, ending yesterday (Shanghai business dates, weekdays only).
  const days = [];
  let cursor = Date.parse("2030-01-07T00:00:00Z");
  for (let index = values.length - 1; index >= 0; index -= 1) {
    while ([0, 6].includes(new Date(cursor).getUTCDay())) cursor -= 86400000;
    const date = new Date(cursor).toISOString().slice(0, 10);
    days.unshift({ observation_date: date, target_id: acct.key, account_scope: "live", source_binding_id: acct.binding.source_binding.id,
      payload: acct.snapshot(date, values[index], `${date}T21:00:00.000Z`) });
    cursor -= 86400000;
  }
  return days;
}

const PROFILES = [
  { profile: "fake_growth", label: "Fake Growth", domain: "us_equity", allowed_execution_modes: ["live", "paper", "dry_run"],
    lifecycle_stage: "live_enabled", runtime_enabled: true, can_switch_live: true },
  { profile: "fake_research", label: "Fake Research", domain: "us_equity", allowed_execution_modes: ["paper", "dry_run"], lifecycle_stage: "research_active" },
  { profile: "fake_crypto", label: "Fake Crypto", domain: "crypto", allowed_execution_modes: ["live"], lifecycle_stage: "live_enabled" },
];

function summaryFor(accounts, date, { runs = true, status = "ok", completeness = "complete" } = {}) {
  return { date, accounts: accounts.map(acct => ({ platform: "firstrade", account_alias: acct.key, status, unavailable_reason: null, completeness,
    as_of: `${date}T14:30:00Z`,
    runs: runs ? [{ id: `run-${acct.key}`, started_at: `${date}T14:31:00Z`, finished_at: `${date}T14:32:00Z`, activity: "no_signal", errors_present: false }] : [] })) };
}

function world({ accounts = [account(0), account(1)], config = true, facts = true, credential = "7", history = null, summaries = {},
  profiles = PROFILES } = {}) {
  const calls = [];
  const options = { firstrade: accounts.map(acct => acct.option) };
  const bindings = { schema_version: "qsl_account_facts_bindings.v1", bindings: accounts.map(acct => acct.binding) };
  const stored = new Map(accounts.filter(acct => acct.current).map(acct => [`firstrade:${acct.key}`, acct.current]));
  const deps = {
    // Synthetic cohorts opt into their own target registry.
    runtimeTargets: {},
    auth: async () => ({ allowed: true, login: "fake-reader" }),
    now: () => NOW,
    options: async () => { calls.push("options"); if (!config) throw Error("down"); return { options: accounts.length ? options : {}, revision: 3 }; },
    profiles: async () => { calls.push("profiles"); if (!profiles) throw Error("down"); return profiles; },
    domains: (platform, option) => option.supported_domains,
    eligibility: __test.deskStrategyEligibility,
    factsBindings: async () => { if (!facts) throw Error("down"); return bindings; },
    factsStored: async () => { calls.push("account_facts_list"); if (!facts) throw Error("down"); return stored; },
    command: async (env, command) => {
      calls.push(command.action);
      assert.ok(READS.has(command.action), `non-read command ${command.action}`);
      if (command.action === "credential_maintenance_read") {
        if (!credential) throw Error("down");
        return { id: "ibkr_flex", expires_at: "2030-01-15T00:00:00.000Z", phase: credential };
      }
      if (command.action === "account_facts_history_read") {
        const acct = accounts.find(item => item.key === command.account_key);
        const values = history?.[command.account_key];
        if (values === "fail") throw Error("down");
        return { ok: true, days: values ? historyDays(acct, values) : [] };
      }
      throw Error("unexpected");
    },
    runtimeDay: async (request, env, list, date, options) => { calls.push(`runtime:${date}`); if (options !== undefined) calls.push(`options:${date}:${JSON.stringify(options)}`); if (summaries[date] === "fail") throw Error("down"); return summaries[date] ?? summaryFor(accounts, date); },
  };
  return { deps, calls, env: { ACCOUNT_FACTS_READ_MODEL_ENABLED: "true" } };
}

const get = (path, init = {}) => new Request(`https://console.example${path}`, init);
async function body(response, status = 200) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  return response.json();
}
const assertNoPrivate = (payload) => {
  const text = JSON.stringify(payload);
  for (const secret of ["fake-native-", ID(1), ID(2), "default\""]) assert.ok(!text.includes(secret), `private value leaked: ${secret.slice(0, 12)}`);
};


export { NOW, ID, account, historyDays, PROFILES, summaryFor, world, get, body, assertNoPrivate, conforms, golden };
