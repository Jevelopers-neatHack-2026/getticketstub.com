import assert from "node:assert/strict";
import { after, test } from "node:test";
import { registerHooks } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import "./analytics-hooks.mjs";

registerHooks({ resolve(spec, ctx, next) {
  if (spec === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
  if (spec === "next/server") return next("next/server.js", ctx);
  return next(spec, ctx);
} });
const dir = mkdtempSync(join(tmpdir(), "wall-correction-"));
const savedEnv = { ...process.env };
Object.assign(process.env, { NODE_ENV: "test", TICKETSTUB_RUNTIME_MODE: "demo", TICKETSTUB_DB: join(dir, "app.sqlite"), TICKETSTUB_FILES: join(dir, "files"), CONTEXT_SECRET: "wall-correction-test-key-at-least-32-chars" });
after(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
});
const { getStorage } = await import("../src/server/index.ts");
const { hashToken } = await import("../src/server/crypto.ts");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const { applyCorrection, undoCorrection, activeCorrection, entries, requiredBlockers, unresolvedHistory } = await import("../src/customer/studio/facts/corrections.ts");
const { POST } = await import("../src/app/api/wall/sync/route.ts");
const storage = getStorage();
const origin = "http://127.0.0.1:3000";
async function session() {
  const now = Date.now();
  const account = await storage.findOrCreateAccount(`correction-${randomUUID()}@example.com`, now);
  const token = randomBytes(24).toString("base64url");
  await storage.createSession(hashToken(token), account.id, now, now + 3600000);
  return `ts_session=${token}`;
}
function request(body, cookie) {
  return POST(new Request(`${origin}/api/wall/sync`, { method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify(body) }));
}
const stub = (id) => newStub(structuredClone(PALE_HOURS), id);
const correction = () => ({ id: "c1", factId: "venue", kind: "correct", original: { value: "Old", label: "Old", source: "ticket", provenance: "live", confidence: 0.5, kept: false }, corrected: { value: "New", label: "New" }, by: "you", at: "2026-10-12T00:00:00.000Z", clientEntityKey: "key", reason: "reason" });

test("rejects each incomplete correction batch without changing wall, revision or deletions", async () => {
  const cookie = await session();
  const seed = await request({ stubs: [stub("previous")], deleted: ["already-deleted"] }, cookie);
  assert.equal(seed.status, 200);
  const before = await seed.json();
  const bad = [
    null, {}, { id: "" }, { factId: 1 }, { kind: "other" }, { by: "them" }, { at: null },
    { clientEntityKey: 1 }, { clientEntityKey: "" }, { reason: false }, { unresolvedIdentity: false }, { unresolvedIdentity: "true" },
    { original: null }, { original: [] }, ...["value", "label", "source", "provenance", "kept"].map((key) => ({ original: { ...correction().original, [key]: null } })),
    { original: { ...correction().original, provenance: "unknown" } },
    ...["0.5", -0.1, 1.1].map((confidence) => ({ original: { ...correction().original, confidence } })),
    { corrected: null }, { corrected: [] }, { corrected: { value: "New" } }, { corrected: { value: 3, label: "New" } },
    { kind: "undo" }, { kind: "undo", undoes: "" }, { kind: "undo", undoes: 2 }, { undoes: false },
    ...["correct", "confirm"].flatMap((kind) => [
      { kind, undoes: "missing" }, { kind, undoes: "" }, { kind, undoes: "missing", unresolvedIdentity: true },
    ]),
  ];
  for (const patch of bad) {
    const entry = patch === null ? null : { ...correction(), ...patch };
    if (patch && Object.keys(patch).length === 0) Object.assign(entry, { id: undefined });
    const res = await request({ stubs: [stub("good"), { ...stub("bad"), corrections: [entry] }], deleted: ["previous"], expectedRevision: before.revision }, cookie);
    assert.equal(res.status, 400, `entry ${JSON.stringify(entry)}`);
    assert.equal((await res.json()).error.code, "bad_request");
    const read = await (await request({ stubs: [], deleted: [] }, cookie)).json();
    assert.deepEqual({ stubs: read.stubs, deleted: read.deleted, revision: read.revision, incarnations: read.incarnations }, { stubs: before.stubs, deleted: before.deleted, revision: before.revision, incarnations: before.incarnations });
  }
});

test("round trips correction, confirmation, undo, legacy and unresolved audit entries", async () => {
  const cookie = await session();
  const base = stub("roundtrip");
  base.event.facts.push({ id: "venue", label: "Old", value: "Old", source: "ticket", provenance: "live", confidence: 0.5 });
  const fact = base.event.facts.find((f) => f.id === "venue");
  assert.ok(fact);
  const fixed = applyCorrection(base, { factId: fact.clientEntityKey ?? fact.id, value: "New venue", id: "correct" });
  const confirmed = applyCorrection(fixed, { factId: fact.clientEntityKey ?? fact.id, value: "New venue", id: "confirm" });
  const undone = undoCorrection(confirmed, fact.clientEntityKey ?? fact.id);
  const legacy = { ...correction(), id: "legacy" };
  delete legacy.clientEntityKey;
  const audit = { ...legacy, id: "audit", factId: "unmatched", unresolvedIdentity: true };
  undone.corrections.push(legacy, audit);
  const expected = JSON.parse(JSON.stringify(undone.corrections));
  const res = await request({ stubs: [undone], deleted: [] }, cookie);
  assert.equal(res.status, 200);
  const saved = (await res.json()).stubs[0];
  assert.deepEqual(saved.corrections, expected);
  assert.deepEqual(saved.corrections.slice(0, 3).map((c) => c.kind), ["correct", "confirm", "undo"]);
  const read = (await (await request({ stubs: [], deleted: [] }, cookie)).json()).stubs[0];
  assert.deepEqual(read.corrections, expected);
  assert.ok(activeCorrection(read, fact.clientEntityKey ?? fact.id));
  assert.equal(undoCorrection(read, fact.clientEntityKey ?? fact.id).corrections.at(-1).kind, "undo");
});

