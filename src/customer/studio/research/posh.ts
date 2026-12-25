import type { EventData, Fact } from "../types";
import { formatCalendarDate } from "./dates";
import { cleanEventName } from "./names";
import { extractMetaTag, extractTitleTag, inferEventType, shortDate } from "./adapters/schemaOrg";

const POSH_HOSTS = new Set(["posh.vip", "www.posh.vip"]);
const EVENT_PATH_RE = /^\/e\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})\/?$/i;

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

export interface PoshEventLink {
  kind: "event";
  slug: string;
  canonicalId: string;
  sourceRef: string;
  url: string;
}

export type PoshUrlMatch = PoshEventLink | { kind: "not_event"; message: string };

export const POSH_NOT_EVENT_MESSAGE =
  "Open a single Posh event and copy its link. Explore and organizer pages cannot make one stub.";
export const POSH_PRIVATE_MESSAGE =
  "This Posh event is private or password-protected. Ask the host for the details or enter them manually.";

export function parsePoshUrl(input: string | URL): PoshUrlMatch | undefined {
  let url: URL;
  try {
    url = input instanceof URL ? input : new URL(/^[a-z][a-z0-9+.-]*:/i.test(input) ? input : `https://${input}`);
  } catch {
    return undefined;
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || (url.port && url.port !== "80" && url.port !== "443")) {
    return undefined;
  }
  const host = url.hostname.toLowerCase();
  if (!POSH_HOSTS.has(host)) return undefined;

  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: POSH_NOT_EVENT_MESSAGE };
  }

  const match = EVENT_PATH_RE.exec(url.pathname);
  if (match) {
    const slug = match[1];
    return {
      kind: "event",
      slug,
      canonicalId: `posh:event:${slug.toLowerCase()}`,
      sourceRef: `source:posh-event-${slug}`,
      url: `https://posh.vip/e/${slug}`,
    };
  }
  return { kind: "not_event", message: POSH_NOT_EVENT_MESSAGE };
}

function parseExplicitPoshDate(segment: string): string | undefined {
  const iso = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(segment);
  if (iso) {
    return formatCalendarDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  }
  const mdy = /\b(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(20\d{2})\b/i.exec(
    segment,
  );
  if (mdy) {
    const month = MONTHS[mdy[1].toLowerCase()];
    return month ? formatCalendarDate(Number(mdy[3]), month, Number(mdy[2])) : undefined;
  }
  return undefined;
}

function extractCityFromVenueAddress(address: string): { venue: string; city?: string } {
  const trimmed = address.trim();
  const parts = trimmed.split(/\s*,\s*/).filter(Boolean);
  if (parts.length >= 2) {
    const venue = parts[0];
    // Look for "Venue, Brooklyn, NY" or "Venue, City"
    const cityCandidate = parts.length >= 3 && /^[A-Z]{2}\b/.test(parts[parts.length - 1]) ? parts[parts.length - 2] : parts[1];
    return { venue, city: cityCandidate && !/^\d+$/.test(cityCandidate) ? cityCandidate : undefined };
  }
  return { venue: trimmed };
}

export type PoshExtractResult =
  | { kind: "ok"; event: EventData; dateConfidence: number }
  | { kind: "private_manual"; message: string }
  | { kind: "fallback_title" };

const PRIVATE_EVENT_RE = /\b(?:private event|password[- ]protected|enter password|invite[- ]only|this event is private)\b/i;

/**
 * Parse Posh `<title>` (`Name | Host | Tue, Dec 31, 2026 | Address`) and cross-check `og:` metadata.
 * Structured title confidence is 0.75 (below Schema.org 0.9, above generic 0.5). Degrades cleanly to
 * generic title parsing if the pipe pattern does not match.
 */
export function poshEvent(html: string, link: PoshEventLink): PoshExtractResult {
  const titleTag = extractTitleTag(html);
  const ogTitle = extractMetaTag(html, "og:title");
  const desc = extractMetaTag(html, "og:description") ?? extractMetaTag(html, "description") ?? "";
  const visible = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ");

  if (PRIVATE_EVENT_RE.test(`${titleTag ?? ""} ${ogTitle ?? ""} ${desc} ${visible.slice(0, 2000)}`)) {
    return { kind: "private_manual", message: POSH_PRIVATE_MESSAGE };
  }

  const rawTitle = ogTitle ?? titleTag ?? "";
  const segments = rawTitle.split(/\s*\|\s*/).map((s) => s.trim()).filter(Boolean);
  if (segments.length < 2) return { kind: "fallback_title" };

  // Find the explicit dated segment (scanning from right to left so event names containing dates still work cleanly)
  let dateIdx = -1;
  let dateISO: string | undefined;
  for (let i = segments.length - 1; i >= 1; i--) {
    const parsed = parseExplicitPoshDate(segments[i]);
    if (parsed) {
      dateIdx = i;
      dateISO = parsed;
      break;
    }
  }
  if (dateIdx < 1 || !dateISO) return { kind: "fallback_title" };

  // Cross-check Posh description copy: "Posh - Get tickets for {name} by {host} - on {date} - at {venue}"
  const descMatch = /^Posh\s*-\s*Get tickets for\s+(.+?)\s+by\s+(.+?)\s+-\s+on\s+/i.exec(desc);
  let title: string;
  let host: string | undefined;

  if (dateIdx >= 2) {
    host = segments[dateIdx - 1];
    title = cleanEventName(segments.slice(0, dateIdx - 1).join(" | "));
  } else {
    title = cleanEventName(segments[0]);
    host = descMatch?.[2]?.trim() || undefined;
  }
  if (!title) return { kind: "fallback_title" };

  const addressRaw = segments.slice(dateIdx + 1).join(" | ").trim() || undefined;
  const place = addressRaw ? extractCityFromVenueAddress(addressRaw) : undefined;

  const makeFact = (id: string, label: string, value = label, confidence = 0.75, kept?: boolean): Fact => ({
    id,
    label,
    value,
    source: "Posh",
    sourceUrl: link.url,
    confidence,
    provenance: "live",
    ...(kept ? { kept: true } : {}),
  });

  const facts: Fact[] = [makeFact("date", shortDate(dateISO), dateISO, 0.75, true)];
  if (place?.venue) facts.push(makeFact("venue", place.venue, addressRaw ?? place.venue));
  if (place?.city) facts.push(makeFact("city", place.city));
  if (host) facts.push(makeFact("organizer", `Hosted by ${host}`, host));

  return {
    kind: "ok",
    dateConfidence: 0.75,
    event: {
      type: inferEventType([], `${title} ${desc}`),
      title,
      venue: place?.venue,
      city: place?.city,
      dateISO,
      sourceUrl: link.url,
      facts,
    },
  };
}
