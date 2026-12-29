"use client";
// Keeps the local wall and the account's wall the same. localStorage stays the cache and the
// signed-out mode; signed in, every change goes up (debounced) and the merged wall comes back down.
// Failed requests do not write a local result. A remote acknowledgement and local persistence are distinct outcomes;
// neither localStorage reads nor multi-key writes establish a cross-tab transaction.
import {
  WALL_CHANGED,
  commitWallSync,
  readWall,
  readWallSyncSnapshot,
  readableWall,
  recoverWallMutation,
  withCrossTabWallLock,
  type WallMeta,
} from "@/customer/studio/store";
import type { Stub } from "@/customer/studio/types";
import { mergePeerStub } from "@/customer/studio/wall-merge";
import { repairStoredUndos } from "@/customer/studio/facts/correction-history";
import { api, ApiError, SyncConflictError, type SyncReply } from "./api";
import { isSavingOff, markSavingOff, SAVING_OFF_CODE } from "./saving";
import { errorCode, flow } from "@/customer/flows/events";
import { getAccountState } from "./useAccount";

export const WALL_SYNC_RESULT = "ticketstub:wall-sync-result";
export const WALL_SYNCED = "ticketstub:wall-synced";
const DEBOUNCE_MS = 1500;
const MAX_CAS_RETRIES = 3;

const at = (s: Stub) => s.updatedAt ?? 0;

export interface FoldWallOptions {
  /** Locally queued tombstones that have not yet been acknowledged by the server. */
  localDeleted?: string[];
  /** Per-stub incarnation counters on this device. */
  localIncarnations?: Record<string, number>;
  /** Per-stub incarnation counters reported by the server. */
  remoteIncarnations?: Record<string, number>;
}

function shouldKeepOverTombstone(
  id: string,
  localStub: Stub,
  sentAt: number,
  localInc?: Record<string, number>,
  remoteInc?: Record<string, number>,
): boolean {
  const lInc = localInc?.[id];
  const rInc = remoteInc?.[id];
  if (lInc !== undefined && rInc !== undefined) return lInc > rInc;
  return at(localStub) >= sentAt;
}

/** Fold the server's merged wall into whatever is on the device now (which may have moved on during the request). */
export function foldWall(
  current: Stub[],
  remote: Stub[],
  deleted: string[],
  sentAt: number,
  opts?: FoldWallOptions,
): Stub[] {
  const byId = new Map(current.map((s) => [s.id, s]));
  const goneRemote = new Set(deleted);
  const goneLocal = new Set(opts?.localDeleted ?? []);
  const localInc = opts?.localIncarnations;
  const remoteInc = opts?.remoteIncarnations;
  const out: Stub[] = [];
  const seen = new Set<string>();
  for (const stored of remote) {
    const corrections = repairStoredUndos(stored.corrections, stored.event.facts);
    const s = corrections === stored.corrections ? stored : { ...stored, corrections };
    seen.add(s.id);
    const mine = byId.get(s.id);
    if (!mine) {
      if (goneLocal.has(s.id)) {
        const lInc = localInc?.[s.id];
        const rInc = remoteInc?.[s.id];
        // Never resurrect a locally deleted stub unless the server carries a strictly newer incarnation.
        if (lInc === undefined || rInc === undefined || rInc <= lInc) continue;
      }
      out.push(s);
      continue;
    }
    if (goneRemote.has(s.id) && !shouldKeepOverTombstone(s.id, mine, sentAt, localInc, remoteInc)) {
      continue;
    }
    out.push(
      mergePeerStub(mine, s, {
        mineIncarnation: localInc?.[s.id],
        peerIncarnation: remoteInc?.[s.id],
        preferMineOnTie: false,
        keepMinePhotos: true,
      }),
    );
  }
  for (const s of current) {
    if (seen.has(s.id)) continue;
    // Keep local stubs unless the server tombstoned this incarnation.
    if (!goneRemote.has(s.id) || shouldKeepOverTombstone(s.id, s, sentAt, localInc, remoteInc)) {
      out.push(s);
    }
  }
  // This device's order wins; stubs that came down from the account go in front, newest first.
  const order = new Map(current.map((s, i) => [s.id, i]));
  const known = out.filter((s) => order.has(s.id)).sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  const fresh = out.filter((s) => !order.has(s.id)).sort((a, b) => at(b) - at(a));
  return [...fresh, ...known];
}

function mergeIncarnations(
  local: Record<string, number>,
  remote?: Record<string, number>,
): Record<string, number> {
  if (!remote) return { ...local };
  const merged: Record<string, number> = { ...local };
  for (const [id, inc] of Object.entries(remote)) {
    merged[id] = Math.max(merged[id] ?? 0, inc);
  }
  return merged;
}