test("syncs a correction of unknown confidence with unrelated edits and deletions", async () => {
  const cookie = await session();
  const seed = await request({ stubs: [stub("corrected"), stub("edited"), stub("removed")], deleted: [] }, cookie);
  assert.equal(seed.status, 200);
  const before = await seed.json();
  const base = before.stubs.find((s) => s.id === "corrected");
  base.event.facts.push({ id: "venue", label: "Old", value: "Old", source: "ticket", provenance: "live" });
  const fixed = applyCorrection(base, { factId: "venue", value: "New venue", id: "unknown-confidence" });
  assert.equal(fixed.corrections[0].original.confidence, undefined);
  const priorEdit = before.stubs.find((s) => s.id === "edited");
  const edited = { ...priorEdit, wallAngle: 2.5, updatedAt: (priorEdit.updatedAt ?? 0) + 1 };
  const res = await request({ stubs: [fixed, edited], deleted: ["removed"], expectedRevision: before.revision }, cookie);
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.equal(saved.revision, before.revision + 1);
  assert.ok(saved.deleted.includes("removed"));
  assert.equal(saved.stubs.some((s) => s.id === "removed"), false);
  assert.equal(saved.stubs.find((s) => s.id === "edited").wallAngle, 2.5);
  assert.deepEqual(saved.stubs.find((s) => s.id === "corrected").corrections, JSON.parse(JSON.stringify(fixed.corrections)));
  const read = await (await request({ stubs: [], deleted: [] }, cookie)).json();
  assert.deepEqual(read.stubs.find((s) => s.id === "corrected").corrections, JSON.parse(JSON.stringify(fixed.corrections)));
});

test("correction and undo preserve null, omitted and boundary confidence scores", async () => {
  const cookie = await session();
  const scores = [null, undefined, 0, 1];
  const stubs = scores.map((confidence) => {
    const base = stub(`confidence-${confidence}`);
    base.event.facts = [{ id: "venue", label: "Old", value: "Old", source: "ticket", provenance: "live", confidence }];
    const fixed = applyCorrection(base, { factId: "venue", value: "New venue", id: "correct" });
    return undoCorrection(fixed, "venue");
  });
  const res = await request({ stubs, deleted: [] }, cookie);
  assert.equal(res.status, 200);
  const read = await (await request({ stubs: [], deleted: [] }, cookie)).json();
  for (const confidence of scores) {
    const saved = read.stubs.find((s) => s.id === `confidence-${confidence}`);
    assert.equal(saved.event.facts[0].confidence, confidence);
    assert.deepEqual(saved.corrections.map((c) => [c.kind, c.original.confidence]), [["correct", confidence], ["undo", confidence]]);
  }
});

test("validates undo targets in history order before saving any batch changes", async () => {
  const cookie = await session();
  const seed = await request({ stubs: [stub("previous")], deleted: ["already-deleted"] }, cookie);
  const before = await seed.json();
  const base = stub("history");
  base.event.facts = [
    { id: "venue", clientEntityKey: "ce_venue", label: "Venue", value: "Old", source: "ticket", provenance: "live" },
    { id: "date", clientEntityKey: "ce_date", label: "Date", value: "Old", source: "ticket", provenance: "live" },
    { id: "venue", clientEntityKey: "ce_other", label: "Other", value: "Old", source: "ticket", provenance: "live" },
  ];
  const entry = (patch = {}) => ({ ...correction(), clientEntityKey: "ce_venue", ...patch });
  const undo = (patch = {}) => entry({ id: "u1", kind: "undo", undoes: "c1", ...patch });
  const deferred = (patch = {}) => undo({ unresolvedIdentity: true, deferredUndo: true, ...patch });
  const cases = [
    [deferred({ at: "2026-10-12T11:59:00Z" }), entry({ at: "2026-10-12T12:00:00Z" })],
    [entry(), entry({ corrected: { value: "Other", label: "Other" } }), undo()],
    [entry(), entry({ kind: "confirm" }), deferred()],
    [entry(), deferred({ clientEntityKey: undefined }), entry({ clientEntityKey: "ce_other" }), deferred({ id: "u2", clientEntityKey: undefined })],
    [
      entry(), deferred({ clientEntityKey: undefined }),
      entry(), entry({ clientEntityKey: "ce_other" }),
      deferred({ id: "u2", clientEntityKey: undefined }),
    ],
    [entry(), deferred()],
    [entry(), deferred({ undoes: "missing" })],
    [entry({ unresolvedIdentity: true }), deferred()],
    [entry(), undo(), deferred({ id: "u2", undoes: "u1" })],
    [entry(), undo(), deferred({ id: "u2", clientEntityKey: "ce_other" })],
    [entry(), deferred({ factId: "date", clientEntityKey: "ce_date" })],
    [entry(), deferred({ clientEntityKey: "ce_lost" })],
    [entry({ clientEntityKey: undefined }), deferred({ clientEntityKey: "ce_date" })],
    [deferred({ clientEntityKey: "ce_lost" }), entry({ clientEntityKey: undefined })],
    [entry(), undo({ undoes: "missing" })],
    [entry({ unresolvedIdentity: true, deferredUndo: true })],
    [entry(), undo({ deferredUndo: true })],
    [entry(), undo({ unresolvedIdentity: true, deferredUndo: "true" })],
    [entry(), undo({ factId: "date", clientEntityKey: "ce_date" })],
    [entry(), undo({ clientEntityKey: "ce_other" })],
    [entry(), undo(), undo({ id: "u2" })],
    [undo(), entry()],
    [entry({ unresolvedIdentity: true }), undo()],
    [entry(), undo({ unresolvedIdentity: true }), undo(), undo({ id: "u2" })],
  ];
  for (const corrections of cases) {
    const res = await request({ stubs: [stub("good"), { ...base, corrections }], deleted: ["previous"], expectedRevision: before.revision }, cookie);
    assert.equal(res.status, 400, JSON.stringify(corrections));
    const read = await (await request({ stubs: [], deleted: [] }, cookie)).json();
    assert.deepEqual({ stubs: read.stubs, deleted: read.deleted, revision: read.revision, incarnations: read.incarnations }, { stubs: before.stubs, deleted: before.deleted, revision: before.revision, incarnations: before.incarnations });
  }
  const valid = [entry({ clientEntityKey: "ce_other" }), entry(), undo({ unresolvedIdentity: true, undoes: "missing" }), undo(), entry({ id: "c2", kind: "confirm" }), undo({ id: "u2", undoes: "c2" })];
  const res = await request({ stubs: [{ ...base, corrections: valid }], deleted: [], expectedRevision: before.revision }, cookie);
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).stubs.find((s) => s.id === "history").corrections, valid);
});

