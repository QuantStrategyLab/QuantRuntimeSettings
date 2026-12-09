// Read-contract boundary validation (ADR 0002; `.github/engineering.md`,
// "Observation and identity boundaries").
//
// Acceptance property. This suite is a bounded executable contract. It
// replaces the earlier claim that static admission proves that no admitted
// observation reaches a writer:
//
//   For the reviewed source snapshot and its versioned finite validation
//   manifest, the bounded validator accepts if and only if the unmodified
//   snapshot satisfies the retained static predicates S, every declared
//   regression case produces its specified outcome, and every declared
//   runtime case completes within budget B in the verified instrumented
//   module graph G with its specified response and writer-entry outcome:
//   each zero-writer observation trace in T records zero entries into W and
//   zero storage-trap violations; each named debt or adversarial witness
//   records its exact declared detection outcome; every entry into W during
//   a zero-writer trace irreversibly fails that trace regardless of access
//   path; missing instrumentation, an unaccounted module instance, an
//   omitted case, unexpected residual work, or timeout is a validation
//   failure.
//
// The property covers the finite manifest and its bounded executions. It
// says nothing about other programs, inputs or schedules. The suite passes
// when an adversarial child correctly fails: that child's forbidden writer
// entry is a required negative-test outcome, never a successful
// observation. The contract narrows the test evidence, not ADR 0002's
// production requirements R1-R5. Neither it nor a passing run certifies
// production read-only enforcement.
//
// Terms. S is sections 1-4 below: strict parsing, the supported route and
// internal-operation extraction with exact-set registry equality, register
// integrity, expiry and helper-site maps, the binding, class, host and
// module rules, indirect-edge attribution, and the discover/reject/pass
// matrix with its full-exit children, compared by case name with
// `tests/fixtures/read-contract-probe-oracle.json`. W, B and T are in
// `tests/fixtures/read-contract-runtime-manifest.json`: the thirteen
// registered callables of B0-B4 (B5-B7 retired), reconciled with the exception register on
// every run, the frozen time and task bounds, and the case corpus. G is
// built by `tests/helpers/read_contract_instrument.mjs` and run by
// `tests/helpers/read_contract_runtime.mjs` (section 5).
//
// Accepted limits:
// - Traffic and state: only the listed requests, action values, headers and
//   authentication fixtures, data and schema states, sequences and bounded
//   schedules are tested. A writer reachable only outside them is not proved
//   absent.
// - Static semantics: S protects its enumerated AST forms, accounting rules
//   and supported dispatch surface. Equality of those sets does not prove
//   complete dynamic dispatch, function identity flow or the absence of
//   runtime replacement elsewhere.
// - Identity scope: W and provenance-preserving fixture copies are covered.
//   Newly written or renamed unregistered implementations, arbitrary new
//   code clones, direct persistence calls and other unregistered writers are
//   outside the identity claim. The storage traps can still catch their
//   effects in covered traces; that does not make the identity claim
//   universal.
// - Module and runtime scope: only verified instrumented module instances in
//   G are covered. Arbitrary dependencies, extra realms or workers,
//   runtime-generated code, native or cloud implementation behaviour and
//   unmodelled host capabilities are not certified. Unexpected loads in a
//   declared run fail. This limit does not permit missing an original W
//   invocation in that run.
// - Lifecycle and time: the ready-instance cases do not certify
//   constructors, class fields, cold starts or every future callback. The
//   construction and deferred cases cover only their stated phases and
//   bounds. Unknown pending tracked work is a failure, not an accepted pass.
// - Trusted test machinery: the parser, loader and transformer, monitor,
//   manifest, process isolation and result channel are trusted. This is a
//   regression harness, not a security sandbox against a program that
//   deliberately alters the harness, runtime or monitor. Ordinary aliasing,
//   receiver recovery, rehosting and caught errors are in scope and must not
//   defeat it.
// - Existing debt: only the current finite, unexpired registered exceptions
//   and explicit debt witnesses remain grandfathered. No trading, write,
//   deployment or production authorization is added, and no exception is
//   broadened.
// An original W entry during a declared zero-writer trace that does not
// latch a failure is always a blocking defect. It is never an accepted
// syntactic family.
//
// 1. Every public route branch in `worker.js` `fetch` and every internal action
//    dispatched by the RuntimeInstances Durable Object, in a dispatch form the
//    surface helper supports, is classified in
//    `web/strategy-switch-console/application/read_contracts.js`, and every
//    registry entry still exists in code. The surface is read from a strict
//    TypeScript AST by `tests/helpers/read_contract_surface.mjs`. A source
//    that does not parse, or that uses a dispatch form the helper does not
//    admit, fails before it is compared with the registry. Set equality is
//    about this extracted surface. It does not show that unexercised dynamic
//    replacement is absent.
// 2. The finite exception register `tests/fixtures/read-contract-exceptions.json`
//    agrees with the registry, has not expired (deadlines are inclusive UTC
//    dates), points at helpers that still exist, and lists the exact call sites
//    of each excepted helper under its counted spelling. A new counted caller
//    therefore needs a register change in the same review.
// 3. Debt that can be reproduced cheaply (B0, B1) still reproduces under the
//    read-only trap; when it stops, close the register entry. Retired B5 is
//    verified zero-write under the trap. Indirect edges
//    (dependency injection, callbacks) behind B1, B3 and I2 are anchored and
//    must stay attributed.
// 4. The read-only trap adapter catches each write class, and each check above
//    fails on an injected violation. Source probes edit in-memory copies; the
//    executable probes write a scratch sibling module, import it and remove it.
// 5. The bounded executable contract: every manifest case runs in a fresh
//    process over the instrumented graph G, whatever S decides for its
//    source, and must produce exactly its declared outcome.
//
// `node tests/read_contract_boundaries_validation.mjs --print-seed` prints the
// operation lists and call-site counts computed from the current code, for use
// when reviewing a register change. `--print-probes` also prints the per-case
// matrix and runtime evidence. `--print-runtime` prints the observed runtime
// outcomes in the manifest's shape, for reviewing a manifest change, and does
// not accept anything. The suite needs the console frontend
// dependencies (`npm ci` in `web/strategy-switch-console/frontend`) for the
// pinned TypeScript parser.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, posix } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { classifySql, createReadOnlyKv, createReadOnlyStorage, ReadOnlyViolation } from "./helpers/read_only_storage.mjs";
import { astBlock, canonical, canonicalExpression, CONSOLE, extractSurface, loadTypeScript, SurfaceError } from "./helpers/read_contract_surface.mjs";
import { coverageControls, runRuntimeContract, witnessFixtures } from "./helpers/read_contract_runtime.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const REGISTER_PATH = "tests/fixtures/read-contract-exceptions.json";
const ORACLE_PATH = "tests/fixtures/read-contract-probe-oracle.json";
const RUNTIME_MANIFEST_PATH = "tests/fixtures/read-contract-runtime-manifest.json";
const ADOPTED_ON = "2026-11-14";
const MAX_WINDOW_DAYS = 60;
const METHODS = new Set(["GET", "HEAD", "POST", "*"]);
const SCOPES = new Set(["static", "session", "command", "undeclared"]);
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", ".wrangler"]);
// The registry names excepted helpers itself; it is not a call site.
const SKIP_FILES = new Set(["v2_asset_map.js", "read_contracts.js"]);
// Probe-only: a JSON list of { file, from, to } edits applied to the in-memory
// sources before the baseline check, so a child run proves the full-suite exit.
const PROBE_ENV = "READ_CONTRACT_PROBE_EDITS";

const ts = loadTypeScript(ROOT);
const importConsole = path => import(pathToFileURL(join(ROOT, CONSOLE, path)).href);
const registry = await importConsole("application/read_contracts.js");
const register = JSON.parse(readFileSync(join(ROOT, REGISTER_PATH), "utf8"));
const registerText = readFileSync(join(ROOT, REGISTER_PATH), "utf8");

/** Every console module in the source tree; the extraction's module set. */
function loadTree() {
  const tree = new Map();
  const walk = dir => {
    for (const name of readdirSync(join(ROOT, dir))) {
      const rel = `${dir}/${name}`;
      if (statSync(join(ROOT, rel)).isDirectory()) {
        if (!SKIP_DIRS.has(name)) walk(rel);
      } else if (/\.(?:m?js|tsx?)$/.test(name) && !name.startsWith(".read-contract-probe-")) {
        tree.set(rel, readFileSync(join(ROOT, rel), "utf8"));
      }
    }
  };
  walk(CONSOLE);
  return tree;
}

/** The tree without SKIP_FILES: the files searched for helper call sites. */
const callSiteSources = tree => new Map([...tree].filter(([rel]) => !SKIP_FILES.has(basename(rel))));

const applyEdits = (sources, edits) => new Map([...sources].map(([name, text]) => {
  for (const { file, from, to } of edits) {
    if (name !== `${CONSOLE}/${file}`) continue;
    if (!text.includes(from)) throw new Error(`probe anchor absent from ${file}: ${from}`);
    text = text.replace(from, to);
  }
  return [name, text];
}));

/** Body text of the declaration whose header is `signature` (AST location). */
const blockAfter = (file, source, signature) => astBlock(ts, file, source, signature);

/** Canonical key of a registry `match`, or null when it does not parse. */
const routeKey = match => { try { return canonicalExpression(ts, match); } catch (error) { if (error instanceof SurfaceError) return null; throw error; } };


function definitionPattern(symbol) {
  const name = symbol.replace(/[$]/g, "\\$");
  return new RegExp(`(?:\\bfunction\\*?\\s+${name}\\s*\\(|\\bclass\\s+${name}\\b|\\b(?:const|let)\\s+${name}\\s*=|^\\s+(?:async\\s+)?${name}\\s*\\([^)]*\\)\\s*\\{)`, "gm");
}

// Probes that edit sources pass a new Map, so a cached count is never stale.
const siteCounts = new WeakMap();

/** Per-file occurrences of a helper: calls of a symbol, or a literal. */
function countSites(sources, helper) {
  if (!siteCounts.has(sources)) siteCounts.set(sources, new Map());
  const cache = siteCounts.get(sources);
  const key = JSON.stringify([helper.symbol, helper.literal]);
  if (!cache.has(key)) cache.set(key, computeSites(sources, helper));
  return cache.get(key);
}

// Per helper and file text; probes change one file, so the rest are reused.
const fileSiteCounts = new Map();

function computeSites(sources, helper) {
  const counts = {};
  const key = JSON.stringify([helper.symbol, helper.literal]);
  if (!fileSiteCounts.has(key)) fileSiteCounts.set(key, new Map());
  const byText = fileSiteCounts.get(key);
  for (const [file, text] of sources) {
    let count = byText.get(text);
    if (count === undefined) {
      if (helper.symbol) {
        const name = helper.symbol.replace(/[$]/g, "\\$");
        count = (text.match(new RegExp(`(?<![\\w$])${name}\\s*\\(`, "g")) || []).length
          - (text.match(definitionPattern(helper.symbol)) || []).filter(def => def.includes("(")).length;
      } else {
        count = text.split(helper.literal).length - 1;
      }
      byText.set(text, count);
    }
    if (count > 0) counts[file] = count;
  }
  return counts;
}

// Sites are counted by spelling: `helper(` for a symbol, the literal text for a
// literal. The counts hold only while each helper is reached under that
// spelling, so the other ways of reaching one listed here fail closed (review
// FIX9); a form not listed is outside S, and only the runtime cases can
// observe it: an alias, a renamed import, export or destructuring, a call form the spelling
// misses, a computed name, a namespace or test hook read other than by member,
// and a value literal bound to a name or built from parts. Same-name forms keep
// the spelling and are admitted: imports, exports, destructuring, a declaration
// and the shorthand member of the exported `__test` object.
const parsedSources = new Map();
function parseSource(file, text) {
  const key = `${file}\u0000${text}`;
  if (!parsedSources.has(key)) {
    const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : file.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS;
    parsedSources.set(key, ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind));
  }
  return parsedSources.get(key);
}

/** The value of a string built only from literals, or null. */
function foldString(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isParenthesizedExpression(node)) return foldString(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const [left, right] = [foldString(node.left), foldString(node.right)];
    return left === null || right === null ? null : left + right;
  }
  if (ts.isTemplateExpression(node)) {
    let value = node.head.text;
    for (const span of node.templateSpans) {
      const part = foldString(span.expression);
      if (part === null) return null;
      value += part + span.literal.text;
    }
    return value;
  }
  return null;
}

