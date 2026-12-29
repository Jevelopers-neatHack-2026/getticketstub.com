import type { ProviderId, RestrictedProviderId } from "./providerIds";

// Shared provider labels and fallback contract. No provider URLs are fetched here.
export interface RestrictedProviderSpec {
  id: RestrictedProviderId;
  label: string;
  hosts: readonly string[];
  subdomains: boolean;
  hostMatch?: (host: string) => boolean;
  /** Defaults to true with eventMatch. Explicit true without eventMatch offers manual entry on every path. */
  shortCircuit?: boolean;
  /** When set, matching URLs short-circuit before fetching and non-matching URLs are refused. */
  eventMatch?: (url: URL) => boolean;
  /** True when registered only for `access_restricted` provider attribution on an open schema.org adapter. */
  attributionOnly?: boolean;
  nonEventMessage?: string | ((url: URL) => string);
  restrictedMessage?: string;
}

const VIAGOGO_HOSTS = ["viagogo.com", "www.viagogo.com", "viagogo.co.uk", "www.viagogo.co.uk"];
const STUBHUB_INTL_DOMAINS = [
  "stubhub.ie",
  "stubhub.co.uk",
  "stubhub.es",
  "stubhub.dk",
  "stubhub.fi",
  "stubhub.gr",
  "stubhub.fr",
  "stubhub.it",
  "stubhub.pt",
  "stubhub.pl",
  "stubhub.se",
  "stubhub.nl",
  "stubhub.lu",
  "stubhub.cz",
  "stubhub.be",
  "stubhub.co.at",
  "stubhub.de",
  "stubhub.mx",
] as const;

const STUBHUB_INTL_HOSTS = STUBHUB_INTL_DOMAINS.flatMap((d) => [d, `www.${d}`]);

const FGT_SERVICE_SUBDOMAINS = new Set(["www", "support", "manage", "admin", "api", "assets", "static", "cart", "checkout", "queue"]);

export function isFrontGateStorefrontEventPath(path: string): boolean {
  return !/^\/events\/?$/i.test(path) && !/^\/(?:cart|checkout|login|account|support)(?:\/|$)/i.test(path);
}

const BILLETTO_DOMAINS = [
  "billetto.com",
  "billetto.co.uk",
  "billetto.dk",
  "billetto.se",
  "billetto.no",
  "billetto.fi",
  "billetto.de",
  "billetto.at",
  "billetto.be",
  "billetto.nl",
  "billetto.fr",
  "billetto.es",
  "billetto.pt",
  "billetto.it",
  "billetto.ie",
] as const;

const BILLETTO_HOSTS = [...BILLETTO_DOMAINS.flatMap((d) => [d, `www.${d}`]), "go.billetto.com"];

