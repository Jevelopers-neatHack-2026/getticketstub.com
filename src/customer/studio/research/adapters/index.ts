import type { EventData } from "../../types";
import { findJsonLdEvents } from "../jsonLd";
import { parseTicketinoUrl, ticketinoEvent } from "../ticketino";
import { fientaEvent, parseFientaUrl } from "../fienta";
import { parsePuntoticketUrl, puntoticketEvent } from "../puntoticket";
import { parseTicketbudUrl, ticketbudEvent } from "../ticketbud";
import { eventbeeEvent, parseEventbeeUrl } from "../eventbee";

export type AdapterExtractResult =
  | { kind: "ok"; event: EventData; dateConfidence?: number }
  | { kind: "not_event"; message: string }
  | { kind: "fallback_title" }
  | undefined;

export interface MatchedEventAdapter {
  id: string;
  url: string;
  sourceName: string;
  destinationAllowed?: (url: URL) => boolean;
  /** Optional custom refusal when an internal redirect lands on a non-event page for the same provider. */
  redirectNotEventMessage?: (url: URL) => string | undefined;
  extract: (html: string, url: string) => AdapterExtractResult;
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
    return {
      kind: "event",
      adapter: {
        id: "ticketino",
        url: parsed.url,
        sourceName: "TICKETINO",
        destinationAllowed: (destination) => {
          const next = parseTicketinoUrl(destination);
          return next?.kind === "event" && next.id === parsed.id;
        },
        extract: (html) => {
          const event = ticketinoEvent(findJsonLdEvents(html), parsed);
          return event ? { kind: "ok", event } : undefined;
        },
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
        destinationAllowed: (destination) => {
          const next = parsePuntoticketUrl(destination);
          return next?.kind === "event";
        },
        redirectNotEventMessage: (destination) => {
          const next = parsePuntoticketUrl(destination);
          return next?.kind === "not_event" ? next.message : undefined;
        },
        extract: (html) => puntoticketEvent(html, parsed),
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

export const RESEARCH_ADAPTERS: readonly ResearchAdapter[] = [
  ticketinoAdapter,
  fientaAdapter,
  puntoticketAdapter,
  ticketbudAdapter,
  eventbeeAdapter,
];

/** Match the first dedicated platform adapter for a public URL, if any. */
export function matchResearchAdapter(url: URL): AdapterMatch | undefined {
  for (const adapter of RESEARCH_ADAPTERS) {
    const matched = adapter.match(url);
    if (matched) return matched;
  }
  return undefined;
}
