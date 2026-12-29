import type { EventData } from "../types";
import { analyzeJsonLdEvents } from "./jsonLdStructured";
import { mapSchemaOrgEvent } from "./adapters/schemaOrg";

const EVENT_HOSTS = new Set(["dice.fm", "www.dice.fm"]);
const SHORT_HOST = "link.dice.fm";

const HEX24_RE = /^[a-f0-9]{24}$/i;
const SLUG_ID_RE = /^([a-z0-9]{4,10})-[a-z0-9-]+$/i;
const VALID_EVENT_SEGMENT_RE = /^[a-z0-9][a-z0-9_-]{1,199}$/i;

export interface DiceEventLink {
  kind: "event";
  id: string;
  canonicalId: string;
  sourceRef: string;
  url: string;
  shortLink: boolean;
}

export type DiceUrlMatch = DiceEventLink | { kind: "not_event"; message: string };

export const DICE_NOT_EVENT_MESSAGE =
  "Open a single DICE event and copy its link. Artist, venue, and browse pages cannot make one stub.";

/**
 * DICE short-link verification note (#147, probed 2026-12-24):
 * `https://link.dice.fm/` responds with `307 Temporary Redirect` directly to `dice.fm`.
 * `https://dice.fm/event/{hex24}` responds `308` -> `https://dice.fm/event/{shortId}-{slug}` (1 hop, well within INTAKE_LIMITS.redirects = 3).
 */
export function parseDiceUrl(input: string | URL): DiceUrlMatch | undefined {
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

  if (host === SHORT_HOST) {
    const segs = url.pathname.split("/").filter(Boolean);
    if (segs.length === 0 || /%(?:2f|5c|00)/i.test(url.pathname)) {
      return { kind: "not_event", message: DICE_NOT_EVENT_MESSAGE };
    }
    const id = segs.join("/");
    return {
      kind: "event",
      id,
      canonicalId: `dice:short:${id}`,
      sourceRef: `source:dice-short-${id}`,
      url: `https://link.dice.fm/${id}`,
      shortLink: true,
    };
  }

  if (!EVENT_HOSTS.has(host)) return undefined;
  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: DICE_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  if (segs.length !== 2 || segs[0].toLowerCase() !== "event") {
    return { kind: "not_event", message: DICE_NOT_EVENT_MESSAGE };
  }

  const rawSlug = segs[1];
  if (HEX24_RE.test(rawSlug)) {
    const id = rawSlug.toLowerCase();
    return {
      kind: "event",
      id,
      canonicalId: `dice:event:${id}`,
      sourceRef: `source:dice-event-${id}`,
      url: `https://dice.fm/event/${id}`,
      shortLink: false,
    };
  }

  const slugMatch = SLUG_ID_RE.exec(rawSlug);
  if (VALID_EVENT_SEGMENT_RE.test(rawSlug)) {
    const id = (slugMatch ? slugMatch[1] : rawSlug).toLowerCase();
    return {
      kind: "event",
      id,
      canonicalId: `dice:event:${id}`,
      sourceRef: `source:dice-event-${id}`,
      url: `https://dice.fm/event/${rawSlug}`,
      shortLink: false,
    };
  }

  return { kind: "not_event", message: DICE_NOT_EVENT_MESSAGE };
}

export type DiceExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | undefined;

/** Parse DICE JSON-LD MusicEvent/Event; refuses missing/malformed data rather than falling back to title-only stubs. */
export function diceEvent(html: string, link: DiceEventLink): DiceExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: DICE_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  let canonicalUrl = link.url;
  if (typeof analysis.node.url === "string") {
    const declared = parseDiceUrl(analysis.node.url);
    if (declared?.kind === "event" && !declared.shortLink) {
      canonicalUrl = declared.url;
    }
  }

  const mapped = mapSchemaOrgEvent(analysis.node, {
    sourceName: "DICE",
    canonicalUrl,
    extractDoors: true,
    includeStatusFact: true,
  });
  return mapped ? { kind: "ok", event: mapped } : undefined;
}
