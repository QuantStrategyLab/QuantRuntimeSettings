// Desk single page wiring, through the real HomePage: the total of all accounts (sign, FX rates, missing values, unknown
// book), the trading-mode switch and a risk save whose account cannot be re-read. React hooks are replaced by a tiny
// in-memory runtime and useDeskLoad by a synchronous stub, so state, effects and the page's own props run without a DOM.
import { fixture, live, settle, session, plain, assert, mod } from "./helpers/desk-home-harness.mjs";
import { portfolioFixture } from "./helpers/portfolio-fixture.mjs";

const base = fixture("n1-overview.ok");
const part = (html, area) => html.split(/(?=<div class="mrd-area")/).find(block => block.includes(`data-area="${area}"`)) ?? "";
const text = (html, area) => plain(part(html, area).replace(/<\/(p|li|h\d|small|b|span|dt|dd)>/g, "$& "));

// ---- accounts that are not traded: every one is listed and counted, a missing balance is named
{
  const overview = fixture("n1-overview.dormant");
  const page = session({ overview });
  globalThis.__deskResults.accounts.data.brokers.value[0].data_freshness = { data_status: "stale", age_seconds: 864000 };
  const html = await page.render();
  assert.match(text(html, "accounts"), /Firstrade, account 1 of 3 +\$7,000 +Not connected, as of 14:58 UTC on 29 December.*account 2 of 3 +\$1,000 +Not connected.*account 3 of 3 +No value Not connected ?No balance has been read yet/);
  assert.match(text(html, "accounts"), /^\$9,000\.00 in four accounts\..*1 account has no usable value and is not included/);
  assert.deepEqual(page.state.freshness.map(read => read.data_status), ["ready", "ready"]);
  const active = session({ overview });
  const broker = globalThis.__deskResults.accounts.data.brokers.value[0];
  broker.platform = "ibkr";
  broker.data_freshness = { data_status: "stale", age_seconds: 864000 };
  await active.render();
  assert.equal(active.state.freshness[1].data_status, "stale");
  const masked = await session({ overview, masked: true, portfolio: live(portfolioFixture()) }).render();
  assert.match(plain(masked), /Firstrade, account 1 of 3/);
  assert.doesNotMatch(plain(masked), /\$\d/, "hidden amounts are hidden in every area");
}

// ---- the total: base currency, FX rates, sign, and an unknown book
const withNavs = (navs, extra = {}) => {
  const overview = structuredClone(base);
  const row = overview.book.value[0];
  overview.book.value = navs.map(([amount, currency, over = {}], i) => ({ ...structuredClone(row), target_id: `demo/target${i}`,
    nav: amount === null ? { status: "unknown", reason: "never_read", observed_at: null } : { ...row.nav, amount, currency, usd: null }, ...over }));
  return Object.assign(overview, extra);
};
const total = async options => part(await session(options).render(), "accounts").match(/<header class="mrd-head">[\s\S]*?<\/header>/)[0];
{
  const mixed = withNavs([["780.00", "HKD"], ["50.00", "USD"]]);
  assert.match(await total({ overview: mixed, fx: { HKD: "0.1282051282" } }), /<h1>\$150\.00 in two accounts\.</, "780 HKD and 50 USD at 1 USD = 7.8 HKD");
  const noRates = await total({ overview: mixed });
  assert.match(noRates, /<h1>\$50\.00 in two accounts\.</);
  assert.match(plain(noRates), /1 account has no usable value and is not included/, "an account without a rate is named, never counted as zero");
  const inEuro = await total({ overview: withNavs([["100.00", "USD"]], { reporting_currency: "EUR" }), fx: { EUR: "1.25" } });
  assert.match(inEuro, /<h1>[^<]*80\.00/, "the base currency comes from the server");
  assert.match(await total({ overview: withNavs([["-100.00", "USD"], ["50.00", "USD"]]) }), /<h1>−\$50\.00 in two accounts\.</, "a negative total keeps its sign");
  const none = await total({ overview: withNavs([[null]]) });
  assert.match(none, /<h1>No account value is available right now\.?</);
  const unknownBook = await total({ overview: { ...structuredClone(base), book: { status: "unknown", reason: "read_failed", observed_at: null, coverage: { state: "unavailable", included: 0, total: null, reasons: ["read_failed"] } } } });
  assert.match(unknownBook, /<h1>The account list could not be read[^<]*</);
  assert.doesNotMatch(unknownBook, /\$/, "an unknown list shows no number at all");
}
// PAPER sits in its own block and never in the sum.
{
  const html = await session({ overview: withNavs([["100.00", "USD"], ["9000.00", "USD", { account_ref: "paper" }]]) }).render();
  const accounts = part(html, "accounts");
  assert.match(accounts, /<h1>\$100\.00 in one account\.</);
  const paper = accounts.indexOf('<li data-paper="true">');
  assert.match(plain(accounts.slice(paper)), /\$9,000.*Practice money/);
  assert.doesNotMatch(accounts.slice(0, paper), /9,000/);
}

