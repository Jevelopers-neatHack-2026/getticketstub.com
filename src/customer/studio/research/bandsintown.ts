import type { EventData } from "../types";
import { analyzeJsonLdEvents } from "./jsonLd";
import {
  coerceHttpUrl,
  extractSupportedTicketerHandoff,
  formatSlugTitle,
  mapSchemaOrgEvent,
} from "./adapters/schemaOrg";

const BANDSINTOWN_HOSTS = new Set(["bandsintown.com", "www.bandsintown.com"]);
const EVENT_SEGMENT_RE = /^(\d+)(?:-([a-z0-9-]+))?$/i;
const Z_SEGMENT_RE = /^[a-z0-9][a-z0-9_-]{1,199}$/i;

export interface BandsintownEventLink {
  kind: "event";
  id: string;
  canonicalId: string;
  canonicalUrl: string;
  url: string;
  fallbackTitle: string;
}

export type BandsintownUrlMatch = BandsintownEventLink | { kind: "not_event"; message: string };

export const BANDSINTOWN_NOT_EVENT_MESSAGE =
  "Open a single Bandsintown event and copy its link. Artist, venue, and city pages cannot make a stub.";

export const BANDSINTOWN_BLOCKED_MESSAGE =
  "Bandsintown didn't let us read this event page right now. Confirm the event title or enter the details manually.";

/**
 * Bandsintown short-link / API verification notes (#166):
 * - Event links use `/e/{id}-{slug}` (or `/e/{id}`) and `/z/{slug}` for redirected past events.
 * - `bnds.us` short links remain unverified/unmapped until live probe behavior is confirmed.
 * - Artist (`/a/...`), venue (`/v/...`), and city (`/c/...`) pages are rejected pre-fetch.
 */
export function parseBandsintownUrl(input: string | URL): BandsintownUrlMatch | undefined {
  const url = coerceHttpUrl(input);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase();
  if (!BANDSINTOWN_HOSTS.has(host)) return undefined;
  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: BANDSINTOWN_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  if (segs.length === 2 && segs[0].toLowerCase() === "e") {
    const m = EVENT_SEGMENT_RE.exec(segs[1]);
    if (!m) return { kind: "not_event", message: BANDSINTOWN_NOT_EVENT_MESSAGE };
    const id = m[1];
    const slug = m[2] ?? "";
    const cleanSlug = slug ? `${id}-${slug}` : id;
    return {
      kind: "event",
      id,
      canonicalId: `bandsintown:event:${id}`,
      canonicalUrl: `https://www.bandsintown.com/e/${id}`,
      url: `https://www.bandsintown.com/e/${cleanSlug}`,
      fallbackTitle: slug ? formatSlugTitle(slug) : "",
    };
  }

  if (segs.length === 2 && segs[0].toLowerCase() === "z") {
    const raw = segs[1];
    if (!Z_SEGMENT_RE.test(raw)) return { kind: "not_event", message: BANDSINTOWN_NOT_EVENT_MESSAGE };
    return {
      kind: "event",
      id: `z-${raw.toLowerCase()}`,
      canonicalId: `bandsintown:z:${raw.toLowerCase()}`,
      canonicalUrl: `https://www.bandsintown.com/z/${raw}`,
      url: `https://www.bandsintown.com/z/${raw}`,
      fallbackTitle: formatSlugTitle(raw.replace(/^\d+-/, "")),
    };
  }

  return { kind: "not_event", message: BANDSINTOWN_NOT_EVENT_MESSAGE };
}

export type BandsintownExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | { kind: "access_restricted"; message: string }
  | undefined;

/** Parses readable Bandsintown MusicEvent JSON-LD and surfaces any primary supported ticketer hand-off link. */
export function bandsintownEvent(html: string, link: BandsintownEventLink): BandsintownExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: BANDSINTOWN_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  let canonicalUrl = link.canonicalUrl;
  if (typeof analysis.node.url === "string") {
    const declared = parseBandsintownUrl(analysis.node.url);
    if (declared?.kind === "event") {
      if (/^\d+$/.test(link.id) && /^\d+$/.test(declared.id) && link.id !== declared.id) {
        return { kind: "access_restricted", message: "The Bandsintown page describes a different event. Enter the event details manually." };
      }
      canonicalUrl = declared.canonicalUrl;
    }
  }

  const event = mapSchemaOrgEvent(analysis.node, {
    sourceName: "Bandsintown",
    canonicalUrl,
    extractDoors: true,
    includeStatusFact: true,
  });
  if (!event) return undefined;

  const handoff = extractSupportedTicketerHandoff(html, analysis.node, "bandsintown.com");
  if (handoff) {
    event.facts.push({
      id: "ticketer",
      label: `Tickets on ${handoff.label}`,
      value: handoff.url,
      source: "Bandsintown",
      sourceUrl: handoff.url,
      confidence: 0.9,
      provenance: "live",
    });
  }

  return { kind: "ok", event };
}
