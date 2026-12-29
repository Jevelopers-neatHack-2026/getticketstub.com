import { parse, type DefaultTreeAdapterMap } from "parse5";
import type { EventData, EventType, Fact } from "../types";
import { localCalendarDate } from "./dates";
import { decodeHtmlEntities, isJsonLdEvent } from "./jsonLd";
import { cleanEventName } from "./names";

const HOSTS = new Set(["eplus.jp", "www.eplus.jp"]);
const TIME_ZONE = "Asia/Tokyo";
const schemaKeys = (name: string) => [name, `http://schema.org/${name}`, `https://schema.org/${name}`];
const URL_KEYS = new Set(schemaKeys("url"));
const FALLBACK_KEYS = new Set(["@graph", ...schemaKeys("mainEntity"), ...schemaKeys("subEvent")]);

export const EPLUS_NOT_EVENT_MESSAGE =
  "Open a single eplus event detail page (/sf/detail/...) and copy its link. Catalogue, search, genre, and account pages cannot make a dated stub.";

export interface EplusEventLink {
  kind: "event";
  code: string;
  perf?: string;
  canonicalId: string;
  url: string;
}

export type EplusUrlMatch = EplusEventLink | { kind: "not_event"; message: string };

/** Classify and canonicalize eplus.jp `/sf/detail/{code}` links offline. `ib.eplus.jp` remains unrecognized until verified. */
export function parseEplusUrl(input: string | URL): EplusUrlMatch | undefined {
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
    return { kind: "not_event", message: EPLUS_NOT_EVENT_MESSAGE };
  }
  const m = /^\/sf\/detail\/([0-9]+)(?:-([A-Za-z0-9]+))?\/?$/.exec(url.pathname);
  if (!m) {
    return { kind: "not_event", message: EPLUS_NOT_EVENT_MESSAGE };
  }
  const [, code, perf] = m;
  return {
    kind: "event",
    code,
    ...(perf ? { perf } : {}),
    canonicalId: perf ? `eplus:event:${code}-${perf}` : `eplus:event:${code}`,
    url: `https://eplus.jp/sf/detail/${code}${perf ? `-${perf}` : ""}`,
  };
}

type Json = Record<string, unknown>;
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? decodeHtmlEntities(v).replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim() : undefined;

const shortDate = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function schemaTypes(node: Json, context?: JsonLdContext): string[] {
  const values = context
    ? Object.entries(node).filter(([key]) => expandProperty(key, context.terms) === "@type" && !context.terms[key]?.json).map(([, value]) => value)
    : [node["@type"]];
  return values.flatMap((raw) => Array.isArray(raw) ? raw : [raw])
    .filter((t): t is string => typeof t === "string")
    .map((t) => {
      if (!context) return t;
      const expanded = expandProperty(t, context.terms);
      return expanded === t && context.vocab && !t.includes(":") && !t.startsWith("@")
        ? `${context.vocab}${t}` : expanded;
    })
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.replace(/^https?:\/\/schema\.org\//, ""));
}

function inferType(types: string[], text: string): EventType {
  if (types.some((t) => /MusicEvent|Festival/.test(t))) return "concert";
  if (types.some((t) => /SportsEvent/.test(t))) return "game";
  if (types.some((t) => /TheaterEvent|ComedyEvent|DanceEvent|ScreeningEvent/.test(t))) return "show";
  if (/ライブ|コンサート|フェス|ツアー|音楽|\bconcert\b|\bfestival\b|\blive\b/i.test(text)) return "concert";
  if (/舞台|演劇|ミュージカル|お笑い|公演|ショー|\bshow\b/i.test(text)) return "show";
  return "generic";
}

function performanceDateTime(value: unknown): { dateISO: string; label: string } | undefined {
  const dateISO = localCalendarDate(value, TIME_ZONE);
  if (!dateISO || typeof value !== "string") return undefined;
  const input = value.trim();
  const time = /T([01]\d|2[0-3]):([0-5]\d)/.exec(input);
  if (!time) return { dateISO, label: dateISO };
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/.test(input)) {
    return { dateISO, label: `${dateISO} ${time[1]}:${time[2]}` };
  }
  const instant = new Date(input);
  if (!Number.isFinite(instant.getTime())) return undefined;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;
  const tokyoDate = `${part("year")}-${part("month")}-${part("day")}`;
  return { dateISO: tokyoDate, label: `${tokyoDate} ${part("hour")}:${part("minute")}` };
}

