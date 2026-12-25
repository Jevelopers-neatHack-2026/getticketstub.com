// GT-02 (#10): Deterministic unit/integration tests for SQLite persistence & reopen across
// SqliteStorage re-instantiation, CAS/incarnation fence rejection across reopened instances,
// immutable reference preservation, and corrupt/stale-token negative controls.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import "./analytics-hooks.mjs";

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (spec === "next/server") return next("next/server.js", ctx);
    return next(spec, ctx);
  },
});

const rootDir = mkdtempSync(join(tmpdir(), "ts-lifecycle-unit-"));
after(() => {
  rmSync(rootDir, { recursive: true, force: true });
});

const { openDatabase, SqliteStorage } = await import("../src/server/sqlite.ts");
const { hashToken } = await import("../src/server/crypto.ts");
const {
  APPROVAL_SCHEMA,
  APPROVAL_TTL_MS,
  NOT_AUTHORIZED,
  artRefHash,
  bindStub,
  canonicalJson,
  hashJson,
  hashesOf,
  signApproval,
  verifyApproval,
} = await import("../src/server/approval-token.ts");
const {
  CONTEXT_SCHEMA,
  TOKEN_TTL_MS,
  capabilitiesFor,
  signContext,
  verifyWithKey,
} = await import("../src/server/context-token.ts");
const { EVENT_SCHEMA, refOf, sanitizeDedupKey, sanitizeEvent } = await import("../src/server/events.ts");
const { printedSummary } = await import("../src/customer/studio/approval/printed.ts");
const store = await import("../src/customer/studio/store.ts");
const sync = await import("../src/customer/account/sync.ts");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");

function freshDbFile(label) {
  return join(rootDir, `${label}-${randomUUID()}.sqlite`);
}

function withStore(dbFile, fn) {
  const db = openDatabase(dbFile);
  const storage = new SqliteStorage(db);
  return Promise.resolve()
    .then(() => fn(storage, db))
    .finally(() => {
      db.close();
    });
}

function makeVersion(id, seed, parentId) {
  return {
    id,
    ...(parentId ? { parentId } : {}),
    edition: "letterpress",
    art: { kind: "procedural", seed, provenance: "simulated" },
    createdAt: `2026-10-12T00:00:0${seed % 10}.000Z`,
  };
}

function makeStub(id, updatedAt = 1_000, extras = {}) {
  const base = newStub(structuredClone(PALE_HOURS), id);
  base.createdAt = "2026-10-12T00:00:00.000Z";
  base.event = {
    type: "concert",
    title: "Harbour Resonance",
    venue: "Harbour Hall",
    city: "Seattle",
    dateISO: "2026-11-04",
    facts: [
      {
        id: "opener",
        label: "Opening song",
        value: "Lanterns",
        source: "fixture",
        provenance: "simulated",
        confidence: 0.95,
        kept: true,
      },
    ],
  };
  base.versions = [makeVersion(`${id}-v1`, 1)];
  base.currentVersionId = `${id}-v1`;
  base.material = "print";
  base.finish = "matte";
  base.torn = true;
  base.wallAngle = 0;
  base.photos = [];
  base.updatedAt = updatedAt;
  return { ...base, ...extras };
}

function makeCorrection(id, value, at) {
  return {
    id,
    factId: "venue",
    kind: "correct",
    original: { value: "Old Hall", label: "Venue", source: "fixture", provenance: "simulated", confidence: 0.6, kept: true },
    corrected: { value, label: "Venue" },
    by: "you",
    at,
  };
}

function buildNewApproval({ tenantId, stub, purpose = "print.compose", membershipRevision = 1, now = Date.now() }) {
  const version = stub.versions.find((v) => v.id === stub.currentVersionId);
  assert.ok(version, "stub must have selected version");
  const art = { hash: artRefHash(version.art), source: "ref" };
  const binding = bindStub(stub, "classic", art);
  assert.ok(binding, "binding must succeed");
  const record = {
    schema: APPROVAL_SCHEMA,
    id: `apr_${randomBytes(12).toString("base64url")}`,
    issuer: "ticketstub",
    tenant: { id: tenantId },
    project: { kind: "stub", id: stub.id },
    purpose,
    actor: { kind: "account", id: tenantId },
    binding,
    membershipRevision,
    notAuthorizes: NOT_AUTHORIZED,
    environment: "preview",
    mode: "sandbox",
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + APPROVAL_TTL_MS).toISOString(),
  };
  return {
    record,
    newApproval: {
      id: record.id,
      purpose,
      idemKey: hashJson({ purpose, binding, membershipRevision }),
      record: canonicalJson(record),
      summary: JSON.stringify(printedSummary(stub)),
      issuedAt: now,
      expiresAt: now + APPROVAL_TTL_MS,
    },
  };
}

function currentBindingHashes(stub) {
  const version = stub.versions.find((v) => v.id === stub.currentVersionId);
  if (!version) return null;
  const binding = bindStub(stub, "classic", { hash: artRefHash(version.art), source: "ref" });
  return binding ? hashesOf(binding) : null;
}

