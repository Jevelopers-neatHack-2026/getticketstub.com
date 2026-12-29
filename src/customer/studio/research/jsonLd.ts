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
type Term = { iri: string; isId: boolean; prefix: boolean; container?: unknown; scopedContext?: unknown };
type LocalContext = {
  documentBase: string;
  base: string | null;
  vocab?: string;
  parent?: LocalContext;
  previous?: LocalContext;
  terms: Map<string, Term | null>;
};
const nodeContexts = new WeakMap<Json, LocalContext>();
const typeContexts = new WeakMap<Json, LocalContext>();

function initialContext(documentBase: string): LocalContext {
  return { documentBase, base: documentBase, terms: new Map() };
}

// A null entry masks an inherited definition, including the short-key default.
function lookupTerm(context: LocalContext | undefined, key: string): Term | null | undefined {
  for (let scope = context; scope; scope = scope.parent) {
    const term = scope.terms.get(key);
    if (term !== undefined) return term;
  }
}

function expandCompactIri(key: string, context: LocalContext): string {
  const colon = key.indexOf(":");
  if (colon < 1 || key.startsWith("//", colon + 1)) return key;
  const prefix = lookupTerm(context, key.slice(0, colon));
  return prefix?.prefix ? prefix.iri + key.slice(colon + 1) : key;
}

function expandVocabIri(key: string, context: LocalContext | undefined): string {
  if (!context) return key;
  return key.includes(":") ? expandCompactIri(key, context) : (context.vocab ?? "") + key;
}

function localContext(value: unknown, inherited: LocalContext, propagate = true): LocalContext {
  // A node owns one layer, even for a sequence of local contexts. Children
  // share that layer and never mutate or copy their parent's definitions.
  if (value === undefined) return inherited;
  let result = inherited;
  const items = Array.isArray(value) ? value : [value];
  const propagation = items[0]?.["@propagate"];
  if (typeof propagation === "boolean") propagate = propagation;
  for (const item of items) {
    if (item === null) {
      result = initialContext(inherited.documentBase);
      continue;
    }
    if (typeof item !== "object" || Array.isArray(item)) continue; // No remote contexts.
    if (result === inherited) result = { ...inherited, parent: inherited, terms: new Map() };
    applyContext(item as Json, result);
  }
  if (!propagate && result !== inherited) result.previous = inherited.previous ?? inherited;
  return result;
}

function applyContext(context: Json, result: LocalContext): void {
  const base = context["@base"];
  const keys = Object.keys(context).filter((key) => !key.startsWith("@"));
  const { terms } = result;
  if (base === null) result.base = null;
  if (typeof base === "string") result.base = URL.parse(base, result.base ?? result.documentBase)?.href ?? result.base;

  // Collect prefixes before expanding aliases, regardless of definition order.
  for (const key of keys) {
    const definition = context[key];
    const options = definition && typeof definition === "object" ? definition as Json : undefined;
    const id = typeof definition === "string" ? definition : options?.["@id"];
    if (definition === null || id === null) {
      terms.set(key, null);
      continue;
    }
    const iri = typeof id === "string" ? id : key;
    terms.set(key, {
      iri, isId: options?.["@type"] === "@id", container: options?.["@container"], scopedContext: options?.["@context"],
      prefix: options?.["@prefix"] === true || (options?.["@prefix"] !== false && /[/#:]$/.test(iri)),
    });
  }
  const vocab = context["@vocab"];
  if (vocab === null) result.vocab = undefined;
  if (typeof vocab === "string") {
    result.vocab = vocab.includes(":") ? expandCompactIri(vocab, result)
      : result.vocab !== undefined ? result.vocab + vocab
      : URL.parse(vocab, result.base ?? result.documentBase)?.href;
  }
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
      if (term.iri.startsWith("@") || term.iri.includes(":")) {
        iri = expandCompactIri(term.iri, result);
        break;
      }
      const target = lookupTerm(result, term.iri);
      if (term.iri === name || target === undefined) {
        iri = (result.vocab ?? "") + term.iri;
        break;
      }
      name = term.iri;
      if (!pending.has(name)) iri = target?.iri ?? "";
    }
    for (const alias of aliases) alias.iri = iri;
  }
}

// Index keys are labels. Their values have the context and coercion of the property.
function unwrapIndexMap(value: unknown, term: Term | null | undefined): unknown {
  const container = term?.container;
  if ((container === "@index" || (Array.isArray(container) && container.includes("@index"))) &&
      value && typeof value === "object" && !Array.isArray(value)) {
    return Object.values(value);
  }
  return value;
}

