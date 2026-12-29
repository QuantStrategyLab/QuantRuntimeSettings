// Restore the console Worker version that was live before the current one.
// One deployment request at most: no force and no retry, because a failed or
// unknown answer after the request may still have changed the live version.
// Worker code only. Secrets and KV data keep their current values.
import { pathToFileURL } from "node:url";

const WORKER = "qsl-strategy-switch-console";
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function liveVersion(deployment) {
  const versions = deployment?.versions;
  if (!UUID.test(deployment?.id ?? "") || !Array.isArray(versions) || versions.length !== 1
    || versions[0]?.percentage !== 100 || !UUID.test(versions[0]?.version_id ?? "")) return null;
  return versions[0].version_id;
}

export function previousVersion(deployments) {
  const current = liveVersion(deployments?.[0]);
  if (!current) return null;
  const target = deployments.slice(1).map(liveVersion).find(version => version && version !== current);
  return target ? { current, target } : null;
}

export async function rollback({ env, fetch }) {
  let stage = "configuration";
  let requested = false;
  try {
    const token = env.CLOUDFLARE_API_TOKEN;
    const account = env.CLOUDFLARE_ACCOUNT_ID ?? "";
    if (env.GITHUB_REF !== "refs/heads/main" || !token || !/^[0-9a-f]{32}$/i.test(account)) throw new Error();
    const base = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/${WORKER}/deployments`;
    const call = async (path, options = {}) => {
      const response = await fetch(base + path, {
        redirect: "error", signal: AbortSignal.timeout(15000), ...options,
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
      });
      const body = response.ok ? await response.json() : null;
      if (body?.success !== true) throw new Error();
      return body.result;
    };
    stage = "read_deployments";
    const versions = previousVersion((await call(""))?.deployments);
    stage = "previous_version_not_found";
    if (!versions) throw new Error();
    stage = "request";
    requested = true;
    await call("?force=false", { method: "POST", body: JSON.stringify({
      strategy: "percentage", versions: [{ version_id: versions.target, percentage: 100 }],
      annotations: { "workers/message": "Restore the previous console version" },
    }) });
    stage = "read_back";
    if (liveVersion((await call(""))?.deployments?.[0]) !== versions.target) throw new Error();
    return { status: "restored", replaced_version: versions.current, version: versions.target };
  } catch {
    // Never print the provider's answer: it can contain account data.
    return { status: "failed", stage, outcome: requested ? "UNKNOWN_CHECK_LIVE_VERSION" : "NOT_ATTEMPTED" };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await rollback({ env: process.env, fetch });
  console.log(JSON.stringify(result));
  if (result.status !== "restored") process.exitCode = 1;
}
