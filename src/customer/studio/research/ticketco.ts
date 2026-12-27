import type { EventData, EventType, Fact } from "../types";
import { guessDateRangeFromText, localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, decodeHtmlEntities, htmlBaseUrl } from "./jsonLd";
import { cleanEventName } from "./names";

const ROOT_HOSTS = new Set(["ticketco.events", "www.ticketco.events"]);
const RESERVED_SUBDOMAINS = new Set(["www", "api", "assets", "cdn", "support", "help", "blog", "status", "admin"]);

const COUNTRY_TZ: Record<string, string> = {
  no: "Europe/Oslo",
  se: "Europe/Stockholm",
  dk: "Europe/Copenhagen",
  uk: "Europe/London",
  gb: "Europe/London",
  ie: "Europe/Dublin",
  pl: "Europe/Warsaw",
  de: "Europe/Berlin",
  nl: "Europe/Amsterdam",
};

export const TICKETCO_NOT_EVENT_MESSAGE =
  "Open a single TicketCo event page and copy its link. Listing and home pages cannot make a dated stub.";
export const TICKETCO_MULTI_EVENT_MESSAGE =
  "This TicketCo page lists several events. Open one event and copy its link.";

export interface TicketCoEventLink {
  kind: "event";
  tenant: string;
  country: string;
  lang: string;
  slug: string;
  timeZone: string;
  canonicalId: string;
  url: string;
}

export type TicketCoUrlMatch = TicketCoEventLink | { kind: "not_event"; message: string };

/** Classify and canonicalize TicketCo tenant event URLs offline before any fetch. */
export function parseTicketCoUrl(input: string | URL): TicketCoUrlMatch | undefined {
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
  const isRoot = ROOT_HOSTS.has(host);
  const tenant = !isRoot && host.endsWith(".ticketco.events") ? host.slice(0, -".ticketco.events".length) : undefined;
  if (!isRoot && (!tenant || !/^[a-z0-9-]+$/.test(tenant) || RESERVED_SUBDOMAINS.has(tenant))) {
    return undefined;
  }

  if (isRoot) {
    return { kind: "not_event", message: TICKETCO_NOT_EVENT_MESSAGE };
  }
  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: TICKETCO_NOT_EVENT_MESSAGE };
  }

  const m = /^\/([a-z]{2})\/([a-z]{2})\/e\/([^/]+)\/?$/i.exec(url.pathname);
  if (!m) {
    return { kind: "not_event", message: TICKETCO_NOT_EVENT_MESSAGE };
  }
  const country = m[1].toLowerCase();
  const lang = m[2].toLowerCase();
  const slug = m[3];
  return {
    kind: "event",
    tenant: tenant!,
    country,
    lang,
    slug,
    timeZone: COUNTRY_TZ[country] ?? "Europe/Oslo",
    canonicalId: `ticketco:${tenant}:${slug.toLowerCase()}`,
    url: `https://${host}/${country}/${lang}/e/${slug}`,
  };
}

type Json = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? decodeHtmlEntities(v) : undefined);

type Term = { iri?: string; scope?: unknown; prefix: boolean };
type IdentityContext = { terms: Map<string, Term>; base: string | undefined };

function expandTerm(key: string, terms: Map<string, Term>): string {
  const colon = key.indexOf(":");
  if (key.includes("://")) return key;
  if (colon < 0) return terms.get(key)?.iri ?? key;
  const prefix = terms.get(key.slice(0, colon));
  return prefix?.iri && prefix.prefix ? prefix.iri + key.slice(colon + 1) : key;
}

