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

function readJsonLdBlock(text: string, blocks: unknown[]) {
  try {
    blocks.push(JSON.parse(text.trim()));
  } catch {
    /* skip malformed blocks */
  }
}

function parseActiveDocument(html: string, pageUrl: string) {
  const blocks: unknown[] = [];
  const identityUrls: string[] = [];
  let documentBase: string | undefined;
  // Template contents live in a separate fragment. Walk only document children
  // so selection, subject indexing and URL resolution see the same markup.
  const pending = parse(html, { sourceCodeLocationInfo: true }).childNodes.slice().reverse();
  while (pending.length) {
    const node = pending.pop()!;
    if (!("tagName" in node)) continue;
    for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]);
    if (node.namespaceURI !== "http://www.w3.org/1999/xhtml") continue;
    const attr = (name: string) => node.attrs.find((a) => a.name === name)?.value;
    const tag = node.tagName;
    if (tag === "base" && documentBase === undefined) {
      const href = attr("href");
      if (href !== undefined) {
        const url = URL.parse(href, pageUrl);
        documentBase = url && !["data:", "javascript:"].includes(url.protocol) ? url.href : pageUrl;
      }
    } else if (tag === "script" && attr("type")?.trim().toLowerCase() === "application/ld+json") {
      if (node.sourceCodeLocation?.endTag) {
        readJsonLdBlock(node.childNodes.map((child) => "value" in child ? child.value : "").join(""), blocks);
      }
    } else if (tag === "link" || tag === "meta") {
      const tokens = attr(tag === "link" ? "rel" : "property")?.toLowerCase().split(/[\t\n\f\r ]+/);
      if (!tokens?.includes(tag === "link" ? "canonical" : "og:url")) continue;
      const value = attr(tag === "link" ? "href" : "content");
      if (value?.trim()) identityUrls.push(value);
    }
  }
  return { blocks, documentBase: documentBase ?? pageUrl, identityUrls };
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

type Term = { id: string; prefix: boolean; map?: "@index" | "@id" | "@type" | "@language"; context?: unknown };
type Terms = { definitions: Map<string, Term>; vocabulary?: string | null };
type Scope = { base: string | undefined; terms: Terms; previous?: Scope };
type Description = Scope & { node: Json };
type ScopedValue = Scope & {
  value: unknown;
  propertyContext?: unknown;
  fromMap?: boolean;
  literal?: boolean;
  mapId?: string;
};

function compactPrefix(raw: string): string | undefined {
  const colon = raw.indexOf(":");
  if (colon < 1 || raw.startsWith("_:") || raw.startsWith("//", colon + 1)) return undefined;
  return raw.slice(0, colon);
}

function expandCompactId(raw: string, terms: Terms): string {
  const prefix = compactPrefix(raw);
  if (!prefix) return raw;
  const term = terms.definitions.get(prefix);
  return term?.prefix ? term.id + raw.slice(prefix.length + 1) : raw;
}

function expandProperty(key: string, terms: Terms): string {
  if (key.startsWith("@") || key.includes(":")) return expandCompactId(key, terms);
  if (terms.vocabulary === null) return "";
  return (terms.vocabulary ?? "") + key;
}