// Find the actual button, including its selected-state click guard, before HomePage posts.
function findElement(node, matches) {
  if (!node || typeof node !== "object") return null;
  if (matches(node)) return node;
  for (const child of Array.isArray(node) ? node : [node.props?.children]) {
    const match = findElement(child, matches);
    if (match) return match;
  }
  return null;
}
const modeButton = label => findElement(globalThis.__captured.modeTree, el => el.type === "button" && el.props.children === label);
for (const [role, stop, selected, listed, label] of [
  ["paused", null, false, "Stop not confirmed, it may still be trading", "Stop unconfirmed"],
  // Both the stale KV and transient read failure cases in pilot_stop_validation produce this row.
  ["paused", { halted: false, reason: "resume", stop_revision: 2 }, false, "Stop not confirmed, it may still be trading", "A stop is no longer on (revision 2)"],
  ["active", { halted: true, reason: "paused", stop_revision: 3 }, false, "Stop not confirmed, it may still be trading", "Stop unconfirmed. A stop is on (revision 3)"],
  ["paused", { halted: true, reason: "snapshot_only", stop_revision: 4 }, false, "Stop not confirmed, it may still be trading", "Stop unconfirmed. A stop is on (revision 4)"],
  ["paused", { halted: true, reason: "paused", stop_revision: 3 }, true, "Stopped", "A stop is on (revision 3)"],
]) {
  const overview = structuredClone(base);
  const target = "ibkr/synthetic-target";
  Object.assign(overview.book.value[0], { target_id: target, platform: "ibkr", observation_role: role, pilot_stop: stop });
  const posts = [];
  const ui = session({ overview, route: { area: "accounts", account: target }, post: async (path, body) => posts.push({ path, body }) });
  const html = await ui.render();
  assert.match(text(html.split("<dialog")[0], "accounts"), new RegExp(listed), `the account list says ${listed}`);
  assert.equal(globalThis.__captured.modeTree.props["data-switch-target"], target);
  const shown = plain(html.slice(html.indexOf('class="mrd-mode"')));
  assert.ok(shown.includes(label), `the switch shows ${label}`);
  if (!selected) assert.match(shown, /could not be confirmed.*emergency stop procedure/);
  assert.equal(modeButton("Trade"), null, "a pilot account never offers Trade");
  const button = modeButton("Paused");
  assert.equal(button.props["aria-pressed"], selected);
  assert.equal(button.props.disabled, false);
  button.props.onClick();
  await settle();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, "/api/desk/observation-roles");
  const { request_id, ...body } = posts[0].body;
  assert.ok(request_id);
  assert.deepEqual(body, { target_id: target, target_kind: "desk", observation_role: "paused" });
}

