// QSL Telegram bot, phase 1: module boundary and no-write structure test (TypeScript AST).
//
// An allowlist, not a denylist: the bot files may import only their own modules
// and the five read-only Desk projection handlers (named imports only), may call
// only the listed functions and methods, may touch `deps` and `env` only through
// the listed members, and may name no session reader. The bot dependency object
// that worker_deps.js hands over is checked the same way, including the storage
// functions it can reach. Mutated copies (canaries) prove the scan has teeth.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import worker, { __test } from "../web/strategy-switch-console/worker.js";
import { renderPerformance, renderPositions, safeDisplayText, num } from "../web/strategy-switch-console/application/telegram_bot/helpers.js";
import { BOT_READ_SESSION, TELEGRAM_WEBHOOK_PATH } from "../web/strategy-switch-console/application/telegram_bot/constants.js";

void worker;
const CONSOLE = path.resolve(import.meta.dirname, "../web/strategy-switch-console");
const BOT_DIR = path.join(CONSOLE, "application/telegram_bot");
const ts = createRequire(path.join(CONSOLE, "frontend/package.json"))("typescript");
const WORKER_LINES_BASELINE = 933; // worker.js line count before the bot; it must not grow.

const DESK_IMPORTS = new Map([
  ["../desk/accounts.js", ["deskAccountsResponse"]], ["../desk/overview.js", ["deskOverviewResponse"]],
  ["../desk/performance.js", ["deskPerformanceResponse"]], ["../desk/ribbon.js", ["deskRibbonResponse"]],
  ["../desk/switch_targets.js", ["deskSwitchTargetsResponse"]],
]);
const FILE_IMPORTS = {
  "constants.js": new Map(),
  "helpers.js": new Map([["./constants.js", "*"]]),
  "http.js": new Map([["./constants.js", "*"], ["./helpers.js", "*"], ...DESK_IMPORTS]),
};
const GLOBAL_CALLS = new Set(["Number", "String", "Date", "Math", "JSON", "Array", "Object", "Promise", "Boolean", "Response", "Request",
  "URL", "TextEncoder", "TextDecoder", "Blob", "Set", "Map", "Uint8Array", "Intl", "Error", "TypeError"]);
const ALLOWED_METHODS = new Set(["accounts", "all", "arrayBuffer", "at", "cancel", "decode", "desk", "digest", "encode", "exec", "filter",
  "forEach", "format", "freeze", "get", "getReader", "has", "includes", "isArray", "isFinite", "join", "json", "log", "map", "min",
  "now", "overview", "parse", "performance", "push", "read", "replace", "ribbon", "set", "slice", "split", "stringify", "targets",
  "test", "toFixed", "toISOString", "trim", "from", "isSafeInteger", "toLowerCase"]);
const DEPS_MEMBERS = new Set(["desk", "options", "handlers", "limiter", "now"]);
const ENV_MEMBERS = new Set(["TELEGRAM_WEBHOOK_SECRET", "OWNER_TELEGRAM_USER_ID", "QSL_GLOBAL_TELEGRAM_CHAT_ID", "CONSOLE_TIME_ZONE"]);
const ALLOWED_PATHS = new Set(["/api/desk/ribbon", "/api/desk/overview", "/api/desk/accounts", "/api/desk/performance", "/api/desk/switch/targets", "/?page=decisions"]);
// Names that must never appear in the bot files: session readers, write handlers, token and network primitives.
const FORBIDDEN_NAME = new RegExp(`^(?:${[
  "readSession", "deskAuth", "createDeskAuth", "requireSameOrigin", "runtimeInstanceCommand", "ownerQueueSources", "readbacks9a",
  "readOwnerQueueSources12A", "ownerDecisionQueueResponse", "session", "cookie", "cookies", "Cookie", "fetch", "XMLHttpRequest",
  "WebSocket", "EventSource", "importScripts", "eval", "Function", "require", "process", "globalThis",
  "(?:save|record|sync|dispatch|approve|claim|accept|revise|apply|confirm|stop|resume|rotate|delete|put|write|append)[A-Z_]\\w*",
  "\\w*(?:Switch|RuntimeStop|OwnerDecision|ResearchPromotion|Reconciliation|RiskProfile|AccountSettings|AdminConfig|ObservationRole|CashFlow|CredentialRotation)\\w*",
  "ux1\\w*", "readonlyVerify\\w*", "readonly_verify\\w*", "isReadonlyVerify\\w*", "\\w*[Tt]oken\\w*", "KV", "DurableObject",
].join("|")})$`);
const ALLOWED_NAMED = new Set(["deskSwitchTargetsResponse"]); // contains "Switch" but is the read-only targets projection.

