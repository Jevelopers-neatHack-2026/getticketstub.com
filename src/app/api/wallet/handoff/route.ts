import { getRequestContext } from "@/server/context";
import { recordEvent } from "@/server/event-log";
import { HttpError, checkOrigin, clientIp, isObject, json, limit, readJson, route } from "@/server/http";
import { requireStorage } from "@/server/index";
import type { WalletProvider } from "@/server/storage";
import { createPhoneHandoff } from "@/server/wallet";

const STUB_ID = /^[\w.:-]{1,128}$/;

/** POST /api/wallet/handoff { stubId, provider? }: mints a short-lived opaque phone-handoff link. */
export const POST = route(async (req: Request) => {
  requireStorage();
  checkOrigin(req);
  limit(`wallet-handoff:ip:${clientIp(req)}`, 60, 15 * 60_000);
  const body = await readJson(req, 1024);
  if (!isObject(body) || typeof body.stubId !== "string" || !STUB_ID.test(body.stubId)) {
    throw new HttpError(400, "bad_request", "Send { stubId }.");
  }
  const provider: WalletProvider | "any" =
    body.provider === "apple" || body.provider === "google" ? body.provider : "any";
  const ctx = await getRequestContext(req, { kind: "stub", id: body.stubId });
  const created = await createPhoneHandoff(ctx, body.stubId, provider);
  await recordEvent(req, "wallet_handoff_created", { provider }, { project: body.stubId, ctx });
  await recordEvent(req, "handoff_completed", { channel: "wallet", outcome: "created" }, { project: body.stubId, ctx });
  return json(created);
});