function makeOrder(stubId, email, createdAt = "2026-10-12T00:10:00.000Z") {
  return {
    id: `ord_${randomBytes(9).toString("base64url")}`,
    mode: "sandbox",
    createdAt,
    stubIds: [stubId],
    lines: [{ title: "Harbour Resonance", material: "print", finish: "matte", size: "classic", totalMinor: 4900, variantStatus: "preview" }],
    totalMinor: 4900,
    currency: "USD",
    method: "card",
    email,
  };
}

test("SQLite full lifecycle persists with 100% parity across DB close and SqliteStorage re-instantiation", async () => {
  const dbFile = freshDbFile("full-parity");
  const now = 1_760_000_000_000;
  const signingKey = { kid: "restart-unit-g1", key: randomBytes(32) };
  const rawSession = randomBytes(24).toString("base64url");
  const sessionHash = hashToken(rawSession);
  const stubId = "persist-stub-1";
  const v1Id = `${stubId}-v1`;
  const v2Id = `${stubId}-v2`;

  let snapshot;

  // Store instance #1: write full lifecycle state, then close SQLite handle completely.
  await withStore(dbFile, async (s1, db1) => {
    const version1 = db1.prepare("PRAGMA user_version").get().user_version;
    assert.ok(Number(version1) >= 10, "migrations applied on first open");

    const account = await s1.findOrCreateAccount("persist-a@example.com", now);
    await s1.createSession(sessionHash, account.id, now, now + 3_600_000);

    const initial = makeStub(stubId, now);
    const r1 = await s1.syncWallCas(account.id, [initial], [], now, { expectedRevision: 0, incarnations: { [stubId]: 1 } });
    assert.equal(r1.ok, true);
    assert.equal(r1.wall.revision, 1);

    const c1 = makeCorrection("cor-1", "Grand Harbour Hall", "2026-10-12T00:05:00.000Z");
    const edited = {
      ...initial,
      event: { ...initial.event, venue: "Grand Harbour Hall" },
      versions: [...initial.versions, makeVersion(v2Id, 2, v1Id)],
      currentVersionId: v2Id,
      personal: { ...initial.personal, titleColor: "#224466", note: "Persisted across restart" },
      corrections: [c1],
      updatedAt: now + 5_000,
    };
    const r2 = await s1.syncWallCas(account.id, [edited], [], now + 5_000, { expectedRevision: 1, incarnations: { [stubId]: 1 } });
    assert.equal(r2.ok, true);
    assert.equal(r2.wall.revision, 2);

    const issued = await s1.issueApproval(account.id, stubId, now + 6_000, (wallStub) => {
      return buildNewApproval({ tenantId: account.id, stub: wallStub, now: now + 6_000 }).newApproval;
    });
    assert.ok(issued && issued.created === true);
    const approvalRecord = JSON.parse(issued.row.record);
    const approvalToken = signApproval(approvalRecord, signingKey, now + 6_000);

    const order = makeOrder(stubId, account.email);
    await s1.createOrder(order, account.id, account.email);

    const shareToken = await s1.upsertShare(account.id, edited, "sh_restart_01", now + 7_000);
    const pubToken = await s1.setWallPublic(account.id, true, "pub_restart_01");

    const projectRef = refOf(stubId);
    const dedupKey = sanitizeDedupKey("apply-v2-unit", { tenantRef: refOf(account.id), projectRef, type: "art_applied" });
    const ev1 = sanitizeEvent({
      type: "art_applied",
      at: now + 5_500,
      requestId: "req-lc-1",
      actor: "account",
      projectRef,
      mode: "sandbox",
      fields: { version: refOf(v2Id), via: "manual", versions: 2 },
    });
    assert.equal(await s1.appendEvent(ev1, refOf(account.id), dedupKey), true);
    assert.equal(await s1.appendEvent(ev1, refOf(account.id), dedupKey), false);

    snapshot = {
      schemaVersion: Number(version1),
      account,
      wall: r2.wall,
      approvalRow: issued.row,
      approvalRecord,
      approvalToken,
      order,
      shareToken,
      pubToken,
      projectRef,
      dedupKey,
      ev1,
      events: await s1.listEvents({ projectRef, limit: 50 }),
    };
  });

  // Store instance #2: brand-new SQLite connection + SqliteStorage instance on exact same file.
  await withStore(dbFile, async (s2, db2) => {
    const version2 = Number(db2.prepare("PRAGMA user_version").get().user_version);
    assert.equal(version2, snapshot.schemaVersion, "re-opening DB keeps PRAGMA user_version idempotent");
    const integrity = db2.prepare("PRAGMA integrity_check").all().map((r) => r.integrity_check).join("; ");
    assert.equal(integrity, "ok");

    // Account & session resume identically
    const resumedSession = await s2.getSessionState(sessionHash, now + 10_000);
    assert.ok(resumedSession);
    assert.equal(resumedSession.account.id, snapshot.account.id);
    assert.equal(resumedSession.account.email, snapshot.account.email);
    assert.equal(await s2.isSessionLive(resumedSession.sessionRef, now + 10_000), true);

    // Wall revision, incarnations, versions, parentId, facts and corrections match 100%
    const pull = await s2.syncWallCas(snapshot.account.id, [], [], now + 10_000);
    assert.equal(pull.ok, true);
    assert.equal(pull.wall.revision, snapshot.wall.revision);
    assert.deepEqual(pull.wall.incarnations, snapshot.wall.incarnations);
    assert.deepEqual(pull.wall.deleted, snapshot.wall.deleted);
    assert.deepEqual(pull.wall.stubs, snapshot.wall.stubs);
    assert.equal(pull.wall.stubs[0].versions[1].parentId, v1Id);

    // Approval row & token verify cleanly against reopened store state
    const approvals = await s2.listApprovals(snapshot.account.id, stubId);
    assert.equal(approvals.length, 1);
    assert.deepEqual(approvals[0], snapshot.approvalRow);
    const currentStub = await s2.getWallStub(snapshot.account.id, stubId);
    const verified = verifyApproval(
      snapshot.approvalToken,
      { [signingKey.kid]: signingKey.key },
      {
        tenant: snapshot.account.id,
        project: { kind: "stub", id: stubId },
        purpose: "print.compose",
        content: {
          designHash: snapshot.approvalRecord.binding.designHash,
          artHash: snapshot.approvalRecord.binding.artHash,
          factsHash: snapshot.approvalRecord.binding.factsHash,
          compositionHash: snapshot.approvalRecord.binding.compositionHash,
        },
      },
      now + 10_000,
      {
        known: true,
        revoked: approvals[0].revokedAt !== null,
        current: currentBindingHashes(currentStub),
        membershipRevision: resumedSession.account.membershipRevision,
      },
    );
    assert.equal(verified.ok, true);
    assert.deepEqual(verified.approval, snapshot.approvalRecord);

    // Orders match 100%
    const orders = await s2.listOrders(snapshot.account.id, snapshot.account.email);
    assert.deepEqual(orders, [snapshot.order]);
    const fetchedOrder = await s2.getOrder(snapshot.order.id);
    assert.deepEqual(fetchedOrder?.order, snapshot.order);

    // Share & public wall survive reopen
    const sharedStub = await s2.getShare(snapshot.shareToken);
    assert.equal(sharedStub?.id, stubId);
    assert.equal(sharedStub?.currentVersionId, v2Id);
    const pubStubs = await s2.getPublicWall(snapshot.pubToken);
    assert.equal(pubStubs?.length, 1);
    assert.equal(pubStubs?.[0].id, stubId);

    // Event history matches & deduplication persists across reopen
    const eventsAfter = await s2.listEvents({ projectRef: snapshot.projectRef, limit: 50 });
    assert.deepEqual(eventsAfter, snapshot.events);
    assert.equal(eventsAfter[0].schema, EVENT_SCHEMA);
    assert.equal(await s2.appendEvent(snapshot.ev1, refOf(snapshot.account.id), snapshot.dedupKey), false);
    assert.equal((await s2.listEvents({ projectRef: snapshot.projectRef, limit: 50 })).length, snapshot.events.length);
  });
});

