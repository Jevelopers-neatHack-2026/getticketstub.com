import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import {
  CONTEXT_SCHEMA,
  CONTEXT_SCHEMA_V2,
  FINANCE_CAPS,
  STAFF_STEP_UP_TTL_MS,
  TOKEN_TTL_MS,
  capabilitiesFor,
  financeCapsFor,
  signContext,
  toContextV2,
  verifyWithKey,
} from "../src/server/context-token.ts";
import { verifyContext } from "../fixtures/context/verify.mjs";
import { AUDIENCE, NOW, v1Base, v2Base } from "../fixtures/context/corpus.mjs";
import { loadServerModule } from "./lib/load-server.mjs";

const savedEnv = { ...process.env };
const dir = mkdtempSync(join(tmpdir(), "ticketstub-gt08-hardening-"));
for (const k of Object.keys(process.env)) {
  if (/^(?:CONTEXT_|TICKETSTUB_|ADMIN_EMAILS|OPENAI_|ANTHROPIC_|OPENROUTER_|GEMINI_|GOOGLE_AI_|BRAVE_)/.test(k)) delete process.env[k];
}
Object.assign(process.env, {
  NODE_ENV: "test",
  TICKETSTUB_RUNTIME_MODE: "demo",
  TICKETSTUB_DB: join(dir, "app.sqlite"),
  TICKETSTUB_FILES: join(dir, "files"),
  CONTEXT_SECRET: "gt08-hardening-test-key-at-least-32-chars",
  ADMIN_EMAILS: "",
});

const { getStorage } = await loadServerModule("src/server/index.ts");
const { hashToken } = await loadServerModule("src/server/crypto.ts");
const {
  getRequestContext,
  guestTenant,
  issueContextV2,
  requireCreativeCommissioningContext,
  verifyContextTokenLive,
} = await loadServerModule("src/server/context.ts");
const { GET: GET_FILE } = await loadServerModule("src/app/api/files/[name]/route.ts");
const { POST: POST_SHARE } = await loadServerModule("src/app/api/share/route.ts");
const { POST: POST_REVOKE_SHARE } = await loadServerModule("src/app/api/share/revoke/route.ts");
const { POST: POST_WALL_SYNC } = await loadServerModule("src/app/api/wall/sync/route.ts");
const { PUT: PUT_WALL_PUBLIC } = await loadServerModule("src/app/api/wall/public/route.ts");
const { POST: POST_CREATE_EVENT } = await loadServerModule("src/app/api/organizer/events/route.ts");

const storage = getStorage();
const KEY = process.env.CONTEXT_SECRET;
const ORIGIN = "http://127.0.0.1:3000";
const PNG_HEADER = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const uniquePng = () => `data:image/png;base64,${Buffer.concat([PNG_HEADER, randomBytes(8)]).toString("base64")}`;

const stubDoc = (id, src, extra = {}) => ({
  id,
  createdAt: new Date().toISOString(),
  event: { type: "concert", title: `Stub ${id}`, facts: [] },
  versions: [{ id: `${id}-v1`, edition: "classic", art: { kind: "image", src, seed: 1, provenance: "simulated" }, createdAt: new Date().toISOString() }],
  currentVersionId: `${id}-v1`,
  personal: { titleFont: 0, titleColor: "#000000", foilTitle: false, hiddenFields: [], friends: [] },
  material: "card",
  finish: "matte",
  torn: true,
  wallAngle: 0,
  photos: [],
  updatedAt: Date.now(),
  ...extra,
});

