import type { EventData } from "../../types";
import { findJsonLdEvents } from "../jsonLdStructured";
import { parseShowpassUrl, showpassEvent } from "../showpass";
import { parseTicketinoUrl, ticketinoEvent } from "../ticketino";
import { lumaEvent, parseLumaUrl } from "../luma";
import { eventbriteEvent, parseEventbriteUrl } from "../eventbrite";
import { diceEvent, parseDiceUrl } from "../dice";
import { meetupEvent, parseMeetupUrl } from "../meetup";
import { poshEvent, parsePoshUrl } from "../posh";
import { PARTIFUL_PRIVATE_MESSAGE, partifulEvent, parsePartifulUrl } from "../partiful";
import { ticketTailorEvent, parseTicketTailorUrl } from "../tickettailor";
import { humanitixEvent, parseHumanitixUrl } from "../humanitix";
import { titoEvent, parseTitoUrl } from "../tito";
import { BANDSINTOWN_BLOCKED_MESSAGE, bandsintownEvent, parseBandsintownUrl } from "../bandsintown";
import { songkickEvent, parseSongkickUrl } from "../songkick";
import { feverEvent, parseFeverUrl } from "../fever";
import { TICKETLEAP_404_MESSAGE, TICKETLEAP_JS_ONLY_MESSAGE, ticketLeapEvent, parseTicketLeapUrl } from "../ticketleap";
import { leapEvent, parseLeapUrl } from "../leap";
import { fatsomaEvent, parseFatsomaUrl } from "../fatsoma";
import { weezeventEvent, parseWeezeventUrl } from "../weezevent";
import { districtEvent, parseDistrictUrl } from "../district";
import { fientaEvent, parseFientaUrl } from "../fienta";
import { parsePuntoticketUrl, puntoticketEvent } from "../puntoticket";
import { parseTicketbudUrl, ticketbudEvent } from "../ticketbud";
import { eventbeeEvent, parseEventbeeUrl } from "../eventbee";
import { moshtixEvent, parseMoshtixUrl } from "../moshtix";
import { nolworldEvent, parseNolWorldUrl } from "../nolworld";
import { eplusEvent, parseEplusUrl } from "../eplus";
import { parseThaiTicketMajorUrl, thaiticketmajorEvent } from "../thaiticketmajor";
import { parseTicketSpiceUrl, ticketSpiceEvent } from "../ticketspice";
import { parseEventCreateUrl, eventCreateEvent } from "../eventcreate";
import { parseSimpleTixUrl, simpleTixEvent } from "../simpletix";
import { parseOnTheStageUrl, onTheStageEvent } from "../onthestage";
import { parseTryBookingUrl, tryBookingEvent } from "../trybooking";
import { parseQuicketUrl, quicketEvent, QUICKET_BLOCKED_MESSAGE } from "../quicket";
import { parsePeatixUrl, peatixEvent, PEATIX_BLOCKED_MESSAGE } from "../peatix";
import { oztixEvent, parseOztixUrl } from "../oztix";
import { parseTicketCoUrl, ticketcoEvent } from "../ticketco";
import { parseTicketpassUrl, ticketpassEvent } from "../ticketpass";
import { parseSisticUrl, sisticEvent } from "../sistic";
import { parseSymplaUrl, symplaEvent } from "../sympla";
import { parseTicketPiaUrl, ticketpiaEvent } from "../ticketpia";
import { parseTicketmelonUrl, ticketmelonEvent } from "../ticketmelon";

export type AdapterExtractResult =
  | { kind: "ok"; event: EventData; dateConfidence?: number }
  | { kind: "not_event"; message: string }
  | { kind: "private_manual"; message: string }
  | { kind: "not_found"; message?: string }
  | { kind: "access_restricted"; message?: string; suggestedTitle?: string }
  | { kind: "fallback_title" }
  | undefined;

export interface MatchedEventAdapter {
  id: string;
  url: string;
  sourceName: string;
  privateOn404Message?: string;
  notFoundMessage?: string;
  failOnOversize?: boolean;
  fallbackTitle?: string;
  fallbackMessage?: string;
  destinationAllowed?: (url: URL) => boolean;
  /** Optional custom refusal when an internal redirect lands on a non-event page for the same provider. */
  redirectNotEventMessage?: (url: URL) => string | undefined;
  extract: (html: string, url: string, documentUrl?: string) => AdapterExtractResult;
}

