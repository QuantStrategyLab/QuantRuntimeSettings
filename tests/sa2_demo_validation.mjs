import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(new URL("../web/strategy-switch-console/package.json", import.meta.url));
const Ajv2020 = require("ajv/dist/2020").default;
const addFormats = require("ajv-formats");

const loadJson = (relPath) => JSON.parse(readFileSync(new URL(relPath, import.meta.url), "utf8"));

const ordersFillsSchema = loadJson("../schemas/qsl-authoritative-orders-fills.v1.schema.json");
const demoFixture = loadJson("./fixtures/sa2/sa2_demo_cases.json");

const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false });
addFormats(ajv);
const validateOrdersFillsSchema = ajv.compile(ordersFillsSchema);

const caseArgIndex = process.argv.indexOf("--case");
const requestedCase = caseArgIndex >= 0 ? process.argv[caseArgIndex + 1] : null;

const handlers = {
  async "SA2-D3"() {
    const {
      applyOrderUnknownObservation,
      checkSymbolOrderAllowed,
      createOrderUnknownLockStore,
      deserializeOrderUnknownLockStore,
      lockedSymbolsForAccount,
      serializeOrderUnknownLockStore,
    } = await import(
      "../web/strategy-switch-console/application/orders_fills/order_unknown_lock.js"
    );
    const { evaluateAuthoritativeOrdersAndFills } = await import(
      "../web/strategy-switch-console/application/orders_fills/helpers.js"
    );
    const spec = demoFixture.cases["SA2-D3"];
    let store = createOrderUnknownLockStore();
    store = applyOrderUnknownObservation(store, spec.timeout_submission);
    const serialized = JSON.stringify(serializeOrderUnknownLockStore(store));
    // Simulate DO/store process restart
    const reloaded = deserializeOrderUnknownLockStore(JSON.parse(serialized));

    const identity = {
      broker: spec.timeout_submission.broker,
      environment: spec.timeout_submission.environment,
      account: spec.timeout_submission.account,
    };
    const tqqqCheck = checkSymbolOrderAllowed(reloaded, { ...identity, symbol: "TQQQ" });
    assert.equal(tqqqCheck.allowed, false);
    assert.equal(tqqqCheck.query_target.by, spec.expected.query_target_pre_ack_by);
    assert.equal(tqqqCheck.query_target.client_order_id, spec.timeout_submission.client_order_id);
    assert.equal(tqqqCheck.query_target.broker_order_id, null);

    // Non-terminal update must NOT clear the ORDER-UNKNOWN lock
    const stillLocked = applyOrderUnknownObservation(reloaded, spec.non_terminal_followup);
    assert.deepEqual(lockedSymbolsForAccount(stillLocked, identity), spec.expected.locked_symbols);

    const ordersState = evaluateAuthoritativeOrdersAndFills(
      {
        ...identity,
        as_of: "2026-11-24T15:00:00.000Z",
        evaluated_at: "2026-11-24T15:00:05.000Z",
        origin: "synthetic",
        source_class: "paper_broker",
        evidence_ref: "sa2:demo:d3-eval",
        domains: {
          submissions: {
            domain_capability: "supported",
            as_of: "2026-11-24T15:00:00.000Z",
            source: "longbridge_paper_orders",
            scope: "account_submissions",
            cap: 512,
            completeness: "complete",
            truncated: false,
            records: [spec.timeout_submission],
          },
          executions: {
            domain_capability: "supported",
            as_of: "2026-11-24T15:00:00.000Z",
            source: "longbridge_paper_fills",
            scope: "account_executions",
            cap: 512,
            completeness: "complete",
            truncated: false,
            records: [],
          },
          cutoff_open_orders: {
            domain_capability: "supported",
            as_of: "2026-11-24T15:00:00.000Z",
            source: "longbridge_paper_open",
            scope: "cutoff_open_orders",
            cap: 512,
            completeness: "complete",
            truncated: false,
            records: [spec.non_terminal_followup],
          },
        },
      },
      { lockStore: stillLocked },
    );
    assert.ok(validateOrdersFillsSchema(ordersState), ajv.errorsText(validateOrdersFillsSchema.errors));
    assert.deepEqual(ordersState.order_unknown_symbols, spec.expected.locked_symbols);
    assert.equal(ordersState.summary.k_pend_usd, spec.expected.k_pend_locked_usd);
    assert.equal(ordersState.summary.k_pend_release_allowed, false);

    // Terminal broker evidence clears lock and allows release when cutoff open orders are complete & empty
    const clearedStore = applyOrderUnknownObservation(stillLocked, spec.terminal_resolution);
    assert.deepEqual(lockedSymbolsForAccount(clearedStore, identity), []);
    const afterTerminal = evaluateAuthoritativeOrdersAndFills(
      {
        ...identity,
        as_of: "2026-11-24T15:01:00.000Z",
        evaluated_at: "2026-11-24T15:01:05.000Z",
        origin: "synthetic",
        source_class: "paper_broker",
        evidence_ref: "sa2:demo:d3-cleared",
        domains: {
          submissions: {
            domain_capability: "supported",
            as_of: "2026-11-24T15:01:00.000Z",
            source: "longbridge_paper_orders",
            scope: "account_submissions",
            cap: 512,
            completeness: "complete",
            truncated: false,
            records: [spec.terminal_resolution],
          },
          executions: {
            domain_capability: "supported",
            as_of: "2026-11-24T15:01:00.000Z",
            source: "longbridge_paper_fills",
            scope: "account_executions",
            cap: 512,
            completeness: "complete",
            truncated: false,
            records: [],
          },
          cutoff_open_orders: {
            domain_capability: "supported",
            as_of: "2026-11-24T15:01:00.000Z",
            source: "longbridge_paper_open",
            scope: "cutoff_open_orders",
            cap: 512,
            completeness: "complete",
            truncated: false,
            records: [],
          },
        },
      },
      { lockStore: clearedStore },
    );
    assert.ok(validateOrdersFillsSchema(afterTerminal));
    assert.equal(afterTerminal.summary.k_pend_usd, spec.expected.k_pend_after_terminal_with_complete_coverage);
    assert.equal(afterTerminal.summary.k_pend_release_allowed, true);
  },

  async "SA2-D4"() {
    const { evaluateAuthoritativeOrdersAndFills } = await import(
      "../web/strategy-switch-console/application/orders_fills/helpers.js"
    );
    const { deduplicateExecutions } = await import(
      "../web/strategy-switch-console/application/orders_fills/dedup_state.js"
    );
    const spec = demoFixture.cases["SA2-D4"];
    const paperRes = evaluateAuthoritativeOrdersAndFills(spec.paper_account);
    const liveRes = evaluateAuthoritativeOrdersAndFills(spec.live_account);
    assert.ok(validateOrdersFillsSchema(paperRes), ajv.errorsText(validateOrdersFillsSchema.errors));
    assert.ok(validateOrdersFillsSchema(liveRes), ajv.errorsText(validateOrdersFillsSchema.errors));
    assert.equal(paperRes.account_binding.binding_key, spec.expected.paper_binding_key);
    assert.equal(liveRes.account_binding.binding_key, spec.expected.live_binding_key);

    // Same execution_ref across (longbridge, paper) vs (longbridge, live) must NEVER collide or merge
    const combinedExecs = deduplicateExecutions(
      [...paperRes.executions, ...liveRes.executions],
      [],
    );
    assert.equal(combinedExecs.length, spec.expected.isolated_distinct_executions);
    assert.throws(() => evaluateAuthoritativeOrdersAndFills({
      ...spec.paper_account,
      ...spec.invalid_conflated_broker,
    }));
  },

  async "SA2-D5"() {
    const { evaluateAuthoritativeOrdersAndFills } = await import(
      "../web/strategy-switch-console/application/orders_fills/helpers.js"
    );
    const spec = demoFixture.cases["SA2-D5"];
    const res = evaluateAuthoritativeOrdersAndFills(spec.partial_fill_cancel_input);
    assert.ok(validateOrdersFillsSchema(res), ajv.errorsText(validateOrdersFillsSchema.errors));
    assert.equal(res.executions.length, spec.expected.executions_count);
    assert.equal(res.orders.length, 1);
    const ord = res.orders[0];
    assert.equal(ord.qty_submitted, spec.expected.qty_submitted);
    assert.equal(ord.qty_filled, spec.expected.qty_filled);
    assert.equal(ord.qty_canceled, spec.expected.qty_canceled);
    assert.equal(ord.qty_remaining, spec.expected.qty_remaining);
    assert.equal(ord.state, spec.expected.state);
    assert.equal(res.summary.k_pend_usd, spec.expected.k_pend_usd);
    assert.equal(res.summary.k_pend_release_allowed, spec.expected.k_pend_release_allowed);

    const conflictInput = structuredClone(spec.partial_fill_cancel_input);
    conflictInput.domains.executions.records.push(spec.conflicting_duplicate_execution);
    assert.throws(() => evaluateAuthoritativeOrdersAndFills(conflictInput), /conflicting_duplicate_execution/);
  },

  async "SA2-D6"() {
    const { evaluateDomainCoverage } = await import(
      "../web/strategy-switch-console/application/orders_fills/coverage.js"
    );
    const spec = demoFixture.cases["SA2-D6"];

    const trunc512 = evaluateDomainCoverage(spec.truncated_512_case);
    assert.equal(trunc512.empty_domain_proven, spec.expected.truncated_512_empty_proven);
    assert.equal(trunc512.k_pend_release_allowed, spec.expected.truncated_512_release_allowed);

    const incZero = evaluateDomainCoverage(spec.incomplete_zero_case);
    assert.equal(incZero.empty_domain_proven, spec.expected.incomplete_zero_empty_proven);
    assert.equal(incZero.k_pend_release_allowed, spec.expected.incomplete_zero_release_allowed);

    const empty512 = evaluateDomainCoverage(spec.proven_empty_512_case);
    assert.equal(empty512.empty_domain_proven, spec.expected.proven_empty_512_empty_proven);
    assert.equal(empty512.k_pend_release_allowed, spec.expected.proven_empty_512_release_allowed);

    const unsup = evaluateDomainCoverage(spec.unsupported_domain_case);
    assert.equal(unsup.domain_capability, spec.expected.unsupported_capability);
    assert.equal(unsup.count, spec.expected.unsupported_count);
    assert.equal(unsup.empty_domain_proven, spec.expected.unsupported_empty_proven);
    assert.equal(unsup.k_pend_release_allowed, spec.expected.unsupported_release_allowed);
  },

  async "SA2-D7"() {
    const { buildConsoleOrdersFillsReadModel } = await import(
      "../web/strategy-switch-console/application/console_api/executions.js"
    );
    const { evaluateAuthoritativeOrdersAndFills } = await import(
      "../web/strategy-switch-console/application/orders_fills/helpers.js"
    );
    let storageWrites = 0;
    let kvWrites = 0;
    const spyDeps = {
      kv: {
        async get() { return null; },
        async put() { kvWrites++; throw new Error("forbidden_kv_write_on_read"); },
        async delete() { kvWrites++; throw new Error("forbidden_kv_delete_on_read"); },
      },
      sql: {
        exec(query) {
          if (!/^\s*SELECT\b/i.test(String(query))) {
            storageWrites++;
            throw new Error("forbidden_sql_write_on_read");
          }
          return { toArray: () => [] };
        },
      },
    };
    const rm = buildConsoleOrdersFillsReadModel(demoFixture.cases["SA2-D4"].paper_account, spyDeps);
    assert.ok(validateOrdersFillsSchema(rm));
    const direct = evaluateAuthoritativeOrdersAndFills(demoFixture.cases["SA2-D5"].partial_fill_cancel_input);
    assert.ok(validateOrdersFillsSchema(direct));
    assert.equal(storageWrites, demoFixture.cases["SA2-D7"].expected.storage_writes);
    assert.equal(kvWrites, demoFixture.cases["SA2-D7"].expected.kv_writes);
  },
};

const ids = requestedCase ? [requestedCase] : Object.keys(handlers);
let failures = 0;
for (const id of ids) {
  const fn = handlers[id];
  if (!fn) {
    console.error(`[FAIL] ${id}: unknown demo case`);
    failures++;
    continue;
  }
  try {
    await fn();
    console.log(`[PASS] ${id}: ${demoFixture.cases[id].title}`);
  } catch (err) {
    failures++;
    console.error(`[FAIL] ${id}: ${err?.code || err?.name || "Error"}: ${err?.message || err}`);
  }
}
if (failures > 0) {
  console.error(`sa2_demo_validation: FAILED (${failures}/${ids.length} cases failed)`);
  process.exit(1);
}
console.log(`sa2_demo_validation: PASS (${ids.length}/${ids.length} cases passed)`);
