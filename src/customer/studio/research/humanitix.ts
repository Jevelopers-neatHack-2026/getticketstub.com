import type { EventData } from "../types";
import { analyzeJsonLdEvents } from "./jsonLd";
import { cleanStr, extractMetaTag, mapSchemaOrgEvent, type Json } from "./adapters/schemaOrg";
import { resolveEventTimeZone } from "./adapters/timezones";

const EVENT_HOST = "events.humanitix.com";
const LANDING_HOSTS = new Set([
  "humanitix.com",
  "www.humanitix.com",
  "humanitix.com.au",
  "www.humanitix.com.au",
  "humanitix.co.nz",
  "www.humanitix.co.nz",
  "humanitix.co.uk",
  "www.humanitix.co.uk",
]);

const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,127}$/;
const RESERVED_EVENT_ROOTS = new Set(["host", "hosts", "search", "explore", "login", "signin", "signup", "help", "about"]);

export interface HumanitixEventLink {
  kind: "event";
  slug: string;
  canonicalId: string;
  sourceRef: string;
  url: string;
}

export type HumanitixUrlMatch = HumanitixEventLink | { kind: "not_event"; message: string };

export const HUMANITIX_NOT_EVENT_MESSAGE =
  "Open a single Humanitix event and copy its link. Country landing and search pages cannot make one stub.";

export function parseHumanitixUrl(input: string | URL): HumanitixUrlMatch | undefined {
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
  if (LANDING_HOSTS.has(host)) {
    return { kind: "not_event", message: HUMANITIX_NOT_EVENT_MESSAGE };
  }
  if (host !== EVENT_HOST) return undefined;

  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: HUMANITIX_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  if (
    (segs.length === 1 || (segs.length === 2 && segs[1].toLowerCase() === "tickets")) &&
    !RESERVED_EVENT_ROOTS.has(segs[0].toLowerCase()) &&
    SLUG_RE.test(segs[0])
  ) {
    const slug = segs[0];
    return {
      kind: "event",
      slug,
      canonicalId: `humanitix:event:${slug.toLowerCase()}`,
      sourceRef: `source:humanitix-event-${slug}`,
      url: `https://events.humanitix.com/${slug}`,
    };
  }
  return { kind: "not_event", message: HUMANITIX_NOT_EVENT_MESSAGE };
}

function resolveHumanitixTimeZone(node: Json, html: string): string | undefined {
  const loc = Array.isArray(node.location) ? node.location[0] : node.location;
  const addr = loc && typeof loc === "object" ? (loc as Json).address : undefined;
  const addrObj = addr && typeof addr === "object" ? (addr as Json) : undefined;
  const tzMatch = /\b((?:Australia|Pacific|America|Europe|Asia)\/[A-Za-z_]+)\b/.exec(html);

  return resolveEventTimeZone({
    explicit: cleanStr(node.timeZone) ?? tzMatch?.[1],
    country: addrObj
      ? cleanStr(typeof addrObj.addressCountry === "object" && addrObj.addressCountry ? (addrObj.addressCountry as Json).name : addrObj.addressCountry)
      : undefined,
    region: addrObj ? cleanStr(addrObj.addressRegion) : undefined,
    city: addrObj ? cleanStr(addrObj.addressLocality) : undefined,
  });
}

export type HumanitixExtractResult =
  | { kind: "ok"; event: EventData; dateConfidence: number }
  | { kind: "not_event"; message: string }
  | undefined;

export function humanitixEvent(html: string, link: HumanitixEventLink): HumanitixExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: HUMANITIX_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  const timeZone = resolveHumanitixTimeZone(analysis.node, html);
  const mapped = mapSchemaOrgEvent(analysis.node, {
    sourceName: "Humanitix",
    canonicalUrl: link.url,
    timeZone,
    uncertainUtcDateAlternatives: true,
    includeStatusFact: true,
  });
  if (!mapped) return undefined;

  // Humanitix meta description carries `hosted by {Host}.` when JSON-LD organizer is omitted.
  if (!mapped.facts.some((f) => f.id === "organizer")) {
    const desc = extractMetaTag(html, "description") ?? "";
    const hostMatch = /\bhosted by ([^.]+)\./i.exec(desc);
    const host = hostMatch?.[1]?.trim();
    if (host) {
      mapped.facts.push({
        id: "organizer",
        label: `Hosted by ${host}`,
        value: host,
        source: "Humanitix",
        sourceUrl: link.url,
        confidence: 0.85,
        provenance: "live",
      });
    }
  }

  const dateFact = mapped.facts.find((f) => f.id === "date");
  return {
    kind: "ok",
    event: mapped,
    dateConfidence: dateFact?.confidence ?? 0.9,
  };
}
