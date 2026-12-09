import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const CONSOLE_DIR = path.join(ROOT, "web/strategy-switch-console");
const DEPCRUISE_BIN = path.join(CONSOLE_DIR, "frontend/node_modules/.bin/depcruise");
const KNIP_BIN = path.join(CONSOLE_DIR, "frontend/node_modules/.bin/knip");

const CANARY_DEP = path.join(CONSOLE_DIR, "frontend/src/__canary_boundary_violation.ts");
const CANARY_BRIDGE = path.join(CONSOLE_DIR, "__canary_bridge.js");
const CANARY_APP = path.join(CONSOLE_DIR, "application/__canary_server_module.js");
const CANARY_SCRIPT = path.join(CONSOLE_DIR, "__canary_node_script.mjs");
const CANARY_ROOT_SCRIPT = path.join(ROOT, "scripts/__canary_root_script.mjs");
const CANARY_DEAD = path.join(CONSOLE_DIR, "frontend/src/__canary_unused_file.ts");
const LEAF_FILE = path.join(CONSOLE_DIR, "application/runtime_instances/account_management_text.js");

function runDepcruise() {
  const res = spawnSync(
    DEPCRUISE_BIN,
    ["--config", ".dependency-cruiser.cjs", "web/strategy-switch-console"],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  if (res.error) throw res.error;
  return { status: res.status ?? 1, output: `${res.stdout || ""}${res.stderr || ""}` };
}

function runKnip() {
  const res = spawnSync(
    KNIP_BIN,
    ["--config", "knip.json", "--include", "files", "--no-progress"],
    { cwd: CONSOLE_DIR, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  if (res.error) throw res.error;
  return { status: res.status ?? 1, output: `${res.stdout || ""}${res.stderr || ""}` };
}

let createdScriptsDir = false;

function cleanCanaries() {
  for (const file of [CANARY_DEP, CANARY_BRIDGE, CANARY_APP, CANARY_SCRIPT, CANARY_ROOT_SCRIPT, CANARY_DEAD]) {
    rmSync(file, { force: true });
  }
  if (createdScriptsDir) {
    try {
      rmdirSync(path.dirname(CANARY_ROOT_SCRIPT));
    } catch {}
    createdScriptsDir = false;
  }
}

const originalLeaf = readFileSync(LEAF_FILE, "utf8");

function restoreAll() {
  cleanCanaries();
  writeFileSync(LEAF_FILE, originalLeaf, "utf8");
  assert.equal(readFileSync(LEAF_FILE, "utf8"), originalLeaf, "LEAF_FILE restoration failed");
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    restoreAll();
    process.exit(1);
  });
}

try {
  // 1. Direct frontend -> worker.js and frontend -> console + repo-root node scripts.
  writeFileSync(CANARY_SCRIPT, "export const canaryScript = 1;\n", "utf8");
  const scriptsDir = path.dirname(CANARY_ROOT_SCRIPT);
  if (!existsSync(scriptsDir)) {
    mkdirSync(scriptsDir, { recursive: true });
    createdScriptsDir = true;
  }
  writeFileSync(CANARY_ROOT_SCRIPT, "export const canaryRootScript = 1;\n", "utf8");
  writeFileSync(
    CANARY_DEP,
    'export { default } from "../../worker.js";\nexport * from "../../__canary_node_script.mjs";\nexport * from "../../../../scripts/__canary_root_script.mjs";\n',
    "utf8",
  );
  const directRes = runDepcruise();
  cleanCanaries();
  assert.notEqual(directRes.status, 0, "expected depcruise failure for direct canary");
  assert.match(directRes.output, /frontend-no-worker-server(?!-transitive)/);
  assert.match(directRes.output, /frontend-no-node-scripts(?!-transitive)/);
  assert.match(directRes.output, /__canary_root_script\.mjs/);

  // 2. Transitive frontend -> plain root .js -> application/ server module + node script violation.
  writeFileSync(CANARY_APP, "export const canaryServerValue = 1;\n", "utf8");
  writeFileSync(CANARY_SCRIPT, "export const canaryScript = 1;\n", "utf8");
  writeFileSync(
    CANARY_BRIDGE,
    'export * from "./application/__canary_server_module.js";\nexport * from "./__canary_node_script.mjs";\n',
    "utf8",
  );
  writeFileSync(CANARY_DEP, 'export * from "../../__canary_bridge.js";\n', "utf8");
  const transitiveRes = runDepcruise();
  cleanCanaries();
  assert.notEqual(transitiveRes.status, 0, "expected depcruise failure for transitive canary");
  assert.match(transitiveRes.output, /frontend-no-worker-server-transitive/);
  assert.match(transitiveRes.output, /frontend-no-node-scripts-transitive/);

  // 3. Shared copy table leaf-only exemption + application -> worker.js violation.
  writeFileSync(LEAF_FILE, `${originalLeaf}\nimport "../../worker.js";\n`, "utf8");
  const leafRes = runDepcruise();
  writeFileSync(LEAF_FILE, originalLeaf, "utf8");
  assert.notEqual(leafRes.status, 0, "expected depcruise failure for leaf-only canary");
  assert.match(leafRes.output, /shared-copy-table-leaf-only/);
  assert.match(leafRes.output, /application-no-worker-entrypoint/);

  // 4. knip unused-file detection.
  writeFileSync(CANARY_DEAD, "export const canaryUnused = 1;\n", "utf8");
  const knipRes = runKnip();
  cleanCanaries();
  assert.notEqual(knipRes.status, 0, "expected knip failure for unused-file canary");
  assert.match(knipRes.output, /__canary_unused_file\.ts/);

  console.log("js_architecture_guardrails_validation: OK");
} finally {
  restoreAll();
}
