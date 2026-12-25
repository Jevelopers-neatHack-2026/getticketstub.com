import { getRequestContext } from "@/server/context";
import { recordEvent } from "@/server/event-log";
import { HttpError, checkOrigin, clientIp, isObject, json, limit, notFound, readJson, route } from "@/server/http";
import { requireStorage } from "@/server/index";
import type { WalletProvider } from "@/server/storage";
import { revokeWalletPass } from "@/server/wallet";

const STUB_ID = /^[\w.:-]{1,128}$/;

/** POST /api/wallet/revoke { stubId, provider }: marks the server pass record revoked (copies already saved on devices stay there). */
export const POST = route(async (req: Request) => {
  requireStorage();
  checkOrigin(req);
  limit(`wallet-revoke:ip:${clientIp(req)}`, 60, 15 * 60_000);
  const body = await readJson(req, 1024);
  if (!isObject(body) || typeof body.stubId !== "string" || !STUB_ID.test(body.stubId) || (body.provider !== "apple" && body.provider !== "google")) {
    throw new HttpError(400, "bad_request", "Send { stubId, provider }.");
  }
  const provider = body.provider as WalletProvider;
  const ctx = await getRequestContext(req, { kind: "stub", id: body.stubId });
  const outcome = await revokeWalletPass(ctx, body.stubId, provider);
  if (outcome === "missing") throw notFound();
  await recordEvent(req, "wallet_pass_revoked", { provider, already: outcome === "already" }, { project: body.stubId, ctx });
  return json({ ok: true, already: outcome === "already" });
});
