// Shared Desk HomePage harness for the wiring validations (no DOM; React hooks in memory).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { deskTranslate } from "../../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";

const frontendDir = new URL("../../web/strategy-switch-console/frontend/", import.meta.url).pathname;
const feRequire = createRequire(frontendDir + "package.json");
const h = feRequire("react").createElement;
const renderToStaticMarkup = feRequire("react-dom/server").renderToStaticMarkup;
const homeDir = frontendDir + "src/desk/home/";

/** The real component, with the props the page gave it recorded for the test. */
const capture = (name, key) => `export * from ${JSON.stringify(`${homeDir}${name}.tsx`)};
  import { ${name} as Real } from ${JSON.stringify(`${homeDir}${name}.tsx`)};
  import { createElement } from "react";
  export function ${name}(props) { globalThis.__captured.${key} = props; return createElement(Real, props); }`;

const plugin = { name: "home-wiring", setup(build) {
  build.onResolve({ filter: /useDeskLoad\.ts$/ }, () => ({ path: "useDeskLoad", namespace: "wire" }));
  build.onResolve({ filter: /^\.\/AccountMode$/ }, args => args.importer.endsWith("AccountDrawer.tsx") ? { path: "AccountMode", namespace: "wire" } : undefined);
  build.onResolve({ filter: /^react$/ }, args => args.namespace === "wire" ? { path: "react", external: true } : { path: "react-shim", namespace: "wire" });
  build.onResolve({ filter: /^\.\.\/\.\.\/api\/(endpoints|client)$/ }, args => ({ path: `api-${args.path.split("/").pop()}`, namespace: "wire" }));
  build.onResolve({ filter: /^\.\/(LossSetting|RiskChangeDrawer|AccountDrawer)$/ }, args => args.importer.endsWith("HomePage.tsx") ? { path: args.path.slice(2), namespace: "wire" } : undefined);
  build.onLoad({ filter: /.*/, namespace: "wire" }, args => {
    const contents = {
      useDeskLoad: `export function useDeskLoad(loader) {
        const endpoint = loader();
        const result = globalThis.__deskResults[endpoint];
        return { load: result === "failed" ? { state: "failed", kind: "other" } : { state: "ready", result }, reload() { globalThis.__captured.reloaded = endpoint; } };
      }`,
      "react-shim": `
        export * from "react";
        const S = () => globalThis.__hooks;
        export function useState(init) {
          const s = S(), i = s.i++;
          if (!(i in s.vals)) s.vals[i] = typeof init === "function" ? init() : init;
          return [s.vals[i], value => { s.vals[i] = typeof value === "function" ? value(s.vals[i]) : value; s.dirty = true; }];
        }
        export function useRef(init) { const s = S(), i = s.i++; if (!(i in s.vals) || !s.vals[i] || typeof s.vals[i] !== "object" || !("current" in s.vals[i])) s.vals[i] = { current: init }; return s.vals[i]; }
        export const useMemo = fn => fn();
        export const useCallback = fn => fn;
        export function useEffect(fn, deps) { const s = S(); s.effects.push({ i: s.i++, fn, deps }); }`,
      "api-endpoints": `
        export const loadAccountSettings = (...args) => globalThis.__api.loadAccountSettings(...args);
        export const loadCredentialRotation = (...args) => globalThis.__api.loadCredentialRotation?.(...args);
        export const stageCredentialRotation = (...args) => globalThis.__api.stageCredentialRotation?.(...args);
        export const finalizeCredentialRotation = (...args) => globalThis.__api.finalizeCredentialRotation?.(...args);
        export const cancelCredentialRotation = (...args) => globalThis.__api.cancelCredentialRotation?.(...args);`,
      "api-client": `
        export class AccessError extends Error { constructor(status, code = null) { super("access"); this.status = status; this.code = code; } }
        export class HttpError extends Error { constructor(status, payload) { super(payload.error); this.status = status; this.payload = payload; } }
        export const getJson = (...args) => globalThis.__api.getJson(...args);
        export const postJson = (...args) => globalThis.__api.postJson(...args);`,
      LossSetting: capture("LossSetting", "loss"),
      RiskChangeDrawer: capture("RiskChangeDrawer", "review"),
      AccountDrawer: capture("AccountDrawer", "account"),
      AccountMode: `export * from ${JSON.stringify(homeDir + "AccountMode.tsx")};
        import { AccountMode as Real } from ${JSON.stringify(homeDir + "AccountMode.tsx")};
        export function AccountMode(props) { return globalThis.__captured.modeTree = Real(props); }`,
    }[args.path];
    return { contents, loader: "js", resolveDir: homeDir };
  });
} };
const compiled = (await feRequire("esbuild").build({
  stdin: { resolveDir: homeDir, loader: "tsx", contents: `export { HomePage } from "./HomePage"; export { PilotCards } from "./pilot-cards"; export { HttpError } from "../../api/client";` },
  bundle: true, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent", loader: { ".css": "empty" },
  plugins: [plugin], external: ["react-dom", "react-dom/server", "react/jsx-runtime"], write: false,
})).outputFiles[0].text;
const mod = { exports: {} };
new Function("require", "module", "exports", compiled)(feRequire, mod, mod.exports);
const { HomePage } = mod.exports;

