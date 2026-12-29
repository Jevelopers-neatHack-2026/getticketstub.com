import { html as htmlSpec, parse } from "parse5";
import type { EventData, EventType, Fact } from "../types";
import { australianTimeZone } from "./australianZones";
import { localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, decodeHtmlEntities } from "./jsonLdStructured";
import { cleanEventName } from "./names";

const HOSTS = new Set(["oztix.com.au", "www.oztix.com.au", "tickets.oztix.com.au"]);
const TIME_ZONE = "Australia/Sydney";

const RESERVED_SEGMENTS = new Set([
  "search",
  "about",
  "contact",
  "help",
  "privacy",
  "terms",
  "news",
  "festivals",
  "venues",
  "login",
  "signup",
  "account",
  "api",
]);

export const OZTIX_NOT_EVENT_MESSAGE =
  "Open a single Oztix event page and copy its link. Home, search, and about pages cannot make a dated stub.";

export interface OztixEventLink {
  kind: "event";
  id: string;
  legacy: boolean;
  canonicalId: string;
  url: string;
}

export type OztixUrlMatch = OztixEventLink | { kind: "not_event"; message: string };

/** Classify and canonicalize Oztix current and legacy ticket URLs offline. */
export function parseOztixUrl(input: string | URL): OztixUrlMatch | undefined {
  let url: URL;
  try {
    url = input instanceof URL ? input : new URL(/^[a-z][a-z0-9+.-]*:/i.test(input) ? input : `https://${input}`);
  } catch {
    return undefined;
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || (url.port && url.port !== "80" && url.port !== "443")) {
    return undefined;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!HOSTS.has(host)) return undefined;

  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: OZTIX_NOT_EVENT_MESSAGE };
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length === 0) {
    return { kind: "not_event", message: OZTIX_NOT_EVENT_MESSAGE };
  }

  // Legacy tickets.oztix.com.au/outlet/event/{id}
  if (segments.length === 3 && segments[0].toLowerCase() === "outlet" && segments[1].toLowerCase() === "event") {
    const id = segments[2];
    if (/^[A-Za-z0-9-]{4,64}$/.test(id)) {
      return {
        kind: "event",
        id,
        legacy: host === "tickets.oztix.com.au",
        canonicalId: `oztix:event:${id.toLowerCase()}`,
        url: `https://${host}/outlet/event/${id}`,
      };
    }
  }

  if (host === "tickets.oztix.com.au") {
    return { kind: "not_event", message: OZTIX_NOT_EVENT_MESSAGE };
  }

  if (RESERVED_SEGMENTS.has(segments[0].toLowerCase())) {
    return { kind: "not_event", message: OZTIX_NOT_EVENT_MESSAGE };
  }

  if (segments.length === 2 && (segments[0].toLowerCase() === "events" || segments[0].toLowerCase() === "tickets")) {
    const slug = segments[1];
    return {
      kind: "event",
      id: slug,
      legacy: false,
      canonicalId: `oztix:event:${slug.toLowerCase()}`,
      url: `https://www.oztix.com.au/${segments[0].toLowerCase()}/${slug}`,
    };
  }

  return { kind: "not_event", message: OZTIX_NOT_EVENT_MESSAGE };
}

