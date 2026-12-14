#!/usr/bin/env node
/**
 * Read-only diagnostic for account-facts snapshot coverage.
 *
 * Mints a short-lived HMAC-SHA256 `__readonly_verify` cookie from
 * VERIFY_SESSION_SECRET, calls GET /api/account-facts against
 * STRATEGY_SWITCH_CONSOLE_URL, and prints a strictly redacted per-account
 * table (platform, logical account_key, binding_status, data_status,
 * coverage_status, reason, observed age). Never outputs balances, NAV,
 * positions, raw broker account numbers, target/binding IDs, or secrets.
 */

import { createHmac } from "node:crypto";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const RAW_ACCOUNT_RE = /(?<![A-Za-z0-9])(?:DU?\d{5,}|\d{7,})(?![A-Za-z0-9])/gi;

function base64UrlEncode(input) {
  return Buffer.from(input).toString("base64url");
}

export function buildReadonlyVerifyCookie(baseUrl, secret, { nowSec = Math.floor(Date.now() / 1000), ttlSeconds = 120 } = {}) {
  const cleanSecret = String(secret || "").trim();
  if (cleanSecret.length < 16) {
    throw new Error("VERIFY_SESSION_SECRET must be at least 16 characters");
  }
  const origin = new URL(String(baseUrl || "").trim()).origin.replace(/\/+$/, "");
  const ttl = Math.min(300, Math.max(30, Math.trunc(Number(ttlSeconds) || 120)));
  const payload = base64UrlEncode(JSON.stringify({
    iss: "cloud-deploy-kit",
    role: "readonly_verify",
    aud: origin,
    iat: nowSec,
    exp: nowSec + ttl,
  }));
  const signature = createHmac("sha256", cleanSecret).update(payload).digest("base64url");
  return `__readonly_verify=${encodeURIComponent(`${payload}.${signature}`)}`;
}

function redactKey(value) {
  const s = typeof value === "string" ? value.trim() : "";
  if (!s) return "unknown";
  return s.replace(RAW_ACCOUNT_RE, "[redacted]");
}

function observedAgeHours(row, nowMs) {
  const ts = row?.observed_finished_at || row?.observed_started_at || null;
  if (!ts) return null;
  const parsed = Date.parse(ts);
  if (!Number.isFinite(parsed)) return null;
  return Math.round(((nowMs - parsed) / 3600000) * 10) / 10;
}

function fallbackReason(row) {
  if (row?.identity_mismatch) return "identity_mismatch";
  if (row?.binding_status === "duplicate") return "duplicate_binding";
  if (row?.binding_status !== "bound") return row?.binding_reason || "binding_missing";
  if (row?.data_status === "unavailable") return "snapshot_missing_or_invalid";
  if (row?.data_status !== "fresh") return "snapshot_stale";
  return null;
}