export const PROVIDERS: readonly RestrictedProviderSpec[] = [
  {
    id: "facebook",
    label: "Facebook",
    hosts: ["facebook.com", "www.facebook.com", "m.facebook.com"],
    subdomains: false,
    eventMatch: (url) => /^\/events\/\d+\/?$/.test(url.pathname),
    nonEventMessage: "Use a direct Facebook event link (/events/ followed by its numeric ID), not a directory, profile, or other page.",
    restrictedMessage: "Enter the Facebook event details to make your stub.",
  },
  {
    id: "axs",
    label: "AXS",
    hosts: ["axs.com"],
    subdomains: true,
    eventMatch: (url) => /^\/(?:[a-z]{2}\/)?events\/\d+(?:\/[^/]+)?\/?$/.test(url.pathname),
    nonEventMessage: "Use an AXS event link, not a listing, venue, or artist page.",
    restrictedMessage: "AXS doesn't let us read its event pages automatically. Check these details and we'll make your stub.",
  },
  {
    id: "seatgeek",
    label: "SeatGeek",
    hosts: ["seatgeek.com", "www.seatgeek.com", "seatgeek.ca"],
    subdomains: false,
    eventMatch: (url) =>
      /^\/[^/]+\/[^/]+-\d{4}-\d{2}-\d{2}[^/]*\/[^/]+\/\d+\/?$/.test(url.pathname) ||
      /^\/events\/[^/]+\/\d+\/?$/.test(url.pathname),
    nonEventMessage: "Use a SeatGeek event link, not a performer, venue, category, or search page.",
  },
  {
    id: "stubhub_na",
    label: "StubHub",
    hosts: ["stubhub.com", "www.stubhub.com", "stubhub.ca", "www.stubhub.ca", ...VIAGOGO_HOSTS],
    subdomains: false,
    eventMatch: (url) => /^\/(?:[^/]+\/)?event\/\d+\/?$/.test(url.pathname) || /^\/(?:[^/]+\/)*E-\d+\/?$/.test(url.pathname),
    nonEventMessage: "Use a StubHub or viagogo event link, not a performer, venue, or search page.",
  },
  {
    id: "stubhub_intl",
    label: "StubHub International",
    hosts: STUBHUB_INTL_HOSTS,
    subdomains: false,
    eventMatch: (url) => /^\/(?:(?:de|fr)\/)?(?:[^/]+\/)?(?:event|entradas|billets|biglietti)\/\d+\/?$/i.test(url.pathname),
    nonEventMessage: "Use a StubHub International event link, not a performer, venue, or search page.",
  },
  {
    id: "ra",
    label: "Resident Advisor",
    hosts: ["ra.co", "www.ra.co", "residentadvisor.net", "www.residentadvisor.net", "de.ra.co", "ja.ra.co"],
    subdomains: false,
    eventMatch: (url) => /^\/events\/\d+\/?$/.test(url.pathname),
    nonEventMessage: "Use a Resident Advisor event link, not a listing or profile page.",
  },
  {
    id: "eventim",
    label: "EVENTIM",
    hosts: [
      "eventim.com",
      "www.eventim.com",
      "eventim.us",
      "www.eventim.us",
      "eventim.de",
      "www.eventim.de",
      "eventim.co.uk",
      "www.eventim.co.uk",
      "eventim.at",
      "www.eventim.at",
    ],
    subdomains: false,
    eventMatch: (url) =>
      /^\/event\/[^/]+-\d+\/?$/.test(url.pathname) ||
      /^\/event\/[^/]+\/\d+\/?$/.test(url.pathname) ||
      /^\/artist\/[^/]+\/[^/]+-\d+\/?$/.test(url.pathname),
    nonEventMessage: "Use an EVENTIM event link, not a home, artist, venue, or search page.",
  },
  {
    id: "see_tickets",
    label: "See Tickets",
    hosts: [
      "seetickets.com",
      "www.seetickets.com",
      "seetickets.us",
      "www.seetickets.us",
      "seetickets.fr",
      "www.seetickets.fr",
      "seetickets.nl",
      "www.seetickets.nl",
    ],
    subdomains: false,
    eventMatch: (url) => /^\/(?:(?:fr|nl)\/)?event\/(?:[^/]+\/)*[^/]+\/\d+\/?$/.test(url.pathname),
    nonEventMessage: "Use a See Tickets event link, not a home, artist, venue, or search page.",
  },
  {
    id: "shotgun",
    label: "Shotgun",
    hosts: ["shotgun.live", "www.shotgun.live"],
    subdomains: false,
    // Event paths are unverified; a slug is only a manual title suggestion.
    shortCircuit: true,
  },
  {
    id: "etix",
    label: "Etix",
    hosts: ["etix.com"],
    subdomains: true,
    eventMatch: (url) =>
      /^\/ticket\/p\/\d+(?:\/[^/]+)?\/?$/.test(url.pathname) ||
      (url.pathname === "/ticket/online/performanceSearch.jsp" && /^\d+$/.test(url.searchParams.get("performance_id") ?? "")),
    nonEventMessage: "Use an Etix event link, not a venue, organization, or search page.",
  },
  {
    id: "tixr",
    label: "Tixr",
    hosts: ["tixr.com"],
    subdomains: true,
    eventMatch: (url) => /^\/groups\/[^/]+\/events\/[^/]+\/?$/.test(url.pathname),
    nonEventMessage: "Use a Tixr event link, not a group, venue, or creator page.",
  },
  { id: "skiddle", label: "Skiddle", hosts: ["skiddle.com"], subdomains: true },
  {
    id: "zeffy",
    label: "Zeffy",
    hosts: ["zeffy.com"],
    subdomains: true,
    eventMatch: (url) => /^\/[a-z]{2}(?:-[A-Za-z]{2})?\/ticketing\/[^/]+\/?$/.test(url.pathname),
    nonEventMessage: "Use a Zeffy event ticketing link, not a donation, fundraising, or organization page.",
  },
  {
    id: "ticketsource",
    label: "TicketSource",
    hosts: ["ticketsource.co.uk", "ticketsource.com", "ticketsource.us", "ticketsource.eu"],
    subdomains: true,
    eventMatch: (url) =>
      /^\/whats-on\/[^/]+\/[^/]+\/[^/]+\/[^/]+\/?$/.test(url.pathname) ||
      /^\/(?!whats-on(?:\/|$)|home(?:\/|$)|features(?:\/|$)|pricing(?:\/|$)|blog(?:\/|$)|login(?:\/|$)|help(?:\/|$)|support(?:\/|$)|about(?:\/|$)|contact(?:\/|$))[^/]+\/(?:e-[A-Za-z0-9]+|[^/]+\/[A-Za-z0-9_-]+)\/?$/.test(url.pathname),
    nonEventMessage: "Use a TicketSource event link, not an organizer or marketing page.",
  },
  {
    id: "ticketek",
    label: "Ticketek",
    hosts: [
      "ticketek.com.au",
      "www.ticketek.com.au",
      "premier.ticketek.com.au",
      "ticketek.co.nz",
      "www.ticketek.co.nz",
      "premier.ticketek.co.nz",
    ],
    subdomains: false,
    eventMatch: (url) =>
      /^\/shows\/show\.aspx$/i.test(url.pathname) &&
      /^[A-Za-z0-9_-]{2,40}$/.test(url.searchParams.get("sh") ?? ""),
    nonEventMessage: "Use a Ticketek show link (/shows/show.aspx?sh=...), not a home, venue, or listing page.",
  },
  {
    id: "platinumlist",
    label: "Platinumlist",
    hosts: [
      "platinumlist.net",
      "www.platinumlist.net",
      "dubai.platinumlist.net",
      "riyadh.platinumlist.net",
      "abu-dhabi.platinumlist.net",
      "doha.platinumlist.net",
      "cairo.platinumlist.net",
      "jeddah.platinumlist.net",
      "sharjah.platinumlist.net",
      "manama.platinumlist.net",
      "muscat.platinumlist.net",
      "kuwait.platinumlist.net",
    ],
    subdomains: false,
    eventMatch: (url) => /^\/event-tickets\/\d+\/[^/]+\/?$/.test(url.pathname),
    nonEventMessage: "Use a dated Platinumlist event link (/event-tickets/...), not a listing, attraction, or tour page.",
  },
  {
    id: "klook",
    label: "Klook",
    hosts: ["klook.com", "www.klook.com"],
    subdomains: false,
    eventMatch: (url) => /^\/(?:[a-z]{2}(?:-[A-Za-z]{2,4})?\/)?(?:event-detail|activity)\/\d+(?:-[^/]+)?\/?$/.test(url.pathname),
    nonEventMessage: "Use a Klook event or attraction link (/event-detail/ or /activity/), not a destination guide, hub, hotel, rail, or transfer page.",
  },
  {
    id: "kkday",
    label: "KKday",
    hosts: ["kkday.com", "www.kkday.com"],
    subdomains: false,
    eventMatch: (url) =>
      /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?product\/\d+(?:-[^/]+)?\/?$/i.test(url.pathname) &&
      !/\/product\/\d+[^/]*-(?:esim|sim-card|pocket-wifi|wi-fi|wifi|airport-transfer|private-transfer|rail-pass|jr-pass|car-rental|multi-day-tour)(?:-|$)/i.test(url.pathname),
    nonEventMessage: "Use a KKday dated event or attraction ticket link (/product/...), not a destination guide, blog, transport pass, transfer, SIM, or hotel page.",
    restrictedMessage: "KKday doesn't let us read this page automatically. Enter the event or visit date and details to make your stub.",
  },
  {
    id: "bookmyshow",
    label: "BookMyShow",
    hosts: ["in.bookmyshow.com"],
    subdomains: false,
    eventMatch: (url) => /^\/(?:[^/]+\/)?(?:events|plays|sports|activities|comedy)\/[^/]+\/ET[A-Za-z0-9]+\/?$/i.test(url.pathname),
    nonEventMessage: (url) =>
      /^\/(?:[^/]+\/)?(?:movies|buytickets|cinemas)(?:\/|$)/i.test(url.pathname)
        ? "Movies aren't supported yet on BookMyShow. Use a live event, play, comedy, or sport link."
        : "Use a BookMyShow live event, play, comedy, or sport link, not a home, city, or listing page.",
  },
  {
    id: "billetto",
    label: "Billetto",
    hosts: BILLETTO_HOSTS,
    subdomains: false,
    eventMatch: (url) =>
      url.hostname.toLowerCase().replace(/\.$/, "") !== "go.billetto.com" &&
      /^\/e\/[^/]+-\d+\/?$/i.test(url.pathname),
    nonEventMessage: "Use a Billetto event link (/e/...), not a home, chooser, or go.billetto.com marketing page.",
  },
  {
    id: "kktix",
    label: "KKTIX",
    hosts: ["kktix.com", "www.kktix.com", "kktix.cc"],
    subdomains: true,
    hostMatch: (host) =>
      host === "kktix.com" ||
      host === "www.kktix.com" ||
      host === "kktix.cc" ||
      (/^[a-z0-9-]+\.kktix\.cc$/.test(host) && host !== "www.kktix.cc" && host !== "support.kktix.cc"),
    eventMatch: (url) =>
      url.hostname.toLowerCase().replace(/\.$/, "") !== "kktix.cc" &&
      /^\/events\/[^/]+\/?$/.test(url.pathname),
    nonEventMessage: "Use a KKTIX event link (/events/...), not an organiser home page or listing.",
  },
  {
    id: "universe",
    label: "Universe",
    hosts: ["universe.com", "www.universe.com"],
    subdomains: false,
    shortCircuit: false,
    eventMatch: (url) => /^\/events\/[^/]+\/?$/i.test(url.pathname),
    nonEventMessage: "Use a Universe event link (/events/...), not an explore, category, or user page.",
    restrictedMessage: "We couldn't find or read this Universe event automatically. Enter the event details to make your stub.",
  },
  {
    id: "frontgate",
    label: "FrontGate Tickets",
    hosts: ["frontgatetickets.com", "www.frontgatetickets.com"],
    subdomains: true,
    shortCircuit: false,
    hostMatch: (host) =>
      host === "frontgatetickets.com" ||
      host === "www.frontgatetickets.com" ||
      (/^[a-z0-9-]+\.frontgatetickets\.com$/.test(host) && !FGT_SERVICE_SUBDOMAINS.has(host.split(".")[0])),
    eventMatch: (url) => {
      const host = url.hostname.toLowerCase().replace(/\.$/, "");
      if (host === "frontgatetickets.com" || host === "www.frontgatetickets.com") {
        return /^\/events\/[^/]+\/?$/i.test(url.pathname);
      }
      return isFrontGateStorefrontEventPath(url.pathname);
    },
    nonEventMessage: "Use a FrontGate Tickets event or festival storefront link, not a listing or service page.",
    restrictedMessage: "We couldn't find this FrontGate Tickets event automatically. Enter the event details to make your stub.",
  },
  { id: "fienta", label: "Fienta", hosts: ["fienta.com", "www.fienta.com"], subdomains: false, attributionOnly: true },
  { id: "puntoticket", label: "Punto Ticket", hosts: ["puntoticket.com", "www.puntoticket.com"], subdomains: false, attributionOnly: true },
  { id: "ticketbud", label: "Ticketbud", hosts: ["ticketbud.com"], subdomains: true, attributionOnly: true },
  { id: "eventbee", label: "Eventbee", hosts: ["eventbee.com", "www.eventbee.com"], subdomains: false, attributionOnly: true },
  { id: "moshtix", label: "Moshtix", hosts: ["moshtix.com.au", "www.moshtix.com.au", "moshtix.co.nz", "www.moshtix.co.nz"], subdomains: false, attributionOnly: true },
  { id: "nolworld", label: "NOL World", hosts: ["world.nol.com"], subdomains: false, attributionOnly: true },
  { id: "eplus", label: "eplus", hosts: ["eplus.jp", "www.eplus.jp"], subdomains: false, attributionOnly: true },
  { id: "thaiticketmajor", label: "ThaiTicketMajor", hosts: ["thaiticketmajor.com", "www.thaiticketmajor.com", "booking.thaiticketmajor.com"], subdomains: false, attributionOnly: true },
  { id: "oztix", label: "Oztix", hosts: ["oztix.com.au", "www.oztix.com.au", "tickets.oztix.com.au"], subdomains: false, attributionOnly: true },
  { id: "ticketco", label: "TicketCo", hosts: ["ticketco.events"], subdomains: true, attributionOnly: true },
  { id: "ticketpass", label: "Ticketpass", hosts: ["ticketpass.org", "www.ticketpass.org"], subdomains: false, attributionOnly: true },
  { id: "sistic", label: "SISTIC", hosts: ["sistic.com.sg", "www.sistic.com.sg"], subdomains: false, attributionOnly: true },
  { id: "sympla", label: "Sympla", hosts: ["sympla.com.br", "www.sympla.com.br", "bileto.sympla.com.br"], subdomains: false, attributionOnly: true },
  { id: "showpass", label: "Showpass", hosts: ["showpass.com", "www.showpass.com"], subdomains: false, attributionOnly: true },
  { id: "ticketpia", label: "Ticket Pia", hosts: ["t.pia.jp"], subdomains: false, attributionOnly: true },
  { id: "ticketmelon", label: "Ticketmelon", hosts: ["ticketmelon.com", "www.ticketmelon.com"], subdomains: false, attributionOnly: true },
  { id: "ticketspice", label: "TicketSpice", hosts: ["ticketspice.com"], subdomains: true, attributionOnly: true },
  { id: "eventcreate", label: "EventCreate", hosts: ["eventcreate.com"], subdomains: true, attributionOnly: true },
  { id: "simpletix", label: "SimpleTix", hosts: ["simpletix.com"], subdomains: true, attributionOnly: true },
  { id: "onthestage", label: "On The Stage", hosts: ["onthestage.com", "www.onthestage.com", "onthestage.tickets", "www.onthestage.tickets"], subdomains: false, attributionOnly: true },
  { id: "trybooking", label: "TryBooking", hosts: ["trybooking.com", "www.trybooking.com", "trybooking.co.nz", "www.trybooking.co.nz", "trybooking.co.uk", "www.trybooking.co.uk"], subdomains: false, attributionOnly: true },
  { id: "quicket", label: "Quicket", hosts: ["quicket.co.za", "www.quicket.co.za", "quicket.com", "www.quicket.com", "qkt.io", "www.qkt.io"], subdomains: false, attributionOnly: true },
  { id: "peatix", label: "Peatix", hosts: ["peatix.com", "www.peatix.com"], subdomains: false, attributionOnly: true },
  { id: "ticketino", label: "TICKETINO", hosts: ["ticketino.com", "www.ticketino.com"], subdomains: false, attributionOnly: true },
  { id: "fatsoma", label: "Fatsoma", hosts: ["fatsoma.com", "www.fatsoma.com"], subdomains: false, attributionOnly: true },
  {
    id: "weezevent",
    label: "Weezevent",
    hosts: ["my.weezevent.com", "weezevent.com", "www.weezevent.com"],
    subdomains: false,
    attributionOnly: true,
  },
  {
    id: "district",
    label: "District",
    hosts: ["district.in", "www.district.in", "district.ae", "www.district.ae"],
    subdomains: false,
    attributionOnly: true,
  },
];

