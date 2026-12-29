import { parse, type DefaultTreeAdapterTypes } from "parse5";
import type { EventData, EventType, Fact } from "../types";
import { localCalendarDate } from "./dates";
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

interface PiaMicrodataPerf {
  name?: string;
  dateISO: string;
  venue?: string;
  city?: string;
}

// Parse with HTML tokenization so inactive subtrees and attribute text cannot
// be mistaken for event elements, including in scripts and foreign markup.
function extractBundle(html: string) {
  type Element = DefaultTreeAdapterTypes.Element;
  type Parent = DefaultTreeAdapterTypes.ParentNode;
  const htmlNamespace = "http://www.w3.org/1999/xhtml";
  const inactiveHtml = new Set([
    "template", "script", "style", "textarea", "title", "xmp", "iframe",
    "noembed", "noframes", "noscript", "plaintext",
  ]);
  const attr = (node: Element, name: string) => node.attrs.find((a) => a.name === name)?.value;
  const hasProp = (node: Element, name: string) =>
    attr(node, "itemprop")?.toLowerCase().split(/\s+/).includes(name);
  const inactive = (node: Element) =>
    (node.namespaceURI === htmlNamespace && inactiveHtml.has(node.tagName))
      || node.tagName === "script" || node.tagName === "style";
  const isEvent = (node: Element) => node.tagName === "li"
    && /^https?:\/\/schema\.org\/Event$/i.test(attr(node, "itemtype") ?? "");
  function descendants(node: Parent, scope: "document" | "event" | "properties" = "document"): Element[] {
    const elements: Element[] = [];
    for (const child of node.childNodes) {
      if (!("tagName" in child)) continue;
      if (scope === "document" && child.namespaceURI === htmlNamespace && child.tagName === "title") {
        elements.push(child);
        continue;
      }
      if (inactive(child)) continue;
      if (scope !== "document" && isEvent(child)) continue;
      elements.push(child);
      if (scope === "properties" && (attr(child, "itemscope") !== undefined
        || hasProp(child, "location") || hasProp(child, "address"))) continue;
      elements.push(...descendants(child, scope));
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
  function propertyText(node: Element): string | undefined {
    const value = node.tagName === "meta" ? attr(node, "content")
      : node.tagName === "data" ? attr(node, "value") : textContent(node);
    return value?.replace(/\s+/g, " ").trim();
  }
  function venueLocality(card: Element, venueNode: Element, venue: string, matchByName: boolean): string | undefined {
    const locations = descendants(card, "properties")
      .filter((node) => hasProp(node, "location"))
      .map((node) => ({ node, properties: descendants(node, "properties") }));
    let selected = locations.find(({ node, properties }) => node === venueNode || properties.includes(venueNode));
    // A separate display label can be paired with a structured location by its name.
    if (!selected && matchByName) {
      const matches = locations.filter(({ properties }) =>
        properties.some((node) => hasProp(node, "name") && propertyText(node) === venue));
      if (matches.length === 1) selected = matches[0];
    }
    if (!selected) return undefined;

    for (const address of selected.properties.filter((node) => hasProp(node, "address"))) {
      for (const node of descendants(address, "properties")) {
        if (!hasProp(node, "addresslocality")) continue;
        const locality = propertyText(node);
        if (locality) return locality;
      }
    }
    return undefined;
  }
  const elements = descendants(parse(html));
  const title = elements.find((node) => node.namespaceURI === htmlNamespace && node.tagName === "title");
  const pageTitle = title && textContent(title);
  const ogTitle = elements.find((node) => node.tagName === "meta"
    && [attr(node, "property"), attr(node, "name")].some((key) => key?.toLowerCase() === "og:title")
    && attr(node, "content")?.trim());
  const items: PiaMicrodataPerf[] = [];
  for (const card of elements.filter(isEvent)) {
    const nodes = descendants(card, "event");
    let dateISO: string | undefined;
    for (const node of nodes) {
      if (node.tagName !== "time" || !hasProp(node, "startdate")) continue;
      dateISO = localCalendarDate(attr(node, "datetime"), TIME_ZONE);
      if (dateISO) break;
    }
    if (!dateISO) continue;
    const nameNode = nodes.find((node) => node.tagName === "meta" && hasProp(node, "name") && attr(node, "content"));
    const place = nodes.find((node) => /ticketSalesCard-2024__place/i.test(attr(node, "class") ?? ""));
    let locationName: Element | undefined;
    for (const location of nodes.filter((node) => hasProp(node, "location"))) {
      locationName = descendants(location, "event").find((node) => hasProp(node, "name") && textContent(node));
      if (locationName) break;
    }
    const region = nodes.find((node) => /ticketSalesCard-2024__region/i.test(attr(node, "class") ?? ""));
    const name = nameNode && attr(nameNode, "content")?.replace(/\s+/g, " ").trim();
    const venueNode = place ?? locationName;
    const venue = venueNode ? textContent(venueNode) || undefined : undefined;
    const locality = venueNode && venue ? venueLocality(card, venueNode, venue, !!place) : undefined;
    items.push({
      name: name || undefined,
      dateISO,
      venue,
      city: locality ?? (region ? textContent(region) || undefined : undefined),
    });
  }
  return { pageTitle: (ogTitle && attr(ogTitle, "content")) ?? pageTitle, perfs: items };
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
  const { pageTitle, perfs } = extractBundle(html);
  const rawTitle = (pageTitle ?? "")
    .replace(/\s*\|\s*チケットぴあ.*$/i, "")
    .trim();
  if (/^Ticket PIA\s*\[/i.test(rawTitle)) {
    return { kind: "not_event", message: TICKETPIA_NOT_EVENT_MESSAGE };
  }

  const title = rawTitle ? cleanEventName(rawTitle) : perfs[0]?.name ? cleanEventName(perfs[0].name) : undefined;
  if (!perfs.length) {
    return {
      kind: "access_restricted",
      suggestedTitle: title,
      message: "Ticket Pia didn't include structured dates for this page. Enter the event details to make your stub.",
    };
  }
  if (!title) return undefined;

  const primary = perfs[0];
  const uniqueDates = [...new Set(perfs.map((p) => p.dateISO))].sort();
  const venues = [...new Set(perfs.map((p) => p.venue).filter((venue): venue is string => !!venue))];
  const venueUncertain = venues.length > 1 || perfs.some((p) => !p.venue);
  const city = primary.city && perfs.every((p) => p.city === primary.city) ? primary.city : undefined;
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
      ...(multiDay && venueUncertain && venues.length
        ? { performances: perfs.map(({ dateISO, venue }) => ({ dateISO, venue })) }
        : {}),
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
  if (primary.venue) facts.push({
    ...fact("venue", primary.venue, primary.venue, venueUncertain ? 0.7 : 0.9),
    ...(venues.length > 1 ? { alternatives: venues } : {}),
  });
  else if (venues.length) facts.push({
    ...fact("venue", "Venue: pending", "", 0.7),
    alternatives: venues,
  });
  if (city) facts.push(fact("city", city));
  return {
    kind: "ok",
    dateConfidence,
    event: {
      type: inferType(title),
      title,
      venue: primary.venue,
      city,
      dateISO: primary.dateISO,
      sourceUrl: link.canonicalUrl,
      facts,
    },
  };
}
