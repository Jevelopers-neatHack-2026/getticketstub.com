import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";
const { GenerationController } = await import("../src/customer/studio/generation/operations.ts");
const { loadStatus, saveStatus, forgetStatus, INTERRUPTED_MESSAGE } = await import("../src/customer/studio/generation/status-store.ts");

const KEY = "ticketstub.generation.v1";
class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}
const stub = (id) => ({ id, event: { facts: [] }, personal: { titleFont: 0, titleColor: "", foilTitle: false, hiddenFields: [] }, material: "card", finish: "matte", versions: [{ id: "v0", edition: "researched", art: { kind: "procedural", seed: 1 }, createdAt: "2026-01-01" }], currentVersionId: "v0" });
function controller(storage, id = "project") {
  let current = stub(id);
  const c = new GenerationController({ current: () => current, revision: () => 0, isGone: () => false, commit(next) { current = next; return true; } }, storage);
  c.attach();
  return c;
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
const start = (c, d) => c.start({ via: "sheet", run: () => d.promise });
const other = { runId: "other-run", stubId: "other", sourceVersionId: "v0", sourceRevision: 0, via: "sheet", phase: "failed", startedAt: 1, message: "Other reminder" };
const art = { art: { kind: "procedural", seed: 2, provenance: "simulated" } };

for (const outcome of ["failure", "cancel", "success"]) test(`older ${outcome} preserves the newer run across reload`, async () => {
  const storage = new MemoryStorage();
  saveStatus(other, other.stubId, storage);
  const a = controller(storage), b = controller(storage);
  const first = deferred(), second = deferred();
  const firstDone = start(a, first), oldId = a.get("project").runId;
  const secondDone = start(b, second), newId = b.get("project").runId;
  assert.notEqual(oldId, newId);
  const before = storage.getItem(KEY);
  if (outcome === "failure") first.reject(new Error("late failure"));
  else if (outcome === "cancel") a.cancel(oldId);
  else first.resolve(art);
  assert.equal((await firstDone).op.phase, { failure: "failed", cancel: "canceled", success: "applied" }[outcome]);
  assert.equal(storage.getItem(KEY), before, "stale operation cannot change persisted bytes");
  const reload = controller(storage);
  assert.equal(reload.get("project").runId, newId);
  assert.equal(reload.get("project").message, INTERRUPTED_MESSAGE);
  assert.deepEqual(JSON.parse(storage.getItem(KEY)).other, other);
  b.cancel(newId);
  assert.equal((await secondDone).op.phase, "canceled");
  assert.equal(loadStatus("project", storage), null, "owner can clear its own status");
  assert.deepEqual(JSON.parse(storage.getItem(KEY)).other, other);
  reload.detach(); a.detach(); b.detach();
});

test("dismissing an adopted reminder cannot remove a newer run", async () => {
  const storage = new MemoryStorage();
  saveStatus(other, other.stubId, storage);
  const original = controller(storage), d1 = deferred();
  const done1 = start(original, d1);
  const adopted = controller(storage), oldId = adopted.get("project").runId;
  assert.equal(adopted.get("project").phase, "interrupted");
  const newer = controller(storage), d2 = deferred();
  const done2 = start(newer, d2), newId = newer.get("project").runId;
  const before = storage.getItem(KEY);
  adopted.dismiss(oldId);
  assert.equal(storage.getItem(KEY), before);
  const reload = controller(storage);
  assert.equal(reload.get("project").runId, newId);
  assert.deepEqual(JSON.parse(storage.getItem(KEY)).other, other);
  newer.cancel(newId); await done2;
  assert.equal(loadStatus("project", storage), null);
  original.cancel(oldId); await done1;
  assert.equal(loadStatus("project", storage), null);
  assert.deepEqual(JSON.parse(storage.getItem(KEY)).other, other);
  reload.detach(); adopted.detach(); newer.detach(); original.detach();
});

test("a deleted or already cleared reminder cannot be resurrected by its former owner", async () => {
  const storage = new MemoryStorage();
  saveStatus(other, other.stubId, storage);
  const c = controller(storage), d = deferred(), done = start(c, d);
  forgetStatus("project", storage);
  const before = storage.getItem(KEY);
  d.reject(new Error("late failure")); await done;
  assert.equal(storage.getItem(KEY), before);
  assert.equal(loadStatus("project", storage), null);
  assert.deepEqual(JSON.parse(storage.getItem(KEY)).other, other);
  c.detach();
});

test("the owning run can update its reminder and dismiss it after reload", async () => {
  const storage = new MemoryStorage();
  saveStatus(other, other.stubId, storage);
  const c = controller(storage), d = deferred(), done = start(c, d);
  const runId = c.get("project").runId;
  d.reject(new Error("provider failed"));
  assert.equal((await done).op.phase, "failed");
  const reload = controller(storage);
  assert.equal(reload.get("project").runId, runId);
  assert.equal(reload.get("project").phase, "failed");
  reload.dismiss(runId);
  assert.equal(loadStatus("project", storage), null);
  assert.deepEqual(JSON.parse(storage.getItem(KEY)).other, other);
  reload.detach(); c.detach();
});
