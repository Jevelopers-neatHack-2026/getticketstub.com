import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync, existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

// Operational measurement, exercised through the real route handlers and provider transport, fully offline:
// fetch is replaced in every test, and the in-memory collector stands in for the configured sink.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      const file = fileURLToPath(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url));
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    if (specifier.startsWith(".") && context.parentURL) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts")) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    };
    return nextLoad(url, context);
  },
});

// A throwaway database, so art quotas and product events never touch ./data.
const scratch = mkdtempSync(join(tmpdir(), "ticketstub-ops-"));
process.env.TICKETSTUB_DB = join(scratch, "ops.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
delete process.env.TICKETSTUB_OPS_TELEMETRY;

const { OPS_SCHEMA, OPS_SPEC, sanitizeOpsEvent, sanitizeOpsFields, outcomeOf } = await import("../src/server/observability/schema.ts");
const { EVENT_SPEC } = await import("../src/server/events.ts");
const { memoryCollector, setOpsSink, activeSink, logSink } = await import("../src/server/observability/sink.ts");
const { observeRoute, opsStats, resetOpsStats, annotate, providerObserver, sourceTimer } = await import("../src/server/observability/measure.ts");
const { HttpError } = await import("../src/server/http.ts");
const agent = await import("../src/app/api/agent/route.ts");
const art = await import("../src/app/api/art/route.ts");
const research = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
setTransport((url, init) => globalThis.fetch(url.href, { ...init, redirect: "manual" })); // offline: page fetches go through the per-test fetch stub

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };
let sink;
beforeEach(() => { sink = memoryCollector(); setOpsSink(sink); resetOpsStats(); });
afterEach(() => { globalThis.fetch = originalFetch; process.env = { ...originalEnv }; setOpsSink(undefined); });

const SEED = "SEEDSECRET7f3a";
const response = (body, status = 200) => Response.json(body, { status });
const event = { type: "concert", title: `Private Title ${SEED}`, facts: [{ id: "x", label: `note ${SEED}`, value: SEED, source: "me", provenance: "live", confidence: 1 }] };
const req = (body, { signal, headers = {} } = {}) => new Request("http://localhost/api", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body), signal });
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aY1cAAAAASUVORK5CYII=";
const textResponse = (text = "Confirmed.", extra = {}) => ({ model: "anthropic/test-model", provider: "Anthropic", choices: [{ finish_reason: "stop", message: { content: text } }], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15, cost: 0.001 }, ...extra });
function configure(capability = "agent", model = "anthropic/test-model") {
  process.env.TICKETSTUB_RUNTIME_MODE = "live";
  const prefix = `TICKETSTUB_${capability.toUpperCase()}`;
  process.env[`${prefix}_PROVIDER`] = "openrouter";
  process.env[`${prefix}_MODEL`] = model;
  process.env[`${prefix}_OPENROUTER_API_KEY`] = "offline-test-placeholder";
  delete process.env.ANTHROPIC_API_KEY; delete process.env.OPENAI_API_KEY; delete process.env.OPEN_METEO_API_KEY;
}
const isoDay = (offsetDays) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
const named = (name) => sink.events.filter((e) => e.name === name);
const only = (name) => { const list = named(name); assert.equal(list.length, 1, `${name} count`); return list[0]; };
const assertClean = (...extra) => {
  const all = JSON.stringify(sink.events);
  for (const bad of [SEED, "offline-test-placeholder", "example.com", "Bearer", "http:", "https:", ...extra]) assert.ok(!all.includes(bad), `telemetry leaked ${bad}`);
};

// ---------------------------------------------------------------------------------------------
// Schema and sanitizer
// ---------------------------------------------------------------------------------------------

test("schema refuses unknown names, unknown fields and values that do not fit", () => {
  assert.equal(sanitizeOpsEvent({ name: "prompt_logged", operationId: "op_AAAAAAAAAAAAAAAA", environment: "test", mode: "demo" }), null);
  assert.equal(sanitizeOpsEvent({ name: "api_request", operationId: "req_from_a_client_header", environment: "test", mode: "demo" }), null);
  const built = sanitizeOpsEvent({ name: "api_request", operationId: "op_AAAAAAAAAAAAAAAA", environment: "staging", mode: "live", fields: {
    route: "research", status: 200, durationMs: 12.6, outcome: "success",
    prompt: "tell me", url: "https://example.com", route2: "x", status2: 1, operation: "drop_tables", code: "Bad Code",
  } });
  assert.equal(built.event.schema, OPS_SCHEMA);
  assert.equal(built.event.environment, "unspecified");
  assert.deepEqual(built.event.fields, { route: "research", status: 200, durationMs: 13, outcome: "success" });
  assert.equal(built.dropped, 6);
});

test("dangerous strings never pass as models, providers or codes", () => {
  const dangerous = [
    "sk-or-v1-0123456789abcdef", "Bearer abc", "anthropic/model?key=1", "https://evil.example/model", "//evil", "user@example.com",
    "openai/" + "a".repeat(40), "model token=abc", "api_key_model", "secret-model", "openai/gpt%2Fx", "a#b",
  ];
  for (const v of dangerous) {
    const { fields } = sanitizeOpsFields("provider_attempt", { model: v, returnedModel: v, upstreamProvider: v, code: v });
    assert.deepEqual(fields, {}, v);
  }
  for (const code of ["sk_live_abcdef", "secret_value", "a".repeat(30)]) assert.deepEqual(sanitizeOpsFields("api_request", { code }).fields, {}, code);
  const ok = sanitizeOpsFields("provider_attempt", { model: "anthropic/claude-3-5-sonnet-20241022", upstreamProvider: "Google AI Studio", code: "provider_rate_limited", costUsd: 0.0021, inputTokens: 12 });
  assert.equal(ok.dropped, 0);
  for (const [field, v] of [["costUsd", -1], ["costUsd", Infinity], ["inputTokens", 1.5], ["durationMs", -4], ["upstreamStatus", 99], ["upstreamStatus", 700]]) {
    assert.deepEqual(sanitizeOpsFields("provider_attempt", { [field]: v }).fields, {}, `${field}=${v}`);
  }
});

