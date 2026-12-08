import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { bootsLegacyConsole, searchDrawer } from '../web/strategy-switch-console/frontend/src/desk/router.ts';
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
// Sole entry: every URL mounts the single-page Meridian Desk, never the retired legacy console.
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
  assert.equal(bootsLegacyConsole(search, hash), false, `${search}${hash} never boots legacy`);
  const entry = boot(hash, search);
  await Promise.resolve();
  assert.deepEqual(entry.counts(), { reloads: 0, deskMounts: 1 }, `${search}${hash} mounts Desk`);
}
assert.equal(searchDrawer('?page=health').drawer, 'cred');
assert.equal(searchDrawer('?page=decisions').drawer, 'appr');
assert.equal(searchDrawer('?page=accounts').drawer, 'acct');
assert.equal(searchDrawer('?page=strategies').drawer, 'pref');
const html = readFileSync('web/strategy-switch-console/frontend/index.html', 'utf8');
assert.doesNotMatch(html, /<title>总览/, 'static title is not the old overview');
console.log('PASS: Desk sole entry, retired legacy ?page= links routed to drawers, static title');
