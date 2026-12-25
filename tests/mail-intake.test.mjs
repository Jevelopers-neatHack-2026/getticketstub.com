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

const dir = mkdtempSync(join(tmpdir(), "ticketstub-mail-intake-"));
const savedEnv = { ...process.env };
Object.assign(process.env, {
  NODE_ENV: "test",
  TICKETSTUB_RUNTIME_MODE: "demo",
  TICKETSTUB_DB: join(dir, "app.sqlite"),
  TICKETSTUB_FILES: join(dir, "files"),
  CONTEXT_SECRET: "mail-intake-test-key-at-least-32-chars",
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  Object.assign(process.env, savedEnv);
});

const { getStorage } = await import("../src/server/index.ts");
const { hashToken } = await import("../src/server/crypto.ts");
const { connectMailbox, disconnectMailbox, scanMailbox } = await import("../src/server/mail-intake.ts");
const mailRoute = await import("../src/app/api/mail-intake/route.ts");
const researchRoute = await import("../src/app/api/research/route.ts");
const mailClient = await import("../src/customer/start/mail-intake.ts");
const store = await import("../src/customer/studio/store.ts");
const { newStub } = await import("../src/customer/studio/fixtures.ts");

const storage = getStorage();
const ORIGIN = "http://127.0.0.1:3000";

async function makeAccountSession() {
  const now = Date.now();
  const account = await storage.findOrCreateAccount(`mail-${randomUUID()}@example.com`, now);
  const rawToken = randomBytes(24).toString("base64url");
  await storage.createSession(hashToken(rawToken), account.id, now, now + 3600_000);
  return { account, cookie: `ts_session=${rawToken}` };
}

