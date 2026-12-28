import { parse, html as htmlSpec } from "parse5";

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

// Retain local definitions without rewriting the nodes used for fact mapping.
type Term = { iri: string; isId: boolean; prefix: boolean };
type LocalContext = { documentBase: string; base: string | null; vocab?: string; terms: Map<string, Term> };
const nodeContexts = new WeakMap<Json, LocalContext>();

function initialContext(documentBase: string): LocalContext {
  return { documentBase, base: documentBase, terms: new Map() };
}

function expandCompactIri(key: string, terms: Map<string, Term>): string {
  const colon = key.indexOf(":");
  if (colon < 1 || key.startsWith("//", colon + 1)) return key;
  const prefix = terms.get(key.slice(0, colon));
  return prefix?.prefix ? prefix.iri + key.slice(colon + 1) : key;
}

function localContext(value: unknown, inherited: LocalContext): LocalContext {
  if (Array.isArray(value)) return value.reduce((ctx, item) => localContext(item, ctx), inherited);
  if (value === null) return initialContext(inherited.documentBase);
  if (typeof value !== "object") return inherited; // Remote contexts are not fetched.
  const context = value as Json;
  const base = context["@base"];
  const keys = Object.keys(context).filter((key) => !key.startsWith("@"));
  const terms = keys.length ? new Map(inherited.terms) : inherited.terms;
  const result = { ...inherited, terms };
  if (base === null) result.base = null;
  if (typeof base === "string") result.base = URL.parse(base, inherited.base ?? inherited.documentBase)?.href ?? inherited.base;

  // Collect prefixes before expanding aliases, regardless of definition order.
  for (const key of keys) {
    const definition = context[key];
    const options = definition && typeof definition === "object" ? definition as Json : undefined;
    const id = typeof definition === "string" ? definition : options?.["@id"];
    if (definition === null || id === null) {
      terms.delete(key);
      continue;
    }
    const iri = typeof id === "string" ? id : key;
    terms.set(key, {
      iri, isId: options?.["@type"] === "@id",
      prefix: options?.["@prefix"] === true || (options?.["@prefix"] !== false && /[/#:]$/.test(iri)),
    });
  }
  const vocab = context["@vocab"];
  if (vocab === null) result.vocab = undefined;
  if (typeof vocab === "string") result.vocab = expandCompactIri(vocab, terms);
  // Resolve chains once, consuming local definitions so cycles terminate.
  const pending = new Set(keys);
  for (const key of pending) {
    const aliases: Term[] = [];
    let name = key;
    let iri = "";
    while (pending.delete(name)) {
      const term = terms.get(name);
      if (!term) break;
      aliases.push(term);
      if (term.iri.includes(":")) {
        iri = expandCompactIri(term.iri, terms);
        break;
      }
      if (term.iri === name || !terms.has(term.iri)) {
        iri = (result.vocab ?? "") + term.iri;
        break;
      }
      name = term.iri;
      if (!pending.has(name)) iri = terms.get(name)!.iri;
    }
    for (const alias of aliases) alias.iri = iri;
  }
  return result;
}

function schemaProperties(node: Json, property: "url" | "mainEntity"): [unknown, boolean][] {
  const terms = nodeContexts.get(node)?.terms;
  const values: [unknown, boolean][] = [];
  // Keep the established selection order when equivalent keys coexist.
  const keys = [property, `http://schema.org/${property}`, `https://schema.org/${property}`];
  for (const key of keys) {
    if (Object.hasOwn(node, key)) values.push([node[key], terms?.get(key)?.isId ?? false]);
  }
  if (terms?.size) {
    for (const key of Object.keys(node)) {
      if (keys.includes(key)) continue;
      const term = terms.get(key);
      const iri = term?.iri ?? expandCompactIri(key, terms);
      if (iri === keys[1] || iri === keys[2]) values.push([node[key], term?.isId ?? false]);
    }
  }
  return values;
}

export function jsonLdEventIdentities(node: Json): [raw: unknown, isId: boolean][] {
  const identities = schemaProperties(node, "url");
  if (Object.hasOwn(node, "@id")) identities.push([node["@id"], true]);
  return identities;
}

// Plain URL values use the HTML base. Only IRI references honor JSON-LD @base.
export function resolveJsonLdUrl(raw: string, node: Json, documentUrl: string, isId: boolean): string | undefined {
  const context = nodeContexts.get(node);
  const base = isId ? context?.base : context?.documentBase;
  return (base === null ? URL.parse(raw) : URL.parse(raw, base ?? documentUrl))?.href;
}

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

// Use tree order so inert markup in comments, scripts and templates cannot set the base.
function htmlDocumentBase(html: string, pageUrl: string): string {
  if (!/<base\b/i.test(html)) return pageUrl;
  const pending = parse(html).childNodes.reverse();
  while (pending.length) {
    const node = pending.pop()!;
    if (!("tagName" in node)) continue;
    if (node.tagName === "base" && node.namespaceURI === htmlSpec.NS.HTML) {
      const href = node.attrs.find((attr) => attr.name === "href");
      if (href) {
        const base = URL.parse(href.value, pageUrl);
        return base && !["data:", "javascript:"].includes(base.protocol) ? base.href : pageUrl;
      }
    }
    for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]);
  }
  return pageUrl;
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

function eventDistinctKey(node: Json, pageUrl: string): string {
  for (const [raw, isId] of jsonLdEventIdentities(node)) {
    if (typeof raw === "string" && (isId || raw.trim())) {
      try {
        const u = new URL(resolveJsonLdUrl(raw.trim(), node, pageUrl, isId) ?? raw.trim());
        return `${u.origin.toLowerCase()}${u.pathname.replace(/\/+$/, "") || "/"}${u.hash}`;
      } catch {
        return raw.trim();
      }
    }
  }
  return `${typeof node.name === "string" ? node.name.trim() : ""}|${typeof node.startDate === "string" ? node.startDate.trim() : ""}`;
}

// A shared ticket URL is not enough to merge different entities. Keep copies
// without an ID together with a single identified event, as before.
function splitDistinctIds(group: Json[], pageUrl: string): Json[][] {
  if (group.length === 1) return [group];
  const byId = new Map<string | undefined, Json[]>();
  for (const node of group) {
    const id = resolvedId(node, pageUrl);
    const entries = byId.get(id) ?? [];
    entries.push(node);
    byId.set(id, entries);
  }
  const identified = byId.size - Number(byId.has(undefined));
  return identified > 1 ? [...byId.values()] : [group];
}

function nodeMatchesTargets(node: Json, pageUrl: string, targets: Set<string>): boolean {
  for (const [raw, isId] of jsonLdEventIdentities(node)) {
    if (typeof raw !== "string" || (!isId && !raw.trim())) continue;
    const resolved = resolveJsonLdUrl(raw.trim(), node, pageUrl, isId);
    const norm = resolved ? normalizePathUrl(resolved, pageUrl) : undefined;
    if (norm && targets.has(norm)) return true;
  }
  return false;
}

// Entity identity keeps fragments and queries, and can be a non-HTTP IRI such as a URN.
function resolvedId(node: Json, pageUrl: string): string | undefined {
  const id = node["@id"];
  if (typeof id !== "string") return undefined;
  return resolveJsonLdUrl(id.trim(), node, pageUrl, true);
}

// An entity's type and properties may be spread across separate declarations.
function linkedDeclarations(nodes: Json[], byId: Map<string, Json[]>, pageUrl: string, type?: RegExp): Json[] {
  const declarations: Json[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    const id = resolvedId(node, pageUrl);
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    const group = id ? byId.get(id) ?? [node] : [node];
    if (!type || group.some((entry) => hasSchemaType(entry, type))) {
      for (const entry of group) declarations.push(entry);
    }
  }
  return declarations;
}

// A primary event can rule out a preview without being eligible to supply facts.
function primaryEventDeclarations(nodes: Json[], byId: Map<string, Json[]>, pageUrl: string): Json[] {
  const pages = linkedDeclarations(nodes, byId, pageUrl, /(^|:)WebPage$/);
  const pending: unknown[] = [];
  for (const page of pages) {
    for (const [value] of schemaProperties(page, "mainEntity")) pending.push(value);
  }
  const entities: Json[] = [];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === "object") pending.push(item);
      }
      continue;
    }
    const node = value as Json;
    pending.push(node["@list"], node["@set"]);
    entities.push(node);
  }
  return linkedDeclarations(entities, byId, pageUrl, EVENT_TYPES);
}

