import type { EventData, EventType, Fact, ReviewAsset } from "../../types";
import { analyzeJsonLdEvents, decodeHtmlEntities, type JsonLdAnalysis } from "../jsonLd";
import { guessDateRangeFromText, isValidTimeZone, localCalendarDate } from "../dates";
import { cleanEventName } from "../names";
import { normalizeEventCountry, normalizeEventRegion, resolveEventTimeZone, resolveTicketbudTimeZone } from "./timezones";

export type Json = Record<string, unknown>;

export type TailExtractOutcome =
  | { kind: "ok"; event: EventData; dateConfidence?: number }
  | { kind: "not_event"; message: string; code?: "multiple_performances" }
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

const TAIL_TIMEZONES: Record<string, string> = {
  AU: "Australia/Sydney",
  AUSTRALIA: "Australia/Sydney",
  SYDNEY: "Australia/Sydney",
  MELBOURNE: "Australia/Melbourne",
  BRISBANE: "Australia/Brisbane",
  PERTH: "Australia/Perth",
  ADELAIDE: "Australia/Adelaide",
  NZ: "Pacific/Auckland",
  "NEW ZEALAND": "Pacific/Auckland",
  AUCKLAND: "Pacific/Auckland",
  WELLINGTON: "Pacific/Auckland",
  GB: "Europe/London",
  UK: "Europe/London",
  "UNITED KINGDOM": "Europe/London",
  LONDON: "Europe/London",
  ZA: "Africa/Johannesburg",
  "SOUTH AFRICA": "Africa/Johannesburg",
  JOHANNESBURG: "Africa/Johannesburg",
  "CAPE TOWN": "Africa/Johannesburg",
  DURBAN: "Africa/Johannesburg",
  JP: "Asia/Tokyo",
  JAPAN: "Asia/Tokyo",
  TOKYO: "Asia/Tokyo",
  OSAKA: "Asia/Tokyo",
  SG: "Asia/Singapore",
  SINGAPORE: "Asia/Singapore",
  CA: "America/Toronto",
  CANADA: "America/Toronto",
  TORONTO: "America/Toronto",
  VANCOUVER: "America/Vancouver",
  US: "America/New_York",
  USA: "America/New_York",
  "UNITED STATES": "America/New_York",
  "NEW YORK": "America/New_York",
  BROOKLYN: "America/New_York",
  "LOS ANGELES": "America/Los_Angeles",
  "SAN FRANCISCO": "America/Los_Angeles",
  SEATTLE: "America/Los_Angeles",
  CHICAGO: "America/Chicago",
  AUSTIN: "America/Chicago",
  DENVER: "America/Denver",
  NY: "America/New_York",
  NJ: "America/New_York",
  CA_US: "America/Los_Angeles",
  TX: "America/Chicago",
  IL: "America/Chicago",
  WA: "America/Los_Angeles",
  MA: "America/New_York",
};

/** Resolves a best-effort IANA timezone for event regions covered by Wave P-C2. */
export function resolveTailTimeZone(opts: {
  explicit?: string;
  country?: string;
  region?: string;
  city?: string;
  fallback?: string;
}): string | undefined {
  if (opts.explicit && isValidTimeZone(opts.explicit)) return opts.explicit;
  const city = opts.city?.trim().toUpperCase();
  const region = opts.region?.trim().toUpperCase();
  const country = opts.country?.trim().toUpperCase();
  if (city && TAIL_TIMEZONES[city]) return TAIL_TIMEZONES[city];
  if (region === "CA" && (country === "US" || country === "USA" || country === "UNITED STATES")) {
    return "America/Los_Angeles";
  }
  if (region && TAIL_TIMEZONES[region]) return TAIL_TIMEZONES[region];
  if (country && TAIL_TIMEZONES[country]) return TAIL_TIMEZONES[country];
  return opts.fallback;
}

const cleanStr = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? decodeHtmlEntities(v) : undefined;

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

function inferType(schemaTypes: string[], text: string, defaultType: EventType = "generic"): EventType {
  if (schemaTypes.some((t) => /MusicEvent|Festival/.test(t))) return "concert";
  if (schemaTypes.some((t) => /SportsEvent/.test(t))) return "game";
  if (schemaTypes.some((t) => /TheaterEvent|ComedyEvent|DanceEvent|ScreeningEvent/.test(t))) return "show";
  const t = text.toLowerCase();
  if (/\b(vs\.?|v\.?)\s|\bmatch\b|\bfixture\b|\bstadium\b/.test(t)) return "game";
  if (/\bconcert\b|\btour\b|\bgig\b|\bfestival\b|\blive music\b/.test(t)) return "concert";
  if (/\btheatre\b|\btheater\b|\bmusical\b|\bplay\b|\bstage\b|\bcomedy\b/.test(t)) return "show";
  return defaultType;
}