// Only interpret local identity terms. Never fetch a remote context to resolve a base.
function applyContext(active: IdentityContext, value: unknown): IdentityContext {
  if (Array.isArray(value)) return value.reduce<IdentityContext>(applyContext, active);
  if (value === null) return { ...active, terms: new Map() };
  if (typeof value === "string") {
    if (!/^https?:\/\/schema\.org\/?$/i.test(value)) return { ...active, base: undefined };
    const terms = new Map(active.terms);
    terms.set("schema", { iri: "https://schema.org/", prefix: true });
    terms.set("id", { iri: "@id", prefix: false });
    return { ...active, terms };
  }
  if (!value || typeof value !== "object") return active;
  const context = value as Json;
  const terms = new Map(active.terms);
  // Define dependencies first so compact IRIs can precede their prefix declaration.
  const pending = new Set(Object.keys(context).filter((key) => !key.startsWith("@")));
  function define(key: string) {
    if (!pending.delete(key)) return;
    const raw = context[key];
    const definition = raw && typeof raw === "object" ? raw as Json : undefined;
    const id = definition ? definition["@id"] : raw;
    let iri: string | undefined;
    if (typeof id === "string") {
      define(id.split(":")[0]);
      iri = expandTerm(id, terms);
    }
    terms.set(key, { iri, scope: definition?.["@context"], prefix: definition?.["@prefix"] !== false });
  }
  pending.forEach(define);
  let base = Object.hasOwn(context, "@import") ? undefined : active.base;
  if (Object.hasOwn(context, "@base")) {
    const raw = context["@base"];
    try {
      base = typeof raw === "string" ? new URL(raw, base).href : undefined;
    } catch {
      base = undefined;
    }
  }
  return { terms, base };
}

function nodeContext(active: IdentityContext, node: Json): IdentityContext {
  let context = applyContext(active, node["@context"]);
  const terms = context.terms;
  for (const type of [node["@type"]].flat()) {
    if (typeof type === "string") context = applyContext(context, terms.get(type)?.scope);
  }
  return context;
}

type Property = { key: string; iri: string; value: unknown; context: IdentityContext };
type Description = { node: Json; graph: string | Json; properties: Property[]; ids: string[]; valid: boolean };

function resolveIdentity(value: unknown, context: IdentityContext): URL | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    const raw = value.trim();
    return new URL(raw.includes(":") ? expandTerm(raw, context.terms) : raw, context.base);
  } catch {
    return undefined;
  }
}

// @nest groups properties of this node, even when the grouping term has its own scope.
function describe(node: Json, active: IdentityContext, graph: string | Json): Description {
  const properties: Property[] = [];
  const ids: string[] = [];
  let valid = true;
  function addGroup(group: Json, inherited: IdentityContext) {
    const context = nodeContext(inherited, group);
    for (const [key, value] of Object.entries(group)) {
      if (key === "@context") continue;
      const iri = expandTerm(key, context.terms);
      const scoped = applyContext(context, context.terms.get(key)?.scope);
      if (iri === "@nest") {
        for (const nested of Array.isArray(value) ? value : [value]) {
          if (!nested || typeof nested !== "object" || Array.isArray(nested)) valid = false;
          else addGroup(nested as Json, scoped);
        }
        continue;
      }
      if (iri === "@id") {
        const id = resolveIdentity(value, scoped);
        if (id) ids.push(id.href);
        else valid = false;
      }
      properties.push({ key, iri, value, context: scoped });
    }
  }
  addGroup(node, active);
  return { node, graph, properties, ids, valid };
}

function matchesIdentities(description: Description, link: TicketCoEventLink): boolean {
  function matches(value: unknown, context: IdentityContext): boolean {
    if (Array.isArray(value)) return value.length > 0 && value.every((item) => matches(item, context));
    if (value && typeof value === "object") {
      const reference = describe(value as Json, context, description.graph);
      return reference.ids.length > 0 && matchesIdentities(reference, link);
    }
    const url = resolveIdentity(value, context);
    const identity = url && parseTicketCoUrl(url);
    return identity?.kind === "event" && identity.canonicalId === link.canonicalId;
  }
  return description.valid && description.properties.every(({ key, iri, value, context }) => {
    if (key !== "url" && iri !== "@id" && iri !== "url" && !/^https?:\/\/schema\.org\/url$/.test(iri)) return true;
    return matches(value, context);
  });
}