// The page's own error text for a failed role change reaches the open account.
const modeOf = overview => {
  const target = overview.book.value[0].target_id;
  return { route: { area: "accounts", account: target }, change: async (ui, next) => {
    await globalThis.__captured.account.mode.onChange(target, next);
    await ui.render();
    return globalThis.__captured.account.mode.error;
  } };
};
// Even an older Worker challenge cannot offer a pilot resume.
{
  const posts = [];
  const post = async (_, body) => {
    posts.push(body);
    if (body.observation_role === "active") throw new mod.exports.HttpError(409, { error: "pilot_resume_required", stop_revision: 5 });
    if (body.observation_role === "paused") throw new mod.exports.HttpError(503, { error: "pilot_stop_unconfirmed" });
    throw new mod.exports.HttpError(503, { error: "pilot_role_write_unconfirmed", stop_revision: 7, halted: true });
  };
  const { route, change } = modeOf(base);
  const ui = session({ overview: base, post, route });
  await ui.render();
  assert.match(await change(ui, "active"), /only through an approved request/);
  assert.equal(posts.length, 1, "no automatic second request");
  assert.match(await change(ui, "paused"), /Stop unconfirmed.*emergency stop/);
  globalThis.__captured.reloaded = null;
  assert.match(await change(ui, "snapshot_only"), /Stop saved \(revision 7\).*verify/);
  assert.equal(globalThis.__captured.reloaded, "overview", "a pilot receipt triggers a refresh even without a prior pilot row");
}

for (const pilot of [false, true]) {
  const overview = structuredClone(base);
  if (pilot) overview.book.value[0].pilot_stop = null;
  const { route, change } = modeOf(overview);
  const ui = session({ overview, route, post: async () => { throw new Error("network"); } });
  await ui.render();
  assert.match(await change(ui, "snapshot_only"), pilot ? /Stop unconfirmed.*emergency stop/ : /^The change is not confirmed/);
}

for (const stop_revision of [undefined, 0, -1, 1.5]) {
  const { route, change } = modeOf(base);
  const ui = session({ overview: base, route, post: async () => {
    throw new mod.exports.HttpError(503, { error: "pilot_role_write_unconfirmed", stop_revision, halted: true });
  } });
  await ui.render();
  const message = await change(ui, "paused");
  assert.match(message, /not known whether the stop was saved.*emergency stop.*Verify/);
  assert.doesNotMatch(message, /Stop saved|revision [\d-]/);
}

// ---- a save that went through but whose account cannot be re-read keeps its notice on the page after the review closes
{
  const good = revision => ({ operations: { save_risk_preference: true }, risk: { preference: "LOSS_LIMIT_25", revision }, identity: { k: revision } });
  const overview = structuredClone(base);
  const [first, second] = overview.book.value.slice(0, 2).map(row => row.target_id);
  let rereadFails = false;
  const posts = [];
  const settings = { [first]: () => rereadFails ? {} : good(3), [second]: good(5) };
  const ui = session({ overview, settings, route: { area: "settings" }, post: async (path, body) => { posts.push(body); rereadFails = true; } });
  await ui.render();
  const loss = () => globalThis.__captured.loss, review = () => globalThis.__captured.review;
  assert.equal(loss().risk.notices[first], undefined, "no notice before the save");
  assert.equal(review().open, false);
  loss().onReview("LOSS_LIMIT_30", first);
  await ui.render();
  assert.deepEqual([review().open, review().to, review().from, posts.length], [true, "LOSS_LIMIT_30", "LOSS_LIMIT_25", 0], "choosing a level only opens the review");
  await review().onConfirm();
  let html = await ui.render();
  const [platform, key] = first.split("/");
  assert.equal(posts.length, 1, "the save was posted once");
  assert.deepEqual([posts[0].platform, posts[0].key, posts[0].risk_preference], [platform, key, "LOSS_LIMIT_30"]);
  assert.equal(review().open, false, "the review closed after the save");
  assert.equal(loss().risk.notices[first], "saved_unread");
  const notice = "Saved, but the account settings could not be re-read; changes are paused";
  assert.ok(html.includes(notice), "the page still shows the notice");
  // Another account shows no notice.
  loss().onAccount(second);
  html = await ui.render();
  assert.equal(html.includes("Saved, but"), false, "the other account shows no notice");
  loss().onAccount(first);
  loss().onReview("LOSS_LIMIT_20", first);
  await ui.render();
  assert.notEqual(review().blockedReason, null, "the paused account cannot be confirmed");
  await review().onConfirm();
  assert.equal(posts.length, 1, "no second request while the account is paused");
}

