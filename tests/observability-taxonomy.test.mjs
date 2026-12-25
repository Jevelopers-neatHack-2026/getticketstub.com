import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadServerModule } from "./lib/load-server.mjs";

const savedEnv = { ...process.env };
const dir = mkdtempSync(join(tmpdir(), "ticketstub-obs-tax-"));
process.env.NODE_ENV = "test";
process.env.TICKETSTUB_RUNTIME_MODE = "demo";
process.env.TICKETSTUB_DB = join(dir, "app.sqlite");
process.env.TICKETSTUB_FILES = join(dir, "files");

const events = await import("../src/server/events.ts");
const { recordEvent } = await loadServerModule("src/server/event-log.ts");
const { getStorage } = await loadServerModule("src/server/index.ts");
const { hashToken } = await loadServerModule("src/server/crypto.ts");
const eventsRoute = await loadServerModule("src/app/api/events/route.ts");
const storage = getStorage();

after(() => {
  storage.db.close();
  delete globalThis.__ticketstubStorageV9;
  rmSync(dir, { recursive: true, force: true });
  for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
  Object.assign(process.env, savedEnv);
});

test("versioned taxonomy covers intake validation, review, apply/regenerate, approval invalidation, download, and handoff", () => {
  assert.equal(events.EVENT_SCHEMA, "ticketstub.event/1");
  assert.equal(events.EVENT_TAXONOMY_VERSION, "1.1");
  for (const name of [
    "intake_validated",
    "intake_submitted",
    "intake_rejected",
    "research_started",
    "research_reviewed",
    "fact_corrected",
    "art_requested",
    "art_regenerated",
    "art_applied",
    "approval_invalidated",
    "artifact_downloaded",
    "handoff_completed",
    "wallet_pass_prepared",
    "wallet_pass_revoked",
    "wallet_handoff_created",
  ]) {
    assert.ok(events.EVENT_TYPES.includes(name), `missing ${name}`);
  }
  const ev = events.sanitizeEvent({
    type: "art_applied",
    projectRef: events.refOf("stub-1"),
    fields: {
      version: events.refOf("v2"),
      via: "manual",
      versions: 3,
      durationMs: 145,
      prompt: "secret user prompt",
      url: "https://example.com?token=secret",
    },
  });
  assert.ok(ev);
  assert.deepEqual(ev.fields, {
    version: events.refOf("v2"),
    via: "manual",
    versions: 3,
    durationMs: 145,
  });
});

test("recordEvent deduplicates accepted actions against retries across SQLite and ring", async () => {
  const req1 = new Request("http://localhost/api/test", { headers: { "x-request-id": "req_first_0001" } });
  const req2 = new Request("http://localhost/api/test", { headers: { "x-request-id": "req_retry_0002" } });
  const first = await recordEvent(
    req1,
    "handoff_completed",
    { channel: "checkout", outcome: "created", durationMs: 42 },
    { project: "stub-dedup-1", idempotencyKey: "idem-checkout-0001" },
  );
  const retry = await recordEvent(
    req2,
    "handoff_completed",
    { channel: "checkout", outcome: "created", durationMs: 42 },
    { project: "stub-dedup-1", idempotencyKey: "idem-checkout-0001" },
  );
  assert.deepEqual(first, { recorded: true, deduplicated: false });
  assert.deepEqual(retry, { recorded: false, deduplicated: true });

  const stored = await storage.listEvents({ projectRef: events.refOf("stub-dedup-1"), limit: 50 });
  assert.equal(stored.filter((e) => e.type === "handoff_completed").length, 1);
  assert.equal(stored[0].requestId, "req_first_0001");

  const ringKey = events.sanitizeDedupKey("idem-ring-0001", { projectRef: events.refOf("stub-ring"), type: "artifact_downloaded" });
  const ringEv = events.sanitizeEvent({
    type: "artifact_downloaded",
    projectRef: events.refOf("stub-ring"),
    fields: { side: "front", context: "editor", method: "download", durationMs: 30 },
  });
  assert.equal(events.pushRing(ringEv, undefined, ringKey), true);
  assert.equal(events.pushRing(ringEv, undefined, ringKey), false);
});

