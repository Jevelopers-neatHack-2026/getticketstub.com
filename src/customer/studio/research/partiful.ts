import type { EventData } from "../types";
import { analyzeJsonLdEvents } from "./jsonLd";
import { cleanStr, extractMetaTag, extractTitleTag, mapSchemaOrgEvent, type Json } from "./adapters/schemaOrg";
import { resolveEventTimeZone } from "./adapters/timezones";

const PARTIFUL_HOSTS = new Set(["partiful.com", "www.partiful.com"]);
const EVENT_PATH_RE = /^\/e\/([A-Za-z0-9_-]{4,64})\/?$/;

export interface PartifulEventLink {
  kind: "event";
  id: string;
  canonicalId: string;
  sourceRef: string;
  url: string;
}

export type PartifulUrlMatch = PartifulEventLink | { kind: "not_event"; message: string };

export const PARTIFUL_NOT_EVENT_MESSAGE =
  "Open a single Partiful event and copy its link. Profile and home pages cannot make one stub.";
export const PARTIFUL_PRIVATE_MESSAGE =
  "This Partiful invite is private. Ask the host for the details or enter them yourself.";

export function parsePartifulUrl(input: string | URL): PartifulUrlMatch | undefined {
  let url: URL;
  try {
    url = input instanceof URL ? input : new URL(/^[a-z][a-z0-9+.-]*:/i.test(input) ? input : `https://${input}`);
  } catch {
    return undefined;
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || (url.port && url.port !== "80" && url.port !== "443")) {
    return undefined;
  }
  const host = url.hostname.toLowerCase();
  if (!PARTIFUL_HOSTS.has(host)) return undefined;

  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: PARTIFUL_NOT_EVENT_MESSAGE };
  }

  const match = EVENT_PATH_RE.exec(url.pathname);
  if (match) {
    const id = match[1];
    return {
      kind: "event",
      id,
      canonicalId: `partiful:event:${id}`,
      sourceRef: `source:partiful-event-${id}`,
      url: `https://partiful.com/e/${id}`,
    };
  }
  return { kind: "not_event", message: PARTIFUL_NOT_EVENT_MESSAGE };
}

function resolvePartifulTimeZone(node: Json): string | undefined {
  const loc = Array.isArray(node.location) ? node.location[0] : node.location;
  const addr = loc && typeof loc === "object" ? (loc as Json).address : undefined;
  const addrObj = addr && typeof addr === "object" ? (addr as Json) : undefined;
  return resolveEventTimeZone({
    explicit: cleanStr(node.timeZone),
    region: addrObj ? cleanStr(addrObj.addressRegion) : undefined,
    city: addrObj ? cleanStr(addrObj.addressLocality) : undefined,
    country: addrObj
      ? cleanStr(typeof addrObj.addressCountry === "object" && addrObj.addressCountry ? (addrObj.addressCountry as Json).name : addrObj.addressCountry)
      : undefined,
  });
}

export type PartifulExtractResult =
  | { kind: "ok"; event: EventData; dateConfidence: number }
  | { kind: "not_event"; message: string }
  | { kind: "private_manual"; message: string }
  | undefined;

const PRIVATE_PARTIFUL_RE = /\b(?:private event|invite[- ]only|rsvp to see|request to join|guest approval required|partiful invite is private)\b/i;

/**
 * Extract a public Partiful event with UTC-to-local date conversion and street-address privacy redaction.
 * Private/invite-only pages answer with Partiful's explicit message + manual fallback; unverified
 * live private variants are documented as unverified in docs/support-matrix.md.
 */
export function partifulEvent(html: string, link: PartifulEventLink): PartifulExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: PARTIFUL_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind === "event") {
    for (const raw of [analysis.node.url, analysis.node["@id"]]) {
      if (typeof raw !== "string" || !raw.trim()) continue;
      try {
        const reference = parsePartifulUrl(new URL(raw.trim(), link.url));
        if (reference?.kind === "event" && reference.id !== link.id) {
          return { kind: "not_event", message: PARTIFUL_NOT_EVENT_MESSAGE };
        }
      } catch {
        // An invalid reference does not identify another Partiful event.
      }
    }
    const timeZone = resolvePartifulTimeZone(analysis.node);
    const mapped = mapSchemaOrgEvent(analysis.node, {
      sourceName: "Partiful",
      canonicalUrl: link.url,
      timeZone,
      uncertainUtcDateAlternatives: true,
      redactStreetAddress: true,
      includeRegionInCity: true,
      includeStatusFact: true,
      hiddenVenuePattern: /^(?:rsvp to see|shown after rsvp|address hidden)/i,
    });
    if (!mapped) return undefined;
    const dateFact = mapped.facts.find((f) => f.id === "date");
    return {
      kind: "ok",
      event: mapped,
      dateConfidence: dateFact?.confidence ?? 0.9,
    };
  }

  const title = extractMetaTag(html, "og:title") ?? extractTitleTag(html) ?? "";
  const desc = extractMetaTag(html, "og:description") ?? extractMetaTag(html, "description") ?? "";
  const visible = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ");
  if (PRIVATE_PARTIFUL_RE.test(`${title} ${desc} ${visible.slice(0, 2000)}`)) {
    return { kind: "private_manual", message: PARTIFUL_PRIVATE_MESSAGE };
  }

  return undefined;
}
