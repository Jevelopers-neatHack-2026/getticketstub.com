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
  assert.deepEqual(await old, { ok: false, count: 0, cancelled: true });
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
    assert.deepEqual(await old, { ok: false, count: 0, cancelled: true });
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

test("stopping from a result listener cancels the result returned to callers", async () => {
  const h = setup("stop-in-result");
  const stop = sync.startSync();
  window.addEventListener(sync.WALL_SYNC_RESULT, stop, { once: true });
  const current = sync.syncNow();
  h.requests[0].resolve(success());
  assert.deepEqual(await current, { ok: false, count: 0, cancelled: true });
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

test("a late storage unavailable reply cannot disable a restarted session", async () => {
  const h = setup("late-storage");
  const old = sync.syncNow();
  const stop = sync.startSync();
  stop();
  const stopNew = sync.startSync();
  const current = sync.syncNow();
  h.requests[0].resolve(Response.json({ error: { code: "storage_unavailable" } }, { status: 503 }));
  assert.deepEqual(await old, { ok: false, count: 0, cancelled: true });
  h.requests[1].resolve(success());
  assert.equal((await current).ok, true);
  const next = sync.syncNow();
  assert.equal(h.requests.length, 3);
  h.requests[2].resolve(success());
  assert.equal((await next).ok, true);
  stopNew();
});

for (const phase of ["fetch", "body"]) test(`stop aborts ${phase} and releases the exclusive lock`, async () => {
  const h = setup(`lock-${phase}`);
  let tail = Promise.resolve();
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { request(_name, fn) {
    const run = tail.then(fn);
    tail = run.catch(() => {});
    return run;
  } } } });
  const entered = deferred();
  let oldSignal;
  let firstRequest = true;
  globalThis.fetch = (_url, init) => {
    if (firstRequest) {
      firstRequest = false;
      oldSignal = init.signal;
      const pending = new Promise((_resolve, reject) => {
        oldSignal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
      entered.resolve();
      return phase === "fetch" ? pending : Promise.resolve({ ok: true, status: 200, json: () => pending });
    }
    const d = deferred();
    h.requests.push(d);
    return d.promise;
  };
  const old = sync.syncNow();
  const stop = sync.startSync();
  await entered.promise;
  stop();
  const stopNew = sync.startSync();
  const current = sync.syncNow();
  await tick();
  assert.equal(oldSignal?.aborted, true);
  assert.deepEqual(await old, { ok: false, count: 0, cancelled: true });
  assert.equal(h.requests.length, 1, "new request starts without waiting for the retired response");
  h.requests[0].resolve(success());
  assert.equal((await current).ok, true);
  stopNew();
});

test("an owned storage unavailable reply still disables saving", async () => {
  const h = setup("owned-storage");
  const stop = sync.startSync();
  const current = sync.syncNow();
  h.requests[0].resolve(Response.json({ error: { code: "storage_unavailable" } }, { status: 503 }));
  assert.equal((await current).ok, false);
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(h.requests.length, 1);
  stop();
});
