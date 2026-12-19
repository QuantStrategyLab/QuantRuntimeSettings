// Desk single page wiring, through the real HomePage: the observed live total (sign, FX rates, account menu, unknown
// book) and a risk save whose account cannot be re-read. React hooks are replaced by a tiny in-memory runtime and
// useDeskLoad by a synchronous stub, so state changes, effects and the page's own props run without a DOM.
import { phoneSummary, stopId, checkId, confirmedAt } from "./helpers/pilot-phone.mjs";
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
  build.onResolve({ filter: /^\.\/(SideCards|Drawer|Drawers|Hero)$/ }, args => args.importer.endsWith("HomePage.tsx") ? { path: args.path.slice(2), namespace: "wire" } : undefined);
  build.onLoad({ filter: /.*/, namespace: "wire" }, args => {
    const contents = {
      useDeskLoad: `export function useDeskLoad(loader) {
        const endpoint = loader();
        const result = globalThis.__deskResults[endpoint];
        return { load: { state: "ready", result }, reload() { globalThis.__captured.reloaded = endpoint; } };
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
      SideCards: `import { RiskCard as Real } from ${JSON.stringify(homeDir + "SideCards.tsx")}; export * from ${JSON.stringify(homeDir + "SideCards.tsx")};
        import { createElement } from "react";
        export function RiskCard(props) { globalThis.__captured.card = props; return createElement(Real, props); }`,
      Hero: `import { Hero as Real } from ${JSON.stringify(homeDir + "Hero.tsx")}; export * from ${JSON.stringify(homeDir + "Hero.tsx")};
        import { createElement } from "react";
        export function Hero(props) { globalThis.__captured.hero = props; return createElement(Real, props); }`,
      Drawer: `export function ConfirmDialog(props) { globalThis.__captured.resume = props; return null; }`,
      Drawers: `import { RiskChangeDrawer as Real, SettingsDrawer as Settings } from ${JSON.stringify(homeDir + "Drawers.tsx")}; export * from ${JSON.stringify(homeDir + "Drawers.tsx")};
        import { createElement } from "react";
        export function SettingsDrawer(props) {
          globalThis.__captured.settings = props;
          const tree = Settings(props);
          globalThis.__captured.settingsTree = tree;
          return tree;
        }
        export function RiskChangeDrawer(props) { globalThis.__captured.drawer = props; return createElement(Real, props); }`,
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

const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/desk/${name}.json`, import.meta.url), "utf8"));
const NOW = "2030-01-08T15:00:00Z";
const live = data => ({ data, source: "live", scenario: null });
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise(resolve => setTimeout(resolve, 0)); };

