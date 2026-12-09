// GitHub variable and organisation login helpers extracted from runtime_support.js.
import { DEFAULT_VARIABLE_SCOPES as DEFAULT_VARIABLE_SCOPE } from "../../../config.js";
import { cleanGithubOrg, uniqueStrings } from "../../auth/identity_lists.js";
import { GITHUB_API_TIMEOUT_MS } from "./constants.js";
import { fetchWithTimeout } from "./net_utils.js";

export async function fetchGithubVariables(token, repository, scope, githubEnvironment, { reportReadErrors = false, onReadFailure = () => {} } = {}) {
  const apiUrl = githubVariablesUrl(repository, scope, githubEnvironment);
  const values = new Map();
  // Evidence-aware readers opt in. Other callers retain their existing fallback.
  const failed = (reason = "read_failed") => { onReadFailure(reason); return reportReadErrors ? null : new Map(); };
  if (!apiUrl) return failed();
  try {
    // Follow the variable-list pages, never arbitrary URLs returned by an upstream.
    for (let page = 1; ; page += 1) {
      const response = await fetchWithTimeout(`${apiUrl}?per_page=100&page=${page}`, {
        headers: githubHeaders(token),
      });
      if (!response.ok) return failed([401, 403].includes(response.status) ? "permission_denied" : "read_failed");
      const payload = await response.json();
      if (!Array.isArray(payload?.variables)) return failed();
      for (const item of payload.variables) {
        if (typeof item.name === "string" && typeof item.value === "string") values.set(item.name, item.value);
      }
      if (!response.headers.get("Link")?.includes('rel="next"')) return values;
    }
  } catch {
    return failed();
  }
}

export function githubVariablesUrl(repository, scope, githubEnvironment) {
  const [owner, repo] = String(repository || "").split("/");
  if (!owner || !repo) return "";
  const base = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  if (scope === "environment") {
    if (!githubEnvironment) return "";
    return `${base}/environments/${encodeURIComponent(githubEnvironment)}/variables`;
  }
  return `${base}/actions/variables`;
}

export function resolveVariableScope(platform, option) {
  const configured = String(option?.variable_scope || "").trim();
  if (configured && configured !== "default") return configured;
  return DEFAULT_VARIABLE_SCOPE[platform] || "repository";
}

export function resolveGithubEnvironment(platform, option, variableScope) {
  if (variableScope !== "environment") return "";
  const configured = String(option?.github_environment || "").trim();
  if (configured) return configured;
  const targetName = String(option?.target_name || option?.key || "").trim();
  if (!targetName) return "";
  if (platform === "longbridge") return `longbridge-${targetName.toLowerCase()}`;
  return targetName;
}

export function githubHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "User-Agent": "QuantRuntimeSettings-StrategySwitchConsole",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

export async function fetchGithubOrgLogins(token, timeoutMs = GITHUB_API_TIMEOUT_MS) {
  const orgs = [];
  for (let page = 1; page <= 5; page += 1) {
    const response = await fetchWithTimeout(`https://api.github.com/user/orgs?per_page=100&page=${page}`, {
      headers: githubHeaders(token),
    }, timeoutMs);
    if (!response.ok) return orgs;
    const payload = await response.json();
    if (!Array.isArray(payload) || !payload.length) break;
    for (const org of payload) {
      const login = cleanGithubOrg(org?.login || "", "github org");
      if (login) orgs.push(login);
    }
    if (payload.length < 100) break;
  }
  return uniqueStrings(orgs);
}