type Json = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? decodeHtmlEntities(v) : undefined);
const shortDate = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function schemaTypes(node: Json): string[] {
  const raw = node["@type"];
  return (Array.isArray(raw) ? raw : [raw])
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.replace(/^https?:\/\/schema\.org\//, ""));
}

function inferType(types: string[], text: string): EventType {
  if (types.some((t) => /MusicEvent|Festival/.test(t))) return "concert";
  if (types.some((t) => /SportsEvent/.test(t))) return "game";
  if (types.some((t) => /TheaterEvent|ComedyEvent|DanceEvent|ScreeningEvent/.test(t))) return "show";
  if (/\bconcert\b|\btour\b|\bfestival\b|\bgig\b/i.test(text)) return "concert";
  return "generic";
}

// Decode only unreserved ASCII so escaped delimiters keep their meaning.
function decodeUnreserved(path: string): string {
  return path.replace(/%[0-9a-f]{2}/gi, (escape) => {
    const character = String.fromCharCode(parseInt(escape.slice(1), 16));
    return /[a-z0-9._~-]/i.test(character) ? character : escape;
  });
}

function oztixDocument(html: string, pageUrl: string) {
  const blocks: unknown[] = [];
  let documentBase: string | undefined;
  // Walk in document order, excluding inert template contents and foreign elements.
  const pending = parse(html).childNodes.slice().reverse();
  while (pending.length) {
    const node = pending.pop()!;
    if (!("tagName" in node)) continue;
    if (node.namespaceURI === htmlSpec.NS.HTML) {
      if (node.tagName === "base" && documentBase === undefined) {
        const href = node.attrs.find((attr) => attr.name === "href")?.value;
        if (href !== undefined) {
          const base = URL.parse(href, pageUrl);
          documentBase = base && !["javascript:", "data:"].includes(base.protocol) ? base.href : pageUrl;
        }
      } else if (node.tagName === "script") {
        const type = node.attrs.find((attr) => attr.name === "type")?.value;
        if (type?.trim().toLowerCase() === "application/ld+json") {
          const text = node.childNodes.map((child) => "value" in child ? child.value : "").join("");
          try {
            blocks.push(JSON.parse(text.trim()));
          } catch {
            // Ignore malformed blocks without losing later scripts.
          }
        }
      }
    }
    for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]);
  }
  return { blocks, documentBase: documentBase ?? pageUrl };
}

interface IdentityContext {
  previous?: IdentityContext;
  base?: string;
  vocab?: string;
  definitions: Map<string, Json>;
  terms: Map<string, string | null>;
  prefixes: Map<string, string>;
}

function expandPrefix(raw: string, prefixes: Map<string, string>): string {
  const colon = raw.indexOf(":");
  if (colon <= 0 || raw.startsWith("//", colon + 1)) return raw;
  const prefix = prefixes.get(raw.slice(0, colon));
  return prefix ? prefix + raw.slice(colon + 1) : raw;
}

// Resolve definitions within each local context before applying the next one.
// A prefix can appear after its use. Remote contexts are never fetched.
function localContext(raw: unknown, inherited: IdentityContext, documentBase: string, propagate = true): IdentityContext {
  if (raw === undefined) return inherited;
  const entries: unknown[] = Array.isArray(raw) ? raw : [raw];
  // The first explicit propagation setting applies to the entire local context.
  for (const entry of entries) {
    if (entry && typeof entry === "object" && "@propagate" in entry && typeof entry["@propagate"] === "boolean") {
      propagate = entry["@propagate"];
      break;
    }
  }
  let { base, vocab, definitions, terms, prefixes } = inherited;
  let previous = inherited.previous ?? (propagate ? undefined : inherited);
  for (const rawEntry of entries) {
    if (rawEntry === null) {
      if (propagate) previous = undefined;
      base = documentBase;
      vocab = undefined;
      definitions = new Map();
      terms = new Map();
      prefixes = new Map();
      continue;
    }
    if (!rawEntry || typeof rawEntry !== "object") continue;
    const entry = rawEntry as Json;
    if (entry["@base"] === null) base = undefined;
    else if (typeof entry["@base"] === "string") base = URL.parse(entry["@base"], base)?.href;

    if (entry["@vocab"] === null) vocab = undefined;
    else if (typeof entry["@vocab"] === "string") {
      const value = entry["@vocab"];
      if (value.includes(":")) vocab = expandPrefix(value, prefixes);
      else if (vocab !== undefined) vocab += value;
      else vocab = URL.parse(value, base)?.href;
    }

    definitions = new Map(definitions);
    terms = new Map(terms);
    prefixes = new Map(prefixes);
    const aliases = new Map<string, string>();
    for (const [key, value] of Object.entries(entry)) {
      if (key.startsWith("@")) continue;
      terms.delete(key);
      prefixes.delete(key);
      const definition = value && typeof value === "object" ? value as Json : undefined;
      if (definition) definitions.set(key, definition);
      else definitions.delete(key);
      const id = definition ? ("@id" in definition ? definition["@id"] : definition["@reverse"]) : value;
      // A null mapping excludes the key, even when its literal name is "url".
      if (id === null) terms.set(key, null);
      if (typeof id === "string") aliases.set(key, id);
      // Bind implicit IRIs now, before later entries can replace the vocabulary or prefix.
      else if (definition && id === undefined) aliases.set(key, key);
    }
    // A compact IRI depends on its prefix just as an alias depends on its
    // target. Unwind each path in dependency order, visiting each term once.
    const context = { vocab, definitions, terms, prefixes };
    for (const key of aliases.keys()) {
      const path: [string, string][] = [];
      let dependency = key;
      while (aliases.has(dependency)) {
        const id = aliases.get(dependency)!;
        path.push([dependency, id]);
        aliases.delete(dependency);
        const colon = id.indexOf(":");
        dependency = colon > 0 && !id.startsWith("//", colon + 1) ? id.slice(0, colon) : id;
      }
      for (const [alias, id] of path.reverse()) {
        const expanded = property(id, context);
        terms.set(alias, expanded);
        const definition = definitions.get(alias);
        if (!expanded || /[:/]/.test(alias)) continue;
        // Only simple definitions infer a prefix from an IRI delimiter.
        const prefix = definition ? definition["@prefix"] === true : ":/?#[]@".includes(expanded.slice(-1));
        if (prefix) prefixes.set(alias, expanded);
      }
    }
  }
  return { base, vocab, definitions, terms, prefixes, previous };
}

