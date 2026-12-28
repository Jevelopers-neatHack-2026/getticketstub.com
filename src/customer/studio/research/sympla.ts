import type { EventData, EventType, Fact } from "../types";
import { formatCalendarDate, localCalendarDate } from "./dates";
import { analyzeJsonLdEvents, decodeHtmlEntities } from "./jsonLd";
import { cleanEventName } from "./names";

const MAIN_HOSTS = new Set(["sympla.com.br", "www.sympla.com.br"]);
const BILETO_HOSTS = new Set(["bileto.sympla.com.br"]);

const PT_MONTHS: Record<string, number> = {
  jan: 1,
  janeiro: 1,
  fev: 2,
  fevereiro: 2,
  mar: 3,
  março: 3,
  marco: 3,
  abr: 4,
  abril: 4,
  mai: 5,
  maio: 5,
  jun: 6,
  junho: 6,
  jul: 7,
  julho: 7,
  ago: 8,
  agosto: 8,
  set: 9,
  setembro: 9,
  out: 10,
  outubro: 10,
  nov: 11,
  novembro: 11,
  dez: 12,
  dezembro: 12,
};

const BR_STATE_TZ: Record<string, string> = {
  AC: "America/Rio_Branco",
  AM: "America/Manaus",
  RR: "America/Boa_Vista",
  RO: "America/Porto_Velho",
  MT: "America/Cuiaba",
  MS: "America/Campo_Grande",
  PA: "America/Belem",
  AP: "America/Belem",
  MA: "America/Fortaleza",
  PI: "America/Fortaleza",
  CE: "America/Fortaleza",
  RN: "America/Fortaleza",
  PB: "America/Fortaleza",
  PE: "America/Recife",
  AL: "America/Maceio",
  SE: "America/Maceio",
  BA: "America/Bahia",
  TO: "America/Araguaina",
  DF: "America/Sao_Paulo",
  GO: "America/Sao_Paulo",
  MG: "America/Sao_Paulo",
  ES: "America/Sao_Paulo",
  RJ: "America/Sao_Paulo",
  SP: "America/Sao_Paulo",
  PR: "America/Sao_Paulo",
  SC: "America/Sao_Paulo",
  RS: "America/Sao_Paulo",
};

export const SYMPLA_NOT_EVENT_MESSAGE =
  "Open a single Sympla event page (/evento/...) and copy its link. Home, city listings, and organiser pages cannot make a dated stub.";

export interface SymplaEventLink {
  kind: "event";
  id: string;
  online: boolean;
  bileto: boolean;
  canonicalId: string;
  url: string;
}

export type SymplaUrlMatch = SymplaEventLink | { kind: "not_event"; message: string };

/** Classify and canonicalize Sympla event URLs offline before any fetch. */
export function parseSymplaUrl(input: string | URL): SymplaUrlMatch | undefined {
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
  const isMain = MAIN_HOSTS.has(host);
  const isBileto = BILETO_HOSTS.has(host);
  if (!isMain && !isBileto) return undefined;

  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: SYMPLA_NOT_EVENT_MESSAGE };
  }

  if (isBileto) {
    const m = /^\/event\/([1-9][0-9]*)\/?$/i.exec(url.pathname);
    if (!m) return { kind: "not_event", message: SYMPLA_NOT_EVENT_MESSAGE };
    return {
      kind: "event",
      id: m[1],
      online: false,
      bileto: true,
      canonicalId: `sympla:bileto:${m[1]}`,
      url: `https://bileto.sympla.com.br/event/${m[1]}`,
    };
  }

  const m = /^\/(evento|evento-online)\/([^/]+)\/([1-9][0-9]*)\/?$/i.exec(url.pathname);
  if (!m) {
    return { kind: "not_event", message: SYMPLA_NOT_EVENT_MESSAGE };
  }
  const kindSeg = m[1].toLowerCase();
  const slug = m[2];
  const id = m[3];
  return {
    kind: "event",
    id,
    online: kindSeg === "evento-online",
    bileto: false,
    canonicalId: `sympla:event:${id}`,
    url: `https://www.sympla.com.br/${kindSeg}/${slug}/${id}`,
  };
}

