// Desk (Meridian) phase 8: the alerts and logs pages, checked against the §3.17–§3.19
// schemas, their guards, the pure models behind the filters, and the source text of the
// two page components. Synthetic fixtures only; nothing here reads a real account.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { alertWhen, filterCounts, sortAlerts } from "../web/strategy-switch-console/frontend/src/desk/alerts/model.ts";
import { levelCounts, runSummary, tapeStateKey } from "../web/strategy-switch-console/frontend/src/desk/logs/model.ts";
import {
  isAlertDelivery, isAlerts, isLogs,
} from "../web/strategy-switch-console/frontend/src/desk/api/guards.ts";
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
assert.deepEqual(runSummary(ribbonOk.tape), { runs: 5, drift: 1 });
assert.deepEqual(runSummary([]), { runs: 0, drift: 0 });
assert.deepEqual(levelCounts(logsOk.items), { all: 11, error: 1, warn: 2, info: 7, debug: 1 });
assert.equal(tapeStateKey({ state: "done", outcome: "drift" }), "tape.outcome.drift");
assert.equal(tapeStateKey({ state: "scheduled", outcome: null }), "tape.state.scheduled");

// 6. Alerts and logs have no backend route: not connected, never fixtures in live mode; delivery reads the #1108 sender-log route.
assert.equal(DESK_SOURCES.alerts, "not_connected");
assert.equal(DESK_SOURCES.alertDelivery, "live");
assert.equal(DESK_SOURCES.logs, "not_connected");

// 7. The desk is one page: alerts and logs are drawers, and there is no page stub.
const app = source("DeskApp.tsx");
assert.doesNotMatch(app, /AlertsPage/, "alerts are a drawer, not a page");
assert.doesNotMatch(app, /LogsPage/, "logs feed the run drawer, not a page");
assert.doesNotMatch(app, /PageStub/, "there is no page stub any more");


