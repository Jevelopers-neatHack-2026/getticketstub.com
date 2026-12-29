import { normalizeEventCountry, normalizeEventRegion } from "./adapters/timezones";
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

function subEvents(node: Json): Json[] {
  const children = Array.isArray(node.subEvent) ? node.subEvent : [node.subEvent];
  return children.filter((child): child is Json => !!child && typeof child === "object" && !Array.isArray(child));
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
  const country = left.country ?? right.country;
  const countryKey = (value: string) => normalizeEventCountry(value) ?? normalized(value);
  return (!left.venue || !right.venue || normalized(left.venue) === normalized(right.venue))
    && (!left.city || !right.city || normalized(left.city) === normalized(right.city))
    && (!left.country || !right.country || countryKey(left.country) === countryKey(right.country))
    && (!left.region || !right.region || normalizeEventRegion(left.region, country) === normalizeEventRegion(right.region, country));
}

// Work with the same fields as the mapper, including string and array locations.
function completeLocation(node: Json, fallback?: Json) {
  if (!fallback?.location) return node.location;
  if (!node.location) return fallback.location;
  const own = extractNodeLocation(node);
  if (own.online) return node.location;
  const other = extractNodeLocation(fallback);
  return {
    name: own.venue ?? other.venue,
    address: {
      addressLocality: own.city ?? other.city,
      addressRegion: own.region ?? other.region,
      addressCountry: own.country ?? other.country,
    },
  };
}

function isPerformanceLabel(name: string, hasClock: boolean) {
  const label = name.replace(/^(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+/, "");
  return label === "performance" || ((hasClock || label !== name) && label === "show")
    || /^(?:morning|afternoon|evening|matin[ée]e|opening|closing|preview)(?:\s+(?:night|show|performance|matin[ée]e))?$/.test(label);
}

function productionTitle(node: Json) {
  const name = typeof node.name === "string" ? node.name.trim() : "";
  // Strip a parenthesized suffix only when it is itself a performance label.
  const parenthesized = name.match(/^(.+?)\s+\(([^()]*)\)$/);
  if (parenthesized && /[a-z]/i.test(parenthesized[2])
    && !/^(?:\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?))$/i.test(parenthesized[2].trim())
    && !productionTitle({ name: parenthesized[2] })) return parenthesized[1].trim();
  if (/^(?:\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)|\(\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\))$/i.test(name)) return "";
  // A clock's colon belongs to the performance label, not the production title.
  const withoutClock = name
    .replace(/\s+\(?\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\)?$/i, "")
    .replace(/(^|[-–—:]\s*)\(?\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\)?\s+/i, "$1");
  const parts = withoutClock.match(/^(.+)[-–—:]\s*(.+)$/);
  const label = (parts?.[2] ?? withoutClock).toLowerCase();
  if (!isPerformanceLabel(label, withoutClock !== name)) return name;
  return parts?.[1].trim() ?? "";
}

function showTitle(node: Json) {
  return normalized(productionTitle(node));
}

// A page-local reference can identify a performance without identifying
// the production. Keep checking the other field for an explicit show link.
function showIdentity(node: Json, link: OnTheStageShowLink, matches: (node: Json) => boolean) {
  let page = false;
  let anchor = false;
  let id: string | undefined;
  for (const raw of [node.url, node["@id"]]) {
    if (typeof raw !== "string" || !raw.trim() || !URL.canParse(raw, link.canonicalUrl)) continue;
    const url = new URL(raw, link.canonicalUrl);
    const parsed = parseOnTheStageUrl(url);
    const show = parsed?.kind === "event" ? parsed.canonicalId : undefined;
    const local = show === link.canonicalId || matches({ url: url.href });
    page ||= local;
    if (show && show !== link.canonicalId) {
      id = show;
    } else if (local && !url.href.includes("#") && !raw.trim().startsWith("?")) {
      anchor = true;
      id ??= show;
    }
  }
  return { page, anchor, id };
}

interface Start {
  node: Json;
  id?: string;
}

function compatibleTitle(a: Json, b: Json) {
  const left = showTitle(a);
  const right = showTitle(b);
  return !left || !right || left === right;
}