test("legacy and keyed references can undo one another only for an unambiguous fact", async () => {
  const cookie = await session();
  const base = stub("legacy-undo");
  base.event.facts = [{ id: "venue", clientEntityKey: "ce_venue", label: "Venue", value: "Old", source: "ticket", provenance: "live" }];
  const legacy = { ...correction() };
  delete legacy.clientEntityKey;
  const keyed = { ...legacy, id: "c2", kind: "confirm", clientEntityKey: "ce_venue" };
  const undoLegacy = { ...keyed, id: "u1", kind: "undo", undoes: "c1" };
  const undoKeyed = { ...legacy, id: "u2", kind: "undo", undoes: "c2" };
  const corrections = [legacy, keyed, undoLegacy, undoKeyed];
  const valid = await request({ stubs: [{ ...base, corrections }], deleted: [] }, cookie);
  assert.equal(valid.status, 200);
  base.event.facts.push({ ...base.event.facts[0], clientEntityKey: "ce_other" });
  const ambiguous = await request({ stubs: [{ ...base, corrections }], deleted: [] }, cookie);
  assert.equal(ambiguous.status, 400);
});

test("keyless undo requires a unique fact and ambiguous stored history stays audit-only", async () => {
  const { repairStoredUndos, mergeCorrections } = await import("../src/customer/studio/facts/correction-history.ts");
  const cookie = await session();
  const base = stub("keyless-undo");
  const fact = { id: "venue", clientEntityKey: "ce_a", label: "Venue", value: "New", source: "ticket", provenance: "live" };
  const target = { ...correction() };
  delete target.clientEntityKey;
  const undo = { ...target, id: "u1", kind: "undo", undoes: target.id };
  const unique = { ...base, event: { ...base.event, facts: [fact] }, corrections: [target, undo] };
  assert.equal((await request({ stubs: [unique], deleted: [] }, cookie)).status, 200);
  const before = await (await request({ stubs: [], deleted: [] }, cookie)).json();
  for (const facts of [[], [fact, { ...fact, clientEntityKey: "ce_b" }]]) {
    const ambiguous = { ...unique, event: { ...unique.event, facts } };
    const res = await request({ stubs: [ambiguous], deleted: [unique.id], expectedRevision: before.revision }, cookie);
    assert.equal(res.status, 400);
    const after = await (await request({ stubs: [], deleted: [] }, cookie)).json();
    assert.deepEqual({ stubs: after.stubs, deleted: after.deleted, revision: after.revision }, { stubs: before.stubs, deleted: before.deleted, revision: before.revision });
    const repaired = repairStoredUndos(ambiguous.corrections, facts);
    assert.deepEqual(repaired, [target, { ...undo, unresolvedIdentity: true }]);
    assert.deepEqual(repairStoredUndos([undo, target], facts), repaired);
    assert.deepEqual(repairStoredUndos(repaired, [fact]), repaired);
    assert.equal(activeCorrection({ ...unique, corrections: repaired }, "ce_a"), target);
  }
  const winner = { ...unique, event: { ...unique.event, facts: [fact, { ...fact, clientEntityKey: "ce_b" }] }, corrections: [] };
  assert.deepEqual(mergeCorrections(winner, unique), [target, { ...undo, unresolvedIdentity: true }]);
});