function validIncarnations(incarnations: unknown): boolean {
  if (incarnations === undefined) return true;
  if (!incarnations || typeof incarnations !== "object" || Array.isArray(incarnations)) return false;
  return Object.entries(incarnations).every(
    ([id, inc]) => id.length >= 1 && id.length <= 128 && typeof inc === "number" && Number.isSafeInteger(inc) && inc >= 1,
  );
}

function validReply(reply: SyncReply): boolean {
  if (!readableWall(reply.stubs) || !Array.isArray(reply.deleted) || !reply.deleted.every((id) => typeof id === "string")) {
    return false;
  }
  if (reply.revision !== undefined && (typeof reply.revision !== "number" || !Number.isSafeInteger(reply.revision) || reply.revision < 0)) {
    return false;
  }
  return validIncarnations(reply.incarnations);
}

export interface SyncResult {
  ok: boolean;
  count: number;
  accountId?: string | null;
  cancelled?: true;
  remoteAcknowledged?: true;
  localReadFailed?: true;
  localPersistenceFailed?: true;
}
export type SyncResultEvent = SyncResult;

/** Ids the server has acknowledged this visit: a stub is "on the server" once a sync that carried it has come back. */
const onServer = new Set<string>();
export const isOnServer = (id: string): boolean => onServer.has(id);

let running: Promise<SyncResult> | null = null;
let controller: AbortController | null = null;
let again = false;
// The initial syncNow can precede startSync, so ownership changes on stop, not start.
let generation = 0;
/** Syncs run on every change and focus: a success is reported when it follows a failure (or is the first), every failure is. */
let lastSynced: boolean | null = null;

