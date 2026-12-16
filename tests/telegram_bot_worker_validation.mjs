// QSL Telegram bot, phase 1 (read-only): webhook gate, commands and read isolation.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker, { __test } from "../web/strategy-switch-console/worker.js";
import { overviewProjection } from "../web/strategy-switch-console/application/desk/overview.js";
import { coverage, unknown } from "../web/strategy-switch-console/application/desk/n1.js";
import { telegramWebhookResponse } from "../web/strategy-switch-console/application/telegram_bot/http.js";
import { createRateLimiter } from "../web/strategy-switch-console/application/telegram_bot/helpers.js";
import { TELEGRAM_WEBHOOK_PATH, BOT_READ_SESSION } from "../web/strategy-switch-console/application/telegram_bot/constants.js";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/desk/${name}.json`, import.meta.url), "utf8"));
const SECRET = "synthetic-webhook-secret-value";
const ENV = { TELEGRAM_WEBHOOK_SECRET: SECRET, OWNER_TELEGRAM_USER_ID: "1001", QSL_GLOBAL_TELEGRAM_CHAT_ID: "2002", OWNER_DISPLAY_TIME_ZONE: "UTC" };
const NOW = Date.parse("2030-01-08T15:00:00Z");
const URL_BASE = `https://console.example.invalid${TELEGRAM_WEBHOOK_PATH}`;

const calls = [];
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const record = (name, body) => async (request) => { calls.push({ name, method: request.method, path: new URL(request.url).pathname }); return json(body); };
const overview = fixture("n1-overview.ok");
// Contract-shaped values: the Desk emits decimals as strings.
overview.totals.day_change = { amount: "25", ratio: "0.0123" };
overview.equity_curve = { status: "known", value: { range: "6M", drawdown: ["0", "-0.01", "-0.0345"] }, observed_at: "2030-01-08T14:58:00Z", coverage: { state: "complete", included: 2, total: 2, reasons: [] } };
overview.book.value[0].day_change = { amount: "15", ratio: "0.014925", currency: "USD" };
overview.book.value[0].strategy = { status: "known", value: { profile: "tqqq_growth_income", label: "TQQQ Growth Income" }, observed_at: "2030-01-08T14:58:00Z" };
overview.book.value[1].strategy = { status: "known", value: { profile: "acct", label: "U1234567 main" }, observed_at: "2030-01-08T14:58:00Z" };
overview.book.value[1].platform_label = "Account 12345678";
const performance = fixture("n1-performance.ok");
const known = (value) => ({ status: "known", value, observed_at: "2030-01-08T14:30:00Z", coverage: { state: "complete", included: 2, total: 2, reasons: [] } });
Object.assign(performance.risk, { return_ratio: known("0.1234"), max_drawdown_ratio: known("-0.0567"), best_day_ratio: known("0.02"), worst_day_ratio: known("-0.03") });
const ribbon = fixture("n1-ribbon.ok");
ribbon.tape.value.push({ id: "x", at: "2030-01-08T14:40:00Z", label: "Firstrade", outcome: "error" });
const handlers = {
  ribbon: record("ribbon", ribbon), overview: record("overview", overview), accounts: record("accounts", fixture("n1-accounts.ok")),
  performance: record("performance", performance), targets: record("targets", fixture("switch-targets.ok")),
};
const deps = (extra = {}) => ({ desk: (session) => { assert.equal(session, BOT_READ_SESSION); return {}; }, options: async () => ({ options: {} }), handlers, now: () => NOW, limiter: () => true, ...extra });
const update = (text, { user = 1001, chat = 2002, extra = {} } = {}) => ({ update_id: 1, message: { message_id: 1, from: { id: user, is_bot: false }, chat: { id: chat, type: "private" }, text, ...extra } });
const post = (body, { secret = SECRET, headers = {} } = {}) => new Request(URL_BASE, {
  method: "POST", headers: { "Content-Type": "application/json", ...(secret === null ? {} : { "X-Telegram-Bot-Api-Secret-Token": secret }), ...headers },
  body: typeof body === "string" ? body : JSON.stringify(body),
});

