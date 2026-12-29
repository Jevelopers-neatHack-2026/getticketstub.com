import type { EventData } from "../types";
import { analyzeJsonLdEvents } from "./jsonLdStructured";
import { mapSchemaOrgEvent } from "./adapters/schemaOrg";

const MEETUP_HOSTS = new Set(["meetup.com", "www.meetup.com"]);
const RESERVED_ROOTS = new Set(["find", "cities", "topics", "groups", "home", "login", "register", "apps", "about", "help", "lp", "pro"]);
const EVENT_PATH_RE = /^\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})\/events\/([1-9][0-9]{4,20})\/?$/i;

export interface MeetupEventLink {
  kind: "event";
  group: string;
  id: string;
  canonicalId: string;
  sourceRef: string;
  url: string;
}

export type MeetupUrlMatch = MeetupEventLink | { kind: "not_event"; message: string };

export const MEETUP_NOT_EVENT_MESSAGE =
  "That Meetup link lists several events or a group profile instead of one event. Open a single event and copy its link.";

/**
 * Meetup API decision (#148):
 * Meetup's GraphQL API (`event(id:)`) requires an OAuth bearer token & registered app eligibility review.
 * Public Meetup event pages return HTTP 200 Schema.org JSON-LD (`FoodEvent`/`Event`, verified 2026-12-24),
 * while `meetup.com/` homepage returns a multi-node JSON-LD Event listing that must be refused.
 */
export function parseMeetupUrl(input: string | URL): MeetupUrlMatch | undefined {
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
  if (!MEETUP_HOSTS.has(host)) return undefined;

  if (/%(?:2f|5c|00)/i.test(url.pathname)) {
    return { kind: "not_event", message: MEETUP_NOT_EVENT_MESSAGE };
  }

  const match = EVENT_PATH_RE.exec(url.pathname);
  if (match && !RESERVED_ROOTS.has(match[1].toLowerCase())) {
    const group = match[1];
    const id = match[2];
    return {
      kind: "event",
      group,
      id,
      canonicalId: `meetup:event:${id}`,
      sourceRef: `source:meetup-event-${id}`,
      url: `https://www.meetup.com/${group}/events/${id}/`,
    };
  }

  return { kind: "not_event", message: MEETUP_NOT_EVENT_MESSAGE };
}

export type MeetupExtractResult =
  | { kind: "ok"; event: EventData }
  | { kind: "not_event"; message: string }
  | undefined;

export function meetupEvent(html: string, link: MeetupEventLink): MeetupExtractResult {
  const analysis = analyzeJsonLdEvents(html, link.url);
  if (analysis.kind === "multi_event") {
    return { kind: "not_event", message: MEETUP_NOT_EVENT_MESSAGE };
  }
  if (analysis.kind !== "event") return undefined;

  const activeHtml = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "").replace(/<script[\s\S]*?<\/script>/gi, " ");
  const isPast = /\b(?:past event|this event has passed|event ended)\b/i.test(activeHtml);

  const mapped = mapSchemaOrgEvent(analysis.node, {
    sourceName: "Meetup",
    canonicalUrl: link.url,
    includeStatusFact: true,
    pastEvent: isPast,
  });
  return mapped ? { kind: "ok", event: mapped } : undefined;
}