function schemaProperties(node: Json, property: "url" | "mainEntity" | "itemListElement" | "item" | "subEvent"): [unknown, boolean][] {
  const context = nodeContexts.get(node);
  const values: [unknown, boolean][] = [];
  // Keep the established selection order when equivalent keys coexist.
  const keys = [property, `http://schema.org/${property}`, `https://schema.org/${property}`];
  function collect(key: string) {
    const term = lookupTerm(context, key);
    if (term === null) return;
    const iri = term?.iri ?? expandVocabIri(key, context);
    if ((key === property && iri === property && context?.vocab === undefined) || iri === keys[1] || iri === keys[2]) {
      values.push([unwrapIndexMap(node[key], term), term?.isId ?? false]);
    }
  }
  for (const key of keys) {
    if (Object.hasOwn(node, key)) collect(key);
  }
  if (context && (context.parent || context.terms.size || context.vocab !== undefined)) {
    for (const key of Object.keys(node)) {
      if (!keys.includes(key)) collect(key);
    }
  }
  return values;
}

export function jsonLdKeywordValues(node: Json, keyword: string, context = nodeContexts.get(node)): unknown[] {
  const values = Object.hasOwn(node, keyword) ? [node[keyword]] : [];
  if (context && (context.parent || context.terms.size)) {
    for (const key of Object.keys(node)) {
      if (lookupTerm(context, key)?.iri === keyword) values.push(node[key]);
    }
  }
  return values;
}

// @nest groups supply properties of the enclosing node, each in its own context.
function* propertyGroups(node: Json): Generator<Json> {
  const nested: unknown[] = [node];
  while (nested.length) {
    const value = nested.pop();
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i--) nested.push(value[i]);
    } else if (value && typeof value === "object") {
      const owner = value as Json;
      yield owner;
      const groups = jsonLdKeywordValues(owner, "@nest");
      for (let i = groups.length - 1; i >= 0; i--) nested.push(groups[i]);
    }
  }
}

// Preserve property and array order for the distinct key. Each nested reference
// uses its own context, while list and set entries inherit the property's coercion.
export function* jsonLdEventIdentities(node: Json, pageUrl: string) {
  const pending: { value: unknown; owner: Json; isId: boolean }[] = [];
  for (const owner of propertyGroups(node)) {
    for (const [value, isId] of schemaProperties(owner, "url")) pending.push({ value, owner, isId });
    for (const value of jsonLdKeywordValues(owner, "@id")) pending.push({ value, owner, isId: true });
  }
  pending.reverse();
  while (pending.length) {
    const { value, owner, isId } = pending.pop()!;
    if (typeof value === "string") {
      const raw = value.trim();
      if (raw || isId) yield { raw, owner, isId, resolved: resolveJsonLdUrl(raw, owner, pageUrl, isId) };
    } else if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i--) pending.push({ value: value[i], owner, isId });
    } else if (value && typeof value === "object") {
      for (const object of [...propertyGroups(value as Json)].reverse()) {
        for (const key of ["@list", "@set", "@value", "@id"]) {
          const iri = key === "@id" || (key !== "@value" && isId);
          for (const child of jsonLdKeywordValues(object, key).reverse()) {
            pending.push({ value: child, owner: object, isId: iri });
          }
        }
      }
    }
  }
}

// Plain URL values use the HTML base. Only IRI references honor JSON-LD @base.
export function resolveJsonLdUrl(raw: string, node: Json, documentUrl: string, isId: boolean): string | undefined {
  const context = nodeContexts.get(node);
  const base = isId ? context?.base : context?.documentBase;
  const iri = isId && context ? expandCompactIri(raw, context) : raw;
  return (base === null ? URL.parse(iri) : URL.parse(iri, base ?? documentUrl))?.href;
}

const EVENT_TYPES =
  /(^|:)(Event|MusicEvent|SportsEvent|TheaterEvent|ComedyEvent|DanceEvent|Festival|ExhibitionEvent|SocialEvent|EducationEvent|BusinessEvent|FoodEvent|LiteraryEvent|ScreeningEvent|SaleEvent|ChildrensEvent|VisualArtsEvent|Hackathon|PublicationEvent)$/;
const ITEM_LIST_TYPE = /(^|:)ItemList$/;

function hasSchemaType(node: Json, pattern: RegExp): boolean {
  for (const group of propertyGroups(node)) {
    if (groupHasSchemaType(group, pattern)) return true;
  }
  return false;
}

