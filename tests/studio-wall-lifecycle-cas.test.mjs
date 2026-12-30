import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import "./analytics-hooks.mjs";

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (spec === "next/server") return next("next/server.js", ctx);
    return next(spec, ctx);
  },
});

const dir = mkdtempSync(join(tmpdir(), "ticketstub-wall-cas-"));
const savedEnv = { ...process.env };
Object.assign(process.env, {
  NODE_ENV: "test",
  TICKETSTUB_RUNTIME_MODE: "demo",
  TICKETSTUB_DB: join(dir, "app.sqlite"),
  TICKETSTUB_FILES: join(dir, "files"),
  CONTEXT_SECRET: "wall-cas-test-key-at-least-32-chars-long",
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  Object.assign(process.env, savedEnv);
});

const store = await import("../src/customer/studio/store.ts");
const sync = await import("../src/customer/account/sync.ts");
const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const { getStorage } = await import("../src/server/index.ts");
const { openDatabase, SqliteStorage } = await import("../src/server/sqlite.ts");
const { publicStub } = await import("../src/server/project.ts");
const { hashToken } = await import("../src/server/crypto.ts");
const { POST: POST_WALL_SYNC } = await import("../src/app/api/wall/sync/route.ts");

const storage = getStorage();
const ORIGIN = "http://127.0.0.1:3000";
const WALL = store.WALL_STORAGE_KEY;
const META = store.WALL_META_KEY;
const DELETED = "ticketstub.wall.deleted.v1";

const makeVersion = (id, seed, parentId = "v0") => ({
  id,
  parentId,
  edition: "researched",
  art: { kind: "procedural", seed, provenance: "simulated" },
  createdAt: `2026-10-12T00:00:0${seed}.000Z`,
});

const makeStub = (id, updatedAt = 100, extras = {}) => {
  const s = newStub(structuredClone(PALE_HOURS), id);
  s.createdAt = "2026-10-12T00:00:00.000Z";
  s.versions = [{ ...s.versions[0], id: "v0", createdAt: s.createdAt }];
  s.currentVersionId = "v0";
  s.wallAngle = 0;
  s.updatedAt = updatedAt;
  return { ...s, ...extras };
};

const makeCorrection = (id, value, at) => ({
  id,
  factId: "venue",
  kind: "correct",
  original: { value: "Old Venue", label: "Old Venue", source: "ticket", provenance: "live", confidence: 0.5 },
  corrected: { value, label: value },
  by: "you",
  at,
});

async function makeAccountSession() {
  const now = Date.now();
  const account = await storage.findOrCreateAccount(`cas-${randomUUID()}@example.com`, now);
  const rawToken = randomBytes(24).toString("base64url");
  await storage.createSession(hashToken(rawToken), account.id, now, now + 3600_000);
  return { account, cookie: `ts_session=${rawToken}` };
}

function syncReq(body, cookie) {
  return new Request(`${ORIGIN}/api/wall/sync`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      cookie,
    },
    body: JSON.stringify(body),
  });
}

function createStorageMap(initial = new Map()) {
  const bytes = initial;
  const blocked = new Set();
  return {
    bytes,
    blocked,
    api: {
      getItem: (k) => bytes.get(k) ?? null,
      setItem: (k, v) => {
        if (blocked.has(k)) throw new DOMException("blocked", "QuotaExceededError");
        bytes.set(k, String(v));
      },
      removeItem: (k) => {
        bytes.delete(k);
      },
    },
  };
}

let tabBytes;
let storageState;
let syncedEvents;

beforeEach(() => {
  tabBytes = new Map();
  storageState = createStorageMap(tabBytes);
  globalThis.localStorage = storageState.api;
  globalThis.window = new EventTarget();
  syncedEvents = [];
  window.addEventListener(sync.WALL_SYNCED, (ev) => syncedEvents.push(ev.detail));
});

test("peer-edit merge policy preserves immutable versions and corrections from both sides", () => {
  const base = makeStub("peer-merge", 100);
  const peerA = {
    ...base,
    updatedAt: 200,
    material: "card",
    versions: [...base.versions, makeVersion("v1-a", 1)],
    currentVersionId: "v1-a",
    corrections: [makeCorrection("c1", "Hall A", "2026-10-12T00:01:00.000Z")],
  };
  const peerB = {
    ...base,
    updatedAt: 300,
    material: "framed",
    personal: { ...base.personal, note: "Tab B note" },
    versions: [...base.versions, makeVersion("v2-b", 2)],
    currentVersionId: "v2-b",
    corrections: [makeCorrection("c2", "Hall B", "2026-10-12T00:02:00.000Z")],
    photos: ["data:image/png;base64,localphoto"],
  };

  const merged = mergePeerStub(peerB, peerA, { mineIncarnation: 1, peerIncarnation: 1, keepMinePhotos: true });
  assert.equal(merged.material, "framed");
  assert.equal(merged.personal.note, "Tab B note");
  assert.equal(merged.currentVersionId, "v2-b");
  assert.deepEqual(
    merged.versions.map((v) => v.id),
    ["v0", "v2-b", "v1-a"],
  );
  assert.deepEqual(
    merged.corrections?.map((c) => c.id),
    ["c1", "c2"],
  );
  assert.deepEqual(merged.photos, ["data:image/png;base64,localphoto"]);
});

test("server syncWall preserves peer-added versions even when incoming stub has older updatedAt", async () => {
  const { account } = await makeAccountSession();
  const base = makeStub("s-peer", 100);
  const fromA = {
    ...base,
    updatedAt: 250,
    versions: [...base.versions, makeVersion("v-a", 3)],
    currentVersionId: "v-a",
  };
  const fromB = {
    ...base,
    updatedAt: 180,
    versions: [...base.versions, makeVersion("v-b", 4)],
    currentVersionId: "v-b",
    corrections: [makeCorrection("c-b", "Arena B", "2026-10-12T00:03:00.000Z")],
  };

  const r1 = await storage.syncWall(account.id, [fromA], [], 250);
  assert.equal(r1.revision, 1);
  const r2 = await storage.syncWall(account.id, [fromB], [], 300);
  assert.equal(r2.revision, 2);
  assert.equal(r2.stubs[0].currentVersionId, "v-a");
  assert.deepEqual(
    r2.stubs[0].versions.map((v) => v.id),
    ["v0", "v-a", "v-b"],
  );
  assert.deepEqual(
    r2.stubs[0].corrections?.map((c) => c.id),
    ["c-b"],
  );
});

