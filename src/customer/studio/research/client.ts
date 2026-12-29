import { activeCorrection } from "../facts/corrections";
// Browser-side calls to the research, art and agent routes. Errors carry user-facing copy.
import type { ArtLayer, EventData, Stub } from "../types";
import { currentVersion, readablePerformances, remixVibe } from "../types";
import { factKey, normalizeEventFacts, sourceEvent } from "../facts/identity";
import { codeOf, messageFor } from "@/customer/feedback-messages/messages";
import { track, type EventParams } from "@/customer/analytics/track";
import { AGENT_SCHEMA, parsePlan, type AgentRequest, type AgentResponse } from "../agent/protocol";
import { readManualFallback, restrictedMessageFor, restrictedNonEventRefusal } from "./access";
import type { ManualDetails } from "./manual";

const READ_ERROR = "We couldn't read that link.";
const localResponseFailure = Symbol("localResponseFailure");
const localRecoveryGuidance = Symbol("localRecoveryGuidance");

function invalidResponse(message: string): Error {
  return Object.assign(new Error(message), { code: "unavailable", [localResponseFailure]: true });
}

type Api = "research" | "art" | "agent";
type ApiCall = EventParams<"api_call">;

/** The coarse analytics class for a server error code. The code itself is never sent. */
function errorClass(code: string | undefined, status: number): NonNullable<ApiCall["error_code"]> {
  switch (code) {
    case "art_limit":
    case "rate_limited":
    case "provider_rate_limited":
      return "rate_limited";
    case "missing_provider_key":
    case "invalid_provider_configuration":
    case "invalid_model_configuration":
    case "unsupported_image_model":
    case "provider_authentication_failed":
      return "provider_config";
    case "provider_unavailable":
    case "provider_request_cancelled":
    case "invalid_provider_response":
    case "unsupported_provider_response":
    case "invalid_image_response":
    case "unsupported_provider_request":
      return "provider";
    case "bad_request":
    case "bad_json":
    case "too_large":
    case "unsupported_input":
      return "invalid_input";
    case "unsupported_url":
    case "unreadable_link":
    case "demo_only":
    case "access_restricted":
    case "multiple_events":
      return "unsupported_url";
    case "bad_origin":
    case "unauthorized":
    case "forbidden":
      return "unauthorized";
    case "not_found":
      return "not_found";
  }
  return status >= 500 ? "http_5xx" : status >= 400 ? "http_4xx" : "unknown";
}

const statusClass = (status: number): ApiCall["status_class"] => (status === 204 ? "204" : status < 300 ? "2xx" : status < 400 ? "3xx" : status < 500 ? "4xx" : "5xx");

/** One client-observed API call: how it ended and how long the network round trip took. Never throws. */
function reportCall(api: Api, started: number, outcome: { status?: number; result: ApiCall["result"]; code?: string; mode?: ApiCall["mode"]; parse?: boolean }): void {
  const params: ApiCall = { api, result: outcome.result, duration_ms: Math.max(0, Math.min(3_600_000, Math.round(performance.now() - started))), attempt: 1 };
  if (outcome.status === undefined) {
    params.status_class = "network";
    params.error_code = "network";
  } else {
    params.status_class = statusClass(outcome.status);
    if (outcome.parse) params.error_code = "parse";
    else if (outcome.result === "failure" || outcome.code) params.error_code = errorClass(outcome.code, outcome.status);
  }
  if (outcome.mode) params.mode = outcome.mode;
  track("api_call", params);
}

