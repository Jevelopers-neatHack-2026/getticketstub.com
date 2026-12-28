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

// Neatlogs trace export for operational events, fully offline: the ingest call is a fake fetch, and the exported
// protobuf is decoded independently here to check exactly what would leave the process.
const scratch = mkdtempSync(join(tmpdir(), "ticketstub-neatlogs-"));
process.env.TICKETSTUB_DB = join(scratch, "ops.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
delete process.env.TICKETSTUB_OPS_TELEMETRY;
delete process.env.NEATLOGS_INGEST_KEY;
delete process.env.NEATLOGS_API_KEY;

const { neatlogsConfig, neatlogsSink, buildTrace, encodeTrace, rejectedSpans, neatlogsStats, resetNeatlogsStats } = await import("../src/server/observability/neatlogs.ts");
const { setOpsSink, activeSink, logSink } = await import("../src/server/observability/sink.ts");
const { opsStats, resetOpsStats } = await import("../src/server/observability/measure.ts");
const agent = await import("../src/app/api/agent/route.ts");

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };
beforeEach(() => { resetOpsStats(); resetNeatlogsStats(); });
afterEach(() => { globalThis.fetch = originalFetch; process.env = { ...originalEnv }; setOpsSink(undefined); delete globalThis.__ticketstubNeatlogs; });

