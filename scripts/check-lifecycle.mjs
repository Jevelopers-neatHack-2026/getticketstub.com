// Credential-free check of GT-02 project/session lifecycle invariants:
// monotonic CAS revision checks, multi-device/reload reconciliation, deletion/archive tombstones,
// corrupted/partial sync payload rejection (fail-closed), and persistence failure boundaries.
// Run: node scripts/check-lifecycle.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

process.removeAllListeners("warning");
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "src");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    let spec = specifier;
    if (spec.startsWith("@/")) spec = pathToFileURL(join(SRC, spec.slice(2))).href;
    else if (spec.startsWith(".") && context.parentURL?.startsWith("file:")) {
      spec = new URL(spec, context.parentURL).href;
    }
    for (const candidate of [spec, `${spec}.ts`, `${spec}.tsx`, `${spec}/index.ts`]) {
      if (candidate.startsWith("file:") && existsSync(fileURLToPath(candidate))) {
        return { url: candidate, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      return {
        format: "module",
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      };
    }
    return nextLoad(url, context);
  },
});

const dir = mkdtempSync(join(tmpdir(), "ticketstub-check-lifecycle-"));
const savedEnv = { ...process.env };
Object.assign(process.env, {
  NODE_ENV: "test",
  TICKETSTUB_RUNTIME_MODE: "demo",
  TICKETSTUB_DB: join(dir, "app.sqlite"),
  TICKETSTUB_FILES: join(dir, "files"),
  CONTEXT_SECRET: "lifecycle-check-secret-at-least-32-chars",
});

await import("../tests/analytics-hooks.mjs");
const store = await import("../src/customer/studio/store.ts");
const sync = await import("../src/customer/account/sync.ts");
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

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL ${name}\n  ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

function makeVersion(id, seed, parentId = "v0") {
  return {
    id,
    parentId,
    edition: "researched",
    art: { kind: "procedural", seed, provenance: "simulated" },
    createdAt: `2026-10-12T00:00:0${seed}.000Z`,
  };
}

function makeStub(id, updatedAt = 100, extras = {}) {
  const s = newStub(structuredClone(PALE_HOURS), id);
  s.createdAt = "2026-10-12T00:00:00.000Z";
  s.versions = [{ ...s.versions[0], id: "v0", createdAt: s.createdAt }];
  s.currentVersionId = "v0";
  s.wallAngle = 0;
  s.updatedAt = updatedAt;
  return { ...s, ...extras };
}

function makeCorrection(id, value, at) {
  return {
    id,
    factId: "venue",
    kind: "correct",
    original: { value: "Old Venue", label: "Old Venue", source: "ticket", provenance: "live", confidence: 0.5 },
    corrected: { value, label: value },
    by: "you",
    at,
  };
}

async function makeAccountSession(label = "life") {
  const now = Date.now();
  const account = await storage.findOrCreateAccount(`${label}-${randomUUID()}@example.com`, now);
  const rawToken = randomBytes(24).toString("base64url");
  await storage.createSession(hashToken(rawToken), account.id, now, now + 3600_000);
  return { account, cookie: `ts_session=${rawToken}` };
}

