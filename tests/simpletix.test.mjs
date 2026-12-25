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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-simpletix-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseSimpleTixUrl } = await import("../src/customer/studio/research/simpletix.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/simpletix/${name}`, import.meta.url), "utf8");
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

test("recognizes SimpleTix /e/{slug} event links and refuses storefront roots, directory find/manager/go, and lookalikes", () => {
  const ev = parseSimpleTixUrl("https://gardens.simpletix.com/e/lantern-night-walk-101?ref=web");
  assert.equal(ev?.kind, "event");
  assert.equal(ev.url, "https://gardens.simpletix.com/e/lantern-night-walk-101");

  for (const nonEvent of [
    "https://find.simpletix.com/",
    "https://www.simpletix.com/",
    "https://manager.simpletix.com/",
    "https://go.simpletix.com/",
    "https://gardens.simpletix.com/",
  ]) {
    assert.equal(parseSimpleTixUrl(nonEvent)?.kind, "not_event", nonEvent);
  }
  assert.equal(parseSimpleTixUrl("https://simpletix.evil.example/e/show"), undefined);
});

test("deduplicates /event/ and /e/ SimpleTix URLs in bulk paste (#141)", () => {
  const pasted = parseBatchPaste([
    "https://gardens.simpletix.com/event/lantern-night-walk-101",
    "https://gardens.simpletix.com/e/lantern-night-walk-101?utm_source=ig",
  ].join("\n"));
  assert.equal(pasted.validCount, 1);
  assert.equal(pasted.duplicateCount, 1);
});

test("extracts SimpleTix event fixture and refuses storefront/find shells with 0 pre-fetch requests and no 'Embed' stub", async () => {
  setTransport(async () => new Response(fixture("lantern-walk.synthetic.html"), { status: 200 }));
  const res = await POST(request("https://gardens.simpletix.com/e/lantern-night-walk-101"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Lantern Night Walk");
  assert.equal(event.venue, "Botanic Conservatory");
  assert.equal(event.city, "Toronto");
  assert.equal(event.dateISO, "2026-11-06");
  assert.equal(event.facts.find((f) => f.id === "date")?.source, "SimpleTix");

  pageCalls = [];
  const pre = await POST(request("https://find.simpletix.com/"));
  assert.equal(pre.status, 422);
  assert.deepEqual(pageCalls, []);

  setTransport(async () => new Response(fixture("find-directory.capture-shape.html"), { status: 200 }));
  const embedRes = await POST(request("https://gardens.simpletix.com/e/embed-shell"));
  assert.equal(embedRes.status, 422);
  assert.doesNotMatch(JSON.stringify(await embedRes.json()), /"Embed"/);
});

test("normalizes trailing-dot SimpleTix FQDNs so directory and storefront roots are refused pre-fetch", async () => {
  const ev = parseSimpleTixUrl("https://gardens.simpletix.com./e/lantern-night-walk-101");
  assert.equal(ev?.kind, "event");
  assert.equal(ev.url, "https://gardens.simpletix.com/e/lantern-night-walk-101");

  for (const trailingDotNonEvent of [
    "https://find.simpletix.com./",
    "https://www.simpletix.com./",
    "https://gardens.simpletix.com./",
  ]) {
    assert.equal(parseSimpleTixUrl(trailingDotNonEvent)?.kind, "not_event", trailingDotNonEvent);
    pageCalls = [];
    const res = await POST(request(trailingDotNonEvent));
    assert.equal(res.status, 422, trailingDotNonEvent);
    assert.equal((await res.json()).error.code, "unsupported_url", trailingDotNonEvent);
    assert.deepEqual(pageCalls, []);
  }
});