export function projectCoverageReport(payload, nowMs = Date.now()) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.accounts)) {
    throw new Error("invalid account-facts payload: missing accounts array");
  }
  const assetCoverage = payload.asset_coverage && typeof payload.asset_coverage === "object"
    ? payload.asset_coverage
    : null;
  const coverageByKey = new Map();
  for (const entry of Array.isArray(assetCoverage?.accounts) ? assetCoverage.accounts : []) {
    if (!entry || typeof entry !== "object") continue;
    coverageByKey.set(`${entry.platform || ""}:${entry.account_key || ""}`, entry);
  }

  const accounts = payload.accounts.map((row) => {
    const platform = typeof row?.platform === "string" ? row.platform : "unknown";
    const accountKey = redactKey(row?.account_key);
    const cov = coverageByKey.get(`${row?.platform || ""}:${row?.account_key || ""}`) || null;
    const coverageStatus = typeof cov?.status === "string" ? cov.status : "unknown";
    const reason = cov && Object.hasOwn(cov, "reason") ? (cov.reason ?? null) : fallbackReason(row);
    return {
      platform,
      account_key: accountKey,
      broker_environment: typeof row?.broker_environment === "string" ? row.broker_environment : null,
      binding_status: typeof row?.binding_status === "string" ? row.binding_status : "unknown",
      binding_reason: typeof row?.binding_reason === "string" ? row.binding_reason : null,
      identity_mismatch: Boolean(row?.identity_mismatch),
      data_status: typeof row?.data_status === "string" ? row.data_status : "unknown",
      aggregation_status: typeof row?.aggregation_status === "string" ? row.aggregation_status : null,
      coverage_status: coverageStatus,
      reason,
      observation_date: typeof row?.observation_date === "string" ? row.observation_date : null,
      observed_age_hours: observedAgeHours(row, nowMs),
    };
  });

  accounts.sort((a, b) => a.platform.localeCompare(b.platform) || a.account_key.localeCompare(b.account_key));

  const includedCount = accounts.filter((a) => a.coverage_status === "included").length;
  const excludedCount = accounts.filter((a) => a.coverage_status === "excluded").length;
  const unavailableCount = accounts.filter((a) => a.coverage_status === "unavailable").length;
  const missingOrExcluded = accounts
    .filter((a) => a.coverage_status !== "included")
    .map(({ platform, account_key, binding_status, data_status, coverage_status, reason }) => ({
      platform,
      account_key,
      binding_status,
      data_status,
      coverage_status,
      reason,
    }));

  return {
    generated_at: new Date(nowMs).toISOString(),
    enabled: Boolean(payload.enabled),
    configured: Boolean(payload.configured),
    account_options_revision: payload.account_options_revision ?? null,
    totals_status: assetCoverage?.totals_status ?? payload.totals?.status ?? null,
    totals_reason: assetCoverage?.totals_reason ?? payload.totals?.reason ?? null,
    management_coverage_status: assetCoverage?.management_coverage_status ?? null,
    management_counts: assetCoverage?.management_counts ?? null,
    summary: {
      total_accounts: accounts.length,
      included: includedCount,
      excluded: excludedCount,
      unavailable: unavailableCount,
    },
    missing_or_excluded: missingOrExcluded,
    accounts,
  };
}

export function renderMarkdownSummary(report) {
  const lines = [
    "## Account-Facts Snapshot Coverage (Redacted Read-Only)",
    "",
    `- Generated at: \`${report.generated_at}\``,
    `- Totals status: \`${report.totals_status ?? "unknown"}\` (reason: \`${report.totals_reason ?? "none"}\`)`,
    `- Coverage: **${report.summary.included}/${report.summary.total_accounts}** included, ${report.summary.excluded} excluded, ${report.summary.unavailable} unavailable`,
    "",
    "| Platform | Account Key | Env | Binding | Data | Coverage | Reason | Obs Date | Age (h) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | ---: |",
  ];
  for (const a of report.accounts) {
    lines.push(
      `| ${a.platform} | \`${a.account_key}\` | ${a.broker_environment ?? "-"} | \`${a.binding_status}\` | \`${a.data_status}\` | \`${a.coverage_status}\` | \`${a.reason ?? "-"}\` | ${a.observation_date ?? "-"} | ${a.observed_age_hours ?? "-"} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export async function runDiagnostic({ env = process.env, fetchImpl = fetch, nowMs = Date.now() } = {}) {
  const baseUrl = String(env.STRATEGY_SWITCH_CONSOLE_URL || "").trim();
  const secret = String(env.VERIFY_SESSION_SECRET || "").trim();
  if (!baseUrl) throw new Error("STRATEGY_SWITCH_CONSOLE_URL is required");
  if (!secret) throw new Error("VERIFY_SESSION_SECRET is required");
  const origin = new URL(baseUrl).origin.replace(/\/+$/, "");
  const cookie = buildReadonlyVerifyCookie(origin, secret, {
    nowSec: Math.floor(nowMs / 1000),
    ttlSeconds: env.READONLY_TTL_SECONDS || 120,
  });
  const res = await fetchImpl(`${origin}/api/account-facts`, {
    method: "GET",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      Accept: "application/json",
      "User-Agent": "qrs-account-facts-coverage-diagnose/1.0",
    },
  });
  if (!res.ok) {
    throw new Error(`GET /api/account-facts returned HTTP ${res.status}`);
  }
  const payload = await res.json();
  return projectCoverageReport(payload, nowMs);
}

async function main() {
  const report = await runDiagnostic();
  const summaryPath = process.env.GITHUB_STEP_SUMMARY || "";
  if (summaryPath) {
    appendFileSync(summaryPath, renderMarkdownSummary(report), "utf8");
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    process.stderr.write(`diagnose-account-facts-coverage failed: ${err?.message || String(err)}\n`);
    process.exit(1);
  });
}