function extractCityFromTitle(html: string): string | undefined {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!m?.[1]) return undefined;
  const title = decodeHtmlEntities(m[1]).replace(/\u00a0/g, " ");
  const paren = /[（(]([^()（）]{1,24})[）)]\s*[-－—|｜]\s*イープラス/.exec(title);
  return paren?.[1]?.trim();
}

export type EplusExtractResult =
  | { kind: "ok"; event: EventData; dateConfidence?: number }
  | { kind: "not_event"; message: string }
  | undefined;

function readDocument(html: string, documentUrl: string) {
  const blocks: unknown[] = [];
  let baseUrl: string | undefined;
  const nodes: DefaultTreeAdapterMap["node"][] = [parse(html)];
  while (nodes.length) {
    const node = nodes.pop()!;
    // Template content is a separate, inactive fragment.
    if ("childNodes" in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) nodes.push(node.childNodes[i]);
    }
    if (!("tagName" in node) || node.namespaceURI !== "http://www.w3.org/1999/xhtml") continue;
    if (node.tagName === "script") {
      const type = node.attrs.find((attr) => attr.name === "type")?.value;
      if (type?.trim().toLowerCase() !== "application/ld+json") continue;
      const text = node.childNodes.map((child) => "value" in child ? child.value : "").join("");
      try {
        blocks.push(JSON.parse(text.trim()));
      } catch {
        // Ignore malformed JSON-LD blocks.
      }
    }
    if (node.tagName !== "base" || baseUrl !== undefined) continue;
    const href = node.attrs.find((attr) => attr.name === "href");
    if (!href) continue;
    try {
      const base = new URL(href.value, documentUrl);
      baseUrl = base.protocol === "data:" || base.protocol === "javascript:" ? documentUrl : base.href;
    } catch {
      baseUrl = documentUrl;
    }
  }
  return { baseUrl: baseUrl ?? documentUrl, blocks };
}

interface JsonLdTerm {
  iri: string | undefined;
  prefix?: boolean;
  json?: boolean;
  scope?: unknown;
}

interface JsonLdContext {
  base: string | undefined;
  vocab?: string;
  terms: Readonly<Record<string, JsonLdTerm | undefined>>;
}

const EMPTY_TERMS: JsonLdContext["terms"] = Object.create(null);
const compactIri = (value: string) => /^([^:]+):(?!\/\/)(.*)$/.exec(value);

function expandProperty(key: string, terms: JsonLdContext["terms"], defining?: string): string | undefined {
  const term = key === defining ? undefined : terms[key];
  if (term) return term.iri;
  const compact = compactIri(key);
  if (!compact) return key;
  const prefix = terms[compact[1]];
  return prefix?.prefix ? `${prefix.iri}${compact[2]}` : key;
}

function localTerms(entry: Json, inherited: JsonLdContext["terms"], vocab: string | undefined) {
  const pending = new Map<string, JsonLdTerm>();
  for (const [key, value] of Object.entries(entry)) {
    if (key.startsWith("@")) continue;
    const definition = value && typeof value === "object" && !Array.isArray(value) ? value as Json : undefined;
    const id = definition ? (Object.hasOwn(definition, "@id") ? definition["@id"] : key) : value;
    pending.set(key, {
      iri: typeof id === "string" ? id : undefined,
      prefix: definition ? definition["@prefix"] === true : undefined,
      json: definition?.["@type"] === "@json",
      scope: definition?.["@context"],
    });
  }
  if (!pending.size) return inherited;

  // Share inherited terms without copying them into every nested context.
  const terms: Record<string, JsonLdTerm | undefined> = Object.create(inherited);
  for (const key of pending.keys()) terms[key] = { iri: undefined };
  // Resolve same-context dependencies before their aliases, regardless of key order.
  // Keep this iterative for deeply chained or cyclic definitions from a page.
  for (const root of pending.keys()) {
    const chain = new Set<string>();
    let key = root;
    while (pending.has(key) && !chain.has(key)) {
      chain.add(key);
      const id = pending.get(key)?.iri;
      if (!id) break;
      const dependency = id !== key && pending.has(id) ? id : compactIri(id)?.[1] ?? id;
      if (dependency === key) break;
      key = dependency;
    }
    for (const name of [...chain].reverse()) {
      const term = pending.get(name)!;
      pending.delete(name);
      const id = term.iri;
      if (!id) continue;
      const iri = expandProperty(id, terms, name);
      const expanded = iri === id && vocab && !id.includes(":") && !id.startsWith("@") ? `${vocab}${id}` : iri;
      const prefix = !!expanded && (term.prefix ?? /[:/?#\[\]@]$/.test(expanded));
      terms[name] = { ...term, iri: expanded, prefix };
    }
  }
  return terms;
}

function localContext(context: unknown, inherited: JsonLdContext, documentBase: string): JsonLdContext {
  let active = inherited;
  for (const entry of Array.isArray(context) ? context : [context]) {
    if (entry === null) {
      active = { base: documentBase, terms: EMPTY_TERMS };
    } else if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const definition = entry as Json;
      let { base, vocab } = active;
      try {
        if (Object.hasOwn(definition, "@base")) {
          base = typeof definition["@base"] === "string" ? new URL(definition["@base"], base).href : undefined;
        }
      } catch {
        base = undefined;
      }
      if (Object.hasOwn(definition, "@vocab")) {
        vocab = typeof definition["@vocab"] === "string" ? expandProperty(definition["@vocab"], active.terms) : undefined;
      }
      active = { base, vocab, terms: localTerms(definition, active.terms, vocab) };
    }
  }
  return active;
}

// JSON arrays have ordered index keys. Object members can appear in any order.
function sameDetails(left: unknown, right: unknown): boolean {
  const pending: [unknown, unknown][] = [[left, right]];
  while (pending.length) {
    const [a, b] = pending.pop()!;
    if (a === b) continue;
    if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    for (const key of keys) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
      pending.push([(a as Json)[key], (b as Json)[key]]);
    }
  }
  return true;
}

