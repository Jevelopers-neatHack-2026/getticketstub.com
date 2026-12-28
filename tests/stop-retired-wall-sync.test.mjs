import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const store = await import("../src/customer/studio/store.ts");
const sync = await import("../src/customer/account/sync.ts");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise(r => setTimeout(r, 20));
const stub = id => newStub(structuredClone(PALE_HOURS), id);

function setup(id) {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
  const bytes = new Map([["ticketstub.wall.v1", JSON.stringify([stub(id)])], ["ticketstub.wall.deleted.v1", JSON.stringify(["pending"])]]);
  const writes = [], events = [], requests = [];
  globalThis.localStorage = { getItem: k => bytes.get(k) ?? null, setItem(k, v) { writes.push(k); bytes.set(k, String(v)); }, removeItem(k) { writes.push(k); bytes.delete(k); } };
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  for (const type of [store.WALL_CHANGED, sync.WALL_SYNCED, sync.WALL_SYNC_RESULT]) window.addEventListener(type, e => events.push(e.type));
  globalThis.fetch = async (_url, init) => { const d = deferred(); requests.push({ ...d, body: JSON.parse(init.body) }); return d.promise; };
  return { bytes, writes, events, requests };
}
const success = (stubs = []) => Response.json({ stubs, deleted: [], now: 1, revision: 2 });

for (const outcome of ["success", "conflict", "failure"]) test(`retired ${outcome} cannot affect a restarted session`, async () => {
  const id = `old-${outcome}`, h = setup(id);
  const old = sync.syncNow(); // AccountRoot starts this before the listener.
  const stop = sync.startSync();
  assert.equal(sync.syncNow(), old); // one follow-up is queued in the old session
  assert.equal(h.requests.length, 1);
  stop();
  const stopNew = sync.startSync();
  assert.equal(sync.isOnServer(id), false);
  const current = sync.syncNow();
  assert.equal(h.requests.length, 2, "new session does not join retired work");
  const before = new Map(h.bytes);
  h.requests[0].resolve(outcome === "success" ? success([stub(`remote-${outcome}`)]) : outcome === "conflict" ? Response.json({ stubs: [], deleted: [], now: 1, revision: 2 }, { status: 409 }) : Response.json({}, { status: 500 }));
  assert.equal((await old).ok, false);
  await tick();
  assert.deepEqual(h.bytes, before);
  assert.deepEqual(h.writes, []);
  assert.deepEqual(h.events, []);
  assert.equal(sync.isOnServer(id), false);
  assert.equal(sync.isOnServer(`remote-${outcome}`), false);
  assert.equal(h.requests.length, 2, "no conflict retry or retired repeat");
  assert.equal(sync.syncNow(), current, "retired completion cannot clear the new running promise");
  h.requests[1].resolve(success([stub(id)]));
  assert.equal((await current).ok, true);
  assert.equal(sync.isOnServer(id), true);
  assert.ok(h.events.includes(sync.WALL_SYNCED));
  stopNew();
  await tick();
  assert.equal(h.requests.length, 2, "stop cancels the new session's queued repeat");
});

test("a retired waiter never starts when the browser lock is granted", async () => {
  const h = setup("lock-waiter");
  const gate = deferred();
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { request: async (_name, fn) => { await gate.promise; return fn(); } } } });
  try {
    const old = sync.syncNow();
    const stop = sync.startSync();
    stop();
    const before = new Map(h.bytes);
    gate.resolve();
    assert.equal((await old).ok, false);
    assert.deepEqual(h.bytes, before);
    assert.deepEqual(h.writes, []);
    assert.deepEqual(h.events, []);
    assert.deepEqual(h.requests, []);
    const stopNew = sync.startSync();
    const current = sync.syncNow();
    await tick();
    assert.equal(h.requests.length, 1);
    h.requests[0].resolve(success());
    assert.equal((await current).ok, true);
    stopNew();
  } finally { delete globalThis.navigator; }
});

test("ordinary overlapping calls schedule one follow-up", async () => {
  const h = setup("overlap");
  const stop = sync.startSync();
  const first = sync.syncNow();
  assert.equal(sync.syncNow(), first);
  assert.equal(sync.syncNow(), first);
  h.requests[0].resolve(success());
  assert.equal((await first).ok, true);
  await tick();
  assert.equal(h.requests.length, 2);
  h.requests[1].resolve(success());
  await tick();
  assert.equal(h.requests.length, 2);
  stop();
});

test("stop clears acknowledged ids, and a new session can acknowledge them again", async () => {
  const h = setup("acknowledged");
  const stop = sync.startSync();
  const first = sync.syncNow();
  h.requests[0].resolve(success());
  assert.equal((await first).ok, true);
  assert.equal(sync.isOnServer("acknowledged"), true);
  stop();
  assert.equal(sync.isOnServer("acknowledged"), false);
  const stopNew = sync.startSync();
  const second = sync.syncNow();
  h.requests[1].resolve(success());
  assert.equal((await second).ok, true);
  assert.equal(sync.isOnServer("acknowledged"), true);
  stopNew();
});
