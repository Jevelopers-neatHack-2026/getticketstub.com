import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import "./analytics-hooks.mjs";

const store = await import("../src/customer/studio/store.ts");
const sync = await import("../src/customer/account/sync.ts");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const WALL = "ticketstub.wall.v1", DELETED = "ticketstub.wall.deleted.v1", STATUS = "ticketstub.generation.v1";
let bytes, writes, events, requests, reply;
const stub = id => newStub(structuredClone(PALE_HOURS), id);
const withoutClientKey = ({ clientEntityKey, ...rest }) => { void clientEntityKey; return rest; };
const fact = { id: "date", label: "Date", value: "pending", source: "ticket", provenance: "pending", confidence: 0, alternatives: ["2026-01-01", "2026-01-02"] };

beforeEach(() => {
  bytes = new Map([[DELETED, '["older"]'], [STATUS, '{"preserved":true}']]); writes = []; events = []; requests = [];
  globalThis.localStorage = { getItem: k => bytes.get(k) ?? null, setItem(k, v) { writes.push(k); bytes.set(k, String(v)); }, removeItem(k) { writes.push(k); bytes.delete(k); } };
  globalThis.window = new EventTarget();
  for (const type of [store.WALL_CHANGED, sync.WALL_SYNCED, "ticketstub:wall-sync-result"]) window.addEventListener(type, e => events.push({ type, detail: e.detail }));
  reply = body => ({ stubs: body.stubs, deleted: body.deleted, now: 1 });
  globalThis.fetch = async (_url, init) => { const body = JSON.parse(init.body); requests.push(body); return Response.json(await reply(body)); };
});

const live = { ...fact, provenance: "live", value: "2026-01-01" };
const extra = { ...live, id: "opener", label: "Opener", value: "The Waves" };
const unsafeReviewFacts = [
  { ...live, performances: "bad" },
  { ...live, performances: [null] },
  { ...live, performances: [{ dateISO: "2027-01-02", venue: {} }] },
  { ...live, retrievedAt: { toString: null } },
  { ...live, retrievedAt: null },
  { ...live, sourceUrl: ["https://example.org"] },
  { ...live, sourceUrl: null },
  ...["false", null, 0, 1, {}, []].map(kept => ({ ...extra, kept })),
  ...[true, "0.9", { toString: null }, [1], -0.1, 1.1].map(confidence => ({ ...live, confidence })),
];
const badFacts = [...unsafeReviewFacts, null, 1, [], {}, { ...fact, id: null }, { ...fact, clientEntityKey: 42 }, { ...fact, label: 42 }, { ...fact, value: null }, { ...fact, source: {} }, { ...fact, alternatives: "tomorrow" }, { ...fact, alternatives: ["tomorrow", null] }, { ...fact, alternatives: [42] }, ...["__proto__", "constructor", "unknown", null, 42, undefined].map(provenance => ({ ...fact, provenance }))];
for (const [i, bad] of badFacts.entries()) test(`unsafe fact ${i} blocks reads and all local operations`, async () => {
  const invalid = stub("invalid"); invalid.event.facts = [fact, bad];
  bytes.set(WALL, JSON.stringify([stub("valid"), invalid]));
  const before = new Map(bytes);
  assert.equal(store.readWall().status, "unknown");
  assert.equal(store.upsertStub(stub("new")), false);
  assert.equal(store.removeStub("valid"), false);
  assert.equal(store.writeWall([stub("new")]), false);
  const result = await sync.syncNow();
  assert.equal(result.ok, false); assert.equal(result.localReadFailed, true);
  assert.deepEqual(requests, []); assert.deepEqual(bytes, before); assert.deepEqual(writes, []);
  assert.equal(events.some(e => e.type === store.WALL_CHANGED || e.type === sync.WALL_SYNCED || e.detail?.ok === true), false);
});

test("unsafe incoming facts cannot be upserted or written", () => {
  bytes.set(WALL, JSON.stringify([stub("valid")])); const before = new Map(bytes);
  const invalid = stub("new"); invalid.event.facts = [null];
  assert.equal(store.upsertStub(invalid), false); assert.equal(store.writeWall([invalid]), false);
  assert.deepEqual(bytes, before); assert.deepEqual(writes, []); assert.deepEqual(events, []);
});

for (const [i, bad] of [{ ...fact, provenance: "__proto__" }, ...unsafeReviewFacts].entries()) {
  test(`unsafe incoming and synced fact ${i} leaves storage unchanged`, async () => {
    bytes.set(WALL, JSON.stringify([stub("valid")])); const before = new Map(bytes);
    const invalid = stub("invalid"); invalid.event.facts = [bad];
    assert.equal(store.upsertStub(invalid), false); assert.equal(store.writeWall([invalid]), false);
    reply = body => ({ stubs: [...body.stubs, invalid], deleted: body.deleted, now: 1 });
    assert.equal((await sync.syncNow()).ok, false);
    assert.deepEqual(bytes, before); assert.deepEqual(writes, []);
    assert.equal(events.some(e => e.type === store.WALL_CHANGED || e.type === sync.WALL_SYNCED || e.detail?.ok === true), false);
  });
}

