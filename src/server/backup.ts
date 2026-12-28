import { createHash, randomBytes } from "node:crypto";
import { closeSync, copyFileSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { FILE_NAME } from "./files";

// A consistent copy of the database and the art, side by side under <db folder>/backups/<stamp>/.
// The database goes first, through VACUUM INTO: one read transaction on a second connection, so it holds
// every committed row, including ones still in the WAL, and the app keeps writing while it runs. Art is
// content-hashed and written before any row points at it, so copying the folder afterwards covers every
// file the snapshot references; each copy is re-hashed against its own name. No downtime, nothing deleted.

export const BACKUP_SCHEMA = "ticketstub.backup/1";
/** GoDaddy's File Manager refuses a single download at or above 25 MB. */
export const DOWNLOAD_LIMIT_BYTES = 25 * 1024 * 1024;

export interface BackupFile {
  name: string;
  bytes: number;
  sha256: string;
}

export interface BackupManifest {
  schema: typeof BACKUP_SCHEMA;
  id: string;
  createdAt: string;
  database: BackupFile & { integrity: string; tables: Record<string, number> };
  files: BackupFile[];
  /** Art the snapshot points at that was not on disk. Empty in a good backup. */
  missing: string[];
  /** Every file is under the File Manager's per-download limit. */
  downloadable: boolean;
  ok: boolean;
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const EMPTY_SHA256 = sha256(Buffer.alloc(0));
const backupStamp = (date: string) => date.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
const quote = (s: string) => `'${s.replaceAll("'", "''")}'`;
const ident = (s: string) => `"${s.replaceAll('"', '""')}"`;
const ART_REF = /\/api\/files\/([a-f0-9]{64}\.(?:png|jpg|webp))/g;

export const backupsDir = (dbFile: string) => join(dirname(resolve(/*turbopackIgnore: true*/ dbFile)), "backups");

/** Integrity, row counts and the art names a database file references. Opens the file on its own connection. */
export function inspectDatabase(file: string): { integrity: string; tables: Record<string, number>; artRefs: Set<string> } {
  const db = new DatabaseSync(file);
  try {
    const integrity = (db.prepare("PRAGMA integrity_check").all() as { integrity_check: string }[]).map((r) => r.integrity_check).join("; ");
    const tables: Record<string, number> = {};
    const artRefs = new Set<string>();
    const names = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[];
    for (const { name } of names) {
      tables[name] = Number((db.prepare(`SELECT count(*) AS n FROM ${ident(name)}`).get() as { n: number }).n);
      const cols = db.prepare(`SELECT name FROM pragma_table_info(${quote(name)})`).all() as { name: string }[];
      for (const c of cols) {
        const rows = db.prepare(`SELECT ${ident(c.name)} AS v FROM ${ident(name)} WHERE instr(CAST(${ident(c.name)} AS TEXT), '/api/files/') > 0`).all() as { v: unknown }[];
        for (const { v } of rows) for (const m of String(v).matchAll(ART_REF)) artRefs.add(m[1]);
      }
    }
    return { integrity, tables, artRefs };
  } finally {
    db.close();
  }
}

export function createBackup(opts: { dbFile: string; filesDir: string; now?: Date }): BackupManifest {
  const now = opts.now ?? new Date();
  const id = `${backupStamp(now.toISOString())}-${randomBytes(3).toString("hex")}`;
  const root = backupsDir(opts.dbFile);
  const partial = join(root, `${id}.partial`);
  mkdirSync(join(partial, "files"), { recursive: true });
  try {
    return finish(opts, id, now, root, partial);
  } catch (e) {
    rmSync(partial, { recursive: true, force: true }); // our own half-written folder, never an earlier backup
    throw e;
  }
}

function finish(opts: { dbFile: string; filesDir: string }, id: string, now: Date, root: string, partial: string): BackupManifest {

  // 1. Database. A second connection, so the app's connection and its transactions are untouched.
  const dbOut = join(partial, "ticketstub.sqlite");
  const src = new DatabaseSync(resolve(/*turbopackIgnore: true*/ opts.dbFile));
  try {
    src.exec("PRAGMA busy_timeout = 5000");
    src.exec(`VACUUM INTO ${quote(dbOut)}`);
  } finally {
    src.close();
  }
  const dbBytes = readFileSync(dbOut);
  const { integrity, tables, artRefs } = inspectDatabase(dbOut);

  // 2. Art, after the snapshot. A copy whose bytes don't hash to its name is left out and reported missing.
  const files: BackupFile[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(resolve(/*turbopackIgnore: true*/ opts.filesDir)).filter((n) => FILE_NAME.test(n)).sort();
  } catch {
    /* no art folder yet */
  }
  for (const name of names) {
    const to = join(partial, "files", name);
    copyFileSync(join(resolve(/*turbopackIgnore: true*/ opts.filesDir), name), to);
    const bytes = readFileSync(to);
    const hash = sha256(bytes);
    if (hash === name.slice(0, 64)) files.push({ name, bytes: bytes.length, sha256: hash });
  }
  const have = new Set(files.map((f) => f.name));
  const missing = [...artRefs].filter((n) => !have.has(n)).sort();

  const manifest: BackupManifest = {
    schema: BACKUP_SCHEMA,
    id,
    createdAt: now.toISOString(),
    database: { name: "ticketstub.sqlite", bytes: dbBytes.length, sha256: sha256(dbBytes), integrity, tables },
    files,
    missing,
    downloadable: dbBytes.length < DOWNLOAD_LIMIT_BYTES && files.every((f) => f.bytes < DOWNLOAD_LIMIT_BYTES),
    ok: integrity === "ok" && missing.length === 0,
  };
  writeFileSync(join(partial, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  renameSync(partial, join(root, id)); // only a finished backup carries a plain id
  return manifest;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isBackupFile = (value: unknown): value is BackupFile =>
  isRecord(value) && typeof value.name === "string" && isCount(value.bytes) &&
  typeof value.sha256 === "string" && /^[a-f0-9]{64}$/.test(value.sha256) &&
  (value.bytes === 0) === (value.sha256 === EMPTY_SHA256);

function isManifest(value: unknown, id: string): value is BackupManifest {
  if (!isRecord(value) || value.schema !== BACKUP_SCHEMA || value.id !== id || typeof value.createdAt !== "string" ||
      typeof value.ok !== "boolean" || typeof value.downloadable !== "boolean") return false;
  const time = Date.parse(value.createdAt);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== value.createdAt) return false;
  const stamp = backupStamp(value.createdAt);
  if (!id.startsWith(`${stamp}-`) || !/^[a-f0-9]{6}$/.test(id.slice(stamp.length + 1))) return false;
  const db = value.database;
  // VACUUM INTO writes whole SQLite pages, each a power of two of at least 512 bytes.
  if (!isBackupFile(db) || db.bytes === 0 || db.bytes % 512 !== 0 || db.name !== "ticketstub.sqlite" ||
      !isRecord(db) || typeof db.integrity !== "string" ||
      !isRecord(db.tables) || !Object.values(db.tables).every(isCount)) return false;
  if (!Array.isArray(value.files) || !Array.isArray(value.missing)) return false;
  const names = new Set<string>();
  for (const file of value.files) {
    if (!isBackupFile(file) || !FILE_NAME.test(file.name) || file.sha256 !== file.name.slice(0, 64) || names.has(file.name)) return false;
    names.add(file.name);
  }
  for (const name of value.missing) {
    if (typeof name !== "string" || !FILE_NAME.test(name) || names.has(name)) return false;
    names.add(name);
  }
  if (value.ok && (db.integrity !== "ok" || value.missing.length > 0)) return false;
  if (value.downloadable && (db.bytes >= DOWNLOAD_LIMIT_BYTES || value.files.some((file: BackupFile) => file.bytes >= DOWNLOAD_LIMIT_BYTES))) return false;
  return true;
}

/** Finished backups, newest first. Unfinished `.partial` folders are skipped. */
export function listBackups(dbFile: string): Pick<BackupManifest, "id" | "createdAt" | "ok" | "downloadable">[] {
  const root = backupsDir(dbFile);
  let ids: string[] = [];
  try {
    ids = readdirSync(root);
  } catch {
    return [];
  }
  const out = [];
  for (const id of ids) {
    try {
      if (id.endsWith(".partial") || !lstatSync(join(root, id)).isDirectory()) continue;
      const manifest = join(root, id, "manifest.json");
      // Opening a named pipe for reading would block until a writer connects.
      if (!lstatSync(manifest).isFile()) continue;
      const m: unknown = JSON.parse(readFileSync(manifest, "utf8"));
      if (isManifest(m, id)) out.push({ id: m.id, createdAt: m.createdAt, ok: m.ok, downloadable: m.downloadable });
    } catch {
      /* not a backup */
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// ---------------------------------------------------------------------------------------------
// One backup at a time across processes: Preview and Publish share the same /private on Plus Launch,
// so an in-memory flag is not enough. The lock is a file created with O_EXCL; one older than
// LOCK_STALE_MS belongs to a process that died mid-backup and is taken over.

const LOCK_STALE_MS = 30 * 60_000;

export class BackupBusy extends Error {}

export function withBackupLock<T>(dbFile: string, fn: () => T): T {
  const root = backupsDir(dbFile);
  mkdirSync(root, { recursive: true });
  const lock = join(root, ".lock");
  let fd: number;
  try {
    fd = openSync(lock, "wx");
  } catch (e) {
    if ((e as { code?: string }).code !== "EEXIST") throw e;
    let age = 0;
    try {
      age = Date.now() - statSync(lock).mtimeMs;
    } catch {
      /* gone already */
    }
    if (age < LOCK_STALE_MS) throw new BackupBusy("A backup is already running.");
    rmSync(lock, { force: true });
    fd = openSync(lock, "wx");
  }
  try {
    writeSync(fd, `${process.pid} ${new Date().toISOString()}\n`);
    closeSync(fd);
    return fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

/** True when there is no finished backup, or the newest is at least `everyMs` old. */
export function backupDue(dbFile: string, now: number, everyMs: number): boolean {
  const newest = listBackups(dbFile)[0];
  return !newest || now - Date.parse(newest.createdAt) >= everyMs;
}

/** The scheduled path: takes a backup only when one is due, re-checking under the lock so two processes can't both run it. */
export function runScheduledBackup(opts: { dbFile: string; filesDir: string; everyMs: number; now?: Date }): BackupManifest | null {
  const now = opts.now ?? new Date();
  if (!backupDue(opts.dbFile, now.getTime(), opts.everyMs)) return null;
  return withBackupLock(opts.dbFile, () =>
    backupDue(opts.dbFile, now.getTime(), opts.everyMs) ? createBackup({ dbFile: opts.dbFile, filesDir: opts.filesDir, now }) : null,
  );
}
