"use client";
import { readableConfidence, repairStoredUndos } from "./facts/correction-history";
// Local persistence: the cache and the signed-out mode. Signed in, account/sync.ts merges it with the account's wall.
// Old share links carry the stub itself (see encodeStub),
// so memory pages work without a backend. Storage can throw (private mode): every access is guarded.
import { readablePerformances, type Correction, type Provenance, type Stub } from "./types";
import { normalizeStubFacts } from "./facts/identity";
import { releasable, releaseOldest, retainArt } from "./versions/retention";
import { applyCorrection, entries, undoCorrection, type CorrectionInput } from "./facts/corrections";
import { storageFailure, storageReason } from "@/customer/flows/events";
import { forgetStatus } from "./generation/status-store";
import { resumableGenerationHistory } from "./generation/readable-history";

const KEY = "ticketstub.wall.v1";
/** The localStorage key of the wall, for code that reads a `storage` event's payload. */
export const WALL_STORAGE_KEY = KEY;
export const WALL_MUTATION_KEY = "ticketstub.wall.mutation.v1";
export const WALL_META_KEY = "ticketstub.wall.meta.v1";
const DELETED_KEY = "ticketstub.wall.deleted.v1";
/** Fired after a local change the account sync should hear about. A sync's own writes don't fire it. */
export const WALL_CHANGED = "ticketstub:wall-changed";

export interface WallMeta {
  localRevision: number;
  serverRevision?: number;
  incarnations: Record<string, number>;
}
export type WallMetaRead = { status: "known"; meta: WallMeta } | { status: "unknown" };
export type WallRawSnapshot = { wall: string | null; deleted: string | null; meta: string | null };

function changed(): void {
  try {
    window.dispatchEvent(new Event(WALL_CHANGED));
  } catch {
    /* no window (server render) */
  }
}

/** Ids removed on this device that the account hasn't heard about yet. Signed out they just accumulate, a few bytes each. */
export type DeletedRead = { status: "known"; ids: string[] } | { status: "unknown" };
export function readDeleted(): DeletedRead {
  try {
    if (pendingWallMutation()) throw new Error("pending wall mutation");
    const raw = localStorage.getItem(DELETED_KEY);
    const ids: unknown = raw === null ? [] : JSON.parse(raw);
    if (!Array.isArray(ids) || !ids.every(id => typeof id === "string")) throw new SyntaxError("deleted IDs are not a list");
    return { status: "known", ids };
  } catch (e) {
    storageFailure("deleted", "read", e);
    return { status: "unknown" };
  }
}
export function loadDeleted(): string[] {
  const read = readDeleted();
  return read.status === "known" ? read.ids : [];
}

/** True when the ids were written. A false is already reported (without the ids). */
export function saveDeleted(ids: string[]): boolean {
  try {
    if (pendingWallMutation() || !Array.isArray(ids) || !ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 128)) {
      return false;
    }
    const rawDeleted = localStorage.getItem(DELETED_KEY);
    const rawMeta = localStorage.getItem(WALL_META_KEY);
    const curMeta = metaFromValue(rawMeta);
    localStorage.setItem(DELETED_KEY, JSON.stringify([...new Set(ids)]));
    try {
      const nextMeta: WallMeta = { ...curMeta, localRevision: curMeta.localRevision + 1 };
      localStorage.setItem(WALL_META_KEY, JSON.stringify(nextMeta));
    } catch (e) {
      restoreValue(DELETED_KEY, rawDeleted);
      restoreValue(WALL_META_KEY, rawMeta);
      storageFailure("deleted", "write", e);
      return false;
    }
    return true;
  } catch (e) {
    /* storage unavailable or full */
    storageFailure("deleted", "write", e);
    return false;
  }
}