const fixture = name => JSON.parse(readFileSync(new URL(`../fixtures/desk/${name}.json`, import.meta.url), "utf8"));
const NOW = "2030-01-08T15:00:00Z";
const live = data => ({ data, source: "live", scenario: null });
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise(resolve => setTimeout(resolve, 0)); };

/** A page session: render, run effects, settle async work, and re-render until nothing changes. */
function session({ overview, masked = false, fx = {}, settings = {}, post = async () => {}, route = {}, portfolio = "failed", stopOpen = false }) {
  const state = { route: { area: "overview", focus: null, account: null, decision: null, ...route }, todo: [] };
  globalThis.__hooks = { i: 0, vals: [], effects: [], dirty: false, deps: [] };
  globalThis.__captured = {};
  globalThis.__deskResults = {
    overview: live(overview), credentials: live({ ok: true, schema_version: "qsl.desk.credentials.v1", generated_at: NOW, items: [] }),
    portfolio, ribbon: live(fixture("n1-ribbon.ok")), alertDelivery: live({ ok: true, schema_version: "qsl.desk.alert_delivery.v1", generated_at: NOW, channel: { name: "Telegram", status: { status: "unknown", reason: "never_read", observed_at: null } }, last_delivery: null, digest: null }),
    accounts: live(fixture("n1-accounts.ok")),
    overviewFx: fx,
  };
  globalThis.__api = { loadAccountSettings: async (platform, key) => { const value = settings[`${platform}/${key}`]; if (typeof value === "function") return value(); return structuredClone(value); }, postJson: post };
  const probe = Object.fromEntries(Object.keys(globalThis.__deskResults).map(name => [name, () => name]));
  globalThis.document = { documentElement: { dataset: {} }, getElementById: () => null };
  const props = () => ({
    api: probe, t: deskTranslate, masked, theme: "light", route: state.route, timeZone: "UTC", nowIso: NOW, stopOpen,
    onRoute: (area, { focus = null, account = null } = {}) => { state.route = { area, focus, account, decision: null }; globalThis.__hooks.dirty = true; },
    onToggleMask() {}, onTheme() {}, onTodo: count => state.todo.push(count), onFreshness: reads => { state.freshness = reads; },
  });
  const api = {
    state,
    async render() {
      let html = "";
      for (let pass = 0; pass < 10; pass += 1) {
        const hooks = globalThis.__hooks;
        hooks.i = 0; hooks.effects = []; hooks.dirty = false;
        html = renderToStaticMarkup(h(HomePage, props()));
        let ran = false;
        for (const effect of hooks.effects) {
          const prev = hooks.deps[effect.i];
          const changed = !prev || !effect.deps || effect.deps.length !== prev.length || effect.deps.some((dep, k) => !Object.is(dep, prev[k]));
          if (changed) { hooks.deps[effect.i] = effect.deps ?? []; ran = true; try { effect.fn(); } catch { /* effects that need a DOM */ } }
        }
        await settle();
        if (!ran && !hooks.dirty) break;
      }
      return html;
    },
  };
  return api;
}
const plain = html => html.replace(/<[^>]*>/g, "");

export { h, renderToStaticMarkup, HomePage, fixture, NOW, live, settle, session, plain, readFileSync, assert, mod, feRequire, homeDir };
