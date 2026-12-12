import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { inspectIbkrAccountFactsConfiguration } from "../web/strategy-switch-console/inspect_ibkr_account_facts_configuration.mjs";
import { prepareIbkrAccountFactsBindings, rotateIbkrAccountFactsBindings } from "../web/strategy-switch-console/prepare_ibkr_account_facts_bindings.mjs";

const root = resolve(import.meta.dirname, "..");
const workflow = readFileSync(join(root, ".github/workflows/sync-schwab-account-facts-binding.yml"), "utf8");
const setupStepStart = workflow.indexOf("- name: Prepare protected Wrangler credentials");
const setupRunStart = workflow.indexOf("run: |", setupStepStart);
const syncStepAfterSetup = workflow.indexOf("\n      - name:", setupRunStart);
const setupStepEnd = syncStepAfterSetup < 0 ? workflow.length : syncStepAfterSetup;
const setupShell = workflow.slice(setupRunStart + "run: |".length, setupStepEnd)
  .replace(/^\n/, "")
  .split("\n")
  .map((line) => line.startsWith("          ") ? line.slice(10) : line)
  .join("\n");
const code = workflow.split("<<'NODE'", 2)[1].split("\n          NODE", 1)[0]
  .split("\n").map((line) => line.startsWith("          ") ? line.slice(10) : line).join("\n");
const schema = "qsl_account_facts_bindings.v1";
const primary = {
  platform: "ibkr", account_key: "primary", account_scope: "live-primary",
  target_name: "primary", service_name: "ibkr-placeholder-service",
  deployment_selector: "ibkr-placeholder-service", account_selector: "U00000001",
  target_id: "ibkr-primary", source_binding: { kind: "deployment_runtime_account", id: "a".repeat(64) },
};
const secondary = { ...primary, account_key: "secondary", target_name: "secondary",
  account_scope: "live-secondary", account_selector: "U00000002", target_id: "ibkr-secondary",
  source_binding: { kind: "deployment_runtime_account", id: "c".repeat(64) } };
const tertiary = { ...primary, account_key: "tertiary", target_name: "tertiary",
  account_scope: "live-tertiary", account_selector: "U00000003", target_id: "ibkr-tertiary",
  source_binding: { kind: "deployment_runtime_account", id: "d".repeat(64) } };
const fourth = { ...primary, account_key: "fourth", target_name: "fourth",
  account_scope: "live-fourth", account_selector: "U00000004", target_id: "ibkr-fourth",
  source_binding: { kind: "deployment_runtime_account", id: "e".repeat(64) } };
const rotation = { target_id: primary.target_id,
  previous_source_binding_id: primary.source_binding.id, next_source_binding_id: "b".repeat(64) };
const schwab = { ...primary, platform: "schwab", account_scope: "live",
  account_selector: "schwab-placeholder", target_id: "schwab-primary",
  broker_account_hash: "synthetic-placeholder-hash" };
const firstrade = { ...primary, platform: "firstrade", account_key: "ft-synthetic", account_scope: "live",
  account_selector: "default", target_id: "ft-synthetic", broker_account_id: "synthetic-native-ft",
  source_binding: {kind: "deployment_runtime_account", id: "9".repeat(64)} };
const firstradeNextBroker = "synthetic-corrected-ft";
const firstradeNextId = createHash("sha256").update(JSON.stringify({
  platform: "firstrade", service_name: firstrade.service_name,
  deployment_selector: firstrade.deployment_selector, account_scope: firstrade.account_scope,
  broker_account_id: firstradeNextBroker,
})).digest("hex");
const firstradeRotation = {
  target_id: firstrade.target_id,
  previous_source_binding_id: firstrade.source_binding.id,
  next_source_binding_id: firstradeNextId,
  next_broker_account_id: firstradeNextBroker,
};
const longbridgeSg = { platform: "longbridge", account_key: "sg", account_scope: "sg",
  target_name: "longbridge-sg-placeholder", service_name: "longbridge-service-placeholder",
  deployment_selector: "longbridge-sg-placeholder", account_selector: "sg-placeholder",
  target_id: "sg", source_binding: { kind: "deployment_scope_token_version", id: "1".repeat(64) } };
const longbridgeRotation = { target_id: "sg", previous_source_binding_id: longbridgeSg.source_binding.id,
  next_source_binding_id: "2".repeat(64) };
const longbridgePaper = { platform: "longbridge", account_key: "paper", account_scope: "paper",
  target_name: "longbridge-paper-placeholder", service_name: "longbridge-paper-service-placeholder",
  deployment_selector: "longbridge-paper-placeholder", account_selector: "paper-placeholder",
  target_id: "paper", source_binding: { kind: "deployment_scope_token_version", id: "3".repeat(64) } };
const longbridgePaperRotation = { target_id: "paper", previous_source_binding_id: longbridgePaper.source_binding.id,
  next_source_binding_id: "4".repeat(64) };
const longbridgeHk = { platform: "longbridge", account_key: "hk", account_scope: "HK",
  target_name: "longbridge-hk-placeholder", service_name: "longbridge-hk-service-placeholder",
  deployment_selector: "longbridge-hk-placeholder", account_selector: "hk-placeholder",
  target_id: "hk", source_binding: { kind: "deployment_scope_token_version", id: "6".repeat(64) } };
const longbridgeHkRotation = { target_id: "hk", previous_source_binding_id: longbridgeHk.source_binding.id,
  next_source_binding_id: "7".repeat(64) };

const optionFor = (binding) => ({
  key: binding.account_key,
  label: "synthetic option",
  target_name: binding.target_name,
  service_name: binding.service_name,
  deployment_selector: binding.deployment_selector,
  account_selector: binding.account_selector,
  account_scope: binding.account_scope,
  supported_domains: ["us_equity"],
});
const inspectionRows = [primary, secondary, tertiary];
const initializationOptions = { ibkr: [primary, secondary, tertiary, fourth].map(optionFor) };
const initializationExisting = { schema_version: schema, bindings: [primary, schwab] };
const initializationRequests = [secondary, tertiary, fourth].map((binding) => ({
  account_scope: binding.account_scope,
  account_selector: binding.account_selector,
  service_name: binding.service_name,
  deployment_selector: binding.deployment_selector,
  target_id: binding.target_id,
  source_binding: binding.source_binding,
}));
const initializationPreview = prepareIbkrAccountFactsBindings(
  initializationOptions, initializationExisting, initializationRequests,
);
assert.equal(initializationPreview.ok, true);
assert.equal(initializationPreview.status, "preview");
assert.deepEqual(initializationPreview.counts, {
  request_count: 3, matched_target_count: 3, existing_binding_count: 2, added_count: 3,
});
assert.deepEqual(initializationPreview.proposed.bindings.slice(0, 2), [primary, schwab]);
assert.deepEqual(initializationPreview.proposed.bindings.slice(2).map((item) => item.account_key), [
  "secondary", "tertiary", "fourth",
]);
assert.doesNotMatch(JSON.stringify({
  ok: initializationPreview.ok, reason: initializationPreview.reason,
  status: initializationPreview.status, counts: initializationPreview.counts,
}), /U0000000[1-4]|ibkr-(primary|secondary|tertiary|fourth)|[a-e]{64}/);
const missingInitializationIdentity = structuredClone(initializationOptions);
delete missingInitializationIdentity.ibkr[1].service_name;
assert.equal(prepareIbkrAccountFactsBindings(
  missingInitializationIdentity, initializationExisting, initializationRequests,
).reason, "target_match_invalid");
const duplicateInitializationIdentity = structuredClone(initializationOptions);
duplicateInitializationIdentity.ibkr.push({ ...duplicateInitializationIdentity.ibkr[3] });
assert.equal(prepareIbkrAccountFactsBindings(
  duplicateInitializationIdentity, initializationExisting, initializationRequests,
).reason, "target_match_invalid");
const conflictingInitializationExisting = {
  schema_version: schema,
  bindings: [primary, schwab, { ...secondary, target_id: "other-target" }],
};
assert.equal(prepareIbkrAccountFactsBindings(
  initializationOptions, conflictingInitializationExisting, initializationRequests,
).reason, "existing_binding_conflict");
assert.equal(prepareIbkrAccountFactsBindings(
  initializationOptions,
  { schema_version: schema, bindings: [primary, schwab, { ...secondary, account_key: "historic", target_id: "other-target" }] },
  initializationRequests,
).reason, "existing_binding_conflict");
assert.equal(prepareIbkrAccountFactsBindings(
  initializationOptions,
  { schema_version: schema, bindings: [primary, schwab, {
    ...secondary, account_key: "historic",
    source_binding: { ...secondary.source_binding, id: "f".repeat(64) },
  }] },
  initializationRequests,
).reason, "existing_binding_conflict");
const duplicateRequestedSelectorOptions = structuredClone(initializationOptions);
duplicateRequestedSelectorOptions.ibkr[3].account_selector = "U00000003";
const duplicateRequestedSelectorRequests = initializationRequests.map((item) => ({ ...item }));
duplicateRequestedSelectorRequests[2].account_selector = "U00000003";
assert.equal(prepareIbkrAccountFactsBindings(
  duplicateRequestedSelectorOptions, initializationExisting, duplicateRequestedSelectorRequests,
).reason, "existing_binding_conflict");
const existingSelectorConflict = {
  schema_version: schema,
  bindings: [primary, schwab, {
    ...secondary, account_key: "historic", target_id: "other-target",
    source_binding: { ...secondary.source_binding, id: "f".repeat(64) },
  }],
};
assert.equal(prepareIbkrAccountFactsBindings(
  initializationOptions, existingSelectorConflict, initializationRequests,
).reason, "existing_binding_conflict");
const completeInspection = inspectIbkrAccountFactsConfiguration(
  { ibkr: inspectionRows.map(optionFor) },
  { schema_version: schema, bindings: inspectionRows },
);
assert.equal(completeInspection.ok, true);
assert.equal(completeInspection.reason, "none");
assert.deepEqual(completeInspection.counts, {
  option_count: 3,
  binding_count: 3,
  matched_count: 3,
  unmatched_option_count: 0,
  unmatched_binding_count: 0,
  identity_complete_count: 3,
  identity_incomplete_count: 0,
});
assert.doesNotMatch(JSON.stringify(completeInspection), /U0000000[1-3]|ibkr-(primary|secondary|tertiary)|[a-d]{64}/);

