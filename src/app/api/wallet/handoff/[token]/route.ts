import { clientIp, json, limit, route } from "@/server/http";
import { requireStorage } from "@/server/index";
import { resolvePhoneHandoff } from "@/server/wallet";

/** GET /api/wallet/handoff/[token]: resolves an opaque short-lived phone-handoff token without desktop localStorage. */
export const GET = route(async (req: Request, ctx: { params: Promise<{ token: string }> }) => {
  requireStorage();
  limit(`wallet-handoff-read:ip:${clientIp(req)}`, 120, 60_000);
  const { token } = await ctx.params;
  return json(await resolvePhoneHandoff(token, req));
});
