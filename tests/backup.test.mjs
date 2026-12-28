import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import "./backup-hooks.mjs";

const dir = mkdtempSync(join(tmpdir(), "ticketstub-backup-test-"));
process.env.TICKETSTUB_DB = join(dir, "ticketstub.sqlite");
process.env.TICKETSTUB_FILES = join(dir, "files");
const { createBackup, listBackups, backupsDir, withBackupLock, BackupBusy, backupDue, runScheduledBackup, DOWNLOAD_LIMIT_BYTES } = await import("../src/server/backup.ts");
const { backupEveryDays } = await import("../src/server/backup-schedule.ts");
const backupRoute = await import("../src/app/api/admin/backup/route.ts");

const sha = (b) => createHash("sha256").update(b).digest("hex");
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");

test("a backup holds rows still in the WAL, and the art they point at, byte for byte", () => {
  mkdirSync(process.env.TICKETSTUB_FILES, { recursive: true });
  const art = `${sha(PNG)}.png`;
  writeFileSync(join(process.env.TICKETSTUB_FILES, art), PNG);

  // The app's connection stays open with checkpoints off, so the main file lags the WAL, as on the host.
  const app = new DatabaseSync(process.env.TICKETSTUB_DB);
  app.exec("PRAGMA journal_mode = WAL");
  app.exec("PRAGMA wal_autocheckpoint = 0");
  app.exec("CREATE TABLE stubs (id TEXT PRIMARY KEY, json TEXT)");
  const put = app.prepare("INSERT INTO stubs VALUES (?, ?)");
  for (let i = 0; i < 50; i++) put.run(`synthetic_${i}`, JSON.stringify({ art: i === 7 ? `/api/files/${art}` : null, pad: "x".repeat(2000) }));
  assert.ok(statSync(`${process.env.TICKETSTUB_DB}-wal`).size > statSync(process.env.TICKETSTUB_DB).size, "the rows are in the WAL");

  const m = createBackup({ dbFile: process.env.TICKETSTUB_DB, filesDir: process.env.TICKETSTUB_FILES });
  assert.equal(m.ok, true);
  assert.equal(m.database.integrity, "ok");
  assert.equal(m.database.tables.stubs, 50);
  assert.deepEqual(m.missing, []);
  assert.deepEqual(m.files, [{ name: art, bytes: PNG.length, sha256: sha(PNG) }]);

  const out = join(backupsDir(process.env.TICKETSTUB_DB), m.id);
  const copy = new DatabaseSync(join(out, "ticketstub.sqlite"));
  assert.equal(copy.prepare("SELECT json FROM stubs WHERE id = 'synthetic_7'").get().json.includes(art), true);
  copy.close();
  assert.equal(sha(readFileSync(join(out, "ticketstub.sqlite"))), m.database.sha256);
  assert.deepEqual(readFileSync(join(out, "files", art)), PNG);
  assert.deepEqual(JSON.parse(readFileSync(join(out, "manifest.json"), "utf8")), m);
  assert.deepEqual(readdirSync(backupsDir(process.env.TICKETSTUB_DB)).filter((n) => n.endsWith(".partial")), []);
  app.close();
});

test("art the snapshot references but the disk lacks makes the backup not ok", () => {
  const app = new DatabaseSync(process.env.TICKETSTUB_DB);
  app.prepare("INSERT INTO stubs VALUES (?, ?)").run("synthetic_lost", JSON.stringify({ art: `/api/files/${"0".repeat(64)}.png` }));
  const m = createBackup({ dbFile: process.env.TICKETSTUB_DB, filesDir: process.env.TICKETSTUB_FILES });
  app.close();
  assert.equal(m.ok, false);
  assert.deepEqual(m.missing, [`${"0".repeat(64)}.png`]);
  assert.equal(listBackups(process.env.TICKETSTUB_DB).length, 2);
});

