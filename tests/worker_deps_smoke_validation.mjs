import assert from "node:assert/strict";
import { __test } from "../web/strategy-switch-console/worker.js";
import {
  buildDeskN1BaseDeps,
  digestPortfolioContextDeps,
  runtimeControlConfigDeps,
} from "../web/strategy-switch-console/worker_deps.js";

// Smoke test: invoke extracted dependency callbacks so any missing import or
// unbound helper surfaces immediately as a ReferenceError instead of failing
// silently at call time.
async function run() {
  const stubEnv = {
    SETTINGS_KV: {
      async get() { return null; },
      async put() {},
    },
  };

  const rcDeps = runtimeControlConfigDeps();
  assert.equal(typeof rcDeps.loadAccountOptions, "function");
  assert.equal(typeof rcDeps.loadRiskBindings, "function");
  const optionsRes = await rcDeps.loadAccountOptions(stubEnv);
  assert.ok(optionsRes && typeof optionsRes === "object");

  const deskDeps = __test.deskN1Deps();
  assert.equal(typeof deskDeps.managementReadback, "function");
  assert.equal(typeof deskDeps.runtimeDay, "function");
  assert.equal(typeof deskDeps.cashFlows, "function");

  let buildCalled = 0;
  const digestDeps = digestPortfolioContextDeps(() => {
    buildCalled += 1;
    return deskDeps;
  });
  await digestDeps.readLiveSnapshot(stubEnv, "2026-12-10", {});
  assert.equal(buildCalled, 1, "readLiveSnapshot must invoke injected buildDeskDeps without ReferenceError");

  const workerDigestDeps = __test.digestPortfolioContextDeps();
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    await workerDigestDeps.readLiveSnapshot(stubEnv, "2026-12-10", {});
  } finally {
    console.warn = origWarn;
  }
  assert.ok(
    !warnings.some((w) => w.includes("ReferenceError")),
    `unexpected ReferenceError warning: ${warnings.join("; ")}`,
  );

  const baseDeps = buildDeskN1BaseDeps(() => Promise.resolve({ options: [] }));
  assert.equal(typeof baseDeps.factsBindings, "function");
  console.log("worker_deps_smoke_validation: PASS");
}

await run();
