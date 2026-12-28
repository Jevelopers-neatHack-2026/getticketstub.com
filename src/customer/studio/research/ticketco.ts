import type { EventData, EventType, Fact } from "../types";
import { guessDateRangeFromText, localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, decodeHtmlEntities } from "./jsonLd";
import { cleanEventName } from "./names";

const ROOT_HOSTS = new Set(["ticketco.events", "www.ticketco.events"]);
const RESERVED_SUBDOMAINS = new Set(["www", "api", "assets", "cdn", "support", "help", "blog", "status", "admin"]);

const COUNTRY_TZ: Record<string, string> = {
  no: "Europe/Oslo",
  se: "Europe/Stockholm",
  dk: "Europe/Copenhagen",
  uk: "Europe/London",
  gb: "Europe/London",
  ie: "Europe/Dublin",
  pl: "Europe/Warsaw",
  de: "Europe/Berlin",
  nl: "Europe/Amsterdam",
};

export const TICKETCO_NOT_EVENT_MESSAGE =
  "Open a single TicketCo event page and copy its link. Listing and home pages cannot make a dated stub.";
export const TICKETCO_MULTI_EVENT_MESSAGE =
  "This TicketCo page lists several events. Open one event and copy its link.";

export interface TicketCoEventLink {
  kind: "event";
  tenant: string;
  country: string;
  lang: string;
  slug: string;
  timeZone: string;
  canonicalId: string;
  url: string;
}

export type TicketCoUrlMatch = TicketCoEventLink | { kind: "not_event"; message: string };

/** Classify and canonicalize TicketCo tenant event URLs offline before any fetch. */
export function parseTicketCoUrl(input: string | URL): TicketCoUrlMatch | undefined {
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
  const isRoot = ROOT_HOSTS.has(host);
  const tenant = !isRoot && host.endsWith(".ticketco.events") ? host.slice(0, -".ticketco.events".length) : undefined;
  if (!isRoot && (!tenant || !/^[a-z0-9-]+$/.test(tenant) || RESERVED_SUBDOMAINS.has(tenant))) {
    return undefined;
  }

  if (isRoot) {
    return { kind: "not_event", message: TICKETCO_NOT_EVENT_MESSAGE };
  }
  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: TICKETCO_NOT_EVENT_MESSAGE };
  }

  const m = /^\/([a-z]{2})\/([a-z]{2})\/e\/([^/]+)\/?$/i.exec(url.pathname);
  if (!m) {
    return { kind: "not_event", message: TICKETCO_NOT_EVENT_MESSAGE };
  }
  const country = m[1].toLowerCase();
  const lang = m[2].toLowerCase();
  const slug = m[3];
  return {
    kind: "event",
    tenant: tenant!,
    country,
    lang,
    slug,
    timeZone: COUNTRY_TZ[country] ?? "Europe/Oslo",
    canonicalId: `ticketco:${tenant}:${slug.toLowerCase()}`,
    url: `https://${host}/${country}/${lang}/e/${slug}`,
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

// Ignore inert markup only for the widget fallback; JSON-LD still needs the original HTML.
function activeMarkup(html: string): string {
  const tokens = /<!--[\s\S]*?(?:-->|$)|<script\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?(?:<\/script\s*>|$)|<\/?template\b(?:"[^"]*"|'[^']*'|[^'">])*>|<[a-z!\/](?:"[^"]*"|'[^']*'|[^'">])*>/gi;
  // Do not let a quoted > in an opening tag terminate that tag early.
  let depth = 0;
  let cursor = 0;
  let active = "";
  for (const match of html.matchAll(tokens)) {
    if (!depth) active += html.slice(cursor, match.index);
    const token = match[0];
    if (/^<template\b/i.test(token)) depth++;
    else if (/^<\/template\b/i.test(token)) depth = Math.max(0, depth - 1);
    else if (!depth && !/^<!--|^<script\b/i.test(token)) active += token;
    else if (!depth) active += " ";
    cursor = match.index + token.length;
  }
  if (!depth) active += html.slice(cursor);
  return active;
}