function compatibleProduction(a: Json, b: Json) {
  return compatibleTitle(a, b) && compatibleVenue(a, b);
}

// Compare donors with the original record, then require them to agree with
// each other. A sparse performance cannot connect two unrelated productions.
function performanceDetails({ node, id }: Start, donors: Iterable<Start>) {
  let source = node;
  let sourceId = id;
  let venue: Json | undefined;
  let conflictingVenues = false;
  for (const { node: candidate, id: other } of donors) {
    if (id && other && id !== other) continue;
    if (!compatibleProduction(node, candidate)) continue;
    if ((sourceId && other && sourceId !== other) || !compatibleTitle(source, candidate)) return { ...node };
    sourceId ??= other;
    const sourceTitle = showTitle(source);
    const candidateTitle = showTitle(candidate);
    // Prefer a bare production name, never another start's qualifier.
    const bare = candidateTitle === normalized(candidate.name);
    if (candidateTitle && (!sourceTitle || (bare && sourceTitle !== normalized(source.name)))) source = candidate;
    if (!candidate.location || extractNodeLocation(candidate).online) continue;
    if (venue && !compatibleVenue(venue, candidate)) conflictingVenues = true;
    else venue = { location: completeLocation(candidate, venue) };
  }
  return {
    ...node,
    name: source === node ? node.name : productionTitle(source),
    location: conflictingVenues || extractNodeLocation(node).online ? node.location : completeLocation(node, venue),
  };
}

// Only identical starts may share performance-specific facts.
function mergePerformance(preferred: Json, other: Json): Json {
  return {
    ...preferred,
    name: normalized(preferred.name) ? preferred.name : other.name,
    location: completeLocation(preferred, other),
    endDate: preferred.endDate ?? other.endDate,
    organizer: preferred.organizer ?? other.organizer,
    image: preferred.image ?? other.image,
    description: preferred.description ?? other.description,
    eventAttendanceMode: preferred.eventAttendanceMode ?? other.eventAttendanceMode,
    "@type": preferred["@type"] ?? other["@type"],
  };
}