test("CAS revision fence rejects stale and future expectedRevision across reopened SqliteStorage instances", async () => {
  const dbFile = freshDbFile("cas-reopen");
  const now = 1_760_000_000_000;
  const stubId = "cas-reopen-stub";
  let accountId;

  await withStore(dbFile, async (s1) => {
    const acc = await s1.findOrCreateAccount("cas-reopen@example.com", now);
    accountId = acc.id;
    const base = makeStub(stubId, now);
    const r1 = await s1.syncWallCas(accountId, [base], [], now, { expectedRevision: 0, incarnations: { [stubId]: 1 } });
    assert.equal(r1.ok, true);
    const edited = {
      ...base,
      versions: [...base.versions, makeVersion(`${stubId}-v2`, 2, `${stubId}-v1`)],
      currentVersionId: `${stubId}-v2`,
      updatedAt: now + 2_000,
    };
    const r2 = await s1.syncWallCas(accountId, [edited], [], now + 2_000, { expectedRevision: 1, incarnations: { [stubId]: 1 } });
    assert.equal(r2.ok, true);
    assert.equal(r2.wall.revision, 2);
  });

  // Reopen store instance #2: stale revision=1 and future revision=99 both fail with revision_conflict without mutating DB.
  await withStore(dbFile, async (s2) => {
    const clobber = makeStub(stubId, now + 99_000, { event: { type: "concert", title: "CLOBBERED", facts: [] } });

    const stale = await s2.syncWallCas(accountId, [clobber], [], now + 5_000, { expectedRevision: 1, incarnations: { [stubId]: 1 } });
    assert.equal(stale.ok, false);
    assert.equal(stale.reason, "revision_conflict");
    assert.equal(stale.current.revision, 2);
    assert.equal(stale.current.stubs[0].event.title, "Harbour Resonance");
    assert.equal(stale.current.stubs[0].versions.length, 2);

    const future = await s2.syncWallCas(accountId, [clobber], [], now + 5_000, { expectedRevision: 99, incarnations: { [stubId]: 1 } });
    assert.equal(future.ok, false);
    assert.equal(future.reason, "revision_conflict");
    assert.equal(future.current.revision, 2);

    // Exact expectedRevision=2 advances cleanly to revision 3 and retains v1, v2, v3.
    const current = stale.current.stubs[0];
    const v3Stub = {
      ...current,
      versions: [...current.versions, makeVersion(`${stubId}-v3`, 3, `${stubId}-v2`)],
      currentVersionId: `${stubId}-v3`,
      updatedAt: now + 6_000,
    };
    const ok3 = await s2.syncWallCas(accountId, [v3Stub], [], now + 6_000, { expectedRevision: 2, incarnations: { [stubId]: 1 } });
    assert.equal(ok3.ok, true);
    assert.equal(ok3.wall.revision, 3);
    assert.deepEqual(
      ok3.wall.stubs[0].versions.map((v) => v.id),
      [`${stubId}-v1`, `${stubId}-v2`, `${stubId}-v3`],
    );
  });

  // Reopen store instance #3: verify revision 3 persisted durably.
  await withStore(dbFile, async (s3) => {
    const pull = await s3.syncWallCas(accountId, [], [], now + 10_000);
    assert.equal(pull.ok, true);
    assert.equal(pull.wall.revision, 3);
    assert.equal(pull.wall.stubs[0].currentVersionId, `${stubId}-v3`);
    assert.equal(pull.wall.stubs[0].versions.length, 3);
  });
});

