import { localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, findJsonLdEvents } from "./jsonLd";
import {
  coercePublicHttpUrl,
  extractTailOpenGraphEvent,
  isOnlineAttendanceMode,
  isTailOnlineEvent,
  mapTailSchemaEvent,
  tailSchemaEventType,
  resolveTailExplicitTimeZone,
  resolveTailNodeTimeZone,
  titleFromSlug,
  type Json,
  type TailExtractOutcome,
} from "./adapters/tail";
import { normalizeEventCountry, normalizeEventRegion } from "./adapters/timezones";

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

function scheduleChildren(node: Json): Json[] {
  const children = Array.isArray(node.subEvent) ? node.subEvent : [node.subEvent];
  return children.filter((child): child is Json =>
    !!child && typeof child === "object" && !Array.isArray(child));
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
    .map(([key, value]) => [key, key === "country"
      ? normalizeEventCountry(value) ?? value.trim().toUpperCase() : value.trim().toLowerCase()]));
}

const identifyingFields = ["name", "city", "street", "postal", "address"];

function venuesAgree(venues: Record<string, string>[]): boolean {
  const country = venues.find(fields => fields.country)?.country;
  const values = new Map<string, string>();
  const masks = new Set<number>();
  for (const fields of venues) {
    for (const [key, raw] of Object.entries(fields)) {
      const value = key === "region" ? normalizeEventRegion(raw, country) : raw;
      if (values.has(key) && values.get(key) !== value) return false;
      values.set(key, value);
    }
    // Every pair must share an identifier, even when both match a fuller address.
    // Five identifying fields give at most 32 combinations regardless of show size.
    const mask = identifyingFields.reduce((bits, key, i) => fields[key] ? bits | (1 << i) : bits, 0);
    for (const prior of masks) {
      if (!(prior & mask)) return false;
    }
    masks.add(mask);
  }
  return true;
}

function mergeVenue(show: unknown, child: unknown, attendance: unknown): Json {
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
  const merged: Json = { ...base, ...override, address };
  const childAddress = override.address;
  if (typeof attendance === "string" && /OfflineEventAttendanceMode/i.test(attendance) &&
      childAddress && (typeof childAddress !== "object" || Object.keys(childAddress).length > 0) &&
      override["@type"] == null) {
    const types = Array.isArray(base["@type"]) ? base["@type"] : [base["@type"]];
    const physicalTypes = types.filter(type => typeof type === "string" && !/VirtualLocation/i.test(type));
    if (physicalTypes.length) merged["@type"] = Array.isArray(base["@type"]) ? physicalTypes : physicalTypes[0];
    else delete merged["@type"];
  }
  return merged;
}

interface ScheduleContext {
  node: Json;
  conflictZone?: string;
  unlocatedZone?: string;
  borrowedZone?: (attendance: unknown) => string | undefined;
}

