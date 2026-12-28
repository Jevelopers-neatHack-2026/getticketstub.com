// Neatlogs trace export for operational events (ticketstub.ops/1). Off unless TICKETSTUB_OPS_TELEMETRY includes
// "neatlogs" AND NEATLOGS_INGEST_KEY (formerly NEATLOGS_API_KEY, still read as a fallback) is set.
//
// One measured operation (one /api/research, /api/art or /api/agent request) becomes one Neatlogs trace:
//   WORKFLOW span  ticketstub.<route>        from api_request (status, outcome, fallback, dependency, attempts)
//   LLM span       <capability>.<phase>      one per provider_attempt (model, provider, tokens, reported cost)
//   TOOL span      source.<name>             one per source_fetch (event page, Ticketmaster, weather)
//   TOOL span      parse.<parser>            one per source_parse
//   TOOL span      agent.<step>              one per agent_step (plan, result, followup, failure, recovery)
// The spans carry only the fields the ops schema already allow-lists. Nothing here sees prompts, page text, event
// titles, URLs, headers or any person, so nothing of that kind can be exported.
//
// Delivery is OTLP/HTTP protobuf to {NEATLOGS_ENDPOINT or https://ingest.neatlogs.com}/v1/traces with the project
// key in `x-api-key`, as documented by Neatlogs. Export is fire-and-forget: it never delays or changes a response, a
// failure is only counted, and a 2xx means "accepted by the receiver", not "stored" (see docs/operations/observability.md).
import { isUtf8 } from "node:buffer";
import { randomBytes } from "node:crypto";
import type { OpsEvent, OpsValue } from "./schema";

const DEFAULT_ENDPOINT = "https://ingest.neatlogs.com";
const ENDPOINT = /^https:\/\/(?:eu\.)?ingest\.neatlogs\.com$/;
const WORKFLOW = "ticketstub";
// The receiver groups SDK traffic by this instrumentation scope; it is the scope the official SDK (neatlogs@1.1.28)
// emits and that agent-harness#38 confirmed Neatlogs accepts and renders.
const SCOPE = { name: "neatlogs", version: "1.1.28" };
const MAX_PENDING_OPERATIONS = 200;
const MAX_EVENTS_PER_OPERATION = 64;
const PENDING_TTL_MS = 5 * 60_000;
const MAX_IN_FLIGHT = 8;
const TIMEOUT_MS = 5_000;
const MAX_BODY_BYTES = 256 * 1024;

export interface NeatlogsConfig { apiKey: string; endpoint: string; tags: string[] }
export interface NeatlogsStats { traces: number; accepted: number; rejectedSpans: number; failed: number; dropped: number }

