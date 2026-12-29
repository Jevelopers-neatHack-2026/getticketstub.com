import { getRequestContext } from "@/server/context";
import { recordEvent } from "@/server/event-log";
import { refOf } from "@/server/events";
import { HttpError, checkOrigin, clientIp, isObject, json, limit, readJson, route } from "@/server/http";
import { requireStorage } from "@/server/index";
import type { WalletProvider } from "@/server/storage";
import { getWalletOverview, issueWalletPass } from "@/server/wallet";
import { PKPASS_MIME } from "@/server/wallet-pass";

const STUB_ID = /^[\w.:-]{1,128}$/;

function parseProvider(v: unknown): WalletProvider {
  if (v === "apple" || v === "google") return v;
  throw new HttpError(400, "bad_request", "Choose Apple Wallet or Google Wallet.");
}

/** GET /api/wallet?stubId=...: provider availability, approval state, and persisted pass records (no secrets). */
export const GET = route(async (req: Request) => {
  limit(`wallet-read:ip:${clientIp(req)}`, 120, 60_000);
  const rawId = new URL(req.url).searchParams.get("stubId")?.trim();
  const stubId = rawId && STUB_ID.test(rawId) ? rawId : undefined;
  const ctx = await getRequestContext(req, stubId ? { kind: "stub", id: stubId } : undefined);
  return json(await getWalletOverview(ctx, stubId, req));
});

/** POST /api/wallet { stubId, provider, includeMemoryQr? }: issue or reissue a signed Apple .pkpass or Google Wallet save URL. */
export const POST = route(async (req: Request) => {
  requireStorage();
  checkOrigin(req);
  limit(`wallet-issue:ip:${clientIp(req)}`, 60, 15 * 60_000);
  const body = await readJson(req, 2048);
  if (!isObject(body) || typeof body.stubId !== "string" || !STUB_ID.test(body.stubId)) {
    throw new HttpError(400, "bad_request", "Send { stubId, provider }.");
  }
  const provider = parseProvider(body.provider);
  const includeMemoryQr = body.includeMemoryQr === true;
  const ctx = await getRequestContext(req, { kind: "stub", id: body.stubId });
  const result = await issueWalletPass(ctx, req, { stubId: body.stubId, provider, includeMemoryQr });

  await recordEvent(
    req,
    "wallet_pass_prepared",
    { provider, action: result.action, pass: refOf(result.pass.id) },
    { project: body.stubId, ctx },
  );

  if (result.kind === "apple") {
    return new Response(new Uint8Array(result.buffer), {
      status: 200,
      headers: {
        "content-type": PKPASS_MIME,
        "content-disposition": `attachment; filename="${result.filename}"`,
        "cache-control": "no-store",
        "x-ticketstub-pass-action": result.action,
      },
    });
  }

  return json({
    provider: "google",
    mode: result.mode,
    saveUrl: result.saveUrl,
    classId: result.classId,
    objectId: result.objectId,
    pass: result.pass,
    action: result.action,
  });
});
