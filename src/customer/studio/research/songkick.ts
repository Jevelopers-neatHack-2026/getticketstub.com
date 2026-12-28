import type { EventData } from "../types";
import { analyzeJsonLdEvents } from "./jsonLd";
import {
  coerceHttpUrl,
  cleanStr,
  extractSupportedTicketerHandoff,
  mapSchemaOrgEvent,
  schemaTypesOf,
  type Json,
} from "./adapters/schemaOrg";
import { resolveEventTimeZone } from "./adapters/timezones";

const SONGKICK_HOSTS = new Set(["songkick.com", "www.songkick.com"]);
const CONCERT_OR_FESTIVAL_RE = /^(\d+)(?:-[a-z0-9-]+)?$/i;

export interface SongkickEventLink {
  kind: "event";
  kindPath: "concerts" | "festivals";
  id: string;
  canonicalId: string;
  canonicalUrl: string;
  url: string;
}

export type SongkickUrlMatch = SongkickEventLink | { kind: "not_event"; message: string };

export const SONGKICK_NOT_EVENT_MESSAGE =
  "Open a single Songkick concert or festival and copy its link. Artist, venue, calendar, and gigography pages cannot make one stub.";

/**
 * Songkick URL matching (#167):
 * - `/concerts/{id}-{slug}` (and bare `/concerts/{id}`)
 * - `/festivals/{id}-{slug}` (and `/festivals/{slug}/id/{id}-{slug}` edition form)
 * - Artist (`/artists/...`), venue/calendar (`/venues/...`), user (`/users/...`), metro, and gigography URLs refused pre-fetch.
 */
export function parseSongkickUrl(input: string | URL): SongkickUrlMatch | undefined {
  const url = coerceHttpUrl(input);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase();
  if (!SONGKICK_HOSTS.has(host)) return undefined;
  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: SONGKICK_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  if (segs.length === 2 && segs[0].toLowerCase() === "concerts") {
    const m = CONCERT_OR_FESTIVAL_RE.exec(segs[1]);
    if (!m) return { kind: "not_event", message: SONGKICK_NOT_EVENT_MESSAGE };
    const id = m[1];
    return {
      kind: "event",
      kindPath: "concerts",
      id,
      canonicalId: `songkick:concert:${id}`,
      canonicalUrl: `https://www.songkick.com/concerts/${id}`,
      url: `https://www.songkick.com/concerts/${segs[1]}`,
    };
  }

  if (segs[0]?.toLowerCase() === "festivals") {
    if (segs.length === 2) {
      const m = CONCERT_OR_FESTIVAL_RE.exec(segs[1]);
      if (m) {
        const id = m[1];
        return {
          kind: "event",
          kindPath: "festivals",
          id,
          canonicalId: `songkick:festival:${id}`,
          canonicalUrl: `https://www.songkick.com/festivals/${id}`,
          url: `https://www.songkick.com/festivals/${segs[1]}`,
        };
      }
    }
    if (segs.length === 4 && segs[2].toLowerCase() === "id") {
      const m = CONCERT_OR_FESTIVAL_RE.exec(segs[3]);
      if (m && /^[a-z0-9-]+$/i.test(segs[1])) {
        const id = m[1];
        return {
          kind: "event",
          kindPath: "festivals",
          id,
          canonicalId: `songkick:festival:${id}`,
          canonicalUrl: `https://www.songkick.com/festivals/${segs[1]}/id/${segs[3]}`,
          url: `https://www.songkick.com/festivals/${segs[1]}/id/${segs[3]}`,
        };
      }
    }
    return { kind: "not_event", message: SONGKICK_NOT_EVENT_MESSAGE };
  }

  return { kind: "not_event", message: SONGKICK_NOT_EVENT_MESSAGE };
}

export type SongkickExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | undefined;

/** Parses Songkick concert/festival MusicEvent JSON-LD, rejecting multi-event calendars and extracting ticketer hand-offs. */
export function songkickEvent(html: string, link: SongkickEventLink): SongkickExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: SONGKICK_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  const locations = Array.isArray(analysis.node.location) ? analysis.node.location : [analysis.node.location];
  const location = locations.find((loc) => typeof loc === "string" || (loc && typeof loc === "object" && !schemaTypesOf(loc as Json).includes("VirtualLocation")));
  const address = location && typeof location === "object" ? (location as Json).address : undefined;
  const addressObj = address && typeof address === "object" ? address as Json : undefined;
  const country = addressObj?.addressCountry;
  const timeZone = resolveEventTimeZone({
    explicit: cleanStr(analysis.node.timeZone),
    country: cleanStr(country && typeof country === "object" ? (country as Json).name : country),
    region: cleanStr(addressObj?.addressRegion),
    city: cleanStr(addressObj?.addressLocality),
  });

  const event = mapSchemaOrgEvent(analysis.node, {
    sourceName: "Songkick",
    canonicalUrl: link.url,
    extractDoors: true,
    includeStatusFact: true,
    timeZone,
    uncertainUtcDateAlternatives: true,
  });
  if (!event) return undefined;

  const handoff = extractSupportedTicketerHandoff(html, analysis.node, "songkick.com");
  if (handoff) {
    event.facts.push({
      id: "ticketer",
      label: `Tickets on ${handoff.label}`,
      value: handoff.url,
      source: "Songkick",
      sourceUrl: handoff.url,
      confidence: 0.9,
      provenance: "live",
    });
  }

  return { kind: "ok", event };
}