async function mergeAndResubmit(first, second) {
  const { foldWall } = await import("../src/customer/account/sync.ts");
  const cookie = await session();
  const seed = await request({ stubs: [first, stub("edited"), stub("removed")], deleted: [] }, cookie);
  assert.equal(seed.status, 200);
  const before = await seed.json();
  const client = foldWall([second], before.stubs, [], Date.now()).find((s) => s.id === first.id);
  const response = await request({ stubs: [second], deleted: [], expectedRevision: before.revision }, cookie);
  assert.equal(response.status, 200);
  const merged = await response.json();
  const shared = merged.stubs.find((s) => s.id === first.id);
  const edited = merged.stubs.find((s) => s.id === "edited");
  const retry = await request({
    stubs: [shared, { ...edited, updatedAt: (edited.updatedAt ?? 0) + 1, wallAngle: 5 }],
    deleted: ["removed"], expectedRevision: merged.revision,
  }, cookie);
  assert.equal(retry.status, 200);
  const saved = await retry.json();
  assert.equal(saved.revision, merged.revision + 1);
  assert.ok(saved.deleted.includes("removed"));
  assert.equal(saved.stubs.find((s) => s.id === "edited").wallAngle, 5);
  assert.equal(saved.stubs.some((s) => s.id === "removed"), false);
  return [client, shared, saved.stubs.find((s) => s.id === first.id)];
}

test("client and SQLite preserve concurrent undos and the merged wall syncs again", async () => {
  const base = stub("shared");
  base.event.facts = [{ id: "venue", label: "Venue", value: "Old", source: "ticket", provenance: "live" }];
  const fixed = applyCorrection(base, { factId: "venue", value: "New", now: new Date(1000) });
  const first = undoCorrection(fixed, "venue", new Date(2000));
  const second = undoCorrection(fixed, "venue", new Date(3000));
  const copies = await mergeAndResubmit(first, second);
  assert.equal(second.corrections.at(-1).unresolvedIdentity, undefined);
  const expected = JSON.parse(JSON.stringify([...first.corrections, { ...second.corrections.at(-1), unresolvedIdentity: true, deferredUndo: true }]));
  for (const copy of copies) {
    assert.deepEqual(JSON.parse(JSON.stringify(copy.corrections)), expected);
    assert.equal(entries(copy, "venue").length, 2);
    assert.equal(activeCorrection(copy, "venue"), undefined);
    assert.equal(unresolvedHistory(copy), false);
    const editedAgain = applyCorrection(copy, { factId: "venue", value: "Another venue", now: new Date(4000) });
    assert.equal(unresolvedHistory(editedAgain), false);
    assert.equal(activeCorrection(editedAgain, "venue").corrected.value, "Another venue");
  }
});

test("notice pairs deferred undos with correction occurrences despite clock order and reused IDs", () => {
  const base = stub("notice-occurrences");
  base.event.facts = [{ id: "venue", clientEntityKey: "key", label: "Venue", value: "Old", source: "ticket", provenance: "live" }];
  const target = { ...correction(), clientEntityKey: "key" };
  const undo = { ...target, id: "u1", kind: "undo", undoes: target.id };
  const deferred = { ...undo, id: "u2", unresolvedIdentity: true, deferredUndo: true };
  assert.equal(unresolvedHistory({ ...base, corrections: [target, deferred, undo] }), false);
  const next = { ...target, corrected: { value: "Again", label: "Again" } };
  assert.equal(unresolvedHistory({ ...base, corrections: [target, undo, next, deferred] }), true);
});

function venuePeers() {
  const base = stub("venues");
  const venue = { id: "venue", clientEntityKey: "ce_A", label: "Venue", value: "Old", source: "ticket", provenance: "live" };
  const target = correction();
  delete target.clientEntityKey;
  const undo = { ...target, id: "u1", kind: "undo", undoes: target.id, clientEntityKey: venue.clientEntityKey };
  const older = { ...base, updatedAt: 100, event: { ...base.event, facts: [venue] }, corrections: [target, undo] };
  const newer = { ...base, updatedAt: 200, event: { ...base.event, facts: [venue, { ...venue, clientEntityKey: "ce_B" }] } };
  return { older, newer, target, undo };
}

test("client and SQLite defer an undo when a peer adds a second venue", async () => {
  const { older, newer, target, undo } = venuePeers();
  for (const copy of await mergeAndResubmit(older, newer)) {
    assert.deepEqual(copy.corrections, [target, { ...undo, unresolvedIdentity: true, deferredUndo: true }]);
    assert.deepEqual(entries(copy, "ce_A"), []);
    assert.deepEqual(entries(copy, "ce_B"), []);
  }
});

test("peer merges preserve both undo occurrences when a venue becomes ambiguous or disappears", async () => {
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const { older, newer, target, undo } = venuePeers();
  const keyed = { ...target, clientEntityKey: "ce_A" };
  const legacyUndo = { ...undo };
  delete legacyUndo.clientEntityKey;
  for (const [correctionEntry, undoEntry] of [[keyed, legacyUndo], [target, undo]]) {
    const secondUndo = { ...undoEntry, id: "u2" };
    const history = [correctionEntry, undoEntry, { ...correctionEntry }, secondUndo];
    const deferred = c => ({ ...c, unresolvedIdentity: true, deferredUndo: true });
    const expected = [correctionEntry, deferred(undoEntry), correctionEntry, deferred(secondUndo)];
    for (const facts of [newer.event.facts, newer.event.facts.slice(1)]) {
      const winner = { ...newer, event: { ...newer.event, facts } };
      const copies = await mergeAndResubmit({ ...older, corrections: history }, winner);
      for (const copy of copies) {
        assert.deepEqual(copy.corrections, expected);
        const unique = { ...newer, updatedAt: 300, event: older.event };
        const restored = mergePeerStub(unique, copy);
        assert.deepEqual(restored.corrections, history);
        assert.equal(activeCorrection(restored, "ce_A"), undefined);
      }
    }
  }
});

