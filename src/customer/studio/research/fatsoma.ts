import type { EventData } from "../types";
import { analyzeJsonLdEvents, jsonLdIdentityReferences } from "./jsonLd";
import { cleanStr, coerceHttpUrl, firstItem, mapSchemaOrgEvent, readAddressCountry, type Json } from "./adapters/schemaOrg";
import { isSplitUSState, normalizeEventCountry, resolveEventTimeZone } from "./adapters/timezones";

const FATSOMA_HOSTS = new Set(["fatsoma.com", "www.fatsoma.com"]);
const CODE_RE = /^[a-z0-9]{8}$/i;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,199}$/i;

export interface FatsomaEventLink {
  kind: "event";
  code: string;
  canonicalId: string;
  canonicalUrl: string;
  url: string;
}

export type FatsomaUrlMatch = FatsomaEventLink | { kind: "not_event"; message: string };

export const FATSOMA_NOT_EVENT_MESSAGE =
  "Open a single Fatsoma event (/e/...) and copy its link. Home, organiser, and /discover pages cannot make a stub.";

/**
 * Fatsoma URL parser (#190):
 * - Recognizes `fatsoma.com` / `www.fatsoma.com` `/e/{code}/{slug}` (and `/e/{code}`), canonicalizing
 *   on the 8-character `{code}` (`https://www.fatsoma.com/e/{code}`).
 * - Refuses home, `/discover`, organiser `/p/...`, and other non-event paths pre-fetch.
 */
export function parseFatsomaUrl(input: string | URL): FatsomaUrlMatch | undefined {
  const url = coerceHttpUrl(input);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase();
  if (!FATSOMA_HOSTS.has(host)) return undefined;
  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: FATSOMA_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  if ((segs.length === 2 || segs.length === 3) && segs[0].toLowerCase() === "e" && CODE_RE.test(segs[1])) {
    if (segs[2] && !SLUG_RE.test(segs[2])) {
      return { kind: "not_event", message: FATSOMA_NOT_EVENT_MESSAGE };
    }
    const code = segs[1].toLowerCase();
    return {
      kind: "event",
      code,
      canonicalId: `fatsoma:event:${code}`,
      canonicalUrl: `https://www.fatsoma.com/e/${code}`,
      url: segs[2] ? `https://www.fatsoma.com/e/${code}/${segs[2]}` : `https://www.fatsoma.com/e/${code}`,
    };
  }

  return { kind: "not_event", message: FATSOMA_NOT_EVENT_MESSAGE };
}

export type FatsomaExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | undefined;

function cleanFatsomaTitle(raw: string): string {
  const stripped = raw
    .replace(/\p{Extended_Pictographic}[\uFE0E\uFE0F\u200D]*/gu, " ")
    .replace(/[!‼️]{2,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripped.length >= 3 ? stripped : raw.trim();
}

function inferFatsomaTimeZone(node: Json): string | undefined {
  const loc = firstItem(node.location) as Json | undefined;
  const addr = loc?.address as Json | undefined;
  const country = readAddressCountry(addr?.addressCountry);
  const region = cleanStr(addr?.addressRegion);
  const city = cleanStr(addr?.addressLocality);
  const resolved = resolveEventTimeZone({ explicit: cleanStr(node.timeZone), country, region, city });
  if (resolved) return resolved;
  const countryCode = normalizeEventCountry(country);

  // A title or currency cannot disambiguate an ambiguous region in the address.
  if (!country && region?.toUpperCase() === "DE") return undefined;
  if ((!country || countryCode === "US") && isSplitUSState(region)) return undefined;

  const title = cleanStr(node.name) ?? "";
  const stateMatch = /,\s*(NJ|NY|MA|PA|CT|CA|TX|FL|IL|WA)\b/i.exec(title);
  if (stateMatch && (!country || countryCode === "US")) {
    return resolveEventTimeZone({ country: "US", region: stateMatch[1], city });
  }

  const offers = Array.isArray(node.offers) ? node.offers : node.offers ? [node.offers] : [];
  const gbpOffer = offers.some((o) => o && typeof o === "object" && (o as Json).priceCurrency === "GBP");
  if (gbpOffer && (!country || countryCode === "GB")) return "Europe/London";

  return undefined;
}

/**
 * Parses Fatsoma Schema.org Event JSON-LD (#190).
 * Live capture verification (2026-12-24): Fatsoma emits true UTC `Z` instants (`22:00Z` matching `22:00 GMT`),
 * so converting `Z` into UK (`Europe/London`) or US (`America/New_York`) prevents off-by-one UTC day bugs.
 */
export function fatsomaEvent(html: string, link: FatsomaEventLink, pageUrl = link.url): FatsomaExtractResult {
  const analysis = analyzeJsonLdEvents(html, pageUrl, {
    resolveLocalBases: true,
    requestedUrl: link.url,
    eventUrlIdentity: (url) => {
      const match = parseFatsomaUrl(url);
      return match?.kind === "event" ? match.canonicalId : undefined;
    },
  });
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: FATSOMA_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  for (const { raw, base } of jsonLdIdentityReferences(analysis.copies, analysis.documentBase)) {
    const url = URL.parse(raw, base);
    const identity = url && parseFatsomaUrl(url);
    if (identity?.kind === "event" && identity.code !== link.code) {
      return { kind: "not_event", message: FATSOMA_NOT_EVENT_MESSAGE };
    }
  }

  const timeZone = inferFatsomaTimeZone(analysis.node);
  const event = mapSchemaOrgEvent(analysis.node, {
    sourceName: "Fatsoma",
    canonicalUrl: link.canonicalUrl,
    extractDoors: true,
    includeStatusFact: true,
    timeZone,
    uncertainUtcDateAlternatives: true,
  });
  if (!event) return undefined;

  event.title = cleanFatsomaTitle(event.title);
  return { kind: "ok", event };
}
