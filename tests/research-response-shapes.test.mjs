import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const calls = [];
globalThis.__researchAnalytics = calls;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/customer/analytics/track") return { url: "test:analytics", shortCircuit: true };
    if (specifier.startsWith("@/")) specifier = pathToFileURL(`${process.cwd()}/src/${specifier.slice(2)}`).href;
    if ((specifier.startsWith(".") && context.parentURL) || specifier.startsWith("file:")) {
      const base = new URL(specifier, context.parentURL);
      for (const ext of [".ts", ".tsx"]) {
        const url = new URL(`${base.href}${ext}`);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test:analytics") return { format: "module", shortCircuit: true, source: 'export const track = (...args) => globalThis.__researchAnalytics.push(args);' };
    if (url.endsWith(".ts")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    return nextLoad(url, context);
  },
});
const { researchEvent, createManualEvent, searchEvents } = await import("../src/customer/studio/research/client.ts");
const fact = { id: "date", label: "Date", value: "Unknown", source: "Ticketmaster", confidence: 0, provenance: "pending" };
const event = { type: "concert", title: "Example", facts: [fact] };
const operations = [
  ["link", () => researchEvent({ url: "https://example.com/event" })],
  ["manual", () => createManualEvent({ title: "Example", dateISO: "2026-01-01" }, "https://example.com/event")],
  ["search", () => searchEvents("Example")],
];
function respond(data, status = 200) {
  calls.length = 0;
  globalThis.fetch = async () => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}
function outcome(result, error) {
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "api_call");
  assert.equal(calls[0][1].api, "research");
  assert.equal(calls[0][1].result, result);
  assert.equal(calls[0][1].status_class, "2xx");
  assert.equal(calls[0][1].error_code, error);
  assert.ok(!JSON.stringify(calls).includes("SECRET_RESPONSE"));
}

test("valid events, optional fields, pending facts and Ticketmaster enrichment survive", async () => {
  const enriched = { ...event, subtitle: "Tour", facts: [fact, { ...fact, id: "venue", provenance: "live" }], ticketmaster: { retrievedAt: "2026-01-01", image: { url: "https://example.com/image" } } };
  for (const [name, run] of operations) {
    respond(name === "search" ? { results: [enriched] } : enriched);
    const result = await run();
    const e = name === "search" ? result[0] : result;
    assert.equal(e.subtitle, "Tour");
    assert.equal(e.facts[0].retrievedAt, undefined);
    assert.equal(e.facts[1].retrievedAt, "2026-01-01");
    assert.equal(e.assets[0].id, "ticketmaster-image");
    outcome("success");
  }
});

test("empty search remains an empty result", async () => {
  respond({ results: [] });
  assert.deepEqual(await searchEvents("nothing"), []);
  outcome("empty");
});

test("malformed events fail safely and report a single parse failure", async () => {
  const bad = [null, [], {}, { ...event, type: "unknown" }, { ...event, title: " " }, { ...event, facts: null }, { ...event, facts: [null] }, { ...event, facts: [{ ...fact, source: null }] }, { ...event, facts: [{ ...fact, confidence: "SECRET_RESPONSE" }] }];
  for (const [name, run] of operations) for (const value of bad) {
    respond(name === "search" ? { results: [event, value] } : value);
    await assert.rejects(run(), e => e.code === "unavailable" && !e.message.includes("SECRET_RESPONSE"));
    outcome("failure", "parse");
  }
});

test("missing and broken search envelopes fail instead of looking empty", async () => {
  for (const value of [null, [], {}, { results: null }, { results: {} }, { results: [event, null] }]) {
    respond(value);
    await assert.rejects(searchEvents("SECRET_RESPONSE"), e => e.code === "unavailable" && !e.message.includes("SECRET_RESPONSE"));
    outcome("failure", "parse");
  }
});

test("network, invalid JSON, and HTTP failures each record one accurate call", async () => {
  calls.length = 0;
  globalThis.fetch = async () => { throw new Error("SECRET_RESPONSE"); };
  await assert.rejects(researchEvent({ url: "https://example.com" }), e => e.code === "network" && !e.message.includes("SECRET_RESPONSE"));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].result, "failure");
  assert.equal(calls[0][1].status_class, "network");
  assert.equal(calls[0][1].error_code, "network");

  calls.length = 0;
  globalThis.fetch = async () => new Response("SECRET_RESPONSE", { status: 200 });
  await assert.rejects(searchEvents("query"), e => e.code === "unavailable" && !e.message.includes("SECRET_RESPONSE"));
  outcome("failure", "parse");

  respond({ error: { code: "provider_unavailable", message: "SECRET_RESPONSE" } }, 503);
  await assert.rejects(createManualEvent({ title: "Example", dateISO: "2026-01-01" }, "https://example.com"), e => !e.message.includes("SECRET_RESPONSE"));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].result, "failure");
  assert.equal(calls[0][1].status_class, "5xx");
  assert.equal(calls[0][1].error_code, "provider");
  assert.ok(!JSON.stringify(calls).includes("SECRET_RESPONSE"));
});