function typeNames(node: Json, context?: LocalContext): string[] {
  return jsonLdKeywordValues(node, "@type", context).flat().filter((type) => typeof type === "string");
}

// Siblings with the same inherited context can share a term's definitions.
// Type scopes default to the current node, property scopes to its descendants.
const scopes = {
  type: new WeakMap<Term, WeakMap<LocalContext, LocalContext>>(),
  property: new WeakMap<Term, WeakMap<LocalContext, LocalContext>>(),
};

function scopedContext(context: LocalContext, term: Term | null | undefined, kind: keyof typeof scopes): LocalContext {
  if (term?.scopedContext === undefined) return context;
  let cache = scopes[kind].get(term);
  if (!cache) scopes[kind].set(term, cache = new WeakMap());
  let result = cache.get(context);
  if (!result) {
    result = localContext(term.scopedContext, context, kind === "property");
    cache.set(context, result);
  }
  return result;
}

// Resolve all type names in the original context, then apply their property
// definitions in lexical order, independent of the order in the @type array.
function applyTypeScopes(node: Json, context: LocalContext): LocalContext {
  let effective = context;
  for (const name of new Set(typeNames(node, context).sort())) {
    effective = scopedContext(effective, lookupTerm(context, name), "type");
  }
  if (effective !== context) typeContexts.set(node, context);
  return effective;
}

// A type scope stays with the node's properties, including value containers
// and references, but does not redefine the properties of a child entity.
function retainsTypeScope(node: Json, context: LocalContext): boolean {
  const keys = Object.keys(node);
  return keys.some((key) => {
    const keyword = lookupTerm(context, key)?.iri ?? key;
    return keyword === "@value" || keyword === "@list" || keyword === "@set" ||
      (keyword === "@id" && keys.length === 1);
  });
}