test("server CAS fence returns 409 conflict on stale expectedRevision and syncNow converges cleanly", async () => {
  const { cookie } = await makeAccountSession();
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "/api/wall/sync");
    return POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
  };

  // Seed initial shared stub at revision 1 from device A.
  const base = makeStub("cas-stub", 100);
  assert.equal(store.upsertStub(base), true);
  const first = await sync.syncNow();
  assert.equal(first.ok, true);
  const metaAfterFirst = store.readWallMeta();
  assert.equal(metaAfterFirst.status, "known");
  assert.equal(metaAfterFirst.meta.serverRevision, 1);

  // Another device/tab syncs v-peer directly to the server, advancing server wall_revision to 2.
  const peerEdit = {
    ...base,
    updatedAt: Date.now() + 50,
    versions: [...base.versions, makeVersion("v-peer", 5)],
    currentVersionId: "v-peer",
  };
  const peerRes = await POST_WALL_SYNC(syncReq({ stubs: [peerEdit], deleted: [], expectedRevision: 1, incarnations: { "cas-stub": 1 } }, cookie));
  assert.equal(peerRes.status, 200);
  assert.equal((await peerRes.json()).revision, 2);

  // Stale expectedRevision=1 direct API call is rejected with 409 conflict without mutating server state.
  const staleRes = await POST_WALL_SYNC(syncReq({ stubs: [base], deleted: [], expectedRevision: 1 }, cookie));
  assert.equal(staleRes.status, 409);
  const staleBody = await staleRes.json();
  assert.equal(staleBody.error.code, "conflict");
  assert.equal(staleBody.revision, 2);

  // Local device edits its own version v-local while still holding stale serverRevision=1.
  const localEdit = {
    ...store.getStub("cas-stub"),
    versions: [...store.getStub("cas-stub").versions, makeVersion("v-local", 6)],
    currentVersionId: "v-local",
    personal: { ...base.personal, note: "Kept across CAS retry" },
  };
  assert.equal(store.upsertStub(localEdit), true);
  // Make local updatedAt strictly newer than peerEdit so localEdit wins scalar fields while preserving v-peer.
  const bumped = store.getStub("cas-stub");
  assert.equal(
    store.writeWall([{ ...bumped, updatedAt: peerEdit.updatedAt + 500 }]),
    true,
  );

  // syncNow hits 409 on revision 1, folds server revision 2 (v-peer), retries at expectedRevision=2, and converges at revision 3!
  const converged = await sync.syncNow();
  assert.equal(converged.ok, true);
  const finalMeta = store.readWallMeta();
  assert.equal(finalMeta.status, "known");
  assert.equal(finalMeta.meta.serverRevision, 3);
  const finalStub = store.getStub("cas-stub");
  assert.equal(finalStub.personal.note, "Kept across CAS retry");
  assert.deepEqual(
    finalStub.versions.map((v) => v.id),
    ["v0", "v-local", "v-peer"],
  );
});

test("POST /api/wall/sync rejects malformed expectedRevision or incarnations with 400", async () => {
  const { cookie } = await makeAccountSession();
  for (const bad of [
    { stubs: [], deleted: [], expectedRevision: -1 },
    { stubs: [], deleted: [], expectedRevision: "1" },
    { stubs: [], deleted: [], expectedRevision: 1.5 },
    { stubs: [], deleted: [], incarnations: "bad" },
    { stubs: [], deleted: [], incarnations: { valid: 0 } },
    { stubs: [], deleted: [], incarnations: { "bad id": 1 } },
  ]) {
    const res = await POST_WALL_SYNC(syncReq(bad, cookie));
    assert.equal(res.status, 400);
  }
});

test("interleaving: local delete between sync read and response never resurrects deleted stub", async () => {
  const { cookie } = await makeAccountSession();
  const s1 = makeStub("del-race", 100);
  assert.equal(store.upsertStub(s1), true);

  let injectedDelete = false;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    const res = await POST_WALL_SYNC(syncReq(body, cookie));
    if (!injectedDelete) {
      injectedDelete = true;
      // Peer tab in the same browser deletes del-race while this sync request is awaiting the server.
      assert.equal(store.removeStub("del-race"), true);
    }
    return res;
  };

  const first = await sync.syncNow();
  assert.equal(first.ok, true);
  assert.equal(store.stubPresence("del-race"), "absent");
  assert.deepEqual(store.loadDeleted(), ["del-race"]);

  // Follow-up sync pushes the in-flight deletion to the server so server tombstones it.
  const second = await sync.syncNow();
  assert.equal(second.ok, true);
  assert.deepEqual(store.loadDeleted(), []);
  const check = await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie));
  const checkBody = await check.json();
  assert.deepEqual(checkBody.stubs, []);
  assert.deepEqual(checkBody.deleted, ["del-race"]);
});

test("interleaving: same-ID explicit restore bumps incarnation and never merges deleted incarnation history", async () => {
  const { cookie } = await makeAccountSession();
  globalThis.fetch = async (url, init) => POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));

  const oldStub = {
    ...makeStub("same-id", 1000),
    versions: [makeVersion("v0", 0), makeVersion("old-v1", 7)],
    currentVersionId: "old-v1",
    corrections: [makeCorrection("old-c", "Old Hall", "2026-10-12T00:00:10.000Z")],
  };
  assert.equal(store.upsertStub(oldStub), true);
  assert.equal((await sync.syncNow()).ok, true);

  // Delete and sync tombstone (incarnation 1).
  assert.equal(store.removeStub("same-id"), true);
  assert.equal((await sync.syncNow()).ok, true);

  // Explicitly recreate with the SAME ID: local store bumps incarnation to 2.
  const freshStub = {
    ...makeStub("same-id", 500), // even with a smaller updatedAt than server tombstone!
    versions: [makeVersion("fresh-v0", 8)],
    currentVersionId: "fresh-v0",
  };
  assert.equal(store.upsertStub(freshStub), true);
  const meta = store.readWallMeta();
  assert.equal(meta.status, "known");
  assert.equal(meta.meta.incarnations["same-id"], 2);

  const restored = await sync.syncNow();
  assert.equal(restored.ok, true);
  const serverRead = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  assert.equal(serverRead.stubs.length, 1);
  assert.equal(serverRead.incarnations["same-id"], 2);
  assert.deepEqual(
    serverRead.stubs[0].versions.map((v) => v.id),
    ["fresh-v0"],
  );
  assert.equal(serverRead.stubs[0].corrections, undefined);
});

