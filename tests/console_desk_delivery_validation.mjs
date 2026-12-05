// Regression coverage for the actual embedded Worker and target-specific mock callers.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import worker from "../web/strategy-switch-console/worker.js";
import { V2_ASSETS, V2_PAGE_HTML } from "../web/strategy-switch-console/v2_asset_map.js";
import { deskTranslator } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";
import { createDeskApi } from "../web/strategy-switch-console/frontend/src/desk/api/endpoints.ts";
import { catalogCounts, INITIAL_STRATEGY_FLOW, strategyFlowReducer } from "../web/strategy-switch-console/frontend/src/desk/strategies/model.ts";

const origin = "https://console.invalid";
test("Worker serves every clean-build resource with identical bytes", async () => {
  const dist = new URL("../web/strategy-switch-console/frontend/dist/", import.meta.url);
  const files = (await readdir(dist, { recursive: true, withFileTypes: true })).filter(f => f.isFile());
  const paths = [];
  for (const file of files) {
    const path = join(file.parentPath, file.name);
    const name = relative(fileURLToPath(dist), path);
    if (name === "index.html") continue;
    const route = `/v2/assets/${name.replace(/^assets\//, "")}`;
    paths.push(route);
    const response = await worker.fetch(new Request(origin + route), {});
    assert.equal(response.status, 200, `built resource must be embedded: ${route}`);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(path), route);
  }
  assert.deepEqual(paths.sort(), Object.keys(V2_ASSETS).sort(), "no stale embedded resources");
  const html = await readFile(new URL("index.html", dist), "utf8");
  assert.equal(V2_PAGE_HTML.replace(/<meta name="qsl-console-build" content="[a-f0-9]+" \/>\n  /, ""), html);
});

for (const scenario of ["ok", "degraded"]) {
  for (const [target, domain, profile, eligibility, modes, counts] of [
    ["binance/spot", "crypto", "crypto_btc_dca", "no_live", ["paper", "dry_run"], { all: 1, eligible: 0, paper: 1, blocked: 0 }],
    ["longbridge/hk", "hk_equity", "hk_global_etf_tactical_rotation", "blocked", ["dry_run"], { all: 1, eligible: 0, paper: 0, blocked: 1 }],
  ]) {
    test(`${scenario}: ${target} exposes only its domain and preserves research restrictions`, async () => {
      const api = createDeskApi({ forcedScenario: scenario, delayMs: 0,
        fetchJson: async () => { throw new Error("mock catalog must not fetch"); } });
      const { data, source } = await api.switchStrategies(target);
      // The fixture is normalised to the N1 projection (source=mock only).
      assert.equal(source, "mock");
      assert.equal(data.schema_version, "qsl.desk.switch_strategies.v2");
      assert.equal(data.target_id, target);
      assert.deepEqual([data.domain.status, data.domain.value], ["known", domain]);
      assert.equal(data.strategies.status, "known");
      const rows = data.strategies.value;
      assert.ok(rows.length > 0);
      for (const entry of rows) assert.equal(entry.domain, domain, "no US catalog inherited");
      const entry = rows.find(entry => entry.profile === profile);
      assert.ok(entry, "existing target strategy is represented");
      assert.deepEqual([entry.eligibility.status, entry.eligibility.value], ["known", eligibility]);
      assert.deepEqual(entry.allowed_execution_modes, modes);
      assert.deepEqual(catalogCounts(rows.map(row => ({ ...row, eligibility: row.eligibility.value }))), counts);
      const state = strategyFlowReducer(INITIAL_STRATEGY_FLOW, { type: "select_target", targetId: target });
      assert.equal(strategyFlowReducer(state, { type: "select_strategy", profile: entry.profile, eligibility: entry.eligibility.value, reason: entry.reason }).step,
        eligibility === "blocked" ? "strategy" : "preview");
    });
  }
}

test("offered credential rotation links reach the existing Health route through the Worker", async () => {
  const api = createDeskApi({ forcedScenario: "ok", delayMs: 0 });
  const { data } = await api.credentials();
  const supported = data.items.filter(item => item.rotation.supported);
  assert.ok(supported.length > 0);
  for (const item of supported) {
    const url = new URL(item.rotation.route, origin);
    const response = await worker.fetch(new Request(url), {});
    assert.equal(response.status, 200, "offered route must be served");
    assert.equal(url.searchParams.get("page"), "health", "select the existing Health page");
    assert.equal(await response.text(), V2_PAGE_HTML);
  }
});

