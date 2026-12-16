import { dormantAccount } from "../runtime_control_config/helpers.js";
import { runtimeReadbackProjection } from "../console_api/runtime_readback.js";
import { factsObservedAt, factsRowFor, platformLabel } from "./accounts.js";
import { readbackTargets } from "./readback.js";
import { displayName } from "../../display_names.js";
import { RUNTIME_TARGETS } from "../../config.js";

export function isDormantTarget(target, registry = RUNTIME_TARGETS) {
  const { platform, key, config } = target;
  const id = config?.runtime_status_target_id;
  if (id?.startsWith(platform + ".") && registry[id]) return registry[id].desired_state === "dormant";
  return dormantAccount(platform, key, registry);
}

function optionsFor(targets) {
  const options = {};
  for (const target of targets) (options[target.platform] ??= []).push(target.config);
  return options;
}

export function portfolioScope(config, registry = RUNTIME_TARGETS) {
  if (!config.ok) return { activeConfig: config, active: [], dormant: [] };
  const active = [], dormant = [];
  for (const target of readbackTargets(config.value)) {
    (isDormantTarget(target, registry) ? dormant : active).push(target);
  }
  const activeConfig = { ...config, value: { ...config.value, options: optionsFor(active) } };
  return { activeConfig, active, dormant, registry, dormantOptions: optionsFor(dormant) };
}

function lastNav(target, model) {
  const row = factsRowFor(model, target);
  const observed_at = factsObservedAt(row);
  if (!observed_at || row.identity_mismatch || row.balances?.length !== 1) return null;
  const { currency, net_assets: amount } = row.balances[0];
  if (typeof amount !== "string" || !/^-?(0|[1-9]\d*)(\.\d+)?$/.test(amount)) return null;
  if (typeof currency !== "string" || !/^[A-Z]{3,4}$/.test(currency)) return null;
  return { amount, currency, observed_at };
}

const labelFor = platform => displayName("platforms", platform, "en", platformLabel(platform));

function driftReason(rt) {
  if (rt.observed_state === "drift") return rt.observed_reason;
  // The effective gates can be incomplete even when a current deployment reports enablement.
  if (rt.runtime_enabled === true && rt.coverage?.identity_verified === true && rt.coverage.serving_revision_confirmed === true) {
    return "runtime_enabled";
  }
  return null;
}

// Some declared targets have no runtime or private account option. Count each intent
// once and attach only observations resolved through the configured account roster.
export function dormantRoster(groups, registry = RUNTIME_TARGETS) {
  const observations = new Map(groups.map(group => [group.platform, group]));
  const counts = new Map();
  for (const [id, intent] of Object.entries(registry)) {
    if (intent.desired_state !== "dormant") continue;
    const [platform] = id.split(".");
    counts.set(platform, (counts.get(platform) ?? 0) + 1);
  }
  return [...counts].map(([platform, count]) => {
    const group = observations.get(platform);
    return { platform, platform_label: labelFor(platform), count, last_nav: group?.last_nav.slice(0, count) ?? [] };
  });
}

// The full roster must participate in runtime binding checks, even for a single dormant target.
export function dormantSummary(targets, model, accounts, snapshot, now) {
  const groups = new Map(), drift = [];
  for (const target of targets) {
    const { platform, key } = target;
    const group = groups.get(platform) ?? { platform, platform_label: labelFor(platform), count: 0, last_nav: [] };
    group.count++;
    const nav = lastNav(target, model);
    if (nav) group.last_nav.push(nav);
    groups.set(platform, group);
    const account = { ...target.config, platform, key };
    const rt = runtimeReadbackProjection(account, accounts, snapshot, now);
    const reason = driftReason(rt);
    if (reason) drift.push({ target, reason });
  }
  return { groups: [...groups.values()], drift };
}

export function driftNeed({ target, reason }) {
  const label = labelFor(target.platform);
  const id = `dormant:${target.id}`;
  return {
    id,
    kind: "config_drift",
    severity: "warning",
    target_id: target.id,
    title: `${label} · Dormant target drift`,
    detail: `Detected ${reason.replaceAll("_", " ")}. Review runtime settings for ${target.id}.`,
    action: { label: "Review runtime", route: `/?page=decisions&decision=${encodeURIComponent(id)}` },
  };
}