export type WallRead = { status: "known"; stubs: Stub[] } | { status: "unknown" };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function metaFromValue(raw: string | null): WallMeta {
  if (raw === null) return { localRevision: 0, incarnations: {} };
  const m: unknown = JSON.parse(raw);
  if (!record(m) || typeof m.localRevision !== "number" || !Number.isInteger(m.localRevision) || m.localRevision < 0) {
    throw new SyntaxError("wall metadata localRevision is invalid");
  }
  if (m.serverRevision !== undefined && (typeof m.serverRevision !== "number" || !Number.isInteger(m.serverRevision) || m.serverRevision < 0)) {
    throw new SyntaxError("wall metadata serverRevision is invalid");
  }
  if (!record(m.incarnations)) throw new SyntaxError("wall metadata incarnations is invalid");
  const incarnations: Record<string, number> = {};
  for (const [k, v] of Object.entries(m.incarnations)) {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw new SyntaxError("wall metadata incarnation is invalid");
    incarnations[k] = v;
  }
  return {
    localRevision: m.localRevision,
    ...(m.serverRevision !== undefined ? { serverRevision: m.serverRevision } : {}),
    incarnations,
  };
}
export function readWallMeta(): WallMetaRead {
  try {
    if (pendingWallMutation()) throw new Error("pending wall mutation");
    return { status: "known", meta: metaFromValue(localStorage.getItem(WALL_META_KEY)) };
  } catch (e) {
    storageFailure("wall", "read", e);
    return { status: "unknown" };
  }
}
/** Fields used by identity, review, and alternative choices must be safe to consume. */
const factProvenances: readonly Provenance[] = ["live", "sandbox", "simulated", "estimated", "pending", "customer"];
function readableFact(value: unknown): boolean {
  return record(value) && typeof value.id === "string" && typeof value.label === "string"
    && typeof value.value === "string" && typeof value.source === "string"
    && (value.kept === undefined || typeof value.kept === "boolean")
    && (value.retrievedAt === undefined || typeof value.retrievedAt === "string")
    && (value.sourceUrl === undefined || typeof value.sourceUrl === "string")
    && readableConfidence(value.confidence)
    && (factProvenances as readonly unknown[]).includes(value.provenance)
    && (value.clientEntityKey === undefined || typeof value.clientEntityKey === "string")
    && readablePerformances(value.performances)
    && (value.alternatives === undefined || Array.isArray(value.alternatives)
      && Array.from(value.alternatives).every(alt => typeof alt === "string"));
}
/** Local consumer readability, not a canonical schema or a data migration. Unknown fields are retained. */
export function readableWall(value: unknown): value is Stub[] {
  return Array.isArray(value) && value.every(s => resumableGenerationHistory(s) && record(s)
    && record(s.event) && typeof s.event.title === "string" && Array.isArray(s.event.facts)
    && Array.from(s.event.facts).every(readableFact)
    && record(s.personal) && Array.isArray(s.personal.hiddenFields) && Array.isArray(s.personal.friends)
    && (s.photos === undefined || Array.isArray(s.photos))
    && (s.updatedAt === undefined || typeof s.updatedAt === "number" && Number.isFinite(s.updatedAt)));
}
function wallFromValue(raw: string | null): Extract<WallRead, { status: "known" }> {
  const stubs: unknown = raw === null ? [] : JSON.parse(raw);
  if (!readableWall(stubs)) throw new SyntaxError("wall rows are not readable");
  return { status: "known", stubs };
}
type PreparedMutation = {
  phase: "prepared" | "failed";
  beforeWall: string | null;
  beforeDeleted: string | null;
  afterWall: string;
  afterDeleted: string;
  beforeMeta?: string | null;
  afterMeta?: string;
};
function pendingWallMutation(): boolean {
  try { return localStorage.getItem(WALL_MUTATION_KEY) !== null; } catch { return true; }
}
const deletedValue = (raw: string | null): boolean => {
  const ids: unknown = raw === null ? [] : JSON.parse(raw);
  return Array.isArray(ids) && ids.every(id => typeof id === "string");
};
function preparedValue(raw: string): PreparedMutation | null {
  const p: unknown = JSON.parse(raw);
  if (!record(p) || (p.phase !== "prepared" && p.phase !== "failed") || !(p.beforeWall === null || typeof p.beforeWall === "string") || !(p.beforeDeleted === null || typeof p.beforeDeleted === "string")
    || typeof p.afterWall !== "string" || typeof p.afterDeleted !== "string") return null;
  wallFromValue(p.beforeWall); wallFromValue(p.afterWall);
  if (!deletedValue(p.beforeDeleted) || !deletedValue(p.afterDeleted)) return null;
  if (p.beforeMeta !== undefined || p.afterMeta !== undefined) {
    if (!(p.beforeMeta === null || typeof p.beforeMeta === "string") || typeof p.afterMeta !== "string") return null;
    metaFromValue(p.beforeMeta);
    metaFromValue(p.afterMeta);
  }
  return p as PreparedMutation;
}
function ownWallValue(raw: string | null, p: PreparedMutation): boolean {
  if (raw === p.beforeWall || raw === p.afterWall) return true;
  // Quota recovery can have saved a released-art variant before a later write failed.
  const after = wallFromValue(p.afterWall).stubs;
  for (let n = 1; n <= releasable(after).length; n++) if (raw === JSON.stringify(releaseOldest(after, n))) return true;
  return false;
}
function restoreValue(key: string, raw: string | null): void {
  if (localStorage.getItem(key) === raw) return;
  if (raw === null) localStorage.removeItem(key); else localStorage.setItem(key, raw);
}
/** Recover only this prepared write's known byte states. A differing peer value stays unknown, never overwritten.
 * This read/compare/compensate sequence is not a cross-process fence or transaction. */