export type AdapterMatch =
  | { kind: "event"; adapter: MatchedEventAdapter }
  | { kind: "not_event"; message: string };

export interface ResearchAdapter {
  id: string;
  match: (url: URL) => AdapterMatch | undefined;
}

const ticketinoAdapter: ResearchAdapter = {
  id: "ticketino",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseTicketinoUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind === "not_event") {
      return {
        kind: "not_event",
        message: "Open a single TICKETINO event and copy its link. Event groups and categories cannot make a dated stub.",
      };
    }
    let documentUrl = parsed.url;
    return {
      kind: "event",
      adapter: {
        id: "ticketino",
        url: parsed.url,
        sourceName: "TICKETINO",
        destinationAllowed: (destination) => {
          const next = parseTicketinoUrl(destination);
          const allowed = next?.kind === "event" && next.id === parsed.id;
          if (allowed) documentUrl = destination.href;
          return allowed;
        },
        extract: (html) => {
          const event = ticketinoEvent(findJsonLdEvents(html, documentUrl), parsed);
          return event ? { kind: "ok", event } : undefined;
        },
      },
    };
  },
};

const showpassAdapter: ResearchAdapter = {
  id: "showpass",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseShowpassUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind === "not_event") {
      return {
        kind: "not_event",
        message: "Open a single Showpass event and copy its link. Home, city, and info pages cannot make a stub.",
      };
    }
    return {
      kind: "event",
      adapter: {
        id: "showpass",
        url: parsed.url,
        sourceName: "Showpass",
        destinationAllowed: (destination) => {
          const next = parseShowpassUrl(destination);
          return next?.kind === "event" && next.canonicalId === parsed.canonicalId;
        },
        extract: (html) => {
          const event = showpassEvent(html, parsed);
          return event ? { kind: "ok", event } : undefined;
        },
      },
    };
  },
};

const lumaAdapter: ResearchAdapter = {
  id: "luma",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseLumaUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") {
      return { kind: "not_event", message: parsed.message };
    }
    return {
      kind: "event",
      adapter: {
        id: "luma",
        url: parsed.url,
        sourceName: "Luma",
        destinationAllowed: (destination) => {
          const next = parseLumaUrl(destination);
          return next?.kind === "event";
        },
        redirectNotEventMessage: (destination) => {
          const next = parseLumaUrl(destination);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => lumaEvent(html, parsed),
      },
    };
  },
};

const eventbriteAdapter: ResearchAdapter = {
  id: "eventbrite",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseEventbriteUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") {
      return { kind: "not_event", message: parsed.message };
    }
    return {
      kind: "event",
      adapter: {
        id: "eventbrite",
        url: parsed.url,
        sourceName: "Eventbrite",
        destinationAllowed: (destination) => {
          const next = parseEventbriteUrl(destination);
          return next?.kind === "event" && next.id === parsed.id;
        },
        redirectNotEventMessage: (destination) => {
          const next = parseEventbriteUrl(destination);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => eventbriteEvent(html, parsed),
      },
    };
  },
};

const diceAdapter: ResearchAdapter = {
  id: "dice",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseDiceUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") {
      return { kind: "not_event", message: parsed.message };
    }
    return {
      kind: "event",
      adapter: {
        id: "dice",
        url: parsed.url,
        sourceName: "DICE",
        destinationAllowed: (destination) => {
          const next = parseDiceUrl(destination);
          return next?.kind === "event";
        },
        redirectNotEventMessage: (destination) => {
          const next = parseDiceUrl(destination);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => diceEvent(html, parsed),
      },
    };
  },
};

const meetupAdapter: ResearchAdapter = {
  id: "meetup",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseMeetupUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") {
      return { kind: "not_event", message: parsed.message };
    }
    return {
      kind: "event",
      adapter: {
        id: "meetup",
        url: parsed.url,
        sourceName: "Meetup",
        destinationAllowed: (destination) => {
          const next = parseMeetupUrl(destination);
          return next?.kind === "event" && next.id === parsed.id;
        },
        redirectNotEventMessage: (destination) => {
          const next = parseMeetupUrl(destination);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => meetupEvent(html, parsed),
      },
    };
  },
};