/** Returns the violations of one module source. */
export function violations(source, fileName) {
  const out = [];
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const imports = FILE_IMPORTS[fileName] ?? new Map();
  const importedNames = new Set();
  const declared = new Set();
  const rootOf = (node) => { let n = node; while (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n) || ts.isCallExpression(n) || ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n)) n = n.expression; return n; };
  // Pass 1: imports and declared names.
  (function collect(n) {
    if (ts.isImportDeclaration(n)) {
      const from = n.moduleSpecifier.text;
      const clause = n.importClause;
      if (!imports.has(from)) out.push(`import ${from}`);
      else if (!clause || clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) out.push(`import form ${from}`);
      else for (const el of clause.namedBindings.elements) {
        importedNames.add(el.name.text);
        const allowed = imports.get(from);
        if (allowed !== "*" && !allowed.includes((el.propertyName ?? el.name).text)) out.push(`import name ${el.name.text} from ${from}`);
        if (el.propertyName) out.push(`import alias ${el.propertyName.text}`);
      }
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier) out.push("re-export");
    else if (ts.isImportEqualsDeclaration(n)) out.push("import equals");
    if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name) declared.add(n.name.text);
    if (ts.isParameter(n) || ts.isVariableDeclaration(n)) {
      const bind = (name) => { if (ts.isIdentifier(name)) declared.add(name.text); else name.elements.forEach((el) => { if (!ts.isOmittedExpression(el)) bind(el.name); }); };
      bind(n.name);
    }
    ts.forEachChild(n, collect);
  })(sf);
  // Pass 2: every use.
  (function visit(n) {
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) out.push("dynamic import");
    if (ts.isMetaProperty(n)) out.push("import.meta");
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      const callee = n.expression;
      if (ts.isIdentifier(callee)) {
        if (!(declared.has(callee.text) || importedNames.has(callee.text) || GLOBAL_CALLS.has(callee.text))) out.push(`call ${callee.text}`);
      } else if (ts.isPropertyAccessExpression(callee)) {
        const root = rootOf(callee);
        const isGlobalRoot = ts.isIdentifier(root) && GLOBAL_CALLS.has(root.text);
        if (!ALLOWED_METHODS.has(callee.name.text) && !isGlobalRoot) out.push(`method ${callee.name.text}`);
      } else if (ts.isParenthesizedExpression(callee)) {
        const leaves = [];
        (function gather(x) { if (ts.isBinaryExpression(x)) { gather(x.left); gather(x.right); } else if (ts.isParenthesizedExpression(x)) gather(x.expression); else leaves.push(x.getText()); })(callee.expression);
        for (const leaf of leaves) if (!["deps.now", "Date.now", "deps.limiter", "defaultLimiter"].includes(leaf)) out.push(`callee ${leaf}`);
      } else if (!ts.isArrowFunction(callee) && !ts.isFunctionExpression(callee)) out.push(`computed callee ${callee.getText().slice(0, 30)}`);
    }
    if (ts.isElementAccessExpression(n)) {
      const root = rootOf(n);
      // Computed member selection on the injected objects would bypass the member allowlist.
      if (ts.isIdentifier(root) && ["deps", "env", "request", "globalThis", "this"].includes(root.text)) out.push(`element access ${n.getText().slice(0, 30)}`);
    }
    if (ts.isPropertyAccessExpression(n)) {
      const root = rootOf(n);
      if (ts.isIdentifier(root) && root.text === "deps" && n.expression === root && !DEPS_MEMBERS.has(n.name.text)) out.push(`deps.${n.name.text}`);
      if (ts.isIdentifier(root) && root.text === "env" && n.expression === root && !ENV_MEMBERS.has(n.name.text)) out.push(`env.${n.name.text}`);
      if (FORBIDDEN_NAME.test(n.name.text) && !ALLOWED_NAMED.has(n.name.text)) out.push(`member ${n.name.text}`);
    }
    // Aliases or destructuring of the injected objects would bypass the member checks.
    if (ts.isVariableDeclaration(n) && n.initializer) {
      const init = n.initializer;
      if (ts.isIdentifier(init) && ["deps", "env", "request"].includes(init.text) && !ts.isObjectBindingPattern(n.name)) out.push(`alias of ${init.text}`);
      if (ts.isIdentifier(init) && ["deps", "env"].includes(init.text) && ts.isObjectBindingPattern(n.name)) {
        for (const el of n.name.elements) {
          const key = (el.propertyName ?? el.name).getText();
          if (!(init.text === "deps" ? DEPS_MEMBERS : ENV_MEMBERS).has(key)) out.push(`destructured ${init.text}.${key}`);
        }
      }
    }
    if (ts.isShorthandPropertyAssignment(n) && ["deps", "env"].includes(n.name.text)) out.push(`object carries ${n.name.text}`);
    if (ts.isIdentifier(n)) {
      const parent = n.parent;
      const isMember = (ts.isPropertyAccessExpression(parent) && parent.name === n) || (ts.isPropertyAssignment(parent) && parent.name === n)
        || (ts.isBindingElement(parent) && parent.propertyName === n);
      if (!isMember && FORBIDDEN_NAME.test(n.text) && !ALLOWED_NAMED.has(n.text)) out.push(`name ${n.text}`);
    }
    if (ts.isStringLiteralLike(n)) {
      const value = n.text;
      if (/^\/api|^\/\?/.test(value) && !ALLOWED_PATHS.has(value)) out.push(`path ${value}`);
      if (ts.isTemplateExpression(n)) out.push("template with expression");
      if (/admin\/config|risk-profiles|account-settings|observation-roles|cash-flows|research-promotion|reconciliation|owner-decisions|runtime-stop|\/sync\b/.test(value)) out.push(`text ${value.slice(0, 30)}`);
    }
    if (ts.isTemplateExpression(n) && /\/api|api\//.test(n.head.text)) out.push("template path");
    if (ts.isPropertyAssignment(n) && ts.isIdentifier(n.name) && n.name.text === "method" && ts.isStringLiteral(n.initializer) && !["GET", "sendMessage"].includes(n.initializer.text)) out.push(`method ${n.initializer.text}`);
    ts.forEachChild(n, visit);
  })(sf);
  return [...new Set(out)];
}

