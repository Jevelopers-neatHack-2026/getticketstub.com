import type { EventData, EventType, Fact, ReviewAsset } from "../../types";
import { isValidTimeZone, localCalendarDate } from "../dates";
import { decodeHtmlEntities } from "../jsonLd";
import { cleanEventName } from "../names";

export type Json = Record<string, unknown>;

/** Parses an arbitrary string or URL into a clean public HTTP(S) URL without credentials or non-standard ports. */
export function coerceHttpUrl(input: string | URL): URL | undefined {
  let url: URL;
  try {
    url = input instanceof URL ? new URL(input.href) : new URL(/^[a-z][a-z0-9+.-]*:/i.test(input) ? input : `https://${input}`);
  } catch {
    return undefined;
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || (url.port && url.port !== "80" && url.port !== "443")) {
    return undefined;
  }
  return url;
}

/** Converts a hyphenated event URL slug into a readable fallback title (preserving "at" connectors). */
export function formatSlugTitle(slug: string): string {
  const cleaned = slug
    .trim()
    .replace(/[-_]+at[-_]+/gi, " at ")
    .replace(/[-_]+/g, " ")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cleaned
    .split(" ")
    .map((word, index) => {
      if (index > 0 && (word.toLowerCase() === "at" || word.toLowerCase() === "in" || word.toLowerCase() === "vs")) {
        return word.toLowerCase();
      }
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ")
    .slice(0, 200);
}

const SUPPORTED_TICKETER_MATCHERS: ReadonlyArray<{ label: string; test: (host: string, path: string) => boolean }> = [
  { label: "Ticketmaster", test: (h, p) => /(?:^|\.)ticketmaster\.[a-z.]{2,}$/i.test(h) && /\/event\b|\/e\//i.test(p) },
  { label: "Live Nation", test: (h, p) => /(?:^|\.)livenation\.[a-z.]{2,}$/i.test(h) && /\/event\b/i.test(p) },
  { label: "Eventbrite", test: (h, p) => /(?:^|\.)eventbrite\.[a-z.]{2,}$/i.test(h) && /^\/e\//i.test(p) },
  { label: "DICE", test: (h, p) => (h === "dice.fm" || h === "www.dice.fm" || h === "link.dice.fm") && p.length > 1 },
  { label: "Luma", test: (h, p) => (h === "luma.com" || h === "www.luma.com" || h === "lu.ma" || h === "www.lu.ma") && p.length > 1 },
  { label: "Ticket Tailor", test: (h, p) => ((h === "tickettailor.com" || h === "www.tickettailor.com") && /^\/events\//i.test(p)) || h === "buytickets.at" || h === "www.buytickets.at" },
  { label: "Humanitix", test: (h, p) => h === "events.humanitix.com" && p.length > 1 },
  { label: "Tito", test: (h, p) => h === "ti.to" && /^\/[^/]+\/[^/]+/.test(p) },
  { label: "Fever", test: (h, p) => (h === "feverup.com" || h === "www.feverup.com") && /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?m\//i.test(p) },
];

/** Extracts the first outbound link to an already-supported primary ticketer from JSON-LD offers/sameAs or page anchors. */
export function extractSupportedTicketerHandoff(
  html: string,
  node: Json | undefined,
  selfRootDomain: string,
): { label: string; url: string } | undefined {
  const candidates: string[] = [];
  if (node) {
    const pushVal = (v: unknown) => {
      if (typeof v === "string") candidates.push(v);
      else if (Array.isArray(v)) v.forEach(pushVal);
      else if (v && typeof v === "object" && typeof (v as Json).url === "string") candidates.push((v as Json).url as string);
    };
    pushVal(node.offers);
    pushVal(node.sameAs);
    pushVal(node.url);
  }
  const activeHtml = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  for (const m of activeHtml.matchAll(/href=["'](https?:\/\/[^"'\s<>]+)["']/gi)) {
    candidates.push(decodeHtmlEntities(m[1]));
    if (candidates.length > 80) break;
  }

  const root = selfRootDomain.toLowerCase();
  for (const raw of candidates) {
    const url = coerceHttpUrl(raw);
    if (!url) continue;
    const host = url.hostname.toLowerCase();
    if (host === root || host.endsWith(`.${root}`)) continue;
    const matcher = SUPPORTED_TICKETER_MATCHERS.find((m) => m.test(host, url.pathname));
    if (!matcher) continue;
    const clean = new URL(url.href);
    clean.search = "";
    clean.hash = "";
    return { label: matcher.label, url: clean.href };
  }
  return undefined;
}

export const CURRENCY_SYMBOL: Record<string, string> = {
  USD: "$",
  GBP: "£",
  EUR: "€",
  CAD: "CA$",
  AUD: "A$",
  NZD: "NZ$",
  JPY: "¥",
  CHF: "CHF ",
};

export const cleanStr = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? decodeHtmlEntities(v) : undefined;

export function readAddressCountry(value: unknown): string | undefined {
  return cleanStr(value && typeof value === "object" ? (value as Json).name : value);
}

export const firstItem = (v: unknown): unknown => (Array.isArray(v) ? v[0] : v);

export function shortDate(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function extractMetaTag(html: string, key: string): string | undefined {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const active = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]*content=["']([^"']*)["']`, "i");
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${escaped}["']`, "i");
  const m = active.match(re1) ?? active.match(re2);
  return m?.[1] ? decodeHtmlEntities(m[1]) : undefined;
}

export function extractTitleTag(html: string): string | undefined {
  const active = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const m = active.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m?.[1] ? decodeHtmlEntities(m[1].replace(/\s+/g, " ")) : undefined;
}

export function schemaTypesOf(node: Json): string[] {
  const raw = node["@type"];
  return (Array.isArray(raw) ? raw : [raw])
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.replace(/^https?:\/\/schema\.org\//, ""));
}

/** Keep venue time zone evidence tied to the location displayed on the stub. */
export function physicalLocation(node: Json) {
  const locations = Array.isArray(node.location) ? node.location : [node.location];
  const location = locations.find((loc) =>
    typeof loc === "string" || (loc && typeof loc === "object" && !schemaTypesOf(loc as Json).includes("VirtualLocation"))
  );
  const place = location && typeof location === "object" ? location as Json : undefined;
  const raw = place?.address;
  const name = cleanStr(typeof location === "string" ? location : place?.name);
  const addressText = cleanStr(raw);
  const attendance = detectAttendance(node, name, addressText);
  if (attendance === "online") return { attendance, address: {} };

  const address = raw && typeof raw === "object" ? raw as Json : undefined;
  return {
    attendance,
    name,
    addressText,
    streetAddress: cleanStr(address?.streetAddress),
    address: {
      city: cleanStr(address?.addressLocality),
      region: cleanStr(address?.addressRegion),
      postalCode: cleanStr(address?.postalCode),
      country: readAddressCountry(address?.addressCountry),
    },
  };
}

export function inferEventType(schemaTypes: string[], text: string): EventType {
  if (schemaTypes.some((t) => /MusicEvent|Festival/.test(t))) return "concert";
  if (schemaTypes.some((t) => /SportsEvent/.test(t))) return "game";
  if (schemaTypes.some((t) => /TheaterEvent|ComedyEvent|DanceEvent|ScreeningEvent/.test(t))) return "show";
  const lower = text.toLowerCase();
  if (/\b(vs\.?|v\.?)\s|\bmatch\b|\bfixture\b|\bkick[- ]?off\b|\bfc\b|\bleague\b|\bstadium\b/.test(lower)) return "game";
  if (/\bconcert\b|\btour\b|\bgig\b|\blive at\b|\bsetlist\b|\bband\b|\bdj\b/.test(lower)) return "concert";
  if (/\btheatre\b|\btheater\b|\bmusical\b|\bplay\b|\bballet\b|\bopera\b|\bcomedy\b/.test(lower)) return "show";
  return "generic";
}

export type AttendanceKind = "online" | "hybrid" | "offline";

function schemaEventStatus(node: Json): string | undefined {
  return typeof node.eventStatus === "string" ? node.eventStatus.replace(/^https?:\/\/schema\.org\//, "") : undefined;
}

export function detectAttendance(node: Json, locationName?: string, addressText?: string): AttendanceKind {
  const mode = typeof node.eventAttendanceMode === "string" ? node.eventAttendanceMode : "";
  if (/MixedEventAttendanceMode/i.test(mode)) return "hybrid";
  if (/OnlineEventAttendanceMode/i.test(mode) || schemaEventStatus(node) === "EventMovedOnline") return "online";

  const locs = Array.isArray(node.location) ? node.location : node.location ? [node.location] : [];
  const hasVirtual = locs.some((loc) => loc && typeof loc === "object" && schemaTypesOf(loc as Json).includes("VirtualLocation"));
  const hasPlace = locs.some((loc) => {
    if (typeof loc === "string") return loc.trim().toLowerCase() !== "online";
    if (!loc || typeof loc !== "object") return false;
    const obj = loc as Json;
    if (schemaTypesOf(obj).includes("VirtualLocation")) return false;
    const name = cleanStr(obj.name)?.toLowerCase();
    return !!name && name !== "online";
  });
  if (hasVirtual && hasPlace) return "hybrid";
  if (hasVirtual) return "online";

  const locLow = (locationName ?? "").trim().toLowerCase();
  const addrLow = (addressText ?? "").trim().toLowerCase();
  if (locLow === "online" || (addrLow === "online" && !hasPlace)) return "online";
  return "offline";
}

export function extractOrganizerNames(node: Json, byId?: Map<string, Json>): string[] {
  const raw = node.organizer;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const obj = item && typeof item === "object" ? (item as Json) : undefined;
    const resolved = obj && !obj.name && typeof obj["@id"] === "string" && byId ? byId.get(obj["@id"].trim()) : undefined;
    const name = typeof item === "string" ? cleanStr(item) : cleanStr((resolved ?? obj)?.name);
    if (!name) continue;
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}

export function extractPerformerNames(node: Json): string[] {
  const raw = node.performer;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const name = typeof item === "string" ? cleanStr(item) : cleanStr((item as Json | null)?.name);
    if (!name) continue;
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}

export function mapSchemaEventStatus(node: Json): { label: string; value: string } | undefined {
  switch (schemaEventStatus(node)) {
    case "EventCancelled":
      return { label: "Cancelled", value: "Cancelled" };
    case "EventPostponed":
      return { label: "Postponed", value: "Postponed" };
    case "EventRescheduled":
      return { label: "Rescheduled", value: "Rescheduled" };
    case "EventMovedOnline":
      return { label: "Moved online", value: "Moved online" };
    default:
      return undefined;
  }
}

function formatMoneyAmount(amount: number, currency: string): string {
  const sym = CURRENCY_SYMBOL[currency.toUpperCase()] ?? `${currency.toUpperCase()} `;
  const fixed = Number.isInteger(amount) ? String(amount) : amount.toFixed(2).replace(/\.00$/, "");
  return `${sym}${fixed}`;
}

export function extractOfferSummary(node: Json): { label: string; value: string; soldOut: boolean } | undefined {
  const raw = node.offers;
  const offers = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const list = offers.filter((o): o is Json => !!o && typeof o === "object" && !Array.isArray(o));
  if (list.length === 0) return undefined;

  const prices: number[] = [];
  const currencies = new Set<string>();
  let missingCurrency = false;
  let soldOutCount = 0;
  let limited = false;
  let preOrder = false;

  for (const o of list) {
    const currency = typeof o.priceCurrency === "string" ? o.priceCurrency.trim().toUpperCase() : "";
    let hasPrice = false;
    for (const field of [o.price, o.lowPrice, o.highPrice]) {
      const n = typeof field === "number" ? field : typeof field === "string" && field.trim() !== "" ? Number(field) : Number.NaN;
      if (Number.isFinite(n) && n >= 0) {
        prices.push(n);
        hasPrice = true;
      }
    }
    if (hasPrice) {
      if (/^[A-Z]{3}$/.test(currency)) currencies.add(currency);
      else missingCurrency = true;
    }
    if (typeof o.availability === "string") {
      const avail = o.availability.trim().replace(/^https?:\/\/schema\.org\//i, "");
      if (/^(?:SoldOut|OutOfStock)$/i.test(avail)) soldOutCount++;
      else if (/^LimitedAvailability$/i.test(avail)) limited = true;
      else if (/^PreOrder$/i.test(avail)) preOrder = true;
    }
  }

  const allSoldOut = soldOutCount === offers.length;
  let priceText = "";
  if (prices.length > 0) {
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    if (max === 0) priceText = "Free";
    else if (!missingCurrency && currencies.size === 1) {
      const currency = [...currencies][0];
      if (min === 0) priceText = `Free–${formatMoneyAmount(max, currency)}`;
      else if (min === max) priceText = formatMoneyAmount(min, currency);
      else priceText = `${formatMoneyAmount(min, currency)}–${formatMoneyAmount(max, currency)}`;
    }
  }

  const suffix = allSoldOut ? "Sold out" : preOrder ? "Pre-sale" : limited ? "Limited" : "";
  if (!priceText && !suffix) return undefined;
  const combined = priceText && suffix ? `${priceText} · ${suffix}` : priceText || suffix;
  return { label: combined, value: combined, soldOut: allSoldOut };
}

function extractTimeHHMM(value: unknown, timeZone?: string): string | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.trim();
  const m = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?$/.exec(raw);
  if (!m || !localCalendarDate(raw)) return undefined;
  const offset = m[3];
  if (timeZone && offset && UTC_SUFFIX_RE.test(offset)) {
    const normalized = `${raw.slice(0, -offset.length)}Z`;
    try {
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      }).formatToParts(new Date(normalized));
      const hour = parts.find((part) => part.type === "hour")?.value;
      const minute = parts.find((part) => part.type === "minute")?.value;
      if (hour && minute) return `${hour}:${minute}`;
    } catch {
      // Match localCalendarDate's fallback when the time zone is invalid.
    }
  }
  return `${m[1]}:${m[2]}`;
}

function extractImages(node: Json, sourceName: string): ReviewAsset[] | undefined {
  const raw = node.image;
  const first = Array.isArray(raw) ? raw[0] : raw;
  const url = typeof first === "string" ? first : cleanStr((first as Json | null)?.url);
  if (!url || !/^https?:\/\//i.test(url)) return undefined;
  return [
    {
      id: `${sourceName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-cover`,
      label: `${sourceName} event image`,
      sourceUrl: url,
      status: "unknown",
      reason: `Referenced from ${sourceName}; confirm permissions before using as printed art.`,
    },
  ];
}

export function shiftCalendarDay(iso: string, delta: number): string {
  const dt = new Date(`${iso}T12:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

export interface SchemaOrgMapOptions {
  sourceName: string;
  canonicalUrl: string;
  extractDoors?: boolean;
  includeStatusFact?: boolean;
  hiddenVenuePattern?: RegExp;
  timeZone?: string;
  uncertainUtcDateAlternatives?: boolean;
  redactStreetAddress?: boolean;
  includeRegionInCity?: boolean;
  pastEvent?: boolean;
  entitiesById?: Map<string, Json>;
}

const STREET_LIKE_RE = /^\d{1,6}\s+[A-Za-z0-9]|\b(?:street|st\.?|avenue|ave\.?|road|rd\.?|boulevard|blvd\.?|drive|dr\.?|lane|ln\.?|way|court|ct\.?|place|pl\.?|apt|apartment|suite|ste|unit|#\s*\d+)\b/i;
const UTC_SUFFIX_RE = /(?:Z|[+-]00:?00)$/i;

export function mapSchemaOrgEvent(node: Json, opts: SchemaOrgMapOptions): EventData | undefined {
  const rawTitle = cleanStr(node.name);
  const title = rawTitle ? cleanEventName(rawTitle) : undefined;
  if (!title) return undefined;

  const dateISO = localCalendarDate(node.startDate, opts.timeZone);
  const endISO = localCalendarDate(node.endDate, opts.timeZone);
  const confirmUtc = opts.uncertainUtcDateAlternatives && !(opts.timeZone && isValidTimeZone(opts.timeZone));
  const unresolvedUtc = (value: unknown) =>
    confirmUtc && typeof value === "string" && UTC_SUFFIX_RE.test(value.trim());
  const needsUtcConfirm = unresolvedUtc(node.startDate);

  const { attendance, name: rawVenue, address, addressText: addrStr, streetAddress: streetAddr } = physicalLocation(node);
  const hiddenVenue = !!(opts.hiddenVenuePattern && rawVenue && opts.hiddenVenuePattern.test(rawVenue));
  const venueLooksStreet = !!(
    opts.redactStreetAddress &&
    rawVenue &&
    (STREET_LIKE_RE.test(rawVenue) || (streetAddr && rawVenue.toLowerCase() === streetAddr.toLowerCase()))
  );

  let venue: string | undefined;
  let city: string | undefined;
  let region: string | undefined;
  let country: string | undefined;

  if (attendance !== "online" && !hiddenVenue) {
    venue = rawVenue && rawVenue.toLowerCase() !== "online" && !venueLooksStreet ? rawVenue : undefined;
    const rawCity = !opts.redactStreetAddress && addrStr && addrStr.toLowerCase() !== "online"
      ? cleanStr(addrStr.split(",").slice(-2, -1)[0] ?? addrStr)
      : address.city;
    if (rawCity && rawCity.toLowerCase() !== "online") city = rawCity;
    region = address.region;
    country = address.country;
  }

  const schemaTypes = schemaTypesOf(node);
  const keywords = Array.isArray(node.keywords) ? node.keywords.join(" ") : cleanStr(node.keywords);
  const type = inferEventType(schemaTypes, `${title} ${cleanStr(node.description) ?? ""} ${keywords ?? ""}`);

  const makeFact = (id: string, label: string, value = label, confidence = 0.9, kept?: boolean): Fact => ({
    id,
    label,
    value,
    source: opts.sourceName,
    sourceUrl: opts.canonicalUrl,
    confidence,
    provenance: "live",
    ...(kept ? { kept: true } : {}),
  });

  const facts: Fact[] = [];
  if (dateISO) {
    const dateConf = needsUtcConfirm ? 0.5 : 0.9;
    facts.push({
      ...makeFact("date", shortDate(dateISO), dateISO, dateConf, !needsUtcConfirm),
      ...(needsUtcConfirm ? { alternatives: [shiftCalendarDay(dateISO, -1), dateISO, shiftCalendarDay(dateISO, 1)] } : {}),
    });
    if (endISO && endISO > dateISO && !needsUtcConfirm && !unresolvedUtc(node.endDate)) {
      facts.push(makeFact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`, dateConf));
    }
  }

  if (opts.extractDoors) {
    const explicitDoors = extractTimeHHMM(node.doorTime, opts.timeZone);
    const doors = explicitDoors ?? extractTimeHHMM(node.startDate, opts.timeZone);
    if (doors && !unresolvedUtc(explicitDoors ? node.doorTime : node.startDate)) {
      facts.push(makeFact("doors", `Doors ${doors}`, doors));
    }
  }

  if (attendance === "online") {
    facts.push(makeFact("attendance", "Online event", "Online"));
  } else if (attendance === "hybrid") {
    facts.push(makeFact("attendance", "Online & in person", "Hybrid"));
  }

  if (hiddenVenue) {
    facts.push({
      id: "venue",
      label: "Venue: pending",
      value: "Location shown after registration",
      source: opts.sourceName,
      sourceUrl: opts.canonicalUrl,
      confidence: 0.3,
      provenance: "pending",
    });
  } else if (venue) {
    facts.push(makeFact("venue", venue));
  }
  if (city) {
    const cityVal = opts.includeRegionInCity && region ? `${city}, ${region}` : city;
    facts.push(makeFact("city", cityVal, cityVal));
  } else if (opts.includeRegionInCity && region && attendance !== "online") {
    facts.push(makeFact("city", region, region));
  }
  if (country && attendance !== "online") facts.push(makeFact("country", country));

  const organizers = extractOrganizerNames(node, opts.entitiesById);
  if (organizers.length > 0) {
    facts.push(makeFact("organizer", `Hosted by ${organizers[0]}`, organizers.join(", ")));
  }

  const performers = extractPerformerNames(node);
  if (performers.length > 0 && !(performers.length === 1 && performers[0].toLowerCase() === title.toLowerCase())) {
    facts.push(makeFact("lineup", performers.slice(0, 3).join(" · "), performers.join(", ")));
  }

  const status = mapSchemaEventStatus(node);
  if (status) {
    facts.push(makeFact("status", status.label, status.value));
  } else if (opts.pastEvent) {
    facts.push(makeFact("status", "Past event", "Past event"));
  } else if (opts.includeStatusFact) {
    const offer = extractOfferSummary(node);
    if (offer?.soldOut) facts.push(makeFact("status", "Sold out", "Sold out"));
  }

  const offer = extractOfferSummary(node);
  if (offer) {
    facts.push(makeFact("price", offer.label, offer.value));
  }

  const superEvent = cleanStr((firstItem(node.superEvent) as Json | undefined)?.name);
  const assets = extractImages(node, opts.sourceName);

  return {
    type,
    title,
    subtitle: superEvent,
    venue,
    city,
    dateISO,
    sourceUrl: opts.canonicalUrl,
    facts,
    ...(assets ? { assets } : {}),
  };
}