const poshAdapter: ResearchAdapter = {
  id: "posh",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parsePoshUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") {
      return { kind: "not_event", message: parsed.message };
    }
    return {
      kind: "event",
      adapter: {
        id: "posh",
        url: parsed.url,
        sourceName: "Posh",
        destinationAllowed: (destination) => {
          const next = parsePoshUrl(destination);
          return next?.kind === "event";
        },
        redirectNotEventMessage: (destination) => {
          const next = parsePoshUrl(destination);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => poshEvent(html, parsed),
      },
    };
  },
};

const partifulAdapter: ResearchAdapter = {
  id: "partiful",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parsePartifulUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") {
      return { kind: "not_event", message: parsed.message };
    }
    return {
      kind: "event",
      adapter: {
        id: "partiful",
        url: parsed.url,
        sourceName: "Partiful",
        privateOn404Message: PARTIFUL_PRIVATE_MESSAGE,
        destinationAllowed: (destination) => {
          const next = parsePartifulUrl(destination);
          return next?.kind === "event" && next.id === parsed.id;
        },
        redirectNotEventMessage: (destination) => {
          const next = parsePartifulUrl(destination);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => partifulEvent(html, parsed),
      },
    };
  },
};

const ticketTailorAdapter: ResearchAdapter = {
  id: "tickettailor",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseTicketTailorUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") {
      return { kind: "not_event", message: parsed.message };
    }
    return {
      kind: "event",
      adapter: {
        id: "tickettailor",
        url: parsed.url,
        sourceName: "Ticket Tailor",
        destinationAllowed: (destination) => {
          const next = parseTicketTailorUrl(destination);
          return next?.kind === "event" && next.id === parsed.id;
        },
        redirectNotEventMessage: (destination) => {
          const next = parseTicketTailorUrl(destination);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => ticketTailorEvent(html, parsed),
      },
    };
  },
};

const humanitixAdapter: ResearchAdapter = {
  id: "humanitix",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseHumanitixUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") {
      return { kind: "not_event", message: parsed.message };
    }
    return {
      kind: "event",
      adapter: {
        id: "humanitix",
        url: parsed.url,
        sourceName: "Humanitix",
        destinationAllowed: (destination) => {
          const next = parseHumanitixUrl(destination);
          return next?.kind === "event" && next.slug.toLowerCase() === parsed.slug.toLowerCase();
        },
        redirectNotEventMessage: (destination) => {
          const next = parseHumanitixUrl(destination);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => humanitixEvent(html, parsed),
      },
    };
  },
};

const titoAdapter: ResearchAdapter = {
  id: "tito",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseTitoUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") {
      return { kind: "not_event", message: parsed.message };
    }
    return {
      kind: "event",
      adapter: {
        id: "tito",
        url: parsed.url,
        sourceName: "Tito",
        destinationAllowed: (destination) => {
          const next = parseTitoUrl(destination);
          return next?.kind === "event" && next.canonicalId === parsed.canonicalId;
        },
        redirectNotEventMessage: (destination) => {
          const next = parseTitoUrl(destination);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => titoEvent(html, parsed),
      },
    };
  },
};

const bandsintownAdapter: ResearchAdapter = {
  id: "bandsintown",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseBandsintownUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") {
      return { kind: "not_event", message: parsed.message };
    }
    return {
      kind: "event",
      adapter: {
        id: "bandsintown",
        url: parsed.url,
        sourceName: "Bandsintown",
        fallbackTitle: parsed.fallbackTitle || undefined,
        fallbackMessage: BANDSINTOWN_BLOCKED_MESSAGE,
        destinationAllowed: (destination) => {
          const next = parseBandsintownUrl(destination);
          return next?.kind === "event" && (next.id === parsed.id || destination.pathname.toLowerCase().startsWith("/z/"));
        },
        redirectNotEventMessage: (destination) => {
          const next = parseBandsintownUrl(destination);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => bandsintownEvent(html, parsed),
      },
    };
  },
};

const songkickAdapter: ResearchAdapter = {
  id: "songkick",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseSongkickUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") {
      return { kind: "not_event", message: parsed.message };
    }
    return {
      kind: "event",
      adapter: {
        id: "songkick",
        url: parsed.url,
        sourceName: "Songkick",
        destinationAllowed: (destination) => {
          const next = parseSongkickUrl(destination);
          return next?.kind === "event" && next.canonicalId === parsed.canonicalId;
        },
        redirectNotEventMessage: (destination) => {
          const next = parseSongkickUrl(destination);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => songkickEvent(html, parsed),
      },
    };
  },
};