test("interleaving: server-acknowledged deletion blocks resurrection by late generation from stale tab", async () => {
  const { cookie } = await makeAccountSession();
  const s1 = makeStub("late-gen", 100);

  // Tab A and Tab B both start with s1 at incarnation 1.
  const tabABytes = new Map();
  const tabAStorage = createStorageMap(tabABytes);
  globalThis.localStorage = tabAStorage.api;
  assert.equal(store.upsertStub(s1), true);
  globalThis.fetch = async (url, init) => POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
  assert.equal((await sync.syncNow()).ok, true);

  // Tab B (separate browser/device) syncs down, then deletes late-gen at incarnation 1.
  const tabBBytes = new Map();
  globalThis.localStorage = createStorageMap(tabBBytes).api;
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(store.removeStub("late-gen"), true);
  assert.equal((await sync.syncNow()).ok, true);

  // Switch back to stale Tab A (still has incarnation 1). A late art generation finishes and bumps updatedAt far in the future.
  globalThis.localStorage = tabAStorage.api;
  const staleCopy = store.getStub("late-gen");
  assert.ok(staleCopy);
  assert.equal(
    store.writeWall([
      {
        ...staleCopy,
        updatedAt: Date.now() + 60_000,
        versions: [...staleCopy.versions, makeVersion("late-gen-art", 9)],
        currentVersionId: "late-gen-art",
      },
    ]),
    true,
  );

  // Tab A syncs: server refuses resurrection of deleted incarnation 1, and Tab A's foldWall drops the stale local copy!
  const res = await sync.syncNow();
  assert.equal(res.ok, true);
  assert.equal(store.stubPresence("late-gen"), "absent");
  const serverRead = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  assert.deepEqual(serverRead.stubs, []);
  assert.deepEqual(serverRead.deleted, ["late-gen"]);
});

test("interleaving: malformed WALL_META_KEY with writable sink fails closed across all mutators and sync", async () => {
  tabBytes.set(WALL, JSON.stringify([makeStub("safe", 100)]));
  tabBytes.set(DELETED, "[]");
  for (const badMeta of ["", "{broken", JSON.stringify({ localRevision: -1, incarnations: {} }), JSON.stringify({ localRevision: 1, incarnations: { x: 0 } })]) {
    tabBytes.set(META, badMeta);
    const snapshot = new Map(tabBytes);
    assert.equal(store.readWall().status, "unknown");
    assert.equal(store.readWallMeta().status, "unknown");
    assert.equal(store.readWallSyncSnapshot().status, "unknown");
    assert.equal(store.upsertStub(makeStub("other", 200)), false);
    assert.equal(store.removeStub("safe"), false);
    assert.equal(store.saveWall([]), false);
    const syncRes = await sync.syncNow();
    assert.equal(syncRes.ok, false);
    assert.equal(syncRes.localReadFailed, true);
    assert.deepEqual(tabBytes, snapshot);
  }
});

test("interleaving: cross-tab CAS mismatch during commitWallSync rejects blind overwrite", () => {
  const s1 = makeStub("cas-local", 100);
  assert.equal(store.upsertStub(s1), true);
  const snap = store.readWallSyncSnapshot();
  assert.equal(snap.status, "known");

  // Peer tab updates storage before commitWallSync runs.
  assert.equal(store.upsertStub(makeStub("peer-added", 200)), true);

  const res = store.commitWallSync([], [], { ...snap.meta, serverRevision: 1 }, snap.raw);
  assert.equal(res.ok, false);
  assert.equal(res.casMismatch, true);
  assert.equal(store.stubPresence("peer-added"), "present");
});

test("organizer claim bumps server wall_revision so concurrent sync hits 409 and retains claimed stub", async () => {
  const { account, cookie } = await makeAccountSession();
  const base = makeStub("own-stub", 100);
  const r1 = await storage.syncWall(account.id, [base], [], 100);
  assert.equal(r1.revision, 1);

  const eventId = `ev-${randomUUID()}`;
  const claimRaw = randomBytes(16).toString("base64url");
  await storage.createEvent(
    account.id,
    { id: eventId, title: "Show", stub: makeStub("claimed-template", 100), expiresAt: 9999999999999 },
    [{ tokenHash: hashToken(claimRaw), guestName: "Guest" }],
    200,
  );
  const claimed = await storage.claim(hashToken(claimRaw), account.id, (v) => ({ ...v.stub, id: "claimed-1", updatedAt: 300 }), 300);
  assert.equal(claimed.status, "claimed");

  // Concurrent sync still holding expectedRevision=1 gets 409 and sees claimed-1 in conflict snapshot.
  const res = await POST_WALL_SYNC(syncReq({ stubs: [base], deleted: [], expectedRevision: 1 }, cookie));
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.revision, 2);
  assert.ok(body.stubs.some((s) => s.id === "claimed-1"));
});

