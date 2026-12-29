// The TicketStub event taxonomy (ticketstub.event/1): what happened, never who or what was said.
// Pure (node:crypto only, no app imports) so scripts/smoke-server.mjs runs this exact sanitizer under plain Node.
// The one exception is exportToHarness, which loads ./harness-export only when the hand-off is switched on.
//
// An event carries only safe fields: ids as hashes ("refs"), codes, counts, flags, timestamps and a few fixed
// words. It never carries a URL or query string, a prompt, an email, a name, a note, a photo or a token. The
// sanitizer below is the only way an event gets built, and it works from an allow-list per type: a field that
// is not named for that type is dropped, and a value that does not fit its kind is dropped.
//
// Retention: events are stored in the SQLite `events` table (append-only: UPDATE is refused, and DELETE is
// refused until a row is older than EVENT_RETENTION_DAYS, so only the nightly-ish prune can remove them).
// When storage is unavailable, events go to a small in-memory ring (lost on restart) and nothing else.
import { createHash, randomBytes } from "node:crypto";

export const EVENT_SCHEMA = "ticketstub.event/1";
export const EVENT_TAXONOMY_VERSION = "1.1";
export const EVENT_RETENTION_DAYS = 90;
export const EVENT_RETENTION_MS = EVENT_RETENTION_DAYS * 24 * 3600_000;

export { EVENT_SPEC, EVENT_TYPES, CLIENT_EVENT_TYPES, sanitizeFields } from "../customer/events/taxonomy.ts";
import { EVENT_SPEC, sanitizeFields, type EventType, type EventValue } from "../customer/events/taxonomy.ts";
export type { EventType, EventValue } from "../customer/events/taxonomy.ts";

export interface TicketstubEvent {
  schema: typeof EVENT_SCHEMA;
  type: EventType;
  /** Epoch ms. */
  at: number;
  /** Correlation id: x-request-id in, or generated. Shared by every event one request makes. */
  requestId: string;
  actor: "account" | "guest" | "anonymous";
  /** Hash of the account id or guest tenant. Absent for anonymous. */
  actorRef?: string;
  /** Hash of the stub or organizer event id this concerns. */
  projectRef?: string;
  mode: "sandbox" | "live";
  fields: Record<string, EventValue>;
}

export interface StoredEvent extends TicketstubEvent {
  /** Append order, assigned by storage. */
  seq: number;
  tenantRef?: string;
  /** Internal hashed idempotency key; never returned by API reads. */
  dedupKey?: string;
}

// ---------------------------------------------------------------------------------------------
// Refs and ids
// ---------------------------------------------------------------------------------------------

/** An id as a 16-hex hash: stable, so an owner can look their project up, but the id itself never leaves. */
export const refOf = (id: string): string => createHash("sha256").update(`ticketstub.event/1:${id}`).digest("hex").slice(0, 16);

const DEDUP_INPUT = /^[A-Za-z0-9_.:-]{8,128}$/;

/** Hashes a caller-supplied idempotency key scoped to tenant/actor, project, and event type. */
export function sanitizeDedupKey(
  raw: unknown,
  scope: { tenantRef?: string; actorRef?: string; projectRef?: string; type: EventType },
): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!DEDUP_INPUT.test(trimmed)) return undefined;
  const principal = scope.tenantRef ?? scope.actorRef ?? "anon";
  const project = scope.projectRef ?? "-";
  return createHash("sha256")
    .update(`ticketstub.event.dedup/1:${principal}:${project}:${scope.type}:${trimmed}`)
    .digest("hex")
    .slice(0, 32);
}

const REQUEST_ID = /^[A-Za-z0-9_.-]{8,64}$/;
export const newRequestId = (): string => `req_${randomBytes(9).toString("base64url")}`;

/** The caller's x-request-id when it is well formed, otherwise a new one. Never an input to who the caller is. */
export function requestIdOf(headers: Pick<Headers, "get">): string {
  const given = headers.get("x-request-id")?.trim();
  return given && REQUEST_ID.test(given) ? given : newRequestId();
}

// ---------------------------------------------------------------------------------------------
// The sanitizer
// ---------------------------------------------------------------------------------------------

const REF = /^[a-f0-9]{16}$/;

export interface EventInput {
  type: string;
  at?: number;
  requestId?: string;
  actor?: TicketstubEvent["actor"];
  actorRef?: string;
  projectRef?: string;
  mode?: TicketstubEvent["mode"];
  fields?: unknown;
}

/** Builds a safe event, or null for an unknown type. */
export function sanitizeEvent(input: EventInput): TicketstubEvent | null {
  if (!Object.hasOwn(EVENT_SPEC, input.type)) return null;
  const type = input.type as EventType;
  const actor = input.actor === "account" || input.actor === "guest" ? input.actor : "anonymous";
  const ev: TicketstubEvent = {
    schema: EVENT_SCHEMA,
    type,
    at: typeof input.at === "number" && Number.isInteger(input.at) && input.at > 0 ? input.at : Date.now(),
    requestId: input.requestId && REQUEST_ID.test(input.requestId) ? input.requestId : newRequestId(),
    actor,
    mode: input.mode === "live" ? "live" : "sandbox",
    fields: sanitizeFields(type, input.fields),
  };
  if (actor !== "anonymous" && input.actorRef && REF.test(input.actorRef)) ev.actorRef = input.actorRef;
  if (input.projectRef && REF.test(input.projectRef)) ev.projectRef = input.projectRef;
  return ev;
}

// ---------------------------------------------------------------------------------------------
// In-memory ring: where events go when storage cannot take them (and what storage_unavailable can use).
// ---------------------------------------------------------------------------------------------

const RING_MAX = 200;
const g = globalThis as unknown as { __ticketstubEventRing?: StoredEvent[]; __ticketstubEventSeq?: number };

export function pushRing(ev: TicketstubEvent, tenantRef?: string, dedupKey?: string): boolean {
  const ring = (g.__ticketstubEventRing ??= []);
  if (dedupKey && ring.some((e) => e.dedupKey === dedupKey)) return false;
  const seq = (g.__ticketstubEventSeq = (g.__ticketstubEventSeq ?? 0) - 1); // negative: never collides with stored seq
  ring.push({ ...ev, seq, ...(tenantRef ? { tenantRef } : {}), ...(dedupKey ? { dedupKey } : {}) });
  if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX);
  return true;
}

export const hasRingDedupKey = (dedupKey: string): boolean =>
  (g.__ticketstubEventRing ?? []).some((e) => e.dedupKey === dedupKey);

export const ringEvents = (): StoredEvent[] => [...(g.__ticketstubEventRing ?? [])];

// ---------------------------------------------------------------------------------------------
// Harness hand-off
// ---------------------------------------------------------------------------------------------

/**
 * Gives already-sanitized events to the agent-harness, which owns Neatlogs and durable workflow tracing (see
 * docs/architecture/events.md). Off unless TICKETSTUB_HARNESS_EXPORT=neatlogs; then the harness module is loaded on
 * first use and stores the events in its durable outbox, and a background drain delivers them. Never throws and
 * never waits for the network, so recording an event costs a request nothing more than one local write.
 */
export async function exportToHarness(events: readonly TicketstubEvent[]): Promise<void> {
  if (events.length === 0 || process.env.TICKETSTUB_HARNESS_EXPORT?.trim().replace(/^(["'])(.*)\1$/, "$2").trim().toLowerCase() !== "neatlogs") return;
  try {
    const { handOff } = await import("./harness-export");
    handOff(events);
  } catch {
    console.warn("[harness] hand-off module could not load");
  }
}