const missingBindingInspection = inspectIbkrAccountFactsConfiguration(
  { ibkr: inspectionRows.map(optionFor) },
  { schema_version: schema, bindings: inspectionRows.slice(0, 2) },
);
assert.equal(missingBindingInspection.ok, false);
assert.equal(missingBindingInspection.reason, "option_binding_mismatch");
assert.equal(missingBindingInspection.counts.unmatched_option_count, 1);
const mismatchedIdentityInspection = inspectIbkrAccountFactsConfiguration(
  { ibkr: [optionFor(primary), { ...optionFor(secondary), service_name: "other-synthetic-service" }, optionFor(tertiary)] },
  { schema_version: schema, bindings: inspectionRows },
);
assert.equal(mismatchedIdentityInspection.ok, false);
assert.equal(mismatchedIdentityInspection.counts.matched_count, 2);
const missingPhysicalIdentityInspection = inspectIbkrAccountFactsConfiguration(
  { ibkr: [optionFor(primary), Object.fromEntries(Object.entries(optionFor(secondary)).filter(([key]) => key !== "service_name")), optionFor(tertiary)] },
  { schema_version: schema, bindings: inspectionRows },
);
assert.equal(missingPhysicalIdentityInspection.ok, false);
assert.equal(missingPhysicalIdentityInspection.reason, "identity_incomplete");
assert.equal(missingPhysicalIdentityInspection.counts.matched_count, 2);
assert.equal(missingPhysicalIdentityInspection.counts.identity_complete_count, 2);
assert.equal(missingPhysicalIdentityInspection.counts.identity_incomplete_count, 1);
assert.equal(missingPhysicalIdentityInspection.counts.unmatched_option_count, 1);
const duplicateOptionInspection = inspectIbkrAccountFactsConfiguration(
  { ibkr: [optionFor(primary), optionFor(primary), optionFor(tertiary)] },
  { schema_version: schema, bindings: [primary, tertiary] },
);
assert.equal(duplicateOptionInspection.ok, false);
assert.equal(duplicateOptionInspection.counts.unmatched_option_count, 2);
const invalidInspection = inspectIbkrAccountFactsConfiguration(
  { ibkr: "invalid" },
  { schema_version: schema, bindings: inspectionRows },
);
assert.equal(invalidInspection.ok, false);
assert.equal(invalidInspection.reason, "configuration_invalid");

const inspectionDir = mkdtempSync(join(tmpdir(), "qsl-ibkr-inspection-synthetic-"));
try {
  const optionsPath = join(inspectionDir, "options.json");
  const bindingsPath = join(inspectionDir, "bindings.json");
  writeFileSync(optionsPath, JSON.stringify({ ibkr: inspectionRows.map(optionFor) }), { mode: 0o600 });
  writeFileSync(bindingsPath, JSON.stringify({ schema_version: schema, bindings: inspectionRows }), { mode: 0o600 });
  const inspectionRun = spawnSync(process.execPath, [
    "./inspect_ibkr_account_facts_configuration.mjs", optionsPath, bindingsPath,
  ], { cwd: join(root, "web/strategy-switch-console"), encoding: "utf8" });
  assert.equal(inspectionRun.status, 0);
  assert.equal(
    inspectionRun.stdout.trim(),
    "status=ok reason=none option_count=3 binding_count=3 matched_count=3 unmatched_option_count=0 unmatched_binding_count=0 identity_complete_count=3 identity_incomplete_count=0",
  );
  assert.doesNotMatch(inspectionRun.stdout + inspectionRun.stderr, /U0000000[1-3]|ibkr-(primary|secondary|tertiary)|[a-d]{64}/);
  assert.equal(existsSync(join(inspectionDir, "next-bindings.json")), false);
} finally {
  rmSync(inspectionDir, { recursive: true, force: true });
}

const inspectorWorkflowGate = workflow.slice(
  workflow.indexOf('if [ "$INSPECT_IBKR_BINDINGS" = "true" ]; then', workflow.indexOf("account_facts_bindings_read_failed")),
  workflow.indexOf("if ! node --input-type=module -", workflow.indexOf("account_facts_bindings_read_failed")),
);
assert.match(workflow, /inspect_ibkr_bindings:[\s\S]*?default: false/);
assert.match(workflow, /IBKR_ACCOUNT_FACTS_SOURCE_ROTATION_JSON: \$\{\{ inputs\.platform == 'ibkr' && !inputs\.backup_primary_ibkr_binding && !inputs\.inspect_ibkr_bindings && !inputs\.stable_ibkr_source_rotation && !inputs\.inspect_ibkr_lifecycle && !inputs\.initialize_ibkr_bindings && secrets\.IBKR_ACCOUNT_FACTS_SOURCE_ROTATION_JSON \|\| '' \}\}/);
assert.match(workflow, /LONGBRIDGE_ACCOUNT_FACTS_SOURCE_ROTATION_JSON: \$\{\{ inputs\.platform == 'longbridge' && !inputs\.inspect_ibkr_bindings && !inputs\.inspect_ibkr_lifecycle && !inputs\.initialize_ibkr_bindings && secrets\.LONGBRIDGE_ACCOUNT_FACTS_SOURCE_ROTATION_JSON \|\| '' \}\}/);
assert.match(workflow, /FIRSTRADE_ACCOUNT_FACTS_SOURCE_ROTATION_JSON: \$\{\{ inputs\.platform == 'firstrade' && !inputs\.inspect_ibkr_bindings && !inputs\.inspect_ibkr_lifecycle && !inputs\.initialize_ibkr_bindings && secrets\.FIRSTRADE_ACCOUNT_FACTS_SOURCE_ROTATION_JSON \|\| '' \}\}/);
assert.match(workflow, /SCHWAB_ACCOUNT_FACTS_BINDING_JSON: \$\{\{ inputs\.platform == 'schwab' && !inputs\.inspect_ibkr_bindings/);
assert.match(workflow, /- longbridge/);
assert.match(workflow, /inspection_platform_invalid/);
assert.match(inspectorWorkflowGate, /node \.\/inspect_ibkr_account_facts_configuration\.mjs/);
assert.match(inspectorWorkflowGate, /exit 0/);
assert.doesNotMatch(inspectorWorkflowGate, /kv key put/);
const legacyWriterStart = workflow.indexOf("if ! node --input-type=module -");
assert.ok(workflow.indexOf("node ./inspect_ibkr_account_facts_configuration.mjs") < legacyWriterStart);
assert.ok(legacyWriterStart < workflow.indexOf("kv key put account_facts_bindings", legacyWriterStart));

const syncStepStart = workflow.indexOf("- name: Validate and sync exactly one protected binding");
const syncRunStart = workflow.indexOf("run: |", syncStepStart);
const nextSyncStep = workflow.indexOf("\n      - name:", syncRunStart);
const syncStepEnd = nextSyncStep < 0 ? workflow.length : nextSyncStep;
assert.ok(syncStepStart >= 0 && syncRunStart > syncStepStart && syncStepEnd > syncRunStart);
const syncShell = workflow.slice(syncRunStart + "run: |".length, syncStepEnd)
  .replace(/^\n/, "")
  .split("\n")
  .map((line) => line.startsWith("          ") ? line.slice(10) : line)
  .join("\n");
const syncTemp = mkdtempSync(join(tmpdir(), "qsl-ibkr-readonly-workflow-"));
try {
  const binDir = join(syncTemp, "bin");
  mkdirSync(binDir);
  const mockOptionsPath = join(syncTemp, "options.json");
  const mockBindingsPath = join(syncTemp, "bindings.json");
  const tracePath = join(syncTemp, "wrangler-calls.log");
  const writeMarkerPath = join(syncTemp, "kv-put-called");
  writeFileSync(mockOptionsPath, JSON.stringify({ ibkr: inspectionRows.map(optionFor) }), { mode: 0o600 });
  writeFileSync(mockBindingsPath, JSON.stringify({ schema_version: schema, bindings: inspectionRows }), { mode: 0o600 });
  const mockNpxPath = join(binDir, "npx");
  writeFileSync(mockNpxPath, `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "$MOCK_WRANGLER_TRACE"
case "$*" in
  *"kv key get account_options"*) cat "$MOCK_ACCOUNT_OPTIONS" ;;
  *"kv key get account_facts_bindings"*) cat "$MOCK_ACCOUNT_FACTS_BINDINGS" ;;
  *"kv key put"*) : > "$MOCK_KV_PUT_MARKER"; exit 23 ;;
  *) exit 24 ;;
esac
`);
  chmodSync(mockNpxPath, 0o700);
  const syncRun = spawnSync("/bin/bash", ["-e", "-u", "-o", "pipefail", "-c", syncShell], {
    cwd: join(root, "web/strategy-switch-console"),
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
      RUNNER_TEMP: syncTemp,
      BINDING_PLATFORM: "ibkr",
      INSPECT_IBKR_BINDINGS: "true",
      INSPECT_IBKR_LIFECYCLE: "false",
      INITIALIZE_IBKR_BINDINGS: "false",
      APPLY_INITIAL_IBKR_BINDINGS: "false",
      STRATEGY_SWITCH_CONFIG_KV_NAMESPACE_ID: "synthetic-namespace",
      MOCK_ACCOUNT_OPTIONS: mockOptionsPath,
      MOCK_ACCOUNT_FACTS_BINDINGS: mockBindingsPath,
      MOCK_WRANGLER_TRACE: tracePath,
      MOCK_KV_PUT_MARKER: writeMarkerPath,
    },
  });
  assert.equal(syncRun.status, 0, syncRun.stderr);
  assert.match(syncRun.stdout, /status=ok reason=none option_count=3 binding_count=3 matched_count=3/);
  const calls = readFileSync(tracePath, "utf8").trim().split("\n");
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.includes("kv key get")));
  assert.doesNotMatch(calls.join("\n"), /kv key put|U0000000[1-3]/);
  assert.equal(existsSync(writeMarkerPath), false);
  assert.doesNotMatch(syncRun.stdout + syncRun.stderr, /U0000000[1-3]|ibkr-(primary|secondary|tertiary)|[a-d]{64}/);
} finally {
  rmSync(syncTemp, { recursive: true, force: true });
}

