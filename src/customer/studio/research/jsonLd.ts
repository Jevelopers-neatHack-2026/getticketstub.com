import { parse } from "parse5";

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

function htmlDocumentBase(html: string, pageUrl: string): string {
  if (!/<base\b/i.test(html)) return pageUrl;
  // Walk in document order, excluding inert template contents.
  const pending = parse(html).childNodes.slice().reverse();
  while (pending.length) {
    const node = pending.pop()!;
    if (!("tagName" in node)) continue;
    if (node.tagName === "base" && node.namespaceURI === "http://www.w3.org/1999/xhtml") {
      const href = node.attrs.find((attr) => attr.name === "href");
      if (href) {
        const url = URL.parse(href.value, pageUrl);
        return url && !["data:", "javascript:"].includes(url.protocol) ? url.href : pageUrl;
      }
    }
    for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]);
  }
  return pageUrl;
}

/** Resolve local contexts in order without fetching remote contexts. */
export function jsonLdBase(context: unknown, inherited: string | undefined, documentBase: string): string | undefined {
  let base = inherited;
  for (const entry of Array.isArray(context) ? context : [context]) {
    if (entry === null) {
      base = documentBase;
    } else if (typeof entry === "object") {
      const raw = (entry as Json)["@base"];
      if (raw === null) base = undefined;
      else if (typeof raw === "string") base = URL.parse(raw, base)?.href ?? base;
    }
  }
  return base;
}

type Terms = Map<string, { id: string; prefix: boolean }>;
type Description = { node: Json; base: string | undefined; terms: Terms };

function expandCompactId(raw: string, terms: Terms): string {
  const colon = raw.indexOf(":");
  if (colon < 1 || raw.startsWith("_:") || raw.startsWith("//", colon + 1)) return raw;
  const term = terms.get(raw.slice(0, colon));
  return term?.prefix ? term.id + raw.slice(colon + 1) : raw;
}