/** Host settings are often pasted with surrounding quotes; strip one matching pair, nothing else. */
const unquote = (v: string | undefined) => v?.trim().replace(/^(["'])(.*)\1$/, "$2").trim();

/** NEATLOGS_INGEST_KEY, or the pre-rename NEATLOGS_API_KEY while hosts rename their setting. */
export const ingestKeyOf = (env: NodeJS.ProcessEnv): string | undefined =>
  unquote(env.NEATLOGS_INGEST_KEY) || unquote(env.NEATLOGS_API_KEY) || undefined;

/** Why the Neatlogs settings cannot be used, in words safe to log (never a value), or undefined when they can. */
export function neatlogsConfigProblem(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const apiKey = ingestKeyOf(env);
  if (!apiKey) return "NEATLOGS_INGEST_KEY is not set";
  if (/\s/.test(apiKey)) return "NEATLOGS_INGEST_KEY contains whitespace";
  const endpoint = (unquote(env.NEATLOGS_ENDPOINT) || DEFAULT_ENDPOINT).replace(/\/+$/, "");
  if (!ENDPOINT.test(endpoint)) return "NEATLOGS_ENDPOINT must be empty, https://ingest.neatlogs.com or https://eu.ingest.neatlogs.com";
  return undefined;
}

/** Reads the Neatlogs settings, or undefined when export cannot run. The key is never logged or returned elsewhere. */
export function neatlogsConfig(env: NodeJS.ProcessEnv = process.env): NeatlogsConfig | undefined {
  if (neatlogsConfigProblem(env)) return undefined;
  const apiKey = ingestKeyOf(env)!;
  const endpoint = (unquote(env.NEATLOGS_ENDPOINT) || DEFAULT_ENDPOINT).replace(/\/+$/, "");
  const commit = env.TICKETSTUB_COMMIT_SHA?.trim();
  const tags = ["ticketstub", ...(commit && /^[0-9a-f]{7,40}$/.test(commit) ? [`ticketstub@${commit}`] : [])];
  return { apiKey, endpoint, tags };
}

// --- Minimal OTLP protobuf writer (opentelemetry.proto.collector.trace.v1), ported from agent-harness#38 ---

class Writer {
  private chunks: Uint8Array[] = [];
  private length = 0;
  bytes(value: Uint8Array) { this.chunks.push(value); this.length += value.length; }
  varint(value: number | bigint) {
    let n = BigInt(value);
    const out: number[] = [];
    while (n > BigInt(0x7f)) { out.push(Number((n & BigInt(0x7f)) | BigInt(0x80))); n >>= BigInt(7); }
    out.push(Number(n));
    this.bytes(Uint8Array.from(out));
  }
  tag(field: number, wire: number) { this.varint((field << 3) | wire); }
  delimited(field: number, payload: Uint8Array) { this.tag(field, 2); this.varint(payload.length); this.bytes(payload); }
  string(field: number, value: string) { this.delimited(field, Buffer.from(value, "utf8")); }
  message(field: number, build: (w: Writer) => void) { const w = new Writer(); build(w); this.delimited(field, w.finish()); }
  fixed64(field: number, value: bigint) { const b = Buffer.alloc(8); b.writeBigUInt64LE(value); this.tag(field, 1); this.bytes(b); }
  double(field: number, value: number) { const b = Buffer.alloc(8); b.writeDoubleLE(value); this.tag(field, 1); this.bytes(b); }
  finish(): Buffer { return Buffer.concat(this.chunks, this.length); }
}

type Attr = [string, OpsValue];
interface Span { spanId: string; parentSpanId?: string; name: string; startMs: number; endMs: number; error?: string; attributes: Attr[]; scope?: "internal" }

function attribute(w: Writer, field: number, [key, value]: Attr) {
  w.message(field, (kv) => {
    kv.string(1, key);
    kv.message(2, (any) => {
      if (typeof value === "string") any.string(1, value);
      else if (typeof value === "boolean") { any.tag(2, 0); any.varint(value ? 1 : 0); }
      else if (Number.isSafeInteger(value) && value >= 0) { any.tag(3, 0); any.varint(value); }
      else any.double(4, value);
    });
  });
}

const nanos = (ms: number) => BigInt(Math.max(0, Math.round(ms * 1000))) * BigInt(1000);

function writeSpan(w: Writer, traceId: string, s: Span) {
  w.message(2, (span) => {
    span.delimited(1, Buffer.from(traceId, "hex"));
    span.delimited(2, Buffer.from(s.spanId, "hex"));
    if (s.parentSpanId) span.delimited(4, Buffer.from(s.parentSpanId, "hex"));
    span.string(5, s.name);
    span.tag(6, 0); span.varint(1); // SPAN_KIND_INTERNAL
    span.fixed64(7, nanos(s.startMs));
    span.fixed64(8, nanos(Math.max(s.startMs, s.endMs)));
    for (const a of s.attributes) attribute(span, 9, a);
    span.message(15, (status) => {
      if (s.error) status.string(2, s.error);
      status.tag(3, 0); status.varint(s.scope === "internal" ? 0 : s.error ? 2 : 1); // UNSET / ERROR / OK
    });
  });
}

/** Encodes one operation's spans as an OTLP ExportTraceServiceRequest. */
export function encodeTrace(traceId: string, spans: Span[], tags: string[]): Buffer {
  const w = new Writer();
  w.message(1, (rs) => {
    rs.message(1, (resource) => {
      for (const a of [["service.name", WORKFLOW], ["neatlogs.workflow_name", WORKFLOW], ["neatlogs.tags", tags.join(",")],
        ["telemetry.sdk.name", "opentelemetry"], ["telemetry.sdk.language", "nodejs"]] as Attr[]) attribute(resource, 1, a);
    });
    rs.message(2, (ss) => {
      ss.message(1, (scope) => { scope.string(1, SCOPE.name); scope.string(2, SCOPE.version); });
      for (const s of spans) if (s.scope !== "internal") writeSpan(ss, traceId, s);
    });
    rs.message(2, (ss) => {
      ss.message(1, (scope) => scope.string(1, "neatlogs.internal"));
      for (const s of spans) if (s.scope === "internal") writeSpan(ss, traceId, s);
    });
  });
  return w.finish();
}

// --- Operation events -> spans ---

const hex = (bytes: number) => randomBytes(bytes).toString("hex");
const str = (v: OpsValue | undefined) => (v === undefined ? undefined : String(v));
const num = (v: OpsValue | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** Builds the spans for one finished operation. Pure apart from random ids, so it is tested directly. */
export function buildTrace(events: OpsEvent[], tags: string[]): { traceId: string; spans: Span[] } | undefined {
  const closing = events.find((e) => e.name === "api_request");
  if (!closing) return undefined;
  const traceId = hex(16);
  const rootId = hex(8);
  const f = closing.fields;
  const rootEnd = closing.at;
  const rootStart = rootEnd - (num(f.durationMs) ?? 0);
  const common: Attr[] = [["neatlogs.session.id", closing.operationId], ["neatlogs.tags", tags.join(",")]];
  const failed = f.outcome !== "success" && f.outcome !== "no_content"; // api_request outcomes (schema OUTCOMES)
  const spans: Span[] = [{
    spanId: rootId, name: `${WORKFLOW}.${str(f.route) ?? "unknown"}`, startMs: rootStart, endMs: rootEnd,
    error: failed ? str(f.code) ?? str(f.outcome) : undefined,
    attributes: [
      ["neatlogs.span.kind", "WORKFLOW"], ["neatlogs.workflow.name", WORKFLOW], ["neatlogs.workflow_name", WORKFLOW], ...common,
      ["ticketstub.operation_id", closing.operationId], ["ticketstub.environment", closing.environment], ["ticketstub.mode", closing.mode],
      ...Object.entries(f).map(([k, v]) => [`ticketstub.${k}`, v] as Attr),
      ...(failed && (str(f.code) ?? str(f.outcome)) ? [["neatlogs.error.message", str(f.code) ?? str(f.outcome)!] as Attr] : []),
    ],
  }];
  for (const e of events) {
    if (e.operationId !== closing.operationId || e === closing) continue;
    const g = e.fields;
    const end = e.at;
    const start = end - (num(g.durationMs) ?? 0);
    const base = { spanId: hex(8), parentSpanId: rootId, startMs: Math.max(rootStart, start), endMs: end };
    if (e.name === "provider_attempt") {
      const err = g.outcome !== "ok" ? str(g.code) ?? str(g.outcome) : undefined;
      const attrs: Attr[] = [
        ["neatlogs.span.kind", "LLM"], ...common,
        ["neatlogs.llm.model_name", str(g.returnedModel) ?? str(g.model) ?? "unknown"],
        ["neatlogs.llm.provider", str(g.upstreamProvider) ?? str(g.provider) ?? "unknown"],
        ...Object.entries(g).map(([k, v]) => [`ticketstub.${k}`, v] as Attr),
      ];
      if (num(g.inputTokens) !== undefined) attrs.push(["neatlogs.llm.token_count.prompt", num(g.inputTokens)!]);
      if (num(g.outputTokens) !== undefined) attrs.push(["neatlogs.llm.token_count.completion", num(g.outputTokens)!]);
      if (num(g.totalTokens) !== undefined) attrs.push(["neatlogs.llm.token_count.total", num(g.totalTokens)!]);
      // Only a cost the provider itself reported; an unreported cost stays absent rather than becoming zero.
      if (g.costSource === "provider_reported" && num(g.costUsd) !== undefined) attrs.push(["neatlogs.llm.cost_usd", num(g.costUsd)!]);
      if (err) attrs.push(["neatlogs.error.message", err]);
      spans.push({ ...base, name: `${str(g.capability) ?? "ai"}.${str(g.phase) ?? "generate"}`, error: err, attributes: attrs });
    } else if (e.name === "agent_step") {
      const tool = `agent.${str(g.step) ?? "step"}`;
      const err = ["failed", "rejected", "invalid_plan"].includes(String(g.outcome)) ? str(g.code) ?? str(g.outcome) : undefined;
      spans.push({ ...base, name: tool, error: err, attributes: [
        ["neatlogs.span.kind", "TOOL"], ["neatlogs.tool.name", tool], ...common,
        ...Object.entries(g).map(([k, v]) => [`ticketstub.${k}`, v] as Attr),
        ...(err ? [["neatlogs.error.message", err] as Attr] : []),
      ] });
    } else if (e.name === "source_fetch" || e.name === "source_parse") {
      const tool = e.name === "source_fetch" ? `source.${str(g.source) ?? "unknown"}` : `parse.${str(g.parser) ?? "none"}`;
      // A source that simply had nothing (no_match, no_data, not_found) or was skipped is not a failure.
      const err = e.name === "source_fetch" && !["ok", "skipped", "pending", "no_match", "no_data", "not_found"].includes(String(g.outcome)) ? str(g.outcome) : undefined;
      spans.push({ ...base, name: tool, error: err, attributes: [
        ["neatlogs.span.kind", "TOOL"], ["neatlogs.tool.name", tool], ...common,
        ...Object.entries(g).map(([k, v]) => [`ticketstub.${k}`, v] as Attr),
      ] });
    }
  }
  // Completion marker, as the SDK emits, so the receiver can finalize the trace without waiting for a timeout.
  spans.push({ spanId: hex(8), parentSpanId: rootId, name: "neatlogs.trace.complete", startMs: rootEnd, endMs: rootEnd, scope: "internal",
    attributes: [["neatlogs.trace.complete", true], ["neatlogs.internal", true], ["neatlogs.span.kind", "Neatlogs.INTERNAL"], ...common] });
  return { traceId, spans };
}

// --- The sink ---

const stats: NeatlogsStats = { traces: 0, accepted: 0, rejectedSpans: 0, failed: 0, dropped: 0 };

// One line per kind of outcome per process, so the host log shows whether export works without flooding it.
// Lines carry only a status code or error class: never the key, a trace body or a response body.
const noted = new Set<string>();
export function noteOnce(kind: string, line: string, level: "info" | "warn" = "warn"): void {
  if (noted.has(kind)) return;
  noted.add(kind);
  (level === "info" ? console.info : console.warn)(`[ops] neatlogs: ${line}`);
}
export const resetNeatlogsNotes = (): void => noted.clear();
export const neatlogsStats = (): NeatlogsStats => ({ ...stats });
export function resetNeatlogsStats(): void { stats.traces = stats.accepted = stats.rejectedSpans = stats.failed = stats.dropped = 0; }

function assertNoDuplicateJsonKeys(text: string) {
  let offset = 0;
  const whitespace = () => {
    while (offset < text.length && /\s/.test(text[offset])) offset += 1;
  };
  const string = () => {
    const start = offset;
    if (text[offset++] !== '"') throw new Error("Malformed JSON");
    while (offset < text.length) {
      const character = text[offset++];
      if (character === '"') return JSON.parse(text.slice(start, offset));
      if (character === '\\') {
        if (offset >= text.length) throw new Error("Malformed JSON");
        offset += 1;
      }
    }
    throw new Error("Malformed JSON");
  };
  const value = (depth: number): void => {
    if (depth > 64) throw new Error("Malformed JSON");
    whitespace();
    const character = text[offset];
    if (character === '"') {
      string();
      return;
    }
    if (character === '{') {
      offset += 1;
      whitespace();
      const keys = new Set<string>();
      if (text[offset] === '}') { offset += 1; return; }
      for (;;) {
        whitespace();
        const key = string();
        if (keys.has(key)) throw new Error("Malformed JSON");
        keys.add(key);
        whitespace();
        if (text[offset++] !== ':') throw new Error("Malformed JSON");
        value(depth + 1);
        whitespace();
        const delimiter = text[offset++];
        if (delimiter === '}') return;
        if (delimiter !== ',') throw new Error("Malformed JSON");
      }
    }
    if (character === '[') {
      offset += 1;
      whitespace();
      if (text[offset] === ']') { offset += 1; return; }
      for (;;) {
        value(depth + 1);
        whitespace();
        const delimiter = text[offset++];
        if (delimiter === ']') return;
        if (delimiter !== ',') throw new Error("Malformed JSON");
      }
    }
    const scalar = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(offset));
    if (!scalar) throw new Error("Malformed JSON");
    offset += scalar[0].length;
  };
  value(0);
  whitespace();
  if (offset !== text.length) throw new Error("Malformed JSON");
}


// Check the decimal token itself: conversion to Number can round a fraction to an integer.
function exactSafeCount(source: string): boolean {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(source);
  if (!match) return false;
  const digits = (match[2] + (match[3] ?? "")).replace(/^0+/, "");
  if (!digits) return true;
  if (match[1]) return false;
  let end = digits.length;
  while (digits[end - 1] === "0") end--;
  const significant = digits.slice(0, end);
  const scale = Number(match[4] ?? 0) - (match[3]?.length ?? 0) + digits.length - significant.length;
  if (!Number.isSafeInteger(scale) || scale < 0 || significant.length + scale > 16) return false;
  return BigInt(significant + "0".repeat(scale)) <= BigInt(Number.MAX_SAFE_INTEGER);
}

/** Reads rejected spans from an OTLP protobuf/JSON response; an empty body is full success per the OTLP spec. */
export function rejectedSpans(body: Uint8Array, contentType: string): number {
  if (body.length === 0) return 0;
  const mediaType = contentType.split(";", 1)[0].trim().toLowerCase();
  if (mediaType === "application/json") {
    try {
      if (!isUtf8(body)) return -1;
      const text = Buffer.from(body).toString("utf8");
      assertNoDuplicateJsonKeys(text);
      const invalidCount = Symbol("invalid count");
      // Node exposes the original primitive token to the reviver before its precision is lost.
      const p: unknown = JSON.parse(text, (key: string, value: unknown, context?: { source?: string }) =>
        (key === "rejectedSpans" || key === "rejected_spans") && typeof value === "number" &&
        !exactSafeCount(context?.source ?? "") ? invalidCount : value);
      const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
      if (!object(p)) return -1;
      if ("partialSuccess" in p && "partial_success" in p) return -1;
      const partial = "partialSuccess" in p ? p.partialSuccess : p.partial_success;
      if (partial == null) return 0;
      if (!object(partial) || ("rejectedSpans" in partial && "rejected_spans" in partial)) return -1;
      if ("errorMessage" in partial && "error_message" in partial) return -1;
      const message = "errorMessage" in partial ? partial.errorMessage : partial.error_message;
      if (message != null && (typeof message !== "string" || !message.isWellFormed())) return -1;
      const count = "rejectedSpans" in partial ? partial.rejectedSpans : partial.rejected_spans;
      if (count == null) return 0;
      if (typeof count !== "number" && (typeof count !== "string" || !exactSafeCount(count))) return -1;
      const n = Number(count);
      return Number.isSafeInteger(n) && n >= 0 ? n : -1;
    } catch { return -1; }
  }
  if (mediaType !== "application/x-protobuf") return -1;
  // Each partial_success fragment merges into the same response. Check scalar
  // fields across fragments so a later value cannot hide an earlier one.
  let rejected: number | undefined;
  const readFields = (buf: Uint8Array, partial: boolean): boolean => {
    let i = 0;
    const varint = () => {
      let value = BigInt(0);
      for (let shift = 0; i < buf.length && shift <= 63; shift += 7) {
        const byte = buf[i++];
        if (shift === 63 && byte > 1) return undefined;
        value |= BigInt(byte & 0x7f) << BigInt(shift);
        if (!(byte & 0x80)) return value;
      }
      return undefined;
    };
    while (i < buf.length) {
      const key = varint();
      if (key === undefined || key < 8 || key > 0xffffffff) return false;
      const field = Math.floor(Number(key) / 8), wire = Number(key) % 8;
      if (field === 1 && wire !== (partial ? 0 : 2)) return false;
      if (partial && field === 2 && wire !== 2) return false;

      if (wire === 0) {
        const value = varint();
        if (value === undefined) return false;
        if (partial && field === 1) {
          if (value > Number.MAX_SAFE_INTEGER) return false;
          if (rejected !== undefined && rejected !== Number(value)) return false;
          rejected = Number(value);
        }
      } else if (wire === 1 || wire === 5) {
        const width = wire === 1 ? 8 : 4;
        if (buf.length - i < width) return false;
        i += width;
      } else if (wire === 2) {
        const length = varint();
        if (length === undefined || length > buf.length - i) return false;
        const bytes = buf.subarray(i, i + Number(length));
        i += Number(length);
        if (!partial && field === 1) {
          if (!readFields(bytes, true)) return false;
        } else if (partial && field === 2) {
          if (!isUtf8(bytes)) return false;
        }
      } else return false;
    }
    return true;
  };
  return readFields(body, false) ? rejected ?? 0 : -1;
}

export interface NeatlogsSinkOptions { config: NeatlogsConfig; fetchImpl?: typeof fetch; onSent?: (r: { traceId: string; status: number; rejectedSpans: number }) => void }

/** A sink that groups each operation's events and exports the operation as one trace when it closes. */
export function neatlogsSink({ config, fetchImpl, onSent }: NeatlogsSinkOptions) {
  const pending = new Map<string, { events: OpsEvent[]; first: number }>();
  let inFlight = 0;
  const prune = (now: number) => {
    for (const [id, p] of pending) if (now - p.first > PENDING_TTL_MS) { pending.delete(id); stats.dropped++; }
    while (pending.size > MAX_PENDING_OPERATIONS) { const oldest = pending.keys().next().value!; pending.delete(oldest); stats.dropped++; }
  };
  async function send(events: OpsEvent[]) {
    const built = buildTrace(events, config.tags);
    if (!built) return;
    const body = encodeTrace(built.traceId, built.spans, config.tags);
    if (body.length > MAX_BODY_BYTES || inFlight >= MAX_IN_FLIGHT) { stats.dropped++; return; }
    stats.traces++;
    inFlight++;
    try {
      const res = await (fetchImpl ?? fetch)(`${config.endpoint}/v1/traces`, {
        method: "POST", body: new Uint8Array(body), redirect: "error", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { "content-type": "application/x-protobuf", "x-api-key": config.apiKey },
      });
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!res.ok) {
        stats.failed++;
        noteOnce(`http_${res.status}`, `export failed: HTTP ${res.status}${res.status === 401 || res.status === 403 ? " (check NEATLOGS_INGEST_KEY is the project key for this region)" : ""}`);
        onSent?.({ traceId: built.traceId, status: res.status, rejectedSpans: -1 });
        return;
      }
      const rejected = rejectedSpans(bytes, res.headers.get("content-type") ?? "");
      if (rejected === 0) { stats.accepted++; noteOnce("accepted", `export accepted (HTTP ${res.status})`, "info"); }
      else if (rejected > 0) { stats.rejectedSpans += rejected; noteOnce("rejected_spans", `receiver rejected ${rejected} span(s)`); }
      else { stats.failed++; noteOnce("unreadable", "export response unreadable; acceptance unknown"); }
      onSent?.({ traceId: built.traceId, status: res.status, rejectedSpans: rejected });
    } catch (e) {
      stats.failed++;
      const kind = e instanceof Error ? e.name : "unknown";
      noteOnce(`error_${kind}`, `export failed: ${kind === "TimeoutError" ? "timed out" : `network error (${kind})`}`);
    } finally {
      inFlight--;
    }
  }
  return {
    name: "neatlogs",
    pendingOperations: () => pending.size,
    write(event: OpsEvent): void | Promise<void> {
      const now = Date.now();
      const p = pending.get(event.operationId) ?? { events: [], first: now };
      // The closing event is always kept, so a busy operation is truncated, never lost.
      if (event.name !== "api_request" && p.events.length >= MAX_EVENTS_PER_OPERATION) { stats.dropped++; return; }
      p.events.push(event);
      pending.set(event.operationId, p);
      prune(now);
      if (event.name !== "api_request") return;
      if (!pending.has(event.operationId)) return; // pruned as the oldest open operation
      pending.delete(event.operationId);
      return send(p.events);
    },
  };
}
