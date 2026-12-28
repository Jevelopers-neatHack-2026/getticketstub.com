import type { EventData, EventType, Fact } from "../types";
import { localCalendarDate } from "./dates";
import { decodeHtmlEntities, findJsonLdEvents } from "./jsonLd";
import { cleanEventName } from "./names";

const HOSTS = new Set(["eplus.jp", "www.eplus.jp"]);
const TIME_ZONE = "Asia/Tokyo";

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

/** Extract eplus event performances with explicit multi-performance choice and Tokyo local dates. */
export function eplusEvent(html: string, link: EplusEventLink, pageUrl = link.url): EplusExtractResult {
  const allNodes = findJsonLdEvents(html);
  if (allNodes.length === 0) return undefined;

  const parseReference = (raw: string): EplusUrlMatch | undefined => {
    if (!raw || raw.startsWith("#")) return undefined;
    const direct = parseEplusUrl(raw);
    if (direct) return direct;
    try {
      return parseEplusUrl(new URL(raw, pageUrl));
    } catch {
      return undefined;
    }
  };
  const compatible = (a: EplusEventLink, b: EplusEventLink): boolean => {
    if (a.code !== b.code) return false;
    if (!a.perf || !b.perf || a.perf === b.perf) return true;
    const parentOf = (parent: string, child: string) =>
      /^P003\d{4}$/.test(parent) && new RegExp(`^${parent}P021\\d{3}$`).test(child);
    return parentOf(a.perf, b.perf) || parentOf(b.perf, a.perf);
  };
  const advertised = allNodes.map((node) => {
    const rawUrl = typeof node.url === "string" ? node.url.trim() : "";
    const rawId = typeof node["@id"] === "string" ? node["@id"].trim() : "";
    const parsed = parseReference(rawUrl);
    const id = parseReference(rawId);
    const conflict = id?.kind === "event" &&
      (!compatible(id, link) || (parsed?.kind === "event" && !compatible(id, parsed)));
    const identifiers = [parsed, id].filter((value): value is EplusEventLink => value?.kind === "event");
    return { node, rawUrl, parsed, identifiers, conflict };
  });
  const matchingCode = advertised.filter(({ identifiers, conflict }) => !conflict && identifiers.some((value) => value.code === link.code));
  let nodes: Json[];
  if (link.perf) {
    const exact = matchingCode.filter(({ identifiers }) => identifiers.some((value) => value.code === link.code && value.perf === link.perf));
    // The saved eplus capture uses P021 performance children beneath a P003 group.
    const grouped = /^P003\d{4}$/.test(link.perf)
      ? matchingCode.filter(({ identifiers }) => identifiers.some((value) => value.code === link.code &&
          value.perf?.startsWith(`${link.perf}P021`) && /^P003\d{4}P021\d{3}$/.test(value.perf)))
      : [];
    const selected = exact.length ? exact : grouped;
    if (selected.length) nodes = selected.map(({ node }) => node);
    else if (advertised.every(({ rawUrl, identifiers }) => !rawUrl && identifiers.length === 0)) nodes = advertised.map(({ node }) => node);
    else return undefined;
  } else {
    nodes = advertised.filter(({ rawUrl, parsed, conflict }) => !conflict && (!rawUrl || (parsed?.kind === "event" && parsed.code === link.code)))
      .map(({ node }) => node);
  }

  const datedPerformances: { node: Json; dateISO: string; label: string }[] = [];
  for (const node of nodes) {
    const dateTime = performanceDateTime(node.startDate);
    if (!dateTime) continue;
    datedPerformances.push({ node, ...dateTime });
  }
  if (datedPerformances.length === 0) return undefined;

  const primary = datedPerformances[0];
  const rawName = str(primary.node.name);
  const title = rawName ? cleanEventName(rawName) : undefined;
  if (!title) return undefined;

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