test("non-finite confidence cannot be written as unknown confidence", () => {
  const invalid = stub("invalid");
  for (const confidence of [NaN, Infinity, -Infinity]) {
    invalid.event.facts = [{ ...live, confidence }];
    assert.equal(store.upsertStub(invalid), false);
    assert.equal(store.writeWall([invalid]), false);
  }
  assert.deepEqual(writes, []);
});

test("true, false and omitted kept flags survive saving and sync", async () => {
  const valid = stub("valid");
  const expected = [{ ...extra, kept: true }, { ...extra, kept: false }, extra];
  valid.event.facts = structuredClone(expected);
  assert.equal(store.upsertStub(valid), true);
  assert.deepEqual(store.readWall().stubs[0].event.facts.map(withoutClientKey), expected);
  assert.equal((await sync.syncNow()).ok, true);
  assert.deepEqual(store.readWall().stubs[0].event.facts.map(withoutClientKey), expected);
});

test("unknown confidence, valid scores and optional source details survive sync", async () => {
  const valid = stub("valid");
  valid.event.facts = [
    { ...live, confidence: undefined },
    { ...live, confidence: null },
    { ...live, confidence: 0 },
    { ...live, confidence: 0.85, retrievedAt: "2026-01-01", sourceUrl: "https://example.org" },
    { ...live, confidence: 1 },
  ];
  const expected = JSON.parse(JSON.stringify(valid.event.facts));
  assert.equal(store.upsertStub(valid), true);
  assert.equal((await sync.syncNow()).ok, true);
  assert.deepEqual(store.readWall().stubs[0].event.facts.map(withoutClientKey), expected);
});

test("all supported fact provenance values remain readable", () => {
  const valid = stub("valid");
  valid.event.facts = ["live", "sandbox", "simulated", "estimated", "pending", "customer"].map(provenance => ({ ...fact, provenance }));
  assert.equal(store.readableWall([valid]), true);
});

for (const field of ["alternatives", "facts"]) test(`sparse ${field} cannot be upserted or written`, () => {
  bytes.set(WALL, JSON.stringify([stub("valid")])); const before = new Map(bytes);
  const invalid = stub("new");
  invalid.event.facts = field === "facts" ? new Array(1) : [{ ...fact, alternatives: new Array(1) }];
  assert.equal(store.readableWall([invalid]), false);
  assert.equal(store.upsertStub(invalid), false);
  assert.equal(store.writeWall([invalid]), false);
  assert.deepEqual(bytes, before); assert.deepEqual(writes, []); assert.deepEqual(events, []);
});

test("pending and repeated legacy source IDs remain readable and survive mutation and sync", async () => {
  const legacy = stub("legacy");
  legacy.event.facts = [{ ...fact, extra: { kept: "unchanged" } }, { ...fact, label: "Second", value: "", alternatives: [] }];
  bytes.set(WALL, JSON.stringify([legacy]));
  assert.equal(store.readWall().status, "known");
  assert.equal(store.upsertStub(stub("other")), true);
  const saved = store.readWall().stubs.find(s => s.id === "legacy");
  assert.deepEqual(saved.event.facts.map(withoutClientKey), legacy.event.facts);
  assert.equal((await sync.syncNow()).ok, true);
  const synced = store.readWall().stubs.find(s => s.id === "legacy");
  assert.deepEqual(synced.event.facts.map(withoutClientKey), legacy.event.facts);
  assert.equal(new Set(synced.event.facts.map(f => f.clientEntityKey)).size, 2);
});

test("sync refuses a wall corrupted while the request is in flight", async () => {
  bytes.set(WALL, JSON.stringify([stub("valid")]));
  const invalid = stub("peer"); invalid.event.facts = [{ ...fact, alternatives: [null] }];
  const corrupt = JSON.stringify([stub("valid"), invalid]);
  reply = body => { bytes.set(WALL, corrupt); return { stubs: body.stubs, deleted: body.deleted, now: 1 }; };
  const result = await sync.syncNow();
  assert.equal(result.ok, false); assert.equal(result.localReadFailed, true);
  assert.equal(bytes.get(WALL), corrupt); assert.equal(bytes.get(DELETED), '["older"]');
  assert.equal(bytes.get(STATUS), '{"preserved":true}'); assert.deepEqual(writes, []);
  assert.equal(events.some(e => e.type === sync.WALL_SYNCED || e.detail?.ok === true), false);
});