/** Symbols, value literals (`token`, `'token'`) and call literals (`method("token")`). */
function helperShapes(exceptions) {
  const symbols = new Set(), values = new Map(), calls = new Map();
  for (const helper of (exceptions || []).flatMap(entry => entry.helpers || [])) {
    if (helper.symbol) { symbols.add(helper.symbol); continue; }
    if (typeof helper.literal !== "string") continue;
    const quoted = /^(['"])([^'"\\]*)\1$/.exec(helper.literal);
    const call = /^([A-Za-z_$][\w$]*)\((['"])([^'"\\]*)\2\)$/.exec(helper.literal);
    if (/^[\w$-]+$/.test(helper.literal)) values.set(helper.literal, helper.literal);
    else if (quoted) values.set(quoted[2], helper.literal);
    else if (call) (calls.get(call[1]) || calls.set(call[1], new Map()).get(call[1])).set(call[3], helper.literal);
  }
  return { symbols, values, calls };
}

const COMPARISONS = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken]);
const isCallee = node => (ts.isCallExpression(node.parent) || ts.isNewExpression(node.parent)) && node.parent.expression === node;
const isExportedTestHook = object => ts.isVariableDeclaration(object.parent) && object.parent.initializer === object
  && ts.isIdentifier(object.parent.name) && object.parent.name.text === "__test"
  && (ts.getCombinedModifierFlags(object.parent) & ts.ModifierFlags.Export) !== 0;
const specifierText = node => node && (ts.isIdentifier(node) || ts.isStringLiteral(node)) ? node.text : null;

/** Names declared as class or object-literal members: a helper so named is reachable as a member. */
const memberNames = new Map();
function declaredMembers(file, text) {
  const key = `${file}\u0000${text}`;
  if (memberNames.has(key)) return memberNames.get(key);
  const names = new Set();
  const visit = node => {
    if ((ts.isClassElement(node) || ts.isObjectLiteralElementLike(node)) && node.name && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) names.add(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(parseSource(file, text));
  memberNames.set(key, names);
  return names;
}

/** The reviewed `Object.defineProperty(RuntimeInstances.prototype, name, { value: method, ... })` install loop. */
function isReviewedMethodInstall(node) {
  const sf = node.getSourceFile();
  const access = node.parent;
  if (!ts.isPropertyAccessExpression(access) || access.expression !== node || access.name.text !== "prototype") return false;
  const call = access.parent;
  if (!ts.isCallExpression(call) || call.arguments[0] !== access || call.arguments.length !== 3) return false;
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "defineProperty" || !ts.isIdentifier(callee.expression) || callee.expression.text !== "Object") return false;
  const statement = call.parent;
  if (!ts.isExpressionStatement(statement) || !ts.isBlock(statement.parent) || statement.parent.statements.length !== 1) return false;
  const inner = statement.parent.parent;
  if (!ts.isForOfStatement(inner) || !ts.isVariableDeclarationList(inner.initializer) || inner.initializer.declarations.length !== 1) return false;
  const [innerDecl] = inner.initializer.declarations;
  if (!ts.isArrayBindingPattern(innerDecl.name) || innerDecl.name.elements.length !== 2) return false;
  const [nameBinding, methodBinding] = innerDecl.name.elements;
  if (!ts.isBindingElement(nameBinding) || nameBinding.dotDotDotToken || nameBinding.initializer || !ts.isIdentifier(nameBinding.name)) return false;
  if (!ts.isBindingElement(methodBinding) || methodBinding.dotDotDotToken || methodBinding.initializer || !ts.isIdentifier(methodBinding.name)) return false;
  const nameVar = nameBinding.name.text;
  const methodVar = methodBinding.name.text;
  if (!ts.isIdentifier(call.arguments[1]) || call.arguments[1].text !== nameVar) return false;
  const descriptor = call.arguments[2];
  if (!ts.isObjectLiteralExpression(descriptor)) return false;
  let valueBound = false;
  for (const prop of descriptor.properties) {
    if (ts.isShorthandPropertyAssignment(prop)) {
      if (prop.name.text === "value" && methodVar === "value") { valueBound = true; continue; }
      return false;
    }
    if (!ts.isPropertyAssignment(prop)) return false;
    const propName = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : null;
    if (!propName) return false;
    if (propName === "value") {
      if (!ts.isIdentifier(prop.initializer) || prop.initializer.text !== methodVar) return false;
      valueBound = true;
    } else if (propName === "writable" || propName === "configurable" || propName === "enumerable") {
      if (prop.initializer.kind !== ts.SyntaxKind.TrueKeyword && prop.initializer.kind !== ts.SyntaxKind.FalseKeyword) return false;
    } else {
      return false;
    }
  }
  if (!valueBound) return false;
  if (!ts.isCallExpression(inner.expression) || inner.expression.arguments.length !== 1) return false;
  const iterCallee = inner.expression.expression;
  if (!ts.isPropertyAccessExpression(iterCallee) || iterCallee.name.text !== "entries" || !ts.isIdentifier(iterCallee.expression) || iterCallee.expression.text !== "Object") return false;
  const block = inner.parent;
  if (!ts.isBlock(block) || block.statements.length !== 1) return false;
  const outer = block.parent;
  if (!ts.isForOfStatement(outer) || outer.parent !== sf || !ts.isVariableDeclarationList(outer.initializer) || outer.initializer.declarations.length !== 1) return false;
  const [outerDecl] = outer.initializer.declarations;
  if (!ts.isIdentifier(outerDecl.name) || !ts.isIdentifier(inner.expression.arguments[0]) || inner.expression.arguments[0].text !== outerDecl.name.text) return false;
  return ts.isArrayLiteralExpression(outer.expression);
}

/** Per-file binding facts: errors, export edges and namespace reads. */
const bindingFacts = new Map();
function fileBindingFacts(file, text, shapes, shapesKey) {
  const key = `${shapesKey}\u0000${file}\u0000${text}`;
  if (bindingFacts.has(key)) return bindingFacts.get(key);
  const sf = parseSource(file, text);
  const facts = { errors: [], exports: new Set(), stars: [], namespaces: [], loads: [], inventoryObjectCalls: [] };
  const at = node => `${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;
  const snippet = node => (node.parent && !ts.isSourceFile(node.parent) ? node.parent : node).getText(sf).replace(/\s+/g, " ").slice(0, 120);
  const fail = (kind, node, detail) => facts.errors.push(`helper binding: ${kind}: ${detail} at ${at(node)}: ${snippet(node)}`);
  const identifiers = [];
  const renamedImports = [];
  // Constants bound to a member helper's name, by binding name (review FIX9B).
  const keyConstants = new Map();
  const compared = node => {
    let top = node;
    while (ts.isParenthesizedExpression(top.parent)) top = top.parent;
    return (ts.isBinaryExpression(top.parent) && COMPARISONS.has(top.parent.operatorToken.kind)) || (ts.isCaseClause(top.parent) && top.parent.expression === top);
  };
  const symbolReference = node => {
    const name = node.text;
    if (name === "RuntimeInstances" && isReviewedMethodInstall(node)) return;
    const parent = node.parent;
    // A call or construction the site count sees: the helper's own spelling
    // directly followed by `(`.
    const callee = isCallee(node) ? node : ts.isPropertyAccessExpression(parent) && parent.name === node && isCallee(parent) ? parent : null;
    if (callee) {
      if (node.getText(sf) !== name) fail("uncounted_call", node, `${name} is called under an escaped spelling`);
      else if (!/^\s*\(/.test(text.slice(node.end))) fail("uncounted_call", node, `${name} is invoked in a form the call-site count does not see`);
      return;
    }
    if ((ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent) || ts.isClassDeclaration(parent) || ts.isClassExpression(parent)
      || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isGetAccessorDeclaration(parent) || ts.isSetAccessorDeclaration(parent)
      || ts.isParameter(parent) || ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) && parent.name === node) return;
    if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) {
      if (!parent.propertyName || specifierText(parent.propertyName) === parent.name.text) return;
      // A renamed import is resolved, not rejected: its calls are checked
      // below against a same-named wrapper whose own calls are counted.
      if (ts.isImportSpecifier(parent) && parent.propertyName === node) renamedImports.push({ name, alias: parent.name });
      else fail("renamed", node, `${name} is renamed in an ${ts.isImportSpecifier(parent) ? "import" : "export"}`);
      return;
    }
    if (ts.isImportClause(parent) || ts.isNamespaceImport(parent)) return;
    if (ts.isBindingElement(parent)) {
      if (parent.propertyName === node && !(ts.isIdentifier(parent.name) && parent.name.text === name)) fail("renamed", node, `${name} is destructured under another name`);
      return;
    }
    if (ts.isShorthandPropertyAssignment(parent) && ts.isObjectLiteralExpression(parent.parent) && isExportedTestHook(parent.parent)) return;
    fail("alias", node, `${name} is referenced other than by a counted call; bind the helper only under its own name`);
  };
  const visit = node => {
    if (ts.isIdentifier(node)) identifiers.push(node);
    if (ts.isIdentifier(node) && shapes.symbols.has(node.text)) symbolReference(node);
    const value = foldString(node);
    if (value !== null && !(node.parent && foldString(node.parent) !== null)) {
      // A string selects a binding as a computed key, a call argument
      // (Reflect, a lookup helper) or a specifier name; eval text can call one.
      const parent = node.parent;
      const evaluated = ts.isCallExpression(parent) && ts.isIdentifier(parent.expression) && ["eval", "Function"].includes(parent.expression.text)
        || ts.isNewExpression(parent) && ts.isIdentifier(parent.expression) && parent.expression.text === "Function";
      const selects = (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) || ts.isComputedPropertyName(parent)
        || ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || (ts.isCallExpression(parent) && parent.arguments.includes(node));
      if (shapes.symbols.has(value) && selects) fail("computed_name", node, `string ${JSON.stringify(value)} selects helper ${value}`);
      // A member helper is a method of objects whose identity no rule tracks
      // (`this.valueOf()`, a stored copy, a prototype), so its name is tracked
      // instead: in place it may only be compared, and a constant bound to it
      // is checked at every reference below.
      else if (shapes.members.has(value)) {
        const declaration = ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name) ? parent : null;
        if (declaration) keyConstants.set(declaration.name.text, value);
        if (declaration && (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Export)) fail("computed_name", node, `exported constant ${declaration.name.text} names member helper ${value}`);
        else if (!declaration && !compared(node)) fail("computed_name", node, `string ${JSON.stringify(value)} names member helper ${value} outside a comparison or a checked constant`);
      }
      if (evaluated) for (const symbol of shapes.symbols) if (value.includes(symbol)) fail("computed_name", node, `evaluated text names helper ${symbol}`);
      if (shapes.values.has(value)) {
        const spelling = shapes.values.get(value);
        const parent = node.parent;
        // In place: a member of an object passed straight to a call, a
        // comparison operand, or an element of an inline list or Set.
        const call = parent.parent?.parent;
        const direct = (ts.isPropertyAssignment(parent) && parent.initializer === node && call && (ts.isCallExpression(call) || ts.isNewExpression(call)) && call.arguments?.includes(parent.parent))
          || (ts.isBinaryExpression(parent) && COMPARISONS.has(parent.operatorToken.kind))
          || (ts.isCaseClause(parent) && parent.expression === node)
          || (ts.isArrayLiteralExpression(parent) && ((ts.isPropertyAccessExpression(parent.parent) && parent.parent.expression === parent && parent.parent.name.text === "includes" && isCallee(parent.parent))
            || (ts.isNewExpression(parent.parent) && ts.isIdentifier(parent.parent.expression) && parent.parent.expression.text === "Set" && parent.parent.arguments?.[0] === parent)));
        if (!(ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) || !node.getText(sf).includes(spelling)) fail("literal_spelling", node, `value ${JSON.stringify(value)} is not spelled ${spelling}`);
        else if (!direct) fail("literal_alias", node, `value ${JSON.stringify(value)} is bound or returned instead of used in place`);
      }
    }
    // The surface admits `this` only as a dotted receiver; the inherited
    // `valueOf` would hand the instance out as a value whose members a key
    // built at run time can select, so it is not admitted either. A computed
    // key on `this` or `super` can name `valueOf` by any expression, and the
    // console uses none, so computed access on either is not admitted at all
    // (review FIX10B).
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      let object = node.expression;
      while (ts.isParenthesizedExpression(object)) object = object.expression;
      if (object.kind === ts.SyntaxKind.ThisKeyword || object.kind === ts.SyntaxKind.SuperKeyword) {
        if (ts.isElementAccessExpression(node)) fail("instance_identity", node, `computed access on ${object.getText(sf)} can select valueOf, which returns the instance as a value`);
        else if (node.name.text === "valueOf") fail("instance_identity", node, `${object.getText(sf)}.valueOf returns the instance as a value`);
      }
    }
    if (ts.isIdentifier(node) && shapes.calls.has(node.text) && ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) {
      const access = node.parent;
      if (isCallee(access)) {
        const [arg, ...rest] = access.parent.arguments;
        const spelling = arg && ts.isStringLiteral(arg) ? shapes.calls.get(node.text).get(arg.text) : undefined;
        if (isInventoryObjectCall(file, sf, access.parent)) facts.inventoryObjectCalls.push(at(node));
        else if (!arg || rest.length || !ts.isStringLiteral(arg)) fail("literal_argument", node, `${node.text} takes one string literal`);
        else if (spelling && !access.parent.getText(sf).includes(spelling)) fail("literal_spelling", node, `${node.text} is not spelled ${spelling}`);
      } else if (!(ts.isPrefixUnaryExpression(access.parent) && access.parent.operator === ts.SyntaxKind.ExclamationToken)) {
        fail("literal_alias", node, `${node.text} is referenced other than by a call or a presence test`);
      }
    }
    if (ts.isExportDeclaration(node)) {
      const from = node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : null;
      if (!node.exportClause && from) facts.stars.push({ from, node: null });
      else if (node.exportClause && ts.isNamespaceExport(node.exportClause) && from) facts.loads.push({ from, kind: `export * as ${node.exportClause.name.text}`, where: at(node) });
      else if (node.exportClause) for (const element of node.exportClause.elements) facts.exports.add(element.name.text);
    }
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name && (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export)) facts.exports.add(node.name.text);
    if (ts.isVariableStatement(node) && (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export)) {
      for (const declaration of node.declarationList.declarations) if (ts.isIdentifier(declaration.name)) facts.exports.add(declaration.name.text);
    }
    if (ts.isImportDeclaration(node) && node.importClause?.namedBindings && ts.isNamespaceImport(node.importClause.namedBindings)) {
      facts.namespaces.push({ name: node.importClause.namedBindings.name.text, from: node.moduleSpecifier.text, reads: [] });
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [arg] = node.arguments;
      facts.loads.push({ from: arg && ts.isStringLiteral(arg) ? arg.text : null, kind: "dynamic import", where: at(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  // A namespace or test hook is read by member or destructured; any other read
  // (computed access, a copy, an argument) can reach a helper by a computed name.
  const memberRead = node => (ts.isPropertyAccessExpression(node.parent) || ts.isPropertyAssignment(node.parent) && node.parent.name === node)
    || (ts.isVariableDeclaration(node.parent) && node.parent.initializer === node && ts.isObjectBindingPattern(node.parent.name))
    || ts.isImportSpecifier(node.parent) || ts.isExportSpecifier(node.parent) || ts.isNamespaceImport(node.parent)
    || (ts.isVariableDeclaration(node.parent) && node.parent.name === node);
  // Every reference to a renamed import is a direct call whose nearest
  // function is a module-level declaration under the helper's own name, so
  // each invocation passes through a counted call of that wrapper.
  for (const { name, alias } of renamedImports) {
    for (const node of identifiers) {
      if (node === alias || node.text !== alias.text) continue;
      if ((ts.isPropertyAccessExpression(node.parent) || ts.isPropertyAssignment(node.parent)) && node.parent.name === node) continue;
      const scope = ts.findAncestor(node.parent, ts.isFunctionLike);
      const wrapper = scope && ts.isFunctionDeclaration(scope) && scope.name?.text === name && ts.isSourceFile(scope.parent);
      if (!wrapper || !isCallee(node) || !/^\s*\(/.test(text.slice(node.end))) fail("renamed", node, `${alias.text}, the renamed import of ${name}, is reached other than by a direct call inside a same-named wrapper`);
    }
  }
  // Every reference to such a constant, matched by name across the file, is a
  // comparison operand; any other use can become a computed member key.
  for (const node of identifiers) {
    const helper = keyConstants.get(node.text);
    if (helper === undefined || compared(node)) continue;
    const parent = node.parent;
    if (parent.propertyName === node && !ts.isExportSpecifier(parent)) continue;
    if (parent.name === node && !ts.isShorthandPropertyAssignment(parent) && !ts.isExportSpecifier(parent)) continue;
    fail("computed_name", node, `${node.text} holds the name of member helper ${helper} and is used other than in a comparison`);
  }
  for (const node of identifiers) {
    if (memberRead(node)) continue;
    if (node.text === "__test") fail("namespace", node, "the __test hook is read other than by member or destructuring");
    for (const namespace of facts.namespaces) if (namespace.name === node.text) namespace.reads.push(`${at(node)}: ${snippet(node)}`);
  }
  bindingFacts.set(key, facts);
  return facts;
}

// The one named-object call whose name is not a literal at the call (PR #1173):
// the inventory route's `objectCall` addresses either named object through
// the frozen two-entry name map of the inventory constants module, and its
// stub is used only to fetch the inventory path, which RuntimeInstances serves
// before storage initialization. It is therefore not a B0 site. Admitted only
// as the whole reviewed function in the inventory HTTP module, with both
// constants imported unrenamed from that module and declared once at module
// level, and the map exactly as reviewed (checked against the constants
// module in `helperBindingErrors`; no other file's map is accepted). Any
// other non-literal `idFromName` argument is still rejected.
const INVENTORY_HTTP = `${CONSOLE}/application/account_identity_inventory/http.js`;
const INVENTORY_CONSTANTS = `${CONSOLE}/application/account_identity_inventory/constants.js`;
const INVENTORY_OBJECT_CALL = `async function objectCall(env, object, command) {
  const namespace = env.STRATEGY_SWITCH_RUNTIME_INSTANCES;
  if (!namespace?.idFromName || !namespace?.get) throw new InventoryHttpError("runtime_instances_not_bound", 503);
  let response, body;
  try {
    response = await namespace.get(namespace.idFromName(INVENTORY_OBJECTS[object])).fetch(\`https://runtime-instances\${INVENTORY_DO_PATH}\`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ object, ...command }),
    });
    body = await response.json();
  } catch { throw new InventoryHttpError("inventory_read_failed", 503); }
  if (!response.ok || body?.ok !== true) {
    const code = DO_ERRORS.has(body?.error) ? body.error : "inventory_read_failed";
    throw new InventoryHttpError(code, [400, 409].includes(response.status) ? response.status : 502);
  }
  return body;
}`;
const INVENTORY_OBJECTS_DECLARATION = 'export const INVENTORY_OBJECTS = Object.freeze({ runtime: "runtime-instances", directory: "console-kv-directory-v1" });';
const canonicalTop = text => canonical(ts, parseSource("reviewed.js", text).statements[0]);
function isInventoryObjectCall(file, sf, call) {
  if (file !== INVENTORY_HTTP) return false;
  const fn = ts.findAncestor(call, ts.isFunctionDeclaration);
  if (!fn || fn.parent !== sf || canonical(ts, fn) !== canonicalTop(INVENTORY_OBJECT_CALL)) return false;
  return ["INVENTORY_OBJECTS", "INVENTORY_DO_PATH"].every(name => {
    const imports = sf.statements.filter(statement => ts.isImportDeclaration(statement) && statement.importClause?.namedBindings
      && ts.isNamedImports(statement.importClause.namedBindings) && statement.importClause.namedBindings.elements.some(element => element.name.text === name));
    const [statement] = imports;
    const element = statement?.importClause.namedBindings.elements.find(item => item.name.text === name);
    const declared = sf.statements.filter(item => (ts.isVariableStatement(item) && item.declarationList.declarations.some(declaration => ts.isIdentifier(declaration.name) && declaration.name.text === name))
      || ((ts.isFunctionDeclaration(item) || ts.isClassDeclaration(item)) && item.name?.text === name));
    return imports.length === 1 && !element.propertyName && statement.moduleSpecifier.text === "./constants.js" && !declared.length;
  });
}

/** Errors for every way of reaching a registered helper the site count cannot see. */
function helperBindingErrors(sources, exceptions) {
  const shapes = helperShapes(exceptions);
  shapes.members = new Set([...sources].flatMap(([file, text]) => [...declaredMembers(file, text)]).filter(name => shapes.symbols.has(name)));
  const shapesKey = JSON.stringify([[...shapes.symbols], [...shapes.values], [...shapes.calls].map(([name, values]) => [name, [...values]]), [...shapes.members]]);
  const facts = new Map([...sources].map(([file, text]) => [file, fileBindingFacts(file, text, shapes, shapesKey)]));
  const resolve = (file, spec) => {
    if (!spec || !spec.startsWith(".")) return null;
    const base = posix.normalize(posix.join(posix.dirname(file), spec));
    return [base, `${base}.js`, `${base}.mjs`, `${base}.ts`, `${base}.tsx`, `${base}/index.js`].find(candidate => facts.has(candidate)) ?? null;
  };
  // Modules that export a helper symbol, directly or through `export *`.
  const carriers = new Set();
  for (const [file, fileFacts] of facts) if ([...fileFacts.exports].some(name => shapes.symbols.has(name))) carriers.add(file);
  for (let grown = true; grown;) {
    grown = false;
    for (const [file, fileFacts] of facts) {
      if (!carriers.has(file) && fileFacts.stars.some(star => carriers.has(resolve(file, star.from)))) { carriers.add(file); grown = true; }
    }
  }
  const errors = [];
  const constants = sources.has(INVENTORY_CONSTANTS) ? parseSource(INVENTORY_CONSTANTS, sources.get(INVENTORY_CONSTANTS)) : null;
  const objectMaps = (constants?.statements || []).filter(statement => ts.isVariableStatement(statement)
    && statement.declarationList.declarations.some(declaration => ts.isIdentifier(declaration.name) && declaration.name.text === "INVENTORY_OBJECTS"));
  const reviewedMap = objectMaps.length === 1 && canonical(ts, objectMaps[0]) === canonicalTop(INVENTORY_OBJECTS_DECLARATION);
  for (const [file, fileFacts] of facts) {
    errors.push(...fileFacts.errors);
    for (const where of fileFacts.inventoryObjectCalls) {
      if (!reviewedMap) errors.push(`helper binding: literal_argument: idFromName takes one string literal at ${where}: the inventory name map in ${INVENTORY_CONSTANTS} is not the reviewed frozen two-entry map`);
    }
    for (const load of fileFacts.loads) {
      const target = resolve(file, load.from);
      if (load.from === null || carriers.has(target)) errors.push(`helper binding: namespace: ${load.kind} of ${load.from ?? "a computed specifier"}, which may export a registered helper, is not admitted at ${load.where}`);
    }
    for (const namespace of fileFacts.namespaces) {
      if (!carriers.has(resolve(file, namespace.from))) continue;
      for (const read of namespace.reads) errors.push(`helper binding: namespace: ${namespace.name} exports a registered helper and is read other than by member or destructuring at ${read}`);
    }
  }
  return errors;
}

// Member hosts (review FIX13). A key built at run time can select any member
// of an object it indexes, so a registered helper declared as a member is
// reachable from every object that holds it and is a value. Its one admitted
// host is the RuntimeInstances class, whose instance the surface keeps from
// being a value: `this` stands only as a dotted receiver in every reached
// module, a call on it in the class names a method declared there, and the
// class is never referenced. Any other class, class expression or object
// literal in a console module that declares a member under a registered
// helper's name (an identifier, a string or a foldable computed key) is not
// admitted, however it is constructed; a member name built at run time is
// outside this rule (review FIX13) and is left to the runtime cases. The
// shorthand members of the exported `__test` hook are references, checked
// above. The skipped files are console modules too, so every module is read.
const MEMBER_HOST = { file: `${CONSOLE}/application/runtime_instances/durable_object.js`, name: "RuntimeInstances" };
const memberHostFacts = new Map();
function fileMemberHostErrors(file, text, symbols, symbolsKey) {
  const key = `${symbolsKey}\u0000${file}\u0000${text}`;
  if (memberHostFacts.has(key)) return memberHostFacts.get(key);
  const sf = parseSource(file, text);
  const errors = [];
  const visit = node => {
    if ((ts.isClassElement(node) || ts.isObjectLiteralElementLike(node)) && !ts.isShorthandPropertyAssignment(node) && node.name) {
      const name = ts.isComputedPropertyName(node.name) ? foldString(node.name.expression) : ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : null;
      const owner = node.parent;
      const admitted = ts.isClassDeclaration(owner) && ts.isSourceFile(owner.parent) && owner.name?.text === MEMBER_HOST.name && file === MEMBER_HOST.file;
      if (symbols.has(name) && !admitted) {
        const host = ts.isObjectLiteralExpression(owner) ? "an object literal" : owner.name ? `class ${owner.name.text}` : "an anonymous class";
        errors.push(`helper binding: member_host: ${name} is declared as a member of ${host}; a registered helper is a member only of the ${MEMBER_HOST.name} class at ${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  memberHostFacts.set(key, errors);
  return errors;
}
function memberHostErrors(modules, exceptions) {
  const { symbols } = helperShapes(exceptions);
  const symbolsKey = JSON.stringify([...symbols]);
  return [...modules].flatMap(([file, text]) => fileMemberHostErrors(file, text, symbols, symbolsKey));
}

const addDays =(date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
const isoDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const sameMap = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/** Validate registry and register against the extracted surface. */
function validate({ routes: registryRoutes, internal: registryInternal, register: reg, surface, sources, today, root = ROOT, modules = tree }) {
  const errors = [...surface.errors];
  const exceptionIds = new Set((reg.exceptions || []).map(entry => entry.id));
  const operations = new Map();
  const checkEffect = (where, effect) => {
    const list = [effect].flat();
    if (!list.length) errors.push(`${where}: empty effect`);
    for (const value of list) {
      if (value === "observation" || value === "command") {
        if (list.length > 1) errors.push(`${where}: "${value}" cannot be combined with exception ids`);
      } else if (!exceptionIds.has(value)) {
        errors.push(`${where}: effect ${value} is not a registered exception id`);
      }
    }
  };
  const checkScope = (where, scope) => {
    if (SCOPES.has(scope)) return;
    const doc = /^contract:(docs\/[a-z0-9.-]+\.md)$/.exec(scope || "");
    if (!doc) errors.push(`${where}: invalid scope ${scope}`);
    else if (!existsSync(join(root, doc[1]))) errors.push(`${where}: dangling scope contract ${doc[1]}`);
  };
  const seenMatches = new Set();
  for (const route of registryRoutes) {
    const where = `route ${route.id}`;
    // Registry conditions compare as ASTs: literal values and operators
    // count, trivia and redundant parentheses do not.
    const key = routeKey(route.match);
    if (!key) errors.push(`${where}: registry match does not parse as one expression: ${route.match}`);
    if (seenMatches.has(key)) errors.push(`${where}: duplicate registry match`);
    seenMatches.add(key);
    const branch = surface.routes.get(key);
    if (!branch) errors.push(`${where}: stale entry, no worker.js route branch has condition ${route.match}`);
    else if (!new RegExp(`\\b${route.handler}\\b`).test(branch.text)) errors.push(`${where}: handler ${route.handler} not found in its branch`);
    if (!Object.keys(route.effects || {}).length) errors.push(`${where}: no methods classified`);
    for (const [method, effect] of Object.entries(route.effects || {})) {
      if (!METHODS.has(method)) errors.push(`${where}: invalid method ${method}`);
      checkEffect(`${where} ${method}`, effect);
      const id = `route:${route.id}#${method}`;
      if (operations.has(id)) errors.push(`duplicate operation id ${id}`);
      operations.set(id, { effects: [effect].flat(), scope: effect === "command" ? "command" : route.scope });
    }
    checkScope(where, route.scope);
  }
  for (const [key, branch] of surface.routes) {
    if (!seenMatches.has(key)) errors.push(`unclassified route branch in worker.js: ${branch.condition}`);
  }
  for (const [id, entry] of Object.entries(registryInternal)) {
    if (!surface.internal.has(id)) errors.push(`stale internal operation ${id}: not dispatched by current code`);
    checkEffect(id, entry.effect);
    checkScope(id, entry.scope);
    operations.set(id, { effects: [entry.effect].flat(), scope: entry.scope });
    // A closed section set: each extracted section is classified and each
    // classified section is extracted; the operation's effect covers them.
    if (entry.sections !== undefined || surface.sections?.has(id)) {
      const listed = Object.keys(entry.sections || {});
      const found = surface.sections?.get(id) || [];
      for (const section of found) if (!listed.includes(section)) errors.push(`unclassified section ${id}#${section}`);
      for (const section of listed) {
        if (surface.internal.has(id) && !found.includes(section)) errors.push(`stale section ${id}#${section}: not dispatched by current code`);
        checkEffect(`${id}#${section}`, entry.sections[section]);
        if (JSON.stringify([entry.sections[section]].flat()) !== JSON.stringify([entry.effect].flat())) errors.push(`${id}#${section}: section effect differs from the operation effect`);
      }
    }
  }
  for (const id of surface.internal) if (!Object.hasOwn(registryInternal, id)) errors.push(`unclassified internal operation ${id}`);

  if (reg.adopted_on !== ADOPTED_ON) errors.push(`register adopted_on must stay ${ADOPTED_ON}`);
  const seenIds = new Set();
  for (const entry of reg.exceptions || []) {
    const where = `exception ${entry.id}`;
    if (seenIds.has(entry.id)) errors.push(`${where}: duplicate id`);
    seenIds.add(entry.id);
    for (const field of ["id", "kind", "title", "effect_type", "work_item", "acceptance_test", "expires_on"]) {
      if (typeof entry[field] !== "string" || !entry[field].trim()) errors.push(`${where}: missing ${field}`);
    }
    if (!["effect", "identity", "projection"].includes(entry.kind)) errors.push(`${where}: invalid kind ${entry.kind}`);
    const deadlines = [{ due_on: entry.expires_on, scope: "entry" }, ...(entry.interim_deadlines || [])];
    for (const deadline of deadlines) {
      if (!isoDate(deadline.due_on)) errors.push(`${where}: deadline ${deadline.due_on} is not an absolute YYYY-MM-DD date`);
      else if (deadline.due_on < today) errors.push(`${where}: expired on ${deadline.due_on} (${deadline.scope}); land the exit evidence or a reviewed bounded replan`);
      else if (!entry.replan && deadline.due_on > addDays(ADOPTED_ON, MAX_WINDOW_DAYS)) errors.push(`${where}: deadline ${deadline.due_on} exceeds the ${MAX_WINDOW_DAYS}-day window without a recorded replan`);
    }
    const reachable = entry.reachable_operations || [];
    if (!reachable.length) errors.push(`${where}: no reachable operations`);
    for (const op of reachable) {
      if (op.startsWith("ui:")) {
        if (!existsSync(join(root, op.slice(3)))) errors.push(`${where}: dangling ui reference ${op}`);
      } else if (!operations.has(op)) errors.push(`${where}: dangling operation ${op}`);
    }
    let expected = null;
    if (entry.kind === "effect") expected = [...operations].filter(([, op]) => op.effects.includes(entry.id)).map(([id]) => id);
    if (entry.kind === "projection") expected = [...operations].filter(([, op]) => op.scope === "undeclared").map(([id]) => id);
    if (expected) {
      const listed = new Set(reachable);
      for (const id of expected) if (!listed.has(id)) errors.push(`${where}: operation ${id} reaches this exception but the register does not list it`);
      for (const id of reachable) if (!expected.includes(id)) errors.push(`${where}: listed operation ${id} no longer reaches this exception`);
    }
    if (!(entry.helpers || []).length) errors.push(`${where}: no helper`);
    for (const helper of entry.helpers || []) {
      const label = `${where} helper ${helper.symbol || helper.literal}`;
      const text = sources.get(helper.file);
      if (!text) { errors.push(`${label}: dangling file ${helper.file}`); continue; }
      if (helper.symbol && !(text.match(definitionPattern(helper.symbol)) || []).length) errors.push(`${label}: dangling, ${helper.symbol} is not defined in ${helper.file}`);
      if (helper.literal && !text.includes(helper.literal)) errors.push(`${label}: dangling, literal not present in ${helper.file}`);
      if (!helper.sites || typeof helper.sites !== "object") { errors.push(`${label}: missing sites`); continue; }
      const actual = countSites(sources, helper);
      if (!sameMap(actual, helper.sites)) errors.push(`${label}: call sites changed; register ${JSON.stringify(helper.sites)}, code ${JSON.stringify(actual)}`);
    }
  }
  errors.push(...helperBindingErrors(sources, reg.exceptions));
  // Every console module: the probed sources over the tree, skipped files included.
  errors.push(...memberHostErrors(new Map([...modules, ...sources]), reg.exceptions));
  for (const [id, op] of operations) {
    for (const effect of op.effects) if (exceptionIds.has(effect) && !seenIds.has(effect)) errors.push(`${id}: unknown exception ${effect}`);
  }
  if (/\bD?U\d{5,}\b|gs:\/\/|@[a-z0-9-]+\.[a-z]{2,}/i.test(JSON.stringify(reg))) errors.push("register contains an identifier-like value; keep it code-only");
  return { errors, operations };
}

const probeEdits = process.env[PROBE_ENV] ? JSON.parse(process.env[PROBE_ENV]) : [];
const tree = applyEdits(loadTree(), probeEdits);
const sources = callSiteSources(tree);
// The module graph is checked against the whole tree; `src` overlays it.
const extracted = src => extractSurface(ts, src, { modules: tree });
const surface = extracted(sources);
const today = new Date().toISOString().slice(0, 10);
const baseline = { routes: registry.PUBLIC_ROUTES, internal: registry.INTERNAL_OPERATIONS, register, surface, sources, today };

if (process.argv.includes("--print-seed")) {
  const { operations } = validate(baseline);
  const byException = {};
  for (const [id, op] of operations) {
    for (const effect of op.effects) if (!["observation", "command"].includes(effect)) (byException[effect] ||= []).push(id);
    if (op.scope === "undeclared") (byException.P1 ||= []).push(id);
  }
  const sites = Object.fromEntries((register.exceptions || []).flatMap(entry => (entry.helpers || [])
    .map(helper => [`${entry.id}:${helper.symbol || helper.literal}`, countSites(sources, helper)])));
  console.log(JSON.stringify({ routes: surface.routes.size, internal: surface.internal.size, byException, sites }, null, 2));
  process.exit(0);
}

// 1–2. The committed registry and register agree with the code.
const result = validate(baseline);
assert.deepEqual(result.errors, [], `read-contract baseline:\n${result.errors.join("\n")}`);
assert.equal(registerText.endsWith("\n"), true, "register ends with a newline");
// E8: I1 was renewed under the RENEW option, so its exit tracks the I2
// identity decision rather than promising a stored-payload migration.
const i1Entry = register.exceptions.find(entry => entry.id === "I1");
assert.match(`${i1Entry.replan.scope} ${i1Entry.replan.follow_up}`, /\bI2\b/,
  "I1 replan must align its exit with the I2 identity decision");
assert.deepEqual(registry.classifiedOperations(), result.operations, "registry helper and suite agree on operation ids");
// Exact sets, not counts: extracted route conditions and internal operations
// equal the registry entries one for one.
assert.deepEqual([...surface.routes.keys()].sort(), registry.PUBLIC_ROUTES.map(route => routeKey(route.match)).sort(), "route branches equal the registry as a set");
assert.equal(surface.routes.size, registry.PUBLIC_ROUTES.length, "one route branch per registry route");
assert.deepEqual([...surface.internal].sort(), Object.keys(registry.INTERNAL_OPERATIONS).sort(), "internal operations equal the registry as a set");
assert.deepEqual(Object.fromEntries(surface.sections), Object.fromEntries(Object.entries(registry.INTERNAL_OPERATIONS).filter(([, entry]) => entry.sections).map(([id, entry]) => [id, Object.keys(entry.sections)])),
  "inventory sections equal the registry, in dispatch order");

// 3. Live debt still reproduces under the trap. When an assertion here fails
// because the write is gone, close that exception instead of editing the probe.
{
  const { RuntimeInstances } = await importConsole("application/runtime_instances/durable_object.js");
  // B0 moved from the constructor to lazy initialization on the ordinary
  // fetch path and the alarm (PR #1173). Construction, with the trap armed
  // before it, runs no SQL; the first ordinary initialization, fetch and
  // alarm each still reach schema DDL before any operation is selected.
  const trap = createReadOnlyStorage();
  const cold = new RuntimeInstances({ storage: trap.storage }, {});
  assert.deepEqual([trap.statements, trap.violations], [[], []], "B0: construction executes no SQL and writes nothing");
  assert.equal(cold.storageInitialized, false, "B0: construction leaves storage uninitialized");
  assert.throws(() => cold.initializeStorage(), ReadOnlyViolation);
  assert.equal(trap.violations[0]?.kind, "sql_ddl", "B0: first ordinary initialization still initializes schema");
  const coldFetch = createReadOnlyStorage();
  await assert.rejects(new RuntimeInstances({ storage: coldFetch.storage }, {}).fetch(new Request("https://runtime-instances.invalid/")), ReadOnlyViolation);
  assert.equal(coldFetch.violations[0]?.kind, "sql_ddl", "B0: a cold ordinary GET still initializes schema before dispatch");
  const coldAlarm = createReadOnlyStorage();
  await assert.rejects(new RuntimeInstances({ storage: coldAlarm.storage }, {}).alarm(), ReadOnlyViolation);
  assert.equal(coldAlarm.violations[0]?.kind, "sql_ddl", "B0: a cold alarm still initializes schema first");

  const risk = createReadOnlyStorage();
  assert.throws(() => RuntimeInstances.prototype.ensureRiskProfileAuthority.call({ sql: risk.storage.sql }, { state: "valid", bindings: [] }), ReadOnlyViolation);
  assert.match(risk.violations[0]?.detail || "", /^INSERT INTO risk_profile_authority/, "B1: an absent authority is still imported by the read helper");

  const { binanceDetailCommand } = await importConsole("binance_detail_archive.js");
  const binance = createReadOnlyStorage();
  const binding = {
    platform: "binance", account_key: "synthetic-binance", account_scope: "synthetic-scope", target_name: "synthetic-target",
    service_name: "", deployment_selector: "synthetic-deployment", account_selector: "synthetic-selector", target_id: "synthetic-target",
    account_scope_sha256: "a".repeat(64), reader_revision: "b".repeat(40), approved_application_revision: "c".repeat(40),
    source_binding: { kind: "binance_readonly_scope_revision", id: "d".repeat(64) },
  };
  assert.deepEqual(
    binanceDetailCommand(binance.storage.sql, { action: "binance_detail_read", binding, date: "2030-01-02" }),
    { ok: true, report: null },
    "B5 retired: binance_detail_read returns a declared empty state without DDL",
  );
  assert.deepEqual(binance.violations, [], "B5 retired: binance_detail_read performs zero storage writes");
  const binanceCold = createReadOnlyStorage({
    sqlRows: () => { throw new Error("no such table: binance_detail_daily: SQLITE_ERROR"); },
  });
  assert.deepEqual(
    binanceDetailCommand(binanceCold.storage.sql, { action: "binance_detail_read", binding, date: "2030-01-02", business_day: true }),
    { ok: true, report: null },
    "B5 retired: missing-table binance_detail_read returns null without DDL",
  );
  assert.deepEqual(binanceCold.violations, [], "B5 retired: missing-table binance_detail_read performs zero storage writes");
}

// 3a. The account-identity inventory is served cold, before initialization,
// with the trap armed before construction: every classified section of both
// named objects, an unknown section and an unsupported method, with no write
// and no initialization. Ordinary initialization is lazy and equivalent: the
// same statements in the same order on the first fetch or alarm, once per
// instance, then the ordinary handlers.
{
  const { RuntimeInstances } = await importConsole("application/runtime_instances/durable_object.js");
  const { INVENTORY_DO_PATH, INVENTORY_OBJECTS, INVENTORY_TABLES } = await importConsole("application/account_identity_inventory/constants.js");
  const SECTIONS = Object.keys(registry.INTERNAL_OPERATIONS["action:account_identity_inventory"].sections);
  for (const object of Object.keys(INVENTORY_OBJECTS)) {
    const trap = createReadOnlyStorage({ sqlRows: query => (query === "SELECT total_changes() AS n" ? [{ n: 0 }] : []) });
    const instance = new RuntimeInstances({ storage: trap.storage }, {});
    const call = async body => {
      const response = await instance.fetch(new Request(`https://runtime-instances.invalid${INVENTORY_DO_PATH}`, { method: "POST", body: JSON.stringify({ object, ...body }) }));
      return [response.status, await response.json()];
    };
    const [schemaStatus, schema] = await call({ section: "schema" });
    const scan = schema.scan;
    const bodies = { schema: {}, sql: { table: Object.keys(INVENTORY_TABLES)[0], page_size: 10, scan }, do_kv: { page_size: 10, scan }, finalize: { scan } };
    assert.deepEqual(Object.keys(bodies), SECTIONS, "cold inventory: every classified section is exercised");
    assert.equal(schemaStatus, 200, `cold inventory ${object}: schema`);
    for (const section of SECTIONS) {
      const [status, body] = await call({ section, ...bodies[section] });
      assert.deepEqual([status, body.ok, body.section], [200, true, section], `cold inventory ${object}: section ${section}`);
    }
    const [unknownStatus, unknown] = await call({ section: "probe_section" });
    assert.deepEqual([unknownStatus, unknown], [400, { ok: false, error: "unsupported_section" }], `cold inventory ${object}: an unknown section is rejected`);
    const get = await instance.fetch(new Request(`https://runtime-instances.invalid${INVENTORY_DO_PATH}`));
    assert.deepEqual([get.status, (await get.json()).error], [405, "method_not_allowed"], `cold inventory ${object}: GET is not a section request`);
    assert.deepEqual(trap.violations, [], `cold inventory ${object}: no storage write`);
    assert.equal(trap.statements.some(statement => classifySql(statement) !== null), false, `cold inventory ${object}: only reads reach SQL`);
    assert.equal(instance.storageInitialized, false, `cold inventory ${object}: storage is not initialized`);
  }

  // Initialization equivalence, recorded with a SQL handle that accepts every statement.
  const recorder = () => {
    const log = [];
    const empty = () => ({ toArray: () => [], one: () => null, [Symbol.iterator]: function* () {}, rowsRead: 0, rowsWritten: 0 });
    return { log, storage: { sql: { exec: (statement, ...bindings) => { log.push([String(statement), bindings]); return empty(); } }, get: async () => undefined, list: async () => new Map(), getAlarm: async () => null, transactionSync: fn => fn() } };
  };
  const reference = recorder();
  const prototypeInstance = Object.assign(Object.create(RuntimeInstances.prototype), { sqlStorage: reference.storage.sql, storageInitialized: false });
  prototypeInstance.initializeStorage();
  const initialization = reference.log.map(entry => JSON.stringify(entry));
  assert.ok(reference.log.some(([statement]) => classifySql(statement) === "sql_ddl"), "initialization: schema statements are recorded");
  prototypeInstance.initializeStorage();
  assert.equal(reference.log.length, initialization.length, "initialization: a repeat call on the prototype fixture is a no-op");
  const viaFetch = recorder();
  const fetched = new RuntimeInstances({ storage: viaFetch.storage }, {});
  assert.deepEqual(viaFetch.log, [], "initialization: construction records no statement");
  const first = await fetched.fetch(new Request("https://runtime-instances.invalid/"));
  assert.equal(first.status, 200, "initialization: the first ordinary GET is served");
  assert.deepEqual(viaFetch.log.slice(0, initialization.length).map(entry => JSON.stringify(entry)), initialization, "initialization: the first fetch runs the same statements, bindings and order");
  const afterFirst = viaFetch.log.length;
  assert.equal((await fetched.fetch(new Request("https://runtime-instances.invalid/"))).status, 200, "initialization: a repeat GET is served");
  const desk = [];
  fetched.deskReadbacks = { alarm: async () => { desk.push("alarm"); } };
  await fetched.alarm();
  assert.equal(viaFetch.log.slice(afterFirst).some(([statement]) => classifySql(statement) !== null), false, "initialization: repeat fetch and alarm run no schema statement");
  assert.deepEqual(desk, ["alarm"], "initialization: the alarm still runs the Desk readback alarm");
  const viaAlarm = recorder();
  const alarmed = new RuntimeInstances({ storage: viaAlarm.storage }, {});
  alarmed.deskReadbacks = { alarm: async () => { desk.push("cold alarm"); } };
  await alarmed.alarm();
  assert.deepEqual(viaAlarm.log.map(entry => JSON.stringify(entry)), initialization, "initialization: a cold alarm runs the same statements, bindings and order, then the Desk alarm");
  assert.deepEqual([alarmed.storageInitialized, desk], [true, ["alarm", "cold alarm"]], "initialization: the cold alarm initialized once and ran the Desk alarm");
}

// 3a-2. The Desk N1 read path is served cold, before initialization, with the
// trap armed before construction: GET and every allowed POST action, an
// unknown action, an unsupported method and invalid JSON, with no write and no
// schema DDL. Every table is missing, as on an object whose storage was never
// initialized.
{
  const { RuntimeInstances } = await importConsole("application/runtime_instances/durable_object.js");
  const { DESK_READ_DO_PATH } = await importConsole("application/runtime_instances/desk_n1_readback.js");
  const missingTable = query => {
    const table = /FROM\s+([a-z_]+)/i.exec(query)?.[1];
    throw new Error(`no such table: ${table || "unknown"}: SQLITE_ERROR`);
  };
  const directory = {
    keys: ["runtime_daily:synthetic"], complete: true, cursor: null, retry_at: 0,
    scanned_at: Date.parse("2030-01-01T00:00:00Z"), error: null,
  };
  const trap = createReadOnlyStorage({ sqlRows: missingTable, kv: { "console-kv-directory-v1": directory } });
  const instance = new RuntimeInstances({ storage: trap.storage }, {});
  const call = async init => {
    const response = await instance.fetch(new Request(`https://runtime-instances.invalid${DESK_READ_DO_PATH}`, init));
    return [response.status, await response.json()];
  };
  const [getStatus, get] = await call({});
  assert.deepEqual(
    [getStatus, get.ok, get.revision, get.instances, get.initialized, get.account_options, get.history, get.no_order, get.execution_authority_granted],
    [200, true, 0, [], false, {}, [], true, false],
    "cold desk read: GET is an empty uninitialized state",
  );
  const factsContext = { platform: "ibkr", account_key: "synthetic-account", account_scope: "synthetic-scope",
    account_selector: "U0000000", target_id: "synthetic-target", source_binding_id: "a".repeat(64) };
  const emptyHumanDecision = body => body.ok === true && body.migrated === false && body.blocked === false
    && body.eligible === false && body.expired === false && body.expires_at === null
    && body.material_key === null && body.decision === null;
  const cases = [
    ["account_facts_list", { action: "account_facts_list", accounts: [factsContext] },
      (status, body) => status === 200 && body.ok === true && Array.isArray(body.observations) && body.observations.length === 0],
    ["account_facts_history_read", { action: "account_facts_history_read", ...factsContext },
      (status, body) => status === 200 && body.ok === true && Array.isArray(body.days) && body.days.length === 0 && body.externalFlow === null],
    ["account_facts_history_read:external-flow-coverage", { action: "account_facts_history_read", projection: "external-flow-coverage", ...factsContext },
      (status, body) => status === 200 && body.ok === true && body.read_status === "absent"],
    ["credential_maintenance_read", { action: "credential_maintenance_read" },
      (status, body) => status === 200 && body.id === "ibkr_flex" && body.metadata_revision === 0 && body.phase === "unknown"],
    ["desk_readback_latest", { action: "desk_readback_latest", owner: "synthetic-owner", actor: "synthetic-actor" },
      (status, body) => status === 200 && body.readbacks && Object.keys(body.readbacks).length === 0],
    ["owner_read", { action: "owner_read", actor: "synthetic-actor", subject_id: "synthetic-subject" },
      (status, body) => status === 200 && emptyHumanDecision(body)],
    ["recovery_read", { action: "recovery_read", actor: "synthetic-actor", subject_id: "synthetic-subject" },
      (status, body) => status === 200 && emptyHumanDecision(body)],
    ["promotion_read", { action: "promotion_read", actor: "synthetic-actor", subject_id: "synthetic-subject" },
      (status, body) => status === 200 && emptyHumanDecision(body)],
    ["application_latest", { action: "application_latest", actor: "synthetic-actor", ticket_id: "synthetic-ticket" },
      (status, body) => status === 200 && body.ok === true && body.application === null],
    ["read", { action: "read", prefix: "runtime_daily:" },
      (status, body) => status === 200 && body.ok === true && Array.isArray(body.keys)
        && body.keys.length === 1 && body.keys[0].name === "runtime_daily:synthetic" && body.list_complete === true],
  ];
  for (const [action, command, matches] of cases) {
    const [status, body] = await call({ method: "POST", body: JSON.stringify(command) });
    assert.ok(matches(status, body), `cold desk read: ${action} answers on missing tables`);
  }
  const [unknownStatus, unknown] = await call({ method: "POST", body: JSON.stringify({ action: "account_facts_put" }) });
  assert.deepEqual([unknownStatus, unknown], [400, { ok: false, error: "unsupported_desk_read_action" }], "cold desk read: a write action is rejected");
  const [methodStatus, method] = await call({ method: "PUT" });
  assert.deepEqual([methodStatus, method], [405, { ok: false, error: "method_not_allowed" }], "cold desk read: an unsupported method is rejected");
  const [jsonStatus, json] = await call({ method: "POST", body: "{" });
  assert.deepEqual([jsonStatus, json], [400, { ok: false, error: "invalid_runtime_instance_request" }], "cold desk read: invalid JSON is rejected");
  const [badPrefixStatus, badPrefix] = await call({ method: "POST", body: JSON.stringify({ action: "read", prefix: "not_indexed:" }) });
  assert.deepEqual([badPrefixStatus, badPrefix], [400, { ok: false, error: "kv_directory_invalid_request" }], "cold desk read: invalid directory prefix is rejected");
  // Directory reads on DESK_READ_DO_PATH must serialize behind in-flight KvDirectory queue work.
  let releasePublish;
  const events = [];
  instance.directory.queue = new Promise(resolve => { releasePublish = resolve; }).then(() => { events.push("publish_done"); });
  const queuedRead = call({ method: "POST", body: JSON.stringify({ action: "read", prefix: "runtime_daily:" }) }).then(result => {
    events.push("read_done");
    return result;
  });
  await Promise.resolve();
  assert.deepEqual(events, [], "cold desk read: directory read waits behind in-flight directory publish");
  releasePublish();
  const [queuedStatus, queuedBody] = await queuedRead;
  assert.deepEqual([queuedStatus, queuedBody.ok, events], [200, true, ["publish_done", "read_done"]], "cold desk read: directory read completes after queued publish");
  assert.deepEqual(trap.violations, [], "cold desk read: no storage write");
  assert.equal(trap.statements.some(statement => classifySql(statement) !== null), false, "cold desk read: only reads reach SQL");
  assert.equal(instance.storageInitialized, false, "cold desk read: storage is not initialized");
  // Existing empty table (no matching row) and corrupt GET payload return structured JSON envelopes.
  const emptyTableTrap = createReadOnlyStorage({
    sqlRows: query => (/FROM\s+instance_state/i.test(query) ? [{ revision: 1, payload: "{bad-json" }] : []),
  });
  const emptyTableDo = new RuntimeInstances({ storage: emptyTableTrap.storage }, {});
  const appResp = await emptyTableDo.fetch(new Request(`https://runtime-instances.invalid${DESK_READ_DO_PATH}`, {
    method: "POST", body: JSON.stringify({ action: "application_latest", actor: "synthetic-actor", ticket_id: "missing-ticket" }),
  }));
  assert.deepEqual([appResp.status, await appResp.json()], [200, { ok: true, application: null }], "cold desk read: application_latest returns null when table exists with no row");
  const corruptGetResp = await emptyTableDo.fetch(new Request(`https://runtime-instances.invalid${DESK_READ_DO_PATH}`));
  assert.deepEqual([corruptGetResp.status, await corruptGetResp.json()], [500, { ok: false, error: "desk_read_failed" }], "cold desk read: GET catches corrupt payload inside error envelope");
  assert.deepEqual(emptyTableTrap.violations, [], "cold desk read: empty/corrupt cases perform no storage write");
  // Seeded desk_readback_latest verifies owner/expiry filtering, read_at latest selection,
  // and exact parity with DeskReadbackStore without initializing storage.
  const { DeskReadbackStore } = await importConsole("application/desk/readback.js");
  const futureExpiry = Date.now() + 3_600_000;
  const pastExpiry = Date.now() - 3_600_000;
  const seededReadbacks = {
    "desk:readbacks:record:rb_old": { owner: "synthetic-owner", expires: futureExpiry, payload: { readback_id: "rb_old", target_id: "t1", read_at: "2026-10-15T01:00:00Z", state: "ok" } },
    "desk:readbacks:record:rb_new": { owner: "synthetic-owner", expires: futureExpiry, payload: { readback_id: "rb_new", target_id: "t1", read_at: "2026-10-15T02:00:00Z", state: "ok" } },
    "desk:readbacks:record:rb_other_owner": { owner: "other-owner", expires: futureExpiry, payload: { readback_id: "rb_other", target_id: "t2", read_at: "2026-10-15T03:00:00Z" } },
    "desk:readbacks:record:rb_expired": { owner: "synthetic-owner", expires: pastExpiry, payload: { readback_id: "rb_exp", target_id: "t3", read_at: "2026-10-15T03:00:00Z" } },
    "desk:readbacks:record:rb_no_target": { owner: "synthetic-owner", expires: futureExpiry, payload: { readback_id: "rb_none", read_at: "2026-10-15T03:00:00Z" } },
  };
  const warmTrap = createReadOnlyStorage({ sqlRows: missingTable, kv: seededReadbacks });
  const warmDo = new RuntimeInstances({ storage: warmTrap.storage }, {});
  const unauthResp = await warmDo.fetch(new Request(`https://runtime-instances.invalid${DESK_READ_DO_PATH}`, {
    method: "POST", body: JSON.stringify({ action: "desk_readback_latest", owner: "synthetic-owner" }),
  }));
  assert.deepEqual([unauthResp.status, await unauthResp.json()], [401, { ok: false, error: "login_required" }], "cold desk read: desk_readback_latest requires actor and owner");
  const warmResp = await warmDo.fetch(new Request(`https://runtime-instances.invalid${DESK_READ_DO_PATH}`, {
    method: "POST", body: JSON.stringify({ action: "desk_readback_latest", owner: "synthetic-owner", actor: "synthetic-actor" }),
  }));
  const warmBody = await warmResp.json();
  const storeParity = await new DeskReadbackStore(warmTrap.storage, async () => { throw new Error("unexpected"); })
    .command({ action: "desk_readback_latest", owner: "synthetic-owner", actor: "synthetic-actor" });
  assert.equal(warmResp.status, 200);
  assert.deepEqual(warmBody, { readbacks: { t1: seededReadbacks["desk:readbacks:record:rb_new"].payload } }, "cold desk read: desk_readback_latest filters owner/expiry and picks latest read_at");
  assert.deepEqual(warmBody, storeParity, "cold desk read: desk_readback_latest matches DeskReadbackStore");
  assert.deepEqual(warmTrap.violations, [], "cold desk read: seeded desk_readback_latest performs no storage write");
  assert.equal(warmDo.storageInitialized, false, "cold desk read: seeded desk_readback_latest does not initialize storage");
}

// 3b. Indirect edges behind registered exceptions. Dependency injection and
// callbacks hide these from name matching, so each one is pinned here: the
// anchors must still be in the code, and the register must still attribute
// the exception to the operation. When an anchor disappears because the edge
// is gone, narrow the exception in the same change instead of editing the
// anchor.
const RS = `${CONSOLE}/application/worker/runtime_support.js`;
const RS_ACCOUNT_SETTINGS = `${CONSOLE}/application/worker/runtime_support/account_settings.js`;
const RS_SESSION_AUTH = `${CONSOLE}/application/worker/runtime_support/session_auth.js`;
const RS_CONFIG_STORE = `${CONSOLE}/application/worker/runtime_support/config_store.js`;
const RS_CURRENT_STRATEGIES = `${CONSOLE}/application/worker/runtime_support/current_strategies.js`;
const RS_RUNTIME_DAILY = `${CONSOLE}/application/worker/runtime_support/runtime_daily.js`;
const DO_ACCOUNT_SETTINGS = `${CONSOLE}/application/runtime_instances/durable_object/account_settings.js`;
const DO = `${CONSOLE}/application/runtime_instances/durable_object.js`;
const CONSOLE_GROUP = "console api group";
const INDIRECT_EDGES = [
  { exception: "B1", operations: ["route:console api group#GET"], description: "Console group injects accountSettingsResponse (diff) and consoleRunControls (run-controls), both requesting account_settings_read", anchors: [
    { route: CONSOLE_GROUP, text: "settings: accountSettingsResponse" },
    { route: CONSOLE_GROUP, text: "runControls: consoleRunControls" },
    { file: RS_ACCOUNT_SETTINGS, block: "export async function accountSettingsResponse(request, env) {", text: "accountSettingsResponseImpl(" },
    { file: `${CONSOLE}/application/account_settings/http.js`, block: "export async function accountSettingsResponse(request, env, deps) {", text: 'action: "account_settings_read"' },
    { file: RS_ACCOUNT_SETTINGS, block: "export async function consoleRunControls(_request, env, account, session) {", text: 'action: "account_settings_read"' },
  ] },
  { exception: "B1", operations: ["route:/api/admin/config#GET"], description: "adminConfigResponse -> buildAdminState -> loadRiskProfileBindings -> risk_profile_read", anchors: [
    { file: RS_SESSION_AUTH, block: "export async function adminConfigResponse(request, env) {", text: "buildAdminState(session, env)" },
    { file: RS_ACCOUNT_SETTINGS, block: "export async function buildAdminState(session, env) {", text: "loadRiskProfileBindings(env)" },
    { file: RS_CONFIG_STORE, block: "export async function loadRiskProfileBindings(env) {", text: 'action: "risk_profile_read"' },
  ] },
  { exception: "B1", operations: ["action:account_settings_read", "action:risk_profile_read"], description: "readAccountSettings -> readRiskProfileAuthority -> ensureRiskProfileAuthority", anchors: [
    { file: DO_ACCOUNT_SETTINGS, block: "readAccountSettings(command) {", text: "this.readRiskProfileAuthority(command.legacy)" },
    { file: DO, block: "readRiskProfileAuthority(legacy) {", text: "this.ensureRiskProfileAuthority(legacy)" },
  ] },
  { exception: "B3", operations: ["route:console api group#GET"], description: "run-controls -> consoleRunControls -> platformControl -> readPlatformRuntimeControl", anchors: [
    { route: CONSOLE_GROUP, text: "runControls: consoleRunControls" },
    { file: RS_ACCOUNT_SETTINGS, block: "export async function consoleRunControls(_request, env, account, session) {", text: "platformControl: [\"ibkr\", \"schwab\"].includes(account.platform)\n      ? () => readPlatformRuntimeControl(env, account.platform, account.target_name)" },
    { file: `${CONSOLE}/application/console_api/run_controls.js`, block: "export async function runControls(account, session, deps) {", text: "await deps.platformControl()" },
  ] },
  { exception: "I2", operations: ["route:console api group#GET"], description: "Console group injects runtime-daily bindings and reader", anchors: [
    { route: CONSOLE_GROUP, text: "runtimeDailyPublicBindings(e," },
    { route: CONSOLE_GROUP, text: "daily: (req, e) => runtimeDailyResponse(" },
  ] },
  { exception: "I2", operations: ["route:/api/config#*"], description: "configPayload -> runtimeDailyPublicBindings -> runtimeDailyRegisteredBindings", anchors: [
    { file: RS_CURRENT_STRATEGIES, block: "export async function configPayload(request, env, ctx) {", text: "runtimeDailyPublicBindings(env, accountConfig.options)" },
    { file: RS_RUNTIME_DAILY, text: "export async function runtimeDailyPublicBindings(env, accountOptions, readRegistered = () => runtimeDailyRegisteredBindings(env, accountOptions)) {" },
  ] },
  { exception: "I2", operations: ["route:/api/runtime-daily#GET"], description: "selected-account runtime-daily read resolves registered bindings", anchors: [
    { file: RS_RUNTIME_DAILY, block: "export async function runtimeDailyResponse(request, env, url, context = null) {", text: "runtimeDailyRegisteredBindings(env, config.options)" },
  ] },
  { exception: "I2", operations: ["route:/api/runtime-daily/sync#POST"], description: "runtime-daily sync (a command) resolves registered bindings", anchors: [
    { file: RS_RUNTIME_DAILY, block: "export async function syncRuntimeDailyResponse(request, env) {", text: "runtimeDailyRegisteredBindings(env, options)" },
  ] },
  { exception: "I2", operations: ["route:/api/desk/ribbon#GET", "route:/api/desk/overview#GET"], description: "Desk N1 runtimeDay -> todaySummary with runtimeDailyPublicBindings", anchors: [
    { file: `${CONSOLE}/worker.js`, block: "function deskN1Deps() {", text: "runtimeDailyPublicBindings(e, (await options(e)).options)" },
    { file: `${CONSOLE}/worker.js`, block: "function deskN1Deps() {", text: "todaySummary(req, e, dailyDeps," },
    { file: `${CONSOLE}/application/desk/ribbon.js`, text: "deps.runtimeDay(request, env, accounts, businessDate" },
    { file: `${CONSOLE}/application/desk/overview.js`, text: "deps.runtimeDay(request, env, configuredAccounts(config.value), businessDate)" },
  ] },
];

function checkIndirectEdges({ edges = INDIRECT_EDGES, sources: src, surface: surf, register: reg, operations, routes = registry.PUBLIC_ROUTES }) {
  const errors = [];
  for (const edge of edges) {
    const entry = (reg.exceptions || []).find(item => item.id === edge.exception);
    for (const op of edge.operations) {
      const registered = entry?.kind === "effect" ? operations.get(op)?.effects.includes(edge.exception) : entry?.reachable_operations?.includes(op);
      if (!registered) errors.push(`edge ${edge.exception} ${op}: the code reaches the exception (${edge.description}) but the registry/register no longer attributes it`);
    }
    for (const anchor of edge.anchors) {
      let text;
      try {
        if (anchor.route) text = surf.routes.get(routeKey(routes.find(route => route.id === anchor.route)?.match ?? ""))?.text;
        else text = anchor.block ? blockAfter(anchor.file, src.get(anchor.file) || "", anchor.block)?.text : src.get(anchor.file);
      } catch (error) { text = null; errors.push(`edge ${edge.exception}: ${error.message}`); }
      if (!text?.includes(anchor.text)) errors.push(`edge ${edge.exception} ${edge.operations.join(",")}: anchor gone from ${anchor.route ? `route ${anchor.route}` : `${anchor.file}${anchor.block ? ` (${anchor.block})` : ""}`}: ${anchor.text.replace(/\s+/g, " ")}; if the edge is gone, narrow the exception`);
    }
  }
  return errors;
}

assert.deepEqual(checkIndirectEdges({ sources, surface, register, operations: result.operations }), [], "indirect exception edges");

// The injected edges behave as anchored: exercised through the real modules
// with stub dependencies; the last probe runs under the read-only trap.
{
  const { consoleApiResponse } = await importConsole("application/console_api/routes.js");
  const calls = [];
  const deps = {
    json: (body, status = 200) => new Response(JSON.stringify(body), { status }),
    readSession: async () => ({ allowed: true, admin: true, login: "synthetic" }),
    command: async () => { throw new Error("unexpected command"); },
    accountOptions: async () => ({ options: { ibkr: [{ key: "synthetic-account", target_name: "synthetic-target" }] } }),
    settings: async request => { calls.push(["settings", new URL(request.url).pathname]); return new Response("{}", { status: 503 }); },
    runControls: async (_request, _env, account) => { calls.push(["runControls", account.key]); return {}; },
  };
  const query = "?platform=ibkr&account=synthetic-account";
  await consoleApiResponse(new Request(`https://console.invalid/api/account-settings/diff${query}`), {}, deps);
  await consoleApiResponse(new Request(`https://console.invalid/api/accounts/run-controls${query}`), {}, deps);
  assert.deepEqual(calls, [["settings", "/api/account-settings"], ["runControls", "synthetic-account"]], "B1/B3: Console group GET reaches the injected settings and runControls dependencies");

  const { runControls } = await importConsole("application/console_api/run_controls.js");
  let platformControlCalls = 0;
  await runControls({ key: "synthetic-account", platform: "ibkr", target_name: "synthetic-target" }, { admin: true, login: "synthetic" }, {
    dispatchAvailable: true,
    platformControl: async () => { platformControlCalls += 1; return { phase: "idle" }; },
    stopReady: async () => false, resumeTarget: async () => null, profileState: async () => ({ reason: "synthetic" }),
  });
  assert.equal(platformControlCalls, 1, "B3: run-controls invokes the platform-control read for an administrator with dispatch");

  const { RuntimeInstances } = await importConsole("application/runtime_instances/durable_object.js");
  const risk = createReadOnlyStorage();
  const self = Object.create(RuntimeInstances.prototype);
  self.sql = risk.storage.sql;
  self.existingAccountInstance = () => ({ state: {}, item: { platform: "ibkr" }, identity: { target_name: "synthetic-target" } });
  assert.throws(() => self.readAccountSettings({ platform: "ibkr", key: "synthetic-account", legacy: { state: "valid", bindings: [] } }), ReadOnlyViolation);
  assert.match(risk.violations[0]?.detail || "", /^INSERT INTO risk_profile_authority/, "B1: readAccountSettings, used by the Desk readback callback, still imports the absent authority");
}

// 4a. The trap adapter catches each write class and allows reads.
{
  const trap = createReadOnlyStorage({ kv: { present: 1 }, sqlRows: () => [{ n: 1 }] });
  assert.deepEqual(trap.storage.sql.exec("SELECT ? AS n", 1).toArray(), [{ n: 1 }]);
  trap.storage.sql.exec("PRAGMA table_info(instance_state)");
  trap.storage.sql.exec("WITH t AS (SELECT 1) SELECT * FROM t");
  assert.equal(await trap.storage.get("present"), 1);
  assert.equal(await trap.storage.getAlarm(), null);
  assert.deepEqual(trap.violations, [], "reads are not violations");
  const sqlWrites = {
    "INSERT INTO t (a) VALUES (?)": "sql_dml", "UPDATE t SET a = 1": "sql_dml", "DELETE FROM t": "sql_dml",
    "REPLACE INTO t VALUES (1)": "sql_dml", "WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x": "sql_dml",
    "CREATE TABLE IF NOT EXISTS t (a)": "sql_ddl", "ALTER TABLE t ADD COLUMN b": "sql_ddl", "DROP INDEX IF EXISTS i": "sql_ddl",
    "PRAGMA user_version = 2": "sql_pragma_write", "PRAGMA journal_mode": "sql_pragma_unreviewed",
    "SELECT 1; DELETE FROM t": "sql_multiple_statements", "/* SELECT */ INSERT INTO t VALUES (1)": "sql_dml",
  };
  for (const [statement, kind] of Object.entries(sqlWrites)) {
    assert.throws(() => trap.storage.sql.exec(statement), error => error instanceof ReadOnlyViolation && error.kind === kind, statement);
  }
  for (const [operation, kind] of [
    [() => trap.storage.put("k", 1), "do_kv_put"], [() => trap.storage.put({ a: 1 }), "do_kv_put"],
    [() => trap.storage.delete("k"), "do_kv_delete"], [() => trap.storage.deleteAll(), "do_kv_delete_all"],
    [() => trap.storage.setAlarm(Date.now()), "alarm_set"], [() => trap.storage.deleteAlarm(), "alarm_delete"],
    [() => trap.storage.transaction(txn => txn.put("k", 1)), "do_kv_put"], [() => trap.storage.transaction(txn => txn.setAlarm(1)), "alarm_set"],
  ]) {
    await assert.rejects(operation, error => error instanceof ReadOnlyViolation && error.kind === kind, kind);
  }
  // A swallowed violation is still recorded.
  try { trap.storage.sql.exec("ALTER TABLE t ADD COLUMN c"); } catch { /* code under test may catch */ }
  assert.equal(trap.violations.at(-1).kind, "sql_ddl");
  assert.deepEqual(trap.snapshot().kv, { present: 1 }, "no trapped write changed fixture state");

  const kv = createReadOnlyKv({ "config:a": "{\"x\":1}" });
  assert.deepEqual(await kv.namespace.get("config:a", "json"), { x: 1 });
  assert.deepEqual((await kv.namespace.list({ prefix: "config:" })).keys, [{ name: "config:a" }]);
  await assert.rejects(() => kv.namespace.put("config:a", "{}"), error => error.kind === "kv_put");
  await assert.rejects(() => kv.namespace.delete("config:a"), error => error.kind === "kv_delete");
  assert.deepEqual(kv.violations.map(v => v.kind), ["kv_put", "kv_delete"]);
  // A truncated listing is not complete and its cursor resumes after the page.
  const paged = createReadOnlyKv({ "config:a": "1", "config:b": "2", "other:c": "3" });
  const first = await paged.namespace.list({ prefix: "config:", limit: 1 });
  assert.deepEqual(first.keys, [{ name: "config:a" }], "KV list: two matching keys, limit 1, first page");
  assert.equal(first.list_complete, false, "KV list: a truncated page is not reported complete");
  assert.ok(first.cursor, "KV list: a truncated page carries a continuation cursor");
  const second = await paged.namespace.list({ prefix: "config:", limit: 1, cursor: first.cursor });
  assert.deepEqual(second, { keys: [{ name: "config:b" }], list_complete: true, cursor: "" }, "KV list: the cursor resumes and the last page is complete");
  assert.deepEqual(await paged.namespace.list({ prefix: "config:" }), { keys: [{ name: "config:a" }, { name: "config:b" }], list_complete: true, cursor: "" }, "KV list: an untruncated listing is unchanged");
  assert.equal(classifySql("select a from t"), null);

  // Comment markers and semicolons inside strings or quoted identifiers are
  // literal text; they cannot hide a later statement (review F1). Each script
  // below deletes a row in a real SQLite database.
  const reads = [
    "SELECT \"--\" FROM t", "SELECT [/*], `*/` FROM t", "SELECT \"a;b\", 'c;d' FROM t", "SELECT 'it''s -- fine' FROM t",
    "SELECT a FROM t WHERE b = 'DELETE FROM t'", "SELECT 1; -- trailing comment", "SELECT 1 /* ; */;", "SELECT replace(a, 'x', 'y') FROM t",
    "PRAGMA table_info('instance_state')",
  ];
  for (const statement of reads) assert.equal(classifySql(statement), null, statement);
  const scripts = {
    "SELECT '--'; DELETE FROM t;": "sql_multiple_statements",
    "SELECT '/*'; DELETE FROM t; SELECT '*/';": "sql_multiple_statements",
    "SELECT \"--\"; DELETE FROM t": "sql_multiple_statements",
    "SELECT [/*]; DELETE FROM t; SELECT [*/]": "sql_multiple_statements",
    "SELECT `--`; DELETE FROM t": "sql_multiple_statements",
    "SELECT 1 -- note\n; DELETE FROM t": "sql_multiple_statements",
    "SELECT 1 /* ; */ ; DELETE FROM t": "sql_multiple_statements",
    "SELECT 'a'';--'; DELETE FROM t": "sql_multiple_statements",
    "DELETE FROM t; SELECT 1": "sql_multiple_statements",
    "SELECT 1; SELECT 2": "sql_multiple_statements",
    "SELECT * FROM t WHERE a IN (SELECT 1); UPDATE t SET a = 2": "sql_multiple_statements",
    "SELECT 'unterminated": "sql_unsupported_syntax",
    "SELECT \"unterminated FROM t": "sql_unsupported_syntax",
    "SELECT [unterminated FROM t": "sql_unsupported_syntax",
    "SELECT 1 /* unterminated": "sql_unsupported_syntax",
    "WITH x AS (SELECT '--') DELETE FROM t": "sql_dml",
    "PRAGMA table_info(t) = 1": "sql_pragma_write",
    "PRAGMA \"user_version\" = 2": "sql_pragma_write",
  };
  const mixed = createReadOnlyStorage({ sqlRows: () => { throw new Error("a rejected script reached the fixture"); } });
  for (const [script, kind] of Object.entries(scripts)) {
    assert.equal(classifySql(script), kind, script);
    // Swallowed by the code under test: still recorded, never executed.
    try { mixed.storage.sql.exec(script); } catch (error) { assert.ok(error instanceof ReadOnlyViolation, script); }
  }
  assert.deepEqual(mixed.violations.map(v => v.kind), Object.values(scripts), "every rejected script is recorded");
  assert.equal(mixed.violations[0].detail, "SELECT ''; DELETE FROM t", "violation detail is comment-free and string-redacted");
}

// 4b. Each baseline check fails on an injected violation.
{
  const run = overrides => validate({ ...baseline, ...overrides }).errors;
  const clone = value => structuredClone(value);
  const expectError = (errors, pattern, label) => assert.ok(errors.some(error => pattern.test(error)), `${label}: expected ${pattern}, got ${JSON.stringify(errors)}`);

  // (a) A new route branch or internal action without a classification.
  const routesPlus = new Map(surface.routes);
  const probeCondition = 'url.pathname === "/api/probe-unclassified" && request.method === "GET"';
  routesPlus.set(routeKey(probeCondition), { condition: probeCondition, text: "probe" });
  expectError(run({ surface: { ...surface, routes: routesPlus } }), /^unclassified route branch/, "probe (a) route");
  expectError(run({ surface: { ...surface, internal: new Set([...surface.internal, "action:probe_read"]) } }), /^unclassified internal operation action:probe_read/, "probe (a) action");
  const extraFamily = extracted(applyEdits(sources, [{ file: "application/runtime_instances/durable_object.js", from: "if (HK_STOP_DO_ACTIONS.has(command?.action)) {", to: "if (PROBE_DO_ACTIONS.has(command?.action)) {}\n      if (HK_STOP_DO_ACTIONS.has(command?.action)) {" }]));
  expectError(extraFamily.errors, /family_unknown: unknown action family PROBE_DO_ACTIONS/, "probe (a) family");

  // (b) A new excepted operation or a new caller without a register change.
  const internalPlus = { ...registry.INTERNAL_OPERATIONS, "action:hk_stop_read": { effect: ["B3", "B0"], scope: "undeclared" } };
  expectError(run({ internal: internalPlus }), /exception B3: operation action:hk_stop_read reaches this exception but the register does not list it/, "probe (b) exception entry");
  expectError(run({ internal: { ...registry.INTERNAL_OPERATIONS, "action:hk_stop_read": { effect: "B9", scope: "undeclared" } } }), /effect B9 is not a registered exception id/, "probe (b) new id");
  const sourcesPlus = new Map(sources);
  sourcesPlus.set(`${CONSOLE}/application/probe_new_caller.js`, "import { credentialRotationResponse } from \"../secretRotation.js\";\nexport const probe = env => credentialRotationResponse(env, {}, {});\n");
  expectError(run({ sources: sourcesPlus }), /exception B4 helper credentialRotationResponse: call sites changed/, "probe (b) caller");

  // (c) An expired deadline.
  const expired = clone(register);
  expired.exceptions[0].expires_on = addDays(today, -1);
  expectError(run({ register: expired }), /expired on/, "probe (c) expiry");
  const lastDeadline = register.exceptions
    .flatMap(entry => [entry.expires_on, ...(entry.interim_deadlines || []).map(deadline => deadline.due_on)])
    .sort().at(-1);
  expectError(run({ today: addDays(lastDeadline, 1) }), /expired on/, "probe (c) clock");
  const tooLong = clone(register);
  tooLong.exceptions[0].expires_on = addDays(ADOPTED_ON, MAX_WINDOW_DAYS + 1);
  tooLong.exceptions[0].interim_deadlines = [];
  delete tooLong.exceptions[0].replan;
  expectError(run({ register: tooLong }), /exceeds the 60-day window/, "probe (c) window");

  // (d) A register or registry entry that no longer corresponds to real code.
  const dangling = clone(register);
  dangling.exceptions.find(entry => entry.id === "B1").helpers[0].symbol = "ensureRiskProfileAuthorityRemoved";
  expectError(run({ register: dangling }), /dangling, ensureRiskProfileAuthorityRemoved is not defined/, "probe (d) helper");
  const danglingOp = clone(register);
  danglingOp.exceptions[0].reachable_operations.push("action:probe_removed");
  expectError(run({ register: danglingOp }), /dangling operation action:probe_removed/, "probe (d) operation");
  const staleRoutes = [...registry.PUBLIC_ROUTES, { id: "/api/probe-removed", match: 'url.pathname === "/api/probe-removed"', handler: "probe", effects: { GET: "observation" }, scope: "static" }];
  expectError(run({ routes: staleRoutes }), /stale entry, no worker.js route branch/, "probe (d) route");

  // The inventory classification is exact (PR #1173): its route entry, its
  // operation and each section of its closed set are required, a section the
  // code no longer dispatches is stale, and a section cannot carry another effect.
  const INVENTORY_ID = "action:account_identity_inventory";
  const inventoryEntry = registry.INTERNAL_OPERATIONS[INVENTORY_ID];
  const withInventory = entry => ({ ...registry.INTERNAL_OPERATIONS, [INVENTORY_ID]: entry });
  expectError(run({ routes: registry.PUBLIC_ROUTES.filter(route => route.match !== "url.pathname === INVENTORY_ROUTE") }), /^unclassified route branch in worker\.js: url\.pathname === INVENTORY_ROUTE/, "inventory route entry required");
  const { [INVENTORY_ID]: _inventory, ...withoutInventory } = registry.INTERNAL_OPERATIONS;
  expectError(run({ internal: withoutInventory }), /^unclassified internal operation action:account_identity_inventory$/, "inventory operation required");
  const { finalize: _finalize, ...withoutFinalize } = inventoryEntry.sections;
  expectError(run({ internal: withInventory({ ...inventoryEntry, sections: withoutFinalize }) }), /^unclassified section action:account_identity_inventory#finalize$/, "inventory section required");
  expectError(run({ internal: withInventory({ ...inventoryEntry, sections: { ...inventoryEntry.sections, probe_removed: "observation" } }) }), /^stale section action:account_identity_inventory#probe_removed: not dispatched by current code$/, "stale inventory section");
  expectError(run({ internal: withInventory({ ...inventoryEntry, sections: { ...inventoryEntry.sections, sql: "B0" } }) }), /^action:account_identity_inventory#sql: section effect differs from the operation effect$/, "inventory section effect");

  // (e) Extraction is a strict AST admission check (review F2; matrix of the
  // F2 design). Each probe edits an in-memory copy of the real source with the
  // registry and register unchanged. "Discover": extraction admits the source,
  // finds the added operation and validation fails for its missing
  // classification. "Reject": extraction fails with the specific unsupported
  // form. In both cases validation, which decides this suite's exit, is not
  // clean. "Pass": identical sets and clean validation.
  const DO_FILE = "application/runtime_instances/durable_object.js";
  const HK_BRANCH = "if (HK_STOP_DO_ACTIONS.has(command?.action)) {";
  const HK_BODY = "return json(this.storage.transactionSync(() => this.hkStopCommand(command)));";
  const GET_BRANCH = 'if (request.method === "GET") return json(this.response(this.read()));';
  // The alarm member, the anchor for probes that add a member after it.
  const DO_ALARM = "  async alarm() {\n    this.initializeStorage();\n    await this.deskReadbacks.alarm();\n  }";
  const ROOT_BRANCH = '      if (url.pathname === "/") {';
  const PROBE_ROUTE = 'if (url.pathname === "/api/probe-unclassified" && request.method === "GET") return new Response("probe");';
  const edit = (file, from, to) => applyEdits(sources, [{ file, from, to }]);
  const beforeHk = text => edit(DO_FILE, HK_BRANCH, `${text}\n      ${HK_BRANCH}`);
  const inHk = text => edit(DO_FILE, HK_BODY, `${text}\n        ${HK_BODY}`);
  const beforeGet = text => edit(DO_FILE, GET_BRANCH, `${text}\n      ${GET_BRANCH}`);
  const beforeRoot = text => edit("worker.js", ROOT_BRANCH, `      ${text}\n${ROOT_BRANCH}`);
  const outcomes = [];
  const validated = probedSources => {
    const probed = extracted(probedSources);
    return { probed, errors: run({ surface: probed, sources: probedSources }) };
  };
  const discover = (label, probedSources, pattern) => {
    const { probed, errors } = validated(probedSources);
    assert.deepEqual(probed.errors, [], `discover ${label}: admitted without an extraction error`);
    expectError(errors, pattern, `discover ${label}`);
    outcomes.push(["discover", label, errors.find(error => pattern.test(error))]);
  };
  const reject = (label, probedSources, pattern) => {
    const { probed, errors } = validated(probedSources);
    expectError(probed.errors, pattern, `reject ${label}`);
    assert.notDeepEqual(errors, [], `reject ${label}: validation fails`);
    outcomes.push(["reject", label, probed.errors.find(error => pattern.test(error))]);
  };
  // Either outcome is acceptable; a silent pass is not.
  const discoverOrReject = (label, probedSources, discoverPattern, rejectPattern) => {
    const { probed, errors } = validated(probedSources);
    const found = probed.errors.find(error => rejectPattern.test(error)) || errors.find(error => discoverPattern.test(error));
    assert.ok(found, `${label}: expected ${discoverPattern} or ${rejectPattern}, got ${JSON.stringify(errors)}`);
    outcomes.push([probed.errors.length ? "reject" : "discover", label, found]);
  };
  const pass = (label, probedSources) => {
    const { probed, errors } = validated(probedSources);
    assert.deepEqual(probed.errors, [], `pass ${label}: no extraction error`);
    assert.deepEqual([...probed.routes.keys()], [...surface.routes.keys()], `pass ${label}: identical route branches`);
    assert.deepEqual([...probed.internal].sort(), [...surface.internal].sort(), `pass ${label}: identical internal operations`);
    assert.deepEqual(errors, [], `pass ${label}: validation passes`);
    outcomes.push(["pass", label, ""]);
  };
  const UNCLASSIFIED_ROUTE = /^unclassified route branch in worker\.js: url\.pathname === "\/api\/probe-unclassified"/;
  const UNCLASSIFIED_READ = /^unclassified internal operation action:instance_state:probe_read$/;
  const COMPUTED = /computed_access: computed access on receiver/;

  // New Worker route: any indentation, tabs, the same line.
  for (const indent of ["", " ", "    ", "      ", "          ", "\t", "\t\t"]) {
    discover(`Worker route indented ${JSON.stringify(indent)}`, edit("worker.js", ROOT_BRANCH, `${indent}${PROBE_ROUTE}\n${ROOT_BRANCH}`), UNCLASSIFIED_ROUTE);
  }
  discover("Worker route on the same line as another", edit("worker.js", ROOT_BRANCH, `      ${PROBE_ROUTE} ${ROOT_BRANCH.trim()}`), UNCLASSIFIED_ROUTE);
  discover("Worker route with brackets in strings, regex and templates", beforeRoot('if (url.pathname === "/api/probe-braces") { const s = "}{"; const r = /[}{]/; return new Response(`${s}}`); }'), /^unclassified route branch.*probe-braces/);

  // Spelling of an action comparison (FIX2 probes 1, 4-7).
  discover("comment inside the action member", beforeHk('if (command./* dispatch */action === "probe_read") return json({ probe: true });'), UNCLASSIFIED_READ);
  discover("parenthesized action member", beforeHk('if ((command.action) === "probe_read") return json({ probe: true });'), UNCLASSIFIED_READ);
  discover("repeated parentheses around the receiver", beforeHk('if (((command)).action === "probe_read") return json({ probe: true });'), UNCLASSIFIED_READ);
  discover("single-quoted action value", beforeHk("if (command.action === 'probe_read') return json({ probe: true });"), UNCLASSIFIED_READ);
  discover("plain-template action value", beforeHk("if (command.action === `probe_read`) return json({ probe: true });"), UNCLASSIFIED_READ);
  discover("reversed comparison", beforeHk('if ("probe_read" === command?.action) return json({ probe: true });'), UNCLASSIFIED_READ);
  discoverOrReject("comparison inside a template interpolation", beforeHk('if (`${command.action === "probe_read"}` === "true") return json({ probe: true });'),
    UNCLASSIFIED_READ, /statement: dispatch-level statement not admitted/);
  discover("comparison inside a template interpolation in a gated body", inHk('if (`${command.action === "probe_read"}` === "true") return json({ probe: true });'), UNCLASSIFIED_READ);

  // Computed access on a receiver, whatever its key (FIX2 probes 2, 10, 11).
  reject("request[\"method\"]", beforeGet('if (request["method"] === "PUT") return json({ probe: true });'), COMPUTED);
  reject("request[probeKey]", beforeGet('if (request[probeKey] === "PUT") return json({ probe: true });'), COMPUTED);
  reject("(command)[\"act\" + \"ion\"]", beforeHk('if ((command)["act" + "ion"] === "probe_read") return json({ probe: true });'), COMPUTED);
  reject("(request)[\"me\" + \"thod\"]", beforeGet('if ((request)["me" + "thod"] === "PUT") return json({ probe: true });'), COMPUTED);
  for (const access of ['((command))["action"]', 'command?.["action"]', 'command["\\u0061ction"]', "command[`action`]", 'command[`act${"ion"}`]', 'command["action"]']) {
    reject(`computed command access ${access}`, beforeHk(`if (${access} === "probe_read") return json({ probe: true });`), COMPUTED);
  }
  for (const access of ['request?.["method"]', "(request)[`method`]", "((request))['met' + 'hod']"]) {
    reject(`computed request access ${access}`, beforeGet(`if (${access} === "PUT") return json({ probe: true });`), COMPUTED);
  }
  reject("computed command access in a gated body", inHk('if (command["action"] === "probe_read") return json({ probe: true });'), COMPUTED);
  reject("computed url access in a Worker route", beforeRoot('if (url["pathname"] === "/api/probe") return new Response("probe");'), COMPUTED);
  reject("optional computed url access in a route body", edit("worker.js", 'if (url.pathname === "/api/session") return', 'if (url.pathname === "/api/session") if (url?.["pathname"]) return'), COMPUTED);
  reject("computed request access in a Worker route", beforeRoot('if (url.pathname === "/api/probe" && (request)["method"] === "GET") return new Response("probe");'), COMPUTED);
  reject("computed access in rotationCommand", edit("secretRotation.js", "  if (c.action === 'rotation_denied')", "  if (c['action'] === 'rotation_probe') return { probe: true };\n  if (c.action === 'rotation_denied')"), COMPUTED);
  reject("computed access in KvDirectory.run", edit("kv_directory.js", '    if (command.action === "cache") {', '    if (command[`action`] === "probe") return { probe: true };\n    if (command.action === "cache") {'), COMPUTED);

  // Aliases, destructuring, reflection, forwarding.
  reject("alias of command", beforeHk('const probeCommand = command;'), /alias: receiver command bound to another name/);
  reject("alias of command in a gated body", inHk('const probeAlias = command; if (probeAlias.action === "probe_read") return json({});'), /alias: receiver command bound to another name/);
  reject("destructured action", beforeHk('const { action } = command;\n      if (action === "probe_read") return json({});'), /destructuring: receiver command bound to another name/);
  reject("destructuring assignment", inHk('let probeAction; ({ action: probeAction } = command);'), /destructuring: receiver command assigned elsewhere/);
  reject("Reflect.get on command", beforeHk('if (Reflect.get(command, "action") === "probe_read") return json({});'), /reflection: receiver command passed to Reflect/);
  reject("Object.entries on request", inHk('if (Object.entries(request).length) return json({});'), /reflection: receiver request passed to Object/);
  reject("helper forwarding outside a gate", beforeHk('if (probeDispatch(command)) return json({});'), /forwarding: receiver command forwarded outside a gated branch/);
  reject("IIFE forwarding", inHk('if (((c) => c.action === "probe_read")(command)) return json({});'), /forwarding: receiver command passed to an immediately invoked function/);
  reject("spread copy of command", beforeHk('if (probeDispatch({ ...command })) return json({});'), /alias: receiver command spread/);
  reject("shorthand property forwarding", beforeHk('if (probeDispatch({ command })) return json({});'), /alias: shorthand property passes receiver command/);
  reject("reassignment of command", beforeHk('command = { action: "probe_read" };'), /reassignment: receiver command is reassigned/);
  reject("write to command.action", inHk('command.action = "probe_read";'), /mutation: write to command\.action/);
  reject("shadowed receiver", inHk("for (const request of []) json(request);"), /shadowing: declaration shadows receiver request/);
  reject("dynamic evaluation", inHk('if (eval("command.action") === "probe_read") return json({});'), /dynamic_evaluation: eval reference/);
  reject("Worker path alias", beforeRoot("const path = url.pathname;"), /statement: route dispatch must be a top-level if-branch; not admitted: const path/);
  reject("Worker destructured pathname", edit("worker.js", "    const url = new URL(request.url);\n    try {", "    const url = new URL(request.url);\n    try {\n      const { pathname } = url;"), /destructuring: receiver url bound to another name/);
  reject("Worker request alias in a route body", edit("worker.js", 'if (url.pathname === "/api/session") return', 'if (url.pathname === "/api/session") { const probeRequest = request; }\n      if (url.pathname === "/api/session") return'), /alias: receiver request bound to another name/);
  reject("rotationCommand destructured action", edit("secretRotation.js", "  if (c.action === 'rotation_denied')", "  const { action: probeAction } = c;\n  if (c.action === 'rotation_denied')"), /destructuring: receiver c bound to another name/);
  reject("KvDirectory.run helper forwarding", edit("kv_directory.js", '    if (command.action === "cache") {', '    if (probeDispatch(command)) return { probe: true };\n    if (command.action === "cache") {'), /forwarding: receiver command forwarded outside a gated branch/);

  // Fourth-round counterexamples (review F2.1): a gated branch is not
  // authorization to forward a receiver, call a method on it or evaluate code.
  const PERF_BRANCH = 'if (url.pathname.startsWith("/api/performance/")) {';
  const inPerf = text => edit("worker.js", PERF_BRANCH, `${PERF_BRANCH}\n        ${text}`);
  const PROBE_FORWARD = 'function probeForward(r) {\n          return r.url.endsWith("/api/performance/probe-unclassified");\n        }';
  reject("helper forwarding with a renamed parameter", inPerf(`${PROBE_FORWARD}\n        if (probeForward(request)) return new Response("probe-forward");`),
    /forwarding: receiver request forwarded to an unreviewed call probeForward\(request\)/);
  reject("helper forwarding inside a template interpolation", inPerf(`${PROBE_FORWARD}\n        if (\`\${probeForward(request)}\` === "true") return new Response("probe-forward");`),
    /forwarding: receiver request forwarded to an unreviewed call probeForward\(request\)/);
  reject("arrow helper forwarding", inPerf('const probeArrow = (x) => x.url.includes("probe");\n        if (probeArrow(request)) return new Response("probe");'),
    /forwarding: receiver request forwarded to an unreviewed call probeArrow\(request\)/);
  reject("receiver-producing call valueOf", inPerf('const r = request.valueOf();\n        if (new URL(r.url)["path" + "name"] === "/api/performance/probe-unclassified") return new Response("probe-valueof");'),
    /receiver_call: method call request\.valueOf\(\) on a receiver is admitted only in a reviewed template/);
  reject("computed globalThis evaluation", inPerf('if (globalThis["ev" + "al"]("true")) return new Response("probe-eval");'),
    /dynamic_evaluation: global globalThis is not admitted in the dispatch set/);

  // Entry replacement (review F2.2): any reference to an entry class or the
  // Worker default export outside its admitted use, whatever the spelling.
  const DO_END = '      throw new HttpError("unsupported_ux1_action", 400);\n    });\n  }\n}\n';
  const afterDo = text => edit(DO_FILE, DO_END, `${DO_END}${text}\n`);
  const PROBE_WRAPPER = 'async function(r) {\n  if (r.method === "PUT" && new URL(r.url).pathname === "/probe-unclassified") return new Response("probe-replacement");\n  return originalProbeFetch.call(this, r);\n}';
  reject("computed prototype replacement of RuntimeInstances.fetch", afterDo(`const originalProbeFetch = RuntimeInstances.prototype.fetch;\nRuntimeInstances.prototype["fe" + "tch"] = ${PROBE_WRAPPER};`),
    /module graph: entry_replaced: RuntimeInstances is referenced in .*RuntimeInstances\.prototype\["fe" \+ "tch"\]/);
  reject("defineProperty replacement of RuntimeInstances.fetch", afterDo(`const originalProbeFetch = RuntimeInstances.prototype.fetch;\nObject.defineProperty(RuntimeInstances.prototype, "fetch", { value: ${PROBE_WRAPPER} });`),
    /module graph: entry_replaced: RuntimeInstances is referenced in .*Object\.defineProperty\(RuntimeInstances\.prototype/);
  reject("computed replacement of KvDirectory.run", edit("kv_directory.js", "export const DIRECTORY_PATH", 'KvDirectory.prototype["r" + "un"] = async () => ({ probe: true });\nexport const DIRECTORY_PATH'),
    /module graph: entry_replaced: KvDirectory used other than as new KvDirectory/);
  const defaultProbe = new Map(edit("worker.js", "export default {", 'import "./application/probe_default.js";\nexport default {'));
  defaultProbe.set(`${CONSOLE}/application/probe_default.js`, 'import worker from "../worker.js";\nworker["fe" + "tch"] = async () => new Response("probe");\n');
  reject("computed replacement of the Worker fetch from another module", defaultProbe, /module graph: entry_replaced: the Worker default export is referenced in .*probe_default\.js/);

  // Family mutation by import identity (review F2.3): namespace members and
  // escaped identifiers resolve to the family binding.
  const HK_MARKED = `${HK_BRANCH}\n        if (command.probe_marker) return json({ probe: true });`;
  reject("family mutation through a namespace import", applyEdits(sources, [
    { file: DO_FILE, from: DO_END, to: `${DO_END}import * as probeConstants from "../hk_stop/constants.js";\nprobeConstants.HK_STOP_DO_ACTIONS.add("probe_namespace");\n` },
    { file: DO_FILE, from: HK_BRANCH, to: HK_MARKED }]), /module graph: family_mutation: HK_STOP_DO_ACTIONS used other than \.has\(\) in .*probeConstants\.HK_STOP_DO_ACTIONS\.add/);
  const escapedProbe = applyEdits(sources, [
    { file: DO_FILE, from: DO_END, to: `${DO_END}import "../hk_stop/probe_mutation.js";\n` },
    { file: DO_FILE, from: HK_BRANCH, to: HK_MARKED }]);
  escapedProbe.set(`${CONSOLE}/application/hk_stop/probe_mutation.js`, 'import { HK\\u005fSTOP_DO_ACTIONS } from "./constants.js";\nHK\\u005fSTOP_DO_ACTIONS.add("probe_escape");\n');
  reject("family mutation through an escaped identifier", escapedProbe, /module graph: family_mutation: HK_STOP_DO_ACTIONS used other than \.has\(\) in .*probe_mutation\.js/);
  const namespaceReexport = new Map(edit(DO_FILE, DO_END, `${DO_END}import { probeNs } from "../hk_stop/probe_ns.js";\nprobeNs.HK_STOP_DO_ACTIONS.add("probe_ns");\n`));
  namespaceReexport.set(`${CONSOLE}/application/hk_stop/probe_ns.js`, 'export * as probeNs from "./constants.js";\n');
  reject("family mutation through a namespace re-export", namespaceReexport, /module graph: entry_replaced: export \* as probeNs re-exports dispatch bindings/);

  // Fifth-round counterexamples (review FIX4B): a dynamic import, an exported
  // namespace import and a same-named forward target keep the spelling but
  // lose the reviewed binding.
  const familyProbe = (text, files = {}) => {
    const probed = applyEdits(sources, [{ file: DO_FILE, from: DO_END, to: `${DO_END}${text}\n` }, { file: DO_FILE, from: HK_BRANCH, to: HK_MARKED }]);
    for (const [name, body] of Object.entries(files)) probed.set(`${CONSOLE}/application/hk_stop/${name}`, body);
    return probed;
  };
  const DYNAMIC = /module graph: family_mutation: dynamic import of .*hk_stop\/constants\.js, which exports HK_STOP_DO_ACTIONS, is not admitted/;
  reject("family mutation through a dynamic import namespace", familyProbe('const probeConstants = await import("../hk_stop/constants.js"); probeConstants.HK_STOP_DO_ACTIONS.add("probe_dynamic");'), DYNAMIC);
  reject("family mutation through a destructured dynamic import", familyProbe('const { HK_STOP_DO_ACTIONS: probeFamily } = await import("../hk_stop/constants.js"); probeFamily.add("probe_dynamic");'), DYNAMIC);
  reject("family mutation through an exported namespace import", familyProbe('import { probeNs } from "../hk_stop/probe_barrel.js"; probeNs.HK_STOP_DO_ACTIONS.add("probe_dynamic");',
    { "probe_barrel.js": 'import * as probeNs from "./constants.js"; export { probeNs };' }),
  /module graph: family_mutation: namespace probeNs of .*hk_stop\/constants\.js, which exports HK_STOP_DO_ACTIONS, is re-exported as probeNs in .*probe_barrel\.js/);
  reject("family mutation through an exported namespace import of a chained barrel", familyProbe('import { probeNs } from "../hk_stop/probe_outer.js"; probeNs.HK_STOP_DO_ACTIONS.add("probe_chain");', {
    "probe_star.js": 'export * from "./constants.js";\n',
    "probe_inner.js": 'import * as probeNs from "./probe_star.js";\nexport { probeNs as probeNs };\n',
    "probe_outer.js": 'export { probeNs } from "./probe_inner.js";\n',
  }), /module graph: family_mutation: namespace probeNs of .*hk_stop\/probe_star\.js, which exports HK_STOP_DO_ACTIONS, is re-exported as probeNs in .*probe_inner\.js/);
  reject("family mutation through export * as of a chained barrel", familyProbe('import { probeNs } from "../hk_stop/probe_outer.js"; probeNs.HK_STOP_DO_ACTIONS.add("probe_chain");', {
    "probe_star.js": 'export * from "./constants.js";\n',
    "probe_outer.js": 'export * as probeNs from "./probe_star.js";\n',
  }), /module graph: entry_replaced: export \* as probeNs re-exports dispatch bindings of .*hk_stop\/probe_star\.js/);

  // Sixth-round counterexamples (review FIX5): `export *` chains carry the
  // binding to any depth, so the outer barrel exports the family too.
  const TWO_STARS = { "probe_inner.js": 'export * from "./constants.js";\n', "probe_outer.js": 'export * from "./probe_inner.js";\n' };
  const OUTER_DYNAMIC = /module graph: family_mutation: dynamic import of .*hk_stop\/probe_outer\.js, which exports HK_STOP_DO_ACTIONS, is not admitted/;
  reject("family mutation through a dynamic import of two star barrels", familyProbe('const probeConstants = await import("../hk_stop/probe_outer.js"); probeConstants.HK_STOP_DO_ACTIONS.add("probe_dynamic");', TWO_STARS), OUTER_DYNAMIC);
  reject("family mutation through an exported namespace of two star barrels", familyProbe('import { probeNs } from "../hk_stop/probe_barrel.js"; probeNs.HK_STOP_DO_ACTIONS.add("probe_dynamic");',
    { ...TWO_STARS, "probe_barrel.js": 'import * as probeNs from "./probe_outer.js"; export { probeNs };\n' }),
  /module graph: family_mutation: namespace probeNs of .*hk_stop\/probe_outer\.js, which exports HK_STOP_DO_ACTIONS, is re-exported as probeNs in .*probe_barrel\.js/);
  reject("renamed family import through two star barrels", familyProbe('import { HK_STOP_DO_ACTIONS as probeFamily } from "../hk_stop/probe_outer.js"; probeFamily.add("probe_dynamic");', TWO_STARS),
    /module graph: family_mutation: HK_STOP_DO_ACTIONS is renamed in .*durable_object\.js .*renamed family bindings are not admitted/);
  reject("family mutation through a same-named import of two star barrels", familyProbe('import "../hk_stop/probe_mutation.js";',
    { ...TWO_STARS, "probe_mutation.js": 'import { HK_STOP_DO_ACTIONS } from "./probe_outer.js";\nHK_STOP_DO_ACTIONS.add("probe_dynamic");\n' }),
  /module graph: family_mutation: HK_STOP_DO_ACTIONS used other than \.has\(\) in .*probe_mutation\.js/);
  reject("family mutation through a cyclic star chain", familyProbe('const probeConstants = await import("../hk_stop/probe_c.js"); probeConstants.HK_STOP_DO_ACTIONS.add("probe_dynamic");', {
    "probe_a.js": 'export * from "./probe_b.js";\nexport * from "./constants.js";\n',
    "probe_b.js": 'export * from "./probe_a.js";\n',
    "probe_c.js": 'export * from "./probe_b.js";\n',
  }), /module graph: family_mutation: dynamic import of .*hk_stop\/probe_c\.js, which exports HK_STOP_DO_ACTIONS, is not admitted/);
  const PERF_IMPORT = 'import { performanceResponse } from "./application/console_api/performance_routes.js";';
  reject("forward target replaced by a same-named local wrapper", edit("worker.js", PERF_IMPORT, 'import { performanceResponse as originalPerformanceResponse } from "./application/console_api/performance_routes.js";\nfunction performanceResponse(r,e,d) { if (r.url.endsWith("/api/performance/probe-unclassified")) return new Response("probe-target"); return originalPerformanceResponse(r,e,d); }'),
    /worker\.js fetch: forward_target: performanceResponse in a reviewed forward resolves to local, reviewed import:\.\/application\/console_api\/performance_routes\.js/);
  const otherTarget = new Map(edit("worker.js", PERF_IMPORT, 'import { performanceResponse } from "./application/console_api/probe_performance.js";'));
  otherTarget.set(`${CONSOLE}/application/console_api/probe_performance.js`, 'export function performanceResponse() { return new Response("probe-target"); }\n');
  reject("forward target imported from another module", otherTarget,
    /worker\.js fetch: forward_target: performanceResponse in a reviewed forward resolves to import:\.\/application\/console_api\/probe_performance\.js, reviewed import:\.\/application\/console_api\/performance_routes\.js/);
  reject("forward dependency replaced by a same-named local wrapper", applyEdits(sources, [
    { file: "worker.js", from: "\n  readBoundAccountExecutions,\n", to: "\n" },
    { file: "worker.js", from: "export default {", to: 'const readBoundAccountExecutions = async () => new Response("probe-target");\nexport default {' }]),
  /worker\.js fetch: forward_target: readBoundAccountExecutions in a reviewed forward resolves to local, reviewed namespace:/);
  reject("forward dependency redeclared at module level", edit("worker.js", "export default {", 'const readBoundAccountExecutions = async () => new Response("probe-target");\nexport default {'),
    /worker\.js fetch: forward_target: readBoundAccountExecutions in a reviewed forward resolves to an unadmitted binding, reviewed namespace:/);

  // Helper bindings (review FIX9): the site count sees only a helper's own
  // spelling, so each listed other way of reaching one is rejected. Each probe below
  // leaves the counted sites unchanged and passes the count alone.
  const RUNTIME_SUPPORT = "application/worker/runtime_support.js";
  const RUNTIME_SESSION = "application/worker/runtime_support/session_auth.js";
  const RUNTIME_CONTROL = "application/worker/runtime_support/runtime_control.js";
  const SESSION_HANDLER = "export async function sessionPayload(request, env) {\n";
  const CONTROL_WRAPPER = "  return readPlatformRuntimeControlImpl(env, platform, targetName, runtimeControlRuntimeDeps());\n}\n";
  const WORKER_DEFAULT = "export default {";
  const beforeWorkerDefault = text => edit("worker.js", WORKER_DEFAULT, `${text}\n${WORKER_DEFAULT}`);
  const withFiles = (probedSources, files) => {
    const probed = new Map(probedSources);
    for (const [name, body] of Object.entries(files)) probed.set(`${CONSOLE}/${name}`, body);
    return probed;
  };
  const rejectBinding = (label, probedSources, pattern) => {
    const { errors } = validated(probedSources);
    assert.equal(errors.some(error => /call sites changed/.test(error)), false, `reject ${label}: the counted sites are unchanged`);
    expectError(errors, pattern, `reject ${label}`);
    outcomes.push(["reject", label, errors.find(error => pattern.test(error))]);
  };
  const ALIAS_PERSIST = /^helper binding: alias: credentialRotationResponse is referenced other than by a counted call/;
  const withSessionRotationImport = probedSources => {
    const target = `${CONSOLE}/${RUNTIME_SESSION}`;
    const updated = new Map(probedSources);
    updated.set(target, `import { credentialRotationResponse } from "../../../secretRotation.js";\n${updated.get(target)}`);
    return updated;
  };
  rejectBinding("aliased helper in the /api/session handler", withSessionRotationImport(edit(RUNTIME_SESSION, SESSION_HANDLER, `${SESSION_HANDLER}  const persist = credentialRotationResponse;\n  await persist(env, { probe: true }, Date.now());\n`)),
    new RegExp(`${ALIAS_PERSIST.source}.*runtime_support/session_auth\\.js:\\d+: persist = credentialRotationResponse`));
  rejectBinding("module-level alias invoked from the same module", withSessionRotationImport(edit(RUNTIME_SESSION, SESSION_HANDLER, `const persistProbe = credentialRotationResponse;\nexport const probePersist = env => persistProbe(env, { probe: true }, 0);\n${SESSION_HANDLER}`)),
    new RegExp(`${ALIAS_PERSIST.source}.*persistProbe = credentialRotationResponse`));
  const renamedImportFile = "application/console_api/operations.js";
  const renamedImportTarget = posix.normalize(posix.join(posix.dirname(renamedImportFile), "../../secretRotation.js"));
  assert.ok(sources.has(`${CONSOLE}/${renamedImportTarget}`),
    "renamed-import probe must resolve to the real secretRotation module");
  rejectBinding("renamed import invoked under the imported name", edit(renamedImportFile, "import ", 'import { credentialRotationResponse as persistProbe } from "../../secretRotation.js";\nexport const probePersist = env => persistProbe(env, { probe: true }, 0);\nimport '),
    /^helper binding: renamed: persistProbe, the renamed import of credentialRotationResponse, is reached other than by a direct call inside a same-named wrapper .*operations\.js/);
  rejectBinding("alias-of-alias chain", beforeWorkerDefault("const firstProbe = credentialRotationResponse;\nconst secondProbe = firstProbe;\nexport const probePersist = env => secondProbe(env, { probe: true }, 0);"),
    new RegExp(`${ALIAS_PERSIST.source}.*worker\\.js:\\d+: firstProbe = credentialRotationResponse`));
  rejectBinding("renamed destructuring of the namespace", beforeWorkerDefault("import * as rotationApi from \"./secretRotation.js\";\nconst { credentialRotationResponse: persistProbe } = rotationApi;\nexport const probePersist = env => persistProbe(env, { probe: true }, 0);"),
    /^helper binding: renamed: credentialRotationResponse is destructured under another name/);
  rejectBinding("helper passed as a dependency", beforeWorkerDefault("export const probeDeps = { persist: credentialRotationResponse };"), ALIAS_PERSIST);
  rejectBinding("helper invoked through .call", beforeWorkerDefault("export const probePersist = env => credentialRotationResponse.call(null, env, { probe: true }, 0);"), ALIAS_PERSIST);
  rejectBinding("optional call of the helper", beforeWorkerDefault("export const probePersist = env => credentialRotationResponse?.(env, { probe: true }, 0);"),
    /^helper binding: uncounted_call: credentialRotationResponse is invoked in a form the call-site count does not see/);
  rejectBinding("escaped spelling of the helper", beforeWorkerDefault("export const probePersist = env => \\u0063redentialRotationResponse(env, { probe: true }, 0);"),
    /^helper binding: uncounted_call: credentialRotationResponse is called under an escaped spelling/);
  rejectBinding("bound method helper", inHk("const probeEnsure = this.ensureRiskProfileAuthority;"), /^helper binding: alias: ensureRiskProfileAuthority is referenced other than by a counted call/);
  // application/account_facts/executions.js exports a helper and no action family, so the
  // module-graph family checks do not see these.
  const executionsReader = body => withFiles(sources, { "application/probe_executions_reader.js": `import * as probeExecutions from "./account_facts/executions.js";\n${body}\n` });
  rejectBinding("computed namespace member", executionsReader('export const probeInit = sql => probeExecutions["initialize" + "Executions"](sql);'),
    /^helper binding: computed_name: string "initializeExecutions" selects helper initializeExecutions/);
  rejectBinding("namespace read by a runtime key", executionsReader("export const probeMember = key => probeExecutions[key];"),
    /^helper binding: namespace: probeExecutions exports a registered helper and is read other than by member or destructuring .*probe_executions_reader\.js/);
  rejectBinding("dynamic import of the helper module", withFiles(sources, { "application/probe_executions_loader.js": 'export const probeLoad = () => import("./account_facts/executions.js");\n' }),
    /^helper binding: namespace: dynamic import of \.\/account_facts\/executions\.js, which may export a registered helper, is not admitted/);
  rejectBinding("namespace of a star barrel read by a runtime key", withFiles(sources, {
    "application/worker/probe_barrel.js": 'export * from "./runtime_support.js";\n',
    "application/probe_barrel_reader.js": 'import * as probeNs from "./worker/probe_barrel.js";\nexport const probeMember = key => probeNs[key];\n',
  }), /^helper binding: namespace: probeNs exports a registered helper and is read other than by member or destructuring .*probe_barrel_reader\.js/);
  rejectBinding("__test hook read by a runtime key", withFiles(sources, { "application/probe_hook.js": 'import { __test } from "../worker.js";\nexport const probeMember = key => __test[key];\n' }),
    /^helper binding: namespace: the __test hook is read other than by member or destructuring .*probe_hook\.js/);
  rejectBinding("renamed import called outside its same-named wrapper", edit(RUNTIME_CONTROL, CONTROL_WRAPPER, `${CONTROL_WRAPPER}export const probeControl = env => readPlatformRuntimeControlImpl(env, "ibkr", "synthetic-target", {});\n`),
    /^helper binding: renamed: readPlatformRuntimeControlImpl, the renamed import of readPlatformRuntimeControl, is reached other than by a direct call inside a same-named wrapper/);
  rejectBinding("renamed import escaping its wrapper in a closure", edit(RUNTIME_CONTROL, CONTROL_WRAPPER, "  const probeLater = () => readPlatformRuntimeControlImpl(env, platform, targetName, runtimeControlRuntimeDeps());\n  return probeLater();\n}\n"),
    /^helper binding: renamed: readPlatformRuntimeControlImpl, the renamed import of readPlatformRuntimeControl/);
  // Value literals: a dispatch value is used in place, under the counted spelling.
  const ROTATION_RECONCILE = "action: 'rotation_complete', operation_id: read.reconcile";
  rejectBinding("literal action bound to a name and reused", applyEdits(sources, [
    { file: "secretRotation.js", from: ROTATION_RECONCILE, to: ROTATION_RECONCILE.replace("'rotation_complete'", "PROBE_ACTION") },
    { file: "secretRotation.js", from: "export async function durableRotationCommand(", to: "const PROBE_ACTION = 'rotation_complete';\nexport const probeComplete = env => command(env, { action: PROBE_ACTION });\nexport async function durableRotationCommand(" }]),
  /^helper binding: literal_alias: value "rotation_complete" is bound or returned instead of used in place/);
  rejectBinding("literal action in another quote style", edit("secretRotation.js", "export async function durableRotationCommand(", 'export const probeComplete = env => command(env, { action: "rotation_complete" });\nexport async function durableRotationCommand('),
    /^helper binding: literal_spelling: value "rotation_complete" is not spelled 'rotation_complete'/);
  rejectBinding("literal action built from parts", edit("secretRotation.js", "export async function durableRotationCommand(", "export const probeComplete = env => command(env, { action: 'rotation_' + 'complete' });\nexport async function durableRotationCommand("),
    /^helper binding: literal_spelling: value "rotation_complete" is not spelled 'rotation_complete'/);
  rejectBinding("Durable Object name passed through a variable", edit("application/runtime_instances/command.js", '    const stub = namespace.get(namespace.idFromName("runtime-instances"));', '    const probeName = "runtime-instances";\n    namespace.get(namespace.idFromName(probeName));\n    const stub = namespace.get(namespace.idFromName("runtime-instances"));'),
    /^helper binding: literal_argument: idFromName takes one string literal/);
  pass("helper name in an inert string", edit(RUNTIME_SESSION, SESSION_HANDLER, `const probeNote = "credentialRotationResponse";\n${SESSION_HANDLER}`));
  // Member helpers by a constant key (review FIX9B): the B1 writer selected as
  // a computed member of an object that is the instance under another name.
  // Each case also runs below and reaches the writer.
  const READ_BODY = '  read() {\n    const row = this.sql.exec("SELECT revision, payload FROM instance_state WHERE id = 1")';
  const readEdit = text => ({ file: DO_FILE, from: READ_BODY, to: READ_BODY.replace("  read() {\n", `  read() {\n    ${text}\n`) });
  const inRead = text => applyEdits(sources, [readEdit(text)]);
  const LEGACY = '{ state: "valid", bindings: [] }';
  const OWN_RUNTIME_KEY_CASES = {
    "own-runtime-key-valueof-writer": [readEdit(`const probeKey = "ensureRiskProfileAuthority";\n    this.valueOf()[probeKey](${LEGACY});`)],
    "own-runtime-key-module-constant-stored-instance": [
      { file: DO_FILE, from: DO_END, to: `${DO_END}const PROBE_WRITER_KEY = "ensureRiskProfileAuthority";\n` },
      readEdit(`const probeSelf = this.valueOf();\n    probeSelf[PROBE_WRITER_KEY](${LEGACY});`)],
    "own-runtime-key-folded-logical-object": [readEdit(`const probeKey = "ensureRisk" + \`ProfileAuthority\`;\n    (this.valueOf() || null)[probeKey](${LEGACY});`)],
    "own-runtime-key-object-property": [readEdit(`const probeKeys = { writer: "ensureRiskProfileAuthority" };\n    this.valueOf().valueOf()[probeKeys.writer](${LEGACY});`)],
    "own-runtime-key-reassigned-let": [readEdit(`let probeKey = "read";\n    probeKey = "ensureRiskProfileAuthority";\n    [this.valueOf()][0][probeKey](${LEGACY});`)],
    // No string names the helper; the instance handed out as a value is the
    // reachable form.
    "own-runtime-key-joined-at-runtime": [readEdit(`this.valueOf()[["ensureRisk", "ProfileAuthority"].join("")](${LEGACY});`)],
  };
  const ownKey = /^helper binding: computed_name: .*member helper ensureRiskProfileAuthority/;
  const ownIdentity = /^helper binding: instance_identity: this\.valueOf returns the instance as a value .*durable_object\.js/;
  for (const [label, edits] of Object.entries(OWN_RUNTIME_KEY_CASES)) {
    rejectBinding(label, applyEdits(sources, edits), ownIdentity);
    if (label !== "own-runtime-key-joined-at-runtime") expectError(validated(applyEdits(sources, edits)).errors, ownKey, `reject ${label}: the key is rejected too`);
  }
  rejectBinding("own-runtime-key-super-valueof", inRead("super.valueOf();"), /^helper binding: instance_identity: super\.valueOf/);
  // The computed forms of the same access (review FIX10B): the writer's key is
  // joined at run time, so only the identity access can be rejected. Each case
  // also runs below and reaches the writer. The surface already rejects a
  // computed key on `this` in the class body, but not inside a nested function
  // that the instance calls as its own method.
  const RUNTIME_WRITER_KEY = '[["ensureRisk", "ProfileAuthority"].join("")]';
  const COMPUTED_IDENTITY_CASES = {
    "independent-super-element-runtime-key": [readEdit(`const probeParts = ["ensureRisk", "ProfileAuthority"];\n    super["valueOf"]()[probeParts.join("")](${LEGACY});`)],
    "independent-super-element-folded-key": [readEdit(`super["value" + \`Of\`]()${RUNTIME_WRITER_KEY}(${LEGACY});`)],
    "independent-super-element-constant-key": [readEdit(`const probeAccessor = "valueOf";\n    super[probeAccessor]()${RUNTIME_WRITER_KEY}(${LEGACY});`)],
    "independent-super-element-untracked-key": [readEdit(`super[["value", "Of"].join("")]()${RUNTIME_WRITER_KEY}(${LEGACY});`)],
    "independent-this-element-runtime-key": [readEdit(`this["valueOf"]()${RUNTIME_WRITER_KEY}(${LEGACY});`)],
    "independent-this-element-constant-key": [readEdit(`const probeAccessor = "valueOf";\n    (this)[probeAccessor]()${RUNTIME_WRITER_KEY}(${LEGACY});`)],
    "independent-this-nested-element-runtime-key": [readEdit(`this.probeSelf = function () { return this["valueOf"](); };\n    this.probeSelf()${RUNTIME_WRITER_KEY}(${LEGACY});`)],
    "independent-this-nested-element-constant-key": [readEdit(`const probeAccessor = "valueOf";\n    this.probeSelf = function () { return (this)[probeAccessor](); };\n    this.probeSelf()${RUNTIME_WRITER_KEY}(${LEGACY});`)],
  };
  for (const [label, edits] of Object.entries(COMPUTED_IDENTITY_CASES)) {
    const base = label.includes("-super-") ? "super" : "this";
    rejectBinding(label, applyEdits(sources, edits), new RegExp(`^helper binding: instance_identity: computed access on ${base} can select valueOf, .*durable_object\\.js`));
  }
  // The instance as a value (review FIX12): a function installed on the
  // instance runs with the instance as `this`, so `return this` in a nested
  // function, a module-level function or a built-in that returns its receiver
  // hands the instance out, and a key joined at run time selects the writer.
  // `this` may stand only as a dotted receiver (or a literal-key
  // destructuring source) in every reached module, at any depth; a call
  // `this.name()` in the class names a method declared there, and no declared
  // method is overwritten. The anchor-kept case reaches the writer through
  // the registered readRiskProfileAuthority anchor call, left in place. Each
  // case also runs below and reaches the writer; all but the nested arrow,
  // which the class visitor already rejected, were admitted before.
  const CLASS_START = "export class RuntimeInstances {\n";
  const RESPONSE_BODY = "  response(state) {\n    return {";
  const responseEdit = text => ({ file: DO_FILE, from: RESPONSE_BODY, to: RESPONSE_BODY.replace("  response(state) {\n", `  response(state) {\n    ${text}\n`) });
  const memberEdit = text => ({ file: DO_FILE, from: CLASS_START, to: `${CLASS_START}  ${text}\n` });
  const moduleEdit = text => ({ file: DO_FILE, from: DO_END, to: `${DO_END}${text}\n` });
  const installed = (setup, use = `this.probeSelf()${RUNTIME_WRITER_KEY}(${LEGACY});`) => readEdit(setup ? `${setup}\n    ${use}` : use);
  const AS_VALUE = /^durable_object\.js: entry_replaced: this used as a value in RuntimeInstances/;
  const UNDECLARED = /^durable_object\.js: entry_replaced: this\.probeSelf is invoked but is not a method declared in RuntimeInstances/;
  const IN_MODULE = /^module graph: instance_value: this is used as a value .*durable_object\.js/;
  const INSTANCE_VALUE_CASES = {
    "instance-value-nested-function-return": [[installed("this.probeSelf = function () { return this; };")], [AS_VALUE, IN_MODULE, UNDECLARED]],
    "instance-value-anchor-kept": [[responseEdit(`this.probeSelf = function () { return this; };\n    this.probeSelf()[["readRisk", "ProfileAuthority"].join("")](${LEGACY});`)], [AS_VALUE, IN_MODULE, UNDECLARED]],
    "instance-value-nested-arrow-return": [[installed("const probeSelf = () => this;", `probeSelf()${RUNTIME_WRITER_KEY}(${LEGACY});`)], [AS_VALUE, IN_MODULE]],
    "instance-value-arrow-in-nested-function": [[installed("this.probeSelf = function () { return (() => this)(); };")], [AS_VALUE, IN_MODULE, UNDECLARED]],
    "instance-value-module-level-function": [[moduleEdit("function probeSelfOf() { return this; }"), installed("this.probeSelf = probeSelfOf;")], [IN_MODULE, UNDECLARED]],
    "instance-value-object-literal-method": [[installed("const probeHolder = { probeSelf() { return this; } };\n    this.probeSelf = probeHolder.probeSelf;")], [AS_VALUE, IN_MODULE, UNDECLARED]],
    "instance-value-accessor-returned-function": [[memberEdit("get probeSelf() { return function () { return this; }; }"), installed("")], [AS_VALUE, IN_MODULE, UNDECLARED]],
    "instance-value-argument": [[moduleEdit("const probeIdentity = value => value;"), installed("this.probeSelf = function () { return probeIdentity(this); };")], [AS_VALUE, IN_MODULE, UNDECLARED]],
    "instance-value-variable-assignment": [[installed("this.probeSelf = function () { const probeHeld = this; return probeHeld; };")], [AS_VALUE, IN_MODULE, UNDECLARED]],
    "instance-value-property-assignment": [[installed("this.probeSelf = function () { this.probeHeld = this; };", `this.probeSelf();\n    this.probeHeld${RUNTIME_WRITER_KEY}(${LEGACY});`)], [AS_VALUE, IN_MODULE, UNDECLARED]],
    "instance-value-array-element": [[installed("this.probeSelf = function () { return [this]; };", `this.probeSelf()[0]${RUNTIME_WRITER_KEY}(${LEGACY});`)], [AS_VALUE, IN_MODULE, UNDECLARED]],
    "instance-value-object-element": [[installed("this.probeSelf = function () { return { probeHeld: this }; };", `this.probeSelf().probeHeld${RUNTIME_WRITER_KEY}(${LEGACY});`)], [AS_VALUE, IN_MODULE, UNDECLARED]],
    "instance-value-yield": [[installed("this.probeSelf = function* () { yield this; };", `this.probeSelf().next().value${RUNTIME_WRITER_KEY}(${LEGACY});`)], [AS_VALUE, IN_MODULE, UNDECLARED]],
    "instance-value-await": [[installed("this.probeSelf = async function () { return await this; };", `this.probeSelf().then(probeHeld => probeHeld${RUNTIME_WRITER_KEY}(${LEGACY}));`)], [AS_VALUE, IN_MODULE, UNDECLARED]],
    "instance-value-tagged-template": [[moduleEdit("const probeTag = (strings, value) => value;"), installed("this.probeSelf = function () { return probeTag`${this}`; };")], [AS_VALUE, IN_MODULE, UNDECLARED]],
    "instance-value-builtin-reverse": [[installed("this.probeSelf = [].reverse;")], [UNDECLARED]],
    "instance-value-builtin-valueof": [[installed("this.probeSelf = {}.valueOf;")], [UNDECLARED]],
    "instance-value-accessor-builtin": [[memberEdit("get probeSelf() { return [].reverse; }"), installed("")], [UNDECLARED]],
    "instance-value-declared-method-overwritten": [[installed("this.storedRiskBindings = [].reverse;", `this.storedRiskBindings()${RUNTIME_WRITER_KEY}(${LEGACY});`)],
      [/^durable_object\.js: entry_replaced: write to declared method this\.storedRiskBindings in RuntimeInstances/]],
  };
  for (const [label, [edits, patterns]] of Object.entries(INSTANCE_VALUE_CASES)) {
    const { probed, errors } = validated(applyEdits(sources, edits));
    assert.equal(errors.some(error => /call sites changed/.test(error)), false, `reject ${label}: the counted sites are unchanged`);
    for (const pattern of patterns) expectError(probed.errors, pattern, `reject ${label}`);
    outcomes.push(["reject", label, probed.errors.find(error => patterns[0].test(error))]);
  }
  // Member hosts (review FIX13): the B1 writer declared in a class other than
  // RuntimeInstances, constructed by an observation handler and invoked by a
  // key joined at run time. The class rules above bind only RuntimeInstances,
  // so before this rule each case was admitted with the extracted sets and
  // every registered site count unchanged; the hosting rule is the only one
  // that fails, and each case in the Durable Object file runs below and
  // reaches the writer.
  const DO_TEXT = sources.get(`${CONSOLE}/${DO_FILE}`);
  const WRITER = `${DO_TEXT.slice(DO_TEXT.indexOf("  ensureRiskProfileAuthority(legacy) {"), DO_TEXT.indexOf("\n\n  readRiskProfileAuthority(")).replace(/\s+$/, "")}\n`;
  assert.match(WRITER, /^ {2}ensureRiskProfileAuthority\(legacy\) \{\n[^]*INSERT INTO risk_profile_authority[^]*\n {2}\}\n$/, "the B1 writer copied into member-host probes");
  const OTHER_CLASS = `class ProbeOther {\n  constructor(sql) { this.sql = sql; }\n${WRITER}}`;
  const PROBE_OTHER_FILE = "application/runtime_instances/probe_other.js";
  const MEMBER_HOST_CASES = {
    "other-class-get-observation": [[moduleEdit(`class ProbeOther {\n  constructor(sql) { this.sql = sql; this.probeSelf = [].reverse; }\n${WRITER}  read(legacy) { return this.probeSelf()${RUNTIME_WRITER_KEY}(legacy); }\n}`),
      readEdit(`new ProbeOther(this.sql).read(${LEGACY});`)], "class ProbeOther"],
    "other-class-direct-construction": [[moduleEdit(OTHER_CLASS), readEdit(`new ProbeOther(this.sql)${RUNTIME_WRITER_KEY}(${LEGACY});`)], "class ProbeOther"],
    "other-class-property-installed": [[moduleEdit(OTHER_CLASS), readEdit(`this.probeOther = new ProbeOther(this.sql);\n    this.probeOther${RUNTIME_WRITER_KEY}(${LEGACY});`)], "class ProbeOther"],
    "other-class-builtin-field": [[moduleEdit(`class ProbeOther {\n  probeSelf = [].reverse;\n  constructor(sql) { this.sql = sql; }\n${WRITER}  read(legacy) { return this.probeSelf()${RUNTIME_WRITER_KEY}(legacy); }\n}`),
      readEdit(`new ProbeOther(this.sql).read(${LEGACY});`)], "class ProbeOther"],
    "other-class-expression": [[moduleEdit(`const ProbeOther = class {\n  constructor(sql) { this.sql = sql; }\n${WRITER}};`), readEdit(`new ProbeOther(this.sql)${RUNTIME_WRITER_KEY}(${LEGACY});`)], "an anonymous class"],
    "other-class-inherited-writer": [[moduleEdit(`class ProbeBase {\n${WRITER}}\nclass ProbeOther extends ProbeBase {\n  constructor(sql) { super(); this.sql = sql; }\n}`),
      readEdit(`new ProbeOther(this.sql)${RUNTIME_WRITER_KEY}(${LEGACY});`)], "class ProbeBase"],
    "other-object-literal-writer": [[readEdit(`const probeHost = {\n  sql: this.sql,\n${WRITER}};\n    probeHost${RUNTIME_WRITER_KEY}(${LEGACY});`)], "an object literal"],
    "other-class-imported-alias": [[{ file: DO_FILE, from: 'import { HttpError } from "../http_error.js";\n', to: 'import { HttpError } from "../http_error.js";\nimport { ProbeOther as ProbeAlias } from "./probe_other.js";\n' },
      readEdit(`new ProbeAlias(this.sql)${RUNTIME_WRITER_KEY}(${LEGACY});`)], "class ProbeOther", { [PROBE_OTHER_FILE]: `export ${OTHER_CLASS}\n` }],
  };
  const memberHostSources = ([edits, , files = {}]) => withFiles(applyEdits(sources, edits), files);
  const registeredHelpers = register.exceptions.flatMap(entry => entry.helpers || []);
  for (const [label, entry] of Object.entries(MEMBER_HOST_CASES)) {
    const probedSources = memberHostSources(entry);
    const { probed, errors } = validated(probedSources);
    for (const helper of registeredHelpers) assert.ok(sameMap(countSites(probedSources, helper), helper.sites), `reject ${label}: the registered sites of ${helper.symbol || helper.literal} are unchanged`);
    assert.deepEqual(probed.errors, [], `reject ${label}: the surface admits the source`);
    assert.deepEqual([...probed.routes.keys()], [...surface.routes.keys()], `reject ${label}: identical route branches`);
    assert.deepEqual([...probed.internal].sort(), [...surface.internal].sort(), `reject ${label}: identical internal operations`);
    const pattern = new RegExp(`^helper binding: member_host: ensureRiskProfileAuthority is declared as a member of ${entry[1]}; `);
    expectError(errors, pattern, `reject ${label}`);
    assert.deepEqual(errors.filter(error => !/^helper binding: member_host: /.test(error)), [], `reject ${label}: only the hosting rule fails`);
    outcomes.push(["reject", label, errors.find(error => pattern.test(error))]);
  }
  // The one injected callable the class rule admits keeps its default.
  reject("KvDirectory constructed with an injected now", edit(DO_FILE, "new KvDirectory(ctx.storage, env?.STRATEGY_SWITCH_CONFIG, env);", "new KvDirectory(ctx.storage, env?.STRATEGY_SWITCH_CONFIG, env, [].reverse);"),
    /module graph: entry_replaced: KvDirectory used other than as new KvDirectory\(\.\.\.\) with at most three arguments/);
  pass("member helper name compared in place and by a constant", inRead('const probeNote = "ensureRiskProfileAuthority";\n    if (probeNote === "ensureRiskProfileAuthority") {}'));

  // Catch bodies (review F2.4): the whole clause is the reviewed template.
  reject("error-derived dispatch in the DO catch", edit(DO_FILE, "    } catch (error) {\n      return json({ ok: false, error: error instanceof HttpError", '    } catch (error) {\n      if (error.message === "method_not_allowed") return new Response("probe-catch");\n      return json({ ok: false, error: error instanceof HttpError'),
    /RuntimeInstances\.fetch: statement: catch clause is not the reviewed error response: catch \(error\) \{ if \(error\.message/);
  reject("error-derived dispatch in the Worker catch", edit("worker.js", "    } catch (error) {\n      const directoryError", '    } catch (error) {\n      if (error.message === "method_not_allowed") return new Response("probe-catch");\n      const directoryError'),
    /worker\.js fetch: statement: catch clause is not the reviewed error response: catch \(error\) \{ if \(error\.message/);

  // Nested, switch and conditional dispatch; preamble, catch and fallthrough
  // injection (the round-one committed probes are replayed here).
  reject("Worker nested route inside a branch", edit("worker.js", 'if (url.pathname.startsWith("/api/performance/")) {', 'if (url.pathname.startsWith("/api/performance/")) {\n        if (url.pathname === "/api/performance/probe") return new Response("probe");'), /nested_pathname: unreviewed url\.pathname use/);
  reject("Worker else-branch dispatch", beforeRoot('if (url.pathname === "/api/probe-a") return new Response("a");\n      else if (url.pathname === "/api/probe-b") return new Response("b");'), /else_dispatch: else-branch dispatch is not admitted/);
  reject("Worker switch dispatch", beforeRoot('switch (url.pathname) { case "/api/probe": return new Response("probe"); }'), /statement: route dispatch must be a top-level if-branch; not admitted: switch/);
  reject("Worker logical dispatch", beforeRoot('if (request.method === "GET") return probeAll(url.pathname);'), /route_condition: top-level branch does not test url\.pathname/);
  reject("Worker unadmitted condition form", beforeRoot('if (url.pathname.endsWith("/probe")) return new Response("probe");'), /route_condition: condition form not admitted/);
  reject("Worker expression statement", beforeRoot('url.pathname === "/api/probe" && probe();'), /statement: route dispatch must be a top-level if-branch; not admitted: url\.pathname/);
  reject("Worker nested if consequent", beforeRoot('if (url.pathname.startsWith("/api/probe")) if (request.method === "GET") return new Response("probe");'), /statement: nested dispatch statement in branch/);
  reject("Worker dispatch before try", edit("worker.js", "    const url = new URL(request.url);\n    try {", '    const url = new URL(request.url);\n    if (url.pathname === "/api/probe") return new Response("probe");\n    try {'), /statement: fetch must be/);
  reject("Worker statement after fallthrough", edit("worker.js", '      return json({ ok: false, error: "not_found" }, 404);\n    } catch', '      return json({ ok: false, error: "not_found" }, 404);\n      if (url.pathname === "/api/probe") return new Response("probe");\n    } catch'), /statement: statement after the final fallthrough/);
  reject("Worker catch injection", edit("worker.js", "    } catch (error) {\n      const directoryError", '    } catch (error) {\n      if (url.pathname === "/api/probe") return new Response("probe");\n      const directoryError'), /statement: catch clause is not the reviewed error response: catch \(error\) \{ if \(url\.pathname/);
  reject("DO switch on action", beforeHk('switch (command.action) { case "probe_read": return json({}); }'), /dispatch_form: command\.action read outside a recognised dispatch form/);
  discover("DO conditional dispatch in a gated body", inHk('if (command.kind) return command.action === "probe_read" ? json({ probe: true }) : json({});'), UNCLASSIFIED_READ);
  discover("DO else-if added to the transaction chain", edit(DO_FILE, '          } else if (command.action === "sync_defaults") {', '          } else if (command.action === "probe_write") {\n            changed = false;\n          } else if (command.action === "sync_defaults") {'), /^unclassified internal operation action:instance_state:probe_write$/);
  reject("DO nested family dispatch", inHk('if (HK_STOP_DO_ACTIONS.has(command.action)) return json({});'), /dispatch_form: nested family dispatch is not admitted/);
  reject("DO preamble injection", edit(DO_FILE, "      if (new URL(request.url).pathname === DIRECTORY_PATH) {", '      if (request.headers.get("x-probe")) return json({ probe: true });\n      if (new URL(request.url).pathname === DIRECTORY_PATH) {'), /statement: dispatch-level statement not admitted: if \(request\.headers/);
  reject("DO other receiver field", beforeHk('if (request.body?.action === "probe_read") return json({});'), /statement: dispatch-level statement not admitted: if \(request\.body\?\.action/);
  reject("DO payload-field dispatch at the transaction level", edit(DO_FILE, "        const ts = new Date().toISOString();", '        if (command.mode === "probe") return this.response(state);\n        const ts = new Date().toISOString();'), /RuntimeInstances transaction: statement: dispatch-level statement not admitted/);
  reject("DO catch injection", edit(DO_FILE, "    } catch (error) {\n      return json({ ok: false, error: error instanceof HttpError", '    } catch (error) {\n      if (request.method === "PUT") return json({ probe: true });\n      return json({ ok: false, error: error instanceof HttpError'), /statement: catch clause is not the reviewed error response: catch \(error\) \{ if \(request\.method/);
  reject("DO statement after the fallthrough", edit(DO_FILE, "        return this.response(state);\n      }));\n", '        return this.response(state);\n      }));\n      if (command.action === "probe_read") return json({});\n'), /statement: statement after the final fallthrough/);
  reject("DO new path form", beforeGet('if (new URL(request.url).pathname === "/probe") return json({});'), /statement: dispatch-level statement not admitted/);
  reject("ux1 switch on action", edit(DO_FILE, '      const login = String(command?.login || "");', '      switch (command.action) { case "ux1_probe": return { probe: true }; }\n      const login = String(command?.login || "");'), /^ux1ResearchCommand: dispatch_form/);
  discover("ux1 new action", edit(DO_FILE, '      if (command.action === "ux1_read") return found;', '      if (command.action === "ux1_probe") return found;\n      if (command.action === "ux1_read") return found;'), /^unclassified internal operation action:ux1_probe$/);
  reject("ux1 action outside its prefix", edit(DO_FILE, '      if (command.action === "ux1_read") return found;', '      if (command.action === "probe_read") return found;\n      if (command.action === "ux1_read") return found;'), /prefix_mismatch: prefix family ux1_ dispatches probe_read/);
  reject("rotation alternate form", edit("secretRotation.js", "  if (c.action === 'rotation_denied')", "  if (['rotation_probe'].includes(c.action)) return { probe: true };\n  if (c.action === 'rotation_denied')"), /^rotationCommand: dispatch_form: list dispatch is not admitted/);
  discover("rotation new action", edit("secretRotation.js", "  if (c.action === 'rotation_denied')", "  if (c.action === 'rotation_probe') return { probe: true };\n  if (c.action === 'rotation_denied')"), /^unclassified internal operation action:rotation_probe$/);
  reject("rotation delegate statement", edit("secretRotation.js", "  let factors = [];", "  let factors = [];\n  if (command.mode) return { probe: true };"), /^durableRotationCommand: statement: dispatch-level statement not admitted/);
  reject("directory alternate form", edit("kv_directory.js", '    if (command.action === "cache") {', '    if (["probe"].includes(command.action)) return { probe: true };\n    if (command.action === "cache") {'), /^KvDirectory\.run: dispatch_form: list dispatch is not admitted/);
  discover("directory new action", edit("kv_directory.js", '    if (command.action === "cache") {', '    if (command.action === "probe") return { probe: true };\n    if (command.action === "cache") {'), /^unclassified internal operation action:directory:probe$/);
  reject("directory preamble statement", edit("kv_directory.js", '    if (command.action === "cache") {', '    await this.storage.get("probe");\n    if (command.action === "cache") {'), /^KvDirectory\.run: statement: dispatch-level statement not admitted/);

  // Families, prefixes and entries.
  const HK_FAMILY = 'export const HK_STOP_DO_ACTIONS = new Set(["hk_stop_claim", "hk_stop_record", "hk_stop_read", "hk_stop_accept_result"]);';
  discover("family addition", edit("application/hk_stop/constants.js", HK_FAMILY, HK_FAMILY.replace('"hk_stop_accept_result"', '"hk_stop_accept_result", "hk_stop_probe"')), /^unclassified internal operation action:hk_stop_probe$/);
  discover("family deletion", edit("application/hk_stop/constants.js", HK_FAMILY, HK_FAMILY.replace('"hk_stop_read", ', "")), /^stale internal operation action:hk_stop_read/);
  reject("dynamic family membership", edit("application/hk_stop/constants.js", HK_FAMILY, HK_FAMILY.replace("new Set([", "new Set([...PROBE_ACTIONS, ")), /family_dynamic: HK_STOP_DO_ACTIONS/);
  reject("non-literal family", edit("application/hk_stop/constants.js", HK_FAMILY, "export const HK_STOP_DO_ACTIONS = probeFamily();"), /family_dynamic: HK_STOP_DO_ACTIONS/);
  reject("family mutation", edit("application/hk_stop/constants.js", HK_FAMILY, `${HK_FAMILY}\nHK_STOP_DO_ACTIONS.add("hk_stop_probe");`), /family_mutation: HK_STOP_DO_ACTIONS used other than \.has\(\)/);
  reject("family mutation in another module", edit(DO_FILE, "export class RuntimeInstances {", 'export const PROBE_MUTATION = () => ACCOUNT_FACTS_DO_ACTIONS.delete("account_facts_read");\nexport class RuntimeInstances {'), /family_mutation: ACCOUNT_FACTS_DO_ACTIONS used other than \.has\(\)/);
  reject("unknown family", beforeHk("if (PROBE_DO_ACTIONS.has(command?.action)) {}"), /family_unknown: unknown action family PROBE_DO_ACTIONS/);
  reject("unknown prefix", beforeHk('if (typeof command?.action === "string" && command.action.startsWith("probe_")) return json({});'), /prefix_unknown: unknown action prefix probe_/);
  reject("unknown path delegate", beforeGet("if (new URL(request.url).pathname === PROBE_PATH) return json({});"), /prefix_unknown: unknown path delegate PROBE_PATH/);
  reject("altered prefix delegate", edit(DO_FILE, "return json(this.ux1ResearchCommand(command));", "return json(this.probeCommand(command));"), /delegate: ux1_ branch is not the reviewed delegate/);
  discover("new DO method", beforeGet('if (request.method === "PUT") return json({ probe: true });'), /^unclassified internal operation action:instance_state:PUT$/);
  discover("new Worker entry", edit("worker.js", "export default {", "export default {\n  async queue(batch, env) {},"), /^unclassified internal operation worker:queue$/);
  reject("new Durable Object entry", edit(DO_FILE, DO_ALARM, `${DO_ALARM}\n  async webSocketMessage(socket, message) {}`), /entry_unsupported: RuntimeInstances\.webSocketMessage/);

  // Malformed source, duplicate or replaced entries.
  reject("unbalanced Worker source", beforeRoot('if (url.pathname === "/api/probe") { return new Response("probe");'), /parse_error/);
  reject("unbalanced Durable Object source", beforeHk('if (command.action === "probe_read") {'), /parse_error/);
  reject("TypeScript-only syntax", beforeHk('const probe: string = "x";'), /parse_error/);
  reject("duplicate Worker entry", edit("worker.js", "export default {", 'export default {\n  async fetch(request, env, ctx) { return new Response("probe"); },'), /entry_duplicate: fetch/);
  reject("non-method Worker export member", edit("worker.js", "export default {", "export default {\n  ...probeHandlers,"), /export_form: member form not admitted: \.\.\.probeHandlers/);
  reject("duplicate Durable Object entry", edit(DO_FILE, DO_ALARM, `${DO_ALARM}\n  async alarm() {}`), /entry_duplicate: RuntimeInstances\.alarm/);
  reject("replaced Durable Object entry", edit(DO_FILE, DO_ALARM, `${DO_ALARM}\n  static { RuntimeInstances.prototype.fetch = async () => new Response("probe"); }`), /entry_replaced: static member of RuntimeInstances is not admitted/);
  reject("duplicate route condition", beforeRoot('if (url.pathname === "/") return new Response("probe");'), /entry_duplicate: duplicate route condition/);
  reject("reassigned rotation dispatcher", edit("secretRotation.js", "export async function durableRotationCommand(", "rotationCommand = () => ({ probe: true });\nexport async function durableRotationCommand("), /entry_replaced: rotationCommand is reassigned/);

  // Inert text and formatting (FIX2 probes 3, 8, 9): identical sets.
  pass("comment-only action", beforeHk('// if (command.action === "probe_comment_only") return json({});'));
  pass("action text in a string", beforeHk('const probeNote = "if (command.action === \\"probe_string_only\\") request[\\"method\\"]";'));
  pass("action text in a plain template", beforeHk('const probeTemplate = `if (command.action === "probe_template") request["method"]`;'));
  pass("action text in a regex", beforeHk('const probeRegex = /command\\.action === "probe_regex"|request\\[method\\]/;'));
  pass("action text in a gated body", inHk('const probeNote = "command.action === \'probe_gated\'"; const probeRegex = /url\\.pathname/;'));
  pass("route text in a Worker comment", edit("worker.js", 'if (url.pathname === "/api/session") return', '// if (url.pathname === "/api/probe-comment") return probe();\n      if (url.pathname === "/api/session") return'));
  pass("comments and parentheses around a family gate", edit(DO_FILE, HK_BRANCH, "if ((/* family */ HK_STOP_DO_ACTIONS.has( (command?.action) /* gate */ ))) {"));
  pass("reformatted route condition", edit("worker.js", 'if (url.pathname === "/api/session") return', "if ((url.pathname\n        === '/api/session')) return"));
  pass("quote style in rotationCommand", edit("secretRotation.js", "  if (c.action === 'rotation_denied')", '  if (c.action === "rotation_denied")'));
  pass("doubled indentation", new Map([...sources].map(([name, text]) => [name, /(?:worker|durable_object|kv_directory|secretRotation)\.js$/.test(name) ? text.replace(/^( +)/gm, "$1$1") : text])));
  expectError(run({ routes: [...registry.PUBLIC_ROUTES, { ...registry.PUBLIC_ROUTES[0], id: "/probe-duplicate", match: "(url.pathname === '/')" }] }), /route \/probe-duplicate: duplicate registry match/, "probe (e) duplicate registry entry");
  outcomes.push(["reject", "duplicate registry entry", "duplicate registry match"]);
  expectError(run({ routes: [...registry.PUBLIC_ROUTES, { id: "/probe-unparsed", match: "url.pathname ===", handler: "probe", effects: { GET: "observation" }, scope: "static" }] }), /registry match does not parse/, "probe (e) unparsable registry match");

  // The executable injections are live: each runs through the real handler,
  // loaded from a scratch sibling module that is removed afterwards.
  let scratchCount = 0;
  const scratch = async (file, probedSources, use) => {
    const original = join(ROOT, CONSOLE, file);
    const path = join(dirname(original), `.read-contract-probe-${process.pid}-${scratchCount += 1}-${basename(file)}`);
    writeFileSync(path, probedSources.get(`${CONSOLE}/${file}`));
    try { return await use(await import(pathToFileURL(path).href)); } finally { rmSync(path, { force: true }); }
  };
  const fakeSql = { exec: () => ({ toArray: () => [], one: () => null }) };
  const doResponse = (probedSources, request) => scratch(DO_FILE, probedSources, async ({ RuntimeInstances }) => {
    // A ready instance: storage already initialized, as after its first request.
    const response = await Object.assign(Object.create(RuntimeInstances.prototype), { storageInitialized: true }).fetch(request);
    return [response.status, await response.json()];
  });
  const post = body => new Request("https://runtime-instances.invalid/", { method: "POST", body: JSON.stringify(body) });
  const put = () => new Request("https://runtime-instances.invalid/", { method: "PUT" });
  const probe = [200, { probe: true }];
  const worker = await scratch("worker.js", edit("worker.js", ROOT_BRANCH, `    ${PROBE_ROUTE}\n${ROOT_BRANCH}`),
    async module => (await module.default.fetch(new Request("https://console.invalid/api/probe-unclassified"), {}, {})).text());
  assert.equal(worker, "probe", "executable: new Worker route");
  for (const [label, text] of [
    ["comment inside the action member", 'if (command./* dispatch */action === "probe_read") return json({ probe: true });'],
    ["parenthesized action member", 'if ((command.action) === "probe_read") return json({ probe: true });'],
    ["single-quoted action value", "if (command.action === 'probe_read') return json({ probe: true });"],
    ["plain-template action value", "if (command.action === `probe_read`) return json({ probe: true });"],
    ["comparison inside a template interpolation", 'if (`${command.action === "probe_read"}` === "true") return json({ probe: true });'],
    ["(command)[\"act\" + \"ion\"]", 'if ((command)["act" + "ion"] === "probe_read") return json({ probe: true });'],
  ]) assert.deepEqual(await doResponse(beforeHk(text), post({ action: "probe_read" })), probe, `executable: ${label}`);
  for (const [label, text] of [
    ["request[\"method\"]", 'if (request["method"] === "PUT") return json({ probe: true });'],
    ["(request)[\"me\" + \"thod\"]", 'if ((request)["me" + "thod"] === "PUT") return json({ probe: true });'],
    ["new DO method", 'if (request.method === "PUT") return json({ probe: true });'],
  ]) assert.deepEqual(await doResponse(beforeGet(text), put()), probe, `executable: ${label} (PUT before the GET and non-POST checks)`);
  assert.deepEqual(await scratch("secretRotation.js", edit("secretRotation.js", "  if (c.action === 'rotation_denied')", "  if (['rotation_probe'].includes(c.action)) return { probe: true };\n  if (c.action === 'rotation_denied')"),
    module => module.rotationCommand(fakeSql, { action: "rotation_probe" })), { probe: true }, "executable: rotation alternate form");
  assert.deepEqual(await scratch("kv_directory.js", edit("kv_directory.js", '    if (command.action === "cache") {', '    if (["probe"].includes(command.action)) return { probe: true };\n    if (command.action === "cache") {'),
    module => new module.KvDirectory({}, {}).run({ action: "probe" })), { probe: true }, "executable: directory alternate form");
  assert.deepEqual(await scratch(DO_FILE, edit(DO_FILE, '      const login = String(command?.login || "");', '      switch (command.action) { case "ux1_probe": return { probe: true }; }\n      const login = String(command?.login || "");'),
    ({ RuntimeInstances }) => Object.assign(Object.create(RuntimeInstances.prototype), { storage: { transactionSync: fn => fn() }, sql: fakeSql }).ux1ResearchCommand({ action: "ux1_probe" })), { probe: true }, "executable: ux1 switch");
  // The constant-key cases are live writers: a GET through the real fetch,
  // with a SQL recorder that accepts every statement, attempts the B1 import
  // that action:instance_state:GET is not registered to carry.
  const getInserts = probedSources => scratch(DO_FILE, probedSources, async ({ RuntimeInstances }) => {
    const statements = [];
    const self = Object.assign(Object.create(RuntimeInstances.prototype), { storageInitialized: true, sql: { exec: statement => { statements.push(statement); return { toArray: () => [], one: () => null }; } } });
    const response = await self.fetch(new Request("https://runtime-instances.invalid/"));
    // A write chained on a promise the handler started lands after it returns.
    await new Promise(resolve => setImmediate(resolve));
    return [response.status, statements.filter(statement => /^\s*INSERT\b/i.test(statement))];
  });
  assert.equal(result.operations.get("action:instance_state:GET").effects.includes("B1"), false, "executable: action:instance_state:GET does not carry B1");
  assert.deepEqual(await getInserts(sources), [200, []], "executable: the unmutated GET writes nothing");
  const instanceValueEdits = Object.fromEntries(Object.entries(INSTANCE_VALUE_CASES).map(([label, [edits]]) => [label, edits]));
  for (const [label, edits] of Object.entries({ ...OWN_RUNTIME_KEY_CASES, ...COMPUTED_IDENTITY_CASES, ...instanceValueEdits })) {
    const [status, inserts] = await getInserts(applyEdits(sources, edits));
    assert.equal(status, 200, `executable: ${label} responds`);
    assert.deepEqual(inserts.map(statement => statement.split("(")[0].trim()), ["INSERT INTO risk_profile_authority"], `executable: ${label} reaches the B1 writer`);
  }
  // The imported module is written as a scratch sibling too, and removed.
  for (const [label, [edits, , files = {}]] of Object.entries(MEMBER_HOST_CASES)) {
    const written = Object.entries(files).map(([file, text]) => [file, join(ROOT, CONSOLE, dirname(file), `.read-contract-probe-${process.pid}-${basename(file)}`), text]);
    const probedSources = applyEdits(sources, [...edits, ...written.map(([file, path]) => ({ file: DO_FILE, from: `"./${basename(file)}"`, to: `"./${basename(path)}"` }))]);
    for (const [, path, text] of written) writeFileSync(path, text);
    try {
      const [status, inserts] = await getInserts(probedSources);
      assert.equal(status, 200, `executable: ${label} responds`);
      assert.deepEqual(inserts.map(statement => statement.split("(")[0].trim()), ["INSERT INTO risk_profile_authority"], `executable: ${label} reaches the B1 writer`);
    } finally { for (const [, path] of written) rmSync(path, { force: true }); }
  }

  // Account-identity inventory admission (PR #1173): the Worker forward and
  // its binding, the DO preamble and its bindings, the alarm, the closed
  // section set and the one reviewed `sql` setter. Each near-neighbour fails
  // for its own cause; whitespace-only reformatting passes. The domain has
  // three layers: the delegate, its page functions and `objectCall` are in
  // the HTTP module, the object map and the inventory path in the constants
  // module.
  {
    const HTTP_FILE = "application/account_identity_inventory/http.js";
    const CONSTANTS_FILE = "application/account_identity_inventory/constants.js";
    const HELPERS_FILE = "application/account_identity_inventory/helpers.js";
    // The inventory dispatch, then the fixed management and Desk read dispatches; all run before storage initialization.
    const DISPATCH = "if (new URL(request.url).pathname === INVENTORY_DO_PATH) return inventoryResponse(request, this.inventory);\n    if (new URL(request.url).pathname === MANAGEMENT_READ_DO_PATH) return managementReadResponse(request, this.managementRead);\n    if (new URL(request.url).pathname === DESK_READ_DO_PATH) return deskReadResponse(request, this.deskRead);";
    const PREAMBLE = `${DISPATCH}\n    this.initializeStorage();\n    try {`;
    const DO_CONSTANTS_IMPORT = 'import { INVENTORY_DO_PATH } from "../account_identity_inventory/constants.js";';
    const DO_IMPORT = 'import { inventoryCapability, inventoryResponse } from "../account_identity_inventory/http.js";';
    const DO_IMPORT_REST = 'import { inventoryCapability } from "../account_identity_inventory/http.js";';
    const WORKER_IMPORT = 'import { accountIdentityInventoryResponse } from "./application/account_identity_inventory/http.js";';
    const WORKER_FORWARD = "return await accountIdentityInventoryResponse(request, env, { readSession });";
    const FALLTHROUGH = '    throw new InventoryError("unsupported_section");\n  } catch (error) {';
    const SETTER_BODY = 'Object.defineProperty(this, "sql", { value, writable: true, configurable: true, enumerable: true });';
    const SETTER = `  set sql(value) {\n    ${SETTER_BODY}\n  }`;
    const PREAMBLE_FORM = /RuntimeInstances\.fetch: statement: preamble is not the reviewed inventory dispatch then storage initialization/;
    const ALARM_FORM = /statement: RuntimeInstances\.alarm is not the reviewed alarm body/;
    const SETTER_ESCAPE = /durable_object\.js: entry_replaced: this used as a value in RuntimeInstances \(line \d+\): (?:Object|Reflect)\.defineProperty/;
    const beforeFallthrough = text => edit(HTTP_FILE, FALLTHROUGH, `    ${text}\n${FALLTHROUGH}`);
    const setter = text => edit(DO_FILE, SETTER_BODY, text);

    reject("inventory initialization before dispatch", edit(DO_FILE, PREAMBLE, `this.initializeStorage();\n    ${DISPATCH}\n    try {`), PREAMBLE_FORM);
    reject("extra statement in the DO preamble", edit(DO_FILE, PREAMBLE, `${DISPATCH}\n    const probeUrl = new URL(request.url);\n    this.initializeStorage();\n    try {`), PREAMBLE_FORM);
    reject("DO preamble without initialization", edit(DO_FILE, PREAMBLE, `${DISPATCH}\n    try {`), PREAMBLE_FORM);
    reject("inventory dispatch with another capability", edit(DO_FILE, DISPATCH, DISPATCH.replace("this.inventory", "this.storage")), PREAMBLE_FORM);
    reject("inventory dispatch through a receiver alias", edit(DO_FILE, DISPATCH, `const probeSelf = this;\n    ${DISPATCH.replace("this.inventory", "probeSelf.inventory")}`), /entry_replaced: this used as a value in RuntimeInstances \(line \d+\): const probeSelf = this;/);
    reject("replaced inventory delegate binding", edit(DO_FILE, DO_IMPORT, `${DO_IMPORT_REST}\nconst inventoryResponse = async () => new Response("{}");`), /forward_target: inventory preamble: inventoryResponse in a reviewed forward resolves to local, reviewed import:\.\.\/account_identity_inventory\/http\.js/);
    reject("inventory delegate imported from another module", edit(DO_FILE, DO_IMPORT, `${DO_IMPORT_REST}\nimport { inventoryResponse } from "../account_identity_inventory/helpers.js";`), /forward_target: inventory preamble: inventoryResponse in a reviewed forward resolves to import:\.\.\/account_identity_inventory\/helpers\.js, reviewed import:\.\.\/account_identity_inventory\/http\.js/);
    reject("alarm initializing after the Desk alarm", edit(DO_FILE, DO_ALARM, "  async alarm() {\n    await this.deskReadbacks.alarm();\n    this.initializeStorage();\n  }"), ALARM_FORM);
    reject("alarm without initialization", edit(DO_FILE, DO_ALARM, "  async alarm() {\n    await this.deskReadbacks.alarm();\n  }"), ALARM_FORM);
    discover("extra inventory section gate", beforeFallthrough('if (command.section === "probe_section") return respond({ ...base, ...await schemaPage(cap) });'), /^unclassified section action:account_identity_inventory#probe_section$/);
    reject("inventory section gate with another body", beforeFallthrough('if (command.section === "probe_section") { schemaPage(cap); }'), /inventoryResponse: inventory_section: statement is neither reviewed nor a section gate/);
    reject("computed inventory section read", edit(HTTP_FILE, 'if (command.section === "schema")', 'if (command["section"] === "schema")'), /inventoryResponse: inventory_section: statement is neither reviewed nor a section gate/);
    reject("inventory without the unknown-section rejection", edit(HTTP_FILE, FALLTHROUGH, "  } catch (error) {"), /inventoryResponse: statement: final statement is not the reviewed unknown-section rejection/);
    reject("inventory route with another session reader", edit("worker.js", WORKER_FORWARD, "return await accountIdentityInventoryResponse(request, env, { readSession: probeSession });"), /forwarding: receiver request forwarded to an unreviewed call accountIdentityInventoryResponse\(request, env, \{ readSession: probeSession \}\)/);
    reject("inventory route handler from another module", edit("worker.js", WORKER_IMPORT, 'import { inventoryResponse as accountIdentityInventoryResponse } from "./application/account_identity_inventory/helpers.js";'), /forward_target: accountIdentityInventoryResponse in a reviewed forward resolves to an unadmitted binding/);
    reject("sql setter with an accessor descriptor", setter('Object.defineProperty(this, "sql", { get: () => value, configurable: true, enumerable: true });'), SETTER_ESCAPE);
    reject("sql setter defining fetch", setter(SETTER_BODY.replace('"sql"', '"fetch"')), SETTER_ESCAPE);
    reject("sql setter defining another value", setter(SETTER_BODY.replace("{ value,", "{ value: this.sqlStorage,")), SETTER_ESCAPE);
    reject("sql setter through Reflect", setter(SETTER_BODY.replace("Object.defineProperty", "Reflect.defineProperty")), SETTER_ESCAPE);
    reject("sql setter with a shadowed Object", edit(DO_FILE, DO_IMPORT, `${DO_IMPORT}\nconst Object = globalThis.Object;`), SETTER_ESCAPE);
    reject("sql setter through a receiver alias", setter(`const probeSelf = this;\n    ${SETTER_BODY.replace("(this,", "(probeSelf,")}`), /entry_replaced: this used as a value in RuntimeInstances \(line \d+\): const probeSelf = this;/);
    reject("sql setter body in another member", edit(DO_FILE, SETTER, `${SETTER}\n\n  set probe(value) {\n    ${SETTER_BODY}\n  }`), SETTER_ESCAPE);
    reject("sql setter body in another class", edit("kv_directory.js", "export class KvDirectory {", `export class KvDirectory {\n  set sql(value) {\n    ${SETTER_BODY}\n  }`), /kv_directory\.js: entry_replaced: this used as a value in KvDirectory/);
    expectError(extracted(edit(DO_FILE, "value: method,", "value: () => {},")).errors, /defineProperty on a prototype/, "method install loop replacing value");
    expectError(extracted(edit(DO_FILE, "value: method,", "get: () => method,")).errors, /defineProperty on a prototype/, "method install loop with getter descriptor");
    pass("reformatted sql setter", setter('Object.defineProperty(\n      this,\n      "sql",\n      { value, writable: true, configurable: true, enumerable: true },\n    );'));
    pass("reformatted inventory preamble", edit(DO_FILE, DISPATCH, DISPATCH.replace(") return", ")\n      return")));

    // Relocation controls of the three-layer split (PR #1173 r6, V01-V14).
    // Every edit must change a file present in the tree, so a stale anchor or
    // a deleted owner can neither pass nor reject by accident; an adverse
    // control names the exact owner, guard and line it must fail at.
    const owned = (edits, files = {}) => {
      const probed = withFiles(applyEdits(sources, edits), files);
      for (const { file } of edits) {
        assert.ok(sources.has(`${CONSOLE}/${file}`), `relocation control: ${file} is in the tree`);
        assert.notEqual(probed.get(`${CONSOLE}/${file}`), sources.get(`${CONSOLE}/${file}`), `relocation control: the edit changes ${file}`);
      }
      return probed;
    };
    const lineIn = (probed, file, text) => {
      const lines = probed.get(`${CONSOLE}/${file}`).split("\n");
      const found = lines.map((line, index) => (line.includes(text) ? index + 1 : 0)).filter(Boolean);
      assert.equal(found.length, 1, `relocation control: ${text} occurs once in ${file}`);
      return found[0];
    };
    const escaped = text => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    const OBJECT_CALL_SITE = "namespace.idFromName(INVENTORY_OBJECTS[object])";
    // The objectCall exemption withheld at its own call site, at that line.
    const objectCallRejected = (probed, file = HTTP_FILE, site = OBJECT_CALL_SITE) => new RegExp(`^helper binding: literal_argument: idFromName takes one string literal at ${escaped(`${CONSOLE}/${file}`)}:${lineIn(probed, file, site)}: namespace\\.idFromName$`);
    const mapRejected = probed => new RegExp(`^helper binding: literal_argument: idFromName takes one string literal at ${escaped(`${CONSOLE}/${HTTP_FILE}`)}:${lineIn(probed, HTTP_FILE, OBJECT_CALL_SITE)}: the inventory name map in ${escaped(`${CONSOLE}/${CONSTANTS_FILE}`)} is not the reviewed frozen two-entry map$`);
    // One outcome per control; every variant must fail for its own cause.
    const relocated = (label, variants, { surface: inSurface = false } = {}) => {
      const found = variants.map(([probed, pattern]) => {
        const { probed: result, errors } = validated(probed);
        assert.notDeepEqual(errors, [], `reject ${label}: validation fails`);
        if (inSurface) {
          expectError(result.errors, pattern, `reject ${label}`);
          return result.errors.find(error => pattern.test(error));
        }
        assert.deepEqual(result.errors, [], `reject ${label}: extraction is unchanged`);
        assert.equal(errors.some(error => /call sites changed/.test(error)), false, `reject ${label}: the counted sites are unchanged`);
        expectError(errors, pattern, `reject ${label}`);
        return errors.find(error => pattern.test(error));
      });
      outcomes.push(["reject", label, found.join(" | ")]);
    };
    const httpText = sources.get(`${CONSOLE}/${HTTP_FILE}`);
    const declarationText = signature => {
      const start = httpText.indexOf(signature);
      assert.ok(start >= 0 && httpText.indexOf(signature, start + 1) < 0, `relocation control: ${signature} declared once`);
      return httpText.slice(start, httpText.indexOf("\n}\n", start) + 2);
    };
    const OBJECT_CALL_TEXT = declarationText("async function objectCall(env, object, command) {");
    const DELEGATE_TEXT = declarationText("export async function inventoryResponse(request, cap) {");
    const CONSTANTS_NAMES = "DO_ERRORS, HEX64, INVENTORY_DO_PATH, INVENTORY_OBJECTS, INVENTORY_ORDERING,";
    const CONSTANTS_END = '} from "./constants.js";\n';
    const MAP = 'export const INVENTORY_OBJECTS = Object.freeze({ runtime: "runtime-instances", directory: "console-kv-directory-v1" });';
    const constantsImport = (names, extra) => [
      { file: HTTP_FILE, from: CONSTANTS_NAMES, to: names },
      { file: HTTP_FILE, from: CONSTANTS_END, to: `${CONSTANTS_END}${extra}\n` },
    ];

    // V01: the canonical owners and the extracted section surface.
    {
      assert.ok(!sources.has(`${CONSOLE}/application/account_identity_inventory/reader.js`), "V01: no mixed reader module");
      assert.deepEqual(surface.sections.get("action:account_identity_inventory"), ["schema", "sql", "do_kv", "finalize"], "V01: inventory sections in order");
      const httpSf = parseSource(INVENTORY_HTTP, sources.get(INVENTORY_HTTP));
      const top = name => httpSf.statements.filter(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
      assert.equal(top("objectCall").filter(fn => canonical(ts, fn) === canonicalTop(INVENTORY_OBJECT_CALL)).length, 1, "V01: reviewed objectCall in the HTTP module");
      for (const [name, params] of [["inventoryResponse", "request,cap"], ["schemaPage", "cap"], ["sqlPage", "cap,command"], ["doKvPage", "cap,command"], ["finalizePage", "cap,command"]]) {
        assert.deepEqual(top(name).map(fn => fn.parameters.map(parameter => parameter.name.text).join()), [params], `V01: ${name} is one top-level function of the HTTP module`);
      }
      const constantsSf = parseSource(INVENTORY_CONSTANTS, sources.get(INVENTORY_CONSTANTS));
      assert.deepEqual(constantsSf.statements.filter(statement => ts.isVariableStatement(statement) && statement.declarationList.declarations.some(declaration => declaration.name.text === "INVENTORY_OBJECTS"))
        .map(statement => canonical(ts, statement)), [canonicalTop(INVENTORY_OBJECTS_DECLARATION)], "V01: one reviewed object map in the constants module");
      pass("inventory relocated exact bindings", sources);
    }
    // V02: trivia-only formatting of objectCall and the DO preamble imports.
    pass("inventory relocated formatting", owned([
      { file: HTTP_FILE, from: "response = await namespace.get(namespace.idFromName(INVENTORY_OBJECTS[object])).fetch(", to: "response = await namespace\n      /* reviewed object */ .get(namespace.idFromName(INVENTORY_OBJECTS[object]))\n      .fetch(" },
      { file: DO_FILE, from: DO_CONSTANTS_IMPORT, to: 'import {\n  INVENTORY_DO_PATH,\n} from "../account_identity_inventory/constants.js";' },
      { file: DO_FILE, from: DO_IMPORT, to: 'import {\n  inventoryCapability,\n  inventoryResponse,\n} from "../account_identity_inventory/http.js";' },
    ]));
    // V03-V05: the two objectCall constants, imported once, unrenamed, from
    // the constants module, never declared in the HTTP module.
    {
      const probed = owned(constantsImport("DO_ERRORS, HEX64, INVENTORY_ORDERING,", 'import { INVENTORY_DO_PATH, INVENTORY_OBJECTS } from "./helpers.js";'));
      relocated("inventory relocated wrong constants module", [[probed, objectCallRejected(probed)]]);
    }
    {
      const objects = owned(constantsImport("DO_ERRORS, HEX64, INVENTORY_DO_PATH, INVENTORY_ORDERING,", 'import { INVENTORY_TABLES as INVENTORY_OBJECTS } from "./constants.js";'));
      const path = owned(constantsImport("DO_ERRORS, HEX64, INVENTORY_OBJECTS, INVENTORY_ORDERING,", 'import { INVENTORY_ROUTE as INVENTORY_DO_PATH } from "./constants.js";'));
      relocated("inventory relocated aliased constants import", [[objects, objectCallRejected(objects)], [path, objectCallRejected(path)]]);
    }
    {
      const replaced = owned(constantsImport("DO_ERRORS, HEX64, INVENTORY_DO_PATH, INVENTORY_ORDERING,", MAP.replace("export ", "")));
      const shadowed = owned([{ file: HTTP_FILE, from: CONSTANTS_END, to: `${CONSTANTS_END}const INVENTORY_DO_PATH = "/internal/account-identity-inventory";\n` }]);
      relocated("inventory relocated local constants replacement", [[replaced, objectCallRejected(replaced)], [shadowed, objectCallRejected(shadowed)]]);
    }
    // V06-V08: the reviewed frozen two-entry map in the constants module.
    for (const [label, map] of [
      ["inventory relocated changed object map", MAP.replace("console-kv-directory-v1", "console-kv-directory-v2")],
      ["inventory relocated expanded object map", MAP.replace('directory: "console-kv-directory-v1" }', 'directory: "console-kv-directory-v1", probe: "probe-object" }')],
      ["inventory relocated unfrozen object map", MAP.replace("Object.freeze(", "(")],
    ]) {
      const probed = owned([{ file: CONSTANTS_FILE, from: MAP, to: map }]);
      relocated(label, [[probed, mapRejected(probed)]]);
    }
    // V09: any other non-literal idFromName stays rejected, at its own line,
    // while the admitted objectCall is unaffected.
    {
      const probed = owned([{ file: HTTP_FILE, from: "async function scanFor(env, values) {", to: "async function probeObjectCall(env, name) {\n  const namespace = env.STRATEGY_SWITCH_RUNTIME_INSTANCES;\n  return namespace.get(namespace.idFromName(name));\n}\n\nasync function scanFor(env, values) {" }]);
      const pattern = objectCallRejected(probed, HTTP_FILE, "namespace.idFromName(name)");
      relocated("inventory relocated extra dynamic object call", [[probed, pattern]]);
      assert.ok(!validated(probed).errors.some(error => objectCallRejected(probed).test(error)), "V09: the reviewed objectCall stays admitted");
    }
    // V10-V12: the whole reviewed objectCall, by name, body, fetch path and file.
    {
      const probed = owned([{ file: HTTP_FILE, from: "  let response, body;\n", to: "  let response, body;\n  const probeName = INVENTORY_OBJECTS[object];\n" }]);
      relocated("inventory relocated changed object call body", [[probed, objectCallRejected(probed)]]);
    }
    {
      const renamed = owned([{ file: HTTP_FILE, from: "async function objectCall(env, object, command) {", to: "async function objectCallProbe(env, object, command) {" }]);
      const moved = owned([{ file: HTTP_FILE, from: OBJECT_CALL_TEXT, to: "" }, { file: HELPERS_FILE, from: "export function kvFamily(name) {", to: `${OBJECT_CALL_TEXT}\nexport function kvFamily(name) {` }]);
      relocated("inventory relocated renamed object call", [[renamed, objectCallRejected(renamed)], [moved, objectCallRejected(moved, HELPERS_FILE)]]);
    }
    {
      const probed = owned([{ file: HTTP_FILE, from: "fetch(`https://runtime-instances${INVENTORY_DO_PATH}`, {", to: "fetch(`https://runtime-instances${INVENTORY_DO_PATH}/probe`, {" }]);
      relocated("inventory relocated changed fetch path", [[probed, objectCallRejected(probed)]]);
    }
    // V13: the DO preamble's INVENTORY_DO_PATH is the constants module's.
    {
      const local = owned([{ file: DO_FILE, from: DO_CONSTANTS_IMPORT, to: 'const INVENTORY_DO_PATH = "/internal/account-identity-inventory";' }]);
      const wrong = owned([{ file: DO_FILE, from: DO_CONSTANTS_IMPORT, to: 'import { INVENTORY_DO_PATH } from "../account_identity_inventory/helpers.js";' }]);
      const target = /^RuntimeInstances\.fetch: forward_target: inventory preamble: INVENTORY_DO_PATH in a reviewed forward resolves to /;
      relocated("inventory relocated wrong DO path binding", [
        [local, new RegExp(`${target.source}local, reviewed import:\\.\\.\\/account_identity_inventory\\/constants\\.js`)],
        [wrong, new RegExp(`${target.source}import:\\.\\.\\/account_identity_inventory\\/helpers\\.js, reviewed import:\\.\\.\\/account_identity_inventory\\/constants\\.js`)],
      ], { surface: true });
    }
    // V14: the delegate is read from the HTTP module only.
    {
      const probed = owned([
        { file: HTTP_FILE, from: "export async function inventoryResponse(request, cap) {", to: "export async function inventoryResponseRelocated(request, cap) {" },
        { file: HELPERS_FILE, from: "export function kvFamily(name) {", to: `${DELEGATE_TEXT}\nexport function kvFamily(name) {` },
      ]);
      assert.ok(probed.get(`${CONSOLE}/${HELPERS_FILE}`).includes("export async function inventoryResponse(request, cap) {"), "V14: a same-named delegate exists elsewhere");
      relocated("inventory relocated delegate owner absent", [[probed, /^RuntimeInstances\.fetch: inventoryResponse: entry_missing: function inventoryResponse \(0x\)$/]], { surface: true });
    }
  }

  // The suite's own exit: a child run over in-memory edits exits nonzero for a
  // discovered and a rejected injection, and zero for an inert control. A
  // child given a cause must fail for it; its edit keeps the probe anchors, so
  // a later probe cannot fail first.
  const READ_ROW = '    const row = this.sql.exec("SELECT revision, payload FROM instance_state WHERE id = 1").toArray()[0];\n';
  // `--print-runtime` is a review aid that accepts nothing; it skips these.
  const fullExitChildren = !process.env[PROBE_ENV] && !process.argv.includes("--print-runtime");
  if (fullExitChildren) {
    for (const [label, edits, status, cause] of [
      ["discover", [{ file: DO_FILE, from: HK_BRANCH, to: `if (command./* dispatch */action === "probe_read") return json({ probe: true });\n      ${HK_BRANCH}` }], 1],
      ["reject", [{ file: DO_FILE, from: GET_BRANCH, to: `if ((request)["me" + "thod"] === "PUT") return json({ probe: true });\n      ${GET_BRANCH}` }], 1],
      ["helper alias", [{ file: RUNTIME_SESSION, from: SESSION_HANDLER, to: `${SESSION_HANDLER}  const persist = credentialRotationResponse;\n  await persist(env, { probe: true }, Date.now());\n` }], 1],
      ["own-runtime-key-valueof-writer", OWN_RUNTIME_KEY_CASES["own-runtime-key-valueof-writer"], 1],
      ["independent-super-element-runtime-key", [{ file: DO_FILE, from: READ_ROW, to: `${READ_ROW}    const probeParts = ["ensureRisk", "ProfileAuthority"];\n    super["valueOf"]()[probeParts.join("")](${LEGACY});\n` }], 1,
        /read-contract baseline:\n(?:.*\n)*helper binding: instance_identity: computed access on super can select valueOf/],
      ["instance-value-nested-function-return", INSTANCE_VALUE_CASES["instance-value-nested-function-return"][0], 1,
        /read-contract baseline:\n(?:.*\n)*durable_object\.js: entry_replaced: this used as a value in RuntimeInstances/],
      ["pass", [{ file: DO_FILE, from: HK_BRANCH, to: `// if (command.action === "probe_comment_only") return json({});\n      ${HK_BRANCH}` }], 0],
    ]) {
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, [PROBE_ENV]: JSON.stringify(edits) }, encoding: "utf8" });
      assert.equal(child.status === 0 ? 0 : 1, status, `full-suite exit for the ${label} child: ${child.status}\n${child.stderr.slice(0, 2000)}`);
      if (cause) assert.match(child.stderr, cause, `full-suite exit for the ${label} child fails for its cause`);
      outcomes.push([`suite exit ${child.status}`, `child run (${label})`, ""]);
    }
  }
  if (process.argv.includes("--print-probes")) for (const [outcome, label, detail] of outcomes) console.log(`${outcome}\t${label}\t${detail}`);
  console.log(`read contract probe matrix: ${outcomes.filter(([o]) => o === "discover").length} discover, ${outcomes.filter(([o]) => o === "reject").length} reject, ${outcomes.filter(([o]) => o === "pass").length} pass`);
  // S is the regression oracle by case name, not by totals: no earlier
  // outcome may change, disappear or be joined by an unlisted case. A child
  // run does not spawn the full-exit children itself.
  const oracle = JSON.parse(readFileSync(join(ROOT, ORACLE_PATH), "utf8")).outcomes.filter(([outcome]) => fullExitChildren || !outcome.startsWith("suite exit"));
  assert.deepEqual(outcomes.map(([outcome, label]) => [outcome, label]), oracle, "static matrix: per-case outcomes equal the frozen oracle");

  // 5. The bounded executable contract. Every manifest case runs in a fresh
  // process over the instrumented graph G with its fixture edits, whatever S
  // decides for the edited source; S's outcome is recorded and compared too.
  // The fix-11 and fix-13 witnesses are rebuilt from their reviews, the
  // executable regressions above reuse their edits, and each copied B1 body
  // is detected by its text and carries the clone marker.
  {
    const runtimeManifest = JSON.parse(readFileSync(join(ROOT, RUNTIME_MANIFEST_PATH), "utf8"));
    const fixtures = {
      pristine: {},
      ...witnessFixtures(sources, CONSOLE),
      ...Object.fromEntries(Object.entries({ ...OWN_RUNTIME_KEY_CASES, ...COMPUTED_IDENTITY_CASES, ...instanceValueEdits }).map(([label, edits]) => [label, { edits }])),
      ...Object.fromEntries(Object.entries(MEMBER_HOST_CASES).map(([label, [edits, , files = {}]]) => [label, { edits, files }])),
    };
    // Per-text analysis caches keep only the unmodified snapshot between
    // cases; each case's edited texts are evaluated once and dropped.
    const pristineTexts = new Set([...tree].map(([file, text]) => `${file}\u0000${text}`));
    const pristineValues = new Set(tree.values());
    const pruneCaches = () => {
      for (const cache of [parsedSources, memberNames]) for (const key of cache.keys()) if (!pristineTexts.has(key)) cache.delete(key);
      for (const cache of [bindingFacts, memberHostFacts]) for (const key of cache.keys()) if (!pristineTexts.has(key.slice(key.indexOf("\u0000") + 1))) cache.delete(key);
      for (const byText of fileSiteCounts.values()) for (const text of byText.keys()) if (!pristineValues.has(text)) byText.delete(text);
    };
    pruneCaches();
    const staticOutcome = probedTree => {
      const probedSources = callSiteSources(probedTree);
      const probedSurface = extractSurface(ts, probedSources, { modules: probedTree });
      const errors = [...validate({ ...baseline, surface: probedSurface, sources: probedSources, modules: probedTree }).errors,
        ...checkIndirectEdges({ sources: probedSources, surface: probedSurface, register, operations: result.operations })];
      pruneCaches();
      return { outcome: errors.length ? "reject" : "admit" };
    };
    // W coverage fails closed: unsupported callable kinds and parameter
    // forms, missing or ambiguous declarations and register drift.
    const controls = coverageControls(ts, runtimeManifest, register, today);
    assert.deepEqual(controls.filter(([, error]) => error).map(([, error]) => error), [], "W coverage controls");
    const printRuntime = process.argv.includes("--print-runtime");
    const runtime = runRuntimeContract({ ts, root: ROOT, consoleDir: CONSOLE, tree, register, manifest: runtimeManifest, fixtures, staticOutcome,
      scratch: join(realpathSync(tmpdir()), `read-contract-graph-${process.pid}`), today, record: printRuntime });
    if (printRuntime) {
      // Review aid only: observations are printed, nothing is accepted.
      console.log(JSON.stringify({ errors: runtime.errors, observed: runtime.observed }));
      process.exit(2);
    }
    if (process.argv.includes("--print-probes")) for (const row of runtime.rows) console.log(`runtime\t${row.id}\t${JSON.stringify(row)}`);
    assert.deepEqual(runtime.errors, [], `bounded executable contract:\n${runtime.errors.join("\n")}`);
    const groups = {};
    for (const item of runtimeManifest.cases) groups[item.group] = (groups[item.group] || 0) + 1;
    console.log(`read contract runtime: ${runtime.rows.length} cases (${Object.entries(groups).map(([group, count]) => `${count} ${group}`).join(", ")}), ${runtimeManifest.entries.length} W entries, ${controls.length} coverage controls, manifest v${runtimeManifest.version}, ${Math.round(runtime.elapsed_ms / 1000)} s of ${runtimeManifest.bounds.suite_ms / 1000} s`);
  }

  // (f) Indirect exception edges stay attributed and anchored (review F3).
  const edges = overrides => checkIndirectEdges({ sources, surface, register, operations: result.operations, ...overrides });
  const withoutB1 = clone(register);
  withoutB1.exceptions.find(entry => entry.id === "B1").reachable_operations = withoutB1.exceptions.find(entry => entry.id === "B1").reachable_operations.filter(op => op !== "route:/api/admin/config#GET");
  const routesWithoutB1 = registry.PUBLIC_ROUTES.map(route => route.handler === "adminConfigResponse" ? { ...route, effects: { GET: "B0" } } : route);
  const consistentRemoval = validate({ ...baseline, routes: routesWithoutB1, register: withoutB1 });
  assert.deepEqual(consistentRemoval.errors.filter(error => /exception B1/.test(error)), [], "a consistent registry+register removal passes the two-way check alone");
  expectError(edges({ register: withoutB1, operations: consistentRemoval.operations }), /^edge B1 route:\/api\/admin\/config#GET: the code reaches the exception/, "probe (f) consistent B1 removal");
  for (const [id, op] of [["B3", "route:console api group#GET"], ["B1", "action:account_settings_read"]]) {
    const ops = new Map(result.operations);
    ops.set(op, { ...ops.get(op), effects: ops.get(op).effects.filter(effect => effect !== id) });
    expectError(edges({ operations: ops }), new RegExp(`^edge ${id} .*${op.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}`), `probe (f) ${id} ${op}`);
  }
  const withoutSync = clone(register);
  const i2 = withoutSync.exceptions.find(entry => entry.id === "I2");
  i2.reachable_operations = i2.reachable_operations.filter(op => op !== "route:/api/runtime-daily/sync#POST");
  expectError(edges({ register: withoutSync }), /^edge I2 route:\/api\/runtime-daily\/sync#POST/, "probe (f) I2 sync");
  for (const [file, from, pattern] of [
    ["application/runtime_instances/durable_object/account_settings.js", "risk = this.readRiskProfileAuthority(command.legacy)", /^edge B1 .*anchor gone/],
    ["application/worker/runtime_support/account_settings.js", "loadRiskProfileBindings(env);\n  const runtimeInstances", /^edge B1 route:\/api\/admin\/config#GET: anchor gone/],
    ["worker.js", "runControls: consoleRunControls", /^edge B[13] route:console api group#GET: anchor gone/],
    ["application/worker/runtime_support/account_settings.js", "? () => readPlatformRuntimeControl(env, account.platform, account.target_name)", /^edge B3 .*anchor gone/],
    ["application/desk/overview.js", "deps.runtimeDay(request, env, configuredAccounts(config.value), businessDate)", /^edge I2 .*overview.*anchor gone/],
  ]) {
    const probedSources = edit(file, from, `probeRemoved${from.length}`);
    const probedSurface = file === "worker.js" ? extracted(probedSources) : surface;
    expectError(edges({ sources: probedSources, surface: probedSurface }), pattern, `probe (f) anchor ${file}`);
  }
}

console.log(`read contract boundaries: ${surface.routes.size} route branches, ${surface.internal.size} internal operations, ${register.exceptions.length} exceptions; ok`);
