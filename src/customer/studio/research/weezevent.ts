import type { EventData } from "../types";
import { analyzeJsonLdEvents, decodeHtmlEntities } from "./jsonLd";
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

function hasContradictoryPageIdentity(html: string, link: WeezeventLink): boolean {
  // Consume every start tag so tag-like text inside attributes is never scanned separately.
  // Ignore comments and raw text: markup inside scripts is not a page declaration.
  const tags = /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|template)\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\1\s*>|<([a-z][a-z0-9:-]*)(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  let baseUrl = link.url;
  let foundBase = false;
  const declarations: string[] = [];
  for (const match of html.matchAll(tags)) {
    if (!match[2]) continue;
    const tag = match[2].toLowerCase();
    if (tag !== "base" && tag !== "link" && tag !== "meta") continue;
    const attrs = new Map<string, string>();
    for (const attr of match[3].matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
      const name = attr[1].toLowerCase();
      if (!attrs.has(name)) attrs.set(name, decodeHtmlEntities(attr[2] ?? attr[3] ?? attr[4] ?? ""));
    }
    if (tag === "base" && !foundBase && attrs.has("href")) {
      foundBase = true;
      try {
        baseUrl = new URL(attrs.get("href")!, link.url).href;
      } catch {
        // An invalid first base falls back to the document URL.
      }
    }
    const isCanonical = tag === "link" &&
      (attrs.get("rel") ?? "").toLowerCase().split(/\s+/).includes("canonical");
    const isOgUrl = tag === "meta" && attrs.get("property")?.toLowerCase() === "og:url";
    const value = attrs.get(isCanonical ? "href" : isOgUrl ? "content" : "");
    if (value) declarations.push(value);
  }
  for (const value of declarations) {
    try {
      const declared = parseWeezeventUrl(new URL(value, baseUrl));
      if (declared && (declared.kind !== "event" || declared.canonicalId !== link.canonicalId)) return true;
    } catch {
      // An invalid URL does not declare a recognizable Weezevent destination.
    }
  }
  return false;
}

/**
 * Parses Weezevent Schema.org Event JSON-LD (#193).
 * Live capture 2026-12-24 (`my.weezevent.com/REIMS2026`): `+00:00` matches true UTC (`07:00+00:00` = `9h CEST`),
 * entities decode cleanly, and FR/CA postal city is backfilled when `addressLocality` is empty.
 */
export function weezeventEvent(html: string, link: WeezeventLink): WeezeventExtractResult {
  if (hasContradictoryPageIdentity(html, link)) {
    return { kind: "not_event", message: WEEZEVENT_NOT_EVENT_MESSAGE };
  }
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: WEEZEVENT_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  const loc = firstItem(analysis.node.location) as Json | undefined;
  const addr = loc?.address as Json | undefined;
  const city = cleanStr(addr?.addressLocality) ?? extractPostalCity(analysis.node);
  const country = cleanStr(addr?.addressCountry);
  const timeZone = resolveEventTimeZone({
    country,
    region: cleanStr(addr?.addressRegion),
    city,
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
