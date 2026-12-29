import type { EventData } from "../types";
import { localCalendarDate } from "./dates";
import { analyzeJsonLdEvents } from "./jsonLdStructured";
import { coerceHttpUrl, mapSchemaOrgEvent, type Json } from "./adapters/schemaOrg";

const FEVER_HOSTS = new Set(["feverup.com", "www.feverup.com"]);
const LANG_SEGMENT_RE = /^[a-z]{2}(?:-[a-z]{2})?$/i;
const PLAN_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

export interface FeverEventLink {
  kind: "event";
  id: string;
  canonicalId: string;
  url: string;
  lang?: string;
}

export type FeverUrlMatch = FeverEventLink | { kind: "not_event"; message: string };

export const FEVER_NOT_EVENT_MESSAGE =
  "Open a specific Fever event page (feverup.com/m/...) and copy its link. City, category, and search pages cannot make a stub.";

export const FEVER_MULTI_SESSION_MESSAGE =
  "This Fever experience lists multiple dates or sessions. Pick the specific session date you attended or enter the details manually.";

export const FEVER_PRODUCT_ONLY_MESSAGE =
  "This Fever page is a gift card or product listing without an event date. Open a dated Fever event link instead.";

/**
 * Fever URL parser (#174):
 * - Recognizes `feverup.com/m/{id}` and language-prefixed `feverup.com/{lang}/m/{id}`.
 * - Canonicalizes all variants locally to `https://feverup.com/m/{id}` (stripping language prefix & tracking queries).
 * - Refuses city (`/{lang}/{city}`), category, search, and root pages pre-fetch.
 */
export function parseFeverUrl(input: string | URL): FeverUrlMatch | undefined {
  const url = coerceHttpUrl(input);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase();
  if (!FEVER_HOSTS.has(host)) return undefined;
  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: FEVER_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  if (segs.length === 2 && segs[0].toLowerCase() === "m" && PLAN_ID_RE.test(segs[1])) {
    const id = segs[1];
    return {
      kind: "event",
      id,
      canonicalId: `fever:event:${id.toLowerCase()}`,
      url: `https://feverup.com/m/${id}`,
    };
  }
  if (segs.length === 3 && LANG_SEGMENT_RE.test(segs[0]) && segs[1].toLowerCase() === "m" && PLAN_ID_RE.test(segs[2])) {
    const id = segs[2];
    return {
      kind: "event",
      id,
      lang: segs[0].toLowerCase(),
      canonicalId: `fever:event:${id.toLowerCase()}`,
      url: `https://feverup.com/m/${id}`,
    };
  }

  return { kind: "not_event", message: FEVER_NOT_EVENT_MESSAGE };
}

export type FeverExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | undefined;

function hasMultipleFeverSessions(node: Json): boolean {
  const sub = node.subEvent;
  if (!Array.isArray(sub) || sub.length < 2) return false;
  const sessionTokens = new Set<string>();
  for (const entry of sub) {
    if (!entry || typeof entry !== "object") continue;
    const start = (entry as Json).startDate;
    if (typeof start === "string" && start.trim()) {
      const day = localCalendarDate(start) ?? start.trim();
      sessionTokens.add(day);
    }
  }
  return sessionTokens.size >= 2;
}

function hasOnlyProductSchema(html: string): boolean {
  return /<script[^>]+application\/ld\+json[^>]*>[\s\S]*?"@type"\s*:\s*(?:"Product"|\[[^\]]*"Product")/i.test(html);
}

/** Parses Fever Schema.org Event JSON-LD, rejecting city ItemLists, product-only gift cards, and ambiguous multi-session schedules. */
export function feverEvent(html: string, link: FeverEventLink): FeverExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    if (/"subEvent"\s*:/.test(html)) {
      return { kind: "not_event", message: FEVER_MULTI_SESSION_MESSAGE };
    }
    return { kind: "not_event", message: FEVER_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") {
    if (hasOnlyProductSchema(html)) {
      return { kind: "not_event", message: FEVER_PRODUCT_ONLY_MESSAGE };
    }
    return undefined;
  }

  if (hasMultipleFeverSessions(analysis.node)) {
    return { kind: "not_event", message: FEVER_MULTI_SESSION_MESSAGE };
  }

  const event = mapSchemaOrgEvent(analysis.node, {
    sourceName: "Fever",
    canonicalUrl: link.url,
    extractDoors: true,
    includeStatusFact: true,
  });
  return event ? { kind: "ok", event } : undefined;
}
