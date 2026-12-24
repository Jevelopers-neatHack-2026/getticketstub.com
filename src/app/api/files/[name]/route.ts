import { FILE_NAME, readStoredFile } from "@/server/files";
import { getRequestContext, requireCapability } from "@/server/context";
import { getStorage, requireStorage } from "@/server/index";
import { notFound, route } from "@/server/http";

// Art files by content hash. Only strict content-hash filenames are served, and only to an owning
// account/guest device or while referenced by an active share, public wall, or organizer claim.
export const GET = route(async (req: Request, ctx: { params: Promise<{ name: string }> }) => {
  requireStorage();
  const rc = await getRequestContext(req);
  requireCapability(rc, "file.read");
  const name = (await ctx.params).name;
  if (!FILE_NAME.test(name)) throw notFound();
  const actorTenant = rc.actor.kind === "anonymous" ? null : rc.tenant.id;
  if (!(await getStorage().canReadFile(name, actorTenant))) throw notFound();
  const file = readStoredFile(name);
  if (!file) throw notFound();
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      "content-type": file.type,
      "content-length": String(file.bytes.length),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
});