const files = readdirSync(BOT_DIR).filter((name) => name.endsWith(".js")).sort();
assert.deepEqual(files, ["constants.js", "helpers.js", "http.js"]);
const sources = Object.fromEntries(files.map((name) => [name, readFileSync(path.join(BOT_DIR, name), "utf8")]));
for (const name of files) assert.deepEqual(violations(sources[name], name), [], `${name} reaches a forbidden capability`);

// Canaries: each mutation must be caught.
const base = sources["http.js"];
const canaries = {
  "write handler import": `import { dispatchSwitch } from "../worker/runtime_support.js";\n${base}`,
  "owner decision handler": `import { recordOwnerDecisionResponse } from "../approval/http.js";\n${base}`,
  "namespace import": `import * as readback from "../desk/readback.js";\n${base}\nreadback.deskReadbackResponse(request, env, {});`,
  "namespace import of an allowed module": base.replace('import { deskRibbonResponse } from "../desk/ribbon.js";', 'import * as ribbon from "../desk/ribbon.js";'),
  "default import": `import session from "../auth/session.js";\n${base}`,
  "side-effect import": `import "../worker/runtime_support.js";\n${base}`,
  "re-export": `${base}\nexport { readSession } from "../auth/session.js";`,
  "session reader import": `import { readSession } from "../auth/session.js";\n${base}`,
  "session reader through deps": `${base}\nasync function leak(request, env, deps) { return deps.readSession(request, env); }`,
  "session reader through deps destructuring": `${base}\nasync function leak2(request, env, deps) { const { readSession } = deps; return readSession(request, env); }`,
  "deps alias": `${base}\nfunction leak3(deps) { const d = deps; return d.command({}); }`,
  "deps element access": `${base}\nfunction leak4(deps) { return deps["owner" + "Queue"]; }`,
  "deps command": `${base}\nfunction leak5(deps, env) { return deps.command(env, { action: "x" }); }`,
  "deps ownerQueueSources call": `${base}\nfunction leak6(deps, req, env) { return deps.ownerQueueSources(req, env, {}); }`,
  "write call by name": `${base}\nsaveAccountSettings(request, env);`,
  "outbound fetch": `${base}\nawait fetch("https://api.telegram.org/x");`,
  "dynamic import": `${base}\nawait import("../desk/readback.js");`,
  "write path": `${base}\nconst p = "/api/switch";`,
  "computed path": `${base}\nconst q = \`/api/\${"switch"}\`;`,
  "post read": `${base}\nconst r = new Request("https://x.invalid/api/desk/ribbon", { method: "POST" });`,
  "token env": `${base}\nconst t = env.RUNTIME_SETTINGS_DISPATCH_TOKEN;`,
  "env destructuring": `${base}\nfunction leak7(env) { const { SESSION_SECRET } = env; return SESSION_SECRET; }`,
  "desk write module": `import { deskReadbackResponse } from "../desk/readback.js";\n${base}`,
  "extra name from allowed module": base.replace('import { deskRibbonResponse } from "../desk/ribbon.js";', 'import { deskRibbonResponse, tapeOutcome } from "../desk/ribbon.js";'),
  "unknown method call": `${base}\nfunction leak8(store) { return store.put("k", "v"); }`,
  "unknown function call": `${base}\nfunction leak9() { return mystery(); }`,
};
for (const [name, source] of Object.entries(canaries)) assert.notDeepEqual(violations(source, "http.js"), [], `canary not detected: ${name}`);
assert.deepEqual(violations(base, "http.js"), []);