export type { ProviderId };
export interface ManualFallback {
  kind: "manual_event";
  provider: ProviderId;
  url: string;
  title: string;
}

function normalizedHost(url: URL): string {
  return url.hostname.toLowerCase().replace(/\.$/, "");
}

export function providerForUrl(url: URL) {
  const host = normalizedHost(url);
  return PROVIDERS.find((p) =>
    p.hostMatch
      ? p.hostMatch(host)
      : p.hosts.some((root) => host === root || (p.subdomains && host.endsWith(`.${root}`))),
  );
}

export function providerLabel(id: ProviderId): string {
  return PROVIDERS.find((p) => p.id === id)?.label ?? "This site";
}

export function restrictedMessageFor(source: ProviderId | ManualFallback): string {
  const id = typeof source === "string" ? source : source.provider;
  const spec = PROVIDERS.find((p) => p.id === id);
  const isViagogo = id === "stubhub_na" && typeof source !== "string" && VIAGOGO_HOSTS.includes(normalizedHost(new URL(source.url)));
  const label = isViagogo ? "viagogo" : spec?.label ?? "This site";
  return spec?.restrictedMessage ?? `${label} doesn't let us read this page automatically. Enter the event details to make your stub.`;
}

/** Whether to offer manual entry before fetching, not proof that the URL is an event. */
export function isRestrictedEvent(url: URL): boolean {
  const provider = providerForUrl(url);
  if (!provider?.eventMatch) return provider?.shortCircuit === true;
  return provider.shortCircuit !== false && provider.eventMatch(url);
}

