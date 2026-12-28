import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parseRoute } from '../web/strategy-switch-console/frontend/src/desk/router.ts';
const source = readFileSync('web/strategy-switch-console/frontend/src/main.tsx', 'utf8')
  .replace(/^import .*;\n/gm, '');
function boot(hash, search = '') {
  let reloads = 0, deskMounts = 0;
  const listeners = {};
  const window = { location: { hash, search, reload() { reloads++; } }, addEventListener(event, fn) { listeners[event] = fn; } };
  vm.runInNewContext(source, { window, document: { documentElement: { dataset: {} }, getElementById: () => ({}) },
    loadPreferences: () => ({ theme: 'light', language: 'zh' }), resolveTheme: () => 'light',
    mountDesk() { deskMounts++; } });
  return { window, change(next) { window.location.hash = next; listeners.hashchange?.(); },
    counts: () => ({ reloads, deskMounts }) };
}
// Sole entry: every URL mounts the one-page Desk; there is no second console to boot.
const root = boot('');
await Promise.resolve();
assert.deepEqual(root.counts(), { reloads: 0, deskMounts: 1 }, 'empty hash mounts Desk');
root.change('#/desk/alerts'); assert.equal(root.counts().reloads, 0, 'Desk navigation stays within application');
root.change(''); assert.equal(root.counts().reloads, 0, 'clearing the hash stays in Desk');
root.change('#/overview'); assert.equal(root.counts().reloads, 0, 'unknown hash stays in Desk');
for (const [hash, search] of [
  ['#', ''], ['#/desktop', ''], ['#/deskx', ''], ['#desk', ''], ['#/overview', ''],
  ['', '?page=overview'], ['', '?page=nope'], ['', '?lang=en'],
  ['#credential-rotation', '?page=health'], ['', '?page=decisions'],
  ['', '?page=accounts'], ['', '?page=performance'], ['', '?page=strategies'],
  ['', '?workspace=research'], ['#/desk/accounts', '?page=decisions'],
]) {
  const entry = boot(hash, search);
  await Promise.resolve();
  assert.deepEqual(entry.counts(), { reloads: 0, deskMounts: 1 }, `${search}${hash} mounts Desk`);
}
// Retired ?page= links open the area that answers them today; an unknown page opens the overview.
for (const [page, area, focus] of [
  ['health', 'accounts', 'tokens'], ['decisions', 'overview', 'todo'], ['accounts', 'accounts', null],
  ['strategies', 'settings', null], ['performance', 'overview', null], ['nope', 'overview', null],
]) {
  const route = parseRoute('', `?page=${page}`);
  assert.deepEqual([route.area, route.focus], [area, focus], `?page=${page}`);
}
const html = readFileSync('web/strategy-switch-console/frontend/index.html', 'utf8');
assert.doesNotMatch(html, /<title>总览/, 'static title is not the old overview');
console.log('PASS: Desk sole entry, retired ?page= links routed to areas, static title');
