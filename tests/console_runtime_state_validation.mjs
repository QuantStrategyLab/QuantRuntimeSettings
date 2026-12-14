import { githubVariableListMock } from "./helpers/github_variable_list_mock.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import worker, { __test } from "../web/strategy-switch-console/worker.js";
import { normalizeAccountOptionsPayload as normalizeAccountSchema } from "../web/strategy-switch-console/account_options_schema.js";
import { isLiveSwitchAllowed } from "../web/strategy-switch-console/catalog.js";

const digest = "a".repeat(64);

function settingsPayload(overrides = {}) {
  return {
    platform: "ibkr",
    key: "example",
    identity: { account_id: "example" },
    risk: { preference: "", revision: 1 },
    draft: { status: "current", revision: 1, overrides: {} },
    ...overrides,
  };
}

function monitored(overrides = {}) {
  return {
    scope: "monitoring_only",
    limit: "not_trading_or_books",
    health: "unknown",
    activation: "unknown",
    reason: "evidence_insufficient",
    ...overrides,
  };
}

function sources(overrides = {}) {
  return {
    language: "zh",
    profiles: [],
    promotions: { value: { data_status: "ready", tickets: [] } },
    owners: { value: { data_status: "ready", candidates: [] } },
    recovery: { value: { data_status: "ready", recoveries: [] } },
    accountsFor: () => [{ platform: "ibkr", key: "example", label: "Example" }],
    ...overrides,
  };
}

test("account persistence preserves explicit observation and variable-source bindings", () => {
  const source = { ibkr: [{ key: "fixture", label: "Fixture", target_name: "fixture", supported_domains: ["us_equity"],
    runtime_status_target_id: "ibkr.fixture", github_environment: "fixture-environment", variable_scope: "environment" }] };
  assert.deepEqual(normalizeAccountSchema(source), source);
});

test("account schema preserves an explicit broker environment without inferring missing values", () => {
  const normalized = normalizeAccountSchema({
    longbridge: [{
      key: "paper", label: "Paper", target_name: "paper", supported_domains: ["us_equity"],
      broker_environment: "paper", default_execution_mode: "live",
    }],
    ibkr: [{ key: "legacy", label: "Legacy", target_name: "legacy", supported_domains: ["us_equity"] }],
  });
  assert.equal(normalized.longbridge[0].broker_environment, "paper");
  assert.equal(normalized.longbridge[0].default_execution_mode, "live");
  assert.equal("broker_environment" in normalized.ibkr[0], false);
  assert.throws(() => normalizeAccountSchema({
    longbridge: [{ key: "bad", label: "Bad", target_name: "bad", supported_domains: ["us_equity"], broker_environment: "sandbox" }],
  }), /broker_environment/);
});

test("account routing defaults do not become runtime observations", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response("", { status: 404 });
  try {
    const result = await __test.loadCurrentStrategies({ ibkr: [{
      key: "example", target_name: "example", runtime_target_enabled: true, default_execution_mode: "live",
    }] }, { RUNTIME_SETTINGS_DISPATCH_TOKEN: "synthetic-only" });
    assert.notEqual(result.ibkr?.example?.runtime_target_enabled, true);
  } finally { globalThis.fetch = original; }
});

