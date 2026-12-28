import type { EventData, EventType, Fact } from "../types";
import { localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, decodeHtmlEntities } from "./jsonLd";
import { cleanEventName } from "./names";

const HOSTS = new Set(["sistic.com.sg", "www.sistic.com.sg"]);
const TIME_ZONE = "Asia/Singapore";

export const SISTIC_NOT_EVENT_MESSAGE =
  "Open a single SISTIC event page (/events/...) and copy its link. The homepage and listings cannot make a dated stub.";

export interface SisticEventLink {
  kind: "event";
  code: string;
  canonicalId: string;
  url: string;
}

export type SisticUrlMatch = SisticEventLink | { kind: "not_event"; message: string };

/** Classify and canonicalize SISTIC event URLs offline before any fetch. */
export function parseSisticUrl(input: string | URL): SisticUrlMatch | undefined {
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
    return { kind: "not_event", message: SISTIC_NOT_EVENT_MESSAGE };
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length === 2 && segments[0].toLowerCase() === "events" && /^[A-Za-z0-9_-]{2,80}$/.test(segments[1])) {
    const code = segments[1];
    return {
      kind: "event",
      code,
      canonicalId: `sistic:event:${code.toLowerCase()}`,
      url: `https://www.sistic.com.sg/events/${code}`,
    };
  }
  return { kind: "not_event", message: SISTIC_NOT_EVENT_MESSAGE };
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
  if (/\bconcert\b|\bgala\b|\btour\b|\blive\b|\bfestival\b/i.test(text)) return "concert";
  return "generic";
}

// Only declarations on the selected event identify it; unrelated external URLs
// and fragment identifiers do not contradict the requested SISTIC event.
function hasContradictoryIdentity(node: Json, link: SisticEventLink): boolean {
  const references = (value: unknown): string[] => {
    if (typeof value === "string") return [value];
    if (Array.isArray(value)) return value.flatMap(references);
    if (value && typeof value === "object") {
      const page = value as Json;
      return [...references(page["@id"]), ...references(page.url)];
    }
    return [];
  };
  return [node.url, node["@id"], node.mainEntityOfPage].flatMap(references).some((raw) => {
    if (!raw.trim()) return false;
    try {
      const declared = parseSisticUrl(new URL(raw.trim(), link.url));
      return declared !== undefined && (declared.kind !== "event" || declared.canonicalId !== link.canonicalId);
    } catch {
      return false;
    }
  });
}

export type SisticExtractResult =
  | { kind: "ok"; event: EventData; dateConfidence?: number }
  | { kind: "not_event"; message: string }
  | { kind: "not_found"; message?: string }
  | { kind: "access_restricted"; message: string; suggestedTitle?: string }
  | undefined;

/** Extract SISTIC event details, keeping full titles (no ` - ` split) and refusing empty/generic shells as not_found. */
export function sisticEvent(html: string, link: SisticEventLink): SisticExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: SISTIC_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind === "event") {
    const node = analysis.node;
    if (hasContradictoryIdentity(node, link)) {
      return { kind: "not_event", message: SISTIC_NOT_EVENT_MESSAGE };
    }
    const rawName = str(node.name);
    const title = rawName ? cleanEventName(rawName) : undefined;
    const dateISO = localCalendarDate(node.startDate, TIME_ZONE);
    if (title && dateISO) {
      const loc = Array.isArray(node.location) ? node.location[0] : node.location;
      const place = loc && typeof loc === "object" ? (loc as Json) : undefined;
      const venue = typeof loc === "string" ? str(loc) : str(place?.name);
      const addr = place?.address && typeof place.address === "object" ? (place.address as Json) : undefined;
      const city = str(addr?.addressLocality) ?? "Singapore";
      const fact = (id: string, label: string, value = label, kept?: boolean): Fact => ({
        id,
        label,
        value,
        source: "SISTIC",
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
      facts.push(fact("city", city));
      const type = inferType(schemaTypes(node), `${title} ${str(node.description) ?? ""}`);
      return { kind: "ok", event: { type, title, venue, city, dateISO, sourceUrl: link.url, facts } };
    }
  }

  const rawTitle = (metaTag(html, "og:title") ?? titleTag(html) ?? "")
    .replace(/\s*[|·•]\s*SISTIC(?:,.*)?$/i, "")
    .trim();
  if (!rawTitle || /^SISTIC(?:,\s*Part of AXS Tickets)?$/i.test(rawTitle)) {
    return {
      kind: "not_found",
      message: "We couldn't find that SISTIC event. Check the link or copy a fresh one from the event page.",
    };
  }

  // Keep full title (e.g. "Westlife - A Gala Evening") without splitting on " - ", and never invent a date.
  const title = cleanEventName(rawTitle);
  return {
    kind: "access_restricted",
    suggestedTitle: title,
    message: "SISTIC event pages don't include event dates or venues in the link preview. Enter the event details to make your stub.",
  };
}
