import { localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, findJsonLdEvents, pageEventMatcher } from "./jsonLd";
import {
  coercePublicHttpUrl,
  extractNodeLocation,
  extractTailOpenGraphEvent,
  mapTailSchemaEvent,
  resolveTailNodeTimeZone,
  titleFromSlug,
  type Json,
  type TailExtractOutcome,
} from "./adapters/tail";

const OTS_HOSTS = new Set([
  "onthestage.com",
  "www.onthestage.com",
  "onthestage.tickets",
  "www.onthestage.tickets",
]);
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,199}$/i;
const DATE_PARAM_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface OnTheStageShowLink {
  kind: "event";
  org: string;
  show: string;
  selectedDate?: string;
  canonicalId: string;
  canonicalUrl: string;
  url: string;
  fallbackTitle: string;
}

export type OnTheStageUrlMatch = OnTheStageShowLink | { kind: "not_event"; message: string };

export const ONTHESTAGE_NOT_EVENT_MESSAGE =
  "Open a single On The Stage show (/show/{org}/{show}) and copy its link. Organisation and home pages cannot make a stub.";

export const ONTHESTAGE_FALLBACK_MESSAGE =
  "This On The Stage show page does not expose performance dates without JavaScript. Confirm the show title or enter the details manually.";

/**
 * On The Stage URL parser (#171):
 * - Probe 2026-12-24: `www.onthestage.tickets` -> `301 https://www.onthestage.com` -> `200` (within `INTAKE_LIMITS.redirects = 3`).
 * - Recognizes both `.tickets` and `.com` `/show/{org}/{show}` links, canonicalizing locally to
 *   `https://www.onthestage.com/show/{org}/{show}` while keeping an explicit `?date=YYYY-MM-DD` selector if supplied.
 */
export function parseOnTheStageUrl(input: string | URL): OnTheStageUrlMatch | undefined {
  const url = coercePublicHttpUrl(input);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!OTS_HOSTS.has(host)) return undefined;
  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: ONTHESTAGE_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  if (segs.length >= 3 && segs[0].toLowerCase() === "show" && SLUG_RE.test(segs[1]) && SLUG_RE.test(segs[2])) {
    const org = segs[1];
    const show = segs[2];
    const dateParam = url.searchParams.get("date") ?? url.searchParams.get("performance");
    const selectedDate = dateParam && DATE_PARAM_RE.test(dateParam) ? dateParam : undefined;
    const canonicalUrl = `https://www.onthestage.com/show/${org}/${show}`;
    return {
      kind: "event",
      org,
      show,
      selectedDate,
      canonicalId: `onthestage:${org.toLowerCase()}:${show.toLowerCase()}`,
      canonicalUrl,
      url: selectedDate ? `${canonicalUrl}?date=${selectedDate}` : canonicalUrl,
      fallbackTitle: titleFromSlug(show),
    };
  }

  return { kind: "not_event", message: ONTHESTAGE_NOT_EVENT_MESSAGE };
}

function scheduledChildren(node: Json): Json[] {
  const children = Array.isArray(node.subEvent) ? node.subEvent : [node.subEvent];
  return children.filter((child): child is Json =>
    !!child && typeof child === "object" && !!localCalendarDate((child as Json).startDate),
  );
}

function performanceStartKey(start: string, timeZone?: string): string {
  if (!start.includes("T")) return start;
  if (/(?:Z|[+-]\d{2}:?\d{2})$/.test(start)) return String(Date.parse(start));

  // Treat the clock fields as UTC only for arithmetic, never as server-local time.
  const wall = Date.parse(start + "Z");
  if (timeZone) {
    const formatter = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" });
    const offsetAt = (ms: number) =>
      formatter.formatToParts(ms).find((part) => part.type === "timeZoneName")?.value.slice(3) || "Z";
    // Try both sides of a possible daylight-saving transition. A skipped or
    // repeated local hour cannot be matched to a unique instant.
    const day = 86_400_000;
    const offsets = new Set([offsetAt(wall - day), offsetAt(wall + day)]);
    const matches = [...offsets].filter((offset) => {
      const instant = Date.parse(start + offset);
      return Number.isFinite(instant) && offsetAt(instant) === offset;
    });
    if (matches.length === 1) return String(Date.parse(start + matches[0]));
  }
  return `wall:${timeZone ?? ""}:${wall}`;
}

interface Performance {
  node: Json;
  date: string;
  timeZone?: string;
}

function normalized(value: unknown) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function compatibleVenue(a: Json, b: Json) {
  const left = extractNodeLocation(a);
  const right = extractNodeLocation(b);
  if (left.online !== right.online && (a.location || a.eventAttendanceMode) && (b.location || b.eventAttendanceMode)) {
    return false;
  }
  return (["venue", "city", "region", "country"] as const).every((field) =>
    !left[field] || !right[field] || normalized(left[field]) === normalized(right[field]),
  );
}