function recoverPreparedMutation(ownedFailedPreparation?: string, expected?: WallRecoverySnapshot): boolean {
  try {
    const raw = localStorage.getItem(WALL_MUTATION_KEY);
    if (expected && (raw !== expected.journal || localStorage.getItem(KEY) !== expected.wall || localStorage.getItem(DELETED_KEY) !== expected.deleted
      || (expected.meta !== undefined && localStorage.getItem(WALL_META_KEY) !== expected.meta))) return false;
    if (raw === null) return true;
    const p = preparedValue(raw);
    if (!p || p.phase === "prepared" && raw !== ownedFailedPreparation || !ownWallValue(localStorage.getItem(KEY), p)) return false;
    const deleted = localStorage.getItem(DELETED_KEY);
    if (deleted !== p.beforeDeleted && deleted !== p.afterDeleted) return false;
    if (p.beforeMeta !== undefined) {
      const meta = localStorage.getItem(WALL_META_KEY);
      if (meta !== p.beforeMeta && meta !== p.afterMeta) return false;
    }
    restoreValue(KEY, p.beforeWall);
    restoreValue(DELETED_KEY, p.beforeDeleted);
    if (p.beforeMeta !== undefined) restoreValue(WALL_META_KEY, p.beforeMeta);
    if (localStorage.getItem(WALL_MUTATION_KEY) !== raw) return false;
    localStorage.removeItem(WALL_MUTATION_KEY);
    return true;
  } catch (e) { storageFailure("wall", "write", e); return false; }
}
/** An observed in-flight preparation is unknown, not permission to roll back another participant. */
export function recoverWallMutation(): boolean { return recoverPreparedMutation(); }
/** Opaque exact snapshot for an explicit, user-authorized exclusive-use recovery. Never sent to an API. */
export type WallRecoverySnapshot = { journal: string; wall: string | null; deleted: string | null; meta?: string | null };
export type WallRecoveryInspection = { status: "none" } | { status: "unknown" } | { status: "diverged" } | { status: "recoverable"; snapshot: WallRecoverySnapshot };
export function inspectWallRecoveryState(): WallRecoveryInspection {
  try {
    const journal = localStorage.getItem(WALL_MUTATION_KEY);
    if (journal === null) return { status: "none" };
    const p = preparedValue(journal);
    const wall = localStorage.getItem(KEY), deleted = localStorage.getItem(DELETED_KEY), meta = localStorage.getItem(WALL_META_KEY);
    const metaOk = !p || p.beforeMeta === undefined || meta === p.beforeMeta || meta === p.afterMeta;
    return p && ownWallValue(wall, p) && (deleted === p.beforeDeleted || deleted === p.afterDeleted) && metaOk
      ? { status: "recoverable", snapshot: { journal, wall, deleted, ...(p.beforeMeta !== undefined ? { meta } : {}) } } : { status: "diverged" };
  } catch { return { status: "unknown" }; }
}
export function inspectWallRecovery(): WallRecoverySnapshot | null {
  const state = inspectWallRecoveryState();
  return state.status === "recoverable" ? state.snapshot : null;
}
/** Only after the person explicitly confirms other Ticketstub tabs/windows are closed.
 * No timeout or ordinary retry infers abandonment. Changed bytes invalidate the authorization.
 * The caller must not invoke this automatically: exclusive use is a human precondition, not a lock. */