test("peer merges keep the keyed undo after a legacy undo reserves the first use of an ID", async () => {
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const { older, newer, target, undo } = venuePeers();
  const keyed = { ...target, clientEntityKey: "ce_A" };
  const legacy = { ...undo };
  delete legacy.clientEntityKey;
  const reused = { ...keyed, corrected: { value: "Again", label: "Again" } };
  const secondUndo = { ...undo, id: "u2" };
  const history = [keyed, legacy, reused, secondUndo];
  const deferred = { ...legacy, unresolvedIdentity: true, deferredUndo: true };

  for (const copy of await mergeAndResubmit({ ...older, corrections: history }, newer)) {
    assert.deepEqual(copy.corrections, [keyed, deferred, reused, secondUndo]);
    assert.equal(activeCorrection(copy, "ce_A"), copy.corrections[0]);
    assert.equal(activeCorrection(copy, "ce_B"), undefined);
    const pending = { ...copy, corrections: copy.corrections.slice(0, -1) };
    const undone = undoCorrection(pending, "ce_A");
    assert.equal(undone.corrections.length, history.length);
    assert.equal(undone.corrections.at(-1).undoes, reused.id);
    assert.equal(activeCorrection(undone, "ce_A"), copy.corrections[0]);
    const restored = mergePeerStub({ ...older, updatedAt: 300, corrections: undefined }, copy);
    assert.deepEqual(restored.corrections, history);
    assert.equal(activeCorrection(restored, "ce_A"), undefined);
  }
});

test("both cross-tab choices defer legacy undos made ambiguous by local facts", async () => {
  const { detectCrossTabSelectionConflict, keepCrossTabSelection, adoptCrossTabSelection } = await import("../src/customer/studio/versions/versions.ts");
  const { older, newer, target, undo } = venuePeers();
  const keyed = { ...target, clientEntityKey: "ce_A", kind: "confirm" };
  const legacy = { ...undo };
  delete legacy.clientEntityKey;
  const redundant = { ...legacy, id: "u2", unresolvedIdentity: true, deferredUndo: true };
  older.corrections = [keyed, legacy, redundant];
  older.currentVersionId = "other";
  older.versions = [...older.versions, { ...older.versions[0], id: "other" }];
  const conflict = detectCrossTabSelectionConflict(newer, JSON.stringify([older]));
  assert.ok(conflict);
  for (const select of [keepCrossTabSelection, adoptCrossTabSelection]) {
    const merged = select(newer, conflict);
    const deferred = { ...legacy, unresolvedIdentity: true, deferredUndo: true };
    assert.deepEqual(merged.corrections, [keyed, deferred, { ...deferred, id: "u2" }]);
    assert.deepEqual(entries(merged, "ce_A"), [keyed]);
  }
});

test("only stored histories can upgrade an already ambiguous undo before sync", async () => {
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const { older, newer, target, undo } = venuePeers();
  const stored = { ...older, event: newer.event };
  const cookie = await session();
  assert.equal((await request({ stubs: [stored], deleted: [] }, cookie)).status, 400);
  const merged = mergePeerStub(newer, stored);
  assert.deepEqual(merged.corrections, [target, { ...undo, unresolvedIdentity: true, deferredUndo: true }]);
  assert.equal((await request({ stubs: [merged], deleted: [] }, cookie)).status, 200);
});

test("merging a peer cannot hide a missing deferred target from validation", async () => {
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const base = stub("missing-target");
  const undo = { ...correction(), kind: "undo", id: "u", undoes: "missing", unresolvedIdentity: true, deferredUndo: true };
  const merged = mergePeerStub(base, { ...base, corrections: [undo] });
  const response = await request({ stubs: [merged], deleted: [] }, await session());
  assert.equal(response.status, 400);
});

test("a peer undo whose target was discarded on an ID collision stays audit-only", async () => {
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const base = stub("collision");
  const copy = (clientEntityKey, updatedAt) => ({
    ...base, updatedAt, corrections: [{ ...correction(), clientEntityKey }],
    event: { ...base.event, facts: [{ id: "venue", clientEntityKey, label: "Venue", value: "New", source: "ticket", provenance: "live" }] },
  });
  const winner = copy("ce_A", 200);
  const peer = copy("ce_B", 100);
  const undo = { ...peer.corrections[0], kind: "undo", id: "u", undoes: "c1" };
  peer.corrections.push(undo);
  const merged = mergePeerStub(winner, peer);
  assert.deepEqual(merged.corrections, [...winner.corrections, { ...undo, unresolvedIdentity: true }]);
  assert.equal(activeCorrection(merged, "ce_A").id, "c1");
  const response = await request({ stubs: [merged], deleted: [] }, await session());
  assert.equal(response.status, 200);
});