test("incarnation fence blocks stale resurrection and isolates recreated incarnations across reopened stores", async () => {
  const dbFile = freshDbFile("incarnation-reopen");
  const now = 1_760_000_000_000;
  const stubId = "inc-reopen-stub";
  let accountId;

  await withStore(dbFile, async (s1) => {
    const acc = await s1.findOrCreateAccount("inc-reopen@example.com", now);
    accountId = acc.id;
    const oldStub = makeStub(stubId, now, {
      versions: [makeVersion("old-v1", 1), makeVersion("old-v2", 2, "old-v1")],
      currentVersionId: "old-v2",
      corrections: [makeCorrection("old-cor", "Old Hall", "2026-10-12T00:01:00.000Z")],
    });
    const r1 = await s1.syncWallCas(accountId, [oldStub], [], now, { expectedRevision: 0, incarnations: { [stubId]: 1 } });
    assert.equal(r1.ok, true);
    const r2 = await s1.syncWallCas(accountId, [], [stubId], now + 1_000, { expectedRevision: 1, incarnations: { [stubId]: 1 } });
    assert.equal(r2.ok, true);
    assert.equal(r2.wall.revision, 2);
    assert.deepEqual(r2.wall.deleted, [stubId]);
  });

  await withStore(dbFile, async (s2) => {
    // Late stale tab holding incarnation=1 cannot resurrect tombstoned stub even with future updatedAt.
    const lateGen = makeStub(stubId, now + 600_000, {
      versions: [makeVersion("old-v1", 1), makeVersion("late-gen-v3", 3, "old-v1")],
      currentVersionId: "late-gen-v3",
    });
    const blocked = await s2.syncWallCas(accountId, [lateGen], [], now + 5_000, { expectedRevision: 2, incarnations: { [stubId]: 1 } });
    assert.equal(blocked.ok, true);
    assert.equal(blocked.wall.revision, 2);
    assert.deepEqual(blocked.wall.stubs, []);
    assert.deepEqual(blocked.wall.deleted, [stubId]);
    assert.equal(blocked.wall.incarnations[stubId], 1);

    // Explicit same-ID recreate with bumped incarnation=2 succeeds and never merges old incarnation history.
    const freshStub = makeStub(stubId, now - 5_000, {
      versions: [makeVersion("fresh-v0", 9)],
      currentVersionId: "fresh-v0",
    });
    const recreated = await s2.syncWallCas(accountId, [freshStub], [], now + 6_000, { expectedRevision: 2, incarnations: { [stubId]: 2 } });
    assert.equal(recreated.ok, true);
    assert.equal(recreated.wall.revision, 3);
    assert.equal(recreated.wall.incarnations[stubId], 2);
    assert.deepEqual(recreated.wall.deleted, []);
    assert.deepEqual(
      recreated.wall.stubs[0].versions.map((v) => v.id),
      ["fresh-v0"],
    );
    assert.equal(recreated.wall.stubs[0].corrections, undefined);
  });

  await withStore(dbFile, async (s3) => {
    // Stale incarnation=1 delete cannot delete live incarnation=2 stub after reopen.
    const staleDel = await s3.syncWallCas(accountId, [], [stubId], now + 9_000, { expectedRevision: 3, incarnations: { [stubId]: 1 } });
    assert.equal(staleDel.ok, true);
    assert.equal(staleDel.wall.revision, 3);
    assert.equal(staleDel.wall.stubs.length, 1);
    assert.equal(staleDel.wall.incarnations[stubId], 2);
    assert.deepEqual(
      staleDel.wall.stubs[0].versions.map((v) => v.id),
      ["fresh-v0"],
    );
  });
});

