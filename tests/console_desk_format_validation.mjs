// Desk (Meridian) formatters and the English copy table. Synthetic values only.
import assert from "node:assert/strict";
import {
  formatMoney, moneyParts, formatDecimal, formatRatio, limitUsedPercent, formatAge, formatAgo,
  formatUtcHm, formatUtcHms, formatUtcDayLabel, clockOffsetMs, serverNowIso, secondsBetween,
} from "../web/strategy-switch-console/frontend/src/desk/format.ts";
import { formatZonedDay, formatZonedHm, zoneName, formatZonedTime } from "../web/strategy-switch-console/frontend/src/desk/format.ts";
import { en } from "../web/strategy-switch-console/frontend/src/desk/i18n/en.ts";
import { deskTranslate, readReasonKey } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";
import { monitorQuiet, monitorText } from "../web/strategy-switch-console/frontend/src/desk/home/pilot-reasons.ts";

// Money: exact decimal strings, grouped, no float drift, missing input is null (never "$0.00").
assert.equal(formatMoney("1189800", "USD"), "$1,189,800.00");
assert.equal(formatMoney("412380.555", "USD"), "$412,380.56", "half away from zero");
assert.equal(formatMoney("0.1", "USD", { digits: 2 }), "$0.10");
assert.equal(formatMoney("11120.00", "USD", { signed: true }), "+$11,120.00");
assert.equal(formatMoney("-1256.00", "USD", { signed: true }), "−$1,256.00");
assert.equal(formatMoney("-0.004", "USD", { signed: true }), "$0.00", "no negative zero");
assert.equal(formatMoney("1113000.00", "HKD", { digits: 0 }), "HK$1,113,000");
assert.equal(formatMoney("78070.12", "USDT"), "USDT 78,070.12");
assert.equal(formatMoney("9007199254740993.01", "USD"), "$9,007,199,254,740,993.01", "beyond float precision");
for (const bad of [null, undefined, 5, "", "1e5", "1,000", "abc", "-", "1."]) assert.equal(formatMoney(bad, "USD"), null, String(bad));
assert.equal(formatMoney("1", "usd"), null);
assert.equal(formatMoney("1", null), null);
assert.deepEqual(moneyParts("1189800.00", "USD"), { sign: "", symbol: "$", whole: "1,189,800", cents: ".00" });
assert.equal(moneyParts(null, "USD"), null);
assert.equal(formatDecimal("18200"), "18,200");
assert.equal(formatDecimal("007.5", 1), "7.5");

// Ratios: x100 by moving the point; direction has a glyph, not colour alone.
assert.deepEqual(formatRatio("0.0184"), { text: "+1.84%", direction: "up", glyph: "▲" });
assert.deepEqual(formatRatio("-0.0088"), { text: "−0.88%", direction: "down", glyph: "▼" });
assert.deepEqual(formatRatio("0"), { text: "0.00%", direction: "flat", glyph: "–" });
assert.deepEqual(formatRatio("-0.00004"), { text: "0.00%", direction: "flat", glyph: "–" }, "rounds to flat, no −0.00%");
assert.equal(formatRatio("0.964", 0, false).text, "96%");
assert.equal(formatRatio("1.5", 1).text, "+150.0%");
assert.equal(formatRatio("-0.049", 1).text, "−4.9%");
for (const bad of [null, 0.01, "", "1%", "NaN"]) assert.equal(formatRatio(bad), null, String(bad));

// Drawdown ring: share of the limit used, clamped.
assert.equal(limitUsedPercent("-0.062", "-0.15"), 41);
assert.equal(limitUsedPercent("-0.141", "-0.15"), 94);
assert.equal(limitUsedPercent("-0.3", "-0.15"), 100);
assert.equal(limitUsedPercent("0", "-0.15"), 0);
assert.equal(limitUsedPercent("-0.1", "0"), null, "no limit, no ring");
assert.equal(limitUsedPercent(null, "-0.15"), null);