/** One merge round trip. Calls overlapping a running one are folded into a single follow-up. */
export function syncNow(): Promise<SyncResult> {
  const account = getAccountState();
  const accountId = account.status === "in" ? account.account.id : null;
  const accountTag = accountId === null ? {} : { accountId };
  if (isSavingOff()) {
    const read = readWall();
    return Promise.resolve(read.status === "known" ? { ok: true, count: read.stubs.length, ...accountTag } : { ok: false, count: 0, localReadFailed: true, ...accountTag });
  }
  if (running) {
    again = true;
    return running;
  }
  const owner = generation;
  const requestController = new AbortController();
  controller = requestController;
  const owned = () => owner === generation;
  const retired = (): SyncResult => ({ ok: false, count: 0, cancelled: true });
  running = withCrossTabWallLock(async (): Promise<SyncResult> => {
    if (!owned()) return retired();
    const sentAt = Date.now();
    const recovered = recoverWallMutation();
    const initial = readWallSyncSnapshot();
    const initialCount = initial.status === "known" ? initial.stubs.length : 0;
    let remoteAcknowledged = false;
    const failLocal = (readFailed: boolean, count: number): SyncResult => {
      if (!owned()) return retired();
      flow("server_save", { kind: "sync", result: "failed", error_code: "unavailable" });
      lastSynced = false;
      return {
        ok: false,
        count,
        ...(remoteAcknowledged ? { remoteAcknowledged: true } : {}),
        ...(readFailed ? { localReadFailed: true } : { localPersistenceFailed: true }),
      };
    };
    if (!recovered || initial.status !== "known") return failLocal(true, initialCount);

    let sendStubs = initial.stubs;
    let sendDeleted = initial.deleted;
    let expectedRevision = initial.meta.serverRevision;
    let sendIncarnations = initial.meta.incarnations;

    try {
      let reply: SyncReply | null = null;
      for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt++) {
        if (!owned()) return retired();
        try {
          reply = await api.sync(sendStubs, sendDeleted, { expectedRevision, incarnations: sendIncarnations, signal: requestController.signal });
          if (!owned()) return retired();
          break;
        } catch (e) {
          if (!owned()) return retired();
          if (!(e instanceof SyncConflictError) || attempt === MAX_CAS_RETRIES - 1 || !validReply(e.current)) {
            throw e;
          }
          // Server CAS rejected a stale expectedRevision: re-read fresh local state, fold with server's current state, and retry.
          const fresh = readWallSyncSnapshot();
          if (fresh.status !== "known") return failLocal(true, sendStubs.length);
          sendStubs = foldWall(fresh.stubs, e.current.stubs, e.current.deleted, sentAt, {
            localDeleted: fresh.deleted,
            localIncarnations: fresh.meta.incarnations,
            remoteIncarnations: e.current.incarnations,
          });
          sendDeleted = fresh.deleted;
          expectedRevision = e.current.revision;
          sendIncarnations = mergeIncarnations(fresh.meta.incarnations, e.current.incarnations);
        }
      }
      if (!owned()) return retired();
      if (!reply || !validReply(reply)) throw new Error("unreadable sync reply");
      remoteAcknowledged = true;
      // Server custody is distinct from local persistence. A local failure does not roll this acknowledgement back.
      for (const s of sendStubs) onServer.add(s.id);
      for (const s of reply.stubs) onServer.add(s.id);
      for (const id of reply.deleted) onServer.delete(id);

      const sentSet = new Set(sendDeleted);
      let committed = false;
      let mergedCount = 0;
      let sawLocalMutation = false;
      for (let localAttempt = 0; localAttempt < 3; localAttempt++) {
        if (!owned()) return retired();
        const current = readWallSyncSnapshot();
        if (current.status !== "known") return failLocal(true, sendStubs.length);
        if (current.meta.localRevision !== initial.meta.localRevision) sawLocalMutation = true;

        const merged = foldWall(current.stubs, reply.stubs, reply.deleted, sentAt, {
          localDeleted: current.deleted,
          localIncarnations: current.meta.incarnations,
          remoteIncarnations: reply.incarnations,
        });
        const remainingDeleted = current.deleted.filter((id) => {
          if (!sentSet.has(id)) return true;
          const sentInc = sendIncarnations[id] ?? 1;
          const curInc = current.meta.incarnations[id] ?? 1;
          return curInc > sentInc;
        });
        const nextMeta: WallMeta = {
          localRevision: current.meta.localRevision,
          ...(reply.revision !== undefined
            ? { serverRevision: reply.revision }
            : current.meta.serverRevision !== undefined
              ? { serverRevision: current.meta.serverRevision }
              : {}),
          incarnations: mergeIncarnations(current.meta.incarnations, reply.incarnations),
        };
        if (!owned()) return retired();
        const res = commitWallSync(merged, remainingDeleted, nextMeta, current.raw);
        if (res.ok) {
          committed = true;
          mergedCount = merged.length;
          break;
        }
        if (!res.casMismatch) {
          return failLocal(false, current.stubs.length);
        }
      }
      if (!owned()) return retired();
      if (!committed) return failLocal(false, sendStubs.length);
      if (sawLocalMutation) again = true;

      window.dispatchEvent(new CustomEvent(WALL_SYNCED, { detail: { count: mergedCount } }));
      if (!owned()) return retired();
      if (lastSynced !== true) flow("server_save", { kind: "sync", result: "saved" });
      lastSynced = true;
      return { ok: true, count: mergedCount, remoteAcknowledged: true };
    } catch (e) {
      if (!owned()) return retired();
      if (e instanceof ApiError && e.code === SAVING_OFF_CODE) markSavingOff();
      if (!owned()) return retired();
      flow("server_save", { kind: "sync", result: "failed", error_code: errorCode(e) });
      lastSynced = false;
      return { ok: false, count: sendStubs.length, ...(remoteAcknowledged ? { remoteAcknowledged: true } : {}) };
    }
  }).catch(e => {
    if (!owned()) return retired();
    let count = 0;
    try {
      const local = readWall();
      if (local.status === "known") count = local.stubs.length;
    } catch {
      // A lock failure still settles syncNow when the local count cannot be read.
    }
    if (!owned()) return retired();
    flow("server_save", { kind: "sync", result: "failed", error_code: errorCode(e) });
    lastSynced = false;
    return { ok: false, count };
  }).then(result => {
    if (!owned()) return retired();
    const tagged: SyncResultEvent = { ...result, ...accountTag };
    window.dispatchEvent(new CustomEvent<SyncResultEvent>(WALL_SYNC_RESULT, { detail: tagged }));
    return owned() ? tagged : retired();
  }).finally(() => {
    if (!owned()) return;
    running = null;
    controller = null;
    if (again) {
      again = false;
      schedule(0);
    }
  });
  return running;
}

let timer: ReturnType<typeof setTimeout> | null = null;
function schedule(ms: number) {
  const owner = generation;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    if (owner !== generation) return;
    timer = null;
    void syncNow();
  }, ms);
}

/** Start listening for changes and focus. Returns the stop function. Call only while signed in. */
export function startSync(): () => void {
  const owner = generation;
  const onChange = () => schedule(DEBOUNCE_MS);
  const onFocus = () => schedule(300);
  const onVisible = () => document.visibilityState === "visible" && onFocus();
  window.addEventListener(WALL_CHANGED, onChange);
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    window.removeEventListener(WALL_CHANGED, onChange);
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onVisible);
    if (owner !== generation) return;
    generation++;
    controller?.abort();
    controller = null;
    running = null;
    again = false;
    onServer.clear();
    lastSynced = null;
    if (timer) clearTimeout(timer);
    timer = null;
  };
}