test("peer merge and organizer claim revision bumps preserve immutable history across store reopen", async () => {
  const dbFile = freshDbFile("peer-claim-reopen");
  const now = 1_760_000_000_000;
  const stubId = "peer-reopen-stub";
  const claimRaw = randomBytes(16).toString("base64url");
  let accountId;

  await withStore(dbFile, async (s1) => {
    const acc = await s1.findOrCreateAccount("peer-reopen@example.com", now);
    accountId = acc.id;
    const base = makeStub(stubId, now + 500, {
      versions: [makeVersion("v0", 0), makeVersion("v1-a", 1, "v0")],
      currentVersionId: "v1-a",
    });
    const r1 = await s1.syncWallCas(accountId, [base], [], now + 500, { expectedRevision: 0, incarnations: { [stubId]: 1 } });
    assert.equal(r1.ok, true);
  });

  await withStore(dbFile, async (s2) => {
    // Older peer edit preserves v1-b and correction without clobbering v1-a.
    const olderPeer = makeStub(stubId, now + 100, {
      versions: [makeVersion("v0", 0), makeVersion("v1-b", 2, "v0")],
      currentVersionId: "v1-b",
      corrections: [makeCorrection("cor-peer", "North Hall", "2026-10-12T00:02:00.000Z")],
    });
    const r2 = await s2.syncWallCas(accountId, [olderPeer], [], now + 1_000, { expectedRevision: 1, incarnations: { [stubId]: 1 } });
    assert.equal(r2.ok, true);
    assert.equal(r2.wall.revision, 2);
    assert.equal(r2.wall.stubs[0].currentVersionId, "v1-a");
    assert.deepEqual(
      r2.wall.stubs[0].versions.map((v) => v.id),
      ["v0", "v1-a", "v1-b"],
    );
    assert.deepEqual(
      r2.wall.stubs[0].corrections?.map((c) => c.id),
      ["cor-peer"],
    );

    // Organizer claim bumps wall_revision from 2 -> 3.
    await s2.createEvent(
      accountId,
      { id: "evt_reopen_1", title: "Reopen Party", stub: makeStub("evt-tpl", now), expiresAt: now + 86_400_000 },
      [{ tokenHash: hashToken(claimRaw), guestName: "Ada", seat: "A1" }],
      now + 2_000,
    );
    const claimed = await s2.claim(hashToken(claimRaw), accountId, (v) => ({ ...v.stub, id: "claimed-stub-1", updatedAt: now + 3_000 }), now + 3_000);
    assert.equal(claimed.status, "claimed");
  });

  await withStore(dbFile, async (s3) => {
    // Stale client still at revision 2 gets 409 conflict and sees claimed-stub-1 in conflict snapshot.
    const conflict = await s3.syncWallCas(accountId, [], [], now + 4_000, { expectedRevision: 2 });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.reason, "revision_conflict");
    assert.equal(conflict.current.revision, 3);
    assert.ok(conflict.current.stubs.some((s) => s.id === "claimed-stub-1"));
    const merged = conflict.current.stubs.find((s) => s.id === stubId);
    assert.deepEqual(
      merged?.versions.map((v) => v.id),
      ["v0", "v1-a", "v1-b"],
    );
  });
});

