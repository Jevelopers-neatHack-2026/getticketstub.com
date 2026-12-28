import {
  analyzeTailHtml,
  coercePublicHttpUrl,
  extractTailOpenGraphEvent,
  mapTailSchemaEvent,
  titleFromSlug,
  type TailExtractOutcome,
} from "./adapters/tail";
import { hasMismatchedTailIdentity } from "./adapters/tailIdentity";

const EXCLUDED_HOSTS = new Set([
  "eventcreate.com",
  "www.eventcreate.com",
  "support.eventcreate.com",
  "app.eventcreate.com",
  "admin.eventcreate.com",
]);
const EVENT_HOST_RE = /^([a-z0-9][a-z0-9-]{0,62})\.eventcreate\.com$/i;
const RESERVED_SUBDOMAINS = new Set(["www", "support", "app", "admin", "api", "blog"]);

export interface EventCreateLink {
  kind: "event";
  eventSubdomain: string;
  canonicalId: string;
  url: string;
  fallbackTitle: string;
}

export type EventCreateUrlMatch = EventCreateLink | { kind: "not_event"; message: string };

export const EVENTCREATE_NOT_EVENT_MESSAGE =
  "Open a published EventCreate site ({event}.eventcreate.com) and copy its link. Marketing and admin pages cannot make a stub.";

export const EVENTCREATE_FALLBACK_MESSAGE =
  "This EventCreate page does not publish readable event dates automatically. Confirm the event title or enter the details manually.";

/**
 * EventCreate URL parser (#169):
 * - Probe 2026-12-24: `www.eventcreate.com` serves a 76 KB marketing page (`Organization` JSON-LD only).
 * - Recognizes `{event}.eventcreate.com` and canonicalizes registration/checkout/ticket sub-paths
 *   locally to `https://{event}.eventcreate.com/` for #141 dedupe.
 */
export function parseEventCreateUrl(input: string | URL): EventCreateUrlMatch | undefined {
  const url = coercePublicHttpUrl(input);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");

  if (EXCLUDED_HOSTS.has(host)) {
    return { kind: "not_event", message: EVENTCREATE_NOT_EVENT_MESSAGE };
  }
  const m = EVENT_HOST_RE.exec(host);
  if (!m) return undefined;
  const sub = m[1].toLowerCase();
  if (RESERVED_SUBDOMAINS.has(sub)) {
    return { kind: "not_event", message: EVENTCREATE_NOT_EVENT_MESSAGE };
  }

  return {
    kind: "event",
    eventSubdomain: sub,
    canonicalId: `eventcreate:${sub}`,
    url: `https://${sub}.eventcreate.com/`,
    fallbackTitle: titleFromSlug(sub),
  };
}

/** Parses Schema.org Event or OpenGraph event data on `{event}.eventcreate.com`, rejecting marketing HTML cleanly. */
export function eventCreateEvent(html: string, link: EventCreateLink, documentUrl = link.url): TailExtractOutcome {
  if (/<title[^>]*>[^<]*EventCreate\s*[-|]/i.test(html) && !/"@type"\s*:\s*"[A-Za-z]*Event"/i.test(html)) {
    return { kind: "not_event", message: EVENTCREATE_NOT_EVENT_MESSAGE };
  }

  const analysis = analyzeTailHtml(html, documentUrl, link.url, (url) => {
    const match = parseEventCreateUrl(url);
    return match?.kind === "event" ? match.canonicalId === link.canonicalId : undefined;
  });
  if (analysis.kind === "multi_event" ||
      analysis.declarations.some((node) => hasMismatchedTailIdentity(node, link, parseEventCreateUrl, documentUrl))) {
    return { kind: "not_event", message: EVENTCREATE_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind === "event") {
    const event = mapTailSchemaEvent(analysis.node, {
      sourceName: "EventCreate",
      canonicalUrl: link.url,
    });
    if (event) return { kind: "ok", event };
  }

  if (analysis.kind === "event" && analysis.primaryDeclarations.some(
    (node) => hasMismatchedTailIdentity(node, link, parseEventCreateUrl, documentUrl),
  )) {
    return { kind: "not_event", message: EVENTCREATE_NOT_EVENT_MESSAGE };
  }

  const og = extractTailOpenGraphEvent(html, {
    sourceName: "EventCreate",
    canonicalUrl: link.url,
    marketingTitlePattern: /^EventCreate\b/i,
  });
  if (og) return { kind: "ok", event: og.event, dateConfidence: og.dateConfidence };

  return { kind: "private_manual", message: EVENTCREATE_FALLBACK_MESSAGE };
}