function matchesEvent(blocks: unknown[], event: Json, link: TicketCoEventLink, base: string | undefined): boolean {
  const descriptions: Description[] = [];
  function visit(value: unknown, context: IdentityContext, graph: string | Json, topLevel = false) {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, context, graph, topLevel);
      return;
    }
    if (!value || typeof value !== "object") return;
    const current = describe(value as Json, context, graph);
    if (current.node === event || current.ids.length) descriptions.push(current);
    for (const property of current.properties) {
      if (property.iri === "@value") continue;
      let childGraph = graph;
      // Only a top-level @graph wrapper without other properties is transparent.
      if (property.iri === "@graph" && (!topLevel || current.properties.length > 1)) {
        childGraph = current.ids[0] ?? current.node;
      }
      visit(property.value, property.context, childGraph);
    }
  }
  visit(blocks, { terms: new Map(), base }, "", true);
  const selected = descriptions.find(({ node }) => node === event);
  if (!selected || !matchesIdentities(selected, link)) return false;
  // Compare complete node IRIs, including fragments, to keep organizers and
  // other entities on the same event page independent.
  for (const other of descriptions) {
    if (other === selected || other.graph !== selected.graph) continue;
    if (other.ids.some((id) => selected.ids.includes(id)) && !matchesIdentities(other, link)) return false;
  }
  return true;
}

const shortDate = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function metaTag(html: string, key: string): string | undefined {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]*content=["']([^"']*)["']`, "i");
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${escaped}["']`, "i");
  const m = re1.exec(html) ?? re2.exec(html);
  return m?.[1] ? decodeHtmlEntities(m[1]).trim() : undefined;
}

function titleTag(html: string): string | undefined {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m?.[1] ? decodeHtmlEntities(m[1].replace(/\s+/g, " ")).trim() : undefined;
}

function inferType(text: string): EventType {
  const lower = text.toLowerCase();
  if (/\bconcert\b|\bkonsert\b|\btour\b|\bfestival\b|\blive\b|\btribute\b/i.test(lower)) return "concert";
  if (/\bstandup\b|\bcomedy\b|\bteater\b|\btheatre\b|\bshow\b/i.test(lower)) return "show";
  return "generic";
}

function extractCityFromDescription(desc: string | undefined): string | undefined {
  if (!desc) return undefined;
  const pinMatch = /📍\s*([^,\n🎟️]+),\s*([A-Za-zÀ-ÖØ-öø-ÿ -]{2,40}?)(?=\s*(?:🎟️|$|\n))/.exec(desc);
  if (pinMatch?.[2]) return pinMatch[2].trim();
  return undefined;
}

export type TicketCoExtractResult =
  | { kind: "ok"; event: EventData; dateConfidence?: number }
  | { kind: "not_event"; message: string }
  | { kind: "access_restricted"; message: string; suggestedTitle?: string }
  | undefined;

/**
 * Extract TicketCo event details:
 * 1. Refuse multi-Event listing pages (`multi_event`).
 * 2. Parse Event JSON-LD if present, converting UTC timestamps to Europe/Oslo or Europe/London.
 * 3. Otherwise parse TicketCo's structured `<strong>DD Mon YYYY</strong>` date widget and `.js-google-map` venue.
 * 4. If no dated structured block exists (e.g., slug/title date mismatch with no year), return manual fallback without inventing a date.
 */
