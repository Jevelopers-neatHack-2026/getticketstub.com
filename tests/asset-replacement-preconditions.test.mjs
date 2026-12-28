import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { loadServerModule } from "./lib/load-server.mjs";

const dir = mkdtempSync(join(tmpdir(), "asset-preconditions-"));
const savedEnv = { ...process.env };
for (const name of Object.keys(process.env)) {
  if (/^(?:CONTEXT_|TICKETSTUB_|ADMIN_EMAILS)/.test(name)) delete process.env[name];
}
Object.assign(process.env, {
  NODE_ENV: "test", APP_URL: "https://example.test", TICKETSTUB_RUNTIME_MODE: "demo",
  TICKETSTUB_DB: join(dir, "app.sqlite"), TICKETSTUB_FILES: join(dir, "files"),
  CONTEXT_SECRET: "test-context-secret-at-least-thirty-two-characters",
});
const { getStorage } = await loadServerModule("src/server/index.ts");
const { hashToken } = await loadServerModule("src/server/crypto.ts");
const { uploadOwnerAsset } = await loadServerModule("src/server/assets.ts");
const route = await loadServerModule("src/app/api/assets/route.ts");
const storage = getStorage();
after(() => {
  storage.db.close();
  delete globalThis.__ticketstubStorageV9;
  rmSync(dir, { recursive: true, force: true });
  for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
  Object.assign(process.env, savedEnv);
});
function png(width) {
  const b = Buffer.alloc(57);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b);
  b.writeUInt32BE(13, 8); b.write("IHDR", 12); b.writeUInt32BE(width, 16); b.writeUInt32BE(800, 20);
  b[24] = 8; b[25] = 6; b.write("IDAT", 37); b.write("IEND", 49);
  return `data:image/png;base64,${b.toString("base64")}`;
}
async function account() {
  const now = Date.now();
  const acct = await storage.findOrCreateAccount(`${randomUUID()}@example.test`, now);
  const token = randomUUID();
  await storage.createSession(hashToken(token), acct.id, now, now + 3600000);
  return { cookie: `ts_session=${token}`, ctx: { actor: { kind: "account", id: acct.id }, tenant: { id: `account:${acct.id}` } } };
}
const input = (width) => ({ dataUrl: png(width), name: "art", scope: "organizer_event", ownerDeclaredRights: true });
async function post(cookie, body) {
  return route.POST(new Request("https://example.test/api/assets", { method: "POST", headers: { origin: "https://example.test", cookie, "content-type": "application/json" }, body: JSON.stringify(body) }));
}
function snapshot() {
  let files = [];
  try { files = readdirSync(join(dir, "files")).sort(); } catch (e) { if (e.code !== "ENOENT") throw e; }
  return { files, rows: storage.db.prepare("SELECT * FROM owner_assets ORDER BY owner_tenant, asset_id").all() };
}
test("replacement validates target without rows or files, and preserves ID on success", async () => {
  const a = await account();
  const b = await account();
  const created = await post(a.cookie, input(800));
  assert.equal(created.status, 201);
  const { asset } = await created.json();
  const before = snapshot();
  for (const id of ["ast_missing", "!", "", null, 12, {}, []]) {
    const response = await post(a.cookie, { ...input(900), replaceAssetId: id });
    assert.equal(response.status, typeof id === "string" ? 404 : 400);
    assert.deepEqual(snapshot(), before);
  }
  const foreign = await post(b.cookie, { ...input(900), replaceAssetId: asset.id });
  assert.equal(foreign.status, 404);
  assert.deepEqual(snapshot(), before);
  const success = await post(a.cookie, { ...input(900), replaceAssetId: asset.id });
  assert.equal(success.status, 200);
  const replacement = (await success.json()).asset;
  assert.equal(replacement.id, asset.id);
  assert.equal(replacement.version, 2);
});
test("concurrent replacement increments each time and deletion during hashing leaves no file", async () => {
  const a = await account();
  const created = await post(a.cookie, input(1000));
  const { asset } = await created.json();
  // Use the actual stored tenant to build the server context.
  const owner = storage.db.prepare("SELECT owner_tenant FROM owner_assets WHERE asset_id = ?").get(asset.id).owner_tenant;
  const ctx = { ...a.ctx, tenant: { id: owner } };
  const replacements = await Promise.all([1100, 1200].map(width => uploadOwnerAsset(ctx, { ...input(width), replaceAssetId: asset.id })));
  assert.deepEqual(replacements.map(x => x.version).sort(), [2, 3]);
  const pending = uploadOwnerAsset(ctx, { ...input(1300), replaceAssetId: asset.id });
  storage.db.prepare("DELETE FROM owner_assets WHERE owner_tenant = ? AND asset_id = ?").run(owner, asset.id);
  const before = snapshot();
  await assert.rejects(pending, e => e.status === 404);
  assert.deepEqual(snapshot(), before);
});