const serverCode = (data: unknown): string | undefined => {
  const e = (data as { error?: unknown } | null)?.error;
  const code = e && typeof e === "object" ? (e as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : undefined;
};

/** The words to show for a caught failure: our own copy (it carries a catalog code), never a raw runtime message. */
export function failureCopy(e: unknown, fallback: string): string {
  if (!(e instanceof Error)) return fallback;
  if (localResponseFailure in e) return fallback;
  if (localRecoveryGuidance in e) return e.message;
  const code = codeOf(e);
  if (code === "access_restricted") {
    const manual = readManualFallback((e as { fallback?: unknown }).fallback);
    return manual ? restrictedMessageFor(manual) : messageFor(code).message;
  }
  const copy = messageFor(code);
  return copy.code === "unknown" ? fallback : copy.message;
}

/** An Error whose message is the catalog copy for the server's code, and which carries that code for useProgress. */
function apiError(data: unknown, fallback: string): Error {
  const code = codeOf(data);
  if (code === "access_restricted") {
    const manual = readManualFallback((data as { fallback?: unknown })?.fallback);
    const message = manual ? restrictedMessageFor(manual) : messageFor(code).message;
    return Object.assign(new Error(message), { code, fallback: manual });
  }
  if (code === "multiple_events") {
    const rawChoices = (data as { choices?: unknown })?.choices;
    const choices = Array.isArray(rawChoices)
      ? rawChoices.filter((c): c is { id: string; name: string; dateISO?: string; venue?: string; city?: string; url: string } =>
          Boolean(c && typeof c === "object" && typeof (c as { url?: unknown }).url === "string" && typeof (c as { name?: unknown }).name === "string"))
      : undefined;
    return Object.assign(new Error(messageFor(code).message), { code, choices });
  }
  if (code === "unknown") {
    // Legacy strings and unrecognized structured codes are untrusted server content.
    // Keep the established local operation copy for both shapes.
    return Object.assign(new Error(fallback), { code });
  }
  const message = messageFor(code);
  return Object.assign(new Error(message.code === "unknown" ? fallback : message.message), { code });
}

async function postJson<T>(api: Api, path: string, body: unknown, fallbackError: string, valid?: (data: unknown) => data is T): Promise<T> {
  const started = performance.now();
  let res: Response;
  try {
    res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    reportCall(api, started, { result: "failure" });
    throw Object.assign(new Error(messageFor("network").message), { code: "network" });
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    reportCall(api, started, { status: res.status, result: "failure", parse: res.ok });
    throw invalidResponse(fallbackError);
  }
  const hasError = record(data) && "error" in data;
  const structuredError = record(data) && hasError && record(data.error) && typeof data.error.code === "string" && !!data.error.code && typeof data.error.message === "string";
  if (!res.ok || (hasError && (!valid || structuredError))) {
    reportCall(api, started, { status: res.status, result: "failure", code: serverCode(data) });
    throw apiError(data, fallbackError);
  }
  if (valid && (hasError || !valid(data))) {
    reportCall(api, started, { status: res.status, result: "failure", parse: true });
    throw invalidResponse(fallbackError);
  }
  const results = (data as { results?: unknown } | null)?.results;
  reportCall(api, started, { status: res.status, result: Array.isArray(results) && results.length === 0 ? "empty" : "success" });
  return data as T;
}

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

const optional = (value: unknown, check: (value: unknown) => boolean): boolean => value === undefined || check(value);
const string = (value: unknown): boolean => typeof value === "string";
const boolean = (value: unknown): boolean => typeof value === "boolean";
const strings = (value: unknown): boolean => Array.isArray(value) && value.every(string);
const optionalStrings = (value: Record<string, unknown>, keys: string[]): boolean => keys.every(key => optional(value[key], string));

/** Validate every field retained by pickEvent or used for enrichment. */
function isEvent(value: unknown): value is EventData {
  if (!record(value) || !["concert", "game", "show", "generic"].includes(value.type as string) || typeof value.title !== "string" || !value.title.trim() || !Array.isArray(value.facts)) return false;
  if (!optionalStrings(value, ["subtitle", "venue", "city", "dateISO", "seat", "sourceUrl"])) return false;
  if (!value.facts.every((fact: unknown) => record(fact) &&
    typeof fact.id === "string" && !!fact.id.trim() && typeof fact.label === "string" &&
    typeof fact.value === "string" && typeof fact.source === "string" &&
    typeof fact.confidence === "number" && Number.isFinite(fact.confidence) && fact.confidence >= 0 && fact.confidence <= 1 &&
    ["live", "sandbox", "simulated", "estimated", "pending", "customer"].includes(fact.provenance as string) &&
    optionalStrings(fact, ["clientEntityKey", "sourceUrl", "retrievedAt"]) && optional(fact.alternatives, strings) &&
    readablePerformances(fact.performances) && optional(fact.kept, boolean))) return false;
  if (!optional(value.setlist, v => Array.isArray(v) && v.every(item => record(item) && string(item.title) && optional(item.starred, boolean)))) return false;
  if (!optional(value.cast, v => Array.isArray(v) && v.every(item => record(item) && string(item.name) && optional(item.starred, boolean)))) return false;
  if (!optional(value.programme, strings)) return false;
  if (!optional(value.score, v => record(v) && string(v.home) && string(v.away) &&
    typeof v.homeScore === "number" && Number.isFinite(v.homeScore) && typeof v.awayScore === "number" && Number.isFinite(v.awayScore) &&
    Array.isArray(v.moments) && v.moments.every(item => record(item) && string(item.minute) && string(item.text) && optional(item.starred, boolean)))) return false;
  if (!optional(value.assets, v => Array.isArray(v) && v.every(item => record(item) && string(item.id) && string(item.label) &&
    ["allowed", "blocked", "unknown"].includes(item.status as string) && optionalStrings(item, ["sourceUrl", "reason"])))) return false;
  return optional(value.ticketmaster, v => record(v) && optional(v.retrievedAt, string) &&
    optional(v.image, image => record(image) && optional(image.url, string)));
}

function isSearch(value: unknown): value is { results: EventData[] } {
  return record(value) && Array.isArray(value.results) && value.results.every(isEvent);
}

const EVENT_KEYS: (keyof EventData)[] = ["type", "title", "subtitle", "venue", "city", "dateISO", "seat", "sourceUrl", "setlist", "score", "cast", "programme", "facts", "assets"];

/** Only the EventData fields: the route also returns research extras that must not be saved into (and synced with) a stub. */
export function pickEvent(data: EventData): EventData {
  const out: Record<string, unknown> = {};
  for (const k of EVENT_KEYS) if (data[k] !== undefined) out[k] = data[k];
  const event = out as unknown as EventData;
  // The route's extras say when a source was read and whether it sent an image. Keep those two things, honestly.
  const tm = (data as EventData & { ticketmaster?: { retrievedAt?: string; image?: { url?: string } } }).ticketmaster;
  if (tm?.retrievedAt) {
    event.facts = event.facts.map((f) => (f.retrievedAt || f.provenance === "pending" || !/ticketmaster/i.test(f.source) ? f : { ...f, retrievedAt: tm.retrievedAt }));
  }
  if (tm?.image?.url && !event.assets?.length) {
    event.assets = [
      {
        id: "ticketmaster-image",
        label: "Event image from Ticketmaster",
        sourceUrl: tm.image.url,
        status: "unknown",
        reason: "We can't confirm we have the right to print Ticketmaster's image, so it stays off your stub. The art is made from your facts instead.",
      },
    ];
  }
  return normalizeEventFacts(event);
}

/** Research one event from a link (or a demo keyword). Throws Error(message) on failure. */
export async function researchEvent(input: { url?: string; query?: string }): Promise<EventData> {
  if (input.url && input.url.trim()) {
    const url = input.url.trim();
    try {
      return pickEvent(await postJson<EventData>("research", "/api/research", { url }, READ_ERROR, isEvent));
    } catch (error) {
      if (codeOf(error) === "unsupported_url") {
        try {
          const submitted = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
          if (
            (submitted.protocol === "http:" || submitted.protocol === "https:") &&
            !submitted.username &&
            !submitted.password &&
            (!submitted.port || submitted.port === "80" || submitted.port === "443")
          ) {
            const guidance = restrictedNonEventRefusal(submitted);
            if (guidance) {
              throw Object.assign(new Error(guidance), { code: "unsupported_url", [localRecoveryGuidance]: true });
            }
          }
        } catch (recoveryError) {
          if (recoveryError instanceof Error && localRecoveryGuidance in recoveryError) throw recoveryError;
        }
      }
      throw error;
    }
  }
  if (input.query && input.query.trim()) {
    const results = await searchEvents(input.query);
    if (!results[0]) throw new Error("We couldn't find that show. Try the artist, team or venue name.");
    return results[0];
  }
  throw new Error("Paste a link or search for your show.");
}

export async function createManualEvent(details: ManualDetails, url: string): Promise<EventData> {
  return pickEvent(await postJson<EventData>("research", "/api/research", { manual: details, url }, "We couldn't save those event details. Try again.", isEvent));
}

/** Search fallback. Results are demo events, labelled simulated. */
export async function searchEvents(query: string): Promise<EventData[]> {
  const data = await postJson("research", "/api/research", { query }, "Search is unavailable right now. Try again in a moment.", isSearch);
  return data.results.map(pickEvent);
}

/** Shown when the daily art cap is reached. The art that comes back with it is procedural, so nothing breaks. */
export const ART_LIMIT_NOTE = "You've made a lot of art today. Procedural art still works, and new art comes back tomorrow.";

export interface RemixResult {
  art: ArtLayer;
  /** Set when the daily cap was reached and `art` is the procedural fallback. */
  limitNote?: string;
  /** Epoch ms when new art is available again. */
  retryAt?: number;
}

/** Remix the art layer for a stub, and say so when the daily cap turned it into procedural art. */
export async function remixArtNoted(stub: Stub, vibe?: string, opts: { simulate?: "failure"; signal?: AbortSignal } = {}): Promise<RemixResult> {
  const v = currentVersion(stub);
  const seed = Math.floor(Math.random() * 2_147_483_647);
  const started = performance.now();
  let res: Response;
  try {
    // Resolve corrections before sourceEvent strips local keys. Keep research intact for undo.
    const facts = stub.event.facts.map(fact =>
      fact.id === "weather" && activeCorrection(stub, factKey(fact))
        ? { ...fact, provenance: "customer" as const }
        : fact
    );
    const event = sourceEvent({ ...stub.event, facts });
    res = await fetch("/api/art", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event, vibe, seed, edition: v?.edition, first: false, ...(opts.simulate ? { simulate: opts.simulate } : {}) }),
      ...(opts.signal ? { signal: opts.signal } : {}),

    });
  } catch {
    // a stop the caller asked for is not a network failure (and never claims the provider stopped)
    if (opts.signal?.aborted) throw Object.assign(new Error("Stopped."), { code: "aborted" });
    reportCall("art", started, { result: "failure" });
    throw Object.assign(new Error(messageFor("network").message), { code: "network" });
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    reportCall("art", started, { status: res.status, result: "failure", parse: res.ok });
    throw invalidResponse("We couldn't remix the art. Try again in a moment.");
  }
  if (res.status === 429 && (data as { error?: { code?: string } })?.error?.code === "art_limit") {
    const d = data as { art?: ArtLayer; retryAt?: number };
    const art: ArtLayer = d.art?.kind === "procedural" ? d.art : { kind: "procedural", seed, vibe: remixVibe(vibe), provenance: "simulated" };
    reportCall("art", started, { status: res.status, result: "fallback", code: "art_limit", mode: "fallback" });
    return { art, limitNote: ART_LIMIT_NOTE, retryAt: d.retryAt };
  }
  if (!res.ok || (data && typeof data === "object" && "error" in data)) {
    reportCall("art", started, { status: res.status, result: "failure", code: serverCode(data) });
    throw apiError(data, "We couldn't remix the art. Try again in a moment.");
  }
  const art = data as ArtLayer;
  reportCall("art", started, { status: res.status, result: "success", mode: art.provenance === "live" ? "live" : "simulated" });
  return { art };
}