const feverAdapter: ResearchAdapter = {
  id: "fever",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseFeverUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") {
      return { kind: "not_event", message: parsed.message };
    }
    return {
      kind: "event",
      adapter: {
        id: "fever",
        url: parsed.url,
        sourceName: "Fever",
        failOnOversize: true,
        destinationAllowed: (destination) => {
          const next = parseFeverUrl(destination);
          return next?.kind === "event" && next.id.toLowerCase() === parsed.id.toLowerCase();
        },
        redirectNotEventMessage: (destination) => {
          const next = parseFeverUrl(destination);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => feverEvent(html, parsed),
      },
    };
  },
};

const ticketLeapAdapter: ResearchAdapter = {
  id: "ticketleap",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseTicketLeapUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") {
      return { kind: "not_event", message: parsed.message };
    }
    return {
      kind: "event",
      adapter: {
        id: "ticketleap",
        url: parsed.url,
        sourceName: "TicketLeap",
        notFoundMessage: TICKETLEAP_404_MESSAGE,
        fallbackTitle: parsed.fallbackTitle || undefined,
        fallbackMessage: TICKETLEAP_JS_ONLY_MESSAGE,
        // Allow 301 `/tickets/{missing}` -> `/events/{missing}` -> 404 on the buyer hosts so missing listings report 404 not_found.
        destinationAllowed: (destination) => {
          const host = destination.hostname.toLowerCase();
          return host === "events.ticketleap.com" || host === "www.ticketleap.events";
        },
        extract: (html) => ticketLeapEvent(html, parsed),
      },
    };
  },
};

const leapAdapter: ResearchAdapter = {
  id: "leap",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseLeapUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") {
      return { kind: "not_event", message: parsed.message };
    }
    return {
      kind: "event",
      adapter: {
        id: "leap",
        url: parsed.url,
        sourceName: "Leap Events",
        destinationAllowed: (destination) => {
          const next = parseLeapUrl(destination);
          return next?.kind === "event" && next.slug.toLowerCase() === parsed.slug.toLowerCase();
        },
        redirectNotEventMessage: (destination) => {
          const next = parseLeapUrl(destination);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => leapEvent(html, parsed),
      },
    };
  },
};

const fatsomaAdapter: ResearchAdapter = {
  id: "fatsoma",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseFatsomaUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") {
      return { kind: "not_event", message: parsed.message };
    }
    return {
      kind: "event",
      adapter: {
        id: "fatsoma",
        url: parsed.url,
        sourceName: "Fatsoma",
        destinationAllowed: (destination) => {
          const next = parseFatsomaUrl(destination);
          return next?.kind === "event" && next.code === parsed.code;
        },
        redirectNotEventMessage: (destination) => {
          const next = parseFatsomaUrl(destination);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => fatsomaEvent(html, parsed),
      },
    };
  },
};

const weezeventAdapter: ResearchAdapter = {
  id: "weezevent",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseWeezeventUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") {
      return { kind: "not_event", message: parsed.message };
    }
    return {
      kind: "event",
      adapter: {
        id: "weezevent",
        url: parsed.url,
        sourceName: "Weezevent",
        failOnOversize: true,
        destinationAllowed: (destination) => {
          const next = parseWeezeventUrl(destination);
          return next?.kind === "event" && next.canonicalId === parsed.canonicalId;
        },
        redirectNotEventMessage: (destination) => {
          const next = parseWeezeventUrl(destination);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html, _url, documentUrl) => weezeventEvent(html, parsed, documentUrl),
      },
    };
  },
};

const districtAdapter: ResearchAdapter = {
  id: "district",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseDistrictUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") {
      return { kind: "not_event", message: parsed.message };
    }
    return {
      kind: "event",
      adapter: {
        id: "district",
        url: parsed.url,
        sourceName: "District",
        destinationAllowed: (destination) => {
          const next = parseDistrictUrl(destination);
          return next?.kind === "event" && next.canonicalId === parsed.canonicalId;
        },
        redirectNotEventMessage: (destination) => {
          const next = parseDistrictUrl(destination);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => districtEvent(html, parsed),
      },
    };
  },
};