/** Return a non-event refusal message when a restricted provider defines strict event paths and the URL does not match. */
export function restrictedNonEventRefusal(url: URL): string | undefined {
  const provider = providerForUrl(url);
  if (!provider?.eventMatch || provider.eventMatch(url)) return undefined;
  const msg = typeof provider.nonEventMessage === "function" ? provider.nonEventMessage(url) : provider.nonEventMessage;
  return msg ?? `Use a ${provider.label} event link, not a listing or profile page.`;
}

export function manualFallback(url: URL, suggestedTitle?: string): ManualFallback {
  const provider = providerForUrl(url)?.id ?? "unknown";
  const clean = new URL(url);
  clean.search = "";
  clean.hash = "";
  if (provider === "ticketsource") {
    clean.hostname = clean.hostname.replace(/\.ticketsource\.(?:us|eu)$/i, ".ticketsource.com").replace(/^ticketsource\.(?:us|eu)$/i, "ticketsource.com");
  }
  if (provider === "klook" && clean.hostname.toLowerCase() === "klook.com") {
    clean.hostname = "www.klook.com";
  }
  if (provider === "kkday" && clean.hostname.toLowerCase() === "kkday.com") {
    clean.hostname = "www.kkday.com";
  }
  if (provider === "universe" && clean.hostname.toLowerCase() === "universe.com") {
    clean.hostname = "www.universe.com";
  }
  if (provider === "ticketek" && /^\/shows\/show\.aspx$/i.test(clean.pathname)) {
    const sh = url.searchParams.get("sh");
    if (sh && /^[A-Za-z0-9_-]{2,40}$/.test(sh)) clean.search = `?sh=${encodeURIComponent(sh)}`;
  }
  if (provider === "etix" && clean.pathname === "/ticket/online/performanceSearch.jsp") {
    const pid = url.searchParams.get("performance_id");
    if (pid && /^\d+$/.test(pid)) clean.search = `?performance_id=${pid}`;
  }
  if (provider === "ticketpia") {
    const bundleCd = url.searchParams.get("eventBundleCd")?.trim();
    if (bundleCd && /^[A-Za-z0-9_-]{3,32}$/.test(bundleCd)) {
      clean.search = `?eventBundleCd=${encodeURIComponent(bundleCd)}`;
    }
  }
  if (provider === "see_tickets") {
    const lowerHost = clean.hostname.toLowerCase();
    if (lowerHost === "seetickets.us" || lowerHost === "www.seetickets.us") {
      clean.hostname = "www.eventim.us";
    } else if (lowerHost === "seetickets.fr" || lowerHost === "www.seetickets.fr") {
      clean.hostname = "www.seetickets.com";
      if (!/^\/fr(?:\/|$)/.test(clean.pathname)) clean.pathname = `/fr${clean.pathname.startsWith("/") ? "" : "/"}${clean.pathname}`;
    } else if (lowerHost === "seetickets.nl" || lowerHost === "www.seetickets.nl") {
      clean.hostname = "www.seetickets.com";
      if (!/^\/nl(?:\/|$)/.test(clean.pathname)) clean.pathname = `/nl${clean.pathname.startsWith("/") ? "" : "/"}${clean.pathname}`;
    }
  }
  let slug = "";
  if (provider === "axs") slug = url.pathname.match(/\/events\/\d+\/([^/]+)/)?.[1] ?? "";
  if (provider === "seatgeek") {
    slug =
      url.pathname.match(/^\/([^/]+?)(?:-tickets)?\/[^/]+-\d{4}-\d{2}-\d{2}/)?.[1] ??
      url.pathname.match(/^\/events\/([^/]+)\/\d+/)?.[1] ??
      "";
  }
  if (provider === "eventim") {
    slug =
      url.pathname.match(/^\/event\/([^/]+?)(?:-\d+)?\/?$/)?.[1] ??
      url.pathname.match(/^\/event\/([^/]+)\/\d+\/?$/)?.[1] ??
      url.pathname.match(/^\/artist\/[^/]+\/([^/]+?)(?:-\d+)?\/?$/)?.[1] ??
      "";
  }
  if (provider === "see_tickets") {
    slug = url.pathname.match(/^\/(?:(?:fr|nl)\/)?event\/([^/]+)\//)?.[1] ?? "";
  }
  if (provider === "stubhub_na") {
    slug =
      url.pathname.match(/^\/([^/]+)\/event\/\d+/)?.[1] ??
      url.pathname.match(/\/([^/]+)\/E-\d+\/?$/)?.[1] ??
      "";
  }
  if (provider === "stubhub_intl") {
    const unprefixed = url.pathname.replace(/^\/(?:de|fr)(?=\/)/i, "");
    slug = unprefixed.match(/^\/([^/]+)\/(?:event|entradas|billets|biglietti)\/\d+/i)?.[1] ?? "";
  }
  if (provider === "shotgun") slug = url.pathname.match(/^\/(?:[a-z]{2}\/)?events\/([^/]+)\/?$/)?.[1] ?? "";
  if (provider === "etix") slug = url.pathname.match(/^\/ticket\/p\/\d+\/([^/]+)/)?.[1] ?? "";
  if (provider === "tixr") slug = url.pathname.match(/^\/groups\/[^/]+\/events\/([^/]+?)(?:-\d+)?\/?$/)?.[1] ?? "";
  if (provider === "zeffy") {
    const candidate = url.pathname.match(/^\/[a-z]{2}(?:-[A-Za-z]{2})?\/ticketing\/([^/]+)\/?$/)?.[1] ?? "";
    slug = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidate) ? "" : candidate;
  }
  if (provider === "ticketsource") {
    slug =
      url.pathname.match(/^\/whats-on\/[^/]+\/[^/]+\/([^/]+)\/[^/]+\/?$/)?.[1] ??
      url.pathname.match(/^\/[^/]+\/([^/]+)\/[A-Za-z0-9_-]+\/?$/)?.[1] ??
      "";
  }
  if (provider === "platinumlist") {
    slug = url.pathname.match(/^\/event-tickets\/\d+\/([^/]+)/)?.[1] ?? "";
  }
  if (provider === "klook") {
    slug = url.pathname.match(/^\/(?:[a-z]{2}(?:-[A-Za-z]{2,4})?\/)?(?:event-detail|activity)\/\d+-([^/]+?)\/?$/)?.[1] ?? "";
  }
  if (provider === "kkday") {
    slug = url.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?product\/\d+-([^/]+?)\/?$/i)?.[1] ?? "";
  }
  if (provider === "bookmyshow") {
    slug = url.pathname.match(/\/(?:events|plays|sports|activities|comedy)\/([^/]+)\/ET[A-Za-z0-9]+\/?$/i)?.[1] ?? "";
  }
  if (provider === "billetto") {
    slug = url.pathname.match(/^\/e\/([^/]+?)(?:-tickets)?-\d+\/?$/i)?.[1] ?? "";
  }
  if (provider === "kktix") {
    slug = url.pathname.match(/^\/events\/([^/]+?)\/?$/)?.[1] ?? "";
  }
  if (provider === "universe") {
    try {
      slug = decodeURIComponent(url.pathname).match(/^\/events\/([^/]+?)(?:-tickets-[A-Za-z0-9]{4,12})?\/?$/i)?.[1] ?? "";
    } catch { slug = ""; }
  }
  if (provider === "frontgate") {
    const pathSlug = url.pathname.match(/^\/events?\/([^/]+?)\/?$/i)?.[1];
    const sub = clean.hostname.toLowerCase().endsWith(".frontgatetickets.com") ? clean.hostname.split(".")[0] : "";
    slug = pathSlug ?? (sub && sub !== "www" ? sub : "");
  }
  if (provider !== "universe") {
    try { slug = decodeURIComponent(slug); } catch { slug = ""; }
  }
  const fromSlug = slug.replace(/[-_]+/g, " ").replace(/[\x00-\x1f\x7f]/g, "").slice(0, 200).trim();
  const safeSuggested = suggestedTitle ? suggestedTitle.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 200).trim() : "";
  const title = safeSuggested || fromSlug;
  return { kind: "manual_event", provider, url: clean.href, title };
}

