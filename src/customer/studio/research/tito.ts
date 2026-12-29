import type { EventData, Fact } from "../types";
import { guessDateRangeFromText } from "./dates";
import { decodeHtmlEntities } from "./jsonLdStructured";
import { extractMetaTag, extractTitleTag, inferEventType, shortDate } from "./adapters/schemaOrg";

const TITO_HOSTS = new Set(["ti.to", "www.ti.to"]);
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const RESERVED_ACCOUNTS = new Set([
  "home",
  "about",
  "pricing",
  "features",
  "customers",
  "login",
  "signin",
  "signup",
  "privacy",
  "terms",
  "blog",
  "contact",
  "jobs",
  "docs",
  "support",
]);

const CHECKOUT_SUBPATHS = new Set(["registrations", "registration", "checkout", "tickets", "orders", "rsvp"]);

export interface TitoEventLink {
  kind: "event";
  account: string;
  eventSlug: string;
  canonicalId: string;
  sourceRef: string;
  url: string;
}

export type TitoUrlMatch = TitoEventLink | { kind: "not_event"; message: string };

export const TITO_HOME_MESSAGE = "Open a single Tito event and copy its link.";
export const TITO_ORGANISER_MESSAGE = "This is an organiser's page on Tito. Open an event and copy its link.";
export const TITO_CHECKOUT_MESSAGE = "Copy the public Tito event link rather than a checkout or registration link.";

/**
 * Tito host/path recognizer (#163).
 * Verification note (2026-12-24): Probing `{account}.tito.page` (`scipy.tito.page/`, `scipy.tito.page/scipy2026`,
 * `scipy2026.tito.page/`) returned HTTP 404 (`x-carlos-version`), confirming custom subdomains are optional Pro routes
 * rather than canonical public paths; `ti.to/{account}/{event}` is primary and strips `/with/{ticket}` + query strings.
 */
export function parseTitoUrl(input: string | URL): TitoUrlMatch | undefined {
  let url: URL;
  try {
    url = input instanceof URL ? input : new URL(/^[a-z][a-z0-9+.-]*:/i.test(input) ? input : `https://${input}`);
  } catch {
    return undefined;
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || (url.port && url.port !== "80" && url.port !== "443")) {
    return undefined;
  }
  const host = url.hostname.toLowerCase();
  if (!TITO_HOSTS.has(host)) return undefined;

  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: TITO_HOME_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  if (segs.length === 0 || RESERVED_ACCOUNTS.has(segs[0].toLowerCase())) {
    return { kind: "not_event", message: TITO_HOME_MESSAGE };
  }
  if (segs.length === 1 && SLUG_RE.test(segs[0])) {
    return { kind: "not_event", message: TITO_ORGANISER_MESSAGE };
  }
  if (segs.length >= 2 && SLUG_RE.test(segs[0]) && SLUG_RE.test(segs[1])) {
    if (segs.length === 2 || (segs.length === 4 && segs[2].toLowerCase() === "with" && SLUG_RE.test(segs[3]))) {
      const account = segs[0];
      const eventSlug = segs[1];
      return {
        kind: "event",
        account,
        eventSlug,
        canonicalId: `tito:event:${account.toLowerCase()}:${eventSlug.toLowerCase()}`,
        sourceRef: `source:tito-event-${account}-${eventSlug}`,
        url: `https://ti.to/${account}/${eventSlug}`,
      };
    }
    if (segs[2] && CHECKOUT_SUBPATHS.has(segs[2].toLowerCase())) {
      return { kind: "not_event", message: TITO_CHECKOUT_MESSAGE };
    }
  }
  return { kind: "not_event", message: TITO_HOME_MESSAGE };
}

function innerTextOfBlock(html: string, className: string): string | undefined {
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`class=["'][^"']*\\b${escaped}\\b[^"']*["'][^>]*>([\\s\\S]*?)<\\/div>`, "i");
  const m = re.exec(html);
  if (!m?.[1]) return undefined;
  return decodeHtmlEntities(m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));
}

