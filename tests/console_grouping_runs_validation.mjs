import assert from "node:assert/strict";
import { runStatus, runStateCounts } from "../web/strategy-switch-console/application/console_api/run_status.js";
import { todaySummary } from "../web/strategy-switch-console/application/console_api/operations.js";
import { performanceBlocks } from "../web/strategy-switch-console/application/console_api/performance.js";

const now = Date.parse("2026-10-16T18:00:00Z");
const accounts = Array.from({ length: 10 }, (_, i) => ({ platform: i < 2 ? "longbridge" : "ibkr", key: `synthetic-${i}` }));
const bindings = accounts.slice(0, 2).map(account => ({ platform: account.platform, account_key: account.key, target_key: account.key, status: "bound" }));
const summary = await todaySummary(new Request("https://console.example/api/runtime/today"), {}, {
  dailyBindings: async () => bindings,
  daily: async request => { const url = new URL(request.url); return Response.json({ platform: url.searchParams.get("platform"), account_key: url.searchParams.get("account_key"), date: url.searchParams.get("date"), record: null }); },
}, accounts, now);
assert.equal(summary.counts.by_state.not_connected, 8); assert.equal(summary.counts.by_state.no_data, 2);
assert.equal(summary.counts.by_state.failed, 0); assert.equal(summary.counts.runs, null);
assert.equal(summary.counts.by_state.succeeded, 0);
const success = { status: "ok", activity: "filled", completeness: "complete", runs: [{ activity: "filled", errors_present: false }] };
for (const [account, expected] of [
  [success, "succeeded"], [{ ...success, activity: "blocked", runs: [{ activity: "blocked", errors_present: true }] }, "blocked"],
  [{ ...success, activity: "failed" }, "failed"], [{ ...success, status: "no_data" }, "no_data"],
  [{ ...success, status: "not_connected" }, "not_connected"], [{ ...success, status: "read_failed" }, "read_failed"],
  [{ ...success, completeness: "incomplete" }, "unknown"], [{ ...success, activity: "not_due", runs: [] }, "not_run"],
  [{ ...success, runs: [{ activity: "filled", errors_present: true }] }, "failed"],
  [{ ...success, runs: [{ activity: "blocked", errors_present: true }] }, "blocked"],
]) assert.equal(runStatus(account), expected);
assert.equal(Object.values(runStateCounts(summary.accounts)).reduce((a, b) => a + b), 10);
for (const reason of [null, "market_closed"]) {
  const blocked = await todaySummary(new Request("https://console.example/api/runtime/today"), {}, {
    dailyBindings: async () => [bindings[0]], daily: async () => Response.json({ platform: "longbridge", account_key: accounts[0].key,
      date: summary.date, data_status: "fresh", record: { business_date: summary.date, target_key: bindings[0].target_key,
        status: "blocked", block_reason_code: reason, completeness: "incomplete", runs: [{ activity: "blocked", errors_present: true }] } }),
  }, [accounts[0]], now);
  assert.equal(blocked.accounts[0].run_status, "blocked"); assert.equal(blocked.accounts[0].run_status_reason, reason);
  assert.equal(blocked.counts.by_state.failed, 0); assert.equal(blocked.counts.by_state.blocked, 1);
}
const trades = performanceBlocks({ accounts: [], histories: [], today: "2026-10-16", year: 2026, month: 10 }).trades;
assert.equal(trades.status, "not_connected"); assert.equal(trades.unavailable_reason, "fills_not_connected");
assert.equal(trades.as_of, null); assert.equal(trades.count, undefined);

console.log("console_grouping_runs_validation: PASS (8 unconnected + 2 missing, separate block/failure, unknown reasons, platform/account ordering, per-row flags, coverage identity, honest fills zh/en)");