function jsonLdTerms(context: unknown, inherited: Terms): Terms {
  if (context === undefined) return inherited;
  const terms = new Map(inherited);
  for (const entry of Array.isArray(context) ? context : [context]) {
    if (entry === null) {
      terms.clear();
      continue;
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const keys = Object.keys(entry).filter((key) => !key.startsWith("@"));
    for (const key of keys) {
      const value = entry[key];
      const definition = value && typeof value === "object" ? value as Json : undefined;
      const id = typeof value === "string" ? value : definition?.["@id"];
      if (typeof id !== "string") {
        terms.delete(key);
        continue;
      }
      const explicit = definition?.["@prefix"];
      const prefix = typeof explicit === "boolean" ? explicit : /[:/?#@[\]]$/.test(id);
      terms.set(key, { id, prefix });
    }
    // A term can refer to a prefix declared later in the same context.
    for (const key of keys) {
      const term = terms.get(key);
      if (term) term.id = expandCompactId(term.id, terms);
    }
  }
  return terms;
}

function propertyName(key: string, terms: Terms): string {
  return terms.get(key)?.id ?? expandCompactId(key, terms);
}

function descriptionId(parts: Description[]): { id: string | undefined } | undefined {
  for (const { node, terms, base } of parts) {
    for (const [key, value] of Object.entries(node)) {
      if (typeof value !== "string" || propertyName(key, terms) !== "@id") continue;
      const raw = expandCompactId(value.trim(), terms);
      // Keep fragments and queries. Blank labels never resolve against a URL.
      return { id: raw.startsWith("_:") ? raw : URL.parse(raw, base)?.href };
    }
  }
}

// @nest groups properties of the same subject. Keep their contexts local and
// leave ordinary child nodes (such as offers) for separate indexing.
function descriptionParts(node: Json, inherited: string | undefined, documentBase: string, terms: Terms): Description[] {
  const parts = [{ node, base: jsonLdBase(node["@context"], inherited, documentBase), terms: jsonLdTerms(node["@context"], terms) }];
  for (const part of parts) {
    const nest = part.node["@nest"];
    if (!nest) continue;
    for (const value of Array.isArray(nest) ? nest : [nest]) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const child = value as Json;
      parts.push({ node: child, base: jsonLdBase(child["@context"], part.base, documentBase), terms: jsonLdTerms(child["@context"], part.terms) });
    }
  }
  return parts;
}

// Index descriptions independently of standalone Event selection. Nested objects
// can supply URLs for the same subject without being candidates themselves.
function indexDescriptions(blocks: unknown[], documentBase: string) {
  type Graph = Map<string, Description[]>;
  type Entry = { value: unknown; base: string | undefined; terms: Terms; graph: Graph; root: boolean };
  const defaultGraph: Graph = new Map();
  const namedGraphs = new Map<string, Graph>();
  const descriptions = new Map<Json, { parts: Description[]; subject: Description[] }>();
  const pending: Entry[] = blocks.map((value) => ({ value, base: documentBase, terms: new Map(), graph: defaultGraph, root: true }));
  while (pending.length) {
    const entry = pending.pop()!;
    const { value, graph } = entry;
    if (Array.isArray(value)) {
      for (const item of value) pending.push({ ...entry, value: item });
      continue;
    }
    if (!value || typeof value !== "object") continue;
    const node = value as Json;
    const parts = descriptionParts(node, entry.base, documentBase, entry.terms);
    const identifier = descriptionId(parts);
    const id = identifier?.id;
    const subject = id ? graph.get(id) ?? [] : parts;
    if (id) {
      for (const part of parts) subject.push(part);
      graph.set(id, subject);
    }
    descriptions.set(node, { parts, subject });
    for (const { node: part, base, terms } of parts) {
      for (const [key, child] of Object.entries(part)) {
        if (!child || typeof child !== "object" || key === "@context" || key === "@value" || key === "@nest") continue;
        let childGraph = graph;
        if (key === "@graph") {
          if (id) {
            childGraph = namedGraphs.get(id) ?? new Map();
            namedGraphs.set(id, childGraph);
          } else if (!entry.root || identifier) {
            childGraph = new Map();
          }
        }
        pending.push({ value: child, base, terms, graph: childGraph, root: false });
      }
    }
  }
  return descriptions;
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

function parseJsonLdBlocks(html: string): unknown[] {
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

function normalizePathUrl(raw: string, base: string | undefined): string | undefined {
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

type IdentityReference = { raw: string; base: string | undefined; direct: boolean };

// Generic callers use only scalar url then @id, both for grouping and page matching.
function* pageReferences(node: Json, base: string): Iterable<IdentityReference> {
  for (const value of [node.url, node["@id"]]) {
    if (typeof value === "string" && value.trim()) yield { raw: value.trim(), base, direct: true };
  }
}

// Keep scalar URLs ahead of IDs and collections for performance deduplication.
export function* jsonLdIdentityReferences(parts: Description[], documentBase: string): Iterable<IdentityReference> {
  type Pending = Pick<Description, "base" | "terms"> & { value: unknown; literal?: boolean };
  const pending: Pending[] = [];
  const ids: Pending[] = [];
  for (const { node, base, terms } of parts) {
    if ("url" in node) pending.push({ value: node.url, base, terms });
  }
  for (const { node, base, terms } of parts) {
    for (const [key, value] of Object.entries(node)) {
      if (key === "url") continue;
      const property = propertyName(key, terms);
      if (/^https?:\/\/schema\.org\/url$/.test(property)) pending.push({ value, base, terms });
      if (property === "@id") ids.push({ value, base, terms });
    }
  }
  for (const id of ids) pending.push(id);
  const directCount = pending.length;
  for (const [index, { value, base, terms, literal }] of pending.entries()) {
    if (typeof value === "string") {
      const raw = literal ? value.trim() : expandCompactId(value.trim(), terms);
      // An empty reference identifies the active base unless it was cleared.
      if (raw || base) yield { raw, base, direct: index < directCount };
      continue;
    }
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const item of value) pending.push({ value: item, base, terms, literal });
      continue;
    }
    for (const part of descriptionParts(value as Json, base, documentBase, terms)) {
      for (const [key, child] of Object.entries(part.node)) {
        const property = propertyName(key, part.terms);
        if (["@set", "@list", "@id", "@value"].includes(property)) {
          pending.push({ value: child, base: part.base, terms: part.terms, literal: property === "@value" });
        }
      }
    }
  }
}

function eventDistinctKey(node: Json, references: Iterable<IdentityReference>): string {
  // Preserve scalar URL/ID precedence. Otherwise compare the complete set
  // of resolved values so array and @set order cannot split a performance.
  const identities = new Set<string>();
  for (const { raw, base, direct } of references) {
    const u = URL.parse(raw, base);
    identities.add(u ? `${u.origin.toLowerCase()}${u.pathname.replace(/\/+$/, "") || "/"}${u.hash}` : raw);
    if (direct) break;
  }
  // A page URL can represent several performances, so it is not sufficient
  // identity on its own. Keep missing details distinct rather than guessing.
  return JSON.stringify([
    [...identities].sort(),
    typeof node.name === "string" ? node.name.trim() : "",
    typeof node.startDate === "string" ? node.startDate.trim() : "",
  ]);
}

function nodeMatchesTargets(references: Iterable<IdentityReference>, targets: Set<string>): boolean {
  for (const { raw, base } of references) {
    const norm = normalizePathUrl(raw, base);
    if (norm && targets.has(norm)) return true;
  }
  return false;
}

type EventBases = {
  documentBase: string;
  copies: Description[];
};

export type JsonLdAnalysis<T = Partial<EventBases>> =
  | ({ kind: "event"; node: Json } & T)
  | { kind: "multi_event" }
  | { kind: "none" };

/**
 * Analyze JSON-LD blocks on a generic event page:
 * - Rejects multi-event pages and ItemList event listings unless exactly one standalone
 *   Event matches the page URL / canonical URL / @id.
 */
export function analyzeJsonLdEvents(html: string, pageUrl: string, options: { resolveLocalBases: true; requestedUrl?: string }): JsonLdAnalysis<EventBases>;
export function analyzeJsonLdEvents(html: string, pageUrl: string, options?: { resolveLocalBases: boolean; requestedUrl?: string }): JsonLdAnalysis;
export function analyzeJsonLdEvents(
  html: string,
  pageUrl: string,
  options?: { resolveLocalBases: boolean; requestedUrl?: string },
): JsonLdAnalysis {
  const standalone: Json[] = [];
  const itemListEvents: Json[] = [];
  const documentBase = options?.resolveLocalBases ? htmlDocumentBase(html, pageUrl) : pageUrl;
  const blocks = parseJsonLdBlocks(html);
  for (const block of blocks) collectNodes(block, standalone, itemListEvents);
  const descriptions = options?.resolveLocalBases ? indexDescriptions(blocks, documentBase) : undefined;
  const referencesFor = (node: Json) => descriptions
    ? jsonLdIdentityReferences(descriptions.get(node)!.parts, documentBase)
    : pageReferences(node, pageUrl);
  const selected = (group: Json[]): JsonLdAnalysis => {
    const node = group[0];
    if (!descriptions) return { kind: "event", node };
    const subjects = new Set(group.map((copy) => descriptions.get(copy)!.subject));
    return { kind: "event", node, documentBase, copies: [...subjects].flat() };
  };

  // A performance can have several descriptions with different first URLs.
  // Join both matching identity keys and matching graph subjects transitively.
  const nodes = standalone.filter((node) => hasSchemaType(node, EVENT_TYPES));
  const parent = nodes.map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i];
    return i;
  };
  const join = (a: number, b: number) => { parent[root(b)] = root(a); };
  const keys = new Map<string, number>();
  const subjects = new Map<Description[], Map<string, number>>();
  nodes.forEach((node, i) => {
    const key = eventDistinctKey(node, referencesFor(node));
    const previous = keys.get(key);
    if (previous !== undefined) join(previous, i);
    else keys.set(key, i);
    if (descriptions && typeof node.name === "string" && node.name.trim() &&
        typeof node.startDate === "string" && node.startDate.trim()) {
      const subject = descriptions.get(node)!.subject;
      const performances = subjects.get(subject) ?? new Map<string, number>();
      const details = JSON.stringify([
        typeof node.name === "string" ? node.name.trim() : "",
        typeof node.startDate === "string" ? node.startDate.trim() : "",
      ]);
      const sameSubject = performances.get(details);
      if (sameSubject !== undefined) join(sameSubject, i);
      else performances.set(details, i);
      subjects.set(subject, performances);
    }
  });
  const groups = new Map<number, Json[]>();
  nodes.forEach((node, i) => {
    const key = root(i);
    const group = groups.get(key);
    if (!group) groups.set(key, [node]);
    else if (descriptions) group.push(node);
  });
  const events = [...groups.values()];

  if (events.length === 0) {
    return itemListEvents.length > 0 ? { kind: "multi_event" } : { kind: "none" };
  }
  if (events.length === 1) {
    return selected(events[0]);
  }
  const targets = extractPageIdentityUrls(html, pageUrl, documentBase);
  if (options?.requestedUrl) {
    const requested = normalizePathUrl(options.requestedUrl, pageUrl);
    if (requested) targets.add(requested);
  }
  // Several performances can share a subject. Resolve its descriptions once
  // while counting each distinct performance that points to the page.
  const subjectMatches = new Map<Description[], boolean>();
  const matches = events.filter((group) => group.some((node) => {
    if (!descriptions) return nodeMatchesTargets(referencesFor(node), targets);
    const { subject } = descriptions.get(node)!;
    const cached = subjectMatches.get(subject);
    if (cached !== undefined) return cached;
    const match = nodeMatchesTargets(jsonLdIdentityReferences(subject, documentBase), targets);
    subjectMatches.set(subject, match);
    return match;
  }));
  if (matches.length === 1) {
    return selected(matches[0]);
  }
  return { kind: "multi_event" };
}
