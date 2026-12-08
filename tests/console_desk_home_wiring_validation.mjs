// Desk single page wiring, through the real HomePage: the observed live total (sign, FX rates, account menu, unknown
// book) and a risk save whose account cannot be re-read. React hooks are replaced by a tiny in-memory runtime and
// useDeskLoad by a synchronous stub, so state changes, effects and the page's own props run without a DOM.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const frontendDir = new URL("../web/strategy-switch-console/frontend/", import.meta.url).pathname;
const feRequire = createRequire(frontendDir + "package.json");
const h = feRequire("react").createElement;
const renderToStaticMarkup = feRequire("react-dom/server").renderToStaticMarkup;
const homeDir = frontendDir + "src/desk/home/";

const plugin = { name: "home-wiring", setup(build) {
  build.onResolve({ filter: /useDeskLoad\.ts$/ }, () => ({ path: "useDeskLoad", namespace: "wire" }));
  build.onResolve({ filter: /^react$/ }, args => args.namespace === "wire" ? { path: "react", external: true } : { path: "react-shim", namespace: "wire" });
  build.onResolve({ filter: /^\.\.\/\.\.\/api\/(endpoints|client)$/ }, args => ({ path: `api-${args.path.split("/").pop()}`, namespace: "wire" }));
  build.onResolve({ filter: /^\.\/(SideCards|Drawers|Hero)$/ }, args => args.importer.endsWith("HomePage.tsx") ? { path: args.path.slice(2), namespace: "wire" } : undefined);
  build.onLoad({ filter: /.*/, namespace: "wire" }, args => {
    const contents = {
      useDeskLoad: `export function useDeskLoad(loader) {
        const endpoint = loader();
        const result = globalThis.__deskResults[endpoint];
        return { load: { state: "ready", result }, reload() {} };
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
        export class HttpError extends Error { constructor(status, payload) { super("http"); this.status = status; this.payload = payload; } }
        export const postJson = (...args) => globalThis.__api.postJson(...args);`,
      SideCards: `import { RiskCard as Real } from ${JSON.stringify(homeDir + "SideCards.tsx")}; export * from ${JSON.stringify(homeDir + "SideCards.tsx")};
        import { createElement } from "react";
        export function RiskCard(props) { globalThis.__captured.card = props; return createElement(Real, props); }`,
      Hero: `import { Hero as Real } from ${JSON.stringify(homeDir + "Hero.tsx")}; export * from ${JSON.stringify(homeDir + "Hero.tsx")};
        import { createElement } from "react";
        export function Hero(props) { globalThis.__captured.hero = props; return createElement(Real, props); }`,
      Drawers: `import { RiskChangeDrawer as Real } from ${JSON.stringify(homeDir + "Drawers.tsx")}; export * from ${JSON.stringify(homeDir + "Drawers.tsx")};
        import { createElement } from "react";
        export function RiskChangeDrawer(props) { globalThis.__captured.drawer = props; return createElement(Real, props); }`,
    }[args.path];
    return { contents, loader: "js", resolveDir: homeDir };
  });
} };
const compiled = (await feRequire("esbuild").build({
  stdin: { resolveDir: homeDir, loader: "tsx", contents: `export { HomePage } from "./HomePage";` },
  bundle: true, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent", loader: { ".css": "empty" },
  plugins: [plugin], external: ["react-dom", "react-dom/server", "react/jsx-runtime"], write: false,
})).outputFiles[0].text;
const mod = { exports: {} };
new Function("require", "module", "exports", compiled)(feRequire, mod, mod.exports);
const { HomePage } = mod.exports;