test("the route is a 404 for anyone who is not staff", async () => {
  const headers = { origin: "http://localhost", host: "localhost" };
  const post = await backupRoute.POST(new Request("http://localhost/api/admin/backup", { method: "POST", headers }));
  assert.equal(post.status, 404);
  const get = await backupRoute.GET(new Request("http://localhost/api/admin/backup", { headers }));
  assert.equal(get.status, 404);
  const foreign = await backupRoute.POST(new Request("http://localhost/api/admin/backup", { method: "POST", headers: { ...headers, origin: "https://evil.example" } }));
  assert.equal(foreign.status, 403);
});

const DAY = 24 * 60 * 60_000;

test("a scheduled backup runs only when the newest is a week old", () => {
  const db = process.env.TICKETSTUB_DB;
  const newest = Date.parse(listBackups(db)[0].createdAt);
  assert.equal(backupDue(db, newest + 6 * DAY, 7 * DAY), false);
  assert.equal(runScheduledBackup({ dbFile: db, filesDir: process.env.TICKETSTUB_FILES, everyMs: 7 * DAY, now: new Date(newest + 6 * DAY) }), null);
  const before = listBackups(db).length;
  const m = runScheduledBackup({ dbFile: db, filesDir: process.env.TICKETSTUB_FILES, everyMs: 7 * DAY, now: new Date(newest + 7 * DAY) });
  assert.ok(m && m.database.integrity === "ok");
  assert.equal(listBackups(db).length, before + 1);
  assert.equal(backupDue(db, newest + 8 * DAY, 7 * DAY), false, "the clock restarts from the new backup");
});

test("the lock keeps two backups apart, and a stale lock is taken over", () => {
  const db = process.env.TICKETSTUB_DB;
  assert.throws(() => withBackupLock(db, () => withBackupLock(db, () => 1)), BackupBusy);
  assert.equal(existsSync(join(backupsDir(db), ".lock")), false, "released after an error");
  writeFileSync(join(backupsDir(db), ".lock"), "999999 old");
  const old = new Date(Date.now() - 31 * 60_000);
  utimesSync(join(backupsDir(db), ".lock"), old, old);
  assert.equal(withBackupLock(db, () => "ran"), "ran");
});

test("TICKETSTUB_BACKUP_EVERY_DAYS: default 7, 0 or off disables", () => {
  const was = process.env.TICKETSTUB_BACKUP_EVERY_DAYS;
  for (const [v, want] of [[undefined, 7], ["", 7], ["3", 3], ["0", 0], ["off", 0], ["nope", 7]]) {
    if (v === undefined) delete process.env.TICKETSTUB_BACKUP_EVERY_DAYS;
    else process.env.TICKETSTUB_BACKUP_EVERY_DAYS = v;
    assert.equal(backupEveryDays(), want, String(v));
  }
  if (was === undefined) delete process.env.TICKETSTUB_BACKUP_EVERY_DAYS;
  else process.env.TICKETSTUB_BACKUP_EVERY_DAYS = was;
});