/** A page session: render, run effects, settle async work, and re-render until nothing changes. */
function session({ overview, masked = false, fx = {}, settings = {}, post = async () => {}, drawer = null, drawerAccount = null }) {
  const state = { drawer, drawerAccount, approvals: [] };
  globalThis.__hooks = { i: 0, vals: [], effects: [], dirty: false, deps: [] };
  globalThis.__captured = {};
  globalThis.__deskResults = {
    overview: live(overview), credentials: live({ ok: true, schema_version: "qsl.desk.credentials.v1", generated_at: NOW, items: [] }),
    performance: live(fixture("n1-performance.ok")), ribbon: live(fixture("n1-ribbon.ok")), alertDelivery: live({ ok: true, schema_version: "qsl.desk.alert_delivery.v1", generated_at: NOW, channel: { name: "Telegram", status: { status: "unknown", reason: "never_read", observed_at: null } }, last_delivery: null, digest: null }),
    accounts: live(fixture("n1-accounts.ok")),
    overviewFx: fx,
  };
  globalThis.__api = { loadAccountSettings: async (platform, key) => { const value = settings[`${platform}/${key}`]; if (typeof value === "function") return value(); return structuredClone(value); }, postJson: post };
  const probe = Object.fromEntries(Object.keys(globalThis.__deskResults).map(name => [name, () => name]));
  globalThis.document = { documentElement: { dataset: {} } };
  const props = () => ({
    api: probe, t: key => key, masked, theme: "light", drawer: state.drawer, drawerAccount: state.drawerAccount, timeZone: "UTC", nowIso: NOW,
    onDrawer: (next, account = null) => { state.drawer = next; state.drawerAccount = account; globalThis.__hooks.dirty = true; },
    onCloseDrawer: () => { state.drawer = null; state.drawerAccount = null; globalThis.__hooks.dirty = true; },
    onTheme() {}, onApprovals: count => state.approvals.push(count), onFreshness: reads => { state.freshness = reads; },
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

// One shared observation feeds both cards without creating a relay receipt.
{
  const sample = JSON.parse(readFileSync(new URL("./fixtures/pilot-status.json", import.meta.url)));
  const { paper, live } = sample.services;
  const services = {
    paper: { generated_at: sample.generated_at, status: paper },
    live: { generated_at: "2030-01-08T14:45:00Z", status: live },
  };
  const calls = [];
  let ops;
  let freshness;
  globalThis.__api = { async getJson(path) {
    calls.push(path);
    return { ok: true, schema_version: "qsl.desk.pilot_status.v1", services, ops, stop_repository: "demo/ops" };
  } };
  const previousWindow = globalThis.window;
  let poll;
  globalThis.window = { setTimeout(fn, ms) { assert.equal(ms, 60_000); poll = fn; }, clearTimeout() {} };
  const hooks = globalThis.__hooks = { i: 0, vals: [], effects: [] };
  const cards = (session = "open") => {
    hooks.i = 0;
    return mod.exports.PilotCards({ nowIso: NOW, session, refreshToken: 0, onFreshness: value => { freshness = value; } }).props.children;
  };
  const render = session => cards(session).map(card => {
    const state = globalThis.__hooks;
    globalThis.__hooks = { i: 0, vals: [], effects: [] };
    try { return renderToStaticMarkup(card); } finally { globalThis.__hooks = state; }
  });
  assert.match(render()[0], /Loading pilot status/);
  const cleanup = hooks.effects[0].fn();
  await settle();
  assert.deepEqual(calls, ["/api/desk/pilot/status"]);
  const [paperHtml, liveHtml] = render();
  assert.match(plain(paperHtml), /Stale · Generated 1 min ago · Sampled 15 min ago/);
  assert.match(plain(paperHtml), /unknown \(READ_FAILED\)/);
  assert.match(plain(paperHtml), /Permit unknown/);
  assert.doesNotMatch(plain(paperHtml), /Permit enabledno/);
  assert.match(paperHtml, /mrd-pilot-warn">14 days left/);
  assert.match(plain(paperHtml), /pause · stopped/);
  assert.match(plain(paperHtml), /Counters not checked/);
  assert.match(plain(paperHtml), /resume · refused · REVIEW_REQUIRED.*register · completed · OK/);
  assert.doesNotMatch(plain(paperHtml), /Request resume|Reset PAPER|Halted|Relay/);
  assert.match(plain(liveHtml), /Sampled unknown.*Haltedunknown/);
  assert.doesNotMatch(liveHtml, /Stale|Permit enabled|Capture registration/);
  assert.doesNotMatch(render("closed")[0], /Stale/);
  paper.snapshot.sampled_at = "2030-01-08T14:45:00Z";
  paper.approval.days_left = 15;
  services.live.generated_at = "2030-01-08T14:44:59Z";
  await poll();
  assert.doesNotMatch(render()[0], /Stale/);
  assert.match(render()[1], /Stale/);
  hooks.effects.at(-1).fn();
  assert.equal(freshness[1].data_status, "stale");
  assert.match(render("unknown")[1], /Stale/);
  const full = phoneSummary(sample).services.paper;
  services.paper.status = full;
  full.controls.zero_check_pending = true;
  const phase = { requested_at: "2030-01-08T14:54:00Z", phase: "accepted", workflow_run_id: "123" };
  const stop = { ...phase, request_id: stopId, kind: "emergency", operation: "stop", confirmed_at: null, check: null };
  ops = { paper: { complete: true, stops: [stop], decisions: [], latest_request_at: phase.requested_at },
    live: { complete: true, stops: [], latest_request_at: null } };
  await poll();
  const incident = plain(render()[0]);
  assert.match(incident, /Relay accepted · QIO stopped/);
  assert.doesNotMatch(incident, /Run 123|Generation|00000000-0000/);
  assert.match(plain(render()[1]), /scheduler only — verify the runtime stop separately/);
  assert.match(incident, /Permit disabled yes · Jobs paused yes/);
  assert.match(incident, /Run Cancel All in the broker app.*I ran Cancel All/);
  assert.match(incident, /Incident open/);
  assert.match(incident, /Missing calls 1 · Failed calls 2 · Alerts today 3/);
  assert.match(incident, /2 pending · 1 failed · 1 overdue.*12 min.*Delivery overdue/);
  assert.match(incident, /blocked.*submitted, cancel_requested, terminal, unknown.*PILOT_SMOKE_REVIEW/);
  assert.doesNotMatch(incident, /Request resume|Check zero now/);
  stop.confirmed_at = confirmedAt;
  stop.check = { ...phase, operation: "zero-check", kind: "emergency", request_id: checkId };
  await poll();
  full.controls.zero_check_pending = false;
  assert.match(plain(render()[0]), /verified zero.*Sample 1.*working orders0.*Sample 2.*pending reservations0/);
  assert.doesNotMatch(plain(render()[0]), /Check zero now|00000000-0000/);
  full.controls.zero_check_pending = true;
  full.stops[0].check.samples[1].pending_reservations = null;
  full.stops[0].check.samples[1].reasons.pending_reservations = "LEASE_UNAVAILABLE";
  assert.match(plain(render()[0]), /Incident open.*Sample 2.*unknown · LEASE_UNAVAILABLE/);
  full.stops[0].request_id = crypto.randomUUID();
  full.monitor.counter_state = "read_failed";
  full.current = { ...full.current, source: "resume", permit: "may_be_enabled", jobs_paused: null };
  full.controls.permit = "may_be_enabled";
  const timeout = render()[0];
  assert.match(timeout, /Stop not confirmed.*NEW stop request/);
  assert.match(timeout, /https:\/\/github.com\/demo\/ops\/actions\/workflows\/pilot-stop.yml/);
  assert.match(plain(timeout), /Permit may be enabled.*Source resume.*Counters read failed.*Historical snapshot/);
  assert.doesNotMatch(plain(timeout), /QIO stopped|Missing calls|LEASE_UNAVAILABLE/);
  stop.requested_at = "2030-01-08T14:57:01Z";
  assert.doesNotMatch(render()[0], /Stop not confirmed/);
  stop.requested_at = "2030-01-08T14:57:00Z";
  assert.match(render()[0], /Stop not confirmed/);
  stop.phase = "rejected";
  stop.workflow_run_id = null;
  assert.match(plain(render()[0]), /Relay refused · QIO not delivered/);
  full.decisions[0] = { ...full.decisions[0], action: "reset-paper", result: "completed" };
  full.controls.awaiting = "registration";
  assert.match(plain(render()[0]), /Reset the broker PAPER account.*flat positions, cash/);
  // A lost receipt read, a lost summary and a full offline poll keep stop access.
  const assertFallback = html => {
    assert.match(html, />Pause<.*>Emergency stop<.*github.com\/demo\/ops\/actions\/workflows\/pilot-stop.yml/);
    assert.match(html, /Cannot confirm stop state — if this is an emergency, run Cancel All in the broker app now/);
    assert.doesNotMatch(html, /Request resume|Reset PAPER|Check zero now|Reconcile reset/);
  };
  ops = null;
  await poll();
  assertFallback(render()[0]);
  services.paper.status = paper;
  paper.decisions[0].reason = "U" + "1".repeat(7);
  await poll();
  assert.match(render()[0], /Pilot status unknown/);
  assertFallback(render()[0]);
  assert.doesNotMatch(render()[0], /U[0-9]{7}/);
  globalThis.__api.getJson = async () => { throw Error("offline"); };
  await poll();
  assert.match(render()[1], /Pilot status unknown/);
  assertFallback(render()[1]);
  cleanup();
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
}

// Exercise the real pilot card handlers without account, risk or overview reads.
function pilotCard(service, post, ops, record) {
  globalThis.__api = { postJson: post };
  globalThis.__hooks = { i: 0, vals: [], effects: [] };
  const card = mod.exports.PilotCards({ nowIso: NOW, session: "open", refreshToken: 0 }).props.children.find(item => item.props.service === service);
  globalThis.__hooks = { i: 0, vals: [], effects: [] };
  const render = () => {
    globalThis.__hooks.i = 0;
    return card.type({ ...card.props, ops, record, reload() {} });
  };
  const nodes = element => element?.type?.name === "StopHistory" ? nodes(element.type(element.props)) : !element?.props ? [] :
    [element, ...feRequire("react").Children.toArray(element.props.children).flatMap(nodes)];
  const find = label => nodes(render()).find(n => n.type === "button" && n.props.children === label);
  const dialog = () => nodes(render()).find(n => n.props.confirmLabel)?.props;
  const prompt = label => { find(label).props.onClick(); return dialog(); };
  const checkbox = () => nodes(render()).find(n => n.props.type === "checkbox")?.props;
  const html = () => renderToStaticMarkup(render());
  return { find, prompt, dialog, checkbox, html, text: () => plain(html()) };
}
{
  const calls = [];
  const accepted = body => ({
    request_id: body.request_id ?? body.decision_id, service: body.service ?? "paper", kind: body.kind ?? "pause",
    stop_request_id: body.stop_request_id, operation: body.decision_id ? "open-resume" : "stop", phase: "accepted", workflow_run_id: "321",
  });
  const post = async (path, body) => {
    calls.push({ path, body });
    if (path.endsWith("/cancel-all")) return { ...body, confirmed_at: confirmedAt };
    if (path.endsWith("/zero-check")) return { ...accepted(body), request_id: body.request_id, check_id: body.check_id, operation: "zero-check" };
    const result = accepted(body);
    if (path.endsWith("/reconcile-reset")) return { ...result, operation: "reconcile-reset", kind: "emergency",
      reset_decision_id: body.reset_decision_id, cancel_all: body.cancel_all };
    if (path.endsWith("/register-capture")) return { ...result, operation: "register-capture" };
    if (path.endsWith("/reset-paper")) {
      const stop = calls.find(call => call.body.request_id === body.stop_request_id);
      return { ...result, operation: "reset-paper", kind: stop.body.kind, stop_request_id: body.stop_request_id, cancel_all: body.cancel_all };
    }
    return result;
  };
  const ops = { stops: [], decisions: [], complete: true, latest_request_at: null };
  const sample = phoneSummary(JSON.parse(readFileSync(new URL("./fixtures/pilot-status.json", import.meta.url))));
  const record = { generated_at: NOW, status: sample.services.paper };
  record.status.stops = [];
  function observeStop({ body }, latched) {
    ops.stops = [{ ...accepted(body), requested_at: NOW, confirmed_at: null, check: null }];
    ops.latest_request_at = NOW;
    record.status.stops = [{ request_id: body.request_id, kind: body.kind, result: "stopped", at: NOW, check: null }];
    Object.assign(record.status.controls, { as_of: NOW, resume_allowed: !latched, cancel_all_required: latched,
      open_emergency: latched, zero_check_pending: latched, awaiting: latched ? "reset" : "resume" });
  }
  const paper = pilotCard("paper", post, ops, record);
  assert.equal(paper.find("Request resume"), undefined);
  assert.equal(paper.find("Reset PAPER"), undefined);
  const emergency = paper.prompt("Emergency stop");
  assert.match(emergency.body, /Cancel All in the broker app now/);
  emergency.onCancel();
  assert.equal(calls.length, 0);
  await paper.prompt("Pause").onConfirm();
  assert.equal(calls[0].path, "/api/desk/pilot/stop");
  assert.equal(calls[0].body.service, "paper");
  assert.match(paper.text(), /Relay accepted/);
  assert.doesNotMatch(paper.text(), /Run 321|[0-9a-f]{8}-[0-9a-f]{4}-/);
  assert.equal(paper.find("Request resume"), undefined, "POST response alone cannot enable resume");
  observeStop(calls[0], false);
  const resume = paper.prompt("Request resume");
  assert.match(resume.body, /decision PR.*Telegram.*GitHub app/);
  await resume.onConfirm();
  assert.equal(calls[1].path, "/api/desk/pilot/resume-paper");
  assert.equal(calls[1].body.stop_request_id, calls[0].body.request_id);
  assert.ok(calls[1].body.decision_id);
  assert.ok(pilotCard("paper", post, ops, record).find("Request resume"), "server records survive remount");

  const capture = paper.prompt("Capture registration");
  assert.match(capture.body, /Telegram card.*candidate summary.*decision PR.*GitHub app.*same market session/);
  await capture.onConfirm();
  assert.equal(calls[2].path, "/api/desk/pilot/register-capture");
  assert.deepEqual(Object.keys(calls[2].body), ["decision_id"]);
  assert.match(paper.text(), /Capture registration · Relay accepted/);
  await paper.prompt("Pause").onConfirm();
  observeStop(calls[3], false);
  const reset = paper.prompt("Reset PAPER");
  assert.match(reset.body, /Acceptance restarts\. Old run data stays\..*Cancel All in the broker app/);
  assert.equal(reset.confirmDisabled, false);
  await reset.onConfirm();
  assert.equal(calls[4].path, "/api/desk/pilot/reset-paper");
  assert.deepEqual(calls[4].body, { stop_request_id: calls[3].body.request_id, cancel_all: false, decision_id: calls[4].body.decision_id });
  assert.ok(calls[4].body.decision_id);
  assert.match(paper.text(), /Reset PAPER · Relay accepted/);
  await paper.prompt("Emergency stop").onConfirm();
  observeStop(calls[5], true);
  assert.equal(paper.find("Request resume"), undefined);
  const blocked = paper.prompt("Reset PAPER");
  assert.equal(blocked.confirmDisabled, true);
  assert.equal(paper.checkbox().required, true);
  assert.match(paper.html(), /<label><input type="checkbox"[^>]*required=""[^>]*\/> I ran Cancel All/);
  assert.match(paper.html(), /<button[^>]*disabled=""[^>]*>Reset PAPER<\/button>/);
  await blocked.onConfirm();
  assert.equal(calls.length, 6);
  paper.checkbox().onChange({ target: { checked: true } });
  paper.dialog().onCancel();
  assert.equal(paper.prompt("Reset PAPER").confirmDisabled, true);
  paper.checkbox().onChange({ target: { checked: true } });
  assert.equal(paper.dialog().confirmDisabled, false);
  assert.doesNotMatch(paper.html(), /<button[^>]*disabled=""[^>]*>Reset PAPER<\/button>/);
  await paper.dialog().onConfirm();
  assert.equal(calls[6].path, "/api/desk/pilot/reset-paper");
  assert.equal(calls[6].body.cancel_all, true);
  assert.equal(calls[6].body.stop_request_id, calls[5].body.request_id);
  assert.match(paper.text(), /Reset PAPER · Relay accepted/);

  await paper.find("I ran Cancel All").props.onClick();
  assert.deepEqual(calls[7], { path: "/api/desk/pilot/cancel-all", body: { request_id: calls[5].body.request_id } });
  assert.equal(paper.find("Check zero now"), undefined);
  ops.stops[0].confirmed_at = confirmedAt;
  const reloaded = pilotCard("paper", post, ops, record);
  await reloaded.find("Check zero now").props.onClick();
  assert.match(reloaded.text(), /Check zero now · Relay accepted/);
  assert.equal(calls[8].path, "/api/desk/pilot/zero-check");
  assert.equal(calls[8].body.request_id, calls[5].body.request_id);
  assert.notEqual(calls[8].body.check_id, calls[8].body.request_id);
  observeStop(calls[3], true);
  assert.equal(reloaded.find("Request resume"), undefined);
  assert.equal(reloaded.prompt("Reset PAPER").confirmDisabled, true);
  reloaded.dialog().onCancel();
  const original = crypto.randomUUID();
  ops.decisions = [{ operation: "reset-paper", request_id: original, phase: "unknown", requested_at: NOW, kind: "emergency" }];
  assert.equal(reloaded.find("Reconcile reset"), undefined);
  Object.assign(record.status.controls, { reconcile_reset_allowed: true, reset_allowed: false, awaiting: "reconcile" });
  const reconcile = reloaded.prompt("Reconcile reset");
  assert.ok(!reloaded.html().includes(original));
  assert.match(reconcile.body, /owner-approved once.*squash merge.*24 hours/);
  assert.equal(reconcile.confirmDisabled, true);
  reloaded.checkbox().onChange({ target: { checked: true } });
  await reloaded.dialog().onConfirm();
  assert.match(reloaded.text(), /Reconcile reset · Relay accepted/);
  assert.equal(calls[9].path, "/api/desk/pilot/reconcile-reset");
  assert.deepEqual(calls[9].body, { reset_decision_id: original, decision_id: calls[9].body.decision_id, cancel_all: true });
  assert.notEqual(calls[9].body.decision_id, original);
  const refused = pilotCard("paper", async () => { throw new mod.exports.HttpError(409, { error: "pilot_paper_stop_required" }); });
  await refused.prompt("Pause").onConfirm();
  assert.match(refused.text(), /Refused.*latest PAPER stop.*Refresh/);
  const live = pilotCard("live", post);
  await live.prompt("Pause").onConfirm();
  assert.equal(live.find("Request resume"), undefined);
  assert.equal(live.find("Reset PAPER"), undefined);
  assert.equal(live.find("Capture registration"), undefined);
  const waiting = Promise.withResolvers();
  const racing = pilotCard("paper", async (_, body) => {
    if (body.kind === "pause") await waiting.promise;
    return accepted(body);
  });
  const paused = racing.prompt("Pause").onConfirm();
  await racing.prompt("Emergency stop").onConfirm();
  waiting.resolve();
  await paused;
  assert.match(racing.text(), /Emergency stop.*Relay accepted/);
  assert.equal(racing.find("Request resume"), undefined);
  assert.equal(racing.find("Reset PAPER"), undefined, "wait for the server read");
  const uncertain = pilotCard("paper", async (_, body) => ({ ...accepted(body), phase: "unknown" }));
  await uncertain.prompt("Pause").onConfirm();
  assert.equal(uncertain.find("Request resume"), undefined);
  assert.equal(uncertain.find("Reset PAPER"), undefined);
}

// Remount against producer controls. Receipt windows supply correlation only.
{
  const base = JSON.parse(readFileSync(new URL("./fixtures/pilot-status.json", import.meta.url)));
  const sample = phoneSummary(base);
  const { paper } = sample.services;
  const record = { generated_at: sample.generated_at, status: paper };
  const relay = { phase: "accepted", workflow_run_id: "987654321", requested_at: "2030-01-08T14:54:00Z" };
  const incident = { ...relay, request_id: stopId, operation: "stop", kind: "emergency", confirmed_at: confirmedAt,
    check: { ...relay, request_id: checkId, operation: "zero-check", kind: "emergency" } };
  const original = crypto.randomUUID();
  const reset = { ...relay, operation: "reset-paper", kind: "emergency", request_id: original };
  const ops = { latest_request_at: relay.requested_at, stops: [incident], complete: false, decisions: [reset] };
  const render = () => pilotCard("paper", async () => assert.fail("render cannot dispatch"), ops, record);
  const controls = paper.controls;
  // 2 and 7. The producer folded both copies of the stop before syncing.
  Object.assign(paper.stops[0], { result: "stop_unconfirmed", permit_generation: "765432109" });
  assert.match(render().text(), /QIO unconfirmed.*Stop not confirmed/);
  for (const token of [original, stopId, checkId, "987654321", "765432109"]) assert.ok(!render().html().includes(token));

  // 4. A manual check can finish after the stop drops out of the three rows.
  paper.stops = [1, 2, 3].map(() => ({ ...paper.stops[0], request_id: crypto.randomUUID(),
    at: "2030-01-08T14:58:00Z", kind: "pause", result: "stopped", check: null }));
  controls.zero_check_pending = true;
  assert.ok(render().find("Check zero now"));
  controls.zero_check_pending = false;
  assert.doesNotMatch(render().text(), /Stop not confirmed|Incident open|Check zero now|verified zero/);
  assert.match(render().text(), /No pending zero check/);
  // 5. Neither the old emergency receipt nor the five latest decisions can relatch a retired run.
  paper.decisions = Array(5).fill(paper.decisions[0]);
  Object.assign(controls, { open_emergency: false, cancel_all_required: false, resume_allowed: true, awaiting: "resume" });
  assert.ok(render().find("Request resume"));
  assert.equal(render().prompt("Reset PAPER").confirmDisabled, false);
  incident.check = null;
  paper.stops = paper.stops.slice(0, 1);
  assert.doesNotMatch(render().text(), /Emergency open|Run Cancel All|Stop not confirmed/);

  // 1. A newer request remains pending after remount, even outside the displayed receipt windows.
  ops.latest_request_at = "2030-01-08T14:59:00.000000001Z";
  const pending = render();
  assert.match(pending.text(), /Pending — current state unknown, may be enabled.*Jobs unknown.*Last evidence/);
  assert.doesNotMatch(pending.text(), /Permit disabled|Jobs paused|Request resume|Reset PAPER/);
  assert.ok(pending.find("Pause") && pending.find("Emergency stop"));
  ops.latest_request_at = "2030-01-08T14:40:00Z";
  record.generated_at = "2030-01-08T14:44:59Z";
  assert.match(render().text(), /Stale.*Current state unknown.*Last evidence/);
  assert.doesNotMatch(render().text(), /Request resume|Reset PAPER|Permit disabled/);
  record.generated_at = NOW;
  controls.as_of = "2030-01-08T14:44:59Z";
  assert.equal(render().find("Request resume"), undefined);
  controls.as_of = NOW;
  Object.assign(controls, { resume_allowed: false, reset_allowed: false, reconcile_reset_allowed: true,
    open_emergency: true, cancel_all_required: true, zero_check_pending: true, awaiting: "reconcile" });
  // 6. A missing final result must still be reviewable for either relay phase.
  for (const phase of ["accepted", "reserved"]) {
    reset.phase = phase;
    reset.workflow_run_id = phase === "accepted" ? relay.workflow_run_id : null;
    const card = render();
    assert.equal(card.prompt("Reconcile reset").confirmDisabled, true);
    assert.ok(!card.html().includes(original));
  }
  ops.latest_request_at = "2030-01-08T15:00:01Z";
  assert.doesNotMatch(render().text(), /Reconcile reset|Check zero now/);
  assert.match(render().text(), /Pending — current state unknown/);
  delete paper.controls;
  assert.doesNotMatch(render().text(), /Request resume|Reset PAPER|Reconcile reset|Check zero now/);
}

// ---- observed live total: sign, FX rates, the account menu, and an unknown book
const base = fixture("n1-overview.ok");
{
  const overview = fixture("n1-overview.dormant");
  const page = session({ overview });
  globalThis.__deskResults.accounts.data.brokers.value[0].data_freshness = { data_status: "stale", age_seconds: 864000 };
  const html = await page.render();
  assert.match(plain(html), /Dormant: Firstrade \(3\) · last NAV \$7,000.00/);
  assert.deepEqual(page.state.freshness.map(read => read.data_status), ["ready", "ready"]);
  const active = session({ overview });
  const broker = globalThis.__deskResults.accounts.data.brokers.value[0];
  broker.platform = "ibkr";
  broker.data_freshness = { data_status: "stale", age_seconds: 864000 };
  await active.render();
  assert.equal(active.state.freshness[1].data_status, "stale");
  const masked = await session({ overview, masked: true }).render();
  assert.match(plain(masked), /Dormant: Firstrade \(3\)/);
  assert.doesNotMatch(masked, /7,000|last NAV/);
}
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

// Find the actual row button, including its selected-state click guard, before HomePage posts.
function findElement(node, matches) {
  if (!node || typeof node !== "object") return null;
  if (matches(node)) return node;
  for (const child of Array.isArray(node) ? node : [node.props?.children]) {
    const match = findElement(child, matches);
    if (match) return match;
  }
  return null;
}
for (const [role, stop, selected, label] of [
  ["paused", null, false, "Stop unconfirmed"],
  // Both the stale KV and transient read failure cases in pilot_stop_validation produce this row.
  ["paused", { halted: false, reason: "resume", stop_revision: 2 }, false, "Durable stop cleared · revision 2"],
  ["active", { halted: true, reason: "paused", stop_revision: 3 }, false, "Stop unconfirmed · Durable stop active · revision 3"],
  ["paused", { halted: true, reason: "snapshot_only", stop_revision: 4 }, false, "Stop unconfirmed · Durable stop active · revision 4"],
  ["paused", { halted: true, reason: "paused", stop_revision: 3 }, true, "Durable stop active · revision 3"],
]) {
  const overview = structuredClone(base);
  const target = "ibkr/synthetic-target";
  Object.assign(overview.book.value[0], { target_id: target, platform: "ibkr", observation_role: role, pilot_stop: stop });
  const posts = [];
  const ui = session({ overview, drawer: "pref", post: async (path, body) => posts.push({ path, body }) });
  const html = plain(await ui.render());
  assert.ok(html.split(label).length >= 3, `Account list and switch both show ${label}`);
  if (!selected) assert.match(html, /Stop unconfirmed.*emergency stop procedure/);
  const row = findElement(globalThis.__captured.settingsTree, el => el.props?.["data-switch-target"] === target);
  const button = findElement(row, el => el.type === "button" && el.props.children === "Paused");
  assert.equal(button.props["aria-pressed"], selected);
  assert.equal(button.props.disabled, false);
  button.props.onClick();
  await settle();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, "/api/desk/observation-roles");
  assert.equal(posts[0].body.target_id, target);
  assert.equal(posts[0].body.target_kind, "desk");
  assert.equal(posts[0].body.observation_role, "paused");
}

// Only explicit confirmation can send the challenged stop revision back.
{
  const posts = [];
  const post = async (_, body) => {
    posts.push(body);
    if (body.action === "resume") return;
    if (body.observation_role === "active") throw new mod.exports.HttpError(409, { error: "pilot_resume_required", stop_revision: 5 });
    if (body.observation_role === "paused") throw new mod.exports.HttpError(503, { error: "pilot_stop_unconfirmed" });
    throw new mod.exports.HttpError(503, { error: "pilot_role_write_unconfirmed", stop_revision: 7, halted: true });
  };
  const ui = session({ overview: base, post });
  await ui.render();
  const settings = () => globalThis.__captured.settings;
  const target = base.book.value[0].target_id;
  await settings().onToggleSwitch(target, "active");
  await ui.render();
  assert.equal(posts.length, 1);
  const dialog = globalThis.__captured.resume;
  assert.equal(dialog.open, true);
  assert.match(dialog.body, /revision 5/);
  dialog.onConfirm();
  await ui.render();
  assert.equal(posts[1].action, "resume");
  assert.equal(posts[1].expected_stop_revision, 5);
  assert.equal(posts[1].reconciled && posts[1].incident_closed, true);
  await settings().onToggleSwitch(target, "paused");
  await ui.render();
  assert.match(settings().switchError, /Stop unconfirmed.*emergency stop/);
  globalThis.__captured.reloaded = null;
  await settings().onToggleSwitch(target, "snapshot_only");
  await ui.render();
  assert.match(settings().switchError, /Stop saved.*revision 7.*Verify/);
  assert.equal(globalThis.__captured.reloaded, "overview", "a pilot receipt triggers a refresh even without a prior pilot row");
}

for (const pilot of [false, true]) {
  const overview = structuredClone(base);
  const row = overview.book.value[0];
  if (pilot) row.pilot_stop = null;
  const ui = session({ overview, post: async () => { throw new Error("network"); } });
  await ui.render();
  await globalThis.__captured.settings.onToggleSwitch(row.target_id, "snapshot_only");
  await ui.render();
  assert.match(globalThis.__captured.settings.switchError, pilot ? /Stop unconfirmed.*emergency stop/ : /^Failed to update switch/);
}

for (const stop_revision of [undefined, 0, -1, 1.5]) {
  const ui = session({ overview: base, post: async () => {
    throw new mod.exports.HttpError(503, { error: "pilot_role_write_unconfirmed", stop_revision, halted: true });
  } });
  await ui.render();
  await globalThis.__captured.settings.onToggleSwitch(base.book.value[0].target_id, "paused");
  await ui.render();
  const message = globalThis.__captured.settings.switchError;
  assert.match(message, /Role write unconfirmed.*emergency stop.*Verify/);
  assert.doesNotMatch(message, /Stop saved|revision [\d-]/);
}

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
  // Another account shows no notice.
  globalThis.__captured.hero.onSelect(second);
  html = await ui.render();
  assert.equal(html.includes("Saved, but"), false, "the other account shows no notice");
  globalThis.__captured.hero.onSelect(first);
  await globalThis.__captured.card.onPick("CAPITAL_PRESERVATION", first);
  assert.equal(posts.length, 1, "no second request while the account is paused");
}

console.log("console_desk_home_wiring_validation: PASS (observed live total sign, FX, menu and unknown book through HomePage; paused-save notice through HomePage; synthetic only)");
