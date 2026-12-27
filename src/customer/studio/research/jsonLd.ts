import { parse, type DefaultTreeAdapterMap } from "parse5";
import { isUrlProperty, readJsonLdNode, resolveIdentity, type JsonLdContext, type JsonLdNode } from "./jsonLdContext";

/** Decode HTML text and attribute references, never JSON-LD script contents. */
export function decodeHtmlEntities(value: string): string {
  return value.replace(/&(?:amp|quot|apos|lt|gt|nbsp);|&#(?:x[0-9a-f]+|[0-9]+);/gi, (entity) => {
    const named: Record<string, string> = { "&amp;": "&", "&quot;": '"', "&apos;": "'", "&lt;": "<", "&gt;": ">", "&nbsp;": " " };
    if (named[entity.toLowerCase()]) return named[entity.toLowerCase()];
    const hex = /^&#x/i.test(entity);
    const codepoint = Number.parseInt(entity.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
    return codepoint > 0 && codepoint <= 0x10ffff && !(codepoint >= 0xd800 && codepoint <= 0xdfff) ? String.fromCodePoint(codepoint) : entity;
  }).trim();
}

type Json = Record<string, unknown>;
const EVENT_TYPES =
  /(^|:)(Event|MusicEvent|SportsEvent|TheaterEvent|ComedyEvent|DanceEvent|Festival|ExhibitionEvent|SocialEvent|EducationEvent|BusinessEvent|FoodEvent|LiteraryEvent|ScreeningEvent|SaleEvent|ChildrensEvent|VisualArtsEvent|Hackathon|PublicationEvent)$/;
const ITEM_LIST_TYPE = /(^|:)ItemList$/;
const WEB_PAGE_TYPE = /(^|:)(WebPage|AboutPage|CheckoutPage|CollectionPage|ContactPage|FAQPage|ItemPage|ProfilePage|QAPage|SearchResultsPage)$/;

function schemaTerm(iri: string): string {
  return iri.replace(/^https?:\/\/schema\.org\//, "");
}

function hasSchemaType(node: JsonLdNode, pattern: RegExp): boolean {
  return node.types.some((type) => pattern.test(schemaTerm(type)));
}

function collectNodes(
  value: unknown,
  out: JsonLdNode[],
  itemListOut?: Json[],
  active: JsonLdContext = { terms: new Map(), base: undefined },
): void {
  if (Array.isArray(value)) {
    value.forEach((item) => collectNodes(item, out, itemListOut, active));
    return;
  }
  if (!value || typeof value !== "object") return;
  const node = readJsonLdNode(value as Json, active);
  if (itemListOut && hasSchemaType(node, ITEM_LIST_TYPE)) {
    for (const { iri, value, context } of node.properties) {
      if (schemaTerm(iri) === "itemListElement") collectItemListEvents(value, itemListOut, context);
    }
    return;
  }
  out.push(node);
  const isPage = hasSchemaType(node, WEB_PAGE_TYPE);
  for (const { iri, value, context } of node.properties) {
    const term = schemaTerm(iri);
    if (iri === "@graph" || term === "subEvent" || (isPage && term === "mainEntity")) {
      collectNodes(value, out, itemListOut, context);
    }
  }
}

function collectItemListEvents(value: unknown, out: Json[], active: JsonLdContext): void {
  if (Array.isArray(value)) {
    value.forEach((entry) => collectItemListEvents(entry, out, active));
    return;
  }
  if (!value || typeof value !== "object") return;
  const entry = readJsonLdNode(value as Json, active);
  if (hasSchemaType(entry, EVENT_TYPES)) {
    out.push(entry.node);
    return;
  }
  for (const { iri, value, context } of entry.properties) {
    if (schemaTerm(iri) === "item") collectItemListEvents(value, out, context);
  }
}

function parseJsonLdPage(html: string) {
  const blocks: unknown[] = [];
  let baseHref: string | undefined;
  // Walk childNodes in document order. parse5 keeps template contents in a separate fragment.
  const pending: DefaultTreeAdapterMap["node"][] = [parse(html)];
  while (pending.length) {
    const node = pending.pop()!;
    if ("childNodes" in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]);
    }
    if (!("tagName" in node) || node.namespaceURI !== "http://www.w3.org/1999/xhtml") continue;
    if (node.tagName === "base" && baseHref === undefined) {
      baseHref = node.attrs.find((attr) => attr.name === "href")?.value;
    }
    if (node.tagName !== "script") continue;
    // parse5 decodes character references in attributes but preserves raw script text.
    const type = node.attrs.find((attr) => attr.name === "type")?.value;
    if (type?.trim().toLowerCase() !== "application/ld+json") continue;
    const source = node.childNodes.map((child) => "value" in child ? child.value : "").join("");
    try {
      blocks.push(JSON.parse(source.trim()));
    } catch {
      /* skip malformed blocks */
    }
  }
  return { blocks, baseHref };
}

function htmlBaseUrl(href: string | undefined, documentUrl: string): string | undefined {
  if (href !== undefined) {
    try {
      const url = new URL(href, documentUrl);
      return /^https?:$/.test(url.protocol) ? url.href : undefined;
    } catch {
      return undefined;
    }
  }
  return documentUrl;
}

