import type { EventData, EventType, Fact } from "../types";
import { localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, decodeHtmlEntities } from "./jsonLd";
import { cleanEventName } from "./names";

const ROOT_HOSTS = new Set(["ticketbud.com", "www.ticketbud.com"]);
const RESERVED_SUBDOMAINS = new Set(["www", "api", "assets", "cdn", "support", "help", "blog", "status", "admin", "app", "mail"]);
const RESERVED_EVENT_SEGMENTS = new Set(["search", "new", "create", "events", "pages", "help", "contact", "about", "login", "signup", "terms", "privacy"]);

export const TICKETBUD_NOT_EVENT_MESSAGE =
  "Open a single Ticketbud event page and copy its link. Search, organiser home, and marketing pages cannot make a dated stub.";

export interface TicketbudEventLink {
  kind: "event";
  id: string;
  canonicalId: string;
  url: string;
}

export type TicketbudUrlMatch = TicketbudEventLink | { kind: "not_event"; message: string };

/** Classify and canonicalize Ticketbud URLs offline before any fetch. */
export function parseTicketbudUrl(input: string | URL): TicketbudUrlMatch | undefined {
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
  const isRoot = ROOT_HOSTS.has(host);
  const subMatch = !isRoot && host.endsWith(".ticketbud.com") ? host.slice(0, -".ticketbud.com".length) : undefined;
  if (!isRoot && (!subMatch || !/^[a-z0-9-]+$/.test(subMatch) || RESERVED_SUBDOMAINS.has(subMatch))) {
    return undefined;
  }

  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: TICKETBUD_NOT_EVENT_MESSAGE };
  }
  const segments = url.pathname.split("/").filter(Boolean);

  if (isRoot) {
    if (segments.length === 2 && segments[0].toLowerCase() === "events" && !RESERVED_EVENT_SEGMENTS.has(segments[1].toLowerCase())) {
      const id = segments[1];
      return {
        kind: "event",
        id,
        canonicalId: `ticketbud:event:${id}`,
        url: `https://ticketbud.com/events/${id}`,
      };
    }
    return { kind: "not_event", message: TICKETBUD_NOT_EVENT_MESSAGE };
  }

  if (segments.length === 1 && !RESERVED_EVENT_SEGMENTS.has(segments[0].toLowerCase())) {
    const slug = segments[0];
    return {
      kind: "event",
      id: `${subMatch}:${slug}`,
      canonicalId: `ticketbud:event:${subMatch}:${slug.toLowerCase()}`,
      url: `https://${host}/${slug}`,
    };
  }
  return { kind: "not_event", message: TICKETBUD_NOT_EVENT_MESSAGE };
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

export type TicketbudExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | undefined;

/** Extract a Ticketbud event from schema.org Event JSON-LD. Missing/listing/404 pages never fall back to title. */
export function ticketbudEvent(html: string, link: TicketbudEventLink): TicketbudExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: TICKETBUD_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  const node = analysis.node;
  const rawName = str(node.name);
  const title = rawName ? cleanEventName(rawName) : undefined;
  const dateISO = localCalendarDate(node.startDate);
  if (!title || !dateISO) return undefined;

  const locations = Array.isArray(node.location) ? node.location : [node.location];
  const loc = locations.find((entry) => {
    if (typeof entry === "string") return !!str(entry);
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const candidate = entry as Json;
    if (schemaTypes(candidate).includes("VirtualLocation")) return false;
    const address = candidate.address && typeof candidate.address === "object" ? (candidate.address as Json) : undefined;
    const country = address?.addressCountry;
    return !!(str(candidate.name) || str(address?.addressLocality) || str(country && typeof country === "object" ? (country as Json).name : country));
  });
  const place = loc && typeof loc === "object" ? (loc as Json) : undefined;
  const venue = typeof loc === "string" ? str(loc) : str(place?.name);
  const addr = place?.address && typeof place.address === "object" ? (place.address as Json) : undefined;
  const city = str(addr?.addressLocality);
  const country = str(
    typeof addr?.addressCountry === "object" && addr.addressCountry ? (addr.addressCountry as Json).name : addr?.addressCountry,
  );

  const fact = (id: string, label: string, value = label, kept?: boolean): Fact => ({
    id,
    label,
    value,
    source: "Ticketbud",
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
  if (venue) facts.push(fact("venue", venue));
  if (city) facts.push(fact("city", city));
  if (country) facts.push(fact("country", country));

  const type = inferType(schemaTypes(node), `${title} ${str(node.description) ?? ""}`);
  return {
    kind: "ok",
    event: { type, title, venue, city, dateISO, sourceUrl: link.url, facts },
  };
}
