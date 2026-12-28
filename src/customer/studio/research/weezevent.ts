import type { EventData } from "../types";
import { analyzeJsonLdEvents } from "./jsonLd";
import { cleanStr, coerceHttpUrl, firstItem, mapSchemaOrgEvent, type Json } from "./adapters/schemaOrg";
import { resolveEventTimeZone } from "./adapters/timezones";

const MINISITE_HOST = "my.weezevent.com";
const CORPORATE_HOSTS = new Set([
  "weezevent.com",
  "www.weezevent.com",
  "billetterie.weezevent.com",
  "app.weezevent.com",
]);
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,199}$/i;
const RESERVED_MINISITE_PATHS = new Set(["_static", "static", "assets", "api", "favicon.ico", "robots.txt"]);

export interface WeezeventLink {
  kind: "event";
  slug: string;
  canonicalId: string;
  canonicalUrl: string;
  url: string;
}

export type WeezeventUrlMatch = WeezeventLink | { kind: "not_event"; message: string };

export const WEEZEVENT_NOT_EVENT_MESSAGE =
  "Open a Weezevent ticket page (my.weezevent.com/...) and copy its link. Marketing and home pages cannot make a stub.";

/**
 * Weezevent URL parser (#193):
 * - Recognizes customer minisite `https://my.weezevent.com/{slug}` (case-preserved fetch, lowercase key).
 * - Refuses corporate/marketing hosts (`weezevent.com`, `www.weezevent.com`), home, and static paths pre-fetch.
 */
export function parseWeezeventUrl(input: string | URL): WeezeventUrlMatch | undefined {
  const url = coerceHttpUrl(input);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase();

  if (CORPORATE_HOSTS.has(host)) {
    return { kind: "not_event", message: WEEZEVENT_NOT_EVENT_MESSAGE };
  }
  if (host !== MINISITE_HOST) return undefined;
  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: WEEZEVENT_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  if (segs.length === 1 && SLUG_RE.test(segs[0]) && !RESERVED_MINISITE_PATHS.has(segs[0].toLowerCase())) {
    const slug = segs[0];
    return {
      kind: "event",
      slug,
      canonicalId: `weezevent:event:${slug.toLowerCase()}`,
      canonicalUrl: `https://my.weezevent.com/${slug.toLowerCase()}`,
      url: `https://my.weezevent.com/${slug}`,
    };
  }

  return { kind: "not_event", message: WEEZEVENT_NOT_EVENT_MESSAGE };
}

export type WeezeventExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | undefined;

function extractPostalCity(node: Json): string | undefined {
  const description = cleanStr(node.description) ?? "";
  const frPostal = /\b\d{5}\s+([A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'-]{2,30})\b/.exec(description);
  if (!frPostal) return undefined;
  const raw = frPostal[1].trim();
  return raw === raw.toUpperCase() ? raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase() : raw;
}

/**
 * Parses Weezevent Schema.org Event JSON-LD (#193).
 * Live capture 2026-12-24 (`my.weezevent.com/REIMS2026`): `+00:00` matches true UTC (`07:00+00:00` = `9h CEST`),
 * entities decode cleanly, and FR/CA postal city is backfilled when `addressLocality` is empty.
 */
export function weezeventEvent(html: string, link: WeezeventLink): WeezeventExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: WEEZEVENT_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  const loc = firstItem(analysis.node.location) as Json | undefined;
  const addr = loc?.address as Json | undefined;
  const locality = cleanStr(addr?.addressLocality);
  const postalCity = locality ? undefined : extractPostalCity(analysis.node);
  const city = locality ?? postalCity;
  const country = cleanStr(addr?.addressCountry);
  const timeZone = resolveEventTimeZone({
    country,
    region: cleanStr(addr?.addressRegion),
    city: locality,
    postalCity,
  });

  const event = mapSchemaOrgEvent(analysis.node, {
    sourceName: "Weezevent",
    canonicalUrl: link.url,
    extractDoors: true,
    includeStatusFact: true,
    timeZone: timeZone ?? (country?.toUpperCase() === "FR" ? "Europe/Paris" : undefined),
    uncertainUtcDateAlternatives: true,
  });
  if (!event) return undefined;

  if (!event.city && city) {
    event.city = city;
    event.facts.push({
      id: "city",
      label: city,
      value: city,
      source: "Weezevent",
      sourceUrl: link.url,
      confidence: 0.9,
      provenance: "live",
    });
  }

  return { kind: "ok", event };
}