const SEED = "SEEDSECRET7f3a";
const KEY = "nl-offline-test-key-0000";
const event = { type: "concert", title: `Private Title ${SEED}`, facts: [{ id: "x", label: `note ${SEED}`, value: SEED, source: "me", provenance: "live", confidence: 1 }] };
const req = (body) => new Request("http://localhost/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const textResponse = { model: "anthropic/test-model", provider: "Anthropic", choices: [{ finish_reason: "stop", message: { content: `Reply ${SEED}` } }], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15, cost: 0.001 } };
function liveAgent() {
  process.env.TICKETSTUB_RUNTIME_MODE = "live";
  process.env.TICKETSTUB_AGENT_PROVIDER = "openrouter";
  process.env.TICKETSTUB_AGENT_MODEL = "anthropic/test-model";
  process.env.TICKETSTUB_AGENT_OPENROUTER_API_KEY = "offline-provider-placeholder";
}

// --- independent OTLP protobuf decoder (only what these tests need) ---
function fields(buf) {
  const out = []; let i = 0;
  const varint = () => { let r = 0n, s = 0n; for (;;) { const b = buf[i++]; r |= BigInt(b & 0x7f) << s; if (!(b & 0x80)) return r; s += 7n; } };
  while (i < buf.length) {
    const key = Number(varint()); const f = key >> 3, w = key & 7;
    if (w === 0) out.push([f, varint()]);
    else if (w === 1) { out.push([f, buf.subarray(i, i + 8)]); i += 8; }
    else if (w === 2) { const n = Number(varint()); out.push([f, buf.subarray(i, i + n)]); i += n; }
    else throw new Error(`wire ${w}`);
  }
  return out;
}
const get = (fs, f) => fs.filter(([k]) => k === f).map(([, v]) => v);
function anyValue(buf) {
  const [[f, v]] = fields(buf);
  return f === 1 ? Buffer.from(v).toString() : f === 2 ? v === 1n : f === 3 ? Number(v) : f === 4 ? Buffer.from(v).readDoubleLE(0) : undefined;
}
const attrs = (list) => Object.fromEntries(list.map((kv) => { const fs = fields(kv); return [Buffer.from(get(fs, 1)[0]).toString(), anyValue(get(fs, 2)[0])]; }));
function decode(body) {
  const spans = [];
  const scopes = [];
  for (const rs of get(fields(body), 1)) {
    for (const ss of get(fields(rs), 2)) {
      const sfs = fields(ss);
      scopes.push(Buffer.from(get(fields(get(sfs, 1)[0]), 1)[0]).toString());
      for (const sp of get(sfs, 2)) {
        const f = fields(sp);
        const status = fields(get(f, 15)[0] ?? Buffer.alloc(0));
        spans.push({
          traceId: Buffer.from(get(f, 1)[0]).toString("hex"), spanId: Buffer.from(get(f, 2)[0]).toString("hex"),
          parent: get(f, 4)[0] ? Buffer.from(get(f, 4)[0]).toString("hex") : undefined, name: Buffer.from(get(f, 5)[0]).toString(),
          start: Buffer.from(get(f, 7)[0]).readBigUInt64LE(0), end: Buffer.from(get(f, 8)[0]).readBigUInt64LE(0),
          attributes: attrs(get(f, 9)), statusCode: Number(get(status, 3)[0] ?? 0n),
        });
      }
    }
  }
  return { spans, scopes };
}

// ---------------------------------------------------------------------------------------------

test("config needs the key and accepts only the documented ingest origins", () => {
  assert.equal(neatlogsConfig({}), undefined);
  assert.equal(neatlogsConfig({ NEATLOGS_INGEST_KEY: "  " }), undefined);
  assert.equal(neatlogsConfig({ NEATLOGS_INGEST_KEY: KEY }).endpoint, "https://ingest.neatlogs.com");
  assert.equal(neatlogsConfig({ NEATLOGS_INGEST_KEY: KEY, NEATLOGS_ENDPOINT: "https://eu.ingest.neatlogs.com/" }).endpoint, "https://eu.ingest.neatlogs.com");
  for (const bad of ["http://ingest.neatlogs.com", "https://ingest.neatlogs.com.evil.example", "https://collector.example"]) {
    assert.equal(neatlogsConfig({ NEATLOGS_INGEST_KEY: KEY, NEATLOGS_ENDPOINT: bad }), undefined, bad);
  }
  assert.deepEqual(neatlogsConfig({ NEATLOGS_INGEST_KEY: KEY, TICKETSTUB_COMMIT_SHA: "0f9baa5" }).tags, ["ticketstub", "ticketstub@0f9baa5"]);
  assert.deepEqual(neatlogsConfig({ NEATLOGS_INGEST_KEY: KEY, TICKETSTUB_COMMIT_SHA: "not a sha" }).tags, ["ticketstub"]);
  assert.ok(!JSON.stringify(neatlogsConfig({ NEATLOGS_INGEST_KEY: KEY })).includes("neatlogs.com/v1"));
});

test("the pre-rename NEATLOGS_API_KEY is still read, and NEATLOGS_INGEST_KEY wins when both are set", () => {
  assert.equal(neatlogsConfig({ NEATLOGS_API_KEY: KEY }).apiKey, KEY);
  assert.equal(neatlogsConfig({ NEATLOGS_API_KEY: "old-key-value", NEATLOGS_INGEST_KEY: KEY }).apiKey, KEY);
});

test("neatlogs is selected only with both the setting and the key; log keeps working alongside", () => {
  process.env.TICKETSTUB_OPS_TELEMETRY = "neatlogs";
  assert.equal(activeSink(), undefined, "no key: off");
  process.env.NEATLOGS_INGEST_KEY = KEY;
  assert.equal(activeSink().name, "neatlogs");
  assert.equal(activeSink(), activeSink(), "one sink per process holds open operations");
  process.env.TICKETSTUB_OPS_TELEMETRY = "log, neatlogs";
  assert.equal(activeSink().name, "log,neatlogs");
  delete process.env.NEATLOGS_INGEST_KEY;
  assert.equal(activeSink(), logSink, "log survives a missing key");
  process.env.TICKETSTUB_OPS_TELEMETRY = "https://collector.example";
  assert.equal(activeSink(), undefined);
});

test("a live agent reply exports one trace: workflow root, LLM child with tokens, completion marker, no private data", async () => {
  liveAgent();
  process.env.TICKETSTUB_OPS_ENVIRONMENT = "test";
  const sent = [];
  const sinkInstance = neatlogsSink({ config: { apiKey: KEY, endpoint: "https://ingest.neatlogs.com", tags: ["ticketstub", "ticketstub@0f9baa5"] },
    fetchImpl: async (url, init) => { sent.push({ url, init }); return new Response(new Uint8Array(0), { status: 200, headers: { "content-type": "application/x-protobuf" } }); } });
  setOpsSink(sinkInstance);
  globalThis.fetch = async () => Response.json(textResponse);
  const res = await agent.POST(req({ event, message: `Hello ${SEED}` }));
  assert.equal(res.status, 200);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(sent.length, 1);
  const { url, init } = sent[0];
  assert.equal(url, "https://ingest.neatlogs.com/v1/traces");
  assert.equal(init.headers["x-api-key"], KEY);
  assert.equal(init.headers["content-type"], "application/x-protobuf");
  assert.equal(init.redirect, "error");
  const body = Buffer.from(init.body);
  for (const bad of [SEED, "offline-provider-placeholder", "Private Title", "Hello", "Bearer", "localhost"]) assert.ok(!body.includes(bad), `exported ${bad}`);
  const { spans, scopes } = decode(body);
  assert.deepEqual(scopes, ["neatlogs", "neatlogs.internal"]);
  const root = spans.find((s) => !s.parent);
  const llm = spans.find((s) => s.attributes["neatlogs.span.kind"] === "LLM");
  const marker = spans.find((s) => s.name === "neatlogs.trace.complete");
  assert.equal(spans.length, 3);
  assert.equal(root.name, "ticketstub.agent");
  assert.equal(root.attributes["neatlogs.span.kind"], "WORKFLOW");
  assert.equal(root.attributes["ticketstub.status"], 200);
  assert.equal(root.attributes["ticketstub.operation"], "agent_reply");
  assert.equal(root.attributes["ticketstub.environment"], "test");
  assert.equal(root.attributes["neatlogs.session.id"], res.headers.get("x-ticketstub-operation"));
  assert.equal(root.statusCode, 1);
  assert.equal(llm.parent, root.spanId);
  assert.equal(llm.traceId, root.traceId);
  assert.equal(llm.name, "agent.generate");
  assert.equal(llm.attributes["neatlogs.llm.model_name"], "anthropic/test-model");
  assert.equal(llm.attributes["neatlogs.llm.provider"], "Anthropic");
  assert.equal(llm.attributes["neatlogs.llm.token_count.prompt"], 12);
  assert.equal(llm.attributes["neatlogs.llm.token_count.completion"], 3);
  assert.equal(llm.attributes["neatlogs.llm.token_count.total"], 15);
  assert.equal(llm.attributes["ticketstub.costUsd"], 0.001);
  assert.equal(llm.attributes["neatlogs.llm.cost_usd"], 0.001);
  assert.ok(llm.start >= root.start && llm.end <= root.end + 1_000_000n, "child inside root");
  assert.equal(marker.parent, root.spanId);
  assert.equal(marker.attributes["neatlogs.trace.complete"], true);
  assert.equal(root.attributes["neatlogs.tags"], "ticketstub,ticketstub@0f9baa5");
  assert.equal(neatlogsStats().accepted, 1);
  assert.equal(sinkInstance.pendingOperations(), 0);
});

test("a provider failure is an error span with its code, and the response is unchanged", async () => {
  liveAgent();
  const sent = [];
  setOpsSink(neatlogsSink({ config: { apiKey: KEY, endpoint: "https://ingest.neatlogs.com", tags: ["ticketstub"] },
    fetchImpl: async (_u, init) => { sent.push(init); return new Response(null, { status: 200 }); } }));
  globalThis.fetch = async () => new Response("{}", { status: 429 });
  const res = await agent.POST(req({ event, message: "Hello?" }));
  await new Promise((r) => setTimeout(r, 0));
  const { spans } = decode(Buffer.from(sent[0].body));
  const llm = spans.find((s) => s.attributes["neatlogs.span.kind"] === "LLM");
  assert.equal(llm.statusCode, 2);
  assert.equal(llm.attributes["neatlogs.error.message"], "provider_rate_limited");
  assert.equal(llm.attributes["ticketstub.upstreamStatus"], 429);
  assert.equal(llm.attributes["neatlogs.llm.cost_usd"], undefined, "no reported cost, no cost attribute");
  const root = spans.find((s) => !s.parent);
  assert.equal(root.attributes["ticketstub.status"], res.status);
});

test("export failures are counted and never reach the request", async () => {
  liveAgent();
  setOpsSink(neatlogsSink({ config: { apiKey: KEY, endpoint: "https://ingest.neatlogs.com", tags: ["ticketstub"] }, fetchImpl: async () => { throw new TypeError("network down"); } }));
  globalThis.fetch = async () => Response.json(textResponse);
  const res = await agent.POST(req({ event, message: "Hello?" }));
  assert.equal(res.status, 200);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(neatlogsStats().failed, 1);
  assert.equal(opsStats().sinkErrors, 0, "the sink isolates its own network failure");
  setOpsSink(neatlogsSink({ config: { apiKey: KEY, endpoint: "https://ingest.neatlogs.com", tags: ["ticketstub"] }, fetchImpl: async () => new Response("no", { status: 401 }) }));
  await agent.POST(req({ event, message: "Hello?" }));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(neatlogsStats().failed, 2);
});

test("receiver responses: empty is success, partial success is surfaced, garbage is unknown", () => {
  assert.equal(rejectedSpans(new Uint8Array(0), "application/x-protobuf"), 0);
  // ExportTraceServiceResponse { partial_success { rejected_spans: 2 } }
  assert.equal(rejectedSpans(Uint8Array.from([0x0a, 0x02, 0x08, 0x02]), "application/x-protobuf"), 2);
  assert.equal(rejectedSpans(Buffer.from('{"partialSuccess":{"rejectedSpans":"3"}}'), "application/json"), 3);
  assert.equal(rejectedSpans(Buffer.from("{}"), "application/json"), 0);
  assert.equal(rejectedSpans(Uint8Array.from([0x0a, 0x09]), "application/x-protobuf"), -1);
});

test("response counts and shapes must be valid", () => {
  const json = (value) => rejectedSpans(Buffer.from(JSON.stringify(value)), "application/json");
  for (const value of [{}, { partialSuccess: {} }, { partial_success: { rejected_spans: "0" } },
    { partialSuccess: { rejectedSpans: 0 } }]) assert.equal(json(value), 0);
  for (const value of [{ partialSuccess: { rejectedSpans: "42" } }, { partial_success: { rejected_spans: 42 } }]) assert.equal(json(value), 42);
  for (const value of [null, [], 1, "text", { partialSuccess: [] },
    ...["no", "", " ", "1.5", -1, 0.5, 9007199254740992, "9007199254740992", true, {}, []]
      .map((count) => ({ partialSuccess: { rejectedSpans: count } }))]) assert.equal(json(value), -1, JSON.stringify(value));
  const cases = [
    [[0x0a, 0x00], 0], [[0x0a, 0x02, 0x08, 0x00], 0], [[0x0a, 0x02, 0x08, 0x03], 3],
    [[0x0a, 0x02, 0x0a, 0x00], -1], // count has a length-delimited wire type
    [[0x08, 0x00], -1], [[0x0a, 0x01, 0x08], -1], [[0x00, 0x00], -1],
    [[0x0a, 0x09, 0x08, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x10], -1], // 2^53
    [[0x0a, 0x0b, 0x08, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01], -1], // -1 (int64)
  ];
  for (const [bytes, expected] of cases) assert.equal(rejectedSpans(Uint8Array.from(bytes), "application/x-protobuf"), expected, String(bytes));
});

test("ProtoJSON null fields and exact quoted numeric counts", () => {
  const read = (value) => rejectedSpans(Buffer.from(JSON.stringify(value)), "application/json");
  for (const value of [{ partialSuccess: null }, { partial_success: null },
    { partialSuccess: { rejectedSpans: null, errorMessage: null } },
    { partial_success: { rejected_spans: null, error_message: null } }]) assert.equal(read(value), 0);
  for (const [token, expected] of [["1e2", 100], ["1.2e1", 12], ["1.00", 1], ["9007199254740991", Number.MAX_SAFE_INTEGER],
    ["1e-400", -1], ["1.0000000000000001", -1], ["9007199254740991.1", -1], ["1e9999", -1], ["-1", -1]]) {
    for (const key of ["rejectedSpans", "rejected_spans"]) assert.equal(read({ partialSuccess: { [key]: token } }), expected, token);
  }
});

test("raw JSON rejects duplicate keys and inexact counts", () => {
  const read = (text) => rejectedSpans(Buffer.from(text), "application/json");
  for (const text of [
    '{"partialSuccess":{"rejectedSpans":3,"rejectedSpans":0}}',
    '{"partialSuccess":{"rejectedSpans":3,"rejected\\u0053pans":0}}',
    '{"extra":[{"a":1,"a":2}]}',
    ...["1e-400", "-1e-400", "1.0000000000000001", "9007199254740991.1", "1e9999"].map((n) => `{"partialSuccess":{"rejectedSpans":${n}}}`),
  ]) assert.equal(read(text), -1, text);
  for (const [n, expected] of [["0e-400", 0], ["1.00", 1], ["1.2e1", 12], ["9007199254740991", Number.MAX_SAFE_INTEGER]]) {
    assert.equal(read(`{"partial_success":{"rejected_spans":${n}}}`), expected, n);
  }
});

test("fractional raw numeric counts cannot round into integers", () => {
  for (const token of ["1e-400", "-1e-400", "1.0000000000000001"]) {
    assert.equal(rejectedSpans(Buffer.from(`{"partialSuccess":{"rejectedSpans":${token}}}`), "application/json"), -1, token);
  }
});

test("long fractional counts are rejected without quadratic scanning", () => {
  const zeros = "0".repeat(100_000);
  const read = (suffix) => rejectedSpans(Buffer.from(`{"partialSuccess":{"rejectedSpans":1.${zeros}${suffix}}}`), "application/json");
  const start = process.cpuUsage();
  assert.equal(read("1"), -1);
  assert.equal(read(""), 1);
  // Allow ample CPU time for linear parsing without counting time waiting for a CI worker.
  assert.ok(process.cpuUsage(start).user < 2_000_000, "fraction parsing used over two CPU seconds");
});

test("protobuf skips complete unknown fixed-width fields within message bounds", () => {
  const read = (...bytes) => rejectedSpans(Uint8Array.from(bytes), "application/x-protobuf");
  const partial = (...bytes) => [10, bytes.length, ...bytes];
  const count = partial(8, 2);
  for (const [wire, width] of [[5, 4], [1, 8]]) {
    const payload = Array(width).fill(0);
    const field = [24 + wire, ...payload];
    const short = field.slice(0, -1);
    for (const extra of [field, partial(...field)]) {
      assert.equal(read(...extra, ...count), 2);
      assert.equal(read(...count, ...extra), 2);
    }
    assert.equal(read(...partial(...field, 8, 2)), 2);
    assert.equal(read(...partial(8, 2, ...field)), 2);
    assert.equal(read(...partial(...short), ...count), -1);
    assert.equal(read(...count, ...partial(...short)), -1);
    assert.equal(read(...count, ...short), -1);
    assert.equal(read(8 + wire, ...payload), -1);
    assert.equal(read(...partial(8 + wire, ...payload)), -1);
    assert.equal(read(...partial(16 + wire, ...payload)), -1);
  }
});

test("protobuf error message must be length-delimited", () => {
  assert.equal(rejectedSpans(Uint8Array.from([10, 2, 16, 1]), "application/x-protobuf"), -1);
});

test("error message fields must have the right type and unambiguous names", () => {
  for (const partial of [{ errorMessage: false }, { errorMessage: "a", error_message: "b" }]) {
    assert.equal(rejectedSpans(Buffer.from(JSON.stringify({ partialSuccess: partial })), "application/json"), -1);
  }
  assert.equal(rejectedSpans(Buffer.from('{"partialSuccess":{"error_message":"ok"}}'), "application/json"), 0);
  for (const bytes of [[10, 2, 16, 1], [10, 4, 18, 0, 16, 1], [10, 4, 16, 1, 18, 0]]) {
    assert.equal(rejectedSpans(Uint8Array.from(bytes), "application/x-protobuf"), -1);
  }
  assert.equal(rejectedSpans(Uint8Array.from([10, 2, 18, 0]), "application/x-protobuf"), 0);
});

test("protobuf merges disjoint partial success fragments and validates each one", () => {
  const read = (...bytes) => rejectedSpans(Uint8Array.from(bytes), "application/x-protobuf");
  const message = [10, 3, 18, 1, 120], count = [10, 2, 8, 2];
  assert.equal(read(...message, ...count), 2);
  assert.equal(read(...count, 10, 0, ...message), 2);
  assert.equal(read(...count, 10, 2, 8, 0), -1);
  assert.equal(read(10, 1, 8, ...count), -1);
  assert.equal(read(...count, 10, 3, 18, 1, 255), -1);
});

test("protobuf repeated counts must agree within and across partial success fragments", () => {
  const read = (...bytes) => rejectedSpans(Uint8Array.from(bytes), "application/x-protobuf");
  assert.equal(read(10, 4, 8, 2, 8, 2), 2);
  assert.equal(read(10, 2, 8, 0, 10, 2, 8, 0), 0);
  assert.equal(read(10, 4, 8, 0, 8, 2), -1);
});

test("protobuf validates every repeated error message within and across fragments", () => {
  const read = (...bytes) => rejectedSpans(Uint8Array.from(bytes), "application/x-protobuf");
  const message = [18, 1, 120], invalid = [18, 1, 255];
  assert.equal(read(10, 6, ...message, ...message), 0);
  assert.equal(read(10, 3, ...message, 10, 3, 18, 1, 121), 0);
  assert.equal(read(10, 6, ...message, ...invalid), -1);
  assert.equal(read(10, 3, ...invalid, 10, 3, ...message), -1);
});

test("unknown protobuf integers use the full uint64 range at both levels", () => {
  const read = (...bytes) => rejectedSpans(Uint8Array.from(bytes), "application/x-protobuf");
  const count = [10, 2, 8, 3];
  const large = [...Array(7).fill(0x80), 0x10]; // 2^53
  const max = [...Array(9).fill(0xff), 1];
  for (const value of [large, max]) {
    assert.equal(read(...count, 16, ...value), 3);
    assert.equal(read(10, 3 + value.length, 24, ...value, 8, 3), 3);
    assert.equal(read(10, 1 + value.length, 8, ...value), -1);
  }
  assert.equal(read(...count, 16, ...Array(9).fill(0x80), 2), -1);
  assert.equal(read(...count, 16, ...Array(10).fill(0x80), 0), -1);
  assert.equal(read(...count, 16, 0x80), -1);
});

test("JSON error messages require paired Unicode surrogates", () => {
  for (const key of ["errorMessage", "error_message"]) {
    const read = (message) => rejectedSpans(Buffer.from('{"partialSuccess":{"' + key + '":"' + message + '"}}'), "application/json");
    assert.equal(read("\\uD800"), -1);
    assert.equal(read("\\uDC00"), -1);
    assert.equal(read("\\uD83D\\uDE00"), 0);
  }
});

test("sink counts only confirmed responses and never logs response content", async () => {
  const { resetNeatlogsNotes } = await import("../src/server/observability/neatlogs.ts");
  const replies = [
    [null, "application/x-protobuf", 0],
    [null, "text/plain", 0],
    ["Error", "text/plain", -1],
    ["{}", "application/problem+json", -1],
    ['{"partialSuccess":null}', "application/json", 0],
    ['{"partialSuccess":{"rejectedSpans":"1e2"}}', "application/json", 100],
    ['{"partial_success":{"rejected_spans":null,"error_message":null}}', "application/json", 0],
    ['{"partialSuccess":{"rejectedSpans":"1.0000000000000001"}}', "application/json", -1],
    [Buffer.from("Error"), "", -1],
    [Buffer.from("Error"), "Application/X-Protobuf ; version=1", 0],
    ["00", "application/JSON", -1],
    ['{"partialSuccess":{"rejectedSpans":4}}', "Application/JsOn; charset=UTF-8", 4],
    [Uint8Array.of(0x30, 0x30), "application/x-protobuf; note=json", 0],
    ['{"partialSuccess":{"rejectedSpans":"0","errorMessage":"' + SEED + '"}}', "application/json", 0],
    [Uint8Array.of(10, 2, 8, 2, 10, 2, 8, 2), "application/x-protobuf", 2],
    [Uint8Array.from([0x0a, 0x02, 0x08, 0x03]), "application/x-protobuf", 3],
    ['{"partial_success":{"rejected_spans":"2","error_message":"' + SEED + '"}}', "application/json", 2],
    ['{"partialSuccess":{"rejectedSpans":"' + SEED + '"}}', "application/json", -1],
    [Uint8Array.from([0x0a, 0x02, 0x0a, 0x00]), "application/x-protobuf", -1],
    ['{"partialSuccess":{"errorMessage":false,"other":"' + SEED + '"}}', "application/json", -1],
    [Uint8Array.from([0x0a, 0x02, 0x10, 0x01]), "application/x-protobuf", -1],
    ['{"partialSuccess":{"rejectedSpans":3,"rejectedSpans":0,"errorMessage":"' + SEED + '"}}', "application/json", -1],
    ['{"partialSuccess":{"rejectedSpans":1e-400}}', "application/json", -1],
    [Buffer.concat([Buffer.from('{"partialSuccess":{"errorMessage":"'), Buffer.of(0xff), Buffer.from('"}}')]), "application/json", -1],
    [Uint8Array.from([10, 3, 18, 1, 0xff]), "application/x-protobuf", -1],
  ];
  const observed = [], logs = [];
  const warn = console.warn, info = console.info;
  console.warn = (...args) => logs.push(["warn", ...args]);
  console.info = (...args) => logs.push(["info", ...args]);
  try {
    const sink = neatlogsSink({ config: { apiKey: KEY, endpoint: "https://ingest.neatlogs.com", tags: ["ticketstub"] },
      fetchImpl: async () => { const [body, type] = replies[observed.length]; return new Response(body, { status: 200, headers: { "content-type": type } }); },
      onSent: (result) => observed.push(result.rejectedSpans) });
    for (let i = 0; i < replies.length; i++) {
      // Give each reply its own first log, including those containing SEED.
      resetNeatlogsNotes();
      logs.length = 0;
      await sink.write({ schema: "ticketstub.ops/1", name: "api_request", at: Date.now(), environment: "test", mode: "live",
        operationId: `op_${String(i).padStart(16, "A")}`, fields: { route: "research", status: 200, outcome: "success", durationMs: 5 } });
      const rejected = replies[i][2];
      const expectedLog = rejected === 0 ? ["info", "[ops] neatlogs: export accepted (HTTP 200)"]
        : rejected > 0 ? ["warn", `[ops] neatlogs: receiver rejected ${rejected} span(s)`]
        : ["warn", "[ops] neatlogs: export response unreadable; acceptance unknown"];
      assert.deepEqual(logs, [expectedLog], `reply ${i} should log only its outcome`);
      const expected = replies.slice(0, i + 1).map((reply) => reply[2]);
      assert.deepEqual(neatlogsStats(), {
        traces: i + 1,
        accepted: expected.filter((n) => n === 0).length,
        rejectedSpans: expected.reduce((sum, n) => sum + Math.max(n, 0), 0),
        failed: expected.filter((n) => n < 0).length,
        dropped: 0,
      });
    }
  } finally { console.warn = warn; console.info = info; }
  assert.deepEqual(observed, replies.map((r) => r[2]));
});

test("open operations are bounded and a trace without a closing event is never sent", () => {
  const at = Date.now();
  assert.equal(buildTrace([{ schema: "ticketstub.ops/1", name: "provider_attempt", at, environment: "test", mode: "live", operationId: "op_AAAAAAAAAAAAAAAA", fields: {} }], ["ticketstub"]), undefined);
  const s = neatlogsSink({ config: { apiKey: KEY, endpoint: "https://ingest.neatlogs.com", tags: ["ticketstub"] }, fetchImpl: async () => assert.fail("sent") });
  for (let n = 0; n < 250; n++) s.write({ schema: "ticketstub.ops/1", name: "source_fetch", at, environment: "test", mode: "live", operationId: `op_${String(n).padStart(16, "A")}`, fields: { source: "event_page", outcome: "ok" } });
  assert.ok(s.pendingOperations() <= 200);
  assert.ok(neatlogsStats().dropped >= 50);
  const body = encodeTrace("0123456789abcdef0123456789abcdef", [], ["ticketstub"]);
  assert.ok(body.length > 0);
});

test("a busy operation is truncated, not lost: the closing event always exports", async () => {
  const at = Date.now();
  const sent = [];
  const s = neatlogsSink({ config: { apiKey: KEY, endpoint: "https://ingest.neatlogs.com", tags: ["ticketstub"] }, fetchImpl: async (_u, init) => { sent.push(init); return new Response(null, { status: 200 }); } });
  const op = "op_BBBBBBBBBBBBBBBB";
  for (let n = 0; n < 70; n++) s.write({ schema: "ticketstub.ops/1", name: "source_fetch", at, environment: "test", mode: "live", operationId: op, fields: { source: "event_page", outcome: "no_match", durationMs: 1 } });
  await s.write({ schema: "ticketstub.ops/1", name: "api_request", at, environment: "test", mode: "live", operationId: op, fields: { route: "research", status: 200, outcome: "success", durationMs: 5 } });
  assert.equal(sent.length, 1);
  assert.equal(s.pendingOperations(), 0);
  const { spans } = decode(Buffer.from(sent[0].body));
  assert.equal(spans.filter((x) => x.name === "source.event_page").length, 64);
  assert.ok(spans.filter((x) => x.name === "source.event_page").every((x) => x.statusCode === 1), "no_match is not an error");
});

test("quoted settings are accepted and problems are explained without values", async () => {
  const { neatlogsConfigProblem, resetNeatlogsNotes } = await import("../src/server/observability/neatlogs.ts");
  assert.equal(neatlogsConfig({ NEATLOGS_INGEST_KEY: `"${KEY}"`, NEATLOGS_ENDPOINT: "'https://ingest.neatlogs.com'" }).apiKey, KEY);
  assert.equal(neatlogsConfigProblem({}), "NEATLOGS_INGEST_KEY is not set");
  assert.match(neatlogsConfigProblem({ NEATLOGS_INGEST_KEY: KEY, NEATLOGS_ENDPOINT: "https://ingest.neatlogs.com/v1/traces" }), /NEATLOGS_ENDPOINT must be/);
  assert.equal(neatlogsConfigProblem({ NEATLOGS_INGEST_KEY: KEY }), undefined);
  // The configuration warning is logged once and never contains the key.
  resetNeatlogsNotes();
  const lines = [];
  const warn = console.warn; console.warn = (l) => lines.push(l);
  try {
    process.env.TICKETSTUB_OPS_TELEMETRY = "neatlogs";
    process.env.NEATLOGS_INGEST_KEY = KEY;
    process.env.NEATLOGS_ENDPOINT = "https://collector.example";
    activeSink(); activeSink();
  } finally { console.warn = warn; }
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[ops\] neatlogs: requested but not configured: NEATLOGS_ENDPOINT/);
  assert.ok(!lines.join("").includes(KEY));
});

