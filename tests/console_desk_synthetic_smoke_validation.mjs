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

// The expected access-failure copy in both supported languages.
const ACCESS_FAILURE = [/Cannot confirm access/, /无法确认访问权限/];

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

  for (const locale of ["en-US", "zh-CN"]) {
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

  // The access card must still be reachable, so the assertion above cannot pass vacuously.
  const failing = await openDesk(browser, "en-US", "?qa=session-error");
  await failing.page.getByText(ACCESS_FAILURE[0]).first().waitFor({ timeout: 15_000 });
  await failing.context.close();
  console.log("console_desk_synthetic_smoke_validation: PASS (Desk home renders against the synthetic server in en and zh)");
} finally {
  await browser?.close();
  const exited = once(server, "exit");
  server.kill("SIGTERM");
  await exited;
}
