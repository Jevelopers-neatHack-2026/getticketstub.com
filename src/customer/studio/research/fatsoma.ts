import type { EventData } from "../types";
import { analyzeJsonLdEvents, jsonLdBase } from "./jsonLd";
import { cleanStr, coerceHttpUrl, firstItem, mapSchemaOrgEvent, type Json } from "./adapters/schemaOrg";
import { resolveEventTimeZone } from "./adapters/timezones";

const FATSOMA_HOSTS = new Set(["fatsoma.com", "www.fatsoma.com"]);
const CODE_RE = /^[a-z0-9]{8}$/i;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,199}$/i;

export interface FatsomaEventLink {
  kind: "event";
  code: string;
  canonicalId: string;
  canonicalUrl: string;
  url: string;
}

export type FatsomaUrlMatch = FatsomaEventLink | { kind: "not_event"; message: string };

export const FATSOMA_NOT_EVENT_MESSAGE =
  "Open a single Fatsoma event (/e/...) and copy its link. Home, organiser, and /discover pages cannot make a stub.";

/**
 * Fatsoma URL parser (#190):
 * - Recognizes `fatsoma.com` / `www.fatsoma.com` `/e/{code}/{slug}` (and `/e/{code}`), canonicalizing
 *   on the 8-character `{code}` (`https://www.fatsoma.com/e/{code}`).
 * - Refuses home, `/discover`, organiser `/p/...`, and other non-event paths pre-fetch.
 */
export function parseFatsomaUrl(input: string | URL): FatsomaUrlMatch | undefined {
  const url = coerceHttpUrl(input);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase();
  if (!FATSOMA_HOSTS.has(host)) return undefined;
  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: FATSOMA_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  if ((segs.length === 2 || segs.length === 3) && segs[0].toLowerCase() === "e" && CODE_RE.test(segs[1])) {
    if (segs[2] && !SLUG_RE.test(segs[2])) {
      return { kind: "not_event", message: FATSOMA_NOT_EVENT_MESSAGE };
    }
    const code = segs[1].toLowerCase();
    return {
      kind: "event",
      code,
      canonicalId: `fatsoma:event:${code}`,
      canonicalUrl: `https://www.fatsoma.com/e/${code}`,
      url: segs[2] ? `https://www.fatsoma.com/e/${code}/${segs[2]}` : `https://www.fatsoma.com/e/${code}`,
    };
  }

  return { kind: "not_event", message: FATSOMA_NOT_EVENT_MESSAGE };
}

export type FatsomaExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | undefined;

function cleanFatsomaTitle(raw: string): string {
  const stripped = raw
    .replace(/\p{Extended_Pictographic}[\uFE0E\uFE0F\u200D]*/gu, " ")
    .replace(/[!‼️]{2,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripped.length >= 3 ? stripped : raw.trim();
}

function inferFatsomaTimeZone(node: Json): string | undefined {
  const loc = firstItem(node.location) as Json | undefined;
  const addr = loc?.address as Json | undefined;
  const country = cleanStr(addr?.addressCountry);
  const region = cleanStr(addr?.addressRegion);
  const city = cleanStr(addr?.addressLocality);
  const resolved = resolveEventTimeZone({ country, region, city });
  if (resolved) return resolved;

  const title = cleanStr(node.name) ?? "";
  const stateMatch = /,\s*(NJ|NY|MA|PA|CT|CA|TX|FL|IL|WA)\b/i.exec(title);
  if (stateMatch) {
    const usTz = resolveEventTimeZone({ country: "US", region: stateMatch[1] });
    if (usTz) return usTz;
  }

  const offers = Array.isArray(node.offers) ? node.offers : node.offers ? [node.offers] : [];
  const gbpOffer = offers.some((o) => o && typeof o === "object" && (o as Json).priceCurrency === "GBP");
  if (gbpOffer) return "Europe/London";

  return undefined;
}

/**
 * Parses Fatsoma Schema.org Event JSON-LD (#190).
 * Live capture verification (2026-12-24): Fatsoma emits true UTC `Z` instants (`22:00Z` matching `22:00 GMT`),
 * so converting `Z` into UK (`Europe/London`) or US (`America/New_York`) prevents off-by-one UTC day bugs.
 */
export function fatsomaEvent(html: string, link: FatsomaEventLink, pageUrl = link.url): FatsomaExtractResult {
  const analysis = analyzeJsonLdEvents(html, pageUrl, { resolveLocalBases: true, requestedUrl: link.url });
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: FATSOMA_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  const references = analysis.copies.flatMap(({ node, base }) => [
    { value: node.url, base },
    { value: node["@id"], base },
  ]);
  while (references.length) {
    const { value, base } = references.pop()!;
    if (Array.isArray(value)) {
      for (const item of value) references.push({ value: item, base });
      continue;
    }
    if (value && typeof value === "object") {
      const node = value as Json;
      const local = jsonLdBase(node["@context"], base, analysis.documentBase);
      for (const key of ["@set", "@list", "@id", "@value"]) {
        if (key in node) references.push({ value: node[key], base: local });
      }
      continue;
    }
    if (typeof value !== "string" || !value.trim()) continue;
    try {
      const identity = parseFatsomaUrl(new URL(value.trim(), base));
      if (identity?.kind === "event" && identity.code !== link.code) {
        return { kind: "not_event", message: FATSOMA_NOT_EVENT_MESSAGE };
      }
    } catch {
      // An unparseable identifier does not establish a Fatsoma event identity.
    }
  }

  const timeZone = inferFatsomaTimeZone(analysis.node);
  const event = mapSchemaOrgEvent(analysis.node, {
    sourceName: "Fatsoma",
    canonicalUrl: link.canonicalUrl,
    extractDoors: true,
    includeStatusFact: true,
    timeZone,
    uncertainUtcDateAlternatives: true,
  });
  if (!event) return undefined;

  event.title = cleanFatsomaTitle(event.title);
  return { kind: "ok", event };
}
