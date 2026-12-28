import type { EventData, EventType, Fact } from "../types";
import { localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, decodeHtmlEntities } from "./jsonLd";
import { cleanEventName } from "./names";

const HOSTS = new Set(["fienta.com", "www.fienta.com"]);

const RESERVED_SEGMENTS = new Set([
  "o",
  "organizers",
  "organisers",
  "help",
  "pricing",
  "login",
  "signin",
  "signup",
  "register",
  "logout",
  "about",
  "terms",
  "privacy",
  "cookies",
  "contact",
  "contacts",
  "blog",
  "api",
  "embed",
  "events",
  "search",
  "explore",
  "categories",
  "features",
  "integrations",
  "solutions",
  "customers",
  "careers",
  "press",
  "status",
  "sitemap.xml",
  "robots.txt",
  "favicon.ico",
  "en",
  "et",
  "lv",
  "lt",
  "fi",
  "de",
  "ru",
  "uk",
]);

const KNOWN_CITY_ONLY_NAMES = new Set([
  "boston",
  "new york",
  "london",
  "tallinn",
  "tartu",
  "riga",
  "vilnius",
  "helsinki",
  "berlin",
  "paris",
  "tokyo",
  "singapore",
  "seoul",
  "sydney",
  "melbourne",
  "toronto",
  "amsterdam",
  "dublin",
  "stockholm",
  "oslo",
  "copenhagen",
  "zurich",
]);

const VENUE_WORD_RE = /\b(?:campus|hall|club|arena|stadium|theatre|theater|center|centre|room|stage|church|museum|hotel|bar|pub|park|studio|auditorium|pavilion|house|space|cafe|gallery|library|university|college|office|tower|square|street|road|ave|avenue)\b/i;

export const FIENTA_NOT_EVENT_MESSAGE =
  "Open a single Fienta event page and copy its link. Home, help, and organiser pages cannot make a dated stub.";
export const FIENTA_MULTI_EVENT_MESSAGE =
  "This Fienta page lists several events. Open one event and copy its link.";

export interface FientaEventLink {
  kind: "event";
  slug: string;
  canonicalId: string;
  url: string;
}

export type FientaUrlMatch = FientaEventLink | { kind: "not_event"; message: string };

/** Classify and canonicalize Fienta URLs offline before any fetch. */
export function parseFientaUrl(input: string | URL): FientaUrlMatch | undefined {
  let url: URL;
  try {
    url = input instanceof URL ? input : new URL(/^[a-z][a-z0-9+.-]*:/i.test(input) ? input : `https://${input}`);
  } catch {
    return undefined;
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || (url.port && url.port !== "80" && url.port !== "443")) {
    return undefined;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!HOSTS.has(host)) return undefined;

  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: FIENTA_NOT_EVENT_MESSAGE };
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length !== 1) {
    return { kind: "not_event", message: FIENTA_NOT_EVENT_MESSAGE };
  }
  const slug = segments[0];
  if (RESERVED_SEGMENTS.has(slug.toLowerCase())) {
    return { kind: "not_event", message: FIENTA_NOT_EVENT_MESSAGE };
  }
  return {
    kind: "event",
    slug,
    canonicalId: `fienta:event:${slug.toLowerCase()}`,
    url: `https://fienta.com/${slug}`,
  };
}

