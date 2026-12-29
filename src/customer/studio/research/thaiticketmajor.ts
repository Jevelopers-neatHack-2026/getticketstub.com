import type { EventData, EventType, Fact } from "../types";
import { localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, decodeHtmlEntities, findJsonLdById } from "./jsonLd";
import { cleanEventName } from "./names";

const EVENT_HOSTS = new Set(["thaiticketmajor.com", "www.thaiticketmajor.com"]);
const BOOKING_HOSTS = new Set(["booking.thaiticketmajor.com"]);
const TIME_ZONE = "Asia/Bangkok";
const MAX_MULTI_DAY_CHOICES = 14;

export const THAITICKETMAJOR_NOT_EVENT_MESSAGE =
  "Open a single ThaiTicketMajor event page and copy its link. Search, category index, and booking-flow pages cannot make a dated stub.";

export interface ThaiTicketMajorEventLink {
  kind: "event";
  category: string;
  slug: string;
  canonicalId: string;
  url: string;
}

export type ThaiTicketMajorUrlMatch = ThaiTicketMajorEventLink | { kind: "not_event"; message: string };

/** Classify and canonicalize ThaiTicketMajor URLs offline. `booking.` search/flow URLs are refused pre-fetch. */
export function parseThaiTicketMajorUrl(input: string | URL): ThaiTicketMajorUrlMatch | undefined {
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
  if (BOOKING_HOSTS.has(host)) {
    return { kind: "not_event", message: THAITICKETMAJOR_NOT_EVENT_MESSAGE };
  }
  if (!EVENT_HOSTS.has(host)) return undefined;

  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: THAITICKETMAJOR_NOT_EVENT_MESSAGE };
  }
  const m = /^\/(concert|sport|variety|theaters|show|exhibition)\/([A-Za-z0-9][A-Za-z0-9_.-]*)\.html$/i.exec(url.pathname);
  if (!m) {
    return { kind: "not_event", message: THAITICKETMAJOR_NOT_EVENT_MESSAGE };
  }
  const category = m[1].toLowerCase();
  const slug = m[2];
  return {
    kind: "event",
    category,
    slug,
    canonicalId: `thaiticketmajor:${category}:${slug.toLowerCase()}`,
    url: `https://www.thaiticketmajor.com/${category}/${slug}.html`,
  };
}

type Json = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? decodeHtmlEntities(v) : undefined);
const shortDate = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function schemaTypes(node: Json): string[] {
  const raw = node["@type"];
  return (Array.isArray(raw) ? raw : [raw])
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.replace(/^https?:\/\/schema\.org\//, ""));
}

function inferType(types: string[], category: string, text: string): EventType {
  if (types.some((t) => /MusicEvent|Festival/.test(t)) || category === "concert") return "concert";
  if (types.some((t) => /SportsEvent/.test(t)) || category === "sport") return "game";
  if (types.some((t) => /TheaterEvent|ComedyEvent|DanceEvent|ScreeningEvent/.test(t)) || category === "theaters" || category === "show") {
    return "show";
  }
  if (/\bconcert\b|\btour\b|\bfestival\b/i.test(text)) return "concert";
  return "generic";
}

function isGregorianDate(dateISO: string | undefined): dateISO is string {
  if (!dateISO) return false;
  const year = Number(dateISO.slice(0, 4));
  // Guard against Buddhist-era years (e.g. 2569 BE = 2026 CE) ever leaking into event dates.
  return Number.isInteger(year) && year >= 1900 && year < 2400;
}

function enumerateDateChoices(startISO: string, endISO: string | undefined): string[] {
  if (!endISO || endISO <= startISO) return [startISO];
  const out: string[] = [startISO];
  const cur = new Date(`${startISO}T12:00:00Z`);
  const endMs = Date.parse(`${endISO}T12:00:00Z`);
  while (out.length < MAX_MULTI_DAY_CHOICES && cur.getTime() < endMs) {
    cur.setUTCDate(cur.getUTCDate() + 1);
    const iso = cur.toISOString().slice(0, 10);
    if (iso <= endISO) out.push(iso);
  }
  return out;
}

function inferCity(addr: Json | undefined, title: string, venue: string | undefined): string | undefined {
  const locality = str(addr?.addressLocality);
  if (locality) return locality;
  const region = str(addr?.addressRegion);
  if (region) return /กรุงเทพ/i.test(region) ? "Bangkok" : region;
  const street = str(addr?.streetAddress) ?? "";
  if (/bangkok|กรุงเทพ/i.test(`${street} ${venue ?? ""} ${title}`)) return "Bangkok";
  return undefined;
}

export type ThaiTicketMajorExtractResult =
  | { kind: "ok"; event: EventData; dateConfidence?: number }
  | { kind: "not_event"; message: string }
  | undefined;

/** Extract ThaiTicketMajor event from schema.org JSON-LD only (never body/BE-year text fallback). */
export function thaiticketmajorEvent(html: string, link: ThaiTicketMajorEventLink): ThaiTicketMajorExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: THAITICKETMAJOR_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  const node = analysis.node;
  const rawName = str(node.name);
  const title = rawName ? cleanEventName(rawName) : undefined;
  const dateISO = localCalendarDate(node.startDate, TIME_ZONE);
  if (!title || !isGregorianDate(dateISO)) return undefined;

  const rawEndISO = localCalendarDate(node.endDate, TIME_ZONE);
  const endISO = isGregorianDate(rawEndISO) && rawEndISO > dateISO ? rawEndISO : undefined;
  const dateChoices = enumerateDateChoices(dateISO, endISO);
  const multiDay = dateChoices.length > 1;

  const loc = Array.isArray(node.location) ? node.location[0] : node.location;
  const place = loc && typeof loc === "object" ? (loc as Json) : undefined;
  const id = str(place?.["@id"]);
  const referencedPlace = id ? findJsonLdById(html).get(id) : undefined;
  const venue = typeof loc === "string" ? str(loc) : str(place?.name) ?? str(referencedPlace?.name);
  const inlineAddr = place?.address && typeof place.address === "object" ? (place.address as Json) : undefined;
  const referencedAddr = referencedPlace?.address && typeof referencedPlace.address === "object" ? (referencedPlace.address as Json) : undefined;
  const addr = inlineAddr || referencedAddr ? { ...referencedAddr, ...inlineAddr } : undefined;
  const city = inferCity(addr, title, venue);
  const country = str(
    typeof addr?.addressCountry === "object" && addr.addressCountry ? (addr.addressCountry as Json).name : addr?.addressCountry,
  );

  const fact = (id: string, label: string, value = label, confidence = 0.9, kept?: boolean): Fact => ({
    id,
    label,
    value,
    source: "ThaiTicketMajor",
    sourceUrl: link.url,
    confidence,
    provenance: "live",
    ...(kept ? { kept: true } : {}),
  });

  const dateConfidence = multiDay ? 0.7 : 0.9;
  const facts: Fact[] = [
    {
      ...fact("date", shortDate(dateISO), dateISO, dateConfidence, !multiDay),
      ...(multiDay ? { alternatives: dateChoices } : {}),
    },
  ];
  if (endISO) {
    facts.push(fact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`));
  }
  if (venue) facts.push(fact("venue", venue));
  if (city) facts.push(fact("city", city));
  if (country) facts.push(fact("country", country));

  const type = inferType(schemaTypes(node), link.category, `${title} ${str(node.description) ?? ""}`);
  return {
    kind: "ok",
    dateConfidence,
    event: { type, title, venue, city, dateISO, sourceUrl: link.url, facts },
  };
}
