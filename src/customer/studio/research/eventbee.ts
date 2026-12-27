import type { EventData, EventType, Fact } from "../types";
import { localCalendarDate } from "./dates";
import { decodeHtmlEntities, findStandaloneJsonLdEvents } from "./jsonLd";
import { cleanEventName } from "./names";

const HOSTS = new Set(["eventbee.com", "www.eventbee.com"]);
const EID_RE = /^[A-Za-z0-9_-]{3,64}$/;

export const EVENTBEE_NOT_EVENT_MESSAGE =
  "Open a specific Eventbee event link with an eid parameter. Marketing and promotion pages cannot make a dated stub.";

export interface EventbeeEventLink {
  kind: "event";
  eid: string;
  canonicalId: string;
  canonicalUrl: string;
  url: string;
}

export type EventbeeUrlMatch = EventbeeEventLink | { kind: "not_event"; message: string };

/** Classify and canonicalize Eventbee URLs on `eid` offline before any fetch. */
export function parseEventbeeUrl(input: string | URL): EventbeeUrlMatch | undefined {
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
    return { kind: "not_event", message: EVENTBEE_NOT_EVENT_MESSAGE };
  }
  const segments = url.pathname.split("/").filter(Boolean);
  const eid = url.searchParams.get("eid")?.trim() ?? "";
  const isBareEvent = segments.length === 1 && segments[0].toLowerCase() === "event";
  const isNamedEvent = segments.length === 3 && segments[0].toLowerCase() === "v" && segments[2].toLowerCase() === "event";

  if ((!isBareEvent && !isNamedEvent) || !EID_RE.test(eid)) {
    return { kind: "not_event", message: EVENTBEE_NOT_EVENT_MESSAGE };
  }

  const canonicalUrl = `https://www.eventbee.com/event?eid=${encodeURIComponent(eid)}`;
  const fetchPath = isNamedEvent ? `/v/${segments[1]}/event` : "/event";
  return {
    kind: "event",
    eid,
    canonicalId: `eventbee:event:${eid}`,
    canonicalUrl,
    url: `https://www.eventbee.com${fetchPath}?eid=${encodeURIComponent(eid)}`,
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
  if (/\bconcert\b|\btour\b|\bfestival\b|\bgig\b/.test(lower)) return "concert";
  if (/\btheatre\b|\btheater\b|\bcomedy\b|\bshow\b/.test(lower)) return "show";
  return "generic";
}

function detectAttendance(node: Json, rawVenue?: string): "online" | "hybrid" | "offline" {
  const mode = typeof node.eventAttendanceMode === "string" ? node.eventAttendanceMode : "";
  if (/MixedEventAttendanceMode/i.test(mode)) return "hybrid";
  if (/OnlineEventAttendanceMode/i.test(mode)) return "online";
  const locs = Array.isArray(node.location) ? node.location : node.location ? [node.location] : [];
  const hasVirtual = locs.some((l) => l && typeof l === "object" && schemaTypes(l as Json).includes("VirtualLocation"));
  const hasPhysical = locs.some((l) => {
    if (typeof l === "string") return l.trim().toLowerCase() !== "online";
    if (!l || typeof l !== "object") return false;
    const obj = l as Json;
    if (schemaTypes(obj).includes("VirtualLocation")) return false;
    const n = str(obj.name)?.toLowerCase();
    return Boolean(n && n !== "online");
  });
  if (hasVirtual && hasPhysical) return "hybrid";
  if (hasVirtual) return "online";
  if ((rawVenue ?? "").trim().toLowerCase() === "online" && !hasPhysical) return "online";
  return "offline";
}

export type EventbeeExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | undefined;

/** Ignore only node identity fields when comparing repeated descriptions of one event. */
function eventContentKey(node: Json): string {
  const sort = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sort);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value as Json).sort(([a], [b]) => a.localeCompare(b)).map(([key, v]) => [key, sort(v)]));
    }
    return value;
  };
  const content = Object.fromEntries(Object.entries(node).filter(([key]) => key !== "url" && key !== "@id"));
  return JSON.stringify(sort(content));
}

