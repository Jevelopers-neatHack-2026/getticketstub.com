import type { EventData } from "../types";
import { analyzeJsonLdEvents } from "./jsonLdStructured";
import { coerceHttpUrl, mapSchemaOrgEvent } from "./adapters/schemaOrg";

const EVENT_HOSTS = new Set([
  "events.leapevents.com",
  "showclix.com",
  "www.showclix.com",
]);
const NON_EVENT_HOSTS = new Set([
  "leapevents.com",
  "www.leapevents.com",
  "admin.leapevents.com",
  "admin.showclix.com",
]);
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,199}$/i;

export interface LeapEventLink {
  kind: "event";
  slug: string;
  canonicalId: string;
  url: string;
  legacyShowClix: boolean;
}

export type LeapUrlMatch = LeapEventLink | { kind: "not_event"; message: string };

export const LEAP_NOT_EVENT_MESSAGE =
  "Open a single Leap Events or ShowClix event (/event/...) and copy its link. Listing and admin pages cannot make a stub.";

/**
 * ShowClix -> Leap Events adapter (#173, disjoint from TicketLeap #162):
 * - Recognizes `events.leapevents.com/event/{slug}` and legacy `showclix.com` / `www.showclix.com` `/event/{slug}`.
 * - Canonicalizes legacy ShowClix links locally -> `https://events.leapevents.com/event/{slug}` without requiring
 *   an upstream 301 hop (protecting #141 deduplication and future redirect sunset).
 * - Refuses `leapevents.com/events/...` category listings and `admin.*` hosts pre-fetch.
 */
export function parseLeapUrl(input: string | URL): LeapUrlMatch | undefined {
  const url = coerceHttpUrl(input);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase();

  if (NON_EVENT_HOSTS.has(host)) {
    return { kind: "not_event", message: LEAP_NOT_EVENT_MESSAGE };
  }
  if (!EVENT_HOSTS.has(host)) return undefined;
  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: LEAP_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  if (segs.length >= 2 && segs[0].toLowerCase() === "event" && SLUG_RE.test(segs[1])) {
    // Allow optional trailing ShowClix `/tag/...` social suffixes on legacy URLs while canonicalizing to `/event/{slug}`.
    if (segs.length === 2 || (segs.length === 4 && segs[2].toLowerCase() === "tag")) {
      const slug = segs[1];
      return {
        kind: "event",
        slug,
        canonicalId: `leap:event:${slug.toLowerCase()}`,
        url: `https://events.leapevents.com/event/${slug}`,
        legacyShowClix: host !== "events.leapevents.com",
      };
    }
  }

  return { kind: "not_event", message: LEAP_NOT_EVENT_MESSAGE };
}

export type LeapExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | undefined;

/** Parses Leap Events / ShowClix Schema.org Event JSON-LD with multi-day festival dates and offers. */
export function leapEvent(html: string, link: LeapEventLink): LeapExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: LEAP_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  const event = mapSchemaOrgEvent(analysis.node, {
    sourceName: "Leap Events",
    canonicalUrl: link.url,
    extractDoors: true,
    includeStatusFact: true,
  });
  return event ? { kind: "ok", event } : undefined;
}
