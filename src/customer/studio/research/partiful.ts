import type { EventData } from "../types";
import { analyzeJsonLdEvents } from "./jsonLd";
import { cleanStr, extractMetaTag, extractTitleTag, mapSchemaOrgEvent, type Json } from "./adapters/schemaOrg";
import { isValidTimeZone } from "./dates";

const PARTIFUL_HOSTS = new Set(["partiful.com", "www.partiful.com"]);
const EVENT_PATH_RE = /^\/e\/([A-Za-z0-9_-]{4,64})\/?$/;

const US_REGION_TZ: Record<string, string> = {
  CA: "America/Los_Angeles",
  CALIFORNIA: "America/Los_Angeles",
  OR: "America/Los_Angeles",
  OREGON: "America/Los_Angeles",
  WA: "America/Los_Angeles",
  WASHINGTON: "America/Los_Angeles",
  NV: "America/Los_Angeles",
  NEVADA: "America/Los_Angeles",
  CO: "America/Denver",
  COLORADO: "America/Denver",
  AZ: "America/Phoenix",
  ARIZONA: "America/Phoenix",
  UT: "America/Denver",
  NM: "America/Denver",
  IL: "America/Chicago",
  ILLINOIS: "America/Chicago",
  TX: "America/Chicago",
  TEXAS: "America/Chicago",
  MN: "America/Chicago",
  WI: "America/Chicago",
  LA: "America/Chicago",
  TN: "America/Chicago",
  MO: "America/Chicago",
  NY: "America/New_York",
  "NEW YORK": "America/New_York",
  MA: "America/New_York",
  MASSACHUSETTS: "America/New_York",
  PA: "America/New_York",
  NJ: "America/New_York",
  CT: "America/New_York",
  DC: "America/New_York",
  FL: "America/New_York",
  FLORIDA: "America/New_York",
  GA: "America/New_York",
  VA: "America/New_York",
  NC: "America/New_York",
  MD: "America/New_York",
  OH: "America/New_York",
  MI: "America/New_York",
  HI: "Pacific/Honolulu",
  AK: "America/Anchorage",
};

const CITY_OR_COUNTRY_TZ: Record<string, string> = {
  "LOS ANGELES": "America/Los_Angeles",
  "SAN FRANCISCO": "America/Los_Angeles",
  SEATTLE: "America/Los_Angeles",
  "NEW YORK": "America/New_York",
  BROOKLYN: "America/New_York",
  CHICAGO: "America/Chicago",
  AUSTIN: "America/Chicago",
  DENVER: "America/Denver",
  TORONTO: "America/Toronto",
  VANCOUVER: "America/Vancouver",
  LONDON: "Europe/London",
  GB: "Europe/London",
  UK: "Europe/London",
  BERLIN: "Europe/Berlin",
  DE: "Europe/Berlin",
  PARIS: "Europe/Paris",
  FR: "Europe/Paris",
  SYDNEY: "Australia/Sydney",
  AU: "Australia/Sydney",
  RIO: "America/Sao_Paulo",
  "RIO DE JANEIRO": "America/Sao_Paulo",
  BR: "America/Sao_Paulo",
  SEOUL: "Asia/Seoul",
  KR: "Asia/Seoul",
  TOKYO: "Asia/Tokyo",
  JP: "Asia/Tokyo",
};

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
  const direct = cleanStr(node.timeZone);
  if (direct && isValidTimeZone(direct)) return direct;

  const loc = Array.isArray(node.location) ? node.location[0] : node.location;
  const addr = loc && typeof loc === "object" ? (loc as Json).address : undefined;
  const addrObj = addr && typeof addr === "object" ? (addr as Json) : undefined;
  if (!addrObj) return undefined;

  const region = cleanStr(addrObj.addressRegion)?.toUpperCase();
  const city = cleanStr(addrObj.addressLocality)?.toUpperCase();
  const country = cleanStr(
    typeof addrObj.addressCountry === "object" && addrObj.addressCountry
      ? (addrObj.addressCountry as Json).name
      : addrObj.addressCountry,
  )?.toUpperCase();

  if (region && (!country || country === "US" || country === "USA" || country === "UNITED STATES")) {
    if (US_REGION_TZ[region]) return US_REGION_TZ[region];
  }
  if (city && CITY_OR_COUNTRY_TZ[city]) return CITY_OR_COUNTRY_TZ[city];
  if (country && CITY_OR_COUNTRY_TZ[country]) return CITY_OR_COUNTRY_TZ[country];
  return undefined;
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