const fientaAdapter: ResearchAdapter = {
  id: "fienta",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseFientaUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind === "not_event") return parsed;
    return {
      kind: "event",
      adapter: {
        id: "fienta",
        url: parsed.url,
        sourceName: "Fienta",
        destinationAllowed: (destination) => {
          const next = parseFientaUrl(destination);
          return next?.kind === "event";
        },
        redirectNotEventMessage: (destination) => {
          const next = parseFientaUrl(destination);
          return next?.kind === "not_event" ? next.message : undefined;
        },
        extract: (html) => fientaEvent(html, parsed),
      },
    };
  },
};

const puntoticketAdapter: ResearchAdapter = {
  id: "puntoticket",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parsePuntoticketUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind === "not_event") return parsed;
    return {
      kind: "event",
      adapter: {
        id: "puntoticket",
        url: parsed.url,
        sourceName: "Punto Ticket",
        failOnOversize: true,
        destinationAllowed: (destination) => {
          const next = parsePuntoticketUrl(destination);
          return next?.kind === "event";
        },
        redirectNotEventMessage: (destination) => {
          const next = parsePuntoticketUrl(destination);
          return next?.kind === "not_event" ? next.message : undefined;
        },
        extract: (html, _url, documentUrl) => puntoticketEvent(html, parsed, documentUrl),
      },
    };
  },
};

const ticketbudAdapter: ResearchAdapter = {
  id: "ticketbud",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseTicketbudUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind === "not_event") return parsed;
    return {
      kind: "event",
      adapter: {
        id: "ticketbud",
        url: parsed.url,
        sourceName: "Ticketbud",
        destinationAllowed: (destination) => {
          const next = parseTicketbudUrl(destination);
          return next?.kind === "event";
        },
        redirectNotEventMessage: (destination) => {
          const next = parseTicketbudUrl(destination);
          return next?.kind === "not_event" ? next.message : undefined;
        },
        extract: (html) => ticketbudEvent(html, parsed),
      },
    };
  },
};

const eventbeeAdapter: ResearchAdapter = {
  id: "eventbee",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseEventbeeUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind === "not_event") return parsed;
    return {
      kind: "event",
      adapter: {
        id: "eventbee",
        url: parsed.url,
        sourceName: "Eventbee",
        destinationAllowed: (destination) => {
          const next = parseEventbeeUrl(destination);
          return next?.kind === "event" && next.eid === parsed.eid;
        },
        redirectNotEventMessage: (destination) => {
          const next = parseEventbeeUrl(destination);
          return next?.kind === "not_event" ? next.message : undefined;
        },
        extract: (html) => eventbeeEvent(html, parsed),
      },
    };
  },
};

const moshtixAdapter: ResearchAdapter = {
  id: "moshtix",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseMoshtixUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind === "not_event") return parsed;
    return {
      kind: "event",
      adapter: {
        id: "moshtix",
        url: parsed.url,
        sourceName: "Moshtix",
        destinationAllowed: (destination) => {
          const next = parseMoshtixUrl(destination);
          return next?.kind === "event" && next.id === parsed.id && next.tld === parsed.tld;
        },
        redirectNotEventMessage: (destination) => {
          const next = parseMoshtixUrl(destination);
          return next?.kind === "not_event" ? next.message : undefined;
        },
        extract: (html) => moshtixEvent(html, parsed),
      },
    };
  },
};

const nolworldAdapter: ResearchAdapter = {
  id: "nolworld",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseNolWorldUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind === "not_event") return parsed;
    return {
      kind: "event",
      adapter: {
        id: "nolworld",
        url: parsed.url,
        sourceName: "NOL World",
        destinationAllowed: (destination) => {
          const next = parseNolWorldUrl(destination);
          return next?.kind === "event" && next.productId === parsed.productId;
        },
        redirectNotEventMessage: (destination) => {
          const next = parseNolWorldUrl(destination);
          return next?.kind === "not_event" ? next.message : undefined;
        },
        extract: (html) => nolworldEvent(html, parsed),
      },
    };
  },
};

