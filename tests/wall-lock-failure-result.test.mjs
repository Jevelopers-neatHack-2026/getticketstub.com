import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const sync = await import("../src/customer/account/sync.ts");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const tick = () => new Promise(resolve => setTimeout(resolve, 20));
const stub = id => newStub(structuredClone(PALE_HOURS), id);
const success = () => Response.json({ stubs: [], deleted: [], now: 1, revision: 2 });

function setup() {
  const initialWall = JSON.stringify([stub("lock-failure")]);
  const bytes = new Map([["ticketstub.wall.v1", initialWall]]);
  const events = [];
  globalThis.localStorage = { getItem: key => bytes.get(key) ?? null, setItem: (key, value) => bytes.set(key, String(value)), removeItem: key => bytes.delete(key) };
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  window.addEventListener(sync.WALL_SYNC_RESULT, event => events.push(event.detail));
  globalThis.fetch = async () => success();
  return { bytes, events, initialWall };
}

test("a rejected browser lock publishes one failed result, shares overlap, and releases the slot", async () => {
  const h = setup();
  let rejectLock;
  let lockRequests = 0;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { request: (_name, fn) => {
    lockRequests++;
    return lockRequests === 1 ? new Promise((_resolve, reject) => { rejectLock = reject; }) : Promise.resolve().then(fn);
  } } } });
  const stop = sync.startSync();
  try {
    const first = sync.syncNow();
    assert.equal(sync.syncNow(), first);
    assert.equal(sync.syncNow(), first);
    rejectLock(new Error("lock denied"));
    assert.deepEqual(await first, { ok: false, count: 1 });
    assert.equal(h.events.length, 1);
    assert.equal(h.events[0].ok, false);
    assert.equal(h.events[0].count, 1);
    assert.equal(h.bytes.get("ticketstub.wall.v1"), h.initialWall);

    await tick();
    assert.equal(lockRequests, 2, "an overlapping caller queues exactly one later attempt");
    assert.equal(h.events.filter(event => !event.ok).length, 1);
    assert.equal(h.events.length, 2);
    assert.equal(h.events[1].ok, true);
  } finally {
    stop();
    delete globalThis.navigator;
  }
});

test("cleanup before a lock rejection retires the failed result", async () => {
  setup();
  let rejectLock;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { request: () => new Promise((_resolve, reject) => { rejectLock = reject; }) } } });
  const old = sync.syncNow();
  const stop = sync.startSync();
  stop();
  rejectLock(new Error("lock denied"));
  assert.deepEqual(await old, { ok: false, count: 0, cancelled: true });
  delete globalThis.navigator;
});

test("a rejected lock counts a readable wall even with malformed deletions", async () => {
  const h = setup();
  h.bytes.set("ticketstub.wall.deleted.v1", "{}");
  const before = new Map(h.bytes);
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { request: () => Promise.reject(new Error("lock denied")) } } });
  const stop = sync.startSync();
  try {
    assert.deepEqual(await sync.syncNow(), { ok: false, count: 1 });
    assert.deepEqual(h.events, [{ ok: false, count: 1 }]);
    assert.deepEqual(h.bytes, before);
  } finally {
    stop();
    delete globalThis.navigator;
  }
});