test("listing isolates broken entries and validates completed manifests", (t) => {
  const root = mkdtempSync(join(tmpdir(), "backup-list-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbFile = join(root, "db.sqlite");
  const db = new DatabaseSync(dbFile);
  db.exec("CREATE TABLE items (id INTEGER)");
  db.close();
  const filesDir = join(root, "art");
  const older = createBackup({ dbFile, filesDir, now: new Date("2026-01-01T00:00:00.000Z") });
  const newer = createBackup({ dbFile, filesDir, now: new Date("2026-01-02T00:00:00.000Z") });
  newer.ok = false;
  writeFileSync(join(backupsDir(dbFile), newer.id, "manifest.json"), JSON.stringify(newer));
  const put = (id, value) => {
    const folder = join(backupsDir(dbFile), id);
    mkdirSync(folder);
    if (value !== undefined) writeFileSync(join(folder, "manifest.json"), typeof value === "string" ? value : JSON.stringify(value));
  };
  put("unfinished.partial", older);
  put("missing", undefined);
  put("malformed", "{");
  put("null", "null");
  put("array", []);
  const mutations = [
    (m) => { delete m.createdAt; },
    (m) => { m.createdAt = "not a date"; },
    (m) => { m.createdAt = "2026-02-30T00:00:00.000Z"; },
    (m) => { m.createdAt = "2026-01-02T00:00:00Z"; },
    (m) => { m.schema = "other"; },
    (m) => { m.id = "different"; },
    (m) => { m.ok = "false"; },
    (m) => { m.downloadable = null; },
    (m) => { delete m.database; },
    (m) => { m.database.sha256 = "bad"; },
    (m) => { m.database.tables = []; },
    (m) => { m.files = [null]; },
    (m) => { m.missing = [1]; },
  ];
  mutations.forEach((mutate, index) => {
    const id = `20260101T000000Z-${index.toString(16).padStart(6, "0")}`;
    const m = structuredClone(older);
    m.id = id;
    mutate(m);
    put(id, m);
  });
  symlinkSync(join(root, "absent"), join(backupsDir(dbFile), "dangling"));
  mkdirSync(join(backupsDir(dbFile), "unreadable-manifest"));
  mkdirSync(join(backupsDir(dbFile), "unreadable-manifest", "manifest.json"));
  assert.deepEqual(listBackups(dbFile), [newer, older].map(({ id, createdAt, ok, downloadable }) => ({ id, createdAt, ok, downloadable })));
  assert.equal(backupDue(dbFile, Date.parse(newer.createdAt) + 6 * DAY, 7 * DAY), false);
  const scheduled = runScheduledBackup({ dbFile, filesDir, everyMs: 7 * DAY, now: new Date(Date.parse(newer.createdAt) + 7 * DAY) });
  assert.ok(scheduled);
  assert.equal(listBackups(dbFile)[0].id, scheduled.id);
});

test("listing skips symlinked folders and manifests even with valid contents", (t) => {
  const root = mkdtempSync(join(tmpdir(), "backup-links-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbFile = join(root, "db.sqlite");
  const backup = createBackup({ dbFile, filesDir: join(root, "art") });
  const folder = join(backupsDir(dbFile), backup.id);
  const manifest = join(folder, "manifest.json");
  const outside = join(root, "outside");
  renameSync(folder, outside);
  symlinkSync(outside, folder, "dir");
  assert.deepEqual(listBackups(dbFile), []);
  rmSync(folder);
  mkdirSync(folder);
  symlinkSync(join(outside, "manifest.json"), manifest);
  assert.deepEqual(listBackups(dbFile), []);
});

test("a pipe manifest cannot block an overdue snapshot", { skip: process.platform === "win32" }, (t) => {
  const root = mkdtempSync(join(tmpdir(), "backup-pipe-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbFile = join(root, "db.sqlite");
  const filesDir = join(root, "art");
  const older = createBackup({ dbFile, filesDir, now: new Date("2026-01-01T00:00:00Z") });
  const folder = join(backupsDir(dbFile), "20260102T000000Z-abcdef");
  mkdirSync(folder);
  symlinkSync(join(root, "absent"), join(backupsDir(dbFile), "dangling"));
  execFileSync("mkfifo", [join(folder, "manifest.json")]);

  // Keep every listing in the child so a blocking open cannot hang the test runner.
  execFileSync(process.execPath, ["--import", "./backup-hooks.mjs", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { listBackups, runScheduledBackup } from "../src/server/backup.ts";
    const [dbFile, filesDir, olderId] = process.argv.slice(1);
    const now = new Date("2026-01-09T00:00:00Z");
    const scheduled = runScheduledBackup({ dbFile, filesDir, now, everyMs: 7 * ${DAY} });
    assert.equal(scheduled.createdAt, now.toISOString());
    assert.deepEqual(listBackups(dbFile).map(m => m.id), [scheduled.id, olderId]);
  `, dbFile, filesDir, older.id], { cwd: new URL(".", import.meta.url), timeout: 10000, killSignal: "SIGKILL" });
});

test("inconsistent timestamps and art digests do not delay scheduled backups", (t) => {
  const root = mkdtempSync(join(tmpdir(), "backup-consistency-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbFile = join(root, "db.sqlite");
  const db = new DatabaseSync(dbFile);
  db.exec("CREATE TABLE items (id INTEGER)");
  db.close();
  const filesDir = join(root, "art");
  mkdirSync(filesDir);
  writeFileSync(join(filesDir, `${sha(PNG)}.png`), PNG);
  const older = createBackup({ dbFile, filesDir, now: new Date("2026-01-01T00:00:00.123Z") });
  const future = createBackup({ dbFile, filesDir, now: new Date("2026-01-02T00:00:00.000Z") });
  future.createdAt = "2096-01-02T00:00:00.000Z";
  writeFileSync(join(backupsDir(dbFile), future.id, "manifest.json"), JSON.stringify(future));
  assert.deepEqual(listBackups(dbFile).map((m) => m.id), [older.id]);
  assert.equal(backupDue(dbFile, Date.parse(older.createdAt) + 7 * DAY, 7 * DAY), true);

  future.createdAt = "2026-01-02T00:00:00.000Z";
  future.files[0].sha256 = `${future.files[0].sha256[0] === "0" ? "1" : "0"}${future.files[0].sha256.slice(1)}`;
  writeFileSync(join(backupsDir(dbFile), future.id, "manifest.json"), JSON.stringify(future));
  assert.deepEqual(listBackups(dbFile).map((m) => m.id), [older.id]);
  const now = new Date(Date.parse(older.createdAt) + 7 * DAY);
  assert.equal(backupDue(dbFile, now.getTime(), 7 * DAY), true);
  assert.ok(runScheduledBackup({ dbFile, filesDir, everyMs: 7 * DAY, now }));
});

test("backup ids require the writer's lowercase six-digit hex suffix", (t) => {
  const root = mkdtempSync(join(tmpdir(), "backup-id-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbFile = join(root, "db.sqlite");
  const db = new DatabaseSync(dbFile);
  db.exec("CREATE TABLE items (id INTEGER)");
  db.close();
  const backup = createBackup({ dbFile, filesDir: join(root, "art"), now: new Date("2026-01-01T00:00:00.123Z") });
  for (const suffix of ["abcde", "abcdef0", "ABCDEF", "ghijkl"]) {
    const id = `20260101T000000Z-${suffix}`;
    mkdirSync(join(backupsDir(dbFile), id));
    writeFileSync(join(backupsDir(dbFile), id, "manifest.json"), JSON.stringify({ ...backup, id }));
  }
  assert.deepEqual(listBackups(dbFile).map((m) => m.id), [backup.id]);
});

test("invalid manifest fields cannot hide a due scheduled backup", async (t) => {
  const cases = [
    ["conflicting file sizes", (m) => { m.files.push({ ...m.files[0], bytes: m.files[0].bytes + 1 }); }],
    ["duplicate file", (m) => { m.files.push(m.files[0]); }],
    ["copied and missing", (m) => { m.ok = false; m.missing = [m.files[0].name]; }],
    ["duplicate missing art", (m) => { m.ok = false; m.missing = Array(2).fill(`${"0".repeat(64)}.png`); }],
    ["missing art", (m) => { m.missing = [`${"0".repeat(64)}.png`]; }],
    ["bad integrity", (m) => { m.database.integrity = "corrupt"; }],
    ...[0, 1, 513].map((bytes) => [`invalid database size ${bytes}`, (m) => { m.database.bytes = bytes; }]),
    ["database with empty digest", (m) => { m.database.sha256 = sha(Buffer.alloc(0)); }],
    ["zero-byte art with PNG digest", (m) => { m.files[0].bytes = 0; }],
    ["nonempty art with empty digest", (m) => {
      m.files[0].sha256 = sha(Buffer.alloc(0));
      m.files[0].name = `${m.files[0].sha256}.png`;
    }],
    ...[DOWNLOAD_LIMIT_BYTES, DOWNLOAD_LIMIT_BYTES + 1].flatMap((bytes) => [
      [`database size ${bytes}`, (m) => { m.database.bytes = bytes; }],
      [`art size ${bytes}`, (m) => { m.files[0].bytes = bytes; }],
    ]),
  ];
  for (const [label, mutate] of cases) {
    await t.test(label, (t) => {
      const root = mkdtempSync(join(tmpdir(), "backup-flags-"));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const dbFile = join(root, "db.sqlite");
      const db = new DatabaseSync(dbFile);
      db.exec("CREATE TABLE items (id INTEGER)");
      const filesDir = join(root, "art");
      mkdirSync(filesDir);
      writeFileSync(join(filesDir, `${sha(PNG)}.png`), PNG);
      const older = createBackup({ dbFile, filesDir, now: new Date("2026-01-01T00:00:00.000Z") });
      db.exec("INSERT INTO items VALUES (1)");
      db.close();
      const newer = createBackup({ dbFile, filesDir, now: new Date("2026-01-02T00:00:00.000Z") });
      const manifest = join(backupsDir(dbFile), newer.id, "manifest.json");
      symlinkSync(join(root, "absent"), join(backupsDir(dbFile), "dangling"));
      mutate(newer);
      writeFileSync(manifest, JSON.stringify(newer));
      assert.deepEqual(listBackups(dbFile).map((m) => m.id), [older.id]);
      const now = new Date("2026-01-08T00:00:00.000Z");
      assert.equal(backupDue(dbFile, now.getTime(), 7 * DAY), true);
      assert.ok(runScheduledBackup({ dbFile, filesDir, everyMs: 7 * DAY, now }));
    });
  }
});

test("conservative flags and sizes below the download limit remain visible", (t) => {
  const root = mkdtempSync(join(tmpdir(), "backup-conservative-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbFile = join(root, "db.sqlite");
  const db = new DatabaseSync(dbFile);
  db.exec("CREATE TABLE items (id INTEGER)");
  db.close();
  const filesDir = join(root, "art");
  mkdirSync(filesDir);
  writeFileSync(join(filesDir, `${sha(PNG)}.png`), PNG);
  const empty = Buffer.alloc(0);
  writeFileSync(join(filesDir, `${sha(empty)}.png`), empty);
  const backup = createBackup({ dbFile, filesDir });
  const manifest = join(backupsDir(dbFile), backup.id, "manifest.json");
  backup.database.bytes = DOWNLOAD_LIMIT_BYTES - 512;
  backup.files.find((file) => file.sha256 === sha(PNG)).bytes = DOWNLOAD_LIMIT_BYTES - 1;
  writeFileSync(manifest, JSON.stringify(backup));
  assert.equal(listBackups(dbFile)[0].downloadable, true);
  backup.ok = false;
  backup.downloadable = false;
  writeFileSync(manifest, JSON.stringify(backup));
  assert.deepEqual(listBackups(dbFile).map(({ ok, downloadable }) => ({ ok, downloadable })), [{ ok: false, downloadable: false }]);
});

test("only invalid entries leave a scheduled backup due", (t) => {
  const root = mkdtempSync(join(tmpdir(), "backup-invalid-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbFile = join(root, "db.sqlite");
  mkdirSync(join(backupsDir(dbFile), "bad"), { recursive: true });
  writeFileSync(join(backupsDir(dbFile), "bad", "manifest.json"), JSON.stringify({ createdAt: "invalid" }));
  assert.deepEqual(listBackups(dbFile), []);
  assert.equal(backupDue(dbFile, Date.now(), DAY), true);
});
