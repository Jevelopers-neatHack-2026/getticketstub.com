import { parse, type DefaultTreeAdapterTypes } from "parse5";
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

// Parse with HTML tokenization so inactive subtrees and attribute text cannot
// be mistaken for event elements, including in scripts and foreign markup.
function extractMicrodataEvents(html: string): PiaMicrodataPerf[] {
  type Element = DefaultTreeAdapterTypes.Element;
  type Parent = DefaultTreeAdapterTypes.ParentNode;
  const inactiveHtml = new Set([
    "template", "script", "style", "textarea", "title", "xmp", "iframe",
    "noembed", "noframes", "noscript", "plaintext",
  ]);
  const attr = (node: Element, name: string) => node.attrs.find((a) => a.name === name)?.value;
  const inactive = (node: Element) =>
    (node.namespaceURI === "http://www.w3.org/1999/xhtml" && inactiveHtml.has(node.tagName))
      || node.tagName === "script" || node.tagName === "style";
  const isEvent = (node: Element) => node.tagName === "li"
    && /^https?:\/\/schema\.org\/Event$/i.test(attr(node, "itemtype") ?? "");
  function descendants(node: Parent, stopAtEvents = false): Element[] {
    const elements: Element[] = [];
    for (const child of node.childNodes) {
      if (!("tagName" in child) || inactive(child)) continue;
      if (stopAtEvents && isEvent(child)) continue;
      elements.push(child, ...descendants(child, stopAtEvents));
    }
    return elements;
  }
  function textContent(node: Parent): string {
    return node.childNodes.map((child) => {
      if (child.nodeName === "#text" && "value" in child) return child.value;
      if ("tagName" in child && !inactive(child)) return ` ${textContent(child)} `;
      return "";
    }).join("").replace(/\s+/g, " ").trim();
  }
  const items: PiaMicrodataPerf[] = [];
  for (const card of descendants(parse(html)).filter(isEvent)) {
    const nodes = descendants(card, true);
    const time = nodes.find((node) => node.tagName === "time" && attr(node, "itemprop") === "startDate");
    const dateISO = time && localCalendarDate(attr(time, "datetime") ?? "", TIME_ZONE);
    if (!dateISO) continue;
    const nameNode = nodes.find((node) => node.tagName === "meta" && attr(node, "itemprop") === "name" && attr(node, "content"));
    const place = nodes.find((node) => (attr(node, "class") ?? "").includes("ticketSalesCard-2024__place"));
    const location = nodes.find((node) => attr(node, "itemprop") === "location");
    const locationName = location && descendants(location, true).find((node) => node.tagName === "span" && attr(node, "itemprop") === "name");
    const region = nodes.find((node) => (attr(node, "class") ?? "").includes("ticketSalesCard-2024__region"));
    const name = nameNode && attr(nameNode, "content")?.replace(/\s+/g, " ").trim();
    items.push({
      name: name || undefined,
      dateISO,
      venue: (place || locationName) ? textContent((place || locationName)!) || undefined : undefined,
      city: region ? textContent(region) || undefined : undefined,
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
