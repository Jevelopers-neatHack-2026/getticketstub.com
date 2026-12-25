import type { EventData } from "../../types";
import { findJsonLdEvents } from "../jsonLd";
import { parseShowpassUrl, showpassEvent } from "../showpass";
import { parseTicketinoUrl, ticketinoEvent } from "../ticketino";
import { lumaEvent, parseLumaUrl } from "../luma";
import { eventbriteEvent, parseEventbriteUrl } from "../eventbrite";
import { diceEvent, parseDiceUrl } from "../dice";
import { meetupEvent, parseMeetupUrl } from "../meetup";
import { poshEvent, parsePoshUrl } from "../posh";
import { PARTIFUL_PRIVATE_MESSAGE, partifulEvent, parsePartifulUrl } from "../partiful";

export type AdapterExtractResult =
  | { kind: "ok"; event: EventData; dateConfidence?: number }
  | { kind: "not_event"; message: string }
  | { kind: "private_manual"; message: string }
  | { kind: "fallback_title" }
  | undefined;

export interface MatchedEventAdapter {
  id: string;
  url: string;
  sourceName: string;
  privateOn404Message?: string;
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

export const RESEARCH_ADAPTERS: readonly ResearchAdapter[] = [
  ticketinoAdapter,
  showpassAdapter,
  lumaAdapter,
  eventbriteAdapter,
  diceAdapter,
  meetupAdapter,
  poshAdapter,
  partifulAdapter,
];

/** Match the first dedicated platform adapter for a public URL, if any. */
export function matchResearchAdapter(url: URL): AdapterMatch | undefined {
  for (const adapter of RESEARCH_ADAPTERS) {
    const matched = adapter.match(url);
    if (matched) return matched;
  }
  return undefined;
}
