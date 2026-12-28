import { ASSET_POLICY } from "@/customer/studio/assets/assets";
import { ensureDevice, getRequestContext, guestTenant } from "@/server/context";
import { HttpError, checkOrigin, clientIp, isObject, json, limit, readJson, route } from "@/server/http";
import { requireStorage } from "@/server/index";
import { listOwnerAssets, uploadOwnerAsset } from "@/server/assets";

const MAX_UPLOAD_BODY = Math.ceil((ASSET_POLICY.maxBytes * 4) / 3) + 8192;

/** GET /api/assets: lists only the caller's own uploaded assets (never another tenant's). */
export const GET = route(async (req: Request) => {
  requireStorage();
  limit(`assets-read:ip:${clientIp(req)}`, 120, 60_000);
  const ctx = await getRequestContext(req);
  return json({ assets: listOwnerAssets(ctx) });
});

/** POST /api/assets: validates magic-byte header, dimensions, and rights, and persists an owner-scoped asset version. */
export const POST = route(async (req: Request) => {
  requireStorage();
  checkOrigin(req);
  limit(`assets-write:ip:${clientIp(req)}`, 60, 15 * 60_000);
  let ctx = await getRequestContext(req);
  const body = await readJson(req, MAX_UPLOAD_BODY);
  if (!isObject(body) || typeof body.dataUrl !== "string" || typeof body.name !== "string") {
    throw new HttpError(400, "bad_request", "Send { dataUrl, name, scope, ownerDeclaredRights }.");
  }
  if (Object.hasOwn(body, "replaceAssetId") && typeof body.replaceAssetId !== "string") {
    throw new HttpError(400, "bad_request", "Replacement asset ID must be a string.");
  }
  const scope = body.scope === "organizer_event" || body.scope === "personal_stub" ? body.scope : "personal_stub";
  let setCookie: string | undefined;
  if (ctx.actor.kind === "anonymous" && scope === "personal_stub") {
    const dev = ensureDevice(req);
    const tenantId = guestTenant(dev.id);
    setCookie = dev.cookie;
    ctx = { ...ctx, actor: { kind: "guest", id: tenantId.slice("guest:".length) }, tenant: { id: tenantId } };
  }
  const asset = await uploadOwnerAsset(ctx, {
    dataUrl: body.dataUrl,
    name: body.name,
    declaredMime: typeof body.declaredMime === "string" ? body.declaredMime : undefined,
    scope,
    ownerDeclaredRights: body.ownerDeclaredRights === true,
    replaceAssetId: typeof body.replaceAssetId === "string" ? body.replaceAssetId : undefined,
    targetWidthIn: typeof body.targetWidthIn === "number" ? body.targetWidthIn : undefined,
  });
  return json({ asset }, { status: body.replaceAssetId !== undefined ? 200 : 201, headers: setCookie ? { "set-cookie": setCookie } : undefined });
});
