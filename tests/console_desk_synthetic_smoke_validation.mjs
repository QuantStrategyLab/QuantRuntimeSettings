// Browser smoke test: the synthetic dev server must serve a Desk home that passes the runtime guards.
// Starts web/strategy-switch-console/frontend/scripts/dev-synthetic.mjs on loopback, opens the Desk with
// Playwright and asserts: no "Cannot confirm access" card, the state in one sentence, no console errors.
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
    const head = page.locator("h1:visible");
    await head.waitFor({ state: "attached", timeout: 15_000 });
    // The ribbon read settles after the shell; wait until the freshness read left its loading state.
    await page.locator('[data-freshness]:not([data-freshness="loading"])').first().waitFor({ state: "attached", timeout: 15_000 });
    await page.waitForTimeout(1500);
    assert.ok((await head.textContent())?.trim(), `${locale}: the state is said in a sentence`);
    assert.equal(await page.locator("h1:visible").count(), 1, `${locale}: one main heading`);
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

  // The first sentence follows the worst read: "Running" only while every source says so.
  const state = page => page.locator(".mrd-head:visible").getAttribute("data-state");
  const readyPage = await openDesk(browser, "en-US", "?qa=ready");
  await readyPage.page.locator("h1:visible").waitFor({ state: "attached", timeout: 15_000 });
  await readyPage.page.waitForTimeout(1500);
  // The synthetic server has no pilot record: the rest of the page is healthy, but the freshness must not be.
  assert.equal(await readyPage.page.locator("[data-freshness]").first().getAttribute("data-freshness"), "failed", "ready without pilot records: not called fresh");
  await readyPage.page.route("**/api/desk/pilot/status", async route => {
    const { server_time } = await (await readyPage.page.request.get(new URL("/api/session", route.request().url()).href)).json();
    const at = server_time.replace(/\.\d+Z$/, "Z");
    const sample = JSON.parse(PILOT_SAMPLE.replace(/\d{4}-\d\d-\d\dT[\d:.]+(?:Z|\+00:00)/g, at));
    const services = Object.fromEntries(Object.entries(sample.services).map(([name, status]) => [name, { generated_at: at, status }]));
    await route.fulfill({ json: { ok: true, schema_version: "qsl.desk.pilot_status.v1", services, ops: null } });
  });
  await readyPage.page.getByRole("link", { name: "Stop trading", exact: true }).first().press("Enter");
  await readyPage.page.getByRole("button", { name: "Emergency stop", exact: true }).first().waitFor({ state: "visible", timeout: 15_000 });
  await readyPage.page.locator(".mrd-pilot-rare summary").first().press("Enter");
  await readyPage.page.getByRole("button", { name: "Refresh status", exact: true }).first().press("Enter");
  await readyPage.page.locator('[data-freshness="ready"]').first().waitFor({ state: "attached", timeout: 15_000 });
  assert.doesNotMatch(await readyPage.page.locator("body").innerText(), /data on this page is not current/, "ready: nothing says the data is not current");
  assert.equal(await readyPage.page.getByRole("button", { name: "Confirm", exact: true }).count(), 0, "the home view has no Confirm that only opens a drawer");
  assert.ok(await readyPage.page.getByRole("link", { name: "Review", exact: true }).count() > 0, "decisions are offered as Review");
  await readyPage.page.keyboard.press("Escape");
  await readyPage.page.locator("dialog[open]").waitFor({ state: "detached", timeout: 15_000 });
  // The drawer reports its closing a moment after it is gone; leave the page only once the address has followed.
  await readyPage.page.waitForURL(url => !url.hash.includes("focus="), { timeout: 15_000 });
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

  const calm = await openDesk(browser, "en-US", "?qa=desk-running");
  await calm.page.locator('.mrd-head[data-state="running"]').waitFor({ state: "attached", timeout: 15_000 });
  assert.equal(await calm.page.locator("h1:visible").innerText(), "Running. Nothing for you to do.");
  await calm.page.route("**/api/desk/pilot/status", route => route.fulfill({ status: 503, json: { ok: false } }));
  await calm.page.reload({ waitUntil: "load" });
  await calm.page.locator('.mrd-head[data-state="unknown"]').waitFor({ state: "attached", timeout: 15_000 });
  assert.doesNotMatch(await calm.page.locator(".mrd-head:visible").innerText(), /^Running|Nothing for you to do/, "an unread trading state is never called running");
  await calm.context.close();

  const stalePage = await openDesk(browser, "en-US", "?qa=degraded");
  await stalePage.page.locator("h1:visible").waitFor({ state: "attached", timeout: 15_000 });
  await stalePage.page.waitForTimeout(1500);
  assert.ok(!["running", "ready"].includes(await state(stalePage.page)), "degraded: the page never says that all is well next to stale data");
  assert.match(await stalePage.page.locator(".mrd-head:visible").innerText(), /data on this page is not current/, "degraded: the page says so");
  assert.ok(await stalePage.page.getByRole("button", { name: "Refresh now", exact: true }).count() > 0, "degraded: the owner is prompted to refresh");
  await stalePage.context.close();

  // Phone: the state and what to do come first, the four areas are all in view, targets are 44 px.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mobile = await phone.newPage();
  await mobile.goto(`${base}/v2/?qa=ready`, { waitUntil: "load" });
  await mobile.locator("h1:visible").waitFor({ state: "visible", timeout: 15_000 });
  await mobile.waitForTimeout(1500);
  const boxOf = async selector => await mobile.locator(selector).first().boundingBox();
  const head = await boxOf(".mrd-head"), todo = await boxOf(".mrd-todo"), result = await boxOf(".mrd-result");
  assert.ok(head && todo && result && head.y < todo.y && todo.y < result.y, "mobile: the state, then what to do, then the result");
  assert.ok(todo.y < 422, "mobile: what to do starts in the upper half of the screen");
  const areas = await mobile.locator(".mrd-areas a").all();
  assert.equal(areas.length, 4, "mobile: four areas");
  for (const link of areas) {
    const box = await link.boundingBox();
    assert.ok(box && box.height >= 44 && box.x >= 0 && box.x + box.width <= 390 && box.y + box.height < head.y, "mobile: the areas sit above the state, 44 px tall and all in view");
  }
  const review = await mobile.getByRole("link", { name: "Review", exact: true }).first().boundingBox();
  assert.ok(review && review.height >= 44, "mobile: primary buttons are at least 44 px tall");
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, "mobile: nothing overflows the page");
  await phone.close();

  // The access card must still be reachable, so the assertion above cannot pass vacuously.
  const failing = await openDesk(browser, "en-US", "?qa=session-error");
  await failing.page.getByText(ACCESS_FAILURE[0]).first().waitFor({ timeout: 15_000 });
  await failing.context.close();
  console.log("console_desk_synthetic_smoke_validation: PASS (Desk home renders against the synthetic server: first sentence, stale data, controls, mobile layout)");
} finally {
  await browser?.close();
  const exited = once(server, "exit");
  server.kill("SIGTERM");
  await exited;
}