type Json = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? decodeHtmlEntities(v) : undefined);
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

function stripTags(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " "),
  ).trim();
}

function parsePtDates(text: string): { startISO?: string; endISO?: string } {
  const month = "janeiro|jan|fevereiro|fev|mar[cç]o|mar|abril|abr|maio|mai|junho|jun|julho|jul|agosto|ago|setembro|set|outubro|out|novembro|nov|dezembro|dez";
  // A range must have an explicit connector; allow the time between endpoints
  // used by Sympla's visible event markup, but not arbitrary intervening text.
  const range = new RegExp(`\\b(\\d{1,2})(?:\\s+de\\s+(${month})(?:\\s+de\\s+(20\\d{2}))?)?\\s*(?:,\\s*às\\s+\\d{1,2}h\\d{0,2}\\s*;\\s*)?(?:a\\s+|até\\s+|[–—-]\\s*)(\\d{1,2})\\s+de\\s+(${month})\\s+de\\s+(20\\d{2})\\b`, "i");
  const single = new RegExp(`\\b(\\d{1,2})\\s+de\\s+(${month})\\s+de\\s+(20\\d{2})\\b`, "i");
  const interval = range.exec(text);
  const date = single.exec(text);
  if (date && (!interval || date.index < interval.index)) {
    return { startISO: formatCalendarDate(Number(date[3]), PT_MONTHS[date[2].toLowerCase()], Number(date[1])) };
  }
  if (!interval) return {};
  const startISO = formatCalendarDate(Number(interval[3] ?? interval[6]), PT_MONTHS[(interval[2] ?? interval[5]).toLowerCase()], Number(interval[1]));
  const endISO = formatCalendarDate(Number(interval[6]), PT_MONTHS[interval[5].toLowerCase()], Number(interval[4]));
  return { startISO, endISO: endISO && startISO && endISO > startISO ? endISO : undefined };
}

function inferType(text: string): EventType {
  const lower = text.toLowerCase();
  if (/\bconcert\b|\bshow\b|\bmusic\b|\bfestival\b|\bmúsica\b|\brock\b/.test(lower)) return "concert";
  if (/\bteatro\b|\bstand[- ]?up\b|\bcomédia\b/.test(lower)) return "show";
  return "generic";
}

export type SymplaExtractResult =
  | { kind: "ok"; event: EventData; dateConfidence?: number }
  | { kind: "not_event"; message: string }
  | { kind: "access_restricted"; message: string; suggestedTitle?: string }
  | undefined;

