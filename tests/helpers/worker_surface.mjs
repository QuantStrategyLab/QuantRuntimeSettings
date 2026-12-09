import { readFile, readdir } from "node:fs/promises";

const ROOT = new URL("../../web/strategy-switch-console/", import.meta.url);

/**
 * Load the Worker + runtime_support (+ optional DO) surface used by contract scans.
 * Prefer symbol/route coverage over exact relative import strings.
 *
 * @param {{
 *   includeDurableObject?: boolean,
 *   applicationModules?: string[],
 * }} [options]
 * `applicationModules` are paths under strategy-switch-console/ (e.g.
 * `application/account_diagnosis/http.js`) appended into wiredSource so
 * Strangler extracts remain visible to contract scans.
 */
export async function loadWorkerSurface({
  includeDurableObject = false,
  applicationModules = [],
} = {}) {
  const workerSource = await readFile(new URL("worker.js", ROOT), "utf8");
  const supportFacade = await readFile(new URL("application/worker/runtime_support.js", ROOT), "utf8");
  const supportSource = `${supportFacade}\n${await readDirectorySources("application/worker/runtime_support")}`;
  const durableFacade = includeDurableObject
    ? await readFile(new URL("application/runtime_instances/durable_object.js", ROOT), "utf8")
    : "";
  const durableSource = includeDurableObject
    ? `${durableFacade}\n${await readDirectorySources("application/runtime_instances/durable_object")}`
    : "";
  const moduleSources = [];
  for (const rel of applicationModules) {
    moduleSources.push(await readFile(new URL(rel, ROOT), "utf8"));
  }
  const extraSource = moduleSources.join("\n");
  return {
    workerSource,
    supportSource,
    durableSource,
    moduleSources,
    extraSource,
    wiredSource: `${workerSource}\n${supportSource}\n${durableSource}\n${extraSource}`,
  };
}

/** Concatenated sources of the split sibling modules under `relDir`. */
async function readDirectorySources(relDir) {
  let names = [];
  try { names = await readdir(new URL(`${relDir}/`, ROOT)); } catch { return ""; }
  const parts = [];
  for (const name of names.filter(name => name.endsWith(".js")).sort()) {
    parts.push(await readFile(new URL(`${relDir}/${name}`, ROOT), "utf8"));
  }
  return parts.join("\n");
}

/** True if worker or runtime_support imports a module whose path ends with `modulePathSuffix`. */
export function surfaceImportsModule(surface, modulePathSuffix) {
  const needle = modulePathSuffix.replace(/\\/g, "/");
  const patterns = [
    new RegExp(`from\\s+["'][^"']*${escapeRegExp(needle)}["']`),
    new RegExp(`import\\s+\\([^)]*["'][^"']*${escapeRegExp(needle)}["']`),
  ];
  return patterns.some((re) => re.test(surface.workerSource) || re.test(surface.supportSource));
}

/** True if `function name(` / `async function name(` appears in any surface source. */
export function surfaceDefinesFunction(surface, name) {
  const pattern = new RegExp(`(?:export )?(?:async )?function ${escapeRegExp(name)}\\(`);
  const extras = Array.isArray(surface.moduleSources) && surface.moduleSources.length
    ? surface.moduleSources
    : [surface.extraSource || ""];
  return [surface.workerSource, surface.supportSource, surface.durableSource, ...extras]
    .some((source) => pattern.test(source));
}

export function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
