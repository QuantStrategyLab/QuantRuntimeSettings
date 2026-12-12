// Desk top bar and shell (docs/desk-n1-read-projection-contract.md): the next-run chip, the freshness
// chip, the unknown mode, the approvals pill, the screen-reader clock and the lock on the one-page
// shell. Unknown and partial reads never render as zero, "none" or "nothing to do". Fake data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { DESK_MESSAGES, deskTranslate } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";
import { formatAge, formatUtcDayLabel } from "../web/strategy-switch-console/frontend/src/desk/format.ts";

const at = "2030-01-08T15:00:00Z";
const cover = (state, included = 1, total = 1, reasons = []) => ({ state, included, total, reasons });

// Next-run chip, freshness chip, unknown mode and the lock on the one-page shell.
const barBundle = createRequire(new URL("../web/strategy-switch-console/frontend/package.json", import.meta.url));
const barH = barBundle("react").createElement;
const barRender = element => barBundle("react-dom/server").renderToStaticMarkup(element);
const barCompiled = barBundle("esbuild").buildSync({
  stdin: {
    resolveDir: new URL("../web/strategy-switch-console/frontend/src/", import.meta.url).pathname,
    loader: "tsx",
    contents: `
      export { TopBar, utcWhen } from "./desk/shell/TopBar";
      export { DeskShell } from "./desk/shell/DeskShell";
    `,
  },
  bundle: true, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent",
  loader: { ".css": "empty" },
  external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"],
  write: false,
}).outputFiles[0].text;
const barMod = { exports: {} };
new Function("require", "module", "exports", barCompiled)(barBundle, barMod, barMod.exports);
const { TopBar, utcWhen, DeskShell } = barMod.exports;
const nextRead = (status, due_at = "2030-01-08T19:30:00Z", extra = {}) => ({ status, value: { target_id: "firstrade/target1", kind: "scheduled_run", due_at },
  observed_at: at, coverage: status === "partial" ? cover("partial", 1, 2, ["coverage_incomplete"]) : cover("complete", 2, 2), ...extra });