function contextScope(context: unknown, inherited: Scope, documentBase: string): Pick<Scope, "base" | "terms"> {
  let { base } = inherited;
  if (context === undefined) return { base, terms: inherited.terms };
  const definitions = new Map(inherited.terms.definitions);
  const terms: Terms = { definitions, vocabulary: inherited.terms.vocabulary };
  for (const entry of Array.isArray(context) ? context : [context]) {
    if (entry === null) {
      base = documentBase;
      definitions.clear();
      terms.vocabulary = undefined;
      continue;
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    base = jsonLdBase(entry, base, documentBase);
    const vocabulary = (entry as Json)["@vocab"];
    if (vocabulary === null) terms.vocabulary = null;
    else if (typeof vocabulary === "string") {
      const iri = expandCompactId(vocabulary, terms);
      if (/^(?:[a-z][a-z0-9+.-]*:|_:)/i.test(iri)) terms.vocabulary = iri;
      else if (terms.vocabulary != null) terms.vocabulary += iri;
      else terms.vocabulary = URL.parse(iri, base)?.href;
    }
    // Resolve each local dependency before its users, including forward
    // references. A disabled mapping shadows inherited terms and breaks cycles.
    const pending = new Set(Object.keys(entry).filter((key) => !key.startsWith("@")));
    for (const key of pending) {
      const chain: { key: string; id: string; definition?: Json }[] = [];
      let name = key;
      while (pending.delete(name)) {
        const value = entry[name];
        const definition = value && typeof value === "object" ? value as Json : undefined;
        let id: unknown = value;
        if (definition) id = "@id" in definition ? definition["@id"] : name;
        definitions.set(name, { id: "", prefix: false });
        if (typeof id !== "string") break;
        chain.push({ key: name, id, definition });
        name = pending.has(id) ? id : compactPrefix(id) ?? id;
      }
      for (const { key, id, definition } of chain.reverse()) {
        const expanded = id === key ? expandProperty(id, terms) : propertyName(id, terms);
        const explicit = definition?.["@prefix"];
        const prefix = typeof explicit === "boolean" ? explicit : /[:/?#@[\]]$/.test(expanded);
        const container = definition?.["@container"];
        const containers = Array.isArray(container) ? container : [container];
        const map = (["@index", "@id", "@type", "@language"] as const).find((kind) => containers.includes(kind));
        definitions.set(key, { id: expanded, prefix, map, context: definition?.["@context"] });
      }
    }
  }
  return { base, terms };
}

function propertyName(key: string, terms: Terms): string {
  return terms.definitions.get(key)?.id ?? expandProperty(key, terms);
}

function localScope(parent: Scope, context: unknown, documentBase: string, propagate = true): Scope {
  if (context && typeof context === "object" && "@propagate" in context && typeof context["@propagate"] === "boolean") {
    propagate = context["@propagate"];
  }
  const reset = context === null || (Array.isArray(context) && context.includes(null));
  const previous = propagate || context === undefined ? parent.previous : parent.previous ?? parent;
  return {
    ...contextScope(context, parent, documentBase),
    previous: reset ? (propagate ? undefined : parent) : previous,
  };
}

function typeScope(parent: Scope, types: unknown, documentBase: string): Scope {
  let scope = parent;
  const names = (Array.isArray(types) ? types : [types]).filter((type): type is string => typeof type === "string").sort();
  // Type contexts are looked up in the original context and applied in lexical order.
  for (const name of names) scope = localScope(scope, parent.terms.definitions.get(name)?.context, documentBase, false);
  return scope;
}

function nodeScope(parent: Scope, node: Json, documentBase: string): Scope {
  const scope = localScope(parent, node["@context"], documentBase);
  const types = Object.entries(node).filter(([key]) => propertyName(key, scope.terms) === "@type").flatMap(([, value]) => Array.isArray(value) ? value : [value]);
  return typeScope(scope, types, documentBase);
}

// Both walks enter the property's context before the value's own context.
// Index labels are data. ID keys provide a default subject for each node.
function* propertyValues(parent: Description, key: string, value: unknown, documentBase: string): Iterable<ScopedValue> {
  const term = parent.terms.definitions.get(key);
  if (!term?.map || !value || typeof value !== "object" || Array.isArray(value)) {
    // Wait for each array member before deciding whether to restore the parent scope.
    const { base, terms, previous } = parent;
    yield { base, terms, previous, value, propertyContext: term?.context };
    return;
  }
  const inherited = term.map === "@id" || term.map === "@type" ? parent.previous ?? parent : parent;
  const scope = localScope(inherited, term.context, documentBase);
  for (const [label, item] of Object.entries(value)) {
    if (term.map === "@language") {
      for (const text of Array.isArray(item) ? item : [item]) {
        if (typeof text === "string") yield { ...scope, value: text, literal: true };
      }
      continue;
    }
    const mapId = term.map === "@id" && propertyName(label, scope.terms) !== "@none" ? label : undefined;
    const itemScope = term.map === "@type" ? localScope(scope, scope.terms.definitions.get(label)?.context, documentBase) : scope;
    yield { ...itemScope, value: item, mapId, fromMap: true };
  }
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
function descriptionParts(node: Json, entry: ScopedValue, documentBase: string): Description[] {
  let inherited: Scope = entry;
  if (entry.previous && !entry.fromMap) {
    const properties = Object.keys(node).map((key) => propertyName(key, entry.terms)).filter((key) => key && key !== "@context");
    // Values, wrappers and ID-only references still use the enclosing node's terms.
    const keepsScope = properties.some((key) => ["@value", "@list", "@set"].includes(key))
      || (properties.length === 1 && properties[0] === "@id");
    if (!keepsScope) inherited = entry.previous;
  }
  const scope = localScope(inherited, entry.propertyContext, documentBase);
  const parts = [{ node, ...nodeScope(scope, node, documentBase) }];
  for (const part of parts) {
    for (const [key, nest] of Object.entries(part.node)) {
      if (propertyName(key, part.terms) !== "@nest") continue;
      const scope = localScope(part, part.terms.definitions.get(key)?.context, documentBase);
      for (const value of Array.isArray(nest) ? nest : [nest]) {
        if (!value || typeof value !== "object" || Array.isArray(value)) continue;
        const child = value as Json;
        parts.push({ node: child, ...nodeScope(scope, child, documentBase) });
      }
    }
  }
  if (entry.mapId !== undefined && !descriptionId(parts)) {
    parts.push({ node: { "@id": entry.mapId }, base: entry.base, terms: entry.terms });
  }
  return parts;
}

type DescriptionIndex = Map<Json, { parts: Description[]; subject: Description[]; children: unknown[] }>;

// Index descriptions independently of standalone Event selection. Nested objects
// can supply URLs for the same subject without being candidates themselves.
function indexDescriptions(blocks: unknown[], documentBase: string) {
  type Graph = Map<string, Description[]>;
  type Entry = ScopedValue & { graph: Graph; root: boolean };
  const defaultGraph: Graph = new Map();
  const namedGraphs = new Map<string, Graph>();
  const descriptions: DescriptionIndex = new Map();
  const pending: Entry[] = blocks.map((value) => ({
    value, base: documentBase, terms: { definitions: new Map() }, graph: defaultGraph, root: true,
  }));
  while (pending.length) {
    const entry = pending.pop()!;
    const { value, graph } = entry;
    if (Array.isArray(value)) {
      for (const item of value) pending.push({ ...entry, value: item });
      continue;
    }
    if (!value || typeof value !== "object") continue;
    const node = value as Json;
    const parts = descriptionParts(node, entry, documentBase);
    const identifier = descriptionId(parts);
    const id = identifier?.id;
    const subject = id ? graph.get(id) ?? [] : parts;
    if (id) {
      for (const part of parts) subject.push(part);
      graph.set(id, subject);
    }
    const children: unknown[] = [];
    descriptions.set(node, { parts, subject, children });
    for (const part of parts) {
      for (const [key, child] of Object.entries(part.node)) {
        if (!child || typeof child !== "object") continue;
        const property = propertyName(key, part.terms);
        if (!property || property === "@context" || property === "@value" || property === "@nest") continue;
        let childGraph = graph;
        if (property === "@graph") {
          if (id) {
            childGraph = namedGraphs.get(id) ?? new Map();
            namedGraphs.set(id, childGraph);
          } else if (!entry.root || identifier) {
            childGraph = new Map();
          }
        }
        for (const scoped of propertyValues(part, key, child, documentBase)) {
          // Select from the same expanded graph and subEvent values we index.
          if (property === "@graph" || property === "subEvent" || /^https?:\/\/schema\.org\/subEvent$/.test(property)) {
            children.push(scoped.value);
          }
          pending.push({ ...scoped, graph: childGraph, root: false });
        }
      }
    }
  }
  return descriptions;
}

function collectNodes(value: unknown, out: Json[], itemListOut?: Json[], descriptions?: DescriptionIndex): void {
  if (Array.isArray(value)) {
    value.forEach((item) => collectNodes(item, out, itemListOut, descriptions));
    return;
  }
  if (!value || typeof value !== "object") return;
  const node = value as Json;
  if (itemListOut && hasSchemaType(node, ITEM_LIST_TYPE)) {
    collectItemListEvents(node.itemListElement, itemListOut);
    return;
  }
  out.push(node);
  const children = descriptions?.get(node)?.children ?? [node["@graph"], node.subEvent];
  for (const child of children) collectNodes(child, out, itemListOut, descriptions);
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
    readJsonLdBlock(match[2], blocks);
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

function pageTargetIdentity(raw: string, base: string | undefined, eventUrlIdentity?: AnalysisOptions["eventUrlIdentity"]): string | undefined {
  const url = URL.parse(raw, base);
  if (!url || !/^https?:$/.test(url.protocol)) return undefined;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  return eventUrlIdentity?.(url) ?? `${url.origin.toLowerCase()}${path}`;
}

function* pageIdentityUrls(html: string): Iterable<string> {
  const activeHtml = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  for (const re of [
    /<link\b[^>]*\brel=["']canonical["'][^>]*\bhref=["']([^"']+)["']/i,
    /<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\brel=["']canonical["']/i,
    /<meta\b[^>]*\bproperty=["']og:url["'][^>]*\bcontent=["']([^"']+)["']/i,
    /<meta\b[^>]*\bcontent=["']([^"']+)["'][^>]*\bproperty=["']og:url["']/i,
  ]) {
    const m = activeHtml.match(re);
    if (m?.[1]) yield decodeHtmlEntities(m[1]);
  }
}

type IdentityReference = { raw: string; base: string | undefined; kind: "url" | "id" };

// Generic callers use only scalar url then @id, both for grouping and page matching.
function* pageReferences(node: Json, base: string): Iterable<IdentityReference> {
  for (const key of ["url", "@id"]) {
    const value = node[key];
    if (typeof value === "string" && value.trim()) yield { raw: value.trim(), base, kind: key === "url" ? "url" : "id" };
  }
}

// Preserve the originating property through arrays, URL nodes and wrappers.
export function* jsonLdIdentityReferences(parts: Description[], documentBase: string): Iterable<IdentityReference> {
  type Pending = ScopedValue & { kind: "url" | "id"; idReference?: boolean };
  const pending: Pending[] = [];
  for (const part of parts) {
    for (const [key, value] of Object.entries(part.node)) {
      const property = propertyName(key, part.terms);
      if (property === "url" || /^https?:\/\/schema\.org\/url$/.test(property)) {
        for (const scoped of propertyValues(part, key, value, documentBase)) {
          pending.push({ ...scoped, kind: "url" });
        }
      } else if (property === "@id") {
        pending.push({ value, base: part.base, terms: part.terms, kind: "id", idReference: true });
      }
    }
  }
  for (const entry of pending) {
    const { value, literal, kind } = entry;
    if (typeof value === "string") {
      const { base, terms } = localScope(entry, entry.propertyContext, documentBase);
      const raw = literal ? value.trim() : expandCompactId(value.trim(), terms);
      // Only an explicit empty ID resolves to the active base.
      if (raw || (entry.idReference && base)) yield { raw, base, kind };
      continue;
    }
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const item of value) pending.push({ ...entry, value: item });
      continue;
    }
    for (const part of descriptionParts(value as Json, entry, documentBase)) {
      for (const [key, child] of Object.entries(part.node)) {
        const property = propertyName(key, part.terms);
        if (["@set", "@list", "@id", "@value"].includes(property)) {
          for (const scoped of propertyValues(part, key, child, documentBase)) {
            pending.push({
              ...scoped, kind, literal: scoped.literal || property === "@value",
              idReference: property === "@id",
            });
          }
        }
      }
    }
  }
}

type AnalysisOptions = {
  resolveLocalBases: boolean;
  requestedUrl?: string;
  eventUrlIdentity?: (url: URL) => string | undefined;
};

function eventIdentities(references: Iterable<IdentityReference>, eventUrlIdentity?: AnalysisOptions["eventUrlIdentity"]): string[] {
  const eventUrls = new Set<string>();
  const otherUrls = new Set<string>();
  let subject: string | undefined;
  for (const { raw, base, kind } of references) {
    const u = URL.parse(raw, base);
    const identity = u ? `${u.origin.toLowerCase()}${u.pathname.replace(/\/+$/, "") || "/"}${u.hash}` : raw;
    const eventIdentity = u && eventUrlIdentity?.(u);
    if (eventIdentity) eventUrls.add(eventIdentity);
    if (kind === "id") subject ??= identity;
    else if (!eventIdentity) otherUrls.add(identity);
    if (!eventUrlIdentity) break; // Generic pages keep their first scalar reference.
  }
  // Provider URLs can link copies once the performance details agree.
  if (eventUrls.size) return [...eventUrls].map((url) => JSON.stringify([url]));
  return [JSON.stringify(subject === undefined ? [...otherUrls].sort() : [subject])];
}

const PROVIDER_DETAIL_FIELDS = [
  "name", "startDate", "location", "endDate", "doorTime", "timeZone",
  "eventAttendanceMode", "performer", "offers", "organizer", "eventStatus",
  "image", "description", "keywords", "superEvent", "@type",
] as const;

function providerPerformanceDetails(node: Json, name: string, start: string): unknown[] {
  // Mapping and timezone inputs must agree before aliases can be treated as one event.
  return PROVIDER_DETAIL_FIELDS.map((field) => field === "name" ? name : field === "startDate" ? start : node[field]);
}

function normalizedDetail(value: unknown): string | undefined {
  if (value == null || value === "") return undefined;
  return JSON.stringify(value, (_key, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]));
  });
}

function providerPerformanceKey(node: Json, name: string, start: string): string {
  return JSON.stringify(providerPerformanceDetails(node, name, start).map(normalizedDetail));
}

function groupPerformances(
  nodes: Json[],
  descriptions: DescriptionIndex | undefined,
  documentBase: string,
  eventUrlIdentity?: AnalysisOptions["eventUrlIdentity"],
): Json[][] {
  // Only compare identities within the same performance. A subject can supply
  // URLs in several blocks, including descriptions without an Event type.
  const performances = new Map<string, { index: number; parts?: Description[] }[]>();
  nodes.forEach((node, i) => {
    const name = typeof node.name === "string" ? node.name.trim() : "";
    const start = typeof node.startDate === "string" ? node.startDate.trim() : "";
    const key = eventUrlIdentity ? providerPerformanceKey(node, name, start) : JSON.stringify([name, start]);
    const description = descriptions?.get(node);
    // Without both details, compare the individual descriptions conservatively.
    const parts = name && start ? description?.subject : description?.parts;
    const group = performances.get(key) ?? [];
    group.push({ index: i, parts });
    performances.set(key, group);
  });
  const parent = nodes.map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const identities = new Map<Description[], string[]>();
  for (const group of performances.values()) {
    if (group.length === 1) continue;
    const keys = new Map<string, number>();
    const seen = new Map<Description[], number>();
    for (const { index: i, parts } of group) {
      const previous = parts && seen.get(parts);
      if (previous !== undefined) {
        parent[i] = previous;
        continue;
      }
      let ids = parts && identities.get(parts);
      if (!ids) {
        const refs = parts ? jsonLdIdentityReferences(parts, documentBase) : pageReferences(nodes[i], documentBase);
        ids = eventIdentities(refs, eventUrlIdentity);
        if (parts) identities.set(parts, ids);
      }
      if (parts) seen.set(parts, i);
      for (const id of ids) {
        const same = keys.get(id);
        if (same !== undefined) parent[root(i)] = root(same);
        else keys.set(id, i);
      }
    }
  }
  const groups = new Map<number, Json[]>();
  nodes.forEach((node, i) => {
    const key = root(i);
    const group = groups.get(key);
    if (!group) groups.set(key, [node]);
    else if (descriptions) group.push(node);
  });
  const result = [...groups.values()];
  if (!eventUrlIdentity) return result;

  // A missing field is compatible with a supplied field, but never let a
  // partial copy bridge two declarations that disagree with each other.
  const details = new Map(nodes.map((node) => [node, providerPerformanceDetails(
    node, typeof node.name === "string" ? node.name.trim() : "",
    typeof node.startDate === "string" ? node.startDate.trim() : "",
  ).map(normalizedDetail)]));
  const nodeIdentities = (node: Json) => {
    const description = descriptions?.get(node);
    const name = typeof node.name === "string" && node.name.trim();
    const start = typeof node.startDate === "string" && node.startDate.trim();
    const parts = name && start ? description?.subject : description?.parts;
    return eventIdentities(parts ? jsonLdIdentityReferences(parts, documentBase) : pageReferences(node, documentBase), eventUrlIdentity);
  };
  const ids = new Map(nodes.map((node) => [node, nodeIdentities(node)]));
  result.sort((a, b) => details.get(b[0])!.filter(Boolean).length - details.get(a[0])!.filter(Boolean).length);
  for (let i = 0; i < result.length; i++) {
    for (let j = i + 1; j < result.length;) {
      const a = result[i];
      const b = result[j];
      const linked = a.some((left) => b.some((right) => ids.get(left)!.some((id) => ids.get(right)!.includes(id))));
      const compatible = a.every((left) => b.every((right) => {
        const leftDetails = details.get(left)!;
        const rightDetails = details.get(right)!;
        const partial = !leftDetails[0] || !leftDetails[1] || !rightDetails[0] || !rightDetails[1];
        return leftDetails.every((value, k) => value === rightDetails[k] ||
          (partial && (value === undefined || rightDetails[k] === undefined)));
      }));
      if (linked && compatible) {
        a.push(...b);
        result.splice(j, 1);
      } else j++;
    }
  }
  return result;
}

function nodeMatchesTargets(
  references: Iterable<IdentityReference>,
  targets: Set<string>,
  eventUrlIdentity?: AnalysisOptions["eventUrlIdentity"],
): boolean {
  for (const { raw, base } of references) {
    const identity = pageTargetIdentity(raw, base, eventUrlIdentity);
    if (identity && targets.has(identity)) return true;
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
export function analyzeJsonLdEvents(html: string, pageUrl: string, options: AnalysisOptions & { resolveLocalBases: true }): JsonLdAnalysis<EventBases>;
export function analyzeJsonLdEvents(html: string, pageUrl: string, options?: AnalysisOptions): JsonLdAnalysis;
export function analyzeJsonLdEvents(
  html: string,
  pageUrl: string,
  options?: AnalysisOptions,
): JsonLdAnalysis {
  const standalone: Json[] = [];
  const itemListEvents: Json[] = [];
  const document = options?.resolveLocalBases ? parseActiveDocument(html, pageUrl) : undefined;
  const documentBase = document?.documentBase ?? pageUrl;
  const blocks = document?.blocks ?? parseJsonLdBlocks(html);
  const descriptions = options?.resolveLocalBases ? indexDescriptions(blocks, documentBase) : undefined;
  for (const block of blocks) collectNodes(block, standalone, itemListEvents, descriptions);
  const selected = (group: Json[]): JsonLdAnalysis => {
    let node = group[0];
    if (options?.eventUrlIdentity && group.length > 1) {
      node = { ...node };
      for (const copy of group.slice(1)) {
        const current = providerPerformanceDetails(node, typeof node.name === "string" ? node.name.trim() : "", typeof node.startDate === "string" ? node.startDate.trim() : "");
        const incoming = providerPerformanceDetails(copy, typeof copy.name === "string" ? copy.name.trim() : "", typeof copy.startDate === "string" ? copy.startDate.trim() : "");
        PROVIDER_DETAIL_FIELDS.forEach((field, i) => {
          if (normalizedDetail(current[i]) === undefined && normalizedDetail(incoming[i]) !== undefined) node[field] = copy[field];
        });
      }
    }
    if (!descriptions) return { kind: "event", node };
    const subjects = new Set(group.map((copy) => descriptions.get(copy)!.subject));
    return { kind: "event", node, documentBase, copies: [...subjects].flat() };
  };

  const nodes = standalone.filter((node) => hasSchemaType(node, EVENT_TYPES));

  const eventUrlIdentity = options?.eventUrlIdentity;
  const events = groupPerformances(nodes, descriptions, documentBase, eventUrlIdentity);

  if (events.length === 0) {
    return itemListEvents.length > 0 ? { kind: "multi_event" } : { kind: "none" };
  }
  if (events.length === 1) {
    return selected(events[0]);
  }
  const targets = new Set<string>();
  const pageIdentity = pageTargetIdentity(pageUrl, pageUrl, eventUrlIdentity);
  if (pageIdentity) targets.add(pageIdentity);
  for (const raw of document?.identityUrls ?? pageIdentityUrls(html)) {
    const identity = pageTargetIdentity(raw, documentBase, eventUrlIdentity);
    if (identity) targets.add(identity);
  }
  if (options?.requestedUrl) {
    const requested = pageTargetIdentity(options.requestedUrl, pageUrl, eventUrlIdentity);
    if (requested) targets.add(requested);
  }
  // Several performances can share a subject. Resolve its descriptions once
  // while counting each distinct performance that points to the page.
  const subjectMatches = new Map<Description[], boolean>();
  const matches = events.filter((group) => group.some((node) => {
    if (!descriptions) return nodeMatchesTargets(pageReferences(node, pageUrl), targets, eventUrlIdentity);
    const { subject } = descriptions.get(node)!;
    const cached = subjectMatches.get(subject);
    if (cached !== undefined) return cached;
    const match = nodeMatchesTargets(jsonLdIdentityReferences(subject, documentBase), targets, eventUrlIdentity);
    subjectMatches.set(subject, match);
    return match;
  }));
  if (matches.length === 1) {
    return selected(matches[0]);
  }
  return { kind: "multi_event" };
}
