// tokens.css is the single token file: every light colour has a dark value,
// aliases resolve to declared tokens, and no other live stylesheet declares :root.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const root = new URL("../web/strategy-switch-console/frontend/src/", import.meta.url).pathname;
const tokens = await readFile(join(root, "app/tokens.css"), "utf8");
const darkAt = tokens.indexOf(':root[data-theme="dark"]');
const upDownAt = tokens.indexOf("/* Up/down");
assert.ok(darkAt > 0 && upDownAt > darkAt, "tokens.css has light, dark and up/down blocks");
const light = tokens.slice(0, darkAt);
const dark = tokens.slice(darkAt, upDownAt);

const colourDecl = /^\s*(--[a-z0-9-]+):\s*(#[0-9a-fA-F]{6,8}|[^;]*\s#[0-9a-fA-F]{6,8}[^;]*);/gm;
const lightColours = [...light.matchAll(colourDecl)].map(m => m[1]);
const darkColours = new Set([...dark.matchAll(colourDecl)].map(m => m[1]));
assert.ok(lightColours.length >= 30, "light block declares the colour tokens");
for (const name of lightColours) assert.ok(darkColours.has(name), `${name} has a dark value`);
for (const name of darkColours) assert.ok(lightColours.includes(name), `${name} has a light value`);

// Every var() reference in tokens.css points at a declared token.
const declared = new Set([...tokens.matchAll(/^\s*(--[a-z0-9-]+):/gm)].map(m => m[1]));
for (const m of tokens.matchAll(/var\((--[a-z0-9-]+)\)/g)) assert.ok(declared.has(m[1]), `${m[1]} is declared`);

// No other live stylesheet declares tokens. Legacy src/styles.css is dead code, removed in P0-2.
// Text tokens meet 4.5:1 on every surface, light and dark.
const tokenMap = block => new Map([...block.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
const resolveToken = (map, value, depth = 0) => {
  const alias = /^var\((--[a-z0-9-]+)\)$/.exec(value);
  return alias && depth < 6 ? resolveToken(map, map.get(alias[1]) ?? "", depth + 1) : value;
};
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const luminance = c => c.map(v => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a, b) => { const [x, y] = [luminance(rgb(a)), luminance(rgb(b))]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const TEXT = ["--mrd-ink", "--mrd-ink-2", "--mrd-ink-3", "--qsl-ok", "--qsl-attn", "--qsl-block", "--qsl-unknown", "--mrd-violet"];
const SURFACES = ["--mrd-bg", "--mrd-panel", "--mrd-panel-2"];
for (const [theme, map] of [["light", tokenMap(light)], ["dark", new Map([...tokenMap(light), ...tokenMap(dark)])]]) {
  for (const text of TEXT) for (const surface of SURFACES) {
    const fg = resolveToken(map, map.get(text) ?? ""), bg = resolveToken(map, map.get(surface) ?? "");
    assert.match(fg, /^#[0-9a-fA-F]{6}$/, `${theme} ${text}`);
    assert.ok(ratio(fg, bg) >= 4.5, `${theme}: ${text} on ${surface} is ${ratio(fg, bg).toFixed(2)}:1, below 4.5:1`);
  }
  for (const surface of ["--qsl-ok", "--qsl-block", "--mrd-violet"]) {
    assert.ok(ratio(resolveToken(map, map.get("--mrd-on-accent")), resolveToken(map, map.get(surface))) >= 4.5, `${theme}: --mrd-on-accent on ${surface} (stop, resume and tier buttons) is below 4.5:1`);
  }
  for (const text of ["--mrd-night-ink", "--mrd-night-muted"]) {
    assert.ok(ratio(resolveToken(map, map.get(text)), resolveToken(map, map.get("--mrd-night"))) >= 4.5, `${theme}: ${text} on --mrd-night is below 4.5:1`);
  }
}

const walk = async dir => {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(path));
    else if (entry.name.endsWith(".css") && entry.name !== "tokens.css" && entry.name !== "styles.css") out.push(path);
  }
  return out;
};
const css = await walk(root);
assert.ok(css.some(f => f.endsWith("app.css")), "app.css is scanned");
const contains = [];
for (const file of css) if (/:root\s*\{/.test(await readFile(file, "utf8"))) contains.push(file);
assert.deepEqual(contains, [], "no other stylesheet declares :root tokens");
console.log(`console_tokens_css_validation: PASS (${lightColours.length} colour tokens)`);