for (const language of ["zh", "en"]) {
  const t = (key, params) => deskTranslate(language, key, params);
  const dayOf = iso => formatUtcDayLabel(iso, language);
  const target = "firstrade/target1";
  for (const theme of ["light", "dark"]) {
    const bar = { t, language, theme, gateway: { kind: "read", read: { status: "unknown", reason: "not_supported" } },
      nowIso: at, serverClock: true, mock: null, freshness: { kind: "read", data_status: "ready", age_seconds: 60 }, mode: { status: "known", value: "paper" } };
    const chip = read => barRender(barH(TopBar, { ...bar, nextRun: read }));
    const known = chip(nextRead("known"));
    assert.ok(!known.includes(t("gateway.unknown")) && !known.includes(t("nav.alert_badge_unknown")));
    assert.ok(known.includes(t("next_run.known", { time: "19:30", zone: "UTC", target })) && known.includes('data-next-run="known"'));
    const part = chip(nextRead("partial"));
    assert.ok(part.includes(t("next_run.partial", { time: "19:30", zone: "UTC", target, coverage: "1/2" })), "partial names itself");
    assert.equal(part.includes(t("next_run.known", { time: "19:30", zone: "UTC", target })), false, "partial is never the global next run");
    const old = chip(nextRead("stale", "2030-01-08T19:30:00Z", { age_seconds: 7200 }));
    assert.ok(old.includes('data-next-run="stale"') && old.includes(t("next_run.stale", { time: "19:30", zone: "UTC", target, age: "@" }).split("@")[0]));
    const past = chip(nextRead("known", "2030-01-08T14:59:00Z"));
    assert.ok(past.includes(t("next_run.unknown")) && past.includes('data-next-run="unknown"'), "a time already past is not upcoming");
    const unknownChip = chip({ status: "unknown", reason: "source_unavailable", observed_at: null, coverage: cover("unavailable", 0, null, ["source_unavailable"]) });
    assert.ok(unknownChip.includes(t("next_run.unknown")), "unknown is '?', never 'no run'");
    // When gateway & next_run are unsupported/unavailable but freshness is ready and mode is known,
    // the top-bar status pill must stay healthy ("ok") rather than raising a permanent "部分未知" false alarm.
    assert.ok(unknownChip.includes('data-tone="ok"'), "unsupported gateway/next_run does not force unknown status pill");
    assert.equal(unknownChip.includes(t("topbar.pill.unknown")), false, "no permanent partial-unknown pill on ready desk");
    assert.ok(chip({ ...nextRead("known"), value: null }).includes(t("next_run.unknown")), "a null value never proves no future run");
    assert.equal(barRender(barH(TopBar, bar)).includes("data-next-run"), false, "no chip without a ribbon read");
    const shell = lock => barRender(barH(DeskShell, { ...bar, nextRun: nextRead("known"), lock, children: null }));
    assert.ok(shell(null).includes('data-next-run="known"'), "the shell passes the read through");
    assert.equal(shell({ crumb: "access.title", chip: "access.chip.login" }).includes("data-next-run"), false, "no next run behind the lock");
  }
  // A next run on another UTC day than the viewer's carries its UTC date; coverage and stale age stay.
  const bar = { t, language, theme: "light", gateway: { kind: "read", read: { status: "unknown", reason: "not_supported" } }, serverClock: true, mock: null };
  const chipAt = (read, nowIso) => barRender(barH(TopBar, { ...bar, nowIso, nextRun: read }));
  assert.ok(chipAt(nextRead("known", "2030-01-09T00:30:00Z"), "2030-01-08T23:00:00Z").includes(t("next_run.known", { time: `${dayOf("2030-01-09T00:30:00Z")} 00:30`, zone: "UTC", target })), "a next UTC day run is dated");
  assert.ok(chipAt(nextRead("known", "2030-01-09T00:00:00Z"), "2030-01-08T23:59:59Z").includes(t("next_run.known", { time: `${dayOf("2030-01-09T00:00:00Z")} 00:00`, zone: "UTC", target })),
    "one second before UTC midnight, a midnight run is tomorrow's");
  assert.ok(chipAt(nextRead("known", "2030-01-09T00:00:01Z"), "2030-01-09T00:00:00Z").includes(t("next_run.known", { time: "00:00", zone: "UTC", target })), "at UTC midnight it is today's");
  assert.ok(chipAt(nextRead("partial", "2030-01-09T00:30:00Z"), "2030-01-08T23:00:00Z").includes(t("next_run.partial", { time: `${dayOf("2030-01-09T00:30:00Z")} 00:30`, zone: "UTC", target, coverage: "1/2" })), "partial keeps its coverage");
  assert.ok(chipAt(nextRead("stale", "2030-01-09T00:30:00Z", { age_seconds: 7200 }), "2030-01-08T23:00:00Z").includes(t("next_run.stale", { time: `${dayOf("2030-01-09T00:30:00Z")} 00:30`, zone: "UTC", target, age: formatAge(7200, language) })), "stale keeps its age");
  assert.ok(chipAt(nextRead("known", "2030-03-10T07:30:00Z"), "2030-03-10T06:59:00Z").includes(t("next_run.known", { time: "07:30", zone: "UTC", target })));
  assert.deepEqual(utcWhen("2030-01-09T00:30:00Z", "2030-01-08T23:00:00Z", language), `${dayOf("2030-01-09T00:30:00Z")} 00:30`);
  assert.equal(utcWhen("2030-01-09T00:30", "2030-01-08T23:00:00Z", language), null, "a malformed instant is not formatted");
  // The absolute time follows the console zone when one is passed (CONSOLE_TIME_ZONE), not the device or UTC.
  const zoned = barRender(barH(TopBar, { ...bar, nowIso: at, timeZone: "America/New_York", nextRun: nextRead("known") }));
  assert.ok(zoned.includes(t("next_run.known", { time: "14:30", zone: language === "zh" ? "纽约时间" : "ET", target })), "next run is shown in the console zone");
  assert.equal(zoned.includes("19:30"), false, "no UTC clock when a zone is given");

  // Unknown mode is named; a known mode never shows the unknown chip; stale freshness without an age has no placeholder.
  const modeBar = { t, language, theme: "light", gateway: { kind: "read", read: { status: "unknown", reason: "not_supported" } }, nowIso: at, serverClock: true, mock: null };
  // The screen-reader clock follows the console time zone, not raw UTC.
  {
    const clockOf = extra => barRender(barH(TopBar, { ...modeBar, nowIso: "2030-01-08T15:00:00Z", ...extra })).match(/<span class="mrd-v5sr mrd-clock">(.*?)<\/span>/)?.[1] ?? null;
    const ny = clockOf({ timeZone: "America/New_York" });
    assert.ok(ny !== null && ny.includes("10:00"), "the clock shows New York local time (15:00Z is 10:00)");
    assert.equal(ny.includes("15:00") || ny.includes("2030-01-08T"), false, "no raw UTC clock when a zone is set");
    assert.ok(clockOf({ timeZone: "UTC" })?.includes("15:00"), "UTC zone shows the UTC clock");
    assert.equal(clockOf({ timeZone: undefined }), "15:00", "with no zone the clock is UTC HH:mm, not the raw ISO string");
    const topBarSource = readFileSync(new URL("../web/strategy-switch-console/frontend/src/desk/shell/TopBar.tsx", import.meta.url), "utf8");
    for (const dead of [/\bpage\?:/, /\btheme\?:/, /\bserverClock\?:/, /data-page=/]) assert.doesNotMatch(topBarSource, dead, `TopBar has no ${dead}`);
  }
  assert.ok(barRender(barH(TopBar, { ...modeBar, mode: null })).includes(t("mode.unknown_chip")));
  assert.equal(barRender(barH(TopBar, { ...modeBar, mode: { status: "known", value: "paper" } })).includes(t("mode.unknown_chip")), false, "a known mode is not unknown");
  const staleNoAge = barRender(barH(TopBar, { ...modeBar, freshness: { kind: "read", data_status: "stale", age_seconds: null } }));
  assert.ok(staleNoAge.includes(`>${t("states.freshness.stale_no_age")}<`), "freshness chip omits placeholder age suffix");
  assert.equal(staleNoAge.includes(t("states.freshness.stale", { age: "—" })), false);
  // Approvals: unknown is the dash, never 0; a known zero shows no count; behind the lock there is no pill.
  assert.match(barRender(barH(TopBar, { ...modeBar, approvals: null })), /class="mrd-v5count" data-unknown="true">—<\/b>/, "unknown approvals show the dash");
  assert.equal(barRender(barH(TopBar, { ...modeBar, approvals: 0 })).includes("mrd-v5count"), false, "a known zero shows no count");
  assert.match(barRender(barH(TopBar, { ...modeBar, approvals: 3 })), /mrd-v5count">3</);
  const lockedBar = barRender(barH(DeskShell, { ...modeBar, approvals: null, mode: null, lock: { crumb: "access.title", chip: "access.chip.login" }, children: null }));
  assert.equal(lockedBar.includes("mrd-v5count"), false, "no approvals pill behind the lock");
  assert.equal(lockedBar.includes(t("mode.unknown_chip")), false, "no mode chip behind the lock");
  for (const key of ["overview.signals.loading", "overview.book.nav_stale", "perf.meta.window", "perf.meta.window_all", "perf.meta.first_date",
    "perf.meta.basis", "perf.meta.basis_target", "perf.bench.contained", "next_run.known", "next_run.stale", "next_run.partial", "next_run.unknown", "next_run.title"]) {
    assert.ok(DESK_MESSAGES[language][key], `missing ${language} ${key}`);
  }
  const copy = DESK_MESSAGES[language]["logs.runs.next"];
  assert.match(copy, language === "en" ? /^Earliest observed scheduled run / : /^已观测到的最早计划运行 /, `${language}: Logs next-run copy is qualified`);
}


// Source checks for wiring that has no pure export.
const app = readFileSync(new URL("../web/strategy-switch-console/frontend/src/desk/DeskApp.tsx", import.meta.url), "utf8");
assert.match(app, /useState<number \| null>\(null\)/, "the approvals count starts unknown, not 0");
assert.match(app, /timeZone=\{timeZone\}/, "the resolved console zone reaches the shell");

console.log("console_desk_topbar_validation: PASS (next-run/freshness/approvals chips, unknown mode, screen-reader clock, shell lock; fake data only)");