function mapLocationName(html: string): string | undefined {
  for (const match of html.matchAll(/<[a-z][a-z0-9:-]*\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi)) {
    const attributes = new Map<string, string>();
    for (const attr of match[0].matchAll(/\s([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attributes.set(attr[1].toLowerCase(), attr[2] ?? attr[3] ?? attr[4]);
    }
    if (attributes.get("class")?.split(/\s+/).includes("js-google-map")) {
      const name = attributes.get("data-location-name");
      if (name) return decodeHtmlEntities(name).trim();
    }
  }
  return undefined;
}

function inferType(text: string): EventType {
  const lower = text.toLowerCase();
  if (/\bconcert\b|\bkonsert\b|\btour\b|\bfestival\b|\blive\b|\btribute\b/i.test(lower)) return "concert";
  if (/\bstandup\b|\bcomedy\b|\bteater\b|\btheatre\b|\bshow\b/i.test(lower)) return "show";
  return "generic";
}

function extractCityFromDescription(desc: string | undefined): string | undefined {
  if (!desc) return undefined;
  const pinMatch = /📍\s*([^,\n🎟️]+),\s*([A-Za-zÀ-ÖØ-öø-ÿ -]{2,40}?)(?=\s*(?:🎟️|$|\n))/.exec(desc);
  if (pinMatch?.[2]) return pinMatch[2].trim();
  return undefined;
}

export type TicketCoExtractResult =
  | { kind: "ok"; event: EventData; dateConfidence?: number }
  | { kind: "not_event"; message: string }
  | { kind: "access_restricted"; message: string; suggestedTitle?: string }
  | undefined;

/**
 * Extract TicketCo event details:
 * 1. Refuse multi-Event listing pages (`multi_event`).
 * 2. Parse Event JSON-LD if present, converting UTC timestamps to Europe/Oslo or Europe/London.
 * 3. Otherwise parse TicketCo's structured `<strong>DD Mon YYYY</strong>` date widget and `.js-google-map` venue.
 * 4. If no dated structured block exists (e.g., slug/title date mismatch with no year), return manual fallback without inventing a date.
 */
export function ticketcoEvent(html: string, link: TicketCoEventLink): TicketCoExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: TICKETCO_MULTI_EVENT_MESSAGE };
  }

  const fact = (id: string, label: string, value = label, confidence = 0.9, kept?: boolean): Fact => ({
    id,
    label,
    value,
    source: "TicketCo",
    sourceUrl: link.url,
    confidence,
    provenance: "live",
    ...(kept ? { kept: true } : {}),
  });

  if (analysis.kind === "event") {
    const node = analysis.node;
    const rawName = str(node.name);
    const title = rawName ? cleanEventName(rawName) : undefined;
    const dateISO = localCalendarDate(node.startDate, link.timeZone);
    if (!title || !dateISO) return undefined;
    const loc = Array.isArray(node.location) ? node.location[0] : node.location;
    const place = loc && typeof loc === "object" ? (loc as Json) : undefined;
    const venue = typeof loc === "string" ? str(loc) : str(place?.name);
    const addr = place?.address && typeof place.address === "object" ? (place.address as Json) : undefined;
    const city = str(addr?.addressLocality);
    const facts: Fact[] = [fact("date", shortDate(dateISO), dateISO, 0.9, true)];
    const endISO = localCalendarDate(node.endDate, link.timeZone);
    if (endISO && endISO > dateISO) {
      facts.push(fact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`));
    }
    if (venue) facts.push(fact("venue", venue));
    if (city) facts.push(fact("city", city));
    return {
      kind: "ok",
      event: { type: inferType(`${title} ${str(node.description) ?? ""}`), title, venue, city, dateISO, sourceUrl: link.url, facts },
    };
  }

  const activeHtml = activeMarkup(html);
  const rawOgTitle = metaTag(activeHtml, "og:title")?.replace(/\s*@TicketCo\s*$/i, "").trim();
  const title = rawOgTitle || titleTag(activeHtml);
  if (!title || /^TicketCo$/i.test(title)) return undefined;

  // TicketCo event pages with active dates emit a structured header:
  // <h3 ...><span>Friday</span> <strong>25 Dec 2026</strong> ...</h3> [Ends ... <strong>26 Dec 2026</strong>]
  let dateISO: string | undefined;
  for (const h3Match of activeHtml.matchAll(/<h3\b[^>]*>([\s\S]{0,400}?)<\/h3>/gi)) {
    for (const strongMatch of h3Match[1].matchAll(/<strong\b[^>]*>\s*([^<]{6,32}?)\s*<\/strong>/gi)) {
      const guess = guessDateRangeFromText(decodeHtmlEntities(strongMatch[1]));
      if (guess?.startISO) {
        dateISO = guess.startISO;
        break;
      }
    }
    if (dateISO) break;
  }

  const venue = mapLocationName(activeHtml);
  const desc = metaTag(activeHtml, "og:description") ?? metaTag(activeHtml, "Description");
  const city = extractCityFromDescription(desc);

  if (!dateISO) {
    return {
      kind: "access_restricted",
      suggestedTitle: cleanEventName(title),
      message: "TicketCo didn't include a full calendar date for this event. Enter the event details to make your stub.",
    };
  }

  const endWidget = /Ends\s+(?:[A-Za-z]+\s+)?<strong>\s*([^<]{6,32}?)\s*<\/strong>/i.exec(activeHtml);
  const endGuess = endWidget?.[1] ? guessDateRangeFromText(decodeHtmlEntities(endWidget[1])) : undefined;
  const endISO = endGuess?.startISO && endGuess.startISO > dateISO ? endGuess.startISO : undefined;

  const facts: Fact[] = [fact("date", shortDate(dateISO), dateISO, 0.85, true)];
  if (endISO) {
    facts.push(fact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`, 0.85));
  }
  if (venue) facts.push(fact("venue", venue, venue, 0.85));
  if (city) facts.push(fact("city", city, city, 0.8));

  return {
    kind: "ok",
    dateConfidence: 0.85,
    event: {
      type: inferType(`${title} ${desc ?? ""}`),
      title: cleanEventName(title),
      venue,
      city,
      dateISO,
      sourceUrl: link.url,
      facts,
    },
  };
}