function normalizeTitoDateHeader(raw: string): string {
  // Strip leading clock times (`9am, `, `11pm, `) so cross-month/ordinal ranges parse uniformly.
  return raw.replace(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm),?\s+/gi, "");
}

function extractCityFromTitoLocation(locationText: string): string | undefined {
  const trimmed = locationText.trim();
  if (!trimmed || /^(?:online|virtual)$/i.test(trimmed)) return undefined;
  const cityState = /^([A-Za-zÀ-ÿ .'-]+),\s*[A-Z]{2}\b/.exec(trimmed);
  if (cityState) return cityState[1].trim();
  const lastComma = trimmed.split(/\s*,\s*/).filter(Boolean);
  if (lastComma.length >= 2) {
    return lastComma[lastComma.length - 1].replace(/^Downtown\s+/i, "").trim();
  }
  return undefined;
}

export type TitoExtractResult =
  | { kind: "ok"; event: EventData; dateConfidence: number }
  | { kind: "not_event"; message: string }
  | undefined;

/** Extract conference facts from Tito HTML headers (`tito-event-homepage--basic-info-*`) and Open Graph tags. */
export function titoEvent(html: string, link: TitoEventLink): TitoExtractResult {
  const accountMeta = extractMetaTag(html, "tito-account-slug");
  const eventMeta = extractMetaTag(html, "tito-event-slug");
  const rawOgTitle = extractMetaTag(html, "og:title") ?? extractTitleTag(html);

  if ((accountMeta && !eventMeta) || (rawOgTitle && /^Events for\s+/i.test(rawOgTitle))) {
    return { kind: "not_event", message: TITO_ORGANISER_MESSAGE };
  }

  const h1Match = /<h1[^>]*class=["'][^"']*event-title[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const title = rawOgTitle?.trim() || (h1Match?.[1] ? decodeHtmlEntities(h1Match[1].replace(/<[^>]+>/g, " ")) : undefined);
  if (!title) return undefined;

  const calHeader = innerTextOfBlock(html, "tito-event-homepage--basic-info-cal");
  const locHeader = innerTextOfBlock(html, "tito-event-homepage--basic-info-location");
  const ogDesc = extractMetaTag(html, "og:description") ?? extractMetaTag(html, "description") ?? "";

  const range =
    (calHeader ? guessDateRangeFromText(normalizeTitoDateHeader(calHeader)) : undefined) ??
    guessDateRangeFromText(normalizeTitoDateHeader(ogDesc));
  const dateISO = range?.startISO;
  const endISO = range?.endISO;

  const isOnline = !!(locHeader && /^(?:online|virtual)\b/i.test(locHeader));
  const venue = !isOnline && locHeader ? locHeader : undefined;
  const city = venue ? extractCityFromTitoLocation(venue) : undefined;

  const makeFact = (id: string, label: string, value = label, confidence = 0.75, kept?: boolean): Fact => ({
    id,
    label,
    value,
    source: "Tito",
    sourceUrl: link.url,
    confidence,
    provenance: "live",
    ...(kept ? { kept: true } : {}),
  });

  const facts: Fact[] = [];
  if (dateISO) {
    facts.push(makeFact("date", shortDate(dateISO), dateISO, 0.75, true));
    if (endISO && endISO > dateISO) {
      facts.push(makeFact("date_range", `${shortDate(dateISO)} – ${shortDate(endISO)}`, `${dateISO} – ${endISO}`, 0.75));
    }
  }
  if (isOnline) {
    facts.push(makeFact("attendance", "Online event", "Online", 0.75));
  } else if (venue) {
    facts.push(makeFact("venue", venue));
  }
  if (city) facts.push(makeFact("city", city));

  return {
    kind: "ok",
    dateConfidence: dateISO ? 0.75 : 0,
    event: {
      type: inferEventType([], `${title} ${ogDesc}`),
      title,
      venue,
      city,
      dateISO,
      sourceUrl: link.url,
      facts,
    },
  };
}
