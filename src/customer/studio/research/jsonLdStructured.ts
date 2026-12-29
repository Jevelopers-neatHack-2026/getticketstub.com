import { parse, type DefaultTreeAdapterMap } from "parse5";
import { declaredIdentities, graphScope, isUrlProperty, jsonLdNodes, resolveIdentity, urlValues, type JsonLdGraph, type JsonLdIdentity, type JsonLdValue, type JsonLdNode } from "./jsonLdContext";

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

function schemaTerm(iri: string): string {
  return iri.replace(/^https?:\/\/schema\.org\//, "");
}

function hasSchemaType(node: JsonLdNode, pattern: RegExp): boolean {
  return node.types.some((type) => pattern.test(schemaTerm(type)));
}

type EventOrigin = "standalone" | "mainEntity" | "@included";
type CollectedNode = JsonLdNode & { graph: JsonLdGraph; standalone: boolean; origin: EventOrigin };

function isCollection(iri: string): boolean {
  return iri === "@set" || iri === "@list" || iri === "@included";
}

function* collectNodes(
  input: JsonLdValue,
  itemListOut?: Json[],
  graph: JsonLdGraph = "",
  topLevel = true,
  standalone = true,
  origin: EventOrigin = "standalone",
): Generator<CollectedNode> {
  for (const node of jsonLdNodes(input)) {
    const list = standalone && hasSchemaType(node, ITEM_LIST_TYPE);
    yield { ...node, graph, standalone: standalone && !list, origin };
    for (const property of node.properties) {
      const { iri } = property;
      const term = schemaTerm(iri);
      if (list && term === "itemListElement" && itemListOut) collectItemListEvents(property, itemListOut);
      // Included statements belong to the current graph even on a related node.
      const childStandalone = iri === "@included" ||
        (standalone && (iri === "@graph" || isCollection(iri) || term === "subEvent" || term === "mainEntity"));
      const childGraph = iri === "@graph" ? graphScope(node, graph, topLevel) : graph;
      const childOrigin = iri === "@included" ? iri : term === "mainEntity" ? term : origin;
      yield* collectNodes(property, itemListOut, childGraph, false, childStandalone, childOrigin);
    }
  }
}

function collectItemListEvents(input: JsonLdValue, out: Json[]): void {
  for (const entry of jsonLdNodes(input)) {
    if (hasSchemaType(entry, EVENT_TYPES)) {
      out.push(entry.node);
      continue;
    }
    for (const property of entry.properties) {
      if (schemaTerm(property.iri) === "item" || property.iri === "@graph" || isCollection(property.iri)) {
        collectItemListEvents(property, out);
      }
    }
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

function htmlBaseUrl(href: string | undefined, documentUrl?: string): string | undefined {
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

type ProjectIdentity = (identity: JsonLdIdentity, field: "@id" | "url") => string | null;

const EVENT_FIELDS = ["name", "startDate", "endDate"] as const;
type EventFields = Record<(typeof EVENT_FIELDS)[number], string[]>;

function eventFields(entry: JsonLdNode): EventFields {
  const fields: EventFields = { name: [], startDate: [], endDate: [] };
  for (const { iri, value, type } of entry.properties) {
    const field = schemaTerm(iri);
    if (field !== "name" && field !== "startDate" && field !== "endDate") continue;
    if (type !== "@json" && typeof value === "string") {
      const text = value.trim();
      if (text && !fields[field].includes(text)) fields[field].push(text);
    }
  }
  // Some providers publish ordinary event fields under a custom default vocabulary.
  for (const field of EVENT_FIELDS) {
    const raw = entry.node[field];
    if (!fields[field].length && typeof raw === "string" && raw.trim()) fields[field].push(raw.trim());
  }
  return fields;
}

function eventKey(fields: EventFields, ids: Iterable<string | null>, urls: Iterable<string | null>): string {
  return JSON.stringify([
    [...new Set(ids)].sort(), [...new Set(urls)].sort(),
    ...EVENT_FIELDS.map((field) => [...fields[field]].sort()),
  ]);
}

function eventNode(entries: JsonLdNode[], fields: EventFields): Json {
  const node: Json = Object.fromEntries([...entries].reverse().flatMap(({ node }) => Object.entries(node)));
  for (const field of EVENT_FIELDS) node[field] = fields[field][0];
  const types = [...new Set(entries.flatMap((entry) => entry.types.map(schemaTerm)))];
  if (types.length) node["@type"] = types.length === 1 ? types[0] : types;
  return node;
}

function isTypedReference(entry: JsonLdNode, ids: Set<string>): boolean {
  return ids.size === 1 && entry.valid &&
    entry.properties.every((property) => property.iri === "@id" || property.iri === "@type" || isUrlProperty(property));
}

type EventGroup<T> = { key: string; completeness: number; localKeys: string[]; descriptions: T[] };

function deduplicateEvents<T>(groups: EventGroup<T>[]): EventGroup<T>[] {
  const distinct = new Map<string, EventGroup<T>>();
  for (const group of groups) {
    const copy = distinct.get(group.key);
    if (copy) {
      copy.descriptions.push(...group.descriptions);
      copy.localKeys.push(...group.localKeys);
      copy.completeness = Math.max(copy.completeness, group.completeness);
    } else distinct.set(group.key, group);
  }

  // Fold repeated partial descriptions into a more complete candidate only
  // when an exact copy was resolved to it in its own graph.
  const targets = new Map<string, Set<EventGroup<T>>>();
  for (const group of distinct.values()) {
    for (const key of group.localKeys) {
      if (key === group.key) continue;
      const matches = targets.get(key) ?? new Set<EventGroup<T>>();
      matches.add(group);
      targets.set(key, matches);
    }
  }
  const ordered = [...distinct.values()].sort((a, b) => b.completeness - a.completeness);
  const resolved = new Map<EventGroup<T>, EventGroup<T>>();
  for (const group of ordered) {
    const keys = group.completeness === 0 ? [group.key, ...group.localKeys] : [group.key];
    const matches = new Set<EventGroup<T>>();
    for (const key of keys) {
      for (const target of targets.get(key) ?? []) {
        if (target.completeness > group.completeness) matches.add(resolved.get(target) ?? target);
      }
    }
    if (matches.size === 1) {
      const [target] = matches;
      target.descriptions.push(...group.descriptions);
      resolved.set(group, target);
      distinct.delete(group.key);
    }
  }
  return [...distinct.values()];
}

type ProviderDescription = { entry: JsonLdNode; statements: JsonLdNode[]; references: JsonLdNode[] };

function providerKey(entry: JsonLdNode, projectIdentity: ProjectIdentity): string {
  const identities: Record<"@id" | "url", (string | null)[]> = { "@id": [], url: [] };
  for (const [key, identity] of declaredIdentities(entry)) {
    identities[key].push(projectIdentity(identity, key) ?? identity.iri ?? null);
  }
  // Preserve differences in other details, such as venues or time zones.
  const details = entry.properties
    .filter((property) => property.iri !== "@id" && property.iri !== "@type" && !isUrlProperty(property) &&
      !EVENT_FIELDS.some((field) => field === schemaTerm(property.iri)))
    .map(({ iri, value }) => JSON.stringify([schemaTerm(iri), value], (_, nested: unknown) => {
      if (!nested || typeof nested !== "object" || Array.isArray(nested)) return nested;
      const object = nested as Json;
      return Object.fromEntries(Object.keys(object).sort().map((key) => [key, object[key]]));
    }))
    .sort();
  return JSON.stringify([eventKey(eventFields(entry), identities["@id"], identities.url), details]);
}

function providerEvent(descriptions: ProviderDescription[], projectIdentity: ProjectIdentity): Json {
  const entries = descriptions.flatMap(({ entry, references }) => [entry, ...references]);
  const node = eventNode(entries, eventFields(entries[0]));
  const fields = { "@id": new Set<string | null>(), url: new Set<string | null>() };
  for (const { entry, statements, references } of descriptions) {
    for (const description of [entry, ...statements, ...references]) {
      for (const [key, identity] of declaredIdentities(description)) fields[key].add(projectIdentity(identity, key));
    }
  }
  for (const [key, values] of Object.entries(fields)) {
    if (values.size) node[key] = values.size === 1 ? [...values][0] : [...values];
  }
  return node;
}

/** Keep every performance and include the identities declared by other statements about the same node. */
export function findJsonLdEvents(
  html: string,
  pageUrl?: string,
  projectIdentity: ProjectIdentity = ({ url }) => url?.href ?? null,
): Json[] {
  const { blocks, baseHref } = parseJsonLdPage(html);
  const base = htmlBaseUrl(baseHref, pageUrl);
  const root = { value: blocks, context: { terms: new Map(), base, documentBase: base } };
  type Group = { statements: JsonLdNode[]; references: JsonLdNode[]; hasDescription: boolean };
  const graphs = new Map<JsonLdGraph, Map<string, Group>>();
  const events: { entry: CollectedNode; groups: Group[]; reference: boolean }[] = [];
  for (const entry of collectNodes(root)) {
    const { graph, properties } = entry;
    const ids = new Set<string>();
    for (const { iri, value, context } of properties) {
      if (iri === "@id") {
        const id = resolveIdentity(value, context);
        if (id) ids.add(id.href);
      }
    }
    const isEvent = entry.standalone && hasSchemaType(entry, EVENT_TYPES);
    const reference = isEvent && isTypedReference(entry, ids);
    const groups: Group[] = [];
    if (ids.size) {
      const byId = graphs.get(graph) ?? new Map<string, Group>();
      graphs.set(graph, byId);
      for (const id of ids) {
        const group = byId.get(id) ?? { statements: [], references: [], hasDescription: false };
        byId.set(id, group);
        groups.push(group);
        if (!isEvent) group.statements.push(entry);
        else if (reference) group.references.push(entry);
        else if (ids.size === 1) group.hasDescription = true;
      }
    }
    if (isEvent) events.push({ entry, groups, reference });
  }
  const occurrences = new Map<string, number>();
  const candidates = events.flatMap(({ entry, groups, reference }) => {
    if (reference && groups[0].hasDescription) return [];
    const statements = groups.flatMap((group) => group.statements);
    const references = reference ? [] : groups.flatMap((group) => group.references);
    let key = providerKey(entry, projectIdentity);
    if (!groups.length) {
      // Match equivalent anonymous copies across discovery paths. Multiple
      // occurrences on one path can represent separate performances.
      const pathKey = JSON.stringify([entry.origin, key]);
      const occurrence = occurrences.get(pathKey) ?? 0;
      occurrences.set(pathKey, occurrence + 1);
      key = JSON.stringify([key, occurrence]);
    }
    return [{
      key,
      completeness: reference ? 0 : 1,
      localKeys: references.map((description) => providerKey(description, projectIdentity)),
      descriptions: [{ entry, statements, references }],
    }];
  });
  return deduplicateEvents(candidates).map(({ descriptions }) => providerEvent(descriptions, projectIdentity));
}

/** Index all JSON-LD nodes carrying `@id` so cross-referenced `@graph` entities (e.g. Organizer) can be resolved. */
export function findJsonLdById(html: string): Map<string, Json> {
  const nodes = collectNodes({ value: parseJsonLdPage(html).blocks, context: { terms: new Map(), base: undefined } });
  const byId = new Map<string, Json>();
  for (const { node, standalone } of nodes) {
    if (!standalone) continue;
    const id = typeof node["@id"] === "string" && node["@id"].trim();
    if (!id) continue;
    // References can precede or follow more complete descriptions.
    const previous = byId.get(id);
    if (previous) {
      const combined = { ...previous };
      for (const [key, value] of Object.entries(node)) if (combined[key] === undefined) combined[key] = value;
      byId.set(id, combined);
    } else byId.set(id, node);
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

function extractPageIdentityUrls(html: string, pageUrl: string, baseUrl: string | undefined): Set<string> {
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
      const norm = normalizePathUrl(decodeHtmlEntities(m[1]), baseUrl);
      if (norm) targets.add(norm);
    }
  }
  return targets;
}

function eventIdentities(entry: JsonLdNode) {
  const urls: URL[] = [];
  const ids: URL[] = [];
  for (const property of entry.properties) {
    const { value, context } = property;
    if (property.iri === "@id") {
      for (const item of Array.isArray(value) ? value : [value]) {
        const id = resolveIdentity(item, context);
        if (id) ids.push(id);
      }
    } else if (isUrlProperty(property)) {
      for (const item of urlValues(property)) {
        if ("properties" in item) {
          for (const ref of item.properties) {
            if (ref.iri !== "@id") continue;
            const url = resolveIdentity(ref.value, ref.context);
            if (url) urls.push(url);
          }
        } else if (item.url) urls.push(item.url);
      }
    }
  }
  // A shared page URL does not make different nodes or performances duplicates.
  // Keep full node IDs (including fragments) separate from the event's URL values.
  return {
    identities: urls.concat(ids),
    ids: new Set(ids.map((id) => id.href)),
    urls: new Set(urls.map((url) => `${url.origin}${url.pathname.replace(/\/+$/, "") || "/"}${url.hash}`)),
  };
}

export type JsonLdAnalysis =
  | { kind: "event"; node: Json; descriptions: Set<Json>; blocks: unknown[]; baseUrl: string | undefined }
  | { kind: "multi_event" }
  | { kind: "none" };

function pageIdentityMatcher(html: string, pageUrl: string, baseUrl: string | undefined) {
  const targets = extractPageIdentityUrls(html, pageUrl, baseUrl);
  return (url: URL) => {
    const norm = normalizePathUrl(url.href, pageUrl);
    return norm !== undefined && targets.has(norm);
  };
}

function sameValues(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}

function compatibleEventDescriptions(a: EventFields, b: EventFields): boolean {
  return (!a.name.length || !b.name.length || sameValues(a.name, b.name)) && (
    (!a.startDate.length && !a.endDate.length) || (!b.startDate.length && !b.endDate.length) ||
    (sameValues(a.startDate, b.startDate) && sameValues(a.endDate, b.endDate))
  );
}

type EventDescription = { entry: CollectedNode; fields: EventFields; identities: URL[] };
type ScopedEvent = {
  fields: EventFields;
  ids: Set<string>;
  urls: Set<string>;
  keys: Set<string>;
  descriptions: EventDescription[];
  reference: boolean;
};

function collectScopedEvents(nodes: Iterable<CollectedNode>): EventGroup<EventDescription>[] {
  const graphs = new Map<JsonLdGraph, ScopedEvent[]>();
  for (const entry of nodes) {
    if (!entry.standalone || !hasSchemaType(entry, EVENT_TYPES)) continue;
    const { identities, ids, urls } = eventIdentities(entry);
    const fields = eventFields(entry);
    const key = eventKey(fields, ids, urls);
    const reference = isTypedReference(entry, ids);
    const description = { entry, fields, identities };
    const events = graphs.get(entry.graph) ?? [];
    graphs.set(entry.graph, events);
    const existing = events.find((event) => event.keys.has(key) ||
      (Array.from(ids).some((id) => event.ids.has(id)) && compatibleEventDescriptions(event.fields, fields)));
    if (existing) {
      existing.keys.add(key);
      for (const id of ids) existing.ids.add(id);
      // Keep reference URLs for validation without changing the key of a dated copy.
      if (existing.reference && !reference) existing.urls = urls;
      else if (existing.reference === reference) for (const url of urls) existing.urls.add(url);
      for (const field of EVENT_FIELDS) if (!existing.fields[field].length) existing.fields[field] = fields[field];
      existing.reference &&= reference;
      existing.descriptions.push(description);
    } else {
      events.push({
        fields: { ...fields }, ids, urls, keys: new Set([key]),
        reference, descriptions: [description],
      });
    }
  }
  return [...graphs.values()].flatMap((events) => events.map((event) => ({
    key: eventKey(event.fields, event.ids, event.urls),
    completeness: event.reference ? 0 : 1 + event.ids.size + event.urls.size +
      EVENT_FIELDS.filter((field) => event.fields[field].length).length,
    localKeys: [...event.keys],
    descriptions: event.descriptions,
  })));
}

/** Refuse listings unless a single standalone event matches the provider or page identity. */
export function analyzeJsonLdEvents(html: string, pageUrl: string, matchesIdentity?: (url: URL) => boolean): JsonLdAnalysis {
  const itemListEvents: Json[] = [];
  const { blocks, baseHref } = parseJsonLdPage(html);
  const baseUrl = htmlBaseUrl(baseHref, pageUrl);
  const nodes = collectNodes({ value: blocks, context: { terms: new Map(), base: baseUrl, documentBase: baseUrl } }, itemListEvents);

  let events = deduplicateEvents(collectScopedEvents(nodes));
  if (events.length === 0) {
    return itemListEvents.length > 0 ? { kind: "multi_event" } : { kind: "none" };
  }
  if (events.length > 1) {
    const matches = matchesIdentity ?? pageIdentityMatcher(html, pageUrl, baseUrl);
    events = events.filter(({ descriptions }) => descriptions.some(({ identities }) => identities.some(matches)));
  }
  if (events.length !== 1) return { kind: "multi_event" };
  const fields: EventFields = { name: [], startDate: [], endDate: [] };
  const entries = events[0].descriptions.map(({ entry, fields: values }) => {
    for (const field of EVENT_FIELDS) if (!fields[field].length) fields[field] = values[field];
    return entry;
  });
  const node = eventNode(entries, fields);
  const descriptions = new Set(entries.map(({ source }) => source));
  return { kind: "event", blocks, baseUrl, node, descriptions };
}