function resolveReference(raw: string, baseUrl: string | undefined): URL | undefined {
  try {
    if (/^(?:www\.)?eplus\.jp\.?(?=[:/?#]|$)/i.test(raw)) return new URL(`https://${raw}`);
    return new URL(raw, baseUrl);
  } catch {
    return undefined;
  }
}

interface JsonLdId {
  raw: string | null;
  resolved?: URL;
}

function readNodeId(entries: [string, unknown][], context: JsonLdContext): JsonLdId | null | undefined {
  let id: JsonLdId | undefined;
  for (const [key, value] of entries) {
    if (expandProperty(key, context.terms) !== "@id") continue;
    // Multiple properties expanding to @id make the identifier ambiguous.
    if (id || context.terms[key]?.json) return null;
    if (value === null) {
      id = { raw: null };
    } else if (typeof value === "string") {
      const raw = value.trim();
      id = { raw, resolved: resolveReference(raw, context.base) };
    } else {
      return null;
    }
  }
  return id;
}

/** Extract eplus event performances with explicit multi-performance choice and Tokyo local dates. */
export function eplusEvent(html: string, link: EplusEventLink, pageUrl = link.url): EplusExtractResult {
  const { blocks, baseUrl } = readDocument(html, pageUrl);

  const nodeInfo = new Map<Json, { context: JsonLdContext; id: ReturnType<typeof readNodeId> }>();
  const jsonLiterals = new Set<unknown>();
  const compatible = (a: EplusEventLink, b: EplusEventLink): boolean => {
    if (a.code !== b.code) return false;
    if (!a.perf || !b.perf || a.perf === b.perf) return true;
    const parentOf = (parent: string, child: string) =>
      /^P003\d{4}$/.test(parent) && new RegExp(`^${parent}P021\\d{3}$`).test(child);
    return parentOf(a.perf, b.perf) || parentOf(b.perf, a.perf);
  };
  // A second definition may supply a URL without repeating the Event type.
  // Keep the full resolved ID (including its fragment) as the identity key.
  const identity = (node: Json) => nodeInfo.get(node)?.id?.resolved?.href ?? node;
  // Discover events throughout the active JSON-LD tree, including mainEntity.
  // Keep document order for selection and collect untyped split definitions too.
  const allNodes: Json[] = [];
  const treeNodes: Json[] = [];
  const fallbackNodes = new Set<Json>();
  const rootContext: JsonLdContext = { base: baseUrl, terms: EMPTY_TERMS };
  const pending = blocks.reverse().map((value) => ({ value, context: rootContext, allowFallback: true }));
  while (pending.length) {
    const { value, context, allowFallback } = pending.pop()!;
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i--) pending.push({ value: value[i], context, allowFallback });
      continue;
    }
    const node = value as Json;
    const active = localContext(node["@context"], context, baseUrl);
    const children = Object.entries(node);
    nodeInfo.set(node, { context: active, id: readNodeId(children, active) });
    if (children.some(([key, entry]) => entry === "@json" && expandProperty(key, active.terms) === "@type")) {
      jsonLiterals.add(node);
    }
    // Retain the context for a scalar URL value object, but never collect a literal as a node.
    if (children.some(([key]) => expandProperty(key, active.terms) === "@value")) continue;
    treeNodes.push(node);
    if (allowFallback) fallbackNodes.add(node);
    if (isJsonLdEvent({ "@type": schemaTypes(node, active) })) allNodes.push(node);

    for (let i = children.length - 1; i >= 0; i--) {
      const [key, child] = children[i];
      if (!child || typeof child !== "object") continue;
      const property = expandProperty(key, active.terms);
      const term = active.terms[key];
      if (property === undefined || property === "@context" || term?.json) continue;
      // Scan every branch for identifiers, but only follow event-bearing paths for unidentified dates.
      pending.push({
        value: child,
        context: localContext(term?.scope, active, baseUrl),
        allowFallback: allowFallback && FALLBACK_KEYS.has(property),
      });
    }
  }
  if (!allNodes.length) return undefined;
  const definitions = new Map<string | Json, Json[]>();
  for (const event of allNodes) definitions.set(identity(event), []);
  for (const node of treeNodes) definitions.get(identity(node))?.push(node);

  // Conflicting values cannot safely describe one performance. Ignore that
  // identity rather than choosing a value based on definition order.
  const combineDetails = (nodes: Json[]): Json | undefined => {
    const combined: Json = {};
    for (const field of ["name", "startDate", "location", "description"]) {
      const keys = schemaKeys(field);
      const values = nodes
        .flatMap((node) => {
          const { terms } = nodeInfo.get(node)!.context;
          return Object.entries(node)
            .filter(([key]) => {
              const property = expandProperty(key, terms);
              return property !== undefined && keys.includes(property) && !terms[key]?.json;
            })
            .map(([, value]) => value);
        })
        .filter((value) => value != null && value !== "" && !jsonLiterals.has(value));
      if (values.some((value) => !sameDetails(value, values[0]))) return;
      if (values.length) combined[field] = values[0];
    }
    combined["@type"] = [...new Set(nodes.flatMap((node) => schemaTypes(node, nodeInfo.get(node)!.context)))];
    return combined;
  };

  let hasReferences = false;
  const classify = (nodes: Json[]) => {
    const refs: EplusEventLink[] = [];
    const addReference = (ref: EplusEventLink) => {
      if (!compatible(ref, link) || refs.some((other) => !compatible(ref, other))) return false;
      if (!refs.some((other) => other.canonicalId === ref.canonicalId)) refs.push(ref);
      return true;
    };

    for (const node of nodes) {
      const { context, id } = nodeInfo.get(node)!;
      if (id === null || id?.raw) {
        hasReferences = true;
        if (!id?.raw || (!id.resolved && context.base === undefined)) return;
        const parsed = id.resolved && !id.raw.startsWith("#") ? parseEplusUrl(id.resolved) : undefined;
        if (parsed?.kind === "event" && !addReference(parsed)) return;
      }

      const validUrl = (value: unknown) => {
        if (value == null || (typeof value === "string" && !value.trim())) return true;
        // Even an unsupported URL prevents fallback to unidentified events on this page.
        hasReferences = true;
        let raw: unknown = value;
        let identifier: JsonLdId | undefined;
        let base = context.base;
        if (typeof value === "object") {
          const ref = value as Json;
          const info = nodeInfo.get(ref);
          if (!info || info.id === null || jsonLiterals.has(ref)) return false;
          const literals: unknown[] = [];
          for (const [key, entry] of Object.entries(ref)) {
            if (expandProperty(key, info.context.terms) === "@value") literals.push(entry);
          }
          if (literals.length > 1 || (literals.length && info.id)) return false;
          identifier = info.id;
          raw = identifier ? identifier.raw : literals[0];
          base = info.context.base;
        }
        if (typeof raw !== "string") return false;
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith("#")) return false;
        const resolved = identifier ? identifier.resolved : resolveReference(trimmed, base);
        const parsed = resolved && parseEplusUrl(resolved);
        return parsed?.kind === "event" && addReference(parsed);
      };
      for (const [key, value] of Object.entries(node)) {
        const property = expandProperty(key, context.terms);
        if (property === undefined || !URL_KEYS.has(property)) continue;
        if (context.terms[key]?.json) {
          hasReferences = true;
          return;
        }
        if (!(Array.isArray(value) ? value : [value]).every(validUrl)) return;
      }
    }
    if (!refs.length) return;
    if (link.perf && /^P003\d{4}$/.test(link.perf) && refs.some((ref) => ref.perf && ref.perf !== link.perf)) {
      // A child reference is more specific than a group reference on the same event.
      return "grouped";
    } else if (!link.perf || refs.some((ref) => ref.perf === link.perf)) {
      return "exact";
    }
  };
  const ranks = new Map<string | Json, ReturnType<typeof classify>>();
  for (const [key, nodes] of definitions) ranks.set(key, classify(nodes));
  const matches: Json[] = [];
  const grouped: Json[] = [];
  const combinedNodes: Json[] = [];
  for (const [key, nodes] of definitions) {
    if (nodes.some((node) => fallbackNodes.has(node) && isJsonLdEvent({ "@type": schemaTypes(node, nodeInfo.get(node)!.context) }))) {
      const fallback = combineDetails(nodes.filter((node) => fallbackNodes.has(node)));
      if (fallback) combinedNodes.push(fallback);
    }
    const combined = combineDetails(nodes);
    if (!combined) continue;
    const rank = ranks.get(key);
    if (rank === "exact") matches.push(combined);
    if (rank === "grouped") grouped.push(combined);
  }
  const selectPerformances = (nodes: Json[]) => {
    const datedPerformances = nodes.flatMap((node) => {
      const dateTime = performanceDateTime(node.startDate);
      return dateTime ? [{ node, ...dateTime }] : [];
    });
    // Only the primary needs a title. Keep the other dates available as choices.
    for (const primary of datedPerformances) {
      const rawName = str(primary.node.name);
      const title = rawName ? cleanEventName(rawName) : undefined;
      if (title) return { primary, title, datedPerformances };
    }
  };
  const selected = hasReferences
    ? selectPerformances(matches) ?? selectPerformances(grouped)
    : selectPerformances(combinedNodes);
  if (!selected) return undefined;
  const { primary, title, datedPerformances } = selected;

  const uniqueDates = [...new Set(datedPerformances.map((p) => p.dateISO))].sort();
  const uniquePerfLabels = [...new Set(datedPerformances.map((p) => p.label))].sort();
  const multiDates = uniqueDates.length > 1;
  const multiPerfs = uniquePerfLabels.length > 1;

  const loc = Array.isArray(primary.node.location) ? primary.node.location[0] : primary.node.location;
  const place = loc && typeof loc === "object" ? (loc as Json) : undefined;
  const venue = typeof loc === "string" ? str(loc) : str(place?.name);
  const addr = place?.address && typeof place.address === "object" ? (place.address as Json) : undefined;
  const city = str(addr?.addressLocality) ?? extractCityFromTitle(html) ?? str(addr?.addressRegion);
  const country = str(
    typeof addr?.addressCountry === "object" && addr.addressCountry ? (addr.addressCountry as Json).name : addr?.addressCountry,
  );

  const fact = (id: string, label: string, value = label, confidence = 0.9, kept?: boolean): Fact => ({
    id,
    label,
    value,
    source: "eplus",
    sourceUrl: link.url,
    confidence,
    provenance: "live",
    ...(kept ? { kept: true } : {}),
  });

  const dateConfidence = multiDates ? 0.7 : 0.9;
  const facts: Fact[] = [
    {
      ...fact("date", shortDate(primary.dateISO), primary.dateISO, dateConfidence, !multiDates),
      ...(multiDates ? { alternatives: uniqueDates } : {}),
    },
  ];
  if (multiDates) {
    const first = uniqueDates[0];
    const last = uniqueDates[uniqueDates.length - 1];
    facts.push(fact("date_range", `${shortDate(first)} – ${shortDate(last)}`, `${first} – ${last}`, dateConfidence));
  }
  if (multiPerfs) {
    facts.push({
      ...fact("performance", `${uniquePerfLabels.length} performances`, primary.label, 0.65),
      alternatives: uniquePerfLabels,
    });
  }
  if (venue) facts.push(fact("venue", venue));
  if (city) facts.push(fact("city", city));
  if (country) facts.push(fact("country", country));

  const type = inferType(schemaTypes(primary.node), `${title} ${str(primary.node.description) ?? ""}`);
  return {
    kind: "ok",
    dateConfidence,
    event: { type, title, venue, city, dateISO: primary.dateISO, sourceUrl: link.url, facts },
  };
}
