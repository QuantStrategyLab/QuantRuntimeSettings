import assert from 'node:assert/strict';
import fs from 'node:fs';
import { groupAccounts, findAccount, accountKey, performanceScope } from '../web/strategy-switch-console/frontend/src/lib/accountDirectory.ts';
import { loadPreferences, savePreferences, resolveTheme } from '../web/strategy-switch-console/frontend/src/lib/prefs.ts';
import { strategyName, laneName, accountName } from '../web/strategy-switch-console/frontend/src/lib/displayNames.ts';

const storage = new Map();
globalThis.window = { localStorage: {getItem: k => storage.get(k) ?? null, setItem: (k,v) => storage.set(k,v)} };
for (const languages of [['zh-CN'],['en-SG'],['fr','zh-TW'],['fr']]) {
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{languages}});
  assert.equal(loadPreferences().language,undefined,'the UI has no language preference');
  assert.equal(loadPreferences().theme,'system');
}
const saved = {...loadPreferences(), theme:'light'};
assert.equal(savePreferences(saved), true);
assert.deepEqual(loadPreferences(),saved);
assert.equal(saved.timeSource, 'console', 'the configured zone applies until the user chooses');
assert.equal(savePreferences({...saved, timeSource:'device'}) && loadPreferences().timeSource, 'device');
savePreferences(saved);
const storageSet = window.localStorage.setItem;
window.localStorage.setItem = () => { throw new Error("storage unavailable"); };
assert.equal(savePreferences({...saved, theme:'dark'}), false);
assert.equal(loadPreferences().theme, 'light', 'failed storage must not claim persistence');
window.localStorage.setItem = () => {};
assert.equal(savePreferences({...saved, theme:'dark'}), false, 'silent non-persistence must be reported');
window.localStorage.setItem = storageSet;
assert.equal(savePreferences({...saved, theme:'dark'}), true);
assert.equal(loadPreferences().theme, 'dark');
assert.equal(savePreferences(saved), true);
assert.equal(resolveTheme('system',true),'dark');assert.equal(resolveTheme('system',false),'light');
assert.equal(resolveTheme('light',true),'light');assert.equal(resolveTheme('dark',false),'dark');
window.localStorage.getItem = () => {throw Error('storage blocked');};
assert.equal(loadPreferences().theme,'system');

const rows = [{platform:'ibkr', account_alias:'alpha'},{platform:'ibkr',account_alias:'beta'}, {platform:'schwab',account_alias:'live'}, {platform:'firstrade',account_alias:'live'}];
const config = {accountOptions: {ibkr:[{key:'alpha',account_selector:'U12345000'},{key:'beta',account_selector:'U12345000'}]}};
const groups = groupAccounts(rows,config);
assert.equal(groups.length,3);assert.equal(groups[0].accounts.length,1);assert.equal(groups[0].accounts[0].rows.length,2);
assert.equal(findAccount(rows,'live'),undefined,'ambiguous old alias must never select another broker');
assert.equal(findAccount(rows,'firstrade:live'),rows[3]);assert.equal(findAccount(rows,'alpha'),rows[0]);
assert.notEqual(accountKey(rows[2]),accountKey(rows[3]));
assert.deepEqual(performanceScope('firstrade:live'),{scope:'live',platform:'firstrade'});
assert.deepEqual(performanceScope('all'),{scope:'all',platform:undefined});
assert.equal(accountName('paper','longbridge'),'paper');
assert.equal(laneName('paper'),'paper');
for(const id of ['russell_top50_leader_rotation','soxl_soxx_trend_income','tqqq_growth_income','global_etf_rotation','ibit_smart_dca']) {
  assert.doesNotMatch(strategyName(id),/[\u3400-\u9fff]/);
  assert.notEqual(strategyName(id),id);
}

const root = new URL('../web/strategy-switch-console/frontend/src/',import.meta.url);
// Text needs 4.5:1; chart series need 3:1 against their card surface.
const css=fs.readFileSync(new URL('app/tokens.css',root),'utf8');
const light=css.slice(0,css.indexOf(':root[data-theme="dark"]')),dark=css.slice(css.indexOf(':root[data-theme="dark"]'),css.indexOf('/* Up/down'));
const color=(section,name)=>{const hex=section.match(new RegExp(`--${name}: (#[a-fA-F0-9]{6});`))?.[1];if(hex)return hex;const alias=light.match(new RegExp(`--${name}: var\\(--([a-z0-9-]+)\\);`))?.[1];return alias?color(section,alias):undefined;};
const luminance=hex=>{const v=hex.slice(1).match(/../g).map(n=>parseInt(n,16)/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);return v[0]*.2126+v[1]*.7152+v[2]*.0722;};
const ratio=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
for(const section of [light,dark]) {
 for(const token of ['ink','muted','status-ok','status-warn','status-error']) for(const background of ['surface','surface-2'])assert.ok(ratio(color(section,token),color(section,background))>=4.5,`${token}/${background}`);
 for(const token of ['accent','benchmark-1','benchmark-2','benchmark-3','benchmark-4'])assert.ok(ratio(color(section,token),color(section,'surface'))>=3,token);
}
console.log(`console_v2_preferences_accounts_validation: PASS`);
