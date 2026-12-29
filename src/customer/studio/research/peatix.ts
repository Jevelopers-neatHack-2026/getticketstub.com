import { decodeHtmlEntities } from "./jsonLd";
import {
  analyzeTailHtml,
  coercePublicHttpUrl,
  extractTailOpenGraphEvent,
  mapTailSchemaEvent,
  type Json,
  type TailExtractOutcome,
} from "./adapters/tail";

const PEATIX_HOSTS = new Set(["peatix.com", "www.peatix.com"]);
const EVENT_ID_RE = /^(\d+)$/;

export interface PeatixEventLink {
  kind: "event";
  id: string;
  canonicalId: string;
  url: string;
}

export type PeatixUrlMatch = PeatixEventLink | { kind: "not_event"; message: string };

export const PEATIX_NOT_EVENT_MESSAGE =
  "Open a single Peatix event page (peatix.com/event/{id}) and copy its link. Group, country-home, and search pages cannot make a stub.";

export const PEATIX_BLOCKED_MESSAGE =
  "Peatix blocked automated reading right now. Enter the event details manually.";

/**
 * Peatix URL parser (#187):
 * - Probe 2026-12-24: `https://peatix.com/` returned HTTP 403 (`server: CloudFront`, `x-cache: Error from cloudfront`),
 *   changed from `302 /us/` 200 in Oct 2026.
 * - Recognizes `peatix.com` / `www.peatix.com` `/event/{id}` and `/event/{id}/view` (canonicalized locally to
 *   `https://peatix.com/event/{id}`), refusing `/group/{id}`, `/us/`, `/jp/`, `/sg/`, `/search`, and `/`.
 */
export function parsePeatixUrl(input: string | URL): PeatixUrlMatch | undefined {
  const url = coercePublicHttpUrl(input);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!PEATIX_HOSTS.has(host)) return undefined;
  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: PEATIX_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  if (
    segs[0]?.toLowerCase() === "event" &&
    (segs.length === 2 || (segs.length === 3 && segs[2].toLowerCase() === "view")) &&
    EVENT_ID_RE.test(segs[1])
  ) {
    const id = segs[1];
    return {
      kind: "event",
      id,
      canonicalId: `peatix:event:${id}`,
      url: `https://peatix.com/event/${id}`,
    };
  }

  return { kind: "not_event", message: PEATIX_NOT_EVENT_MESSAGE };
}

/** Inspect only page identity metadata, never ordinary links such as organizer links. */
function pageIdentityUrls(html: string): string[] {
  const active = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "").replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
  const urls: string[] = [];
  for (const tag of active.matchAll(/<(link|meta)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const attrs: Record<string, string> = {};
    for (const attr of tag[2].matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
      attrs[attr[1].toLowerCase()] ??= decodeHtmlEntities(attr[2] ?? attr[3] ?? attr[4] ?? "");
    }
    if (tag[1].toLowerCase() === "link" && attrs.rel?.toLowerCase().split(/\s+/).includes("canonical") && attrs.href) urls.push(attrs.href);
    if (tag[1].toLowerCase() === "meta" && (attrs.property ?? attrs.name)?.toLowerCase() === "og:url" && attrs.content) urls.push(attrs.content);
  }
  return urls;
}

function peatixIdentity(raw: unknown, base: string): PeatixUrlMatch | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    return parsePeatixUrl(new URL(raw.trim(), base));
  } catch {
    return undefined;
  }
}

function inferPeatixTz(node: Json): string | undefined {
  const offers = Array.isArray(node.offers) ? node.offers : node.offers ? [node.offers] : [];
  for (const o of offers) {
    if (!o || typeof o !== "object") continue;
    const cur = (o as Json).priceCurrency;
    if (cur === "JPY") return "Asia/Tokyo";
    if (cur === "SGD") return "Asia/Singapore";
    if (cur === "USD") return "America/New_York";
  }
  const name = typeof node.name === "string" ? node.name : "";
  if (/[\u3040-\u30ff\u4e00-\u9faf]/.test(name)) return "Asia/Tokyo";
  return undefined;
}

/** Extracts Peatix Schema.org / OpenGraph event data across US, Japan (JST), Singapore (SGT), and online events. */
export function peatixEvent(html: string, link: PeatixEventLink): TailExtractOutcome {
  if (/<title[^>]*>\s*Peatix(?:\s*[-|].*)?\s*<\/title>/i.test(html) && !/"@type"\s*:\s*"[A-Za-z]*Event"/i.test(html)) {
    return { kind: "not_event", message: PEATIX_NOT_EVENT_MESSAGE };
  }

  for (const raw of pageIdentityUrls(html)) {
    const identity = peatixIdentity(raw, link.url);
    if (identity && (identity.kind !== "event" || identity.id !== link.id)) {
      return { kind: "not_event", message: PEATIX_NOT_EVENT_MESSAGE };
    }
  }

  const analysis = analyzeTailHtml(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: PEATIX_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind === "event") {
    for (const raw of [analysis.node.url, analysis.node["@id"]]) {
      const identity = peatixIdentity(raw, link.url);
      if (identity?.kind === "event" && identity.id !== link.id) {
        return { kind: "not_event", message: PEATIX_NOT_EVENT_MESSAGE };
      }
    }
    const event = mapTailSchemaEvent(analysis.node, {
      sourceName: "Peatix",
      canonicalUrl: link.url,
      defaultTimeZone: inferPeatixTz(analysis.node),
    });
    if (event) return { kind: "ok", event };
  }

  const og = extractTailOpenGraphEvent(html, {
    sourceName: "Peatix",
    canonicalUrl: link.url,
    marketingTitlePattern: /^Peatix(?:\s*[-|]|$)/i,
  });
  if (og) return { kind: "ok", event: og.event, dateConfidence: og.dateConfidence };

  return { kind: "private_manual", message: PEATIX_BLOCKED_MESSAGE };
}