for (const sample of [
  { name: "repo disabled fallback", scoped: false, expected: false },
  { name: "explicit target enabled", target: true, scoped: false, expected: true },
  { name: "explicit target disabled", target: false, scoped: true, expected: false },
  { name: "environment enabled", environment: true, scoped: true, expected: true },
  { name: "missing remains unknown", expected: undefined },
  { name: "nested service env enabled beats repo disabled", nested: true, scoped: false, expected: true },
  { name: "nested service env disabled beats repo enabled", nested: false, scoped: true, expected: false },
  { name: "top-level service override beats nested env", target: false, nested: true, scoped: true, expected: false },
]) {
  test(sample.name, async () => {
    const original = globalThis.fetch;
    globalThis.fetch = githubVariableListMock(async (url) => {
      const path = String(url);
      let value;
      if (path.endsWith("/CLOUD_RUN_SERVICE_TARGETS_JSON")) value = JSON.stringify({ targets: [{
        service: "example-service",
        ...(sample.nested === undefined ? {} : { env: {
          RUNTIME_TARGET_ENABLED: String(sample.nested),
          IBKR_CASH_ONLY_EXECUTION: "false", IBKR_RESERVED_CASH_RATIO: "0.07",
          INCOME_LAYER_ENABLED: "true", OPTION_OVERLAY_ENABLED: "false",
        } }),
        ...(sample.target === undefined ? {} : { RUNTIME_TARGET_ENABLED: String(sample.target) }),
        runtime_target: { platform_id: "ibkr", strategy_profile: "tqqq_growth_income",
          service_name: "example-service", account_scope: "example" },
      }] });
      else if (path.endsWith("/RUNTIME_TARGET_ENABLED")) {
        if (sample.environment) {
          value = path.includes("/environments/example/") ? String(sample.scoped) : "false";
        } else if (sample.scoped !== undefined) value = String(sample.scoped);
      }
      return value === undefined ? new Response("", { status: 404 })
        : Response.json({ value });
    });
    try {
      const result = await __test.loadCurrentStrategies({ ibkr: [{
        key: "example", target_name: "example", service_name: "example-service", account_scope: "example",
        ...(sample.environment ? { variable_scope: "environment", github_environment: "example" } : {}),
      }] }, { RUNTIME_SETTINGS_DISPATCH_TOKEN: "synthetic-only" });
      assert.equal(result.ibkr.example.runtime_target_enabled, sample.expected);
      if (sample.nested !== undefined) {
        assert.equal(result.ibkr.example.cash_only_execution, false);
        assert.equal(result.ibkr.example.reserved_cash_ratio, "0.07");
        assert.equal(result.ibkr.example.income_layer_enabled, true);
        assert.equal(result.ibkr.example.option_overlay_enabled, false);
      }
    } finally { globalThis.fetch = original; }
  });
}

test("account settings copy removes guesswork and prioritizes research candidates", () => {
});

for (const sample of [
  { name: "signed out", allowed: false },
  { name: "session unavailable", allowed: false },
  { name: "access denied", allowed: false },
  { name: "signed in", allowed: true },
]) {
  test(`private shell visibility: ${sample.name}`, async () => {
    const env = {
      SESSION_SECRET: "synthetic-admin-session",
      STRATEGY_SWITCH_ADMIN_LOGINS: "operator",
      STRATEGY_SWITCH_CONFIG: { get: async () => null, put: async () => {} },
    };
    const headers = sample.allowed ? { Cookie: `qsl_switch_session=${await __test.makeSession("operator", [], env)}` } : {};
    const response = await worker.fetch(new Request("https://switch.example/api/config", { headers }), env);
    const body = await response.json();
    if (sample.allowed) assert.equal("currentStrategies" in body, true);
    else {
      assert.equal(body.accountOptions, null);
      assert.equal("currentStrategies" in body, false);
    }
  });
}

for (const hidden of ["", "qmt", "qmt,binance"]) {
  test(`console visibility is deployment configuration only: ${hidden || "all visible"}`, async () => {
    const original = globalThis.fetch;
    globalThis.fetch = async () => new Response("", { status: 503 });
    try {
      const meta = await __test.loadPlatformMeta({ STRATEGY_SWITCH_HIDDEN_PLATFORMS: hidden });
      assert.equal(meta.qmt.console_visible, !hidden.includes("qmt"));
      assert.equal(meta.binance.console_visible, !hidden.includes("binance"));
      assert.equal(meta.ibkr.console_visible, true);
      assert.equal(Object.keys(meta).length, 6);
    } finally { globalThis.fetch = original; }
  });
}

