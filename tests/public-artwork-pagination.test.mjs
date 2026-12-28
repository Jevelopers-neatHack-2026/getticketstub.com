import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { loadServerModule } from "./lib/load-server.mjs";

const dir = mkdtempSync(join(tmpdir(), "public-artwork-"));
Object.assign(process.env, {
  NODE_ENV: "test",
  TICKETSTUB_RUNTIME_MODE: "demo",
  TICKETSTUB_DB: join(dir, "app.sqlite"),
  TICKETSTUB_FILES: join(dir, "files"),
  CONTEXT_SECRET: "public-artwork-test-key-at-least-32-chars",
});
const { getStorage } = await loadServerModule("src/server/index.ts");
const { GET } = await loadServerModule("src/app/api/files/[name]/route.ts");
const storage = getStorage();
const db = storage.db;
const bytes = Buffer.from("synthetic image bytes");
const name = `${createHash("sha256").update(bytes).digest("hex")}.png`;
const ref = `/api/files/${name}`;
mkdirSync(process.env.TICKETSTUB_FILES, { recursive: true });
writeFileSync(join(process.env.TICKETSTUB_FILES, name), bytes);

after(() => {
  db.close();
  delete globalThis.__ticketstubStorageV9;
  rmSync(dir, { recursive: true, force: true });
});

function stub(id, { torn = true, visible = true } = {}) {
  return JSON.stringify({
    id, torn, event: { type: "concert", title: "test", facts: [] },
    versions: visible ? [{ id: "v", art: { kind: "image", src: ref, seed: 1 } }] : [],
    currentVersionId: "v", personal: {}, privateNote: visible ? "" : ref,
  });
}
async function read() {
  return GET(new Request(`http://localhost${ref}`), { params: Promise.resolve({ name }) });
}
async function assertDelivered() {
  const response = await read();
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
}
function clear() {
  db.exec("DELETE FROM claims; DELETE FROM organizer_events; DELETE FROM shares; DELETE FROM wall_stubs; DELETE FROM accounts");
}
function account(id, isPublic) {
  db.prepare("INSERT INTO accounts (id, email, created_at, wall_public) VALUES (?, ?, 0, ?)").run(id, `${id}@example.test`, isPublic);
}

test("public wall scans past untorn and malformed rows and honors visibility and deletion", async () => {
  clear();
  account("public", 1);
  account("private", 0);
  const put = db.prepare("INSERT INTO wall_stubs (account_id, stub_id, updated_at, deleted, data) VALUES (?, ?, 0, ?, ?)");
  for (let i = 0; i < 45; i++) put.run("public", `draft-${i}`, 0, stub(`draft-${i}`, { torn: false }));
  put.run("public", "bad", 0, `{${ref}`);
  put.run("private", "private", 0, stub("private"));
  put.run("public", "deleted", 1, stub("deleted"));
  put.run("public", "eligible", 0, stub("eligible"));
  await assertDelivered();
  put.run("public", "private-field", 0, stub("private-field", { visible: false }));
  db.prepare("DELETE FROM wall_stubs WHERE stub_id = ?").run("eligible");
  assert.equal((await read()).status, 404);
  assert.equal(await storage.canReadFile(name, "public"), true);
  assert.equal(await storage.canReadFile(name, "stranger"), false);
  assert.equal(await storage.canReadFile("invalid.png", "public"), false);
});

test("share scans past private-only and malformed projections", async () => {
  clear();
  const put = db.prepare("INSERT INTO shares (token, owner_key, stub_id, data, updated_at) VALUES (?, 'owner', ?, ?, 0)");
  for (let i = 0; i < 45; i++) put.run(`s${i}`, `s${i}`, stub(`s${i}`, { visible: false }));
  put.run("bad", "bad", `{${ref}`);
  put.run("eligible", "eligible", stub("eligible"));
  await assertDelivered();
  db.prepare("DELETE FROM shares WHERE token = ?").run("eligible");
  assert.equal((await read()).status, 404);
  assert.equal(await storage.canReadFile(name, "owner"), true);
});

test("organizer scans past private-only and malformed projections and requires a claim", async () => {
  clear();
  account("organizer", 0);
  const put = db.prepare("INSERT INTO organizer_events (id, account_id, title, stub, created_at, expires_at) VALUES (?, 'organizer', 'test', ?, 0, 9999999999999)");
  const claim = db.prepare("INSERT INTO claims (token_hash, event_id, guest_name) VALUES (?, ?, 'guest')");
  for (let i = 0; i < 45; i++) {
    put.run(`e${i}`, stub(`e${i}`, { visible: false }));
    claim.run(`c${i}`, `e${i}`);
  }
  put.run("bad", `{${ref}`); claim.run("bad", "bad");
  put.run("unclaimed", stub("unclaimed"));
  put.run("eligible", stub("eligible")); claim.run("eligible", "eligible");
  await assertDelivered();
  db.prepare("DELETE FROM claims WHERE token_hash = ?").run("eligible");
  assert.equal((await read()).status, 404);
  assert.equal(await storage.canReadFile(name, "organizer"), true);
});