test("immutable approval references, revocations, staleness and append-only triggers hold across reopen", async () => {
  const dbFile = freshDbFile("immutable-approvals");
  const now = 1_760_000_000_000;
  const stubId = "imm-stub-1";
  const key = { kid: "imm-unit-g1", key: randomBytes(32) };
  let accountId;
  let activeRecord;
  let activeToken;
  let revokedRecord;
  let revokedToken;

  await withStore(dbFile, async (s1) => {
    const acc = await s1.findOrCreateAccount("imm@example.com", now);
    accountId = acc.id;
    const s = makeStub(stubId, now);
    await s1.syncWallCas(accountId, [s], [], now, { expectedRevision: 0 });

    const apPrint = await s1.issueApproval(accountId, stubId, now + 100, (wallStub) => {
      return buildNewApproval({ tenantId: accountId, stub: wallStub, purpose: "print.compose", now: now + 100 }).newApproval;
    });
    const apDl = await s1.issueApproval(accountId, stubId, now + 200, (wallStub) => {
      return buildNewApproval({ tenantId: accountId, stub: wallStub, purpose: "artifact.download", now: now + 200 }).newApproval;
    });
    activeRecord = JSON.parse(apPrint.row.record);
    activeToken = signApproval(activeRecord, key, now + 100);
    revokedRecord = JSON.parse(apDl.row.record);
    revokedToken = signApproval(revokedRecord, key, now + 200);

    assert.equal(await s1.revokeApproval(accountId, stubId, revokedRecord.id, now + 300), "revoked");
    assert.equal(await s1.revokeApproval(accountId, stubId, revokedRecord.id, now + 350), "already");
  });

  await withStore(dbFile, async (s2, db2) => {
    const rows = await s2.listApprovals(accountId, stubId);
    assert.equal(rows.length, 2);
    const revRow = rows.find((r) => r.id === revokedRecord.id);
    const actRow = rows.find((r) => r.id === activeRecord.id);
    assert.equal(revRow?.revokedAt, now + 300);
    assert.equal(actRow?.revokedAt, null);

    // Revoked approval stays revoked after reopen.
    const currentBeforeEdit = currentBindingHashes(await s2.getWallStub(accountId, stubId));
    const revCheck = verifyApproval(
      revokedToken,
      { [key.kid]: key.key },
      {
        tenant: accountId,
        project: { kind: "stub", id: stubId },
        purpose: "artifact.download",
        content: { artHash: revokedRecord.binding.artHash },
      },
      now + 1_000,
      { known: true, revoked: true, current: currentBeforeEdit, membershipRevision: 1 },
    );
    assert.equal(revCheck.ok, false);
    assert.equal(revCheck.reason, "revoked");

    // Edit stub on reopened store: old print approval record stays untouched in DB, but verifies as stale!
    const oldStub = await s2.getWallStub(accountId, stubId);
    const edited = { ...oldStub, event: { ...oldStub.event, venue: "Changed Venue" }, updatedAt: now + 2_000 };
    await s2.syncWallCas(accountId, [edited], [], now + 2_000, { expectedRevision: 1 });
    const persisted = await s2.getApproval(activeRecord.id);
    assert.equal(persisted?.record, actRow?.record, "stored approval record JSON must never mutate");

    const staleCheck = verifyApproval(
      activeToken,
      { [key.kid]: key.key },
      {
        tenant: accountId,
        project: { kind: "stub", id: stubId },
        purpose: "print.compose",
        content: {
          designHash: activeRecord.binding.designHash,
          artHash: activeRecord.binding.artHash,
          factsHash: activeRecord.binding.factsHash,
          compositionHash: activeRecord.binding.compositionHash,
        },
      },
      now + 3_000,
      {
        known: true,
        revoked: false,
        current: currentBindingHashes(await s2.getWallStub(accountId, stubId)),
        membershipRevision: 1,
      },
    );
    assert.equal(staleCheck.ok, false);
    assert.equal(staleCheck.reason, "stale");

    // SQLite append-only triggers remain enforced on reopened handle.
    assert.throws(() => db2.prepare("UPDATE approvals SET purpose = 'artifact.download' WHERE id = ?").run(activeRecord.id), /append-only/);
    assert.throws(() => db2.prepare("DELETE FROM approvals WHERE id = ?").run(activeRecord.id), /kept while/);
    assert.throws(() => db2.prepare("UPDATE approval_summaries SET summary = '{}' WHERE approval_id = ?").run(activeRecord.id), /append-only/);
    assert.throws(() => db2.prepare("UPDATE approval_revocations SET revoked_at = 1 WHERE approval_id = ?").run(revokedRecord.id), /append-only/);
  });
});

