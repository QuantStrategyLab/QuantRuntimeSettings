#!/usr/bin/env node
/**
 * Emit a redacted summary of non-sensitive repository configuration variables
 * for QuantRuntimeSettings. Never prints raw URLs, hosts, tokens, or secrets.
 */
import { pathToFileURL } from "node:url";

const SAFE_TZ_RE = /^[A-Za-z0-9._/+-]{1,64}$/;

export function summarizeTimeZone(raw) {
  const text = String(raw || "").trim();
  if (!text) return { configured: false, value: null };
  return {
    configured: true,
    value: SAFE_TZ_RE.test(text) ? text : "[redacted]",
  };
}

export function summarizeUrl(raw) {
  const text = String(raw || "").trim();
  if (!text) return { configured: false, valid_https_url: false, has_path: false };
  try {
    const parsed = new URL(text);
    return {
      configured: true,
      valid_https_url: parsed.protocol === "https:" && Boolean(parsed.host),
      has_path: Boolean(parsed.pathname && parsed.pathname !== "/"),
    };
  } catch {
    return { configured: true, valid_https_url: false, has_path: false };
  }
}

export function buildReport(env = process.env) {
  return {
    generated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    console_time_zone: summarizeTimeZone(env.CONSOLE_TIME_ZONE),
    strategy_switch_console_url: summarizeUrl(env.STRATEGY_SWITCH_CONSOLE_URL),
    market_benchmark_sync_url: summarizeUrl(env.MARKET_BENCHMARK_SYNC_URL),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(`${JSON.stringify(buildReport(process.env), null, 2)}\n`);
}