export type JsonLdAnalysis =
  | { kind: "event"; node: Json; declarations: Json[]; primaryDeclarations: Json[] }
  | { kind: "multi_event" }
  | { kind: "none"; declarations: Json[] };

/**
 * Analyze JSON-LD blocks on a generic event page:
 * - Rejects multi-event pages and ItemList event listings unless exactly one standalone
 *   Event matches the page URL / canonical URL / @id.
 */
export function analyzeJsonLdEvents(html: string, pageUrl: string, requestedUrl = pageUrl): JsonLdAnalysis {
  const standalone: Json[] = [];
  const itemListEvents: Json[] = [];
  const byResolvedId = new Map<string, Json[]>();
  const blocks = parseJsonLdBlocks(html);
  for (const block of blocks) collectNodes(block, standalone, itemListEvents);
  // Index every declaration separately from selection, including nested entities.
  const initial = initialContext(htmlDocumentBase(html, pageUrl));
  const pending: { value: unknown; context: LocalContext }[] = blocks.map((value) => ({ value, context: initial }));
  while (pending.length) {
    const { value, context } = pending.pop()!;
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === "object") pending.push({ value: item, context });
      }
      continue;
    }
    const node = value as Json;
    const effective = localContext(node["@context"], context);
    nodeContexts.set(node, effective);
    const id = resolvedId(node, pageUrl);
    if (id) {
      const entries = byResolvedId.get(id) ?? [];
      entries.push(node);
      byResolvedId.set(id, entries);
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== "@context") pending.push({ value: child, context: effective });
    }
  }

  const distinct = new Map<string, Json[]>();
  for (const node of standalone) {
    if (!hasSchemaType(node, EVENT_TYPES)) continue;
    const key = eventDistinctKey(node, pageUrl);
    const group = distinct.get(key) ?? [];
    group.push(node);
    distinct.set(key, group);
  }
  const events = [...distinct.values()].flatMap((group) => splitDistinctIds(group, pageUrl));

  if (events.length === 0) {
    if (itemListEvents.length > 0) return { kind: "multi_event" };
    return { kind: "none", declarations: primaryEventDeclarations(standalone, byResolvedId, pageUrl) };
  }
  let selected = events[0];
  if (events.length > 1) {
    const requestedTarget = normalizePathUrl(requestedUrl, pageUrl);
    // Only a redirect to a different page gives the original request priority.
    let matches: Json[][] = [];
    if (requestedTarget && requestedTarget !== normalizePathUrl(pageUrl, pageUrl)) {
      const requestedTargets = new Set([requestedTarget]);
      matches = events.filter(([node]) => nodeMatchesTargets(node, pageUrl, requestedTargets));
    }
    if (matches.length === 0) {
      const targets = extractPageIdentityUrls(html, pageUrl, initial.documentBase);
      matches = events.filter(([node]) => nodeMatchesTargets(node, pageUrl, targets));
    }
    if (matches.length !== 1) return { kind: "multi_event" };
    selected = matches[0];
  }

  // URL-based deduplication can split declarations of the same JSON-LD entity.
  // Include those declarations for validation without changing which node supplies facts.
  const declarations = linkedDeclarations(selected, byResolvedId, pageUrl);
  return { kind: "event", node: selected[0], declarations, primaryDeclarations: primaryEventDeclarations(standalone, byResolvedId, pageUrl) };
}