const eplusAdapter: ResearchAdapter = {
  id: "eplus",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseEplusUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind === "not_event") return parsed;
    return {
      kind: "event",
      adapter: {
        id: "eplus",
        url: parsed.url,
        sourceName: "eplus",
        destinationAllowed: (destination) => {
          const next = parseEplusUrl(destination);
          return next?.kind === "event" && next.code === parsed.code;
        },
        redirectNotEventMessage: (destination) => {
          const next = parseEplusUrl(destination);
          return next?.kind === "not_event" ? next.message : undefined;
        },
        extract: (html) => eplusEvent(html, parsed),
      },
    };
  },
};

const thaiticketmajorAdapter: ResearchAdapter = {
  id: "thaiticketmajor",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseThaiTicketMajorUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind === "not_event") return parsed;
    return {
      kind: "event",
      adapter: {
        id: "thaiticketmajor",
        url: parsed.url,
        sourceName: "ThaiTicketMajor",
        destinationAllowed: (destination) => {
          const next = parseThaiTicketMajorUrl(destination);
          return next?.kind === "event" && next.slug.toLowerCase() === parsed.slug.toLowerCase();
        },
        redirectNotEventMessage: (destination) => {
          const next = parseThaiTicketMajorUrl(destination);
          return next?.kind === "not_event" ? next.message : undefined;
        },
        extract: (html) => thaiticketmajorEvent(html, parsed),
      },
    };
  },
};

const ticketSpiceAdapter: ResearchAdapter = {
  id: "ticketspice",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseTicketSpiceUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") return { kind: "not_event", message: parsed.message };
    return {
      kind: "event",
      adapter: {
        id: "ticketspice",
        url: parsed.url,
        sourceName: "TicketSpice",
        fallbackTitle: parsed.fallbackTitle || undefined,
        destinationAllowed: (dest) => {
          const next = parseTicketSpiceUrl(dest);
          return next?.kind === "event" && next.org === parsed.org;
        },
        redirectNotEventMessage: (dest) => {
          const next = parseTicketSpiceUrl(dest);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html, _url, documentUrl) => ticketSpiceEvent(html, parsed, documentUrl),
      },
    };
  },
};

const eventCreateAdapter: ResearchAdapter = {
  id: "eventcreate",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseEventCreateUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") return { kind: "not_event", message: parsed.message };
    return {
      kind: "event",
      adapter: {
        id: "eventcreate",
        url: parsed.url,
        sourceName: "EventCreate",
        fallbackTitle: parsed.fallbackTitle || undefined,
        destinationAllowed: (dest) => {
          const next = parseEventCreateUrl(dest);
          return next?.kind === "event" && next.eventSubdomain === parsed.eventSubdomain;
        },
        redirectNotEventMessage: (dest) => {
          const next = parseEventCreateUrl(dest);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html, _url, documentUrl) => eventCreateEvent(html, parsed, documentUrl),
      },
    };
  },
};

const simpleTixAdapter: ResearchAdapter = {
  id: "simpletix",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseSimpleTixUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") return { kind: "not_event", message: parsed.message };
    return {
      kind: "event",
      adapter: {
        id: "simpletix",
        url: parsed.url,
        sourceName: "SimpleTix",
        fallbackTitle: parsed.fallbackTitle || undefined,
        destinationAllowed: (dest) => {
          const next = parseSimpleTixUrl(dest);
          return next?.kind === "event" && next.org === parsed.org;
        },
        redirectNotEventMessage: (dest) => {
          const next = parseSimpleTixUrl(dest);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html, _url, documentUrl) => simpleTixEvent(html, parsed, documentUrl),
      },
    };
  },
};

const onTheStageAdapter: ResearchAdapter = {
  id: "onthestage",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseOnTheStageUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") return { kind: "not_event", message: parsed.message };
    return {
      kind: "event",
      adapter: {
        id: "onthestage",
        url: parsed.url,
        sourceName: "On The Stage",
        fallbackTitle: parsed.fallbackTitle || undefined,
        destinationAllowed: (dest) => {
          const next = parseOnTheStageUrl(dest);
          return next?.kind === "event" && next.canonicalId === parsed.canonicalId;
        },
        redirectNotEventMessage: (dest) => {
          const next = parseOnTheStageUrl(dest);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => onTheStageEvent(html, parsed),
      },
    };
  },
};

