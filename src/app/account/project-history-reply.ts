import type { ProjectEventsReply } from "@/customer/account/api";
import { EVENT_SPEC, sanitizeFields, type EventType } from "@/customer/events/taxonomy";

const SCHEMA = "ticketstub.event/1";
const REQUEST_ID = /^[A-Za-z0-9_.-]{8,64}$/;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Check the route's response before anything in it reaches the history renderer. */
export async function projectReference(selector: string): Promise<{ kind: "stub" | "event"; ref: string } | null> {
  const match = /^(?:(stub|event):)?([\w.:-]{1,128})$/.exec(selector);
  if (!match) return null;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${SCHEMA}:${match[2]}`));
  const ref = Array.from(new Uint8Array(hash).slice(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { kind: match[1] === "event" ? "event" : "stub", ref };
}

export function isProjectEventsReply(value: unknown, project: { kind: "stub" | "event"; ref: string }): value is ProjectEventsReply {
  const { kind, ref } = project;
  if (!object(value) || value.schema !== SCHEMA || !object(value.project) || value.project.kind !== kind ||
      value.project.ref !== ref || !Array.isArray(value.events)) return false;
  return value.events.every((event: unknown) => {
    if (!object(event) || event.schema !== SCHEMA || typeof event.type !== "string" || !Object.hasOwn(EVENT_SPEC, event.type) ||
        typeof event.at !== "number" || !Number.isInteger(event.at) || event.at <= 0 || event.at > 8.64e15 ||
        typeof event.requestId !== "string" || !REQUEST_ID.test(event.requestId) ||
        (event.actor !== "account" && event.actor !== "guest" && event.actor !== "anonymous") ||
        (event.mode !== "sandbox" && event.mode !== "live") ||
        event.projectRef !== ref || !object(event.fields)) return false;
    const fields = event.fields;
    const safe = sanitizeFields(event.type as EventType, fields);
    return Object.keys(fields).every((key) => Object.hasOwn(safe, key) && safe[key] === fields[key]);
  });
}