function resolvePerformances(candidates: Json[], context?: ScheduleContext, scheduleRoots: Json[] = []) {
  if (!candidates.length) return [];
  const parent = context?.node;
  const unresolvedZone = context?.conflictZone;
  const parentFields = parent?.location ? venueFields(parent.location) : undefined;
  function entryFor(node: Json) {
    const fields = venueFields(node.location);
    const compatible = !!parentFields && venuesAgree([parentFields, fields]);
    const title = typeof node.name === "string" ? node.name.trim() : "";
    return { node, fields, compatible, title };
  }
  const entries = candidates.map(entryFor);
  // A schedule root can supply evidence for a separate record of the same show.
  // Its own eligibility as a performance is decided by the schedule walk.
  const evidence = [...entries, ...scheduleRoots.map(entryFor).filter(entry => entry.title)];

  function locationsAgree(group: typeof entries) {
    return venuesAgree(group.filter(entry => entry.node.location).map(entry => entry.fields));
  }

  function siblingEvidence(group: typeof entries) {
    const location = locationsAgree(group) ? group.find(entry => entry.node.location)?.node.location : undefined;
    const evidence = group.filter(({ node }) => node.location || node.timeZone);
    const zones = new Map<boolean, string | undefined>();
    function agreedZone(eventAttendanceMode: unknown) {
      // Only online attendance changes how the recipient uses geographic evidence.
      const online = isOnlineAttendanceMode(eventAttendanceMode);
      if (!zones.has(online)) {
        const resolved = evidence.map(({ node, compatible }) => parentFields && !compatible
          ? undefined : resolveTailNodeTimeZone({ ...node, eventAttendanceMode }));
        zones.set(online, resolved.every(zone => zone === resolved[0]) ? resolved[0] : undefined);
      }
      return zones.get(online);
    }
    return { location, agreedZone: evidence.length ? agreedZone : undefined };
  }

  // A parent establishes show identity even when its children have different titles.
  // Leave unnamed standalone records isolated unless title and venue evidence agree.
  const titles = new Set(evidence.map(entry => entry.title));
  const hasUnnamed = titles.delete("");
  const sharedTitle = !parent && hasUnnamed && titles.size === 1 && locationsAgree(evidence)
    ? [...titles][0] : undefined;
  const showKey = (entry: typeof entries[number]) => parent ?? (entry.title || sharedTitle || entry.node);
  const groups = Map.groupBy(evidence, showKey);
  const siblings = new Map([...groups].map(([key, group]) => [key, siblingEvidence(group)]));
  // A performance can supply a host address even when the show is virtual.
  const showAttendance = parent?.eventAttendanceMode ??
    (parent && isTailOnlineEvent(parent) ? "OnlineEventAttendanceMode" : undefined);
  const explicitParentZone = parent && resolveTailExplicitTimeZone(parent);
  const showType = parent && tailSchemaEventType(parent["@type"]) ? parent["@type"] : undefined;
  return entries.map(entry => {
    const { node, compatible, title } = entry;
    const group = siblings.get(showKey(entry))!;
    const eventAttendanceMode = node.eventAttendanceMode ?? showAttendance;
    const location = compatible ? mergeVenue(parent?.location, node.location, eventAttendanceMode)
      : node.location ?? parent?.location ?? group.location;
    const venueZone = resolveTailNodeTimeZone({ location, eventAttendanceMode });
    const showZone = !parent?.location || !node.location || compatible ? explicitParentZone : undefined;
    const childZone = resolveTailExplicitTimeZone(node);
    // An inherited conflict remains unresolved unless a child supplies an explicit zone
    // or a different venue whose zone agrees with the original show zone.
    const unlocatedZone = context?.unlocatedZone ?? (!parent?.location ? showZone : undefined);
    const newVenueResolves = unresolvedZone && node.location && !compatible && venueZone === unresolvedZone;
    const conflictZone = childZone ? undefined : (unresolvedZone && !newVenueResolves ? unresolvedZone :
      unlocatedZone && venueZone && unlocatedZone !== venueZone ? unlocatedZone : undefined);
    // A borrowed sibling venue cannot bypass disagreement between sibling zones.
    const explicitZone = childZone ?? (conflictZone ? undefined : showZone ?? (newVenueResolves ? unresolvedZone : undefined));
    // Keep the sibling decision (including disagreement) with a borrowed venue.
    // A matching name alone still relies on the borrowed address. Recheck agreement
    // for the recipient's attendance mode until it supplies independent evidence.
    const inheritsBorrowed = context?.borrowedZone && (!node.location ||
      (compatible && !resolveTailNodeTimeZone({ location: node.location })));
    const borrowedZone = inheritsBorrowed ? context.borrowedZone :
      !node.location && !parent?.location ? group.agreedZone : undefined;
    const timeZone = explicitZone ?? (conflictZone ? undefined :
      borrowedZone ? borrowedZone(eventAttendanceMode) :
      venueZone ?? (!node.location ? group.agreedZone?.(eventAttendanceMode) : undefined));
    const effective: Json = {
      ...node,
      "@type": showType ?? node["@type"],
      name: parent?.name ?? (title || sharedTitle),
      description: typeof node.description === "string" && node.description.trim() ? node.description : parent?.description,
      location,
      eventAttendanceMode,
      organizer: node.organizer ?? parent?.organizer,
      image: node.image ?? parent?.image,
      // Descendants must reassess venue evidence for their own attendance mode.
      timeZone: explicitZone,
    };
    const pendingZone = childZone ? (!node.location ? childZone : undefined) :
      !venueZone && !conflictZone ? unlocatedZone : undefined;
    return { node: effective, timeZone, conflictZone, unlocatedZone: pendingZone, borrowedZone, date: localCalendarDate(node.startDate, timeZone) };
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
    // Walk each schedule once from its root, carrying inherited show details
    // through undated and dated groupings alike.
    const nested = new Set<Json>();
    const collectNested = (node: Json) => {
      for (const child of scheduleChildren(node)) {
        if (!nested.has(child)) {
          nested.add(child);
          collectNested(child);
        }
      }
    };
    for (const node of records) collectNested(node);
    const roots = records.filter(node => !nested.has(node));
    const scheduleRoots = roots.filter(node => scheduleChildren(node).length > 0);
    const separate = roots.filter(node => !scheduleChildren(node).length);
    type Performance = ReturnType<typeof resolvePerformances>[number];
    const walk = (performance: Performance): Performance[] => {
      const { node, date } = performance;
      const descendants = resolvePerformances(scheduleChildren(node), performance).flatMap(walk);
      return descendants.length ? descendants : date ? [performance] : [];
    };
    const performances = scheduleRoots.flatMap(root => walk(resolvePerformances([root])[0]));
    performances.push(...resolvePerformances(separate, undefined, scheduleRoots));
    const singleShow = scheduleRoots.length === 1 && separate.length === 0;
    const dates = [...new Set(performances.map(p => p.date).filter((d): d is string => !!d))];
    const opts = { sourceName: "On The Stage", canonicalUrl: link.canonicalUrl, defaultType: "show" } as const;
    const selectedDate = link.selectedDate ?? (singleShow && dates.length === 1 ? dates[0] : undefined);
    const uncertain = (p: Performance) => !!p.date && !p.timeZone && typeof p.node.startDate === "string" &&
      /(?:Z|[+-]00:?00)$/i.test(p.node.startDate.trim());
    // An unknown UTC instant may belong to either neighboring local day. Do not
    // choose a record if another could belong to the selected day as well.
    const comparisonDate = selectedDate ?? (dates.length === 1 ? dates[0] : undefined);
    const possible = comparisonDate ? performances.filter(p => p.date && (p.date === comparisonDate ||
      (uncertain(p) && Math.abs(Date.parse(p.date) - Date.parse(comparisonDate)) <= 86400000))) : [];
    if ((possible.length > 1 && possible.some(uncertain)) ||
        possible.some(p => uncertain(p) && p.date !== comparisonDate)) {
      return { kind: "not_event", message: "This On The Stage show has uncertain local performance dates. Pick the performance you attended or enter its details manually." };
    }
    if (selectedDate && (scheduleRoots.length || multi)) {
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
    if (singleShow && !link.selectedDate && dates.length === 0) {
      const event = mapTailSchemaEvent(scheduleRoots[0], opts);
      if (event) return { kind: "ok", event };
    }
    if (multi || scheduleRoots.length) return { kind: "not_event", message: ONTHESTAGE_NOT_EVENT_MESSAGE };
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
