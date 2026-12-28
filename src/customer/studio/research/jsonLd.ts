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

// Retain the local context for each parsed node without changing its mapped data.
const nodeBases = new WeakMap<Json, string | null>();

function localBase(context: unknown, inherited: string | null, documentUrl: string): string | null {
  if (Array.isArray(context)) return context.reduce((base, item) => localBase(item, base, documentUrl), inherited);
  if (context === null) return documentUrl;
  if (!context || typeof context !== "object") return inherited; // Remote contexts are not fetched.
  const base = (context as Json)["@base"];
  if (base === null) return null;
  if (typeof base !== "string") return inherited;
  return URL.parse(base, inherited ?? documentUrl)?.href ?? inherited;
}

export function resolveJsonLdId(raw: string, node: Json, documentUrl: string): string | undefined {
  const base = nodeBases.has(node) ? nodeBases.get(node) : documentUrl;
  return (base === null ? URL.parse(raw) : URL.parse(raw, base))?.href;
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

function eventDistinctKey(node: Json, pageUrl: string): string {
  for (const [raw, isId] of [[node.url, false], [node["@id"], true]] as const) {
    if (typeof raw === "string" && raw.trim()) {
      try {
        const u = new URL(isId ? resolveJsonLdId(raw.trim(), node, pageUrl) ?? raw.trim() : new URL(raw.trim(), pageUrl).href);
        return `${u.origin.toLowerCase()}${u.pathname.replace(/\/+$/, "") || "/"}${u.hash}`;
      } catch {
        return raw.trim();
      }
    }
  }
  return `${typeof node.name === "string" ? node.name.trim() : ""}|${typeof node.startDate === "string" ? node.startDate.trim() : ""}`;
}

function nodeMatchesTargets(node: Json, pageUrl: string, targets: Set<string>): boolean {
  for (const [raw, isId] of [[node.url, false], [node["@id"], true]] as const) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const resolved = isId ? resolveJsonLdId(raw.trim(), node, pageUrl) : raw.trim();
    const norm = resolved ? normalizePathUrl(resolved, pageUrl) : undefined;
    if (norm && targets.has(norm)) return true;
  }
  return false;
}

// Entity identity keeps fragments and queries, and can be a non-HTTP IRI such as a URN.
function resolvedId(node: Json, pageUrl: string): string | undefined {
  const id = node["@id"];
  if (typeof id !== "string") return undefined;
  return resolveJsonLdId(id.trim(), node, pageUrl);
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
  const pending = pages.map((page) => page.mainEntity);
  const entities: Json[] = [];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      pending.push(...value);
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
  const pending: { value: unknown; base: string | null }[] = blocks.map((value) => ({ value, base: pageUrl }));
  while (pending.length) {
    const { value, base } = pending.pop()!;
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      pending.push(...value.map((item) => ({ value: item, base })));
      continue;
    }
    const node = value as Json;
    const effectiveBase = Object.hasOwn(node, "@context") ? localBase(node["@context"], base, pageUrl) : base;
    nodeBases.set(node, effectiveBase);
    const id = resolvedId(node, pageUrl);
    if (id) {
      const entries = byResolvedId.get(id) ?? [];
      entries.push(node);
      byResolvedId.set(id, entries);
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== "@context") pending.push({ value: child, base: effectiveBase });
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
  const events = [...distinct.values()];

  if (events.length === 0) {
    if (itemListEvents.length > 0) return { kind: "multi_event" };
    return { kind: "none", declarations: primaryEventDeclarations(standalone, byResolvedId, pageUrl) };
  }
  let selected = events[0];
  if (events.length > 1) {
    const requestedTarget = normalizePathUrl(requestedUrl, pageUrl);
    const requestedTargets = new Set(requestedTarget ? [requestedTarget] : []);
    // Only the representative we would map can select a group. Prefer the request,
    // then consider the destination and page metadata if no requested event matches.
    let matches = events.filter(([node]) => nodeMatchesTargets(node, pageUrl, requestedTargets));
    if (matches.length === 0) {
      const targets = extractPageIdentityUrls(html, pageUrl);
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