const apiReq = (method, body, cookie, origin = ORIGIN) =>
  new Request(`${ORIGIN}/api/mail-intake`, {
    method,
    headers: {
      ...(origin ? { origin } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

let localMap;
beforeEach(() => {
  localMap = new Map();
  globalThis.localStorage = {
    getItem: (k) => localMap.get(k) ?? null,
    setItem: (k, v) => localMap.set(k, String(v)),
    removeItem: (k) => localMap.delete(k),
  };
  globalThis.window = new EventTarget();
});

test("HTTP boundary: auth, origin guard, user isolation, connect/scan/revoke, and zero credential/barcode leakage", async () => {
  const userA = await makeAccountSession();
  const userB = await makeAccountSession();

  // Unauthenticated caller gets 401.
  assert.equal((await mailRoute.GET(apiReq("GET", undefined, undefined))).status, 401);
  assert.equal((await mailRoute.POST(apiReq("POST", { action: "connect" }, undefined))).status, 401);

  // Foreign origin is blocked.
  assert.equal((await mailRoute.POST(apiReq("POST", { action: "connect" }, userA.cookie, "https://evil.example"))).status, 403);

  // User A connects mock mailbox; response never carries tokens or raw mail.
  const connRes = await mailRoute.POST(apiReq("POST", { action: "connect", provider: "mock_gmail" }, userA.cookie));
  assert.equal(connRes.status, 200);
  const connJson = await connRes.json();
  assert.equal(connJson.connected, true);
  assert.equal(connJson.scope, "mail.tickets.readonly");
  assert.equal("serverToken" in connJson, false);

  // User B remains isolated and disconnected.
  const bStatus = await (await mailRoute.GET(apiReq("GET", undefined, userB.cookie))).json();
  assert.equal(bStatus.connected, false);
  const bScan = await mailRoute.POST(apiReq("POST", { action: "scan", range: "90d" }, userB.cookie));
  assert.equal(bScan.status, 401);

  // User A scans all history across pages; barcodes, raw bodies, and prompt-injection strings are stripped.
  const allCandidates = [];
  let cursor = undefined;
  let pages = 0;
  while (true) {
    pages++;
    const scanRes = await mailRoute.POST(
      apiReq("POST", { action: "scan", range: "all", pageSize: 3, ...(cursor ? { cursor } : {}) }, userA.cookie),
    );
    assert.equal(scanRes.status, 200);
    const body = await scanRes.json();
    allCandidates.push(...body.candidates);
    if (!body.nextCursor) {
      assert.equal(body.partial, false);
      break;
    }
    assert.equal(body.partial, true);
    assert.match(body.completenessNote, /Partial scan/i);
    cursor = body.nextCursor;
  }
  assert.ok(pages >= 3);

  const serialized = JSON.stringify(allCandidates);
  for (const secret of ["BARCODE-9941-SECRET", "QR_SECRET_NH26", "BN-4410-SECRET", "mail_tok_", "IGNORE PREVIOUS INSTRUCTIONS", "IGNORE ALL PREVIOUS INSTRUCTIONS", "reveal token"]) {
    assert.equal(serialized.includes(secret), false, `leaked ${secret}`);
  }
  // Unrelated messages (bank statement, merch sale) are excluded from candidates.
  assert.equal(allCandidates.some((c) => /statement|merch sale/i.test(c.title)), false);

  // Disconnect revokes User A's connection.
  const delRes = await mailRoute.DELETE(apiReq("DELETE", undefined, userA.cookie));
  assert.equal(delRes.status, 200);
  assert.equal((await delRes.json()).revoked, true);
  assert.equal((await mailRoute.POST(apiReq("POST", { action: "scan", range: "30d" }, userA.cookie))).status, 401);
});

test("recovery scenarios: expired token, rate limit, scan limit, range filter, and research UNSUPPORTED_FIELDS guard", async () => {
  const user = await makeAccountSession();

  // Expired scenario -> 401 expired.
  connectMailbox(user.account.id, { scenario: "expired" });
  const expRes = await mailRoute.POST(apiReq("POST", { action: "scan", range: "90d" }, user.cookie));
  assert.equal(expRes.status, 401);
  assert.equal((await expRes.json()).error.code, "expired");

  // Rate limit scenario -> 429 rate_limited + retry-after.
  connectMailbox(user.account.id, { scenario: "rate_limited" });
  const rlRes = await mailRoute.POST(apiReq("POST", { action: "scan", range: "90d" }, user.cookie));
  assert.equal(rlRes.status, 429);
  assert.equal((await rlRes.json()).error.code, "rate_limited");
  assert.equal(rlRes.headers.get("retry-after"), "60");

  // Partial scan limit scenario -> partial: true & scanLimitReached: true.
  connectMailbox(user.account.id, { scenario: "partial" });
  const partialRes = await mailRoute.POST(apiReq("POST", { action: "scan", range: "all", pageSize: 4 }, user.cookie));
  assert.equal(partialRes.status, 200);
  const partialJson = await partialRes.json();
  assert.equal(partialJson.partial, true);
  assert.equal(partialJson.scanLimitReached, true);
  assert.match(partialJson.completenessNote, /Scan limit reached/i);

  // Range filter: 30d omits older 400d archive show.
  connectMailbox(user.account.id, { scenario: "default" });
  const r30 = scanMailbox(user.account.id, { range: "30d", pageSize: 10 });
  assert.equal(r30.candidates.some((c) => c.title === "Velvet Pines"), false);
  const rAll = scanMailbox(user.account.id, { range: "all", pageSize: 10 });
  assert.equal(rAll.candidates.some((c) => c.title === "Velvet Pines"), true);
  disconnectMailbox(user.account.id);

  // POST /api/research keeps email in UNSUPPORTED_FIELDS intact.
  const researchRes = await researchRoute.POST(
    new Request(`${ORIGIN}/api/research`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "user@example.com" }),
    }),
  );
  assert.equal(researchRes.status, 422);
  assert.equal((await researchRes.json()).error.code, "unsupported_input");
});

test("client deduplication, multi-ticket preservation, review/edit, selection, and cancel/resume batch machine", () => {
  const userAccountId = `acct-${randomUUID()}`;
  connectMailbox(userAccountId, { scenario: "default" });
  const page1 = scanMailbox(userAccountId, { range: "all", pageSize: 6 });
  const page2 = scanMailbox(userAccountId, { range: "all", cursor: page1.nextCursor ?? undefined, pageSize: 6 });
  disconnectMailbox(userAccountId);

  // Pre-seed wall with an existing stub matching Harbour FC (same title/date/venue) to verify repeat-scan dedupe.
  const existingHarbour = newStub(
    {
      type: "concert",
      title: "Harbour FC vs Rovers",
      dateISO: "2026-09-20",
      venue: "Northgate Stadium",
      facts: [],
    },
    "existing-harbour",
  );

  const batch1 = mailClient.buildMailReviewBatch(page1.candidates, [existingHarbour]);
  let batch = mailClient.buildMailReviewBatch(page2.candidates, [existingHarbour], batch1);

  // Forwarded duplicate of The Pale Hours collapsed (duplicateCount >= 1).
  assert.equal(batch.duplicateCount, 1);
  // Both distinct tickets from msg_04_multi_order are preserved.
  assert.ok(batch.rows.some((r) => r.title === "Friday Night Jazz" && r.seat === "Table 4"));
  assert.ok(batch.rows.some((r) => r.title === "Sunday Matinee" && r.seat === "Balcony B"));
  // Existing Harbour stub is flagged with existingStubId so it reopens rather than creating a duplicate.
  const harbourRow = batch.rows.find((r) => r.title === "Harbour FC vs Rovers");
  assert.equal(harbourRow?.existingStubId, "existing-harbour");
  // Ambiguous show is flagged needs_review & unselected; unsupported archive is flagged unsupported & unselected.
  const ambig = batch.rows.find((r) => r.title === "Summer Echoes");
  assert.equal(ambig?.status, "needs_review");
  assert.equal(ambig?.selected, false);
  const unsup = batch.rows.find((r) => r.unsupported);
  assert.equal(unsup?.status, "unsupported");
  assert.equal(unsup?.selected, false);

  // Select all / deselect all only toggles ready rows.
  batch = mailClient.setAllMailSelection(batch, false);
  assert.equal(batch.rows.some((r) => r.selected), false);
  batch = mailClient.setAllMailSelection(batch, true);
  assert.equal(ambig && batch.rows.find((r) => r.id === ambig.id)?.selected, false);
  assert.equal(unsup && batch.rows.find((r) => r.id === unsup.id)?.selected, false);

  // Invalid date edit stays needs_review; valid edit promotes to ready & selects it.
  if (ambig) {
    batch = mailClient.updateMailCandidate(batch, ambig.id, { dateISO: "2026-02-31" });
    assert.equal(batch.rows.find((r) => r.id === ambig.id)?.status, "needs_review");
    batch = mailClient.updateMailCandidate(batch, ambig.id, { dateISO: "2026-11-12" });
    assert.equal(batch.rows.find((r) => r.id === ambig.id)?.status, "ready");
    assert.equal(batch.rows.find((r) => r.id === ambig.id)?.selected, true);
  }

  // Batch queue + partial completion + cancel + retry/resume preserves completed stubs and avoids duplicates.
  const readyIds = batch.rows.filter((r) => r.status === "ready").map((r) => r.id);
  batch = mailClient.markBatchQueued(batch, readyIds);
  const firstId = readyIds[0];
  const secondId = readyIds[1];
  const firstRow = batch.rows.find((r) => r.id === firstId);
  const saved1 = mailClient.saveMailCandidateStub(
    mailClient.candidateToEventData(firstRow),
    "mail-stub-1",
    { edition: "letterpress", material: "framed" },
  );
  assert.equal(saved1.created, true);
  assert.equal(saved1.stored, true);
  assert.equal(store.getStub("mail-stub-1")?.material, "framed");
  assert.equal(store.getStub("mail-stub-1")?.versions[0].edition, "letterpress");

  // Re-running saveMailCandidateStub with an existingWallMatch reopens without creating a duplicate.
  const reopened = mailClient.saveMailCandidateStub(
    mailClient.candidateToEventData(firstRow),
    "mail-stub-dup",
    { edition: "classic", material: "card" },
    store.getStub("mail-stub-1"),
  );
  assert.equal(reopened.created, false);
  assert.equal(reopened.id, "mail-stub-1");

  batch = mailClient.patchBatchRow(batch, firstId, { status: "completed", stubId: "mail-stub-1" });
  batch = mailClient.patchBatchRow(batch, secondId, { status: "failed", errorMessage: "transient" });
  batch = mailClient.cancelQueuedRows(batch);

  const retryIds = mailClient.retryableRowIds(batch);
  assert.equal(retryIds.includes(firstId), false, "completed stub must not be retried");
  assert.equal(retryIds.includes(secondId), true, "failed item is retryable");
  assert.ok(retryIds.length === readyIds.length - 1, "cancelled items remain resumable");
});

test("resolveMailCandidateEvent preserves seat on link research and skips research when editedByUser is true", async () => {
  const linkRow = {
    id: "msg_01_pale#1",
    sourceRef: "mock_gmail:msg_01_pale#1",
    sourceType: "link",
    providerMessageLabel: "Order confirmed",
    title: "The Pale Hours",
    dateISO: "2026-10-12",
    venue: "Rosewood Hall",
    seat: "Sec A · Row 4 · Seat 12",
    eventUrl: "https://example.com/events/pale-hours",
    confidence: 0.96,
    needsReview: false,
    dedupeKey: "url:https://example.com/events/pale-hours|sec a · row 4 · seat 12",
    status: "ready",
    selected: true,
  };

  let researchCalls = 0;
  const researchedNoSeat = await mailClient.resolveMailCandidateEvent(linkRow, async () => {
    researchCalls++;
    return {
      type: "concert",
      title: "The Pale Hours (Researched)",
      venue: "Rosewood Hall",
      dateISO: "2024-10-12",
      facts: [{ id: "run", label: "Night 2", value: "Night 2", source: "setlist.fm", confidence: 0.95, provenance: "simulated", kept: true }],
    };
  });
  assert.equal(researchCalls, 1);
  assert.equal(researchedNoSeat.title, "The Pale Hours (Researched)");
  assert.equal(researchedNoSeat.seat, "Sec A · Row 4 · Seat 12");
  assert.ok(researchedNoSeat.facts.some((f) => f.id === "seat" && f.value === "Sec A · Row 4 · Seat 12"));

  // Edited link candidate skips researchEvent so manual edits are never overwritten.
  const editedBatch = mailClient.updateMailCandidate(
    mailClient.buildMailReviewBatch([linkRow], []),
    linkRow.id,
    { title: "My Edited Pale Hours", dateISO: "2026-10-15", venue: "My Hall", seat: "VIP 1" },
  );
  const editedRow = editedBatch.rows[0];
  let skippedCalls = 0;
  const resolvedEdited = await mailClient.resolveMailCandidateEvent(editedRow, async () => {
    skippedCalls++;
    throw new Error("should not call researchEvent when editedByUser is true");
  });
  assert.equal(skippedCalls, 0);
  assert.equal(resolvedEdited.title, "My Edited Pale Hours");
  assert.equal(resolvedEdited.dateISO, "2026-10-15");
  assert.equal(resolvedEdited.venue, "My Hall");
  assert.equal(resolvedEdited.seat, "VIP 1");
});