export function restoreInterruptedWall(snapshot: WallRecoverySnapshot, exclusiveUseConfirmed: boolean): boolean {
  if (!exclusiveUseConfirmed) return false;
  const current = inspectWallRecovery();
  if (!current || current.journal !== snapshot.journal || current.wall !== snapshot.wall || current.deleted !== snapshot.deleted || current.meta !== snapshot.meta) return false;
  const ok = recoverPreparedMutation(snapshot.journal, snapshot);
  if (ok) changed();
  return ok;
}

// Keep the exact normalized rows that fit, including any artwork released for quota.
type WallWriteSuccess = { ok: true; released: number; stubs: Stub[] };
type WallWrite = WallWriteSuccess | { ok: false; released: 0 };

/** Reserve recovery bytes BEFORE any primary key changes. If reservation fails, change no key. */
function writeWallAndDeletedDetailed(
  stubs: Stub[],
  ids: string[],
  opts?: { nextMeta?: WallMeta; expectedRaw?: WallRawSnapshot },
): WallWriteSuccess | { ok: false; casMismatch?: boolean } {
  try {
    if (pendingWallMutation() || !readableWall(stubs)) return { ok: false };
    const beforeWall = localStorage.getItem(KEY);
    const beforeDeleted = localStorage.getItem(DELETED_KEY);
    const beforeMeta = localStorage.getItem(WALL_META_KEY);
    if (opts?.expectedRaw && (beforeWall !== opts.expectedRaw.wall || beforeDeleted !== opts.expectedRaw.deleted || beforeMeta !== opts.expectedRaw.meta)) {
      return { ok: false, casMismatch: true };
    }
    stubs = stubs.map(normalizeStubFacts);
    wallFromValue(beforeWall);
    if (!deletedValue(beforeDeleted)) return { ok: false };
    const curMeta = metaFromValue(beforeMeta);
    const baseMeta = opts?.nextMeta ?? curMeta;
    const nextMeta: WallMeta = {
      localRevision: Math.max(curMeta.localRevision, baseMeta.localRevision) + 1,
      ...(baseMeta.serverRevision !== undefined ? { serverRevision: baseMeta.serverRevision } : {}),
      incarnations: { ...baseMeta.incarnations },
    };
    const p: PreparedMutation = {
      phase: "prepared",
      beforeWall,
      beforeDeleted,
      afterWall: JSON.stringify(stubs),
      afterDeleted: JSON.stringify([...new Set(ids)]),
      beforeMeta,
      afterMeta: JSON.stringify(nextMeta),
    };
    const prepared = JSON.stringify(p);
    localStorage.setItem(WALL_MUTATION_KEY, prepared);
    try {
      const written = writeWallRaw(stubs);
      if (!written.ok) throw new Error("wall write refused");
      localStorage.setItem(DELETED_KEY, p.afterDeleted);
      localStorage.setItem(WALL_META_KEY, p.afterMeta!);
      if (localStorage.getItem(WALL_MUTATION_KEY) !== prepared) throw new Error("wall preparation changed");
      localStorage.removeItem(WALL_MUTATION_KEY);
      return written;
    } catch (e) {
      storageFailure("wall", "write", e);
      // If compensation fails, the durable preparation remains and all cooperating reads/sync refuse it.
      if (localStorage.getItem(WALL_MUTATION_KEY) === prepared) {
        // Mark only our completed failed attempt; never infer that another tab's prepared write has failed.
        try { localStorage.setItem(WALL_MUTATION_KEY, JSON.stringify({ ...p, phase: "failed" })); } catch { /* owned compensation can still be attempted */ }
        recoverPreparedMutation(prepared);
      }
      return { ok: false };
    }
  } catch (e) { storageFailure("wall", "write", e); return { ok: false }; }
}

