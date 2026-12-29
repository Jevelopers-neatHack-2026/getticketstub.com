import type { EventData, EventType, Fact } from "../types";
import { isValidTimeZone, localCalendarDate } from "./dates";
import { decodeHtmlEntities, findJsonLdEvents } from "./jsonLd";

const RESERVED_SEGMENTS = new Set([
  "about",
  "account",
  "accounts",
  "admin",
  "api",
  "blog",
  "careers",
  "cart",
  "categories",
  "checkout",
  "cities",
  "contact",
  "dashboard",
  "discover",
  "events",
  "explore",
  "faq",
  "favicon.ico",
  "fr",
  "help",
  "jobs",
  "legal",
  "login",
  "orders",
  "organization",
  "organizations",
  "orgs",
  "press",
  "pricing",
  "privacy",
  "profile",
  "profiles",
  "register",
  "robots.txt",
  "search",
  "sell",
  "signin",
  "signup",
  "sitemap",
  "sitemap.xml",
  "support",
  "terms",
  "tickets",
  "venues",
]);

const SHOWPASS_HOSTS = new Set(["showpass.com", "www.showpass.com"]);
const BAD_PATH_ESCAPES = /%(?:2f|5c|00)/i;
const HOME_TITLES = /^(?:create\s+amazing\s+experiences|showpass(?:\s*[|–—-].*)?|sell\s+tickets(?:\s+online)?(?:\s*[|–—-].*)?)$/i;

export interface ShowpassEventLink {
  kind: "event";
  slug: string;
  locale: "en" | "fr";
  /** Stable identity shared across `/{slug}/` and `/fr/{slug}/`. */
  canonicalId: string;
  url: string;
}

/**
 * Recognise Showpass (`showpass.com` / `www.showpass.com`) event URLs (`/{slug}/` and `/fr/{slug}/`).
 * Refuses `/`, `/fr/`, reserved marketing/account paths, and multi-segment paths as `not_event`.
 */
export function parseShowpassUrl(input: string | URL): ShowpassEventLink | { kind: "not_event" } | undefined {
  let url: URL;
  try {
    url = input instanceof URL ? input : new URL(/^[a-z][a-z0-9+.-]*:/i.test(input) ? input : `https://${input}`);
  } catch {
    return undefined;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port || !SHOWPASS_HOSTS.has(host)) {
    return undefined;
  }

  const rawSegments = url.pathname.split("/").filter(Boolean);
  if (rawSegments.some((s) => BAD_PATH_ESCAPES.test(s))) return { kind: "not_event" };

  let segments: string[];
  try {
    segments = rawSegments.map((s) => decodeURIComponent(s));
  } catch {
    return { kind: "not_event" };
  }
  if (segments.some((s) => /[\\/\x00-\x1f\x7f]/.test(s))) return { kind: "not_event" };

  if (segments.length === 0) return { kind: "not_event" };

  if (segments.length === 1) {
    const slug = segments[0];
    if (!slug || RESERVED_SEGMENTS.has(slug.toLowerCase())) return { kind: "not_event" };
    return {
      kind: "event",
      slug,
      locale: "en",
      canonicalId: `showpass:event:${slug.toLowerCase()}`,
      url: `https://www.showpass.com/${encodeURIComponent(slug)}/`,
    };
  }

  if (segments.length === 2 && segments[0].toLowerCase() === "fr") {
    const slug = segments[1];
    if (!slug || RESERVED_SEGMENTS.has(slug.toLowerCase())) return { kind: "not_event" };
    return {
      kind: "event",
      slug,
      locale: "fr",
      canonicalId: `showpass:event:${slug.toLowerCase()}`,
      url: `https://www.showpass.com/fr/${encodeURIComponent(slug)}/`,
    };
  }

  return { kind: "not_event" };
}

type Json = Record<string, unknown>;

const nonEmpty = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined;
  const decoded = decodeHtmlEntities(v).trim();
  return decoded || undefined;
};

