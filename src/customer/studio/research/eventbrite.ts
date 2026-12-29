import type { EventData } from "../types";
import { analyzeJsonLdEvents } from "./jsonLdStructured";
import { mapSchemaOrgEvent } from "./adapters/schemaOrg";

/** Official Eventbrite country TLDs verified in #146 (plus bare and www host variants). */
export const EVENTBRITE_TLDS = [
  "com",
  "co.uk",
  "ie",
  "ca",
  "com.au",
  "co.nz",
  "de",
  "at",
  "ch",
  "fr",
  "be",
  "nl",
  "es",
  "pt",
  "it",
  "dk",
  "se",
  "fi",
  "com.br",
  "com.ar",
  "com.mx",
  "cl",
  "com.co",
  "com.pe",
  "hk",
  "sg",
] as const;

const EVENTBRITE_HOSTS = new Set(EVENTBRITE_TLDS.flatMap((tld) => [`eventbrite.${tld}`, `www.eventbrite.${tld}`]));

const EVENT_SLUG_ID_RE = /^\/e\/(?:[^/]+-)?(\d{6,20})(?:\/(?:tickets|checkout)?)?\/?$/i;
const NUMERIC_ID_RE = /^\d{6,20}$/;

export interface EventbriteEventLink {
  kind: "event";
  id: string;
  canonicalId: string;
  sourceRef: string;
  url: string;
}

export type EventbriteUrlMatch = EventbriteEventLink | { kind: "not_event"; message: string };

export const EVENTBRITE_NOT_EVENT_MESSAGE =
  "Open a single Eventbrite event and copy its link. Organizer, city, and search pages cannot make one stub.";

/**
 * Eventbrite API spike note (#146):
 * Eventbrite deprecated public event search (GET /v3/events/search/) in December 2019 and limits
 * GET /v3/events/{id}/ to private OAuth tokens/org-scoped events. Public Eventbrite HTML pages serve
 * full schema.org JSON-LD (`BusinessEvent`/`SocialEvent`/`MusicEvent`) on 200 OK, so page parsing is primary.
 */
export function parseEventbriteUrl(input: string | URL): EventbriteUrlMatch | undefined {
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
  if (!EVENTBRITE_HOSTS.has(host)) return undefined;

  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: EVENTBRITE_NOT_EVENT_MESSAGE };
  }

  const match = EVENT_SLUG_ID_RE.exec(url.pathname);
  if (match) {
    const id = match[1];
    return {
      kind: "event",
      id,
      canonicalId: `eventbrite:event:${id}`,
      sourceRef: `source:eventbrite-event-${id}`,
      url: `https://www.eventbrite.com/e/${id}`,
    };
  }

  const eid = url.searchParams.get("eid");
  if (/^\/(?:checkout-external|tickets-external)\/?$/i.test(url.pathname) && eid && NUMERIC_ID_RE.test(eid)) {
    return {
      kind: "event",
      id: eid,
      canonicalId: `eventbrite:event:${eid}`,
      sourceRef: `source:eventbrite-event-${eid}`,
      url: `https://www.eventbrite.com/e/${eid}`,
    };
  }

  return { kind: "not_event", message: EVENTBRITE_NOT_EVENT_MESSAGE };
}

export type EventbriteExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | undefined;

export function eventbriteEvent(html: string, link: EventbriteEventLink): EventbriteExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: EVENTBRITE_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  const mapped = mapSchemaOrgEvent(analysis.node, {
    sourceName: "Eventbrite",
    canonicalUrl: link.url,
    includeStatusFact: true,
  });
  return mapped ? { kind: "ok", event: mapped } : undefined;
}