assert.match(workflow, /initialize_ibkr_bindings:[\s\S]*?default: false/);
assert.match(workflow, /apply_initial_ibkr_bindings:[\s\S]*?default: false/);
assert.match(workflow, /IBKR_ACCOUNT_FACTS_INITIAL_BINDINGS_JSON: \$\{\{ inputs\.platform == 'ibkr' && inputs\.initialize_ibkr_bindings && !inputs\.inspect_ibkr_lifecycle && secrets\.IBKR_ACCOUNT_FACTS_INITIAL_BINDINGS_JSON \|\| '' \}\}/);
assert.match(workflow, /initialization_mode_required/);
assert.match(workflow, /initialization_mode_invalid/);
assert.ok(workflow.indexOf("node ./prepare_ibkr_account_facts_bindings.mjs")
  < workflow.indexOf("kv key put account_facts_bindings", workflow.indexOf("if [ \"$INITIALIZE_IBKR_BINDINGS\" = \"true\" ]; then")));

for (const invalidMode of [
  { platform: "ibkr", inspect: "true", initialize: "true", apply: "false", reason: "initialization_mode_invalid" },
  { platform: "ibkr", inspect: "false", initialize: "false", apply: "true", reason: "initialization_mode_required" },
  { platform: "schwab", inspect: "false", initialize: "true", apply: "false", reason: "initialization_mode_invalid" },
]) {
  const gated = spawnSync("/bin/bash", ["-e", "-u", "-o", "pipefail", "-c", setupShell], {
    cwd: join(root, "web/strategy-switch-console"),
    encoding: "utf8",
    env: {
      ...process.env,
      INSPECT_IBKR_BINDINGS: invalidMode.inspect,
      INSPECT_IBKR_LIFECYCLE: "false",
      INITIALIZE_IBKR_BINDINGS: invalidMode.initialize,
      APPLY_INITIAL_IBKR_BINDINGS: invalidMode.apply,
      BINDING_PLATFORM: invalidMode.platform,
      CLOUDFLARE_API_TOKEN: "synthetic-token",
      STRATEGY_SWITCH_CONFIG_KV_NAMESPACE_ID: "synthetic-namespace",
    },
  });
  assert.equal(gated.status, 1, invalidMode.reason);
  assert.match(gated.stdout, new RegExp(`status=blocked reason=${invalidMode.reason}`));
}

