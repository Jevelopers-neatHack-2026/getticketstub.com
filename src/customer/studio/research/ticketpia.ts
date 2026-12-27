import type { EventData, EventType, Fact } from "../types";
import { localCalendarDate } from "./dates";
import { decodeHtmlEntities } from "./jsonLd";
import { cleanEventName } from "./names";

const HOST = "t.pia.jp";
const TIME_ZONE = "Asia/Tokyo";
const CODE_RE = /^[A-Za-z0-9_-]{3,32}$/;

export const TICKETPIA_NOT_EVENT_MESSAGE =
  "Open a Ticket Pia event bundle link (event.do?eventBundleCd=...) and copy its link. Home, search, and category pages cannot make a dated stub.";

export interface TicketPiaEventLink {
  kind: "event";
  code: string;
  english: boolean;
  canonicalId: string;
  canonicalUrl: string;
  url: string;
}

export type TicketPiaUrlMatch = TicketPiaEventLink | { kind: "not_event"; message: string };

/** Classify and canonicalize Ticket Pia `eventBundleCd` URLs offline before any fetch. */
export function parseTicketPiaUrl(input: string | URL): TicketPiaUrlMatch | undefined {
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
  if (host !== HOST) return undefined;

  const path = url.pathname;
  const english = path === "/en/pia/event/event.do";
  const japanese = path === "/pia/event/event.do";
  const code = url.searchParams.get("eventBundleCd")?.trim() ?? "";

  if ((!english && !japanese) || !CODE_RE.test(code)) {
    return { kind: "not_event", message: TICKETPIA_NOT_EVENT_MESSAGE };
  }
  return {
    kind: "event",
    code,
    english,
    canonicalId: `ticketpia:bundle:${code.toLowerCase()}`,
    canonicalUrl: `https://t.pia.jp/pia/event/event.do?eventBundleCd=${encodeURIComponent(code)}`,
    url: `https://t.pia.jp${english ? "/en" : ""}/pia/event/event.do?eventBundleCd=${encodeURIComponent(code)}`,
  };
}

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

interface PiaMicrodataPerf {
  name?: string;
  dateISO: string;
  venue?: string;
  city?: string;
}