function groupHasSchemaType(node: Json, pattern: RegExp): boolean {
  const context = typeContexts.get(node) ?? nodeContexts.get(node);
  return typeNames(node, context).some((type) => {
    const term = lookupTerm(context, type);
    if (term === null) return false;
    const iri = term?.iri ?? expandVocabIri(type, context);
    return pattern.test(iri.replace(/^https?:\/\/schema\.org\//, ""));
  });
}

// Preserve declaration order without recursing through nested containers.
function walkNodes(value: unknown, visit: (node: Json, children: unknown[]) => void): void {
  const pending = [value];
  while (pending.length) {
    const entry = pending.pop();
    if (!entry || typeof entry !== "object") continue;
    const children: unknown[] = Array.isArray(entry) ? entry : [];
    if (!Array.isArray(entry)) visit(entry as Json, children);
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
  }
}

function collectNodes(value: unknown, out: Json[], itemListOut?: Json[]): void {
  walkNodes(value, (node, children) => {
    const listing = itemListOut && hasSchemaType(node, ITEM_LIST_TYPE);
    if (!listing) out.push(node);
    for (const group of propertyGroups(node)) {
      for (const key of ["@graph", "@included", "@set"]) {
        for (const child of jsonLdKeywordValues(group, key)) children.push(child);
      }
      if (listing) {
        for (const [elements] of schemaProperties(group, "itemListElement")) collectItemListEvents(elements, itemListOut);
      } else {
        for (const [event] of schemaProperties(group, "subEvent")) children.push(event);
      }
    }
  });
}

function collectItemListEvents(value: unknown, out: Json[]): void {
  walkNodes(value, (node, children) => {
    if (hasSchemaType(node, EVENT_TYPES)) {
      out.push(node);
      return;
    }
    for (const group of propertyGroups(node)) {
      for (const key of ["@list", "@set"]) {
        for (const child of jsonLdKeywordValues(group, key)) children.push(child);
      }
      for (const [item] of schemaProperties(group, "item")) children.push(item);
    }
  });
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
  for (const { raw, resolved } of jsonLdEventIdentities(node, pageUrl)) {
    const u = URL.parse(resolved ?? raw);
    return u ? `${u.origin.toLowerCase()}${u.pathname.replace(/\/+$/, "") || "/"}${u.hash}` : raw;
  }
  return eventFactsKey(node);
}

const eventFields = ["name", "startDate", "endDate"];

function eventField(node: Json, key: string): string {
  const value = node[key];
  return typeof value === "string" ? value.trim() : "";
}

function eventFactsKey(node: Json): string {
  return JSON.stringify(eventFields.map((key) => eventField(node, key)));
}

// Shared booking pages can describe several events. An ID establishes a
// common entity even when its declarations give different names or dates.
function splitDistinctEvents(group: Json[], pageUrl: string): Json[][] {
  if (group.length === 1) return [group];
  const byId = Map.groupBy(group, (node) => resolvedId(node, pageUrl));
  const anonymous = byId.get(undefined);
  if (!anonymous) return [...byId.values()];
  byId.delete(undefined);

  // Missing fields are compatible with a partial copy of a single event.
  const conflicts = eventFields.some((key) =>
    new Set(group.map((node) => eventField(node, key)).filter(Boolean)).size > 1,
  );
  if (byId.size <= 1 && !conflicts) return [group];
  return [...byId.values(), ...Map.groupBy(anonymous, eventFactsKey).values()];
}

function nodeMatchesTargets(node: Json, pageUrl: string, targets: Set<string>): boolean {
  for (const { resolved } of jsonLdEventIdentities(node, pageUrl)) {
    const norm = resolved ? normalizePathUrl(resolved, pageUrl) : undefined;
    if (norm && targets.has(norm)) return true;
  }
  return false;
}

export function pageEventMatcher(html: string, pageUrl: string) {
  const targets = extractPageIdentityUrls(html, pageUrl, htmlDocumentBase(html, pageUrl));
  return (node: Json) => nodeMatchesTargets(node, pageUrl, targets);
}

// Entity identity keeps fragments and queries, and can be a non-HTTP IRI such as a URN.
function resolvedId(node: Json, pageUrl: string): string | undefined {
  for (const group of propertyGroups(node)) {
    const id = jsonLdKeywordValues(group, "@id").find((value) => typeof value === "string");
    if (id !== undefined) return resolveJsonLdUrl(id.trim(), group, pageUrl, true);
  }
}

// A provider can recognize several ticket paths for one entity. After splitting
// by ID, each group has at most one explicit ID, possibly after a partial copy.
function mergeProviderAliases(matches: Json[][], pageUrl: string, requestedTarget?: string): Json[][] {
  if (matches.length < 2) return matches;
  let sharedId: string | undefined;
  for (const group of matches) {
    const id = group.map((node) => resolvedId(node, pageUrl)).find(Boolean);
    if (!id || (sharedId && sharedId !== id)) return matches;
    sharedId = id;
  }

  // Keep the named declaration at the requested path first for fact mapping.
  // Anonymous copies in every group must still participate in validation.
  const named = matches.filter(([node]) => eventField(node, "name"));
  const preferred = named.find(([node]) => eventDistinctKey(node, pageUrl) === requestedTarget) ?? named[0];
  if (!preferred) return [matches.flat()];
  return [[preferred, ...matches.filter((group) => group !== preferred)].flat()];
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
  const entities: Json[] = [];
  const pending: { value: unknown; owner: Json; isId: boolean }[] = [];
  for (const page of pages) {
    for (const owner of propertyGroups(page)) {
      for (const [value, isId] of schemaProperties(owner, "mainEntity")) pending.push({ value, owner, isId });
    }
  }
  while (pending.length) {
    const { value, owner, isId } = pending.pop()!;
    if (isId && typeof value === "string") {
      const id = resolveJsonLdUrl(value.trim(), owner, pageUrl, true);
      const reference = id && byId.get(id)?.[0];
      if (reference) entities.push(reference);
      continue;
    }
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if ((item && typeof item === "object") || (isId && typeof item === "string")) {
          pending.push({ value: item, owner, isId });
        }
      }
      continue;
    }
    const node = value as Json;
    for (const group of propertyGroups(node)) {
      for (const key of ["@list", "@set"]) {
        for (const item of jsonLdKeywordValues(group, key)) pending.push({ value: item, owner: group, isId });
      }
    }
    entities.push(node);
  }
  return linkedDeclarations(entities, byId, pageUrl, EVENT_TYPES);

}

