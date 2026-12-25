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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-leap-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseLeapUrl } = await import("../src/customer/studio/research/leap.ts");
const { parseTicketLeapUrl } = await import("../src/customer/studio/research/ticketleap.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/leap/${name}`, import.meta.url), "utf8");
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

test("canonicalizes legacy ShowClix URLs locally to events.leapevents.com, stays disjoint from TicketLeap, and refuses listings/admin/lookalikes", () => {
  const showclix = parseLeapUrl("https://www.showclix.com/event/under-the-big-sky-festival-2026/tag/fbog?ref=share");
  assert.equal(showclix?.kind, "event");
  assert.equal(showclix.url, "https://events.leapevents.com/event/under-the-big-sky-festival-2026");
  assert.equal(showclix.legacyShowClix, true);

  assert.equal(parseTicketLeapUrl("https://events.leapevents.com/event/under-the-big-sky-festival-2026"), undefined);

  for (const bad of [
    "https://leapevents.com/events/?category=music",
    "https://www.leapevents.com/",
    "https://admin.leapevents.com/events/123",
    "https://admin.showclix.com/",
  ]) {
    assert.equal(parseLeapUrl(bad)?.kind, "not_event", bad);
  }
  assert.equal(parseLeapUrl("https://showclix.evil.example/event/foo"), undefined);
});

test("deduplicates legacy showclix.com and events.leapevents.com URLs locally (#141)", () => {
  const pasted = parseBatchPaste([
    "https://www.showclix.com/event/under-the-big-sky-festival-2026",
    "https://events.leapevents.com/event/under-the-big-sky-festival-2026?utm_medium=social",
  ].join("\n"));
  assert.equal(pasted.validCount, 1);
  assert.equal(pasted.duplicateCount, 1);
});

test("maps live 2026-12-24 Under the Big Sky Festival capture identically via ShowClix or Leap URL without upstream redirect", async () => {
  setTransport(async (url) => {
    pageCalls.push(url.href);
    assert.equal(url.href, "https://events.leapevents.com/event/under-the-big-sky-festival-2026");
    return new Response(fixture("under-the-big-sky-2026.capture.html"), { status: 200 });
  });
  const res = await POST(request("https://www.showclix.com/event/under-the-big-sky-festival-2026"));
  assert.equal(res.status, 200);
  assert.equal(pageCalls.length, 1);
  const event = await res.json();
  assert.equal(event.title, "UNDER THE BIG SKY FESTIVAL 2026");
  assert.equal(event.venue, "BIG MTN RANCH");
  assert.equal(event.city, "Whitefish");
  assert.equal(event.dateISO, "2026-07-17");
  assert.equal(event.facts.find((f) => f.id === "date_range")?.value, "2026-07-17 – 2026-07-19");
  assert.equal(event.facts.find((f) => f.id === "date")?.source, "Leap Events");
  assert.equal(event.facts.find((f) => f.id === "price")?.value, "$380–$950 · Sold out");
});

test("refuses Leap listings pre-fetch and multi-event listing HTML post-fetch", async () => {
  const pre = await POST(request("https://leapevents.com/events/?category=music"));
  assert.equal(pre.status, 422);
  assert.deepEqual(pageCalls, []);

  setTransport(async () => new Response(fixture("listing-multi.synthetic.html"), { status: 200 }));
  const postRes = await POST(request("https://events.leapevents.com/event/listing-fixture"));
  assert.equal(postRes.status, 422);
});