// ---- a link may preselect a level only together with the account it is for, and never saves by itself
{
  const target = base.book.value[0].target_id;
  globalThis.window = { location: { search: "?tier=25" }, scrollTo() {} };
  const posts = [];
  const post = async (...args) => { posts.push(args); };
  await session({ overview: base, post, route: { area: "settings", focus: "loss" } }).render();
  assert.equal(globalThis.__captured.review.open, false, "no account, no review");
  await session({ overview: base, post, route: { area: "settings", focus: "loss", account: target } }).render();
  assert.deepEqual([globalThis.__captured.review.open, globalThis.__captured.review.to, globalThis.__captured.loss.account], [true, "LOSS_LIMIT_25", target]);
  // Links from before the limits counted the levels 0, 1, 2; they open the setting without choosing one.
  for (const search of ["?tier=0", "?tier=1", "?tier=2", "?tier=50", "?final=risk"]) {
    globalThis.window.location.search = search;
    await session({ overview: base, post, route: { area: "settings", focus: "loss", account: target } }).render();
    assert.deepEqual([globalThis.__captured.review.open, globalThis.__captured.review.to], [false, null], search);
  }
  assert.equal(posts.length, 0);
  delete globalThis.window;
}

// ---- the to-do count reported to the bar: unknown is null, tokens and an open stop count, a failed token read never reads as clear
{
  const last = page => page.state.todo.at(-1);
  const needs = value => ({ ...structuredClone(base), needs_you: { ...structuredClone(base.needs_you), status: "known", value } });
  const unknown = { ...structuredClone(base), needs_you: { status: "unknown", reason: "read_failed", observed_at: null, coverage: { state: "unavailable", included: 0, total: null, reasons: ["read_failed"] } } };
  const page = session({ portfolio: live(portfolioFixture()), overview: unknown });
  assert.match(text(await page.render(), "overview"), /Not everything could be checked\./);
  assert.equal(last(page), null);
  // The stop has the headline and its own number in the bar; the list below it stays honest about what it could not read.
  const stop = session({ portfolio: live(portfolioFixture()), overview: unknown, stopOpen: true });
  const stopped = text(await stop.render(), "overview");
  assert.match(stopped, /^ ?Stop not confirmed\. It may still be trading\..*cancel all orders in the broker app.*Could not check whether anything needs your decision/);
  assert.equal(last(stop), 1);
  const clear = session({ portfolio: live(portfolioFixture()), overview: needs([]) });
  const quiet = text(await clear.render(), "overview");
  assert.doesNotMatch(quiet, /could be checked|Could not check|need/, "nothing to do shows no empty list");
  assert.equal(last(clear), 0);
  const permanent = session({ portfolio: live(portfolioFixture()), overview: { ...needs([]), needs_you: { status: "partial", value: [], observed_at: needs([]).generated_at,
    coverage: { state: "partial", included: 1, total: null, reasons: ["not_supported"] } } } });
  assert.doesNotMatch(text(await permanent.render(), "overview"), /could be checked|Could not check/, "a source that never existed is no failed check");
  const failed = session({ portfolio: live(portfolioFixture()), overview: needs([]) });
  globalThis.__deskResults.credentials = "failed";
  assert.match(text(await failed.render(), "overview"), /Not everything could be checked\./);
  for (const html of [await page.render(), stopped]) assert.doesNotMatch(html, /Nothing for you to do/);
}

console.log("console_desk_home_wiring_validation: PASS (total, FX, PAPER, unknown book; role changes; paused save; to-do count; synthetic only)");