const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/desk/${name}.json`, import.meta.url), "utf8"));
const NOW = "2030-01-08T15:00:00Z";
const live = data => ({ data, source: "live", scenario: null });
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise(resolve => setTimeout(resolve, 0)); };

/** A page session: render, run effects, settle async work, and re-render until nothing changes. */
function session({ overview, fx = {}, language = "en", settings = {}, post = async () => {}, drawer = null, drawerAccount = null }) {
  const state = { drawer, drawerAccount, approvals: [] };
  globalThis.__hooks = { i: 0, vals: [], effects: [], dirty: false, deps: [] };
  globalThis.__captured = {};
  globalThis.__deskResults = {
    overview: live(overview), credentials: live({ ok: true, schema_version: "qsl.desk.credentials.v1", generated_at: NOW, items: [] }),
    performance: live(fixture("n1-performance.ok")), ribbon: live(fixture("n1-ribbon.ok")), alertDelivery: live({ ok: true, schema_version: "qsl.desk.alert_delivery.v1", generated_at: NOW, channel: { name: "Telegram", status: { status: "unknown", reason: "never_read", observed_at: null } }, last_delivery: null, digest: null }),
    overviewFx: fx,
  };
  globalThis.__api = { loadAccountSettings: async (platform, key) => { const value = settings[`${platform}/${key}`]; if (typeof value === "function") return value(); return structuredClone(value); }, postJson: post };
  const probe = Object.fromEntries(Object.keys(globalThis.__deskResults).map(name => [name, () => name]));
  globalThis.document = { documentElement: { dataset: {} } };
  const props = () => ({
    api: probe, t: key => key, language, masked: false, theme: "light", drawer: state.drawer, drawerAccount: state.drawerAccount, timeZone: "UTC", nowIso: NOW,
    onDrawer: (next, account = null) => { state.drawer = next; state.drawerAccount = account; globalThis.__hooks.dirty = true; },
    onCloseDrawer: () => { state.drawer = null; state.drawerAccount = null; globalThis.__hooks.dirty = true; },
    onTheme() {}, onLanguage(next) { state.language = next; }, onApprovals: count => state.approvals.push(count),
  });
  const api = {
    state,
    async render() {
      let html = "";
      for (let pass = 0; pass < 10; pass += 1) {
        const hooks = globalThis.__hooks;
        hooks.i = 0; hooks.effects = []; hooks.dirty = false;
        html = renderToStaticMarkup(h(HomePage, { ...props(), language: state.language ?? language }));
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

// ---- observed live total: sign, FX rates, the account menu, and an unknown book
const base = fixture("n1-overview.ok");
const observedOverview = (byCurrency, extra = {}) => {
  const overview = structuredClone(base);
  overview.totals.status = "partial";
  overview.totals.nav = null;
  overview.totals.observed_live = { by_currency: byCurrency, included: 2, eligible: 3, has_stale: false };
  Object.assign(overview, extra);
  return overview;
};
globalThis.window = { location: { search: "?menu=1" } };
{
  // 780 HKD + 50 USD at 1 USD = 7.8 HKD is $150.00, in the headline and in the "All accounts" menu entry.
  const mixed = observedOverview([{ currency: "HKD", amount: "780.00" }, { currency: "USD", amount: "50.00" }]);
  const withRates = await session({ overview: mixed, fx: { HKD: "0.1282051282" } }).render();
  assert.match(withRates, /mrd-v5big"><span>\$150<\/span><small>\.00<\/small>/, "the headline converts with the FX read the page already holds");
  assert.match(withRates, /All accounts<span>\$150\.00<\/span>/, "the account menu shows the same figure as the headline");
  const noRates = await session({ overview: mixed, fx: {} }).render();
  assert.match(noRates, /mrd-v5big"><span>—<\/span>/, "without rates the headline fails closed");
  assert.match(noRates, /All accounts<span>—<\/span>/, "and so does the menu");
  // A negative observed sum keeps its sign in the headline and the menu.
  const negative = await session({ overview: observedOverview([{ currency: "USD", amount: "-100.00" }, { currency: "USD", amount: "50.00" }]) }).render();
  assert.match(negative, /mrd-v5big"><span>−\$50<\/span><small>\.00<\/small>/, "the headline keeps the minus sign");
  assert.match(negative, /All accounts<span>−\$50\.00<\/span>/, "the menu keeps the minus sign");
  // A positive total still works and carries coverage.
  const positive = plain(await session({ overview: observedOverview([{ currency: "USD", amount: "80.00" }]) }).render());
  assert.ok(positive.includes("$80") && positive.includes("2 / 3 live accounts included"), "the observed total and its coverage render");
  // An unknown book never shows the observed fallback, through the page's own prop wiring.
  const unknownBook = observedOverview([{ currency: "USD", amount: "80.00" }], { book: { status: "unknown", reason: "read_failed", observed_at: null, coverage: { state: "unavailable", included: 0, total: null, reasons: ["read_failed"] } } });
  const unknownHtml = await session({ overview: unknownBook }).render();
  assert.equal(plain(unknownHtml).includes("$80"), false, "an unknown book suppresses the observed total");
  assert.match(unknownHtml, /mrd-v5big"><span>—<\/span>/, "the headline stays unknown");
  assert.match(unknownHtml, /All accounts<span>—<\/span>/, "and so does the menu");
}
delete globalThis.window;

// ---- a save that went through but whose account cannot be re-read keeps its notice on the page after the drawer closes
{
  const good = revision => ({ operations: { save_risk_preference: true }, risk: { preference: "BALANCED_COMPOUNDING", revision }, identity: { k: revision } });
  const overview = structuredClone(base);
  const [first, second] = overview.book.value.slice(0, 2).map(row => row.target_id);
  let rereadFails = false;
  const posts = [];
  const settings = { [first]: () => rereadFails ? {} : good(3), [second]: good(5) };
  const send = async (path, body) => { posts.push(body); rereadFails = true; };
  const ui = session({ overview, settings, post: send });
  await ui.render();
  assert.ok(globalThis.__captured.card && globalThis.__captured.hero, "the page renders the risk card and the hero");
  globalThis.__captured.hero.onSelect(first);
  await ui.render();
  globalThis.__captured.card.onPick("GROWTH_COMPOUNDING", first);
  let html = await ui.render();
  assert.equal(ui.state.drawer, "risk", "the tier pick opens the risk drawer through the page");
  assert.equal(globalThis.__captured.card.notice, null, "no notice before the save");
  await globalThis.__captured.drawer.onConfirm();
  html = await ui.render();
  const [platform, key] = first.split("/");
  assert.equal(posts.length, 1, "the save was posted once");
  assert.deepEqual([posts[0].platform, posts[0].key, posts[0].risk_preference], [platform, key, "GROWTH_COMPOUNDING"]);
  assert.equal(ui.state.drawer, null, "the drawer closed after the save");
  assert.equal(globalThis.__captured.card.notice, "saved_unread", "the page passes the notice to the risk card");
  assert.ok(html.includes("Saved, but the account settings could not be re-read; changes are paused"), "the page still shows the notice after the drawer closed");
  // Another account shows no notice, and the language switch re-renders it.
  globalThis.__captured.hero.onSelect(second);
  html = await ui.render();
  assert.equal(html.includes("Saved, but"), false, "the other account shows no notice");
  globalThis.__captured.hero.onSelect(first);
  ui.state.language = "zh";
  html = await ui.render();
  assert.ok(html.includes("已保存，但未能重新读取账户设置，暂不能再次修改") && !html.includes("Saved, but"), "after a language switch the notice is in zh");
  await globalThis.__captured.card.onPick("CAPITAL_PRESERVATION", first);
  assert.equal(posts.length, 1, "no second request while the account is paused");
}

console.log("console_desk_home_wiring_validation: PASS (observed live total sign, FX, menu and unknown book through HomePage; paused-save notice through HomePage; synthetic only)");