function showSchedule(html: string, link: OnTheStageShowLink) {
  // Keep undated containers on paths to real starts, but ignore empty branches
  // so an undated placeholder cannot hide a dated performance.
  const scheduled = new Map<Json, boolean>();
  function hasSchedule(node: Json): boolean {
    const cached = scheduled.get(node);
    if (cached !== undefined) return cached;
    const result = !!localCalendarDate(node.startDate) || subEvents(node).some(hasSchedule);
    scheduled.set(node, result);
    return result;
  }
  const scheduledChildren = (node: Json) => subEvents(node).filter(hasSchedule);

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
  const identities = new Map([...nodes].map((node) => [node, showIdentity(node, link, matches)]));
  const anchors = new Map<Json, Json[]>();
  const anchorContainers = new Set<Json>();
  let hasPageMatch = false;
  for (const [node, { page, anchor, id }] of identities) {
    hasPageMatch ||= page;
    if (!anchor) continue;
    let root = node;
    let rootId = id;
    while (!rootId || rootId === link.canonicalId) {
      const parent = parents.get(root);
      if (!parent) {
        const evidence = anchors.get(root) ?? [];
        evidence.push(node);
        anchors.set(root, evidence);
        break;
      }
      anchorContainers.add(parent);
      root = parent;
      rootId = identities.get(root)?.id;
    }
  }

  // When both a container and its performances link to the show, an unnamed
  // container cannot vouch for a sibling that conflicts with those performances.
  for (const [root, evidence] of anchors) {
    if (evidence.length > 1) anchors.set(root, evidence.filter((match) => !anchorContainers.has(match)));
  }
  const anchoredShows = [...anchors];
  function matchesProduction(node: Json, evidence?: Json[]) {
    if (evidence) return evidence.some((match) => compatibleProduction(node, match));
    return anchoredShows.some(([anchor, matches]) =>
      compatibleProduction(node, anchor) && matches.some((match) => compatibleProduction(node, match)),
    );
  }

  const shows = roots.filter((node) => {
    const id = identities.get(node)?.id;
    if (hasPageMatch && id && id !== link.canonicalId) return false;
    return !anchors.size || anchors.has(node) || matchesProduction(node);
  });

  const starts: Start[] = [];
  function expand(node: Json, id?: string, evidence = anchors.get(node)) {
    const children = scheduledChildren(node);
    if (!children.length) starts.push({ node, id });
    for (const child of children) {
      const { id: childId, anchor } = identities.get(child)!;
      if (hasPageMatch && childId && childId !== link.canonicalId) continue;
      // Keep the path to an explicit match. All other branches, including
      // unlinked siblings, must agree with the parent and the matched show.
      if (anchors.size && !anchor && !anchorContainers.has(child)
        && (!compatibleProduction(node, child) || !matchesProduction(child, evidence))) continue;
      const sameShow = !childId || !id || childId === id;
      const parent = sameShow && compatibleVenue(node, child) ? node : undefined;
      const childIsExplicitProduction = childId === link.canonicalId && !id
        && !!showTitle(child) && !compatibleTitle(node, child);
      expand({
        ...child,
        name: sameShow && showTitle(node) && !childIsExplicitProduction ? node.name : child.name ?? node.name,
        location: completeLocation(child, parent),
        image: child.image ?? parent?.image,
        organizer: child.organizer ?? parent?.organizer,
        description: child.description ?? parent?.description,
        "@type": child["@type"] ?? node["@type"],
        eventAttendanceMode: child.eventAttendanceMode ?? parent?.eventAttendanceMode,
      }, childId ?? id, evidence);
    }
  }
  shows.forEach((show) => expand(show, identities.get(show)?.id));

  // Repeated dates for the same show and location provide the same evidence.
  const donors = new Map<string, Start>();
  for (const entry of starts) {
    const { node, id } = entry;
    donors.set(JSON.stringify([id, normalized(node.name), node.location, node.eventAttendanceMode]), entry);
  }

  const distinct = new Map<string, (Performance & { priority: number; id?: string })[]>();
  for (const entry of starts) {
    const { node: start, id } = entry;
    const node = performanceDetails(entry, donors.values());
    // A newly supplied country or region can invalidate a city-only guess.
    const timeZone = resolveTailNodeTimeZone(node, undefined, true);
    const date = localCalendarDate(start.startDate, timeZone, { convertOffsets: true });
    if (!date || typeof start.startDate !== "string") continue;
    const timestamp = start.startDate.trim();
    const key = JSON.stringify([performanceStartKey(timestamp, timeZone), showTitle(node)]);
    const group = distinct.get(key) ?? [];
    const prior = group.find((other) =>
      (!id || !other.id || id === other.id) && compatibleVenue(other.node, node),
    );
    // One instant can have two written dates. Prefer venue time, then a local offset over UTC.
    const priority = timeZone ? 2 : /[+-](?!00:?00$)\d{2}:?\d{2}$/.test(timestamp) ? 1 : 0;
    if (!prior) {
      group.push({ node, date, priority, id });
      distinct.set(key, group);
    } else {
      if (priority > prior.priority) {
        Object.assign(prior, { node: mergePerformance(node, prior.node), date, priority });
      } else {
        prior.node = mergePerformance(prior.node, node);
      }
      prior.id ??= id;
    }
  }
  // Only an undated, unfiltered show may fall back to its summary.
  if (!distinct.size && (parents.size || shows.length !== roots.length)) return undefined;
  return [...distinct.values()].flat();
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
    if (!perfs) return { kind: "not_event", message: ONTHESTAGE_NOT_EVENT_MESSAGE };
    const options = {
      sourceName: "On The Stage",
      canonicalUrl: link.canonicalUrl,
      defaultType: "show",
      convertOffsets: true,
      reliableTimeZoneOnly: true,
    } as const;
    const matching = link.selectedDate ? perfs.filter((perf) => perf.date === link.selectedDate) : perfs;
    if (matching.length === 1) {
      const event = mapTailSchemaEvent(matching[0].node, options);
      if (event) return { kind: "ok", event };
    }
    if (perfs.length > 1) return { kind: "not_event", code: "multiple_performances", message: performanceChoiceMessage(perfs) };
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