/** Remix the art layer for a stub. The caller pushes it as a new DesignVersion. */
export async function remixArt(stub: Stub, vibe?: string): Promise<ArtLayer> {
  return (await remixArtNoted(stub, vibe)).art;
}

/** Optional server agent reply. Returns undefined when no model is configured (caller falls back to rules). */
export async function askAgent(stub: Stub, message: string): Promise<{ reply: string; provenance: "live" } | undefined> {
  const started = performance.now();
  let res: Response;
  try {
    res = await fetch("/api/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: sourceEvent(stub.event), message }),
    });
  } catch {
    reportCall("agent", started, { result: "failure" });
    throw Object.assign(new Error(messageFor("network").message), { code: "network" });
  }
  if (res.status === 204) {
    // No model answered (demo, unconfigured, or a direct-provider failure): the caller falls back to rules.
    reportCall("agent", started, { status: 204, result: "fallback", mode: "fallback" });
    return undefined;
  }
  const data = (await res.json().catch(() => ({}))) as { reply?: string; provenance?: string };
  if (!res.ok) {
    reportCall("agent", started, { status: res.status, result: "failure", code: serverCode(data) });
    throw apiError(data, "The agent is unavailable. Try again in a moment.");
  }
  const live = !!data.reply && data.provenance === "live";
  reportCall("agent", started, live ? { status: res.status, result: "success", mode: "live" } : { status: res.status, result: "fallback", mode: "fallback" });
  return live ? { reply: data.reply as string, provenance: "live" } : undefined;
}

/**
 * One agent turn over the action protocol: a plan for a message, or the follow-up to observed results. The answer is
 * validated here too (the same rules as the server), so a malformed reply never becomes a chip. Throws Error(message).
 */
export async function planAgent(req: AgentRequest): Promise<AgentResponse> {
  const data = await postJson<Record<string, unknown>>("agent", "/api/agent", req, "The agent is unavailable. Try again in a moment.");
  const plan = parsePlan({ reply: data.reply, actions: data.actions }, { allowSimulate: true });
  if (!plan.ok) throw invalidResponse("The agent sent something we could not use. Try again in a moment.");
  return { schema: AGENT_SCHEMA, ...plan.value, provenance: data.provenance === "live" ? "live" : "rules" };
}
