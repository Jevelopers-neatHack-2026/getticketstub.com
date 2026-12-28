import type { Json } from "./tail";

/** Reject any recognizable event declaration that identifies a different provider event. */
export function hasMismatchedTailIdentity(
  node: Json,
  requested: { url: string; canonicalId: string },
  parse: (url: URL) => { kind: "event"; canonicalId: string } | { kind: "not_event" } | undefined,
): boolean {
  return [node.url, node["@id"]].some((raw) => {
    if (typeof raw !== "string" || !raw.trim() || raw.trim().startsWith("#")) return false;
    try {
      const match = parse(new URL(raw.trim(), requested.url));
      return match?.kind === "event" && match.canonicalId !== requested.canonicalId;
    } catch {
      return false;
    }
  });
}
