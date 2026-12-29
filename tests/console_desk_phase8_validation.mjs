// Desk (Meridian) phase 8: the alerts and logs pages, checked against the §3.17–§3.19
// schemas, their guards, the pure models behind the filters, and the activity area that
// shows runs and notifications. Synthetic fixtures only; nothing here reads a real account.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { alertWhen, filterCounts, sortAlerts } from "../web/strategy-switch-console/frontend/src/desk/alerts/model.ts";
import { levelCounts, runSummary, tapeStateKey } from "../web/strategy-switch-console/frontend/src/desk/logs/model.ts";
import {
  isAlertDelivery, isAlerts, isLogs,
} from "../web/strategy-switch-console/frontend/src/desk/api/guards.ts";
import { deskTranslate } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";
import { DESK_SOURCES } from "../web/strategy-switch-console/frontend/src/desk/api/endpoints.ts";
import { ok as alertsOk, degraded as alertsDegraded } from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/alerts.ts";
import { ok as deliveryOk, degraded as deliveryDegraded } from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/alertDelivery.ts";
import { ok as logsOk, degraded as logsDegraded } from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/logs.ts";
import { ok as ribbonOk } from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/ribbon.ts";

const source = path => readFileSync(new URL(`../web/strategy-switch-console/frontend/src/desk/${path}`, import.meta.url), "utf8");
const clone = value => structuredClone(value);

// 1. Guards accept every shipped fixture: ok and degraded are both contract-valid.
for (const [name, fixture, guard] of [
  ["alerts.ok", alertsOk, isAlerts],
  ["alerts.degraded", alertsDegraded, isAlerts],
  ["alertDelivery.ok", deliveryOk, isAlertDelivery],
  ["alertDelivery.degraded", deliveryDegraded, isAlertDelivery],
  ["logs.ok", logsOk, isLogs],
  ["logs.degraded", logsDegraded, isLogs],
]) assert.ok(guard(fixture), name);

// 2. Guards reject shapes the UI would otherwise render with defaults.
const resolvedWithoutTime = clone(alertsOk);
resolvedWithoutTime.items.find(item => item.status === "resolved").resolved_at = null;
assert.equal(isAlerts(resolvedWithoutTime), false, "resolved without resolved_at");

const openWithTime = clone(alertsOk);
openWithTime.items.find(item => item.status === "open").resolved_at = "2026-11-02T15:00:00Z";
assert.equal(isAlerts(openWithTime), false, "open with resolved_at");

const unknownSeverity = clone(alertsOk);
unknownSeverity.items[0].severity = "emergency";
assert.equal(isAlerts(unknownSeverity), false, "unknown severity");

const shortRetention = clone(logsOk);
shortRetention.retention.days = 30;
assert.equal(isLogs(shortRetention), false, "retention is a contract constant");

const unknownLevel = clone(logsOk);
unknownLevel.items[0].level = "trace";
assert.equal(isLogs(unknownLevel), false, "unknown level");

const unredacted = clone(logsOk);
unredacted.redaction = "none";
assert.equal(isLogs(unredacted), false, "redaction must be applied");

const unknownChannel = clone(deliveryOk);
unknownChannel.channel.status = { status: "unknown", reason: "read_failed", observed_at: null };
assert.ok(isAlertDelivery(unknownChannel), "an unreadable channel is a valid unknown");
const badOutcome = clone(deliveryOk);
badOutcome.last_delivery.outcome = "skipped";
assert.equal(isAlertDelivery(badOutcome), false, "delivery outcome enum");

// 3. Ordering and counts: open before resolved, critical before warning, newest first.
const ordered = sortAlerts(alertsOk.items);
assert.deepEqual(ordered.map(item => item.status), ["open", "open", "open", "resolved", "resolved"]);
assert.deepEqual(ordered.slice(0, 3).map(item => item.severity), ["critical", "warning", "warning"]);
assert.notEqual(sortAlerts(alertsOk.items), alertsOk.items, "sort never mutates the response");

const counts = filterCounts(alertsOk.items);
assert.deepEqual(counts, { all: 5, critical: 1, warning: 2, info: 2 });
// The headline uses the response counts, so a partial read cannot overstate what is open.
assert.equal(alertsDegraded.counts.open, 1);
assert.equal(filterCounts(alertsDegraded.items).all, 1);