test("a same-key ID collision cannot undo the retained correction on replay or resubmission", async () => {
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const base = stub("same-key-collision");
  const venue = { id: "venue", clientEntityKey: "ce_A", label: "Venue", value: "Winner", source: "ticket", provenance: "live" };
  const target = { ...correction(), clientEntityKey: "ce_A", corrected: { value: "Winner", label: "Winner" } };
  const other = { ...target, corrected: { value: "Loser", label: "Loser" } };
  const undo = { ...other, id: "u", kind: "undo", undoes: target.id, at: "2026-10-11" };
  const winner = { ...base, updatedAt: 200, event: { ...base.event, facts: [venue] }, corrections: [target] };
  const peer = { ...base, updatedAt: 100, event: { ...base.event, facts: [venue] }, corrections: [other, undo] };
  const merged = mergePeerStub(winner, peer);
  assert.deepEqual(merged.corrections, [target, { ...undo, unresolvedIdentity: true }]);
  assert.equal(activeCorrection(merged, "ce_A").corrected.value, "Winner");
  const cookie = await session();
  const first = await request({ stubs: [merged], deleted: [] }, cookie);
  assert.equal(first.status, 200);
  const saved = await first.json();
  const retry = await request({ stubs: saved.stubs, deleted: [], expectedRevision: saved.revision }, cookie);
  assert.equal(retry.status, 200);
  const retried = await retry.json();
  const resubmitted = retried.stubs[0];
  assert.deepEqual(resubmitted.corrections, merged.corrections);
  assert.equal(activeCorrection(resubmitted, "ce_A").corrected.value, "Winner");
  const validUndo = { ...target, id: "u2", kind: "undo", undoes: target.id, at: "2026-10-13" };
  const later = { ...resubmitted, corrections: [...resubmitted.corrections, validUndo] };
  const final = await request({ stubs: [later], deleted: [], expectedRevision: retried.revision }, cookie);
  assert.equal(final.status, 200);
  const finalStub = (await final.json()).stubs[0];
  assert.equal(activeCorrection(finalStub, "ce_A"), undefined);
  assert.equal(unresolvedHistory(merged), true);
  assert.equal(unresolvedHistory(later), true);
  assert.equal(unresolvedHistory(finalStub), true);
});

test("reordered shared target remains replayable after ambiguity clears", async () => {
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const { older, newer, target, undo } = venuePeers();
  const reversed = Object.fromEntries(Object.entries(target).reverse().map(([key, value]) => [key,
    value && typeof value === "object" ? Object.fromEntries(Object.entries(value).reverse()) : value]));
  older.corrections = [reversed, undo];
  newer.corrections = [target];
  const merged = mergePeerStub(newer, older);
  assert.deepEqual(merged.corrections, [target, { ...undo, unresolvedIdentity: true, deferredUndo: true }]);
  const cookie = await session();
  const first = await request({ stubs: [merged], deleted: [] }, cookie);
  assert.equal(first.status, 200);
  const saved = await first.json();
  const unique = { ...saved.stubs[0], updatedAt: 300, event: { ...saved.stubs[0].event, facts: [older.event.facts[0]] } };
  const recovered = mergePeerStub(unique, saved.stubs[0]);
  assert.deepEqual(recovered.corrections, [target, undo]);
  assert.equal(activeCorrection(recovered, "ce_A"), undefined);
  const retry = await request({ stubs: [recovered], deleted: [], expectedRevision: saved.revision }, cookie);
  assert.equal(retry.status, 200);
  assert.equal(activeCorrection((await retry.json()).stubs[0], "ce_A"), undefined);
});

test("a shared ID on another row does not hide the peer undo's actual target", async () => {
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const base = stub("shared-id");
  const target = { ...correction(), clientEntityKey: "ce_A" };
  const other = { ...target, clientEntityKey: "ce_B" };
  const undo = { ...target, id: "u1", kind: "undo", undoes: target.id };
  const winner = { ...base, updatedAt: 200, corrections: [target] };
  const peer = { ...base, updatedAt: 100, corrections: [other, target, undo] };
  assert.deepEqual(mergePeerStub(winner, peer).corrections, [target, undo]);
});

test("ambiguous local undo neither selects a target nor appends an invalid reference", () => {
  const base = stub("duplicate");
  const first = applyCorrection(base, { factId: "venue", value: "First", id: "c1" });
  const second = applyCorrection(first, { factId: "venue", value: "Second", id: "c1" });
  const undo = { ...second.corrections[1], kind: "undo", id: "u1", undoes: "c1" };
  const saved = { ...second, corrections: [...second.corrections, undo] };
  assert.equal(undoCorrection(second, "venue"), second);
  assert.equal(undoCorrection(saved, "venue"), saved);
});

test("merging an unrelated edit keeps a same-time venue confirmation after the date undo", async () => {
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const base = stub("tied");
  base.event.facts.push({ id: "venue", value: base.event.venue, label: "Venue", source: "ticket", provenance: "live" });
  base.event.facts.find((f) => f.id === "date").performances = [
    { dateISO: "2024-10-11" }, { dateISO: "2024-10-12", venue: base.event.venue },
  ];
  const now = new Date("2026-10-12T12:00:00Z");
  const first = applyCorrection(base, { factId: "date", value: "2024-10-11", now });
  const second = applyCorrection(first, { factId: "date", value: "2024-10-12", now });
  const restored = undoCorrection(second, "date", now);
  assert.equal(requiredBlockers(restored).length, 2);
  const confirmed = applyCorrection(restored, { factId: "venue", value: base.event.venue, now });
  assert.deepEqual(requiredBlockers(confirmed), []);
  const peer = applyCorrection(base, { factId: "weather", value: "Clear", id: "peer", now });
  const merged = mergePeerStub({ ...confirmed, updatedAt: 200 }, { ...peer, updatedAt: 100 });
  assert.equal(merged.corrections.length, 5);
  assert.deepEqual(requiredBlockers(merged), []);
});