const runInitializationWorkflow = ({ options, bindings, requests, apply = false, readback = "ok" }) => {
  const temp = mkdtempSync(join(tmpdir(), "qsl-ibkr-initial-binding-shell-"));
  try {
    const binDir = join(temp, "bin");
    mkdirSync(binDir);
    const optionsPath = join(temp, "options.json");
    const originalBindingsPath = join(temp, "original-bindings.json");
    const storePath = join(temp, "kv-store.json");
    const tracePath = join(temp, "calls.log");
    const putMarkerPath = join(temp, "put-called");
    writeFileSync(optionsPath, JSON.stringify(options), { mode: 0o600 });
    writeFileSync(originalBindingsPath, JSON.stringify(bindings), { mode: 0o600 });
    writeFileSync(storePath, JSON.stringify(bindings), { mode: 0o600 });
    const mockNpxPath = join(binDir, "npx");
    writeFileSync(mockNpxPath, `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "$MOCK_WRANGLER_TRACE"
case "$*" in
  *"kv key get account_options"*) cat "$MOCK_ACCOUNT_OPTIONS" ;;
  *"kv key get account_facts_bindings"*)
    if [ -f "$MOCK_KV_PUT_MARKER" ] && [ "$MOCK_READBACK_MODE" = "fail" ]; then exit 28; fi
    if [ -f "$MOCK_KV_PUT_MARKER" ] && [ "$MOCK_READBACK_MODE" = "mismatch" ]; then
      cat "$MOCK_ACCOUNT_FACTS_BINDINGS"
    elif [ -f "$MOCK_KV_PUT_MARKER" ] && [ "$MOCK_READBACK_MODE" = "stale_once" ] && [ ! -f "$MOCK_KV_PUT_MARKER.retried" ]; then
      : > "$MOCK_KV_PUT_MARKER.retried"
      cat "$MOCK_ACCOUNT_FACTS_BINDINGS"
    else
      cat "$MOCK_KV_STORE"
    fi ;;
  *"kv key put account_facts_bindings"*)
    : > "$MOCK_KV_PUT_MARKER"
    path=""
    take_path=0
    for arg in "$@"; do
      if [ "$take_path" = "1" ]; then path="$arg"; take_path=0
      elif [ "$arg" = "--path" ]; then take_path=1
      fi
    done
    [ -n "$path" ] || exit 29
    cp "$path" "$MOCK_KV_STORE" ;;
  *) exit 30 ;;
esac
`);
    chmodSync(mockNpxPath, 0o700);
    const child = spawnSync("/bin/bash", ["-e", "-u", "-o", "pipefail", "-c", syncShell], {
      cwd: join(root, "web/strategy-switch-console"),
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        RUNNER_TEMP: temp,
        BINDING_PLATFORM: "ibkr",
        INSPECT_IBKR_BINDINGS: "false",
        INSPECT_IBKR_LIFECYCLE: "false",
        INITIALIZE_IBKR_BINDINGS: "true",
        APPLY_INITIAL_IBKR_BINDINGS: String(apply),
        IBKR_ACCOUNT_FACTS_INITIAL_BINDINGS_JSON: JSON.stringify(requests),
        STRATEGY_SWITCH_CONFIG_KV_NAMESPACE_ID: "synthetic-namespace",
        MOCK_ACCOUNT_OPTIONS: optionsPath,
        MOCK_ACCOUNT_FACTS_BINDINGS: originalBindingsPath,
        MOCK_KV_STORE: storePath,
        MOCK_WRANGLER_TRACE: tracePath,
        MOCK_KV_PUT_MARKER: putMarkerPath,
        MOCK_READBACK_MODE: readback,
        KV_READBACK_SLEEP_SECONDS: "0",
      },
    });
    const calls = existsSync(tracePath) ? readFileSync(tracePath, "utf8").trim().split("\n").filter(Boolean) : [];
    return {
      status: child.status,
      stdout: child.stdout,
      stderr: child.stderr,
      calls,
      putCount: calls.filter((call) => call.includes("kv key put account_facts_bindings")).length,
      store: JSON.parse(readFileSync(storePath, "utf8")),
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
};

const previewWorkflow = runInitializationWorkflow({
  options: initializationOptions, bindings: initializationExisting, requests: initializationRequests,
});
assert.equal(previewWorkflow.status, 0, previewWorkflow.stderr + previewWorkflow.stdout);
assert.match(previewWorkflow.stdout, /status=preview reason=none request_count=3 matched_target_count=3/);
assert.equal(previewWorkflow.putCount, 0);
assert.equal(previewWorkflow.calls.length, 2);

const blockedInitializationCases = [
  {
    options: { ibkr: initializationOptions.ibkr.map((option) => ({ ...option })) },
    mutate(options) { delete options.ibkr[1].service_name; },
    requests: initializationRequests,
    reason: "target_match_invalid",
  },
  {
    options: structuredClone(initializationOptions),
    mutate(options) { options.ibkr.push({ ...options.ibkr[3] }); },
    requests: initializationRequests,
    reason: "target_match_invalid",
  },
  {
    options: initializationOptions,
    bindings: conflictingInitializationExisting,
    requests: initializationRequests,
    reason: "existing_binding_conflict",
  },
  {
    options: duplicateRequestedSelectorOptions,
    bindings: initializationExisting,
    requests: duplicateRequestedSelectorRequests,
    reason: "existing_binding_conflict",
  },
  {
    options: initializationOptions,
    bindings: existingSelectorConflict,
    requests: initializationRequests,
    reason: "existing_binding_conflict",
  },
];
for (const test of blockedInitializationCases) {
  const options = structuredClone(test.options);
  test.mutate?.(options);
  const result = runInitializationWorkflow({
    options,
    bindings: test.bindings || initializationExisting,
    requests: test.requests,
  });
  assert.equal(result.status, 1, test.reason);
  assert.match(result.stdout, new RegExp(`status=blocked reason=${test.reason}`));
  assert.equal(result.putCount, 0, test.reason);
  assert.equal(result.calls.length, 2, test.reason);
  assert.doesNotMatch(result.stdout + result.stderr, /U0000000[1-4]|ibkr-(primary|secondary|tertiary|fourth)|[a-e]{64}/);
}

const appliedInitialization = runInitializationWorkflow({
  options: initializationOptions, bindings: initializationExisting, requests: initializationRequests, apply: true,
});
assert.equal(appliedInitialization.status, 0, appliedInitialization.stderr);
assert.match(appliedInitialization.stdout, /status=prepared reason=none request_count=3 matched_target_count=3/);
assert.match(appliedInitialization.stdout, /status=applied/);
assert.equal(appliedInitialization.putCount, 1);
assert.equal(appliedInitialization.calls.length, 4);
assert.deepEqual(appliedInitialization.store.bindings.slice(0, 2), [primary, schwab]);
assert.deepEqual(appliedInitialization.store.bindings.slice(2).map((item) => item.account_key), [
  "secondary", "tertiary", "fourth",
]);
assert.doesNotMatch(appliedInitialization.stdout + appliedInitialization.stderr, /U0000000[1-4]|ibkr-(primary|secondary|tertiary|fourth)|[a-e]{64}/);

const failedReadbackInitialization = runInitializationWorkflow({
  options: initializationOptions, bindings: initializationExisting, requests: initializationRequests,
  apply: true, readback: "fail",
});
assert.equal(failedReadbackInitialization.status, 1);
assert.match(failedReadbackInitialization.stdout, /status=blocked reason=binding_readback_failed/);
assert.equal(failedReadbackInitialization.putCount, 1);
assert.equal(failedReadbackInitialization.calls.length, 15);

const convergedReadbackInitialization = runInitializationWorkflow({
  options: initializationOptions, bindings: initializationExisting, requests: initializationRequests,
  apply: true, readback: "stale_once",
});
assert.equal(convergedReadbackInitialization.status, 0, convergedReadbackInitialization.stderr);
assert.match(convergedReadbackInitialization.stdout, /status=applied/);
assert.equal(convergedReadbackInitialization.putCount, 1);
assert.equal(convergedReadbackInitialization.calls.length, 5);

const mismatchReadbackInitialization = runInitializationWorkflow({
  options: initializationOptions, bindings: initializationExisting, requests: initializationRequests,
  apply: true, readback: "mismatch",
});
assert.equal(mismatchReadbackInitialization.status, 1);
assert.match(mismatchReadbackInitialization.stdout, /status=blocked reason=readback_mismatch/);
assert.equal(mismatchReadbackInitialization.putCount, 1);
assert.equal(mismatchReadbackInitialization.calls.length, 15);

const cases = [
  {name: "firstrade_append", platform: "firstrade", rows: [primary, secondary], proposed: firstrade, expected: "prepared"},
  {name: "firstrade_unchanged", platform: "firstrade", rows: [primary, firstrade], proposed: firstrade, expected: "unchanged"},
  {name: "firstrade_native_conflict", platform: "firstrade", rows: [primary, firstrade], proposed: {...firstrade, broker_account_id: "other-synthetic"}, expected: "blocked"},
  {name: "firstrade_native_missing", platform: "firstrade", rows: [primary], proposed: {...firstrade, broker_account_id: undefined}, expected: "blocked"},

  { name: "rotate", rows: [primary, secondary], rotation, expected: "prepared" },
  { name: "rotate_retains_history", rows: [{...primary, history_source_binding_ids: ["f".repeat(64)]}, secondary], rotation, expected: "prepared" },
  { name: "qualify_ibkr_history", rows: [primary, secondary], rotation: {...rotation,
    next_source_binding_id: primary.source_binding.id, history_source_binding_ids: ["f".repeat(64)]}, expected: "prepared" },
  { name: "qualify_history_same_source_only", rows: [primary, secondary], rotation: {...rotation,
    history_source_binding_ids: ["f".repeat(64)]}, expected: "blocked" },
  { name: "qualify_history_wrong_previous", rows: [primary, secondary], rotation: {...rotation,
    previous_source_binding_id: "e".repeat(64), next_source_binding_id: "e".repeat(64),
    history_source_binding_ids: ["f".repeat(64)]}, expected: "blocked" },
  { name: "qualify_history_duplicate", rows: [primary, secondary], rotation: {...rotation,
    next_source_binding_id: primary.source_binding.id, history_source_binding_ids: ["f".repeat(64),"f".repeat(64)]}, expected: "blocked" },
  { name: "qualify_history_current", rows: [primary, secondary], rotation: {...rotation,
    next_source_binding_id: primary.source_binding.id, history_source_binding_ids: [primary.source_binding.id]}, expected: "blocked" },
  { name: "qualify_history_empty", rows: [primary, secondary], rotation: {...rotation,
    next_source_binding_id: primary.source_binding.id, history_source_binding_ids: []}, expected: "blocked" },
  { name: "qualify_history_foreign_target_collision", rows: [primary, {...secondary, target_id: primary.target_id}], rotation: {...rotation,
    next_source_binding_id: primary.source_binding.id, history_source_binding_ids: [secondary.source_binding.id]}, expected: "blocked" },
  { name: "longbridge_verified_rotate_retains_history", platform: "longbridge",
    rows: [primary, {...longbridgeSg, physical_account_id: "synthetic-owner-a", history_source_binding_ids: ["5".repeat(64)]}, secondary],
    proposed: longbridgeSg, rotation: longbridgeRotation, expected: "prepared" },
  { name: "longbridge_qualify_history", platform: "longbridge",
    rows: [primary, {...longbridgeSg, physical_account_id: "synthetic-owner-a"}, secondary], proposed: longbridgeSg,
    rotation: {...longbridgeRotation, next_source_binding_id: longbridgeSg.source_binding.id,
      history_source_binding_ids: ["5".repeat(64)]}, expected: "prepared" },
  { name: "longbridge_qualify_history_identity_missing", platform: "longbridge",
    rows: [primary, longbridgeSg, secondary], proposed: longbridgeSg,
    rotation: {...longbridgeRotation, next_source_binding_id: longbridgeSg.source_binding.id,
      history_source_binding_ids: ["5".repeat(64)]}, expected: "blocked" },
  { name: "longbridge_qualify_history_identity_changed", platform: "longbridge",
    rows: [primary, {...longbridgeSg, physical_account_id: "synthetic-owner-a"}, secondary], proposed: longbridgeSg,
    rotation: {...longbridgeRotation, next_source_binding_id: longbridgeSg.source_binding.id,
      physical_account_id: "synthetic-owner-b", history_source_binding_ids: ["5".repeat(64)]}, expected: "blocked" },

  { name: "wrong_previous", rows: [primary, secondary],
    rotation: { ...rotation, previous_source_binding_id: "d".repeat(64) }, expected: "blocked" },
  { name: "unknown_target", rows: [primary, secondary],
    rotation: { ...rotation, target_id: "ibkr-new-placeholder" }, expected: "blocked" },
  { name: "identity_injection", rows: [primary, secondary],
    rotation: { ...rotation, account_selector: "U00000003" }, expected: "blocked" },
  { name: "invalid_next", rows: [primary, secondary],
    rotation: { ...rotation, next_source_binding_id: "invalid" }, expected: "blocked" },
  { name: "unchanged", rows: [{ ...primary, source_binding: {
    ...primary.source_binding, id: rotation.next_source_binding_id } }, secondary],
    rotation, expected: "unchanged" },
  { name: "schwab_append", platform: "schwab", rows: [primary, secondary], proposed: schwab, expected: "prepared" },
  { name: "schwab_unchanged", platform: "schwab", rows: [primary, schwab], proposed: schwab, expected: "unchanged" },
  { name: "schwab_conflict", platform: "schwab", rows: [primary, schwab],
    proposed: { ...schwab, source_binding: { ...schwab.source_binding, id: "b".repeat(64) } }, expected: "blocked" },
  {name: "longbridge_configure_identity", platform: "longbridge", rows: [primary, longbridgeSg, secondary],
    proposed: longbridgeSg, rotation: {...longbridgeRotation, next_source_binding_id: longbridgeRotation.previous_source_binding_id,
      physical_account_id: "synthetic-owner-a"}, expected: "prepared"},
  {name: "longbridge_replace_identity_blocked", platform: "longbridge", rows: [primary, {...longbridgeSg, physical_account_id: "synthetic-owner-old"}, secondary],
    proposed: longbridgeSg, rotation: {...longbridgeRotation, next_source_binding_id: longbridgeRotation.previous_source_binding_id,
      physical_account_id: "synthetic-owner-a"}, expected: "blocked"},
  {name: "longbridge_identity_and_rotation_blocked", platform: "longbridge", rows: [primary, longbridgeSg, secondary],
    proposed: longbridgeSg, rotation: {...longbridgeRotation, physical_account_id: "synthetic-owner-a"}, expected: "blocked"},
  { name: "longbridge_sg_rotate", platform: "longbridge", rows: [primary, longbridgeSg, secondary],
    proposed: longbridgeSg, rotation: longbridgeRotation, expected: "prepared" },
  { name: "longbridge_paper_rotate", platform: "longbridge", rows: [primary, longbridgeSg, longbridgePaper, secondary],
    proposed: longbridgePaper, rotation: longbridgePaperRotation, expected: "prepared" },
  { name: "longbridge_paper_wrong_scope", platform: "longbridge", rows: [primary, longbridgeSg,
    { ...longbridgePaper, account_scope: "sg" }, secondary], proposed: longbridgePaper,
    rotation: longbridgePaperRotation, expected: "blocked" },
  { name: "longbridge_paper_wrong_previous", platform: "longbridge", rows: [primary, longbridgeSg, longbridgePaper, secondary],
    proposed: longbridgePaper, rotation: { ...longbridgePaperRotation, previous_source_binding_id: "5".repeat(64) }, expected: "blocked" },
  { name: "longbridge_paper_identity_changed", platform: "longbridge", rows: [primary, longbridgeSg, longbridgePaper, secondary],
    proposed: { ...longbridgePaper, service_name: "other-paper-service-placeholder" },
    rotation: longbridgePaperRotation, expected: "blocked" },
  { name: "longbridge_paper_same_hash", platform: "longbridge", rows: [primary, longbridgeSg, longbridgePaper, secondary],
    proposed: longbridgePaper, rotation: { ...longbridgePaperRotation,
      next_source_binding_id: longbridgePaperRotation.previous_source_binding_id }, expected: "blocked" },
  { name: "longbridge_wrong_scope", platform: "longbridge", rows: [primary,
    { ...longbridgeSg, account_scope: "SG" }, secondary], proposed: longbridgeSg,
    rotation: longbridgeRotation, expected: "blocked" },
  { name: "longbridge_wrong_source_kind", platform: "longbridge", rows: [primary,
    { ...longbridgeSg, source_binding: { ...longbridgeSg.source_binding, kind: "deployment_runtime_account" } }, secondary],
    proposed: longbridgeSg, rotation: longbridgeRotation, expected: "blocked" },
  { name: "longbridge_hk_rotate", platform: "longbridge", rows: [primary, longbridgeSg, longbridgeHk, secondary],
    proposed: longbridgeHk, rotation: longbridgeHkRotation, expected: "prepared" },
  { name: "longbridge_hk_wrong_scope", platform: "longbridge", rows: [primary, longbridgeSg,
    { ...longbridgeHk, account_scope: "hk" }, secondary], proposed: longbridgeHk,
    rotation: longbridgeHkRotation, expected: "blocked" },
  { name: "longbridge_unknown_target", platform: "longbridge", rows: [primary, longbridgeSg, secondary],
    proposed: longbridgeSg, rotation: { ...longbridgeRotation, target_id: "unexpected" }, expected: "blocked" },
  { name: "longbridge_wrong_previous", platform: "longbridge", rows: [primary, longbridgeSg, secondary],
    proposed: longbridgeSg, rotation: { ...longbridgeRotation, previous_source_binding_id: "3".repeat(64) }, expected: "blocked" },
  { name: "longbridge_stale_after_rotation", platform: "longbridge", rows: [primary,
    { ...longbridgeSg, source_binding: { ...longbridgeSg.source_binding,
      id: longbridgeRotation.next_source_binding_id } }, secondary], proposed: longbridgeSg,
    rotation: longbridgeRotation, expected: "blocked" },
  { name: "longbridge_same_hash", platform: "longbridge", rows: [primary, longbridgeSg, secondary],
    proposed: longbridgeSg, rotation: { ...longbridgeRotation,
      next_source_binding_id: longbridgeRotation.previous_source_binding_id }, expected: "blocked" },
  { name: "longbridge_extra_rotation_field", platform: "longbridge", rows: [primary, longbridgeSg, secondary],
    proposed: longbridgeSg, rotation: { ...longbridgeRotation, account_selector: "injected-placeholder" },
    expected: "blocked" },
  { name: "longbridge_identity_changed", platform: "longbridge", rows: [primary, longbridgeSg, secondary],
    proposed: { ...longbridgeSg, service_name: "other-service-placeholder" },
    rotation: longbridgeRotation, expected: "blocked" },
  { name: "longbridge_duplicate_binding", platform: "longbridge", rows: [primary, longbridgeSg,
    { ...longbridgeSg, account_key: "sg-copy" }, secondary], proposed: longbridgeSg,
    rotation: longbridgeRotation, expected: "blocked" },
  { name: "firstrade_rotate_broker", platform: "firstrade", rows: [primary, firstrade, secondary],
    proposed: firstrade, rotation: firstradeRotation, expected: "prepared" },
  { name: "firstrade_rotate_wrong_previous", platform: "firstrade", rows: [primary, firstrade, secondary],
    proposed: firstrade, rotation: { ...firstradeRotation, previous_source_binding_id: "8".repeat(64) },
    expected: "blocked" },
  { name: "firstrade_rotate_bad_hash", platform: "firstrade", rows: [primary, firstrade, secondary],
    proposed: firstrade, rotation: { ...firstradeRotation, next_source_binding_id: "a".repeat(64) },
    expected: "blocked" },
  { name: "firstrade_rotate_same_broker", platform: "firstrade", rows: [primary, firstrade, secondary],
    proposed: firstrade, rotation: { ...firstradeRotation, next_broker_account_id: firstrade.broker_account_id,
      next_source_binding_id: firstrade.source_binding.id }, expected: "blocked" },
];

for (const test of cases) {
  const temp = mkdtempSync(join(tmpdir(), "qsl-binding-synthetic-"));
  try {
    const platform = test.platform || "ibkr";
    const proposed = test.proposed || primary;
    writeFileSync(join(temp, "account-options.json"), JSON.stringify({ [platform]: [{ ...proposed, key: proposed.account_key }] }), { mode: 0o600 });
    writeFileSync(join(temp, "account-facts-bindings.json"), JSON.stringify({ schema_version: schema, bindings: test.rows }), { mode: 0o600 });
    const binDir = join(temp, "bin");
    mkdirSync(binDir);
    writeFileSync(join(binDir, "gh"), `#!/bin/sh
cat >/dev/null
case "$*" in
  *"actions/secrets?per_page=100"*) printf '%s' '{"total_count":1,"secrets":[{"name":"FIRSTRADE_ACCOUNT_FACTS_SOURCE_BINDING_ID"}]}' ;;
  *"FIRSTRADE_ACCOUNT_FACTS_BINDING_JSON"*) printf '%s' '{"name":"FIRSTRADE_ACCOUNT_FACTS_BINDING_JSON"}' ;;
  *"secret set"*) exit 0 ;;
  *) exit 0 ;;
esac
`, { mode: 0o700 });
    const child = spawnSync(process.execPath, ["--input-type=module", "-", temp], {
      cwd: join(root, "web/strategy-switch-console"), input: code, encoding: "utf8",
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, BINDING_PLATFORM: platform,
        IBKR_ACCOUNT_FACTS_SOURCE_ROTATION_JSON: JSON.stringify(test.rotation || {}),
        LONGBRIDGE_ACCOUNT_FACTS_SOURCE_ROTATION_JSON: JSON.stringify(test.rotation || {}),
        FIRSTRADE_ACCOUNT_FACTS_SOURCE_ROTATION_JSON: platform === "firstrade" && test.rotation
          ? JSON.stringify(test.rotation) : "",
        FIRSTRADE_ACCOUNT_FACTS_BINDING_JSON: platform === "firstrade" && test.rotation
          ? ""
          : JSON.stringify({schema_version: schema, bindings: [proposed]}),
        SCHWAB_ACCOUNT_FACTS_BINDING_JSON: JSON.stringify({ schema_version: schema, bindings: [proposed] }),
        GH_TOKEN: platform === "firstrade" && test.rotation ? "synthetic-gh-token" : "" },
    });
    assert.equal(child.status, test.expected === "blocked" ? 1 : 0, test.name);
    assert.match(child.stdout, new RegExp(`status=${test.expected}`), test.name);
    if (platform === "longbridge") {
      assert.doesNotMatch(child.stdout + child.stderr,
        /longbridge-(sg|paper|hk)-placeholder|longbridge-(paper-|hk-)?service-placeholder|[1-7]{64}/, test.name);
    }
    const output = join(temp, "next-bindings.json");
    assert.equal(existsSync(output), test.expected === "prepared", test.name);
    if (test.name === "rotate") {
      const next = JSON.parse(readFileSync(output, "utf8"));
      assert.deepEqual(next.bindings, [{ ...primary, history_source_binding_ids: [primary.source_binding.id], source_binding: {
        ...primary.source_binding, id: rotation.next_source_binding_id } }, secondary]);
    }
    if (test.name === "rotate_retains_history") {
      const next = JSON.parse(readFileSync(output, "utf8"));
      assert.deepEqual(next.bindings[0].history_source_binding_ids, ["f".repeat(64), primary.source_binding.id]);
      assert.deepEqual(next.bindings[1], secondary);
    }
    if (test.name === "qualify_ibkr_history") {
      const next = JSON.parse(readFileSync(output, "utf8"));
      assert.equal(next.bindings[0].source_binding.id, primary.source_binding.id);
      assert.equal(next.bindings[0].account_selector, primary.account_selector);
      assert.deepEqual(next.bindings[0].history_source_binding_ids, ["f".repeat(64)]);
      assert.deepEqual(next.bindings[1], secondary);
    }
    if (test.name === "longbridge_verified_rotate_retains_history" || test.name === "longbridge_qualify_history") {
      const next = JSON.parse(readFileSync(output, "utf8"));
      assert.deepEqual(next.bindings[0], primary); assert.deepEqual(next.bindings[2], secondary);
      assert.equal(next.bindings[1].physical_account_id, "synthetic-owner-a");
      assert.equal(next.bindings[1].source_binding.id, test.name === "longbridge_qualify_history" ? longbridgeSg.source_binding.id : longbridgeRotation.next_source_binding_id);
      assert.deepEqual(next.bindings[1].history_source_binding_ids, test.name === "longbridge_qualify_history" ? ["5".repeat(64)] : ["5".repeat(64),longbridgeSg.source_binding.id]);
    }
    if (test.name === "firstrade_append") {
      assert.deepEqual(JSON.parse(readFileSync(output, "utf8")).bindings, [primary, secondary, firstrade]);
      assert.doesNotMatch(child.stdout + child.stderr, /synthetic-native-ft|ft-synthetic/);
    }
    if (test.name === "schwab_append") {
      assert.deepEqual(JSON.parse(readFileSync(output, "utf8")).bindings, [primary, secondary, schwab]);
    }
    if (test.name === "longbridge_configure_identity") {
      assert.deepEqual(JSON.parse(readFileSync(output, "utf8")).bindings,
        [primary, {...longbridgeSg, physical_account_id: "synthetic-owner-a"}, secondary]);
      assert.doesNotMatch(child.stdout + child.stderr, /synthetic-owner-a/);
    }
    if (test.name === "longbridge_sg_rotate") {
      const next = JSON.parse(readFileSync(output, "utf8"));
      assert.deepEqual(next.bindings, [primary,
        { ...longbridgeSg, source_binding: { ...longbridgeSg.source_binding,
          id: longbridgeRotation.next_source_binding_id } }, secondary]);
      assert.deepEqual(next.bindings.filter((item) => item !== next.bindings[1]), [primary, secondary]);
    }
    if (test.name === "longbridge_paper_rotate") {
      const next = JSON.parse(readFileSync(output, "utf8"));
      assert.deepEqual(next.bindings, [primary, longbridgeSg,
        { ...longbridgePaper, source_binding: { ...longbridgePaper.source_binding,
          id: longbridgePaperRotation.next_source_binding_id } }, secondary]);
      assert.deepEqual(next.bindings.filter((item) => item !== next.bindings[2]), [primary, longbridgeSg, secondary]);
    }
    if (test.name === "longbridge_hk_rotate") {
      const next = JSON.parse(readFileSync(output, "utf8"));
      assert.deepEqual(next.bindings, [primary, longbridgeSg,
        { ...longbridgeHk, source_binding: { ...longbridgeHk.source_binding,
          id: longbridgeHkRotation.next_source_binding_id } }, secondary]);
      assert.deepEqual(next.bindings.filter((item) => item !== next.bindings[2]), [primary, longbridgeSg, secondary]);
    }
    if (test.name === "firstrade_rotate_broker") {
      const next = JSON.parse(readFileSync(output, "utf8"));
      assert.deepEqual(next.bindings, [primary,
        { ...firstrade, broker_account_id: firstradeNextBroker,
          source_binding: { ...firstrade.source_binding, id: firstradeNextId } }, secondary]);
      assert.doesNotMatch(child.stdout + child.stderr, /synthetic-native-ft|synthetic-corrected-ft|ft-synthetic/);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
console.log(`account-facts binding workflow validation: ${cases.length} rotation cases plus initial-binding preview/apply and rejection matrix passed`);

// Exercise the actual two workflow bodies, not a replacement rotation helper.
const runSourceRotationPreview = ({
  preview = "true", platform = "ibkr", inspect = "false", lifecycle = "false",
  initialize = "false", apply = "false", event = "workflow_dispatch", ref = "refs/heads/main",
  request = rotation, original = [primary, secondary], options = { ibkr: [primary, secondary].map(optionFor) },
  allowMockPut = false,
} = {}) => {
  const temp = mkdtempSync(join(tmpdir(), "qsl-source-rotation-preview-"));
  try {
    const bin = join(temp, "bin");
    mkdirSync(bin);
    const optionsPath = join(temp, "options.json");
    const bindingsPath = join(temp, "bindings.json");
    const trace = join(temp, "trace.log");
    const put = join(temp, "put-called");
    writeFileSync(optionsPath, JSON.stringify(options), { mode: 0o600 });
    writeFileSync(bindingsPath, JSON.stringify({ schema_version: schema, bindings: original }), { mode: 0o600 });
    const mock = join(bin, "npx");
    writeFileSync(mock, `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "$MOCK_TRACE"
case "$*" in
  *"kv key get account_options"*) cat "$MOCK_OPTIONS" ;;
  *"kv key get account_facts_bindings"*) cat "$MOCK_BINDINGS" ;;
  *"kv key put"*) : > "$MOCK_PUT"; exit 23 ;;
  *) exit 24 ;;
esac
`);
    chmodSync(mock, 0o700);
    const child = spawnSync("/bin/bash", ["-e", "-u", "-o", "pipefail", "-c", setupShell + "\n" + syncShell], {
      cwd: join(root, "web/strategy-switch-console"), encoding: "utf8",
      env: {
        ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: temp,
        BINDING_PLATFORM: platform, PREVIEW_IBKR_SOURCE_ROTATION: preview,
        INSPECT_IBKR_BINDINGS: inspect, INSPECT_IBKR_LIFECYCLE: lifecycle,
        INITIALIZE_IBKR_BINDINGS: initialize, APPLY_INITIAL_IBKR_BINDINGS: apply,
        INPUT_EVENT_NAME: event, INPUT_REF: ref,
        IBKR_ACCOUNT_FACTS_SOURCE_ROTATION_JSON: JSON.stringify(request),
        IBKR_ACCOUNT_FACTS_INITIAL_BINDINGS_JSON: "", CLOUDFLARE_API_TOKEN: "synthetic-token",
        CLOUDFLARE_WRANGLER_CONFIG_TOML: "", STRATEGY_SWITCH_CONFIG_KV_NAMESPACE_ID: "synthetic-namespace",
        MOCK_OPTIONS: optionsPath, MOCK_BINDINGS: bindingsPath, MOCK_TRACE: trace, MOCK_PUT: put,
      },
    });
    const calls = existsSync(trace) ? readFileSync(trace, "utf8").trim().split("\n") : [];
    if (!allowMockPut) assert.equal(existsSync(put), false, "preview reached remote KV put");
    assert.doesNotMatch(child.stdout + child.stderr, /U0000000[1-4]|ibkr-(primary|secondary)|[a-d]{64}/);
    return { ...child, calls, mockPutCalled: existsSync(put) };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
};

const preview = runSourceRotationPreview();
assert.equal(preview.status, 0, preview.stderr);
assert.match(preview.stdout, /status=preview reason=none/);
assert.equal(preview.calls.length, 2);
assert.ok(preview.calls.every((call) => call.includes("kv key get")));

const noChangePreview = runSourceRotationPreview({ request: {
  ...rotation, next_source_binding_id: primary.source_binding.id,
} });
assert.equal(noChangePreview.status, 0);
assert.match(noChangePreview.stdout, /status=preview reason=none/);
assert.equal(noChangePreview.calls.length, 2);

for (const variant of [
  { platform: "schwab" }, { platform: "longbridge" }, { platform: "firstrade" },
  { inspect: "true" }, { lifecycle: "true" }, { initialize: "true" }, { apply: "true" },
  { event: "schedule" }, { ref: "refs/heads/other" },
]) {
  const denied = runSourceRotationPreview(variant);
  assert.equal(denied.status, 1);
  assert.match(denied.stdout, /status=blocked reason=rotation_preview_mode_invalid/);
  assert.deepEqual(denied.calls, [], "invalid preview read private configuration");
}
const invalidFlag = runSourceRotationPreview({ preview: "invalid" });
assert.equal(invalidFlag.status, 1);
assert.match(invalidFlag.stdout, /status=blocked reason=rotation_preview_input_invalid/);
assert.deepEqual(invalidFlag.calls, []);

for (const request of [
  { ...rotation, previous_source_binding_id: "f".repeat(64) },
  { ...rotation, next_source_binding_id: primary.source_binding.id, previous_source_binding_id: "f".repeat(64) },
]) {
  const denied = runSourceRotationPreview({ request });
  assert.equal(denied.status, 1);
  assert.match(denied.stdout, /reason=previous_binding_mismatch/);
  assert.equal(denied.calls.length, 2);
}
const identityMismatch = runSourceRotationPreview({ options: {
  ibkr: [{ ...optionFor(primary), service_name: "other-synthetic-service" }, optionFor(secondary)],
} });
assert.equal(identityMismatch.status, 1);
assert.match(identityMismatch.stdout, /reason=live_account_option_mismatch/);
assert.equal(identityMismatch.calls.length, 2);
for (const disabledFlag of ["false", ""]) {
  const legacy = runSourceRotationPreview({ preview: disabledFlag, allowMockPut: true });
  assert.equal(legacy.status, 1, "mock put deliberately fails the existing normal write path");
  assert.match(legacy.stdout, /status=blocked reason=binding_write_failed/);
  assert.equal(legacy.mockPutCalled, true);
  assert.equal(legacy.calls.length, 3);
  assert.match(legacy.calls[2], /kv key put/);
}

const guardStep = workflow.split("- name: Guard isolated comparison mode")[1].split("\n      - name:")[0];
const guardShell = guardStep.split("run: |")[1];
const runSourceRotationApply = ({
  readback = "ok", stable = false, request = rotation, preview = false,
  rows = [primary, secondary], daily = null, inspect = false, stableJson = JSON.stringify(request),
} = {}) => {
  const temp = mkdtempSync(join(tmpdir(), "qsl-source-rotation-apply-"));
  try {
    const bin = join(temp, "bin");
    mkdirSync(bin);
    const optionsPath = join(temp, "options.json");
    const originalPath = join(temp, "original-bindings.json");
    const storePath = join(temp, "kv-store.json");
    const trace = join(temp, "trace.log");
    const put = join(temp, "put-called");
    const doc = { schema_version: schema, bindings: rows };
    const dailyPath = join(temp, "daily-store.json");
    if (daily) writeFileSync(dailyPath, JSON.stringify(daily));
    writeFileSync(optionsPath, JSON.stringify({ ibkr: rows.filter(b => b.platform === "ibkr").map(optionFor) }), { mode: 0o600 });
    writeFileSync(originalPath, JSON.stringify(doc), { mode: 0o600 });
    writeFileSync(storePath, JSON.stringify(doc), { mode: 0o600 });
    const mock = join(bin, "npx");
    writeFileSync(mock, `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "$MOCK_TRACE"
case "$*" in
  *"kv key get account_options"*) cat "$MOCK_OPTIONS" ;;
  *"kv key get account_facts_bindings"*)
    if [ -f "$MOCK_PUT" ] && [ "$MOCK_READBACK_MODE" = "fail" ]; then exit 28; fi
    if [ -f "$MOCK_PUT" ] && [ "$MOCK_READBACK_MODE" = "mismatch" ]; then
      cat "$MOCK_ORIGINAL"
    elif [ -f "$MOCK_PUT" ] && [ "$MOCK_READBACK_MODE" = "stale_once" ] && [ ! -f "$MOCK_PUT.retried" ]; then
      : > "$MOCK_PUT.retried"
      cat "$MOCK_ORIGINAL"
    else
      cat "$MOCK_STORE"
    fi ;;
  *"kv key get runtime_daily_bindings"*)
    if [ "$MOCK_READBACK_MODE" = "daily_not_found" ]; then echo 'Value not found'; else cat "$MOCK_DAILY"; fi ;;
  *"kv key list --prefix runtime_daily_bindings"*)
    if [ "$MOCK_READBACK_MODE" = "daily_read_failed" ]; then exit 28; fi
    echo '[]' ;;
  *"kv key put runtime_daily_bindings"*)
    if [ "$MOCK_READBACK_MODE" != "daily_mismatch" ]; then
      for arg in "$@"; do path="$arg"; done
      cp "$path" "$MOCK_DAILY"
    fi ;;
  *"kv key put account_facts_bindings"*)
    if [ "$MOCK_READBACK_MODE" = "facts_write_failed" ]; then exit 28; fi
    : > "$MOCK_PUT"
    path=""
    take_path=0
    for arg in "$@"; do
      if [ "$take_path" = "1" ]; then path="$arg"; take_path=0
      elif [ "$arg" = "--path" ]; then take_path=1
      fi
    done
    [ -n "$path" ] || exit 29
    cp "$path" "$MOCK_STORE" ;;
  *) exit 30 ;;
esac
`);
    chmodSync(mock, 0o700);
    const child = spawnSync("/bin/bash", ["-e", "-u", "-o", "pipefail", "-c", [guardShell, setupShell, syncShell].join("\n")], {
      cwd: join(root, "web/strategy-switch-console"), encoding: "utf8",
      env: {
        ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: temp,
        BINDING_PLATFORM: "ibkr", PREVIEW_IBKR_SOURCE_ROTATION: String(preview),
        STABLE_IBKR_SOURCE_ROTATION: String(stable), MOCK_DAILY: dailyPath,
        IBKR_ACCOUNT_FACTS_STABLE_ROTATIONS_JSON: stable ? stableJson : "",
        BACKUP_PRIMARY_IBKR_BINDING: "false", DAILY_COMPARISON_NONCE: "", GITHUB_RUN_ATTEMPT: "1",
        INSPECT_IBKR_BINDINGS: String(inspect), INSPECT_IBKR_LIFECYCLE: "false",
        INITIALIZE_IBKR_BINDINGS: "false", APPLY_INITIAL_IBKR_BINDINGS: "false",
        INPUT_EVENT_NAME: "workflow_dispatch", INPUT_REF: "refs/heads/main",
        IBKR_ACCOUNT_FACTS_SOURCE_ROTATION_JSON: stable ? "" : JSON.stringify(request),
        IBKR_ACCOUNT_FACTS_INITIAL_BINDINGS_JSON: "", CLOUDFLARE_API_TOKEN: "synthetic-token",
        CLOUDFLARE_WRANGLER_CONFIG_TOML: "", STRATEGY_SWITCH_CONFIG_KV_NAMESPACE_ID: "synthetic-namespace",
        MOCK_OPTIONS: optionsPath, MOCK_ORIGINAL: originalPath, MOCK_STORE: storePath,
        MOCK_TRACE: trace, MOCK_PUT: put, MOCK_READBACK_MODE: readback,
        KV_READBACK_SLEEP_SECONDS: "0",
      },
    });
    const calls = existsSync(trace) ? readFileSync(trace, "utf8").trim().split("\n").filter(Boolean) : [];
    return {
      status: child.status, stdout: child.stdout, stderr: child.stderr, calls,
      store: JSON.parse(readFileSync(storePath, "utf8")),
      daily: existsSync(dailyPath) ? JSON.parse(readFileSync(dailyPath, "utf8")) : null,
      putCount: calls.filter((call) => call.includes("kv key put account_facts_bindings")).length,
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
};

const rotateStaleOnce = runSourceRotationApply({ readback: "stale_once" });
assert.equal(rotateStaleOnce.status, 0, rotateStaleOnce.stderr);
assert.match(rotateStaleOnce.stdout, /status=applied/);
assert.equal(rotateStaleOnce.putCount, 1);
assert.equal(rotateStaleOnce.calls.length, 5);

// A sealed four-slot request contains the publisher identity but no previous id.
assert.match(workflow, /stable_ibkr_source_rotation:[\s\S]*?default: false/);
assert.match(workflow, /inputs\.platform == 'ibkr' && inputs\.stable_ibkr_source_rotation && secrets\.IBKR_ACCOUNT_FACTS_STABLE_ROTATIONS_JSON/);
const slots = [primary, secondary, tertiary, fourth];
const dailyKeys = slots.map(b => ({
  account_key: b.account_key, target_key: [b.service_name, "example", b.account_scope, "0".repeat(32)].join("|"),
}));
const requests = slots.map(({ account_scope, account_selector, service_name, deployment_selector, target_id }, i) => ({
  account_scope, account_selector, service_name, deployment_selector, target_id,
  daily_required: i === 0, ...(i === 0 ? dailyKeys[i] : {}),
  source_binding: { kind: "deployment_runtime_account", id: String(i + 1).repeat(64) },
}));
const dailyRows = slots.map((b, i) => ({
  ...(i ? { platform: "ibkr" } : {}), target_id: b.target_id, ...dailyKeys[i],
  source_binding_id: b.source_binding.id, strategy_profile: "example",
}));
const otherDaily = { platform: "firstrade", target_id: firstrade.target_id, account_key: firstrade.account_key,
  source_binding_id: firstrade.source_binding.id, strategy_profile: "example", target_key: "other|example|live" };
const registry = { schema_version: "qsl_runtime_daily_bindings.v1", bindings: [...dailyRows, otherDaily] };
const batch = (overrides = {}) => {
  const result = runSourceRotationApply({
    stable: true, request: requests, rows: [...slots, firstrade], daily: registry, ...overrides,
  });
  assert.doesNotMatch(result.stdout + result.stderr, /U0000000[1-4]|primary|secondary|tertiary|fourth|ibkr-placeholder-service|[a-f0-9]{64}/);
  return result;
};
const conflictingMode = batch({ inspect: true });
assert.equal(conflictingMode.status, 1);
assert.match(conflictingMode.stdout, /reason=stable_rotation_mode_invalid/);
assert.deepEqual(conflictingMode.calls, []);
const malformed = batch({ stableJson: "synthetic-sealed-input" });
assert.equal(malformed.status, 1);
assert.match(malformed.stdout, /reason=stable_rotation_unavailable/);
assert.match(malformed.stderr, /SyntaxError: invalid JSON input/);
assert.doesNotMatch(malformed.stdout + malformed.stderr, /synthetic|sealed-input/);
assert.ok(!malformed.calls.some(call => call.includes("kv key put")));
const batchPreview = batch({ preview: true });
assert.equal(batchPreview.status, 0, batchPreview.stdout + batchPreview.stderr);
assert.match(batchPreview.stdout, /facts_changes=4 daily_registered=4 daily_changes=4[\s\S]*status=preview reason=none/);
assert.ok(!batchPreview.calls.some(call => call.includes("kv key put")));
const primaryOnly = { ...registry, bindings: [dailyRows[0]] };
const primaryPreview = batch({ preview: true, daily: primaryOnly });
assert.equal(primaryPreview.status, 0);
assert.match(primaryPreview.stdout, /daily_registered=1/);
const twoRequired = requests.map((r, i) => i === 1 ? { ...r, daily_required: true, ...dailyKeys[i] } : r);
assert.equal(batch({ preview: true, request: twoRequired }).status, 0);
for (const preview of [true, false]) {
  const wrongSlot = batch({ preview, daily: { ...registry, bindings: [dailyRows[1]] } });
  assert.equal(wrongSlot.status, 1);
  assert.match(wrongSlot.stdout, /reason=daily_registration_missing daily_registered=1/);
  assert.ok(!wrongSlot.calls.some(call => call.includes("kv key put")));
  const missingAdditional = batch({ preview, daily: primaryOnly, request: twoRequired });
  assert.equal(missingAdditional.status, 1);
  assert.match(missingAdditional.stdout, /reason=daily_registration_missing/);
  assert.ok(!missingAdditional.calls.some(call => call.includes("kv key put")));
  for (const [slot, change] of [
    [0, { target_key: dailyKeys[0].target_key.slice(0, -1) + "1" }],
    [1, { account_key: tertiary.account_key }],
    [0, { account_key: undefined }],
    [1, { target_key: undefined }],
  ]) {
    const request = twoRequired.map((r, i) => i === slot ? { ...r, ...change } : r);
    const denied = batch({ preview, request });
    assert.equal(denied.status, 1);
    assert.match(denied.stdout, /status=blocked reason=daily_registration_mismatch$/m);
    assert.ok(!denied.calls.some(call => call.includes("kv key put")));
  }
}
const applied = batch();
assert.equal(applied.status, 0, applied.stdout + applied.stderr);
assert.match(applied.stdout, /status=applied/);
assert.equal(applied.putCount, 1);
assert.deepEqual(applied.store.bindings, [...slots.map((b, i) => ({
  ...b, source_binding: requests[i].source_binding, history_source_binding_ids: [b.source_binding.id],
})), firstrade]);
assert.deepEqual(applied.daily.bindings, [...dailyRows.map((b, i) => ({
  ...b, source_binding_id: requests[i].source_binding.id,
})), otherDaily]);
// Facts already rotated by the single-slot mode; the daily row still holds the previous id.
const lagged = { ...primary, source_binding: { ...primary.source_binding, id: "8".repeat(64) },
  history_source_binding_ids: [primary.source_binding.id] };
const laggedRows = [lagged, secondary, tertiary, fourth, firstrade];
const lagRepair = batch({ rows: laggedRows });
assert.equal(lagRepair.status, 0, lagRepair.stdout + lagRepair.stderr);
assert.deepEqual(lagRepair.daily, applied.daily);
assert.deepEqual(lagRepair.store.bindings[0].source_binding, requests[0].source_binding);
assert.deepEqual(lagRepair.store.bindings[0].history_source_binding_ids, [primary.source_binding.id, "8".repeat(64)]);
// A previous source from a different target cannot authorize this repair.
const foreignHistory = batch({
  rows: [lagged, { ...secondary, history_source_binding_ids: ["f".repeat(64)] }, tertiary, fourth, firstrade],
  daily: { ...registry, bindings: [{ ...dailyRows[0], source_binding_id: "f".repeat(64) }] },
});
assert.equal(foreignHistory.status, 1);
assert.match(foreignHistory.stdout, /reason=daily_binding_mismatch/);
assert.ok(!foreignHistory.calls.some(call => call.includes("kv key put")));
const replay = batch({ rows: applied.store.bindings, daily: applied.daily });
assert.equal(replay.status, 0);
assert.match(replay.stdout, /status=unchanged/);
assert.ok(!replay.calls.some(call => call.includes("kv key put")));
for (const other of [{ ...otherDaily, platform: "unknown" }, { ...otherDaily, target_key: "bad service|example|live" }]) {
  const invalid = batch({ daily: { ...registry, bindings: [...dailyRows, other] } });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stdout, /reason=daily_registry_invalid/);
  assert.ok(!invalid.calls.some(call => call.includes("kv key put")));
}
for (const readback of ["ok", "daily_not_found"]) {
  const missing = batch({ daily: null, readback });
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /reason=daily_registration_missing daily_registered=0/);
  assert.ok(!missing.calls.some(call => call.includes("kv key put")));
  assert.equal(missing.daily, null);
}
const partial = batch({ readback: "daily_mismatch" });
assert.equal(partial.status, 1);
assert.match(partial.stdout, /binding_readback_mismatch/);
assert.equal(partial.putCount, 0);
const interrupted = batch({ rows: laggedRows, readback: "facts_write_failed" });
assert.equal(interrupted.status, 1);
assert.match(interrupted.stdout, /reason=binding_write_failed/);
assert.deepEqual(interrupted.daily, lagRepair.daily);
assert.deepEqual(interrupted.store.bindings, laggedRows);
const resume = batch({ rows: interrupted.store.bindings, daily: interrupted.daily });
assert.equal(resume.status, 0);
assert.deepEqual(resume.store, lagRepair.store);
assert.equal(resume.putCount, 1);
assert.ok(!resume.calls.some(call => call.includes("kv key put runtime_daily_bindings")));
for (const invalid of [
  { daily: null, readback: "daily_read_failed" },
  { daily: { ...registry, bindings: [{ ...dailyRows[0], unexpected: true }] } },
  { request: requests.slice(1) },
  { request: requests.map(r => ({ ...r, daily_required: false })) },
  { request: [...requests.slice(0, 3), { ...requests[3], daily_required: undefined }] },
  { request: [requests[1], ...requests.slice(1)] },
  { request: [{ ...requests[0], service_name: "different" }, ...requests.slice(1)] },
  { request: [{ ...requests[0], account_selector: undefined }, ...requests.slice(1)] },
  { request: [{ ...requests[0], source_binding: requests[1].source_binding }, ...requests.slice(1)] },
  { request: { target_id: primary.target_id, project_id: "example-project" } },
  { daily: { ...registry, bindings: [{ ...dailyRows[0], source_binding_id: "f".repeat(64) }] } },
  { daily: { ...registry, bindings: [{ ...dailyRows[0], account_key: secondary.account_key }] } },
  { daily: { ...registry, bindings: [dailyRows[0], dailyRows[0]] } },
]) {
  const denied = batch(invalid);
  assert.equal(denied.status, 1);
  assert.ok(!denied.calls.some(call => call.includes("kv key put")));
}

const rotateMismatch = runSourceRotationApply({ readback: "mismatch" });
assert.equal(rotateMismatch.status, 1);
assert.match(rotateMismatch.stdout, /status=blocked reason=binding_readback_mismatch/);
assert.equal(rotateMismatch.putCount, 1);
assert.equal(rotateMismatch.calls.length, 15);

const rotateReadbackFail = runSourceRotationApply({ readback: "fail" });
assert.equal(rotateReadbackFail.status, 1);
assert.match(rotateReadbackFail.stdout, /status=blocked reason=binding_readback_failed/);
assert.equal(rotateReadbackFail.putCount, 1);
assert.equal(rotateReadbackFail.calls.length, 15);
assert.match(workflow, /preview_ibkr_source_rotation:[\s\S]*?default: false/);

const rotateTempDir = mkdtempSync(join(tmpdir(), "ibkr-rotate-bindings-"));
try {
  const existingDoc = { schema_version: schema, bindings: [primary, secondary, tertiary] };
  const rotatedOk = rotateIbkrAccountFactsBindings(existingDoc, [
    { target_id: primary.target_id, source_binding: { kind: "deployment_runtime_account", id: "1".repeat(64) } },
  ], { apply: true });
  assert.equal(rotatedOk.ok, true);
  assert.equal(rotatedOk.status, "rotated");
  assert.equal(rotatedOk.counts.rotated_count, 1);
  assert.equal(rotatedOk.proposed.bindings[0].source_binding.id, "1".repeat(64));
  assert.deepEqual(rotatedOk.proposed.bindings[0].history_source_binding_ids, [primary.source_binding.id]);

  const rotatedAgain = rotateIbkrAccountFactsBindings(rotatedOk.proposed, [
    { target_id: primary.target_id, source_binding: { kind: "deployment_runtime_account", id: "4".repeat(64) } },
  ], { apply: true });
  assert.equal(rotatedAgain.ok, true);
  assert.deepEqual(rotatedAgain.proposed.bindings[0].history_source_binding_ids, [
    primary.source_binding.id,
    "1".repeat(64),
  ]);

  const rotatedBack = rotateIbkrAccountFactsBindings(rotatedAgain.proposed, [
    { target_id: primary.target_id, source_binding: { kind: "deployment_runtime_account", id: primary.source_binding.id } },
  ], { apply: true });
  assert.equal(rotatedBack.ok, true);
  assert.deepEqual(rotatedBack.proposed.bindings[0].history_source_binding_ids, [
    "1".repeat(64),
    "4".repeat(64),
  ]);

  const conflict = rotateIbkrAccountFactsBindings(existingDoc, [
    { target_id: primary.target_id, source_binding: { kind: "deployment_runtime_account", id: secondary.source_binding.id } },
  ]);
  assert.equal(conflict.ok, false);
  assert.equal(conflict.reason, "existing_binding_conflict");

  const unknownTarget = rotateIbkrAccountFactsBindings(existingDoc, [
    { target_id: "ibkr-unknown", source_binding: { kind: "deployment_runtime_account", id: "2".repeat(64) } },
  ]);
  assert.equal(unknownTarget.ok, false);
  assert.equal(unknownTarget.reason, "target_match_invalid");

  const existingFile = join(rotateTempDir, "existing.json");
  const outFile = join(rotateTempDir, "out.json");
  writeFileSync(existingFile, JSON.stringify(existingDoc));
  const cliResult = spawnSync(
    process.execPath,
    [join(root, "web/strategy-switch-console/prepare_ibkr_account_facts_bindings.mjs"), "--rotate", existingFile, outFile, "true"],
    {
      env: {
        ...process.env,
        IBKR_ACCOUNT_FACTS_ROTATIONS_JSON: JSON.stringify([
          { target_id: secondary.target_id, source_binding: { kind: "deployment_runtime_account", id: "3".repeat(64) } },
        ]),
      },
      encoding: "utf8",
    },
  );
  assert.equal(cliResult.status, 0, cliResult.stderr);
  assert.match(cliResult.stdout, /status=rotated reason=none .* rotated_count=1/);
  assert.equal(JSON.parse(readFileSync(outFile, "utf8")).bindings[1].source_binding.id, "3".repeat(64));
} finally {
  rmSync(rotateTempDir, { recursive: true, force: true });
}
console.log("IBKR source rotation preview: 15 acceptance/rejection cases without KV writes and 2 unchanged default-path mock write controls passed");