// Ages; negative ages mean a bad clock and are rejected.
assert.equal(formatAge(45), "45 s");
assert.equal(formatAge(367), "6 min");
assert.equal(formatAge(11040), "3 h 04 m");
assert.equal(formatAge(183780), "2 d 03 h");
assert.equal(formatAgo(367), "6 min ago");
for (const bad of [-1, Number.NaN, Infinity, null, "60"]) assert.equal(formatAge(bad), null, String(bad));

// UTC clock and dates; non-UTC or malformed instants are rejected.
assert.equal(formatUtcHm("2026-11-02T14:26:00Z"), "14:26");
assert.equal(formatUtcHms("2026-11-02T14:32:07Z"), "14:32:07");
assert.equal(formatUtcHm("2026-11-02T14:26:00+08:00"), null);
assert.equal(formatUtcHm("yesterday"), null);
assert.equal(formatUtcDayLabel("2026-11-02T14:32:07Z"), "Mon 2 Nov");
assert.equal(formatUtcDayLabel(null), null);
const client = Date.parse("2026-11-02T14:30:07Z");
assert.equal(clockOffsetMs("2026-11-02T14:32:07Z", client), 120000);
assert.equal(clockOffsetMs("bad", client), null);
assert.equal(serverNowIso(120000, client), "2026-11-02T14:32:07Z");
assert.equal(serverNowIso(null, client), "2026-11-02T14:30:07Z");
assert.equal(secondsBetween("2026-11-02T14:26:00Z", "2026-11-02T14:32:07Z"), 367);
assert.equal(secondsBetween("2026-11-02T14:26:00Z", null), null);

assert.equal(readReasonKey("read_failed"), "read.reason.read_failed");
assert.equal(readReasonKey("brand_new_reason"), "read.reason.other", "new codes never show raw");
assert.equal(deskTranslate("states.freshness.stale", { age: "6 min" }), "Data is stale, 6 min ago");
assert.equal(deskTranslate("head.todo_many", { count: 2 }), "2 things need you.");

// Copy table: no CJK, no forbidden wording.
const LANGUAGE_NEUTRAL = new Set([
  "read.unknown_mark", "shell.brand",
]);
for (const key of Object.keys(en)) {
  assert.doesNotMatch(en[key], /[㐀-鿿]/, `en ${key}`);
  assert.ok(en[key].trim() || LANGUAGE_NEUTRAL.has(key), `empty ${key}`);
  assert.doesNotMatch(en[key], /audit|evidence|gates?/i, `wording ${key}`);
}
// "Unknown" copy must never read as stopped/zero.
{
  assert.notEqual(en["acct.stop_unconfirmed"], en["acct.stopped"]);
  assert.doesNotMatch(en["read.unknown"], /0|stopped/i);
  const counts = (counter_state, value) => ({ counter_state, missing_calls: value, failed_calls: value, alerts_today: value });
  for (const [state, reason] of [["read_failed", "The monitor could not read the call counts."],
    ["not_checked", "No call check was due."], [undefined, "The monitor did not report whether it checked calls."]]) {
    for (const value of [null, 0, 2]) {
      assert.equal(monitorQuiet(counts(state, value)), false);
      assert.equal(monitorText(counts(state, value)), `Unknown. ${reason}`);
    }
  }
  assert.equal(monitorQuiet(counts("checked", null)), false);
  assert.equal(monitorQuiet(counts("checked", 0)), true);
  assert.equal(monitorText(counts("checked", 0)), "Missing calls 0, Failed calls 0, Alerts today 0");
}
// Zoned absolute times use a short month name.
{
  const iso = "2026-11-02T19:26:00Z"; // 14:26 in New York (EST)
  assert.equal(formatZonedTime(iso, "America/New_York"), "Nov 2, 14:26");
  assert.deepEqual(["America/New_York", "UTC", "Asia/Seoul", null].map(zoneName), ["New York (ET)", "UTC", "Seoul", "New York (ET)"]);
  assert.equal(formatZonedTime(iso, "America/New_York", true), "Nov 2, 2026, 14:26");
  assert.equal(formatZonedDay(iso, "America/New_York"), "Nov 2");
  assert.equal(formatZonedHm(iso, "America/New_York"), "14:26");
}
console.log(`console_desk_format_validation: PASS (${Object.keys(en).length} keys; synthetic only)`);