function shortDate(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

function cleanShowpassTitle(raw: string): string {
  return raw
    .replace(/\s*[|–—-]\s*Showpass(?:\s*[|–—-].*)?$/i, "")
    .replace(/^Tickets\s+for\s+/i, "")
    .trim();
}

function metaContent(html: string, key: string): string | undefined {
  const active = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]*content=["']([^"']*)["']`, "i");
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${key}["']`, "i");
  const m = active.match(re1) ?? active.match(re2);
  return m?.[1] ? nonEmpty(m[1]) : undefined;
}

function titleTag(html: string): string | undefined {
  const active = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const m = active.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m?.[1] ? nonEmpty(m[1].replace(/\s+/g, " ")) : undefined;
}

function canonicalLink(html: string): string | undefined {
  const active = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const m =
    active.match(/<link\b[^>]*\brel=["']canonical["'][^>]*\bhref=["']([^"']+)["']/i) ??
    active.match(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\brel=["']canonical["']/i);
  return m?.[1] ? nonEmpty(m[1]) : undefined;
}

function isHomeOrNonEventPage(html: string): boolean {
  const rawTitle = metaContent(html, "og:title") ?? titleTag(html) ?? "";
  if (HOME_TITLES.test(cleanShowpassTitle(rawTitle)) || HOME_TITLES.test(rawTitle.trim())) return true;
  for (const candidate of [metaContent(html, "og:url"), canonicalLink(html)]) {
    if (!candidate) continue;
    const parsed = parseShowpassUrl(candidate);
    if (parsed?.kind === "not_event") return true;
  }
  return false;
}

function inferType(hint: string): EventType {
  const t = hint.toLowerCase();
  if (/musicevent|festival|\bconcert\b|\btour\b|\bgig\b|\bdj\b|\blive music\b/.test(t)) return "concert";
  if (/sportsevent|\bvs\.?\b|\bmatch\b|\bgame\b|\bleague\b|\bstadium\b/.test(t)) return "game";
  if (/theaterevent|comedyevent|danceevent|\bcomedy\b|\btheatre\b|\btheater\b|\bshow\b|\bimprov\b/.test(t)) return "show";
  return "generic";
}

function extractBalancedJson(source: string, startIndex: number): string | undefined {
  const open = source[startIndex];
  if (open !== "{" && open !== "[") return undefined;
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIndex; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return source.slice(startIndex, i + 1);
    }
  }
  return undefined;
}

function collectJsonPayloads(html: string): unknown[] {
  const payloads: unknown[] = [];
  const active = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  for (const match of active.matchAll(/<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = match[1];
    const body = match[2].trim();
    if (!body) continue;
    const isJsonScript = /\btype\s*=\s*(?:"application\/json"|'application\/json'|application\/json)/i.test(attrs) || /\bid\s*=\s*(?:"__NEXT_DATA__"|'__NEXT_DATA__')/i.test(attrs);
    if (isJsonScript) {
      try {
        payloads.push(JSON.parse(body));
      } catch {
        /* ignore malformed script JSON */
      }
      continue;
    }
    if (!/starts_on|startDate|addressLocality|timezone|__INITIAL_STATE__|__NUXT__|__SHOWPASS__/i.test(body)) continue;
    for (const assign of body.matchAll(/(?:window\.[A-Za-z0-9_$.]+|(?:const|let|var)\s+[A-Za-z0-9_$]+)\s*=\s*([{\[])/g)) {
      const idx = (assign.index ?? 0) + assign[0].length - 1;
      const slice = extractBalancedJson(body, idx);
      if (!slice) continue;
      try {
        payloads.push(JSON.parse(slice));
      } catch {
        /* ignore non-JSON object literal */
      }
    }
  }
  return payloads;
}

interface ExtractedEmbedded {
  title: string;
  startRaw?: string;
  endRaw?: string;
  timeZone?: string;
  venue?: string;
  city?: string;
  country?: string;
  typeHint: string;
  slug?: string;
}

function readTimezone(obj: Json, venueObj?: Json, locationObj?: Json): string | undefined {
  for (const candidate of [
    obj.timezone,
    obj.time_zone,
    obj.iana_timezone,
    obj.tz,
    venueObj?.timezone,
    venueObj?.time_zone,
    locationObj?.timezone,
    locationObj?.time_zone,
  ]) {
    if (typeof candidate === "string" && candidate.trim() && isValidTimeZone(candidate.trim())) {
      return candidate.trim();
    }
  }
  return undefined;
}

function extractEmbeddedCandidates(root: unknown, out: ExtractedEmbedded[], depth = 0): void {
  if (depth > 8 || !root || typeof root !== "object") return;
  if (Array.isArray(root)) {
    for (const item of root) extractEmbeddedCandidates(item, out, depth + 1);
    return;
  }
  const obj = root as Json;
  const name = nonEmpty(obj.name) ?? nonEmpty(obj.title) ?? nonEmpty(obj.event_name);
  const startRaw = nonEmpty(obj.starts_on) ?? nonEmpty(obj.start_date) ?? nonEmpty(obj.startDate) ?? nonEmpty(obj.start_time) ?? nonEmpty(obj.startTime);
  const venueObj = obj.venue && typeof obj.venue === "object" && !Array.isArray(obj.venue) ? (obj.venue as Json) : undefined;
  const locationObj = obj.location && typeof obj.location === "object" && !Array.isArray(obj.location) ? (obj.location as Json) : undefined;
  const addrObj =
    (locationObj?.address && typeof locationObj.address === "object" ? (locationObj.address as Json) : undefined) ??
    (venueObj?.address && typeof venueObj.address === "object" ? (venueObj.address as Json) : undefined) ??
    (obj.address && typeof obj.address === "object" ? (obj.address as Json) : undefined);

  const venue = nonEmpty(venueObj?.name) ?? nonEmpty(locationObj?.name) ?? nonEmpty(obj.venue_name) ?? (typeof obj.venue === "string" ? nonEmpty(obj.venue) : undefined);
  const city =
    nonEmpty(addrObj?.addressLocality) ??
    nonEmpty(venueObj?.city) ??
    nonEmpty(locationObj?.city) ??
    nonEmpty(obj.addressLocality) ??
    nonEmpty(obj.city);
  const countryRaw = addrObj?.addressCountry ?? venueObj?.country ?? locationObj?.country ?? obj.addressCountry ?? obj.country;
  const country = typeof countryRaw === "object" && countryRaw ? nonEmpty((countryRaw as Json).name) : nonEmpty(countryRaw);
  const timeZone = readTimezone(obj, venueObj, locationObj);

  if (name && (startRaw || venue || city)) {
    out.push({
      title: name,
      startRaw,
      endRaw: nonEmpty(obj.ends_on) ?? nonEmpty(obj.end_date) ?? nonEmpty(obj.endDate) ?? nonEmpty(obj.end_time),
      timeZone,
      venue,
      city,
      country,
      typeHint: [nonEmpty(obj.category), nonEmpty(obj.type), nonEmpty(obj.description), name].filter(Boolean).join(" "),
      slug: nonEmpty(obj.slug),
    });
  }

  for (const [key, val] of Object.entries(obj)) {
    // These objects describe a candidate's place, not additional events.
    if (key === "venue" || key === "location" || key === "address") continue;
    if (val && typeof val === "object") extractEmbeddedCandidates(val, out, depth + 1);
  }
}

function buildEvent(
  link: ShowpassEventLink,
  data: { title: string; dateISO?: string; endISO?: string; venue?: string; city?: string; country?: string; type: EventType; confidence: number },
): EventData {
  const fact = (id: string, label: string, value = label): Fact => ({
    id,
    label,
    value,
    source: "Showpass",
    sourceUrl: link.url,
    confidence: data.confidence,
    provenance: "live",
  });
  const facts: Fact[] = [];
  if (data.dateISO) facts.push({ ...fact("date", shortDate(data.dateISO), data.dateISO), kept: true });
  if (data.dateISO && data.endISO && data.endISO > data.dateISO) {
    facts.push(fact("date_range", `${shortDate(data.dateISO)} – ${shortDate(data.endISO)}`, `${data.dateISO} – ${data.endISO}`));
  }
  if (data.venue) facts.push(fact("venue", data.venue));
  if (data.city) facts.push(fact("city", data.city));
  if (data.country) facts.push(fact("country", data.country));

  return {
    type: data.type,
    title: data.title,
    ...(data.venue ? { venue: data.venue } : {}),
    ...(data.city ? { city: data.city } : {}),
    ...(data.dateISO ? { dateISO: data.dateISO } : {}),
    sourceUrl: link.url,
    facts,
  };
}

/**
 * Extract one Showpass event from HTML:
 * 1. Refuse home/marketing pages outright.
 * 2. Prefer Schema.org Event JSON-LD or embedded page data with IANA timezone local dates.
 * 3. Fall back to Open Graph / `<title>` only at low confidence (0.5), never inventing a date.
 */
export function showpassEvent(html: string, link: ShowpassEventLink): EventData | undefined {
  if (isHomeOrNonEventPage(html)) return undefined;

  const jsonLdNodes = findJsonLdEvents(html);
  if (jsonLdNodes.length === 1) {
    const node = jsonLdNodes[0];
    for (const identity of [node.url, node["@id"]]) {
      if (identity === undefined) continue;
      if (typeof identity !== "string") return undefined;
      if (!identity.trim()) continue;
      let resolved: URL;
      try {
        resolved = new URL(identity, link.url);
      } catch {
        return undefined;
      }
      const parsed = parseShowpassUrl(resolved);
      if (parsed && (parsed.kind !== "event" || parsed.canonicalId !== link.canonicalId)) return undefined;
    }
    if (!Array.isArray(node.location) || node.location.length <= 1) {
      const title = nonEmpty(node.name);
      if (title) {
        const location = Array.isArray(node.location) ? node.location[0] : node.location;
        const place = location && typeof location === "object" ? (location as Json) : undefined;
        const timeZone = readTimezone(node, undefined, place);
        const dateISO = localCalendarDate(node.startDate, timeZone);
        const endISO = localCalendarDate(node.endDate, timeZone);
        const venue = typeof location === "string" ? nonEmpty(location) : nonEmpty(place?.name);
        const address = place?.address && typeof place.address === "object" ? (place.address as Json) : undefined;
        const city = nonEmpty(address?.addressLocality);
        const countryRaw = address?.addressCountry;
        const country = typeof countryRaw === "object" && countryRaw ? nonEmpty((countryRaw as Json).name) : nonEmpty(countryRaw);
        const types = (Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]]).filter((t): t is string => typeof t === "string").join(" ");
        return buildEvent(link, {
          title: cleanShowpassTitle(title),
          dateISO,
          endISO,
          venue,
          city,
          country,
          type: inferType(`${types} ${title} ${nonEmpty(node.description) ?? ""}`),
          confidence: 0.9,
        });
      }
    }
  }

  const embedded: ExtractedEmbedded[] = [];
  for (const payload of collectJsonPayloads(html)) {
    extractEmbeddedCandidates(payload, embedded);
  }
  if (embedded.length > 0) {
    const matches = embedded.filter((c) => c.slug?.toLowerCase() === link.slug.toLowerCase());
    // Repeated identical records are harmless, but conflicting records do not identify one event.
    const distinctMatches = new Set(matches.map((c) => JSON.stringify({ ...c, slug: c.slug?.toLowerCase() })));
    if (distinctMatches.size > 1) return undefined;
    const picked = matches[0] ?? (embedded.length === 1 && !embedded[0].slug ? embedded[0] : undefined);
    if (!picked) return undefined;
    const title = cleanShowpassTitle(picked.title);
    if (title && !HOME_TITLES.test(title)) {
      const dateISO = picked.startRaw ? localCalendarDate(picked.startRaw, picked.timeZone) : undefined;
      const endISO = picked.endRaw ? localCalendarDate(picked.endRaw, picked.timeZone) : undefined;
      return buildEvent(link, {
        title,
        dateISO,
        endISO,
        venue: picked.venue,
        city: picked.city,
        country: picked.country,
        type: inferType(picked.typeHint),
        confidence: 0.9,
      });
    }
  }

  // Low-confidence title-only fallback: never invent a date when none is present in structured data.
  const rawTitle = metaContent(html, "og:title") ?? titleTag(html);
  if (!rawTitle) return undefined;
  const title = cleanShowpassTitle(rawTitle);
  if (!title || HOME_TITLES.test(title)) return undefined;
  const desc = metaContent(html, "og:description") ?? metaContent(html, "description") ?? "";
  return buildEvent(link, {
    title,
    type: inferType(`${title} ${desc}`),
    confidence: 0.5,
  });
}