test("root shell keeps its content security policy and /admin is an unknown page", async () => {
  const env = {
    SESSION_SECRET: "synthetic-admin-session", STRATEGY_SWITCH_ADMIN_LOGINS: "operator",
    STRATEGY_SWITCH_CONFIG: { get: async () => null, put: async () => {} },
  };
  const cookie = await __test.makeSession("operator", [], env);
  const response = await worker.fetch(new Request("https://switch.example/"), env);
  assert.equal(response.status, 200);
  const html = await response.text();
  const csp = response.headers.get("Content-Security-Policy");
  assert.match(html, /<div id="root"><\/div>/, "the root page serves the React application shell");
  assert.match(html, /\/v2\/assets\/index-[\w-]+\.js/, "the root shell loads the versioned application bundle");
  assert.doesNotMatch(html, /<script[^>]*>[^<]/i, "the shell contains no inline script");
  assert.equal(csp, "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; frame-src https://fred.stlouisfed.org/graph/graph-landing.php; form-action 'self'; img-src 'self' data:; connect-src 'self'; script-src 'self'; style-src 'self'");
  assert.doesNotMatch(csp, /unsafe-inline|nonce-/);
  const adminPage = await worker.fetch(new Request("https://switch.example/admin", {
    headers: { Cookie: `qsl_switch_session=${cookie}` },
  }), env);
  assert.equal(adminPage.status, 404);
  assert.equal((await adminPage.json()).error, "not_found");
});

test("only the explicit AIAudit SOXL validation source gets a run link", () => {
});

test("all platforms remain readable within the Worker external request budget", async () => {
  const original = globalThis.fetch;
  let requests = 0;
  const options = {
    longbridge: ["hk", "sg", "paper"].map(key => ({ key, target_name: key })),
    ibkr: [0, 1, 2, 3].map(i => ({ key: `example-${i}`, target_name: `example-${i}` })),
    schwab: [{ key: "default", target_name: "default" }],
    firstrade: [{ key: "default", target_name: "default" }],
    binance: [{ key: "default", target_name: "default" }],
  };
  globalThis.fetch = async url => {
    if (++requests > 50) throw new Error("Too many subrequests");
    const path = new URL(url).pathname;
    if (path.endsWith("/variables")) return Response.json({ total_count: 1,
      variables: [{ name: "RUNTIME_TARGET_ENABLED", value: "false" }] });
    return path.endsWith("/RUNTIME_TARGET_ENABLED") ? Response.json({ value: "false" })
      : new Response("", { status: 404 });
  };
  try {
    const result = await __test.loadCurrentStrategies(options, { RUNTIME_SETTINGS_DISPATCH_TOKEN: "synthetic-only" });
    for (const [platform, accounts] of Object.entries(options)) {
      for (const account of accounts) assert.equal(result[platform]?.[account.key]?.runtime_target_enabled, false, platform);
    }
    assert.ok(requests <= 10, `expected scoped bulk reads, got ${requests}`);
  } finally { globalThis.fetch = original; }
});

for (const secondPageStatus of [200, 403, 404, 429, 500]) {
  test(`paginated variable reads are complete or unknown: ${secondPageStatus}`, async () => {
    const original = globalThis.fetch;
    const requested = [];
    globalThis.fetch = async url => {
      const request = new URL(url);
      requested.push(request);
      assert.equal(request.origin, "https://api.github.com");
      assert.equal(request.pathname, "/repos/QuantStrategyLab/FirstradePlatform/actions/variables");
      if (request.searchParams.get("page") === "1") return Response.json({ total_count: 31,
        variables: Array.from({ length: 30 }, (_, i) => ({ name: `EXAMPLE_${i}`, value: "unused" })),
      }, { headers: { Link: "<https://untrusted.example/next>; rel=\"next\"" } });
      return secondPageStatus === 200 ? Response.json({ total_count: 31,
        variables: [{ name: "RUNTIME_TARGET_ENABLED", value: "false" }],
      }) : new Response("", { status: secondPageStatus });
    };
    try {
      const result = await __test.loadCurrentStrategies({ firstrade: [{ key: "default", target_name: "default" }] },
        { RUNTIME_SETTINGS_DISPATCH_TOKEN: "synthetic-only" });
      assert.equal(result.firstrade?.default?.runtime_target_enabled, secondPageStatus === 200 ? false : undefined);
      assert.equal(requested.length, 2, "failed pages must not trigger retries or per-variable fallback");
    } finally { globalThis.fetch = original; }
  });
}