// 4. Time rendering: resolved shows its resolution, a single sighting shows one clock.
const resolved = alertsOk.items.find(item => item.status === "resolved");
assert.deepEqual(alertWhen(resolved), { kind: "resolved", first: "06:00", last: "06:00" });
const ranged = alertsOk.items.find(item => item.id === "alert_demo_0005");
assert.deepEqual(alertWhen(ranged), { kind: "range", first: "14:26", last: "14:31" });

// 5. Logs model: runs and drift come from the ribbon tape, levels from the tail.
assert.deepEqual(runSummary(ribbonOk.tape), { runs: 4, drift: 1 });
assert.deepEqual(runSummary([]), { runs: 0, drift: 0 });
assert.deepEqual(levelCounts(logsOk.items), { all: 10, error: 1, warn: 2, info: 6, debug: 1 });
assert.equal(tapeStateKey({ state: "done", outcome: "drift" }), "tape.outcome.drift");
assert.equal(tapeStateKey({ state: "scheduled", outcome: null }), "tape.state.scheduled");

// 6. Alerts and logs have no backend route: not connected, never fixtures in live mode; delivery reads the #1108 sender-log route.
assert.equal(DESK_SOURCES.alerts, "not_connected");
assert.equal(DESK_SOURCES.alertDelivery, "live");
assert.equal(DESK_SOURCES.logs, "not_connected");

// 7. The desk is one page: runs and notifications are one of its areas, and there is no page stub.
const app = source("DeskApp.tsx");
assert.doesNotMatch(app, /AlertsPage/, "alerts are not a page of their own");
assert.doesNotMatch(app, /LogsPage/, "logs are not a page of their own");
assert.doesNotMatch(app, /PageStub/, "there is no page stub any more");