function property(key: string, context: IdentityContext): string | null {
  const term = context.terms.get(key);
  if (term !== undefined) return term;
  if (key.startsWith("@")) return key;
  if (key.includes(":")) return expandPrefix(key, context.prefixes);
  return (context.vocab ?? "") + key;
}

function resolveIdentity(raw: string, context: IdentityContext, useVocab = false): string | undefined {
  const id = useVocab ? property(raw.trim(), context) : expandPrefix(raw.trim(), context.prefixes);
  if (id === null) return undefined;
  return id.startsWith("_:") ? id : URL.parse(id, context.base)?.href;
}

const scopedTypeTerms = new WeakMap<IdentityContext, Map<string, string[]>>();

function typeContext(entry: Json, local: IdentityContext, documentBase: string, mapType?: string): IdentityContext {
  const types = mapType === undefined ? [] : [mapType];
  for (const [key, value] of Object.entries(entry)) {
    if (property(key, local) !== "@type") continue;
    for (const type of Array.isArray(value) ? value : [value]) {
      if (typeof type === "string") types.push(type);
    }
  }
  if (!types.length) return local;
  // Resolve types and definitions in the original context before applying scopes.
  // Cache the index so many nodes sharing a large context only scan it once.
  let index = scopedTypeTerms.get(local);
  if (!index) {
    index = new Map();
    for (const [term, definition] of local.definitions) {
      if (!("@context" in definition)) continue;
      const expanded = property(term, local);
      if (expanded === null) continue;
      const terms = index.get(expanded) ?? [];
      terms.push(term);
      index.set(expanded, terms);
    }
    scopedTypeTerms.set(local, index);
  }
  const scopedTerms = new Set<string>();
  for (const type of types) {
    const expanded = property(type, local);
    if (expanded !== null) for (const term of index.get(expanded) ?? []) scopedTerms.add(term);
  }
  let active = local;
  for (const term of [...scopedTerms].sort()) {
    active = localContext(local.definitions.get(term)?.["@context"], active, documentBase, false);
  }
  return active;
}

interface IdentityProperty {
  coercion?: "@id" | "@vocab";
  reverse?: boolean;
  name: string;
  value: unknown;
  context: IdentityContext;
}