type Json = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? decodeHtmlEntities(v) : undefined);
const shortDate = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function schemaTypes(node: Json): string[] {
  const raw = node["@type"];
  return (Array.isArray(raw) ? raw : [raw])
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.replace(/^https?:\/\/schema\.org\//, ""));
}

function inferType(types: string[], text: string): EventType {
  if (types.some((t) => /MusicEvent|Festival/.test(t))) return "concert";
  if (types.some((t) => /SportsEvent/.test(t))) return "game";
  if (types.some((t) => /TheaterEvent|ComedyEvent|DanceEvent|ScreeningEvent/.test(t))) return "show";
  const lower = text.toLowerCase();
  if (/\bconcert\b|\btour\b|\bfestival\b|\bgig\b/.test(lower)) return "concert";
  if (/\btheatre\b|\btheater\b|\bcomedy\b|\bshow\b/.test(lower)) return "show";
  return "generic";
}

function isOnlineOnly(node: Json, rawVenue?: string): boolean {
  const mode = typeof node.eventAttendanceMode === "string" ? node.eventAttendanceMode : "";
  if (/OnlineEventAttendanceMode/i.test(mode)) return true;
  if (/MixedEventAttendanceMode/i.test(mode)) return false;
  const locs = Array.isArray(node.location) ? node.location : node.location ? [node.location] : [];
  const hasVirtual = locs.some((l) => l && typeof l === "object" && schemaTypes(l as Json).includes("VirtualLocation"));
  const hasPhysical = locs.some((l) => {
    if (typeof l === "string") return l.trim().toLowerCase() !== "online";
    if (!l || typeof l !== "object") return false;
    const obj = l as Json;
    if (schemaTypes(obj).includes("VirtualLocation")) return false;
    const n = str(obj.name)?.toLowerCase();
    return Boolean(n && n !== "online");
  });
  if (hasVirtual && !hasPhysical) return true;
  return (rawVenue ?? "").trim().toLowerCase() === "online" && !hasPhysical;
}

function isCityOnlyName(rawVenue: string, title: string, locality?: string): boolean {
  if (locality && rawVenue.toLowerCase() === locality.toLowerCase()) return true;
  if (locality) return false;
  if (/[,\d/]/.test(rawVenue) || VENUE_WORD_RE.test(rawVenue)) return false;
  if (KNOWN_CITY_ONLY_NAMES.has(rawVenue.toLowerCase())) return true;
  const escaped = rawVenue.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b(?:in|to|at)\\s+${escaped}$`, "i").test(title);
}

export type FientaExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | undefined;

/** Extract a single dated Fienta event from schema.org JSON-LD. Non-event pages never become title stubs. */
export function fientaEvent(html: string, link: FientaEventLink): FientaExtractResult {
  // Skip comments and raw-text elements, and consume whole tags so attribute values
  // cannot be mistaken for markup. Only actual rel and href attributes count.
  const markup = /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title)\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\1\s*>|<[a-z][\w:-]*\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  for (const [tag] of html.matchAll(markup)) {
    if (!/^<link(?:\s|\/?>)/i.test(tag)) continue;
    const attributes = new Map<string, string>();
    const attrPattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    for (const attr of tag.slice(5, -1).matchAll(attrPattern)) {
      const name = attr[1].toLowerCase();
      if (!attributes.has(name)) attributes.set(name, attr[2] ?? attr[3] ?? attr[4] ?? "");
    }
    const rel = decodeHtmlEntities(attributes.get("rel") ?? "");
    const href = attributes.get("href");
    if (!rel.split(/\s+/).some((value) => value.toLowerCase() === "canonical") || href === undefined) continue;
    try {
      const parsedCanonical = parseFientaUrl(new URL(decodeHtmlEntities(href), link.url));
      if (parsedCanonical?.kind === "not_event") {
        return { kind: "not_event", message: FIENTA_NOT_EVENT_MESSAGE };
      }
    } catch {
      // Invalid canonical references do not affect event extraction.
    }
  }

  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: FIENTA_MULTI_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  const node = analysis.node;
  const rawName = str(node.name);
  const title = rawName ? cleanEventName(rawName) : undefined;
  const dateISO = localCalendarDate(node.startDate);
  if (!title || !dateISO) return undefined;

  const locs = Array.isArray(node.location) ? node.location : node.location ? [node.location] : [];
  const physical = locs.find((l) => typeof l === "string" || (l && typeof l === "object" && !schemaTypes(l as Json).includes("VirtualLocation")));
  const placeObj = physical && typeof physical === "object" ? (physical as Json) : undefined;
  const rawVenue = typeof physical === "string" ? str(physical) : str(placeObj?.name);
  const addr = placeObj?.address && typeof placeObj.address === "object" ? (placeObj.address as Json) : undefined;
  const locality = str(addr?.addressLocality);
  const online = isOnlineOnly(node, rawVenue);
  const hybrid = /MixedEventAttendanceMode/i.test(String(node.eventAttendanceMode ?? ""));

  let venue: string | undefined;
  let city: string | undefined;
  let country: string | undefined;

  if (!online) {
    if (rawVenue && isCityOnlyName(rawVenue, title, locality)) {
      city = locality ?? rawVenue;
    } else {
      venue = rawVenue && rawVenue.toLowerCase() !== "online" ? rawVenue : undefined;
      city = locality;
    }
    country = str(
      typeof addr?.addressCountry === "object" && addr.addressCountry ? (addr.addressCountry as Json).name : addr?.addressCountry,
    );
  }

  const fact = (id: string, label: string, value = label, kept?: boolean): Fact => ({
    id,
    label,
    value,
    source: "Fienta",
    sourceUrl: link.url,
    confidence: 0.9,
    provenance: "live",
    ...(kept ? { kept: true } : {}),
  });

  const facts: Fact[] = [fact("date", shortDate(dateISO), dateISO, true)];
  const endISO = localCalendarDate(node.endDate);
  if (endISO && endISO > dateISO) {
    facts.push(fact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`));
  }
  if (online) {
    facts.push(fact("attendance", "Online event", "Online"));
  } else if (hybrid) {
    facts.push(fact("attendance", "Online & in person", "Hybrid"));
  }
  if (venue) facts.push(fact("venue", venue));
  if (city) facts.push(fact("city", city));
  if (country) facts.push(fact("country", country));

  const orgName =
    typeof node.organizer === "string"
      ? str(node.organizer)
      : node.organizer && typeof node.organizer === "object"
        ? str((node.organizer as Json).name)
        : undefined;
  if (orgName) facts.push(fact("organizer", `Hosted by ${orgName}`, orgName));

  const type = inferType(schemaTypes(node), `${title} ${str(node.description) ?? ""}`);
  return {
    kind: "ok",
    event: { type, title, venue, city, dateISO, sourceUrl: link.url, facts },
  };
}