// Stable session identities for readable legacy rows even if persistence is refused.
let cachedRaw: string | null | undefined;
let cachedWall: Stub[] = [];
function normalizedWall(raw: string | null, stubs: Stub[]): Stub[] {
  if (raw !== cachedRaw) {
    cachedWall = stubs.map((stored) => {
      const stub = normalizeStubFacts(stored);
      const corrections = repairStoredUndos(stub.corrections, stub.event.facts);
      return corrections === stub.corrections ? stub : { ...stub, corrections };
    });
    cachedRaw = raw;
  }
  return structuredClone(cachedWall);
}
/** Null alone means first use. An exception, empty string or malformed row/history is unknown. */
export function readWall(): WallRead {
  const read = readWallWithMeta();
  return read.status === "known" ? { status: "known", stubs: read.stubs } : read;
}

function readWallWithMeta(): { status: "known"; stubs: Stub[]; meta: WallMeta } | { status: "unknown" } {
  try {
    if (pendingWallMutation()) throw new Error("pending wall mutation");
    const meta = metaFromValue(localStorage.getItem(WALL_META_KEY));
    const raw = localStorage.getItem(KEY);
    const read = wallFromValue(raw); // Validate exact stored bytes before allocating local identities.
    return { status: "known", stubs: normalizedWall(raw, read.stubs), meta };
  }
  catch (e) { storageFailure("wall", "read", e); return { status: "unknown" }; }
}
/** Legacy display projection only. Mutation and sync must use readWall instead. */
export function loadWall(): Stub[] {
  const read = readWall();
  return read.status === "known" ? read.stubs : [];
}

/**
 * Write the wall without telling the sync (the sync's own result goes through here). True when it was stored.
 * Every version keeps its picture. Only when the browser says it is full are the oldest unselected pictures released
 * (marked unavailable, never swapped for other art) until it fits: a bounded search, log2(n) extra writes at most.
 * The selected version's picture is never released; if even that doesn't fit, nothing is written and the wall stays as it was.
 */
export function writeWall(stubs: Stub[]): boolean {
  return writeWallDetailed(stubs).ok;
}

/** As writeWall, plus how many older pictures had to be released to fit (0 when everything was kept). */
export function writeWallDetailed(stubs: Stub[]): { ok: boolean; released: number } {
  let rawWall: string | null;
  let rawMeta: string | null;
  try {
    rawWall = localStorage.getItem(KEY);
    rawMeta = localStorage.getItem(WALL_META_KEY);
  } catch (e) {
    storageFailure("wall", "read", e);
    return { ok: false, released: 0 };
  }
  const metaRead = readWallMeta();
  if (readWall().status !== "known" || metaRead.status !== "known" || !readableWall(stubs)) return { ok: false, released: 0 };
  const { ok, released } = writeWallWithMeta(stubs, metaRead.meta, { wall: rawWall, meta: rawMeta });
  return { ok, released };
}

function writeWallWithMeta(
  stubs: Stub[],
  nextMeta: WallMeta,
  expectedRaw?: { wall: string | null; meta: string | null },
): WallWrite {
  try {
    const beforeWall = localStorage.getItem(KEY);
    const beforeMeta = localStorage.getItem(WALL_META_KEY);
    if (expectedRaw && (beforeWall !== expectedRaw.wall || beforeMeta !== expectedRaw.meta)) return { ok: false, released: 0 };
    const curMeta = metaFromValue(beforeMeta);
    const res = writeWallRaw(stubs.map(normalizeStubFacts));
    if (!res.ok) return { ok: false, released: 0 };
    try {
      const updatedMeta: WallMeta = {
        localRevision: Math.max(curMeta.localRevision, nextMeta.localRevision) + 1,
        ...(nextMeta.serverRevision !== undefined ? { serverRevision: nextMeta.serverRevision } : {}),
        incarnations: { ...nextMeta.incarnations },
      };
      localStorage.setItem(WALL_META_KEY, JSON.stringify(updatedMeta));
      return res;
    } catch (e) {
      restoreValue(KEY, beforeWall);
      restoreValue(WALL_META_KEY, beforeMeta);
      storageFailure("wall", "write", e);
      return { ok: false, released: 0 };
    }
  } catch (e) {
    storageFailure("wall", "write", e);
    return { ok: false, released: 0 };
  }
}