/** Validate response data before it becomes a browser link or form default. */
export function readManualFallback(value: unknown): ManualFallback | undefined {
  if (!value || typeof value !== "object") return;
  const v = value as Partial<ManualFallback>;
  if (v.kind !== "manual_event" || typeof v.url !== "string" || typeof v.title !== "string") return;
  try {
    const url = new URL(v.url);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
    return manualFallback(url, v.title);
  } catch { return; }
}

export class AccessRestrictedError extends Error {
  constructor() { super("Event page access is restricted."); }
}

const KNOWN_WAITING_ROOM_HOSTS = new Set([
  "queue.platinumlist.net",
  "queue.ticketmelon.com",
]);

export function isWaitingRoomHost(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (KNOWN_WAITING_ROOM_HOSTS.has(host) || host === "queue-it.net" || host.endsWith(".queue-it.net")) {
    return true;
  }
  if (!host.startsWith("queue.")) return false;
  for (const key of url.searchParams.keys()) {
    if (key.toLowerCase() === "queueittoken") return true;
  }
  return Boolean(url.searchParams.get("c")?.trim() && url.searchParams.get("e")?.trim());
}

/** Strong challenge markers only; an ordinary error or event mentioning Cloudflare is insufficient. */
export function isAccessChallenge(status: number, headers: Headers, text = ""): boolean {
  if (
    headers.get("cf-mitigated") === "challenge" ||
    Boolean(headers.get("x-vercel-mitigated")?.trim()) ||
    headers.has("x-datadome") ||
    /challenge|captcha/i.test(headers.get("x-amzn-waf-action") ?? "")
  ) return true;
  const page = text.slice(0, 100_000);
  return /<title[^>]*>\s*(?:Vercel Security Checkpoint|Just a moment\.\.\.|Attention Required!(?:\s*\|\s*Cloudflare)?|Access Denied|Verification Required|Human [Vv]erification|Unusual Traffic Detected)\s*<\/title>/i.test(page)
    || (status === 403 && /<title[^>]*>\s*Ticketek Australia\s*<\/title>/i.test(page))
    || /(?:captcha-delivery\.com|geo\.captcha-delivery\.com|challenges\.cloudflare\.com|awswaf\.com\/|static\.arkoselabs\.com)/i.test(page)
    || /(?:Checking your browser before accessing|Enable JavaScript and cookies to continue|id=["'](?:challenge-form|cf-challenge-running)["']|class=["'][^"']*cf-browser-verification|_cf_chl_opt)/i.test(page)
    || (status === 403 && /The request could not be satisfied/i.test(page) && /cloudfront/i.test(page))
    || ((status === 403 || status === 429) && /(?:unusual traffic|sorry, you have been blocked|akamai.*(?:access denied|reference #))/i.test(page));
}
