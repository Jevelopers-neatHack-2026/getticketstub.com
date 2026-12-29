import type { EventData, EventType, Fact } from "../types";
import { localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, decodeHtmlEntities } from "./jsonLd";
import { cleanEventName } from "./names";

const HOST = "world.nol.com";
const TIME_ZONE = "Asia/Seoul";
const VERIFIED_LANGUAGES = new Set(["en"]);
const MAX_MULTI_DAY_CHOICES = 14;

const KOREAN_CITY_MAP: readonly [RegExp, string][] = [
  [/^인천/i, "Incheon"],
  [/^서울/i, "Seoul"],
  [/^부산/i, "Busan"],
  [/^대구/i, "Daegu"],
  [/^대전/i, "Daejeon"],
  [/^광주/i, "Gwangju"],
  [/^수원/i, "Suwon"],
  [/^고양/i, "Goyang"],
  [/^성남/i, "Seongnam"],
];

export const NOLWORLD_NOT_EVENT_MESSAGE =
  "Open a single NOL World ticket product page and copy its link. Home, stays, travel, transport, and unverified language pages cannot make a dated stub.";

export interface NolWorldEventLink {
  kind: "event";
  productId: string;
  language: string;
  canonicalId: string;
  canonicalUrl: string;
  url: string;
}

export type NolWorldUrlMatch = NolWorldEventLink | { kind: "not_event"; message: string };

/** Classify and canonicalize NOL World ticket product URLs offline. Domestic Interpark/NOL hosts remain unrecognized. */
export function parseNolWorldUrl(input: string | URL): NolWorldUrlMatch | undefined {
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
  if (host !== HOST) return undefined;

  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: NOLWORLD_NOT_EVENT_MESSAGE };
  }
  const m = /^\/([a-z]{2}(?:-[a-z]{2})?)\/ticket\/(?:places\/([0-9]+)\/)?products\/([0-9]+)\/?$/i.exec(url.pathname);
  if (!m) {
    return { kind: "not_event", message: NOLWORLD_NOT_EVENT_MESSAGE };
  }
  const lang = m[1].toLowerCase();
  if (!VERIFIED_LANGUAGES.has(lang)) {
    return { kind: "not_event", message: NOLWORLD_NOT_EVENT_MESSAGE };
  }
  const placeId = m[2];
  const productId = m[3];
  const canonicalUrl = `https://world.nol.com/${lang}/ticket/products/${productId}`;
  const fetchPath = placeId ? `/${lang}/ticket/places/${placeId}/products/${productId}` : `/${lang}/ticket/products/${productId}`;
  return {
    kind: "event",
    productId,
    language: lang,
    canonicalId: `nolworld:product:${productId}`,
    canonicalUrl,
    url: `https://world.nol.com${fetchPath}`,
  };
}

type Json = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? decodeHtmlEntities(v) : undefined);
const shortDate = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function normalizeFullwidthBrackets(text: string): string {
  return text.replace(/\uFF3B/g, "[").replace(/\uFF3D/g, "]").replace(/\s+/g, " ").trim();
}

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
  if (/\bconcert\b|\btour\b|\bfestival\b|\bfanmeeting\b|\blive\b/.test(lower)) return "concert";
  if (/\bmusical\b|\btheatre\b|\btheater\b|\bplay\b|\bshow\b/.test(lower)) return "show";
  return "generic";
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

function inferKoreanCity(addr: Json | undefined, title: string): string | undefined {
  const locality = str(addr?.addressLocality);
  if (locality) return locality;
  const street = str(addr?.streetAddress) ?? "";
  for (const [re, city] of KOREAN_CITY_MAP) {
    if (re.test(street)) return city;
  }
  const titleMatch = /\bin\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)$/.exec(title);
  return titleMatch?.[1];
}

export type NolWorldExtractResult =
  | { kind: "ok"; event: EventData; dateConfidence?: number }
  | { kind: "not_event"; message: string }
  | undefined;

/** Extract public NOL World concert metadata. Never attempts any login, queue, or fan-club bypass. */
export function nolworldEvent(html: string, link: NolWorldEventLink): NolWorldExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: NOLWORLD_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  const node = analysis.node;
  for (const reference of [node.url, node["@id"]]) {
    if (typeof reference !== "string" || !reference.trim()) continue;
    try {
      const identity = parseNolWorldUrl(new URL(reference.trim(), link.url));
      if (identity?.kind === "event" && identity.productId !== link.productId) {
        return { kind: "not_event", message: NOLWORLD_NOT_EVENT_MESSAGE };
      }
    } catch {
      // An unrecognizable reference does not identify a NOL World product.
    }
  }
  const rawName = str(node.name);
  const title = rawName ? normalizeFullwidthBrackets(cleanEventName(rawName)) : undefined;
  const dateISO = localCalendarDate(node.startDate, TIME_ZONE);
  if (!title || !dateISO) return undefined;

  const endISO = localCalendarDate(node.endDate, TIME_ZONE);
  const dateChoices = enumerateDateChoices(dateISO, endISO);
  const multiDay = dateChoices.length > 1;

  const loc = Array.isArray(node.location) ? node.location[0] : node.location;
  const place = loc && typeof loc === "object" ? (loc as Json) : undefined;
  const venue = typeof loc === "string" ? str(loc) : str(place?.name);
  const addr = place?.address && typeof place.address === "object" ? (place.address as Json) : undefined;
  const city = inferKoreanCity(addr, title);
  const country = str(
    typeof addr?.addressCountry === "object" && addr.addressCountry ? (addr.addressCountry as Json).name : addr?.addressCountry,
  );

  const fact = (id: string, label: string, value = label, confidence = 0.9, kept?: boolean): Fact => ({
    id,
    label,
    value,
    source: "NOL World",
    sourceUrl: link.canonicalUrl,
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
  if (endISO && endISO > dateISO) {
    facts.push(fact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`));
  }
  if (venue) facts.push(fact("venue", venue));
  if (city) facts.push(fact("city", city));
  if (country) facts.push(fact("country", country));

  const orgName =
    typeof node.organizer === "string"
      ? str(node.organizer)
      : node.organizer && typeof node.organizer === "object"
        ? str((node.organizer as Json).name)
        : undefined;
  if (orgName) facts.push(fact("organizer", `Hosted by ${orgName}`, orgName));

  const type = inferType(schemaTypes(node), `${title} ${str(node.description) ?? ""}`);
  return {
    kind: "ok",
    dateConfidence,
    event: { type, title, venue, city, dateISO, sourceUrl: link.canonicalUrl, facts },
  };
}
