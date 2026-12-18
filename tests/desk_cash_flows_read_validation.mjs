import assert from "node:assert/strict";
import { listAccountCashFlowsResponse, saveAccountCashFlowResponse } from "../web/strategy-switch-console/application/runtime_control_config/http.js";

const OPTIONS = {
  options: {
    ibkr: [{ key: "soxl", target_name: "soxl-live" }],
    firstrade: [{ key: "live", target_name: "firstrade-live" }],
  },
};

function makeReq(query = "?target_id=ibkr/soxl", method = "GET") {
  return new Request(`https://console.example/api/desk/cash-flows${query}`, { method });
}

{
  const res = await listAccountCashFlowsResponse(makeReq("", "POST"), {}, {});
  assert.equal(res.status, 405);
}
{
  const res = await listAccountCashFlowsResponse(makeReq(), {}, { readSession: async () => null });
  assert.equal(res.status, 401);
}
{
  const res = await listAccountCashFlowsResponse(makeReq(), {}, { readSession: async () => ({ login: "u", admin: false }) });
  assert.equal(res.status, 403);
}
{
  const res = await listAccountCashFlowsResponse(makeReq("?target_id=bad"), {}, {
    readSession: async () => ({ login: "owner", admin: true }),
    loadAccountOptions: async () => OPTIONS,
  });
  assert.equal(res.status, 400);
}
{
  const res = await listAccountCashFlowsResponse(makeReq("?target_id=ibkr/missing"), {}, {
    readSession: async () => ({ login: "owner", admin: true }),
    loadAccountOptions: async () => OPTIONS,
  });
  assert.equal(res.status, 404);
}
{
  const store = new Map([
    ["account_external_flows_auto:ibkr/soxl", [
      { id: "auto:ref1", source_ref: "ref1", date: "2026-12-05", type: "deposit", amount: 50, currency: "HKD" },
      { id: "auto:ref2", source_ref: "ref2", date: "2026-12-10", type: "deposit", amount: 100, currency: "USD" },
    ]],
    ["account_cash_flows:ibkr/soxl", [
      { id: "cf_dup", date: "2026-12-10", type: "deposit", amount: 100, currency: "USD", note: "duplicate of auto" },
      { id: "cf_manual_1", date: "2026-12-12", type: "withdrawal", amount: 25, currency: "USD", note: "manual test" },
    ]],
  ]);
  const res = await listAccountCashFlowsResponse(makeReq("?target_id=ibkr/soxl-live"), {}, {
    readSession: async () => ({ login: "owner", admin: true }),
    loadAccountOptions: async () => OPTIONS,
    readConfigJson: async (_env, key) => store.get(key) ?? null,
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.target_id, "ibkr/soxl");
  assert.equal(body.flows.length, 3);
  assert.deepEqual(body.flows.map((f) => [f.date, f.origin, f.currency, f.deletable]), [
    ["2026-12-12", "manual", "USD", true],
    ["2026-12-10", "auto", "USD", false],
    ["2026-12-05", "auto", "HKD", false],
  ]);
  const delRes = await saveAccountCashFlowResponse(
    new Request("https://console.example/api/desk/cash-flows", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://console.example" },
      body: JSON.stringify({ action: "delete", target_id: "ibkr/soxl-live", id: "cf_manual_1" }),
    }),
    {},
    {
      requireSameOrigin: () => {},
      readSession: async () => ({ login: "owner", admin: true }),
      loadAccountOptions: async () => OPTIONS,
      readConfigJson: async (_env, key) => store.get(key) ?? null,
      writeConfigJson: async (_env, key, val) => { store.set(key, val); },
    },
  );
  assert.equal(delRes.status, 200);
  const delBody = await delRes.json();
  assert.equal(delBody.ok, true);
  assert.equal(delBody.target_id, "ibkr/soxl");

  // Save fx_conversion overlay for the auto-synced HKD deposit and verify GET merges it without duplicating.
  const fxSave = await saveAccountCashFlowResponse(
    new Request("https://console.example/api/desk/cash-flows", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://console.example" },
      body: JSON.stringify({
        action: "add",
        target_id: "ibkr/soxl-live",
        date: "2026-12-05",
        type: "deposit",
        amount: 50,
        currency: "HKD",
        fx_conversion: { to: "USD", rate: 0.1285 },
      }),
    }),
    {},
    {
      requireSameOrigin: () => {},
      readSession: async () => ({ login: "owner", admin: true }),
      loadAccountOptions: async () => OPTIONS,
      readConfigJson: async (_env, key) => store.get(key) ?? null,
      writeConfigJson: async (_env, key, val) => { store.set(key, val); },
    },
  );
  assert.equal(fxSave.status, 200);
  const fxRead = await listAccountCashFlowsResponse(makeReq("?target_id=ibkr/soxl"), {}, {
    readSession: async () => ({ login: "owner", admin: true }),
    loadAccountOptions: async () => OPTIONS,
    readConfigJson: async (_env, key) => store.get(key) ?? null,
  });
  const fxBody = await fxRead.json();
  assert.equal(fxBody.flows.length, 2, "FX overlay merges onto auto row without duplicating");
  const hkdFlow = fxBody.flows.find((f) => f.currency === "HKD");
  assert.equal(hkdFlow.origin, "auto");
  assert.deepEqual(hkdFlow.fx_conversion, { to: "USD", rate: 0.1285 });
  assert.ok(hkdFlow.fx_override_id, "returns manual fx_override_id so it can be cleared");
}

console.log("desk_cash_flows_read_validation: PASS");
