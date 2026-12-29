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

type CollectedNode = JsonLdNode & { graph: JsonLdGraph; standalone: boolean };
type CollectionOptions = { itemListOut?: Json[]; includeRelated?: boolean };

function isCollection(iri: string): boolean {
  return iri === "@set" || iri === "@list" || iri === "@included";
}

function* collectNodes(
  input: JsonLdValue,
  options: CollectionOptions = {},
  graph: JsonLdGraph = "",
  topLevel = true,
  standalone = true,
): Generator<CollectedNode> {
  for (const node of jsonLdNodes(input)) {
    const list = standalone && hasSchemaType(node, ITEM_LIST_TYPE);
    if ((standalone && !list) || options.includeRelated) {
      yield { ...node, graph, standalone: standalone && !list };
    }
    for (const property of node.properties) {
      const { iri } = property;
      const term = schemaTerm(iri);
      if (list && term === "itemListElement" && options.itemListOut) collectItemListEvents(property, options.itemListOut);
      // Other properties can carry statements about a candidate without introducing new candidates.
      const childStandalone = standalone && (iri === "@graph" || isCollection(iri) || term === "subEvent" || term === "mainEntity");
      if (childStandalone || options.includeRelated) {
        const childGraph = iri === "@graph" ? graphScope(node, graph, topLevel) : graph;
        yield* collectNodes(property, options, childGraph, false, childStandalone);
      }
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

function providerEvent(entry: JsonLdNode, projectIdentity: ProjectIdentity, statements: JsonLdNode[], references: JsonLdNode[]): Json {
  const node = { ...entry.node };
  const types = [...new Set([entry, ...references].flatMap((description) => description.types.map(schemaTerm)))];
  if (types.length) node["@type"] = types.length === 1 ? types[0] : types;
  const fields = { "@id": new Set<string | null>(), url: new Set<string | null>() };
  for (const description of [entry, ...statements, ...references]) {
    for (const [key, identity] of declaredIdentities(description)) fields[key].add(projectIdentity(identity, key));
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
  const events: { entry: JsonLdNode; groups: Group[]; reference: boolean }[] = [];
  for (const entry of collectNodes(root, { includeRelated: true })) {
    const { graph, properties } = entry;
    const ids = new Set<string>();
    for (const { iri, value, context } of properties) {
      if (iri === "@id") {
        const id = resolveIdentity(value, context);
        if (id) ids.add(id.href);
      }
    }
    const isEvent = entry.standalone && hasSchemaType(entry, EVENT_TYPES);
    const reference = isEvent && ids.size === 1 && entry.valid &&
      properties.every((property) => property.iri === "@id" || property.iri === "@type" || isUrlProperty(property));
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
  return events.flatMap(({ entry, groups, reference }) => {
    if (reference && groups[0].hasDescription) return [];
    const statements = groups.flatMap((group) => group.statements);
    const references = reference ? [] : groups.flatMap((group) => group.references);
    return [providerEvent(entry, projectIdentity, statements, references)];
  });
}

/** Index all JSON-LD nodes carrying `@id` so cross-referenced `@graph` entities (e.g. Organizer) can be resolved. */
export function findJsonLdById(html: string): Map<string, Json> {
  const nodes = collectNodes({ value: parseJsonLdPage(html).blocks, context: { terms: new Map(), base: undefined } });
  const byId = new Map<string, Json>();
  for (const { node } of nodes) {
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
  const { node } = entry;
  const key = JSON.stringify([
    ids.map((id) => id.href).sort(),
    urls.map((url) => `${url.origin}${url.pathname.replace(/\/+$/, "") || "/"}${url.hash}`).sort(),
    node.startDate, node.endDate,
    typeof node.name === "string" ? node.name.trim() : undefined,
  ]);
  return { key, identities: urls.concat(ids), ids: ids.map((id) => id.href) };
}

export type JsonLdAnalysis =
  | { kind: "event"; node: Json; descriptions: Set<Json>; blocks: unknown[]; baseUrl: string | undefined }
  | { kind: "multi_event" }
  | { kind: "none" };

function pageIdentityMatcher(html: string, pageUrl: string) {
  const targets = extractPageIdentityUrls(html, pageUrl);
  return (url: URL) => {
    const norm = normalizePathUrl(url.href, pageUrl);
    return norm !== undefined && targets.has(norm);
  };
}

function eventName(node: Json): string {
  return typeof node.name === "string" ? node.name.trim() : "";
}

function compatibleEventDescriptions(a: Json, b: Json): boolean {
  const aName = eventName(a);
  const bName = eventName(b);
  return (!aName || !bName || aName === bName) && (
    (!a.startDate && !a.endDate) || (!b.startDate && !b.endDate) ||
    (a.startDate === b.startDate && a.endDate === b.endDate)
  );
}

/** Refuse listings unless a single standalone event matches the provider or page identity. */
export function analyzeJsonLdEvents(html: string, pageUrl: string, matchesIdentity?: (url: URL) => boolean): JsonLdAnalysis {
  const itemListEvents: Json[] = [];
  const { blocks, baseHref } = parseJsonLdPage(html);
  const baseUrl = htmlBaseUrl(baseHref, pageUrl);
  const standalone = collectNodes({ value: blocks, context: { terms: new Map(), base: baseUrl, documentBase: baseUrl } }, { itemListOut: itemListEvents });

  const distinct: { key: string; graph: JsonLdGraph; ids: string[]; node: Json; descriptions: Set<Json>; identities: URL[] }[] = [];
  for (const entry of standalone) {
    if (!hasSchemaType(entry, EVENT_TYPES)) continue;
    const types = entry.types.map(schemaTerm);
    const node: Json = { ...entry.node, "@type": types.length === 1 ? types[0] : types };
    const { key, identities, ids } = eventIdentities(entry);
    const existing = distinct.find((candidate) => candidate.key === key || (
      candidate.graph === entry.graph && ids.some((id) => candidate.ids.includes(id)) &&
      compatibleEventDescriptions(candidate.node, node)
    ));
    if (existing) {
      existing.descriptions.add(entry.source);
      existing.identities.push(...identities);
      for (const id of ids) if (!existing.ids.includes(id)) existing.ids.push(id);
      const previous = existing.node["@type"];
      const mergedTypes = new Set([...(Array.isArray(previous) ? previous : [previous]), ...types]);
      const merged: Json = { ...node, ...existing.node, "@type": [...mergedTypes] };
      if (!eventName(existing.node) && eventName(node)) merged.name = node.name;
      if (!existing.node.startDate && node.startDate) merged.startDate = node.startDate;
      if (!existing.node.endDate && node.endDate) merged.endDate = node.endDate;
      existing.node = merged;
    } else distinct.push({ key, graph: entry.graph, ids, node, descriptions: new Set([entry.source]), identities });
  }
  let events = distinct;
  if (events.length === 0) {
    return itemListEvents.length > 0 ? { kind: "multi_event" } : { kind: "none" };
  }
  if (events.length > 1) {
    const matches = matchesIdentity ?? pageIdentityMatcher(html, pageUrl);
    events = events.filter(({ identities }) => identities.some(matches));
  }
  if (events.length !== 1) return { kind: "multi_event" };
  const { node, descriptions } = events[0];
  return { kind: "event", blocks, baseUrl, node, descriptions };
}