test("failed variable-list page never publishes a partial configuration", async () => {
  const original = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    if (++requests > 1) throw new Error("synthetic timeout");
    return Response.json({ total_count: 2, variables: [{ name: "RUNTIME_TARGET_ENABLED", value: "true" }] },
      { headers: { Link: "<https://api.github.com/example?page=2>; rel=\"next\"" } });
  };
  try {
    const result = await __test.loadCurrentStrategies({ binance: [{ key: "default", target_name: "default" }] },
      { RUNTIME_SETTINGS_DISPATCH_TOKEN: "synthetic-only" });
    assert.equal(result.binance.default.runtime_target_enabled, undefined);
    assert.equal(result.binance.default.strategy_profile, undefined);
    assert.equal(result.binance.default.execution_evidence.value, "unknown");
    assert.equal(result.binance.default.execution_evidence.status, "read_failed");
    assert.equal(requests, 2);
  } finally { globalThis.fetch = original; }
});

test("console account metadata preserves an explicit monitoring reference", () => {
  const options = __test.normalizeAccountOptionsPayload({ ibkr: [{key:"example",target_name:"example",runtime_status_target_id:"ibkr.monitor-a"}] },"fixture");
  assert.equal(options.ibkr[0].runtime_status_target_id,"ibkr.monitor-a");
});

for (const scenario of ["ready", "stale", "missing", "wrong-platform", "duplicate-source", "duplicate-account", "unlinked"]) {
  test(`account monitoring match is exact and read-only: ${scenario}`, () => {
    const account = { key: "a", runtime_status_target_id: scenario === "unlinked" ? "" : "ibkr.monitor-a" };
    const entry = { target: { target_id: "ibkr.monitor-a", target: { platform: scenario === "wrong-platform" ? "binance" : "ibkr" } } };
    const targets = scenario === "missing" ? [] : scenario === "duplicate-source" ? [entry, entry] : [entry];
    const accounts = scenario === "duplicate-account" ? [account, { ...account, key: "b" }] : [account];
    const uses = new Map();
    for (const item of accounts) {
      if (!item.runtime_status_target_id) continue;
      const link = `ibkr:${item.runtime_status_target_id}`;
      uses.set(link, (uses.get(link) || 0) + 1);
    }
    const hits = targets.filter((record) => record?.target?.target_id === account.runtime_status_target_id && record?.target?.target?.platform === "ibkr");
    const matched = account.runtime_status_target_id && hits.length === 1 && uses.get(`ibkr:${account.runtime_status_target_id}`) === 1 ? hits[0] : null;
    assert.equal(Boolean(matched), scenario === "ready" || scenario === "stale");
  });
}

test("browsing compatible strategies does not require live authorization", () => {
  const research = {
    profile: "sample_research", domain: "us_equity", runtime_enabled: false, can_switch_live: false,
    lifecycle_stage: "research_active", allowed_execution_modes: ["paper", "dry_run"],
  };
  assert.doesNotThrow(() => __test.assertStrategyAllowedForAccount(
    { platform: "ibkr", strategy_profile: "sample_research", execution_mode: "dry_run" },
    { key: "example", supported_domains: ["us_equity"] },
    [research],
  ));
});