// Needs-you items render through the approvals drawer (it replaced the Needs-you card and pages).
const { createRequire } = await import("node:module");
const require = createRequire(new URL("../web/strategy-switch-console/frontend/package.json", import.meta.url));
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const overviewFixtures = await import("../web/strategy-switch-console/frontend/src/desk/api/fixtures/overview.ts");
const drawerBundle = (await require("esbuild").build({
  stdin: {
    resolveDir: fileURLToPath(new URL("../web/strategy-switch-console/frontend/src/", import.meta.url)),
    contents: 'export { ApprovalsDrawer } from "./desk/home/Drawers";',
    loader: "tsx",
  },
  bundle: true, platform: "node", format: "cjs", jsx: "automatic", write: false, logLevel: "silent",
  loader: { ".css": "empty" },
  external: ["react", "react/jsx-runtime"],
})).outputFiles[0].text;
const approvalsModule = { exports: {} };
new Function("require", "module", "exports", drawerBundle)(name => require(name), approvalsModule, approvalsModule.exports);
const { ApprovalsDrawer } = approvalsModule.exports;
const approvals = (needs, language) => renderToStaticMarkup(React.createElement(ApprovalsDrawer, { open: true, needs, language, onClose() {}, onOpenCred() {} }));

for (const [scenario, titles] of [
  ["ok", ["平台回读与保存配置不一致", "Schwab 交易授权将在 1 天内到期", "回撤接近限制"]],
  ["degraded", ["平台回读与保存配置不一致", "账户事实已过期 39 小时"]],
]) {
  test(`${scenario}: Needs-you titles and details render in both languages`, () => {
    const items = overviewFixtures[scenario].needs_you;
    for (const language of ["zh", "en"]) {
      for (const [i, item] of items.entries()) {
        const html = approvals([item], language);
        if (language === "zh") {
          assert.ok(html.includes(titles[i]), "localized title");
          assert.match(html.match(/<article[^>]*>[\s\S]*?<p[^>]*>(.*?)<\/p>/)?.[1] ?? "", /[\u4e00-\u9fff]/, "localized detail");
        } else {
          assert.match(html, /differs from saved config|expires within 1 day|Drawdown near limit|39 hours old/);
          assert.doesNotMatch(html, /needs_you\./, "no locale keys leak into English");
        }
        if (item.kind === "config_drift") assert.match(html, /enabled.*reserved_cash_ratio/, "field codes remain exact");
      }
    }
    const unknown = { ...items[0], id: "fake_future_item", title: "Future backend title", detail: "Future detail", action: { label: "Future action", route: "/accounts" } };
    const html = approvals([unknown], "zh");
    for (const value of [unknown.title, unknown.detail]) assert.ok(html.includes(value), "unknown backend copy survives");
  });
}

test("credential runbooks link to a tracked document on the served repository host", async () => {
  const { data } = await createDeskApi({ forcedScenario: "ok", delayMs: 0 }).credentials();
  const links = data.items.map(item => item.runbook).filter(Boolean);
  assert.ok(links.length > 0);
  for (const link of links) {
    const url = new URL(link, origin);
    assert.equal(url.protocol, "https:");
    assert.equal(url.hostname, "github.com", "unserved console-relative docs are forbidden");
    const prefix = "/QuantStrategyLab/QuantRuntimeSettings/blob/main/";
    assert.ok(url.pathname.startsWith(prefix));
    assert.ok((await readFile(new URL(`../${decodeURIComponent(url.pathname.slice(prefix.length))}`, import.meta.url))).length > 0);
  }
});

test("credential links offered by the desk api are https only", async () => {
  for (const scenario of ["ok", "degraded"]) {
    const { data } = await createDeskApi({ forcedScenario: scenario, delayMs: 0 }).credentials();
    for (const item of data.items) for (const url of Object.values(item.links ?? {})) assert.ok(url === null || new URL(url).protocol === "https:");
  }
});
