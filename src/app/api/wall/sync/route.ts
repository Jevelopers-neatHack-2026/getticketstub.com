import { accountOf, getRequestContext, requireCapability } from "@/server/context";
import { HttpError, checkOrigin, errorJson, isObject, json, readJson, route } from "@/server/http";
import { getStorage, requireStorage } from "@/server/index";
import { LockedTypographyError } from "@/server/sqlite";
import { readStub } from "@/server/validate";

const MAX_BODY = 32 * 1024 * 1024; // stubs can still carry generated art as data URLs (moved to files on arrival); photos are dropped
const MAX_ITEMS = 1000;

function parseExpectedRevision(v: unknown): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) {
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
    if (id.length < 1 || id.length > 128 || !/^[\w.:-]+$/.test(id) || typeof inc !== "number" || !Number.isInteger(inc) || inc < 1) {
      throw new HttpError(400, "bad_request", "An incarnation entry is not valid.");
    }
    out[id] = inc;
  }
  return out;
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
  const stubs = body.stubs.map((s) => readStub(s, now));
  const deleted = body.deleted.map((d) => {
    if (typeof d !== "string" || d.length < 1 || d.length > 128) throw new HttpError(400, "bad_request", "A deleted id is not valid.");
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
    throw err;
  }
});
