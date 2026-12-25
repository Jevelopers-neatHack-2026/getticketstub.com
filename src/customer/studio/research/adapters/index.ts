import type { EventData } from "../../types";
import { findJsonLdEvents } from "../jsonLd";
import { parseShowpassUrl, showpassEvent } from "../showpass";
import { parseTicketinoUrl, ticketinoEvent } from "../ticketino";

export interface MatchedEventAdapter {
  id: string;
  url: string;
  destinationAllowed?: (url: URL) => boolean;
  extract: (html: string, url: string) => EventData | undefined;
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
        destinationAllowed: (destination) => {
          const next = parseTicketinoUrl(destination);
          return next?.kind === "event" && next.id === parsed.id;
        },
        extract: (html) => ticketinoEvent(findJsonLdEvents(html), parsed),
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
        destinationAllowed: (destination) => {
          const next = parseShowpassUrl(destination);
          return next?.kind === "event" && next.canonicalId === parsed.canonicalId;
        },
        extract: (html) => showpassEvent(html, parsed),
      },
    };
  },
};

export const RESEARCH_ADAPTERS: readonly ResearchAdapter[] = [ticketinoAdapter, showpassAdapter];

/** Match the first dedicated platform adapter for a public URL, if any. */
export function matchResearchAdapter(url: URL): AdapterMatch | undefined {
  for (const adapter of RESEARCH_ADAPTERS) {
    const matched = adapter.match(url);
    if (matched) return matched;
  }
  return undefined;
}