function nodeEids(node: Json, pageUrl: string): Set<string> | undefined {
  const ids = new Set<string>();
  for (const raw of [node.url, node["@id"]]) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    let url: URL;
    try {
      url = new URL(raw.trim(), pageUrl);
    } catch {
      continue;
    }
    if (!HOSTS.has(url.hostname.toLowerCase().replace(/\.$/, "")) || !url.searchParams.has("eid")) continue;
    const parsed = parseEventbeeUrl(url);
    const values = url.searchParams.getAll("eid");
    if (parsed?.kind !== "event" || values.some((value) => value.trim() !== parsed.eid)) return undefined;
    ids.add(parsed.eid);
  }
  return ids;
}

/** Extract an Eventbee event from schema.org Event JSON-LD, respecting Mixed/Online attendance modes. */
export function eventbeeEvent(html: string, link: EventbeeEventLink): EventbeeExtractResult {
  const { events, hasListingEvents } = findStandaloneJsonLdEvents(html);
  const reject = (): EventbeeExtractResult => ({ kind: "not_event", message: EVENTBEE_NOT_EVENT_MESSAGE });
  if (!events.length) return hasListingEvents ? reject() : undefined;
  const identified = events.map((node) => ({ node, ids: nodeEids(node, link.url) }));
  if (identified.some(({ ids }) => !ids || ids.size > 1)) return reject();
  const matches = identified.filter(({ ids }) => ids?.has(link.eid)).map(({ node }) => node);
  let node: Json;
  if (matches.length) {
    if (new Set(matches.map(eventContentKey)).size !== 1) return reject();
    node = matches[0];
  } else if (events.length === 1 && identified[0].ids?.size === 0) {
    node = events[0];
  } else {
    return reject();
  }
  const rawName = str(node.name);
  const title = rawName ? cleanEventName(rawName) : undefined;
  const dateISO = localCalendarDate(node.startDate);
  if (!title || !dateISO) return undefined;

  const locs = Array.isArray(node.location) ? node.location : node.location ? [node.location] : [];
  const physical = locs.find((l) => typeof l === "string" || (l && typeof l === "object" && !schemaTypes(l as Json).includes("VirtualLocation")));
  const place = physical && typeof physical === "object" ? (physical as Json) : undefined;
  const rawVenue = typeof physical === "string" ? str(physical) : str(place?.name);
  const attendance = detectAttendance(node, rawVenue);

  let venue: string | undefined;
  let city: string | undefined;
  let country: string | undefined;

  if (attendance !== "online") {
    venue = rawVenue && rawVenue.toLowerCase() !== "online" ? rawVenue : undefined;
    const addr = place?.address && typeof place.address === "object" ? (place.address as Json) : undefined;
    city = str(addr?.addressLocality);
    country = str(
      typeof addr?.addressCountry === "object" && addr.addressCountry ? (addr.addressCountry as Json).name : addr?.addressCountry,
    );
  }

  const fact = (id: string, label: string, value = label, kept?: boolean): Fact => ({
    id,
    label,
    value,
    source: "Eventbee",
    sourceUrl: link.canonicalUrl,
    confidence: 0.9,
    provenance: "live",
    ...(kept ? { kept: true } : {}),
  });

  const facts: Fact[] = [fact("date", shortDate(dateISO), dateISO, true)];
  const endISO = localCalendarDate(node.endDate);
  if (endISO && endISO > dateISO) {
    facts.push(fact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`));
  }
  if (attendance === "online") {
    facts.push(fact("attendance", "Online event", "Online"));
  } else if (attendance === "hybrid") {
    facts.push(fact("attendance", "Online & in person", "Hybrid"));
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
    event: { type, title, venue, city, dateISO, sourceUrl: link.canonicalUrl, facts },
  };
}
