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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-fever-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseFeverUrl } = await import("../src/customer/studio/research/fever.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { INTAKE_LIMITS, setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/fever/${name}`, import.meta.url), "utf8");
const genericFixture = (name) => readFileSync(new URL(`../fixtures/research/generic/${name}`, import.meta.url), "utf8");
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

test("recognizes Fever /m/{id} and /{lang}/m/{id} links and refuses city/category/search/lookalikes", () => {
  const bare = parseFeverUrl("https://www.feverup.com/m/123456?ref=share");
  assert.equal(bare?.kind, "event");
  assert.equal(bare.url, "https://feverup.com/m/123456");

  const localized = parseFeverUrl("https://feverup.com/es/m/123456");
  assert.equal(localized?.kind, "event");
  assert.equal(localized.url, "https://feverup.com/m/123456");

  for (const nonEvent of [
    "https://feverup.com/en/new-york",
    "https://feverup.com/en/new-york/candlelight",
    "https://feverup.com/en",
    "https://feverup.com/search",
  ]) {
    assert.equal(parseFeverUrl(nonEvent)?.kind, "not_event", nonEvent);
  }
  assert.equal(parseFeverUrl("https://evil-feverup.com/m/123456"), undefined);
});

test("deduplicates bare, www, and localized Fever links in bulk paste (#141)", () => {
  const pasted = parseBatchPaste([
    "https://www.feverup.com/en/m/123456?utm_source=ig",
    "https://feverup.com/m/123456",
  ].join("\n"));
  assert.equal(pasted.validCount, 1);
  assert.equal(pasted.duplicateCount, 1);
});

test("maps Fever event fixture with Fever provenance and refuses city, gift card, and multi-session fixtures", async () => {
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(genericFixture("fever.synthetic.html"), { status: 200 });
  });
  const okRes = await POST(request("https://feverup.com/en/m/123456"));
  assert.equal(okRes.status, 200);
  const event = await okRes.json();
  assert.equal(event.title, "Candlelight: A Tribute to Coldplay");
  assert.equal(event.venue, "St. Ann & the Holy Trinity Church");
  assert.equal(event.city, "Brooklyn");
  assert.equal(event.dateISO, "2026-11-14");
  assert.equal(event.facts.find((f) => f.id === "date")?.source, "Fever");

  pageCalls = [];
  const cityPre = await POST(request("https://feverup.com/en/new-york"));
  assert.equal(cityPre.status, 422);
  assert.deepEqual(pageCalls, []);

  setTransport(async () => new Response(fixture("city-new-york.capture-shape.html"), { status: 200 }));
  const cityPost = await POST(request("https://feverup.com/m/999000"));
  assert.equal(cityPost.status, 422);
  const cityBody = await cityPost.json();
  assert.doesNotMatch(JSON.stringify(cityBody), /Things to do/);

  setTransport(async () => new Response(fixture("gift-card.capture.html"), { status: 200 }));
  const giftRes = await POST(request("https://feverup.com/m/861005"));
  assert.equal(giftRes.status, 422);

  setTransport(async () => new Response(fixture("multi-session.synthetic.html"), { status: 200 }));
  const multiRes = await POST(request("https://feverup.com/m/777888"));
  assert.equal(multiRes.status, 422);
  const multiBody = await multiRes.json();
  assert.match(multiBody.error.message, /multiple dates or sessions/i);
});

test("returns specific too_large outcome with manual fallback when a Fever page exceeds pageBytes", async () => {
  setTransport(async (url) => {
    pageCalls.push(url.href);
    const stream = new ReadableStream({
      start(controller) {
        const chunk = new Uint8Array(64 * 1024);
        const totalChunks = Math.ceil(INTAKE_LIMITS.pageBytes / chunk.byteLength) + 2;
        for (let i = 0; i < totalChunks; i++) controller.enqueue(chunk);
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/html" } });
  });
  const res = await POST(request("https://feverup.com/m/123456"));
  assert.equal(res.status, 422);
  assert.equal(pageCalls.length, 1, "oversize pages are not retried");
  const body = await res.json();
  assert.equal(body.error.code, "too_large");
  assert.equal(body.fallback?.kind, "manual_event");
  assert.equal(body.fallback?.url, "https://feverup.com/m/123456");
});
