import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_WORKER_CWD = fileURLToPath(new URL("../web/strategy-switch-console", import.meta.url));

/**
 * Declarative manifest of Cloudflare Worker secrets synced during Console deploy.
 * Replaces 16 duplicated inline workflow steps with one data-driven contract.
 */
export const WORKER_SECRET_MANIFEST = [
  { name: "UX1_RESEARCH_JOB_TOKEN", gateEnv: "UX1_PREVIEW_MODE", gateEquals: "github_actions", optional: false },
  { name: "CONTROL_PLANE_SYNC_TOKEN", optional: true },
  { name: "AAB_VALIDATION_SYNC_TOKEN", optional: true },
  { name: "STRATEGY_HEALTH_SYNC_TOKEN", optional: true },
  { name: "RESEARCH_TASK_SYNC_TOKEN", optional: true },
  { name: "RESEARCH_PROMOTION_SYNC_TOKEN", optional: true },
  { name: "EXECUTION_EVIDENCE_SYNC_TOKEN", optional: true },
  { name: "RECONCILIATION_RECOVERY_SYNC_TOKEN", optional: true },
  { name: "RECONCILIATION_RECOVERY_CONTROLLER_TOKEN", optional: true },
  { name: "ACCOUNT_FACTS_SYNC_TOKEN", optional: true },
  { name: "IBKR_ACCOUNT_FACTS_SYNC_TOKEN", optional: true },
  { name: "SCHWAB_ACCOUNT_FACTS_SYNC_TOKEN", optional: true },
  { name: "FIRSTRADE_ACCOUNT_FACTS_SYNC_TOKEN", optional: true },
  { name: "BINANCE_ACCOUNT_FACTS_SYNC_TOKEN", optional: true },
  { name: "BINANCE_ACCOUNT_FACTS_BINDING_JSON", gateEnv: "BINANCE_ACCOUNT_FACTS_SYNC_TOKEN", optional: false },
  { name: "BINANCE_ACCOUNT_FACTS_HISTORY_BINDINGS_JSON", gateEnv: "BINANCE_ACCOUNT_FACTS_SYNC_TOKEN", optional: false },
  { name: "M0_RESEARCH_SYNC_TOKEN", optional: false },
];

export function selectSecretsToSync(env, manifest = WORKER_SECRET_MANIFEST) {
  const selected = [];
  for (const entry of manifest) {
    if (entry.gateEnv) {
      const gateVal = String(env?.[entry.gateEnv] || "");
      if (entry.gateEquals !== undefined ? gateVal !== entry.gateEquals : !gateVal) {
        continue;
      }
    }
    const value = String(env?.[entry.name] || "");
    if (!value) {
      if (entry.optional === false) {
        throw new Error(`missing_required_worker_secret:${entry.name}`);
      }
      continue;
    }
    selected.push({ name: entry.name, value });
  }
  return selected;
}

export function syncWorkerSecrets({
  env = process.env,
  cwd = DEFAULT_WORKER_CWD,
  config = "wrangler.toml",
  runner = spawnSync,
} = {}) {
  const secrets = selectSecretsToSync(env);
  if (!secrets.length) {
    throw new Error("no_worker_secrets_selected");
  }
  for (const { name, value } of secrets) {
    const res = runner(
      "npx",
      ["wrangler@4.106.0", "secret", "put", name, "--config", config],
      { cwd, input: value, encoding: "utf8", stdio: ["pipe", "inherit", "inherit"] },
    );
    if (res?.error) {
      throw new Error(`wrangler_secret_put_spawn_failed:${name}:${res.error.code || res.error.message}`);
    }
    if (res?.status !== 0) {
      throw new Error(`wrangler_secret_put_failed:${name}:${res?.status ?? "unknown"}`);
    }
  }
  return secrets.map(item => item.name);
}

const isDirectExecution = Boolean(
  process.argv[1]
  && pathToFileURL(fs.realpathSync(process.argv[1])).href === pathToFileURL(fs.realpathSync(fileURLToPath(import.meta.url))).href,
);
if (isDirectExecution) {
  syncWorkerSecrets();
}
