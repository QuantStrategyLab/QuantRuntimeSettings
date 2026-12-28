import assert from "node:assert/strict";
import { KvDirectory } from "../web/strategy-switch-console/kv_directory.js";

// A name whose record is gone leaves after two complete scans most of a day apart; one missed listing is not enough.
{
  const state = new Map(), time = { value: 1_800_000_000_000 };
  let listed = ["control_plane_source:kept", "control_plane_source:gone", "control_plane_source:late"];
  const pruning = new KvDirectory({
    async get(key) { return structuredClone(state.get(key)); },
    async put(key, value) { state.set(key, structuredClone(value)); },
  }, { async get() { return null; }, async put() {}, async list() { return { keys: listed.map(name => ({ name })), list_complete: true }; } },
  {}, () => time.value);
  const names = async () => (await pruning.command({ action: "read", prefix: "control_plane_source:", limit: 100 })).keys.map(key => key.name.split(":")[1]);
  const scan = async hours => { time.value += hours * 3_600_000; assert.equal((await pruning.command({ action: "maintain", refresh: true })).ok, true); };
  await scan(0);
  listed = ["control_plane_source:kept"];
  await scan(25);
  assert.deepEqual(await names(), ["gone", "kept", "late"], "one missing listing keeps the name");
  await scan(1);
  assert.deepEqual(await names(), ["gone", "kept", "late"], "a second scan soon after is not enough");
  await pruning.command({ action: "put", key: "control_plane_source:late", value: "{}" });
  await scan(24);
  assert.deepEqual(await names(), ["kept", "late"], "a written name starts over, a name still gone is dropped");
}
console.log("kv_directory_pruning_validation: PASS");