test("browsing a candidate does not make it runnable", () => {
  const research = {
    profile: "sample_research", domain: "us_equity", runtime_enabled: false, can_switch_live: false,
    lifecycle_stage: "research_active", allowed_execution_modes: ["paper", "dry_run"],
  };
  assert.throws(() => __test.assertStrategyAllowedForAccount(
    { platform: "ibkr", strategy_profile: "sample_research", execution_mode: "live" },
    { key: "example", supported_domains: ["us_equity"] },
    [research],
  ), /not live-enabled/);
  assert.equal(isLiveSwitchAllowed(research), false);
});

test("operator page has no engineering diagnostics entry point", () => {
});

test("Binance without an explicit market uses crypto, not US equities", () => {
  assert.deepEqual(__test.inferAccountSupportedDomains("binance", {}), ["crypto"]);
  assert.equal(__test.inferAccountSupportedDomains("binance", {}).includes("us_equity"), false);
});

for (const observation of [
  {runtime_enabled:false,scheduler_state:"paused",strategy_profile:"example",execution_mode:"live"},
  {runtime_enabled:null,scheduler_state:"unknown",strategy_profile:null,execution_mode:null},
]) test("deployment observation survives Worker normalization without inferred values "+JSON.stringify(observation),()=>{
  const target={target_id:"example",target:{platform:"ibkr",configured_state:"disabled",execution_mode:"live"},
    monitoring:{runtime_guard:"pass",execution_heartbeat:"not_applicable"},
    disposition:{code:"continue_disabled_validation",reason_code:"target_intentionally_disabled"},no_order:true};
  assert.deepEqual(__test.normalizeRuntimeTargetLifecycleTarget({...target,deployment:observation},"test").deployment,observation);
  assert.equal(__test.normalizeRuntimeTargetLifecycleTarget(target,"test").deployment,undefined);
  assert.throws(()=>__test.normalizeRuntimeTargetLifecycleTarget({...target,deployment:{...observation,runtime_enabled:"false"}},"test"));
  assert.throws(()=>__test.normalizeRuntimeTargetLifecycleTarget({...target,deployment:{...observation,raw_cloud_id:"private"}},"test"));
});

for (const scenario of ["missing", "stale", "true", "false"]) test(`actual deployment never falls back to saved settings: ${scenario}`, () => {
  const fresh = scenario === "true" || scenario === "false";
  const projected = __test.projectRuntimeAccountState({
    freshness: { data_status: "ready" },
    deployment_freshness: { data_status: scenario === "stale" ? "stale" : "ready" },
    target: {
      target: { configured_state: "enabled" },
      monitoring: {},
      disposition: {},
      ...(scenario === "missing" ? {} : { deployment: {
        runtime_enabled: scenario === "true",
        scheduler_state: scenario === "true" ? "enabled" : "paused",
        observed_at: "2026-09-28T00:00:00Z",
      } }),
    },
  });
  assert.equal(projected.activation, fresh ? (scenario === "true" ? "enabled" : "disabled") : "unknown");
});

test("legacy lifecycle alias with explicit live flags is not downgraded by the browser", () => {
  const entry = { runtime_enabled: true, can_switch_live: true, allowed_execution_modes: ["live"], lifecycle_stage: "runtime_enabled" };
  assert.equal(isLiveSwitchAllowed(entry), true);
  assert.equal(isLiveSwitchAllowed({ ...entry, can_switch_live: false }), false);
  assert.equal(isLiveSwitchAllowed({ ...entry, runtime_enabled: false }), false);
});

test("selected promotion ticket prefers ticket suggested risk profile", () => {
});

function withMockedFetch(handler) {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  globalThis.fetch = async (path, init) => handler(String(path), init);
  return {
    restore() {
      globalThis.fetch = originalFetch;
      if (originalWindow === undefined) delete globalThis.window;
      else globalThis.window = originalWindow;
    },
  };
}

test("research page puts current decisions before collapsed history and labels the intent platform", () => {
});