const logs = [];
const realLog = console.log;
console.log = (line) => logs.push(String(line));
const run = async (request, env = ENV, extra = {}) => { calls.length = 0; return telegramWebhookResponse(request, env, deps(extra)); };
const text = async (response) => (await response.json()).text;
const assertSilent = async (response, reason) => {
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "");
  const last = JSON.parse(logs.at(-1));
  assert.deepEqual(Object.keys(last).sort(), ["at", "detail", "event", "outcome"]);
  assert.equal(last.outcome, "rejected");
  assert.equal(last.detail, reason);
  assert.equal(calls.length, 0, "a rejected update must not reach any projection");
};

try {
  // Secret and method gates.
  await assertSilent(await run(post(update("/status"), { secret: "wrong-secret-value-xxxxxxxxxxxx" })), "secret");
  await assertSilent(await run(post(update("/status"), { secret: null })), "secret");
  await assertSilent(await run(post(update("/status"), { secret: "" })), "secret");
  await assertSilent(await run(new Request(URL_BASE, { method: "GET", headers: { "X-Telegram-Bot-Api-Secret-Token": SECRET } })), "method");
  for (const missing of ["TELEGRAM_WEBHOOK_SECRET", "OWNER_TELEGRAM_USER_ID", "QSL_GLOBAL_TELEGRAM_CHAT_ID"]) {
    await assertSilent(await run(post(update("/status")), { ...ENV, [missing]: "" }), "not_configured");
  }
  // Owner gate: wrong user, wrong chat, bot sender, other update kinds.
  await assertSilent(await run(post(update("/status", { user: 999 }))), "owner");
  await assertSilent(await run(post(update("/status", { chat: 999 }))), "owner");
  await assertSilent(await run(post({ update_id: 2, edited_message: update("/status").message })), "owner");
  await assertSilent(await run(post({ update_id: 3, callback_query: { id: "x", from: { id: 1001 } } })), "owner");
  await assertSilent(await run(post(update("/status", { extra: { from: { id: 1001, is_bot: true } } }))), "owner");
  await assertSilent(await run(post("not json")), "json");
  // Size limit: declared and streamed.
  await assertSilent(await run(post(update("x".repeat(9000)))), "size");
  const streamed = new Request(URL_BASE, { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": SECRET },
    body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("a".repeat(5000))); c.enqueue(new TextEncoder().encode("a".repeat(5000))); c.close(); } }), duplex: "half" });
  await assertSilent(await run(streamed), "size");
  // Audit lines never carry message content, ids or the secret.
  const everything = logs.join("\n");
  for (const forbidden of [SECRET, "999", "1001", "2002", "/status", "xxxx"]) assert.ok(!everything.includes(forbidden), `audit leaked ${forbidden}`);

  // Rate limit: silent drop once the window is full.
  const limiter = createRateLimiter(2, 60_000, () => NOW);
  assert.equal((await run(post(update("/help")), ENV, { limiter })).status, 200);
  assert.equal((await text(await run(post(update("/help")), ENV, { limiter }))).includes("/status"), true);
  await assertSilent(await run(post(update("/help")), ENV, { limiter }), "rate");

  // Every command answers in Chinese, carries "data as of", and only issues GET reads.
  const expect = {
    help: { reads: [], has: ["/status", "/positions", "/performance", "/approvals", "/alerts", "/help"] },
    status: { reads: ["overview", "ribbon"], has: ["[Status]", "Day NAV change: 1.23%", "Current drawdown: -3.45%", "Recent failed runs: 1"] },
    positions: { reads: ["overview", "targets", "accounts"], has: ["[Accounts]", "Firstrade #1", "strategy TQQQ Growth Income", "day 1.49%", "Configured switch targets"] },
    performance: { reads: ["performance"], has: ["[Performance]", "Range return: 12.34%", "Max drawdown: -5.67%", "Best day: 2.00%", "Worst day: -3.00%"] },
    approvals: { reads: [], has: ["[Approvals]", "does not read the approval queue", "https://console.example.invalid/?page=decisions", "Data as of: not read by this bot"] },
    alerts: { reads: ["overview", "ribbon"], has: ["[Alerts]", "Failed runs: 1", "Firstrade failed at 2030-01-08 14:40 UTC"] },
  };
  for (const [command, rule] of Object.entries(expect)) {
    const response = await run(post(update(`/${command}`)));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.method, "sendMessage");
    assert.equal(body.chat_id, "2002", "the reply goes to the configured chat, never to a chat taken from the update");
    for (const needle of rule.has) assert.ok(body.text.includes(needle), `${command}: missing ${needle}\n${body.text}`);
    assert.match(body.text, /\nData as of: [^\n]+$/, `${command}: data-as-of must be the last line`);
    assert.ok(body.text.length <= 1500);
    assert.deepEqual(calls.map((c) => c.name).sort(), [...rule.reads].sort(), `${command}: unexpected reads`);
    assert.ok(calls.every((c) => c.method === "GET" && /^\/api\/desk\//.test(c.path)), `${command}: non-GET or non-desk read`);
    assert.ok(!/[0-9]{4,}\.\d{2}|firstrade\/target|fake-native|ault\b|U1234567|12345678|tqqq_growth/.test(body.text), `${command}: amount, id or raw label leaked\n${body.text}`);
  }
  // /command@botname and arguments are accepted; unknown text and non-text get one fixed hint and are never echoed.
  assert.ok((await text(await run(post(update("/help@qsl_bot extra"))))).includes("Available commands"));
  for (const odd of ["hello", "/start", "/status; DROP TABLE", "/unknownzzz", "<script>x</script>"]) {
    const hint = await text(await run(post(update(odd))));
    assert.equal(hint, "Unrecognized input. Send /help for the available commands.\nData as of: not read by this bot");
    assert.equal(calls.length, 0);
  }
  const sticker = await run(post(update(undefined, { extra: { text: undefined, sticker: { file_id: "zzz" } } })));
  assert.equal(await text(sticker), "Unrecognized input. Send /help for the available commands.\nData as of: not read by this bot");

  // A failing projection degrades to a fixed message, with no error text.
  const failing = { ...handlers, overview: async () => { throw new Error("secret-internal-detail"); } };
  const degraded = await text(await run(post(update("/status")), ENV, { handlers: failing }));
  assert.ok(degraded.includes("temporarily unavailable") && !degraded.includes("secret-internal-detail"));
  // Unsafe labels never reach a reply; unknown ones become fixed text.
  const positions = await text(await run(post(update("/positions"))));
  assert.ok(positions.includes("Account #1") && positions.includes("strategy unknown"), positions);
  // A real overview projection back-fills an unknown strategy label with the raw profile id; the bot never shows it.
  const projectionFor = (profile) => {
    const option = { key: "fake-0", target_name: "target0", service_name: "fake-0-service", deployment_selector: "fake-0", account_selector: "default",
      account_scope: "live", broker_environment: "live", supported_domains: ["us_equity"], runtime_status_target_id: "rt.fake-0" };
    const entry = { observed_at: "2030-01-08T14:59:00Z", evidence_valid_for_seconds: 3600, freshness: { data_status: "ready" }, deployment_freshness: { data_status: "ready" },
      target: { target_id: "rt.fake-0", target: { platform: "firstrade", configured_state: "enabled", execution_mode: "live" },
        deployment: { observed_at: "2030-01-08T14:50:00Z", runtime_enabled: true, scheduler_state: "enabled", strategy_profile: profile, execution_mode: "live" } } };
    return overviewProjection({ runtimeTargets: {}, config: { ok: true, value: { options: { firstrade: [option] } } }, facts: { ok: false }, credential: { ok: false }, summary: null,
      businessDate: "2030-01-08", now: NOW, runtimeLifecycle: { errors: [], targets: [entry] },
      performance: { range: "6M", equity: unknown("source_unavailable", coverage("unavailable", 0, 1, ["source_unavailable"])), history: { first_date: null }, return_basis: { kind: "unavailable", per_target: {} } } });
  };
  const real = projectionFor("fake_growth");
  assert.equal(real.book.value[0].strategy.value.label, "fake_growth", "the Desk really back-fills the raw profile id");
  const withReal = { ...handlers, overview: record("overview", { ok: true, ...real }) };
  const realText = await text(await run(post(update("/positions")), ENV, { handlers: withReal }));
  assert.ok(!/fake_growth|fake growth|fakegrowth/i.test(realText) && realText.includes("strategy unknown"), realText);
  // A configured display name is shown, even when it looks like the profile id.
  const named = { ...real, book: { ...real.book, value: [{ ...real.book.value[0], strategy: { status: "known", value: { profile: "fake_growth", label: "Fake Growth Plan" }, observed_at: "2030-01-08T14:50:00Z" } }] } };
  const namedText = await text(await run(post(update("/positions")), ENV, { handlers: { ...handlers, overview: record("overview", { ok: true, ...named }) } }));
  assert.ok(namedText.includes("strategy Fake Growth Plan") && !namedText.includes("fake_growth"), namedText);
  const cased = { ...named, book: { ...named.book, value: [{ ...named.book.value[0], strategy: { status: "known", value: { profile: "fake_growth", label: "FAKE_GROWTH" }, observed_at: "2030-01-08T14:50:00Z" } }] } };
  const casedText = await text(await run(post(update("/positions")), ENV, { handlers: { ...handlers, overview: record("overview", { ok: true, ...cased }) } }));
  assert.ok(!/fake_growth/i.test(casedText) && casedText.includes("strategy unknown"), casedText);

  // Body-read failures take the silent path with a fixed audit code.
  const broken = new Request(URL_BASE, { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": SECRET },
    body: new ReadableStream({ start(c) { c.error(new Error("secret-internal-detail")); } }), duplex: "half" });
  await assertSilent(await run(broken), "body");
  assert.ok(!logs.at(-1).includes("secret-internal-detail"));
  // A long reply keeps its data-as-of line.
  const many = { ...handlers, ribbon: record("ribbon", { ...ribbon, tape: { ...ribbon.tape, value: Array.from({ length: 200 }, (_, i) => ({ id: `e${i}`, at: "2030-01-08T14:40:00Z", label: "Firstrade", outcome: "error" })) } }) };
  const alerts = await text(await run(post(update("/alerts")), ENV, { handlers: many }));
  assert.ok(alerts.length <= 1500 && /\nData as of: [^\n]+$/.test(alerts));

  // /approvals performs no read, and the bot dependency object holds no session reader.
  const botDeps = __test.deskN1Deps(BOT_READ_SESSION);
  assert.equal(botDeps.ownerQueueSources, undefined);
  assert.equal(botDeps.readbacks9a, undefined);
  assert.equal(await botDeps.auth(), BOT_READ_SESSION);
  // The real runtime-daily chain the webhook uses must not reach any session reader (OAuth or readonly_verify).
  const dailyUrl = "https://console.example.invalid/api/runtime-daily?date=2030-01-08&platform=firstrade&account_key=x&include_history=false";
  const dailyEnv = { RUNTIME_DAILY_READ_MODEL_ENABLED: "true" };
  const normalDeps = __test.deskN1Deps();
  const normal = await normalDeps.daily(new Request(dailyUrl), dailyEnv);
  assert.equal(normal.status, 401, "control: without the bot session the same chain needs a login");
  const viaBot = await botDeps.daily(new Request(dailyUrl), dailyEnv);
  assert.notEqual(viaBot.status, 401, "the bot's runtime-daily read must not fall back to the console session reader");
  assert.ok(!/login required/i.test(await viaBot.text()));
  await assert.rejects(__test.deskN1Deps().auth(new Request(dailyUrl), dailyEnv), "control: the normal desk auth requires a session");
  for (const [key, value] of Object.entries(botDeps)) {
    if (typeof value !== "function") continue;
    assert.ok(!/ownerDecisionQueueResponse|researchPromotionTicketsResponse|reconciliationRecoveryResponse|readOwnerQueueSources12A|requireSameOrigin|deskAuth/.test(String(value)), `bot dep ${key} reaches a session-bound reader`);
  }

  // Through the real worker: the route is dispatched before any session check and needs no cookie.
  calls.length = 0;
  const viaWorker = await worker.fetch(post(update("/help")), ENV, { waitUntil() {} });
  assert.equal(viaWorker.status, 200);
  assert.ok((await viaWorker.json()).text.includes("Available commands"));
  const workerBad = await worker.fetch(post(update("/help"), { secret: "nope-nope-nope-nope" }), ENV, { waitUntil() {} });
  assert.equal(workerBad.status, 200);
  assert.equal(await workerBad.text(), "");
  const workerStatus = await worker.fetch(post(update("/status")), ENV, { waitUntil() {} });
  const statusBody = await workerStatus.json();
  assert.match(statusBody.text, /Data as of: /);
  assert.ok(!/login required|Error|stack/i.test(statusBody.text));
  console.log = realLog;
  console.log("telegram_bot_worker_validation: OK");
} finally {
  console.log = realLog;
}