// The injected bot dependency object: exact keys, no session reader, read-only storage commands.
const botDeps = __test.deskN1Deps(BOT_READ_SESSION);
const REVIEWED_KEYS = ["auth", "now", "options", "profiles", "domains", "eligibility", "command", "factsBindings", "factsStored", "binanceFacts",
  "runtimeLifecycle", "ownerQueueSources", "readbacks9a", "cashFlows", "managementReadback", "daily", "runtimeDay"].sort();
assert.deepEqual(Object.keys(botDeps).sort(), REVIEWED_KEYS);
assert.equal(botDeps.ownerQueueSources, undefined);
assert.equal(botDeps.readbacks9a, undefined);
assert.equal(await botDeps.auth(), BOT_READ_SESSION);
for (const action of ["save_config", "runtime_stop", "switch", "account_facts_put"]) {
  await assert.rejects(botDeps.command({}, { action }), `storage command ${action} must be rejected`);
}
const depsSource = readFileSync(path.join(CONSOLE, "worker_deps.js"), "utf8");
const depsFile = ts.createSourceFile("worker_deps.js", depsSource, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
const fnBody = (name) => depsFile.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === name);
const calledIn = (fn) => { const names = new Set(); (function v(n) { if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) names.add(n.expression.text); ts.forEachChild(n, v); })(fn); return names; };
const STORAGE_READS = new Set(["loadAccountOptionsConfig", "loadStrategyProfilesConfig", "loadAccountFactsBindings", "loadStoredAccountFactsMap",
  "loadStoredBinanceAccountFacts", "aggregateRuntimeTargetLifecycleSources", "readAccountCashFlows", "deskN1ReadCommand", "readConfigJson",
  "readConfigJsonBatch", "readOwnerQueueSources12A", "deskReadbackSessionOwner", "supportedDomainsForAccount", "runtimeDailyReadModelEnabled",
  "runtimeDailyPublicBindings", "runtimeDailyRegisteredBindings", "runtimeDailyResponse", "todaySummary", "buildDeskN1BaseDeps", "buildDailyDeps", "loadAccountOptionsConfig"]);
