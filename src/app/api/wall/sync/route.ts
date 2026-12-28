import { readableGenerationHistory } from "@/customer/studio/generation/readable-history";
import type { Stub } from "@/customer/studio/types";
import { accountOf, getRequestContext, requireCapability } from "@/server/context";
import { HttpError, checkOrigin, errorJson, isObject, json, readJson, route } from "@/server/http";
import { getStorage, requireStorage } from "@/server/index";
import { AccountNotFoundError, LockedTypographyError } from "@/server/sqlite";
import { readStub } from "@/server/validate";

const MAX_BODY = 32 * 1024 * 1024; // stubs can still carry generated art as data URLs (moved to files on arrival); photos are dropped
const MAX_ITEMS = 1000;
const MAX_VERSIONS_PER_STUB = 200;
const MAX_CORRECTIONS_PER_STUB = 500;
const STUB_ID_RE = /^[\w.:-]+$/;

function parseExpectedRevision(v: unknown): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) {
    throw new HttpError(400, "bad_request", "Expected wall revision is not valid.");
  }
  return v;
}

function parseIncarnations(v: unknown): Record<string, number> | undefined {
  if (v === undefined) return undefined;
  if (!isObject(v)) throw new HttpError(400, "bad_request", "Incarnation map is not valid.");
  const entries = Object.entries(v);
  if (entries.length > MAX_ITEMS * 2) throw new HttpError(413, "too_large", "Too many incarnation entries.");
  const out: Record<string, number> = {};
  for (const [id, inc] of entries) {
    if (id.length < 1 || id.length > 128 || !STUB_ID_RE.test(id) || typeof inc !== "number" || !Number.isSafeInteger(inc) || inc < 1) {
      throw new HttpError(400, "bad_request", "An incarnation entry is not valid.");
    }
    out[id] = inc;
  }
  return out;
}

function assertSyncStubValid(stub: Stub): Stub {
  if (!readableGenerationHistory(stub)) {
    throw new HttpError(400, "bad_request", "A stub has an invalid or incomplete version history.");
  }
  if (stub.versions.length > MAX_VERSIONS_PER_STUB) {
    throw new HttpError(413, "too_large", "A stub has too many versions to sync.");
  }
  const versionIds = new Set<string>();
  for (const v of stub.versions) {
    if (v.id.length > 128 || (v.parentId !== undefined && v.parentId.length > 128)) {
      throw new HttpError(400, "bad_request", "A stub version id is too long.");
    }
    if (versionIds.has(v.id)) {
      throw new HttpError(400, "bad_request", "A stub has duplicate version ids.");
    }
    versionIds.add(v.id);
  }
  if (stub.currentVersionId.length < 1 || stub.currentVersionId.length > 128) {
    throw new HttpError(400, "bad_request", "A stub current version id is not valid.");
  }
  if (
    !Array.isArray(stub.event.facts) ||
    !stub.event.facts.every((f) => isObject(f) && typeof f.id === "string" && typeof f.label === "string" && typeof f.value === "string")
  ) {
    throw new HttpError(400, "bad_request", "A stub has an invalid event facts list.");
  }
  if (
    !Array.isArray(stub.personal.hiddenFields) ||
    !stub.personal.hiddenFields.every((x) => typeof x === "string") ||
    !Array.isArray(stub.personal.friends)
  ) {
    throw new HttpError(400, "bad_request", "A stub personalization record is incomplete.");
  }
  if (stub.wallAngle !== undefined && (typeof stub.wallAngle !== "number" || !Number.isFinite(stub.wallAngle))) {
    throw new HttpError(400, "bad_request", "A stub wall angle is not valid.");
  }
  if (
    (stub.wallX !== undefined && (typeof stub.wallX !== "number" || !Number.isFinite(stub.wallX))) ||
    (stub.wallY !== undefined && (typeof stub.wallY !== "number" || !Number.isFinite(stub.wallY)))
  ) {
    throw new HttpError(400, "bad_request", "A stub wall position is not valid.");
  }
  if (stub.torn !== undefined && typeof stub.torn !== "boolean") {
    throw new HttpError(400, "bad_request", "A stub torn state is not valid.");
  }
  if (stub.corrections !== undefined) {
    if (!Array.isArray(stub.corrections) || stub.corrections.length > MAX_CORRECTIONS_PER_STUB) {
      throw new HttpError(400, "bad_request", "A stub correction history is not valid.");
    }
    const outstanding: typeof stub.corrections = [];
    for (const c of stub.corrections) {
      if (
        !isObject(c) || typeof c.id !== "string" || c.id.length < 1 || typeof c.factId !== "string" || typeof c.at !== "string" ||
        (c.kind !== "correct" && c.kind !== "confirm" && c.kind !== "undo") || c.by !== "you" ||
        (c.clientEntityKey !== undefined && typeof c.clientEntityKey !== "string") ||
        (c.reason !== undefined && typeof c.reason !== "string") ||
        (c.unresolvedIdentity !== undefined && c.unresolvedIdentity !== true) ||
        (c.undoes !== undefined && typeof c.undoes !== "string") ||
        (c.kind === "undo" && (typeof c.undoes !== "string" || c.undoes.length === 0)) ||
        !isObject(c.original) || typeof c.original.value !== "string" || typeof c.original.label !== "string" ||
        typeof c.original.source !== "string" ||
        !["live", "sandbox", "simulated", "estimated", "pending", "customer"].includes(c.original.provenance as string) ||
        (c.original.confidence !== undefined && (typeof c.original.confidence !== "number" || !Number.isFinite(c.original.confidence))) ||
        (c.original.kept !== undefined && typeof c.original.kept !== "boolean") ||
        !isObject(c.corrected) || typeof c.corrected.value !== "string" || typeof c.corrected.label !== "string"
      ) {
        throw new HttpError(400, "bad_request", "A stub correction entry is not valid.");
      }
      // Unresolved records are audit-only and cannot add or consume correction authority.
      if (c.unresolvedIdentity) continue;
      if (c.kind !== "undo") {
        outstanding.push(c);
        continue;
      }
      const index = outstanding.findIndex((target) => {
        if (target.id !== c.undoes || target.factId !== c.factId) return false;
        if (target.clientEntityKey === c.clientEntityKey) return true;
        // A legacy source ID and a local key identify the same fact only when
        // the source ID is unambiguous and the key belongs to that fact.
        if (target.clientEntityKey && c.clientEntityKey) return false;
        const facts = stub.event.facts.filter((fact) => fact.id === c.factId);
        return facts.length === 1 && facts[0].clientEntityKey === (target.clientEntityKey ?? c.clientEntityKey);
      });
      if (index < 0) throw new HttpError(400, "bad_request", "A stub undo reference is not valid.");
      outstanding.splice(index, 1);
    }
  }
  return stub;
}

