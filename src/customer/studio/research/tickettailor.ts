import type { EventData } from "../types";
import { analyzeJsonLdEvents, findJsonLdById } from "./jsonLdStructured";
import { extractTitleTag, mapSchemaOrgEvent } from "./adapters/schemaOrg";

const TT_HOSTS = new Set(["tickettailor.com", "www.tickettailor.com"]);
const ALIAS_HOSTS = new Set(["buytickets.at", "www.buytickets.at"]);

const NUMERIC_ID_RE = /^[1-9][0-9]{2,20}$/;
const ORG_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export interface TicketTailorEventLink {
  kind: "event";
  org: string;
  id: string;
  canonicalId: string;
  sourceRef: string;
  url: string;
}

export type TicketTailorUrlMatch = TicketTailorEventLink | { kind: "not_event"; message: string };

export const TT_ORGANISER_MESSAGE = "This is the organiser's page. Pick an event and copy its link.";
export const TT_NOT_EVENT_MESSAGE = "Open a single Ticket Tailor event and copy its link.";

/**
 * Recognizes `tickettailor.com/events/{org}/{id}` and `buytickets.at/{org}/{id}`, locally
 * canonicalizing `buytickets.at` (verified 301 -> `www.tickettailor.com/events/{org}/{id}`)
 * so redirects stay within `INTAKE_LIMITS.redirects` and `#141` deduplication shares one key.
 */
export function parseTicketTailorUrl(input: string | URL): TicketTailorUrlMatch | undefined {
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
  const isAlias = ALIAS_HOSTS.has(host);
  if (!TT_HOSTS.has(host) && !isAlias) return undefined;

  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: TT_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  if (isAlias) {
    if (segs.length === 2 && ORG_SLUG_RE.test(segs[0]) && NUMERIC_ID_RE.test(segs[1])) {
      const org = segs[0];
      const id = segs[1];
      return {
        kind: "event",
        org,
        id,
        canonicalId: `tickettailor:event:${org.toLowerCase()}:${id}`,
        sourceRef: `source:tickettailor-event-${id}`,
        url: `https://www.tickettailor.com/events/${org}/${id}`,
      };
    }
    if (segs.length === 1 && ORG_SLUG_RE.test(segs[0])) {
      return { kind: "not_event", message: TT_ORGANISER_MESSAGE };
    }
    return { kind: "not_event", message: TT_NOT_EVENT_MESSAGE };
  }

  if (segs.length === 3 && segs[0].toLowerCase() === "events" && ORG_SLUG_RE.test(segs[1]) && NUMERIC_ID_RE.test(segs[2])) {
    const org = segs[1];
    const id = segs[2];
    return {
      kind: "event",
      org,
      id,
      canonicalId: `tickettailor:event:${org.toLowerCase()}:${id}`,
      sourceRef: `source:tickettailor-event-${id}`,
      url: `https://www.tickettailor.com/events/${org}/${id}`,
    };
  }
  if (segs.length === 2 && segs[0].toLowerCase() === "events" && ORG_SLUG_RE.test(segs[1])) {
    return { kind: "not_event", message: TT_ORGANISER_MESSAGE };
  }
  return { kind: "not_event", message: TT_NOT_EVENT_MESSAGE };
}

export type TicketTailorExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | undefined;

export function ticketTailorEvent(html: string, link: TicketTailorEventLink): TicketTailorExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: TT_ORGANISER_MESSAGE };
  }
  if (analysis.kind !== "event") {
    const title = extractTitleTag(html) ?? "";
    if (/^\s*buy\s+tickets\b/i.test(title)) {
      return { kind: "not_event", message: TT_ORGANISER_MESSAGE };
    }
    return undefined;
  }

  const entitiesById = findJsonLdById(html);
  const mapped = mapSchemaOrgEvent(analysis.node, {
    sourceName: "Ticket Tailor",
    canonicalUrl: link.url,
    includeStatusFact: true,
    entitiesById,
  });
  return mapped ? { kind: "ok", event: mapped } : undefined;
}
