import { jsonLdEventIdentities, resolveJsonLdUrl } from "../jsonLd";
import type { Json } from "./tail";

/** Reject any recognizable event declaration that identifies a different provider event. */
export function hasMismatchedTailIdentity(
  node: Json,
  requested: { url: string; canonicalId: string },
  parse: (url: URL) => { kind: "event"; canonicalId: string } | { kind: "not_event" } | undefined,
  documentUrl = requested.url,
): boolean {
  for (const { raw, owner, isId, resolved } of jsonLdEventIdentities(node, documentUrl)) {
    if (!resolved) continue;
    try {
      // Ordinary document fragments are local labels. An explicit base can make
      // an ID fragment point at a different event, which must still be checked.
      if (raw.startsWith("#") &&
          resolveJsonLdUrl("", owner, documentUrl, isId) === new URL(documentUrl).href) continue;
      const match = parse(new URL(resolved));
      if (match?.kind === "event" && match.canonicalId !== requested.canonicalId) return true;
    } catch {
      // An unrecognized value does not rule out other identities.
    }
  }
  return false;
}
