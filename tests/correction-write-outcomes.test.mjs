import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import "./analytics-hooks.mjs";

const store = await import("../src/customer/studio/store.ts");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const WALL = "ticketstub.wall.v1";
let bytes, blocked, writes, events;

beforeEach(() => {
  bytes = new Map();
  blocked = false;
  writes = [];
  events = [];
  globalThis.localStorage = {
    getItem(key) { return bytes.get(key) ?? null; },
    setItem(key, value) {
      writes.push(key);
      if (blocked && key === WALL) throw new DOMException("full", "QuotaExceededError");
      bytes.set(key, String(value));
    },
    removeItem(key) { bytes.delete(key); },
  };
  globalThis.window = new EventTarget();
  window.addEventListener(store.WALL_CHANGED, () => events.push("changed"));
  for (const id of ["target", "other"]) {
    assert.equal(store.upsertStub(newStub(structuredClone(PALE_HOURS), id)), true);
  }
  writes = [];
  events = [];
});

const answer = { factId: "venue", value: "A different hall", id: "correction-1", now: new Date("2026-10-11T12:00:00Z") };

for (const operation of ["correction", "undo"]) {
  test(`${operation} reports failed persistence and retry adds exactly one entry`, () => {
    if (operation === "undo") assert.ok(store.recordCorrection("target", answer));
    const before = store.getStub("target");
    const peer = store.getStub("other");
    const beforeBytes = new Map(bytes);
    const originalEvents = events.length;
    const act = () => operation === "correction"
      ? store.recordCorrection("target", answer)
      : store.undoStubCorrection("target", "venue");

    blocked = true;
    assert.equal(act(), undefined);
    assert.ok(writes.includes(WALL), "the failure occurs after a valid read at the wall write");
    assert.deepEqual(bytes, beforeBytes);
    assert.deepEqual(store.getStub("target"), before);
    assert.deepEqual(store.correctionsFor("target"), before.corrections ?? []);
    assert.deepEqual(store.getStub("other"), peer);
    assert.equal(events.length, originalEvents);

    blocked = false;
    const result = act();
    assert.ok(result);
    const saved = store.getStub("target");
    assert.equal(saved.event.venue, operation === "correction" ? answer.value : before.corrections[0].original.value);
    assert.equal(saved.corrections.length, (before.corrections?.length ?? 0) + 1);
    assert.deepEqual(saved.corrections.slice(0, -1), before.corrections ?? []);
    assert.equal(saved.corrections.at(-1).kind, operation === "correction" ? "correct" : "undo");
    assert.deepEqual(JSON.parse(JSON.stringify(result.corrections)), saved.corrections);
    assert.deepEqual(store.getStub("other"), peer);
    assert.equal(events.length, originalEvents + 1);
  });
}

test("missing stubs and unchanged answers do not write", () => {
  const before = store.getStub("target");
  const snapshot = new Map(bytes);
  blocked = true;
  assert.equal(store.recordCorrection("missing", answer), undefined);
  assert.equal(store.undoStubCorrection("missing", "venue"), undefined);
  assert.deepEqual(store.recordCorrection("target", { factId: "venue", value: "  " }), before);
  assert.deepEqual(store.undoStubCorrection("target", "venue"), before);
  assert.deepEqual(writes, []);
  assert.deepEqual(events, []);
  assert.deepEqual(bytes, snapshot);
});
