import { parse, type DefaultTreeAdapterMap } from "parse5";
import type { EventData } from "../types";
import { analyzeJsonLdEvents } from "./jsonLdStructured";
import { cleanStr, coerceHttpUrl, mapSchemaOrgEvent, physicalLocation, type Json } from "./adapters/schemaOrg";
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

function extractPostalCity(node: Json) {
  const description = cleanStr(node.description) ?? "";
  const match = /\b(\d{5})\s+([A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'-]{2,30})\b/.exec(description);
  if (!match) return undefined;
  const [, postalCode, raw] = match;
  const postalCity = raw === raw.toUpperCase() ? raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase() : raw;
  return { postalCode, postalCity };
}

function hasHtmlToken(value: string | undefined, token: string): boolean {
  return value?.toLowerCase().split(/[\t\n\f\r ]+/).includes(token) ?? false;
}

function hasContradictoryPageIdentity(html: string, link: WeezeventLink, documentUrl: string): boolean {
  let baseUrl = documentUrl;
  let foundBase = false;
  const declarations: string[] = [];
  const nodes: DefaultTreeAdapterMap["node"][] = [parse(html)];
  while (nodes.length) {
    const node = nodes.pop()!;
    // Template contents live in a separate fragment and are not active declarations.
    if ("childNodes" in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) nodes.push(node.childNodes[i]);
    }
    if (!("tagName" in node) || node.namespaceURI !== "http://www.w3.org/1999/xhtml") continue;
    const tag = node.tagName;
    if (tag !== "base" && tag !== "link" && tag !== "meta") continue;
    const attrs = new Map(node.attrs.map(({ name, value }) => [name, value]));
    if (tag === "base" && !foundBase && attrs.has("href")) {
      foundBase = true;
      try {
        const base = new URL(attrs.get("href")!, documentUrl);
        // HTML ignores these schemes but still counts the first base href.
        if (base.protocol !== "data:" && base.protocol !== "javascript:") baseUrl = base.href;
      } catch {
        // An invalid first base falls back to the document URL.
      }
    }
    const isCanonical = tag === "link" && hasHtmlToken(attrs.get("rel"), "canonical");
    const isOgUrl = tag === "meta" && hasHtmlToken(attrs.get("property"), "og:url");
    const value = attrs.get(isCanonical ? "href" : isOgUrl ? "content" : "");
    if (value !== undefined) declarations.push(value);
  }
  for (const value of declarations) {
    try {
      const resolved = new URL(value, baseUrl);
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
      // Match providerForUrl's handling of the DNS root dot.
      if (resolved.hostname.endsWith(".")) resolved.hostname = resolved.hostname.slice(0, -1);
      // Identify the provider before the fetch parser rejects user info or unsupported ports.
      if (CORPORATE_HOSTS.has(resolved.hostname)) return true;
      if (resolved.hostname !== MINISITE_HOST) continue;
      // Decode only slug characters; encoded separators and invalid escapes stay invalid.
      resolved.pathname = resolved.pathname.replace(/%[0-9a-f]{2}/gi, (escape) => {
        const char = String.fromCharCode(parseInt(escape.slice(1), 16));
        return /^[a-z0-9_-]$/i.test(char) ? char : escape;
      });
      const declared = parseWeezeventUrl(resolved);
      if (declared?.kind !== "event" || declared.canonicalId !== link.canonicalId) return true;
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
export function weezeventEvent(html: string, link: WeezeventLink, documentUrl = link.url): WeezeventExtractResult {
  if (hasContradictoryPageIdentity(html, link, documentUrl)) {
    return { kind: "not_event", message: WEEZEVENT_NOT_EVENT_MESSAGE };
  }
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: WEEZEVENT_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  const { attendance, address } = physicalLocation(analysis.node);
  const postal = attendance === "online" || (address.city && address.country) ? undefined : extractPostalCity(analysis.node);
  const city = address.city ?? postal?.postalCity;
  const postalConflict = !!(address.postalCode && postal && address.postalCode !== postal.postalCode);
  const timeZone = resolveEventTimeZone({
    ...address,
    explicit: cleanStr(analysis.node.timeZone),
    // Description-derived postcodes only refine the zone through a verified pair.
    city: !address.country && postalConflict ? undefined : address.city,
    postalCode: postalConflict ? undefined : address.postalCode ?? postal?.postalCode,
    postalCity: postalConflict ? undefined : postal?.postalCity ?? (address.postalCode ? address.city : undefined),
  });

  const event = mapSchemaOrgEvent(analysis.node, {
    sourceName: "Weezevent",
    canonicalUrl: link.url,
    extractDoors: true,
    includeStatusFact: true,
    timeZone,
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
