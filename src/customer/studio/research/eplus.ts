import { parse, type DefaultTreeAdapterMap } from "parse5";
import type { EventData, EventType, Fact } from "../types";
import { localCalendarDate } from "./dates";
import { decodeHtmlEntities, isJsonLdEvent } from "./jsonLd";
import { cleanEventName } from "./names";

const HOSTS = new Set(["eplus.jp", "www.eplus.jp"]);
const TIME_ZONE = "Asia/Tokyo";
const schemaKeys = (name: string) => [name, `http://schema.org/${name}`, `https://schema.org/${name}`];
const URL_KEYS = schemaKeys("url");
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

function localBase(context: unknown, inherited: string | undefined, documentBase: string) {
  let base = inherited;
  for (const entry of Array.isArray(context) ? context : [context]) {
    if (entry === null) {
      base = documentBase;
    } else if (entry && typeof entry === "object" && "@base" in entry) {
      try {
        base = typeof entry["@base"] === "string" ? new URL(entry["@base"], base).href : undefined;
      } catch {
        base = undefined;
      }
    }
  }
  return base;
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

/** Extract eplus event performances with explicit multi-performance choice and Tokyo local dates. */
export function eplusEvent(html: string, link: EplusEventLink, pageUrl = link.url): EplusExtractResult {
  const { blocks, baseUrl } = readDocument(html, pageUrl);

  const bases = new Map<Json, string | undefined>();
  const compatible = (a: EplusEventLink, b: EplusEventLink): boolean => {
    if (a.code !== b.code) return false;
    if (!a.perf || !b.perf || a.perf === b.perf) return true;
    const parentOf = (parent: string, child: string) =>
      /^P003\d{4}$/.test(parent) && new RegExp(`^${parent}P021\\d{3}$`).test(child);
    return parentOf(a.perf, b.perf) || parentOf(b.perf, a.perf);
  };
  // A second definition may supply a URL without repeating the Event type.
  // Keep the full resolved ID (including its fragment) as the identity key.
  const identity = (node: Json) => {
    const id = node["@id"];
    if (typeof id !== "string") return node;
    return resolveReference(id.trim(), bases.get(node))?.href ?? node;
  };
  // Discover events throughout the active JSON-LD tree, including mainEntity.
  // Keep document order for selection and collect untyped split definitions too.
  const allNodes: Json[] = [];
  const treeNodes: Json[] = [];
  const fallbackNodes = new Set<Json>();
  const pending = blocks.reverse().map((value) => ({ value, base: baseUrl as string | undefined, allowFallback: true }));
  while (pending.length) {
    const { value, base, allowFallback } = pending.pop()!;
    if (!value || typeof value !== "object") continue;
    let effectiveBase = base;
    if (!Array.isArray(value)) {
      const node = value as Json;
      effectiveBase = localBase(node["@context"], base, baseUrl);
      bases.set(node, effectiveBase);
      treeNodes.push(node);
      if (allowFallback) fallbackNodes.add(node);
      if (isJsonLdEvent(node)) allNodes.push(node);
    }
    const children = Object.entries(value);
    for (let i = children.length - 1; i >= 0; i--) {
      const [key, child] = children[i];
      if (key === "@context" || !child || typeof child !== "object") continue;
      // Scan every branch for identifiers, but only follow event-bearing paths for unidentified dates.
      pending.push({
        value: child,
        base: effectiveBase,
        allowFallback: allowFallback && (Array.isArray(value) || FALLBACK_KEYS.has(key)),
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
      const values = nodes.map((node) => node[field]).filter((value) => value != null && value !== "");
      if (values.some((value) => !sameDetails(value, values[0]))) return;
      if (values.length) combined[field] = values[0];
    }
    combined["@type"] = [...new Set(nodes.flatMap(schemaTypes))];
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
      const id = node["@id"];
      if (id != null && (typeof id !== "string" || id.trim())) {
        hasReferences = true;
        if (typeof id !== "string") return;
        const resolved = resolveReference(id.trim(), bases.get(node));
        if (!resolved && bases.get(node) === undefined) return;
        const parsed = resolved && !id.trim().startsWith("#") ? parseEplusUrl(resolved) : undefined;
        if (parsed?.kind === "event" && !addReference(parsed)) return;
      }

      const urls = URL_KEYS.flatMap((key) => node[key]);
      const valid = urls.every((value: unknown) => {
        if (value == null || (typeof value === "string" && !value.trim())) return true;
        // Even an unsupported URL prevents fallback to unidentified events on this page.
        hasReferences = true;
        let raw: unknown = value;
        let owner = node;
        if (typeof value === "object") {
          const ref = value as Json;
          owner = ref;
          if ("@id" in ref && "@value" in ref) return false;
          raw = ref["@id"] ?? ref["@value"];
        }
        if (typeof raw !== "string" || !raw.trim() || raw.trim().startsWith("#")) return false;
        const resolved = resolveReference(raw.trim(), bases.get(owner));
        const parsed = resolved && parseEplusUrl(resolved);
        return parsed?.kind === "event" && addReference(parsed);
      });
      if (!valid) return;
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
    if (nodes.some((node) => fallbackNodes.has(node) && isJsonLdEvent(node))) {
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
