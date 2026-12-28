import { html as htmlSpec, parse } from "parse5";
import type { EventData, EventType, Fact } from "../types";
import { australianTimeZone } from "./australianZones";
import { localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, decodeHtmlEntities, parseJsonLdBlocks } from "./jsonLd";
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

function documentBaseUrl(html: string, pageUrl: string): string {
  if (!/<base\b/i.test(html)) return pageUrl;
  // Walk in document order, excluding inert template contents and foreign elements.
  const pending = parse(html).childNodes.slice().reverse();
  while (pending.length) {
    const node = pending.pop()!;
    if (!("tagName" in node)) continue;
    if (node.tagName === "base" && node.namespaceURI === htmlSpec.NS.HTML) {
      const href = node.attrs.find((attr) => attr.name === "href")?.value;
      if (href !== undefined) {
        const base = URL.parse(href, pageUrl);
        return base && !["javascript:", "data:"].includes(base.protocol) ? base.href : pageUrl;
      }
    }
    for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]);
  }
  return pageUrl;
}

interface IdentityContext {
  base?: string;
  vocab?: string;
  jsonTerms: Set<string>;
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
function localContext(raw: unknown, inherited: IdentityContext, documentBase: string): IdentityContext {
  if (raw === undefined) return inherited;
  let { base, vocab, jsonTerms, terms, prefixes } = inherited;
  for (const entry of Array.isArray(raw) ? raw : [raw]) {
    if (entry === null) {
      base = documentBase;
      vocab = undefined;
      jsonTerms = new Set();
      terms = new Map();
      prefixes = new Map();
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    if (entry["@base"] === null) base = undefined;
    else if (typeof entry["@base"] === "string") base = URL.parse(entry["@base"], base)?.href;

    if (entry["@vocab"] === null) vocab = undefined;
    else if (typeof entry["@vocab"] === "string") {
      const value = entry["@vocab"];
      if (value.includes(":")) vocab = expandPrefix(value, prefixes);
      else if (vocab !== undefined) vocab += value;
      else vocab = URL.parse(value, base)?.href;
    }

    jsonTerms = new Set(jsonTerms);
    terms = new Map(terms);
    prefixes = new Map(prefixes);
    const definitions = new Map<string, string>();
    for (const [key, value] of Object.entries(entry)) {
      if (key.startsWith("@")) continue;
      terms.delete(key);
      prefixes.delete(key);
      const definition = value && typeof value === "object" ? value as Json : undefined;
      if (definition?.["@type"] === "@json") jsonTerms.add(key);
      else jsonTerms.delete(key);
      const id = definition ? definition["@id"] : value;
      // A null mapping excludes the key, even when its literal name is "url".
      if (id === null) terms.set(key, null);
      if (typeof id !== "string") continue;
      definitions.set(key, id);
      const prefix = definition?.["@prefix"] ?? (id.endsWith("/") || id.endsWith("#"));
      if (prefix) prefixes.set(key, id);
    }
    // Resolve alias chains once, including forward references, and stop on cycles.
    for (const key of definitions.keys()) {
      let id = key;
      const path: string[] = [];
      while (definitions.has(id)) {
        path.push(id);
        const next = definitions.get(id)!;
        definitions.delete(id);
        id = next;
      }
      const expanded = property(id, { vocab, jsonTerms, terms, prefixes });
      for (const alias of path) terms.set(alias, expanded);
    }
  }
  return { base, vocab, jsonTerms, terms, prefixes };
}

function property(key: string, context: IdentityContext): string | null {
  const term = context.terms.get(key);
  if (term !== undefined) return term;
  if (key.startsWith("@")) return key;
  if (key.includes(":")) return expandPrefix(key, context.prefixes);
  return (context.vocab ?? "") + key;
}

function resolveIdentity(raw: string, context: IdentityContext): string | undefined {
  const id = expandPrefix(raw.trim(), context.prefixes);
  return id.startsWith("_:") ? id : URL.parse(id, context.base)?.href;
}

// A nested node can describe the selected subject without being a standalone event.
// Walk the same parsed objects as the selector, carrying each enclosing context.
function indexDescriptions(blocks: unknown[], documentBase: string): Map<Json, IdentityContext> {
  const initial: IdentityContext = { base: documentBase, jsonTerms: new Set(), terms: new Map(), prefixes: new Map() };
  const contexts = new Map<Json, IdentityContext>();
  const pending = blocks.map((value) => ({ value, context: initial }));
  while (pending.length) {
    const { value, context } = pending.pop()!;
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const item of value) pending.push({ value: item, context });
      continue;
    }
    const entry = value as Json;
    const local = localContext(entry["@context"], context, documentBase);
    contexts.set(entry, local);
    for (const [key, child] of Object.entries(entry)) {
      // Skip context definitions and JSON literals when indexing descriptions.
      if (!child || typeof child !== "object" || local.jsonTerms.has(key)) continue;
      const name = property(key, local);
      if (name === null || name === "@context" || name === "@value") continue;
      pending.push({ value: child, context: local });
    }
  }
  return contexts;
}