test("outcome words follow the final status, and an abort wins", () => {
  assert.deepEqual([200, 204, 400, 403, 422, 429, 502, 503, 504, 500].map((s) => outcomeOf(s, false)),
    ["success", "no_content", "invalid_input", "forbidden", "rejected", "rate_limited", "upstream_error", "upstream_error", "upstream_error", "server_error"]);
  assert.equal(outcomeOf(200, true), "aborted");
});

// ---------------------------------------------------------------------------------------------
// Configuration: off by default
// ---------------------------------------------------------------------------------------------

test("collection is off unless TICKETSTUB_OPS_TELEMETRY=log; off changes nothing about responses", async () => {
  setOpsSink(undefined);
  for (const v of [undefined, "", "off", "on", "true", "memory", "https://collector.example", "log off", "no log", "don't log", "off;log", "log,off", "neatlogs disabled", "logging"]) {
    if (v === undefined) delete process.env.TICKETSTUB_OPS_TELEMETRY; else process.env.TICKETSTUB_OPS_TELEMETRY = v;
    assert.equal(activeSink(), undefined, String(v));
  }
  process.env.TICKETSTUB_OPS_TELEMETRY = " LOG ";
  assert.equal(activeSink(), logSink);
  delete process.env.TICKETSTUB_OPS_TELEMETRY;
  delete process.env.TICKETSTUB_RUNTIME_MODE;
  globalThis.fetch = () => assert.fail("demo attempted network");
  const res = await agent.POST(req({ event, message: "Hello?" }));
  assert.equal(res.status, 204); assert.equal(res.headers.get("x-ticketstub-operation"), null);
  assert.equal(opsStats().emitted, 0);
});

test("the log sink writes one sanitized JSON line per event and nothing private", async () => {
  setOpsSink(undefined);
  process.env.TICKETSTUB_OPS_TELEMETRY = "log";
  process.env.TICKETSTUB_OPS_ENVIRONMENT = "preview";
  configure();
  globalThis.fetch = async () => response(textResponse());
  const lines = [];
  const write = process.stdout.write;
  process.stdout.write = (chunk, ...rest) => { if (String(chunk).includes(OPS_SCHEMA)) { lines.push(String(chunk)); return true; } return write.call(process.stdout, chunk, ...rest); };
  try { assert.equal((await agent.POST(req({ event, message: `Hi ${SEED}` }))).status, 200); }
  finally { process.stdout.write = write; }
  assert.equal(lines.length, 2);
  const parsed = lines.map((l) => { assert.ok(l.endsWith("\n")); return JSON.parse(l); });
  assert.deepEqual(parsed.map((e) => e.name), ["provider_attempt", "api_request"]);
  assert.ok(parsed.every((e) => e.environment === "preview" && e.mode === "live" && e.schema === OPS_SCHEMA));
  assert.ok(!lines.join("").includes(SEED));
});

// ---------------------------------------------------------------------------------------------
// Agent route
// ---------------------------------------------------------------------------------------------

test("agent demo keeps its 204 and is measured as a rules fallback in demo mode", async () => {
  delete process.env.TICKETSTUB_RUNTIME_MODE;
  globalThis.fetch = () => assert.fail("demo attempted network");
  const res = await agent.POST(req({ event, message: "Hello?" }));
  assert.equal(res.status, 204); assert.equal(await res.text(), "");
  const e = only("api_request");
  assert.equal(e.mode, "demo");
  assert.deepEqual({ ...e.fields, durationMs: 0 }, { operation: "agent_reply", dependency: "demo", fallback: "rules", route: "agent", status: 204, outcome: "no_content", durationMs: 0, aborted: false, attempts: 0, clientCorrelation: false });
  assert.equal(res.headers.get("x-ticketstub-operation"), e.operationId);
});

test("agent tolerates a facts value that is not a list", async () => {
  configure();
  globalThis.fetch = async () => response(textResponse());
  for (const facts of ["text", null, { a: 1 }, [null, 1]]) {
    const res = await agent.POST(req({ event: { type: "concert", title: "Odd", facts }, message: "Hello?" }));
    assert.equal(res.status, 200, JSON.stringify(facts));
  }
});

