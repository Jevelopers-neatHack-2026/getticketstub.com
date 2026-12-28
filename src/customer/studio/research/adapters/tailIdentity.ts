import { jsonLdEventIdentities, jsonLdKeywordValues, resolveJsonLdUrl } from "../jsonLd";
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
      return ["@id", "@value", "@set", "@list"].some((key) => {
        const iri = key === "@id" || (key !== "@value" && isId);
        return jsonLdKeywordValues(object, key).some((value) => mismatches(value, object, iri));
      });
    }
    if (typeof raw !== "string" || (!isId && !raw.trim())) return false;
    try {
      // Ordinary document fragments are local labels. An explicit base can make
      // an ID fragment point at a different event, which must still be checked.
      if (raw.trim().startsWith("#") &&
          resolveJsonLdUrl("", owner, documentUrl, isId) === new URL(documentUrl).href) return false;
      const resolved = resolveJsonLdUrl(raw.trim(), owner, documentUrl, isId);
      const match = resolved ? parse(new URL(resolved)) : undefined;
      return match?.kind === "event" && match.canonicalId !== requested.canonicalId;
    } catch {
      return false;
    }
  };
  return jsonLdEventIdentities(node).some(([raw, isId]) => mismatches(raw, node, isId));
}