function syncReq(body, cookie) {
  return new Request(`${ORIGIN}/api/wall/sync`, {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", cookie },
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

function bindTab(bytes = new Map()) {
  const state = createStorageMap(bytes);
  globalThis.localStorage = state.api;
  globalThis.window = new EventTarget();
  return state;
}

try {
  await check("CAS revision advances monotonically, stays stable on no-op, and rejects stale expectedRevision with 409", async () => {
    const { cookie } = await makeAccountSession("cas");
    bindTab();
    globalThis.fetch = async (url, init) => {
      assert.equal(url, "/api/wall/sync");
      return POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
    };

    const s1 = makeStub("life-cas", 100);
    assert.equal(store.upsertStub(s1), true);
    assert.equal((await sync.syncNow()).ok, true);
    const meta1 = store.readWallMeta();
    assert.equal(meta1.status, "known");
    assert.equal(meta1.meta.serverRevision, 1);

    // No-op sync does not advance revision.
    const noopRes = await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [], expectedRevision: 1 }, cookie));
    assert.equal(noopRes.status, 200);
    assert.equal((await noopRes.json()).revision, 1);

    // Peer advances revision to 2.
    const peer = {
      ...s1,
      updatedAt: Date.now() + 50,
      versions: [...s1.versions, makeVersion("v-peer", 2)],
      currentVersionId: "v-peer",
    };
    const r2 = await POST_WALL_SYNC(syncReq({ stubs: [peer], deleted: [], expectedRevision: 1, incarnations: { "life-cas": 1 } }, cookie));
    assert.equal(r2.status, 200);
    assert.equal((await r2.json()).revision, 2);

    // Stale expectedRevision=1 returns 409 without mutating server.
    const stale = await POST_WALL_SYNC(syncReq({ stubs: [s1], deleted: [], expectedRevision: 1 }, cookie));
    assert.equal(stale.status, 409);
    const staleJson = await stale.json();
    assert.equal(staleJson.error.code, "conflict");
    assert.equal(staleJson.revision, 2);

    // Local tab edits v-local and syncs: converges automatically via CAS retry to revision 3.
    const localCur = store.getStub("life-cas");
    assert.equal(
      store.upsertStub({
        ...localCur,
        versions: [...localCur.versions, makeVersion("v-local", 3)],
        currentVersionId: "v-local",
      }),
      true,
    );
    const bumped = store.getStub("life-cas");
    assert.equal(store.writeWall([{ ...bumped, updatedAt: peer.updatedAt + 500 }]), true);

    assert.equal((await sync.syncNow()).ok, true);
    const finalMeta = store.readWallMeta();
    assert.equal(finalMeta.status, "known");
    assert.equal(finalMeta.meta.serverRevision, 3);
    const finalStub = store.getStub("life-cas");
    assert.deepEqual(finalStub.versions.map((v) => v.id), ["v0", "v-local", "v-peer"]);
  });

  await check("multi-device, reload, server restart, and cross-account isolation preserve lifecycle state", async () => {
    const { account: acctA, cookie: cookieA } = await makeAccountSession("devA");
    const { account: acctB, cookie: cookieB } = await makeAccountSession("devB");

    const deviceABytes = new Map();
    const deviceBBytes = new Map();

    // Device A creates and syncs stub.
    bindTab(deviceABytes);
    globalThis.fetch = async (url, init) => POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookieA));
    assert.equal(store.upsertStub(makeStub("multi-1", 100, { corrections: [makeCorrection("c-a", "Hall A", "2026-10-12T00:01:00.000Z")] })), true);
    assert.equal((await sync.syncNow()).ok, true);

    // Device B signs into same account, syncs down, adds its own version & correction.
    bindTab(deviceBBytes);
    assert.equal((await sync.syncNow()).ok, true);
    const onB = store.getStub("multi-1");
    assert.ok(onB);
    assert.equal(
      store.upsertStub({
        ...onB,
        versions: [...onB.versions, makeVersion("v-b", 4)],
        currentVersionId: "v-b",
        corrections: [...(onB.corrections ?? []), makeCorrection("c-b", "Hall B", "2026-10-12T00:02:00.000Z")],
      }),
      true,
    );
    assert.equal((await sync.syncNow()).ok, true);

    // Device A reloads (fresh storage wrapper over persisted bytes) and reconciles.
    bindTab(new Map(deviceABytes));
    assert.equal((await sync.syncNow()).ok, true);
    const reconciledA = store.getStub("multi-1");
    assert.deepEqual(reconciledA.versions.map((v) => v.id), ["v0", "v-b"]);
    assert.deepEqual(reconciledA.corrections.map((c) => c.id), ["c-a", "c-b"]);

    // Account B is strictly isolated.
    const bRes = await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookieB));
    assert.equal(bRes.status, 200);
    assert.deepEqual((await bRes.json()).stubs, []);
    assert.equal(await storage.ownsStub(acctB.id, "multi-1"), false);
    assert.equal(await storage.ownsStub(acctA.id, "multi-1"), true);

    // Server restart: reopening SQLite on the same DB file preserves wall_revision and incarnations.
    const db2 = openDatabase(process.env.TICKETSTUB_DB);
    try {
      const storage2 = new SqliteStorage(db2);
      const restarted = await storage2.syncWall(acctA.id, [], [], Date.now());
      assert.equal(restarted.revision, 2);
      assert.equal(restarted.incarnations["multi-1"], 1);
      assert.equal(restarted.stubs.length, 1);
    } finally {
      db2.close();
    }
  });

  await check("tombstones and incarnations prevent stale resurrection and bump tombstone incarnation on re-delete", async () => {
    const { account, cookie } = await makeAccountSession("tomb");
    globalThis.fetch = async (url, init) => POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));

    const devA = new Map();
    const devB = new Map();

    // Device A creates stub (inc=1), marks torn, syncs.
    bindTab(devA);
    assert.equal(store.upsertStub(makeStub("tomb-1", 100, { torn: true })), true);
    assert.equal((await sync.syncNow()).ok, true);
    await storage.setWallPublic(account.id, true, "pubtok12345");
    assert.equal((await storage.getPublicWall("pubtok12345"))?.some((s) => s.id === "tomb-1"), true);

    // Device B syncs, then deletes tomb-1 (inc=1).
    bindTab(devB);
    assert.equal((await sync.syncNow()).ok, true);
    assert.equal(store.removeStub("tomb-1"), true);
    assert.equal((await sync.syncNow()).ok, true);
    assert.equal(await storage.getWallStub(account.id, "tomb-1"), null);
    assert.equal(await storage.ownsStub(account.id, "tomb-1"), false);
    assert.equal((await storage.getPublicWall("pubtok12345"))?.some((s) => s.id === "tomb-1"), false);

    // Stale Device A tries to resurrect with a future updatedAt at inc=1 -> blocked on both server and client!
    bindTab(devA);
    const staleA = store.getStub("tomb-1");
    assert.equal(
      store.writeWall([
        {
          ...staleA,
          updatedAt: Date.now() + 120_000,
          versions: [...staleA.versions, makeVersion("late-art", 5)],
          currentVersionId: "late-art",
        },
      ]),
      true,
    );
    assert.equal((await sync.syncNow()).ok, true);
    assert.equal(store.stubPresence("tomb-1"), "absent");
    assert.equal(await storage.getWallStub(account.id, "tomb-1"), null);

    // Explicit same-ID recreate bumps incarnation to 2, never merges inc=1 history, and re-delete bumps tombstone incarnation to 2.
    assert.equal(store.upsertStub({ ...makeStub("tomb-1", 50), versions: [makeVersion("fresh-v0", 6)], currentVersionId: "fresh-v0" }), true);
    assert.equal(store.readWallMeta().meta.incarnations["tomb-1"], 2);
    assert.equal((await sync.syncNow()).ok, true);
    const live = await storage.getWallStub(account.id, "tomb-1");
    assert.ok(live);
    assert.deepEqual(live.versions.map((v) => v.id), ["fresh-v0"]);

    // Stale delete at incarnation 1 cannot delete live incarnation 2.
    const staleDel = await POST_WALL_SYNC(syncReq({ stubs: [], deleted: ["tomb-1"], incarnations: { "tomb-1": 1 } }, cookie));
    assert.equal(staleDel.status, 200);
    assert.ok(await storage.getWallStub(account.id, "tomb-1"));

    // Deleting incarnation 2 bumps server tombstone incarnation to 2.
    assert.equal(store.removeStub("tomb-1"), true);
    assert.equal((await sync.syncNow()).ok, true);
    const afterDel2 = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
    assert.deepEqual(afterDel2.stubs, []);
    assert.deepEqual(afterDel2.deleted, ["tomb-1"]);
    assert.equal(afterDel2.incarnations["tomb-1"], 2);
  });

  await check("corrupted/partial sync payloads and malformed local state fail closed without mutating state", async () => {
    const { cookie } = await makeAccountSession("bad");
    const good = makeStub("safe-1", 200);
    const seedRes = await POST_WALL_SYNC(syncReq({ stubs: [good], deleted: [] }, cookie));
    assert.equal(seedRes.status, 200);
    const seedJson = await seedRes.json();
    const beforeRev = seedJson.revision;

    const badPayloads = [
      { stubs: [], deleted: ["bad id with spaces"] },
      { stubs: [{ ...good, versions: [] }], deleted: [] },
      { stubs: [{ ...good, currentVersionId: "" }], deleted: [] },
      { stubs: [{ ...good, versions: [good.versions[0], good.versions[0]] }], deleted: [] },
      { stubs: [{ ...good, versions: [{ id: "v0", edition: "classic", art: null, createdAt: good.createdAt }] }], deleted: [] },
      { stubs: [{ ...good, event: { type: "concert", title: "No facts" } }], deleted: [] },
      { stubs: [{ ...good, personal: { titleFont: 0, titleColor: "#000", foilTitle: false } }], deleted: [] },
      { stubs: [{ ...good, wallAngle: null }], deleted: [] },
      { stubs: [], deleted: [], expectedRevision: -1 },
      { stubs: [], deleted: [], incarnations: { "safe-1": 0 } },
    ];
    for (const payload of badPayloads) {
      const res = await POST_WALL_SYNC(syncReq(payload, cookie));
      assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(payload).slice(0, 100)}, got ${res.status}`);
    }

    // Legacy/fixture callers overriding versions with a non-matching currentVersionId remain accepted.
    const legacyRes = await POST_WALL_SYNC(syncReq({ stubs: [{ ...good, id: "safe-legacy", currentVersionId: "safe-legacy-v1" }], deleted: [] }, cookie));
    assert.equal(legacyRes.status, 200);

    // Server wall still holds safe-1 and safe-legacy, and revision only advanced once (for safe-legacy).
    const verifyRes = await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie));
    const verifyJson = await verifyRes.json();
    assert.equal(verifyJson.revision, beforeRev + 1);
    assert.equal(verifyJson.stubs.length, 2);
    assert.ok(verifyJson.stubs.some((s) => s.id === "safe-1"));

    // Client rejects malformed WALL_STORAGE_KEY/DELETED_KEY/WALL_META_KEY and corrupted SyncReply without poisoning state.
    const tab = bindTab();
    assert.equal(store.upsertStub(makeStub("client-safe", 100)), true);
    tab.bytes.set(DELETED, "not-json");
    assert.equal(store.upsertStub(makeStub("blocked-by-deleted", 101)), false);
    assert.equal((await sync.syncNow()).ok, false);
    tab.bytes.set(DELETED, "[]");
    const metaBefore = tab.bytes.get(META);
    for (const badReply of [
      { stubs: [], deleted: [], now: 1, revision: -1 },
      { stubs: [], deleted: [], now: 1, incarnations: { "client-safe": 0 } },
      { stubs: [null], deleted: [], now: 1 },
    ]) {
      globalThis.fetch = async () => Response.json(badReply);
      const r = await sync.syncNow();
      assert.equal(r.ok, false);
      assert.equal(tab.bytes.get(META), metaBefore);
    }

    // publicStub handles malformed legacy rows safely without throwing.
    const projected = publicStub({ ...good, versions: [null, ...good.versions], event: { ...good.event, setlist: [null, { title: "Song" }] } });
    assert.equal(projected.versions.length, 1);
    assert.equal(projected.event.setlist.length, 1);
  });

  await check("remote ack vs local write failure and in-flight recreate+redelete preserve truthful status and tombstones", async () => {
    const { cookie } = await makeAccountSession("fault");
    const tab = bindTab();
    const syncedEvents = [];
    window.addEventListener(sync.WALL_SYNCED, (ev) => syncedEvents.push(ev.detail));

    assert.equal(store.upsertStub(makeStub("f1", 100)), true);
    globalThis.fetch = async (url, init) => POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));

    // Block WALL writes after remote ack.
    tab.blocked.add(WALL);
    const failed = await sync.syncNow();
    assert.equal(failed.ok, false);
    assert.equal(failed.remoteAcknowledged, true);
    assert.equal(failed.localPersistenceFailed, true);
    assert.equal(syncedEvents.length, 0);

    // Recover when storage becomes writable.
    tab.blocked.delete(WALL);
    const recovered = await sync.syncNow();
    assert.equal(recovered.ok, true);
    assert.equal(syncedEvents.length, 1);

    // Delete f1 (inc 1), then during in-flight sync recreate (inc 2) AND re-delete (inc 2): newer tombstone must stay queued.
    assert.equal(store.removeStub("f1"), true);
    let raced = false;
    globalThis.fetch = async (url, init) => {
      const res = await POST_WALL_SYNC(syncReq(JSON.parse(init.body), cookie));
      if (!raced) {
        raced = true;
        assert.equal(store.upsertStub(makeStub("f1", Date.now() + 50)), true);
        assert.equal(store.removeStub("f1"), true);
      }
      return res;
    };
    assert.equal((await sync.syncNow()).ok, true);
    assert.deepEqual(store.loadDeleted(), ["f1"]);
    assert.equal(store.readWallMeta().meta.incarnations["f1"], 2);
    assert.equal((await sync.syncNow()).ok, true);
    assert.deepEqual(store.loadDeleted(), []);
    const finalServer = await (await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie))).json();
    assert.equal(finalServer.incarnations["f1"], 2);
    assert.deepEqual(finalServer.deleted, ["f1"]);
  });

  await check("deleted account fails closed with 401 on wall sync", async () => {
    const { account, cookie } = await makeAccountSession("gone");
    await storage.deleteAccount(account.id, account.email);
    const res = await POST_WALL_SYNC(syncReq({ stubs: [], deleted: [] }, cookie));
    assert.equal(res.status, 401);
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  Object.assign(process.env, savedEnv);
}

console.log(`${passed} passed, ${failed} failed`);
if (failed > 0 || passed === 0) process.exit(1);