function writeWallRaw(stubs: Stub[]): WallWrite {
  const total = releasable(stubs).length;
  const attempt = (n: number): WallWriteSuccess | { ok: false; error: unknown } => {
    try {
      const written = releaseOldest(stubs, n);
      localStorage.setItem(KEY, JSON.stringify(written));
      return { ok: true, released: n, stubs: written };
    } catch (error) {
      return { ok: false, error };
    }
  };
  const first = attempt(0);
  if (first.ok) return first;
  /* storage unavailable or full: the session still works in memory */
  storageFailure("wall", "write", first.error);
  if (storageReason(first.error) !== "quota" || total === 0) return { ok: false, released: 0 };
  if (!attempt(total).ok) return { ok: false, released: 0 }; // even the selected pictures alone don't fit
  // Fewest releases that fit: the smallest n in (0, total] that succeeds. Failed writes leave the old value in place.
  let lo = 1;
  let hi = total;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (attempt(mid).ok) hi = mid;
    else lo = mid + 1;
  }
  const last = attempt(lo);
  return last.ok ? last : { ok: false, released: 0 };
}

/** True when the wall was stored. Callers that used to ignore the result still can. */
export function saveWall(stubs: Stub[]): boolean {
  const ok = writeWall(stubs);
  if (ok) changed();
  return ok;
}

export type WallSyncSnapshot =
  | { status: "known"; stubs: Stub[]; deleted: string[]; meta: WallMeta; raw: WallRawSnapshot }
  | { status: "unknown" };

/** Consistent snapshot of wall, tombstones, metadata and raw storage bytes for CAS-fenced sync commits. */
export function readWallSyncSnapshot(): WallSyncSnapshot {
  try {
    if (pendingWallMutation()) return { status: "unknown" };
    const rawWall = localStorage.getItem(KEY);
    const rawDeleted = localStorage.getItem(DELETED_KEY);
    const rawMeta = localStorage.getItem(WALL_META_KEY);
    const wall = wallFromValue(rawWall);
    const ids: unknown = rawDeleted === null ? [] : JSON.parse(rawDeleted);
    if (!Array.isArray(ids) || !ids.every(id => typeof id === "string")) throw new SyntaxError("deleted IDs are not a list");
    const meta = metaFromValue(rawMeta);
    return {
      status: "known",
      stubs: normalizedWall(rawWall, wall.stubs),
      deleted: ids,
      meta,
      raw: { wall: rawWall, deleted: rawDeleted, meta: rawMeta },
    };
  } catch (e) {
    storageFailure("wall", "read", e);
    return { status: "unknown" };
  }
}

/** Atomically write merged sync wall, remaining tombstones and metadata only if raw local state matches `expectedRaw`. */
export function commitWallSync(
  stubs: Stub[],
  deleted: string[],
  nextMeta: WallMeta,
  expectedRaw: WallRawSnapshot,
): { ok: boolean; casMismatch?: boolean } {
  const result = writeWallAndDeletedDetailed(stubs, deleted, { nextMeta, expectedRaw });
  return result.ok ? { ok: true } : result;
}

/** Cooperate across browser tabs via Web Locks when available; falls back to direct execution in headless/Node tests. */
export async function withCrossTabWallLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (locks && typeof locks.request === "function") {
    return locks.request("ticketstub.wall.sync.v1", fn);
  }
  return fn();
}