/** Compare only identities expressed in the same Oztix URL format. */
function hasConflictingIdentity(node: Json, link: OztixEventLink, documentBase: string, blocks: unknown[]): boolean {
  const isOutlet = (url: string) => /^\/outlet\/event\//i.test(new URL(url).pathname);
  const requestedOutlet = isOutlet(link.url);
  const requestedId = decodeUnreserved(link.id).toLowerCase();
  const contexts = indexDescriptions(blocks, documentBase);

  function subject(entry: Json, context: IdentityContext): string | undefined {
    for (const [key, value] of Object.entries(entry)) {
      if (property(key, context) === "@id" && typeof value === "string") return resolveIdentity(value, context);
    }
  }

  function conflicts(raw: unknown, context: IdentityContext): boolean {
    if (Array.isArray(raw)) return raw.some((item) => conflicts(item, context));
    if (raw && typeof raw === "object") {
      const nested = contexts.get(raw as Json);
      if (!nested) return false;
      return Object.entries(raw).some(([key, value]) => {
        const name = property(key, nested);
        return name !== null && ["@id", "@value", "@set", "@list"].includes(name) && conflicts(value, nested);
      });
    }
    if (typeof raw !== "string") return false;
    const href = resolveIdentity(raw, context);
    const resolved = href && URL.parse(href);
    if (!resolved) return false;
    resolved.pathname = decodeUnreserved(resolved.pathname);
    const identity = parseOztixUrl(resolved);
    return identity?.kind === "event" && isOutlet(identity.url) === requestedOutlet &&
      identity.id.toLowerCase() !== requestedId;
  }

  const selectedContext = contexts.get(node);
  if (!selectedContext) return true;
  const selected = subject(node, selectedContext);
  for (const [entry, context] of contexts) {
    if (entry !== node && (!selected || subject(entry, context) !== selected)) continue;
    for (const [key, value] of Object.entries(entry)) {
      const name = property(key, context);
      if (name === null) continue;
      if ((name === "@id" || name === "url" || /^https?:\/\/schema\.org\/url$/.test(name)) && conflicts(value, context)) {
        return true;
      }
    }
  }
  return false;
}

export type OztixExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | { kind: "access_restricted"; message: string }
  | undefined;

/** Extract Oztix structured Event JSON-LD if present; never let the JS shell title become a stub. */
export function oztixEvent(html: string, link: OztixEventLink, pageUrl = link.url): OztixExtractResult {
  const blocks = parseJsonLdBlocks(html);
  const analysis = analyzeJsonLdEvents(html, pageUrl, blocks);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: OZTIX_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind === "event") {
    const node = analysis.node;
    if (hasConflictingIdentity(node, link, documentBaseUrl(html, pageUrl), blocks)) {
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
