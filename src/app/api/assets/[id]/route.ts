import { getRequestContext } from "@/server/context";
import { checkOrigin, clientIp, isObject, json, limit, readJson, route } from "@/server/http";
import { requireStorage } from "@/server/index";
import { getOwnerAsset, removeOrRevokeOwnerAsset } from "@/server/assets";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/assets/[id]: returns metadata for a single asset owned by the caller (404 otherwise). */
export const GET = route(async (req: Request, ctx: Ctx) => {
  requireStorage();
  limit(`assets-read:ip:${clientIp(req)}`, 120, 60_000);
  const rc = await getRequestContext(req);
  const { id } = await ctx.params;
  return json({ asset: getOwnerAsset(rc, id) });
});

/** DELETE /api/assets/[id]: marks the caller's asset removed (or revoked via ?mode=revoked / body.mode). */
export const DELETE = route(async (req: Request, ctx: Ctx) => {
  requireStorage();
  checkOrigin(req);
  limit(`assets-delete:ip:${clientIp(req)}`, 60, 15 * 60_000);
  const rc = await getRequestContext(req);
  const { id } = await ctx.params;
  let mode: "removed" | "revoked" = new URL(req.url).searchParams.get("mode") === "revoked" ? "revoked" : "removed";
  try {
    const body = await readJson(req, 512);
    if (isObject(body) && body.mode === "revoked") mode = "revoked";
  } catch {
    /* optional body on DELETE */
  }
  return json(removeOrRevokeOwnerAsset(rc, id, mode));
});
