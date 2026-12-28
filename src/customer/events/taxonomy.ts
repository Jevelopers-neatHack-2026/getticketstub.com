import { RESEARCH_PROVIDER_IDS } from "../studio/research/providerIds.mjs";

type Kind = "ref" | "code" | "count" | "ts" | "flag" | readonly string[];

/** The taxonomy: every event type and the fields it may carry. */
export const EVENT_SPEC = {
  intake_validated: { source: ["link", "search", "manual"], valid: "flag", code: "code", durationMs: "count" },
  intake_submitted: { source: ["link", "search", "manual"], durationMs: "count" },
  intake_rejected: { code: "code", provider: RESEARCH_PROVIDER_IDS },
  research_started: { source: ["fixture", "link", "ticketmaster", "universe", "frontgate", "ticketweb", "luma"], facts: "count", durationMs: "count" },
  research_reviewed: { facts: "count", kept: "count", corrected: "count", durationMs: "count" },
  fact_corrected: { fact: "ref", versions: "count" },
  art_requested: { first: "flag", durationMs: "count" },
  art_regenerated: { via: ["sheet", "agent", "photo", "retry"], fallback: "flag", versions: "count", durationMs: "count" },
  art_applied: { version: "ref", via: ["manual", "auto", "photo", "fallback"], versions: "count", durationMs: "count" },
  art_ready: { provider: ["procedural", "image", "simulated", "live"], durationMs: "count" },
  art_failed: { code: "code", durationMs: "count" },
  art_limit: { retryAt: "ts" },
  agent_plan: { source: ["rules", "live"], outcome: ["ok", "repaired", "invalid_plan"], actions: "count" },
  agent_action: { action: ["set_fact", "set_style", "set_material", "set_finish", "set_text", "remix_art", "show_back", "ask_user"], result: ["applied", "failed", "rejected"], code: "code" },
  version_selected: { version: "ref", versions: "count" },
  share_created: { share: "ref" },
  share_revoked: { revoked: "flag" },
  approval_issued: { purpose: ["print.compose", "artifact.download"], approval: "ref", reissued: "flag" },
  approval_revoked: { approval: "ref", already: "flag" },
  approval_invalidated: { purpose: ["print.compose", "artifact.download"], approval: "ref", stale: "flag", expired: "flag" },
  artifact_downloaded: { side: ["front", "back", "story"], context: ["editor", "lamp", "memory"], method: ["download", "share", "tab", "failed"], code: "code", durationMs: "count" },
  handoff_completed: { channel: ["checkout", "order_authorization", "wallet", "prodigi", "harness"], outcome: ["created", "replayed", "failed", "blocked"], code: "code", durationMs: "count" },
  order_authorized: { provider: ["sandbox", "prodigi"], authorization: "ref", reissued: "flag" },
  authorization_claimed: { authorization: "ref", replayed: "flag" },
  authorization_revoked: { authorization: "ref", already: "flag" },
  authorization_refused: { op: ["claim", "revalidate"], reason: "code" },
  gift_created: { share: "ref", messageChars: "count" },
  order_placed: { order: "ref", lines: "count", totalMinor: "count", durationMs: "count" },
  order_blocked: { code: "code" },
  checkout_started: { order: "ref", lines: "count", totalMinor: "count", provider: "code", durationMs: "count" },
  order_paid: { order: "ref", totalMinor: "count", provider: "code", durationMs: "count" },
  payment_needs_review: { order: "ref", provider: "code", reason: ["amount", "currency", "late"] },
  signin_link_sent: { reason: ["save", "checkout", "claim"], delivery: ["mail", "sandbox"] },
  signed_in: { fresh: "flag" },
  claim_redeemed: { status: ["claimed", "already"] },
  wallet_pass_prepared: { provider: ["apple", "google"], action: ["created", "reused", "reissued"], pass: "ref" },
  wallet_pass_revoked: { provider: ["apple", "google"], already: "flag" },
  wallet_handoff_created: { provider: ["apple", "google", "any"] },
  storage_unavailable: { code: "code", route: "code" },
} as const satisfies Record<string, Record<string, Kind>>;

export type EventType = keyof typeof EVENT_SPEC;
export const EVENT_TYPES = Object.keys(EVENT_SPEC) as EventType[];
/** The browser-observable event types (the server cannot see client-only editor/download transitions directly). */
export const CLIENT_EVENT_TYPES: readonly EventType[] = [
  "version_selected",
  "fact_corrected",
  "research_reviewed",
  "art_regenerated",
  "art_applied",
  "approval_invalidated",
  "artifact_downloaded",
];

export type EventValue = string | number | boolean;

const REF = /^[a-f0-9]{16}$/;
const CODE = /^[a-z][a-z0-9_]{0,47}$/;
const MAX_COUNT = 1_000_000_000;
// A last line of defence over the finished event: nothing that looks like one of these may be stored.
const EMAIL = /[^\s@"]+@[^\s@"]+\.[^\s@"]+/;
const URLISH = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.|[?&][\w.%-]+=)/i;
const TOKENISH = /[A-Za-z0-9_-]{24,}/;

const clean = (v: string) => !EMAIL.test(v) && !URLISH.test(v) && !TOKENISH.test(v);

function fit(kind: Kind, v: unknown): EventValue | undefined {
  if (typeof kind !== "string") return typeof v === "string" && kind.includes(v) ? v : undefined;
  switch (kind) {
    case "ref":
      return typeof v === "string" && REF.test(v) ? v : undefined;
    case "code":
      return typeof v === "string" && CODE.test(v) ? v : undefined;
    case "count":
      return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_COUNT ? v : undefined;
    case "ts":
      return typeof v === "number" && Number.isInteger(v) && v > 0 && v < 8.64e15 ? v : undefined;
    case "flag":
      return typeof v === "boolean" ? v : undefined;
  }
}

/** Keeps only the fields this type names, each only if its value fits. Everything else is dropped, not repaired. */
export function sanitizeFields(type: EventType, raw: unknown): Record<string, EventValue> {
  const spec = EVENT_SPEC[type] as Record<string, Kind>;
  const out: Record<string, EventValue> = {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return out;
  for (const [key, kind] of Object.entries(spec)) {
    if (!Object.hasOwn(raw, key)) continue;
    const v = fit(kind, (raw as Record<string, unknown>)[key]);
    if (v !== undefined && (typeof v !== "string" || clean(v))) out[key] = v;
  }
  return out;
}
