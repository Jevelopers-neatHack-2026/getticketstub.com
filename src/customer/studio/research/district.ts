import type { EventData } from "../types";
import { analyzeJsonLdEvents } from "./jsonLd";
import { cleanStr, coerceHttpUrl, firstItem, mapSchemaOrgEvent, type Json } from "./adapters/schemaOrg";
import { resolveEventTimeZone } from "./adapters/timezones";

const IN_HOSTS = new Set(["district.in", "www.district.in"]);
const AE_HOSTS = new Set(["district.ae", "www.district.ae"]);
const BUY_TICKETS_SLUG_RE = /^([a-z0-9][a-z0-9-]*-buy-tickets)$/i;

export interface DistrictEventLink {
  kind: "event";
  region: "in" | "ae";
  slug: string;
  canonicalId: string;
  url: string;
}

export type DistrictUrlMatch = DistrictEventLink | { kind: "not_event"; message: string };

export const DISTRICT_NOT_EVENT_MESSAGE =
  "Open a District live event page (/events/...-buy-tickets) and copy its link. Listings, venue guides, categories, movies, and dining pages cannot make an event stub.";

export const DISTRICT_MOVIES_DINING_MESSAGE =
  "District movies and dining listings are outside TicketStub's live-event scope. Open a live concert, show, or sports event instead.";

/**
 * District by Zomato URL parser (#194):
 * - Recognizes `district.in` / `www.district.in` (canonical `www.district.in`) and `district.ae` / `www.district.ae`.
 * - Only `/events/{slug}-buy-tickets` paths are events.
 * - Refuses home, `/events/` listings, `/events/{venue}/venue-guide`, categories (`/events/comedy`), `/movies/...`,
 *   and `/dining/...` pre-fetch cleanly.
 */
export function parseDistrictUrl(input: string | URL): DistrictUrlMatch | undefined {
  const url = coerceHttpUrl(input);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase();
  const region = IN_HOSTS.has(host) ? "in" : AE_HOSTS.has(host) ? "ae" : undefined;
  if (!region) return undefined;
  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: DISTRICT_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  const first = segs[0]?.toLowerCase();
  if (first === "movies" || first === "dining") {
    return { kind: "not_event", message: DISTRICT_MOVIES_DINING_MESSAGE };
  }
  if (segs.length === 2 && first === "events" && BUY_TICKETS_SLUG_RE.test(segs[1])) {
    const slug = segs[1];
    const canonicalHost = region === "in" ? "www.district.in" : "www.district.ae";
    return {
      kind: "event",
      region,
      slug,
      canonicalId: `district:${region}:${slug.toLowerCase()}`,
      url: `https://${canonicalHost}/events/${slug}`,
    };
  }

  return { kind: "not_event", message: DISTRICT_NOT_EVENT_MESSAGE };
}

export type DistrictExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | undefined;

function cleanDistrictTitle(raw: string, city: string | undefined, node: Json): string {
  const match = raw.match(/\s+\|\s+([^|]+)$/);
  if (!match || !city) return raw;
  const suffix = match[1].trim();
  const address = (firstItem(node.location) as Json | undefined)?.address;
  // The captured Delhi address names both New Delhi and the Delhi region.
  const delhiRegion = city.toLowerCase() === "new delhi" && suffix.toLowerCase() === "delhi" &&
    (typeof address === "string"
      ? /(?:^|,)\s*Delhi(?:\s+\d{5,6})?\s*(?:,|$)/i.test(address)
      : !!address && typeof address === "object" && cleanStr((address as Json).addressRegion)?.toLowerCase() === "delhi");
  return suffix.toLowerCase() === city.toLowerCase() || delhiRegion ? raw.slice(0, match.index).trim() : raw;
}

function inferDistrictCity(node: Json): string | undefined {
  const loc = firstItem(node.location) as Json | undefined;
  const addr = loc?.address;
  if (addr && typeof addr === "object") {
    const locality = cleanStr((addr as Json).addressLocality);
    if (locality) return locality;
  }
  if (typeof addr === "string") {
    if (addr.includes(" - ")) {
      const parts = addr.split(" - ").map((s) => s.trim()).filter(Boolean);
      const city = parts.length >= 2 ? parts[parts.length - 2] : undefined;
      if (city && !/^(United Arab Emirates|India)$/i.test(city)) return city;
    }
    const commaParts = addr.split(",").map((s) => s.trim()).filter(Boolean);
    for (let i = commaParts.length - 1; i >= 0; i--) {
      if (/^(India|United Arab Emirates|UAE|\d{5,6})$/i.test(commaParts[i])) continue;
      if (/^(?:Delhi|Maharashtra|Karnataka|Telangana|Tamil Nadu|West Bengal|Haryana|Uttar Pradesh)\s+\d{5,6}$/i.test(commaParts[i])) {
        continue;
      }
      if (i > 0 && commaParts[i].length > 1 && commaParts[i].length < 40) return commaParts[i];
    }
  }
  return undefined;
}

/** Parses District Schema.org Event JSON-LD with IST/GST timezone conversion and city-hint title stripping (#194). */
export function districtEvent(html: string, link: DistrictEventLink): DistrictExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: DISTRICT_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  const inferredCity = inferDistrictCity(analysis.node);
  const timeZone =
    resolveEventTimeZone({
      country: link.region === "ae" ? "AE" : "IN",
      city: inferredCity,
    }) ?? (link.region === "ae" ? "Asia/Dubai" : "Asia/Kolkata");

  const event = mapSchemaOrgEvent(analysis.node, {
    sourceName: "District",
    canonicalUrl: link.url,
    extractDoors: true,
    includeStatusFact: true,
    timeZone,
  });
  if (!event) return undefined;

  event.title = cleanDistrictTitle(event.title, inferredCity, analysis.node);
  if (inferredCity && (!event.city || /\d{4,6}|^(Delhi|India|United Arab Emirates)$/i.test(event.city) || event.city.includes(" - "))) {
    event.city = inferredCity;
    const cityFact = event.facts.find((f) => f.id === "city");
    if (cityFact) {
      cityFact.label = inferredCity;
      cityFact.value = inferredCity;
    } else {
      event.facts.push({
        id: "city",
        label: inferredCity,
        value: inferredCity,
        source: "District",
        sourceUrl: link.url,
        confidence: 0.9,
        provenance: "live",
      });
    }
  }

  return { kind: "ok", event };
}
