import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import "./analytics-hooks.mjs";

const store = await import("../src/customer/studio/store.ts");
const sync = await import("../src/customer/account/sync.ts");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const { currentVersion } = await import("../src/customer/studio/types.ts");
const { readableGenerationHistory } = await import("../src/customer/studio/generation/readable-history.ts");
const WALL = "ticketstub.wall.v1", DELETED = "ticketstub.wall.deleted.v1";
let bytes, writes, events, requests;
const stub = id => {
  const s = newStub(structuredClone(PALE_HOURS), id);
  s.versions[0].id = "first";
  s.currentVersionId = "first";
  s.versions.push({ ...structuredClone(s.versions[0]), id: "second" });
  return s;
};
beforeEach(() => {
  bytes = new Map([[DELETED, JSON.stringify(["pending"])]]); writes = []; events = []; requests = [];
  globalThis.localStorage = {
    getItem(k) { return bytes.get(k) ?? null; },
    setItem(k, v) { writes.push(k); bytes.set(k, String(v)); },
    removeItem(k) { writes.push(k); bytes.delete(k); },
  };
  globalThis.window = new EventTarget();
  for (const type of [store.WALL_CHANGED, sync.WALL_SYNCED]) window.addEventListener(type, e => events.push(e.type));
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body); requests.push(body);
    return Response.json({ stubs: body.stubs, deleted: body.deleted, now: 1 });
  };
});

const broken = {
  "missing selection": s => { s.currentVersionId = "missing"; },
  "empty selection": s => { s.currentVersionId = ""; },
  "blank selection": s => { s.currentVersionId = "   "; },
  "blank version id": s => { s.versions[1].id = "  "; },
  "duplicate selected ids": s => { s.versions[1].id = "first"; },
  "duplicate unselected ids": s => { s.versions.push(structuredClone(s.versions[1])); },
};
test("legacy history validation remains separate from local resume identity checks", () => {
  for (const damage of Object.values(broken)) {
    const legacy = stub("legacy");
    damage(legacy);
    assert.equal(readableGenerationHistory(legacy), true);
    assert.equal(store.readableWall([legacy]), false);
  }
});
for (const [name, damage] of Object.entries(broken)) test(`${name} makes the whole wall unknown without side effects`, async () => {
  const bad = stub("bad"); damage(bad);
  bytes.set(WALL, JSON.stringify([stub("healthy"), bad]));
  const before = new Map(bytes);
  assert.equal(store.readWall().status, "unknown");
  assert.equal(store.removeStub("healthy"), false);
  assert.equal(store.upsertStub(stub("new")), false);
  assert.equal(store.saveWall([]), false);
  assert.equal(store.writeWall([]), false);
  const result = await sync.syncNow();
  assert.equal(result.ok, false);
  assert.equal(result.localReadFailed, true);
  assert.equal(result.remoteAcknowledged, undefined);
  assert.deepEqual(requests, []);
  assert.deepEqual(bytes, before);
  assert.deepEqual(writes, []);
  assert.deepEqual(events, []);
});

test("non-first selection, IDs reused across projects, and released art remain readable", async () => {
  const a = stub("a"), b = stub("b");
  a.currentVersionId = "second";
  a.versions[0].art = { kind: "procedural", seed: 123, provenance: "live", unavailable: true };
  bytes.set(WALL, JSON.stringify([a, b]));
  const read = store.readWall();
  assert.equal(read.status, "known");
  assert.equal(currentVersion(read.stubs[0]).id, "second");
  assert.deepEqual(read.stubs[0].versions[0].art, a.versions[0].art);
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(requests.length, 1);
});