test("a peer clock behind the correction cannot move its undo ahead of the target", async () => {
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const base = stub("skew");
  const target = { ...correction(), kind: "confirm" };
  const undo = { ...target, kind: "undo", id: "u", undoes: target.id, at: "2026-10-11" };
  const audit = { ...undo, id: "audit", unresolvedIdentity: true };
  const merged = mergePeerStub({ ...base, corrections: [target, audit, undo] },
    { ...base, corrections: [target, { ...undo, id: "later", at: "2026-10-13" }] });
  assert.deepEqual(merged.corrections.filter((c) => !c.unresolvedIdentity), [target, undo]);
  assert.equal(merged.corrections.length, 4);
});

test("peer undos follow the winning legacy fact key across merges and SQLite sync", async () => {
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const cookie = await session();
  const base = stub("switch");
  const target = correction();
  delete target.clientEntityKey;
  const copy = (clientEntityKey, updatedAt) => ({
    ...base, updatedAt, event: { ...base.event, facts: [
      { id: "venue", clientEntityKey, label: "Venue", value: "Old", source: "ticket", provenance: "live" },
    ] },
  });
  const undo = (clientEntityKey) => ({
    ...target, kind: "undo", undoes: target.id, id: clientEntityKey, clientEntityKey, at: "2026-10-13",
  });
  const audit = { ...undo("ce_B"), id: "audit", unresolvedIdentity: true };
  const first = mergePeerStub(
    { ...copy("ce_A", 200), corrections: [target, undo("ce_A")] },
    { ...copy("ce_B", 100), corrections: [target, audit, undo("ce_B")] },
  );
  const checkReplay = (wall, key) => {
    assert.equal(activeCorrection(wall, key), undefined);
    assert.deepEqual(entries(wall, key), [target, undo(key)]);
    assert.deepEqual(wall.corrections.find((c) => c.id === "audit"), audit);
    assert.equal(wall.corrections.length, 4);
  };
  checkReplay(first, "ce_A");
  const seed = await request({ stubs: [first], deleted: [] }, cookie);
  assert.equal(seed.status, 200);
  const saved = await seed.json();
  const edit = { ...copy("ce_B", 300), wallAngle: 3 };
  checkReplay(mergePeerStub(edit, saved.stubs[0]), "ce_B");
  const response = await request({ stubs: [edit], deleted: [], expectedRevision: saved.revision }, cookie);
  assert.equal(response.status, 200);
  const merged = await response.json();
  checkReplay(merged.stubs[0], "ce_B");
  const retry = await request({ stubs: merged.stubs, deleted: [], expectedRevision: merged.revision }, cookie);
  assert.equal(retry.status, 200);
  checkReplay((await retry.json()).stubs[0], "ce_B");
  checkReplay(mergePeerStub(copy("ce_A", 400), merged.stubs[0]), "ce_A");
});

test("a redundant legacy undo takes over when a keyed undo loses its fact", async () => {
  const { repairStoredUndos } = await import("../src/customer/studio/facts/correction-history.ts");
  const target = correction();
  delete target.clientEntityKey;
  const legacy = { ...target, kind: "undo", id: "legacy", undoes: target.id };
  const keyed = { ...legacy, id: "keyed", clientEntityKey: "ce_A" };
  const facts = [{ id: "venue", clientEntityKey: "ce_A" }];
  const original = repairStoredUndos([target, keyed, legacy], facts);
  assert.deepEqual(original.filter((c) => !c.unresolvedIdentity), [target, keyed]);
  const changed = repairStoredUndos(original, [{ id: "venue", clientEntityKey: "ce_B" }]);
  assert.deepEqual(changed.filter((c) => !c.unresolvedIdentity), [target, legacy]);
  assert.deepEqual(repairStoredUndos(changed, facts), original);
  assert.equal(repairStoredUndos(original, facts), original);
});

test("concurrent undos remain syncable when another fact shares the target ID", async () => {
  const base = stub("shared-row-id");
  const venue = { id: "venue", label: "Venue", value: "Old", source: "ticket", provenance: "live" };
  base.event.facts = [{ ...venue, clientEntityKey: "ce_A" }, { ...venue, clientEntityKey: "ce_B" }];
  const target = { ...correction(), clientEntityKey: "ce_A", at: "2026-10-12T12:00:00.000Z" };
  const other = { ...target, clientEntityKey: "ce_B" };
  const undo = (id, at) => ({ ...target, id, kind: "undo", undoes: target.id, at });
  const first = { ...base, updatedAt: 100, corrections: [target, other, undo("u1", "2026-10-12T12:01:00.000Z")] };
  const second = { ...base, updatedAt: 200, corrections: [target, other, undo("u2", "2026-10-12T12:02:00.000Z")] };
  for (const copy of await mergeAndResubmit(first, second)) {
    assert.deepEqual(copy.corrections.map(c => [c.id, c.deferredUndo]), [["c1", undefined], ["c1", undefined], ["u1", undefined], ["u2", true]]);
  }
});

test("a slow undo stays before a subsequent venue confirmation during a peer merge", async () => {
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const base = stub("slow-confirm");
  base.event.facts.push({ id: "venue", value: base.event.venue, label: "Venue", source: "ticket", provenance: "live" });
  base.event.facts.find(f => f.id === "date").performances = [{ dateISO: "2024-10-11" }, { dateISO: "2024-10-12", venue: base.event.venue }];
  const at = time => new Date(`2026-10-12T${time}:00.000Z`);
  const first = applyCorrection(base, { factId: "date", value: "2024-10-11", now: at("11:58") });
  const second = applyCorrection(first, { factId: "date", value: "2024-10-12", now: at("12:00") });
  const undone = undoCorrection(second, "date", at("11:59"));
  const confirmed = applyCorrection(undone, { factId: "venue", value: base.event.venue, now: new Date("2026-10-12T11:59:30.000Z") });
  assert.deepEqual(requiredBlockers(confirmed), []);
  const peer = applyCorrection(base, { factId: "weather", value: "Clear", id: "peer", now: at("11:58") });
  for (const [winner, loser] of [[confirmed, peer], [peer, confirmed]]) {
    const merged = mergePeerStub({ ...winner, updatedAt: 200 }, { ...loser, updatedAt: 100 });
    assert.deepEqual(merged.corrections.filter(c => c.id !== "peer").map(c => c.id), confirmed.corrections.map(c => c.id));
    assert.deepEqual(requiredBlockers(merged), []);
  }
});

