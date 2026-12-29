import { localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, findJsonLdEvents } from "./jsonLd";
import {
  coercePublicHttpUrl,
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

function collectPerformanceNodes(analysisNode: Json | undefined, allSubNodes?: Json[]): Json[] {
  const list: Json[] = [];
  if (analysisNode) {
    if (Array.isArray(analysisNode.subEvent)) {
      for (const s of analysisNode.subEvent) {
        if (s && typeof s === "object") list.push(s as Json);
      }
    }
    if (list.length === 0) list.push(analysisNode);
  }
  if (allSubNodes) list.push(...allSubNodes);
  return list;
}

function performanceStartKey(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const start = value.trim();
  if (!start) return undefined;
  if (start.includes("T")) {
    const instant = Date.parse(start);
    if (Number.isFinite(instant)) return String(instant);
  }
  return start;
}

function distinctPerformances(nodes: Json[], timeZone: (node: Json) => string | undefined): Json[] {
  const distinct = new Map<string, Json>();
  for (const node of nodes) {
    const date = localCalendarDate(node.startDate, timeZone(node));
    const start = performanceStartKey(node.startDate);
    if (!date || !start) continue;
    const key = `${date}\u0000${start}`;
    if (!distinct.has(key)) distinct.set(key, node);
  }
  return [...distinct.values()];
}

function performanceChoiceMessage(nodes: Json[], timeZone: (node: Json) => string | undefined): string {
  const dates = [...new Set(nodes.map((n) => localCalendarDate(n.startDate, timeZone(n))).filter((d): d is string => !!d))];
  return `This On The Stage show has multiple performances (${dates.slice(0, 4).join(", ")}). Pick the performance you attended or enter that date manually.`;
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
  if (analysis.kind === "multi_event") {
    const candidates = findJsonLdEvents(html);
    const parent = candidates.find((n) => Array.isArray(n.subEvent) || n.location);
    const locationNode = candidates.find((n) => n.location);
    const venueTimeZone = candidates.map((n) => resolveTailNodeTimeZone(n)).find((tz): tz is string => !!tz);
    const perfTimeZone = (n: Json) => resolveTailNodeTimeZone(n, venueTimeZone);
    const perfs = distinctPerformances(candidates, perfTimeZone);
    if (link.selectedDate) {
      const matching = perfs.filter((n) => localCalendarDate(n.startDate, perfTimeZone(n)) === link.selectedDate);
      if (matching.length === 1) {
        const picked = matching[0];
        const event = mapTailSchemaEvent(
          { ...picked, name: parent?.name ?? picked.name, location: picked.location ?? locationNode?.location },
          {
            sourceName: "On The Stage",
            canonicalUrl: link.canonicalUrl,
            defaultType: "show",
            defaultTimeZone: perfTimeZone(picked),
          },
        );
        if (event) return { kind: "ok", event };
      }
    }
    const dates = new Set(perfs.map((n) => localCalendarDate(n.startDate, perfTimeZone(n))).filter((d): d is string => !!d));
    if (perfs.length >= 2 && (dates.size >= 2 || perfs.length > dates.size)) {
      return { kind: "not_event", message: performanceChoiceMessage(perfs, perfTimeZone) };
    }
    return { kind: "not_event", message: ONTHESTAGE_NOT_EVENT_MESSAGE };
  }

  if (analysis.kind === "event") {
    const rawPerfs = collectPerformanceNodes(analysis.node);
    const venueTimeZone =
      resolveTailNodeTimeZone(analysis.node) ??
      rawPerfs.map((n) => resolveTailNodeTimeZone(n)).find((tz): tz is string => !!tz);
    const perfTimeZone = (n: Json) => resolveTailNodeTimeZone(n, venueTimeZone);
    const perfs = distinctPerformances(rawPerfs, perfTimeZone);
    const dates = [...new Set(perfs.map((n) => localCalendarDate(n.startDate, perfTimeZone(n))).filter((d): d is string => !!d))];
    if (perfs.length >= 2 && (dates.length >= 2 || perfs.length > dates.length)) {
      if (link.selectedDate) {
        const matching = perfs.filter((n) => localCalendarDate(n.startDate, perfTimeZone(n)) === link.selectedDate);
        if (matching.length === 1) {
          const picked = matching[0];
          const event = mapTailSchemaEvent(
            { ...picked, name: analysis.node.name ?? picked.name, location: picked.location ?? analysis.node.location },
            {
              sourceName: "On The Stage",
              canonicalUrl: link.canonicalUrl,
              defaultType: "show",
              defaultTimeZone: perfTimeZone(picked),
            },
          );
          if (event) return { kind: "ok", event };
        }
      }
      return {
        kind: "not_event",
        message: performanceChoiceMessage(perfs, perfTimeZone),
      };
    }
    const event = mapTailSchemaEvent(analysis.node, {
      sourceName: "On The Stage",
      canonicalUrl: link.canonicalUrl,
      defaultType: "show",
    });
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
