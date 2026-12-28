import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import "./analytics-hooks.mjs";

// Real controller and local store, with a deferred producer and no network.
class FakeStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}
const storage = new FakeStorage();
globalThis.localStorage = storage;
globalThis.window = Object.assign(new EventTarget(), { localStorage: storage,
  location: { origin: "https://synthetic.invalid", hostname: "synthetic.invalid", pathname: "/", search: "" } });
globalThis.fetch = () => { throw new Error("Network access is not allowed in this test"); };
const store = await import("../src/customer/studio/store.ts");
const { loadStatus } = await import("../src/customer/studio/generation/status-store.ts");
const { GenerationController, editorHost } = await import("../src/customer/studio/generation/operations.ts");
const turn = () => new Promise((resolve) => setImmediate(resolve));
const makeStub = () => ({
  id: "abort-settlement", createdAt: "2026-10-01T00:00:00.000Z", event: { type: "concert", title: "Fixture", facts: [] },
  versions: [{ id: "v0", edition: "researched", art: { kind: "procedural", seed: 1, provenance: "simulated" }, createdAt: "2026-10-01T00:00:00.000Z" }],
  currentVersionId: "v0", personal: { titleFont: 0, titleColor: "", foilTitle: false, hiddenFields: [], friends: [] },
  material: "card", finish: "matte", torn: false, wallAngle: 0, photos: [],
});
function openEditor() {
  const ed = { stub: makeStub(), revision: 0, commits: 0, pending: [] };
  storage.setItem(store.WALL_STORAGE_KEY, JSON.stringify([ed.stub]));
  ed.gen = new GenerationController(editorHost({ get current() { return ed.stub; } }, { get current() { return ed.revision; } }, (next) => {
    ed.stub = next; ed.revision++; ed.commits++; return store.upsertStub(next);
  }, () => false, store.stubPresence), storage);
  ed.gen.attach();
  ed.start = () => {
    const result = { settled: false };
    result.promise = ed.gen.start({ via: "sheet", run: (signal) => new Promise((resolve, reject) => ed.pending.push({ signal, resolve, reject })) });
    result.promise.then((value) => { result.settled = true; result.value = value; });
    return result;
  };
  return ed;
}
beforeEach(() => storage.values.clear());

test("an independent abort settles, preserves the draft, and permits a successful retry", async () => {
  const ed = openEditor();
  try {
    const seen = [];
    ed.gen.subscribe(() => seen.push(structuredClone(ed.gen.get(ed.stub.id))));
    const result = ed.start(), call = ed.pending.shift();
    ed.stub = { ...ed.stub, personal: { ...ed.stub.personal, note: "unsaved edit" } };
    ed.revision++;
    const draft = structuredClone(ed.stub), wall = storage.getItem(store.WALL_STORAGE_KEY);
    assert.equal(call.signal.aborted, false);
    call.reject(Object.assign(new Error("sensitive provider detail"), { code: "aborted" }));
    await turn();
    assert.equal(result.settled, true, "start must settle even when the producer aborts independently");
    const { op, started } = await result.promise;
    assert.equal(started, true); assert.equal(op.phase, "failed"); assert.equal(op.code, "aborted");
    assert.ok(op.endedAt); assert.match(op.message, /current art and edits are unchanged/i);
    assert.match(op.message, /new request/i); assert.doesNotMatch(op.message, /sensitive provider detail|service.*cancel/i);
    assert.deepEqual(seen.map((item) => item.phase), ["pending", "failed"]);
    assert.deepEqual(ed.gen.get(ed.stub.id), op);
    assert.deepEqual(JSON.parse(JSON.stringify(loadStatus(ed.stub.id, storage))), op);
    assert.deepEqual(ed.stub, draft); assert.equal(storage.getItem(store.WALL_STORAGE_KEY), wall); assert.equal(ed.commits, 0);
    assert.equal(ed.gen.canRetry(op.runId), true);
    const retry = ed.gen.retry(op.runId);
    assert.ok(retry); const next = ed.pending.shift(); assert.equal(next.signal.aborted, false);
    next.resolve({ art: { kind: "procedural", seed: 2, provenance: "simulated" } });
    const retried = await retry;
    assert.equal(retried.started, true); assert.notEqual(retried.op.runId, op.runId);
    assert.equal(retried.op.phase, "applied"); assert.equal(ed.commits, 1);
    assert.equal(ed.stub.personal.note, "unsaved edit"); assert.equal(ed.stub.versions.length, 2);
  } finally { ed.gen.detach(); }
});

test("Stop wins over a late producer abort, including after a new request starts", async () => {
  const ed = openEditor();
  try {
    const seen = []; ed.gen.subscribe(() => seen.push(ed.gen.get(ed.stub.id)?.phase));
    const first = ed.start(), old = ed.pending.shift(), id = ed.gen.get(ed.stub.id).runId;
    ed.gen.cancel(id); assert.equal(old.signal.aborted, true);
    assert.equal((await first.promise).op.phase, "canceled");
    const next = ed.start(), active = ed.pending.shift(), before = [...seen];
    old.reject(Object.assign(new Error("late abort"), { code: "aborted" })); await turn();
    assert.deepEqual(seen, before); assert.equal(ed.gen.get(ed.stub.id).phase, "pending");
    assert.equal(next.settled, false); assert.equal(ed.commits, 0);
    active.resolve({ art: { kind: "procedural", seed: 2, provenance: "simulated" } });
    assert.equal((await next.promise).op.phase, "applied"); assert.equal(ed.commits, 1);
  } finally { ed.gen.detach(); }
});