async function makeAccount({ staff = false, createdAt = Date.now() } = {}) {
  const email = `gt08-${randomUUID()}@example.test`;
  const user = await storage.findOrCreateAccount(email, createdAt);
  const cookie = `sess-${randomUUID()}`;
  await storage.createSession(hashToken(cookie), user.id, createdAt, createdAt + 24 * 3600_000);
  if (staff) {
    const existing = (process.env.ADMIN_EMAILS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    process.env.ADMIN_EMAILS = [...existing, email].join(",");
  }
  return { ...user, cookie, cookieHeader: `ts_session=${cookie}` };
}

function apiReq(url, method, body, cookieHeader) {
  return new Request(`${ORIGIN}${url}`, {
    method,
    headers: {
      origin: ORIGIN,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(cookieHeader ? { cookie: cookieHeader } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

after(() => {
  storage.db.close();
  delete globalThis.__ticketstubStorageV9;
  rmSync(dir, { recursive: true, force: true });
  for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
  Object.assign(process.env, savedEnv);
});

test("context-token: rejects future issuedAt, excess TTL (> TOKEN_TTL_MS), inverted TTL, and non-finite now identically in both verifiers", () => {
  const sign = (c) => signContext(c, KEY, null);
  const cases = [
    ["v2 future issuedAt (+1ms)", sign(v2Base({ issuedAt: new Date(NOW + 1).toISOString(), expiresAt: new Date(NOW + TOKEN_TTL_MS).toISOString() })), NOW, "unknown"],
    ["v2 future issuedAt (+60s)", sign(v2Base({ issuedAt: new Date(NOW + 60_000).toISOString(), expiresAt: new Date(NOW + 120_000).toISOString() })), NOW, "unknown"],
    ["v2 excess TTL (TOKEN_TTL_MS + 1ms)", sign(v2Base({ issuedAt: new Date(NOW).toISOString(), expiresAt: new Date(NOW + TOKEN_TTL_MS + 1).toISOString() })), NOW, "unknown"],
    ["v2 inverted TTL (expiresAt == issuedAt)", sign(v2Base({ issuedAt: new Date(NOW).toISOString(), expiresAt: new Date(NOW).toISOString() })), NOW, "unknown"],
    ["v2 inverted TTL (expiresAt < issuedAt)", sign(v2Base({ issuedAt: new Date(NOW).toISOString(), expiresAt: new Date(NOW - 1000).toISOString() })), NOW, "unknown"],
    ["v1 future issuedAt", sign({ ...v1Base(), issuedAt: new Date(NOW + 5000).toISOString(), expiresAt: new Date(NOW + TOKEN_TTL_MS).toISOString() }), NOW, "unknown"],
    ["v1 excess TTL", sign({ ...v1Base(), issuedAt: new Date(NOW).toISOString(), expiresAt: new Date(NOW + TOKEN_TTL_MS + 60_000).toISOString() }), NOW, "unknown"],
    ["v2 non-finite now", sign(v2Base()), Number.NaN, "unknown"],
  ];
  for (const [name, token, now, want] of cases) {
    const server = verifyWithKey(token, KEY, now, undefined, { audience: AUDIENCE });
    const offline = verifyContext(token, KEY, { now, audience: AUDIENCE });
    assert.deepEqual(server, { ok: false, reason: want }, name);
    assert.deepEqual(offline, server, `${name} parity`);
  }
});

test("grant policy: unimplemented member/viewer roles hold zero grants and staff commands require step-up", () => {
  for (const role of ["member", "viewer"]) {
    assert.deepEqual(financeCapsFor("account", role, { kind: "event" }, false), []);
    assert.deepEqual(financeCapsFor("account", role, { kind: "stub" }, false), []);
    const eventCaps = capabilitiesFor("account", role, { kind: "event" }, false);
    const stubCaps = capabilitiesFor("account", role, { kind: "stub" }, false);
    assert.ok(!eventCaps.includes("event.read"), `${role} must not hold event.read`);
    assert.ok(!stubCaps.includes("stub.read"), `${role} must not hold stub.read`);
  }
  const baseStaff = financeCapsFor("account", "staff", undefined, true);
  assert.deepEqual(baseStaff, ["finance.read", "finance.export"]);
  assert.ok(!baseStaff.some((c) => c.startsWith("finance.command.")));

  const stepUpStaff = financeCapsFor("account", "staff", undefined, true, { staffStepUp: true });
  assert.deepEqual(stepUpStaff, [...FINANCE_CAPS]);

  const v1Staff = {
    schema: CONTEXT_SCHEMA,
    actor: { kind: "account", id: "acc_1" },
    tenant: { id: "acc_1" },
    role: "staff",
    capabilities: capabilitiesFor("account", "staff", undefined, true),
    membershipRevision: 1,
    revoked: false,
    environment: "development",
    mode: "sandbox",
    issuedAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + TOKEN_TTL_MS).toISOString(),
  };
  const v2WithoutStepUp = toContextV2(v1Staff, { staff: true, environment: "development", economicMode: "sandbox", evidenceMode: "synthetic", audience: AUDIENCE });
  assert.ok(!v2WithoutStepUp.capabilities.some((c) => c.startsWith("finance.command.")));
  const v2WithStepUp = toContextV2(v1Staff, { staff: true, staffStepUp: true, environment: "development", economicMode: "sandbox", evidenceMode: "synthetic", audience: AUDIENCE });
  assert.ok(FINANCE_CAPS.every((c) => v2WithStepUp.capabilities.includes(c)));
});

test("live verification: rejects unimplemented member/viewer tokens, stale staff step-up commands, and checks guest project ownership", async () => {
  const captain = await makeAccount();
  const evtId = `evt-${randomUUID()}`;
  await storage.createEvent(captain.id, { id: evtId, title: "Ev", stub: stubDoc(`s-${randomUUID()}`, uniquePng()), expiresAt: Date.now() + 3600_000 }, [], Date.now());
  const now = Date.now();
  const sRow = await storage.getSessionState(hashToken(captain.cookie), now);
  assert.ok(sRow);

  // Even for the real captain, a /2 token claiming member or viewer role fails live verification.
  for (const role of ["member", "viewer"]) {
    const forgedRoleCtx = {
      schema: CONTEXT_SCHEMA_V2,
      issuer: "getticketstub.com",
      audience: AUDIENCE,
      actor: { kind: "account", id: `account:${captain.id}` },
      tenant: { id: `account:${captain.id}` },
      project: { kind: "event", id: evtId, ref: `event:${evtId}` },
      role,
      capabilities: ["event.read", "finance.read"],
      membershipRevision: sRow.account.membershipRevision,
      revoked: false,
      environment: "development",
      economicMode: "none",
      evidenceMode: "synthetic",
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + TOKEN_TTL_MS).toISOString(),
    };
    const tok = signContext(forgedRoleCtx, KEY, sRow.sessionRef);
    const verified = await verifyContextTokenLive(tok, now, { audience: AUDIENCE });
    assert.deepEqual(verified, { ok: false, reason: "revoked" }, `live verify must reject ${role} role`);
  }

  // Staff session older than STAFF_STEP_UP_TTL_MS does not get finance.command.*, and commissioning refuses it.
  const staleTime = Date.now() - STAFF_STEP_UP_TTL_MS - 10_000;
  const staleStaff = await makeAccount({ staff: true, createdAt: staleTime });
  const stubId = `st-${randomUUID()}`;
  await storage.syncWall(staleStaff.id, [stubDoc(stubId, uniquePng())], [], staleTime);
  const req = new Request(`${ORIGIN}/api/creative`, { headers: { cookie: staleStaff.cookieHeader } });
  const platform = await getRequestContext(req);
  const scoped = await getRequestContext(req, { kind: "stub", id: stubId });
  const v2Stale = issueContextV2(platform).context;
  assert.ok(v2Stale.capabilities.includes("finance.read"));
  assert.ok(!v2Stale.capabilities.some((c) => c.startsWith("finance.command.")));

  const savedKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "sk-test-commissioning-check";
  try {
    assert.throws(() => requireCreativeCommissioningContext(platform, scoped), { status: 403 });
  } finally {
    if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = savedKey;
  }

  // Freshly minted command token whose underlying session aged past STAFF_STEP_UP_TTL_MS is refused live.
  const freshStaff = await makeAccount({ staff: true, createdAt: Date.now() });
  const freshReq = new Request(`${ORIGIN}/api/context`, { headers: { cookie: freshStaff.cookieHeader } });
  const freshCtx = await getRequestContext(freshReq);
  const freshIssued = issueContextV2(freshCtx);
  assert.ok(freshIssued.context.capabilities.includes("finance.command.reservation"));
  assert.equal((await verifyContextTokenLive(freshIssued.token, Date.now(), { audience: AUDIENCE })).ok, true);
  assert.deepEqual(
    await verifyContextTokenLive(freshIssued.token, Date.now(), { audience: AUDIENCE }),
    { ok: true, ctx: freshIssued.context },
  );
  // Age the session row in SQLite past STAFF_STEP_UP_TTL_MS without deleting the session.
  storage.db.prepare("UPDATE sessions SET created_at = ? WHERE account_id = ?").run(Date.now() - STAFF_STEP_UP_TTL_MS - 1000, freshStaff.id);
  const afterAge = await verifyContextTokenLive(freshIssued.token, Date.now(), { audience: AUDIENCE });
  assert.deepEqual(afterAge, { ok: false, reason: "revoked" });

  // Guest /2 project membership recheck: valid while shared, revoked once share stops, denied on event.
  const deviceId = "guest_device_tok_00001";
  const tenantId = guestTenant(deviceId);
  const gStubId = `gs-${randomUUID()}`;
  await storage.upsertShare(tenantId, stubDoc(gStubId, uniquePng()), "sharetok1234", Date.now());
  const gReq = new Request(`${ORIGIN}/api/context?v=2&project=stub:${gStubId}`, { headers: { cookie: `ts_device=${deviceId}` } });
  const gCtx = await getRequestContext(gReq, { kind: "stub", id: gStubId });
  const gIssued = issueContextV2(gCtx);
  assert.equal((await verifyContextTokenLive(gIssued.token, Date.now(), { audience: AUDIENCE })).ok, true);
  await storage.revokeShare(tenantId, gStubId);
  assert.deepEqual(await verifyContextTokenLive(gIssued.token, Date.now(), { audience: AUDIENCE }), { ok: false, reason: "revoked" });

  const gEventToken = signContext({
    schema: CONTEXT_SCHEMA_V2,
    issuer: "getticketstub.com",
    audience: AUDIENCE,
    actor: { kind: "guest", id: tenantId },
    tenant: { id: tenantId },
    project: { kind: "event", id: evtId, ref: `event:${evtId}` },
    role: "owner",
    capabilities: ["stub.draft"],
    membershipRevision: 0,
    revoked: false,
    environment: "development",
    economicMode: "none",
    evidenceMode: "synthetic",
    issuedAt: new Date(Date.now()).toISOString(),
    expiresAt: new Date(Date.now() + TOKEN_TTL_MS).toISOString(),
  }, KEY, null);
  assert.deepEqual(await verifyContextTokenLive(gEventToken, Date.now(), { audience: AUDIENCE }), { ok: false, reason: "revoked" });
});

test("/api/files/[name]: private-by-default wall access, revoked-share denial, orphan unlink, public-wall torn vs untorn isolation, and claim preview", async () => {
  const readFileRoute = (name, cookieHeader) =>
    GET_FILE(apiReq(`/api/files/${name}`, "GET", undefined, cookieHeader), { params: Promise.resolve({ name }) });

  const owner = await makeAccount();
  const stranger = await makeAccount();

  // 1. Private wall stub art: only owner reads it; stranger/anonymous get 404.
  const wallStubId = `wall-${randomUUID()}`;
  const syncRes = await POST_WALL_SYNC(apiReq("/api/wall/sync", "POST", { stubs: [stubDoc(wallStubId, uniquePng())], deleted: [] }, owner.cookieHeader));
  assert.equal(syncRes.status, 200);
  const syncedStub = (await syncRes.json()).stubs[0];
  const wallFileName = /^\/api\/files\/(.+)$/.exec(syncedStub.versions[0].art.src)[1];

  assert.equal((await readFileRoute(wallFileName, undefined)).status, 404);
  assert.equal((await readFileRoute(wallFileName, stranger.cookieHeader)).status, 404);
  const ownerRes = await readFileRoute(wallFileName, owner.cookieHeader);
  assert.equal(ownerRes.status, 200);
  assert.equal(ownerRes.headers.get("cache-control"), "private, no-store");
  assert.equal(ownerRes.headers.get("x-content-type-options"), "nosniff");

  // 2. Sharing that same wall stub temporarily exposes the file; revoking denies anonymous access while retaining owner access.
  const shareWallRes = await POST_SHARE(apiReq("/api/share", "POST", { stub: syncedStub }, owner.cookieHeader));
  assert.equal(shareWallRes.status, 200);
  assert.equal((await readFileRoute(wallFileName, undefined)).status, 200);
  const revokeWallRes = await POST_REVOKE_SHARE(apiReq("/api/share/revoke", "POST", { stubId: wallStubId }, owner.cookieHeader));
  assert.equal(revokeWallRes.status, 200);
  assert.equal((await readFileRoute(wallFileName, undefined)).status, 404);
  assert.equal((await readFileRoute(wallFileName, stranger.cookieHeader)).status, 404);
  assert.equal((await readFileRoute(wallFileName, owner.cookieHeader)).status, 200);
  assert.equal(existsSync(join(process.env.TICKETSTUB_FILES, wallFileName)), true);

  // 3. Guest share-only file: active share readable, revoke denies everyone and unlinks orphaned disk file.
  const guestCookie = "ts_device=guest_device_files_01";
  const gStubId = `guest-sh-${randomUUID()}`;
  const gShareRes = await POST_SHARE(apiReq("/api/share", "POST", { stub: stubDoc(gStubId, uniquePng()) }, guestCookie));
  assert.equal(gShareRes.status, 200);
  const gToken = (await gShareRes.json()).token;
  const gStub = await storage.getShare(gToken);
  const gFileName = /^\/api\/files\/(.+)$/.exec(gStub.versions[0].art.src)[1];
  assert.equal(existsSync(join(process.env.TICKETSTUB_FILES, gFileName)), true);
  assert.equal((await readFileRoute(gFileName, undefined)).status, 200);

  const gRevoke = await POST_REVOKE_SHARE(apiReq("/api/share/revoke", "POST", { stubId: gStubId }, guestCookie));
  assert.equal(gRevoke.status, 200);
  assert.equal((await readFileRoute(gFileName, undefined)).status, 404);
  assert.equal((await readFileRoute(gFileName, guestCookie)).status, 404);
  assert.equal(existsSync(join(process.env.TICKETSTUB_FILES, gFileName)), false);

  // 4. Public wall: torn stub is readable while public; untorn draft on same account remains 404 to anonymous.
  const untornId = `untorn-${randomUUID()}`;
  const untornRes = await POST_WALL_SYNC(apiReq("/api/wall/sync", "POST", { stubs: [stubDoc(untornId, uniquePng(), { torn: false })], deleted: [] }, owner.cookieHeader));
  const untornFileName = /^\/api\/files\/(.+)$/.exec((await untornRes.json()).stubs.find((s) => s.id === untornId).versions[0].art.src)[1];
  assert.equal((await PUT_WALL_PUBLIC(apiReq("/api/wall/public", "PUT", { isPublic: true }, owner.cookieHeader))).status, 200);
  assert.equal((await readFileRoute(wallFileName, undefined)).status, 200);
  assert.equal((await readFileRoute(untornFileName, undefined)).status, 404);
  assert.equal((await PUT_WALL_PUBLIC(apiReq("/api/wall/public", "PUT", { isPublic: false }, owner.cookieHeader))).status, 200);
  assert.equal((await readFileRoute(wallFileName, undefined)).status, 404);

  // 5. Organizer event claim preview art stays readable; tombstoned wall stub stays 404.
  const evRes = await POST_CREATE_EVENT(apiReq("/api/organizer/events", "POST", {
    expectedAccountId: owner.id,
    title: "Org art",
    stub: stubDoc(`ev-${randomUUID()}`, uniquePng()),
    guests: [{ name: "Sam" }],
  }, owner.cookieHeader));
  assert.equal(evRes.status, 200);
  const evData = await evRes.json();
  const claimView = await storage.getClaim(hashToken(evData.claims[0].token));
  const evFileName = /^\/api\/files\/(.+)$/.exec(claimView.stub.versions[0].art.src)[1];
  assert.equal((await readFileRoute(evFileName, undefined)).status, 200);

  await POST_WALL_SYNC(apiReq("/api/wall/sync", "POST", { stubs: [], deleted: [untornId] }, owner.cookieHeader));
  assert.equal((await readFileRoute(untornFileName, owner.cookieHeader)).status, 404);
});


test("organizer publication rejects a changed or missing expected account", async () => {
  const owner = await makeAccount();
  const other = await makeAccount();
  const body = { title: "Guest list", stub: stubDoc(`guard-${randomUUID()}`, uniquePng()), guests: [{ name: "Guest" }] };
  for (const expectedAccountId of [owner.id, undefined]) {
    const res = await POST_CREATE_EVENT(apiReq("/api/organizer/events", "POST", { ...body, expectedAccountId }, other.cookieHeader));
    assert.equal(res.status, expectedAccountId ? 409 : 400);
  }
  const ok = await POST_CREATE_EVENT(apiReq("/api/organizer/events", "POST", { ...body, expectedAccountId: owner.id }, owner.cookieHeader));
  assert.equal(ok.status, 200);
});

test("event creation describes the required account and validates guests after confirmation", async () => {
  const owner = await makeAccount();
  const post = (body) => POST_CREATE_EVENT(apiReq("/api/organizer/events", "POST", body, owner.cookieHeader));
  const malformed = await post([]);
  assert.equal(malformed.status, 400);
  assert.match((await malformed.json()).error.message, /expectedAccountId/);
  const empty = await post({ expectedAccountId: owner.id, title: "Empty", stub: stubDoc(`empty-${randomUUID()}`, uniquePng()), guests: [] });
  assert.equal(empty.status, 400);
  assert.equal((await empty.json()).error.message, "Add between 1 and 500 guests.");
});