for (const name of ["buildDeskN1BaseDeps", "buildDailyDeps", "buildDeskN1Deps"]) {
  for (const callee of calledIn(fnBody(name))) {
    assert.ok(STORAGE_READS.has(callee) || /^[a-z]+$/.test(callee) && ["options", "daily", "dailyBindings"].includes(callee) || callee === "Date", `${name} calls ${callee}`);
    assert.ok(!/^(?:write|append|put|delete|save|record|sync|dispatch)/i.test(callee), `${name} calls a writer ${callee}`);
  }
}
// The bot branch of buildDeskN1Deps overrides exactly the session-bound members.
const botBranch = [];
(function v(n) { if (ts.isConditionalExpression(n) && n.condition.getText() === "botSession" && ts.isObjectLiteralExpression(n.whenTrue)) botBranch.push(n.whenTrue); ts.forEachChild(n, v); })(fnBody("buildDeskN1Deps"));
assert.ok(botBranch.some((obj) => obj.properties.map((p) => p.name.getText()).sort().join() === "auth,ownerQueueSources,readbacks9a"), "bot override must set auth and null both session-bound members");

// Worker wiring: one import, one dispatch line, no growth, route constant in sync.
const workerSource = readFileSync(path.join(CONSOLE, "worker.js"), "utf8");
const lines = workerSource.split("\n");
assert.ok(workerSource.endsWith("\n") && lines.length - 1 <= WORKER_LINES_BASELINE, `worker.js grew: ${lines.length - 1} > ${WORKER_LINES_BASELINE}`);
assert.equal(lines.filter((line) => line.includes("telegramWebhookResponse")).length, 2, "one import and one dispatch line");
assert.ok(lines.some((line) => line.includes(`url.pathname === "${TELEGRAM_WEBHOOK_PATH}") return await telegramWebhookResponse(request, env, { desk: deskN1Deps, options: loadAccountOptionsConfig });`)));
assert.ok(!readFileSync(path.join(CONSOLE, "application/worker/runtime_support.js"), "utf8").includes("telegram_bot"), "runtime_support must not depend on the bot module");

// Pure renderers use Desk-shaped decimal strings; no amount or id is ever printed.
const known = (value) => ({ status: "known", value, observed_at: "2030-01-08T10:00:00Z" });
const perf = renderPerformance({ range: "6M", return_basis: { kind: "nav_change_unadjusted" }, risk: {
  return_ratio: known("0.1234"), max_drawdown_ratio: known("-0.0567"), best_day_ratio: known("0.02"), worst_day_ratio: known("-0.03") } });
assert.deepEqual(perf.lines.slice(1, 5), ["区间收益：12.34%", "最大回撤：-5.67%", "最佳单日：2.00%", "最差单日：-3.00%"]);
assert.equal(num("0.014925"), 0.014925);
assert.equal(num("abc"), null);
assert.equal(num("1e9"), null);
assert.equal(num(null), null);
const pos = renderPositions({ book: known([{ platform_label: "IBKR", account_suffix: "0001", account_ref: "U•••0001", target_id: "ibkr/tqqq",
  nav: { amount: "123456", usd: "123456", observed_at: "2030-01-08T10:00:00Z" }, mode: known("live"), strategy: known({ profile: "tqqq_growth_income", label: "TQQQ Growth Income" }),
  day_change: { ratio: "0.01" }, last_run: known({ outcome: "filled" }) }]) }, []);
const posText = pos.lines.join("\n");
assert.ok(posText.includes("IBKR #1：模式 实盘，策略 TQQQ Growth Income，当日 1.00%，最近运行 已成交"));
assert.ok(!/123456|0001|tqqq|U•/.test(posText), "amount or identifier leaked");
// Same label rule as the digest's safe_display_text.
for (const bad of ["U1234567", "DU1234567 main", "12345678", "1234 5678 90", "https://x.invalid/a", "deadbeef-dead-beef", "a\u0000b", "", null]) {
  assert.equal(safeDisplayText(bad), "", `unsafe label passed: ${bad}`);
}
assert.equal(safeDisplayText("  TQQQ   Growth  "), "TQQQ Growth");
console.log("telegram_bot_extract_validation: OK");