/** Extract Sympla event details from JSON-LD, __NEXT_DATA__, or SSR Portuguese date/venue markup. */
export function symplaEvent(html: string, link: SymplaEventLink): SymplaExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: SYMPLA_NOT_EVENT_MESSAGE };
  }

  const fact = (id: string, label: string, value = label, confidence = 0.9, kept?: boolean): Fact => ({
    id,
    label,
    value,
    source: "Sympla",
    sourceUrl: link.url,
    confidence,
    provenance: "live",
    ...(kept ? { kept: true } : {}),
  });

  if (analysis.kind === "event") {
    const node = analysis.node;
    const rawName = str(node.name);
    const title = rawName ? cleanEventName(rawName) : undefined;
    const loc = Array.isArray(node.location) ? node.location[0] : node.location;
    const place = loc && typeof loc === "object" ? (loc as Json) : undefined;
    const addr = place?.address && typeof place.address === "object" ? (place.address as Json) : undefined;
    const uf = str(addr?.addressRegion)?.toUpperCase();
    const tz = (uf && BR_STATE_TZ[uf]) || "America/Sao_Paulo";
    const dateISO = localCalendarDate(node.startDate, tz);
    if (title && dateISO) {
      const online = link.online || /OnlineEventAttendanceMode/i.test(String(node.eventAttendanceMode ?? ""));
      const venue = !online ? (typeof loc === "string" ? str(loc) : str(place?.name)) : undefined;
      const city = !online ? str(addr?.addressLocality) : undefined;
      const facts: Fact[] = [fact("date", shortDate(dateISO), dateISO, 0.9, true)];
      const endISO = localCalendarDate(node.endDate, tz);
      if (endISO && endISO > dateISO) {
        facts.push(fact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`));
      }
      if (online) facts.push(fact("attendance", "Online event", "Online"));
      if (venue) facts.push(fact("venue", venue));
      if (city) facts.push(fact("city", city));
      return { kind: "ok", event: { type: inferType(title), title, venue, city, dateISO, sourceUrl: link.url, facts } };
    }
  }

  // Check __NEXT_DATA__ if present
  const nextRaw = /<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html)?.[1];
  if (nextRaw) {
    try {
      const data = JSON.parse(nextRaw) as {
        props?: { pageProps?: { hydrationData?: { event?: Json }; event?: Json } };
      };
      const ev = data.props?.pageProps?.hydrationData?.event ?? data.props?.pageProps?.event;
      if (ev && typeof ev === "object") {
        const title = str(ev.name);
        const addr = ev.address && typeof ev.address === "object" ? (ev.address as Json) : undefined;
        const uf = str(addr?.state)?.toUpperCase();
        const tz = (uf && BR_STATE_TZ[uf]) || "America/Sao_Paulo";
        const dateISO = localCalendarDate(ev.start_date ?? ev.startDate, tz);
        if (title && dateISO) {
          const online = link.online || ev.event_type === "online";
          const venue = !online ? str(addr?.name) : undefined;
          const city = !online ? str(addr?.city) : undefined;
          const facts: Fact[] = [fact("date", shortDate(dateISO), dateISO, 0.9, true)];
          const endISO = localCalendarDate(ev.end_date ?? ev.endDate, tz);
          if (endISO && endISO > dateISO) {
            facts.push(fact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`));
          }
          if (online) facts.push(fact("attendance", "Online event", "Online"));
          if (venue) facts.push(fact("venue", venue));
          if (city) facts.push(fact("city", city));
          return { kind: "ok", event: { type: inferType(title), title, venue, city, dateISO, sourceUrl: link.url, facts } };
        }
      }
    } catch {
      /* fall through to SSR body text */
    }
  }

  const rawTitle = metaTag(html, "og:title") ?? titleTag(html)?.replace(/\s*-\s*Sympla$/i, "").trim();
  const bodyText = stripTags(html);
  const title = rawTitle && !/^Sympla\s*-/i.test(rawTitle) ? cleanEventName(rawTitle) : undefined;

  if (title) {
    const { startISO, endISO } = parsePtDates(bodyText);
    const online = link.online || /\bEvento\s+online\b/i.test(bodyText);
    let venue: string | undefined;
    let city: string | undefined;
    let country: string | undefined;
    if (!online) {
      const placeMatch = /Evento presencial em\s+([^,\n]+?)\s*,\s*([^-\n]+?)\s*-\s*([A-Z]{2})\b/.exec(bodyText);
      if (placeMatch) {
        venue = placeMatch[1].trim();
        city = placeMatch[2].trim();
        country = "Brazil";
      }
    }
    if (startISO) {
      const facts: Fact[] = [fact("date", shortDate(startISO), startISO, 0.85, true)];
      if (endISO) {
        facts.push(fact("date_range", `${shortDate(startISO)} – ${shortDate(endISO)}`, `${startISO} – ${endISO}`, 0.85));
      }
      if (online) facts.push(fact("attendance", "Online event", "Online"));
      if (venue) facts.push(fact("venue", venue, venue, 0.85));
      if (city) facts.push(fact("city", city, city, 0.85));
      if (country) facts.push(fact("country", country, country, 0.85));
      return {
        kind: "ok",
        dateConfidence: 0.85,
        event: { type: inferType(`${title} ${bodyText.slice(0, 500)}`), title, venue, city, dateISO: startISO, sourceUrl: link.url, facts },
      };
    }
  }

  return {
    kind: "access_restricted",
    ...(title ? { suggestedTitle: title } : {}),
    message: "This Sympla event page requires a browser to read its date and venue. Enter the event details to make your stub.",
  };
}