/** What a wall says about one stub. "unknown" means the wall could not be read: never "gone". */
export type StubPresence = "present" | "absent" | "unknown";

/** Presence from a raw stored wall value (a `storage` event's newValue, or a direct read). A malformed peer makes the wall unknown. */
export function wallPresenceFromValue(raw: string | null, id: string): StubPresence {
  try {
    if (pendingWallMutation()) return "unknown";
    const wall = wallFromValue(raw);
    return wall.stubs.some(s => s.id === id) ? "present" : "absent";
  } catch {
    return "unknown";
  }
}

/** A typed presence read that, unlike loadWall, does not turn a failed read into an empty wall. */
export function stubPresence(id: string): StubPresence {
  try {
    return wallPresenceFromValue(localStorage.getItem(KEY), id);
  } catch {
    return "unknown";
  }
}

/** The stored copy of one stub with a typed outcome ("unknown" when the wall cannot be read). */
export function readStoredStub(id: string): { status: "present"; stub: Stub } | { status: "absent" | "unknown" } {
  const read = readWall();
  if (read.status === "unknown") return read;
  const stub = read.stubs.find(s => s.id === id);
  return stub ? { status: "present", stub } : { status: "absent" };
}

export function getStub(id: string): Stub | undefined {
  return loadWall().find((s) => s.id === id);
}

function stubRevision(stub: Stub, meta: WallMeta): string {
  return JSON.stringify([stub, meta.incarnations[stub.id] ?? 1]);
}

/** Capture the revision from the same read that supplies the editor draft. */
export function readStubWithRevision(id: string): { stub: Stub; revision: string } | null {
  const read = readWallWithMeta();
  if (read.status === "unknown") return null;
  const stub = read.stubs.find(s => s.id === id);
  return stub ? { stub, revision: stubRevision(stub, read.meta) } : null;
}

type StubWrite = { status: "ok"; stub: Stub; meta: WallMeta } | { status: "failed" | "conflict" };

/** A separate read after saving could fail or pick up another tab's edit. */
export function saveStubWithRevision(stub: Stub, expectedRevision?: string | null) {
  const result = upsertStubResult(stub, expectedRevision);
  return result.status === "ok" ? { status: "ok" as const, revision: stubRevision(result.stub, result.meta) } : result;
}

export function saveStubIfRevision(stub: Stub, revision: string | null): "ok" | "failed" | "conflict" {
  return upsertStubResult(stub, revision).status;
}

/** Save one stub to the front of the wall. True when it is stored on this device; false means it lives in memory only. */
export function upsertStub(stub: Stub): boolean {
  return upsertStubResult(stub).status === "ok";
}

function upsertStubResult(stub: Stub, expectedRevision?: string | null): StubWrite {
  if (expectedRevision === null) return { status: "failed" };
  if (!recoverWallMutation()) return { status: "failed" };
  let rawWall: string | null;
  let rawDeleted: string | null;
  let rawMeta: string | null;
  try {
    rawWall = localStorage.getItem(KEY);
    rawDeleted = localStorage.getItem(DELETED_KEY);
    rawMeta = localStorage.getItem(WALL_META_KEY);
  } catch (e) {
    storageFailure("wall", "read", e);
    return { status: "failed" };
  }
  const read = readWall();
  const deleted = readDeleted();
  const metaRead = readWallMeta();
  if (read.status !== "known" || deleted.status !== "known" || metaRead.status !== "known" || !readableWall([stub])) return { status: "failed" };
  const stored = read.stubs;
  const prevStub = stored.find(s => s.id === stub.id);
  if (expectedRevision !== undefined && (!prevStub || stubRevision(prevStub, metaRead.meta) !== expectedRevision)) return { status: "conflict" };
  const wall = stored.filter(s => s.id !== stub.id);
  const next = [{ ...retainArt(stub, prevStub), updatedAt: Date.now() }, ...wall];
  const nextIncarnations = { ...metaRead.meta.incarnations };
  if (!prevStub) {
    // Recreating an absent or deleted ID establishes a new incarnation so stale tombstones/versions never merge into it.
    nextIncarnations[stub.id] = (nextIncarnations[stub.id] ?? 0) + 1;
  } else {
    nextIncarnations[stub.id] = nextIncarnations[stub.id] ?? 1;
  }
  const nextMeta: WallMeta = { ...metaRead.meta, incarnations: nextIncarnations };
  const written = deleted.ids.includes(stub.id)
    ? writeWallAndDeletedDetailed(next, deleted.ids.filter(id => id !== stub.id), { nextMeta, expectedRaw: { wall: rawWall, deleted: rawDeleted, meta: rawMeta } })
    : writeWallWithMeta(next, nextMeta, { wall: rawWall, meta: rawMeta });
  if (!written.ok) return { status: "failed" };
  changed();
  return { status: "ok", stub: written.stubs[0], meta: nextMeta };
}