export type JsonLdAnalysis =
  | { kind: "event"; node: Json; declarations: Json[]; primaryDeclarations: Json[] }
  | { kind: "multi_event" }
  | { kind: "none"; declarations: Json[] };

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
export function analyzeJsonLdEvents(html: string, pageUrl: string, requestedOrOptions: string | JsonLdEventOptions = pageUrl, providerMatches?: (url: string) => boolean | undefined): JsonLdAnalysis {
  const options = typeof requestedOrOptions === "string" ? undefined : requestedOrOptions;
  const requestedUrl = typeof requestedOrOptions === "string" ? requestedOrOptions : pageUrl;
  const matchesRequested = options?.matchesRequested ?? providerMatches;
  const standalone: Json[] = [];
  const itemListEvents: Json[] = [];
  const byResolvedId = new Map<string, Json[]>();
  const blocks = options?.blocks ?? parseJsonLdBlocks(html);
  // Index every declaration separately from selection, including nested entities.
  const initial = initialContext(options?.documentBase ?? htmlDocumentBase(html, pageUrl));
  const entities: Json[] = [];
  const pending: { value: unknown; context: LocalContext; property?: Term | null; nested?: boolean }[] = blocks.map((value) => ({ value, context: initial }));
  while (pending.length) {
    const { value, context, property, nested } = pending.pop()!;
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === "object") pending.push({ value: item, context, property, nested });
      }
      continue;
    }
    const node = value as Json;
    const inherited = context.previous && !nested && !retainsTypeScope(node, context) ? context.previous : context;
    const local = localContext(node["@context"], scopedContext(inherited, property, "property"));
    const effective = applyTypeScopes(node, local);
    nodeContexts.set(node, effective);
    if (!nested) entities.push(node);
    for (const [key, child] of Object.entries(node)) {
      if (key === "@context" || !child || typeof child !== "object") continue;
      const term = lookupTerm(effective, key);
      const isGroup = key === "@nest" || term?.iri === "@nest";
      pending.push({ value: unwrapIndexMap(child, term), context: effective, property: term, nested: isGroup });
    }
  }
  // Resolve only after the contexts of all nested properties are available.
  for (const node of entities) {
    const id = resolvedId(node, pageUrl);
    if (id) {
      const entries = byResolvedId.get(id) ?? [];
      entries.push(node);
      byResolvedId.set(id, entries);
    }
  }

  for (const block of blocks) collectNodes(block, standalone, itemListEvents);
  const distinct = new Map<string, Json[]>();
  for (const node of standalone) {
    if (!hasSchemaType(node, EVENT_TYPES)) continue;
    const identity = options?.identify?.(node);
    const key = options?.identify
      ? JSON.stringify([identity?.subject ?? (identity ? [...identity.urls].sort() : null), eventField(node, "name"), eventField(node, "startDate")])
      : eventDistinctKey(node, pageUrl);
    const group = distinct.get(key) ?? [];
    group.push(node);
    distinct.set(key, group);

  }
  const events = options?.identify ? [...distinct.values()] : [...distinct.values()].flatMap((group) => splitDistinctEvents(group, pageUrl));

  if (events.length === 0) {
    if (itemListEvents.length > 0) return { kind: "multi_event" };
    return { kind: "none", declarations: primaryEventDeclarations(standalone, byResolvedId, pageUrl) };
  }
  let selected = events[0];
  if (events.length > 1) {
    const requestedTarget = normalizePathUrl(requestedUrl, pageUrl);
    // Provider identities take priority; generic selection prioritizes a redirected request.
    let matches: Json[][] = [];
    if (matchesRequested) {
      matches = options?.identify ? events.filter(([node]) => [...(options.identify!(node)?.urls ?? [])].some(matchesRequested)) : events.filter(([node]) => {
        for (const { raw, owner, isId, resolved } of jsonLdEventIdentities(node, pageUrl)) {
          if (!resolved || (raw.startsWith("#") && resolveJsonLdUrl("", owner, pageUrl, isId) === pageUrl)) continue;
          const match = matchesRequested(resolved);
          if (match !== undefined) return match;
        }
        return false;
      });
      if (!options?.identify) matches = mergeProviderAliases(matches, pageUrl, requestedTarget);
    } else if (requestedTarget && requestedTarget !== normalizePathUrl(pageUrl, pageUrl)) {
      const requestedTargets = new Set([requestedTarget]);
      matches = events.filter(([node]) => nodeMatchesTargets(node, pageUrl, requestedTargets));
    }
    if (matches.length === 0) {
      const targets = extractPageIdentityUrls(html, pageUrl, initial.documentBase);
      matches = options?.identify
        ? events.filter(([node]) => [...(options.identify!(node)?.urls ?? [])].some((url) => targets.has(normalizePathUrl(url, pageUrl) ?? "")))
        : events.filter(([node]) => nodeMatchesTargets(node, pageUrl, targets));
    }
    if (matches.length !== 1) return { kind: "multi_event" };
    selected = matches[0];
  }

  // URL-based deduplication can split declarations of the same JSON-LD entity.
  // Include those declarations for validation without changing which node supplies facts.
  const declarations = linkedDeclarations(selected, byResolvedId, pageUrl);
  return { kind: "event", node: selected[0], declarations, primaryDeclarations: primaryEventDeclarations(standalone, byResolvedId, pageUrl) };

}
