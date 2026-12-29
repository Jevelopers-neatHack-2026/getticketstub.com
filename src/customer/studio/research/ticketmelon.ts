import { parse, type DefaultTreeAdapterMap } from "parse5";
import type { EventData, EventType, Fact } from "../types";
import { localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, decodeHtmlEntities } from "./jsonLdStructured";
import { cleanEventName } from "./names";

const HOSTS = new Set(["ticketmelon.com", "www.ticketmelon.com"]);

const RESERVED_ORGANIZERS = new Set([
  "discover",
  "explore",
  "search",
  "about",
  "help",
  "terms",
  "privacy",
  "login",
  "signin",
  "signup",
  "create",
  "api",
  "events",
  "categories",
  "blog",
  "contact",
]);

export const TICKETMELON_NOT_EVENT_MESSAGE =
  "Open a single Ticketmelon event page (/{organizer}/{event}) and copy its link. Home, discovery, and organiser pages cannot make a dated stub.";

export interface TicketmelonEventLink {
  kind: "event";
  organizer: string;
  eventSlug: string;
  canonicalId: string;
  url: string;
}

export type TicketmelonUrlMatch = TicketmelonEventLink | { kind: "not_event"; message: string };

/** Classify and canonicalize Ticketmelon event URLs offline before any fetch. */
export function parseTicketmelonUrl(input: string | URL): TicketmelonUrlMatch | undefined {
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
    return { kind: "not_event", message: TICKETMELON_NOT_EVENT_MESSAGE };
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length !== 2 || RESERVED_ORGANIZERS.has(segments[0].toLowerCase())) {
    return { kind: "not_event", message: TICKETMELON_NOT_EVENT_MESSAGE };
  }
  const [organizer, eventSlug] = segments;
  return {
    kind: "event",
    organizer,
    eventSlug,
    canonicalId: `ticketmelon:${organizer.toLowerCase()}:${eventSlug.toLowerCase()}`,
    url: `https://www.ticketmelon.com/${organizer}/${eventSlug}`,
  };
}

type Json = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? decodeHtmlEntities(v) : undefined);
const countryName = (v: unknown): string | undefined =>
  str(v) ?? (v && typeof v === "object" && !Array.isArray(v) ? str((v as Json).name) : undefined);
const shortDate = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function metaTag(html: string, key: string): string | undefined {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]*content=["']([^"']*)["']`, "i");
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${escaped}["']`, "i");
  const m = re1.exec(html) ?? re2.exec(html);
  return m?.[1] ? decodeHtmlEntities(m[1]).trim() : undefined;
}

function titleTag(html: string): string | undefined {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m?.[1] ? decodeHtmlEntities(m[1].replace(/\s+/g, " ")).trim() : undefined;
}

function inferType(text: string): EventType {
  if (/\bconcert\b|\blive\b|\btour\b|\bfestival\b|\brock\b/i.test(text)) return "concert";
  if (/\bshow\b|\bcomedy\b|\btheatre\b/i.test(text)) return "show";
  return "generic";
}

function inferTimeZone(city: string | undefined, country: string | undefined): string {
  const hay = `${city ?? ""} ${country ?? ""}`.toLowerCase();
  if (/singapore|\bsg\b/.test(hay)) return "Asia/Singapore";
  return "Asia/Bangkok";
}

// Parse with scripting enabled, so templates and noscript examples are inert,
// and foreign elements and attribute references follow HTML parsing rules.
function nextDataScript(html: string): string | undefined {
  const document = parse(html, { scriptingEnabled: true });
  const pending: DefaultTreeAdapterMap["node"][] = [...document.childNodes].reverse();
  while (pending.length) {
    const node = pending.pop()!;
    if (!("tagName" in node)) continue;
    if (node.tagName === "script" && node.attrs.some((attr) => attr.name === "id" && attr.value === "__NEXT_DATA__")) {
      return node.childNodes.map((child) => "value" in child ? child.value : "").join("");
    }
    // Template contents live in a separate document fragment and are not traversed.
    for (let i = node.childNodes.length - 1; i >= 0; i--) {
      pending.push(node.childNodes[i]);
    }
  }
  return undefined;
}

