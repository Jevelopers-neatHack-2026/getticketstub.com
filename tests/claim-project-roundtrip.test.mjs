import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadServerModule } from "./lib/load-server.mjs";

const savedEnv = { ...process.env };
const dir = mkdtempSync(join(tmpdir(), "claim-roundtrip-"));
Object.assign(process.env, {
  NODE_ENV: "test", TICKETSTUB_RUNTIME_MODE: "demo",
  TICKETSTUB_DB: join(dir, "db.sqlite"), TICKETSTUB_FILES: join(dir, "files"),
  CONTEXT_SECRET: "synthetic-claim-test-secret-32-characters",
});
const { getStorage } = await loadServerModule("src/server/index.ts");
const { hashToken } = await loadServerModule("src/server/crypto.ts");
const { readStub } = await loadServerModule("src/server/validate.ts");
const { GET, POST } = await loadServerModule("src/app/api/claim/[token]/route.ts");
const storage = getStorage();
const origin = "http://127.0.0.1:3000";
const now = Date.now();
const account = await storage.findOrCreateAccount("guest@example.test", now);
const other = await storage.findOrCreateAccount("other@example.test", now);
for (const [token, user] of [["session-guest", account], ["session-other", other]]) {
  await storage.createSession(hashToken(token), user.id, now, now + 3600000);
}
function req(token, method, session, requestOrigin = origin) {
  return new Request(`${origin}/api/claim/${token}`, { method, headers: { origin: requestOrigin, ...(session ? { cookie: `ts_session=${session}` } : {}) } });
}
const ctx = (token) => ({ params: Promise.resolve({ token }) });
const stub = (id, setId) => ({
  id, createdAt: new Date(now).toISOString(),
  event: { type: "concert", title: "Synthetic event", facts: [], seat: "organizer seat" },
  versions: [{ id: "design-1", edition: "classic", art: { kind: "image", src: "", seed: 1, provenance: "simulated" }, createdAt: new Date(now).toISOString() }],
  currentVersionId: "design-1",
  personal: { titleFont: 0, titleColor: "#000000", foilTitle: false, hiddenFields: [], note: "private note", friends: [{ name: "Private friend", claimed: false }] },
  material: "card", finish: "matte", torn: false, wallAngle: 0,
  photos: [{ src: "private photo" }], updatedAt: now, ...(setId ? { setId } : {}),
});
after(() => {
  storage.db.close();
  delete globalThis.__ticketstubStorageV9;
  rmSync(dir, { recursive: true, force: true });
  for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
  Object.assign(process.env, savedEnv);
});

test("claim preview and initial wall project share privacy, bounded IDs and replay guest edits", async () => {
  const longId = "a".repeat(128);
  const original = stub(longId, "set-original");
  const tokens = ["claim-token-one", "claim-token-two"];
  await storage.createEvent(other.id, { id: "event-long", title: "Event", stub: original, expiresAt: now + 3600000 }, tokens.map((token, i) => ({ tokenHash: hashToken(token), guestName: `Guest ${i}`, seat: `Seat ${i}` })), now);
  const preview = await GET(req(tokens[0], "GET"), ctx(tokens[0]));
  assert.equal(preview.status, 200);
  const projected = (await preview.json()).stub;
  assert.equal(projected.personal.note, undefined);
  assert.deepEqual(projected.personal.friends, []);
  assert.deepEqual(projected.photos, []);

  assert.equal((await POST(req(tokens[0], "POST"), ctx(tokens[0]))).status, 401);
  assert.equal((await POST(req(tokens[0], "POST", "session-guest", "https://foreign.example"), ctx(tokens[0]))).status, 403);
  assert.equal((await storage.getClaim(hashToken(tokens[0]))).claimedBy, null);

  const claimed = [];
  for (const [i, token] of tokens.entries()) {
    const res = await POST(req(token, "POST", "session-guest"), ctx(token));
    assert.equal(res.status, 200);
    const result = (await res.json()).stub;
    assert.equal(result.id, `${longId.slice(0, 116)}-g${hashToken(token).slice(0, 10)}`);
    assert.equal(result.id.length, 128);
    assert.equal(result.personal.guestName, `Guest ${i}`);
    assert.equal(result.event.seat, `Seat ${i}`);
    assert.equal(result.currentVersionId, "design-1");
    assert.equal(result.setId, "set-original");
    assert.equal(result.torn, true);
    assert.equal(result.personal.note, undefined);
    assert.deepEqual(result.personal.friends, []);
    assert.deepEqual(result.photos, []);
    assert.deepEqual(await storage.getWallStub(account.id, result.id), result);
    assert.equal(readStub(result, Date.now()).id, result.id);
    claimed.push(result);
  }
  assert.notEqual(claimed[0].id, claimed[1].id);
  assert.equal((await POST(req(tokens[0], "POST", "session-other"), ctx(tokens[0]))).status, 409);
  assert.equal(await storage.getWallStub(other.id, claimed[0].id), null);
  const edited = { ...claimed[0], personal: { ...claimed[0].personal, note: "guest edit" }, updatedAt: Date.now() + 1000 };
  await storage.syncWall(account.id, [edited], [], Date.now() + 1000);
  const replay = await POST(req(tokens[0], "POST", "session-guest"), ctx(tokens[0]));
  assert.deepEqual((await replay.json()).stub, edited);
  assert.deepEqual((await storage.getClaim(hashToken(tokens[0]))).stub, original);

  const shortToken = "short-claim-token";
  await storage.createEvent(other.id, { id: "event-short", title: "Event", stub: stub("short-id"), expiresAt: now + 3600000 }, [{ tokenHash: hashToken(shortToken), guestName: "Guest" }], now);
  const shortRes = await POST(req(shortToken, "POST", "session-guest"), ctx(shortToken));
  assert.equal(shortRes.status, 200);
  const short = (await shortRes.json()).stub;
  assert.equal(short.id, `short-id-g${hashToken(shortToken).slice(0, 10)}`);
  assert.equal(short.setId, "event-short");
  assert.equal(readStub(short, Date.now()).id, short.id);
});
