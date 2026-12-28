import { localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, findJsonLdEvents } from "./jsonLd";
import {
  coercePublicHttpUrl,
  extractTailOpenGraphEvent,
  mapTailSchemaEvent,
  tailSchemaEventType,
  resolveTailExplicitTimeZone,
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

function datedChildren(node: Json): Json[] {
  const children = Array.isArray(node.subEvent) ? node.subEvent : [node.subEvent];
  return children.filter((child): child is Json =>
    !!child && typeof child === "object" && !!localCalendarDate(child.startDate));
}

// Compare the fields actually supplied by each venue; a shared country alone does not
// identify a theatre. Missing fields are compatible only when some venue detail matches.
function venueFields(location: unknown): Record<string, string> {
  const loc = Array.isArray(location) ? location[0] : location;
  if (typeof loc === "string") return { name: loc.trim().toLowerCase() };
  if (!loc || typeof loc !== "object") return {};
  const place = loc as Json;
  const address = place.address && typeof place.address === "object" ? place.address as Json : {};
  const country = address.addressCountry && typeof address.addressCountry === "object"
    ? (address.addressCountry as Json).name : address.addressCountry;
  const values: Json = { name: place.name, city: address.addressLocality, region: address.addressRegion,
    country, street: address.streetAddress, postal: address.postalCode,
    address: typeof place.address === "string" ? place.address : undefined };
  return Object.fromEntries(Object.entries(values)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string" && !!entry[1].trim())
    .map(([key, value]) => [key, value.trim().toLowerCase()]));
}

function sameVenue(a: unknown, b: unknown): boolean {
  const left = venueFields(a);
  const right = venueFields(b);
  const shared = Object.keys(left).filter(key => right[key]);
  return shared.some(key => ["name", "city", "street", "postal", "address"].includes(key)) &&
    shared.every(key => left[key] === right[key]);
}

function mergeVenue(show: unknown, child: unknown): Json {
  const place = (value: unknown): Json => {
    const loc = Array.isArray(value) ? value[0] : value;
    return typeof loc === "string" ? { name: loc } : loc as Json;
  };
  const base = place(show);
  const override = place(child);
  const address = base.address && typeof base.address === "object" &&
    override.address && typeof override.address === "object"
    ? { ...base.address, ...override.address }
    : override.address ?? base.address;
  return { ...base, ...override, address };
}

function resolvePerformances(candidates: Json[], parent?: Json) {
  const located = candidates.filter(n => n.location);
  const sameSiblingVenue = located.every((node, index) =>
    located.slice(index + 1).every(other => sameVenue(node.location, other.location)));
  const siblingLocation = sameSiblingVenue ? located[0]?.location : undefined;
  const titles = new Set(candidates.map(n => typeof n.name === "string" ? n.name.trim() : "").filter(Boolean));
  const sharedTitle = !parent && sameSiblingVenue && titles.size === 1 ? [...titles][0] : undefined;
  const evidence = candidates.filter(n => n.location || n.timeZone);
  const siblingZones = new Map<unknown, string | undefined>();
  function agreedSiblingZone(eventAttendanceMode: unknown) {
    // Geographic evidence applies to the receiving performance's attendance mode.
    if (!siblingZones.has(eventAttendanceMode)) {
      const zones = evidence.map(n => parent?.location && !sameVenue(n.location, parent.location)
        ? undefined : resolveTailNodeTimeZone({ ...n, eventAttendanceMode }));
      siblingZones.set(eventAttendanceMode, zones.every(zone => zone === zones[0]) ? zones[0] : undefined);
    }
    return siblingZones.get(eventAttendanceMode);
  }
  const explicitParentZone = parent && resolveTailExplicitTimeZone(parent);
  const showType = parent && tailSchemaEventType(parent["@type"]) ? parent["@type"] : undefined;
  return candidates.map(node => {
    const compatible = sameVenue(node.location, parent?.location);
    const location = compatible ? mergeVenue(parent?.location, node.location)
      : node.location ?? parent?.location ?? siblingLocation;
    const eventAttendanceMode = node.eventAttendanceMode ?? parent?.eventAttendanceMode;
    const venueZone = resolveTailNodeTimeZone({ location, eventAttendanceMode });
    const showZone = !parent?.location || !node.location || compatible ? explicitParentZone : undefined;
    const conflict = !parent?.location && showZone && venueZone && showZone !== venueZone;
    // A borrowed sibling venue cannot bypass disagreement between sibling zones.
    const timeZone = resolveTailExplicitTimeZone(node) ?? (conflict ? undefined :
      showZone ?? (node.location || parent?.location ? venueZone : undefined) ??
      (!node.location ? agreedSiblingZone(eventAttendanceMode) : undefined));
    const effective = {
      ...node,
      "@type": showType ?? node["@type"],
      name: parent?.name ?? (typeof node.name === "string" && node.name.trim() ? node.name : sharedTitle),
      location,
      eventAttendanceMode,
      organizer: node.organizer ?? parent?.organizer,
      image: node.image ?? parent?.image,
      timeZone,
    };
    return { node: effective, timeZone, date: localCalendarDate(node.startDate, timeZone) };
  });
}

/**
 * Extracts On The Stage theatre show data (#171). When multiple distinct performance dates exist
 * and no `?date=YYYY-MM-DD` was selected, asks the user which performance they attended instead of guessing.
 */
export function onTheStageEvent(html: string, link: OnTheStageShowLink): TailExtractOutcome {
  if (/<title[^>]*>[^<]*On The Stage\s*(?:\||—|-)?\s*(?:Home|Box Office Software|Theatre)/i.test(html)) {
    return { kind: "not_event", message: ONTHESTAGE_NOT_EVENT_MESSAGE };
  }

  const analysis = analyzeJsonLdEvents(html, link.canonicalUrl);
  if (analysis.kind === "multi_event" || analysis.kind === "event") {
    const multi = analysis.kind === "multi_event";
    const records = multi ? findJsonLdEvents(html) : [analysis.node];
    // Flattening keeps the original child objects. Group them with their
    // show exactly once so separate records cannot inherit its metadata.
    const schedules = new Map<Json, Json[]>();
    const nested = new Set<Json>();
    for (const node of records) {
      const children = datedChildren(node);
      if (!children.length) continue;
      schedules.set(node, children);
      for (const child of children) nested.add(child);
    }
    const separate = records.filter(node => !schedules.has(node) && !nested.has(node));
    const performances = [...schedules].flatMap(([parent, children]) => resolvePerformances(children, parent));
    performances.push(...resolvePerformances(separate));
    const singleShow = schedules.size === 1 && separate.length === 0;
    const dates = [...new Set(performances.map(p => p.date).filter((d): d is string => !!d))];
    const opts = { sourceName: "On The Stage", canonicalUrl: link.canonicalUrl, defaultType: "show" } as const;
    const selectedDate = link.selectedDate ?? (singleShow && dates.length === 1 ? dates[0] : undefined);
    if (selectedDate && (schedules.size || multi)) {
      const picked = performances.find(p => p.date === selectedDate);
      const event = picked && mapTailSchemaEvent(picked.node, { ...opts, timeZoneOverride: picked.timeZone ?? null });
      if (event) return { kind: "ok", event };
    }
    if (dates.length >= 2) {
      return {
        kind: "not_event",
        message: `This On The Stage show has multiple performances (${dates.slice(0, 4).join(", ")}). Pick the performance you attended or enter that date manually.`,
      };
    }
    if (multi || schedules.size) return { kind: "not_event", message: ONTHESTAGE_NOT_EVENT_MESSAGE };
    const event = mapTailSchemaEvent(analysis.node, opts);
    if (event) return { kind: "ok", event };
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