function showSchedule(html: string, link: OnTheStageShowLink) {
  // Typed children also appear in the flat scan. Keep their actual container,
  // including when the child is the only record with the page URL.
  const nodes = new Set(findJsonLdEvents(html));
  const parents = new Map<Json, Json>();
  for (const node of nodes) {
    for (const child of scheduledChildren(node)) {
      parents.set(child, node);
      nodes.add(child);
    }
  }
  const roots = [...nodes].filter((node) => !parents.has(node));
  const matches = pageEventMatcher(html, link.canonicalUrl);
  const anchors = new Set<Json>();
  for (let node of nodes) {
    if (!matches(node)) continue;
    while (parents.has(node)) node = parents.get(node)!;
    anchors.add(node);
  }

  const shows = roots.filter((node) => {
    if (!anchors.size || anchors.has(node)) return true;
    for (const raw of [node.url, node["@id"]]) {
      if (typeof raw !== "string" || !URL.canParse(raw, link.canonicalUrl)) continue;
      const other = parseOnTheStageUrl(new URL(raw, link.canonicalUrl));
      if (other?.kind === "event" && other.canonicalId !== link.canonicalId) return false;
    }
    return [...anchors].some((anchor) =>
      normalized(node.name) && normalized(node.name) === normalized(anchor.name) && compatibleVenue(node, anchor),
    );
  });

  const starts: { node: Json; timeZone?: string }[] = [];
  function expand(node: Json, inheritedZone?: string) {
    const timeZone = resolveTailNodeTimeZone(node, inheritedZone, true);
    const children = scheduledChildren(node);
    if (!children.length) starts.push({ node, timeZone });
    for (const child of children) {
      const parent = compatibleVenue(node, child) ? node : undefined;
      expand({
        ...child,
        name: node.name ?? child.name,
        location: child.location ?? parent?.location,
        image: child.image ?? parent?.image,
        organizer: child.organizer ?? parent?.organizer,
        description: child.description ?? parent?.description,
        "@type": child["@type"] ?? node["@type"],
        eventAttendanceMode: child.eventAttendanceMode ?? parent?.eventAttendanceMode,
      }, parent ? timeZone : undefined);
    }
  }
  shows.forEach((show) => expand(show));

  // Only share a venue when the schedule gives a consistent answer.
  const venues = starts.filter(({ node }) => node.location && !extractNodeLocation(node).online);
  const venue = venues.find((entry) => entry.timeZone) ?? venues[0];
  const shared = venue && venues.every(({ node }) => compatibleVenue(node, venue.node)) ? venue : undefined;
  const distinct = new Map<string, Performance & { priority: number }>();
  for (const { node: start, timeZone: ownZone } of starts) {
    const fallback = extractNodeLocation(start).online ? undefined : shared;
    const node = { ...start, location: start.location ?? fallback?.node.location };
    const timeZone = ownZone ?? fallback?.timeZone;
    const date = localCalendarDate(start.startDate, timeZone, { convertOffsets: true });
    if (!date || typeof start.startDate !== "string") continue;
    const timestamp = start.startDate.trim();
    const key = performanceStartKey(timestamp, timeZone);
    // One instant can have two written dates. Prefer venue time, then a local offset over UTC.
    const priority = timeZone ? 2 : /[+-](?!00:?00$)\d{2}:?\d{2}$/.test(timestamp) ? 1 : 0;
    if ((distinct.get(key)?.priority ?? -1) < priority) distinct.set(key, { node, date, timeZone, priority });
  }
  return [...distinct.values()];
}

function performanceChoiceMessage(performances: Performance[]): string {
  const dates = [...new Set(performances.map((performance) => performance.date))];
  return `This On The Stage show has multiple performances (${dates.slice(0, 4).join(", ")}). Pick the performance you attended or enter that date manually.`;
}

/**
 * Extracts On The Stage theatre show data (#171). When multiple distinct starts exist
 * and no `?date=YYYY-MM-DD` was selected, asks the user which performance they attended instead of guessing.
 */
export function onTheStageEvent(html: string, link: OnTheStageShowLink): TailExtractOutcome {
  if (/<title[^>]*>[^<]*On The Stage\s*(?:\||—|-)?\s*(?:Home|Box Office Software|Theatre)/i.test(html)) {
    return { kind: "not_event", message: ONTHESTAGE_NOT_EVENT_MESSAGE };
  }

  const analysis = analyzeJsonLdEvents(html, link.canonicalUrl);
  if (analysis.kind !== "none") {
    const perfs = showSchedule(html, link);
    const options = {
      sourceName: "On The Stage",
      canonicalUrl: link.canonicalUrl,
      defaultType: "show",
      convertOffsets: true,
      reliableTimeZoneOnly: true,
    } as const;
    const matching = link.selectedDate ? perfs.filter((perf) => perf.date === link.selectedDate) : perfs;
    if (matching.length === 1) {
      const { node, timeZone } = matching[0];
      const event = mapTailSchemaEvent(node, { ...options, defaultTimeZone: timeZone });
      if (event) return { kind: "ok", event };
    }
    if (perfs.length > 1) return { kind: "not_event", message: performanceChoiceMessage(perfs) };
    if (analysis.kind === "multi_event" || (perfs.length && !matching.length)) {
      return { kind: "not_event", message: ONTHESTAGE_NOT_EVENT_MESSAGE };
    }
    if (!perfs.length) {
      const event = mapTailSchemaEvent(analysis.node, options);
      if (event) return { kind: "ok", event };
    }
  }

  const og = extractTailOpenGraphEvent(html, {
    sourceName: "On The Stage",
    canonicalUrl: link.canonicalUrl,
    defaultType: "show",
    marketingTitlePattern: /\bOn The Stage\b/i,
  });
  if (og) return { kind: "ok", event: og.event, dateConfidence: og.dateConfidence };

  return { kind: "private_manual", message: ONTHESTAGE_FALLBACK_MESSAGE };
}