test("negative controls: expired/revoked sessions and corrupt/forged/wrong-key/stale tokens fail closed across reopen", async () => {
  const dbFile = freshDbFile("negative-tokens");
  const now = 1_760_000_000_000;
  const stubId = "neg-stub-1";
  const ctxKey1 = randomBytes(24).toString("hex");
  const ctxKey2 = randomBytes(24).toString("hex");
  const aprKey1 = { kid: "neg-apr-g1", key: randomBytes(32) };
  const aprKey2 = { kid: "neg-apr-g2", key: randomBytes(32) };
  const rawLiveSess = randomBytes(24).toString("base64url");
  const rawExpSess = randomBytes(24).toString("base64url");
  let accountId;
  let aprRecord;
  let aprToken;
  let ctxToken;

  await withStore(dbFile, async (s1) => {
    const acc = await s1.findOrCreateAccount("neg@example.com", now);
    accountId = acc.id;
    await s1.createSession(hashToken(rawLiveSess), accountId, now, now + 3_600_000);
    await s1.createSession(hashToken(rawExpSess), accountId, now - 10_000, now - 1);
    const stub = makeStub(stubId, now);
    await s1.syncWallCas(accountId, [stub], [], now, { expectedRevision: 0 });
    const issued = await s1.issueApproval(accountId, stubId, now, (w) => buildNewApproval({ tenantId: accountId, stub: w, now }).newApproval);
    aprRecord = JSON.parse(issued.row.record);
    aprToken = signApproval(aprRecord, aprKey1, now);

    const ctx = {
      schema: CONTEXT_SCHEMA,
      actor: { kind: "account", id: accountId },
      tenant: { id: accountId },
      project: { kind: "stub", id: stubId },
      role: "owner",
      capabilities: capabilitiesFor("account", "owner", { kind: "stub", id: stubId }, false),
      membershipRevision: 1,
      revoked: false,
      environment: "preview",
      mode: "sandbox",
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + TOKEN_TTL_MS).toISOString(),
    };
    ctxToken = signContext(ctx, ctxKey1, hashToken(rawLiveSess).slice(0, 24));
  });

  await withStore(dbFile, async (s2) => {
    // 1. Expired session fails closed after reopen.
    assert.equal(await s2.getSessionAccount(hashToken(rawExpSess), now), null);
    assert.equal(await s2.getSessionState(hashToken(rawExpSess), now), null);
    assert.equal(await s2.isSessionLive(hashToken(rawExpSess).slice(0, 24), now), false);

    // 2. Approval token negative controls: wrong key, tampered sig, tampered payload, alg:none, context token, wrong scope/purpose, expired.
    const expectGood = {
      tenant: accountId,
      project: { kind: "stub", id: stubId },
      purpose: "print.compose",
      content: {
        designHash: aprRecord.binding.designHash,
        artHash: aprRecord.binding.artHash,
        factsHash: aprRecord.binding.factsHash,
        compositionHash: aprRecord.binding.compositionHash,
      },
    };
    const [head, payload, sig] = aprToken.split(".");
    const flippedSig = `${sig.slice(0, -2)}${sig.slice(-2) === "AA" ? "BB" : "AA"}`;
    const tamperedPayloadObj = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    tamperedPayloadObj.approval.tenant.id = "acc_forged";
    const tamperedPayload = Buffer.from(JSON.stringify(tamperedPayloadObj)).toString("base64url");
    const noneAlgHead = Buffer.from(JSON.stringify({ alg: "none", typ: "ticketstub.approval", kid: aprKey1.kid })).toString("base64url");

    assert.equal(verifyApproval(aprToken, { [aprKey2.kid]: aprKey2.key }, expectGood, now + 100).reason, "forged");
    assert.equal(verifyApproval(`${head}.${payload}.${flippedSig}`, { [aprKey1.kid]: aprKey1.key }, expectGood, now + 100).reason, "forged");
    assert.equal(verifyApproval(`${head}.${tamperedPayload}.${sig}`, { [aprKey1.kid]: aprKey1.key }, expectGood, now + 100).reason, "forged");
    assert.equal(verifyApproval(`${noneAlgHead}.${payload}.${sig}`, { [aprKey1.kid]: aprKey1.key }, expectGood, now + 100).reason, "unknown");
    assert.equal(verifyApproval("not.a.valid-token!", { [aprKey1.kid]: aprKey1.key }, expectGood, now + 100).reason, "unknown");
    assert.equal(verifyApproval(ctxToken, { [aprKey1.kid]: aprKey1.key }, expectGood, now + 100).reason, "unknown");
    assert.equal(verifyApproval(aprToken, { [aprKey1.kid]: aprKey1.key }, { ...expectGood, tenant: "acc_other" }, now + 100).reason, "wrong_scope");
    assert.equal(verifyApproval(aprToken, { [aprKey1.kid]: aprKey1.key }, { ...expectGood, purpose: "order.purchase" }, now + 100).reason, "wrong_purpose");
    assert.equal(verifyApproval(aprToken, { [aprKey1.kid]: aprKey1.key }, expectGood, now + APPROVAL_TTL_MS + 1).reason, "expired");

    // 3. Context token negative controls: wrong key, malformed, expired.
    assert.equal(verifyWithKey(ctxToken, ctxKey2, now + 100).reason, "forged");
    assert.equal(verifyWithKey("garbage", ctxKey1, now + 100).reason, "unknown");
    assert.equal(verifyWithKey(ctxToken, ctxKey1, now + TOKEN_TTL_MS + 1).reason, "expired");

    // 4. Sign out everywhere bumps membership_revision and revokes live sessions across subsequent reopen!
    await s2.deleteAccountSessions(accountId);
  });

  await withStore(dbFile, async (s3) => {
    const accState = await s3.getAccountState(accountId);
    assert.equal(accState?.membershipRevision, 2);
    assert.equal(await s3.getSessionState(hashToken(rawLiveSess), now + 100), null);
    assert.equal(await s3.isSessionLive(hashToken(rawLiveSess).slice(0, 24), now + 100), false);

    // Context token fails closed as revoked/stale against reopened account state.
    const ctxRevoked = verifyWithKey(ctxToken, ctxKey1, now + 100, {
      sessionLive: false,
      membershipRevision: accState.membershipRevision,
    });
    assert.equal(ctxRevoked.ok, false);
    assert.equal(ctxRevoked.reason, "revoked");

    // Approval token minted at membershipRevision=1 is now stale against membershipRevision=2.
    const aprStaleMember = verifyApproval(
      aprToken,
      { [aprKey1.kid]: aprKey1.key },
      {
        tenant: accountId,
        project: { kind: "stub", id: stubId },
        purpose: "print.compose",
        content: {
          designHash: aprRecord.binding.designHash,
          artHash: aprRecord.binding.artHash,
          factsHash: aprRecord.binding.factsHash,
          compositionHash: aprRecord.binding.compositionHash,
        },
      },
      now + 100,
      {
        known: true,
        revoked: false,
        current: currentBindingHashes(await s3.getWallStub(accountId, stubId)),
        membershipRevision: accState.membershipRevision,
      },
    );
    assert.equal(aprStaleMember.ok, false);
    assert.equal(aprStaleMember.reason, "stale");
  });
});

