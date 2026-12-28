// Browser smoke test: the synthetic dev server must serve a Desk home that passes the runtime guards.
// Starts web/strategy-switch-console/frontend/scripts/dev-synthetic.mjs on loopback, opens the Desk with
// Playwright and asserts: no "Cannot confirm access" card, the overall status chip rendered, no console errors.
//
// Playwright is not a repository dependency. Install it outside the repository and point
// QSL_PLAYWRIGHT_DIR at that directory (it must contain node_modules/playwright), for example:
//   npm install --prefix "$RUNNER_TEMP/playwright" playwright@1.66.0
//   npx --prefix "$RUNNER_TEMP/playwright" playwright install --with-deps chromium
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const playwrightDir = process.env.QSL_PLAYWRIGHT_DIR;
assert.ok(playwrightDir, "QSL_PLAYWRIGHT_DIR must point at a directory with node_modules/playwright (see header)");
const { chromium } = createRequire(join(playwrightDir, "package.json"))("playwright");

const port = process.env.QSL_SMOKE_PORT || "4175";
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["web/strategy-switch-console/frontend/scripts/dev-synthetic.mjs"], {
  cwd: new URL("../", import.meta.url),
  env: { ...process.env, QSL_SYNTHETIC_PORT: port },
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
server.stdout.on("data", chunk => { output += chunk; });
server.stderr.on("data", chunk => { output += chunk; });

const PILOT_SAMPLE = readFileSync(new URL("./fixtures/pilot-status.json", import.meta.url), "utf8");
// The expected access-failure copy.
const ACCESS_FAILURE = [/Cannot confirm access/];

async function openDesk(browser, locale, query) {
  const context = await browser.newContext({ locale });
  const page = await context.newPage();
  const problems = [];
  page.on("console", message => { if (message.type() === "error") problems.push(`console: ${message.text()}`); });
  page.on("response", response => { if (response.status() >= 400) problems.push(`http ${response.status()}: ${new URL(response.url()).pathname}`); });
  page.on("pageerror", error => problems.push(`pageerror: ${error.message}`));
  page.on("requestfailed", request => problems.push(`requestfailed: ${request.url()}`));
  await page.goto(`${base}/v2/${query}`, { waitUntil: "load" });
  return { context, page, problems };
}

let browser;
try {
  const deadline = Date.now() + 20_000;
  while (!output.includes("Synthetic-only audit:")) {
    if (server.exitCode !== null || Date.now() > deadline) throw new Error(`Synthetic dev server did not start: ${output}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  browser = await chromium.launch();

  for (const locale of ["en-US"]) {
    const { context, page, problems } = await openDesk(browser, locale, "?qa=ready");
    const status = page.locator('[data-top="status"] [role="status"]');
    await status.waitFor({ state: "attached", timeout: 15_000 });
    // The ribbon read settles after the shell; wait until the freshness read left its loading state.
    await page.locator('[data-freshness]:not([data-freshness="loading"])').first().waitFor({ state: "attached", timeout: 15_000 });
    await page.waitForTimeout(1500);
    assert.ok((await status.textContent())?.trim(), `${locale}: the overall status renders text`);
    assert.equal(await page.locator("[data-locked]").count(), 0, `${locale}: the shell is not locked`);
    const body = await page.locator("body").innerText();
    for (const pattern of ACCESS_FAILURE) assert.doesNotMatch(body, pattern, `${locale}: no access-failure card`);
    assert.deepEqual(problems, [], `${locale}: no console errors or failed requests`);
    await context.close();
  }

  // The documented degraded scenario must also satisfy the guards (stale reads, no access card, no errors).
  const degraded = await openDesk(browser, "en-US", "?qa=degraded");
  await degraded.page.locator('[data-freshness]:not([data-freshness="loading"])').first().waitFor({ state: "attached", timeout: 15_000 });
  await degraded.page.waitForTimeout(1500);
  assert.doesNotMatch(await degraded.page.locator("body").innerText(), ACCESS_FAILURE[0], "degraded: no access-failure card");
  assert.deepEqual(degraded.problems, [], "degraded: no console errors or failed requests");
  await degraded.context.close();

  // The status dot follows the worst freshness read: green only when nothing on the page is stale.
  const dotTone = page => page.locator('[data-top="status"] .mrd-status-dot').getAttribute("data-tone");
  const readyPage = await openDesk(browser, "en-US", "?qa=ready");
  await readyPage.page.locator('[data-top="status"] [role="status"]').waitFor({ state: "attached", timeout: 15_000 });
  await readyPage.page.waitForTimeout(1500);
  // The synthetic server has no pilot record: the rest of the page is healthy, but the dot must not be green.
  assert.equal(await dotTone(readyPage.page), "unknown", "ready without pilot records: the dot is not green");
  assert.match(await readyPage.page.locator('[data-top="status"] [role="status"]').textContent(), /^Trading unconfirmed/);
  await readyPage.page.route("**/api/desk/pilot/status", async route => {
    const { server_time } = await (await readyPage.page.request.get(new URL("/api/session", route.request().url()).href)).json();
    const at = server_time.replace(/\.\d+Z$/, "Z");
    const sample = JSON.parse(PILOT_SAMPLE.replace(/\d{4}-\d\d-\d\dT[\d:.]+(?:Z|\+00:00)/g, at));
    const services = Object.fromEntries(Object.entries(sample.services).map(([name, status]) => [name, { generated_at: at, status }]));
    await route.fulfill({ json: { ok: true, schema_version: "qsl.desk.pilot_status.v1", services, ops: null } });
  });
  await readyPage.page.locator(".mrd-pilot-rare summary").first().press("Enter");
  await readyPage.page.getByRole("button", { name: "Refresh status", exact: true }).first().press("Enter");
  await readyPage.page.locator('[data-top="status"] .mrd-status-dot[data-tone="ok"]').waitFor({ state: "attached", timeout: 15_000 });
  assert.doesNotMatch(await readyPage.page.locator("body").innerText(), /Data is not current/, "ready: no block says its data is not current");
  assert.equal(await readyPage.page.getByRole("button", { name: "Confirm", exact: true }).count(), 0, "the home view has no Confirm that only opens a drawer");
  assert.ok(await readyPage.page.getByRole("link", { name: "Review", exact: true }).count() > 0, "decisions are offered as Review");
  // Sign out sits under Settings: visible, large enough to click and with a focus ring.
  await readyPage.page.locator('.mrd-areas a[data-area="settings"]').press("Enter");
  for (const [name, role] of [["Sign out", "button"]]) {
    const control = readyPage.page.getByRole(role, { name, exact: true }).first();
    const box = await control.boundingBox();
    assert.ok(box && box.width >= 24 && box.height >= 24, `${name} is visible, not a 1 px element`);
    await control.focus();
    const outline = await control.evaluate(node => getComputedStyle(node).outlineStyle);
    assert.notEqual(outline, "none", `${name} shows a focus ring`);
  }
  await readyPage.context.close();

  const stalePage = await openDesk(browser, "en-US", "?qa=degraded");
  await stalePage.page.locator('[data-top="status"] [role="status"]').waitFor({ state: "attached", timeout: 15_000 });
  await stalePage.page.waitForTimeout(1500);
  assert.notEqual(await dotTone(stalePage.page), "ok", "degraded: the dot is never green next to stale data");
  assert.match(await stalePage.page.locator("body").innerText(), /Data is not current/, "degraded: the stale block says so");
  assert.ok(await stalePage.page.locator("[data-refresh-prompt]").count() > 0, "degraded: the owner is prompted to refresh");
  await stalePage.context.close();

  // Phone: the total and the to-do list come first, the four areas are in thumb reach, targets are 44 px.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mobile = await phone.newPage();
  await mobile.goto(`${base}/v2/?qa=ready`, { waitUntil: "load" });
  await mobile.locator('[data-top="status"] [role="status"]').waitFor({ state: "visible", timeout: 15_000 });
  await mobile.waitForTimeout(1500);
  const boxOf = async selector => await mobile.locator(selector).first().boundingBox();
  const total = await boxOf(".mrd-total"), todo = await boxOf(".mrd-todo"), report = await boxOf(".mrd-v5report");
  assert.ok(total && todo && report && total.y < todo.y && todo.y < report.y, "mobile: total, then what to do, then the result");
  assert.ok(todo.y + todo.height <= 844, "mobile: the total and the to-do line need no scrolling");
  const areas = await mobile.locator(".mrd-areas a").all();
  assert.equal(areas.length, 4, "mobile: four areas");
  for (const link of areas) {
    const box = await link.boundingBox();
    assert.ok(box && box.height >= 44 && box.y > 700 && box.y + box.height <= 844, "mobile: the areas sit at the bottom edge, 44 px tall");
  }
  await mobile.locator(".mrd-todo summary").click();
  const review = await mobile.getByRole("link", { name: "Review", exact: true }).first().boundingBox();
  assert.ok(review && review.height >= 44, "mobile: primary buttons are at least 44 px tall");
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, "mobile: nothing overflows the page");
  await phone.close();

  // The access card must still be reachable, so the assertion above cannot pass vacuously.
  const failing = await openDesk(browser, "en-US", "?qa=session-error");
  await failing.page.getByText(ACCESS_FAILURE[0]).first().waitFor({ timeout: 15_000 });
  await failing.context.close();
  console.log("console_desk_synthetic_smoke_validation: PASS (Desk home renders against the synthetic server: status dot, stale blocks, controls, mobile layout)");
} finally {
  await browser?.close();
  const exited = once(server, "exit");
  server.kill("SIGTERM");
  await exited;
}
