import type { Json } from "./tail";

/** Reject any recognizable event declaration that identifies a different provider event. */
export function hasMismatchedTailIdentity(
  node: Json,
  requested: { url: string; canonicalId: string },
  parse: (url: URL) => { kind: "event"; canonicalId: string } | { kind: "not_event" } | undefined,
  documentUrl = requested.url,
): boolean {
  const mismatches = (raw: unknown): boolean => {
    if (Array.isArray(raw)) return raw.some(mismatches);
    if (raw && typeof raw === "object") {
      return ["@id", "@value", "@set", "@list"].some((key) => mismatches((raw as Json)[key]));
    }
    if (typeof raw !== "string" || !raw.trim() || raw.trim().startsWith("#")) return false;
    try {
      const match = parse(new URL(raw.trim(), documentUrl));
      return match?.kind === "event" && match.canonicalId !== requested.canonicalId;
    } catch {
      return false;
    }
  };
  return [node.url, node["@id"]].some(mismatches);
}
