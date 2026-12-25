// The operational measurement schema (ticketstub.ops/1): how a server operation went, never who asked or what was said.
// Pure (no app or Node imports) so tests and scripts can run this exact sanitizer.
//
// It complements the product event taxonomy in src/server/events.ts (ticketstub.event/1). Product events say what
// happened to a stub; operational events say how long a route or upstream call took, how it ended, which fallback
// answered and what usage the provider itself reported. They carry no actor, tenant, project, device or request
// header value, so they cannot be joined to a person. Event names are fixed and every field is allow-listed per
// name: a field not named for that event is dropped, and a value that does not fit its kind is dropped.
//
// Never a field: prompts, page text, event titles, search queries, URLs (full or partial), headers, cookies, IPs,
// upstream response bodies, exception messages or anything shaped like a credential.

import { RESEARCH_PROVIDER_IDS } from "../../customer/studio/research/providerIds.mjs";

export const OPS_SCHEMA = "ticketstub.ops/1";

type Kind = "id" | "code" | "model" | "status" | "ms" | "count" | "usd" | "flag" | readonly string[];

const OUTCOMES = ["success", "no_content", "invalid_input", "forbidden", "rejected", "rate_limited", "upstream_error", "server_error", "aborted"] as const;

/** Every operational event and the fields it may carry. */
export const OPS_SPEC = {
  /** One per product operation (an API request), emitted when the handler returns or throws. */
  api_request: {
    route: ["research", "art", "agent"],
    operation: ["research_link", "research_search", "research_manual", "art_generate", "agent_reply", "agent_plan", "agent_followup", "unknown"],
    status: "status",
    outcome: OUTCOMES,
    durationMs: "ms",
    dependency: ["none", "demo", "fixture", "page", "ticketmaster", "provider", "procedural", "manual"],
    fallback: ["none", "simulated", "procedural", "slug", "rules", "no_enrichment", "manual"],
    provider: RESEARCH_PROVIDER_IDS,
    code: "code",
    aborted: "flag",
    attempts: "count",
    quota: ["ok", "limited", "storage_off"],
    results: "count",
    facts: "count",
    clientCorrelation: "flag",
  },
  /** One per upstream AI call (model discovery and generation are separate attempts of one operation). */
  provider_attempt: {
    attemptId: "id",
    attempt: "count",
    capability: ["research", "agent", "art"],
    provider: ["openrouter", "openai", "anthropic"],
    phase: ["model_check", "generate"],
    model: "model",
    returnedModel: "model",
    upstreamProvider: "model",
    outcome: ["ok", "error", "cancelled", "timeout"],
    code: "code",
    upstreamStatus: "status",
    durationMs: "ms",
    inputTokens: "count",
    outputTokens: "count",
    totalTokens: "count",
    costUsd: "usd",
    costSource: ["provider_reported", "unknown"],
    usageReported: "flag",
  },
  /** One per source API / page fetch (these are data sources, not AI provider usage). */
  source_fetch: {
    source: ["event_page", "ticketmaster", "universe", "frontgate", "luma", "weather_geocode", "weather_forecast"],
    outcome: ["ok", "http_error", "timeout", "network_error", "no_match", "no_data", "pending", "skipped", "rate_limited", "auth_failed", "not_found", "bad_response", "access_restricted"],
    upstreamStatus: "status",
    durationMs: "ms",
  },
  /**
   * One per agent step: the plan, each action result the browser reports (applied, failed or rejected), the follow-up,
   * and the failure and recovery that connect them. Only the action type and a bounded outcome: never a message,
   * a value the person typed or a fact.
   */
  agent_step: {
    step: ["plan", "result", "followup", "failure", "recovery"],
    action: ["set_fact", "set_style", "set_material", "set_finish", "set_text", "remix_art", "show_back", "ask_user", "none"],
    outcome: ["ok", "repaired", "invalid_plan", "applied", "failed", "rejected"],
    source: ["rules", "live"],
    code: "code",
    durationMs: "ms",
    count: "count",
  },
  /** One per page parse: which extractor matched and how many facts it produced. */
  source_parse: {
    parser: ["schema_org", "title", "none"],
    outcome: ["ok", "empty"],
    facts: "count",
    date: "flag",
  },
} as const satisfies Record<string, Record<string, Kind>>;

export type OpsName = keyof typeof OPS_SPEC;
export const OPS_NAMES = Object.keys(OPS_SPEC) as OpsName[];
export type OpsValue = string | number | boolean;
export type Outcome = (typeof OUTCOMES)[number];

/** Deployment label, so preview/demo traffic is never read as production. */
export const OPS_ENVIRONMENTS = ["production", "preview", "development", "test", "unspecified"] as const;
export type OpsEnvironment = (typeof OPS_ENVIRONMENTS)[number];