/** A stub's correction history, oldest first. Entries are only ever appended (an undo is a new entry). */
export function correctionsFor(id: string): Correction[] {
  const stub = getStub(id);
  return stub ? entries(stub) : [];
}

/** Record the person's answer for one fact on a saved stub. Returns undefined if absent or the write fails. */
export function recordCorrection(id: string, input: CorrectionInput): Stub | undefined {
  const stub = getStub(id);
  if (!stub) return undefined;
  const next = applyCorrection(stub, input);
  if (next !== stub && !upsertStub(next)) return undefined;
  return next;
}

/** Undo the standing correction by appending an entry, or return undefined if absent or the write fails. */
export function undoStubCorrection(id: string, factId: string): Stub | undefined {
  const stub = getStub(id);
  if (!stub) return undefined;
  const next = undoCorrection(stub, factId);
  if (next !== stub && !upsertStub(next)) return undefined;
  return next;
}

/** True when the stub is gone from storage too. */
export function removeStub(id: string): boolean {
  if (!recoverWallMutation()) return false;
  let rawWall: string | null;
  let rawDeleted: string | null;
  let rawMeta: string | null;
  try {
    rawWall = localStorage.getItem(KEY);
    rawDeleted = localStorage.getItem(DELETED_KEY);
    rawMeta = localStorage.getItem(WALL_META_KEY);
  } catch (e) {
    storageFailure("wall", "read", e);
    return false;
  }
  const read = readWall();
  const deleted = readDeleted();
  const metaRead = readWallMeta();
  if (read.status !== "known" || deleted.status !== "known" || metaRead.status !== "known") return false;
  const nextIncarnations = { ...metaRead.meta.incarnations, [id]: Math.max(1, metaRead.meta.incarnations[id] ?? 1) };
  const nextMeta: WallMeta = { ...metaRead.meta, incarnations: nextIncarnations };
  if (!writeWallAndDeletedDetailed(read.stubs.filter(s => s.id !== id), [...deleted.ids, id], { nextMeta, expectedRaw: { wall: rawWall, deleted: rawDeleted, meta: rawMeta } }).ok) return false;
  forgetStatus(id);
  changed();
  return true;
}

/** Compact, URL-safe encoding of a stub for share links (photos dropped to keep URLs short). */
export function encodeStub(stub: Stub): string {
  // Share links can't carry inline images: data-URL art falls back to its procedural seed.
  const lean: Stub = {
    ...stub,
    photos: [],
    versions: stub.versions.map((v) => (v.art.src?.startsWith("data:") ? { ...v, art: { ...v.art, kind: "procedural", src: undefined } } : v)),
  };
  const json = JSON.stringify(lean);
  const b64 = typeof window === "undefined" ? Buffer.from(json, "utf-8").toString("base64") : btoa(unescape(encodeURIComponent(json)));
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeStub(token: string): Stub | undefined {
  try {
    const b64 = token.replace(/-/g, "+").replace(/_/g, "/");
    const json = typeof window === "undefined" ? Buffer.from(b64, "base64").toString("utf-8") : decodeURIComponent(escape(atob(b64)));
    return normalizeStubFacts(JSON.parse(json) as Stub);
  } catch {
    return undefined;
  }
}
