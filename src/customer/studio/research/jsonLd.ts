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

function hasSchemaType(node: Json, pattern: RegExp): boolean {
  const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
  return types.some((t) => typeof t === "string" && pattern.test(t.replace(/^https?:\/\/schema\.org\//, "")));
}

function collectNodes(value: unknown, out: Json[], itemListOut?: Json[]): void {
  if (Array.isArray(value)) {
    value.forEach((item) => collectNodes(item, out, itemListOut));
    return;
  }
  if (!value || typeof value !== "object") return;
  const node = value as Json;
  if (itemListOut && hasSchemaType(node, ITEM_LIST_TYPE)) {
    collectItemListEvents(node.itemListElement, itemListOut);
    return;
  }
  out.push(node);
  if (node["@graph"]) collectNodes(node["@graph"], out, itemListOut);
  if (node.subEvent) collectNodes(node.subEvent, out, itemListOut);
}

function collectItemListEvents(value: unknown, out: Json[]): void {
  if (Array.isArray(value)) {
    value.forEach((entry) => collectItemListEvents(entry, out));
    return;
  }
  if (!value || typeof value !== "object") return;
  const obj = value as Json;
  if (hasSchemaType(obj, EVENT_TYPES)) {
    out.push(obj);
    return;
  }
  if (obj.item && typeof obj.item === "object") {
    collectItemListEvents(obj.item, out);
  }
}

export function parseJsonLdBlocks(html: string): unknown[] {
  const blocks: unknown[] = [];
  // Comments cannot contribute live page evidence. Consume each attribute as a
  // whole so a string such as data-note="type=..." cannot masquerade as MIME.
  const activeHtml = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  for (const match of activeHtml.matchAll(/<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script\s*>/gi)) {
    let type: string | undefined;
    for (const attribute of match[1].matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
      if (attribute[1].toLowerCase() === "type") {
        type = attribute[2] ?? attribute[3] ?? attribute[4] ?? "";
        break;
      }
    }
    if (type === undefined || decodeHtmlEntities(type).toLowerCase() !== "application/ld+json") continue;
    try {
      blocks.push(JSON.parse(match[2].trim()));
    } catch {
      /* skip malformed blocks */
    }
  }
  return blocks;
}

/** Entity-encoded MIME attributes occur on TICKETINO and are valid HTML. */
export function findJsonLdEvents(html: string): Json[] {
  const nodes: Json[] = [];
  for (const block of parseJsonLdBlocks(html)) collectNodes(block, nodes);
  return nodes.filter((node) => hasSchemaType(node, EVENT_TYPES));
}

/** Index all JSON-LD nodes carrying `@id` so cross-referenced `@graph` entities (e.g. Organizer) can be resolved. */
export function findJsonLdById(html: string): Map<string, Json> {
  const nodes: Json[] = [];
  for (const block of parseJsonLdBlocks(html)) collectNodes(block, nodes);
  const byId = new Map<string, Json>();
  for (const node of nodes) {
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

function extractPageIdentityUrls(html: string, pageUrl: string, documentBase: string): Set<string> {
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
      const norm = normalizePathUrl(decodeHtmlEntities(m[1]), documentBase);
      if (norm) targets.add(norm);
    }
  }
  return targets;
}

function rawEventIdentity(node: Json, pageUrl: string): string {
  for (const raw of [node.url, node["@id"]]) {
    if (typeof raw === "string" && raw.trim()) {
      try {
        const u = new URL(raw.trim(), pageUrl);
        return `${u.origin.toLowerCase()}${u.pathname.replace(/\/+$/, "") || "/"}${u.hash}`;
      } catch {
        return raw.trim();
      }
    }
  }
  return "";
}

function eventDistinctKey(node: Json, identity: string | string[] | null): string {
  // A page URL can represent several performances, so it is not sufficient
  // identity on its own. Keep missing details distinct rather than guessing.
  return JSON.stringify([
    identity,
    typeof node.name === "string" ? node.name.trim() : "",
    typeof node.startDate === "string" ? node.startDate.trim() : "",
  ]);
}

function nodeMatchesTargets(node: Json, pageUrl: string, targets: Set<string>): boolean {
  for (const raw of [node.url, node["@id"]]) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const norm = normalizePathUrl(raw.trim(), pageUrl);
    if (norm && targets.has(norm)) return true;
  }
  return false;
}

export type JsonLdAnalysis =
  | { kind: "event"; node: Json }
  | { kind: "multi_event" }
  | { kind: "none" };

interface EventIdentity {
  subject?: string;
  urls: ReadonlySet<string>;
}

interface JsonLdEventOptions {
  blocks?: unknown[];
  documentBase?: string;
  identify?: (node: Json) => EventIdentity | undefined;
  matchesRequested?: (url: string) => boolean;
}

/**
 * Select a standalone Event after deduplication. On pages with several events,
 * a unique requested identity takes priority over a unique page URL match.
 */
export function analyzeJsonLdEvents(html: string, pageUrl: string, options: JsonLdEventOptions = {}): JsonLdAnalysis {
  const { blocks = parseJsonLdBlocks(html), documentBase = pageUrl, identify, matchesRequested } = options;
  const standalone: Json[] = [];
  const itemListEvents: Json[] = [];
  for (const block of blocks) collectNodes(block, standalone, itemListEvents);

  const distinct = new Map<string, { node: Json; identity?: EventIdentity }>();
  for (const node of standalone) {
    if (!hasSchemaType(node, EVENT_TYPES)) continue;
    const identity = identify?.(node);
    // Descriptions with the same resolved subject share URL evidence. For
    // anonymous events, keep all resolved URLs in the key.
    const identityKey = identity ? identity.subject ?? [...identity.urls].sort() : null;
    const key = eventDistinctKey(node, identify ? identityKey : rawEventIdentity(node, pageUrl));
    if (!distinct.has(key)) distinct.set(key, { node, identity });
  }
  const events = [...distinct.values()];

  if (events.length === 0) {
    return itemListEvents.length > 0 ? { kind: "multi_event" } : { kind: "none" };
  }
  if (events.length === 1) {
    return { kind: "event", node: events[0].node };
  }
  function matchResolvedEvents(matchesUrl: (url: string) => boolean) {
    const byUrls = new Map<ReadonlySet<string>, boolean>();
    return events.filter(({ identity }) => {
      if (!identity) return false;
      const cached = byUrls.get(identity.urls);
      if (cached !== undefined) return cached;
      const matches = [...identity.urls].some(matchesUrl);
      byUrls.set(identity.urls, matches);
      return matches;
    });
  }
  if (matchesRequested) {
    const matches = matchResolvedEvents(matchesRequested);
    if (matches.length === 1) return { kind: "event", node: matches[0].node };
    if (matches.length > 1) return { kind: "multi_event" };
  }
  const targets = extractPageIdentityUrls(html, pageUrl, documentBase);
  const matches = identify
    ? matchResolvedEvents((url) => targets.has(normalizePathUrl(url, pageUrl) ?? ""))
    : events.filter(({ node }) => nodeMatchesTargets(node, pageUrl, targets));
  if (matches.length === 1) return { kind: "event", node: matches[0].node };
  return { kind: "multi_event" };
}
