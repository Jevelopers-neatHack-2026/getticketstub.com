import type { EventData } from "../types";
import { analyzeJsonLdEvents } from "./jsonLd";
import { cleanStr, coerceHttpUrl, formatSlugTitle, mapSchemaOrgEvent, schemaTypesOf, type Json } from "./adapters/schemaOrg";
import { resolveEventTimeZone } from "./adapters/timezones";

const EVENT_HOSTS = new Set(["events.ticketleap.com", "www.ticketleap.events"]);
const BLOCKED_OR_ADMIN_HOSTS = new Set([
  "ticketleap.com",
  "www.ticketleap.com",
  "ticketleap.events",
  "admin.ticketleap.com",
  "admin.ticketleap.events",
  "app.ticketleap.com",
  "support.ticketleap.com",
]);
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,199}$/i;

export interface TicketLeapEventLink {
  kind: "event";
  slug: string;
  canonicalId: string;
  url: string;
  fallbackTitle: string;
}

export type TicketLeapUrlMatch = TicketLeapEventLink | { kind: "not_event"; message: string };

export const TICKETLEAP_NOT_EVENT_MESSAGE =
  "Open a single TicketLeap event page (events.ticketleap.com/tickets/...) and copy its link. Storefront, account, and admin pages cannot make a stub.";

export const TICKETLEAP_JS_ONLY_MESSAGE =
  "TicketLeap event pages load event details in JavaScript. Confirm the prefilled title or enter the details manually.";

export const TICKETLEAP_404_MESSAGE =
  "This TicketLeap event wasn't found. Check the link or copy a fresh one from the event page.";

/**
 * TicketLeap URL recognition (#162, coordinated with Leap Events #173):
 * - Recognizes buyer hosts `events.ticketleap.com` and `www.ticketleap.events`, canonicalizing
 *   `www.ticketleap.events/tickets/{slug}` locally to `https://events.ticketleap.com/tickets/{slug}`.
 * - Refuses organiser storefronts (`/events/{org}`), private buyer routes (`/my-tickets`, `/receipt`),
 *   marketing site (`www.ticketleap.com`), and admin hosts (`admin.*`, `app.*`) pre-fetch.
 * - Live probe 2026-12-24: `www.ticketleap.events` -> 301 -> `events.ticketleap.com` -> `/my-tickets/login`
 *   (200 HTML shell with Turnstile), while `www.ticketleap.com` serves Cloudflare 403.
 */
export function parseTicketLeapUrl(input: string | URL): TicketLeapUrlMatch | undefined {
  const url = coerceHttpUrl(input);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase();

  if (BLOCKED_OR_ADMIN_HOSTS.has(host)) {
    return { kind: "not_event", message: TICKETLEAP_NOT_EVENT_MESSAGE };
  }
  if (!EVENT_HOSTS.has(host)) return undefined;
  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: TICKETLEAP_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  if (segs.length === 2 && segs[0].toLowerCase() === "tickets" && SLUG_RE.test(segs[1])) {
    const slug = segs[1];
    return {
      kind: "event",
      slug,
      canonicalId: `ticketleap:event:${slug.toLowerCase()}`,
      url: `https://events.ticketleap.com/tickets/${slug}`,
      fallbackTitle: formatSlugTitle(slug),
    };
  }

  return { kind: "not_event", message: TICKETLEAP_NOT_EVENT_MESSAGE };
}

export type TicketLeapExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | { kind: "private_manual"; message: string }
  | undefined;

function venueTimeZone(node: Json): string | undefined {
  const locations = Array.isArray(node.location) ? node.location : node.location ? [node.location] : [];
  const physical = locations.find((loc) => typeof loc === "string" || (loc && typeof loc === "object" && !schemaTypesOf(loc as Json).includes("VirtualLocation")));
  const address = physical && typeof physical === "object" ? (physical as Json).address : undefined;
  const addr = address && typeof address === "object" ? address as Json : undefined;
  const country = addr?.addressCountry;
  return resolveEventTimeZone({
    city: cleanStr(addr?.addressLocality),
    region: cleanStr(addr?.addressRegion),
    country: cleanStr(country && typeof country === "object" ? (country as Json).name : country),
  });
}

/**
 * Extracts Schema.org JSON-LD when present on a TicketLeap buyer page; otherwise rejects storefronts
 * ("... Events Home") and returns a manual fallback prefilled from the event URL slug.
 */
export function ticketLeapEvent(html: string, link: TicketLeapEventLink): TicketLeapExtractResult {
  if (/<title[^>]*>[^<]*(?:Events Home|My Tickets\s*\|)/i.test(html)) {
    return { kind: "not_event", message: TICKETLEAP_NOT_EVENT_MESSAGE };
  }

  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: TICKETLEAP_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind === "event") {
    const event = mapSchemaOrgEvent(analysis.node, {
      sourceName: "TicketLeap",
      canonicalUrl: link.url,
      timeZone: venueTimeZone(analysis.node),
      uncertainUtcDateAlternatives: true,
      extractDoors: true,
      includeStatusFact: true,
    });
    if (event) return { kind: "ok", event };
  }

  return { kind: "private_manual", message: TICKETLEAP_JS_ONLY_MESSAGE };
}