test("a slow undo precedes reuse of its target ID and the merged wall syncs again", async () => {
  const base = stub("slow-reuse");
  base.event.facts = [{ id: "venue", clientEntityKey: "key", label: "Venue", value: "Old", source: "ticket", provenance: "live" }];
  const target = { ...correction(), at: "2026-10-12T12:00:00.000Z" };
  const undo = { ...target, id: "undo", kind: "undo", undoes: target.id, at: "2026-10-12T11:59:00.000Z" };
  const reused = { ...target, at: "2026-10-12T11:59:30.000Z", corrected: { value: "Again", label: "Again" } };
  const sequential = { ...base, updatedAt: 200, corrections: [target, undo, reused] };
  const peer = { ...base, updatedAt: 100, corrections: [{ ...target, id: "peer", factId: "weather", at: "2026-10-12T11:58:00.000Z" }] };
  for (const copy of await mergeAndResubmit(peer, sequential)) {
    assert.deepEqual(copy.corrections.filter(c => c.id !== "peer").map(c => c.kind), ["correct", "undo", "correct"]);
  }
});

test("stored skewed undos find their target when another row shares its ID", async () => {
  const { repairStoredUndos } = await import("../src/customer/studio/facts/correction-history.ts");
  const fact = { id: "venue", value: "Old", label: "Venue", source: "ticket", provenance: "live" };
  const facts = [{ ...fact, clientEntityKey: "ce_A" }, { ...fact, clientEntityKey: "ce_B" }];
  const target = { ...correction(), clientEntityKey: "ce_A" };
  const other = { ...target, clientEntityKey: "ce_B" };
  const undo = { ...target, id: "undo", kind: "undo", undoes: target.id, at: "2026-10-11" };
  assert.deepEqual(repairStoredUndos([undo, other, target], facts), [other, target, undo]);
});

test("a peer undo follows the shared target when a later weather edit raised its sort time", async () => {
  const base = stub("shared-clock");
  base.event.facts = [{ id: "venue", clientEntityKey: "key", label: "Venue", value: "Old", source: "ticket", provenance: "live" }];
  const target = correction();
  const weather = { ...target, id: "weather", factId: "weather", clientEntityKey: "sky", at: "2026-10-12T00:02:00.000Z" };
  const undo = { ...target, id: "undo", kind: "undo", undoes: target.id, at: "2026-10-12T00:01:00.000Z" };
  const winner = { ...base, updatedAt: 200, corrections: [weather, target] };
  const peer = { ...base, updatedAt: 100, corrections: [target, undo] };
  for (const copy of await mergeAndResubmit(winner, peer)) {
    assert.deepEqual(copy.corrections, [weather, target, undo]);
    assert.equal(activeCorrection(copy, "key"), undefined);
  }
});

test("concurrent undos of a reused ID keep the redundant undo audit-only with either winner", async () => {
  const base = stub("shared-reuse");
  base.event.facts = [{ id: "venue", clientEntityKey: "key", label: "Venue", value: "Old", source: "ticket", provenance: "live" }];
  const target = correction();
  const first = { ...target, id: "first", kind: "undo", undoes: target.id, at: "2026-10-12T00:01:00.000Z" };
  const reused = { ...target, corrected: { value: "Again", label: "Again" }, at: "2026-10-12T00:02:00.000Z" };
  const shared = [target, first, reused];
  const early = { ...first, id: "early", at: "2026-10-12T00:03:00.000Z" };
  const late = { ...first, id: "late", at: "2026-10-12T00:04:00.000Z" };
  for (const [a, b] of [[early, late], [late, early]]) {
    const winner = { ...base, updatedAt: 200, corrections: [...shared, a] };
    const peer = { ...base, updatedAt: 100, corrections: [...shared, b] };
    for (const copy of await mergeAndResubmit(winner, peer)) {
      assert.deepEqual(copy.corrections, [...shared, early, { ...late, unresolvedIdentity: true }]);
      assert.equal(activeCorrection(copy, "key"), undefined);
    }
  }
});

test("an undo of the first occurrence cannot consume an identical later correction", async () => {
  const base = stub("identical-reuse");
  base.event.facts = [{ id: "venue", clientEntityKey: "key", label: "Venue", value: "New", source: "ticket", provenance: "live" }];
  const target = correction();
  const first = { ...target, id: "first", kind: "undo", undoes: target.id };
  const late = { ...first, id: "late", at: "2026-10-12T00:01:00.000Z" };
  const winner = { ...base, updatedAt: 200, corrections: [target, first, { ...target }] };
  const peer = { ...base, updatedAt: 100, corrections: [target, late] };
  for (const copy of await mergeAndResubmit(winner, peer)) {
    assert.deepEqual(copy.corrections, [...winner.corrections, { ...late, unresolvedIdentity: true }]);
    assert.equal(activeCorrection(copy, "key").id, target.id);
  }
});