interface PendingDescription {
  value: unknown;
  context: IdentityContext;
  nodeContext?: IdentityContext;
  nest?: IdentityProperty[];
  reverse?: boolean;
  mapId?: string;
  mapType?: string;
  mapIndex?: IdentityProperty;
}

// Map labels are data, even if a label happens to be a defined term.
// ID, type and custom index maps can describe the child with their labels.
function queueValues(task: PendingDescription, definition: Json | undefined, pending: PendingDescription[]): unknown {
  const container = definition?.["@container"];
  const { value, context } = task;
  const containers = Array.isArray(container) ? container : [container];
  const graph = containers.includes("@graph");
  const map = containers.find((kind) => ["@index", "@language", "@id", "@type"].includes(kind));
  if (!map || !value || typeof value !== "object" || Array.isArray(value)) {
    // Index members independently. An anonymous graph has no ID of its own.
    if (value && typeof value === "object") pending.push(task);
    return graph ? undefined : value;
  }
  const values: unknown[] = [];
  for (const [key, item] of Object.entries(value)) {
    const label = property(key, context) === "@none" ? undefined : key;
    // A graph map names the graph itself, not the nodes it contains.
    if (graph) {
      if (map === "@id" && label !== undefined) {
        const reference = { "@id": label };
        values.push(reference);
        pending.push({ value: reference, context });
      }
    } else values.push(item);
    if (!item || typeof item !== "object") continue;
    const index = map === "@index" && !graph && label !== undefined ? definition?.["@index"] : undefined;
    const indexName = typeof index === "string" ? property(index, context) : null;
    const indexType = typeof index === "string" ? context.definitions.get(index)?.["@type"] : undefined;
    pending.push({
      ...task,
      value: item,
      mapIndex: indexName ? { name: indexName, value: label, context, coercion: indexType === "@id" || indexType === "@vocab" ? indexType : undefined } : undefined,
      mapId: map === "@id" && !graph ? label : undefined,
      mapType: map === "@type" ? label : undefined,
    });
  }
  return values;
}

// Type scopes apply to the node's values and ID references, but not to new nodes.
function isValueOrReference(entry: Json, context: IdentityContext): boolean {
  const keys = Object.keys(entry);
  return (keys.length === 1 && property(keys[0], context) === "@id") ||
    keys.some((key) => property(key, context) === "@value");
}

// Keep the selector's original objects as keys. Each description collects its
// own properties and those of @nest and @reverse maps in their local contexts.
function indexDescriptions(blocks: unknown[], documentBase: string): Map<Json, IdentityProperty[]> {
  const initial: IdentityContext = { base: documentBase, definitions: new Map(), terms: new Map(), prefixes: new Map() };
  const descriptions = new Map<Json, IdentityProperty[]>();
  const defaultIds = new Map<IdentityProperty[], IdentityProperty>();
  const pending: PendingDescription[] = blocks.map((value) => ({ value, context: initial }));
  while (pending.length) {
    const task = pending.pop()!;
    const { value, context, nodeContext, nest, reverse = false } = task;
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const item of value) pending.push({ ...task, value: item });
      continue;
    }
    const entry = value as Json;
    const inherited = nodeContext && !nest && !isValueOrReference(entry, context) ? nodeContext : context;
    const local = localContext(entry["@context"], inherited, documentBase);
    const active = typeContext(entry, local, documentBase, task.mapType);
    const setKey = (task.mapId !== undefined || task.mapType !== undefined || task.mapIndex) &&
      Object.keys(entry).find((key) => property(key, active) === "@set");
    if (setKey) {
      descriptions.set(entry, [{ name: "@set", value: entry[setKey], context: active }]);
      pending.push({ ...task, value: entry[setKey], context: active });
      continue;
    }
    const descendants = nest && nodeContext ? nodeContext : active.previous ?? active;
    const properties = nest ?? [];
    if (!nest) descriptions.set(entry, properties);
    for (const [key, raw] of Object.entries(entry)) {
      const definition = active.definitions.get(key);
      const name = property(key, active);
      if (name === null || name === "@context" || definition?.["@type"] === "@json") continue;
      const childScope = definition?.["@context"];
      const childContext = localContext(childScope, active, documentBase);
      const child = {
        value: raw,
        context: childContext,
        nodeContext: active === descendants ? undefined : localContext(childScope, descendants, documentBase),
      };
      if (name === "@nest" || name === "@reverse") {
        pending.push({ ...child, nest: properties, reverse: name === "@reverse" ? !reverse : reverse });
        continue;
      }
      const type = definition?.["@type"];
      properties.push({
        name,
        value: name === "@value" ? raw : queueValues(child, definition, pending),
        context: childContext,
        coercion: type === "@id" || type === "@vocab" ? type : undefined,
        // A reverse term inside an @reverse map restores the forward direction.
        reverse: reverse !== (typeof definition?.["@reverse"] === "string"),
      });
    }
    if (task.mapIndex) properties.push(task.mapIndex);
    if (task.mapId !== undefined) defaultIds.set(properties, { name: "@id", value: task.mapId, context });
  }
  // An explicit ID can be in a later @nest object and takes precedence over a map key.
  for (const [properties, id] of defaultIds) {
    if (!properties.some(({ name }) => name === "@id")) properties.push(id);
  }
  return descriptions;
}