export interface OpsEvent {
  schema: typeof OPS_SCHEMA;
  name: OpsName;
  /** Epoch ms. */
  at: number;
  environment: OpsEnvironment;
  /** The AI runtime setting: "live" does not mean commerce or identity is live. */
  mode: "demo" | "live";
  /** Generated by this server for one product operation. Never read from a request; never an authority for anything. */
  operationId: string;
  fields: Record<string, OpsValue>;
}

// ---------------------------------------------------------------------------------------------
// Value kinds
// ---------------------------------------------------------------------------------------------

const ID = /^(?:op|att)_[A-Za-z0-9_-]{16,24}$/;
const CODE = /^[a-z][a-z0-9_]{0,47}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9 _.:/-]{0,99}$/;
// Anything that looks like a credential, an address or a URL is refused outright, in any string field.
const CREDENTIALISH = /(?:sk[-_]|bearer|secret|token|api[-_]?key|apikey|passw|authoriz|private[-_]?key)/i;
const LONG_RUN = /[A-Za-z0-9]{32,}/;
const EMAIL = /[^\s@]+@[^\s@]+/;
const URLISH = /(?:[a-z][a-z0-9+.-]*:\/\/|\/\/|www\.|[?&#=]|%[0-9a-f]{2})/i;
const MAX_MS = 3_600_000;
const MAX_COUNT = 1_000_000_000;
const MAX_USD = 10_000;

const safeString = (v: string) => !CREDENTIALISH.test(v) && !LONG_RUN.test(v) && !EMAIL.test(v) && !URLISH.test(v);

function fit(kind: Kind, v: unknown): OpsValue | undefined {
  if (typeof kind !== "string") return typeof v === "string" && kind.includes(v) ? v : undefined;
  switch (kind) {
    case "id":
      return typeof v === "string" && ID.test(v) ? v : undefined;
    case "code":
      return typeof v === "string" && CODE.test(v) && safeString(v) && !/[a-z0-9]{24,}/.test(v) ? v : undefined;
    case "model":
      return typeof v === "string" && MODEL.test(v) && safeString(v) ? v : undefined;
    case "status":
      return typeof v === "number" && Number.isInteger(v) && v >= 100 && v <= 599 ? v : undefined;
    case "ms":
      return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= MAX_MS ? Math.round(v) : undefined;
    case "count":
      return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= MAX_COUNT ? v : undefined;
    case "usd":
      return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= MAX_USD ? v : undefined;
    case "flag":
      return typeof v === "boolean" ? v : undefined;
  }
}

export interface Sanitized {
  fields: Record<string, OpsValue>;
  /** How many supplied fields were refused (unknown name or a value that did not fit). */
  dropped: number;
}

/** Keeps only the fields this event names, each only if its value fits. Everything else is dropped, not repaired. */
export function sanitizeOpsFields(name: OpsName, raw: unknown): Sanitized {
  const spec = OPS_SPEC[name] as Record<string, Kind>;
  const fields: Record<string, OpsValue> = {};
  let dropped = 0;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { fields, dropped };
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === undefined) continue;
    const kind = Object.hasOwn(spec, key) ? spec[key] : undefined;
    const v = kind === undefined ? undefined : fit(kind, value);
    if (v === undefined) dropped++;
    else fields[key] = v;
  }
  return { fields, dropped };
}

export interface OpsInput {
  name: string;
  operationId: string;
  environment: OpsEnvironment;
  mode: "demo" | "live";
  at?: number;
  fields?: unknown;
}

/** Builds a safe event, or null for an unknown name or a malformed operation id. */
export function sanitizeOpsEvent(input: OpsInput): { event: OpsEvent; dropped: number } | null {
  if (!Object.hasOwn(OPS_SPEC, input.name) || typeof input.operationId !== "string" || !/^op_/.test(input.operationId) || !ID.test(input.operationId)) return null;
  const name = input.name as OpsName;
  const { fields, dropped } = sanitizeOpsFields(name, input.fields);
  return {
    event: {
      schema: OPS_SCHEMA,
      name,
      at: typeof input.at === "number" && Number.isInteger(input.at) && input.at > 0 ? input.at : Date.now(),
      environment: (OPS_ENVIRONMENTS as readonly string[]).includes(input.environment) ? input.environment : "unspecified",
      mode: input.mode === "live" ? "live" : "demo",
      operationId: input.operationId,
      fields,
    },
    dropped,
  };
}

/** The outcome word for a final HTTP status (an abort observed on the request wins over the status). */
export function outcomeOf(status: number, aborted: boolean): Outcome {
  if (aborted) return "aborted";
  if (status === 204) return "no_content";
  if (status < 400) return "success";
  if (status === 400 || status === 413) return "invalid_input";
  if (status === 401 || status === 403) return "forbidden";
  if (status === 429) return "rate_limited";
  if (status < 500) return "rejected";
  if (status === 502 || status === 503 || status === 504) return "upstream_error";
  return "server_error";
}
