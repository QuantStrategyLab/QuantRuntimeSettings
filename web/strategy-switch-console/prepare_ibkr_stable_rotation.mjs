import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runtimeDailyRegistryEntries } from "./application/runtime_daily_projection/helpers.js";
import { inspectIbkrAccountFactsConfiguration } from "./inspect_ibkr_account_facts_configuration.mjs";
import { rotateIbkrAccountFactsBindings } from "./prepare_ibkr_account_facts_bindings.mjs";

const dir = process.argv[2];
const read = (name) => JSON.parse(readFileSync(join(dir, name), "utf8"));
const write = (name, value) => writeFileSync(join(dir, name), JSON.stringify(value), { mode: 0o600, flag: "wx" });

function stop(reason) {
  console.log(`status=blocked reason=${reason}`);
  process.exit(1);
}

function prepareDaily(registry, existing, proposed, requests) {
  let entries;
  try { entries = runtimeDailyRegistryEntries(registry); }
  catch { stop("daily_registry_invalid"); }
  const registered = new Map();
  let changed = 0;
  const bindings = entries.map(({ item, platform, target }) => {
    if (platform !== "ibkr") return item;
    const current = existing.bindings.find(b => b.platform === "ibkr" && b.target_id === item.target_id);
    const next = proposed.bindings.find(b => b.platform === "ibkr" && b.target_id === item.target_id);
    if (!current || !next || current.account_key !== item.account_key
        || target.service !== current.service_name || target.account_scope !== current.account_scope
        // A daily row may lag the facts binding by earlier rotations; those ids are in its history.
        || ![current.source_binding.id, next.source_binding.id, ...(current.history_source_binding_ids || [])]
          .includes(item.source_binding_id)) {
      stop("daily_binding_mismatch");
    }
    registered.set(item.target_id, item);
    if (item.source_binding_id === next.source_binding.id) return item;
    changed++;
    return { ...item, source_binding_id: next.source_binding.id };
  });
  for (const field of ["target_id", "target_key", "source_binding_id"]) {
    if (new Set(bindings.map(item => item[field])).size !== bindings.length) stop("daily_binding_collision");
  }
  for (const request of requests) {
    if (!request.daily_required) continue;
    const item = registered.get(request.target_id);
    if (!item) stop(`daily_registration_missing daily_registered=${registered.size}`);
    if (request.target_key !== item.target_key || request.account_key !== item.account_key) {
      stop("daily_registration_mismatch");
    }
  }
  if (changed) write("next-daily.json", { ...registry, bindings });
  return { registered: registered.size, changed };
}

try {
  const existing = read("account-facts-bindings.json");
  const inspection = inspectIbkrAccountFactsConfiguration(read("account-options.json"), existing);
  if (!inspection.ok || inspection.counts.binding_count !== 4) stop("ibkr_inventory_mismatch");
  const requests = JSON.parse(process.env.IBKR_ACCOUNT_FACTS_STABLE_ROTATIONS_JSON);
  // The sealer always sends primary first, followed by the three additional slots.
  if (!Array.isArray(requests) || requests.length !== 4 || requests[0]?.daily_required !== true
      || !requests.every(r => typeof r?.daily_required === "boolean"
        && r.account_selector && r.service_name && r.account_scope && r.deployment_selector)) {
    stop("stable_rotation_invalid");
  }
  const rotation = rotateIbkrAccountFactsBindings(existing,
    requests.map(({ daily_required, target_key, account_key, ...binding }) => binding));
  if (!rotation.ok) stop(rotation.reason);
  const { registered, changed } = prepareDaily(read("daily.json"), existing, rotation.proposed, requests);
  const count = rotation.counts.rotated_count;
  if (count) write("next-bindings.json", rotation.proposed);
  console.log(`status=prepared facts_changes=${count} daily_registered=${registered} daily_changes=${changed}`);
} catch (error) {
  // JSON parser messages can quote sealed input and filesystem errors can include paths.
  const message = error instanceof SyntaxError ? "invalid JSON input"
    : error.syscall && error.code ? `${error.syscall} failed (${error.code})`
    : "failed to prepare stable rotation";
  console.error(`${error.name}: ${message}`);
  stop("stable_rotation_unavailable");
}