const isIdentityUrl = (name: string) => name === "url" || /^https?:\/\/schema\.org\/url$/.test(name);

function resolveEventIdentities(blocks: unknown[], documentBase: string) {
  const descriptions = indexDescriptions(blocks, documentBase);
  const identities = new Map<Json, { subject?: string; urls: Set<string> }>();
  const bySubject = new Map<string, Set<string>>();

  function collectUrls(raw: unknown, context: IdentityContext, urls: Set<string>, useVocab = false): void {
    if (Array.isArray(raw)) {
      for (const item of raw) collectUrls(item, context, urls, useVocab);
    } else if (raw && typeof raw === "object") {
      for (const { name, value, context } of descriptions.get(raw as Json) ?? []) {
        if (name === "@list" || name === "@set") collectUrls(value, context, urls, useVocab);
        else if (name === "@id" || name === "@value") collectUrls(value, context, urls);
      }
    } else if (typeof raw === "string") {
      const href = resolveIdentity(raw, context, useVocab);
      if (href) urls.add(href);
    }
  }

  for (const [node, properties] of descriptions) {
    const id = properties.find(({ name, value }) => name === "@id" && typeof value === "string");
    const subject = typeof id?.value === "string" ? resolveIdentity(id.value, id.context) : undefined;
    // All descriptions of a named subject contribute to its URL evidence.
    let urls = subject ? bySubject.get(subject) : undefined;
    if (!urls) {
      urls = new Set<string>();
      if (subject) bySubject.set(subject, urls);
    }
    identities.set(node, { subject, urls });
    if (subject && !id?.reverse) urls.add(subject);
    for (const entry of properties) {
      const { name, value, context, coercion, reverse } = entry;
      if (entry !== id && !reverse && (name === "@id" || isIdentityUrl(name))) {
        collectUrls(value, context, urls, name !== "@id" && coercion === "@vocab");
      }
    }
  }

  function addReverseUrl(raw: unknown, context: IdentityContext, coercion: IdentityProperty["coercion"], url: string): void {
    if (Array.isArray(raw)) {
      for (const item of raw) addReverseUrl(item, context, coercion, url);
    } else if (typeof raw === "string" && coercion) {
      const subject = resolveIdentity(raw, context, coercion === "@vocab");
      if (subject) bySubject.get(subject)?.add(url);
    } else if (raw && typeof raw === "object") {
      const subject = identities.get(raw as Json)?.subject;
      if (subject) bySubject.get(subject)?.add(url);
      for (const { name, value, context } of descriptions.get(raw as Json) ?? []) {
        if (name === "@set") addReverseUrl(value, context, coercion, url);
      }
    }
  }

  // A reverse URL places the enclosing subject's ID on each referenced event.
  for (const [node, properties] of descriptions) {
    const url = identities.get(node)?.subject;
    if (!url) continue;
    for (const { name, value, context, coercion, reverse } of properties) {
      if (reverse && isIdentityUrl(name)) addReverseUrl(value, context, coercion, url);
    }
  }
  return identities;
}