const tryBookingAdapter: ResearchAdapter = {
  id: "trybooking",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseTryBookingUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") return { kind: "not_event", message: parsed.message };
    return {
      kind: "event",
      adapter: {
        id: "trybooking",
        url: parsed.url,
        sourceName: "TryBooking",
        destinationAllowed: (dest) => {
          const next = parseTryBookingUrl(dest);
          if (next?.kind !== "event") return false;
          if (next.id === parsed.id) return true;
          return !parsed.id.startsWith("eid-") && next.id.startsWith("eid-");
        },
        redirectNotEventMessage: (dest) => {
          const next = parseTryBookingUrl(dest);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => tryBookingEvent(html, parsed),
      },
    };
  },
};

const quicketAdapter: ResearchAdapter = {
  id: "quicket",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseQuicketUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") return { kind: "not_event", message: parsed.message };
    return {
      kind: "event",
      adapter: {
        id: "quicket",
        url: parsed.url,
        sourceName: "Quicket",
        fallbackTitle: parsed.fallbackTitle || undefined,
        fallbackMessage: QUICKET_BLOCKED_MESSAGE,
        destinationAllowed: (dest) => {
          const next = parseQuicketUrl(dest);
          return next?.kind === "event" && (parsed.shortLink || next.id === parsed.id);
        },
        redirectNotEventMessage: (dest) => {
          const next = parseQuicketUrl(dest);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => quicketEvent(html, parsed),
      },
    };
  },
};

const peatixAdapter: ResearchAdapter = {
  id: "peatix",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parsePeatixUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind !== "event") return { kind: "not_event", message: parsed.message };
    return {
      kind: "event",
      adapter: {
        id: "peatix",
        url: parsed.url,
        sourceName: "Peatix",
        fallbackMessage: PEATIX_BLOCKED_MESSAGE,
        destinationAllowed: (dest) => {
          const next = parsePeatixUrl(dest);
          return next?.kind === "event" && next.id === parsed.id;
        },
        redirectNotEventMessage: (dest) => {
          const next = parsePeatixUrl(dest);
          return next && next.kind !== "event" ? next.message : undefined;
        },
        extract: (html) => peatixEvent(html, parsed),
      },
    };
  },
};

const oztixAdapter: ResearchAdapter = {
  id: "oztix",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseOztixUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind === "not_event") return parsed;
    return {
      kind: "event",
      adapter: {
        id: "oztix",
        url: parsed.url,
        sourceName: "Oztix",
        failOnOversize: true,
        destinationAllowed: (destination) => {
          const next = parseOztixUrl(destination);
          return next?.kind === "event";
        },
        redirectNotEventMessage: (destination) => {
          const next = parseOztixUrl(destination);
          return next?.kind === "not_event" ? next.message : undefined;
        },
        extract: (html, _url, documentUrl) => oztixEvent(html, parsed, documentUrl),
      },
    };
  },
};

const ticketcoAdapter: ResearchAdapter = {
  id: "ticketco",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseTicketCoUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind === "not_event") return parsed;
    // fetchPublic checks each hop before transport, including the initial request.
    let documentUrl = parsed.url;
    return {
      kind: "event",
      adapter: {
        id: "ticketco",
        url: parsed.url,
        sourceName: "TicketCo",
        destinationAllowed: (destination) => {
          const next = parseTicketCoUrl(destination);
          if (next?.kind !== "event" || next.canonicalId !== parsed.canonicalId) return false;
          documentUrl = destination.href;
          return true;
        },
        redirectNotEventMessage: (destination) => {
          const next = parseTicketCoUrl(destination);
          return next?.kind === "not_event" ? next.message : undefined;
        },
        extract: (html) => ticketcoEvent(html, parsed, documentUrl),
      },
    };
  },
};

const ticketpassAdapter: ResearchAdapter = {
  id: "ticketpass",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseTicketpassUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind === "not_event") return parsed;
    return {
      kind: "event",
      adapter: {
        id: "ticketpass",
        url: parsed.url,
        sourceName: "Ticketpass",
        destinationAllowed: (destination) => {
          const next = parseTicketpassUrl(destination);
          return next?.kind === "event";
        },
        redirectNotEventMessage: (destination) => {
          const next = parseTicketpassUrl(destination);
          return next?.kind === "not_event" ? next.message : undefined;
        },
        extract: (html) => ticketpassEvent(html, parsed),
      },
    };
  },
};