export type TicketmelonExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | { kind: "access_restricted"; message: string; suggestedTitle?: string }
  | undefined;

/** Extract Ticketmelon event from JSON-LD or __NEXT_DATA__, or return manual fallback with title (never inventing a date). */
export function ticketmelonEvent(html: string, link: TicketmelonEventLink): TicketmelonExtractResult {
  const fact = (id: string, label: string, value = label, kept?: boolean): Fact => ({
    id,
    label,
    value,
    source: "Ticketmelon",
    sourceUrl: link.url,
    confidence: 0.9,
    provenance: "live",
    ...(kept ? { kept: true } : {}),
  });

  const ogUrl = metaTag(html, "og:url");
  if (ogUrl && parseTicketmelonUrl(ogUrl)?.kind === "not_event") {
    return { kind: "not_event", message: TICKETMELON_NOT_EVENT_MESSAGE };
  }

  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: TICKETMELON_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind === "event") {
    const node = analysis.node;
    const rawName = str(node.name);
    const title = rawName ? cleanEventName(rawName) : undefined;
    const loc = Array.isArray(node.location) ? node.location[0] : node.location;
    const place = loc && typeof loc === "object" ? (loc as Json) : undefined;
    const venue = typeof loc === "string" ? str(loc) : str(place?.name);
    const addr = place?.address && typeof place.address === "object" ? (place.address as Json) : undefined;
    const city = str(addr?.addressLocality);
    const country = countryName(addr?.addressCountry);
    const tz = inferTimeZone(city, country);
    const dateISO = localCalendarDate(node.startDate, tz);
    if (title && dateISO) {
      const facts: Fact[] = [fact("date", shortDate(dateISO), dateISO, true)];
      const endISO = localCalendarDate(node.endDate, tz);
      if (endISO && endISO > dateISO) {
        facts.push(fact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`));
      }
      if (venue) facts.push(fact("venue", venue));
      if (city) facts.push(fact("city", city));
      if (country) facts.push(fact("country", country));
      return { kind: "ok", event: { type: inferType(title), title, venue, city, dateISO, sourceUrl: link.url, facts } };
    }
  }

  const nextRaw = nextDataScript(html);
  if (nextRaw) {
    try {
      const data = JSON.parse(nextRaw) as { props?: { pageProps?: { event?: Json } } };
      const ev = data?.props?.pageProps?.event;
      if (ev && typeof ev === "object") {
        const title = str(ev.name);
        const venue = str(ev.venueName ?? (ev.venue as Json | undefined)?.name);
        const city = str(ev.city ?? (ev.venue as Json | undefined)?.city);
        const country = countryName(ev.country);
        const tz = inferTimeZone(city, country);
        const dateISO = localCalendarDate(ev.startDate ?? ev.start_date, tz);
        if (title && dateISO) {
          const facts: Fact[] = [fact("date", shortDate(dateISO), dateISO, true)];
          if (venue) facts.push(fact("venue", venue));
          if (city) facts.push(fact("city", city));
          if (country) facts.push(fact("country", country));
          return { kind: "ok", event: { type: inferType(title), title, venue, city, dateISO, sourceUrl: link.url, facts } };
        }
      }
    } catch {
      /* fall through to manual fallback */
    }
  }

  const rawTitle = (metaTag(html, "og:title") ?? titleTag(html)?.replace(/\s*-\s*Ticketmelon$/i, "") ?? "").trim();
  const title = rawTitle && !/^Ticketmelon$/i.test(rawTitle) ? cleanEventName(rawTitle) : undefined;
  return {
    kind: "access_restricted",
    ...(title ? { suggestedTitle: title } : {}),
    message: "Ticketmelon didn't include a calendar date or venue on this page. Enter the event details to make your stub.",
  };
}