/** Entity-encoded MIME attributes occur on TICKETINO and are valid HTML. */
export function findJsonLdEvents(html: string): Json[] {
  const nodes: JsonLdNode[] = [];
  for (const block of parseJsonLdPage(html).blocks) collectNodes(block, nodes);
  return nodes.filter((node) => hasSchemaType(node, EVENT_TYPES)).map(({ node }) => node);
}

/** Index all JSON-LD nodes carrying `@id` so cross-referenced `@graph` entities (e.g. Organizer) can be resolved. */
export function findJsonLdById(html: string): Map<string, Json> {
  const nodes: JsonLdNode[] = [];
  for (const block of parseJsonLdPage(html).blocks) collectNodes(block, nodes);
  const byId = new Map<string, Json>();
  for (const { node } of nodes) {
    if (typeof node["@id"] === "string" && node["@id"].trim()) {
      byId.set(node["@id"].trim(), node);
    }
  }
  return byId;
}

function normalizePathUrl(raw: string, base: string): string | undefined {
  try {
    const u = new URL(raw, base);
    if (!/^https?:$/.test(u.protocol)) return undefined;
    const path = u.pathname.replace(/\/+$/, "") || "/";
    return `${u.origin.toLowerCase()}${path}`;
  } catch {
    return undefined;
  }
}

function extractPageIdentityUrls(html: string, pageUrl: string): Set<string> {
  const targets = new Set<string>();
  const baseNorm = normalizePathUrl(pageUrl, pageUrl);
  if (baseNorm) targets.add(baseNorm);
  const activeHtml = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  for (const re of [
    /<link\b[^>]*\brel=["']canonical["'][^>]*\bhref=["']([^"']+)["']/i,
    /<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\brel=["']canonical["']/i,
    /<meta\b[^>]*\bproperty=["']og:url["'][^>]*\bcontent=["']([^"']+)["']/i,
    /<meta\b[^>]*\bcontent=["']([^"']+)["'][^>]*\bproperty=["']og:url["']/i,
  ]) {
    const m = activeHtml.match(re);
    if (m?.[1]) {
      const norm = normalizePathUrl(decodeHtmlEntities(m[1]), pageUrl);
      if (norm) targets.add(norm);
    }
  }
  return targets;
}

// Prefer event URLs to node IDs for deduplication, but allow either to match the page.
function eventIdentities(entry: JsonLdNode): URL[] {
  const urls: URL[] = [];
  const ids: URL[] = [];
  for (const property of entry.properties) {
    const isId = property.iri === "@id";
    if (!isId && !isUrlProperty(property)) continue;
    const { value, context } = property;
    for (const item of Array.isArray(value) ? value : [value]) {
      if (!isId && item && typeof item === "object") {
        const reference = readJsonLdNode(item as Json, context);
        for (const ref of reference.properties) {
          if (ref.iri !== "@id") continue;
          const url = resolveIdentity(ref.value, ref.context);
          if (url) urls.push(url);
        }
      } else {
        const url = resolveIdentity(item, context);
        if (url) (isId ? ids : urls).push(url);
      }
    }
  }
  return urls.concat(ids);
}

function eventDistinctKey(node: Json, url: URL | undefined): string {
  if (url) return `${url.origin.toLowerCase()}${url.pathname.replace(/\/+$/, "") || "/"}${url.hash}`;
  return `${typeof node.name === "string" ? node.name.trim() : ""}|${typeof node.startDate === "string" ? node.startDate.trim() : ""}`;
}

export type JsonLdAnalysis =
  | { kind: "event"; node: Json; blocks: unknown[]; baseUrl: string | undefined }
  | { kind: "multi_event" }
  | { kind: "none" };

/**
 * Analyze JSON-LD blocks on a generic event page:
 * - Rejects multi-event pages and ItemList event listings unless exactly one standalone
 *   Event matches the page URL / canonical URL / @id.
 */
export function analyzeJsonLdEvents(html: string, pageUrl: string): JsonLdAnalysis {
  const standalone: JsonLdNode[] = [];
  const itemListEvents: Json[] = [];
  const { blocks, baseHref } = parseJsonLdPage(html);
  const baseUrl = htmlBaseUrl(baseHref, pageUrl);
  collectNodes(blocks, standalone, itemListEvents, { terms: new Map(), base: baseUrl });

  const distinct = new Map<string, { node: Json; identities: URL[] }>();
  for (const entry of standalone) {
    if (!hasSchemaType(entry, EVENT_TYPES)) continue;
    const { node } = entry;
    const identities = eventIdentities(entry);
    const key = eventDistinctKey(node, identities[0]);
    if (!distinct.has(key)) distinct.set(key, { node, identities });
  }
  const events = [...distinct.values()];

  if (events.length === 0) {
    return itemListEvents.length > 0 ? { kind: "multi_event" } : { kind: "none" };
  }
  if (events.length === 1) {
    return { kind: "event", blocks, baseUrl, node: events[0].node };
  }
  const targets = extractPageIdentityUrls(html, pageUrl);
  const matches = events.filter(({ identities }) => identities.some((url) => {
    const norm = normalizePathUrl(url.href, pageUrl);
    return norm && targets.has(norm);
  }));
  if (matches.length === 1) {
    return { kind: "event", blocks, baseUrl, node: matches[0].node };
  }
  return { kind: "multi_event" };
}
