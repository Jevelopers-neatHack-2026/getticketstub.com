import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      const base = fileURLToPath(new URL(`../src/${specifier.slice(2)}`, import.meta.url));
      for (const candidate of [`${base}.ts`, `${base}/index.ts`, `${base}.mjs`, base]) {
        if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
    if (specifier.startsWith(".") && context.parentURL) {
      for (const suffix of [".ts", "/index.ts", ""]) {
        const url = new URL(`${specifier}${suffix}`, context.parentURL);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts")) {
      return {
        format: "module",
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      };
    }
    return nextLoad(url, context);
  },
});

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-eventcreate-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseEventCreateUrl } = await import("../src/customer/studio/research/eventcreate.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/eventcreate/${name}`, import.meta.url), "utf8");
const request = (url) =>
  new Request("http://localhost/api/research", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
  });

const oldFetch = globalThis.fetch;
let pageCalls;

beforeEach(() => {
  pageCalls = [];
  process.env.TICKETSTUB_RUNTIME_MODE = "live";
  setTransport(async (url) => {
    pageCalls.push(url.href);
    throw new Error("Unexpected page request");
  });
  globalThis.fetch = async (url) => {
    assert.match(String(url), /^https:\/\/(?:customer-)?geocoding-api\.open-meteo\.com\//);
    return Response.json({ results: [] });
  };
});

afterEach(() => {
  globalThis.fetch = oldFetch;
  setTransport();
});

test("recognizes EventCreate subdomains, canonicalizes sub-paths to root, and refuses excluded/lookalike hosts", () => {
  const ev = parseEventCreateUrl("https://springgala.eventcreate.com/register?step=1");
  assert.equal(ev?.kind, "event");
  assert.equal(ev.url, "https://springgala.eventcreate.com/");
  assert.equal(ev.fallbackTitle, "Springgala");

  for (const excluded of [
    "https://eventcreate.com/",
    "https://www.eventcreate.com/",
    "https://support.eventcreate.com/",
    "https://app.eventcreate.com/",
  ]) {
    assert.equal(parseEventCreateUrl(excluded)?.kind, "not_event", excluded);
  }
  assert.equal(parseEventCreateUrl("https://eventcreate.evil.example/"), undefined);
});

test("deduplicates EventCreate event root and /checkout sub-path in bulk paste (#141)", () => {
  const pasted = parseBatchPaste([
    "https://springgala.eventcreate.com/",
    "https://springgala.eventcreate.com/checkout",
  ].join("\n"));
  assert.equal(pasted.validCount, 1);
  assert.equal(pasted.duplicateCount, 1);
});

test("extracts EventCreate event fixture, refuses marketing host without fetch, and refuses marketing HTML", async () => {
  setTransport(async () => new Response(fixture("charity-gala.synthetic.html"), { status: 200 }));
  const res = await POST(request("https://springgala.eventcreate.com/"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Spring Charity Gala 2026");
  assert.equal(event.venue, "Foundry Loft");
  assert.equal(event.city, "New York");
  assert.equal(event.dateISO, "2027-04-24");
  assert.equal(event.facts.find((f) => f.id === "date")?.source, "EventCreate");

  pageCalls = [];
  const pre = await POST(request("https://www.eventcreate.com/"));
  assert.equal(pre.status, 422);
  assert.deepEqual(pageCalls, []);

  setTransport(async () => new Response(fixture("marketing-home.capture-shape.html"), { status: 200 }));
  const mkt = await POST(request("https://springgala.eventcreate.com/"));
  assert.equal(mkt.status, 422);
});

test("normalizes trailing-dot EventCreate FQDNs so excluded hosts are refused pre-fetch", async () => {
  const ev = parseEventCreateUrl("https://springgala.eventcreate.com./");
  assert.equal(ev?.kind, "event");
  assert.equal(ev.url, "https://springgala.eventcreate.com/");

  for (const trailingDotNonEvent of [
    "https://www.eventcreate.com./",
    "https://eventcreate.com./",
    "https://support.eventcreate.com./",
    "https://app.eventcreate.com./",
  ]) {
    assert.equal(parseEventCreateUrl(trailingDotNonEvent)?.kind, "not_event", trailingDotNonEvent);
    pageCalls = [];
    const res = await POST(request(trailingDotNonEvent));
    assert.equal(res.status, 422, trailingDotNonEvent);
    assert.equal((await res.json()).error.code, "unsupported_url", trailingDotNonEvent);
    assert.deepEqual(pageCalls, []);
  }
});
