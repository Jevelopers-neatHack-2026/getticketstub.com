import {
  analyzeTailHtml,
  coercePublicHttpUrl,
  extractMeta,
  extractTailOpenGraphEvent,
  mapTailSchemaEvent,
  titleFromSlug,
  type TailExtractOutcome,
} from "./adapters/tail";
import { decodeHtmlEntities } from "./jsonLd";

const QUICKET_HOSTS = new Set([
  "quicket.co.za",
  "www.quicket.co.za",
  "quicket.com",
  "www.quicket.com",
]);
const SHORT_HOSTS = new Set(["qkt.io", "www.qkt.io"]);
const EVENT_ID_SLUG_RE = /^(\d+)(?:-([a-z0-9-]+))?$/i;
const SHORT_CODE_RE = /^[a-z0-9][a-z0-9_-]{1,64}$/i;

export interface QuicketEventLink {
  kind: "event";
  id: string;
  canonicalId: string;
  canonicalUrl: string;
  url: string;
  shortLink: boolean;
  fallbackTitle: string;
}

export type QuicketUrlMatch = QuicketEventLink | { kind: "not_event"; message: string };

export const QUICKET_NOT_EVENT_MESSAGE =
  "Open a single Quicket event page (/events/{id}-...) and copy its link. Organiser profiles and listing pages cannot make a stub.";

export const QUICKET_BLOCKED_MESSAGE =
  "Quicket blocked automated reading right now. Confirm the event title or enter the details manually.";

/**
 * Quicket URL parser (#177):
 * - Probe 2026-12-24: `quicket.co.za/events/`, `/organisers/7361-quicket`, and `qkt.io` -> `302 quicket.co.za`
 *   all returned HTTP 403 (`cf-mitigated: challenge`, `"Just a moment..."`), updated from Oct 2026.
 * - Recognizes `.co.za`, `.com`, and `qkt.io` short links; canonicalizes mirror event links locally to
 *   `https://www.quicket.co.za/events/{id}` for #141 deduplication.
 * - Refuses `/organisers/...`, `/events/`, and roots pre-fetch.
 */
export function parseQuicketUrl(input: string | URL): QuicketUrlMatch | undefined {
  const url = coercePublicHttpUrl(input);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");

  if (SHORT_HOSTS.has(host)) {
    const segs = url.pathname.split("/").filter(Boolean);
    if (segs.length !== 1 || !SHORT_CODE_RE.test(segs[0]) || /%(?:2f|5c|00)/i.test(url.pathname)) {
      return { kind: "not_event", message: QUICKET_NOT_EVENT_MESSAGE };
    }
    const code = segs[0];
    return {
      kind: "event",
      id: code,
      canonicalId: `quicket:short:${code.toLowerCase()}`,
      canonicalUrl: `https://qkt.io/${code}`,
      url: `https://qkt.io/${code}`,
      shortLink: true,
      fallbackTitle: "",
    };
  }

  if (!QUICKET_HOSTS.has(host)) return undefined;
  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: QUICKET_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  if (segs.length === 2 && segs[0].toLowerCase() === "events") {
    const m = EVENT_ID_SLUG_RE.exec(segs[1]);
    if (m) {
      const id = m[1];
      const slug = m[2] ?? "";
      return {
        kind: "event",
        id,
        canonicalId: `quicket:event:${id}`,
        canonicalUrl: `https://www.quicket.co.za/events/${id}`,
        url: slug ? `https://www.quicket.co.za/events/${id}-${slug}` : `https://www.quicket.co.za/events/${id}`,
        shortLink: false,
        fallbackTitle: slug ? titleFromSlug(slug) : "",
      };
    }
  }

  return { kind: "not_event", message: QUICKET_NOT_EVENT_MESSAGE };
}

/** Extracts Quicket event data in SAST (`Africa/Johannesburg`) while refusing organiser/listing pages. */
export function quicketEvent(html: string, link: QuicketEventLink): TailExtractOutcome {
  const ogUrl = extractMeta(html, "og:url");
  const classifyReference = (raw: unknown): QuicketUrlMatch | undefined => {
    if (typeof raw !== "string" || !raw.trim()) return undefined;
    try {
      return parseQuicketUrl(new URL(raw.trim(), link.url));
    } catch {
      return undefined;
    }
  };
  const ids = new Set<string>(link.shortLink ? [] : [link.id]);
  const addEventId = (raw: unknown) => {
    const match = classifyReference(raw);
    if (match?.kind === "event" && !match.shortLink) ids.add(match.id);
  };
  addEventId(ogUrl);
  const activeHtml = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  for (const tag of activeHtml.matchAll(/<link\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const rel = /\brel\s*=\s*["']([^"']*)["']/i.exec(tag[0])?.[1];
    const href = /\bhref\s*=\s*["']([^"']*)["']/i.exec(tag[0])?.[1];
    if (rel?.split(/\s+/).some((value) => value.toLowerCase() === "canonical") && href) {
      addEventId(decodeHtmlEntities(href));
    }
  }
  if (
    /<title[^>]*>[^<]*Quicket\s*-\s*Find and Sell Tickets/i.test(html) ||
    /\/organisers\//i.test(link.url) ||
    (ogUrl && classifyReference(ogUrl)?.kind === "not_event") ||
    ids.size > 1
  ) {
    return { kind: "not_event", message: QUICKET_NOT_EVENT_MESSAGE };
  }

  const analysis = analyzeTailHtml(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: QUICKET_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind === "event") {
    addEventId(analysis.node.url);
    addEventId(analysis.node["@id"]);
    if (ids.size > 1) return { kind: "not_event", message: QUICKET_NOT_EVENT_MESSAGE };
    const event = mapTailSchemaEvent(analysis.node, {
      sourceName: "Quicket",
      canonicalUrl: link.shortLink ? link.url : link.canonicalUrl,
      defaultTimeZone: "Africa/Johannesburg",
    });
    if (event) return { kind: "ok", event };
  }

  const og = extractTailOpenGraphEvent(html, {
    sourceName: "Quicket",
    canonicalUrl: link.shortLink ? link.url : link.canonicalUrl,
    marketingTitlePattern: /^Quicket\b/i,
  });
  if (og) return { kind: "ok", event: og.event, dateConfidence: og.dateConfidence };

  return { kind: "private_manual", message: QUICKET_BLOCKED_MESSAGE };
}
