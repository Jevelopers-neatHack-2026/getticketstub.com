import {
  analyzeTailHtml,
  coercePublicHttpUrl,
  extractTailOpenGraphEvent,
  mapTailSchemaEvent,
  type Json,
  type TailExtractOutcome,
} from "./adapters/tail";

const AU_HOSTS = new Set(["trybooking.com", "www.trybooking.com"]);
const NZ_HOSTS = new Set(["trybooking.co.nz", "www.trybooking.co.nz"]);
const UK_HOSTS = new Set(["trybooking.co.uk", "www.trybooking.co.uk"]);
const RESERVED_SLUGS = new Set([
  "au",
  "nz",
  "uk",
  "us",
  "events",
  "book",
  "organisers",
  "organizers",
  "admin",
  "login",
  "about-us",
  "about",
  "pricing",
  "contact",
  "help",
  "privacy",
  "terms",
  "features",
]);
const EVENT_CODE_RE = /^[a-z0-9]{4,16}$/i;
const EID_RE = /^\d+$/;

export interface TryBookingEventLink {
  kind: "event";
  region: "au" | "nz" | "uk";
  id: string;
  canonicalId: string;
  url: string;
}

export type TryBookingUrlMatch = TryBookingEventLink | { kind: "not_event"; message: string };

export const TRYBOOKING_NOT_EVENT_MESSAGE =
  "Open a single TryBooking event page and copy its link. Country landing, search, and organiser pages cannot make a stub.";

export const TRYBOOKING_FALLBACK_MESSAGE =
  "TryBooking didn't publish readable event details on this page. Enter the event details manually.";

const REGION_DEFAULT_TZ: Record<"au" | "nz" | "uk", string> = {
  au: "Australia/Sydney",
  nz: "Pacific/Auckland",
  uk: "Europe/London",
};

/**
 * TryBooking URL parser (#175):
 * - Probe 2026-12-24: `www.trybooking.co.uk` -> `301 https://www.trybooking.com/uk/` -> `200` (Organization/WebSite only).
 * - Canonicalizes `.com`, `.co.nz` -> `.com/nz/`, `.co.uk` -> `.com/uk/` locally onto `https://www.trybooking.com/...`.
 * - Refuses country landing pages (`/`, `/au`, `/nz`, `/uk`), `/events` search, and organiser/admin paths pre-fetch.
 */
export function parseTryBookingUrl(input: string | URL): TryBookingUrlMatch | undefined {
  const url = coercePublicHttpUrl(input);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");

  let baseRegion: "au" | "nz" | "uk" | undefined;
  if (AU_HOSTS.has(host)) baseRegion = "au";
  else if (NZ_HOSTS.has(host)) baseRegion = "nz";
  else if (UK_HOSTS.has(host)) baseRegion = "uk";
  if (!baseRegion) return undefined;

  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: TRYBOOKING_NOT_EVENT_MESSAGE };
  }

  const segs = url.pathname.split("/").filter(Boolean);
  let region = baseRegion;
  let rest = segs;
  if (baseRegion === "au" && (segs[0]?.toLowerCase() === "nz" || segs[0]?.toLowerCase() === "uk")) {
    region = segs[0].toLowerCase() as "nz" | "uk";
    rest = segs.slice(1);
  }

  const prefix = region === "au" ? "" : `/${region}`;

  if (rest.length === 1 && EVENT_CODE_RE.test(rest[0]) && !RESERVED_SLUGS.has(rest[0].toLowerCase())) {
    const code = rest[0];
    return {
      kind: "event",
      region,
      id: code.toUpperCase(),
      canonicalId: `trybooking:${region}:${code.toUpperCase()}`,
      url: `https://www.trybooking.com${prefix}/${code}`,
    };
  }

  const eids = url.searchParams.getAll("eid");
  const eid = eids[0];
  const joined = rest.map((s) => s.toLowerCase()).join("/");
  if (eid && EID_RE.test(eid) && eids.every((value) => value === eid) && (joined === "events/landing" || joined === "book/event")) {
    return {
      kind: "event",
      region,
      id: `eid-${eid}`,
      canonicalId: `trybooking:eid:${eid}`,
      url: `https://www.trybooking.com${prefix}/events/landing?eid=${eid}`,
    };
  }

  return { kind: "not_event", message: TRYBOOKING_NOT_EVENT_MESSAGE };
}

function inferTryBookingTz(node: Json, region: "au" | "nz" | "uk"): string {
  const offers = Array.isArray(node.offers) ? node.offers : node.offers ? [node.offers] : [];
  for (const o of offers) {
    if (!o || typeof o !== "object") continue;
    const cur = (o as Json).priceCurrency;
    if (cur === "NZD") return "Pacific/Auckland";
    if (cur === "GBP") return "Europe/London";
    if (cur === "AUD") return "Australia/Sydney";
  }
  return REGION_DEFAULT_TZ[region];
}

/** Extracts TryBooking Schema.org or OpenGraph event data using AU/NZ/UK local timezones cleanly. */
export function tryBookingEvent(html: string, link: TryBookingEventLink): TailExtractOutcome {
  if (/<title[^>]*>\s*TryBooking(?:\s+(?:Australia|NZ|UK))?\s*<\/title>/i.test(html)) {
    return { kind: "not_event", message: TRYBOOKING_NOT_EVENT_MESSAGE };
  }

  const analysis = analyzeTailHtml(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: TRYBOOKING_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind === "event") {
    const event = mapTailSchemaEvent(analysis.node, {
      sourceName: "TryBooking",
      canonicalUrl: link.url,
      defaultTimeZone: inferTryBookingTz(analysis.node, link.region),
    });
    if (event) return { kind: "ok", event };
  }

  const og = extractTailOpenGraphEvent(html, {
    sourceName: "TryBooking",
    canonicalUrl: link.url,
    marketingTitlePattern: /^TryBooking\b/i,
  });
  if (og) return { kind: "ok", event: og.event, dateConfidence: og.dateConfidence };

  return { kind: "private_manual", message: TRYBOOKING_FALLBACK_MESSAGE };
}
