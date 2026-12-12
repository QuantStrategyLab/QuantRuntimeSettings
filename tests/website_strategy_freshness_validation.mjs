import assert from 'node:assert/strict';
import { strategySummary } from '../web/strategy-switch-console/application/console_api/operations.js';
const request = new Request('https://synthetic.invalid/api/strategies/summary');
const profile = {profile:'synthetic-growth',domain:'us_equity',allowed_execution_modes:['paper']};
const account = {platform:'ibkr',key:'synthetic-account'};
const deps = {profiles:async()=>[profile]};
const current = {ibkr:{[account.key]:{strategy_profile:profile.profile}}};
const ok = await strategySummary(request,{},deps,[account],current);
assert.equal(ok.status,'ok');
assert.equal(ok.account_assignment_status,'complete');
assert.equal(ok.strategies[0].configured_accounts.length,1);
assert.equal(ok.strategies[0].configured_accounts[0].runtime_observation_status,'unknown');
for (const key of ['health_status','health_score','freshness','as_of','status','unavailable_reason']) {
  assert.equal(key in ok.strategies[0],false,`strategy row no longer carries ${key}`);
}
assert.equal('as_of' in ok,false);
for(const status of ['read_failed','permission_denied']) {
 const failedCurrent={ibkr:{[account.key]:{execution_evidence:{status,value:'unknown'}}}};
 const result=await strategySummary(request,{},deps,[account],failedCurrent);
 assert.equal(result.status,'partial','missing account configuration is marked partial');
 assert.equal(result.account_assignment_status,'read_failed');
 assert.deepEqual(result.account_assignment_read_failures,[{platform:'ibkr',account_alias:account.key,status}]);
 assert.equal(result.strategies[0].configured_accounts.length,0,'defaults must not fill an unreadable assignment');
}
const disconnected = await strategySummary(request,{},deps,[account],{ibkr:{[account.key]:{execution_evidence:{status:'not_connected'}}}});
assert.equal(disconnected.account_assignment_status,'unavailable','a source not connected is distinct from read failure');
assert.deepEqual(disconnected.account_assignment_read_failures,[]);
assert.equal(ok.no_order,true);assert.equal(ok.execution_authority_granted,false);
console.log('website_strategy_freshness_validation: PASS (catalogue summary, assignment failure visibility)');