// Client store + syncNow integration against a reopened SqliteStorage instance.
let tabBytes;
beforeEach(() => {
  tabBytes = new Map();
  globalThis.localStorage = {
    getItem: (k) => tabBytes.get(k) ?? null,
    setItem: (k, v) => {
      tabBytes.set(k, String(v));
    },
    removeItem: (k) => {
      tabBytes.delete(k);
    },
  };
  globalThis.window = new EventTarget();
});

test("client syncNow converges cleanly after server DB reopen CAS conflict and fails closed on corrupt metadata", async () => {
  const dbFile = freshDbFile("client-sync-reopen");
  const now = Date.now();
  const stubId = "sync-reopen-1";
  let accountId;

  const wireFetchToStore = (storageInstance) => {
    globalThis.fetch = async (url, init) => {
      assert.equal(url, "/api/wall/sync");
      const body = JSON.parse(init.body);
      const outcome = await storageInstance.syncWallCas(accountId, body.stubs, body.deleted, Date.now(), {
        expectedRevision: body.expectedRevision,
        incarnations: body.incarnations,
      });
      if (!outcome.ok) {
        return new Response(
          JSON.stringify({
            error: { code: "conflict", message: "Your wall changed in another tab or device." },
            stubs: outcome.current.stubs,
            deleted: outcome.current.deleted,
            revision: outcome.current.revision,
            incarnations: outcome.current.incarnations,
            now: Date.now(),
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          stubs: outcome.wall.stubs,
          deleted: outcome.wall.deleted,
          revision: outcome.wall.revision,
          incarnations: outcome.wall.incarnations,
          now: Date.now(),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
  };

  // Phase 1: initial sync against store #1 (revision 1), then another peer advances store #1 to revision 2 before close.
  const base = makeStub(stubId, now);
  await withStore(dbFile, async (s1) => {
    const acc = await s1.findOrCreateAccount("sync-reopen@example.com", now);
    accountId = acc.id;
    wireFetchToStore(s1);
    assert.equal(store.upsertStub(base), true);
    const first = await sync.syncNow();
    assert.equal(first.ok, true);
    assert.equal(store.readWallMeta().meta.serverRevision, 1);

    const peerEdit = {
      ...base,
      versions: [...base.versions, makeVersion("v-peer-before-restart", 4, `${stubId}-v1`)],
      currentVersionId: "v-peer-before-restart",
      updatedAt: now + 100,
    };
    const peerRes = await s1.syncWallCas(accountId, [peerEdit], [], now + 100, { expectedRevision: 1, incarnations: { [stubId]: 1 } });
    assert.equal(peerRes.ok, true);
    assert.equal(peerRes.wall.revision, 2);
  });

  // Phase 2: store #2 reopens exact same DB; local client makes an offline edit while still holding stale serverRevision=1.
  await withStore(dbFile, async (s2) => {
    wireFetchToStore(s2);
    const localCur = store.getStub(stubId);
    const localEdited = {
      ...localCur,
      versions: [...localCur.versions, makeVersion("v-local-after-restart", 5, `${stubId}-v1`)],
      currentVersionId: "v-local-after-restart",
      personal: { ...localCur.personal, note: "Kept across server reopen CAS retry" },
      updatedAt: now + 500,
    };
    assert.equal(store.writeWall([localEdited]), true);

    // syncNow hits 409 on reopened store #2, folds v-peer-before-restart, retries at expectedRevision=2, converges at revision 3!
    const converged = await sync.syncNow();
    assert.equal(converged.ok, true);
    assert.equal(store.readWallMeta().meta.serverRevision, 3);
    const finalStub = store.getStub(stubId);
    assert.equal(finalStub.personal.note, "Kept across server reopen CAS retry");
    assert.deepEqual(
      finalStub.versions.map((v) => v.id),
      [`${stubId}-v1`, "v-local-after-restart", "v-peer-before-restart"],
    );

    // Negative control: corrupt local metadata blocks syncNow before any request is sent and leaves bytes untouched.
    let remoteCalls = 0;
    globalThis.fetch = async () => {
      remoteCalls++;
      throw new Error("should not call fetch");
    };
    tabBytes.set(store.WALL_META_KEY, "{corrupt-meta");
    const frozen = new Map(tabBytes);
    const blocked = await sync.syncNow();
    assert.equal(blocked.ok, false);
    assert.equal(blocked.localReadFailed, true);
    assert.equal(remoteCalls, 0);
    assert.deepEqual(tabBytes, frozen);
  });
});