function isOnlineLocation(node: Json, venue?: string, address?: string): boolean {
  const mode = typeof node.eventAttendanceMode === "string" ? node.eventAttendanceMode : "";
  if (/OnlineEventAttendanceMode/i.test(mode)) return true;
  const loc = first(node.location) as Json | string | undefined;
  const types = loc && typeof loc === "object" ? (Array.isArray(loc["@type"]) ? loc["@type"] : [loc["@type"]]) : [];
  if (types.some((t) => typeof t === "string" && /VirtualLocation/i.test(t))) return true;
  return (venue ?? "").trim().toLowerCase() === "online" || (address ?? "").trim().toLowerCase() === "online";
}

export function extractNodeLocation(node: Json): {
  online: boolean;
  venue?: string;
  city?: string;
  region?: string;
  country?: string;
} {
  const loc = first(node.location) as Json | string | undefined;
  const locObj = loc && typeof loc === "object" ? loc : undefined;
  const rawVenue = typeof loc === "string" ? cleanStr(loc) : cleanStr(locObj?.name);
  const addrRaw = locObj?.address;
  const addrObj = addrRaw && typeof addrRaw === "object" ? (addrRaw as Json) : undefined;
  const addrStr = typeof addrRaw === "string" ? cleanStr(addrRaw) : undefined;
  const online = isOnlineLocation(node, rawVenue, addrStr);

  const venue = !online && rawVenue && rawVenue.toLowerCase() !== "online" ? rawVenue : undefined;
  const city = !online
    ? addrObj
      ? cleanStr(addrObj.addressLocality)
      : addrStr && addrStr.toLowerCase() !== "online"
        ? cleanStr(addrStr.split(",").slice(-2, -1)[0] ?? addrStr)
        : undefined
    : undefined;
  const region = !online && addrObj ? cleanStr(addrObj.addressRegion) : undefined;
  const country = !online && addrObj
    ? cleanStr(typeof addrObj.addressCountry === "object" && addrObj.addressCountry ? (addrObj.addressCountry as Json).name : addrObj.addressCountry)
    : undefined;

  return { online, venue, city, region, country };
}

/** Resolves a schema.org Event node's venue timezone using the same location extraction as `mapTailSchemaEvent`. */
export function resolveTailNodeTimeZone(node: Json, fallback?: string, reliableOnly = false): string | undefined {
  return locationTimeZone(extractNodeLocation(node), fallback, reliableOnly);
}

function locationTimeZone(
  { country, region, city }: ReturnType<typeof extractNodeLocation>,
  fallback?: string,
  reliableOnly = false,
) {
  if (!reliableOnly) return resolveTailTimeZone({ country, region, city, fallback });
  const locality = city?.trim().toUpperCase();
  const australianRegion = region && normalizeEventRegion(region, "AU");
  if ((!country || normalizeEventCountry(country) === "AU") &&
      ((locality === "PERTH" && (!region || australianRegion === "WA")) ||
       (locality === "ADELAIDE" && (!region || australianRegion === "SA")))) {
    return TAIL_TIMEZONES[locality];
  }
  if (region) region = normalizeEventRegion(region, country);
  return resolveEventTimeZone({ country, region, city }) ?? resolveTicketbudTimeZone({ country, region, city });
}

export function mapTailSchemaEvent(
  node: Json,
  opts: {
    sourceName: string;
    canonicalUrl: string;
    defaultTimeZone?: string;
    defaultType?: EventType;
    convertOffsets?: boolean;
    reliableTimeZoneOnly?: boolean;
    stripTitleSuffixRe?: RegExp;
  },
): EventData | undefined {
  const rawName = cleanStr(node.name);
  let title = rawName ? cleanEventName(rawName) : undefined;
  if (title && opts.stripTitleSuffixRe) title = title.replace(opts.stripTitleSuffixRe, "").trim();
  if (!title) return undefined;

  const location = extractNodeLocation(node);
  const { online, venue, city, country } = location;

  const timeZone = locationTimeZone(location, opts.defaultTimeZone, opts.reliableTimeZoneOnly);
  const dateISO = localCalendarDate(node.startDate, timeZone, opts);
  const endISO = localCalendarDate(node.endDate, timeZone, opts);
  const schemaTypes = (Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]])
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.replace(/^https?:\/\/schema\.org\//, ""));
  const type = inferType(schemaTypes, `${title} ${cleanStr(node.description) ?? ""}`, opts.defaultType);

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
  if (dateISO) facts.push(makeFact("date", shortDate(dateISO), dateISO, true));
  if (dateISO && endISO && endISO > dateISO) {
    facts.push(makeFact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`));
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
