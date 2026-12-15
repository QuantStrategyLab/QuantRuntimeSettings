import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

// Fixture commits are pinned by id. Several are no longer reachable from any branch
// (old branches were deleted), so a fresh clone may lack them. Fetch each missing
// real commit by id once; ids that are synthetic simply fail to fetch and are skipped.
{
  const repoDir = fileURLToPath(new URL("..", import.meta.url));
  const ids = [...new Set(readFileSync(fileURLToPath(import.meta.url), "utf8").match(/\b[0-9a-f]{40}\b/g) || [])];
  for (const id of ids) {
    if (spawnSync("git", ["cat-file", "-e", `${id}^{commit}`], { cwd: repoDir }).status === 0) continue;
    const fetched = spawnSync("git", ["fetch", "--quiet", "--no-tags", "--depth=1", "origin", id], { cwd: repoDir, timeout: 60_000 });
    if (fetched.status !== 0) console.warn(`console_deploy_safety_validation: could not fetch pinned commit ${id}`);
  }
}

const workflow = readFileSync(new URL("../.github/workflows/deploy-strategy-switch-console.yml", import.meta.url), "utf8");
const triggers = workflow.slice(workflow.indexOf("\non:\n"), workflow.indexOf("\npermissions:"));
assert.deepEqual([...triggers.matchAll(/^  (\w+):/gm)].map(match => match[1]), ["workflow_dispatch"], "merges must not deploy");
for (const input of ["sync_secrets", "sync_strategy_profiles", "read_only_preflight", "check_explicit_version_inherit", "skip_binance_receiver_checks", "release_frontend_assets", "rollback_to_pre_release", "external_flow_enable"]) {
  const block = triggers.match(new RegExp(`      ${input}:\\n([\\s\\S]*?)(?=\\n      \\w+:|$)`))?.[1];
  assert.ok(block, input);
  assert.match(block, /type: boolean/);
  assert.match(block, /default: false/);
}
assert.match(triggers, /      source_sha:\n[\s\S]*?type: string\n        default: ""/);
const steps = workflow.split(/\n      - name: /).slice(1);
const versionReadStep = steps.find(step => step.startsWith("Check fixed Worker version API\n"));
assert.match(versionReadStep, /^        if: inputs\.check_explicit_version_inherit$/m);
const versionReadScript = versionReadStep.match(/node --input-type=module <<'JS'\n([\s\S]*?)\n          JS/)[1]
  .split("\n").map(line=>line.slice(10)).join("\n");
