import { getRequestContext, requireCapability } from "@/server/context";
import { recordEvent } from "@/server/event-log";
import { removeStoredFiles } from "@/server/files";
import { HttpError, checkOrigin, clientIp, isObject, json, limit, readJson, route } from "@/server/http";
import { getStorage, requireStorage } from "@/server/index";

// "Stop sharing": deletes the stub's share snapshot, so its link answers 404 from now on. Sharing again
// mints a new link. Only the owner (a stub on their wall, or one their device or account shared) can do it.
export const POST = route(async (req: Request) => {
  requireStorage();
  checkOrigin(req);
  limit(`revoke:ip:${clientIp(req)}`, 60, 15 * 60_000);
  const body = await readJson(req, 1024);
  if (!isObject(body) || typeof body.stubId !== "string") throw new HttpError(400, "bad_request", "Send { stubId }.");
  const ctx = await getRequestContext(req, { kind: "stub", id: body.stubId });
  requireCapability(ctx, "share.revoke"); // a stub that isn't theirs is a 404, exactly as if it did not exist
  const storage = getStorage();
  const { revoked, orphanFiles } = storage.revokeShareWithOrphans
    ? await storage.revokeShareWithOrphans(ctx.tenant.id, body.stubId)
    : { revoked: await storage.revokeShare(ctx.tenant.id, body.stubId), orphanFiles: [] };
  if (orphanFiles.length) removeStoredFiles(orphanFiles);
  await recordEvent(req, "share_revoked", { revoked }, { project: body.stubId, ctx });
  return json({ ok: true, revoked });
});