export const POST = route(async (req: Request) => {
  requireStorage();
  checkOrigin(req);
  const ctx = await getRequestContext(req);
  requireCapability(ctx, "wall.sync");
  const account = await accountOf(ctx); // the wall written is always the caller's own, whatever ids the body carries
  const body = await readJson(req, MAX_BODY);
  if (!isObject(body) || !Array.isArray(body.stubs) || !Array.isArray(body.deleted)) {
    throw new HttpError(400, "bad_request", "Send { stubs, deleted }.");
  }
  if (body.stubs.length > MAX_ITEMS || body.deleted.length > MAX_ITEMS) throw new HttpError(413, "too_large", "That's too many stubs to sync at once.");
  const expectedRevision = parseExpectedRevision(body.expectedRevision);
  const incarnations = parseIncarnations(body.incarnations);
  const now = Date.now();
  const stubs = body.stubs.map((s) => assertSyncStubValid(readStub(s, now)));
  const deleted = body.deleted.map((d) => {
    if (typeof d !== "string" || d.length < 1 || d.length > 128 || !STUB_ID_RE.test(d)) {
      throw new HttpError(400, "bad_request", "A deleted id is not valid.");
    }
    return d;
  });
  const storage = getStorage();
  try {
    const outcome = storage.syncWallCas
      ? await storage.syncWallCas(account.id, stubs, deleted, now, { expectedRevision, incarnations })
      : { ok: true as const, wall: await storage.syncWall(account.id, stubs, deleted, now) };
    if (!outcome.ok) {
      return errorJson(409, "conflict", "Your wall changed in another tab or device.", {
        stubs: outcome.current.stubs,
        deleted: outcome.current.deleted,
        ...(outcome.current.revision !== undefined ? { revision: outcome.current.revision } : {}),
        ...(outcome.current.incarnations ? { incarnations: outcome.current.incarnations } : {}),
        now,
      });
    }
    const wall = outcome.wall;
    return json({
      stubs: wall.stubs,
      deleted: wall.deleted,
      ...(wall.revision !== undefined ? { revision: wall.revision } : {}),
      ...(wall.incarnations ? { incarnations: wall.incarnations } : {}),
      now,
    });
  } catch (err) {
    if (err instanceof LockedTypographyError) throw new HttpError(400, "bad_request", err.message);
    if (err instanceof AccountNotFoundError) throw new HttpError(401, "unauthorized", "Sign in with an emailed link to do that.");
    throw err;
  }
});
