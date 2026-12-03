import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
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
});

test("Desk frontend/backend boundary guardrail blocks legacy page imports except explicit Flex panel", () => {
  const deskDir = path.resolve("web/strategy-switch-console/frontend/src/desk");
  const violations = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(ts|tsx)$/.test(entry.name)) {
        const rel = path.relative(deskDir, full);
        const text = fs.readFileSync(full, "utf8");
        if (/from\s+["']\.\.\/\.\.\/pages\//.test(text) && rel !== "components/FlexRotationCard.tsx") {
          violations.push(rel);
        }
      }
    }
  };
  walk(deskDir);
  assert.deepEqual(violations, []);
});
