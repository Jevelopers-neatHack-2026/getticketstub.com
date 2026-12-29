import type { EventData, EventType, Fact } from "../types";
import { australianTimeZone } from "./australianZones";
import { localCalendarDate } from "./dates";
import { decodeHtmlEntities, findJsonLdEvents } from "./jsonLdStructured";
import { cleanEventName } from "./names";

const HOST_TLD: Record<string, "com.au" | "co.nz"> = {
  "moshtix.com.au": "com.au",
  "www.moshtix.com.au": "com.au",
  "moshtix.co.nz": "co.nz",
  "www.moshtix.co.nz": "co.nz",
};

export const MOSHTIX_NOT_EVENT_MESSAGE =
  "Open a single Moshtix event page and copy its link. Home, search, venue, and news pages cannot make a dated stub.";

export interface MoshtixEventLink {
  kind: "event";
  id: string;
  tld: "com.au" | "co.nz";
  canonicalId: string;
  url: string;
}

export type MoshtixUrlMatch = MoshtixEventLink | { kind: "not_event"; message: string };

/** Classify and canonicalize Moshtix AU/NZ event URLs offline before any fetch. */
export function parseMoshtixUrl(input: string | URL): MoshtixUrlMatch | undefined {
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
  const tld = HOST_TLD[host];
  if (!tld) return undefined;

  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: MOSHTIX_NOT_EVENT_MESSAGE };
  }
  const match = /^\/v2\/event\/([^/]+)\/([1-9][0-9]*)\/?$/i.exec(url.pathname);
  if (!match) {
    return { kind: "not_event", message: MOSHTIX_NOT_EVENT_MESSAGE };
  }
  const [, slug, id] = match;
  return {
    kind: "event",
    id,
    tld,
    canonicalId: `moshtix:${tld}:event:${id}`,
    url: `https://www.moshtix.${tld}/v2/event/${slug}/${id}`,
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
  if (/\bconcert\b|\btour\b|\bfestival\b|\bgig\b|\bawards\b|\blive\b/.test(lower)) return "concert";
  if (/\btheatre\b|\btheater\b|\bcomedy\b|\bshow\b/.test(lower)) return "show";
  return "generic";
}

function normalizeAllCaps(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/[A-Z]/.test(trimmed) && trimmed === trimmed.toUpperCase()) {
    return trimmed.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());
  }
  return trimmed;
}

function selectMatchingEventNode(nodes: Json[], link: MoshtixEventLink): Json | undefined {
  const matches: Json[] = [];
  let anyExplicitIdentity = false;
  for (const node of nodes) {
    let matched = false;
    let conflicting = false;
    for (const identity of [node.url, node["@id"]].flat()) {
      if (identity === undefined) continue;
      // Local graph identifiers and blank node IDs do not identify a performance.
      if (typeof identity === "string" && (identity.startsWith("#") || identity.startsWith("_:"))) continue;
      anyExplicitIdentity = true;
      if (typeof identity !== "string") {
        conflicting = true;
        break;
      }
      const parsed = parseMoshtixUrl(identity);
      if (parsed?.kind === "event" && parsed.id === link.id && parsed.tld === link.tld) {
        matched = true;
      } else if (parsed) {
        conflicting = true;
      }
    }
    if (matched && !conflicting) matches.push(node);
  }
  if (matches.length === 1) return matches[0];
  if (matches.length === 0 && nodes.length === 1 && !anyExplicitIdentity) return nodes[0];
  return undefined;
}

function splitVenueAndCity(rawVenue: string | undefined, addrLocality: string | undefined, addrRegion: string | undefined): {
  venue?: string;
  city?: string;
} {
  if (rawVenue) {
    const commaIdx = rawVenue.lastIndexOf(",");
    if (commaIdx > 0 && commaIdx < rawVenue.length - 1) {
      const venuePart = normalizeAllCaps(rawVenue.slice(0, commaIdx));
      const cityPart = normalizeAllCaps(rawVenue.slice(commaIdx + 1));
      if (venuePart && cityPart) return { venue: venuePart, city: cityPart };
    }
  }
  return {
    venue: normalizeAllCaps(rawVenue),
    city: normalizeAllCaps(addrLocality) ?? normalizeAllCaps(addrRegion),
  };
}

export type MoshtixExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | undefined;

/** Extract the matching Moshtix event from multi-node AU/NZ JSON-LD without falling back to unrelated nodes or title. */
export function moshtixEvent(html: string, link: MoshtixEventLink): MoshtixExtractResult {
  const nodes = findJsonLdEvents(html, link.url, ({ iri, url }, field) => {
    if (field === "@id" && iri?.startsWith("_:")) return iri;
    if (!url) return null;
    if (iri?.startsWith("#") && url.href.split("#")[0] === link.url) return iri;
    // Moshtix also publishes references with a hostname but no URL scheme.
    if (iri && /^[^/:?#]+(?:\/|$)/.test(iri) && parseMoshtixUrl(iri)) return `https://${iri}`;
    return url.href;
  });
  const node = selectMatchingEventNode(nodes, link);
  if (!node) return undefined;

  const rawName = str(node.name);
  const title = rawName ? cleanEventName(rawName) : undefined;
  const loc = Array.isArray(node.location) ? node.location[0] : node.location;
  const place = loc && typeof loc === "object" ? (loc as Json) : undefined;
  const rawVenue = typeof loc === "string" ? str(loc) : str(place?.name);
  const addr = place?.address && typeof place.address === "object" ? (place.address as Json) : undefined;
  const region = str(addr?.addressRegion);
  const tz = link.tld === "co.nz" ? "Pacific/Auckland" : australianTimeZone(region) ?? "Australia/Sydney";

  const dateISO = localCalendarDate(node.startDate, tz);
  if (!title || !dateISO) return undefined;

  const { venue, city } = splitVenueAndCity(rawVenue, str(addr?.addressLocality), region);
  const country =
    link.tld === "co.nz"
      ? "New Zealand"
      : str(typeof addr?.addressCountry === "object" && addr.addressCountry ? (addr.addressCountry as Json).name : addr?.addressCountry);

  const fact = (id: string, label: string, value = label, kept?: boolean): Fact => ({
    id,
    label,
    value,
    source: "Moshtix",
    sourceUrl: link.url,
    confidence: 0.9,
    provenance: "live",
    ...(kept ? { kept: true } : {}),
  });

  const facts: Fact[] = [fact("date", shortDate(dateISO), dateISO, true)];
  const endISO = localCalendarDate(node.endDate, tz);
  if (endISO && endISO > dateISO) {
    facts.push(fact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`));
  }
  if (venue) facts.push(fact("venue", venue));
  if (city) facts.push(fact("city", city));
  if (country) facts.push(fact("country", country));

  const type = inferType(schemaTypes(node), `${title} ${str(node.description) ?? ""}`);
  return {
    kind: "ok",
    event: { type, title, venue, city, dateISO, sourceUrl: link.url, facts },
  };
}