// 8. Rendering rules on the drawers that replaced the pages: log text is text, nothing writes,
// unknown counts never print as zero, and the run drawer keeps the next-run clock in the console zone.
const drawers = source("home/Drawers.tsx");
assert.doesNotMatch(drawers, /dangerouslySetInnerHTML/, "log text is never injected as HTML");
assert.match(drawers, /\{item\.text\}/, "the activity text is rendered as text");
assert.doesNotMatch(drawers, /postJson|fetch\(|XMLHttpRequest/, "the drawers never write");
assert.doesNotMatch(drawers, /\?\? 0/, "no zero default for an unknown count");
{
  const { createRequire } = await import("node:module");
  const { join } = await import("node:path");
  const frontend = new URL("../web/strategy-switch-console/frontend/", import.meta.url).pathname;
  const require = createRequire(join(frontend, "package.json"));
  const h = require("react").createElement;
  const render = element => require("react-dom/server").renderToStaticMarkup(element);
  const compiled = require("esbuild").buildSync({
    stdin: { resolveDir: join(frontend, "src"), loader: "tsx", contents: `export { RunDrawer } from "./desk/home/Drawers";` },
    bundle: true, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent", loader: { ".css": "empty" },
    external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"], write: false,
  }).outputFiles[0].text;
  const mod = { exports: {} };
  new Function("require", "module", "exports", compiled)(require, mod, mod.exports);
  const { RunDrawer } = mod.exports;
  const ribbonGolden = JSON.parse(readFileSync(new URL("./fixtures/desk/n1-ribbon.ok.json", import.meta.url), "utf8"));
  const cover = (state, included, total, reasons = []) => ({ state, included, total, reasons });
  const read = (status, due_at = "2030-01-08T19:30:00Z", extra = {}) => ({ status, value: { target_id: "firstrade/target1", kind: "scheduled_run", due_at },
    observed_at: "2030-01-08T14:30:00Z", coverage: status === "partial" ? cover("partial", 1, 2, ["coverage_incomplete"]) : cover("complete", 2, 2), ...extra });
  const view = (next_run, language, timeZone, extra = {}) => render(h(RunDrawer, {
    open: true, ribbon: { ...structuredClone(ribbonGolden), next_run }, totals: null, accounts: [], alerts: null, logs: null,
    nowIso: "2030-01-08T14:30:00Z", language, timeZone, onClose() {}, ...extra,
  }));
  for (const language of ["zh", "en"]) {
    const unknown = language === "zh" ? "未知" : "Unknown";
    const ny = view(read("known"), language, "America/New_York");
    assert.ok(ny.includes("14:30"), `${language}: next run is shown in the console zone (19:30Z is 14:30 in New York)`);
    assert.equal(ny.includes("19:30"), false, `${language}: no UTC clock when a zone is set`);
    const utc = view(read("known"), language, "UTC");
    assert.ok(utc.includes("19:30"), `${language}: UTC zone shows the UTC clock`);
    assert.ok(view(read("stale", "2030-01-08T19:30:00Z", { age_seconds: 7200 }), language, "America/New_York").includes("14:30"), `${language}: a stale next run keeps its time`);
    // A partial candidate is never presented as the next run; a null value never proves that no run is due.
    const partial = view(read("partial"), language, "America/New_York");
    assert.equal(partial.includes("14:30"), false, `${language}: a partial candidate is not the next run`);
    assert.ok(partial.includes(unknown), `${language}: partial next run reads as unknown`);
    assert.ok(view({ status: "unknown", reason: "coverage_incomplete", observed_at: null, coverage: cover("unavailable", 0, null, ["coverage_incomplete"]) }, language, "UTC").includes(unknown));
    // The due boundary matches the top bar: just before is shown, at or after is unknown.
    for (const status of ["known", "stale"]) {
      const extra = status === "stale" ? { age_seconds: 7200 } : {};
      const due = "2030-01-08T19:30:00Z";
      assert.ok(view(read(status, due, extra), language, "UTC", { nowIso: "2030-01-08T19:29:59Z" }).includes("19:30"), `${language}: ${status} run one second before due is shown`);
      for (const nowIso of ["2030-01-08T19:30:00Z", "2030-01-08T19:30:01Z"]) {
        const past = view(read(status, due, extra), language, "UTC", { nowIso });
        assert.equal(past.includes("19:30"), false, `${language}: ${status} run at or after due is not listed (${nowIso})`);
        const field = past.match(/<dt>(?:下次运行|Next run)<\/dt><dd>(.*?)<\/dd>/)?.[1];
        assert.equal(field, unknown, `${language}: the next-run field of a ${status} run at or after due reads as unknown`);
      }
    }
    // The activity feed merges the full lists first, then keeps the six newest: five newer logs beat older alerts.
    {
      const logs = { items: [1, 2, 3, 4, 5].map(n => ({ id: `l${n}`, at: `2030-01-08T1${n}:00:00Z`, level: "info", source: "x", run_id: "r", message: `log-line-${n}` })) };
      const alerts = { items: [["a1", "09:00"], ["a2", "08:00"], ["a3", "07:00"]].map(([id, hm]) => ({ id, last_seen_at: `2030-01-08T${hm}:00Z`, title: `alert-${id}`, severity: "warning" })) };
      const feed = view(read("known"), language, "UTC", { logs, alerts });
      for (const n of [1, 2, 3, 4, 5]) assert.ok(feed.includes(`log-line-${n}`), `${language}: newer log ${n} is listed`);
      assert.ok(feed.includes("alert-a1"), `${language}: the newest alert fills the sixth slot`);
      assert.equal(feed.includes("alert-a2") || feed.includes("alert-a3"), false, `${language}: older alerts beyond six are cut after sorting`);
      assert.equal((feed.match(/<li>/g) ?? []).length, 6, `${language}: six rows`);
    }
    // Same-second ordering uses the parsed instant: 12.500Z is later than 12Z, so it is not cut by a string compare.
    {
      const logs = { items: [
        ...[1, 2, 3, 4, 5].map(n => ({ id: `n${n}`, at: `2030-01-08T14:32:0${n}Z`, level: "info", source: "x", run_id: "r", message: `newer-log-${n}` })),
        { id: "fine", at: "2030-01-08T14:31:12.500Z", level: "info", source: "x", run_id: "r", message: "fractional-log" },
      ] };
      const alerts = { items: [{ id: "whole", last_seen_at: "2030-01-08T14:31:12Z", title: "whole-second-alert", severity: "warning" }] };
      const feed = view(read("known"), language, "UTC", { logs, alerts });
      assert.ok(feed.includes("fractional-log"), `${language}: the later fractional-second log is kept`);
      assert.equal(feed.includes("whole-second-alert"), false, `${language}: the earlier whole-second alert is the one cut`);
    }
    // Across midnight the date is part of the label (zone-local date).
    const dated = view(read("known", "2030-01-09T03:30:00Z"), language, "America/New_York");
    assert.ok(dated.includes(language === "zh" ? "1月8日 22:30" : "Jan 8, 22:30"), `${language}: the zone-local date is shown`);
    // An unknown drift count is unknown, never "none".
    const totals = { config_drift: { status: "known", value: { count: null, target_ids: null }, observed_at: "2030-01-08T14:30:00Z", coverage: cover("complete", 1, 1) }, runs_today: { status: "unknown" } };
    assert.equal(view(read("known"), language, "UTC", { totals }).includes(language === "zh" ? "无<" : "None<"), false, `${language}: unknown drift count is not "none"`);
  }
}

console.log("console_desk_phase8_validation: PASS (alerts + logs guards, models, routes; synthetic only)");
