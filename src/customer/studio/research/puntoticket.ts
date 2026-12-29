import { parse, type DefaultTreeAdapterTypes } from "parse5";
import type { EventData, EventType, Fact } from "../types";
import { localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, decodeHtmlEntities } from "./jsonLdStructured";
import { cleanEventName } from "./names";

const HOSTS = new Set(["puntoticket.com", "www.puntoticket.com"]);
const TIME_ZONE = "America/Santiago";

const RESERVED_SEGMENTS = new Set([
  "todos",
  "teatro",
  "musica",
  "evento",
  "eventos",
  "paginas",
  "deportes",
  "familia",
  "conciertos",
  "festivales",
  "comedia",
  "cultura",
  "especial",
  "buscar",
  "search",
  "ayuda",
  "help",
  "contacto",
  "contact",
  "terminos",
  "privacidad",
  "login",
  "registro",
  "ingresar",
  "mi-cuenta",
  "puntoticket",
]);

export const PUNTOTICKET_NOT_EVENT_MESSAGE =
  "Open a single Punto Ticket event page and copy its link. Category and calendar pages cannot make a dated stub.";

export interface PuntoTicketEventLink {
  kind: "event";
  slug: string;
  canonicalId: string;
  url: string;
}

export type PuntoTicketUrlMatch = PuntoTicketEventLink | { kind: "not_event"; message: string };

/** Classify and canonicalize Punto Ticket URLs offline before any fetch. */
export function parsePuntoticketUrl(input: string | URL): PuntoTicketUrlMatch | undefined {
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
    return { kind: "not_event", message: PUNTOTICKET_NOT_EVENT_MESSAGE };
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length !== 1) {
    return { kind: "not_event", message: PUNTOTICKET_NOT_EVENT_MESSAGE };
  }
  const slug = segments[0];
  let decodedSlug: string;
  try {
    decodedSlug = decodeURIComponent(slug);
  } catch {
    return { kind: "not_event", message: PUNTOTICKET_NOT_EVENT_MESSAGE };
  }
  if (RESERVED_SEGMENTS.has(decodedSlug.toLowerCase())) {
    return { kind: "not_event", message: PUNTOTICKET_NOT_EVENT_MESSAGE };
  }
  return {
    kind: "event",
    slug,
    canonicalId: `puntoticket:event:${slug.toLowerCase()}`,
    url: `https://www.puntoticket.com/${slug}`,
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

function inferType(types: string[], text: string): EventType {
  if (types.some((t) => /MusicEvent|Festival/.test(t))) return "concert";
  if (types.some((t) => /SportsEvent/.test(t))) return "game";
  if (types.some((t) => /TheaterEvent|ComedyEvent|DanceEvent|ScreeningEvent/.test(t))) return "show";
  const lower = text.toLowerCase();
  if (/\bconcert\b|\bconcierto\b|\btour\b|\bfestival\b|\ben vivo\b/.test(lower)) return "concert";
  if (/\bteatro\b|\bcomedy\b|\bcomedia\b|\bshow\b/.test(lower)) return "show";
  if (/\bpartido\b|\bestadio\b|\bfutbol\b|\bfútbol\b/.test(lower)) return "game";
  return "generic";
}

function performerNames(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out: string[] = [];
  for (const item of list) {
    const name = typeof item === "string" ? str(item) : item && typeof item === "object" ? str((item as Json).name) : undefined;
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

export type PuntoTicketExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | undefined;

function hasCategoryCanonical(html: string, documentUrl: string): boolean {
  const pending: DefaultTreeAdapterTypes.Node[] = [parse(html)];
  const canonicals: string[] = [];
  let baseUrl = documentUrl;
  let foundBase = false;
  while (pending.length) {
    const node = pending.pop()!;
    // Follow only document children. parse5 keeps template content in a separate fragment.
    if ("childNodes" in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]);
    }
    if (!("tagName" in node) || node.namespaceURI !== "http://www.w3.org/1999/xhtml") continue;
    if (node.tagName === "base" && !foundBase) {
      const href = node.attrs.find((attr) => attr.name === "href")?.value;
      if (href !== undefined) {
        foundBase = true;
        try {
          const base = new URL(href, documentUrl);
          if (base.protocol !== "data:" && base.protocol !== "javascript:") baseUrl = base.href;
        } catch {
          // An invalid first base falls back to the document URL.
        }
      }
    }
    if (node.tagName !== "link") continue;
    const rel = node.attrs.find((attr) => attr.name === "rel")?.value;
    if (!rel?.split(/[\t\n\f\r ]+/).some((token) => token.toLowerCase() === "canonical")) continue;
    const href = node.attrs.find((attr) => attr.name === "href")?.value;
    if (href !== undefined) canonicals.push(href);
  }
  for (const href of canonicals) {
    try {
      const canonical = new URL(href, baseUrl);
      const segments = canonical.pathname.split("/").filter(Boolean);
      if (segments.length === 1 && RESERVED_SEGMENTS.has(decodeURIComponent(segments[0]).toLowerCase()) &&
          parsePuntoticketUrl(canonical)?.kind === "not_event") return true;
    } catch {
      // An invalid canonical URL is not evidence that this is a category page.
    }
  }
  return false;
}

/** Extract a Punto Ticket event from schema.org Event JSON-LD. Pages without an Event node never become title stubs. */
export function puntoticketEvent(html: string, link: PuntoTicketEventLink, documentUrl = link.url): PuntoTicketExtractResult {
  if (hasCategoryCanonical(html, documentUrl)) {
    return { kind: "not_event", message: PUNTOTICKET_NOT_EVENT_MESSAGE };
  }
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: PUNTOTICKET_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  const node = analysis.node;
  const rawName = str(node.name);
  const title = rawName ? cleanEventName(rawName) : undefined;
  const dateISO = localCalendarDate(node.startDate, TIME_ZONE);
  if (!title || !dateISO) return undefined;

  const loc = Array.isArray(node.location) ? node.location[0] : node.location;
  const place = loc && typeof loc === "object" ? (loc as Json) : undefined;
  const venue = typeof loc === "string" ? str(loc) : str(place?.name);
  const addr = place?.address && typeof place.address === "object" ? (place.address as Json) : undefined;
  const city = str(addr?.addressLocality);
  const country = str(
    typeof addr?.addressCountry === "object" && addr.addressCountry ? (addr.addressCountry as Json).name : addr?.addressCountry,
  );

  const fact = (id: string, label: string, value = label, kept?: boolean): Fact => ({
    id,
    label,
    value,
    source: "Punto Ticket",
    sourceUrl: link.url,
    confidence: 0.9,
    provenance: "live",
    ...(kept ? { kept: true } : {}),
  });

  const facts: Fact[] = [fact("date", shortDate(dateISO), dateISO, true)];
  const endISO = localCalendarDate(node.endDate, TIME_ZONE);
  if (endISO && endISO > dateISO) {
    facts.push(fact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`));
  }
  if (venue) facts.push(fact("venue", venue));
  if (city) facts.push(fact("city", city));
  if (country) facts.push(fact("country", country));

  const performers = performerNames(node.performer);
  if (performers.length > 0 && !(performers.length === 1 && performers[0].toLowerCase() === title.toLowerCase())) {
    facts.push(fact("lineup", performers.slice(0, 3).join(" · "), performers.join(", ")));
  }

  const type = inferType(schemaTypes(node), `${title} ${str(node.description) ?? ""} ${performers.join(" ")}`);
  return {
    kind: "ok",
    event: { type, title, venue, city, dateISO, sourceUrl: link.url, facts },
  };
}
