import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { selectSecretsToSync, syncWorkerSecrets, WORKER_SECRET_MANIFEST } from "../scripts/sync-worker-secrets.mjs";

test("selectSecretsToSync enforces required secrets and conditional gates", () => {
  assert.throws(
    () => selectSecretsToSync({}),
    /missing_required_worker_secret:M0_RESEARCH_SYNC_TOKEN/,
  );

  const selected = selectSecretsToSync({
    M0_RESEARCH_SYNC_TOKEN: "m0-tok",
    UX1_PREVIEW_MODE: "github_actions",
    UX1_RESEARCH_JOB_TOKEN: "ux1-tok",
    BINANCE_ACCOUNT_FACTS_SYNC_TOKEN: "bn-tok",
    BINANCE_ACCOUNT_FACTS_BINDING_JSON: "{\"ok\":true}",
    BINANCE_ACCOUNT_FACTS_HISTORY_BINDINGS_JSON: "[]",
    IBKR_ACCOUNT_FACTS_SYNC_TOKEN: "ib-tok",
  });
  assert.deepEqual(
    selected.map(item => item.name),
    [
      "UX1_RESEARCH_JOB_TOKEN",
      "IBKR_ACCOUNT_FACTS_SYNC_TOKEN",
      "BINANCE_ACCOUNT_FACTS_SYNC_TOKEN",
      "BINANCE_ACCOUNT_FACTS_BINDING_JSON",
      "BINANCE_ACCOUNT_FACTS_HISTORY_BINDINGS_JSON",
      "M0_RESEARCH_SYNC_TOKEN",
    ],
  );
  assert.throws(
    () => selectSecretsToSync({ M0_RESEARCH_SYNC_TOKEN: "m0-tok", BINANCE_ACCOUNT_FACTS_SYNC_TOKEN: "bn-tok" }),
    /missing_required_worker_secret:BINANCE_ACCOUNT_FACTS_BINDING_JSON/,
  );
  assert.equal(WORKER_SECRET_MANIFEST.length, 17);
});

test("syncWorkerSecrets pipes secret values via stdin without leaking into CLI args", () => {
  const calls = [];
  const synced = syncWorkerSecrets({
    env: { M0_RESEARCH_SYNC_TOKEN: "secret-val" },
    runner: (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { status: 0 };
    },
  });
  assert.deepEqual(synced, ["M0_RESEARCH_SYNC_TOKEN"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, "npx");
  assert.equal(calls[0].args.includes("secret-val"), false);
  assert.equal(calls[0].opts.input, "secret-val");

  assert.throws(
    () => syncWorkerSecrets({
      env: { M0_RESEARCH_SYNC_TOKEN: "secret-val" },
      runner: () => ({ status: null, error: Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }) }),
    }),
    /wrangler_secret_put_spawn_failed:M0_RESEARCH_SYNC_TOKEN:ENOENT/,
  );
});

test("Desk frontend/backend boundary guardrail blocks legacy page imports except explicit Flex panel", () => {
  const deskDir = fileURLToPath(new URL("../web/strategy-switch-console/frontend/src/desk", import.meta.url));
  const pagesDir = fileURLToPath(new URL("../web/strategy-switch-console/frontend/src/pages", import.meta.url));
  const specifierRe = /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)["'`]([^"'`]+)["'`]/g;
  const violations = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(ts|tsx)$/.test(entry.name)) {
        const rel = path.relative(deskDir, full);
        const text = fs.readFileSync(full, "utf8");
        for (const match of text.matchAll(specifierRe)) {
          const spec = match[1];
          if (!spec.startsWith(".")) continue;
          const resolved = path.resolve(path.dirname(full), spec);
          if ((resolved === pagesDir || resolved.startsWith(pagesDir + path.sep)) && rel !== "components/FlexRotationCard.tsx") {
            violations.push(`${rel} -> ${spec}`);
          }
        }
      }
    }
  };
  walk(deskDir);
  assert.deepEqual(violations, []);
});

test("broker_native_twr return basis is consistently supported across contract, guards, returns, and i18n", () => {
  const frontendSrc = fileURLToPath(new URL("../web/strategy-switch-console/frontend/src", import.meta.url));
  const filesToCheck = [
    "desk/contract/types.ts",
    "desk/api/guards.ts",
    "desk/api/n1.ts",
    "desk/overview/returns.ts",
    "desk/i18n/zh-CN.ts",
    "desk/i18n/en.ts",
  ];
  for (const rel of filesToCheck) {
    const content = fs.readFileSync(path.join(frontendSrc, rel), "utf8");
    assert.ok(content.includes("broker_native_twr"), `${rel} must support broker_native_twr`);
  }
});

test("Every manifest secret is wired into deploy-strategy-switch-console.yml env", () => {
  const workflowPath = fileURLToPath(new URL("../.github/workflows/deploy-strategy-switch-console.yml", import.meta.url));
  const workflow = fs.readFileSync(workflowPath, "utf8");
  assert.ok(workflow.includes("node scripts/sync-worker-secrets.mjs"), "expected sync-worker-secrets.mjs invocation");
  for (const entry of WORKER_SECRET_MANIFEST) {
    assert.match(
      workflow,
      new RegExp(`^\\s+${entry.name}:`, "m"),
      `deploy workflow env is missing manifest secret ${entry.name}`,
    );
  }
});