test("export outcomes are logged once per kind with status only", async () => {
  const { resetNeatlogsNotes } = await import("../src/server/observability/neatlogs.ts");
  resetNeatlogsNotes();
  liveAgent();
  const lines = [];
  const warn = console.warn, info = console.info;
  console.warn = (l) => lines.push(l); console.info = (l) => lines.push(l);
  try {
    setOpsSink(neatlogsSink({ config: { apiKey: KEY, endpoint: "https://ingest.neatlogs.com", tags: ["ticketstub"] }, fetchImpl: async () => new Response("denied", { status: 401 }) }));
    globalThis.fetch = async () => Response.json(textResponse);
    await agent.POST(req({ event, message: "Hello?" })); await agent.POST(req({ event, message: "Hello?" }));
    await new Promise((r) => setTimeout(r, 0));
    setOpsSink(neatlogsSink({ config: { apiKey: KEY, endpoint: "https://ingest.neatlogs.com", tags: ["ticketstub"] }, fetchImpl: async () => new Response(null, { status: 200 }) }));
    await agent.POST(req({ event, message: "Hello?" }));
    await new Promise((r) => setTimeout(r, 0));
  } finally { console.warn = warn; console.info = info; }
  assert.equal(lines.filter((l) => l.includes("HTTP 401")).length, 1, "401 noted once");
  assert.ok(lines.some((l) => l === "[ops] neatlogs: export accepted (HTTP 200)"));
  assert.ok(!lines.join("").includes(KEY) && !lines.join("").includes("denied"));
});

test("the selected sinks are noted once, with names only, and quoted/semicolon lists work", async () => {
  (await import("../src/server/observability/sink.ts")).resetSelectionNotes();
  const lines = [];
  const info = console.info; console.info = (l) => lines.push(l);
  try {
    process.env.NEATLOGS_INGEST_KEY = KEY;
    process.env.TICKETSTUB_OPS_TELEMETRY = '"log; neatlogs"';
    assert.equal(activeSink().name, "log,neatlogs");
    activeSink();
    process.env.TICKETSTUB_OPS_TELEMETRY = "log";
    assert.equal(activeSink(), logSink);
  } finally { console.info = info; }
  const sel = lines.filter((l) => l.startsWith("[ops] telemetry sinks: log,neatlogs"));
  assert.equal(sel.length, 1, "noted once per distinct selection");
  assert.match(sel[0], /sinks: log,neatlogs \(requested: log,neatlogs; unrecognised entries: 0; setting length: 15\)/);
  assert.ok(!lines.join("").includes(KEY));
});