const runVersionRead = new (Object.getPrototypeOf(async function(){}).constructor)("process","fetch","console",versionReadScript);
for (const [status,body,expected] of [[200,{success:true,result:{id:"06043e24-f8c9-4129-8c59-abb9957217bf",secret:"PRIVATE_SENTINEL"}},"version_read"],
  [200,{success:true,result:{id:"wrong"}},"response_mismatch"],
  [200,{success:true,errors:[{}],result:{id:"06043e24-f8c9-4129-8c59-abb9957217bf"}},"response_mismatch"], [403,{},"http_error"]]) {
  const calls=[], output=[];
  await runVersionRead({env:{CLOUDFLARE_API_TOKEN:"PRIVATE_SENTINEL",CLOUDFLARE_ACCOUNT_ID:"a".repeat(32)}},
    async(url,options)=>{calls.push({url,options});return new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json"}});},
    {log:value=>output.push(value)});
  assert.equal(calls.length,1); assert.equal(calls[0].options.method,"GET");
  assert.ok(calls[0].url.endsWith("/workers/workers/qsl-strategy-switch-console/versions/06043e24-f8c9-4129-8c59-abb9957217bf"));
  assert.equal(JSON.parse(output[0]).category,expected); assert.ok(!output[0].includes("PRIVATE_SENTINEL"));
}
const compareStep = steps.find(step => step.startsWith("Compare fixed Worker version configuration\n"));
assert.match(compareStep, /^        if: inputs\.check_explicit_version_inherit$/m);
const compareScript = compareStep.match(/node --input-type=module <<'JS'\n([\s\S]*?)\n          JS/)[1].split("\n").map(line=>line.slice(10)).join("\n");
const runCompare = new (Object.getPrototypeOf(async function(){}).constructor)("process","fetch","console",compareScript);
const syntheticResources = {bindings:[{name:"PRIVATE_NAME",type:"plain_text",text:"PRIVATE_VALUE"}],script:{etag:"old",handlers:["fetch"],named_handlers:[]},script_runtime:{compatibility_date:"2026-01-01",usage_model:"standard"}};
for (const changed of [false,true]) {
 const calls=[], out=[], process={env:{CLOUDFLARE_API_TOKEN:"PRIVATE_SENTINEL",CLOUDFLARE_ACCOUNT_ID:"a".repeat(32)}};
 await runCompare(process,async (url,options)=>{calls.push({url,options});const v=structuredClone(syntheticResources);if(changed && calls.length===2)v.bindings[0].text="DIFFERENT_PRIVATE_VALUE";
 return new Response(JSON.stringify({success:true,result:{id:url.split("/").at(-1),resources:v}}),{headers:{"content-type":"application/json"}});}, {log:x=>out.push(x)});
 assert.equal(calls.length,2);assert.ok(calls.every(c=>c.options.method==="GET"));assert.equal(JSON.parse(out[0]).bindings_equal,!changed);
 assert.equal(JSON.parse(out[0]).binding_types_equal.plain_text,!changed);assert.ok(!out[0].includes("PRIVATE"));
}
for (const missingAt of [1,2]) {
 const calls=[],out=[],process={env:{CLOUDFLARE_API_TOKEN:"PRIVATE_SENTINEL",CLOUDFLARE_ACCOUNT_ID:"a".repeat(32)}};
 await runCompare(process,async (url,options)=>{calls.push(url);const v=structuredClone(syntheticResources);if(calls.length===missingAt)delete v.script.etag;
 return new Response(JSON.stringify({success:true,result:{id:url.split("/").at(-1),resources:v}}),{headers:{"content-type":"application/json"}});}, {log:x=>out.push(x)});
 assert.equal(JSON.parse(out[0]).category,"comparison_failed");assert.equal(process.exitCode,1);assert.ok(!out[0].includes("PRIVATE"));
}
const writers = steps.filter(step => /\bsecret put\b|\/api\/internal\/sync-strategy-profiles/.test(step));
assert.equal(writers.length, 17, "inspect every secret and profile writer");
for (const step of writers) {
  const name = step.split("\n")[0];
  const gate = step.match(/^        if: (.+)$/m)?.[1];
  assert.ok(gate, `${name} requires a gate`);
  assert.match(gate, /github\.event_name == 'workflow_dispatch'/, name);
  const input = step.includes("secret put") ? "sync_secrets" : "sync_strategy_profiles";
  assert.match(gate, new RegExp(`inputs\\.${input}\\b`), name);
  for (const event of ["push", "workflow_dispatch"]) {
    for (const optedIn of [false, true]) {
      const expression = gate.replaceAll("github.event_name", JSON.stringify(event))
        .replaceAll(`inputs.${input}`, String(optedIn))
        .replaceAll("inputs.render_and_compare_only", "false")
        .replace(/env\.[A-Z0-9_]+/g, "'github_actions'");
      assert.match(expression, /^[\w\s'"=!&|().-]+$/, "only the known gate grammar is evaluated");
      assert.equal(Function(`return (${expression})`)(), event === "workflow_dispatch" && optedIn, `${name}: ${event}, ${input}=${optedIn}`);
    }
  }
}
assert.doesNotMatch(workflow, /catalog-change|steps\.catalog/);

const approveDeploy = workflow.match(/^  approve_deploy:\n([\s\S]*?)(?=^  backend_only_release:)/m)?.[1];
const backendOnlyRelease = workflow.match(/^  backend_only_release:\n([\s\S]*?)(?=^  preflight_active_module:)/m)?.[1];
const preflight = workflow.match(/^  preflight:\n([\s\S]*?)(?=^  deploy:)/m)?.[1];
const deploy = workflow.match(/^  deploy:\n([\s\S]*?)(?=^  rollback:|(?![\s\S]))/m)?.[1];
const rollback = workflow.match(/^  rollback:\n([\s\S]*)$/m)?.[1];
assert.ok(approveDeploy && backendOnlyRelease && preflight && deploy, "approval, reader, and deployment have separate jobs");
assert.match(approveDeploy, /^    environment: runtime-strategy-switch-deploy-approval$/m);
assert.match(approveDeploy, /^    permissions: \{\}$/m);
assert.doesNotMatch(approveDeploy, /secrets\.|wrangler|CLOUDFLARE_/);
assert.match(backendOnlyRelease, /^    needs: approve_deploy$/m);
assert.match(deploy, /^    needs: approve_deploy$/m);
assert.match(rollback, /^    needs: approve_deploy$/m);
assert.doesNotMatch(preflight, /runtime-strategy-switch-deploy-approval/);
function evaluate(gate, inputs = {}, token = "configured", event = "workflow_dispatch", ref = "refs/heads/main", approveResult = "success", isCancelled = false) {
  const expression = gate.replaceAll("github.event_name", JSON.stringify(event))
    .replaceAll("github.ref", JSON.stringify(ref))
    .replaceAll("needs.approve_deploy.result", JSON.stringify(approveResult))
    .replaceAll("cancelled()", String(isCancelled))
    .replace(/inputs\.(\w+)/g, (_, key) => JSON.stringify(inputs[key] ?? (key === "private_release_check" ? "off" : false)))
    .replaceAll("env.BINANCE_ACCOUNT_FACTS_SYNC_TOKEN", JSON.stringify(token));
  assert.match(expression, /^[\w\s'"=!&|().\-/]+$/);
  return Function(`return (${expression})`)();
}
const approveGate = approveDeploy.match(/^    if: (.+)$/m)?.[1];
const preflightGate = preflight.match(/^    if: (.+)$/m)?.[1];
const deployGate = deploy.match(/^    if: (.+)$/m)?.[1];
assert.ok(rollback, "normal fixed-baseline recovery is available without a new source or rule exception");
const rollbackGate = rollback.match(/^    if: (.+)$/m)?.[1];
for (const event of ["push", "workflow_dispatch"]) {
  for (const read_only_preflight of [false, true]) {
    for (const check_explicit_version_inherit of [false, true]) {
    for (const rollback_to_pre_release of [false, true]) {
    const inputs={read_only_preflight,check_explicit_version_inherit,rollback_to_pre_release,private_release_check:'off'};
    const approveRuns = event === "workflow_dispatch" && !read_only_preflight && !check_explicit_version_inherit;
    assert.equal(evaluate(approveGate, inputs, "", event), approveRuns);
    assert.equal(evaluate(preflightGate, inputs, "", event), event === "workflow_dispatch" && (read_only_preflight || check_explicit_version_inherit));
    assert.equal(evaluate(deployGate, inputs, "", event, "refs/heads/main", approveRuns ? "success" : "skipped"), event === "workflow_dispatch" && !read_only_preflight && !check_explicit_version_inherit && !rollback_to_pre_release);
    assert.equal(evaluate(rollbackGate, inputs, "", event), event === "workflow_dispatch" && !read_only_preflight && !check_explicit_version_inherit && rollback_to_pre_release);
    }
    }
  }
}
// Read-only modes skip Owner deploy approval; mutating deploys refuse to run without it.
assert.equal(evaluate(approveGate, { render_and_compare_only: true }), false);
assert.equal(evaluate(deployGate, { render_and_compare_only: true }, "", "workflow_dispatch", "refs/heads/main", "skipped"), true);
assert.equal(evaluate(deployGate, { render_and_compare_only: false }, "", "workflow_dispatch", "refs/heads/main", "skipped"), false);
assert.equal(evaluate(deployGate, { render_and_compare_only: false }, "", "workflow_dispatch", "refs/heads/main", "failure"), false);
assert.equal(evaluate(approveGate, {}, "", "workflow_dispatch", "refs/heads/feature"), false);
assert.match(workflow, /private_release_check:\n[\s\S]*?default: "off"\n/);
for (const private_release_check of ["baseline", "candidate"]) {
  assert.equal(evaluate(deployGate, { private_release_check }), false, "private readback cannot deploy");
  assert.equal(evaluate(rollbackGate, { private_release_check, rollback_to_pre_release: true }), false, "private readback cannot roll back");
}
const binanceChecks = [
  "Wait for optional Binance account-facts readiness stability",
  "Verify optional Binance account-facts receiver credentials",
];
const skipGates = steps.filter(step => /^        if: .*inputs\.skip_binance_receiver_checks/m.test(step));
assert.deepEqual(skipGates.map(step => step.split("\n")[0]), binanceChecks, "only these two network checks may be skipped");
for (const step of skipGates) {
  const gate = step.match(/^        if: (.+)$/m)?.[1];
  for (const skip_binance_receiver_checks of [false, true]) {
    for (const token of ["", "configured"]) {
      assert.equal(evaluate(gate, { skip_binance_receiver_checks }, token), !skip_binance_receiver_checks && token !== "");
    }
  }
}
assert.match(deploy, /- name: Validate optional Binance account-facts binding\n        if: env\.BINANCE_ACCOUNT_FACTS_BINDING_JSON != ''/);
assert.match(deploy, /node tests\/binance_receiver_deploy_acceptance_validation\.mjs/);
assert.match(deploy, /name: Build new console and embedded assets/);
assert.match(deploy, /npx wrangler@4\.106\.0 deploy --config wrangler\.toml/);
assert.match(preflight, /environment: runtime-strategy-switch/);
assert.doesNotMatch(preflight, /secret put|sync-strategy-profiles|wrangler.*deploy|npm|npx|uses: actions\/checkout|SYNC_TOKEN|WRANGLER_CONFIG/);
assert.deepEqual([...preflight.matchAll(/^      ([A-Z_]+):/gm)].map(match => match[1]), ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "PLATFORM_CONTROL_EXPECTED_VERSION", "PRIVATE_RELEASE_CHECK", "EXTERNAL_FLOW_ENABLE"]);

// The schema diagnostic is read-only, fixed to the same historical version,
// and is gated inside the existing preflight job. Its projection never emits values.
const schemaStep = steps.find(s => s.startsWith("Read fixed frontend baseline schema categories\n"));
assert.ok(schemaStep && preflight.includes("Read fixed frontend baseline schema categories"));
assert.match(schemaStep, /^        if: inputs\.release_frontend_assets$/m);
assert.equal(evaluate(preflightGate, { read_only_preflight: true, release_frontend_assets: true, render_and_compare_only: true }), false, "render-only skips the schema diagnostic's entire preflight job");
const schemaScript = schemaStep.match(/node --input-type=module <<'JS'\n([\s\S]*?)\n          JS/)[1].split("\n").map(l=>l.slice(10)).join("\n");
const runSchema = new (Object.getPrototypeOf(async function(){}).constructor)("process","fetch","console",schemaScript);
let schemaCases = 0;
async function schemaCase(payload, expected=true, status=200, env={}) {
 const stdout=[],stderr=[],calls=[]; const secret="PRIVATE_SCHEMA_SENTINEL";
 const process={env:{GITHUB_REF:"refs/heads/main",CLOUDFLARE_ACCOUNT_ID:"a".repeat(32),CLOUDFLARE_API_TOKEN:secret,...env},exitCode:0};
 await runSchema(process,async(url,options)=>{calls.push({url,options});return new Response(typeof payload==="string"?payload:JSON.stringify(payload),{status,headers:{"content-type":"application/json"}});},{log:x=>stdout.push(x),error:x=>stderr.push(x)});
 assert.equal(process.exitCode===0,expected);assert.equal(calls.length,env.GITHUB_REF?0:1);
 if(calls.length){assert.equal(calls[0].options.method,"GET");assert.equal(calls[0].options.redirect,"error");assert.equal(calls[0].url,`https://api.cloudflare.com/client/v4/accounts/${"a".repeat(32)}/workers/scripts/qsl-strategy-switch-console/versions/2beea000-cce5-43a5-9255-9724f7318e83`);}
 assert.ok(!JSON.stringify({stdout,stderr}).includes(secret));assert.ok(!JSON.stringify({stdout,stderr}).includes("a".repeat(32)));schemaCases++;
 return stdout.length?JSON.parse(stdout[0]):JSON.parse(stderr[0]);
}
const schemaFixture={success:true,result:{id:"2beea000-cce5-43a5-9255-9724f7318e83",resources:{bindings:[{name:"PRIVATE_SCHEMA_SENTINEL",type:"kv_namespace",namespace_id:"PRIVATE_SCHEMA_SENTINEL"},{name:"OTHER",type:"secret_text",text:"PRIVATE_SCHEMA_SENTINEL"}],script:{etag:"PRIVATE_SCHEMA_SENTINEL",handlers:["fetch"],named_handlers:[{name:"PRIVATE_SCHEMA_SENTINEL",handlers:[]}]},script_runtime:{compatibility_date:"2026-06-08",usage_model:"standard"}}}};
const projected=await schemaCase(schemaFixture);assert.equal(projected.script.fields.named_handlers,"array");assert.equal(projected.binding_count,2);assert.equal(projected.binding_categories[0].shape.fields.namespace_id,"string");
const wrongId=structuredClone(schemaFixture);wrongId.result.id="PRIVATE_SCHEMA_SENTINEL";assert.equal((await schemaCase(wrongId)).result_id_matches,false);
const unknownSchema=structuredClone(schemaFixture);unknownSchema.result.resources.PRIVATE_SCHEMA_SENTINEL="PRIVATE_SCHEMA_SENTINEL";unknownSchema.result.resources.bindings[0].type="PRIVATE_SCHEMA_SENTINEL";
assert.equal((await schemaCase(unknownSchema)).resources.unknown_fields,1);
await schemaCase({...schemaFixture,success:false},false);await schemaCase("{",false);await schemaCase("x".repeat(524289),false);
await schemaCase("PRIVATE_SCHEMA_SENTINEL",false,403);await schemaCase(schemaFixture,false,200,{GITHUB_REF:"refs/heads/other"});

// These fixed predicates diagnose an actual rejecting constraint; they do not
// authorize a different date, resource identity or usage model for publication.
const validSchema=structuredClone(schemaFixture);
validSchema.result.resources.bindings=[
 {name:"STRATEGY_SWITCH_CONFIG",type:"kv_namespace",namespace_id:"1".repeat(32)},
 {name:"STRATEGY_SWITCH_RUNTIME_INSTANCES",type:"durable_object_namespace",namespace_id:"2".repeat(32),class_name:"RuntimeInstance"},
 {name:"PRIVATE_SCHEMA_SENTINEL",type:"secret_text"},
 {name:"TEXT",type:"plain_text",text:"PRIVATE_SCHEMA_SENTINEL"},
 {name:"JSON",type:"json",json:{private:"PRIVATE_SCHEMA_SENTINEL"}},
];
const validContracts=(await schemaCase(validSchema)).contracts;
assert.ok(Object.values(validContracts).every(x=>typeof x==="boolean"));
assert.deepEqual(Object.entries(validContracts).filter(([key,value])=>!value).map(([key])=>key),["date_midnight_utc"]);
const diagnosticCases=[
 [x=>x.script_runtime.compatibility_date="2026-06-08T00:00:00Z","date_ymd"],
 [x=>x.script_runtime.usage_model="PRIVATE_SCHEMA_SENTINEL","usage_model"],
 [x=>x.bindings[0].namespace_id="PRIVATE_SCHEMA_SENTINEL","kv_namespace_hex"],
 [x=>x.bindings[1].namespace_id="11111111-1111-4111-8111-111111111111","do_namespace_hex"],
 [x=>x.bindings[1].class_name="PRIVATE/SCHEMA/SENTINEL","do_class_name"],
 [x=>x.bindings.push(structuredClone(x.bindings[0])),"binding_names_unique"],
 [x=>x.script.named_handlers=[{name:"PRIVATE/SCHEMA/SENTINEL",handlers:[]}],"named_handlers"],
 [x=>x.bindings[2].text="PRIVATE_SCHEMA_SENTINEL","secret_shape"],
 [x=>x.script.PRIVATE_SCHEMA_SENTINEL="PRIVATE_SCHEMA_SENTINEL","script_keys"],
 [x=>x.bindings[0].name="PRIVATE_SCHEMA_SENTINEL","required_kv"],
];
for(const [mutate,flag]of diagnosticCases){
 const changed=structuredClone(validSchema);mutate(changed.result.resources);
 const result=await schemaCase(changed);assert.equal(result.contracts[flag],false,flag);
 assert.ok(Object.values(result.contracts).every(x=>typeof x==="boolean"));
 if(flag==="date_ymd")assert.equal(result.contracts.date_midnight_utc,true);
}
for(const [item,flag,fieldType]of [
 [{name:"PRIVATE_SCHEMA_SENTINEL",handlers:null},"named_handler_list_bounds","null"],
 [{name:"PRIVATE_SCHEMA_SENTINEL",handlers:[123]},"named_handler_identifiers","array"],
 [{name:null,handlers:[]},"named_name_format","array"],
 [{name:"PRIVATE_SCHEMA_SENTINEL",handlers:[],PRIVATE_SCHEMA_SENTINEL:"PRIVATE_SCHEMA_SENTINEL"},"named_item_keys","array"],
]){
 const changed=structuredClone(validSchema);changed.result.resources.script.named_handlers=[item];
 const result=await schemaCase(changed);assert.equal(result.contracts[flag],false,flag);
 assert.equal(result.named_handler_categories[0].shape.fields.handlers,fieldType);
 assert.equal(result.named_handler_categories[0].count,1);
 assert.ok(!JSON.stringify(result).includes("PRIVATE_SCHEMA_SENTINEL"));
}
const largerSchema=structuredClone(validSchema);
largerSchema.result.resources.script.named_handlers[0].handlers=Array.from({length:33},(_,i)=>`handler${i}`);
const largerProjection=await schemaCase(largerSchema);
assert.equal(largerProjection.contracts.named_handlers,true);
assert.equal(largerProjection.contracts.named_handler_list_bounds,true);
assert.equal(largerProjection.named_handler_max_entries,33);

// Execute the exact selection shell with a fake Git boundary, never checkout the
// test repository or evaluate any selected Worker. Real object identities are
// separately frozen by the release evidence and the required ancestry check.
const pr764Source = "20dad166be317dd0d57e492ed06e56dfb82b7aef";
const pr764Tree = "7db7dbd1b1749b42187dbc1c9658669fa426ffa6";
const pr764Blob = "de87e1c1c6b62fa94bd514c8936a4ec32e14c0e4";
const pr764Build = "96ff34b994fefc6198da4714a4a7bf44034e05210f9ba1844c545c8cbe542ad6";
const approved = "9722414a99298cd7079a88eb8e3e703d50e986de";
const approvedTree = "9e2c9f2fb840d5b74401b32e1e593c4e41b62b4a";
const frontend = "9636363371c6fe2a14a0f8e3830d56dd4b9902d9";
const frontendTree = "92d6dd1bccb68f5659d0b3f37b50b68f4d7a714b";
const frontendBlob = "c73e59a6fb22ab612251d331bdd4db5d9ae68b7a";
// Exercise the real release graph as well as the simulated shell below. A
// copied patch can match every frozen tree while its source is not yet adopted.
for (const source of [approved, frontend]) {
  const ancestry = spawnSync("git", ["merge-base", "--is-ancestor", source, "HEAD"], {
    cwd: new URL("..", import.meta.url), encoding: "utf8",
  });
  assert.equal(ancestry.status, 0, `fixed release source must be adopted in this checkout: ${source}`);
}
const assetPath = "web/strategy-switch-console/v2_asset_map.js";
const runtimeDailyMultiSource = "3ed59ff77aa0be192aa552d21609c949072ee81a";
const runtimeDailySource = "74c2ce1255797983570aab733314ec74ca2aa4d2";
const ibkrSource = "aaa46a811a7cfa863f90261d516b197e5e554779";
const integratedSource = "0dd2c0b3e73e890bc2c39ab0bae0eeb48c58470a";
const cpuSource = "974354b98ebe0cd55931baa03034d887d4fac560";
const statusSource = "68e3d4b69e706e2100f860c473ec657e9baf05ba";
const dailySource = "4b6cbedc731d3352a9c9dbe4f57fc2b948207ef6";
const settingsSource = "3782a3e87260f10d101cb5ca79b20e1da9ada078";
const ibkrTree = "3ac93c0b2caf30a650ab46d4bf62220e45582a46";
const control = "0041b6beb2c4c319b4605eb34f5a721d46bec799";
// S1 desk alert release source; CONTROL is always a later reviewed main commit.
const s1Source = "aa05d670f9a51a52c91f142beae65888f7b110fc";
// Reviewed #1126 Binance wallet valuation reader (registered and published by #1127).
// The S1 publish composition keeps exactly this Worker/test increment on the SOURCE.
const walletSource = "866388696a6bad7d1b88a76a3ab5957c7958b3bf";
const walletTree = "fd98bac8e1aeec023d4a89bcb8c27f1026a80d19";
const s1WorkerBlob = "954ccd36adaf8372fba3970d81da37b05a0e0137";
const s1ReaderTestBlob = "c284fbd35310044e735edcccb6ecd47f10e311e9";
const walletWorkerBlob = "407d74accf7ee0b0117da712a24ab1e1255bcfbf";
const walletReaderTestBlob = "f590e43dd71274e761c505cd375b05b7da0b9756";
const walletPaths = ["tests/binance_account_facts_validation.mjs", "web/strategy-switch-console/worker.js"];
// S1 Desk default-entry release source (#1133). Its tree already carries the reviewed
// #1126 Worker/test blobs, so nothing is composed onto it.
const deskEntrySource = "1618b2488698804e8bedc19d3509694e4c306a75";
const deskEntryParent = "04f9d56db1e2cfcc2935d9d8d39574296bdb9512";
const deskEntryTree = "d60cd12bfb0ca5ce23539656b8a33f33ca658b63";
const deskEntryBlob = "61a1037c87721cc6b81f4621e707774cc1820877";
// S2 Desk N1 read-only release source (#1166). Its tree carries its own Worker and the
// reviewed #1126 reader test, so nothing is composed onto it.
const deskN1Source = "c0ac5848b8af983d4f857e465c6ff64009b0957f";
const deskN1Parent = "af897f8b215c5e46f436888179be4be26d467679";
const deskN1Tree = "a7b327c0f41296ba2e92d08371bb84920fe3c84f";
const deskN1Blob = "281002eae61aac3d12ccdf6a00c6a084964f4604";
const deskN1WorkerBlob = "bbe906c52ebbbf719b19103c7f808c5bde5f294c";
// S2 Desk gap-fill release source (#1168): stored sparkline and incomplete-run reads on the
// N1 routes. Its tree carries its own Worker and the reviewed #1126 reader test.
const deskGapSource = "2fa23318e341fd3ecdc88cb0b7fc50bba14c7c86";
const deskGapParent = "9ba46c2db5820569e985c962fbb762ff77e7404c";
const deskGapTree = "55da6c630588aaa3f705de8c09242c4e908c61e7";
const deskGapBlob = "05155b33803c00805b2c51fd29d18c041ad4be20";
const deskGapWorkerBlob = "bbe906c52ebbbf719b19103c7f808c5bde5f294c";
const selectionStep = steps.find(step => step.startsWith("Select reviewed historical main source\n"));
assert.ok(selectionStep);
assert.ok(deploy.indexOf("Select reviewed historical main source") < deploy.indexOf("Setup Python"), "reject unapproved source before running project code");
assert.match(deploy, /fetch-depth: 0/);
const shellBody = step => step.match(/        run: \|\n([\s\S]*)/)[1].split("\n").map(line => line.slice(10)).join("\n");
const selectShell = shellBody(selectionStep);
const fakeGit = `git() {
  printf '%s\\n' "$*" >> "$TRACE"
  case "$*" in
    'fetch --no-tags origin refs/heads/fix/runtime-daily-multi-release-20261030'|'fetch --no-tags origin refs/heads/fix/qrs-runtime-daily-serving-20261030'|'fetch --no-tags origin refs/heads/codex/website-account-settings-reviewed-20261029'|'fetch --no-tags origin refs/heads/codex/website-native-daily-fixed-clock-20261029'|'fetch --no-tags origin refs/heads/codex/website-integrated-candidate-20261029'|'fetch --no-tags origin refs/heads/codex/website-history-cpu-candidate-20261029'|'fetch --no-tags origin refs/heads/codex/website-incomplete-release-candidate-20261029') return 0 ;;
    'rev-parse FETCH_HEAD') printf '%s' "$FAKE_FETCH_HEAD" ;;
    'rev-parse HEAD') if [ -f "$SELECTED" ]; then printf '%s' "$FAKE_SELECTED_HEAD"; else printf '%s' "$FAKE_CONTROL_HEAD"; fi ;;
    'cat-file -e 084ba4281cfff3304cf226ce511a2fc0a6b67b08^{commit}'|'cat-file -e c1b737d6e721eb9fe71a12c613fbb49d3fa51563^{commit}'|'cat-file -e 6f9b84e6192b68bac1627337fb4e633e178fcee3^{commit}'|'cat-file -e ${approved}^{commit}'|'cat-file -e ${pr764Source}^{commit}'|'cat-file -e ${ibkrSource}^{commit}') return "$FAKE_OBJECT_EXIT" ;;
    'cat-file -e ${frontend}^{commit}') return "$FAKE_FRONTEND_OBJECT_EXIT" ;;
    'merge-base --is-ancestor 084ba4281cfff3304cf226ce511a2fc0a6b67b08 ${control}'|'merge-base --is-ancestor c1b737d6e721eb9fe71a12c613fbb49d3fa51563 ${control}'|'merge-base --is-ancestor 6f9b84e6192b68bac1627337fb4e633e178fcee3 ${control}'|'merge-base --is-ancestor ${approved} ${control}'|'merge-base --is-ancestor ${pr764Source} ${control}') return "$FAKE_ANCESTRY_EXIT" ;;
    'merge-base --is-ancestor ${integratedSource} ${cpuSource}') return "$FAKE_ANCESTRY_EXIT" ;;
    'merge-base --is-ancestor ${frontend} ${control}') return "$FAKE_FRONTEND_ANCESTRY_EXIT" ;;
    'rev-parse 084ba4281cfff3304cf226ce511a2fc0a6b67b08^{tree}'|'rev-parse c1b737d6e721eb9fe71a12c613fbb49d3fa51563^{tree}'|'rev-parse 6f9b84e6192b68bac1627337fb4e633e178fcee3^{tree}'|'rev-parse ${runtimeDailyMultiSource}^{tree}'|'rev-parse ${runtimeDailySource}^{tree}'|'rev-parse ${approved}^{tree}'|'rev-parse ${pr764Source}^{tree}'|'rev-parse ${ibkrSource}^{tree}'|'rev-parse ${integratedSource}^{tree}'|'rev-parse ${cpuSource}^{tree}'|'rev-parse ${settingsSource}^{tree}'|'rev-parse ${dailySource}^{tree}'|'rev-parse ${statusSource}^{tree}'|'rev-parse HEAD^{tree}') printf '%s' "$FAKE_TREE" ;;
    'rev-parse ${runtimeDailyMultiSource}^'|'rev-parse ${runtimeDailySource}^'|'rev-parse ${ibkrSource}^'|'rev-parse ${integratedSource}^'|'rev-parse ${settingsSource}^'|'rev-parse ${dailySource}^'|'rev-parse ${statusSource}^') printf '%s' "$FAKE_PARENT" ;;
    'rev-parse ${frontend}^{tree}') printf '%s' "$FAKE_FRONTEND_TREE" ;;
    'rev-parse 084ba4281cfff3304cf226ce511a2fc0a6b67b08:${assetPath}'|'rev-parse c1b737d6e721eb9fe71a12c613fbb49d3fa51563:${assetPath}'|'rev-parse 6f9b84e6192b68bac1627337fb4e633e178fcee3:${assetPath}'|'rev-parse ${runtimeDailyMultiSource}:${assetPath}'|'rev-parse ${runtimeDailySource}:${assetPath}'|'rev-parse ${pr764Source}:${assetPath}'|'rev-parse ${ibkrSource}:${assetPath}'|'rev-parse ${integratedSource}:${assetPath}'|'rev-parse ${cpuSource}:${assetPath}'|'rev-parse ${settingsSource}:${assetPath}'|'rev-parse ${dailySource}:${assetPath}'|'rev-parse ${statusSource}:${assetPath}') printf '%s' "$FAKE_PR764_BLOB" ;;
    'rev-parse ${frontend}:${assetPath}') printf '%s' "$FAKE_FRONTEND_BLOB" ;;
    '-c advice.detachedHead=false checkout --detach 084ba4281cfff3304cf226ce511a2fc0a6b67b08'|'-c advice.detachedHead=false checkout --detach c1b737d6e721eb9fe71a12c613fbb49d3fa51563'|'-c advice.detachedHead=false checkout --detach 6f9b84e6192b68bac1627337fb4e633e178fcee3'|'-c advice.detachedHead=false checkout --detach ${runtimeDailyMultiSource}'|'-c advice.detachedHead=false checkout --detach ${runtimeDailySource}'|'-c advice.detachedHead=false checkout --detach ${approved}'|'-c advice.detachedHead=false checkout --detach ${pr764Source}'|'-c advice.detachedHead=false checkout --detach ${ibkrSource}'|'-c advice.detachedHead=false checkout --detach ${integratedSource}'|'-c advice.detachedHead=false checkout --detach ${cpuSource}'|'-c advice.detachedHead=false checkout --detach ${statusSource}'|'-c advice.detachedHead=false checkout --detach ${settingsSource}'|'-c advice.detachedHead=false checkout --detach ${dailySource}') touch "$SELECTED" ;;
    'rev-parse 6f9b84e6192b68bac1627337fb4e633e178fcee3^@') printf '%s' "$FAKE_PARENT" ;;
    'cat-file -e ${s1Source}^{commit}') return "$FAKE_OBJECT_EXIT" ;;
    'merge-base --is-ancestor ${s1Source} ${control}') return "$FAKE_ANCESTRY_EXIT" ;;
    'merge-base --is-ancestor ${s1Source} ${s1Source}') return 0 ;;
    'rev-parse ${s1Source}^@') printf '%s' "$FAKE_PARENT" ;;
    'rev-parse ${s1Source}^{tree}') printf '%s' "$FAKE_TREE" ;;
    'rev-parse ${s1Source}:${assetPath}') printf '%s' "$FAKE_PR764_BLOB" ;;
    '-c advice.detachedHead=false checkout --detach ${s1Source}') touch "$SELECTED" ;;
    'merge-base --is-ancestor ${s1Source} ${walletSource}'|'merge-base --is-ancestor ${walletSource} ${control}') return "$FAKE_WALLET_ANCESTRY_EXIT" ;;
    'rev-parse ${walletSource}^{tree}') printf '%s' "$FAKE_WALLET_TREE" ;;
    'rev-parse ${walletSource}^:web/strategy-switch-console/worker.js') printf '%s' "$FAKE_WALLET_BASE_WORKER" ;;
    'rev-parse ${walletSource}^:tests/binance_account_facts_validation.mjs') printf '%s' "$FAKE_WALLET_BASE_TEST" ;;
    'rev-parse :web/strategy-switch-console/worker.js') if [ -f "$SELECTED.applied" ]; then printf '%s' "$FAKE_COMPOSED_WORKER"; else printf '%s' "$FAKE_BASE_WORKER"; fi ;;
    'rev-parse :tests/binance_account_facts_validation.mjs') if [ -f "$SELECTED.applied" ]; then printf '%s' "$FAKE_COMPOSED_TEST"; else printf '%s' "$FAKE_BASE_TEST"; fi ;;
    'diff ${walletSource}^ ${walletSource} -- web/strategy-switch-console/worker.js tests/binance_account_facts_validation.mjs') printf 'synthetic reviewed increment\\n' ;;
    'apply --index') cat >/dev/null; touch "$SELECTED.applied" ;;
    'diff --check --cached') return "$FAKE_DIFF_CHECK_EXIT" ;;
    'cat-file -e ${deskEntrySource}^{commit}') return "$FAKE_OBJECT_EXIT" ;;
    'merge-base --is-ancestor ${deskEntrySource} ${control}') return "$FAKE_ANCESTRY_EXIT" ;;
    'rev-parse ${deskEntrySource}^@') printf '%s' "$FAKE_PARENT" ;;
    'rev-parse ${deskEntrySource}^{tree}') printf '%s' "$FAKE_TREE" ;;
    'rev-parse ${deskEntrySource}:${assetPath}') printf '%s' "$FAKE_PR764_BLOB" ;;
    'rev-parse ${deskEntrySource}:web/strategy-switch-console/worker.js') printf '%s' "$FAKE_DESK_WORKER" ;;
    'rev-parse ${deskEntrySource}:tests/binance_account_facts_validation.mjs') printf '%s' "$FAKE_DESK_TEST" ;;
    '-c advice.detachedHead=false checkout --detach ${deskEntrySource}') touch "$SELECTED" ;;
    'cat-file -e ${deskN1Source}^{commit}') return "$FAKE_OBJECT_EXIT" ;;
    'merge-base --is-ancestor ${deskN1Source} ${control}') return "$FAKE_ANCESTRY_EXIT" ;;
    'rev-parse ${deskN1Source}^@') printf '%s' "$FAKE_PARENT" ;;
    'rev-parse ${deskN1Source}^{tree}') printf '%s' "$FAKE_TREE" ;;
    'rev-parse ${deskN1Source}:${assetPath}') printf '%s' "$FAKE_PR764_BLOB" ;;
    'rev-parse ${deskN1Source}:web/strategy-switch-console/worker.js') printf '%s' "$FAKE_N1_WORKER" ;;
    'rev-parse ${deskN1Source}:tests/binance_account_facts_validation.mjs') printf '%s' "$FAKE_N1_TEST" ;;
    '-c advice.detachedHead=false checkout --detach ${deskN1Source}') touch "$SELECTED" ;;
    'cat-file -e ${deskGapSource}^{commit}') return "$FAKE_OBJECT_EXIT" ;;
    'merge-base --is-ancestor ${deskGapSource} ${control}') return "$FAKE_ANCESTRY_EXIT" ;;
    'rev-parse ${deskGapSource}^@') printf '%s' "$FAKE_PARENT" ;;
    'rev-parse ${deskGapSource}^{tree}') printf '%s' "$FAKE_TREE" ;;
    'rev-parse ${deskGapSource}:${assetPath}') printf '%s' "$FAKE_PR764_BLOB" ;;
    'rev-parse ${deskGapSource}:web/strategy-switch-console/worker.js') printf '%s' "$FAKE_GAP_WORKER" ;;
    'rev-parse ${deskGapSource}:tests/binance_account_facts_validation.mjs') printf '%s' "$FAKE_GAP_TEST" ;;
    '-c advice.detachedHead=false checkout --detach ${deskGapSource}') touch "$SELECTED" ;;
    *) return 91 ;;
  esac
};\n`;
let sourceCases = 0;
function sourceCase(delta, expected) {
  const temp = mkdtempSync(join(tmpdir(), "console-source-guard-"));
  try {
    const trace = join(temp, "trace"), selected = join(temp, "selected");
    const env = { PATH: process.env.PATH, GITHUB_REF: "refs/heads/main", GITHUB_SHA: control,
      RELEASE_SOURCE_SHA: approved, TRACE: trace, SELECTED: selected, FAKE_CONTROL_HEAD: control,
      FAKE_SELECTED_HEAD: approved, FAKE_TREE: approvedTree, FAKE_OBJECT_EXIT: "0", FAKE_ANCESTRY_EXIT: "0",
      RELEASE_FRONTEND_ASSETS: "false", SYNC_SECRETS: "false", SYNC_STRATEGY_PROFILES: "false", SKIP_BINANCE_RECEIVER_CHECKS: "true",
      FAKE_FETCH_HEAD: integratedSource, FAKE_FRONTEND_OBJECT_EXIT: "0", FAKE_FRONTEND_ANCESTRY_EXIT: "0", FAKE_FRONTEND_TREE: frontendTree, FAKE_FRONTEND_BLOB: frontendBlob, FAKE_PARENT: approved,
      FAKE_WALLET_ANCESTRY_EXIT: "0", FAKE_WALLET_TREE: walletTree, FAKE_WALLET_BASE_WORKER: s1WorkerBlob,
      FAKE_WALLET_BASE_TEST: s1ReaderTestBlob, FAKE_BASE_WORKER: s1WorkerBlob, FAKE_BASE_TEST: s1ReaderTestBlob,
      FAKE_COMPOSED_WORKER: walletWorkerBlob, FAKE_COMPOSED_TEST: walletReaderTestBlob, FAKE_DIFF_CHECK_EXIT: "0",
      FAKE_DESK_WORKER: walletWorkerBlob, FAKE_DESK_TEST: walletReaderTestBlob,
      FAKE_N1_WORKER: deskN1WorkerBlob, FAKE_N1_TEST: walletReaderTestBlob,
      FAKE_GAP_WORKER: deskGapWorkerBlob, FAKE_GAP_TEST: walletReaderTestBlob, ...delta };
    const result = spawnSync("bash", ["-c", fakeGit + selectShell], { env, encoding: "utf8" });
    assert.equal(result.status === 0, expected, result.stderr);
    assert.ok(!result.stdout.includes("PRIVATE_SOURCE_SENTINEL") && !result.stderr.includes("PRIVATE_SOURCE_SENTINEL"));
    const calls = existsSync(trace) ? readFileSync(trace, "utf8").trim().split("\n") : [];
    sourceCases++;
    return { calls, selected: existsSync(selected), composed: existsSync(selected + ".applied") };
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
// The merged reviewed main release retains receiver checks and never syncs secrets.
const mergedSource = "c1b737d6e721eb9fe71a12c613fbb49d3fa51563";
const mergedTree = "5dcdab977ec72e32f99cd3ef4956cebff90ba107";
const mergedBlob = "b4ef57a6830011f78d0aa0270729e17d05a4d230";
const mergedEnv = { RELEASE_SOURCE_SHA: mergedSource, RELEASE_FRONTEND_ASSETS: "true",
  SKIP_BINANCE_RECEIVER_CHECKS: "false", FAKE_SELECTED_HEAD: mergedSource,
  FAKE_TREE: mergedTree, FAKE_PR764_BLOB: mergedBlob };
assert.equal(sourceCase(mergedEnv, true).selected, true);
for (const delta of [{RELEASE_FRONTEND_ASSETS:"false"}, {SYNC_SECRETS:"true"},
  {SYNC_STRATEGY_PROFILES:"true"}, {SKIP_BINANCE_RECEIVER_CHECKS:"true"},
  {GITHUB_REF:"refs/heads/other"}, {IBKR_CANDIDATE_RESUME:"verify"}, {EXTERNAL_FLOW_ENABLE:"true"}]) {
  assert.deepEqual(sourceCase({...mergedEnv,...delta}, false).calls, []);
}
for (const delta of [{FAKE_CONTROL_HEAD:"b".repeat(40)}, {FAKE_OBJECT_EXIT:"1"},
  {FAKE_ANCESTRY_EXIT:"1"}, {FAKE_TREE:"b".repeat(40)}, {FAKE_PR764_BLOB:"b".repeat(40)}]) {
  assert.equal(sourceCase({...mergedEnv,...delta}, false).selected, false);
}
assert.equal(sourceCase({...mergedEnv,FAKE_SELECTED_HEAD:"b".repeat(40)}, false).selected, true);

// The current reviewed main is the merged desk-pages source. The previous pins stay valid.
const deskSource = "dd63b3c8b73b588ce411316d904efd26f2c4f382";
const inboxSource = "084ba4281cfff3304cf226ce511a2fc0a6b67b08";
const inboxParent = "395ddd561a16d38ae0d145e5a7e9bb7b60c44ae6";
const inboxTree = "23f94567c2e8b631e8ef035bfea497acef795123";
const inboxBlob = "5287f259185ed44f3784aa6374cb00412b3c6238";
{
  const identity = spawnSync("git", ["rev-parse", `${inboxSource}^{commit}`, `${inboxSource}^`, `${inboxSource}^{tree}`, `${inboxSource}:${assetPath}`], {cwd: new URL("..", import.meta.url), encoding:"utf8"});
  assert.equal(identity.status, 0);
  assert.deepEqual(identity.stdout.trim().split("\n"), [inboxSource, inboxParent, inboxTree, inboxBlob]);
  const ancestry = spawnSync("git", ["merge-base", "--is-ancestor", inboxSource, "HEAD"], {cwd: new URL("..", import.meta.url)});
  assert.equal(ancestry.status, 0, "current reviewed main must be adopted in this checkout");
}
const inboxEnv = { RELEASE_SOURCE_SHA: inboxSource, RELEASE_FRONTEND_ASSETS: "true",
  SKIP_BINANCE_RECEIVER_CHECKS: "false", FAKE_SELECTED_HEAD: inboxSource,
  FAKE_TREE: inboxTree, FAKE_PR764_BLOB: inboxBlob };
assert.equal(sourceCase(inboxEnv, true).selected, true);
for (const delta of [{RELEASE_FRONTEND_ASSETS:"false"}, {SYNC_SECRETS:"true"},
  {SYNC_STRATEGY_PROFILES:"true"}, {SKIP_BINANCE_RECEIVER_CHECKS:"true"},
  {GITHUB_REF:"refs/heads/other"}, {IBKR_CANDIDATE_RESUME:"verify"}, {EXTERNAL_FLOW_ENABLE:"true"}]) {
  assert.deepEqual(sourceCase({...inboxEnv,...delta}, false).calls, []);
}
for (const delta of [{FAKE_CONTROL_HEAD:"b".repeat(40)}, {FAKE_OBJECT_EXIT:"1"},
  {FAKE_ANCESTRY_EXIT:"1"}, {FAKE_TREE:"b".repeat(40)}, {FAKE_PR764_BLOB:"b".repeat(40)}]) {
  assert.equal(sourceCase({...inboxEnv,...delta}, false).selected, false);
}
assert.equal(sourceCase({...inboxEnv,FAKE_SELECTED_HEAD:"b".repeat(40)}, false).selected, true);

// The newly approved console source pins its sole parent, tree and asset map.
const consoleSource = "6f9b84e6192b68bac1627337fb4e633e178fcee3";
const consoleEnv = {...mergedEnv, RELEASE_SOURCE_SHA:consoleSource,
  FAKE_SELECTED_HEAD:consoleSource, FAKE_PARENT:"49781f1be3061a27ad05afc3c675c91744ac27d2",
  FAKE_TREE:"04196ebc2293f7c146cc788948d312afdcf5cf99",
  FAKE_PR764_BLOB:"d883bc7f5a36a822c1c73e45d043a9792f4be64c"};
assert.equal(sourceCase(consoleEnv,true).selected,true);
for (const delta of [{RELEASE_FRONTEND_ASSETS:"false"},{SYNC_SECRETS:"true"},
  {SYNC_STRATEGY_PROFILES:"true"},{SKIP_BINANCE_RECEIVER_CHECKS:"true"},
  {GITHUB_REF:"refs/heads/other"},{RELEASE_SOURCE_SHA:""},
  {RELEASE_SOURCE_SHA:"c2ec433b4f59bccbc1ddf0e7747bad5b54ad6a1c"}]) {
  assert.deepEqual(sourceCase({...consoleEnv,...delta},false).calls,[]);
}
for (const delta of [{FAKE_PARENT:"b".repeat(40)},
  {FAKE_PARENT:consoleEnv.FAKE_PARENT+"\n"+"b".repeat(40)},
  {FAKE_TREE:"b".repeat(40)},{FAKE_PR764_BLOB:"b".repeat(40)},
  {FAKE_OBJECT_EXIT:"1"},{FAKE_ANCESTRY_EXIT:"1"},{FAKE_CONTROL_HEAD:"b".repeat(40)}]) {
  assert.equal(sourceCase({...consoleEnv,...delta},false).selected,false);
}
assert.equal(sourceCase({...consoleEnv,FAKE_SELECTED_HEAD:"b".repeat(40)},false).selected,true);

// S1 desk alert release source: four exact pins (source, sole parent, tree, map),
// retained receiver checks and a distinct later CONTROL commit. Prior pins stay valid.
const s1Parent = "deb6e39714c0b5d16e2b68b26c3ff35b40933aa5";
const s1Tree = "fc81143c36bbd4f733f21a1ea9a18048232adf02";
const s1Blob = "68449f66f877f39a9f23715d1ec1f2cba2963937";
const s1MapSha256 = "20583561345ec26ebeda13e431a8a2df9e2c0a2479d7dfba418f61991caca0ce";
const s1BuildId = "20fa83a0aa97324e0b7fee8de0b8fc96908374268584300c5093eb8fc9aa6982";
const repoRoot = new URL("..", import.meta.url);
{
  const identity = spawnSync("git", ["rev-parse", `${s1Source}^{commit}`, `${s1Source}^@`, `${s1Source}^{tree}`, `${s1Source}:${assetPath}`], {cwd: repoRoot, encoding:"utf8"});
  assert.equal(identity.status, 0);
  assert.deepEqual(identity.stdout.trim().split("\n"), [s1Source, s1Parent, s1Tree, s1Blob], "S1 source has exactly one parent and the frozen tree/map");
  assert.equal(spawnSync("git", ["merge-base", "--is-ancestor", s1Source, "HEAD"], {cwd: repoRoot}).status, 0, "S1 source must be adopted in this checkout");
}
// Producer and frontend ship as one generation: the S1 Worker emits the new
// source-level read_error_code and the S1 bundle's guard requires exactly that
// key set. The older map (shared by the parent and 6f9b84e) lacks the guard, so
// mixing generations is exactly what the four pins reject.
// Correction (S1-R4-01): the bare S1 tree does NOT preserve the already-published
// #1126 Binance wallet valuation reader; the SOURCE Worker predates it. The publish
// composition therefore applies exactly the reviewed #1126 Worker/test increment on
// top of the unchanged four SOURCE pins, and the overlay step requires it.
function mapGeneration(commit) {
  const text = spawnSync("git", ["show", `${commit}:${assetPath}`], {cwd: repoRoot, encoding:"utf8", maxBuffer:64*1024*1024}).stdout;
  const assets = [...text.matchAll(/"(\/v2\/assets\/[^"]+)": \{ contentType: "[^"]+", base64: "([A-Za-z0-9+/=]*)"/g)];
  const guard = assets.filter(([, , b64]) => Buffer.from(b64, "base64").toString("utf8")
    .includes("as_of,items,read_error_code,read_reason_codes,read_status")).length;
  return { text, assets: assets.length, guard, build: text.match(/^export const V2_BUILD_ID = "([0-9a-f]{64})";$/m)?.[1] };
}
function producerEmitsReadErrorCode(commit) {
  const text = spawnSync("git", ["show", `${commit}:web/strategy-switch-console/application/console_api/desk_delivery.js`], {cwd: repoRoot, encoding:"utf8"}).stdout;
  return /source: \{\n\s+read_status: readStatus,\n\s+read_error_code: /.test(text);
}
{
  const s1Map = mapGeneration(s1Source);
  assert.equal(createHash("sha256").update(s1Map.text).digest("hex"), s1MapSha256);
  assert.equal(s1Map.build, s1BuildId);
  assert.equal(s1Map.assets, 45);
  assert.equal(s1Map.guard, 1, "S1 frontend requires the S1 producer field");
  assert.equal(producerEmitsReadErrorCode(s1Source), true, "S1 Worker producer emits the field");
  const parentMap = mapGeneration(s1Parent);
  assert.equal(parentMap.guard, 0);
  assert.notEqual(parentMap.build, s1BuildId);
  assert.equal(producerEmitsReadErrorCode(s1Parent), false, "parent producer is the previous generation");
  assert.equal(spawnSync("git", ["rev-parse", `${s1Parent}:${assetPath}`], {cwd: repoRoot, encoding:"utf8"}).stdout.trim(),
    "d883bc7f5a36a822c1c73e45d043a9792f4be64c", "parent shares the previous console map");
}
const s1Env = {...mergedEnv, RELEASE_SOURCE_SHA:s1Source, FAKE_SELECTED_HEAD:s1Source,
  FAKE_PARENT:s1Parent, FAKE_TREE:s1Tree, FAKE_PR764_BLOB:s1Blob};
{
  const accepted = sourceCase(s1Env, true);
  assert.equal(accepted.selected, true);
  const ancestry = accepted.calls.indexOf(`merge-base --is-ancestor ${s1Source} ${control}`);
  const checkout = accepted.calls.indexOf(`-c advice.detachedHead=false checkout --detach ${s1Source}`);
  assert.ok(accepted.calls[0] === "rev-parse HEAD" && ancestry > 0 && checkout > ancestry, "CONTROL is read, then SOURCE ancestry, then checkout");
  for (const pin of [`rev-parse ${s1Source}^@`, `rev-parse ${s1Source}^{tree}`, `rev-parse ${s1Source}:${assetPath}`])
    assert.ok(accepted.calls.indexOf(pin) > ancestry && accepted.calls.indexOf(pin) < checkout, pin);
  assert.ok(!accepted.calls.some(call => call.startsWith("fetch")), "SOURCE comes from main history, never a branch fetch");
  assert.equal(accepted.composed, true, "S1 publish composition applies the reviewed wallet reader increment");
  const apply = accepted.calls.indexOf("apply --index");
  assert.ok(apply > checkout, "the increment is applied onto the selected SOURCE checkout");
  for (const pin of [`merge-base --is-ancestor ${s1Source} ${walletSource}`, `merge-base --is-ancestor ${walletSource} ${control}`,
    `rev-parse ${walletSource}^{tree}`, `rev-parse ${walletSource}^:web/strategy-switch-console/worker.js`])
    assert.ok(accepted.calls.indexOf(pin) > ancestry && accepted.calls.indexOf(pin) < checkout, pin);
  assert.equal(accepted.calls.lastIndexOf("rev-parse :web/strategy-switch-console/worker.js") > apply, true, "composed Worker blob is verified after apply");
}
// Wallet increment provenance is checked before checkout; composed blobs after apply.
for (const delta of [{FAKE_WALLET_ANCESTRY_EXIT:"1"},{FAKE_WALLET_TREE:"b".repeat(40)},
  {FAKE_WALLET_BASE_WORKER:"b".repeat(40)},{FAKE_WALLET_BASE_TEST:"b".repeat(40)}]) {
  const rejected = sourceCase({...s1Env,...delta},false);
  assert.equal(rejected.selected,false, JSON.stringify(delta));
  assert.equal(rejected.composed,false, JSON.stringify(delta));
}
for (const delta of [{FAKE_BASE_WORKER:"b".repeat(40)},{FAKE_BASE_TEST:"b".repeat(40)},
  {FAKE_COMPOSED_WORKER:s1WorkerBlob},{FAKE_COMPOSED_WORKER:"b".repeat(40)},{FAKE_COMPOSED_TEST:s1ReaderTestBlob},
  {FAKE_DIFF_CHECK_EXIT:"1"}]) {
  assert.equal(sourceCase({...s1Env,...delta},false).selected,true, JSON.stringify(delta));
}
// Mode, main-ref and unknown-source rejection happen before any Git call.
for (const delta of [{RELEASE_FRONTEND_ASSETS:"false"},{RELEASE_FRONTEND_ASSETS:"true\n"},{SYNC_SECRETS:"true"},
  {SYNC_STRATEGY_PROFILES:"true"},{SKIP_BINANCE_RECEIVER_CHECKS:"true"},
  {GITHUB_REF:"refs/heads/other"},{GITHUB_REF:"refs/tags/main"},{IBKR_CANDIDATE_RESUME:"verify"},{IBKR_CANDIDATE_RESUME:"activate"},
  {EXTERNAL_FLOW_ENABLE:"true"},{RELEASE_SOURCE_SHA:s1Source.toUpperCase()},{RELEASE_SOURCE_SHA:s1Source.slice(0,8)},
  {RELEASE_SOURCE_SHA:s1Source+"\n"},{RELEASE_SOURCE_SHA:s1Parent},{RELEASE_SOURCE_SHA:"b".repeat(40)}]) {
  assert.deepEqual(sourceCase({...s1Env,...delta},false).calls,[], JSON.stringify(delta));
}
// Wrong parent/tree/map/object/ancestry/CONTROL rejects before selection.
for (const delta of [{FAKE_PARENT:"b".repeat(40)},{FAKE_PARENT:""},{FAKE_PARENT:s1Parent+"\n"+"b".repeat(40)},
  {FAKE_PARENT:"49781f1be3061a27ad05afc3c675c91744ac27d2"},
  {FAKE_TREE:"b".repeat(40)},{FAKE_TREE:"04196ebc2293f7c146cc788948d312afdcf5cf99"},
  {FAKE_PR764_BLOB:"b".repeat(40)},{FAKE_PR764_BLOB:"d883bc7f5a36a822c1c73e45d043a9792f4be64c"},
  {FAKE_OBJECT_EXIT:"1"},{FAKE_ANCESTRY_EXIT:"1"},{FAKE_CONTROL_HEAD:"b".repeat(40)},
  {FAKE_CONTROL_HEAD:s1Source,GITHUB_SHA:s1Source}]) {
  assert.equal(sourceCase({...s1Env,...delta},false).selected,false, JSON.stringify(delta));
}
assert.equal(sourceCase({...s1Env,FAKE_SELECTED_HEAD:"b".repeat(40)},false).selected,true, "verify the actual selected checkout too");
// No cross-acceptance: S1 pins never validate the previous console source.
assert.equal(sourceCase({...consoleEnv,FAKE_PARENT:s1Parent,FAKE_TREE:s1Tree,FAKE_PR764_BLOB:s1Blob},false).selected,false);

// S1 Desk default-entry source: four exact pins plus the already-published #1126
// Worker/test blobs in its own tree; receiver checks retained; later distinct CONTROL.
{
  const identity = spawnSync("git", ["rev-parse", `${deskEntrySource}^{commit}`, `${deskEntrySource}^@`, `${deskEntrySource}^{tree}`,
    `${deskEntrySource}:${assetPath}`, `${deskEntrySource}:${walletPaths[1]}`, `${deskEntrySource}:${walletPaths[0]}`], {cwd: repoRoot, encoding:"utf8"});
  assert.equal(identity.status, 0);
  assert.deepEqual(identity.stdout.trim().split("\n"), [deskEntrySource, deskEntryParent, deskEntryTree, deskEntryBlob, walletWorkerBlob, walletReaderTestBlob],
    "Desk default-entry source has one parent, the frozen tree/map and the published wallet reader");
  assert.equal(spawnSync("git", ["merge-base", "--is-ancestor", deskEntrySource, "HEAD"], {cwd: repoRoot}).status, 0, "Desk default-entry source must be adopted in this checkout");
  const deskMap = mapGeneration(deskEntrySource);
  assert.equal(deskMap.assets, 45);
  assert.equal(deskMap.guard, 1, "the Desk default-entry bundle keeps the S1 desk delivery guard");
  assert.notEqual(deskMap.build, s1BuildId, "a new frontend generation");
  assert.equal(producerEmitsReadErrorCode(deskEntrySource), true, "its Worker keeps the S1 producer field");
  const entry = Buffer.from(deskMap.text.match(/"\/v2\/assets\/index-[^"]+\.js": \{ contentType: "[^"]+", base64: "([A-Za-z0-9+/=]*)"/)[1], "base64").toString("utf8");
  assert.ok(entry.includes("page") && entry.includes("workspace"), "the entry bundle carries the legacy deep-link decision");
}
const deskEntryEnv = {...mergedEnv, RELEASE_SOURCE_SHA:deskEntrySource, FAKE_SELECTED_HEAD:deskEntrySource,
  FAKE_PARENT:deskEntryParent, FAKE_TREE:deskEntryTree, FAKE_PR764_BLOB:deskEntryBlob};
{
  const accepted = sourceCase(deskEntryEnv, true);
  assert.equal(accepted.selected, true);
  assert.equal(accepted.composed, false, "nothing is composed onto the Desk default-entry source");
  const ancestry = accepted.calls.indexOf(`merge-base --is-ancestor ${deskEntrySource} ${control}`);
  const checkout = accepted.calls.indexOf(`-c advice.detachedHead=false checkout --detach ${deskEntrySource}`);
  assert.ok(accepted.calls[0] === "rev-parse HEAD" && ancestry > 0 && checkout > ancestry, "CONTROL is read, then SOURCE ancestry, then checkout");
  for (const pin of [`rev-parse ${deskEntrySource}^@`, `rev-parse ${deskEntrySource}^{tree}`, `rev-parse ${deskEntrySource}:${assetPath}`,
    `rev-parse ${deskEntrySource}:web/strategy-switch-console/worker.js`, `rev-parse ${deskEntrySource}:tests/binance_account_facts_validation.mjs`])
    assert.ok(accepted.calls.indexOf(pin) > ancestry && accepted.calls.indexOf(pin) < checkout, pin);
  assert.ok(!accepted.calls.some(call => call.startsWith("fetch") || call.startsWith("apply")), "main history only, no fetch or composition");
}
for (const delta of [{RELEASE_FRONTEND_ASSETS:"false"},{RELEASE_FRONTEND_ASSETS:"true\n"},{SYNC_SECRETS:"true"},
  {SYNC_STRATEGY_PROFILES:"true"},{SKIP_BINANCE_RECEIVER_CHECKS:"true"},
  {GITHUB_REF:"refs/heads/other"},{GITHUB_REF:"refs/tags/main"},{IBKR_CANDIDATE_RESUME:"verify"},{IBKR_CANDIDATE_RESUME:"activate"},
  {EXTERNAL_FLOW_ENABLE:"true"},{RELEASE_SOURCE_SHA:deskEntrySource.toUpperCase()},{RELEASE_SOURCE_SHA:deskEntrySource.slice(0,8)},
  {RELEASE_SOURCE_SHA:deskEntrySource+"\n"},{RELEASE_SOURCE_SHA:deskEntryParent},{RELEASE_SOURCE_SHA:"b".repeat(40)}]) {
  assert.deepEqual(sourceCase({...deskEntryEnv,...delta},false).calls,[], JSON.stringify(delta));
}
// Wrong parent/tree/map/Worker/reader test/object/ancestry/CONTROL rejects before selection;
// the bare S1 Worker (S1-R4-01) is rejected too.
for (const delta of [{FAKE_PARENT:"b".repeat(40)},{FAKE_PARENT:""},{FAKE_PARENT:deskEntryParent+"\n"+"b".repeat(40)},{FAKE_PARENT:s1Parent},
  {FAKE_TREE:"b".repeat(40)},{FAKE_TREE:s1Tree},{FAKE_PR764_BLOB:"b".repeat(40)},{FAKE_PR764_BLOB:s1Blob},
  {FAKE_DESK_WORKER:s1WorkerBlob},{FAKE_DESK_WORKER:"b".repeat(40)},{FAKE_DESK_TEST:s1ReaderTestBlob},{FAKE_DESK_TEST:""},
  {FAKE_OBJECT_EXIT:"1"},{FAKE_ANCESTRY_EXIT:"1"},{FAKE_CONTROL_HEAD:"b".repeat(40)},
  {FAKE_CONTROL_HEAD:deskEntrySource,GITHUB_SHA:deskEntrySource}]) {
  assert.equal(sourceCase({...deskEntryEnv,...delta},false).selected,false, JSON.stringify(delta));
}
assert.equal(sourceCase({...deskEntryEnv,FAKE_SELECTED_HEAD:"b".repeat(40)},false).selected,true, "verify the actual selected checkout too");
// No cross-acceptance with the S1 desk alert source.
assert.equal(sourceCase({...s1Env,FAKE_PARENT:deskEntryParent,FAKE_TREE:deskEntryTree,FAKE_PR764_BLOB:deskEntryBlob},false).selected,false);
assert.equal(sourceCase({...deskEntryEnv,FAKE_PARENT:s1Parent,FAKE_TREE:s1Tree,FAKE_PR764_BLOB:s1Blob},false).selected,false);

// S2 Desk N1 read-only source: five exact pins (parent, tree, map, Worker and the reviewed
// #1126 reader test) in its own tree; receiver checks retained; later distinct CONTROL.
{
  const identity = spawnSync("git", ["rev-parse", `${deskN1Source}^{commit}`, `${deskN1Source}^@`, `${deskN1Source}^{tree}`,
    `${deskN1Source}:${assetPath}`, `${deskN1Source}:${walletPaths[1]}`, `${deskN1Source}:${walletPaths[0]}`], {cwd: repoRoot, encoding:"utf8"});
  assert.equal(identity.status, 0);
  assert.deepEqual(identity.stdout.trim().split("\n"), [deskN1Source, deskN1Parent, deskN1Tree, deskN1Blob, deskN1WorkerBlob, walletReaderTestBlob],
    "S2 Desk N1 source has one parent, the frozen tree/map/Worker and the published reader test");
  assert.equal(spawnSync("git", ["merge-base", "--is-ancestor", deskN1Source, "HEAD"], {cwd: repoRoot}).status, 0, "S2 Desk N1 source must be adopted in this checkout");
  assert.equal(spawnSync("git", ["merge-base", "--is-ancestor", deskEntrySource, deskN1Source], {cwd: repoRoot}).status, 0, "S2 descends from the published S1 entry");
  const n1Map = mapGeneration(deskN1Source);
  assert.equal(n1Map.assets, 45);
  assert.equal(n1Map.guard, 1, "the S2 bundle keeps the S1 desk delivery guard");
  assert.notEqual(n1Map.build, mapGeneration(deskEntrySource).build, "a new frontend generation");
  assert.equal(producerEmitsReadErrorCode(deskN1Source), true, "its Worker keeps the S1 producer field");
  const decoded = [...n1Map.text.matchAll(/"\/v2\/assets\/[^"]+": \{ contentType: "[^"]+", base64: "([A-Za-z0-9+/=]*)"/g)]
    .map(([, b64]) => Buffer.from(b64, "base64").toString("utf8"));
  assert.ok(decoded.some(text => text.includes("qsl.desk.switch_strategies.v2")), "the bundle reads the N1 switch-strategies projection");
  const worker = spawnSync("git", ["show", `${deskN1Source}:web/strategy-switch-console/worker.js`], {cwd: repoRoot, encoding:"utf8", maxBuffer:64*1024*1024}).stdout;
  assert.ok(worker.includes('"/api/desk/ribbon"') && worker.includes("deskN1ReadCommand"), "its Worker serves the N1 read routes");
}
const deskN1Env = {...mergedEnv, RELEASE_SOURCE_SHA:deskN1Source, FAKE_SELECTED_HEAD:deskN1Source,
  FAKE_PARENT:deskN1Parent, FAKE_TREE:deskN1Tree, FAKE_PR764_BLOB:deskN1Blob};
{
  const accepted = sourceCase(deskN1Env, true);
  assert.equal(accepted.selected, true);
  assert.equal(accepted.composed, false, "nothing is composed onto the S2 Desk N1 source");
  const ancestry = accepted.calls.indexOf(`merge-base --is-ancestor ${deskN1Source} ${control}`);
  const checkout = accepted.calls.indexOf(`-c advice.detachedHead=false checkout --detach ${deskN1Source}`);
  assert.ok(accepted.calls[0] === "rev-parse HEAD" && ancestry > 0 && checkout > ancestry, "CONTROL is read, then SOURCE ancestry, then checkout");
  for (const pin of [`rev-parse ${deskN1Source}^@`, `rev-parse ${deskN1Source}^{tree}`, `rev-parse ${deskN1Source}:${assetPath}`,
    `rev-parse ${deskN1Source}:web/strategy-switch-console/worker.js`, `rev-parse ${deskN1Source}:tests/binance_account_facts_validation.mjs`])
    assert.ok(accepted.calls.indexOf(pin) > ancestry && accepted.calls.indexOf(pin) < checkout, pin);
  assert.ok(!accepted.calls.some(call => call.startsWith("fetch") || call.startsWith("apply")), "main history only, no fetch or composition");
}
for (const delta of [{RELEASE_FRONTEND_ASSETS:"false"},{RELEASE_FRONTEND_ASSETS:"true\n"},{SYNC_SECRETS:"true"},
  {SYNC_STRATEGY_PROFILES:"true"},{SKIP_BINANCE_RECEIVER_CHECKS:"true"},
  {GITHUB_REF:"refs/heads/other"},{GITHUB_REF:"refs/tags/main"},{IBKR_CANDIDATE_RESUME:"verify"},{IBKR_CANDIDATE_RESUME:"activate"},
  {EXTERNAL_FLOW_ENABLE:"true"},{RELEASE_SOURCE_SHA:deskN1Source.toUpperCase()},{RELEASE_SOURCE_SHA:deskN1Source.slice(0,8)},
  {RELEASE_SOURCE_SHA:deskN1Source+"\n"},{RELEASE_SOURCE_SHA:deskN1Parent},{RELEASE_SOURCE_SHA:"b".repeat(40)}]) {
  assert.deepEqual(sourceCase({...deskN1Env,...delta},false).calls,[], JSON.stringify(delta));
}
// Wrong parent/tree/map/Worker/reader test/object/ancestry/CONTROL rejects before selection;
// the published S1 entry Worker and map are rejected too.
for (const delta of [{FAKE_PARENT:"b".repeat(40)},{FAKE_PARENT:""},{FAKE_PARENT:deskN1Parent+"\n"+"b".repeat(40)},{FAKE_PARENT:deskEntryParent},
  {FAKE_TREE:"b".repeat(40)},{FAKE_TREE:deskEntryTree},{FAKE_PR764_BLOB:"b".repeat(40)},{FAKE_PR764_BLOB:deskEntryBlob},
  {FAKE_N1_WORKER:walletWorkerBlob},{FAKE_N1_WORKER:"b".repeat(40)},{FAKE_N1_TEST:s1ReaderTestBlob},{FAKE_N1_TEST:""},
  {FAKE_OBJECT_EXIT:"1"},{FAKE_ANCESTRY_EXIT:"1"},{FAKE_CONTROL_HEAD:"b".repeat(40)},
  {FAKE_CONTROL_HEAD:deskN1Source,GITHUB_SHA:deskN1Source}]) {
  assert.equal(sourceCase({...deskN1Env,...delta},false).selected,false, JSON.stringify(delta));
}
assert.equal(sourceCase({...deskN1Env,FAKE_SELECTED_HEAD:"b".repeat(40)},false).selected,true, "verify the actual selected checkout too");
// No cross-acceptance with the S1 Desk default-entry source.
assert.equal(sourceCase({...deskEntryEnv,FAKE_PARENT:deskN1Parent,FAKE_TREE:deskN1Tree,FAKE_PR764_BLOB:deskN1Blob},false).selected,false);
assert.equal(sourceCase({...deskN1Env,FAKE_PARENT:deskEntryParent,FAKE_TREE:deskEntryTree,FAKE_PR764_BLOB:deskEntryBlob},false).selected,false);

// S2 Desk gap-fill source: five exact pins (parent, tree, map, Worker and the reviewed
// #1126 reader test) in its own tree; receiver checks retained; later distinct CONTROL.
{
  const identity = spawnSync("git", ["rev-parse", `${deskGapSource}^{commit}`, `${deskGapSource}^@`, `${deskGapSource}^{tree}`,
    `${deskGapSource}:${assetPath}`, `${deskGapSource}:${walletPaths[1]}`, `${deskGapSource}:${walletPaths[0]}`], {cwd: repoRoot, encoding:"utf8"});
  assert.equal(identity.status, 0);
  assert.deepEqual(identity.stdout.trim().split("\n"), [deskGapSource, deskGapParent, deskGapTree, deskGapBlob, deskGapWorkerBlob, walletReaderTestBlob],
    "S2 Desk gap-fill source has one parent, the frozen tree/map/Worker and the published reader test");
  assert.equal(spawnSync("git", ["merge-base", "--is-ancestor", deskGapSource, "HEAD"], {cwd: repoRoot}).status, 0, "S2 Desk gap-fill source must be adopted in this checkout");
  assert.equal(spawnSync("git", ["merge-base", "--is-ancestor", deskN1Source, deskGapSource], {cwd: repoRoot}).status, 0, "it descends from the published S2 N1 source");
  const gapMap = mapGeneration(deskGapSource);
  assert.equal(gapMap.assets, mapGeneration(deskN1Source).assets, "same asset set size as the published S2 N1 bundle");
  assert.equal(gapMap.guard, 1, "the bundle keeps the S1 desk delivery guard");
  assert.notEqual(gapMap.build, mapGeneration(deskN1Source).build, "a new frontend generation");
  assert.equal(producerEmitsReadErrorCode(deskGapSource), true, "its Worker keeps the S1 producer field");
  const decoded = [...gapMap.text.matchAll(/"\/v2\/assets\/[^"]+": \{ contentType: "[^"]+", base64: "([A-Za-z0-9+/=]*)"/g)]
    .map(([, b64]) => Buffer.from(b64, "base64").toString("utf8"));
  assert.ok(decoded.some(text => text.includes("qsl.desk.switch_strategies.v2")), "the bundle reads the N1 switch-strategies projection");
  const overview = spawnSync("git", ["show", `${deskGapSource}:web/strategy-switch-console/application/desk/overview.js`], {cwd: repoRoot, encoding:"utf8", maxBuffer:64*1024*1024}).stdout;
  assert.ok(overview.includes("export function bookSparkline"), "its overview projection carries the stored sparkline read");
}
const deskGapEnv = {...mergedEnv, RELEASE_SOURCE_SHA:deskGapSource, FAKE_SELECTED_HEAD:deskGapSource,
  FAKE_PARENT:deskGapParent, FAKE_TREE:deskGapTree, FAKE_PR764_BLOB:deskGapBlob};
{
  const accepted = sourceCase(deskGapEnv, true);
  assert.equal(accepted.selected, true);
  assert.equal(accepted.composed, false, "nothing is composed onto the S2 Desk gap-fill source");
  const ancestry = accepted.calls.indexOf(`merge-base --is-ancestor ${deskGapSource} ${control}`);
  const checkout = accepted.calls.indexOf(`-c advice.detachedHead=false checkout --detach ${deskGapSource}`);
  assert.ok(accepted.calls[0] === "rev-parse HEAD" && ancestry > 0 && checkout > ancestry, "CONTROL is read, then SOURCE ancestry, then checkout");
  for (const pin of [`rev-parse ${deskGapSource}^@`, `rev-parse ${deskGapSource}^{tree}`, `rev-parse ${deskGapSource}:${assetPath}`,
    `rev-parse ${deskGapSource}:web/strategy-switch-console/worker.js`, `rev-parse ${deskGapSource}:tests/binance_account_facts_validation.mjs`])
    assert.ok(accepted.calls.indexOf(pin) > ancestry && accepted.calls.indexOf(pin) < checkout, pin);
  assert.ok(!accepted.calls.some(call => call.startsWith("fetch") || call.startsWith("apply")), "main history only, no fetch or composition");
}
for (const delta of [{RELEASE_FRONTEND_ASSETS:"false"},{RELEASE_FRONTEND_ASSETS:"true\n"},{SYNC_SECRETS:"true"},
  {SYNC_STRATEGY_PROFILES:"true"},{SKIP_BINANCE_RECEIVER_CHECKS:"true"},
  {GITHUB_REF:"refs/heads/other"},{GITHUB_REF:"refs/tags/main"},{IBKR_CANDIDATE_RESUME:"verify"},{IBKR_CANDIDATE_RESUME:"activate"},
  {EXTERNAL_FLOW_ENABLE:"true"},{RELEASE_SOURCE_SHA:deskGapSource.toUpperCase()},{RELEASE_SOURCE_SHA:deskGapSource.slice(0,8)},
  {RELEASE_SOURCE_SHA:deskGapSource+"\n"},{RELEASE_SOURCE_SHA:deskGapParent},{RELEASE_SOURCE_SHA:"b".repeat(40)}]) {
  assert.deepEqual(sourceCase({...deskGapEnv,...delta},false).calls,[], JSON.stringify(delta));
}
// Wrong parent/tree/map/Worker/reader test/object/ancestry/CONTROL rejects before selection;
// the published S2 N1 tree and map are rejected too.
for (const delta of [{FAKE_PARENT:"b".repeat(40)},{FAKE_PARENT:""},{FAKE_PARENT:deskGapParent+"\n"+"b".repeat(40)},{FAKE_PARENT:deskN1Parent},
  {FAKE_TREE:"b".repeat(40)},{FAKE_TREE:deskN1Tree},{FAKE_PR764_BLOB:"b".repeat(40)},{FAKE_PR764_BLOB:deskN1Blob},
  {FAKE_GAP_WORKER:walletWorkerBlob},{FAKE_GAP_WORKER:"b".repeat(40)},{FAKE_GAP_TEST:s1ReaderTestBlob},{FAKE_GAP_TEST:""},
  {FAKE_OBJECT_EXIT:"1"},{FAKE_ANCESTRY_EXIT:"1"},{FAKE_CONTROL_HEAD:"b".repeat(40)},
  {FAKE_CONTROL_HEAD:deskGapSource,GITHUB_SHA:deskGapSource}]) {
  assert.equal(sourceCase({...deskGapEnv,...delta},false).selected,false, JSON.stringify(delta));
}
assert.equal(sourceCase({...deskGapEnv,FAKE_SELECTED_HEAD:"b".repeat(40)},false).selected,true, "verify the actual selected checkout too");
// No cross-acceptance with the published S2 N1 source.
assert.equal(sourceCase({...deskN1Env,FAKE_PARENT:deskGapParent,FAKE_TREE:deskGapTree,FAKE_PR764_BLOB:deskGapBlob},false).selected,false);
assert.equal(sourceCase({...deskGapEnv,FAKE_PARENT:deskN1Parent,FAKE_TREE:deskN1Tree,FAKE_PR764_BLOB:deskN1Blob},false).selected,false);

const validSource = sourceCase({}, true);
assert.equal(validSource.selected, true);
assert.ok(validSource.calls.indexOf(`merge-base --is-ancestor ${approved} ${control}`) < validSource.calls.findIndex(line => line.includes("checkout --detach")));
assert.deepEqual(sourceCase({ RELEASE_SOURCE_SHA: "" }, true).calls, [], "default keeps the original checkout");
for (const source of ["main", "refs/heads/main", "2e63c3173c04b7b48871e7d75077492e172448cf", "a".repeat(40), approved.toUpperCase(), "$(printf PRIVATE_SOURCE_SENTINEL)", approved + "\n"]) {
  const rejected = sourceCase({ RELEASE_SOURCE_SHA: source }, false);
  assert.deepEqual(rejected.calls, [], "unapproved source must not reach Git");
}
for (const delta of [{ GITHUB_REF: "refs/heads/unapproved" }, { GITHUB_REF: "refs/tags/main" }]) assert.deepEqual(sourceCase(delta, false).calls, []);
for (const delta of [{ FAKE_CONTROL_HEAD: "b".repeat(40) }, { FAKE_OBJECT_EXIT: "1" }, { FAKE_ANCESTRY_EXIT: "1" }, { FAKE_TREE: "c".repeat(40) }]) {
  assert.equal(sourceCase(delta, false).selected, false, "object/control/ancestry/tree rejection precedes selection");
}
assert.equal(sourceCase({ FAKE_SELECTED_HEAD: "b".repeat(40) }, false).selected, true, "verify the actual selected checkout too");
assert.equal(sourceCase({ RELEASE_FRONTEND_ASSETS: "true" }, true).selected, true);
for (const delta of [{ RELEASE_SOURCE_SHA: "" }, { SYNC_SECRETS: "true" }, { SYNC_STRATEGY_PROFILES: "true" },
  { SKIP_BINANCE_RECEIVER_CHECKS: "false" }, { GITHUB_REF: "refs/heads/unapproved" }]) {
  assert.deepEqual(sourceCase({ RELEASE_FRONTEND_ASSETS: "true", ...delta }, false).calls, [], "invalid frontend modes reject before Git/project code");
}
assert.deepEqual(sourceCase({ RELEASE_FRONTEND_ASSETS: "true\n" }, false).calls, []);
for (const delta of [{ FAKE_FRONTEND_OBJECT_EXIT: "1" }, { FAKE_FRONTEND_ANCESTRY_EXIT: "1" },
  { FAKE_FRONTEND_TREE: "a".repeat(40) }, { FAKE_FRONTEND_BLOB: "a".repeat(40) }]) {
  assert.equal(sourceCase({ RELEASE_FRONTEND_ASSETS: "true", ...delta }, false).selected, false);
}

// #764 uses the entire pinned source, never the old frontend overlay.
const pr764Env = { RELEASE_SOURCE_SHA: pr764Source, RELEASE_FRONTEND_ASSETS: "true",
  FAKE_TREE: pr764Tree, FAKE_SELECTED_HEAD: pr764Source, FAKE_PR764_BLOB: pr764Blob };
assert.equal(sourceCase(pr764Env, true).selected, true);
for (const delta of [{RELEASE_FRONTEND_ASSETS:"false"}, {SYNC_SECRETS:"true"}, {SYNC_STRATEGY_PROFILES:"true"},
  {SKIP_BINANCE_RECEIVER_CHECKS:"false"}, {GITHUB_REF:"refs/heads/other"}]) {
  assert.deepEqual(sourceCase({...pr764Env,...delta}, false).calls, []);
}
for (const delta of [{FAKE_TREE:"a".repeat(40)}, {FAKE_PR764_BLOB:"a".repeat(40)}, {FAKE_OBJECT_EXIT:"1"},
  {FAKE_ANCESTRY_EXIT:"1"}, {FAKE_CONTROL_HEAD:"a".repeat(40)}]) {
  assert.equal(sourceCase({...pr764Env,...delta}, false).selected, false);
}
assert.equal(sourceCase({...pr764Env,FAKE_SELECTED_HEAD:approved}, false).selected, true);

const integratedEnv = { RELEASE_SOURCE_SHA: integratedSource, RELEASE_FRONTEND_ASSETS: "true",
 FAKE_TREE: "990ef5339c792ba36afc4b9c22df0d52c74d6eb7", FAKE_PARENT: ibkrSource,
 FAKE_PR764_BLOB: "3bb11bcbbf04330651a74fd355fd0c35c55a8c35", FAKE_SELECTED_HEAD: integratedSource };
assert.equal(sourceCase(integratedEnv, true).selected, true);
for (const delta of [{RELEASE_FRONTEND_ASSETS:"false"},{SYNC_SECRETS:"true"},{SYNC_STRATEGY_PROFILES:"true"},
 {SKIP_BINANCE_RECEIVER_CHECKS:"false"},{GITHUB_REF:"refs/heads/other"},{IBKR_CANDIDATE_RESUME:"verify"}])
 assert.equal(sourceCase({...integratedEnv,...delta}, false).selected, false);
for (const delta of [{FAKE_TREE:"a".repeat(40)},{FAKE_PARENT:"a".repeat(40)},
 {FAKE_PR764_BLOB:"a".repeat(40)},{FAKE_FETCH_HEAD:"a".repeat(40)},{FAKE_CONTROL_HEAD:"a".repeat(40)}])
 assert.equal(sourceCase({...integratedEnv,...delta}, false).selected, false);

const cpuEnv = {...integratedEnv, RELEASE_SOURCE_SHA:cpuSource, FAKE_FETCH_HEAD:cpuSource,
 FAKE_TREE:"fd8f06dd2c310431d30a676f596d4eeac0bda57f", FAKE_SELECTED_HEAD:cpuSource};
assert.equal(sourceCase(cpuEnv,true).selected,true);
for(const delta of [{SYNC_SECRETS:"true"},{SYNC_STRATEGY_PROFILES:"true"},{RELEASE_FRONTEND_ASSETS:"false"},
 {IBKR_CANDIDATE_RESUME:"verify"},{SKIP_BINANCE_RECEIVER_CHECKS:"false"},{GITHUB_REF:"refs/heads/other"},
 {FAKE_TREE:"a".repeat(40)},{FAKE_PR764_BLOB:"a".repeat(40)},{FAKE_FETCH_HEAD:"a".repeat(40)}, {FAKE_ANCESTRY_EXIT:"1"}])
 assert.equal(sourceCase({...cpuEnv,...delta},false).selected,false);

const statusEnv = {...cpuEnv, RELEASE_SOURCE_SHA:statusSource, FAKE_FETCH_HEAD:statusSource,
 FAKE_TREE:"57e3803c4c5a775564d47c287161b23c0ecfc1e9", FAKE_PARENT:cpuSource,
 FAKE_PR764_BLOB:"a7906c69fd5ffaf6ff0f7812ba60614a4018b2d4", FAKE_SELECTED_HEAD:statusSource};
assert.equal(sourceCase(statusEnv,true).selected,true);
for(const delta of [{SYNC_SECRETS:"true"},{SYNC_STRATEGY_PROFILES:"true"},{RELEASE_FRONTEND_ASSETS:"false"},
 {IBKR_CANDIDATE_RESUME:"verify"},{SKIP_BINANCE_RECEIVER_CHECKS:"false"},{GITHUB_REF:"refs/heads/other"},
 {FAKE_TREE:"a".repeat(40)},{FAKE_PARENT:"a".repeat(40)},{FAKE_PR764_BLOB:"a".repeat(40)}, {FAKE_FETCH_HEAD:"a".repeat(40)}])
 assert.equal(sourceCase({...statusEnv,...delta},false).selected,false);

const dailyEnv = {...statusEnv, RELEASE_SOURCE_SHA:dailySource, FAKE_FETCH_HEAD:dailySource,
 FAKE_TREE:"5084d021cce381d06c2185b4b90998f69bbe049c", FAKE_PARENT:"9ad9a396956ec7d84c9ccbb43044e80502f02e82",
 FAKE_PR764_BLOB:"3dfc5242064c99205203b5efd1ff31cacb61f046", FAKE_SELECTED_HEAD:dailySource};
assert.equal(sourceCase(dailyEnv,true).selected,true);
for(const delta of [{SYNC_SECRETS:"true"},{SYNC_STRATEGY_PROFILES:"true"},{RELEASE_FRONTEND_ASSETS:"false"},
 {IBKR_CANDIDATE_RESUME:"verify"},{SKIP_BINANCE_RECEIVER_CHECKS:"false"},{GITHUB_REF:"refs/heads/other"},
 {FAKE_TREE:"a".repeat(40)},{FAKE_PARENT:"a".repeat(40)},{FAKE_PR764_BLOB:"a".repeat(40)},{FAKE_FETCH_HEAD:"a".repeat(40)}])
 assert.equal(sourceCase({...dailyEnv,...delta},false).selected,false);

const settingsEnv = {...dailyEnv, RELEASE_SOURCE_SHA:settingsSource, FAKE_FETCH_HEAD:settingsSource,
 FAKE_TREE:"d20a164454349e82d0982f1be51cc96e40cf0a25", FAKE_PARENT:"b4567ec8b79aca13bf20652ae7c199abb4f04cd3",
 FAKE_PR764_BLOB:"43c9a39b1b01386b3fa4bf88f9c283fbad4788c6", FAKE_SELECTED_HEAD:settingsSource};
assert.equal(sourceCase(settingsEnv,true).selected,true);
for(const delta of [{SYNC_SECRETS:"true"},{SYNC_STRATEGY_PROFILES:"true"},{RELEASE_FRONTEND_ASSETS:"false"},
 {IBKR_CANDIDATE_RESUME:"verify"},{SKIP_BINANCE_RECEIVER_CHECKS:"false"},{GITHUB_REF:"refs/heads/other"},
 {FAKE_TREE:"a".repeat(40)},{FAKE_PARENT:"a".repeat(40)},{FAKE_PR764_BLOB:"a".repeat(40)},{FAKE_FETCH_HEAD:"a".repeat(40)}])
 assert.equal(sourceCase({...settingsEnv,...delta},false).selected,false);

const runtimeDailyEnv = { RELEASE_SOURCE_SHA:runtimeDailySource, RELEASE_FRONTEND_ASSETS:"true",
 FAKE_FETCH_HEAD:runtimeDailySource, FAKE_SELECTED_HEAD:runtimeDailySource,
 FAKE_TREE:"81e8f59a416c9723ee6bda2c757a0ea5716a855c", FAKE_PARENT:"9f291efe0379e5d7f04c51fa4ba8a119ee31f609",
 FAKE_PR764_BLOB:"6335674ebfcfbdc5f549ffd84ee5d85392adb302" };
assert.equal(sourceCase(runtimeDailyEnv,true).selected,true);
for (const delta of [{SYNC_SECRETS:"true"},{SYNC_STRATEGY_PROFILES:"true"},{RELEASE_FRONTEND_ASSETS:"false"},
 {SKIP_BINANCE_RECEIVER_CHECKS:"false"},{IBKR_CANDIDATE_RESUME:"verify"},{FAKE_TREE:"a".repeat(40)},
 {FAKE_PARENT:"a".repeat(40)},{FAKE_PR764_BLOB:"a".repeat(40)},{FAKE_FETCH_HEAD:"a".repeat(40)}])
 assert.equal(sourceCase({...runtimeDailyEnv,...delta},false).selected,false);

const runtimeDailyMultiEnv = {...runtimeDailyEnv,RELEASE_SOURCE_SHA:runtimeDailyMultiSource,FAKE_FETCH_HEAD:runtimeDailyMultiSource,
 FAKE_SELECTED_HEAD:runtimeDailyMultiSource,FAKE_TREE:'fc2bbd7b5c4e82d7bee1681112718661f9ccdbf2',FAKE_PARENT:'bb24192f34b24f9a5dc168f5dbf4e094c57ba4f5'};
assert.equal(sourceCase(runtimeDailyMultiEnv,true).selected,true);
for (const delta of [{SYNC_SECRETS:'true'},{SYNC_STRATEGY_PROFILES:'true'},{RELEASE_FRONTEND_ASSETS:'false'},
 {SKIP_BINANCE_RECEIVER_CHECKS:'false'},{IBKR_CANDIDATE_RESUME:'verify'},{FAKE_TREE:'a'.repeat(40)},
 {FAKE_PARENT:'a'.repeat(40)},{FAKE_PR764_BLOB:'a'.repeat(40)},{FAKE_FETCH_HEAD:'a'.repeat(40)}])
 assert.equal(sourceCase({...runtimeDailyMultiEnv,...delta},false).selected,false);

const ibkrEnv = { RELEASE_SOURCE_SHA: ibkrSource, RELEASE_FRONTEND_ASSETS: "true",
  FAKE_TREE: ibkrTree, FAKE_SELECTED_HEAD: ibkrSource, FAKE_PR764_BLOB: frontendBlob };
assert.equal(sourceCase(ibkrEnv, true).selected, true);
for (const mode of ["verify","activate"]) for (const sync of ["false","true"]) for (const profiles of ["false","true"]) for (const skip of ["false","true"]) {
 const accepted=sync==="false" && profiles==="false" && skip==="true";
 const checked=sourceCase({...ibkrEnv,IBKR_CANDIDATE_RESUME:mode,SYNC_SECRETS:sync,SYNC_STRATEGY_PROFILES:profiles,SKIP_BINANCE_RECEIVER_CHECKS:skip},accepted);
 if(!accepted)assert.deepEqual(checked.calls,[],"unsafe verify or activation settings rejected before checkout or later steps");
}
for(const source of ["",approved,pr764Source])assert.deepEqual(sourceCase({...ibkrEnv,RELEASE_SOURCE_SHA:source,IBKR_CANDIDATE_RESUME:"verify"},false).calls,[]);
assert.deepEqual(sourceCase({...ibkrEnv,IBKR_CANDIDATE_RESUME:"unexpected"},false).calls,[]);
for (const delta of [{RELEASE_FRONTEND_ASSETS:"false"}, {SYNC_SECRETS:"true"}, {SYNC_STRATEGY_PROFILES:"true"},
  {SKIP_BINANCE_RECEIVER_CHECKS:"false"}, {GITHUB_REF:"refs/heads/other"}]) {
  assert.deepEqual(sourceCase({...ibkrEnv,...delta}, false).calls, []);
}
for (const delta of [{FAKE_TREE:"a".repeat(40)}, {FAKE_PR764_BLOB:"a".repeat(40)}, {FAKE_PARENT:"a".repeat(40)},
  {FAKE_OBJECT_EXIT:"1"}, {FAKE_ANCESTRY_EXIT:"1"}, {FAKE_CONTROL_HEAD:"a".repeat(40)}]) {
  assert.equal(sourceCase({...ibkrEnv,...delta}, false).selected, false);
}
assert.equal(sourceCase({...ibkrEnv,FAKE_SELECTED_HEAD:approved}, false).selected, true);

// The superseded frontend baseline is no longer an admissible release source.
for (const delta of [
  { FAKE_FRONTEND_TREE: "a98498a60753cadc7b010f2e9d9c5a5e34f812f4" },
  { FAKE_FRONTEND_BLOB: "e5c9239bd1da99f0272464a23118c2784926d923" },
]) {
  assert.equal(sourceCase({ RELEASE_FRONTEND_ASSETS: "true", ...delta }, false).selected, false,
    "old frontend baseline must reject before selecting the backend");
}

// Execute the actual overlay shell. Only Git metadata/working-diff boundaries
// are synthetic; hash-object validates the real reviewed map bytes.
const overlayStep = steps.find(step => step.startsWith("Overlay fixed reviewed frontend assets\n"));
assert.ok(overlayStep);
assert.match(overlayStep, /^        if: inputs\.release_frontend_assets && inputs\.source_sha != '20dad166be317dd0d57e492ed06e56dfb82b7aef' && !inputs\.render_and_compare_only$/m);
assert.ok(deploy.indexOf("Build config & assets") < deploy.indexOf("Overlay fixed reviewed frontend assets"));
assert.ok(deploy.indexOf("Overlay fixed reviewed frontend assets") < deploy.indexOf("Validate fixed backend with reviewed frontend"));
assert.match(deploy, /Validate fixed backend with reviewed frontend[\s\S]*?node tests\/console_v2_assets_validation\.mjs\n          node tests\/console_v2_worker_validation\.mjs/);
const overlayShell = shellBody(overlayStep);
const frozenMap = spawnSync("git", ["show", `${frontend}:${assetPath}`], { cwd: new URL("..", import.meta.url) });
assert.equal(frozenMap.status, 0, "the approved historical frontend fixture must be available");
const reviewedMap = frozenMap.stdout;
const frozenHash = spawnSync("git", ["hash-object", "--stdin"], { input: reviewedMap, encoding: "utf8" });
assert.equal(frozenHash.status, 0);
assert.equal(frozenHash.stdout.trim(), frontendBlob, "verify the fixture against the unchanged approved blob");
const fakeOverlayGit = `git() {
  case "$*" in
    'rev-parse HEAD') printf '%s' "$FAKE_HEAD" ;;
    'rev-parse HEAD^{tree}') printf '%s' "$FAKE_TREE" ;;
    'rev-parse ${frontend}^{tree}') printf '%s' "$FAKE_FRONTEND_TREE" ;;
    'show ${frontend}:${assetPath}') cat "$FROZEN_MAP" ;;
    'show ${ibkrSource}:${assetPath}') cat "$FROZEN_MAP" ;;
    hash-object*) command git "$@" ;;
    'diff --name-only ${approved}') printf '%s' "$FAKE_DIFF" ;;
    'diff --name-only 6f9b84e6192b68bac1627337fb4e633e178fcee3'|'diff --name-only ${inboxSource}'|'diff --name-only ${mergedSource}'|'diff --name-only ${ibkrSource}'|'diff --name-only ${cpuSource}'|'diff --name-only ${settingsSource}'|'diff --name-only ${dailySource}'|'diff --name-only ${statusSource}') printf '%s' "$FAKE_DIFF" ;;
    'diff --name-only ${s1Source}') printf '%s' "$FAKE_DIFF" ;;
    'diff --cached --name-only ${s1Source}') printf '%s' "$FAKE_CACHED" ;;
    'diff --name-only ${deskEntrySource}') printf '%s' "$FAKE_DIFF" ;;
    'diff --name-only ${deskN1Source}') printf '%s' "$FAKE_DIFF" ;;
    'diff --name-only ${deskGapSource}') printf '%s' "$FAKE_DIFF" ;;
    'rev-parse :web/strategy-switch-console/worker.js') printf '%s' "$FAKE_STAGED_WORKER" ;;
    'rev-parse :tests/binance_account_facts_validation.mjs') printf '%s' "$FAKE_STAGED_TEST" ;;
    'diff --quiet') return "$FAKE_WORKTREE_EXIT" ;;
    'ls-files --others --exclude-standard') printf '%s' "$FAKE_UNTRACKED" ;;
    *) return 91 ;;
  esac
};\n`;
let overlayCases = 0;
function overlayCase(delta = {}, expected = true, bytes = reviewedMap) {
  const temp = mkdtempSync(join(tmpdir(), "console-frontend-overlay-"));
  try {
    const dest = join(temp, assetPath), frozen = join(temp, "frozen-map");
    mkdirSync(join(temp, "web/strategy-switch-console"), { recursive: true });
    writeFileSync(dest, "old synthetic map"); writeFileSync(frozen, bytes);
    const env = { PATH: process.env.PATH, GITHUB_REF: "refs/heads/main", FAKE_HEAD: approved, FAKE_TREE: approvedTree,
      FAKE_FRONTEND_TREE: frontendTree, FAKE_DIFF: assetPath, FAKE_UNTRACKED: "", FROZEN_MAP: frozen, ...delta };
    const result = spawnSync("bash", ["-c", fakeOverlayGit + overlayShell], { cwd: temp, env, encoding: "utf8" });
    assert.equal(result.status === 0, expected, result.stderr);
    if (expected) assert.deepEqual(readFileSync(dest), reviewedMap);
    overlayCases++;
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
// The merged release must preserve its own map, reject tampering and dirty output.
{
  const assetResult = spawnSync("git", ["show", `${mergedSource}:${assetPath}`], {maxBuffer:16*1024*1024});
  assert.equal(assetResult.status, 0);
  const asset = assetResult.stdout;
  assert.equal(spawnSync("git", ["hash-object", "--stdin"], {input:asset,encoding:"utf8",maxBuffer:16*1024*1024}).stdout.trim(), mergedBlob);
  const temp = mkdtempSync(join(tmpdir(), "console-merged-overlay-"));
  try {
    const dest = join(temp, assetPath);
    mkdirSync(join(temp, "web/strategy-switch-console"), {recursive:true});
    const env = {PATH:process.env.PATH, GITHUB_REF:"refs/heads/main", FAKE_HEAD:mergedSource,
      FAKE_TREE:mergedTree, FAKE_DIFF:"", FAKE_UNTRACKED:""};
    for (const delta of [{}, {FAKE_DIFF:"fake-file"}, {FAKE_UNTRACKED:"fake-file"},
      {FAKE_TREE:"a".repeat(40)}, {GITHUB_REF:"refs/heads/other"}]) {
      writeFileSync(dest, asset);
      const result = spawnSync("bash", ["-c", fakeOverlayGit + overlayShell], {cwd:temp,env:{...env,...delta}});
      assert.equal(result.status === 0, Object.keys(delta).length === 0);
      assert.deepEqual(readFileSync(dest), asset, "never overlay an older asset");
    }
    writeFileSync(dest, "fake modified asset");
    assert.notEqual(spawnSync("bash", ["-c", fakeOverlayGit + overlayShell], {cwd:temp,env}).status, 0);
  } finally {rmSync(temp, {recursive:true,force:true});}
}
// The current reviewed main must preserve its own map and reject tampering.
{
  const assetResult = spawnSync("git", ["show", `${inboxSource}:${assetPath}`], {maxBuffer:16*1024*1024});
  assert.equal(assetResult.status, 0);
  const asset = assetResult.stdout;
  assert.equal(spawnSync("git", ["hash-object", "--stdin"], {input:asset,encoding:"utf8",maxBuffer:16*1024*1024}).stdout.trim(), inboxBlob);
  const temp = mkdtempSync(join(tmpdir(), "console-inbox-overlay-"));
  try {
    const dest = join(temp, assetPath);
    mkdirSync(join(temp, "web/strategy-switch-console"), {recursive:true});
    const env = {PATH:process.env.PATH, GITHUB_REF:"refs/heads/main", FAKE_HEAD:inboxSource,
      FAKE_TREE:inboxTree, FAKE_DIFF:"", FAKE_UNTRACKED:""};
    for (const delta of [{}, {FAKE_DIFF:"fake-file"}, {FAKE_UNTRACKED:"fake-file"},
      {FAKE_TREE:"a".repeat(40)}, {GITHUB_REF:"refs/heads/other"}]) {
      writeFileSync(dest, asset);
      const result = spawnSync("bash", ["-c", fakeOverlayGit + overlayShell], {cwd:temp,env:{...env,...delta}});
      assert.equal(result.status === 0, Object.keys(delta).length === 0);
      assert.deepEqual(readFileSync(dest), asset, "never overlay an older asset");
    }
    writeFileSync(dest, "fake modified asset");
    assert.notEqual(spawnSync("bash", ["-c", fakeOverlayGit + overlayShell], {cwd:temp,env}).status, 0);
  } finally {rmSync(temp, {recursive:true,force:true});}
}
// The current reviewed main must preserve its own map and reject tampering.
{
  const consoleSource = "6f9b84e6192b68bac1627337fb4e633e178fcee3";
  const consoleTree = "04196ebc2293f7c146cc788948d312afdcf5cf99";
  const consoleBlob = "d883bc7f5a36a822c1c73e45d043a9792f4be64c";
  const assetResult = spawnSync("git", ["show", `${consoleSource}:${assetPath}`], {maxBuffer:16*1024*1024});
  assert.equal(assetResult.status, 0);
  const asset = assetResult.stdout;
  assert.equal(spawnSync("git", ["hash-object", "--stdin"], {input:asset,encoding:"utf8",maxBuffer:16*1024*1024}).stdout.trim(), consoleBlob);
  const temp = mkdtempSync(join(tmpdir(), "console-source-overlay-"));
  try {
    const dest = join(temp, assetPath);
    mkdirSync(join(temp, "web/strategy-switch-console"), {recursive:true});
    const env = {PATH:process.env.PATH, GITHUB_REF:"refs/heads/main", FAKE_HEAD:consoleSource,
      FAKE_TREE:consoleTree, FAKE_DIFF:"", FAKE_UNTRACKED:""};
    for (const delta of [{}, {FAKE_DIFF:"fake-file"}, {FAKE_UNTRACKED:"fake-file"},
      {FAKE_TREE:"a".repeat(40)}, {GITHUB_REF:"refs/heads/other"}]) {
      writeFileSync(dest, asset);
      const result = spawnSync("bash", ["-c", fakeOverlayGit + overlayShell], {cwd:temp,env:{...env,...delta}});
      assert.equal(result.status === 0, Object.keys(delta).length === 0, "console source overlay must validate exact pins");
      overlayCases++;
      assert.deepEqual(readFileSync(dest), asset, "never overlay an older asset");
    }
    writeFileSync(dest, "fake modified asset");
    assert.notEqual(spawnSync("bash", ["-c", fakeOverlayGit + overlayShell], {cwd:temp,env}).status, 0);
    overlayCases++;
  } finally {rmSync(temp, {recursive:true,force:true});}
}
// The S1 source must keep its own matched map and reject tampering, dirty output,
// an older map generation, or a head that was not selected for this source.
{
  const asset = spawnSync("git", ["show", `${s1Source}:${assetPath}`], {cwd: repoRoot, maxBuffer:64*1024*1024}).stdout;
  assert.equal(spawnSync("git", ["hash-object", "--stdin"], {input:asset,encoding:"utf8",maxBuffer:64*1024*1024}).stdout.trim(), s1Blob);
  const olderAsset = spawnSync("git", ["show", `${s1Parent}:${assetPath}`], {cwd: repoRoot, maxBuffer:64*1024*1024}).stdout;
  const temp = mkdtempSync(join(tmpdir(), "console-s1-overlay-"));
  try {
    const dest = join(temp, assetPath);
    mkdirSync(join(temp, "web/strategy-switch-console"), {recursive:true});
    const env = {PATH:process.env.PATH, GITHUB_REF:"refs/heads/main", RELEASE_SOURCE_SHA:s1Source, FAKE_HEAD:s1Source,
      FAKE_TREE:s1Tree, FAKE_DIFF:"", FAKE_UNTRACKED:"", FAKE_CACHED:walletPaths.join("\n"),
      FAKE_STAGED_WORKER:walletWorkerBlob, FAKE_STAGED_TEST:walletReaderTestBlob, FAKE_WORKTREE_EXIT:"0"};
    // S1-R4-01: the bare SOURCE (no staged reader increment) is exactly the defective
    // earlier composition and must stop, as must any other staged or unstaged delta.
    for (const delta of [{}, {FAKE_CACHED:""}, {FAKE_CACHED:walletPaths[1]}, {FAKE_CACHED:walletPaths.join("\n")+"\nfake-file"},
      {FAKE_CACHED:"web/strategy-switch-console/application/console_api/desk_delivery.js"},
      {FAKE_STAGED_WORKER:s1WorkerBlob}, {FAKE_STAGED_WORKER:"b".repeat(40)}, {FAKE_STAGED_TEST:s1ReaderTestBlob},
      {FAKE_WORKTREE_EXIT:"1"},
      {FAKE_UNTRACKED:"fake-file"}, {FAKE_TREE:"a".repeat(40)}, {FAKE_TREE:"04196ebc2293f7c146cc788948d312afdcf5cf99"},
      {GITHUB_REF:"refs/heads/other"}, {RELEASE_SOURCE_SHA:""}, {RELEASE_SOURCE_SHA:"6f9b84e6192b68bac1627337fb4e633e178fcee3"}]) {
      writeFileSync(dest, asset);
      const result = spawnSync("bash", ["-c", fakeOverlayGit + overlayShell], {cwd:temp,env:{...env,...delta}});
      assert.equal(result.status === 0, Object.keys(delta).length === 0, `S1 overlay must validate exact pins: ${JSON.stringify(delta)}`);
      overlayCases++;
      assert.deepEqual(readFileSync(dest), asset, "never overlay an older asset");
    }
    for (const bytes of [olderAsset, Buffer.from("fake modified asset")]) {
      writeFileSync(dest, bytes);
      assert.notEqual(spawnSync("bash", ["-c", fakeOverlayGit + overlayShell], {cwd:temp,env}).status, 0, "a mismatched frontend generation must stop");
      overlayCases++;
    }
  } finally {rmSync(temp, {recursive:true,force:true});}
}
// The Desk default-entry source ships its own tree and map unchanged: any staged,
// unstaged or untracked delta, an older map, or a head not selected for it must stop.
{
  const asset = spawnSync("git", ["show", `${deskEntrySource}:${assetPath}`], {cwd: repoRoot, maxBuffer:64*1024*1024}).stdout;
  assert.equal(spawnSync("git", ["hash-object", "--stdin"], {input:asset,encoding:"utf8",maxBuffer:64*1024*1024}).stdout.trim(), deskEntryBlob);
  const s1Asset = spawnSync("git", ["show", `${s1Source}:${assetPath}`], {cwd: repoRoot, maxBuffer:64*1024*1024}).stdout;
  const temp = mkdtempSync(join(tmpdir(), "console-desk-entry-overlay-"));
  try {
    const dest = join(temp, assetPath);
    mkdirSync(join(temp, "web/strategy-switch-console"), {recursive:true});
    const env = {PATH:process.env.PATH, GITHUB_REF:"refs/heads/main", RELEASE_SOURCE_SHA:deskEntrySource, FAKE_HEAD:deskEntrySource,
      FAKE_TREE:deskEntryTree, FAKE_DIFF:"", FAKE_UNTRACKED:""};
    for (const delta of [{}, {FAKE_DIFF:"fake-file"}, {FAKE_DIFF:walletPaths[1]}, {FAKE_UNTRACKED:"fake-file"},
      {FAKE_TREE:"a".repeat(40)}, {FAKE_TREE:s1Tree}, {GITHUB_REF:"refs/heads/other"}, {RELEASE_SOURCE_SHA:""},
      {RELEASE_SOURCE_SHA:s1Source}, {RELEASE_SOURCE_SHA:"866388696a6bad7d1b88a76a3ab5957c7958b3bf"}]) {
      writeFileSync(dest, asset);
      const result = spawnSync("bash", ["-c", fakeOverlayGit + overlayShell], {cwd:temp,env:{...env,...delta}});
      assert.equal(result.status === 0, Object.keys(delta).length === 0, `Desk default-entry overlay must validate exact pins: ${JSON.stringify(delta)}`);
      overlayCases++;
      assert.deepEqual(readFileSync(dest), asset, "never overlay an older asset");
    }
    for (const bytes of [s1Asset, Buffer.from("fake modified asset")]) {
      writeFileSync(dest, bytes);
      assert.notEqual(spawnSync("bash", ["-c", fakeOverlayGit + overlayShell], {cwd:temp,env}).status, 0, "a mismatched frontend generation must stop");
      overlayCases++;
    }
  } finally {rmSync(temp, {recursive:true,force:true});}
}
// The S2 Desk N1 source ships its own tree and map unchanged: any staged, unstaged or
// untracked delta, the previous (S1 entry) map, or a head not selected for it must stop.
{
  const asset = spawnSync("git", ["show", `${deskN1Source}:${assetPath}`], {cwd: repoRoot, maxBuffer:64*1024*1024}).stdout;
  assert.equal(spawnSync("git", ["hash-object", "--stdin"], {input:asset,encoding:"utf8",maxBuffer:64*1024*1024}).stdout.trim(), deskN1Blob);
  const entryAsset = spawnSync("git", ["show", `${deskEntrySource}:${assetPath}`], {cwd: repoRoot, maxBuffer:64*1024*1024}).stdout;
  const temp = mkdtempSync(join(tmpdir(), "console-desk-n1-overlay-"));
  try {
    const dest = join(temp, assetPath);
    mkdirSync(join(temp, "web/strategy-switch-console"), {recursive:true});
    const env = {PATH:process.env.PATH, GITHUB_REF:"refs/heads/main", RELEASE_SOURCE_SHA:deskN1Source, FAKE_HEAD:deskN1Source,
      FAKE_TREE:deskN1Tree, FAKE_DIFF:"", FAKE_UNTRACKED:""};
    for (const delta of [{}, {FAKE_DIFF:"fake-file"}, {FAKE_DIFF:walletPaths[1]}, {FAKE_UNTRACKED:"fake-file"},
      {FAKE_TREE:"a".repeat(40)}, {FAKE_TREE:deskEntryTree}, {GITHUB_REF:"refs/heads/other"}, {RELEASE_SOURCE_SHA:""},
      {RELEASE_SOURCE_SHA:deskEntrySource}, {RELEASE_SOURCE_SHA:s1Source}]) {
      writeFileSync(dest, asset);
      const result = spawnSync("bash", ["-c", fakeOverlayGit + overlayShell], {cwd:temp,env:{...env,...delta}});
      assert.equal(result.status === 0, Object.keys(delta).length === 0, `S2 Desk N1 overlay must validate exact pins: ${JSON.stringify(delta)}`);
      overlayCases++;
      assert.deepEqual(readFileSync(dest), asset, "never overlay an older asset");
    }
    for (const bytes of [entryAsset, Buffer.from("fake modified asset")]) {
      writeFileSync(dest, bytes);
      assert.notEqual(spawnSync("bash", ["-c", fakeOverlayGit + overlayShell], {cwd:temp,env}).status, 0, "a mismatched frontend generation must stop");
      overlayCases++;
    }
  } finally {rmSync(temp, {recursive:true,force:true});}
}
// The S2 Desk gap-fill source ships its own tree and map unchanged: any staged, unstaged or
// untracked delta, the previous (S2 N1) map, or a head not selected for it must stop.
{
  const asset = spawnSync("git", ["show", `${deskGapSource}:${assetPath}`], {cwd: repoRoot, maxBuffer:64*1024*1024}).stdout;
  assert.equal(spawnSync("git", ["hash-object", "--stdin"], {input:asset,encoding:"utf8",maxBuffer:64*1024*1024}).stdout.trim(), deskGapBlob);
  const n1Asset = spawnSync("git", ["show", `${deskN1Source}:${assetPath}`], {cwd: repoRoot, maxBuffer:64*1024*1024}).stdout;
  const temp = mkdtempSync(join(tmpdir(), "console-desk-gap-overlay-"));
  try {
    const dest = join(temp, assetPath);
    mkdirSync(join(temp, "web/strategy-switch-console"), {recursive:true});
    const env = {PATH:process.env.PATH, GITHUB_REF:"refs/heads/main", RELEASE_SOURCE_SHA:deskGapSource, FAKE_HEAD:deskGapSource,
      FAKE_TREE:deskGapTree, FAKE_DIFF:"", FAKE_UNTRACKED:""};
    for (const delta of [{}, {FAKE_DIFF:"fake-file"}, {FAKE_DIFF:walletPaths[1]}, {FAKE_UNTRACKED:"fake-file"},
      {FAKE_TREE:"a".repeat(40)}, {FAKE_TREE:deskN1Tree}, {GITHUB_REF:"refs/heads/other"}, {RELEASE_SOURCE_SHA:""},
      {RELEASE_SOURCE_SHA:deskN1Source}, {RELEASE_SOURCE_SHA:deskEntrySource}]) {
      writeFileSync(dest, asset);
      const result = spawnSync("bash", ["-c", fakeOverlayGit + overlayShell], {cwd:temp,env:{...env,...delta}});
      assert.equal(result.status === 0, Object.keys(delta).length === 0, `S2 Desk gap-fill overlay must validate exact pins: ${JSON.stringify(delta)}`);
      overlayCases++;
      assert.deepEqual(readFileSync(dest), asset, "never overlay an older asset");
    }
    for (const bytes of [n1Asset, Buffer.from("fake modified asset")]) {
      writeFileSync(dest, bytes);
      assert.notEqual(spawnSync("bash", ["-c", fakeOverlayGit + overlayShell], {cwd:temp,env}).status, 0, "a mismatched frontend generation must stop");
      overlayCases++;
    }
  } finally {rmSync(temp, {recursive:true,force:true});}
}
// S1-R4-01 regression on the actual composition: run the real selection and overlay
// shells with real Git in a shared clone of this checkout, then execute the composed
// Worker's digest reader, including the legacy (no include_valuation) response shape.
{
  const run = (cwd, args) => spawnSync("git", args, {cwd, encoding:"utf8", maxBuffer:64*1024*1024});
  const out = (cwd, ...args) => { const r = run(cwd, args); assert.equal(r.status, 0, `git ${args.join(" ")}`); return r.stdout.trim(); };
  const commonDir = out(fileURLToPath(repoRoot), "rev-parse", "--path-format=absolute", "--git-common-dir");
  const controlHead = out(fileURLToPath(repoRoot), "rev-parse", "HEAD");
  const temp = mkdtempSync(join(tmpdir(), "console-s1-composition-"));
  try {
    const clone = join(temp, "repo");
    assert.equal(spawnSync("git", ["clone", "--quiet", "--shared", "--no-checkout", commonDir, clone]).status, 0);
    const reset = commit => out(clone, "-c", "advice.detachedHead=false", "checkout", "--quiet", "--force", "--detach", commit);
    const gitEnv = {PATH:process.env.PATH, HOME:temp, GIT_CONFIG_NOSYSTEM:"1"};
    const selectEnv = {...gitEnv, GITHUB_REF:"refs/heads/main", GITHUB_SHA:controlHead, RELEASE_SOURCE_SHA:s1Source,
      RELEASE_FRONTEND_ASSETS:"true", SYNC_SECRETS:"false", SYNC_STRATEGY_PROFILES:"false",
      SKIP_BINANCE_RECEIVER_CHECKS:"false", IBKR_CANDIDATE_RESUME:"off", EXTERNAL_FLOW_ENABLE:"false"};
    const overlayEnv = {...gitEnv, GITHUB_REF:"refs/heads/main", RELEASE_SOURCE_SHA:s1Source};
    const select = () => spawnSync("bash", ["-c", selectShell], {cwd:clone, env:selectEnv, encoding:"utf8"});
    const overlay = () => spawnSync("bash", ["-c", overlayShell], {cwd:clone, env:overlayEnv, encoding:"utf8"});
    const workerPath = join(clone, "web/strategy-switch-console/worker.js");

    // Fail-before: the earlier S1 composition published the bare SOURCE Worker.
    reset(s1Source);
    assert.doesNotMatch(readFileSync(workerPath, "utf8"), /include_valuation/, "bare SOURCE Worker lacks the published reader");
    assert.notEqual(overlay().status, 0, "bare SOURCE Worker without the reviewed reader must not publish");

    reset(controlHead);
    const selected = select();
    assert.equal(selected.status, 0, selected.stderr);
    assert.equal(out(clone, "rev-parse", "HEAD"), s1Source);
    assert.equal(out(clone, "rev-parse", "HEAD^{tree}"), s1Tree, "the four SOURCE pins are never rewritten");
    assert.equal(out(clone, "rev-parse", "HEAD^@"), s1Parent);
    assert.equal(out(clone, "hash-object", assetPath), s1Blob, "frontend map stays the S1 generation");
    assert.deepEqual(out(clone, "diff", "--cached", "--name-only", s1Source).split("\n"), walletPaths);
    assert.equal(out(clone, "rev-parse", ":web/strategy-switch-console/worker.js"), walletWorkerBlob);
    assert.equal(out(clone, "rev-parse", ":tests/binance_account_facts_validation.mjs"), walletReaderTestBlob);
    assert.equal(out(clone, "rev-parse", `${walletSource}:web/strategy-switch-console/worker.js`), walletWorkerBlob,
      "composed Worker is byte-identical to the reviewed #1126 Worker");
    assert.equal(out(clone, "hash-object", "web/strategy-switch-console/worker.js"), walletWorkerBlob);
    assert.equal(producerEmitsReadErrorCode(s1Source), true, "S1 desk producer is retained in the composition");
    const composedWorker = readFileSync(workerPath, "utf8");
    assert.match(composedWorker, /url\.searchParams\.get\("include_valuation"\) === "1" && valuation\?\.status === "available"/);
    assert.match(composedWorker, /holdings: report\.assets\.map\(\(\{ asset, quantity \}\) => \(\{ asset, quantity \}\)\), \.\.\.wallet \}\);/);
    assert.match(readFileSync(join(clone, "tests/binance_account_facts_validation.mjs"), "utf8"),
      /'older digest readers retain the original response shape'/, "composed reader test asserts the legacy shape");
    const accepted = overlay();
    assert.equal(accepted.status, 0, accepted.stderr);

    // Execute the composed reader (Miniflare, as the release build step does).
    const modules = fileURLToPath(new URL("../web/strategy-switch-console/node_modules", import.meta.url));
    if (existsSync(join(modules, "miniflare"))) {
      const link = join(clone, "web/strategy-switch-console/node_modules");
      symlinkSync(modules, link, "dir");
      try {
        const reader = spawnSync(process.execPath, ["tests/binance_account_facts_validation.mjs"],
          {cwd:clone, env:{...process.env}, encoding:"utf8", maxBuffer:64*1024*1024});
        assert.equal(reader.status, 0, `composed S1 Binance reader must pass: ${reader.stderr.slice(-2000)}`);
      } finally { rmSync(link, {force:true}); }
    } else {
      assert.ok(!process.env.CI, "CI must execute the composed S1 Binance reader");
      console.log("composed S1 reader execution skipped locally: Worker test runtime not installed");
    }

    // Any further Worker change, staged or unstaged, stops the publish composition.
    writeFileSync(workerPath, composedWorker + "\n// synthetic extra change\n");
    assert.notEqual(overlay().status, 0, "unstaged Worker delta must stop");
    out(clone, "add", "web/strategy-switch-console/worker.js");
    assert.notEqual(overlay().status, 0, "staged extra Worker delta must stop");
    reset(controlHead);
    assert.equal(select().status, 0);
    writeFileSync(join(clone, "web/strategy-switch-console/extra.js"), "export {};\n");
    out(clone, "add", "web/strategy-switch-console/extra.js");
    assert.notEqual(overlay().status, 0, "extra staged path must stop");
  } finally { rmSync(temp, {recursive:true, force:true}); }
}
// The CPU candidate carries its own exact generated map, never the older overlay.
{
  const fixedAsset = spawnSync("git", ["show", `${cpuSource}:${assetPath}`], { cwd: new URL("..", import.meta.url) });
  assert.equal(fixedAsset.status, 0, "the CPU candidate asset fixture must be available");
  const asset = fixedAsset.stdout;
  const assetHash = spawnSync("git", ["hash-object", "--stdin"], {input:asset,encoding:"utf8"});
  assert.equal(assetHash.stdout.trim(), "3bb11bcbbf04330651a74fd355fd0c35c55a8c35");
  const temp = mkdtempSync(join(tmpdir(), "console-cpu-overlay-"));
  try {
    const dest=join(temp,assetPath); mkdirSync(join(temp,"web/strategy-switch-console"),{recursive:true});
    writeFileSync(dest,asset);
    const env={PATH:process.env.PATH,GITHUB_REF:"refs/heads/main",FAKE_HEAD:cpuSource,FAKE_DIFF:"",FAKE_UNTRACKED:""};
    assert.equal(spawnSync("bash",["-c",fakeOverlayGit+overlayShell],{cwd:temp,env}).status,0);
    writeFileSync(dest,"synthetic wrong asset");
    assert.notEqual(spawnSync("bash",["-c",fakeOverlayGit+overlayShell],{cwd:temp,env}).status,0);
  } finally {rmSync(temp,{recursive:true,force:true});}
}
// Exact new asset and mismatch are both checked before publishing.
{
  const fixedAsset = spawnSync("git", ["show", `${statusSource}:${assetPath}`], { cwd: new URL("..", import.meta.url) });
  assert.equal(fixedAsset.status, 0, "the status candidate asset fixture must be available");
  const asset = fixedAsset.stdout;
  assert.equal(spawnSync("git",["hash-object","--stdin"],{input:asset,encoding:"utf8"}).stdout.trim(),"a7906c69fd5ffaf6ff0f7812ba60614a4018b2d4");
  const temp=mkdtempSync(join(tmpdir(),"console-status-overlay-"));
  try {
    const dest=join(temp,assetPath);mkdirSync(join(temp,"web/strategy-switch-console"),{recursive:true});writeFileSync(dest,asset);
    const env={PATH:process.env.PATH,GITHUB_REF:"refs/heads/main",FAKE_HEAD:statusSource,FAKE_DIFF:"",FAKE_UNTRACKED:""};
    assert.equal(spawnSync("bash",["-c",fakeOverlayGit+overlayShell],{cwd:temp,env}).status,0);
    writeFileSync(dest,"synthetic wrong asset");
    assert.notEqual(spawnSync("bash",["-c",fakeOverlayGit+overlayShell],{cwd:temp,env}).status,0);
  } finally {rmSync(temp,{recursive:true,force:true});}
}
{
  const fixedAsset = spawnSync("git", ["show", `${dailySource}:${assetPath}`], { cwd: new URL("..", import.meta.url) });
  assert.equal(fixedAsset.status, 0);
  const asset = fixedAsset.stdout;
  assert.equal(spawnSync("git",["hash-object","--stdin"],{input:asset,encoding:"utf8"}).stdout.trim(),"3dfc5242064c99205203b5efd1ff31cacb61f046");
  const temp=mkdtempSync(join(tmpdir(),"console-daily-overlay-"));
  try {
    const dest=join(temp,assetPath);mkdirSync(join(temp,"web/strategy-switch-console"),{recursive:true});writeFileSync(dest,asset);
    const env={PATH:process.env.PATH,GITHUB_REF:"refs/heads/main",FAKE_HEAD:dailySource,FAKE_DIFF:"",FAKE_UNTRACKED:""};
    assert.equal(spawnSync("bash",["-c",fakeOverlayGit+overlayShell],{cwd:temp,env}).status,0);
    writeFileSync(dest,"synthetic wrong asset");
    assert.notEqual(spawnSync("bash",["-c",fakeOverlayGit+overlayShell],{cwd:temp,env}).status,0);
  } finally {rmSync(temp,{recursive:true,force:true});}
}
{
 const result=spawnSync("git",["show",`${settingsSource}:${assetPath}`],{cwd:new URL("..",import.meta.url)});
 assert.equal(result.status,0);
 const asset=result.stdout;
 assert.equal(spawnSync("git",["hash-object","--stdin"],{input:asset,encoding:"utf8"}).stdout.trim(),"43c9a39b1b01386b3fa4bf88f9c283fbad4788c6");
 const temp=mkdtempSync(join(tmpdir(),"console-settings-overlay-"));
 try {const dest=join(temp,assetPath);mkdirSync(join(temp,"web/strategy-switch-console"),{recursive:true});writeFileSync(dest,asset);
 const env={PATH:process.env.PATH,GITHUB_REF:"refs/heads/main",FAKE_HEAD:settingsSource,FAKE_DIFF:"",FAKE_UNTRACKED:""};
 assert.equal(spawnSync("bash",["-c",fakeOverlayGit+overlayShell],{cwd:temp,env}).status,0);
 writeFileSync(dest,"wrong");assert.notEqual(spawnSync("bash",["-c",fakeOverlayGit+overlayShell],{cwd:temp,env}).status,0);
 } finally {rmSync(temp,{recursive:true,force:true});}
}
overlayCase();
for (const delta of [{ GITHUB_REF: "refs/heads/unapproved" }, { FAKE_HEAD: frontend }, { FAKE_TREE: frontendTree },
  { FAKE_FRONTEND_TREE: approvedTree },
  { FAKE_FRONTEND_TREE: "a98498a60753cadc7b010f2e9d9c5a5e34f812f4" },
  { FAKE_DIFF: assetPath + "\nweb/strategy-switch-console/worker.js" },
  { FAKE_DIFF: assetPath + "\nplatform-config.json" },
  { FAKE_DIFF: assetPath + "\nweb/strategy-switch-console/wrangler.toml" },
  { FAKE_DIFF: "" }, { FAKE_UNTRACKED: "unreviewed-runtime.js" }]) overlayCase(delta, false);
overlayCase({}, false, Buffer.concat([reviewedMap, Buffer.from("\n// corrupt synthetic input")]));
const ibkrOverlay = { FAKE_HEAD:ibkrSource, FAKE_TREE:ibkrTree, FAKE_DIFF:"" };
overlayCase(ibkrOverlay);
for (const delta of [{GITHUB_REF:"refs/heads/other"}, {FAKE_TREE:approvedTree},
  {FAKE_DIFF:assetPath}, {FAKE_UNTRACKED:"unreviewed-runtime.js"}]) overlayCase({...ibkrOverlay,...delta},false);
overlayCase(ibkrOverlay,false,Buffer.concat([reviewedMap,Buffer.from("\n// corrupt synthetic input")]));
const currentMap = readFileSync(new URL("../" + assetPath, import.meta.url));
if (!currentMap.equals(reviewedMap)) overlayCase({}, false, currentMap);

// Render both modes with synthetic inputs. Only [vars] may differ.
const prepareStep = steps.find(step => step.startsWith("Prepare Wrangler config\n"));
const preparePython = prepareStep.match(/python3 - <<'PY'\n([\s\S]*?)\n          PY/)[1].split("\n").map(line => line.slice(10)).join("\n");
const exampleConfig = readFileSync(new URL("../web/strategy-switch-console/wrangler.toml.example", import.meta.url), "utf8");
let configCases = 0;
const renderedConfigs = [];
for (const frontendMode of ["false", "true"]) {
  const temp = mkdtempSync(join(tmpdir(), "console-frontend-config-"));
  try {
    writeFileSync(join(temp, "wrangler.toml.example"), exampleConfig);
    const result = spawnSync("python3", ["-c", preparePython], { env: { PATH: process.env.PATH,
      WORKER_DIR: temp, RELEASE_FRONTEND_ASSETS: frontendMode, STRATEGY_SWITCH_CONFIG_KV_NAMESPACE_ID: "a".repeat(32),
      ACCOUNT_FACTS_READ_MODEL_ENABLED: "true", ACCOUNT_FACTS_SYNC_TOKEN: "SYNTHETIC_CONFIG_SENTINEL", RUNTIME_DAILY_READ_MODEL_ENABLED: "false" }, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const text = readFileSync(join(temp, "wrangler.toml"), "utf8");
    const parsed = spawnSync("python3", ["-c", "import json,sys,tomllib;print(json.dumps(tomllib.loads(sys.stdin.read())))"], { input: text, encoding: "utf8" });
    assert.equal(parsed.status, 0, parsed.stderr);
    const rendered = JSON.parse(parsed.stdout);
    assert.deepEqual(rendered.services, [{ binding: "AI_GATEWAY", service: "cgl-ai-gateway", entrypoint: "QslTelegramAssistant" }]);
    renderedConfigs.push(rendered);
    if (frontendMode === "true") {
      assert.match(text, /\[vars\]\n\n\[triggers\]/);
      assert.doesNotMatch(text, /ACCOUNT_FACTS_READ_MODEL_ENABLED =/);
    } else {
      assert.match(text, /ACCOUNT_FACTS_READ_MODEL_ENABLED = "true"/);
      assert.equal(rendered.vars.CONSOLE_EXTERNAL_FLOW_ENABLED, "false", "an ordinary deploy must carry the external-flow switch");
    }
    assert.ok(!result.stdout.includes("SYNTHETIC_CONFIG_SENTINEL") && !result.stderr.includes("SYNTHETIC_CONFIG_SENTINEL"));
    configCases++;
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
assert.deepEqual(renderedConfigs[1].vars, {}, "no locally rendered flag may override a retained remote var");
const normalWithoutVars = { ...renderedConfigs[0] }, frontendWithoutVars = { ...renderedConfigs[1] };
delete normalWithoutVars.vars; delete frontendWithoutVars.vars;
assert.deepEqual(frontendWithoutVars, normalWithoutVars, "namespace, DO migration, trigger and all other configuration stay unchanged");
const publishStep = steps.find(s => s.startsWith("Publish fixed reviewed website Worker version\n"));
const bundleStep = steps.find(s => s.startsWith("Build reviewed website Worker bundle without publishing\n"));
const normalDeploy = steps.find(s => s.startsWith("Deploy Worker\n"));
assert.match(normalDeploy, /if: \$\{\{ !inputs\.release_frontend_assets && !inputs\.render_and_compare_only \}\}/);
assert.match(normalDeploy, /npx wrangler@4\.106\.0 deploy --config wrangler\.toml\n/);
assert.match(bundleStep, /WRANGLER_SEND_METRICS: "false"/);
assert.match(bundleStep, /deploy --dry-run --config wrangler\.toml --outdir/);
for (const s of [bundleStep,publishStep]) assert.match(s, /^        if: inputs\.release_frontend_assets && !inputs\.render_and_compare_only$/m);
assert.doesNotMatch(publishStep, /npx|triggers deploy|secret put|script-settings|\/schedules|\/routes/);
assert.match(workflow, /group: strategy-switch-console-deploy\n  cancel-in-progress: false/);
const releaseScript = publishStep.match(/node --input-type=module <<'JS'\n([\s\S]*?)\n          JS/)[1].split("\n").map(l=>l.slice(10)).filter(l=>!l.startsWith("import ")).join("\n");
const runRelease = new (Object.getPrototypeOf(async function(){}).constructor)("process","fetch","console","readFile","createHash","readdir",releaseScript);
assert.doesNotMatch(publishStep, /2beea000|6107ffd9|pre_upload_latest|latest\(prior\)/);
assert.match(publishStep, /stage = 'pre_upload_active'; await active\(priorDeployment, prior\)/);
assert.match(publishStep, /stage = 'pre_deploy_latest'; await latest\(uploaded\)/);
assert.match(publishStep, /stage = 'activate'; deployAttempted = true/);
const priorVersion="00000000-0000-4000-8000-000000000010", priorDeployment="00000000-0000-4000-8000-000000000011";
const syntheticBuildId = createHash("sha256").update("synthetic frontend").digest("hex");
const syntheticAssetMap = `export const V2_BUILD_ID = "${syntheticBuildId}";`;
const syntheticBundle=Buffer.from(`var V2_BUILD_ID = "${syntheticBuildId}";\nexport default { fetch(){} }; // synthetic bundle`);
const bundleFiles = ["README.md", "worker.js", "worker.js.map"];
const dirent = (name, regular=true) => ({name,isFile:()=>regular});
const scriptResponse=(body,headers={})=>new Response(body,{headers:{"content-type":"application/javascript",...headers}});
function multipartScript(body=syntheticBundle, mutate=()=>{}) {
 const form=new FormData();form.append("worker.js",new File([body],"worker.js",{type:"application/javascript+module"}));mutate(form);
 return new Response(form,{headers:{"cf-entrypoint":"worker.js"}});
}
const newVersion="00000000-0000-4000-8000-000000000002", newDeployment="00000000-0000-4000-8000-000000000003", privateRelease="PRIVATE_RELEASE_SENTINEL";
const remoteBindings=[{name:"STRATEGY_SWITCH_CONFIG",type:"kv_namespace",namespace_id:"b".repeat(32)},
 {name:"STRATEGY_SWITCH_RUNTIME_INSTANCES",type:"durable_object_namespace",namespace_id:"c".repeat(32),class_name:"RuntimeInstances"},
 {name:"FLAG",type:"plain_text",text:privateRelease},{name:"DATA",type:"json",json:{private:privateRelease}},{name:"SECRET",type:"secret_text"},
 {name:"AI_GATEWAY",type:"service",service:renderedConfigs[0].services[0].service,entrypoint:"QslTelegramAssistant",environment:"production"}];
const runtime={compatibility_date:"2026-06-08",compatibility_flags:[],usage_model:"standard",limits:{},migration_tag:"runtime-instances-v1",exports:{RuntimeInstances:{type:"durable-object",storage:"sqlite"}}};
const resource=etag=>({bindings:structuredClone(remoteBindings),script_runtime:structuredClone(runtime),script:{etag,handlers:["fetch","scheduled"],named_handlers:[{name:"RuntimeInstances",handlers:[]}],last_deployed_from:"api"}});
const wrap=result=>({success:true,errors:[],result}), dep=(id,v)=>({id,strategy:"percentage",versions:[{version_id:v,percentage:100}]});
const responseSequence=(alreadyActive, activeVersion=priorVersion)=>[wrap({deployments:[dep(priorDeployment,activeVersion)]}),wrap({id:activeVersion,resources:resource("old-code")}),
 scriptResponse(alreadyActive ? syntheticBundle : "export default {}; // " + privateRelease),
 wrap({deployments:[dep(priorDeployment,activeVersion)]}),wrap({id:newVersion}),wrap({id:newVersion,resources:resource("new-code")}),
 wrap({deployments:[dep(priorDeployment,activeVersion)]}),wrap({id:newVersion,resources:resource("new-code")}),wrap(dep(newDeployment,newVersion)),wrap({deployments:[dep(newDeployment,newVersion)]})];
const apiSequence=[["/deployments?page=1&per_page=10","GET"],[`/versions/${priorVersion}`,"GET"],["/content/v2","GET"],["/deployments?page=1&per_page=10","GET"],["/versions?bindings_inherit=strict","POST"],
 [`/versions/${newVersion}`,"GET"],["/deployments?page=1&per_page=10","GET"],[`/versions/${newVersion}`,"GET"],["/deployments?force=false","POST"],["/deployments?page=1&per_page=10","GET"]];
let releaseCases=0;
async function releaseCase({pr764=false,ibkrDaily=false,activeOverride=null,inheritVersion=null,inheritedPredecessor=null,mutate=()=>{},env={},failAt=-1,responseAt=-1,response,readError=false,alreadyActive=false,bundle=syntheticBundle,assetMap=syntheticAssetMap,files=bundleFiles.map(name=>dirent(name))}={}, expected=true,count=10){
 if(pr764){
  bundle=Buffer.from(bundle.toString().replace(syntheticBuildId,pr764Build));
  assetMap=assetMap.replace(syntheticBuildId,pr764Build);
  env={RELEASE_SOURCE_SHA:pr764Source,...env};
 }
 if(ibkrDaily)env={RELEASE_SOURCE_SHA:ibkrSource,...env};
 const activeVersion=activeOverride ?? (ibkrDaily?"06043e24-f8c9-4129-8c59-abb9957217bf":priorVersion);
 const previousLatest=ibkrDaily?"26996cc3-732a-4774-af02-b46842913d36":priorVersion;
 const responses=responseSequence(alreadyActive,activeVersion);
 if(pr764)responses.push(wrap({id:newVersion,resources:resource("new-code")}));
 mutate(responses);
 if(pr764 || ibkrDaily){
  responses.splice(3,0,wrap({items:[{id:inheritVersion ?? previousLatest}]}));
  responses.splice(7,0,wrap({items:[{id:newVersion},{id:inheritedPredecessor ?? previousLatest}]}));
 }
 const calls=[],stdout=[],stderr=[];
 const process={env:{GITHUB_REF:"refs/heads/main",CLOUDFLARE_ACCOUNT_ID:"a".repeat(32),CLOUDFLARE_API_TOKEN:privateRelease,RUNNER_TEMP:"/synthetic",WORKER_DIR:"web/strategy-switch-console",STRATEGY_SWITCH_CONFIG_KV_NAMESPACE_ID:"d".repeat(32),...env},exitCode:0};
 await runRelease(process,async(url,options)=>{const i=calls.length;calls.push({url,options});if(i===failAt)throw Error(privateRelease);if(i===responseAt)return response;
  assert.ok(i<responses.length,"no retry/page expansion");return responses[i] instanceof Response ? responses[i] : new Response(JSON.stringify(responses[i]),{headers:{"content-type":"application/json"}});
 },{log:x=>stdout.push(x),error:x=>stderr.push(x)},async path=>{if(readError)throw Error(privateRelease);
  if(path==="web/strategy-switch-console/v2_asset_map.js")return assetMap;
  assert.equal(path,"/synthetic/console-frontend-bundle/worker.js");return bundle;},createHash,
  async(path,options)=>{assert.equal(path,"/synthetic/console-frontend-bundle");assert.deepEqual(options,{withFileTypes:true});return files;});
 assert.equal(process.exitCode===0,expected,stderr.join("\n"));assert.equal(calls.length,count);
 assert.ok(!JSON.stringify({stdout,stderr}).includes(privateRelease));assert.ok(!JSON.stringify({stdout,stderr}).includes("a".repeat(32)));
 for(const [actual,{url,options}] of calls.entries()){
  if((pr764 || ibkrDaily) && actual===3){assert.ok(url.endsWith("/versions?page=1&per_page=10"));assert.equal(options.method,"GET");continue;}
  if((pr764 || ibkrDaily) && actual===7){assert.ok(url.endsWith("/versions?page=1&per_page=10"));assert.equal(options.method,"GET");continue;}
  const i=actual-((pr764 || ibkrDaily) && actual>3?1:0)-((pr764 || ibkrDaily) && actual>7?1:0);
  const base=`https://api.cloudflare.com/client/v4/accounts/${"a".repeat(32)}/workers/`;
  const expectedPath=ibkrDaily && i===4 ? "workers/qsl-strategy-switch-console/versions?deploy=false"
   : "scripts/qsl-strategy-switch-console"+(i===1?`/versions/${activeVersion}`:i===10?`/versions/${newVersion}`:apiSequence[i][0]);
  assert.equal(url,base+expectedPath);
  assert.equal(options.headers["Accept-Encoding"],"identity");assert.equal(options.method,i===10?"GET":apiSequence[i][1]);assert.equal(options.redirect,"error");assert.ok(options.signal instanceof AbortSignal);assert.equal(options.headers.Authorization,`Bearer ${privateRelease}`);
  if(options.method==="GET")assert.equal(options.body,undefined);
  if(i===4){
   let m;
   if(ibkrDaily){m=JSON.parse(options.body);assert.equal(options.headers["Content-Type"],"application/json");
    assert.deepEqual(m.modules,[{name:"worker.js",content_type:"application/javascript+module",content_base64:bundle.toString("base64")}]);delete m.modules;}
   else {assert.deepEqual(Buffer.from(await options.body.get("worker.js").arrayBuffer()),bundle);assert.ok(options.body instanceof FormData);assert.deepEqual([...options.body.keys()],["metadata","worker.js"]);m=JSON.parse(options.body.get("metadata"));assert.equal(options.headers["Content-Type"],undefined);}
   assert.deepEqual(m.bindings,remoteBindings.map(b=>({type:"inherit",name:b.name,...(ibkrDaily?{version_id:activeVersion}:{})})));
   assert.deepEqual(Object.keys(m).sort(),["main_module","bindings","compatibility_date","compatibility_flags","usage_model","limits","annotations"].sort());
   assert.ok(!JSON.stringify(m).includes(privateRelease));assert.ok(!JSON.stringify(m).includes("d".repeat(32)),"Environment namespace must not rebind existing KV");}
  if(i===8)assert.deepEqual(JSON.parse(options.body),{strategy:"percentage",versions:[{version_id:newVersion,percentage:100}],annotations:{"workers/message":pr764?"Reviewed PR764 full source; retained configuration":ibkrDaily?"Reviewed IBKR daily candidate aaa46a81; retained configuration":"Reviewed website backend 9722414a and frontend 96363633; retained configuration"}});
 }
 if(expected){
  if(pr764){const h=JSON.parse(stdout[0]);assert.equal(h.status,"pr764_configuration_verified");
   assert.match(h.config_before_sha256,/^[a-f0-9]{64}$/);assert.equal(h.config_before_sha256,h.config_uploaded_sha256);
   assert.equal(h.config_before_sha256,h.config_after_sha256);assert.equal(h.secret_values_read,false);}
  const r=JSON.parse(stdout.at(-1));assert.equal(r.status,"frontend_release_verified");assert.equal(r.bundle_sha256,createHash("sha256").update(bundle).digest("hex"));assert.equal(r.version_id,newVersion);assert.equal(r.deployment_id,newDeployment);assert.equal(r.bindings_equal,true);assert.equal(r.runtime_equal,true);assert.equal(r.provider_cas,false);}
 else{assert.equal(stdout.length,0);const error=JSON.parse(stderr.at(-1));assert.equal(error.retry,false);
  assert.equal(error.upload_attempted,calls.length>=((pr764 || ibkrDaily)?6:5));
  assert.equal(error.deploy_attempted,calls.length>=((pr764 || ibkrDaily)?11:9));
 }
 releaseCases++;return {calls,stdout,stderr};
}
// Exact integrated candidate: explicit inheritance, verified module, one non-forced activation.
async function integratedReleaseCase({ reviewedMain=false, reviewedMainSource="c1b737d6e721eb9fe71a12c613fbb49d3fa51563", lineage=null, settings=false, daily=false, statusCandidate=false, cpu=false, active=null, latest=null, moduleContent=syntheticBundle.toString("base64"), uploadedTag=undefined, postTag=runtime.migration_tag, flow=false, oldFlag=null, drift=false, baselineItems=undefined, preUploadVersion=null, preDeployWitness=null, uploadId=null, ambiguousActive=false, expectFailure=null, testHandlers=null, deployed=false } = {}, expected=true) {
 const calls=[], stdout=[], stderr=[], prior=settings?"7ffe9227-686a-48ad-baa9-72665969d918":daily?"14f0c9c2-09f9-40e9-bfbe-17165f499495":statusCandidate?"175ba768-484a-4fe6-9cea-e5a101bc1618":cpu?"90a0c8e9-b5ad-447a-998f-5d585ec28063":"600ec84d-a804-4ede-8d1d-0a34819ce46a";
 active ??= prior; latest ??= active;
 const separateWitness = reviewedMain && (reviewedMainSource === deskSource || reviewedMainSource === inboxSource || reviewedMainSource === consoleSource || reviewedMainSource === s1Source || reviewedMainSource === deskEntrySource || reviewedMainSource === deskN1Source || reviewedMainSource === deskGapSource) && !flow;
 const responses=responseSequence(false,active);
 if (ambiguousActive) responses[0].result.deployments[0].versions.push({version_id:"00000000-0000-4000-8000-000000000024",percentage:0});
 responses.splice(3,0,wrap({items:baselineItems===undefined?[{id:latest}]:baselineItems}));
 responses.splice(6,0,wrap({id:newVersion,modules:[{name:"worker.js",content_type:"application/javascript+module",content_base64:moduleContent}]}));
 responses.splice(8,0,wrap({items:[{id:uploadId ?? newVersion},{id:lineage ?? latest}]}));
 if (uploadId) responses[5].result.id = uploadId;
 if (preUploadVersion) responses[4].result.deployments[0].versions[0].version_id = preUploadVersion;
 if (separateWitness) responses.splice(11,0,wrap({items:[{id:uploadId ?? newVersion},{id:preDeployWitness ?? lineage ?? latest}]}));
 if (flow) {
  if (oldFlag) responses[1].result.resources.bindings.push(oldFlag);
  for (const i of [7, 10]) responses[i].result.resources.bindings.push({name:"CONSOLE_EXTERNAL_FLOW_ENABLED",type:"plain_text",text:"true"});
  if (drift) responses[7].result.resources.bindings[0].namespace_id="e".repeat(32);
 }
 if (testHandlers) {
  if (testHandlers.active) responses[1].result.resources.script.named_handlers.push({name:"__test",handlers:[...testHandlers.active]});
  if (testHandlers.uploaded) responses[7].result.resources.script.named_handlers.push({name:"__test",handlers:[...testHandlers.uploaded]});
  if (testHandlers.runtimeUploaded) responses[7].result.resources.script.named_handlers.find(item=>item.name==="RuntimeInstances").handlers=[...testHandlers.runtimeUploaded];
 }
 const uploadedResources=responses[7].result.resources;
 if (uploadedTag === undefined) delete uploadedResources.script_runtime.migration_tag;
 else uploadedResources.script_runtime.migration_tag=uploadedTag;
 const postResources=resource("new-code");
 if (testHandlers?.post) postResources.script.named_handlers.push({name:"__test",handlers:[...testHandlers.post]});
 if (flow) postResources.bindings.push({name:"CONSOLE_EXTERNAL_FLOW_ENABLED",type:"plain_text",text:"true"});
 if (postTag === null) delete postResources.script_runtime.migration_tag;
 else postResources.script_runtime.migration_tag=postTag;
 responses.push(wrap({id:newVersion,resources:postResources}));
 const process={env:{GITHUB_REF:"refs/heads/main",CLOUDFLARE_ACCOUNT_ID:"a".repeat(32),CLOUDFLARE_API_TOKEN:privateRelease,
  RUNNER_TEMP:"/synthetic",WORKER_DIR:"web/strategy-switch-console",RELEASE_SOURCE_SHA:reviewedMain?reviewedMainSource:flow?"1174db8e143f2a3689ca8e86cd547dc08461ff29":settings?settingsSource:daily?dailySource:statusCandidate?statusSource:cpu?cpuSource:integratedSource,...(flow?{EXTERNAL_FLOW_ENABLE:"true",PLATFORM_CONTROL_EXPECTED_VERSION:prior}:{})},exitCode:0};
 await runRelease(process,async(url,options)=>{calls.push({url,options}); const response=responses[calls.length-1];
  assert.ok(response,"no retry"); return response instanceof Response ? response : new Response(JSON.stringify(response),{headers:{"content-type":"application/json"}});},
  {log:x=>stdout.push(x),error:x=>stderr.push(x)},async path=>path.endsWith("v2_asset_map.js")?syntheticAssetMap:syntheticBundle,
  createHash,async()=>bundleFiles.map(name=>dirent(name)));
 assert.equal(process.exitCode===0,expected,stderr.join("\n"));
 const posts=calls.filter(x=>x.options.method==="POST");
 if(expected){assert.equal(posts.length,2);assert.ok(posts[0].url.endsWith("/versions?deploy=false"));
  assert.ok(!calls.some(c=>c.url.includes("bindings_inherit=strict")), "never use latest-version secret inheritance");
  const upload=JSON.parse(posts[0].options.body);assert.deepEqual(upload.bindings,[...remoteBindings.map(b=>({type:"inherit",name:b.name,version_id:prior})),...(flow?[{name:"CONSOLE_EXTERNAL_FLOW_ENABLED",type:"plain_text",text:"true"}]:[])]);
  assert.ok(posts[1].url.endsWith("/deployments?force=false"));
  const activated=JSON.parse(posts[1].options.body).versions[0].version_id;
  assert.equal(activated,newVersion);
  if (separateWitness) {
   assert.ok(upload.bindings.every(binding=>binding.version_id===prior));
   if (latest!==prior) assert.ok(upload.bindings.every(binding=>binding.version_id!==latest));
   assert.notEqual(activated,latest);
   assert.equal(JSON.parse(stdout.at(-1)).prior_version,prior);
  }
  if (flow) assert.equal(JSON.parse(stdout.at(-1)).external_flow_enabled,true); else assert.equal(JSON.parse(stdout.at(-1)).version_id,newVersion);
 } else {if (postTag !== null && !deployed) assert.equal(posts.filter(x=>x.url.includes("/deployments?")).length,0); else { assert.equal(posts.filter(x=>x.url.includes("/deployments?")).length,1); assert.equal(JSON.parse(stderr.at(-1)).outcome,"UNKNOWN_REQUIRES_READBACK"); } assert.equal(JSON.parse(stderr.at(-1)).retry,false);
  if (expectFailure) { const error=JSON.parse(stderr.at(-1)); for (const [key,value] of Object.entries(expectFailure)) assert.equal(error[key],value,key); }}
 assert.ok(!JSON.stringify({stdout,stderr}).includes(privateRelease));
 return {stdout,stderr};
}
// Execute the actual publisher for the exact merged source, with fake provider responses.
await integratedReleaseCase({reviewedMain:true});
await integratedReleaseCase({reviewedMain:true,latest:priorVersion},false);
await integratedReleaseCase({reviewedMain:true,lineage:priorVersion},false);
await integratedReleaseCase({reviewedMain:true,moduleContent:Buffer.from("wrong").toString("base64")},false);
await integratedReleaseCase({reviewedMain:true,uploadedTag:"wrong-tag"},false);
await integratedReleaseCase({reviewedMain:true,postTag:null},false);
const configStop={retry:false,deploy_attempted:false,stage:"uploaded_configuration",upload_attempted:true,outcome:"UPLOAD_REQUIRES_READBACK_NOT_ACTIVATED"};
const addedTest=await integratedReleaseCase({reviewedMain:true,testHandlers:{active:["alpha"],uploaded:["alpha","beta"],post:["alpha","beta"]}});
assert.ok(addedTest.stdout.some(line=>JSON.parse(line).status==="reviewed_main_test_export_handlers_added"),"additive __test handlers are recorded");
await integratedReleaseCase({reviewedMain:true,testHandlers:{active:["alpha","beta"],uploaded:["alpha"],post:["alpha"]},expectFailure:{...configStop,checkpoint:"test_export_handlers_removed"}},false);
await integratedReleaseCase({reviewedMain:true,testHandlers:{uploaded:["alpha"],post:["alpha"]},expectFailure:{...configStop,checkpoint:"test_export_shape_mismatch"}},false);
await integratedReleaseCase({reviewedMain:true,testHandlers:{active:["alpha"],uploaded:["alpha"],post:["alpha"],runtimeUploaded:["other"]},expectFailure:{...configStop,checkpoint:"configuration_hash_mismatch"}},false);
await integratedReleaseCase({testHandlers:{active:["alpha"],uploaded:["alpha","beta"],post:["alpha","beta"]},expectFailure:{...configStop,checkpoint:"configuration_hash_mismatch"}},false);
const postTestStop={retry:false,deploy_attempted:true,stage:"post_release_configuration",upload_attempted:true,outcome:"UNKNOWN_REQUIRES_READBACK",checkpoint:"post_release_test_export_mismatch"};
await integratedReleaseCase({reviewedMain:true,deployed:true,testHandlers:{active:["alpha"],uploaded:["alpha","beta"],post:["alpha"]},expectFailure:postTestStop},false);
await integratedReleaseCase({reviewedMain:true,deployed:true,testHandlers:{active:["alpha"],uploaded:["alpha","beta"]},expectFailure:postTestStop},false);
const orphanWitness="00000000-0000-4000-8000-000000000021";
const driftedWitness="00000000-0000-4000-8000-000000000022";
const driftedActive="00000000-0000-4000-8000-000000000023";
const stopped={retry:false,deploy_attempted:false};
const binanceDigestSource = "2b1f58d26b76dd5b8b5179ffb721f06a215cce2e";
const binanceBaseline = "8dfe27f6-ee97-4ebc-86f6-a1952ea4914a";
for (const [activeVersion, checkpoint] of [
 [priorVersion, "binance_digest_active_version_mismatch"],
 [binanceBaseline, "binance_digest_active_bytes_mismatch"],
]) {
 const calls = [], errors = [];
 const process = {env:{GITHUB_REF:"refs/heads/main",CLOUDFLARE_ACCOUNT_ID:"a".repeat(32),CLOUDFLARE_API_TOKEN:privateRelease,
  RUNNER_TEMP:"/synthetic",WORKER_DIR:"web/strategy-switch-console",RELEASE_SOURCE_SHA:binanceDigestSource},exitCode:0};
 const replies = [
  wrap({deployments:[dep(priorDeployment,activeVersion)]}),
  wrap({id:activeVersion,resources:resource("old-code")}),
  wrap({id:activeVersion,modules:[{name:"worker.js",content_type:"application/javascript+module",content_base64:syntheticBundle.toString("base64")}]}),
 ];
 await runRelease(process,async(url,options)=>{
  calls.push({url,method:options.method});
  assert.equal(options.method,"GET");
  return Response.json(replies[calls.length-1]);
 },{log:()=>{},error:line=>errors.push(JSON.parse(line))},
 async path=>path.endsWith("v2_asset_map.js")?syntheticAssetMap:syntheticBundle,
 createHash,async()=>bundleFiles.map(name=>dirent(name)));
 assert.equal(process.exitCode,1);
 assert.equal(errors.at(-1).checkpoint,checkpoint);
 assert.equal(errors.at(-1).upload_attempted,false);
 assert.equal(errors.at(-1).deploy_attempted,false);
 assert.equal(calls.length,activeVersion===binanceBaseline?3:1);
 if (activeVersion===binanceBaseline) assert.ok(calls.at(-1).url.endsWith(`/workers/qsl-strategy-switch-console/versions/${binanceBaseline}?include=modules`));
}
await integratedReleaseCase({reviewedMain:true,reviewedMainSource:deskSource});
await integratedReleaseCase({reviewedMain:true,reviewedMainSource:inboxSource});
await integratedReleaseCase({reviewedMain:true,reviewedMainSource:inboxSource,latest:orphanWitness});
const baselineStop={...stopped,stage:"inherit_baseline",checkpoint:"inherit_baseline_mismatch",upload_attempted:false,outcome:"NOT_ATTEMPTED"};
await integratedReleaseCase({reviewedMain:true,reviewedMainSource:inboxSource,latest:orphanWitness,baselineItems:[],expectFailure:baselineStop},false);
await integratedReleaseCase({reviewedMain:true,reviewedMainSource:inboxSource,latest:orphanWitness,baselineItems:null,expectFailure:baselineStop},false);
await integratedReleaseCase({reviewedMain:true,reviewedMainSource:inboxSource,latest:orphanWitness,baselineItems:[{id:"not-a-uuid"}],expectFailure:baselineStop},false);
await integratedReleaseCase({reviewedMain:true,reviewedMainSource:inboxSource,latest:orphanWitness,baselineItems:Array.from({length:11},(_,i)=>({id:`00000000-0000-4000-8000-${String(i).padStart(12,"0")}`})),expectFailure:baselineStop},false);
await integratedReleaseCase({reviewedMain:true,reviewedMainSource:inboxSource,ambiguousActive:true,expectFailure:{...stopped,stage:"pre_release_active",upload_attempted:false,outcome:"NOT_ATTEMPTED"}},false);
await integratedReleaseCase({reviewedMain:true,reviewedMainSource:inboxSource,latest:orphanWitness,preUploadVersion:driftedActive,expectFailure:{...stopped,stage:"pre_upload_active",upload_attempted:false,outcome:"NOT_ATTEMPTED"}},false);
await integratedReleaseCase({reviewedMain:true,reviewedMainSource:inboxSource,latest:orphanWitness,lineage:driftedWitness,expectFailure:{...stopped,stage:"inherit_lineage",checkpoint:"inherit_lineage_mismatch",upload_attempted:true,outcome:"UPLOAD_REQUIRES_READBACK_NOT_ACTIVATED"}},false);
await integratedReleaseCase({reviewedMain:true,reviewedMainSource:inboxSource,latest:orphanWitness,preDeployWitness:driftedWitness,expectFailure:{...stopped,stage:"pre_deploy_lineage",checkpoint:"inherit_lineage_mismatch",upload_attempted:true,outcome:"UPLOAD_REQUIRES_READBACK_NOT_ACTIVATED"}},false);
await integratedReleaseCase({reviewedMain:true,reviewedMainSource:inboxSource,latest:orphanWitness,uploadId:orphanWitness,expectFailure:{...stopped,checkpoint:"uploaded_matches_witness",upload_attempted:true,outcome:"UPLOAD_REQUIRES_READBACK_NOT_ACTIVATED"}},false);
await integratedReleaseCase({reviewedMain:true,reviewedMainSource:inboxSource,moduleContent:Buffer.from("wrong").toString("base64")},false);
await integratedReleaseCase({reviewedMain:true,reviewedMainSource:inboxSource,uploadedTag:"wrong-tag"},false);
await integratedReleaseCase({reviewedMain:true,reviewedMainSource:inboxSource,postTag:null},false);
// The exact console source uses the reviewed-main publisher and active donor,
// including the separate upload witness and every existing release safety gate.
const consoleRelease = {reviewedMain:true,reviewedMainSource:consoleSource};
await integratedReleaseCase(consoleRelease);
await integratedReleaseCase({...consoleRelease,latest:orphanWitness});
await integratedReleaseCase({...consoleRelease,latest:orphanWitness,baselineItems:[],expectFailure:baselineStop},false);
await integratedReleaseCase({...consoleRelease,latest:orphanWitness,preUploadVersion:driftedActive,expectFailure:{...stopped,stage:"pre_upload_active",upload_attempted:false,outcome:"NOT_ATTEMPTED"}},false);
await integratedReleaseCase({...consoleRelease,latest:orphanWitness,lineage:driftedWitness,expectFailure:{...stopped,stage:"inherit_lineage",checkpoint:"inherit_lineage_mismatch",upload_attempted:true,outcome:"UPLOAD_REQUIRES_READBACK_NOT_ACTIVATED"}},false);
await integratedReleaseCase({...consoleRelease,latest:orphanWitness,preDeployWitness:driftedWitness,expectFailure:{...stopped,stage:"pre_deploy_lineage",checkpoint:"inherit_lineage_mismatch",upload_attempted:true,outcome:"UPLOAD_REQUIRES_READBACK_NOT_ACTIVATED"}},false);
await integratedReleaseCase({...consoleRelease,latest:orphanWitness,uploadId:orphanWitness,expectFailure:{...stopped,checkpoint:"uploaded_matches_witness",upload_attempted:true,outcome:"UPLOAD_REQUIRES_READBACK_NOT_ACTIVATED"}},false);
await integratedReleaseCase({...consoleRelease,moduleContent:Buffer.from("wrong").toString("base64")},false);
await integratedReleaseCase({...consoleRelease,uploadedTag:"wrong-tag"},false);
await integratedReleaseCase({...consoleRelease,postTag:null},false);
await integratedReleaseCase({...consoleRelease,testHandlers:{active:["alpha","beta"],uploaded:["alpha"],post:["alpha"]},expectFailure:{...configStop,checkpoint:"test_export_handlers_removed"}},false);
await integratedReleaseCase({...consoleRelease,deployed:true,testHandlers:{active:["alpha"],uploaded:["alpha","beta"],post:["alpha"]},expectFailure:postTestStop},false);
// The S1 source uses the current reviewed-main publisher: active version as the
// only configuration donor, version-pinned upload, newest upload as a separate
// concurrency witness, verified module/migration/configuration and 100% activation.
const s1Release = {reviewedMain:true,reviewedMainSource:s1Source};
// The Desk default-entry source takes the same current reviewed-main publisher path.
const deskEntryRelease = {reviewedMain:true,reviewedMainSource:deskEntrySource};
await integratedReleaseCase(deskEntryRelease);
await integratedReleaseCase({...deskEntryRelease,latest:orphanWitness});
await integratedReleaseCase({...deskEntryRelease,latest:orphanWitness,preDeployWitness:driftedWitness,expectFailure:{...stopped,stage:"pre_deploy_lineage",checkpoint:"inherit_lineage_mismatch",upload_attempted:true,outcome:"UPLOAD_REQUIRES_READBACK_NOT_ACTIVATED"}},false);
await integratedReleaseCase({...deskEntryRelease,latest:orphanWitness,uploadId:orphanWitness,expectFailure:{...stopped,checkpoint:"uploaded_matches_witness",upload_attempted:true,outcome:"UPLOAD_REQUIRES_READBACK_NOT_ACTIVATED"}},false);
await integratedReleaseCase({...deskEntryRelease,moduleContent:Buffer.from("wrong").toString("base64")},false);
await integratedReleaseCase({...deskEntryRelease,testHandlers:{active:["alpha"],uploaded:["alpha"],post:["alpha"],runtimeUploaded:["other"]},expectFailure:{...configStop,checkpoint:"configuration_hash_mismatch"}},false);
// S2 Desk N1 source: the same current reviewed-main publisher path and witness cases.
const deskN1Release = {reviewedMain:true,reviewedMainSource:deskN1Source};
await integratedReleaseCase(deskN1Release);
await integratedReleaseCase({...deskN1Release,latest:orphanWitness});
await integratedReleaseCase({...deskN1Release,latest:orphanWitness,preDeployWitness:driftedWitness,expectFailure:{...stopped,stage:"pre_deploy_lineage",checkpoint:"inherit_lineage_mismatch",upload_attempted:true,outcome:"UPLOAD_REQUIRES_READBACK_NOT_ACTIVATED"}},false);
await integratedReleaseCase({...deskN1Release,latest:orphanWitness,uploadId:orphanWitness,expectFailure:{...stopped,checkpoint:"uploaded_matches_witness",upload_attempted:true,outcome:"UPLOAD_REQUIRES_READBACK_NOT_ACTIVATED"}},false);
await integratedReleaseCase({...deskN1Release,moduleContent:Buffer.from("wrong").toString("base64")},false);
await integratedReleaseCase({...deskN1Release,testHandlers:{active:["alpha"],uploaded:["alpha"],post:["alpha"],runtimeUploaded:["other"]},expectFailure:{...configStop,checkpoint:"configuration_hash_mismatch"}},false);
// S2 Desk gap-fill source: the same current reviewed-main publisher path and witness cases.
const deskGapRelease = {reviewedMain:true,reviewedMainSource:deskGapSource};
await integratedReleaseCase(deskGapRelease);
await integratedReleaseCase({...deskGapRelease,latest:orphanWitness});
await integratedReleaseCase({...deskGapRelease,latest:orphanWitness,preDeployWitness:driftedWitness,expectFailure:{...stopped,stage:"pre_deploy_lineage",checkpoint:"inherit_lineage_mismatch",upload_attempted:true,outcome:"UPLOAD_REQUIRES_READBACK_NOT_ACTIVATED"}},false);
await integratedReleaseCase({...deskGapRelease,latest:orphanWitness,uploadId:orphanWitness,expectFailure:{...stopped,checkpoint:"uploaded_matches_witness",upload_attempted:true,outcome:"UPLOAD_REQUIRES_READBACK_NOT_ACTIVATED"}},false);
await integratedReleaseCase({...deskGapRelease,moduleContent:Buffer.from("wrong").toString("base64")},false);
await integratedReleaseCase({...deskGapRelease,testHandlers:{active:["alpha"],uploaded:["alpha"],post:["alpha"],runtimeUploaded:["other"]},expectFailure:{...configStop,checkpoint:"configuration_hash_mismatch"}},false);
await integratedReleaseCase(s1Release);
await integratedReleaseCase({...s1Release,latest:orphanWitness});
for (const baselineItems of [[],null,[{id:"not-a-uuid"}],Array.from({length:11},(_,i)=>({id:`00000000-0000-4000-8000-${String(i).padStart(12,"0")}`}))])
  await integratedReleaseCase({...s1Release,latest:orphanWitness,baselineItems,expectFailure:baselineStop},false);
await integratedReleaseCase({...s1Release,ambiguousActive:true,expectFailure:{...stopped,stage:"pre_release_active",upload_attempted:false,outcome:"NOT_ATTEMPTED"}},false);
await integratedReleaseCase({...s1Release,latest:orphanWitness,preUploadVersion:driftedActive,expectFailure:{...stopped,stage:"pre_upload_active",upload_attempted:false,outcome:"NOT_ATTEMPTED"}},false);
await integratedReleaseCase({...s1Release,latest:orphanWitness,lineage:driftedWitness,expectFailure:{...stopped,stage:"inherit_lineage",checkpoint:"inherit_lineage_mismatch",upload_attempted:true,outcome:"UPLOAD_REQUIRES_READBACK_NOT_ACTIVATED"}},false);
await integratedReleaseCase({...s1Release,latest:orphanWitness,preDeployWitness:driftedWitness,expectFailure:{...stopped,stage:"pre_deploy_lineage",checkpoint:"inherit_lineage_mismatch",upload_attempted:true,outcome:"UPLOAD_REQUIRES_READBACK_NOT_ACTIVATED"}},false);
await integratedReleaseCase({...s1Release,latest:orphanWitness,uploadId:orphanWitness,expectFailure:{...stopped,checkpoint:"uploaded_matches_witness",upload_attempted:true,outcome:"UPLOAD_REQUIRES_READBACK_NOT_ACTIVATED"}},false);
await integratedReleaseCase({...s1Release,moduleContent:Buffer.from("wrong").toString("base64")},false);
await integratedReleaseCase({...s1Release,uploadedTag:"wrong-tag"},false);
await integratedReleaseCase({...s1Release,postTag:null},false);
await integratedReleaseCase({...s1Release,testHandlers:{active:["alpha"],uploaded:["alpha"],post:["alpha"],runtimeUploaded:["other"]},expectFailure:{...configStop,checkpoint:"configuration_hash_mismatch"}},false);
await integratedReleaseCase({...s1Release,testHandlers:{active:["alpha","beta"],uploaded:["alpha"],post:["alpha"]},expectFailure:{...configStop,checkpoint:"test_export_handlers_removed"}},false);
await integratedReleaseCase({...s1Release,deployed:true,testHandlers:{active:["alpha"],uploaded:["alpha","beta"],post:["alpha"]},expectFailure:postTestStop},false);
await integratedReleaseCase();
await integratedReleaseCase({flow:true});
await integratedReleaseCase({flow:true,oldFlag:{name:"CONSOLE_EXTERNAL_FLOW_ENABLED",type:"plain_text",text:"false"}});
await integratedReleaseCase({flow:true,oldFlag:{name:"CONSOLE_EXTERNAL_FLOW_ENABLED",type:"plain_text",text:"true"}},false);
await integratedReleaseCase({flow:true,drift:true},false);
await integratedReleaseCase({active:priorVersion},false);
await integratedReleaseCase({latest:priorVersion},false);
await integratedReleaseCase({moduleContent:Buffer.from("wrong").toString("base64")},false);
await integratedReleaseCase({uploadedTag:"wrong-tag"},false);
await integratedReleaseCase({postTag:null},false);
await integratedReleaseCase({cpu:true});
await integratedReleaseCase({cpu:true,active:"600ec84d-a804-4ede-8d1d-0a34819ce46a"},false);
await integratedReleaseCase({cpu:true,latest:priorVersion},false);
await integratedReleaseCase({cpu:true,moduleContent:Buffer.from("wrong").toString("base64")},false);
await integratedReleaseCase({cpu:true,uploadedTag:"wrong-tag"},false);
await integratedReleaseCase({cpu:true,postTag:null},false);
await integratedReleaseCase({settings:true});
await integratedReleaseCase({settings:true,active:"14f0c9c2-09f9-40e9-bfbe-17165f499495"},false);
await integratedReleaseCase({settings:true,latest:priorVersion},false);
await integratedReleaseCase({settings:true,moduleContent:Buffer.from("wrong").toString("base64")},false);
await integratedReleaseCase({settings:true,uploadedTag:"wrong-tag"},false);
await integratedReleaseCase({settings:true,postTag:null},false);
await integratedReleaseCase({daily:true});
await integratedReleaseCase({daily:true,active:"175ba768-484a-4fe6-9cea-e5a101bc1618"},false);
await integratedReleaseCase({daily:true,latest:priorVersion},false);
await integratedReleaseCase({daily:true,moduleContent:Buffer.from("wrong").toString("base64")},false);
await integratedReleaseCase({daily:true,uploadedTag:"wrong-tag"},false);
await integratedReleaseCase({daily:true,postTag:null},false);
await integratedReleaseCase({statusCandidate:true});
await integratedReleaseCase({statusCandidate:true,active:"90a0c8e9-b5ad-447a-998f-5d585ec28063"},false);
await integratedReleaseCase({statusCandidate:true,latest:priorVersion},false);
await integratedReleaseCase({statusCandidate:true,moduleContent:Buffer.from("wrong").toString("base64")},false);
await integratedReleaseCase({statusCandidate:true,uploadedTag:"wrong-tag"},false);
await integratedReleaseCase({statusCandidate:true,postTag:null},false);

const fixedPrior="06043e24-f8c9-4129-8c59-abb9957217bf", fixedCandidate="2b097d2e-ffb5-4f08-af3b-9cc1d4b9e9ee", fixedPrevious="26996cc3-732a-4774-af02-b46842913d36";
async function resumeCase({mode="verify",wrongModule=false,tag="missing",migrations=undefined,drift=false,afterTag=false,afterMissing=false,wrongLatest=false,lateDrift=false,alterCandidate=()=>{}}={}, expected=true){
 const calls=[],out=[],err=[],proc={env:{GITHUB_REF:"refs/heads/main",CLOUDFLARE_ACCOUNT_ID:"a".repeat(32),CLOUDFLARE_API_TOKEN:privateRelease,RUNNER_TEMP:"/synthetic",WORKER_DIR:"web/strategy-switch-console",RELEASE_SOURCE_SHA:ibkrSource,IBKR_CANDIDATE_RESUME:mode},exitCode:0};let activated=false, listReads=0;
 await runRelease(proc,async(url,options)=>{calls.push({url,options});let data;
 if(url.includes("workers/workers/")){assert.ok(url.endsWith(`/versions/${fixedCandidate}?include=modules`));data={id:fixedCandidate,modules:[{name:"worker.js",content_type:"application/javascript+module",content_base64:Buffer.from(wrongModule?"wrong":syntheticBundle).toString("base64")}],...(migrations===undefined?{}:{migrations})};alterCandidate(data);}
 else if(url.endsWith("/content/v2"))return scriptResponse("export default {};");
 else if(url.endsWith("/deployments?force=false")){activated=true;data=dep(newDeployment,fixedCandidate);}
 else if(url.includes("/deployments?page="))data={deployments:[dep(activated?newDeployment:priorDeployment,activated?fixedCandidate:fixedPrior)]};
 else if(url.includes("/versions?page=")){listReads++;data={items:[{id:wrongLatest || (lateDrift && listReads===3)?fixedPrevious:fixedCandidate},{id:fixedPrevious}]};}
 else if(url.endsWith(`/versions/${fixedPrior}`))data={id:fixedPrior,resources:resource("old-code")};
 else if(url.endsWith(`/versions/${fixedCandidate}`)){const v=resource("new-code");if(!activated && tag==="missing")delete v.script_runtime.migration_tag;if(!activated && tag==="wrong")v.script_runtime.migration_tag="different";if(drift)v.bindings[0].namespace_id="e".repeat(32);if(activated && afterTag)v.script_runtime.migration_tag="different";if(activated && afterMissing)delete v.script_runtime.migration_tag;data={id:fixedCandidate,resources:v};}
 else throw Error("unexpected");return new Response(JSON.stringify(wrap(data)),{headers:{"content-type":"application/json"}});
 },{log:x=>out.push(x),error:x=>err.push(x)},async path=>path.endsWith("v2_asset_map.js")?syntheticAssetMap:syntheticBundle,createHash,async()=>bundleFiles.map(x=>dirent(x)));
 assert.equal(proc.exitCode===0,expected,err.join("\n"));assert.ok(!JSON.stringify({out,err}).includes(privateRelease));
 const writes=calls.filter(c=>c.options.method==="POST");assert.ok(writes.length<=1);assert.ok(writes.every(c=>c.url.endsWith("/deployments?force=false")));
 if(mode==="verify" || wrongModule || tag==="wrong" || migrations!==undefined || drift || wrongLatest || lateDrift)assert.equal(writes.length,0);
 if(expected && mode==="activate")assert.equal(writes.length,1);
 return {calls,out,err};
}
await resumeCase();await resumeCase({mode:"activate"});await resumeCase({tag:"same"});
for (const [alterCandidate,checkpoint] of [
 [x=>x.id="wrong", "candidate_id_mismatch"], [x=>x.migrations=null,"candidate_migrations_invalid"],
 [x=>x.migrations={new_tag:"x"},"candidate_migrations_present"], [x=>delete x.modules,"candidate_modules_missing"],
 [x=>x.modules={},"candidate_modules_invalid"], [x=>x.modules=[],"candidate_modules_count"],
 [x=>x.modules[0].name="other","candidate_module_identity"], [x=>delete x.modules[0].content_base64,"candidate_module_content_missing"]]) {
 const result=await resumeCase({alterCandidate},false);assert.equal(JSON.parse(result.err.at(-1)).checkpoint,checkpoint);
}
for(const opts of [{wrongModule:true},{tag:"wrong"},{migrations:{new_tag:"x"}},{drift:true},{wrongLatest:true},{mode:"activate",lateDrift:true},{mode:"activate",afterTag:true},{mode:"activate",afterMissing:true}])await resumeCase(opts,false);
await releaseCase({pr764:true},true,13);
await releaseCase({ibkrDaily:true},true,12);
await releaseCase({env:{ RELEASE_SOURCE_SHA:"958dd81136a890fd76ac06738eb15e63cfab3a78", PLATFORM_CONTROL_EXPECTED_VERSION:newVersion }},false,1);
await releaseCase({env:{ RELEASE_SOURCE_SHA:"ffd8e058ecd76f1b4e97fe57fe070319b1e0bbfc", PLATFORM_CONTROL_EXPECTED_VERSION:newVersion }},false,1);
await releaseCase({env:{ RELEASE_SOURCE_SHA:"46bde0621b77db35ae32bd4bcaa894aa1480adc5", PLATFORM_CONTROL_EXPECTED_VERSION:newVersion }},false,1);
await releaseCase({env:{ RELEASE_SOURCE_SHA:"7137712b42f8dd3a60fd98c26c6d52f315e061e4", PLATFORM_CONTROL_EXPECTED_VERSION:newVersion }},false,1);
await releaseCase({env:{ RELEASE_SOURCE_SHA:"c9fc4822953f514d015d1e5b4647120c5d264ea8", PLATFORM_CONTROL_EXPECTED_VERSION:newVersion }},false,1);
await releaseCase({env:{ RELEASE_SOURCE_SHA:"0609cf7b8cbd950562034de1419e4d538d46590c", PLATFORM_CONTROL_EXPECTED_VERSION:newVersion }},false,1);
await releaseCase({env:{ RELEASE_SOURCE_SHA:"3047658f60f65f976cdf82ae78033b85aaea93ac", PLATFORM_CONTROL_EXPECTED_VERSION:newVersion }},false,1);
await releaseCase({env:{ RELEASE_SOURCE_SHA:"1174db8e143f2a3689ca8e86cd547dc08461ff29", PLATFORM_CONTROL_EXPECTED_VERSION:newVersion }},false,1);
const echoedBundle=Buffer.concat([syntheticBundle,Buffer.alloc(600000,32)]);
const echoedLimit=Math.ceil(echoedBundle.length/3)*4+524288;
const echoedBody=JSON.stringify(wrap({id:newVersion,modules:[{name:"worker.js",content_type:"application/javascript+module",content_base64:echoedBundle.toString("base64")}]}));
assert.ok(Buffer.byteLength(echoedBody)>524288 && Buffer.byteLength(echoedBody)<echoedLimit);
await releaseCase({ibkrDaily:true,bundle:echoedBundle,responseAt:5,response:new Response(echoedBody,{headers:{"content-type":"application/json"}})},true,12);
await releaseCase({ibkrDaily:true,bundle:echoedBundle,responseAt:5,response:new Response("{}",{headers:{"content-type":"application/json","content-length":String(echoedLimit+1)}})},false,6);
await releaseCase({ibkrDaily:true,bundle:echoedBundle,responseAt:5,response:new Response("x".repeat(echoedLimit+1),{headers:{"content-type":"application/json"}})},false,6);
await releaseCase({ibkrDaily:true,activeOverride:priorVersion},false,1);
await releaseCase({ibkrDaily:true,inheritVersion:newVersion},false,4);
await releaseCase({ibkrDaily:true,inheritedPredecessor:"00000000-0000-4000-8000-000000000099"},false,8);
await releaseCase({ibkrDaily:true,responseAt:5,response:new Response("denied",{status:403})},false,6);
await releaseCase({pr764:true,inheritVersion:newVersion},false,4);
// Another uploader inserted a version with different opaque Secret values after
// the first baseline GET. Equal visible resource hashes must not allow activation.
await releaseCase({pr764:true,inheritedPredecessor:"00000000-0000-4000-8000-000000000099"},false,8);
await releaseCase({pr764:true,assetMap:syntheticAssetMap.replace(syntheticBuildId,"f".repeat(64)),
 bundle:Buffer.from(syntheticBundle.toString().replace(syntheticBuildId,"f".repeat(64)))},false,2);
for(const index of [5,10]){
 for(const mutate of [r=>r.bindings[2].text="changed",r=>r.script_runtime.compatibility_date="2026-06-09",
  r=>r.bindings[0].namespace_id="e".repeat(32),r=>r.script.placement_mode="smart",r=>r.script.named_handlers=[]]){
  const result=await releaseCase({pr764:true,mutate:r=>mutate(r[index].result.resources)},false,index+1+(index>=3?1:0)+(index>=6?1:0));
  assert.equal(JSON.parse(result.stderr.at(-1)).deploy_attempted,index===10);
 }
}
await releaseCase({pr764:true,failAt:12},false,13);
// Canonical ordering is immaterial; resource values and handler contracts are not.
await releaseCase({pr764:true,mutate:r=>{r[5].result.resources.bindings.reverse();r[10].result.resources.bindings.reverse();}},true,13);

await releaseCase();await releaseCase({env:{STRATEGY_SWITCH_CONFIG_KV_NAMESPACE_ID:"e".repeat(32)}}); // H's namespace drift no longer affects inherited configuration
await releaseCase({mutate:r=>r[0].result.deployments.push(dep(newDeployment,newVersion))}); // Only the first deployment is active.
// FE-RELEASE-08: even identical entrypoint bytes must upload and activate.
// /content/v2 is script-scoped, so its bytes cannot prove the active version.
// This also covers frontend-only changes outside an unchanged entrypoint.
assert.doesNotMatch(publishStep, /frontend_release_already_active|activeSha256/);
await releaseCase({alreadyActive:true});
await releaseCase({alreadyActive:true,responseAt:2,response:multipartScript()});
await releaseCase({responseAt:2,response:multipartScript("export default {}; // different")});
await releaseCase({alreadyActive:true,responseAt:2,response:scriptResponse(syntheticBundle,{"content-type":"text/javascript; charset=utf-8","content-length":String(syntheticBundle.length)})});
for (const drift of [d=>{d.id=newDeployment;},d=>{d.versions[0].version_id=newVersion;},d=>{d.versions[0].percentage=99;}]) {
 await releaseCase({alreadyActive:true,mutate:r=>drift(r[3].result.deployments[0])},false,4);
}
await releaseCase({alreadyActive:true,failAt:3},false,4);
for (const change of [
 x=>{x.result.deployments=[];}, x=>{x.result.deployments=Array(11).fill(dep(priorDeployment,priorVersion));},
 x=>{x.result.deployments[0].strategy="other";}, x=>{x.result.deployments[0].versions=[];},
 x=>{x.result.deployments[0].versions.push({version_id:newVersion,percentage:0});},
 x=>{x.result.deployments[0].versions[0].version_id="not-a-uuid";},
 x=>{x.result.deployments[0].versions[0].percentage="100";}, x=>{x.result.deployments[0].versions[0].percentage=99;}
]) await releaseCase({mutate:r=>change(r[0])},false,1);
await releaseCase({mutate:r=>{for(const x of r)if(!(x instanceof Response))x.errors=null;}});
for (const body of [Buffer.alloc(0),Buffer.alloc(10485761)]) await releaseCase({bundle:body},false,2);
// Fail before upload for an incomplete/unknown dry-run structure or stale build.
for (const files of [[], bundleFiles.slice(1).map(name=>dirent(name)),
 [...bundleFiles,"v2_asset_map.js"].map(name=>dirent(name)),
 [dirent("README.md"),dirent("worker.js",false),dirent("worker.js.map")],
 [dirent("README.md"),dirent("worker.js"),dirent("worker.js")]]) {
 await releaseCase({files},false,2);
}
for (const assetMap of ["", syntheticAssetMap.replace(syntheticBuildId,"invalid"),
 syntheticAssetMap.replace(syntheticBuildId,"f".repeat(64)), `${syntheticAssetMap}\n${syntheticAssetMap}`]) {
 const rejected=await releaseCase({assetMap},false,2);
 assert.equal(JSON.parse(rejected.stderr.at(-1)).checkpoint,"bundle_build_id");
}
for (const bundle of [Buffer.from("export default {};"),
 Buffer.from(syntheticBundle.toString().replace(syntheticBuildId,"f".repeat(64)))]) {
 await releaseCase({bundle},false,2);
}
// Two frontend builds with the same source entrypoint still take both writes.
const nextBuildId=createHash("sha256").update("changed asset map and static asset").digest("hex");
const changedFrontend=await releaseCase({assetMap:syntheticAssetMap.replace(syntheticBuildId,nextBuildId),
 bundle:Buffer.from(syntheticBundle.toString().replace(syntheticBuildId,nextBuildId)), responseAt:2,response:scriptResponse(syntheticBundle)});
assert.equal(changedFrontend.calls.filter(call=>call.options.method==="POST").length,2);

for (const response of [
 scriptResponse("",{}), scriptResponse(privateRelease,{"content-type":"text/html"}),
 scriptResponse(privateRelease,{"content-type":"application/json"}), scriptResponse(privateRelease,{"content-encoding":"gzip"}),
 scriptResponse(privateRelease,{"content-length":"10485761"}), scriptResponse(privateRelease,{"content-length":"invalid"}),
 scriptResponse(privateRelease,{"content-length":"1"}), scriptResponse("x".repeat(10485761)),
 new Response(privateRelease,{status:403}),new Response(null,{status:204,headers:{"content-type":"application/javascript"}}),
 scriptResponse(new ReadableStream({pull(c){c.error(Error(privateRelease));}})),
 scriptResponse("malformed",{"content-type":"multipart/form-data; boundary=synthetic"}),
 scriptResponse("x".repeat(10551297),{"content-type":"multipart/form-data; boundary=synthetic"}),
 scriptResponse("x",{"content-type":"multipart/form-data; boundary=synthetic","content-length":"10551297"}),
 multipartScript(syntheticBundle,f=>f.delete("worker.js")),
 multipartScript(syntheticBundle,f=>f.append("extra.js",new File(["extra"],"extra.js",{type:"application/javascript+module"}))),
 multipartScript(syntheticBundle,f=>f.append("worker.js",new File([syntheticBundle],"worker.js",{type:"application/javascript+module"}))),
 multipartScript(syntheticBundle,f=>f.set("worker.js",new File([syntheticBundle],"other.js",{type:"application/javascript+module"}))),
 multipartScript(syntheticBundle,f=>f.set("worker.js",new File([syntheticBundle],"worker.js",{type:"text/html"}))),
 multipartScript(syntheticBundle,f=>f.set("worker.js","not-a-file")),
 multipartScript(Buffer.alloc(0)),multipartScript(Buffer.alloc(10485761)),
]) await releaseCase({responseAt:2,response},false,3);
const wrongEntrypoint=multipartScript();wrongEntrypoint.headers.set("cf-entrypoint","other.js");
await releaseCase({responseAt:2,response:wrongEntrypoint},false,3);
// Hash byte content, preserving even invalid UTF-8 rather than decoding/re-encoding.
const binaryBundle=Buffer.concat([Buffer.from([0xff,0xfe,0x00,0x0d,0x0a]),syntheticBundle]);
await releaseCase({alreadyActive:true,bundle:binaryBundle,responseAt:2,response:scriptResponse(binaryBundle)});
const handlerList = Array.from({length:33},(_,i)=>`handler${i}`);
const largerAbi = responses => {for(const i of [1,5])responses[i].result.resources.script.named_handlers[0].handlers=[...handlerList];};
await releaseCase({mutate:largerAbi});
for(const drift of [handlers=>handlers.pop(),handlers=>handlers.push("newHandler"),handlers=>{handlers[32]="changedHandler";}]){
 await releaseCase({mutate:r=>{largerAbi(r);drift(r[5].result.resources.script.named_handlers[0].handlers);}},false,6);
}
await releaseCase({mutate:r=>{largerAbi(r);r[1].result.resources.script.named_handlers[0].handlers[32]=null;}},false,2);
await releaseCase({mutate:r=>{largerAbi(r);r[5].result.resources.script.named_handlers[0].PRIVATE_RELEASE_SENTINEL=true;}},false,6);
const oversizedResource=resource("old-code");
oversizedResource.script.named_handlers[0].handlers=Array.from({length:50000},(_,i)=>`handler${i}`);
const oversizedResourceJson=JSON.stringify(wrap({id:priorVersion,resources:oversizedResource}));
assert.ok(Buffer.byteLength(oversizedResourceJson)>524288);
await releaseCase({responseAt:1,response:new Response(oversizedResourceJson,{headers:{"content-type":"application/json"}})},false,2);
for(const env of [{GITHUB_REF:"refs/heads/unapproved"},{CLOUDFLARE_API_TOKEN:""},{CLOUDFLARE_ACCOUNT_ID:"bad"}])await releaseCase({env},false,0);
await releaseCase({readError:true},false,2);
for(let i=0;i<10;i++)await releaseCase({failAt:i},false,i+1);
for(const [at,change] of [
 [0,x=>{x.result.deployments[0].id="invalid";}],[1,x=>{x.result.id=newVersion;}],[1,x=>{x.result.resources.bindings.push(x.result.resources.bindings[0]);}],
 [1,x=>{delete x.result.resources.bindings[0].namespace_id;}],[1,x=>{delete x.result.resources.bindings[1].class_name;}],
 [1,x=>{x.result.resources.bindings[0].namespace_id={private:privateRelease};}],
 [1,x=>{delete x.result.resources.bindings[2].text;}],[1,x=>{delete x.result.resources.bindings[3].json;}],
 [1,x=>{x.result.resources.bindings[4].text=privateRelease;}],
 [1,x=>{x.result.resources.bindings[5].entrypoint="Other";}],[1,x=>{x.result.resources.bindings[5].service="other";}],
 [1,x=>{x.result.resources.script.named_handlers={};}],
 [1,x=>{delete x.result.resources.script.named_handlers[0].name;}],
 [1,x=>{x.result.resources.script.named_handlers[0].handlers="PRIVATE_RELEASE_SENTINEL";}],
 [1,x=>{x.result.resources.script.named_handlers.push(x.result.resources.script.named_handlers[0]);}],
 [1,x=>{x.result.resources.script_runtime.unknown=privateRelease;}],[1,x=>{x.result.resources.bindings[0].type="service";}],[1,x=>{x.result.resources.assets={};}],
 [3,x=>{x.result.deployments[0].id=newDeployment;}],[4,x=>{x.result.id="untrusted";}],
 [5,x=>{x.result.resources.bindings[0].namespace_id="e".repeat(32);}],[5,x=>{x.result.resources.bindings.pop();}],[5,x=>{x.result.resources.bindings[2].text="different";}],
 [5,x=>{x.result.resources.script_runtime.compatibility_date="2026-06-09";}],[5,x=>{x.result.resources.script_runtime.limits={cpu_ms:1};}],
 [5,x=>{x.result.resources.script_runtime.migration_tag="changed";}],[5,x=>{x.result.resources.script.named_handlers[0].name="ChangedExport";}],
 [5,x=>{x.result.resources.script.named_handlers[0].handlers=["alarm"];}],
 [5,x=>{x.result.resources.script.handlers=["fetch"];}],[5,x=>{x.result.resources.script.etag="old-code";}],
 [6,x=>{x.result.deployments[0].versions[0].version_id=newVersion;}],[7,x=>{x.result.id=priorVersion;}],[8,x=>{x.result.versions[0].percentage=99;}],[9,x=>{x.result.deployments[0].id=priorDeployment;}]
])await releaseCase({mutate:r=>change(r[at])},false,at+1);
for (const corrupt of [b=>{delete b.namespace_id;},b=>{b.namespace_id={private:privateRelease};}]) {
 await releaseCase({mutate:r=>{for(const i of [1,5])corrupt(r[i].result.resources.bindings[0]);}},false,2);
}
await releaseCase({mutate:r=>{for(const i of [1,5])delete r[i].result.resources.bindings[1].class_name;}},false,2);
for(const [at,response] of [
 [0,new Response(privateRelease,{status:403})],[4,new Response(privateRelease,{status:500})],[8,new Response(JSON.stringify({success:false,errors:[{code:10220,message:privateRelease}]}),{status:400})],
 [1,new Response("{",{headers:{"content-type":"application/json"}})],[1,new Response("x".repeat(524289),{headers:{"content-type":"application/json"}})],
 [1,new Response(privateRelease,{headers:{"content-type":"text/html"}})],[1,new Response("{}",{headers:{"content-type":"application/json","content-encoding":"gzip"}})],
 [1,new Response("{}",{headers:{"content-type":"application/json","content-length":"524289"}})],[1,new Response("{}",{headers:{"content-type":"application/json","content-length":"1"}})],
 [1,new Response(new ReadableStream({pull(c){c.error(Error(privateRelease));}}),{headers:{"content-type":"application/json"}})]
])await releaseCase({responseAt:at,response},false,at+1);

// FE-RELEASE-06: the final version confirmation reads the uploaded ID directly.
// List order and membership cannot affect it; only a matching result.id passes.
for (const result of [{}, null, {id:priorVersion}, {id:null}, {id:newVersion + "\n"},
 {items:[{id:newVersion}]}, {items:[{id:priorVersion},{id:newVersion}]}]) {
 const rejected = await releaseCase({mutate:r=>{r[7].result=result;}},false,8);
 const error = JSON.parse(rejected.stderr.at(-1));
 assert.equal(error.error,"frontend_release_stopped");
 assert.equal(error.stage,"pre_deploy_latest");assert.equal(error.checkpoint,"result_validation");
 assert.equal(error.uploaded_version,newVersion);assert.equal(error.deploy_attempted,false);
 assert.equal(rejected.calls.filter(c=>c.options.method==="POST" && c.url.includes("/deployments")).length,0);
}
for (const status of [403,404,500]) {
 const rejected = await releaseCase({responseAt:7,response:new Response(privateRelease,{status})},false,8);
 const error = JSON.parse(rejected.stderr.at(-1));
 assert.equal(error.error,"frontend_release_stopped");
 assert.equal(error.stage,"pre_deploy_latest");assert.equal(error.checkpoint,"http_status");
 assert.equal(error.http_status,status);assert.equal(error.uploaded_version,newVersion);
 assert.equal(rejected.calls.filter(c=>c.options.method==="POST" && c.url.includes("/deployments")).length,0);
}

// FE-RELEASE-03: execute the production parser, preserving all gates and the
// one-shot write sequence. Only allowlisted response metadata reaches stderr.
let activationCases = 0;
async function activationCase(options = {}, checkpoint = null) {
 const run = await releaseCase(options, checkpoint === null, checkpoint === null ? 10 : 9);
 const records = run.stderr.map(line => JSON.parse(line));
 const evidence = records[0];
 assert.equal(evidence.stage, "activate");
 assert.deepEqual(Object.keys(evidence).sort(), ["stage", "http_status", "content_type", "top_level_keys",
  "result_id_present", "result_id_uuid", "strategy", "versions_count", "percentages", "errors_keys", "errors_count"].sort());
 assert.ok(!JSON.stringify(records).includes(newDeployment), "evidence never emits the deployment id");
 if (checkpoint !== null) {
  const error = records.at(-1);
  assert.equal(error.checkpoint, checkpoint);
  assert.equal(error.stage, "activate");
  assert.equal(error.outcome, "UNKNOWN_REQUIRES_READBACK");
  assert.equal(error.retry, false);
  assert.equal(run.stdout.length, 0, "UNKNOWN must never produce a success receipt");
  assert.equal(run.calls.filter(call => call.options.method === "POST").length, 2, "no retry or compensating write");
 } else assert.equal(records.length, 1);
 activationCases++;
 return evidence;
}
const activationEvidence = await activationCase();
assert.deepEqual(activationEvidence, {stage:"activate",http_status:200,content_type:"application/json",
 top_level_keys:["success","errors","result"],result_id_present:true,result_id_uuid:true,strategy:"percentage",
 versions_count:1,percentages:[100],errors_keys:[],errors_count:0});
for (const [change, checkpoint] of [
 [x=>{delete x.result;},"missing_id"], [x=>{x.result=null;},"missing_id"],
 [x=>{delete x.result.id;},"missing_id"], [x=>{x.result.id=privateRelease;},"invalid_id"],
 [x=>{x.result.id={token:privateRelease};},"invalid_id"],
 [x=>{x.result.strategy=null;},"invalid_strategy"], [x=>{x.result.strategy=privateRelease;},"invalid_strategy"],
 [x=>{x.result.strategy={token:privateRelease};},"invalid_strategy"],
 [x=>{x.result.versions=null;},"invalid_versions"], [x=>{x.result.versions={token:privateRelease};},"invalid_versions"],
 [x=>{x.result.versions=[];},"invalid_versions"], [x=>{x.result.versions.push({percentage:0});},"invalid_versions"],
 [x=>{delete x.result.versions[0].version_id;},"version_mismatch"],
 [x=>{x.result.versions[0].version_id=priorVersion;},"version_mismatch"],
 [x=>{x.result.versions[0].version_id={token:privateRelease};},"version_mismatch"],
 [x=>{delete x.result.versions[0].percentage;},"percentage_mismatch"],
 [x=>{x.result.versions[0].percentage="100";},"percentage_mismatch"],
 [x=>{x.result.versions[0].percentage={token:privateRelease};},"percentage_mismatch"],
 [x=>{x.result.versions[0].percentage=99;},"percentage_mismatch"],
 [x=>{x.success=false;},"envelope_success"], [x=>{x.errors={token:privateRelease};},"envelope_errors"],
 [x=>{x.errors=[{code:123,message:privateRelease,[privateRelease]:privateRelease}];},"envelope_errors"],
]) await activationCase({mutate:r=>change(r[8])},checkpoint);
// FE-RELEASE-10: Wrangler 4.106.0 types createDeployment's result as { id }.
// Omitted echo fields require the same exact active id/version/100% readback.
let omittedActivationCases = 0;
for (const fields of [["strategy"], ["versions"], ["strategy", "versions"]]) {
 const omit = r => { for (const field of fields) delete r[8].result[field]; };
 await activationCase({mutate:omit}); omittedActivationCases++;
 for (const options of [
  {failAt:9},
  {change:x=>{x.success=false;}}, {change:x=>{x.errors=[{message:privateRelease}];}},
  {change:x=>{x.result.deployments=[];}},
  {change:x=>{x.result.deployments[0].id=priorDeployment;}},
  {change:x=>{x.result.deployments[0].versions[0].version_id=priorVersion;}},
  {change:x=>{x.result.deployments[0].versions[0].percentage=99;}},
  {change:x=>{x.result.deployments[0].versions[0].percentage="100";}},
  {change:x=>{x.result.deployments[0].strategy="other";}},
  {change:x=>{x.result.deployments[0].versions.push({version_id:priorVersion,percentage:0});}},
 ]) {
  const run=await releaseCase({failAt:options.failAt,mutate:r=>{omit(r);options.change?.(r[9]);}},false,10);
  const error=JSON.parse(run.stderr.at(-1));
  assert.equal(error.stage,"readback");assert.equal(error.outcome,"UNKNOWN_REQUIRES_READBACK");
  assert.equal(run.calls.filter(call=>call.options.method==="POST").length,2,"readback failure never retries writes");
  omittedActivationCases++;
 }
 // A missing echo field cannot hide a contradictory field or an invalid id/envelope.
 for (const [change,checkpoint] of [
  [x=>{x.id=privateRelease;},"invalid_id"],
  [x=>{x.strategy="other";},"invalid_strategy"],
  [x=>{x.versions=[];},"invalid_versions"],
  [x=>{x.versions=[{version_id:priorVersion,percentage:100}];},"version_mismatch"],
  [x=>{x.versions=[{version_id:newVersion,percentage:99}];},"percentage_mismatch"],
 ]) { await activationCase({mutate:r=>{omit(r);change(r[8].result);}},checkpoint); omittedActivationCases++; }
 await activationCase({mutate:r=>{omit(r);r[8].errors=[{message:privateRelease}];}},"envelope_errors");
 omittedActivationCases++;
}
console.log(`FE-RELEASE-10 omitted activation/readback: ${omittedActivationCases} cases passed`);
const redacted = await activationCase({mutate:r=>{
 const x=r[8]; x[privateRelease]={token:privateRelease,account:privateRelease,url:"https://invalid/?token="+privateRelease};
 x.result.annotations={token:privateRelease};x.result.versions[0].token=privateRelease;
}});
assert.ok(redacted.top_level_keys.includes("[redacted]"));
const redactedErrors = await activationCase({mutate:r=>{r[8].errors=[{code:123,message:privateRelease,[privateRelease]:privateRelease}];}},"envelope_errors");
assert.deepEqual(redactedErrors.errors_keys,["code","message","[redacted]"]);
assert.equal(redactedErrors.errors_count,1);
await activationCase({mutate:r=>{r[8].errors=null;}});
for (const [response, checkpoint] of [
 [new Response(privateRelease,{status:403,headers:{"content-type":"text/plain; token="+privateRelease}}),"http_status"],
 [new Response(new ReadableStream({start(c){c.error(Error(privateRelease));}}),
  {status:403,headers:{"content-type":"application/json"}}),"http_status"],
 [new Response(new ReadableStream({start(c){c.error(Error(privateRelease));}}),
  {headers:{"content-type":"text/html"}}),"response_content_type"],
 [new Response(privateRelease,{headers:{"content-type":"text/html; token="+privateRelease}}),"response_content_type"],
 [new Response("{}",{headers:{"content-type":"application/json","content-encoding":"gzip"}}),"response_content_encoding"],
 [new Response("{}",{headers:{"content-type":"application/json","content-length":"524289"}}),"response_content_length"],
 [new Response("{}",{headers:{"content-type":"application/json","content-length":"1"}}),"response_length_mismatch"],
 [new Response("x".repeat(524289),{headers:{"content-type":"application/json"}}),"response_size"],
 [new Response("{",{headers:{"content-type":"application/json"}}),"response_json"],
 [new Response(new Uint8Array([255]),{headers:{"content-type":"application/json"}}),"response_utf8"],
 [new Response(new ReadableStream({pull(c){c.error(Error(privateRelease));}}),{headers:{"content-type":"application/json"}}),"response_stream"],
 [new Response(null,{status:204,headers:{"content-type":"application/json"}}),"response_body"],
]) await activationCase({responseAt:8,response},checkpoint);
await activationCase({failAt:8},"request");
await activationCase({responseAt:8,response:new Response(JSON.stringify(wrap(dep(newDeployment,newVersion))), {
 headers:{"content-type":"application/json; token="+privateRelease}})});
console.log(`FE-RELEASE-03 activation evidence/checkpoints: ${activationCases} cases passed`);

assert.match(rollback, /environment: runtime-strategy-switch/);
assert.doesNotMatch(rollback, /actions\/checkout|npm ci|worker\.js|secret put|sync-strategy-profiles/);
const restoreStep = steps.find(step => step.startsWith("Restore fixed pre-release Worker version\n"));
const restoreScript = restoreStep.match(/node --input-type=module <<'JS'\n([\s\S]*?)\n          JS/)?.[1]
  ?.split("\n").map(line => line.slice(10)).join("\n");
assert.ok(restoreScript);
assert.doesNotMatch(rollback, /npx|wrangler.*rollback|force=true|RUNNER_TEMP/);
const RestoreFunction = Object.getPrototypeOf(async function () {}).constructor;
const runRestore = new RestoreFunction("process", "fetch", "console", restoreScript);
const restoreTarget = "2beea000-cce5-43a5-9255-9724f7318e83";
const restoreId = "00000000-0000-4000-8000-000000000001";
const restoreSentinel = "PRIVATE_RESTORE_SENTINEL_DO_NOT_OUTPUT";
const restoreBody = { success: true, errors: [], result: { id: restoreId, strategy: "percentage",
  versions: [{ version_id: restoreTarget, percentage: 100 }], author_email: restoreSentinel, unknown: { secret: restoreSentinel } } };
let restoreCases = 0;
async function restoreCase({ env = {}, status = 200, body = restoreBody, raw, headers = {}, fetchError = false, streamError = false } = {}, expected = true, expectedCalls = 1) {
  const calls = [], stdout = [], stderr = [];
  const process = { env: { GITHUB_REF: "refs/heads/main", RELEASE_SOURCE_SHA: "",
    CLOUDFLARE_ACCOUNT_ID: "a".repeat(32), CLOUDFLARE_API_TOKEN: restoreSentinel, ...env }, exitCode: 0 };
  await runRestore(process, async (url, options) => {
    calls.push({ url, options });
    if (fetchError) throw new Error(restoreSentinel);
    const payload = raw ?? JSON.stringify(body);
    const stream = streamError ? new ReadableStream({ pull(controller) { controller.error(new Error(restoreSentinel)); } }) : payload;
    return new Response(stream, { status, headers: { "content-type": "application/json", ...headers } });
  }, { log: value => stdout.push(value), error: value => stderr.push(value) });
  assert.equal(process.exitCode === 0, expected, stderr.join("\n"));
  assert.equal(calls.length, expectedCalls, "fixed single request; never retry an error or uncertain response");
  assert.ok(!(stdout.join("") + stderr.join("")).includes(restoreSentinel));
  assert.ok(!(stdout.join("") + stderr.join("")).includes("a".repeat(32)));
  if (calls.length) {
    const { url, options } = calls[0];
    assert.equal(url, `https://api.cloudflare.com/client/v4/accounts/${"a".repeat(32)}/workers/scripts/qsl-strategy-switch-console/deployments?force=false`);
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    assert.deepEqual(options.headers, { Authorization: `Bearer ${restoreSentinel}`, Accept: "application/json", "Accept-Encoding": "identity", "Content-Type": "application/json" });
    assert.deepEqual(JSON.parse(options.body), { strategy: "percentage", versions: [{ version_id: restoreTarget, percentage: 100 }],
      annotations: { "workers/message": "Restore verified pre-frontend 2beea000 baseline" } });
  }
  if (expected) assert.deepEqual(JSON.parse(stdout[0]), { status: "restore_response_verified", deployment_id: restoreId, version_id: restoreTarget, percentage: 100, force: false });
  else {
    assert.equal(stdout.length, 0);
    const error = JSON.parse(stderr[0]);
    assert.equal(error.retry, false);
    assert.equal(error.outcome, expectedCalls ? "UNKNOWN_REQUIRES_READBACK" : "NOT_ATTEMPTED");
  }
  restoreCases++;
}
await restoreCase();
for (const env of [{ GITHUB_REF: "refs/heads/unapproved" }, { GITHUB_REF: "refs/tags/main" },
  { RELEASE_SOURCE_SHA: approved }, { RELEASE_FRONTEND_ASSETS: "true" }, { CLOUDFLARE_API_TOKEN: "" }, { CLOUDFLARE_ACCOUNT_ID: "bad" }]) await restoreCase({ env }, false, 0);
// Provider's changed-secret rejection must stop, not trigger Wrangler's force fallback.
await restoreCase({ status: 400, body: { success: false, errors: [{ code: 10220, message: restoreSentinel }] } }, false);
for (const status of [302, 403, 429, 500]) await restoreCase({ status, raw: restoreSentinel }, false);
for (const delta of [{ fetchError: true }, { streamError: true }, { raw: restoreSentinel },
  { headers: { "content-type": "text/html" } }, { headers: { "content-encoding": "gzip" } },
  { headers: { "content-length": "65537" } }, { headers: { "content-length": "12x" } },
  { headers: { "content-length": "1" } }, { raw: "x".repeat(65537) }]) await restoreCase(delta, false);
for (const mutate of [body => { body.success = false; }, body => { body.errors = [{ message: restoreSentinel }]; },
  body => { body.result.id = restoreSentinel; }, body => { body.result.strategy = "other"; },
  body => { body.result.versions[0].version_id = "b".repeat(36); }, body => { body.result.versions[0].percentage = 99; },
  body => { body.result.versions.push(body.result.versions[0]); }]) {
  const body = structuredClone(restoreBody); mutate(body); await restoreCase({ body }, false);
}
await restoreCase({ headers: { "content-length": String(Buffer.byteLength(JSON.stringify(restoreBody))) } });

// FE-RELEASE-11 restores an existing exact version, then verifies the active id/version/100%.
const fe11Target="c8dc4852-fa9d-4d14-bca3-7941587a494f";
let fe11Cases=0;
async function fe11Case({mutate=()=>{},env={},failAt=-1}={},expected=true,count=3){
 const replies=[wrap({id:fe11Target}),wrap({id:restoreId}),wrap({deployments:[dep(restoreId,fe11Target)]})];
 mutate(replies);const calls=[],stdout=[],stderr=[];
 const process={env:{GITHUB_REF:"refs/heads/main",CLOUDFLARE_ACCOUNT_ID:"a".repeat(32),
  CLOUDFLARE_API_TOKEN:restoreSentinel,ROLLBACK_VERSION:fe11Target,...env},exitCode:0};
 await runRestore(process,async(url,options)=>{const i=calls.length;calls.push({url,options});
  if(i===failAt)throw Error(restoreSentinel);assert.ok(i<3,"never retry");
  return new Response(JSON.stringify(replies[i]),{headers:{"content-type":"application/json"}});
 },{log:x=>stdout.push(x),error:x=>stderr.push(x)});
 assert.equal(process.exitCode===0,expected,stderr.join("\n"));assert.equal(calls.length,count);
 assert.ok(!JSON.stringify({stdout,stderr}).includes(restoreSentinel));
 for(const [i,{url,options}]of calls.entries()){
  assert.equal(url,`https://api.cloudflare.com/client/v4/accounts/${"a".repeat(32)}/workers/scripts/qsl-strategy-switch-console`+
   [`/versions/${fe11Target}`,"/deployments?force=false","/deployments?page=1&per_page=10"][i]);
  assert.equal(options.redirect,"error");assert.equal(options.method,i===1?"POST":"GET");
  assert.equal(options.headers["Accept-Encoding"],"identity");
  if(i===1)assert.deepEqual(JSON.parse(options.body).versions,[{version_id:fe11Target,percentage:100}]);
  else assert.equal(options.body,undefined);
 }
 if(expected){assert.equal(JSON.parse(stdout[0]).version_id,fe11Target);assert.equal(JSON.parse(stdout[0]).percentage,100);}
 else{assert.equal(stdout.length,0);assert.equal(JSON.parse(stderr[0]).outcome,count>1?"UNKNOWN_REQUIRES_READBACK":"NOT_ATTEMPTED");}
 fe11Cases++;
}
await fe11Case();
for(const env of [{ROLLBACK_VERSION:"a".repeat(36)},{GITHUB_REF:"refs/heads/other"},{RELEASE_SOURCE_SHA:pr764Source},
 {RELEASE_FRONTEND_ASSETS:"true"}])await fe11Case({env},false,0);
await fe11Case({mutate:r=>r[0].result.id=priorVersion},false,1);
for(const mutate of [r=>r[2].result.deployments[0].versions[0].version_id=priorVersion,
 r=>r[2].result.deployments[0].versions[0].percentage=99,r=>r[2].result.deployments[0].id=priorDeployment,
 r=>r[2].result.deployments[0].versions.push({version_id:priorVersion,percentage:0}),
 r=>r[2].result.deployments=[]])await fe11Case({mutate},false,3);
for(let i=0;i<3;i++)await fe11Case({failAt:i},false,i+1);
console.log(`PR764 exact FE-RELEASE-11 restore: ${fe11Cases} cases passed`);

const dailyRestoreTarget="06043e24-f8c9-4129-8c59-abb9957217bf";
const dailyCurrentVersion="26996cc3-732a-4774-af02-b46842913d36";
const dailyCurrentDeployment="62ff9408-050a-442a-afa9-884405132768";
async function dailyRestoreCase({mutate=()=>{},env={},failAt=-1}={},expected=true,count=6){
 const replies=[wrap({id:dailyRestoreTarget}),wrap({deployments:[dep(dailyCurrentDeployment,dailyCurrentVersion)]}),
  wrap({items:[{id:dailyCurrentVersion},{id:dailyRestoreTarget}]}),wrap({deployments:[dep(dailyCurrentDeployment,dailyCurrentVersion)]}),
  wrap({id:restoreId}),wrap({deployments:[dep(restoreId,dailyRestoreTarget)]})];
 mutate(replies);const calls=[],stdout=[],stderr=[];
 const process={env:{GITHUB_REF:"refs/heads/main",CLOUDFLARE_ACCOUNT_ID:"a".repeat(32),
  CLOUDFLARE_API_TOKEN:restoreSentinel,ROLLBACK_VERSION:dailyRestoreTarget,...env},exitCode:0};
 await runRestore(process,async(url,options)=>{const i=calls.length;calls.push({url,options});
  if(i===failAt)throw Error(restoreSentinel);assert.ok(i<replies.length,"no retry");
  return new Response(JSON.stringify(replies[i]),{headers:{"content-type":"application/json"}});
 },{log:x=>stdout.push(x),error:x=>stderr.push(x)});
 assert.equal(process.exitCode===0,expected,stderr.join("\n")); assert.equal(calls.length,count);
 assert.ok(!JSON.stringify({stdout,stderr}).includes(restoreSentinel));
 assert.equal(calls.filter(call=>call.options.method==="POST").length,count>=5?1:0);
 for(const call of calls)assert.equal(call.options.headers["Accept-Encoding"],"identity");
 if(count>=5){assert.ok(calls[4].url.endsWith('/deployments?force=false'));
  assert.deepEqual(JSON.parse(calls[4].options.body).versions,[{version_id:dailyRestoreTarget,percentage:100}]);}
 if(expected)assert.equal(JSON.parse(stdout[0]).version_id,dailyRestoreTarget);
 else assert.equal(JSON.parse(stderr[0]).outcome,count>=5?"UNKNOWN_REQUIRES_READBACK":"NOT_ATTEMPTED");
}
await dailyRestoreCase();
await dailyRestoreCase({mutate:r=>r[0].result.id=priorVersion},false,1);
for(const index of [1,3])await dailyRestoreCase({mutate:r=>r[index].result.deployments[0].versions[0].version_id=priorVersion},false,index+1);
await dailyRestoreCase({mutate:r=>r[2].result.items[0].id=priorVersion},false,3);
await dailyRestoreCase({mutate:r=>r[2].result.items[1].id=priorVersion},false,3);
await dailyRestoreCase({mutate:r=>r[5].result.deployments[0].versions[0].percentage=99},false,6);
for(let i=0;i<6;i++)await dailyRestoreCase({failAt:i},false,i+1);

// Execute the exact workflow body with fake HTTP, not a rewritten projection.
const script = preflight.match(/node --input-type=module <<'JS'\n([\s\S]*?)\n          JS/)?.[1]
  ?.split("\n").map(line => line.slice(10)).join("\n");
assert.ok(script);
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const run = new AsyncFunction("process", "fetch", "console", script);
const versionId = "c88234c2-292a-40d4-b624-500f145e3f7d";
const deploymentId = "00000000-0000-4000-8000-000000000001";
const timestamp = "2026-10-17T04:58:15.5561237Z";
const sentinel = "PRIVATE_SENTINEL_DO_NOT_OUTPUT";
const deployment = { id: deploymentId, created_on: timestamp, strategy: "percentage",
  versions: [{ version_id: versionId, percentage: 100 }], author_email: sentinel,
  annotations: { "workers/message": sentinel }, unknown: { secret: sentinel } };
const version = { id: versionId, metadata: { created_on: timestamp, author_email: sentinel }, resources: { bindings: [sentinel] } };
const normal = [{ success: true, result: { deployments: [deployment] } }, { success: true, result: { items: [version] } }];
let cases = 0;
async function execute(responses = normal, envDelta = {}) {
  const calls = [], stdout = [], stderr = [];
  const process = { env: { CLOUDFLARE_API_TOKEN: sentinel, CLOUDFLARE_ACCOUNT_ID: "a".repeat(32), ...envDelta }, exitCode: 0 };
  await run(process, async (url, options) => {
    calls.push({ url, method: options.method });
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, `Bearer ${sentinel}`);
    assert.ok(options.signal instanceof AbortSignal);
    const response = responses[calls.length - 1];
    if (response instanceof Error) throw response;
    if (response instanceof Response) return response;
    assert.ok(calls.length <= responses.length, "no retry or page expansion");
    return new Response(JSON.stringify(response), { headers: { "content-type": "application/json" } });
  }, { log: value => stdout.push(value), error: value => stderr.push(value) });
  cases++;
  assert.ok(!JSON.stringify({ stdout, stderr }).includes(sentinel), "neither response nor auth/error text may escape");
  return { process, calls, stdout, stderr };
}
const success = await execute();
assert.equal(success.process.exitCode, 0);
assert.deepEqual(success.calls, [
  { url: `https://api.cloudflare.com/client/v4/accounts/${"a".repeat(32)}/workers/scripts/qsl-strategy-switch-console/deployments?page=1&per_page=10`, method: "GET" },
  { url: `https://api.cloudflare.com/client/v4/accounts/${"a".repeat(32)}/workers/scripts/qsl-strategy-switch-console/versions?page=1&per_page=10`, method: "GET" },
]);
assert.deepEqual(JSON.parse(success.stdout[0]), {
  ok: true, worker: "qsl-strategy-switch-console", read_only: true,
  active: { id: deploymentId, created_on: timestamp, versions: [{ version_id: versionId, percentage: 100 }] },
  recent_deployments: [{ id: deploymentId, created_on: timestamp, versions: [{ version_id: versionId, percentage: 100 }] }],
  recent_versions: [{ id: versionId, created_on: timestamp }],
  active_versions_in_first_version_page: true, rollback_compatibility: "NOT_VERIFIED", next_pages_read: false,
});
const privateBaseline = await execute(normal, { PRIVATE_RELEASE_CHECK: "baseline", PLATFORM_CONTROL_EXPECTED_VERSION: versionId });
assert.equal(privateBaseline.process.exitCode, 0);
assert.deepEqual(JSON.parse(privateBaseline.stdout[0]), { ok: true, read_only: true, matched: true, percentage: 100 });
assert.ok(!JSON.stringify(privateBaseline.stdout).includes(versionId));
const older = "00000000-0000-4000-8000-000000000007";
const resources = { bindings: [{ name: "SYNTHETIC", type: "secret_text" }], script_runtime: { compatibility_date: "2026-06-08" }, script: { handlers: [] } };
const flowFlag = {name:"CONSOLE_EXTERNAL_FLOW_ENABLED",type:"plain_text",text:"true"};
const flowBaseline = await execute([...normal,{success:true,result:{id:versionId,resources}}], {PRIVATE_RELEASE_CHECK:"baseline",PLATFORM_CONTROL_EXPECTED_VERSION:versionId,EXTERNAL_FLOW_ENABLE:"true"});
assert.equal(flowBaseline.process.exitCode,0);
const flowCandidate = await execute([...normal,{success:true,result:{id:versionId,resources:{...resources,bindings:[...resources.bindings,flowFlag]}}},{success:true,result:{id:older,resources}}], {PRIVATE_RELEASE_CHECK:"candidate",PLATFORM_CONTROL_EXPECTED_VERSION:older,EXTERNAL_FLOW_ENABLE:"true"});
assert.equal(flowCandidate.process.exitCode,0);
assert.equal(JSON.parse(flowCandidate.stdout[0]).external_flow_enabled,true);
for (const flag of [{name:"CONSOLE_EXTERNAL_FLOW_ENABLED",type:"plain_text",text:"true"},{name:"CONSOLE_EXTERNAL_FLOW_ENABLED",type:"secret_text"}]) {
 const rejected = await execute([...normal,{success:true,result:{id:versionId,resources:{...resources,bindings:[flag]}}}], {PRIVATE_RELEASE_CHECK:"baseline",PLATFORM_CONTROL_EXPECTED_VERSION:versionId,EXTERNAL_FLOW_ENABLE:"true"});
 assert.equal(rejected.process.exitCode,1);
}
const drifted = await execute([...normal,{success:true,result:{id:versionId,resources:{...resources,bindings:[...resources.bindings,flowFlag],script_runtime:{compatibility_date:"2020-01-01"}}}},{success:true,result:{id:older,resources}}], {PRIVATE_RELEASE_CHECK:"candidate",PLATFORM_CONTROL_EXPECTED_VERSION:older,EXTERNAL_FLOW_ENABLE:"true"});
assert.equal(drifted.process.exitCode,1);
assert.equal(evaluate(rollbackGate,{rollback_to_pre_release:true,external_flow_enable:true}),false);
const privateCandidate = await execute([...normal, { success: true, result: { id: versionId, resources } }, { success: true, result: { id: older, resources } }],
  { PRIVATE_RELEASE_CHECK: "candidate", PLATFORM_CONTROL_EXPECTED_VERSION: older });
assert.equal(privateCandidate.process.exitCode, 0);
assert.deepEqual(JSON.parse(privateCandidate.stdout[0]), { ok: true, read_only: true, matched: true, bindings_equal: true, runtime_equal: true, percentage: 100 });
assert.ok(!JSON.stringify(privateCandidate.stdout).includes(versionId));
assert.ok(!JSON.stringify(privateCandidate.stdout).includes(older));
async function failure(responses, envDelta, expectedCalls = 1) {
  const result = await execute(responses, envDelta);
  assert.equal(result.process.exitCode, 1);
  assert.equal(result.stdout.length, 0, "no partial success output");
  assert.equal(result.stderr.length, 1, "one bounded diagnostic only");
  const last = responses[expectedCalls - 1];
  const error = JSON.parse(result.stderr[0]);
  assert.deepEqual({ ok: error.ok, error: error.error, stage: error.stage, http_status: error.http_status }, { ok: false, error: "worker_preflight_failed",
    stage: ["configuration", "deployments", "versions"][expectedCalls],
    http_status: expectedCalls === 0 || last instanceof Error ? null : last instanceof Response ? last.status : 200,
  });
  assert.match(error.checkpoint, /^[a-z0-9_]{1,40}$/, "a fixed checkpoint identifies the failing contract without exception text");
  assert.ok(error.response_shape && typeof error.response_shape === "object");
  assert.equal(result.calls.length, expectedCalls);
  return error;
}
await failure(normal, { CLOUDFLARE_API_TOKEN: "" }, 0);
await failure(normal, { CLOUDFLARE_ACCOUNT_ID: "../" + sentinel }, 0);
await failure([new Error(sentinel)]);
await failure([new Response(sentinel, { status: 403 })]);
await failure([new Response(sentinel, { status: 302, headers: { location: "https://example.invalid/" } })]);
await failure([new Response(sentinel, { headers: { "content-type": "text/html" } })]);
await failure([new Response("{", { headers: { "content-type": "application/json" } })]);
await failure([{ success: false, errors: [{ message: sentinel }] }]);
await failure([{ success: true, result: { deployments: [] } }]);
await failure([{ success: true, result: { deployments: Array(11).fill(deployment) } }]);
await failure([{ success: true, result: { deployments: [{ ...deployment, id: sentinel }] } }]);
await failure([{ success: true, result: { deployments: [{ ...deployment, created_on: sentinel }] } }]);
await failure([{ success: true, result: { deployments: [{ ...deployment, versions: [{ version_id: versionId, percentage: 99 }] }] } }]);
await failure([{ success: true, result: { deployments: [{ ...deployment, versions: [deployment.versions[0], deployment.versions[0]] }] } }]);
await failure([new Response(" ".repeat(65537), { headers: { "content-type": "application/json" } })]);
await failure([new Response(new Uint8Array([0xff]), { headers: { "content-type": "application/json" } })]);
await failure([new Response(new ReadableStream({ start(controller) { controller.error(new Error(sentinel)); } }), { headers: { "content-type": "application/json" } })]);
await failure([normal[0], new Error(sentinel)], {}, 2);
await failure([normal[0], { success: true, result: { items: [{ ...version, id: sentinel }] } }], {}, 2);
const noRecentVersion = await execute([normal[0], { success: true, result: { items: [] } }]);
assert.equal(JSON.parse(noRecentVersion.stdout[0]).active_versions_in_first_version_page, false, "a missing page witness must not be invented or trigger pagination");
const gradual = await execute([{ success: true, result: { deployments: [{ ...deployment, versions: [
  { version_id: versionId, percentage: 60 }, { version_id: deploymentId, percentage: 40 },
] }] } }, normal[1]]);
assert.equal(JSON.parse(gradual.stdout[0]).active.versions.length, 2, "preserve split traffic, never infer a single rollback");

// Minimal projections of the provider's published 200 examples, not a live response.
// https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/deployments/methods/list/
// https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/versions/methods/list/
const officialExamples = await execute([
  { success: true, result: { deployments: [{ id: "182bd5e5-6e1a-4fe4-a799-aa6d9a6ab26e", created_on: "2019-12-27T18:11:19.117Z",
    versions: [{ version_id: "023e105f-2a42-4f8b-a1c1-73f6a2a30c0f", percentage: 100 }] }] } },
  { success: true, result: { items: [{ id: "18f97339-c287-4872-9bdd-e2135c07ec12", metadata: { created_on: "2022-11-08T17:19:29.176266Z" } }] } },
]);
assert.equal(officialExamples.process.exitCode, 0);
// The documented date-time format includes numeric offsets (RFC 3339 section 5.6).
for (const dateTime of ["2026-10-17T12:58:15.5561237+08:00", "2026-10-16t23:28:15.5561237-05:30", "2026-10-17t04:58:15z"]) {
  const result = await execute([{ success: true, result: { deployments: [{ ...deployment, created_on: dateTime }] } }, normal[1]]);
  assert.equal(result.process.exitCode, 0, "valid explicit offsets must not fail a UTC-only regex");
  assert.equal(JSON.parse(result.stdout[0]).active.created_on, dateTime, "retain original precision and offset");
}
for (const bad of [null, {}, "2026-02-30T00:00:00Z", "2025-02-29T00:00:00+01:00", "2026-10-17T24:00:00Z", "2026-10-17T04:58:15+24:00", "2026-10-17T04:58:15+08:60", "2026-10-17T04:58:15Z\n"]) {
  const error = await failure([{ success: true, result: { deployments: [{ ...deployment, created_on: bad }] } }]);
  assert.equal(error.checkpoint, "deployment_time");
}
const hiddenKey = await failure([{ success: true, result: { [sentinel]: [sentinel] }, [sentinel]: sentinel }]);
assert.equal(hiddenKey.checkpoint, "deployments_list");
assert.deepEqual(hiddenKey.response_shape, {
  envelope: { type: "object", fields: { success: { type: "boolean" }, result: { type: "object", fields: {}, other_key_count: 1 } }, other_key_count: 1 },
  result: { type: "object", fields: {}, other_key_count: 1 },
});
const wrongEnvelope = await failure([null]);
assert.equal(wrongEnvelope.checkpoint, "envelope_success");
assert.deepEqual(wrongEnvelope.response_shape, { envelope: { type: "null" } });
const streamFailure = await failure([new Response(new ReadableStream({ start(controller) { controller.error(new Error(sentinel)); } }), { headers: { "content-type": "application/json" } })]);
assert.equal(streamFailure.checkpoint, "response_body");
// The pinned Wrangler accepts 0..100, including an explicitly idle version.
// https://github.com/cloudflare/workers-sdk/blob/wrangler%404.106.0/packages/wrangler/src/versions/deploy.ts#L570
// This fixture is not the value from the earlier safe live diagnostic.
for (const percentages of [[0, 100], [100, 0]]) {
  const result = await execute([{ success: true, result: { deployments: [{ ...deployment, versions: [
    { version_id: versionId, percentage: percentages[0] }, { version_id: deploymentId, percentage: percentages[1] },
  ] }] } }, normal[1]]);
  assert.equal(result.process.exitCode, 0, "an idle version must not invalidate a complete deployment");
  assert.deepEqual(JSON.parse(result.stdout[0]).active.versions.map(v => v.percentage), percentages, "preserve the zero weight without calling it positive traffic");
}
for (const percentage of [-0.01, 100.01, "0", null, false]) {
  const error = await failure([{ success: true, result: { deployments: [{ ...deployment, versions: [
    { version_id: versionId, percentage }, { version_id: deploymentId, percentage: 100 },
  ] }] } }]);
  assert.equal(error.checkpoint, "deployment_percentage");
}
const zeroTotal = await failure([{ success: true, result: { deployments: [{ ...deployment, versions: [
  { version_id: versionId, percentage: 0 }, { version_id: deploymentId, percentage: 0 },
] }] } }]);
assert.equal(zeroTotal.checkpoint, "deployment_percentage_total", "all-zero traffic is still invalid");
console.log(`console_deploy_safety_validation: PASS (manual-only; 16 original write gates; exclusive preflight/deploy/restore; 2 exact Binance gates; ${cases} offline reader cases; ${sourceCases} source cases; ${restoreCases} restore cases; ${overlayCases} overlay cases; ${configCases} config cases; ${releaseCases} isolated release cases; ${schemaCases} schema readback cases)`);

// Offline-only comparator coverage is part of the existing release safety gate.
await import('./console_version_comparator_validation.mjs');