test("agent live success: one provider attempt with reported usage and cost, tied to one server-made operation", async () => {
  configure();
  globalThis.fetch = async () => response(textResponse());
  const res = await agent.POST(req({ event, message: `Hello ${SEED}` }, { headers: { "x-request-id": "req_clientChosenId123" } }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.reply, "Confirmed."); assert.equal(body.providerMetadata.usage.costUsd, 0.001); // existing contract kept
  assert.ok(!JSON.stringify(body).includes("op_") && !JSON.stringify(body).includes("att_"), "no telemetry in the body");
  const a = only("provider_attempt"); const r = only("api_request");
  assert.equal(a.operationId, r.operationId);
  assert.match(r.operationId, /^op_[A-Za-z0-9_-]{16}$/); assert.match(a.fields.attemptId, /^att_/);
  assert.notEqual(r.operationId, "req_clientChosenId123");
  assert.ok(!JSON.stringify(sink.events).includes("clientChosenId"), "client correlation value is never kept");
  assert.equal(r.fields.clientCorrelation, true);
  assert.equal(res.headers.get("x-ticketstub-operation"), r.operationId);
  assert.deepEqual({ ...a.fields, attemptId: "", durationMs: 0 }, {
    attemptId: "", attempt: 1, capability: "agent", provider: "openrouter", phase: "generate", model: "anthropic/test-model",
    returnedModel: "anthropic/test-model", upstreamProvider: "Anthropic", outcome: "ok", durationMs: 0,
    inputTokens: 12, outputTokens: 3, totalTokens: 15, costUsd: 0.001, costSource: "provider_reported", usageReported: true,
  });
  assert.equal(r.fields.outcome, "success"); assert.equal(r.fields.dependency, "provider"); assert.equal(r.fields.attempts, 1);
  assertClean();
});

test("missing usage and cost stay unknown, never estimated", async () => {
  process.env.TICKETSTUB_RUNTIME_MODE = "live";
  delete process.env.TICKETSTUB_AGENT_PROVIDER;
  process.env.ANTHROPIC_API_KEY = "offline-direct-key";
  globalThis.fetch = async () => response({ content: [{ type: "text", text: "Direct reply" }] });
  assert.equal((await agent.POST(req({ event, message: "Hi" }))).status, 200);
  const a = only("provider_attempt");
  assert.equal(a.fields.provider, "anthropic"); assert.equal(a.fields.model, "claude-sonnet-5-5");
  assert.equal(a.fields.costSource, "unknown"); assert.equal(a.fields.usageReported, false);
  for (const k of ["costUsd", "inputTokens", "outputTokens", "totalTokens", "returnedModel"]) assert.ok(!(k in a.fields), k);
  assertClean("offline-direct-key");
});

test("missing OpenRouter key is a configuration failure with no upstream attempt", async () => {
  configure(); process.env.TICKETSTUB_AGENT_OPENROUTER_API_KEY = "";
  globalThis.fetch = () => assert.fail("missing key attempted network");
  const res = await agent.POST(req({ event, message: "Hi" }));
  assert.equal(res.status, 503);
  assert.equal(named("provider_attempt").length, 0);
  const r = only("api_request");
  assert.equal(r.fields.code, "missing_provider_key"); assert.equal(r.fields.attempts, 0); assert.equal(r.fields.outcome, "upstream_error");
});

test("invalid input is measured without reading the body into telemetry", async () => {
  configure();
  globalThis.fetch = () => assert.fail("invalid input attempted network");
  assert.equal((await agent.POST(req(`{"message":"${SEED}`))).status, 400);
  assert.equal((await agent.POST(req({ message: SEED }))).status, 400);
  assert.deepEqual(named("api_request").map((e) => [e.fields.outcome, e.fields.code]), [["invalid_input", "bad_request"], ["invalid_input", "bad_request"]]);
  assertClean();
});

for (const [status, code, outcome] of [[429, "provider_rate_limited", "rate_limited"], [401, "provider_authentication_failed", "upstream_error"], [503, "provider_unavailable", "upstream_error"]]) {
  test(`upstream ${status} is one failed attempt with the upstream status and a safe code`, async () => {
    configure();
    globalThis.fetch = async () => response({ error: { message: `upstream body ${SEED}` } }, status);
    const res = await agent.POST(req({ event, message: "Hi" }));
    assert.equal(res.status, status === 429 ? 429 : 502);
    const a = only("provider_attempt");
    assert.equal(a.fields.outcome, "error"); assert.equal(a.fields.code, code); assert.equal(a.fields.upstreamStatus, status);
    assert.equal(a.fields.costSource, "unknown");
    const r = only("api_request");
    assert.equal(r.fields.outcome, outcome); assert.equal(r.fields.code, code);
    assertClean();
  });
}

test("direct-provider failure keeps the 204 fallback and records why", async () => {
  process.env.TICKETSTUB_RUNTIME_MODE = "live";
  delete process.env.TICKETSTUB_AGENT_PROVIDER;
  process.env.ANTHROPIC_API_KEY = "offline-direct-key";
  globalThis.fetch = async () => response({}, 500);
  const res = await agent.POST(req({ event, message: "Hi" }));
  assert.equal(res.status, 204);
  const r = only("api_request");
  assert.equal(r.fields.fallback, "rules"); assert.equal(r.fields.code, "provider_unavailable"); assert.equal(r.fields.outcome, "no_content");
  assert.equal(only("provider_attempt").fields.upstreamStatus, 500);
});

test("a caller abort is a cancelled attempt and an aborted operation; the 504 envelope is unchanged", async () => {
  configure();
  const controller = new AbortController();
  globalThis.fetch = async (_url, init) => { controller.abort(); init.signal.throwIfAborted(); };
  const res = await agent.POST(req({ event, message: "Hi" }, { signal: controller.signal }));
  assert.equal(res.status, 504); assert.equal((await res.json()).error.code, "provider_request_cancelled");
  assert.equal(only("provider_attempt").fields.outcome, "cancelled");
  const r = only("api_request");
  assert.equal(r.fields.aborted, true); assert.equal(r.fields.outcome, "aborted");
});

test("a transport timeout is told apart from a caller abort", async () => {
  configure();
  const originalTimeout = AbortSignal.timeout;
  AbortSignal.timeout = () => AbortSignal.abort(new DOMException("timeout", "TimeoutError"));
  globalThis.fetch = async (_url, init) => { init.signal.throwIfAborted(); };
  try { assert.equal((await agent.POST(req({ event, message: "Hi" }))).status, 504); }
  finally { AbortSignal.timeout = originalTimeout; }
  assert.equal(only("provider_attempt").fields.outcome, "timeout");
  assert.equal(only("api_request").fields.aborted, false);
});

// ---------------------------------------------------------------------------------------------
// Art route
// ---------------------------------------------------------------------------------------------

test("art OpenRouter: model check and generation are separate attempts of one operation", async () => {
  configure("art", "openai/test-image");
  globalThis.fetch = async (url) => url.endsWith("/images/models")
    ? response({ data: [{ id: "openai/test-image", architecture: { output_modalities: ["image"] } }] })
    : response({ data: [{ b64_json: png, media_type: "image/png" }], usage: { cost: 0.04 } });
  const res = await art.POST(req({ event, vibe: `vibe ${SEED}` }));
  assert.equal(res.status, 200); assert.equal((await res.json()).provenance, "live");
  const attempts = named("provider_attempt");
  assert.deepEqual(attempts.map((a) => [a.fields.attempt, a.fields.phase, a.fields.outcome]), [[1, "model_check", "ok"], [2, "generate", "ok"]]);
  assert.equal(attempts[1].fields.costUsd, 0.04); assert.equal(attempts[0].fields.costSource, "unknown");
  const r = only("api_request");
  assert.equal(r.fields.attempts, 2); assert.equal(r.fields.dependency, "provider"); assert.equal(r.fields.quota, "ok");
  assert.ok(attempts.every((a) => a.operationId === r.operationId));
  assertClean(png.slice(0, 20));
});

test("art without a facts list still generates an image (no internal error)", async () => {
  configure("art", "openai/test-image");
  globalThis.fetch = async (url) => url.endsWith("/images/models")
    ? response({ data: [{ id: "openai/test-image", architecture: { output_modalities: ["image"] } }] })
    : response({ data: [{ b64_json: png, media_type: "image/png" }], usage: { cost: 0.04 } });
  for (const facts of [undefined, null, "not a list"]) {
    sink.clear();
    const res = await art.POST(req({ event: { type: "concert", title: "No facts", ...(facts === undefined ? {} : { facts }) } }));
    assert.equal(res.status, 200, String(facts));
    assert.equal((await res.json()).provenance, "live", String(facts));
    const r = only("api_request");
    assert.notEqual(r.fields.code, "internal", String(facts));
    assert.equal(r.fields.dependency, "provider", String(facts));
  }
});

test("malformed art event fields never crash the prompt build; a null body is a 400", async () => {
  configure("art", "openai/test-image");
  globalThis.fetch = async (url) => url.endsWith("/images/models")
    ? response({ data: [{ id: "openai/test-image", architecture: { output_modalities: ["image"] } }] })
    : response({ data: [{ b64_json: png, media_type: "image/png" }], usage: { cost: 0.04 } });
  const bad = [{ facts: [null] }, { facts: [1, "x", { id: 5 }] }, { dateISO: 20240101 }, { dateISO: {} }, { city: 5 }, { city: {} }, { venue: {} }, { type: { evil: 1 } }];
  for (const extra of bad) {
    sink.clear();
    const res = await art.POST(req({ event: { type: "concert", title: "Odd fields", facts: [], ...extra } }));
    assert.equal(res.status, 200, JSON.stringify(extra));
    assert.equal((await res.json()).provenance, "live", JSON.stringify(extra));
    assert.notEqual(only("api_request").fields.code, "internal", JSON.stringify(extra));
  }
  for (const body of ["null", "[]", '"text"', '{"event":"x"}']) {
    const res = await art.POST(req(body));
    assert.equal(res.status, 400, body);
  }
});

test("art in demo is a procedural fallback with no attempts", async () => {
  delete process.env.TICKETSTUB_RUNTIME_MODE;
  globalThis.fetch = () => assert.fail("demo attempted network");
  assert.equal((await (await art.POST(req({ event }))).json()).provenance, "simulated");
  const r = only("api_request");
  assert.deepEqual([r.fields.dependency, r.fields.fallback, r.fields.attempts, r.fields.outcome], ["procedural", "procedural", 0, "success"]);
});

test("unsupported image model: one failed model check, 422 kept", async () => {
  configure("art", "openai/text-only");
  globalThis.fetch = async () => response({ data: [] });
  assert.equal((await art.POST(req({ event, first: true, edition: "researched" }))).status, 422);
  const a = only("provider_attempt");
  assert.deepEqual([a.fields.phase, a.fields.outcome, a.fields.code], ["model_check", "error", "unsupported_image_model"]);
  assert.equal(only("api_request").fields.code, "unsupported_image_model");
});

// ---------------------------------------------------------------------------------------------
// Research route: sources, parses and enrichment
// ---------------------------------------------------------------------------------------------

test("research invalid JSON, search and demo-only rejection", async () => {
  delete process.env.TICKETSTUB_RUNTIME_MODE;
  globalThis.fetch = () => assert.fail("demo attempted network");
  assert.equal((await research.POST(req("{"))).status, 400);
  const search = await research.POST(req({ query: `pale hours ${SEED}` }));
  assert.equal(search.status, 200); assert.ok(search.headers.get("x-request-id"), "route() still tags responses");
  assert.equal((await research.POST(req({ url: `https://example.com/private?token=${SEED}` }))).status, 422);
  assert.deepEqual(named("api_request").map((e) => [e.fields.operation, e.fields.outcome, e.fields.code ?? "-", e.fields.results ?? "-"]), [
    ["unknown", "invalid_input", "bad_request", "-"],
    ["research_search", "success", "-", 1],
    ["research_link", "rejected", "demo_only", "-"],
  ]);
  assertClean();
});

test("research live page: fetch, schema.org parse, forecast weather and enrichment are all measured", async () => {
  configure("research");
  const page = `<script type="application/ld+json">{"@type":"MusicEvent","name":"Offline ${SEED}","startDate":"${isoDay(-10)}","location":{"name":"Hall","address":{"addressLocality":"Glasgow"}}}</script><p>Special guest Local Band.</p>`;
  globalThis.fetch = async (url) => {
    if (url.startsWith("https://example.com/")) return new Response(page);
    if (url.startsWith("https://geocoding-api.open-meteo.com/")) return response({ results: [{ latitude: 1, longitude: 2, name: "Glasgow" }] });
    if (url.startsWith("https://api.open-meteo.com/v1/forecast?")) return response({ daily: { temperature_2m_max: [5.4], precipitation_sum: [0] } });
    return response(textResponse(JSON.stringify([{ id: "opener", label: "Local Band", value: "Local Band", evidence: "Special guest Local Band.", confidence: 0.9 }])));
  };
  const res = await research.POST(req({ url: `https://example.com/event?ref=${SEED}` }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.facts.some((f) => f.id === "weather" && f.provenance === "live"));
  assert.deepEqual(named("source_fetch").map((e) => [e.fields.source, e.fields.outcome, e.fields.upstreamStatus]).sort(), [
    ["event_page", "ok", 200], ["weather_forecast", "ok", 200], ["weather_geocode", "ok", 200],
  ]);
  assert.deepEqual(only("source_parse").fields, { parser: "schema_org", outcome: "ok", facts: 2, date: true });
  assert.equal(only("provider_attempt").fields.capability, "research");
  const r = only("api_request");
  assert.deepEqual([r.fields.operation, r.fields.dependency, r.fields.fallback, r.fields.outcome, r.fields.facts], ["research_link", "page", "none", "success", body.facts.length]);
  assertClean("Glasgow", "Local Band");
});

test("research weather uses the Open-Meteo customer endpoints with the subscription key and never returns the key", async () => {
  configure("research"); process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic"; // no enrichment
  const KEY = `omkey${SEED}`;
  process.env.OPEN_METEO_API_KEY = ` ${KEY} `;
  const page = `<script type="application/ld+json">{"@type":"MusicEvent","name":"Gig","startDate":"${isoDay(-3)}","location":{"name":"Hall","address":{"addressLocality":"São Paulo"}}}</script>`;
  const calls = [];
  globalThis.fetch = async (url) => {
    if (url.startsWith("https://example.com/")) return new Response(page);
    calls.push(new URL(url));
    if (url.startsWith("https://customer-geocoding-api.open-meteo.com/v1/search?")) return response({ results: [{ latitude: -23.5, longitude: -46.6, name: "São Paulo" }] });
    if (url.startsWith("https://customer-api.open-meteo.com/v1/forecast?")) return response({ daily: { temperature_2m_max: [27.6], precipitation_sum: [3.2] } });
    return response({ error: true, reason: "unexpected host" }, 404);
  };
  const res = await research.POST(req({ url: "https://example.com/gig" }));
  assert.equal(res.status, 200);
  const raw = await res.text();
  assert.ok(!raw.includes(KEY) && !raw.includes("apikey"), "the response leaked the Open-Meteo key");
  const weather = JSON.parse(raw).facts.find((f) => f.id === "weather");
  assert.deepEqual([weather.label, weather.value, weather.source, weather.sourceUrl, weather.provenance],
    ["28°C · rain", "27.6°C max, 3.2 mm rain in São Paulo", "Open-Meteo.com · place: GeoNames", "https://open-meteo.com/", "live"]);
  assert.deepEqual(calls.map((u) => [u.host, u.pathname, u.searchParams.get("apikey")]), [
    ["customer-geocoding-api.open-meteo.com", "/v1/search", KEY],
    ["customer-api.open-meteo.com", "/v1/forecast", KEY],
  ]);
  assert.equal(calls[0].searchParams.get("name"), "São Paulo");
  assert.equal(calls[1].searchParams.get("daily"), "temperature_2m_max,precipitation_sum");
  assertClean(KEY, "apikey");
});

test("research weather outside the forecast window is pending without calling Open-Meteo, and never uses the archive", async () => {
  configure("research"); process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
  process.env.OPEN_METEO_API_KEY = "offline-test-placeholder";
  for (const [offset, value, outcome] of [[-94, "Past weather is not available this far back", "skipped"], [17, "Forecast opens 16 days before the date", "pending"]]) {
    sink.clear();
    const page = `<script type="application/ld+json">{"@type":"MusicEvent","name":"Gig","startDate":"${isoDay(offset)}","location":{"name":"Hall","address":{"addressLocality":"Oslo"}}}</script>`;
    globalThis.fetch = async (url) => {
      if (url.startsWith("https://example.com/")) return new Response(page);
      throw new Error(`unexpected fetch ${url}`);
    };
    const body = await (await research.POST(req({ url: "https://example.com/gig" }))).json();
    const weather = body.facts.filter((f) => f.id === "weather");
    assert.deepEqual(weather.map((f) => [f.provenance, f.value]), [["pending", value]]);
    assert.deepEqual(named("source_fetch").map((e) => [e.fields.source, e.fields.outcome]).sort(), [["event_page", "ok"], ["weather_forecast", outcome]]);
  }
  assertClean();
});

test("research weather for older dates inside the window asks the forecast API, and a rejected key is auth_failed", async () => {
  configure("research"); process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
  process.env.OPEN_METEO_API_KEY = "offline-test-placeholder";
  for (const offset of [-61, -91]) { // the old code sent these to the archive API, which API Standard does not include
    sink.clear();
    const hosts = [];
    globalThis.fetch = async (url) => {
      if (url.startsWith("https://example.com/")) return new Response(`<script type="application/ld+json">{"@type":"MusicEvent","name":"Gig","startDate":"${isoDay(offset)}","location":{"name":"Hall","address":{"addressLocality":"Oslo"}}}</script>`);
      hosts.push(new URL(url).host);
      if (url.includes("/v1/search?")) return response({ results: [{ latitude: 59.9, longitude: 10.7, name: "Oslo" }] });
      return response({ daily: { temperature_2m_max: [null], precipitation_sum: [null] } }); // what the API returns for days it no longer keeps
    };
    const body = await (await research.POST(req({ url: "https://example.com/gig" }))).json();
    assert.deepEqual(hosts, ["customer-geocoding-api.open-meteo.com", "customer-api.open-meteo.com"]);
    assert.deepEqual(body.facts.filter((f) => f.id === "weather").map((f) => [f.provenance, f.value]), [["pending", "Weather lookup unavailable"]]);
  }

  sink.clear();
  globalThis.fetch = async (url) => url.startsWith("https://example.com/")
    ? new Response(`<script type="application/ld+json">{"@type":"MusicEvent","name":"Gig","startDate":"${isoDay(-2)}","location":{"name":"Hall","address":{"addressLocality":"Oslo"}}}</script>`)
    : response({ error: true, reason: "API key invalid" }, 401);
  await research.POST(req({ url: "https://example.com/gig" }));
  assert.deepEqual(named("source_fetch").map((e) => [e.fields.source, e.fields.outcome, e.fields.upstreamStatus]).sort(), [["event_page", "ok", 200], ["weather_geocode", "auth_failed", 401]]);
  assertClean();
});

test("research page 404 and weather network failure stay graceful and are told apart", async () => {
  configure("research");
  globalThis.fetch = async () => new Response("gone", { status: 404 });
  assert.equal((await research.POST(req({ url: "https://example.com/missing" }))).status, 422);
  let fe = only("source_fetch");
  assert.deepEqual([fe.fields.source, fe.fields.outcome, fe.fields.upstreamStatus], ["event_page", "http_error", 404]);
  assert.equal(only("api_request").fields.code, "unreadable_link");

  sink.clear(); process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic"; delete process.env.ANTHROPIC_API_KEY; // no enrichment
  globalThis.fetch = async (url) => {
    if (url.startsWith("https://example.com/")) return new Response(`<script type="application/ld+json">{"@type":"Event","name":"X","startDate":"${isoDay(-1)}","location":{"name":"Hall","address":{"addressLocality":"Oslo"}}}</script>`);
    throw new TypeError(`fetch failed ${SEED}`);
  };
  const res = await research.POST(req({ url: "https://example.com/weatherless" }));
  assert.equal(res.status, 200);
  assert.ok((await res.json()).facts.some((f) => f.id === "weather" && f.provenance === "pending"));
  fe = named("source_fetch").find((e) => e.fields.source === "weather_geocode");
  assert.equal(fe.fields.outcome, "network_error");
  assert.equal(named("provider_attempt").length, 0);
  assertClean();
});

test("research page timeout is a timeout, and a parse with nothing usable is empty", async () => {
  configure("research");
  globalThis.fetch = async () => { throw new DOMException("t", "TimeoutError"); };
  assert.equal((await research.POST(req({ url: "https://example.com/slow" }))).status, 422);
  assert.equal(only("source_fetch").fields.outcome, "timeout");
  sink.clear();
  globalThis.fetch = async () => new Response("<p>no title</p>");
  assert.equal((await research.POST(req({ url: "https://example.com/blank" }))).status, 422);
  assert.deepEqual(only("source_parse").fields, { parser: "none", outcome: "empty", facts: 0, date: false });
});

test("Ticketmaster without a key is a skipped source and the slug fallback is labelled", async () => {
  configure("research");
  delete process.env.TICKETMASTER_API_KEY;
  globalThis.fetch = async (url) => url.includes("ticketmaster") ? new Response("blocked", { status: 403 }) : assert.fail(`unexpected ${url}`);
  const res = await research.POST(req({ url: "https://www.ticketmaster.com/the-pale-hours-glasgow/event/1A2B3C4D5E" }));
  assert.equal(res.status, 200);
  const fallback = await res.json();
  assert.equal(fallback.ticketmaster.status, "skipped");
  assert.deepEqual(named("source_fetch").map((e) => [e.fields.source, e.fields.outcome]), [["ticketmaster", "skipped"], ["event_page", "http_error"]]);
  const r = only("api_request");
  assert.deepEqual([r.fields.dependency, r.fields.fallback], ["ticketmaster", "slug"]);
  assertClean("ticketmaster.com", "1A2B3C4D5E", "pale");

  const { newStub } = await import("../src/customer/studio/fixtures.ts");
  const { applyCorrection, undoCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  const { toCreativeBrief } = await import("../src/customer/studio/creative/adapter.ts");
  const scope = { tenantId: "tenant", projectId: "project", correlationId: "correlation", actor: { actorId: "actor" }, now: () => "2026-01-01T00:00:00.000Z", newId: kind => kind };
  const initial = newStub(fallback, "blocked");
  const edited = applyCorrection(initial, { factId: "title", value: "Corrected title" });
  const restored = undoCorrection(edited, "title");
  assert.equal(restored.event.title, fallback.title);
  for (const stub of [edited, restored, initial]) {
    const { facts } = toCreativeBrief(stub, scope);
    for (const id of ["event_name", "title"]) {
      assert.ok(!facts.verified.some(f => f.fact_id === id));
      const row = facts.unresolved.find(f => f.fact_id === id);
      assert.deepEqual(row.provenance_refs, []);
      assert.equal(row.candidate_values, undefined);
    }
  }
});

test("research enrichment failure on a direct provider is a measured no_enrichment fallback", async () => {
  process.env.TICKETSTUB_RUNTIME_MODE = "live";
  delete process.env.TICKETSTUB_RESEARCH_PROVIDER;
  process.env.ANTHROPIC_API_KEY = "offline-direct-key";
  globalThis.fetch = async (url) => url.startsWith("https://example.com/")
    ? new Response('<script type="application/ld+json">{"@type":"MusicEvent","name":"Offline"}</script>')
    : response({}, 529);
  assert.equal((await research.POST(req({ url: "https://example.com/event" }))).status, 200);
  const r = only("api_request");
  assert.deepEqual([r.fields.fallback, r.fields.code, r.fields.outcome], ["no_enrichment", "provider_unavailable", "success"]);
  assert.equal(only("provider_attempt").fields.upstreamStatus, 529);
});

test("research OpenRouter malformed enrichment keeps its 502 envelope", async () => {
  configure("research");
  globalThis.fetch = async (url) => url.startsWith("https://example.com/")
    ? new Response('<script type="application/ld+json">{"@type":"MusicEvent","name":"Offline"}</script>')
    : response(textResponse("[null]"));
  const res = await research.POST(req({ url: "https://example.com/event" }));
  assert.equal(res.status, 502);
  // The transport call itself succeeded; it is the route that refused the output.
  assert.equal(only("provider_attempt").fields.outcome, "ok");
  assert.equal(only("api_request").fields.code, "invalid_provider_response");
});

// ---------------------------------------------------------------------------------------------
// Isolation: sink failures, hostile provider output, thrown handlers
// ---------------------------------------------------------------------------------------------

test("overlapping operations keep their own histories through cancellation and reverse completion", async () => {
  const deferred = () => { let release; const promise = new Promise((resolve) => { release = resolve; }); return { promise, release }; };
  const firstReady = deferred(); const secondReady = deferred();
  const firstContinue = deferred(); const secondContinue = deferred();
  const controller = new AbortController();
  const previousFetch = globalThis.fetch;
  globalThis.fetch = () => assert.fail("overlap test attempted network");
  const outside = () => {
    annotate({ operation: "agent_reply", prompt: SEED });
    sourceTimer("luma")("ok", 200);
    assert.equal(providerObserver(), undefined);
  };
  const attempt = (phase, ok, reason) => ({ capability: "research", provider: "openrouter", phase, model: "test/model", ok, reason, durationMs: 1, metadata: { returnedModel: `https://example.com/${SEED}` } });
  const first = observeRoute("research", async () => {
    annotate({ operation: "research_link", prompt: SEED });
    const finishSource = sourceTimer("event_page");
    firstReady.release();
    await firstContinue.promise;
    finishSource("timeout");
    providerObserver()(attempt("generate", false, "aborted"));
    annotate({ dependency: "page" });
    return new Response(null, { status: 504 });
  });
  const second = observeRoute("research", async () => {
    annotate({ operation: "research_search", prompt: SEED });
    const finishSource = sourceTimer("ticketmaster");
    providerObserver()(attempt("model_check", true));
    secondReady.release();
    await secondContinue.promise;
    finishSource("ok", 200);
    providerObserver()(attempt("generate", true));
    annotate({ dependency: "ticketmaster" });
    return new Response(null, { status: 200 });
  });
  let firstPending; let secondPending;
  try {
    outside();
    assert.equal(sink.events.length, 0);
    firstPending = first(req({ marker: SEED }, { signal: controller.signal, headers: { "x-request-id": SEED } }));
    await firstReady.promise;
    secondPending = second(req({ marker: SEED }));
    await secondReady.promise;
    const beforeOutside = sink.events.length;
    outside();
    assert.equal(sink.events.length, beforeOutside);
    controller.abort();
    secondContinue.release();
    const secondResponse = await secondPending;
    assert.equal(named("api_request").length, 1);
    firstContinue.release();
    const firstResponse = await firstPending;
    outside();

    const firstId = firstResponse.headers.get("x-ticketstub-operation");
    const secondId = secondResponse.headers.get("x-ticketstub-operation");
    assert.match(firstId, /^op_[A-Za-z0-9_-]{16}$/);
    assert.match(secondId, /^op_[A-Za-z0-9_-]{16}$/);
    assert.notEqual(firstId, secondId);
    assert.deepEqual(named("api_request").map((e) => e.operationId), [secondId, firstId]);
    assert.deepEqual([firstResponse.status, secondResponse.status], [504, 200]);
    const history = (id) => sink.events.filter((e) => e.operationId === id);
    const firstHistory = history(firstId); const secondHistory = history(secondId);
    assert.equal(sink.events.length, firstHistory.length + secondHistory.length);
    assert.deepEqual(firstHistory.map((e) => e.name), ["source_fetch", "provider_attempt", "api_request"]);
    assert.deepEqual(secondHistory.map((e) => e.name), ["provider_attempt", "source_fetch", "provider_attempt", "api_request"]);
    assert.deepEqual(firstHistory.slice(0, 2).map((e) => [e.fields.source ?? e.fields.phase, e.fields.outcome]), [["event_page", "timeout"], ["generate", "cancelled"]]);
    assert.deepEqual(secondHistory.slice(0, 3).map((e) => [e.fields.source ?? e.fields.phase, e.fields.outcome]), [["model_check", "ok"], ["ticketmaster", "ok"], ["generate", "ok"]]);
    assert.deepEqual(firstHistory.filter((e) => e.name === "provider_attempt").map((e) => e.fields.attempt), [1]);
    assert.deepEqual(secondHistory.filter((e) => e.name === "provider_attempt").map((e) => e.fields.attempt), [1, 2]);
    for (const [historyEvents, expected] of [[firstHistory, ["research_link", "page", 504, "aborted", true, 1, true]], [secondHistory, ["research_search", "ticketmaster", 200, "success", false, 2, false]]]) {
      const fields = historyEvents.at(-1).fields;
      assert.deepEqual([fields.operation, fields.dependency, fields.status, fields.outcome, fields.aborted, fields.attempts, fields.clientCorrelation], expected);
    }
    assertClean();
  } finally {
    firstContinue.release(); secondContinue.release();
    await Promise.allSettled([firstPending, secondPending].filter(Boolean));
    globalThis.fetch = previousFetch;
  }
});

test("a throwing or rejecting sink never changes a response", async () => {
  configure();
  globalThis.fetch = async () => response(textResponse());
  const warn = console.warn; const warnings = []; console.warn = (...a) => warnings.push(a.join(" "));
  try {
    setOpsSink({ name: "broken", write() { throw new Error(`sink down ${SEED}`); } });
    const a = await agent.POST(req({ event, message: "Hi" }));
    assert.equal(a.status, 200); assert.equal((await a.json()).reply, "Confirmed.");
    setOpsSink({ name: "async-broken", write: async () => { throw new Error("later"); } });
    const b = await agent.POST(req({ event, message: "Hi" }));
    assert.equal(b.status, 200);
    await new Promise((r) => setImmediate(r));
    assert.equal(opsStats().sinkErrors, 4);
  } finally { console.warn = warn; }
  assert.ok(warnings.every((w) => !w.includes(SEED)));
});

test("hostile provider metadata is dropped from telemetry field by field", async () => {
  configure();
  globalThis.fetch = async () => response(textResponse("ok", {
    model: "sk-or-v1-abcdefabcdefabcdefabcdefabcdef", provider: `https://evil.example/${SEED}`,
    usage: { prompt_tokens: -5, completion_tokens: 2.5, total_tokens: "15", cost: Number.MAX_VALUE },
  }));
  assert.equal((await agent.POST(req({ event, message: "Hi" }))).status, 200);
  const a = only("provider_attempt");
  for (const k of ["returnedModel", "upstreamProvider", "inputTokens", "outputTokens", "totalTokens", "costUsd"]) assert.ok(!(k in a.fields), k);
  assert.equal(a.fields.costSource, "provider_reported"); // the provider did send a cost; it was out of range, so it is not kept
  assertClean("evil", "sk-or");
});

test("a handler that throws is measured with its HTTP status and rethrown untouched", async () => {
  const boom = new HttpError(503, "storage_unavailable", "x");
  const wrapped = observeRoute("research", async () => { annotate({ operation: "research_link", prompt: SEED }); throw boom; });
  await assert.rejects(wrapped(req({})), (e) => e === boom);
  const r = only("api_request");
  assert.deepEqual([r.fields.status, r.fields.code, r.fields.outcome], [503, "storage_unavailable", "upstream_error"]);
  assert.ok(opsStats().droppedFields >= 1);
  assertClean();
  sink.clear();
  await assert.rejects(observeRoute("art", async () => { throw new Error(`raw ${SEED}`); })(req({})));
  assert.deepEqual([only("api_request").fields.status, only("api_request").fields.code], [500, "internal"]);
  assertClean();
});

test("luma source is allowed in EVENT_SPEC, OPS_SPEC, and research source_fetch telemetry (#142)", async () => {
  assert.ok(EVENT_SPEC.research_started.source.includes("luma"));
  assert.ok(OPS_SPEC.source_fetch.source.includes("luma"));
  const lumaOps = sanitizeOpsEvent({
    name: "source_fetch",
    operationId: "op_AAAAAAAAAAAAAAAA",
    environment: "test",
    mode: "live",
    fields: { source: "luma", outcome: "ok", upstreamStatus: 200, durationMs: 15 },
  });
  assert.equal(lumaOps?.dropped, 0);
  assert.equal(lumaOps?.event.fields.source, "luma");

  configure("research");
  process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
  delete process.env.ANTHROPIC_API_KEY;
  globalThis.fetch = async (url) => {
    if (String(url).startsWith("https://luma.com/")) {
      return new Response(readFileSync(new URL("../fixtures/research/luma/in-person.synthetic.html", import.meta.url), "utf8"));
    }
    return response({ results: [] });
  };
  const res = await research.POST(req({ url: "https://luma.com/synth-jam" }));
  assert.equal(res.status, 200);
  assert.ok(named("source_fetch").some((e) => e.fields.source === "luma" && e.fields.outcome === "ok"));
});
