import type { EventData, EventType, Fact } from "../types";
import { localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, decodeHtmlEntities } from "./jsonLd";
import { cleanEventName } from "./names";

const HOSTS = new Set(["ticketpass.org", "www.ticketpass.org"]);
const TIME_ZONE = "Europe/London";

const RESERVED_SEGMENTS = new Set([
  "event-search",
  "create-event",
  "about",
  "pricing",
  "login",
  "signin",
  "signup",
  "help",
  "terms",
  "privacy",
  "blog",
  "contact",
  "organisers",
  "organizers",
  "events",
  "api",
]);

export const TICKETPASS_NOT_EVENT_MESSAGE =
  "Open a single Ticketpass event page and copy its link. Home, search, and organiser pages cannot make a dated stub.";

export interface TicketpassEventLink {
  kind: "event";
  slug: string;
  canonicalId: string;
  url: string;
}

export type TicketpassUrlMatch = TicketpassEventLink | { kind: "not_event"; message: string };

/** Classify and canonicalize Ticketpass UK event URLs offline before any fetch. */
export function parseTicketpassUrl(input: string | URL): TicketpassUrlMatch | undefined {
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
    return { kind: "not_event", message: TICKETPASS_NOT_EVENT_MESSAGE };
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (
    segments.length === 2 &&
    ["e", "event", "events"].includes(segments[0].toLowerCase()) &&
    !RESERVED_SEGMENTS.has(segments[1].toLowerCase())
  ) {
    const prefix = segments[0].toLowerCase();
    const slug = segments[1];
    return {
      kind: "event",
      slug,
      canonicalId: `ticketpass:event:${slug.toLowerCase()}`,
      url: `https://ticketpass.org/${prefix}/${slug}`,
    };
  }

  return { kind: "not_event", message: TICKETPASS_NOT_EVENT_MESSAGE };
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
  if (/\bconcert\b|\btour\b|\bfestival\b|\bgig\b/i.test(text)) return "concert";
  return "generic";
}

export type TicketpassExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | { kind: "access_restricted"; message: string }
  | undefined;

/** Extract Ticketpass Event JSON-LD in Europe/London if present; never fall back to the marketing home title. */
export function ticketpassEvent(html: string, link: TicketpassEventLink): TicketpassExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: TICKETPASS_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind === "event") {
    const node = analysis.node;
    for (const raw of [node.url, node["@id"]]) {
      if (typeof raw !== "string" || !raw.trim()) continue;
      try {
        const identified = parseTicketpassUrl(new URL(raw.trim(), link.url));
        if (identified?.kind === "event" && identified.canonicalId !== link.canonicalId) {
          return { kind: "not_event", message: TICKETPASS_NOT_EVENT_MESSAGE };
        }
      } catch {
        // An invalid identity URL does not identify another Ticketpass event.
      }
    }
    const rawName = str(node.name);
    const title = rawName ? cleanEventName(rawName) : undefined;
    const dateISO = localCalendarDate(node.startDate, TIME_ZONE, { convertOffsets: true });
    if (title && dateISO) {
      const loc = Array.isArray(node.location) ? node.location[0] : node.location;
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
        source: "Ticketpass",
        sourceUrl: link.url,
        confidence: 0.9,
        provenance: "live",
        ...(kept ? { kept: true } : {}),
      });
      const facts: Fact[] = [fact("date", shortDate(dateISO), dateISO, true)];
      const endISO = localCalendarDate(node.endDate, TIME_ZONE, { convertOffsets: true });
      if (endISO && endISO > dateISO) {
        facts.push(fact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`));
      }
      if (venue) facts.push(fact("venue", venue));
      if (city) facts.push(fact("city", city));
      if (country) facts.push(fact("country", country));
      const type = inferType(schemaTypes(node), `${title} ${str(node.description) ?? ""}`);
      return { kind: "ok", event: { type, title, venue, city, dateISO, sourceUrl: link.url, facts } };
    }
  }

  return {
    kind: "access_restricted",
    message: "Ticketpass event pages require browser rendering to read event details. Enter the event details to make your stub.",
  };
}