/** Compare only identities expressed in the same Oztix URL format. */
function compareRequestedIdentity(link: OztixEventLink) {
  const isOutlet = (url: string) => /^\/outlet\/event\//i.test(new URL(url).pathname);
  const requestedOutlet = isOutlet(link.url);
  const requestedId = decodeUnreserved(link.id).toLowerCase();
  return (href: string) => {
    const resolved = URL.parse(href);
    if (!resolved) return undefined;
    resolved.pathname = decodeUnreserved(resolved.pathname);
    const identity = parseOztixUrl(resolved);
    if (identity?.kind !== "event" || isOutlet(identity.url) !== requestedOutlet) return undefined;
    return identity.id.toLowerCase() === requestedId ? "match" : "conflict";
  };
}

export type OztixExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | { kind: "access_restricted"; message: string }
  | undefined;

/** Extract Oztix structured Event JSON-LD if present; never let the JS shell title become a stub. */
export function oztixEvent(html: string, link: OztixEventLink, pageUrl = link.url): OztixExtractResult {
  const { blocks, documentBase } = oztixDocument(html, pageUrl);
  const identities = resolveEventIdentities(blocks, documentBase);
  const compareIdentity = compareRequestedIdentity(link);
  const analysis = analyzeJsonLdEvents(html, pageUrl, {
    blocks,
    documentBase,
    identify: (node) => identities.get(node),
    matchesRequested: (url) => compareIdentity(url) === "match",
  });
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: OZTIX_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind === "event") {
    const node = analysis.node;
    const identity = identities.get(node);
    if (!identity || [...identity.urls].some((url) => compareIdentity(url) === "conflict")) {
      return { kind: "not_event", message: OZTIX_NOT_EVENT_MESSAGE };
    }
    const rawName = str(node.name);
    const title = rawName ? cleanEventName(rawName) : undefined;
    const loc = Array.isArray(node.location) ? node.location[0] : node.location;
    const place = loc && typeof loc === "object" ? (loc as Json) : undefined;
    const addr = place?.address && typeof place.address === "object" ? (place.address as Json) : undefined;
    const timeZone = australianTimeZone(str(addr?.addressRegion)) ?? TIME_ZONE;
    const dateISO = localCalendarDate(node.startDate, timeZone);
    if (title && dateISO) {
      const venue = typeof loc === "string" ? str(loc) : str(place?.name);
      const city = str(addr?.addressLocality);
      const country = str(
        typeof addr?.addressCountry === "object" && addr.addressCountry ? (addr.addressCountry as Json).name : addr?.addressCountry,
      );
      const fact = (id: string, label: string, value = label, kept?: boolean): Fact => ({
        id,
        label,
        value,
        source: "Oztix",
        sourceUrl: link.url,
        confidence: 0.9,
        provenance: "live",
        ...(kept ? { kept: true } : {}),
      });
      const facts: Fact[] = [fact("date", shortDate(dateISO), dateISO, true)];
      const endISO = localCalendarDate(node.endDate, timeZone);
      if (endISO && endISO > dateISO) {
        facts.push(fact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`));
      }
      if (venue) facts.push(fact("venue", venue));
      if (city) facts.push(fact("city", city));
      if (country) facts.push(fact("country", country));
      const type = inferType(schemaTypes(node), `${title} ${str(node.description) ?? ""}`);
      return { kind: "ok", event: { type, title, venue, city, dateISO, sourceUrl: link.url, facts } };
    }
  }

  return {
    kind: "access_restricted",
    message: "Oztix event pages require a browser to load event details. Enter the event details to make your stub.",
  };
}
