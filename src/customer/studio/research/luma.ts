import type { EventData } from "../types";
import { decodeHtmlEntities, analyzeJsonLdEvents } from "./jsonLd";
import { extractMetaTag, extractTitleTag, mapSchemaOrgEvent } from "./adapters/schemaOrg";

const EVENT_HOSTS = new Set(["luma.com", "www.luma.com", "lu.ma", "www.lu.ma"]);
const SHORT_HOSTS = new Set(["luma.link", "o.lu.ma"]);

const NON_EVENT_SEGMENTS = new Set([
  "discover",
  "create",
  "home",
  "user",
  "u",
  "signin",
  "login",
  "signup",
  "pricing",
  "terms",
  "privacy",
  "help",
  "about",
  "blog",
  "calendar",
  "calendars",
  "ios",
  "android",
  "settings",
  "explore",
  "map",
  "city",
  "cities",
  "categories",
  "embed",
]);

const EVT_ID_RE = /^evt-[A-Za-z0-9_-]{4,64}$/;
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export interface LumaEventLink {
  kind: "event";
  id: string;
  canonicalId: string;
  sourceRef: string;
  url: string;
}

export type LumaUrlMatch =
  | LumaEventLink
  | { kind: "not_event"; message: string }
  | { kind: "private"; message: string };

export const LUMA_NOT_EVENT_MESSAGE = "That Luma link is a calendar or profile. Open the event and copy its link.";
export const LUMA_MULTI_EVENT_MESSAGE = "This page lists several events on a Luma calendar or city directory. Open one event and copy its link.";
export const LUMA_PRIVATE_MESSAGE = "That's a personal Luma link. Copy the event page link instead.";

/** Classify and canonicalize Luma URLs offline before any fetch. */
export function parseLumaUrl(input: string | URL): LumaUrlMatch | undefined {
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
  if (SHORT_HOSTS.has(host)) {
    return { kind: "private", message: LUMA_PRIVATE_MESSAGE };
  }
  if (!EVENT_HOSTS.has(host)) return undefined;

  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: LUMA_NOT_EVENT_MESSAGE };
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length === 0) {
    return { kind: "not_event", message: LUMA_NOT_EVENT_MESSAGE };
  }
  const firstLower = segments[0].toLowerCase();
  if (firstLower === "join") {
    return { kind: "private", message: LUMA_PRIVATE_MESSAGE };
  }
  if (segments.length === 2 && (firstLower === "e" || firstLower === "event") && EVT_ID_RE.test(segments[1])) {
    const id = segments[1];
    return {
      kind: "event",
      id,
      canonicalId: `luma:event:${id}`,
      sourceRef: `source:luma-event-${id}`,
      url: `https://luma.com/${firstLower}/${id}`,
    };
  }
  if (
    (segments.length === 3 || segments.length === 4) &&
    firstLower === "embed" &&
    segments[1].toLowerCase() === "event" &&
    EVT_ID_RE.test(segments[2]) &&
    (segments.length === 3 || segments[3].toLowerCase() === "simple")
  ) {
    const id = segments[2];
    const tail = segments.length === 4 ? "/simple" : "";
    return {
      kind: "event",
      id,
      canonicalId: `luma:event:${id}`,
      sourceRef: `source:luma-event-${id}`,
      url: `https://luma.com/embed/event/${id}${tail}`,
    };
  }
  if (segments.length === 1 && !NON_EVENT_SEGMENTS.has(firstLower) && SLUG_RE.test(segments[0])) {
    const slug = segments[0];
    return {
      kind: "event",
      id: slug,
      canonicalId: `luma:event:${slug}`,
      sourceRef: `source:luma-event-${slug}`,
      url: `https://luma.com/${slug}`,
    };
  }
  return { kind: "not_event", message: LUMA_NOT_EVENT_MESSAGE };
}

export type LumaExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | { kind: "fallback_title" }
  | undefined;

/** Extract EventData from Luma HTML, distinguishing calendars/ItemLists, private/locked events, and missing JSON-LD title fallback. */
export function lumaEvent(html: string, link: LumaEventLink): LumaExtractResult {
  // Page identity and access signals outweigh incidental or promoted Event markup.
  const ogUrl = extractMetaTag(html, "og:url");
  if (ogUrl) {
    const parsedOg = parseLumaUrl(ogUrl);
    if (parsedOg?.kind === "not_event" || parsedOg?.kind === "private") {
      return { kind: "not_event", message: parsedOg.message };
    }
  }

  const ogTitle = extractMetaTag(html, "og:title");
  const pageTitle = extractTitleTag(html);
  const titles = [ogTitle, pageTitle].filter((title): title is string => !!title).map(decodeHtmlEntities);
  if (titles.some((title) => /^(?:private event|invite only|approval required|not found)\b/i.test(title))) {
    return undefined;
  }
  if (titles.some((title) => /\bupcoming events\b|\bevents calendar\b/i.test(title))) {
    return { kind: "not_event", message: LUMA_NOT_EVENT_MESSAGE };
  }

  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: LUMA_MULTI_EVENT_MESSAGE };
  }
  if (analysis.kind === "event") {
    const mapped = mapSchemaOrgEvent(analysis.node, {
      sourceName: "Luma",
      canonicalUrl: link.url,
      includeStatusFact: true,
      hiddenVenuePattern: /^(?:register to see|address shown after|location hidden|private location)/i,
    });
    if (mapped) return { kind: "ok", event: mapped };
  }

  const title = ogTitle ?? pageTitle ?? "";
  if (!title.trim() || /^luma\b/i.test(decodeHtmlEntities(title))) {
    return undefined;
  }

  return { kind: "fallback_title" };
}