// Keep raw-text elements and template contents out of the microdata scan.
// Consume quoted attributes as a unit so a `>` in an attribute cannot expose markup.
function activeMarkup(html: string): string {
  const tags = /<!--[\s\S]*?(?:-->|$)|<\/?[a-z][a-z0-9:-]*(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  const rawText = /^(?:script|style|textarea|title|xmp|iframe|noembed|noframes)$/i;
  let cursor = 0;
  let templateDepth = 0;
  let active = "";
  for (let tag = tags.exec(html); tag; tag = tags.exec(html)) {
    if (templateDepth === 0) active += html.slice(cursor, tag.index);
    cursor = tags.lastIndex;
    if (tag[0].startsWith("<!--")) continue;
    const parts = /^<(\/?)\s*([a-z][a-z0-9:-]*)/i.exec(tag[0]);
    if (!parts) continue;
    const closing = parts[1] === "/";
    const name = parts[2].toLowerCase();
    if (name === "template") {
      if (closing) templateDepth = Math.max(0, templateDepth - 1);
      else templateDepth++;
    } else if (!closing && rawText.test(name)) {
      const end = new RegExp(`</${name}\\s*>`, "gi");
      end.lastIndex = cursor;
      const match = end.exec(html);
      cursor = match ? end.lastIndex : html.length;
      tags.lastIndex = cursor;
    } else if (templateDepth === 0) {
      active += tag[0];
    }
  }
  if (templateDepth === 0) active += html.slice(cursor);
  return active;
}

function extractEventLiBlocks(html: string): string[] {
  const active = activeMarkup(html);
  const openRe = /<li(?=\s|>)[^>]*itemtype=["']https?:\/\/schema\.org\/Event["'][^>]*>/gi;
  const liTagRe = /<(\/?)li(?=\s|\/?>)[^>]*>/gi;
  const opens: { start: number; contentStart: number }[] = [];
  for (const m of active.matchAll(openRe)) {
    if (m.index !== undefined) {
      opens.push({ start: m.index, contentStart: m.index + m[0].length });
    }
  }
  const blocks: string[] = [];
  for (let i = 0; i < opens.length; i++) {
    const { contentStart } = opens[i];
    const nextEventStart = i + 1 < opens.length ? opens[i + 1].start : active.length;
    liTagRe.lastIndex = contentStart;
    let depth = 1;
    let blockEnd: number | undefined;
    while (depth > 0) {
      const tag = liTagRe.exec(active);
      if (!tag || tag.index >= nextEventStart) break;
      if (tag[1] === "/") {
        depth--;
        if (depth === 0) {
          blockEnd = tag.index;
          break;
        }
      } else if (!tag[0].endsWith("/>")) {
        depth++;
      }
    }
    blocks.push(active.slice(contentStart, blockEnd ?? nextEventStart));
  }
  return blocks;
}

function extractMicrodataEvents(html: string): PiaMicrodataPerf[] {
  const items: PiaMicrodataPerf[] = [];
  for (const block of extractEventLiBlocks(html)) {
    const dtMatch = /<time\b[^>]*itemprop=["']startDate["'][^>]*datetime=["']([^"']+)["']/i.exec(block)
      ?? /<time\b[^>]*datetime=["']([^"']+)["'][^>]*itemprop=["']startDate["']/i.exec(block);
    const dateISO = dtMatch?.[1] ? localCalendarDate(dtMatch[1], TIME_ZONE) : undefined;
    if (!dateISO) continue;
    const nameMatch = /<meta\b[^>]*itemprop=["']name["'][^>]*content=["']([^"']+)["']/i.exec(block)
      ?? /<meta\b[^>]*content=["']([^"']+)["'][^>]*itemprop=["']name["']/i.exec(block);
    const venueMatch = /class=["'][^"']*ticketSalesCard-2024__place[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(block)
      ?? /itemprop=["']location["'][\s\S]{0,400}?itemprop=["']name["'][^>]*>([\s\S]*?)<\/span>/i.exec(block);
    const regionMatch = /class=["'][^"']*ticketSalesCard-2024__region[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(block);
    items.push({
      name: nameMatch?.[1] ? decodeHtmlEntities(nameMatch[1]).replace(/\s+/g, " ").trim() : undefined,
      dateISO,
      venue: venueMatch?.[1] ? decodeHtmlEntities(venueMatch[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim() : undefined,
      city: regionMatch?.[1] ? decodeHtmlEntities(regionMatch[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim() : undefined,
    });
  }
  return items;
}

const shortDate = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function inferType(text: string): EventType {
  if (/ライブ|コンサート|フェス|ツアー|\bconcert\b/i.test(text)) return "concert";
  if (/ステージ|舞台|演劇|ミュージカル|公演|\bshow\b/i.test(text)) return "show";
  return "generic";
}

export type TicketPiaExtractResult =
  | { kind: "ok"; event: EventData; dateConfidence?: number }
  | { kind: "not_event"; message: string }
  | { kind: "access_restricted"; message: string; suggestedTitle?: string }
  | undefined;

/** Extract Ticket Pia performances from Schema.org Microdata or return Japanese title via manual fallback. */
export function ticketpiaEvent(html: string, link: TicketPiaEventLink): TicketPiaExtractResult {
  const rawTitle = (metaTag(html, "og:title") ?? titleTag(html) ?? "")
    .replace(/\s*\|\s*チケットぴあ.*$/i, "")
    .trim();
  if (/^Ticket PIA\s*\[/i.test(rawTitle)) {
    return { kind: "not_event", message: TICKETPIA_NOT_EVENT_MESSAGE };
  }

  const perfs = extractMicrodataEvents(html);
  const title = rawTitle ? cleanEventName(rawTitle) : perfs[0]?.name ? cleanEventName(perfs[0].name) : undefined;
  if (!title) return undefined;

  if (perfs.length > 0) {
    const primary = perfs[0];
    const uniqueDates = [...new Set(perfs.map((p) => p.dateISO))].sort();
    const multiDay = uniqueDates.length > 1;
    const dateConfidence = multiDay ? 0.7 : 0.9;
    const fact = (id: string, label: string, value = label, confidence = 0.9, kept?: boolean): Fact => ({
      id,
      label,
      value,
      source: "Ticket Pia",
      sourceUrl: link.canonicalUrl,
      confidence,
      provenance: "live",
      ...(kept ? { kept: true } : {}),
    });

    const facts: Fact[] = [
      {
        ...fact("date", shortDate(primary.dateISO), primary.dateISO, dateConfidence, !multiDay),
        ...(multiDay ? { alternatives: uniqueDates } : {}),
      },
    ];
    if (multiDay) {
      facts.push(
        fact(
          "date_range",
          `${shortDate(uniqueDates[0])} – ${shortDate(uniqueDates[uniqueDates.length - 1])}`,
          `${uniqueDates[0]} – ${uniqueDates[uniqueDates.length - 1]}`,
          dateConfidence,
        ),
      );
    }
    if (primary.venue) facts.push(fact("venue", primary.venue));
    if (primary.city) facts.push(fact("city", primary.city));
    return {
      kind: "ok",
      dateConfidence,
      event: {
        type: inferType(title),
        title,
        venue: primary.venue,
        city: primary.city,
        dateISO: primary.dateISO,
        sourceUrl: link.canonicalUrl,
        facts,
      },
    };
  }

  return {
    kind: "access_restricted",
    suggestedTitle: title,
    message: "Ticket Pia didn't include structured dates for this page. Enter the event details to make your stub.",
  };
}