test("POST /api/wall/sync rejects corrupted or partial stub and deleted payloads without mutating server state", async () => {
  const { cookie } = await makeAccountSession();
  const base = makeStub("valid-base", 200);
  const seed = await POST_WALL_SYNC(syncReq({ stubs: [base], deleted: [] }, cookie));
  assert.equal(seed.status, 200);
  const beforeRev = (await seed.json()).revision;

  const badBodies = [
    { stubs: [], deleted: ["bad id with space"] },
    { stubs: [{ ...base, versions: [] }], deleted: [] },
    { stubs: [{ ...base, currentVersionId: "" }], deleted: [] },
    { stubs: [{ ...base, versions: [base.versions[0], base.versions[0]] }], deleted: [] },
    { stubs: [{ ...base, versions: [{ id: "v0", edition: "classic", art: null, createdAt: base.createdAt }] }], deleted: [] },
    { stubs: [{ ...base, event: { type: "concert", title: "Missing facts" } }], deleted: [] },
    { stubs: [{ ...base, personal: { titleFont: 0, titleColor: "#000", foilTitle: false } }], deleted: [] },
    { stubs: [{ ...base, wallAngle: Number.NaN }], deleted: [] },
    { stubs: [{ ...base, corrections: [{ id: "", factId: "venue", at: "2026-10-12T00:00:00.000Z" }] }], deleted: [] },
  ];
  for (const body of badBodies) {
    const res = await POST_WALL_SYNC(syncReq(body, cookie));
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body).slice(0, 80)}, got ${res.status}`);
  }

  const after = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  assert.equal(after.revision, beforeRev);
  assert.equal(after.stubs.length, 1);
  assert.equal(after.stubs[0].id, "valid-base");

  // Legacy/fixture callers (e.g. smoke-server withArt) may override versions while keeping default currentVersionId.
  const legacyRes = await POST_WALL_SYNC(syncReq({ stubs: [{ ...base, id: "legacy-v", currentVersionId: "legacy-v-v1" }], deleted: [] }, cookie));
  assert.equal(legacyRes.status, 200);
});

test("re-deleting a recreated incarnation bumps tombstone incarnation and blocks stale deletes", async () => {
  const { cookie } = await makeAccountSession();
  globalThis.fetch = async (url, init) => POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));

  assert.equal(store.upsertStub(makeStub("reinc", 100)), true);
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(store.removeStub("reinc"), true);
  assert.equal((await sync.syncNow()).ok, true);

  // Recreate at incarnation 2 and sync.
  assert.equal(store.upsertStub({ ...makeStub("reinc", 200), versions: [makeVersion("v-inc2", 2)], currentVersionId: "v-inc2" }), true);
  assert.equal((await sync.syncNow()).ok, true);

  // Stale incarnation 1 delete cannot delete live incarnation 2.
  const staleDel = await POST_WALL_SYNC(syncReq({ stubs: [], deleted: ["reinc"], incarnations: { reinc: 1 } }, cookie));
  assert.equal(staleDel.status, 200);
  const staleDelJson = await staleDel.json();
  assert.equal(staleDelJson.stubs.length, 1);
  assert.equal(staleDelJson.incarnations.reinc, 2);

  // Deleting incarnation 2 advances server tombstone incarnation to 2.
  assert.equal(store.removeStub("reinc"), true);
  assert.equal((await sync.syncNow()).ok, true);
  const finalJson = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  assert.deepEqual(finalJson.stubs, []);
  assert.deepEqual(finalJson.deleted, ["reinc"]);
  assert.equal(finalJson.incarnations.reinc, 2);
});

test("in-flight recreate + re-delete retains newer tombstone and syncNow rejects invalid SyncReply metadata", async () => {
  const { account, cookie } = await makeAccountSession();
  assert.equal(store.upsertStub(makeStub("race-del", 100)), true);
  globalThis.fetch = async (url, init) => POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
  assert.equal((await sync.syncNow()).ok, true);

  assert.equal(store.removeStub("race-del"), true);
  let raced = false;
  globalThis.fetch = async (url, init) => {
    const res = await POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
    if (!raced) {
      raced = true;
      assert.equal(store.upsertStub(makeStub("race-del", Date.now() + 50)), true);
      assert.equal(store.removeStub("race-del"), true);
    }
    return res;
  };
  assert.equal((await sync.syncNow()).ok, true);
  assert.deepEqual(store.loadDeleted(), ["race-del"]);
  assert.equal(store.readWallMeta().meta.incarnations["race-del"], 2);

  assert.equal((await sync.syncNow()).ok, true);
  assert.deepEqual(store.loadDeleted(), []);
  assert.equal((await storage.getWallStub(account.id, "race-del")), null);

  // Corrupted SyncReply revision / incarnations must fail closed without poisoning WALL_META_KEY.
  const metaBefore = tabBytes.get(META);
  for (const badReply of [
    { stubs: [], deleted: [], now: 1, revision: -1 },
    { stubs: [], deleted: [], now: 1, incarnations: { "race-del": 0 } },
  ]) {
    globalThis.fetch = async () => Response.json(badReply);
    const r = await sync.syncNow();
    assert.equal(r.ok, false);
    assert.equal(tabBytes.get(META), metaBefore);
  }
});

test("server DB reopen preserves wall_revision, incarnations, and tombstones; deleted account fails closed with 401", async () => {
  const { account, cookie } = await makeAccountSession();
  const s = makeStub("persist-1", 100);
  const r1 = await storage.syncWall(account.id, [s], [], 100);
  assert.equal(r1.revision, 1);
  const r2 = await storage.syncWall(account.id, [], ["persist-1"], 200);
  assert.equal(r2.revision, 2);

  // Reopen SQLite file simulating server restart.
  const reopenedDb = openDatabase(process.env.TICKETSTUB_DB);
  try {
    const reopenedStorage = new SqliteStorage(reopenedDb);
    const state = await reopenedStorage.syncWall(account.id, [], [], 300);
    assert.equal(state.revision, 2);
    assert.deepEqual(state.deleted, ["persist-1"]);
    assert.equal(state.incarnations["persist-1"], 1);
  } finally {
    reopenedDb.close();
  }

  // publicStub tolerates malformed legacy version/setlist entries without throwing.
  const projected = (await publicStub({ ...s, versions: [null, ...s.versions], event: { ...s.event, setlist: [null, { title: "Encore" }] } }));
  assert.equal(projected.versions.length, 1);
  assert.equal(projected.event.setlist.length, 1);

  // Deleted account fails closed with 401 on POST /api/wall/sync.
  await storage.deleteAccount(account.id, account.email);
  const deletedRes = await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie));
  assert.equal(deletedRes.status, 401);
});

test("first sync upgrades saved concurrent undos along with unrelated edits and deletions", async () => {
  const { activeCorrection, entries, unresolvedHistory } = await import("../src/customer/studio/facts/corrections.ts");
  const { cookie } = await makeAccountSession();
  const target = makeCorrection("target", "New", "2026-10-12T00:00:01Z");
  const undo = { ...target, id: "undo-1", kind: "undo", undoes: target.id, at: "2026-10-12T00:00:02Z" };
  const legacy = makeStub("legacy", 200, { corrections: [target, undo, { ...undo, id: "undo-2" }] });
  legacy.event.facts = [{ id: "venue", clientEntityKey: "ce_venue", label: "Venue", value: "Old Venue", source: "ticket", provenance: "live" }];
  const seed = await POST_WALL_SYNC(syncReq({ stubs: [makeStub("removed")], deleted: [] }, cookie));
  assert.equal(seed.status, 200);
  tabBytes.set(WALL, JSON.stringify([legacy, makeStub("edited", 200, { wallAngle: 3 })]));
  tabBytes.set(DELETED, JSON.stringify(["removed"]));
  let calls = 0;
  globalThis.fetch = async (_url, init) => { calls++; return POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie)); };
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(calls, 1);
  const saved = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  assert.equal(saved.stubs.find((s) => s.id === "edited").wallAngle, 3);
  assert.ok(saved.deleted.includes("removed"));
  const upgraded = saved.stubs.find((s) => s.id === "legacy");
  assert.deepEqual(upgraded.corrections.map((c) => [c.id, c.unresolvedIdentity]), [["target", undefined], ["undo-1", undefined], ["undo-2", true]]);
  assert.deepEqual(entries(upgraded, "ce_venue"), [target, undo]);
  assert.equal(activeCorrection(upgraded, "ce_venue"), undefined);
  assert.equal(unresolvedHistory(upgraded), false);
  upgraded.event.facts.push({ ...upgraded.event.facts[0], clientEntityKey: "ce_other" });
  assert.equal(unresolvedHistory(upgraded), true);
});

test("first sync defers a mixed undo already saved with two venue rows", async () => {
  const { cookie } = await makeAccountSession();
  const venue = { id: "venue", clientEntityKey: "ce_A", label: "Venue", value: "Old", source: "ticket", provenance: "live" };
  const target = makeCorrection("target", "New", "2026-10-12T00:00:01Z");
  const undo = { ...target, id: "undo", kind: "undo", undoes: target.id, clientEntityKey: "ce_A", at: "2026-10-12T00:00:02Z" };
  const merged = makeStub("merged", 200, { corrections: [target, undo] });
  merged.event.facts = [venue, { ...venue, clientEntityKey: "ce_B" }];
  const seed = await POST_WALL_SYNC(syncReq({ stubs: [makeStub("removed")], deleted: [] }, cookie));
  assert.equal(seed.status, 200);
  tabBytes.set(WALL, JSON.stringify([merged, makeStub("edited", 200, { wallAngle: 3 })]));
  tabBytes.set(DELETED, JSON.stringify(["removed"]));
  globalThis.fetch = async (_url, init) => POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
  assert.equal((await sync.syncNow()).ok, true);
  const saved = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  assert.deepEqual(saved.stubs.find((s) => s.id === "merged").corrections, [
    target, { ...undo, unresolvedIdentity: true, deferredUndo: true },
  ]);
  assert.equal(saved.stubs.find((s) => s.id === "edited").wallAngle, 3);
  assert.ok(saved.deleted.includes("removed"));
});

test("first sync repairs both saved mixed undos when their correction ID was reused", async () => {
  const { activeCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  const { cookie } = await makeAccountSession();
  const venue = { id: "venue", clientEntityKey: "ce_A", label: "Venue", value: "Old", source: "ticket", provenance: "live" };
  const target = { ...makeCorrection("c1", "New", "2026-10-12T00:00:01Z"), clientEntityKey: "ce_A" };
  const undo = { ...makeCorrection("u1", "Old", "2026-10-12T00:00:02Z"), kind: "undo", undoes: target.id };
  const reused = { ...target, kind: "confirm", at: "2026-10-12T00:00:03Z" };
  const secondUndo = { ...undo, id: "u2", at: "2026-10-12T00:00:04Z" };
  const history = [target, undo, reused, secondUndo];
  const merged = makeStub("saved-reuse", 200, { corrections: history });
  merged.event.facts = [venue, { ...venue, clientEntityKey: "ce_B" },
    { id: "weather", label: "Weather", value: "Clear", source: "ticket", provenance: "live" }];
  const seed = await POST_WALL_SYNC(syncReq({ stubs: [makeStub("removed")], deleted: [] }, cookie));
  assert.equal(seed.status, 200);
  tabBytes.set(WALL, JSON.stringify([merged, makeStub("edited", 200, { wallAngle: 3 })]));
  tabBytes.set(DELETED, JSON.stringify(["removed"]));
  const displayed = store.readWall();
  const snapshot = store.readWallSyncSnapshot();
  assert.equal(displayed.status, "known");
  assert.equal(snapshot.status, "known");
  assert.ok(displayed.stubs[0].event.facts[2].clientEntityKey);
  assert.deepEqual(snapshot.stubs, displayed.stubs);

  const outcomes = [];
  globalThis.fetch = async (_url, init) => {
    const res = await POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
    outcomes.push(res.status);
    return res;
  };
  const synced = await sync.syncNow();
  assert.deepEqual(outcomes, [200]);
  assert.equal(synced.ok, true);
  const saved = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  const deferred = c => ({ ...c, unresolvedIdentity: true, deferredUndo: true });
  const upgraded = saved.stubs.find((s) => s.id === merged.id);
  assert.deepEqual(upgraded.corrections, [target, deferred(undo), reused, deferred(secondUndo)]);
  assert.equal(saved.stubs.find((s) => s.id === "edited").wallAngle, 3);
  assert.ok(saved.deleted.includes("removed"));

  tabBytes.set(WALL, JSON.stringify([{ ...upgraded, event: { ...upgraded.event, facts: [venue] } }]));
  const restored = store.readWallSyncSnapshot().stubs[0];
  assert.deepEqual(restored.corrections, history);
  assert.equal(activeCorrection(restored, "ce_A"), undefined);
});

test("first sync retains a saved keyed undo after a deferred legacy undo", async () => {
  const { activeCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  const { cookie } = await makeAccountSession();
  const venue = { id: "venue", clientEntityKey: "ce_A", label: "Venue", value: "Old", source: "ticket", provenance: "live" };
  const target = { ...makeCorrection("c1", "New", "2026-10-12T00:00:01Z"), clientEntityKey: "ce_A" };
  const legacy = { ...makeCorrection("u1", "Old", "2026-10-12T00:00:02Z"), kind: "undo", undoes: target.id };
  const reused = { ...target, kind: "confirm", at: "2026-10-12T00:00:03Z" };
  const keyed = { ...legacy, id: "u2", clientEntityKey: "ce_A", at: "2026-10-12T00:00:04Z" };
  const history = [target, legacy, reused, keyed];
  const merged = makeStub("mixed-keyed", 200, { corrections: history });
  merged.event.facts = [venue, { ...venue, clientEntityKey: "ce_B" }];
  tabBytes.set(WALL, JSON.stringify([merged]));
  const outcomes = [];
  globalThis.fetch = async (_url, init) => {
    const response = await POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
    outcomes.push(response.status);
    return response;
  };
  const synced = await sync.syncNow();
  assert.deepEqual(outcomes, [200]);
  assert.equal(synced.ok, true);
  const saved = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  const [upgraded] = saved.stubs;
  assert.deepEqual(upgraded.corrections, [target, { ...legacy, unresolvedIdentity: true, deferredUndo: true }, reused, keyed]);
  assert.equal(activeCorrection(upgraded, "ce_A"), upgraded.corrections[0]);

  tabBytes.set(WALL, JSON.stringify([{ ...upgraded, event: { ...upgraded.event, facts: [venue] } }]));
  const [restored] = store.readWallSyncSnapshot().stubs;
  assert.deepEqual(restored.corrections, history);
  assert.equal(activeCorrection(restored, "ce_A"), undefined);
});

test("first sync keeps a redundant saved undo of a reused ID as inert audit history", async () => {
  const { activeCorrection, unresolvedHistory } = await import("../src/customer/studio/facts/corrections.ts");
  const { cookie } = await makeAccountSession();
  const target = { ...makeCorrection("c1", "New", "2026-10-12T00:00:01Z"), clientEntityKey: "ce_A" };
  const undo = { ...target, id: "u1", kind: "undo", undoes: target.id, at: "2026-10-12T00:00:02Z" };
  const reused = { ...target, kind: "confirm", at: "2026-10-12T00:00:03Z" };
  const secondUndo = { ...undo, id: "u2", at: "2026-10-12T00:00:04Z" };
  const redundant = { ...secondUndo, id: "u3", at: "2026-10-12T00:00:05Z" };
  const history = [target, undo, reused, secondUndo, redundant];
  const legacy = makeStub("saved-redundant", 200, { corrections: history });
  legacy.event.facts = [{ id: "venue", clientEntityKey: "ce_A", label: "Venue", value: "Old", source: "ticket", provenance: "live" }];
  const seed = await POST_WALL_SYNC(syncReq({ stubs: [makeStub("removed")], deleted: [] }, cookie));
  assert.equal(seed.status, 200);
  const before = await seed.json();
  const direct = await POST_WALL_SYNC(syncReq({ stubs: [legacy], deleted: ["removed"], expectedRevision: before.revision }, cookie));
  assert.equal(direct.status, 400);
  const unchanged = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  assert.equal(unchanged.revision, before.revision);
  assert.deepEqual(unchanged.stubs, before.stubs);
  assert.deepEqual(unchanged.deleted, before.deleted);

  tabBytes.set(WALL, JSON.stringify([legacy, makeStub("edited", 200, { wallAngle: 3 })]));
  tabBytes.set(DELETED, JSON.stringify(["removed"]));
  const outcomes = [];
  globalThis.fetch = async (_url, init) => {
    const response = await POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
    outcomes.push(response.status);
    return response;
  };
  const synced = await sync.syncNow();
  assert.deepEqual(outcomes, [200]);
  assert.equal(synced.ok, true);
  const saved = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  const upgraded = saved.stubs.find((s) => s.id === legacy.id);
  assert.deepEqual(upgraded.corrections, [...history.slice(0, -1), { ...redundant, unresolvedIdentity: true }]);
  assert.equal(activeCorrection(upgraded, "ce_A"), undefined);
  assert.equal(unresolvedHistory(upgraded), true);
  assert.equal(saved.revision, before.revision + 1);
  assert.equal(saved.stubs.find((s) => s.id === "edited").wallAngle, 3);
  assert.ok(saved.deleted.includes("removed"));
});

test("stored redundant undos survive ambiguity and replay when the original venue becomes unique", async () => {
  const { activeCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  const { account, cookie } = await makeAccountSession();
  const venue = { id: "venue", clientEntityKey: "ce_A", label: "Venue", value: "Old", source: "ticket", provenance: "live" };
  const target = makeCorrection("target", "New", "2026-10-12T00:00:01Z");
  const undo = { ...target, id: "u1", kind: "undo", undoes: target.id, clientEntityKey: "ce_A", at: "2026-10-12T00:00:02Z" };
  const audit = { ...undo, id: "audit", unresolvedIdentity: true };
  const old = makeStub("ambiguous", 100, { corrections: [target, undo, { ...undo, id: "u2" }, audit] });
  old.event.facts = [venue];
  await storage.syncWall(account.id, [old], [], 100);
  const newer = makeStub("ambiguous", 200);
  newer.event.facts = [venue, { ...venue, clientEntityKey: "ce_B" }];
  const first = await POST_WALL_SYNC(syncReq({ stubs: [newer], deleted: [] }, cookie));
  assert.equal(first.status, 200);
  const ambiguous = await first.json();
  assert.deepEqual(ambiguous.stubs[0].corrections.map((c) => [c.id, c.unresolvedIdentity, c.deferredUndo]), [
    ["target", undefined, undefined], ["u1", true, true], ["u2", true, true], ["audit", true, undefined],
  ]);
  tabBytes.set(WALL, JSON.stringify(ambiguous.stubs));
  const snapshot = store.readWallSyncSnapshot();
  assert.equal(snapshot.status, "known");
  const retry = await POST_WALL_SYNC(syncReq({ stubs: snapshot.stubs, deleted: [], expectedRevision: ambiguous.revision }, cookie));
  assert.equal(retry.status, 200);
  const retried = await retry.json();
  const unique = makeStub("ambiguous", 300);
  unique.event.facts = [venue];
  const restored = await POST_WALL_SYNC(syncReq({ stubs: [unique], deleted: [], expectedRevision: retried.revision }, cookie));
  assert.equal(restored.status, 200);
  const result = await restored.json();
  assert.equal(activeCorrection(result.stubs[0], "ce_A"), undefined);
  assert.deepEqual(result.stubs[0].corrections.map((c) => [c.id, c.unresolvedIdentity, c.deferredUndo]), [
    ["target", undefined, undefined], ["u1", undefined, undefined], ["u2", true, true], ["audit", true, undefined],
  ]);
  assert.equal((await POST_WALL_SYNC(syncReq({ stubs: result.stubs, deleted: [], expectedRevision: result.revision }, cookie))).status, 200);
});

test("saved empty correction keys are read as legacy before undo and sync", async () => {
  const { undoCorrection, activeCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  const { cookie } = await makeAccountSession();
  const saved = makeStub("empty-key", 100, { corrections: [{ ...makeCorrection("target", "New", "2026-10-12T00:00:01Z"), clientEntityKey: "" }] });
  saved.event.facts = [{ id: "venue", clientEntityKey: "ce_A", label: "Venue", value: "New", source: "ticket", provenance: "live" }];
  assert.equal((await POST_WALL_SYNC(syncReq({ stubs: [saved], deleted: [] }, cookie))).status, 400);
  tabBytes.set(WALL, JSON.stringify([saved]));
  const snapshot = store.readWallSyncSnapshot();
  assert.equal(snapshot.status, "known");
  assert.equal(snapshot.stubs[0].corrections[0].clientEntityKey, undefined);
  assert.ok(activeCorrection(snapshot.stubs[0], "ce_A"));
  const undone = undoCorrection(snapshot.stubs[0], "ce_A");
  assert.equal(undone.corrections.at(-1).clientEntityKey, "ce_A");
  const response = await POST_WALL_SYNC(syncReq({ stubs: [undone], deleted: [] }, cookie));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal((await POST_WALL_SYNC(syncReq({ stubs: result.stubs, deleted: [], expectedRevision: result.revision }, cookie))).status, 200);
});

test("conflict retry repairs server-only concurrent undos and saves an unrelated edit", async () => {
  const { account, cookie } = await makeAccountSession();
  const edited = makeStub("edited", 100);
  globalThis.fetch = async (_url, init) => POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
  assert.equal(store.upsertStub(edited), true);
  assert.equal((await sync.syncNow()).ok, true);
  const target = makeCorrection("target", "New", "2026-10-12T00:00:01Z");
  const undo = { ...target, id: "undo-1", kind: "undo", undoes: target.id, at: "2026-10-12T00:00:02Z" };
  const legacy = makeStub("remote-only", 200, { corrections: [target, undo, { ...undo, id: "undo-2" }] });
  legacy.event.facts = [{ id: "venue", clientEntityKey: "ce_venue", label: "Venue", value: "New", source: "ticket", provenance: "live" }];
  await storage.syncWall(account.id, [legacy], [], 200);
  assert.equal(store.writeWall([{ ...store.getStub("edited"), updatedAt: Date.now() + 1000, wallAngle: 3 }]), true);
  const statuses = [];
  globalThis.fetch = async (_url, init) => {
    const response = await POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
    statuses.push(response.status);
    return response;
  };
  assert.equal((await sync.syncNow()).ok, true);
  assert.deepEqual(statuses, [409, 200]);
  const saved = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  assert.equal(saved.stubs.find((s) => s.id === "edited").wallAngle, 3);
  assert.deepEqual(saved.stubs.find((s) => s.id === "remote-only").corrections.map((c) => [c.id, c.unresolvedIdentity]), [["target", undefined], ["undo-1", undefined], ["undo-2", true]]);
});

test("server tie preserves a repaired clock-skewed undo after sync", async () => {
  const { account, cookie } = await makeAccountSession();
  const { activeCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  const target = makeCorrection("target", "New", "2026-10-12T12:00:00Z");
  const undo = { ...target, id: "early", kind: "undo", undoes: target.id, at: "2026-10-12T11:59:00Z" };
  const legacy = makeStub("skew-tie", 200, { corrections: [undo, target] });
  legacy.event.facts = [{ id: "venue", clientEntityKey: "ce_venue", label: "Venue", value: "Old", source: "ticket", provenance: "live" }];
  assert.equal(activeCorrection(legacy, "venue"), undefined);
  await storage.syncWall(account.id, [legacy], [], 200);
  tabBytes.set(WALL, JSON.stringify([legacy]));
  assert.equal(activeCorrection(store.readWall().stubs[0], "venue"), undefined);
  globalThis.fetch = async (_url, init) => POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(activeCorrection(store.readWall().stubs[0], "venue"), undefined);
  const saved = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  assert.deepEqual(saved.stubs[0].corrections, [target, undo]);
  assert.equal(activeCorrection(saved.stubs[0], "venue"), undefined);
});

test("a newer angle edit preserves a clock-skewed undo from SQLite after reload", async () => {
  const { account, cookie } = await makeAccountSession();
  const { activeCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  const target = makeCorrection("target", "New", "2026-10-12T12:00:00Z");
  const undo = { ...target, id: "early", kind: "undo", undoes: target.id, at: "2026-10-12T11:59:00Z" };
  const legacy = makeStub("skew-edit", 200, { corrections: [undo, target] });
  legacy.event.facts = [{ id: "venue", clientEntityKey: "ce_venue", label: "Venue", value: "Old", source: "ticket", provenance: "live" }];
  await storage.syncWall(account.id, [legacy], [], 200);
  const edit = { ...legacy, updatedAt: 300, wallAngle: 3, corrections: [] };
  const response = await POST_WALL_SYNC(syncReq({ stubs: [edit], deleted: [] }, cookie));
  assert.equal(response.status, 200);
  tabBytes.set(WALL, JSON.stringify((await response.json()).stubs));
  assert.equal(activeCorrection(store.readWall().stubs[0], "venue"), undefined);
  const saved = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  assert.equal(saved.stubs[0].wallAngle, 3);
  assert.deepEqual(saved.stubs[0].corrections, [target, undo]);
  assert.equal(activeCorrection(saved.stubs[0], "venue"), undefined);
});

test("first sync restores a clock-skewed undo before reconciling concurrent undos", async () => {
  const { cookie } = await makeAccountSession();
  const target = makeCorrection("target", "New", "2026-10-12T12:00:00Z");
  const early = { ...target, id: "early", kind: "undo", undoes: target.id, at: "2026-10-12T11:59:00Z" };
  const later = { ...early, id: "later", at: "2026-10-12T12:01:00Z" };
  const legacy = makeStub("skew", 200, { corrections: [early, target, later] });
  legacy.event.facts = [{ id: "venue", clientEntityKey: "ce_venue", label: "Venue", value: "Old", source: "ticket", provenance: "live" }];
  tabBytes.set(WALL, JSON.stringify([legacy]));
  globalThis.fetch = async (_url, init) => POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
  assert.equal((await sync.syncNow()).ok, true);
  const saved = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  assert.deepEqual(saved.stubs[0].corrections, [target, early, { ...later, unresolvedIdentity: true, deferredUndo: true }]);
});

test("first sync orders clock-skewed deferred undos even while a peer key is missing", async () => {
  const { cookie } = await makeAccountSession();
  const target = makeCorrection("target", "New", "2026-10-12T12:00:00Z");
  const undo = { ...target, id: "early", kind: "undo", undoes: target.id, clientEntityKey: "ce_peer", at: "2026-10-12T11:59:00Z" };
  const deferred = { ...undo, unresolvedIdentity: true, deferredUndo: true };
  const saved = makeStub("skew-peer", 200, { corrections: [deferred, target] });
  saved.event.facts = [{ id: "venue", clientEntityKey: "ce_local", label: "Venue", value: "Old", source: "ticket", provenance: "live" }];
  tabBytes.set(WALL, JSON.stringify([saved]));
  globalThis.fetch = async (_url, init) => POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
  assert.equal((await sync.syncNow()).ok, true);
  const read = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  assert.deepEqual(read.stubs[0].corrections, [target, deferred]);
  saved.event.facts[0].clientEntityKey = "ce_peer";
  tabBytes.set(WALL, JSON.stringify([saved]));
  assert.deepEqual(store.readWallSyncSnapshot().stubs[0].corrections, [target, undo]);
});

test("first sync keeps a losing peer's keyed undo of a legacy correction as audit only", async () => {
  const { cookie } = await makeAccountSession();
  const target = makeCorrection("target", "New", "2026-10-12T12:00:00Z");
  const undo = { ...target, id: "undo", kind: "undo", undoes: target.id, clientEntityKey: "ce_older", at: "2026-10-12T12:01:00Z" };
  const winner = makeStub("legacy", 200, { corrections: [target, undo] });
  winner.event.facts = [{ id: "venue", clientEntityKey: "ce_newer", label: "Venue", value: "Old", source: "ticket", provenance: "live" }];
  const missing = makeStub("missing-row", 200, { corrections: [target, undo] });
  missing.event.facts = [];
  const seed = await POST_WALL_SYNC(syncReq({ stubs: [makeStub("removed"), makeStub("edited")], deleted: [] }, cookie));
  assert.equal(seed.status, 200);
  tabBytes.set(WALL, JSON.stringify([winner, missing, makeStub("edited", 200, { wallAngle: 3 })]));
  tabBytes.set(DELETED, JSON.stringify(["removed"]));
  globalThis.fetch = async (_url, init) => POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
  assert.equal((await sync.syncNow()).ok, true);
  const saved = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  assert.equal(saved.stubs.find((s) => s.id === "edited").wallAngle, 3);
  assert.ok(saved.deleted.includes("removed"));
  for (const id of ["legacy", "missing-row"]) {
    assert.deepEqual(saved.stubs.find((s) => s.id === id).corrections, [target, { ...undo, unresolvedIdentity: true, deferredUndo: true }]);
  }
});

test("merging independently keyed legacy facts and both version conflict choices produces syncable histories", async () => {
  const { cookie } = await makeAccountSession();
  const { normalizeStubFacts } = await import("../src/customer/studio/facts/identity.ts");
  const { detectCrossTabSelectionConflict, keepCrossTabSelection, adoptCrossTabSelection } = await import("../src/customer/studio/versions/versions.ts");
  const base = makeStub("merge-regression", 100);
  base.event.facts = [{ id: "venue", label: "Venue", value: "Old", source: "ticket", provenance: "live" }];
  const older = normalizeStubFacts(structuredClone(base));
  const newer = normalizeStubFacts(structuredClone(base));
  assert.notEqual(older.event.facts[0].clientEntityKey, newer.event.facts[0].clientEntityKey);
  const target = makeCorrection("target", "New", "2026-10-12T00:00:01Z");
  const undo = { ...target, id: "undo-1", kind: "undo", undoes: target.id, clientEntityKey: older.event.facts[0].clientEntityKey, at: "2026-10-12T00:00:02Z" };
  older.corrections = [target, undo];
  newer.updatedAt = 200;
  const merged = mergePeerStub(newer, older);
  assert.equal(merged.corrections[1].unresolvedIdentity, true);
  assert.equal((await POST_WALL_SYNC(syncReq({ stubs: [merged], deleted: [] }, cookie))).status, 200);

  const common = { ...base, versions: [...base.versions, makeVersion("v1", 1)] };
  const first = { ...common, corrections: [target, { ...undo, clientEntityKey: undefined }] };
  const second = { ...common, currentVersionId: "v1", corrections: [target, { ...undo, id: "undo-2", clientEntityKey: undefined }] };
  const conflict = detectCrossTabSelectionConflict(first, JSON.stringify([second]));
  assert.ok(conflict);
  for (const select of [keepCrossTabSelection, adoptCrossTabSelection]) {
    const result = select(first, conflict);
    assert.equal(result.currentVersionId, select === keepCrossTabSelection ? "v0" : "v1");
    assert.deepEqual(result.corrections.map((c) => [c.id, c.unresolvedIdentity]), [["target", undefined], ["undo-1", undefined], ["undo-2", true]]);
    assert.equal((await POST_WALL_SYNC(syncReq({ stubs: [result], deleted: [] }, cookie))).status, 200);
  }
});


test("wall upgrade leaves unrelated invalid undo references for server validation", async () => {
  const { cookie } = await makeAccountSession();
  const target = makeCorrection("target", "New", "2026-10-12T00:00:01Z");
  const undo = { ...target, id: "undo", kind: "undo", undoes: "missing", at: "2026-10-12T00:00:02Z" };
  const invalid = makeStub("invalid", 100, { corrections: [target, undo, { ...undo, id: "keyed", clientEntityKey: "ce_older" }] });
  invalid.event.facts = [];
  tabBytes.set(WALL, JSON.stringify([invalid]));
  let responseStatus;
  globalThis.fetch = async (_url, init) => {
    const response = await POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
    responseStatus = response.status;
    return response;
  };
  assert.equal((await sync.syncNow()).ok, false);
  assert.equal(responseStatus, 400);
  assert.deepEqual(store.readWall().stubs[0].corrections, invalid.corrections);

  const keyed = { ...target, clientEntityKey: "ce_A" };
  const firstUndo = { ...undo, undoes: keyed.id, clientEntityKey: "ce_A" };
  const later = { ...keyed, at: "2026-10-12T00:00:03Z" };
  const newest = { ...keyed, at: "2026-10-12T00:00:04Z" };
  const competingUndo = { ...firstUndo, id: "competing", at: "2026-10-12T00:00:05Z" };
  const venue = { id: "venue", clientEntityKey: "ce_A", label: "Venue", value: "Old", source: "ticket", provenance: "live" };
  const other = { ...later, clientEntityKey: "ce_B" };
  const otherUndo = { ...competingUndo, id: "other", clientEntityKey: "ce_B", at: newest.at };
  const legacyUndo = { ...competingUndo };
  delete legacyUndo.clientEntityKey;
  for (const corrections of [
    [keyed, firstUndo, later, newest, competingUndo],
    [keyed, firstUndo, other, otherUndo, legacyUndo],
  ]) {
    const competing = { ...invalid, event: { ...invalid.event, facts: [venue, { ...venue, clientEntityKey: "ce_B" }] }, corrections };
    tabBytes.set(WALL, JSON.stringify([competing]));
    responseStatus = undefined;
    assert.equal((await sync.syncNow()).ok, false);
    assert.equal(responseStatus, 400);
    assert.deepEqual(store.readWall().stubs[0].corrections, corrections);
  }
});

test("first sync recovers a saved orphan undo from an old cross-fact ID collision", async () => {
  const { activeCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  const { cookie } = await makeAccountSession();
  const target = { ...makeCorrection("c1", "New date", "2026-10-12T00:00:01Z"), factId: "date", clientEntityKey: "ce_date" };
  const undo = { ...makeCorrection("u1", "Old venue", "2026-10-12T00:00:02Z"), kind: "undo", undoes: "c1", clientEntityKey: "ce_venue" };
  // Bytes produced by the old ID-deduplicating merge: the venue correction was dropped.
  const legacy = makeStub("collision-history", 200, { corrections: [target, undo] });
  legacy.event.facts = [
    { id: "date", clientEntityKey: "ce_date", label: "Date", value: "New date", source: "ticket", provenance: "live" },
    { id: "venue", clientEntityKey: "ce_venue", label: "Venue", value: "Old venue", source: "ticket", provenance: "live" },
  ];
  const seed = await POST_WALL_SYNC(syncReq({ stubs: [makeStub("removed")], deleted: [] }, cookie));
  const before = await seed.json();
  const direct = await POST_WALL_SYNC(syncReq({ stubs: [legacy], deleted: ["removed"], expectedRevision: before.revision }, cookie));
  assert.equal(direct.status, 400);
  const unchanged = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  assert.equal(unchanged.revision, before.revision);
  assert.deepEqual(unchanged.stubs, before.stubs);
  assert.deepEqual(unchanged.deleted, before.deleted);

  tabBytes.set(WALL, JSON.stringify([legacy, makeStub("edited", 200, { wallAngle: 3 })]));
  tabBytes.set(DELETED, JSON.stringify(["removed"]));
  const outcomes = [];
  globalThis.fetch = async (_url, init) => {
    const response = await POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
    outcomes.push(response.status);
    return response;
  };
  assert.equal((await sync.syncNow()).ok, true);
  assert.deepEqual(outcomes, [200]);
  const saved = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
  const upgraded = saved.stubs.find(s => s.id === legacy.id);
  assert.deepEqual(upgraded.corrections, [target, { ...undo, unresolvedIdentity: true }]);
  assert.deepEqual(activeCorrection(upgraded, "ce_date"), target);
  assert.equal(activeCorrection(upgraded, "ce_venue"), undefined);
  assert.equal(saved.stubs.find(s => s.id === "edited").wallAngle, 3);
  assert.ok(saved.deleted.includes("removed"));
  assert.equal(saved.revision, before.revision + 1);
});
