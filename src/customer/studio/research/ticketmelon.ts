import type { EventData, EventType, Fact } from "../types";
import { localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, decodeHtmlEntities } from "./jsonLd";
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

// Scan tags, respecting quoted attributes and raw-text elements, so examples in
// comments, templates, attributes, and script text cannot masquerade as page data.
function nextDataScript(html: string): string | undefined {
  const tag = /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<\/?[a-zA-Z][^\s/>]*(?:\s+(?:"[^"]*"|'[^']*'|[^'">])*)?\s*\/?>/g;
  const rawText = new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "plaintext"]);
  let templateDepth = 0;
  let match: RegExpExecArray | null;
  while ((match = tag.exec(html))) {
    const token = match[0];
    const nameMatch = /^<(\/?)([a-zA-Z][^\s/>]*)/.exec(token);
    if (!nameMatch) continue;
    const closing = nameMatch[1] === "/";
    const name = nameMatch[2].toLowerCase();
    if (name === "template") {
      if (closing) templateDepth = Math.max(0, templateDepth - 1);
      else templateDepth++;
      continue;
    }
    if (closing || !rawText.has(name)) continue;

    const end = new RegExp(`</${name}(?=[\\s/>])[^>]*>`, "ig");
    end.lastIndex = tag.lastIndex;
    const endMatch = end.exec(html);
    if (!endMatch) return undefined;
    if (name === "script" && templateDepth === 0) {
      const attrs = token.slice(nameMatch[0].length, -1);
      const attr = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      let a: RegExpExecArray | null;
      while ((a = attr.exec(attrs))) {
        if (a[1].toLowerCase() === "id") {
          if (decodeHtmlEntities(a[2] ?? a[3] ?? a[4] ?? "") === "__NEXT_DATA__") {
            return html.slice(tag.lastIndex, endMatch.index);
          }
          break; // HTML uses the first occurrence of a duplicate attribute.
        }
      }
    }
    tag.lastIndex = end.lastIndex;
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
    const country = str(addr?.addressCountry);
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
        const country = str(ev.country);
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
