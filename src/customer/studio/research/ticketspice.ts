import {
  analyzeTailHtml,
  coercePublicHttpUrl,
  extractTailOpenGraphEvent,
  mapTailSchemaEvent,
  titleFromSlug,
  type TailExtractOutcome,
} from "./adapters/tail";
import { hasMismatchedTailIdentity } from "./adapters/tailIdentity";

const ROOT_AND_SERVICE_HOSTS = new Set([
  "ticketspice.com",
  "www.ticketspice.com",
  "signup.ticketspice.com",
  "auth.ticketspice.com",
  "help.ticketspice.com",
]);
const SUBDOMAIN_HOST_RE = /^([a-z0-9][a-z0-9-]{0,62})\.ticketspice\.com$/i;
const RESERVED_SUBDOMAINS = new Set(["www", "signup", "auth", "help", "admin", "api"]);
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,199}$/i;

export interface TicketSpiceEventLink {
  kind: "event";
  org: string;
  slug: string;
  canonicalId: string;
  url: string;
  fallbackTitle: string;
}

export type TicketSpiceUrlMatch = TicketSpiceEventLink | { kind: "not_event"; message: string };

export const TICKETSPICE_NOT_EVENT_MESSAGE =
  "Open a public TicketSpice event page ({org}.ticketspice.com/...) and copy its link. Marketing, sign-up, and auth pages cannot make a stub.";

export const TICKETSPICE_FALLBACK_MESSAGE =
  "This TicketSpice event page does not publish readable date details automatically. Confirm the event title or enter the details manually.";

/**
 * TicketSpice URL parser (#168):
 * - Probe 2026-12-24: `ticketspice.com` -> `301 http://www.ticketspice.com/` (HTTP downgrade) ->
 *   `301 https://www.ticketspice.com/` -> `200` (WebSite/Organization/SoftwareApplication JSON-LD).
 * - Recognizes `{org}.ticketspice.com/{event}` and upgrades plain `http://` event URLs to `https://`,
 *   while refusing `www`, `signup`, `auth`, `help`, and bare `{org}.ticketspice.com/` roots pre-fetch.
 */
export function parseTicketSpiceUrl(input: string | URL): TicketSpiceUrlMatch | undefined {
  const url = coercePublicHttpUrl(input);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");

  if (ROOT_AND_SERVICE_HOSTS.has(host)) {
    return { kind: "not_event", message: TICKETSPICE_NOT_EVENT_MESSAGE };
  }
  const hostMatch = SUBDOMAIN_HOST_RE.exec(host);
  if (!hostMatch) return undefined;
  const org = hostMatch[1].toLowerCase();
  if (RESERVED_SUBDOMAINS.has(org)) {
    return { kind: "not_event", message: TICKETSPICE_NOT_EVENT_MESSAGE };
  }
  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: TICKETSPICE_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  if (segs.length >= 1 && SLUG_RE.test(segs[0]) && !/^(?:login|auth|signup|admin)$/i.test(segs[0])) {
    const slug = segs[0];
    return {
      kind: "event",
      org,
      slug,
      canonicalId: `ticketspice:${org}:${slug.toLowerCase()}`,
      url: `https://${org}.ticketspice.com/${slug}`,
      fallbackTitle: titleFromSlug(slug),
    };
  }

  return { kind: "not_event", message: TICKETSPICE_NOT_EVENT_MESSAGE };
}

/** Extracts Schema.org or OpenGraph TicketSpice event data, rejecting marketing pages and falling back cleanly on JS shells. */
export function ticketSpiceEvent(html: string, link: TicketSpiceEventLink, documentUrl = link.url): TailExtractOutcome {
  if (/<title[^>]*>[^<]*TicketSpice\s*(?:\||—|-)?\s*Event Ticketing/i.test(html)) {
    return { kind: "not_event", message: TICKETSPICE_NOT_EVENT_MESSAGE };
  }

  const analysis = analyzeTailHtml(html, documentUrl, link.url, (url) => {
    const match = parseTicketSpiceUrl(url);
    return match?.kind === "event" ? match.canonicalId === link.canonicalId : undefined;
  });
  if (analysis.kind === "multi_event" ||
      analysis.declarations.some((node) => hasMismatchedTailIdentity(node, link, parseTicketSpiceUrl, documentUrl))) {
    return { kind: "not_event", message: TICKETSPICE_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind === "event") {
    const event = mapTailSchemaEvent(analysis.node, {
      sourceName: "TicketSpice",
      canonicalUrl: link.url,
    });
    if (event) return { kind: "ok", event };
  }

  if (analysis.kind === "event" && analysis.primaryDeclarations.some(
    (node) => hasMismatchedTailIdentity(node, link, parseTicketSpiceUrl, documentUrl),
  )) {
    return { kind: "not_event", message: TICKETSPICE_NOT_EVENT_MESSAGE };
  }

  const og = extractTailOpenGraphEvent(html, {
    sourceName: "TicketSpice",
    canonicalUrl: link.url,
    marketingTitlePattern: /\bTicketSpice\b.*(?:Ticketing Software|Pricing|Log In)/i,
  });
  if (og) return { kind: "ok", event: og.event, dateConfidence: og.dateConfidence };

  return { kind: "private_manual", message: TICKETSPICE_FALLBACK_MESSAGE };
}
