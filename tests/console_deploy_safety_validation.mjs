import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { previousVersion, rollback } from "../scripts/console_rollback.mjs";

const workflow = readFileSync(new URL("../.github/workflows/deploy-strategy-switch-console.yml", import.meta.url), "utf8");
const triggers = workflow.slice(workflow.indexOf("\non:\n"), workflow.indexOf("\npermissions:"));
const jobs = Object.fromEntries(workflow.split("\njobs:\n")[1].split(/^(?=  \w+:\n)/m)
  .map(text => [text.match(/^  (\w+):/)[1], text]));

test("only a manual run can deploy, and every input is off by default", () => {
  assert.deepEqual([...triggers.matchAll(/^  (\w+):/gm)].map(match => match[1]), ["workflow_dispatch"]);
  const inputs = [...triggers.matchAll(/^      (\w+):\n((?:        .+\n?)+)/gm)];
  assert.deepEqual(inputs.map(match => match[1]),
    ["render_and_compare_only", "sync_secrets", "sync_strategy_profiles", "rollback_to_previous"]);
  for (const [, name, block] of inputs) assert.match(block, /type: boolean\n        default: false/, name);
});

test("deploy and rollback need the approval, which exists only on main", () => {
  assert.deepEqual(Object.keys(jobs), ["approve_deploy", "deploy", "rollback", "verify"]);
  assert.match(jobs.approve_deploy, /environment: runtime-strategy-switch-deploy-approval/);
  assert.match(jobs.approve_deploy, /^    if: .*github\.ref == 'refs\/heads\/main'/m);
  for (const name of ["deploy", "rollback"]) assert.match(jobs[name], /^    needs: approve_deploy$/m);
  const gate = jobs.deploy.match(/^    if: (.+)$/m)[1];
  assert.match(gate, /inputs\.render_and_compare_only && needs\.approve_deploy\.result == 'skipped'/);
  assert.match(gate, /needs\.approve_deploy\.result == 'success' && !inputs\.rollback_to_previous/);
  assert.doesNotMatch(jobs.rollback.match(/^    if: (.+)$/m)[1], /always\(\)|cancelled\(\)/, "a skipped approval must skip the rollback");
  assert.match(jobs.verify, /^    needs: \[deploy, rollback\]$/m);
});

test("the deploy publishes the checked-out main source only", () => {
  assert.doesNotMatch(workflow, /source_sha|git (?:-c \S+ )?checkout|git apply/);
  assert.equal(workflow.match(/wrangler@[\d.]+ deploy /g).length, 1);
  assert.doesNotMatch(workflow, /--force|continue-on-error/);
  for (const [file] of workflow.matchAll(/(?:tests|scripts|python\/scripts)\/[\w./-]+\.(?:mjs|py|sh)/g)) {
    assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), file);
  }
});

const id = digit => `${String(digit).repeat(8)}-0000-4000-8000-000000000000`;
const deployment = (deploymentId, version) => ({ id: id(deploymentId), versions: [{ version_id: id(version), percentage: 100 }] });
const env = { GITHUB_REF: "refs/heads/main", CLOUDFLARE_API_TOKEN: "SECRET_SENTINEL", CLOUDFLARE_ACCOUNT_ID: "a".repeat(32) };

function cloudflare({ history, post = 200, applies = true }) {
  const calls = [];
  const deployments = [...history];
  return { calls, fetch: async (url, options) => {
    calls.push({ url, method: options.method ?? "GET", body: options.body && JSON.parse(options.body) });
    if (options.method === "POST") {
      if (applies) deployments.unshift({ id: id(9), versions: JSON.parse(options.body).versions });
      return Response.json({ success: post === 200, result: {}, errors: [{ message: "PRIVATE_PROVIDER_TEXT" }] }, { status: post });
    }
    return Response.json({ success: true, result: { deployments } });
  } };
}

test("the previous version skips repeated and split deployments", () => {
  const split = { id: id(3), versions: [{ version_id: id(7), percentage: 50 }, { version_id: id(8), percentage: 50 }] };
  assert.deepEqual(previousVersion([deployment(1, 5), deployment(2, 5), split, deployment(4, 6)]), { current: id(5), target: id(6) });
  assert.equal(previousVersion([split, deployment(4, 6)]), null, "an unclear live version stops the rollback");
  for (const history of [undefined, [], [deployment(1, 5)], [deployment(1, 5), deployment(2, 5)]]) assert.equal(previousVersion(history), null);
});

test("rollback sends one request without force and reads the result back", async () => {
  const api = cloudflare({ history: [deployment(1, 5), deployment(2, 6)] });
  assert.deepEqual(await rollback({ env, fetch: api.fetch }), { status: "restored", replaced_version: id(5), version: id(6) });
  assert.deepEqual(api.calls.map(call => call.method), ["GET", "POST", "GET"]);
  assert.match(api.calls[1].url, /\/qsl-strategy-switch-console\/deployments\?force=false$/);
  assert.deepEqual(api.calls[1].body.versions, [{ version_id: id(6), percentage: 100 }]);
});

test("a failed rollback is never retried or reported as done, and prints nothing private", async () => {
  const history = [deployment(1, 5), deployment(2, 6)];
  for (const options of [{ history, post: 500 }, { history, applies: false }]) {
    const api = cloudflare(options);
    const result = await rollback({ env, fetch: api.fetch });
    assert.equal(result.status, "failed");
    assert.equal(result.outcome, "UNKNOWN_CHECK_LIVE_VERSION");
    assert.equal(api.calls.filter(call => call.method === "POST").length, 1);
    assert.doesNotMatch(JSON.stringify(result), /SECRET_SENTINEL|PRIVATE_PROVIDER_TEXT/);
  }
  for (const [changed, options] of [[{}, { history: [deployment(1, 5)] }], [{ GITHUB_REF: "refs/heads/other" }, { history }], [{ CLOUDFLARE_API_TOKEN: "" }, { history }]]) {
    const api = cloudflare(options);
    assert.equal((await rollback({ env: { ...env, ...changed }, fetch: api.fetch })).outcome, "NOT_ATTEMPTED");
    assert.equal(api.calls.filter(call => call.method === "POST").length, 0);
  }
});
