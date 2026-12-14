import test from "node:test";
import assert from "node:assert/strict";
import { buildReport } from "./diagnose-repo-config.mjs";

test("buildReport validates timezone and redacts URLs to shape metadata", () => {
  const consoleUrl = "https://console.example.test/status";
  const syncUrl = "https://sync.example.test/api/benchmark?k=sample";
  const report = buildReport({
    CONSOLE_TIME_ZONE: "Asia/Shanghai",
    STRATEGY_SWITCH_CONSOLE_URL: consoleUrl,
    MARKET_BENCHMARK_SYNC_URL: syncUrl,
  });
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes("console.example.test"), false);
  assert.equal(serialized.includes("sync.example.test"), false);
  assert.deepEqual(report.console_time_zone, { configured: true, value: "Asia/Shanghai" });
  assert.deepEqual(report.strategy_switch_console_url, {
    configured: true,
    valid_https_url: true,
    has_path: true,
  });
  assert.deepEqual(report.market_benchmark_sync_url, {
    configured: true,
    valid_https_url: true,
    has_path: true,
  });
});

test("buildReport handles unset and invalid values safely", () => {
  const report = buildReport({
    CONSOLE_TIME_ZONE: "invalid value with spaces",
    STRATEGY_SWITCH_CONSOLE_URL: "http://plain.example.test",
    MARKET_BENCHMARK_SYNC_URL: "not-a-url",
  });
  assert.deepEqual(report.console_time_zone, { configured: true, value: "[redacted]" });
  assert.deepEqual(report.strategy_switch_console_url, {
    configured: true,
    valid_https_url: false,
    has_path: false,
  });
  assert.deepEqual(report.market_benchmark_sync_url, {
    configured: true,
    valid_https_url: false,
    has_path: false,
  });
});