test("transient storage fallback to ring deduplicates against subsequent SQLite recovery and GET merge", async () => {
  const now = Date.now();
  const user = await storage.findOrCreateAccount("obs-recover@example.test", now);
  const tok = "tok_obs_rec_0123456789abcdef01234567";
  await storage.createSession(hashToken(tok), user.id, now, now + 3_600_000);
  await storage.syncWall(user.id, [{ id: "stub-rec-1", createdAt: new Date(now).toISOString(), event: { type: "concert", title: "Recover", facts: [] }, versions: [], currentVersionId: "v1", personal: { titleFont: 0, titleColor: "#000", foilTitle: false, hiddenFields: [], friends: [] }, material: "card", finish: "matte", torn: false, wallAngle: 0, photos: [], updatedAt: now }], [], now);

  const origAppend = storage.appendEvent.bind(storage);
  try {
    // 1. Transient SQLite failure sends accepted action to the ring.
    storage.appendEvent = async () => {
      throw new Error("transient sqlite busy");
    };
    const r1 = await recordEvent(
      new Request("http://127.0.0.1:3000/api/events", { headers: { "x-request-id": "rec_req_0001" } }),
      "artifact_downloaded",
      { side: "front", context: "editor", method: "download", durationMs: 50 },
      { project: "stub-rec-1", account: user.id, idempotencyKey: "dl-rec-1" },
    );
    assert.deepEqual(r1, { recorded: true, deduplicated: false });

    // 2. SQLite recovers; retry with same idempotencyKey must deduplicate against the ring without inserting into SQLite.
    storage.appendEvent = origAppend;
    const r2 = await recordEvent(
      new Request("http://127.0.0.1:3000/api/events", { headers: { "x-request-id": "rec_req_0002" } }),
      "artifact_downloaded",
      { side: "front", context: "editor", method: "download", durationMs: 50 },
      { project: "stub-rec-1", account: user.id, idempotencyKey: "dl-rec-1" },
    );
    assert.deepEqual(r2, { recorded: false, deduplicated: true });

    // 3. Even if both ring and SQLite hold the same dedupKey, GET /api/events merge() deduplicates them cleanly.
    const dedupKey = events.sanitizeDedupKey("dl-rec-1", { tenantRef: events.refOf(user.id), projectRef: events.refOf("stub-rec-1"), type: "artifact_downloaded" });
    const evDup = events.sanitizeEvent({
      type: "artifact_downloaded",
      requestId: "rec_req_0003",
      actor: "account",
      actorRef: events.refOf(user.id),
      projectRef: events.refOf("stub-rec-1"),
      fields: { side: "front", context: "editor", method: "download", durationMs: 50 },
    });
    await origAppend(evDup, events.refOf(user.id), dedupKey);

    const getRes = await eventsRoute.GET(
      new Request("http://127.0.0.1:3000/api/events?project=stub:stub-rec-1", {
        headers: { cookie: `ts_session=${tok}` },
      }),
    );
    assert.equal(getRes.status, 200);
    const body = await getRes.json();
    const downloads = body.events.filter((e) => e.type === "artifact_downloaded");
    assert.equal(downloads.length, 1);
    assert.equal("dedupKey" in downloads[0], false);
  } finally {
    storage.appendEvent = origAppend;
  }
});

test("POST and GET /api/events deduplicate client retries, redact secrets, and enforce owner 404 parity", async () => {
  const now = Date.now();
  const userA = await storage.findOrCreateAccount("obs-a@example.test", now);
  const userB = await storage.findOrCreateAccount("obs-b@example.test", now);
  const tokA = "tok_obs_a_0123456789abcdef0123456789";
  const tokB = "tok_obs_b_0123456789abcdef0123456789";
  await storage.createSession(hashToken(tokA), userA.id, now, now + 3_600_000);
  await storage.createSession(hashToken(tokB), userB.id, now, now + 3_600_000);
  await storage.syncWall(userA.id, [{ id: "stub-own-1", createdAt: new Date(now).toISOString(), event: { type: "concert", title: "Obs Night", facts: [] }, versions: [], currentVersionId: "v1", personal: { titleFont: 0, titleColor: "#000", foilTitle: false, hiddenFields: [], friends: [] }, material: "card", finish: "matte", torn: false, wallAngle: 0, photos: [], updatedAt: now }], [], now);

  const post = (cookie, body, headers = {}) =>
    eventsRoute.POST(
      new Request("http://127.0.0.1:3000/api/events", {
        method: "POST",
        headers: { origin: "http://127.0.0.1:3000", "content-type": "application/json", cookie: `ts_session=${cookie}`, ...headers },
        body: JSON.stringify(body),
      }),
    );

  const r1 = await post(tokA, {
    type: "artifact_downloaded",
    project: "stub-own-1",
    idempotencyKey: "dl-stub-own-1-front",
    fields: { side: "front", context: "editor", method: "download", durationMs: 88, url: "https://secret.example?t=1", code: "sk_live_secret_1234567890" },
  }, { "x-request-id": "obs_req_0001" });
  const r2 = await post(tokA, {
    type: "artifact_downloaded",
    project: "stub-own-1",
    idempotencyKey: "dl-stub-own-1-front",
    fields: { side: "front", context: "editor", method: "download", durationMs: 88 },
  }, { "x-request-id": "obs_req_0002" });
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal((await r1.json()).deduplicated, false);
  assert.equal((await r2.json()).deduplicated, true);

  const getMine = await eventsRoute.GET(
    new Request("http://127.0.0.1:3000/api/events?project=stub:stub-own-1", {
      headers: { cookie: `ts_session=${tokA}` },
    }),
  );
  assert.equal(getMine.status, 200);
  const mineJson = await getMine.json();
  assert.equal(mineJson.events.length, 1);
  assert.equal(mineJson.events[0].requestId, "obs_req_0001");
  assert.equal("dedupKey" in mineJson.events[0], false);
  assert.equal(JSON.stringify(mineJson).includes("sk_live_secret"), false);

  const getForeign = await eventsRoute.GET(
    new Request("http://127.0.0.1:3000/api/events?project=stub:stub-own-1", {
      headers: { cookie: `ts_session=${tokB}`, "x-request-id": "obs_req_0001" },
    }),
  );
  const getMissing = await eventsRoute.GET(
    new Request("http://127.0.0.1:3000/api/events?project=stub:missing-1", {
      headers: { cookie: `ts_session=${tokB}` },
    }),
  );
  assert.equal(getForeign.status, 404);
  assert.equal(getMissing.status, 404);
  assert.deepEqual(await getForeign.json(), await getMissing.json());
});