const sisticAdapter: ResearchAdapter = {
  id: "sistic",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseSisticUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind === "not_event") return parsed;
    return {
      kind: "event",
      adapter: {
        id: "sistic",
        url: parsed.url,
        sourceName: "SISTIC",
        destinationAllowed: (destination) => {
          const next = parseSisticUrl(destination);
          return next?.kind === "event" && next.code.toLowerCase() === parsed.code.toLowerCase();
        },
        redirectNotEventMessage: (destination) => {
          const next = parseSisticUrl(destination);
          return next?.kind === "not_event" ? next.message : undefined;
        },
        extract: (html) => sisticEvent(html, parsed),
      },
    };
  },
};

const symplaAdapter: ResearchAdapter = {
  id: "sympla",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseSymplaUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind === "not_event") return parsed;
    return {
      kind: "event",
      adapter: {
        id: "sympla",
        url: parsed.url,
        sourceName: "Sympla",
        destinationAllowed: (destination) => {
          const next = parseSymplaUrl(destination);
          return next?.kind === "event" && next.id === parsed.id;
        },
        redirectNotEventMessage: (destination) => {
          const next = parseSymplaUrl(destination);
          return next?.kind === "not_event" ? next.message : undefined;
        },
        extract: (html) => symplaEvent(html, parsed),
      },
    };
  },
};

const ticketpiaAdapter: ResearchAdapter = {
  id: "ticketpia",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseTicketPiaUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind === "not_event") return parsed;
    return {
      kind: "event",
      adapter: {
        id: "ticketpia",
        url: parsed.url,
        sourceName: "Ticket Pia",
        destinationAllowed: (destination) => {
          const next = parseTicketPiaUrl(destination);
          return next?.kind === "event" && next.code.toLowerCase() === parsed.code.toLowerCase();
        },
        redirectNotEventMessage: (destination) => {
          const next = parseTicketPiaUrl(destination);
          return next?.kind === "not_event" ? next.message : undefined;
        },
        extract: (html) => ticketpiaEvent(html, parsed),
      },
    };
  },
};

const ticketmelonAdapter: ResearchAdapter = {
  id: "ticketmelon",
  match(url: URL): AdapterMatch | undefined {
    const parsed = parseTicketmelonUrl(url);
    if (!parsed) return undefined;
    if (parsed.kind === "not_event") return parsed;
    return {
      kind: "event",
      adapter: {
        id: "ticketmelon",
        url: parsed.url,
        sourceName: "Ticketmelon",
        destinationAllowed: (destination) => {
          const next = parseTicketmelonUrl(destination);
          return next?.kind === "event";
        },
        redirectNotEventMessage: (destination) => {
          const next = parseTicketmelonUrl(destination);
          return next?.kind === "not_event" ? next.message : undefined;
        },
        extract: (html) => ticketmelonEvent(html, parsed),
      },
    };
  },
};

export const RESEARCH_ADAPTERS: readonly ResearchAdapter[] = [
  ticketinoAdapter,
  showpassAdapter,
  lumaAdapter,
  eventbriteAdapter,
  diceAdapter,
  meetupAdapter,
  poshAdapter,
  partifulAdapter,
  ticketTailorAdapter,
  humanitixAdapter,
  titoAdapter,
  bandsintownAdapter,
  songkickAdapter,
  feverAdapter,
  ticketLeapAdapter,
  leapAdapter,
  fatsomaAdapter,
  weezeventAdapter,
  districtAdapter,
  fientaAdapter,
  puntoticketAdapter,
  ticketbudAdapter,
  eventbeeAdapter,
  moshtixAdapter,
  nolworldAdapter,
  eplusAdapter,
  thaiticketmajorAdapter,
  ticketSpiceAdapter,
  eventCreateAdapter,
  simpleTixAdapter,
  onTheStageAdapter,
  tryBookingAdapter,
  quicketAdapter,
  peatixAdapter,
  oztixAdapter,
  ticketcoAdapter,
  ticketpassAdapter,
  sisticAdapter,
  symplaAdapter,
  ticketpiaAdapter,
  ticketmelonAdapter,
];

/** Match the first dedicated platform adapter for a public URL, if any. */
export function matchResearchAdapter(url: URL): AdapterMatch | undefined {
  for (const adapter of RESEARCH_ADAPTERS) {
    const matched = adapter.match(url);
    if (matched) return matched;
  }
  return undefined;
}
