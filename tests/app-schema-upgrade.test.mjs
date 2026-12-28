import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const { migrate } = await import("../src/server/migrations.ts");
const version = (db) => db.prepare("PRAGMA user_version").get().user_version;
const rows = (db, sql) => db.prepare(sql).all().map((row) => ({ ...row }));

function withDatabase(fn) {
  const dir = mkdtempSync(join(tmpdir(), "app-schema-"));
  const file = join(dir, "app.sqlite");
  try { fn(file); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("initializes a fresh database and reopens populated wall rows unchanged", () => withDatabase((file) => {
  let db = new DatabaseSync(file);
  try {
    assert.equal(version(db), 0);
    migrate(db);
    const current = version(db);
    assert.ok(current > 0);
    db.exec("INSERT INTO accounts (id, email, created_at, wall_revision) VALUES ('a', 'fixture@example.test', 1, 3)");
    db.exec(`INSERT INTO wall_stubs (account_id, stub_id, updated_at, deleted, data, incarnation, revision)
      VALUES ('a', 'live', 2, 0, '{"title":"fixture"}', 2, 3), ('a', 'deleted', 3, 1, '{}', 1, 2)`);
    const before = rows(db, "SELECT * FROM wall_stubs ORDER BY stub_id");
    db.close();
    db = new DatabaseSync(file);
    migrate(db);
    assert.equal(version(db), current);
    assert.deepEqual(rows(db, "SELECT * FROM wall_stubs ORDER BY stub_id"), before);
  } finally { db.close(); }
}));

test("rejects future and negative versions without changing data or schema", () => withDatabase((file) => {
  const db = new DatabaseSync(file);
  try {
    migrate(db);
    const current = version(db);
    db.exec("CREATE TABLE sentinel (value TEXT); INSERT INTO sentinel VALUES ('private fixture')");
    for (const unsupported of [current + 1, 2147483647, -1]) {
      db.exec(`PRAGMA user_version = ${unsupported}`);
      const schema = rows(db, "SELECT type, name, sql FROM sqlite_schema ORDER BY type, name");
      assert.throws(() => migrate(db), { message: "Unsupported application database version" });
      assert.equal(version(db), unsupported);
      assert.deepEqual(rows(db, "SELECT * FROM sentinel"), [{ value: "private fixture" }]);
      assert.deepEqual(rows(db, "SELECT type, name, sql FROM sqlite_schema ORDER BY type, name"), schema);
    }
  } finally { db.close(); }
}));

test("a failed migration rolls back its SQL and permits a clean retry", () => withDatabase((file) => {
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE login_links (sentinel TEXT); INSERT INTO login_links VALUES ('keep')");
    assert.throws(() => migrate(db), /already exists/);
    assert.equal(version(db), 0);
    assert.deepEqual(rows(db, "SELECT * FROM login_links"), [{ sentinel: "keep" }]);
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'accounts'").get(), undefined);
    db.exec("DROP TABLE login_links");
    migrate(db);
    assert.ok(version(db) > 0);
    assert.ok(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'accounts'").get());
  } finally { db.close(); }
}));
