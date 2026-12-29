import type { EventData, EventType, Fact, ReviewAsset } from "../../types";
import { analyzeJsonLdEvents, decodeHtmlEntities, type JsonLdAnalysis } from "../jsonLd";
import { guessDateRangeFromText, normalizeTimeZone, localCalendarDate } from "../dates";
import { cleanEventName } from "../names";
import { isUsOrAustralianRegion, normalizeEventCountry, resolveEventTimeZone } from "./timezones";
import { shiftCalendarDay } from "./schemaOrg";

export type Json = Record<string, unknown>;

export type TailExtractOutcome =
  | { kind: "ok"; event: EventData; dateConfidence?: number }
  | { kind: "not_event"; message: string }
  | { kind: "private_manual"; message: string }
  | undefined;

/** Parses an input into a public HTTP(S) URL without userinfo or non-standard ports. */
export function coercePublicHttpUrl(input: string | URL): URL | undefined {
  let url: URL;
  try {
    url = input instanceof URL ? new URL(input.href) : new URL(/^[a-z][a-z0-9+.-]*:/i.test(input) ? input : `https://${input}`);
  } catch {
    return undefined;
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || (url.port && url.port !== "80" && url.port !== "443")) {
    return undefined;
  }
  return url;
}

/** Converts a URL slug into a readable Title Case manual-entry suggestion. */
export function titleFromSlug(slug: string): string {
  const clean = slug
    .trim()
    .replace(/[-_]+at[-_]+/gi, " at ")
    .replace(/[-_]+/g, " ")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  return clean
    .split(" ")
    .map((w, i) => (i > 0 && /^(?:at|in|vs|and|of|the|for)$/i.test(w) ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ")
    .slice(0, 200);
}

// Only regions with one civil time zone are safe without a more precise venue.
const US_REGIONS = new Set([
  "CA", "CALIFORNIA", "WA", "WASHINGTON", "CO", "COLORADO", "UT", "NM",
  "IL", "ILLINOIS", "MN", "MINNESOTA", "WI", "MO", "NY", "NEW YORK",
  "MA", "MASSACHUSETTS", "NJ", "CT", "DC", "GA", "NC", "MD", "OH", "HI",
]);
const US = ["US", "USA", "UNITED STATES"];
const AU = ["AU", "AUSTRALIA"];
const CANADA = ["CA", "CANADA"];
const NZ = ["NZ", "NEW ZEALAND"];

// City names shared across time zones need a country or a matching region.
const CITY_ZONES: Record<string, { countries: string[]; regions: string[]; zone: string; standalone?: boolean }> = {
  AUCKLAND: { countries: NZ, regions: ["AUK", "AUCKLAND"], zone: "Pacific/Auckland", standalone: true },
  WELLINGTON: { countries: NZ, regions: ["WGN", "WELLINGTON"], zone: "Pacific/Auckland" },
  SYDNEY: { countries: AU, regions: ["NSW", "NEW SOUTH WALES"], zone: "Australia/Sydney" },
  MELBOURNE: { countries: AU, regions: ["VIC", "VICTORIA"], zone: "Australia/Melbourne" },
  BRISBANE: { countries: AU, regions: ["QLD", "QUEENSLAND"], zone: "Australia/Brisbane" },
  ADELAIDE: { countries: AU, regions: ["SA", "SOUTH AUSTRALIA"], zone: "Australia/Adelaide" },
  PERTH: { countries: AU, regions: ["WA", "WESTERN AUSTRALIA"], zone: "Australia/Perth" },
  EUCLA: { countries: AU, regions: ["WA", "WESTERN AUSTRALIA"], zone: "Australia/Eucla", standalone: true },
  VANCOUVER: { countries: CANADA, regions: ["BC", "BRITISH COLUMBIA"], zone: "America/Vancouver" },
  TORONTO: { countries: CANADA, regions: ["ON", "ONTARIO"], zone: "America/Toronto" },
  OTTAWA: { countries: CANADA, regions: ["ON", "ONTARIO"], zone: "America/Toronto" },
  MONTREAL: { countries: CANADA, regions: ["QC", "QUEBEC", "QUÉBEC"], zone: "America/Toronto" },
  "NEW YORK": { countries: US, regions: ["NY", "NEW YORK"], zone: "America/New_York" },
  BROOKLYN: { countries: US, regions: ["NY", "NEW YORK"], zone: "America/New_York" },
  "LOS ANGELES": { countries: US, regions: ["CA", "CALIFORNIA"], zone: "America/Los_Angeles" },
  "SAN FRANCISCO": { countries: US, regions: ["CA", "CALIFORNIA"], zone: "America/Los_Angeles" },
  SEATTLE: { countries: US, regions: ["WA", "WASHINGTON"], zone: "America/Los_Angeles" },
  CHICAGO: { countries: US, regions: ["IL", "ILLINOIS"], zone: "America/Chicago" },
  AUSTIN: { countries: US, regions: ["TX", "TEXAS"], zone: "America/Chicago" },
  DENVER: { countries: US, regions: ["CO", "COLORADO"], zone: "America/Denver" },
};
// These US city names also occur in other US time zones.
const US_CITIES_REQUIRING_REGION = new Set(["NEW YORK", "BROOKLYN", "LOS ANGELES", "SAN FRANCISCO", "SEATTLE", "CHICAGO", "AUSTIN", "DENVER"]);
// Perth, Tasmania is in a different time zone from Perth, Western Australia.
const AU_CITIES_REQUIRING_REGION = new Set(["PERTH"]);
const ALBERTA = ["AB", "ALBERTA"];
// All regions in these tables belong to countries outside SINGLE_ZONE_COUNTRIES.
const VENUE_REGIONS = new Set([...ALBERTA, ...Object.values(CITY_ZONES).flatMap(city => city.regions)]);

const DISTINCTIVE_CITIES: Record<string, { zone: string; countries: string[] }> = {
  TOKYO: { zone: "Asia/Tokyo", countries: ["JP", "JAPAN"] },
  OSAKA: { zone: "Asia/Tokyo", countries: ["JP", "JAPAN"] },
  SINGAPORE: { zone: "Asia/Singapore", countries: ["SG", "SINGAPORE"] },
  JOHANNESBURG: { zone: "Africa/Johannesburg", countries: ["ZA", "SOUTH AFRICA"] },
  "CAPE TOWN": { zone: "Africa/Johannesburg", countries: ["ZA", "SOUTH AFRICA"] },
  DURBAN: { zone: "Africa/Johannesburg", countries: ["ZA", "SOUTH AFRICA"] },
};
const SINGLE_ZONE_COUNTRIES: Record<string, string> = {
  GB: "Europe/London", UK: "Europe/London", "UNITED KINGDOM": "Europe/London",
  JP: "Asia/Tokyo", JAPAN: "Asia/Tokyo", SG: "Asia/Singapore", SINGAPORE: "Asia/Singapore",
  ZA: "Africa/Johannesburg", "SOUTH AFRICA": "Africa/Johannesburg",
};

/** Resolves a venue timezone only when the supplied evidence supports it. */
export function resolveTailTimeZone(opts: {
  explicit?: string;
  country?: string;
  region?: string;
  city?: string;
  fallback?: string;
}): string | undefined {
  const explicit = opts.explicit && normalizeTimeZone(opts.explicit);
  if (explicit) return explicit;
  const country = normalizeEventCountry(opts.country) ?? opts.country?.trim().toUpperCase();
  const region = opts.region?.trim().toUpperCase();
  const city = opts.city?.trim().toUpperCase();
  const match = city && CITY_ZONES[city];
  const distinctive = city ? DISTINCTIVE_CITIES[city] : undefined;
  if (match && country && !match.countries.includes(country)) {
    return undefined;
  }
  if (distinctive && country && !distinctive.countries.includes(country)) return undefined;
  if (match && (!country || match.countries.includes(country))) {
    if (region && !match.regions.includes(region)) return undefined;
    if (!region && city && (US_CITIES_REQUIRING_REGION.has(city) || AU_CITIES_REQUIRING_REGION.has(city))) return undefined;
    if (country || region || match.standalone) return match.zone;
  }
  if (region && country && US.includes(country) && US_REGIONS.has(region)) {
    return resolveEventTimeZone({ country: "US", region });
  }
  if (country && AU.includes(country) && region &&
      ["ACT", "VIC", "VICTORIA", "QLD", "QUEENSLAND", "SA", "TAS"].includes(region)) {
    return resolveEventTimeZone({ country: "AU", region });
  }
  if (country && CANADA.includes(country) && region && ALBERTA.includes(region)) {
    return "America/Edmonton";
  }
  if (country && SINGLE_ZONE_COUNTRIES[country]) {
    if (region && (VENUE_REGIONS.has(region) || isUsOrAustralianRegion(region))) return undefined;
    return SINGLE_ZONE_COUNTRIES[country];
  }
  if (city && !country && !region) return distinctive?.zone;
  // Currency and site defaults cannot disambiguate an incomplete address.
  if (country || region) return undefined;
  return opts.fallback ? normalizeTimeZone(opts.fallback) : undefined;
}

const cleanStr = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? decodeHtmlEntities(v) : undefined;

export function resolveTailExplicitTimeZone(node: Json): string | undefined {
  return resolveTailTimeZone({ explicit: cleanStr(node.timeZone) });
}

const first = (v: unknown): unknown => (Array.isArray(v) ? v[0] : v);

export function extractMeta(html: string, key: string): string | undefined {
  const active = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  for (const tag of active.matchAll(/<meta(?=\s|\/?>)(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const attrs = new Map<string, string>();
    const body = tag[0].slice(5, -1);
    for (const attr of body.matchAll(/([^\s=/'"<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      const name = attr[1].toLowerCase();
      if (!attrs.has(name)) attrs.set(name, attr[2] ?? attr[3] ?? attr[4] ?? "");
    }
    if ((attrs.get("property") ?? "").toLowerCase() !== key.toLowerCase() &&
        (attrs.get("name") ?? "").toLowerCase() !== key.toLowerCase()) continue;
    const content = attrs.get("content");
    if (content) return decodeHtmlEntities(content);
  }
  return undefined;
}

export function extractTitle(html: string): string | undefined {
  const active = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const m = active.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m?.[1] ? decodeHtmlEntities(m[1].replace(/\s+/g, " ")) : undefined;
}

function shortDate(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export function tailSchemaEventType(raw: unknown): EventType | undefined {
  const schemaTypes = (Array.isArray(raw) ? raw : [raw])
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.replace(/^https?:\/\/schema\.org\//, ""));
  if (schemaTypes.some((t) => /MusicEvent|Festival/.test(t))) return "concert";
  if (schemaTypes.some((t) => /SportsEvent/.test(t))) return "game";
  if (schemaTypes.some((t) => /TheaterEvent|ComedyEvent|DanceEvent|ScreeningEvent/.test(t))) return "show";
}

function inferType(raw: unknown, text: string, defaultType: EventType = "generic"): EventType {
  const schemaType = tailSchemaEventType(raw);
  if (schemaType) return schemaType;
  const t = text.toLowerCase();
  if (/\b(vs\.?|v\.?)\s|\bmatch\b|\bfixture\b|\bstadium\b/.test(t)) return "game";
  if (/\bconcert\b|\btour\b|\bgig\b|\bfestival\b|\blive music\b/.test(t)) return "concert";
  if (/\btheatre\b|\btheater\b|\bmusical\b|\bplay\b|\bstage\b|\bcomedy\b/.test(t)) return "show";
  return defaultType;
}

export function isOnlineAttendanceMode(mode: unknown): boolean {
  return typeof mode === "string" && /OnlineEventAttendanceMode/i.test(mode);
}

function isVirtualLocation(loc: unknown): boolean {
  if (!loc || typeof loc !== "object") return false;
  const rawTypes = (loc as Json)["@type"];
  const types = Array.isArray(rawTypes) ? rawTypes : [rawTypes];
  return types.some((t) => typeof t === "string" && /VirtualLocation/i.test(t));
}

function isMixedAttendanceMode(mode: unknown): boolean {
  return typeof mode === "string" && /MixedEventAttendanceMode/i.test(mode);
}

function isOnlineLocation(node: Json, venue?: string, address?: string): boolean {
  if (isOnlineAttendanceMode(node.eventAttendanceMode)) return true;
  const loc = first(node.location) as Json | string | undefined;
  if (isVirtualLocation(loc)) return true;
  return (venue ?? "").trim().toLowerCase() === "online" || (address ?? "").trim().toLowerCase() === "online";
}

function extractNodeLocation(node: Json): {
  online: boolean;
  venue?: string;
  city?: string;
  region?: string;
  country?: string;
} {
  const mixedAttendance = isMixedAttendanceMode(node.eventAttendanceMode);
  const locations = Array.isArray(node.location) ? node.location : node.location == null ? [] : [node.location];
  const firstLoc = first(node.location) as Json | string | undefined;
  const hasVirtualLocation = locations.some(isVirtualLocation);
  const onlineNamedLocations = locations.filter((loc) => {
    const name = typeof loc === "string" ? loc : loc && typeof loc === "object" ? (loc as Json).name : undefined;
    const address = loc && typeof loc === "object" ? (loc as Json).address : undefined;
    return (typeof name === "string" && name.trim().toLowerCase() === "online") ||
      (typeof address === "string" && address.trim().toLowerCase() === "online");
  });
  const physicalLocations = locations.filter((loc) => !isVirtualLocation(loc) && !onlineNamedLocations.includes(loc));
  // In mixed mode, use physical venue data only when exactly one physical entry exists.
  // In all other modes retain the adapter's established first-location behavior.
  const loc = (mixedAttendance
    ? physicalLocations.length === 1 ? physicalLocations[0] : undefined
    : firstLoc) as Json | string | undefined;
  const locObj = loc && typeof loc === "object" ? loc : undefined;
  const rawVenue = typeof loc === "string" ? cleanStr(loc) : cleanStr(locObj?.name);
  const addrRaw = locObj?.address;
  const addrObj = addrRaw && typeof addrRaw === "object" ? (addrRaw as Json) : undefined;
  const addrStr = typeof addrRaw === "string" ? cleanStr(addrRaw) : undefined;
  const online = mixedAttendance
    ? !loc && (hasVirtualLocation || onlineNamedLocations.length > 0)
    : isOnlineLocation(node, rawVenue, addrStr);

  const venue = !online && rawVenue && rawVenue.toLowerCase() !== "online" ? rawVenue : undefined;
  const city = !online ? addrObj
    ? cleanStr(addrObj.addressLocality)
    : addrStr && addrStr.toLowerCase() !== "online"
      ? cleanStr(addrStr.split(",").slice(-2, -1)[0] ?? addrStr)
      : undefined : undefined;
  const region = !online && addrObj ? cleanStr(addrObj.addressRegion) : undefined;
  const country = !online && addrObj
    ? cleanStr(typeof addrObj.addressCountry === "object" && addrObj.addressCountry ? (addrObj.addressCountry as Json).name : addrObj.addressCountry)
    : undefined;

  return { online, venue, city, region, country };
}

export function isTailOnlineEvent(node: Json): boolean {
  return extractNodeLocation(node).online;
}

/** Resolves a schema.org Event node's venue timezone using the same location extraction as `mapTailSchemaEvent`. */
export function resolveTailNodeTimeZone(node: Json, fallback?: string): string | undefined {
  const { country, region, city } = extractNodeLocation(node);
  return resolveTailExplicitTimeZone(node) ?? resolveTailTimeZone({ country, region, city, fallback });
}

export function mapTailSchemaEvent(
  node: Json,
  opts: {
    sourceName: string;
    canonicalUrl: string;
    defaultTimeZone?: string;
    timeZoneOverride?: string | null;
    defaultType?: EventType;
    stripTitleSuffixRe?: RegExp;
  },
): EventData | undefined {
  const rawName = cleanStr(node.name);
  let title = rawName ? cleanEventName(rawName) : undefined;
  if (title && opts.stripTitleSuffixRe) title = title.replace(opts.stripTitleSuffixRe, "").trim();
  if (!title) return undefined;

  const { online, venue, city, country } = extractNodeLocation(node);

  const knownTimeZone = opts.timeZoneOverride === null ? undefined :
    opts.timeZoneOverride ?? resolveTailNodeTimeZone(node);
  const timeZone = opts.timeZoneOverride === null ? undefined :
    knownTimeZone ?? resolveTailNodeTimeZone(node, opts.defaultTimeZone);
  const dateISO = localCalendarDate(node.startDate, timeZone);
  const endISO = localCalendarDate(node.endDate, timeZone);
  const needsUtcConfirm = !!(dateISO && !knownTimeZone && typeof node.startDate === "string" && /(?:Z|[+-]00:?00)$/i.test(node.startDate.trim()));
  const uncertainEnd = !!(endISO && !knownTimeZone && typeof node.endDate === "string" && /(?:Z|[+-]00:?00)$/i.test(node.endDate.trim()));
  const utcDate = needsUtcConfirm ? localCalendarDate(node.startDate) : undefined;
  const alternatives = dateISO && utcDate ? [...new Set([
    shiftCalendarDay(utcDate, -1), utcDate, shiftCalendarDay(utcDate, 1),
    shiftCalendarDay(dateISO, -1), dateISO, shiftCalendarDay(dateISO, 1),
  ])].sort() : undefined;
  const type = inferType(node["@type"], `${title} ${cleanStr(node.description) ?? ""}`, opts.defaultType);

  const makeFact = (id: string, label: string, value = label, kept?: boolean): Fact => ({
    id,
    label,
    value,
    source: opts.sourceName,
    sourceUrl: opts.canonicalUrl,
    confidence: 0.9,
    provenance: "live",
    ...(kept ? { kept: true } : {}),
  });

  const facts: Fact[] = [];
  if (dateISO) facts.push({
    ...makeFact("date", shortDate(dateISO), dateISO, !needsUtcConfirm),
    ...(needsUtcConfirm ? { confidence: 0.5, alternatives } : {}),
  });
  if (dateISO && endISO && (endISO > dateISO || uncertainEnd)) {
    facts.push({ ...makeFact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`), ...(needsUtcConfirm || uncertainEnd ? { confidence: 0.5 } : {}) });
  }
  if (online) facts.push(makeFact("attendance", "Online event", "Online"));
  if (venue) facts.push(makeFact("venue", venue));
  if (city) facts.push(makeFact("city", city));
  if (country && !online) facts.push(makeFact("country", country));

  const org = first(node.organizer) as Json | string | undefined;
  const orgName = typeof org === "string" ? cleanStr(org) : cleanStr(org?.name);
  if (orgName) facts.push(makeFact("organizer", `Hosted by ${orgName}`, orgName));

  const image = first(node.image);
  const imageUrl = typeof image === "string" ? image : cleanStr((image as Json | undefined)?.url);
  const assets: ReviewAsset[] | undefined =
    imageUrl && /^https?:\/\//i.test(imageUrl)
      ? [{ id: "cover", label: `${opts.sourceName} event image`, sourceUrl: imageUrl, status: "unknown", reason: `Referenced from ${opts.sourceName}.` }]
      : undefined;

  return {
    type,
    title,
    venue,
    city,
    dateISO,
    sourceUrl: opts.canonicalUrl,
    facts,
    ...(assets ? { assets } : {}),
  };
}

const SHELL_TITLE_RE = /^(?:loading\.{0,3}|embed|home|just a moment\.{0,3}|attention required!?)$/i;

/** Extracts event data from `og:title` / `og:description` only when clear, non-marketing metadata exists. */
export function extractTailOpenGraphEvent(
  html: string,
  opts: {
    sourceName: string;
    canonicalUrl: string;
    defaultType?: EventType;
    marketingTitlePattern?: RegExp;
    stripTitleSuffixRe?: RegExp;
  },
): { event: EventData; dateConfidence: number } | undefined {
  const rawTitle = extractMeta(html, "og:title") ?? extractTitle(html);
  if (!rawTitle) return undefined;
  if (opts.marketingTitlePattern?.test(rawTitle) || SHELL_TITLE_RE.test(rawTitle.trim())) return undefined;
  let title = cleanEventName(rawTitle);
  if (opts.stripTitleSuffixRe) title = title.replace(opts.stripTitleSuffixRe, "").trim();
  if (!title || SHELL_TITLE_RE.test(title)) return undefined;

  const desc = extractMeta(html, "og:description") ?? "";
  const combined = `${rawTitle} ${desc}`;
  const guessed = guessDateRangeFromText(combined);
  const dateISO = guessed?.startISO;
  if (!dateISO) return undefined;

  const makeFact = (id: string, label: string, value = label): Fact => ({
    id,
    label,
    value,
    source: opts.sourceName,
    sourceUrl: opts.canonicalUrl,
    confidence: 0.75,
    provenance: "live",
  });

  const facts: Fact[] = [makeFact("date", shortDate(dateISO), dateISO)];
  if (guessed?.endISO && guessed.endISO > dateISO) {
    facts.push(makeFact("date_range", `${shortDate(dateISO)} – ${shortDate(guessed.endISO)}`, `${dateISO} – ${guessed.endISO}`));
  }

  return {
    dateConfidence: 0.75,
    event: {
      type: inferType([], combined, opts.defaultType),
      title,
      dateISO,
      sourceUrl: opts.canonicalUrl,
      facts,
    },
  };
}

/** Checks JSON-LD on non-event marketing HTML (`WebSite`, `Organization`, `Corporation`, `ItemList`) cleanly. */
export function analyzeTailHtml(html: string, url: string, requestedUrl = url, matchesRequested?: (url: string) => boolean | undefined): JsonLdAnalysis {
  return analyzeJsonLdEvents(html, url, requestedUrl, matchesRequested);
}
