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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-weezevent-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseWeezeventUrl } = await import("../src/customer/studio/research/weezevent.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/weezevent/${name}`, import.meta.url), "utf8");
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

test("recognizes my.weezevent.com minisites and refuses corporate/marketing/static/lookalikes", () => {
  const ev = parseWeezeventUrl("https://my.weezevent.com/REIMS2026?utm_source=fb");
  assert.equal(ev?.kind, "event");
  assert.equal(ev.canonicalUrl, "https://my.weezevent.com/reims2026");

  for (const nonEvent of [
    "https://weezevent.com/fr/",
    "https://www.weezevent.com/",
    "https://my.weezevent.com/",
    "https://my.weezevent.com/_static/base.css",
    "https://billetterie.weezevent.com/login",
  ]) {
    assert.equal(parseWeezeventUrl(nonEvent)?.kind, "not_event", nonEvent);
  }
  assert.equal(parseWeezeventUrl("https://weezevent.evil.example/reims2026"), undefined);
});

test("deduplicates case-variant my.weezevent.com minisite URLs in bulk paste (#141)", () => {
  const pasted = parseBatchPaste([
    "https://my.weezevent.com/REIMS2026",
    "https://my.weezevent.com/reims2026?ref=ig",
  ].join("\n"));
  assert.equal(pasted.validCount, 1);
  assert.equal(pasted.duplicateCount, 1);
});

test("maps live 2026-12-24 REIMS2026 capture decoding HTML entities, local city Reims, and France date", async () => {
  setTransport(async () => new Response(fixture("reims2026.capture.html"), { status: 200 }));
  const res = await POST(request("https://my.weezevent.com/REIMS2026"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "BROC' LAND GEEK - REIMS 2026");
  assert.equal(event.venue, "HALLE DU BOULINGRIN");
  assert.equal(event.city, "Reims");
  assert.equal(event.dateISO, "2026-09-27");
  assert.equal(event.facts.find((f) => f.id === "date")?.source, "Weezevent");
});

test("refuses corporate weezevent.com URLs pre-fetch and never builds a stub from Organization HTML", async () => {
  const pre = await POST(request("https://weezevent.com/"));
  assert.equal(pre.status, 422);
  assert.deepEqual(pageCalls, []);

  setTransport(async () => new Response(fixture("corporate-home.capture-shape.html"), { status: 200 }));
  const corp = await POST(request("https://my.weezevent.com/org-home-only"));
  assert.equal(corp.status, 422);
});

test("preserves Paris local calendar date for 00:00-02:00 CEST (+00:00 prior UTC day) events", async () => {
  setTransport(async () => new Response(fixture("late-night-cest.synthetic.html"), { status: 200 }));
  const res = await POST(request("https://my.weezevent.com/nuit-paris-2026"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Nuit Électronique Paris 2026");
  assert.equal(event.venue, "La Machine du Moulin Rouge");
  assert.equal(event.city, "Paris");
  // 2026-07-17T23:00:00+00:00 is 2026-07-18 01:00 CEST in Europe/Paris.
  assert.equal(event.dateISO, "2026-07-18");
  assert.equal(event.facts.find((f) => f.id === "date")?.source, "Weezevent");
});

test("late-night Paris UTC midnight-crossing fixture preserves Europe/Paris local date (#193)", async () => {
  setTransport(async () => new Response(fixture("late-night-paris.synthetic.html"), { status: 200 }));
  const res = await POST(request("https://my.weezevent.com/nuit-electronique-paris"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Nuit Électronique - Paris 2026");
  // 2026-07-11T22:30:00+00:00 is 2026-07-12 00:30 CEST in Europe/Paris.
  assert.equal(event.dateISO, "2026-07-12");
  assert.equal(event.venue, "La Machine du Moulin Rouge");
  assert.equal(event.city, "Paris");
  assert.equal(event.facts.find((f) => f.id === "date")?.source, "Weezevent");
});

test("returns 404 not_found for unknown Weezevent minisite slugs", async () => {
  setTransport(async () => new Response("Not Found", { status: 404 }));
  const res = await POST(request("https://my.weezevent.com/unknown-slug-404"));
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.error.code, "not_found");
});

test("Weezevent 404 yields not_found and 403 challenge attributes fallback provider to weezevent", async () => {
  setTransport(async () => new Response("Not Found", { status: 404 }));
  const r404 = await POST(request("https://my.weezevent.com/missing-event"));
  assert.equal(r404.status, 404);
  assert.equal((await r404.json()).error.code, "not_found");

  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response("<title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge" } });
  });
  const cfRes = await POST(request("https://my.weezevent.com/REIMS2026"));
  assert.equal(cfRes.status, 422);
  const cfBody = await cfRes.json();
  assert.equal(cfBody.error.code, "access_restricted");
  assert.equal(cfBody.fallback.provider, "weezevent");
  assert.equal(pageCalls.length, 1);
});
