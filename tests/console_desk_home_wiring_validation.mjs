// Desk single page wiring, through the real HomePage: the observed live total (sign, FX rates, account menu, unknown
// book) and a risk save whose account cannot be re-read. React hooks are replaced by a tiny in-memory runtime and
// useDeskLoad by a synchronous stub, so state changes, effects and the page's own props run without a DOM.
import { h, renderToStaticMarkup, HomePage, fixture, NOW, live, settle, session, plain, readFileSync, assert, mod, feRequire, homeDir } from "./helpers/desk-home-harness.mjs";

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
// A NAV curve that still contains deposits and withdrawals says so next to the benchmarks it is drawn with.
{
  const note = /Portfolio is not adjusted for deposits or withdrawals, so it is not comparable with the benchmarks/;
  const withCurve = async change => {
    const page = session({ overview: structuredClone(base) });
    change(globalThis.__deskResults.performance.data.observed_curves);
    return plain(await page.render());
  };
  assert.match(await withCurve(() => {}), note);
  assert.doesNotMatch(await withCurve(curves => { curves.portfolio.basis = "cash_flow_adjusted"; }), note);
  assert.doesNotMatch(await withCurve(curves => { curves.portfolio = null; }), note, "no curve, no note");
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