export function ticketcoEvent(html: string, link: TicketCoEventLink, documentUrl = link.url): TicketCoExtractResult {
  const analysis = analyzeJsonLdEvents(html, documentUrl);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: TICKETCO_MULTI_EVENT_MESSAGE };
  }

  const fact = (id: string, label: string, value = label, confidence = 0.9, kept?: boolean): Fact => ({
    id,
    label,
    value,
    source: "TicketCo",
    sourceUrl: link.url,
    confidence,
    provenance: "live",
    ...(kept ? { kept: true } : {}),
  });

  if (analysis.kind === "event") {
    const node = analysis.node;
    if (!matchesEvent(analysis.blocks, node, link, htmlBaseUrl(html, documentUrl))) {
      return { kind: "not_event", message: TICKETCO_NOT_EVENT_MESSAGE };
    }
    const rawName = str(node.name);
    const title = rawName ? cleanEventName(rawName) : undefined;
    const dateISO = localCalendarDate(node.startDate, link.timeZone);
    if (!title || !dateISO) return undefined;
    const loc = Array.isArray(node.location) ? node.location[0] : node.location;
    const place = loc && typeof loc === "object" ? (loc as Json) : undefined;
    const venue = typeof loc === "string" ? str(loc) : str(place?.name);
    const addr = place?.address && typeof place.address === "object" ? (place.address as Json) : undefined;
    const city = str(addr?.addressLocality);
    const facts: Fact[] = [fact("date", shortDate(dateISO), dateISO, 0.9, true)];
    const endISO = localCalendarDate(node.endDate, link.timeZone);
    if (endISO && endISO > dateISO) {
      facts.push(fact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`));
    }
    if (venue) facts.push(fact("venue", venue));
    if (city) facts.push(fact("city", city));
    return {
      kind: "ok",
      event: { type: inferType(`${title} ${str(node.description) ?? ""}`), title, venue, city, dateISO, sourceUrl: link.url, facts },
    };
  }

  const rawOgTitle = metaTag(html, "og:title")?.replace(/\s*@TicketCo\s*$/i, "").trim();
  const title = rawOgTitle || titleTag(html);
  if (!title || /^TicketCo$/i.test(title)) return undefined;

  // TicketCo event pages with active dates emit a structured header:
  // <h3 ...><span>Friday</span> <strong>25 Dec 2026</strong> ...</h3> [Ends ... <strong>26 Dec 2026</strong>]
  let dateISO: string | undefined;
  for (const h3Match of html.matchAll(/<h3\b[^>]*>([\s\S]{0,400}?)<\/h3>/gi)) {
    for (const strongMatch of h3Match[1].matchAll(/<strong\b[^>]*>\s*([^<]{6,32}?)\s*<\/strong>/gi)) {
      const guess = guessDateRangeFromText(decodeHtmlEntities(strongMatch[1]));
      if (guess?.startISO) {
        dateISO = guess.startISO;
        break;
      }
    }
    if (dateISO) break;
  }

  const mapVenue = /class=['"][^'"]*js-google-map[^'"]*['"][^>]*data-location-name=['"]([^'"]+)['"]/i.exec(html)?.[1];
  const venue = mapVenue ? decodeHtmlEntities(mapVenue).trim() : undefined;
  const desc = metaTag(html, "og:description") ?? metaTag(html, "Description");
  const city = extractCityFromDescription(desc);

  if (!dateISO) {
    return {
      kind: "access_restricted",
      suggestedTitle: cleanEventName(title),
      message: "TicketCo didn't include a full calendar date for this event. Enter the event details to make your stub.",
    };
  }

  const endWidget = /Ends\s+(?:[A-Za-z]+\s+)?<strong>\s*([^<]{6,32}?)\s*<\/strong>/i.exec(html);
  const endGuess = endWidget?.[1] ? guessDateRangeFromText(decodeHtmlEntities(endWidget[1])) : undefined;
  const endISO = endGuess?.startISO && endGuess.startISO > dateISO ? endGuess.startISO : undefined;

  const facts: Fact[] = [fact("date", shortDate(dateISO), dateISO, 0.85, true)];
  if (endISO) {
    facts.push(fact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`, 0.85));
  }
  if (venue) facts.push(fact("venue", venue, venue, 0.85));
  if (city) facts.push(fact("city", city, city, 0.8));

  return {
    kind: "ok",
    dateConfidence: 0.85,
    event: {
      type: inferType(`${title} ${desc ?? ""}`),
      title: cleanEventName(title),
      venue,
      city,
      dateISO,
      sourceUrl: link.url,
      facts,
    },
  };
}
