import {
  analyzeTailHtml,
  coercePublicHttpUrl,
  extractTailOpenGraphEvent,
  mapTailSchemaEvent,
  titleFromSlug,
  type TailExtractOutcome,
} from "./adapters/tail";
import { hasMismatchedTailIdentity } from "./adapters/tailIdentity";

const SERVICE_HOSTS = new Set([
  "simpletix.com",
  "www.simpletix.com",
  "find.simpletix.com",
  "manager.simpletix.com",
  "go.simpletix.com",
  "help.simpletix.com",
]);
const SUBDOMAIN_HOST_RE = /^([a-z0-9][a-z0-9-]{0,62})\.simpletix\.com$/i;
const RESERVED_SUBDOMAINS = new Set(["www", "find", "manager", "go", "help", "admin", "api"]);
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,199}$/i;

export interface SimpleTixEventLink {
  kind: "event";
  org: string;
  slug: string;
  canonicalId: string;
  url: string;
  fallbackTitle: string;
}

export type SimpleTixUrlMatch = SimpleTixEventLink | { kind: "not_event"; message: string };

export const SIMPLETIX_NOT_EVENT_MESSAGE =
  "Open a single SimpleTix event ({org}.simpletix.com/e/...) and copy its link. Storefront roots and find.simpletix.com cannot make a stub.";

export const SIMPLETIX_FALLBACK_MESSAGE =
  "This SimpleTix event page does not publish readable date details automatically. Confirm the event title or enter the details manually.";

/**
 * SimpleTix URL parser (#170):
 * - Probe 2026-12-24: `find.simpletix.com` returns a 23 KB `<title>Embed</title>` JS shell (0 JSON-LD, 0 links);
 *   `www.simpletix.com` returns a 67 KB marketing page.
 * - Recognizes `{org}.simpletix.com/e/{slug}` (or `/event/{slug}`) and refuses `find`, `manager`, `go`, `www`,
 *   and organiser storefront roots (`{org}.simpletix.com/`) pre-fetch.
 */
export function parseSimpleTixUrl(input: string | URL): SimpleTixUrlMatch | undefined {
  const url = coercePublicHttpUrl(input);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");

  if (SERVICE_HOSTS.has(host)) {
    return { kind: "not_event", message: SIMPLETIX_NOT_EVENT_MESSAGE };
  }
  const m = SUBDOMAIN_HOST_RE.exec(host);
  if (!m) return undefined;
  const org = m[1].toLowerCase();
  if (RESERVED_SUBDOMAINS.has(org)) {
    return { kind: "not_event", message: SIMPLETIX_NOT_EVENT_MESSAGE };
  }
  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: SIMPLETIX_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  if (segs.length >= 2 && (segs[0].toLowerCase() === "e" || segs[0].toLowerCase() === "event") && SLUG_RE.test(segs[1])) {
    const slug = segs[1];
    return {
      kind: "event",
      org,
      slug,
      canonicalId: `simpletix:${org}:${slug.toLowerCase()}`,
      url: `https://${org}.simpletix.com/e/${slug}`,
      fallbackTitle: titleFromSlug(slug),
    };
  }

  return { kind: "not_event", message: SIMPLETIX_NOT_EVENT_MESSAGE };
}

/** Parses SimpleTix event metadata while rejecting directory (`<title>Embed</title>`) and storefront shells. */
export function simpleTixEvent(html: string, link: SimpleTixEventLink, documentUrl = link.url): TailExtractOutcome {
  if (/<title[^>]*>\s*(?:Embed|SimpleTix)\s*<\/title>/i.test(html)) {
    return { kind: "not_event", message: SIMPLETIX_NOT_EVENT_MESSAGE };
  }

  const analysis = analyzeTailHtml(html, documentUrl, link.url, (url) => {
    const match = parseSimpleTixUrl(url);
    return match?.kind === "event" ? match.canonicalId === link.canonicalId : undefined;
  });
  if (analysis.kind === "multi_event" ||
      analysis.declarations.some((node) => hasMismatchedTailIdentity(node, link, parseSimpleTixUrl, documentUrl))) {
    return { kind: "not_event", message: SIMPLETIX_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind === "event") {
    const event = mapTailSchemaEvent(analysis.node, {
      sourceName: "SimpleTix",
      canonicalUrl: link.url,
    });
    if (event) return { kind: "ok", event };
  }

  if (analysis.kind === "event" && analysis.primaryDeclarations.some(
    (node) => hasMismatchedTailIdentity(node, link, parseSimpleTixUrl, documentUrl),
  )) {
    return { kind: "not_event", message: SIMPLETIX_NOT_EVENT_MESSAGE };
  }

  const og = extractTailOpenGraphEvent(html, {
    sourceName: "SimpleTix",
    canonicalUrl: link.url,
    marketingTitlePattern: /^(?:Embed|SimpleTix\b)/i,
  });
  if (og) return { kind: "ok", event: og.event, dateConfidence: og.dateConfidence };

  return { kind: "private_manual", message: SIMPLETIX_FALLBACK_MESSAGE };
}
