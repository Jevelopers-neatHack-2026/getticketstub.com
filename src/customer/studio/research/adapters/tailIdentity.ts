import { resolveJsonLdId, urlIsJsonLdId } from "../jsonLd";
import type { Json } from "./tail";

/** Reject any recognizable event declaration that identifies a different provider event. */
export function hasMismatchedTailIdentity(
  node: Json,
  requested: { url: string; canonicalId: string },
  parse: (url: URL) => { kind: "event"; canonicalId: string } | { kind: "not_event" } | undefined,
  documentUrl = requested.url,
): boolean {
  const mismatches = (raw: unknown, owner: Json, isId: boolean): boolean => {
    if (Array.isArray(raw)) return raw.some((entry) => mismatches(entry, owner, isId));
    if (raw && typeof raw === "object") {
      const object = raw as Json;
      return mismatches(object["@id"], object, true) ||
        mismatches(object["@value"], object, false) ||
        mismatches(object["@set"], object, isId) ||
        mismatches(object["@list"], object, isId);
    }
    if (typeof raw !== "string" || (!isId && !raw.trim())) return false;
    try {
      // Ordinary document fragments are local labels. An explicit base can make
      // an ID fragment point at a different event, which must still be checked.
      if (raw.trim().startsWith("#") && (!isId ||
          resolveJsonLdId("", owner, documentUrl) === new URL(documentUrl).href)) return false;
      const resolved = isId ? resolveJsonLdId(raw.trim(), owner, documentUrl) : new URL(raw.trim(), documentUrl).href;
      const match = resolved ? parse(new URL(resolved)) : undefined;
      return match?.kind === "event" && match.canonicalId !== requested.canonicalId;
    } catch {
      return false;
    }
  };
  return mismatches(node.url, node, urlIsJsonLdId(node)) || mismatches(node["@id"], node, true);
}