// 8. Rendering rules of the activity area: text is text, nothing writes, unknown counts never print as
// zero, and it keeps the next-run clock in the console zone.
const activity = source("home/Activity.tsx");
assert.doesNotMatch(activity, /dangerouslySetInnerHTML/, "text is never injected as HTML");
assert.match(activity, /\{event\.text\}/, "the activity text is rendered as text");
assert.doesNotMatch(activity, /postJson|fetch\(|XMLHttpRequest/, "the activity area never writes");
assert.doesNotMatch(activity, /(count|runs|targets|done|expected) \?\? 0/, "no zero default for an unknown count");
{
  const { createRequire } = await import("node:module");
  const { join } = await import("node:path");
  const frontend = new URL("../web/strategy-switch-console/frontend/", import.meta.url).pathname;
  const require = createRequire(join(frontend, "package.json"));
  const h = require("react").createElement;
  const render = element => require("react-dom/server").renderToStaticMarkup(element);
  const compiled = require("esbuild").buildSync({
    stdin: { resolveDir: join(frontend, "src"), loader: "tsx", contents: `export { Activity } from "./desk/home/Activity";` },
    bundle: true, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent", loader: { ".css": "empty" },
    external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"], write: false,
  }).outputFiles[0].text;
  const mod = { exports: {} };
  new Function("require", "module", "exports", compiled)(require, mod, mod.exports);
  const { Activity } = mod.exports;
  const ribbonGolden = JSON.parse(readFileSync(new URL("./fixtures/desk/n1-ribbon.ok.json", import.meta.url), "utf8"));
  const cover = (state, included, total, reasons = []) => ({ state, included, total, reasons });
  const read = (status, due_at = "2030-01-08T19:30:00Z", extra = {}) => ({ status, value: { target_id: "firstrade/target1", kind: "scheduled_run", due_at },
    observed_at: "2030-01-08T14:30:00Z", coverage: status === "partial" ? cover("partial", 1, 2, ["coverage_incomplete"]) : cover("complete", 2, 2), ...extra });
  const view = (next_run, timeZone, extra = {}) => render(h(Activity, {
    t: deskTranslate, ribbon: { ...structuredClone(ribbonGolden), next_run }, totals: null, book: [], delivery: null, report: null, hidden: false, sample: false,
    nowIso: "2030-01-08T14:30:00Z", timeZone, ...extra,
  }));
  {
    const unknown = "Unknown";
    const ny = view(read("known"), "America/New_York");
    assert.ok(ny.includes("14:30"), `next run is shown in the console zone (19:30Z is 14:30 in New York)`);
    assert.equal(ny.includes("19:30"), false, `no UTC clock when a zone is set`);
    const utc = view(read("known"), "UTC");
    assert.ok(utc.includes("19:30"), `UTC zone shows the UTC clock`);
    assert.ok(view(read("stale", "2030-01-08T19:30:00Z", { age_seconds: 7200 }), "America/New_York").includes("14:30"), `a stale next run keeps its time`);
    // A partial candidate is never presented as the next run; a null value never proves that no run is due.
    const partial = view(read("partial"), "America/New_York");
    assert.equal(partial.includes("14:30"), false, `a partial candidate is not the next run`);
    assert.ok(partial.includes(unknown), `partial next run reads as unknown`);
    assert.ok(view({ status: "unknown", reason: "coverage_incomplete", observed_at: null, coverage: cover("unavailable", 0, null, ["coverage_incomplete"]) }, "UTC").includes(unknown));
    // The due boundary matches the top bar: just before is shown, at or after is unknown.
    for (const status of ["known", "stale"]) {
      const extra = status === "stale" ? { age_seconds: 7200 } : {};
      const due = "2030-01-08T19:30:00Z";
      assert.ok(view(read(status, due, extra), "UTC", { nowIso: "2030-01-08T19:29:59Z" }).includes("19:30"), `${status} run one second before due is shown`);
      for (const nowIso of ["2030-01-08T19:30:00Z", "2030-01-08T19:30:01Z"]) {
        const past = view(read(status, due, extra), "UTC", { nowIso });
        assert.equal(past.includes("19:30"), false, `${status} run at or after due is not listed (${nowIso})`);
        const field = past.match(/<dt>Next run<\/dt><dd>(.*?)<\/dd>/)?.[1];
        assert.equal(field, unknown, `the next-run field of a ${status} run at or after due reads as unknown`);
      }
    }
    // The days merge runs and the last notification, then keep the ten newest by parsed instant:
    // 12.500Z is later than 12Z, so it is not cut by a string compare.
    {
      const entry = (id, at) => ({ id, at, target_id: `x/${id}`, label: `run-${id}`, kind: "runtime_run", outcome: "no_op", outcome_detail: null, state: "done", source_business_date: "2030-01-08", source_timezone: "UTC" });
      const ribbon = { ...structuredClone(ribbonGolden), next_run: read("known"), tape: { status: "known", observed_at: "2030-01-08T14:40:00Z", coverage: cover("complete", 1, 1),
        value: [entry("whole", "2030-01-08T14:31:12Z"), entry("fine", "2030-01-08T14:31:12.500Z"), ...[1, 2, 3, 4, 5, 6, 7, 8].map(n => entry(`n${n}`, `2030-01-08T14:32:0${n}Z`))] } };
      const delivery = { channel: { name: "Demo" }, last_delivery: { at: "2030-01-08T14:35:00Z", outcome: "ok", recipients: 1 }, digest: null };
      const feed = view(read("known"), "UTC", { ribbon, delivery, nowIso: "2030-01-08T15:00:00Z" });
      const rows = feed.match(/<p>[^<]*<small>.*?<\/p>/g);
      assert.equal(rows.length, 10);
      assert.ok(rows[0].includes("Demo: notification sent"), "newest first");
      assert.ok(rows[9].includes("run-fine"), "the later fractional-second run is kept");
      assert.equal(feed.includes("run-whole"), false, "the earlier whole-second run is the one cut");
    }
    // Across midnight the date is part of the label (zone-local date).
    const dated = view(read("known", "2030-01-09T03:30:00Z"), "America/New_York");
    assert.ok(dated.includes("Jan 8, 22:30"), `the zone-local date is shown`);
    // An unknown drift count is unknown, never "none".
    const totals = { config_drift: { status: "known", value: { count: null, target_ids: null }, observed_at: "2030-01-08T14:30:00Z", coverage: cover("complete", 1, 1) }, runs_today: { status: "unknown" } };
    assert.equal(view(read("known"), "UTC", { totals }).includes("None<"), false, `unknown drift count is not "none"`);
    assert.ok(view(read("known"), "UTC", { totals: { ...totals, config_drift: { ...totals.config_drift, value: { count: 0, target_ids: [] } } } }).includes("None<"), "a read zero is none");
  }
}

console.log("console_desk_phase8_validation: PASS (alerts + logs guards, models, routes; synthetic only)");
