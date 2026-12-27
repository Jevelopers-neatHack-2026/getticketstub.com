import type { ProjectEventsReply } from "@/customer/account/api";

const SCHEMA = "ticketstub.event/1";
const REF = /^[a-f0-9]{16}$/;
const REQUEST_ID = /^[A-Za-z0-9_.-]{8,64}$/;
const TYPE = /^[a-z][a-z0-9_]{0,47}$/;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Check the route's response before anything in it reaches the history renderer. */
export function isProjectEventsReply(value: unknown, selector: string): value is ProjectEventsReply {
  const kind = selector.startsWith("event:") ? "event" : "stub";
  if (!object(value) || value.schema !== SCHEMA || !object(value.project) || value.project.kind !== kind ||
      typeof value.project.ref !== "string" || !REF.test(value.project.ref) || !Array.isArray(value.events)) return false;
  const ref = value.project.ref;
  return value.events.every((event: unknown) => {
    if (!object(event) || event.schema !== SCHEMA || typeof event.type !== "string" || !TYPE.test(event.type) ||
        typeof event.at !== "number" || !Number.isInteger(event.at) || event.at <= 0 || event.at > 8.64e15 ||
        typeof event.requestId !== "string" || !REQUEST_ID.test(event.requestId) ||
        (event.actor !== "account" && event.actor !== "guest" && event.actor !== "anonymous") ||
        (event.mode !== "sandbox" && event.mode !== "live") ||
        (event.projectRef !== undefined && event.projectRef !== ref) || !object(event.fields)) return false;
    return Object.values(event.fields).every((field) =>
      typeof field === "string" || typeof field === "boolean" || (typeof field === "number" && Number.isFinite(field)),
    );
  });
}
