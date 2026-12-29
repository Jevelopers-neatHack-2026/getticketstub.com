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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-nolworld-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { nolworldEvent, parseNolWorldUrl } = await import("../src/customer/studio/research/nolworld.ts");
const { normalizeIntakeUrlKey } = await import("../src/customer/start/intake-url-parse.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/nolworld/${name}`, import.meta.url), "utf8");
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
  setTransport(async (u) => {
    pageCalls.push(u.href);
    throw new Error("Unexpected page request");
  });
  globalThis.fetch = async (u) => {
    assert.match(String(u), /^https:\/\/(?:customer-)?geocoding-api\.open-meteo\.com\//);
    return Response.json({ results: [] });
  };
});

afterEach(() => {
  globalThis.fetch = oldFetch;
  setTransport();
});

test("recognizes verified NOL World product URLs and refuses stays, travel, /ko/, domestic hosts, and lookalikes", () => {
  const full = parseNolWorldUrl("https://world.nol.com/en/ticket/places/26000643/products/26008189?ref=1");
  const short = parseNolWorldUrl("https://world.nol.com/en/ticket/products/26008189");
  assert.equal(full?.kind, "event");
  assert.equal(short?.kind, "event");
  assert.equal(full.canonicalId, "nolworld:product:26008189");
  assert.equal(full.canonicalUrl, "https://world.nol.com/en/ticket/products/26008189");
  assert.equal(normalizeIntakeUrlKey(new URL("https://world.nol.com/en/ticket/places/26000643/products/26008189")), normalizeIntakeUrlKey(new URL("https://world.nol.com/en/ticket/products/26008189")));

  for (const path of ["/", "/en", "/en/ticket", "/ko/ticket/places/26000643/products/26008189", "/en/stays/123", "/en/travel/123", "/en/transport/123", "/en/tna"]) {
    assert.equal(parseNolWorldUrl(`https://world.nol.com${path}`)?.kind, "not_event", path);
  }
  for (const url of [
    "https://tickets.interpark.com/goods/26008189",
    "https://nol.yanolja.com/ticket",
    "https://world.nol.com.evil.example/en/ticket/products/26008189",
    "https://notworld.nol.com/en/ticket/products/26008189",
  ]) {
    assert.equal(parseNolWorldUrl(url), undefined, url);
  }
});

test("sanitized live PLAVE fixture maps normalized title, 2026-09-12 with 13th date choice, stadium, and Incheon", async () => {
  setTransport(async () => new Response(fixture("plave-incheon.html")));
  const res = await POST(request("https://world.nol.com/en/ticket/places/26000643/products/26008189"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "2026 PLAVE World Tour [KEEP IT MANIC] in Incheon");
  assert.equal(event.dateISO, "2026-09-12");
  assert.equal(event.venue, "Incheon Munhak Main Stadium");
  assert.equal(event.city, "Incheon");
  const dateFact = event.facts.find((f) => f.id === "date");
  assert.deepEqual(dateFact?.alternatives, ["2026-09-12", "2026-09-13"]);
  assert.equal(event.facts.find((f) => f.id === "date_range")?.value, "2026-09-12 – 2026-09-13");
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "NOL World" && f.provenance === "live"));
});

test("synthetic long run crosses leap day, caps choices, and preserves the full range", () => {
  const link = parseNolWorldUrl("https://world.nol.com/en/ticket/products/12345");
  const html = `<script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "MusicEvent",
    name: "Synthetic Concert in Seoul",
    startDate: "2028-02-27",
    endDate: "2028-03-20",
    location: { "@type": "Place", name: "Synthetic Hall", address: { "@type": "PostalAddress", addressLocality: "Busan" } },
  })}</script>`;
  const result = nolworldEvent(html, link);
  assert.equal(result?.kind, "ok");
  const { event, dateConfidence } = result;
  assert.equal(event.dateISO, "2028-02-27");
  assert.equal(event.city, "Busan");
  const date = event.facts.find((f) => f.id === "date");
  assert.equal(date.value, "2028-02-27");
  assert.notEqual(date.kept, true);
  assert.equal(dateConfidence, 0.7);
  assert.deepEqual(date.alternatives, [
    "2028-02-27", "2028-02-28", "2028-02-29", "2028-03-01", "2028-03-02", "2028-03-03", "2028-03-04",
    "2028-03-05", "2028-03-06", "2028-03-07", "2028-03-08", "2028-03-09", "2028-03-10", "2028-03-11",
  ]);
  assert.equal(event.facts.find((f) => f.id === "date_range")?.value, "2028-02-27 – 2028-03-20");
});

test("synthetic UTC endpoints on one Korean day keep the date without choices", () => {
  const link = parseNolWorldUrl("https://world.nol.com/en/ticket/products/12345");
  const html = `<script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "MusicEvent",
    name: "Synthetic Concert",
    startDate: "2028-02-28T16:00:00Z",
    endDate: "2028-02-29T14:00:00Z",
  })}</script>`;
  const result = nolworldEvent(html, link);
  assert.equal(result?.kind, "ok");
  const { event, dateConfidence } = result;
  assert.equal(event.dateISO, "2028-02-29");
  const date = event.facts.find((f) => f.id === "date");
  assert.equal(date.value, "2028-02-29");
  assert.equal(date.kept, true);
  assert.equal(date.alternatives, undefined);
  assert.equal(dateConfidence, 0.9);
  assert.equal(event.facts.find((f) => f.id === "date_range"), undefined);
});

test("NOL World home page is refused without fetching, saved home HTML never yields a stub, and 403/404 respect access_restricted/not_found", async () => {
  let res = await POST(request("https://world.nol.com/"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unsupported_url");
  assert.equal(pageCalls.length, 0);

  setTransport(async () => new Response(fixture("home.html")));
  res = await POST(request("https://world.nol.com/en/ticket/products/26008189"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unreadable_link");

  setTransport(async () => new Response("Not found", { status: 404 }));
  res = await POST(request("https://world.nol.com/en/ticket/products/99999999"));
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "not_found");

  setTransport(async () => new Response("<title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge" } }));
  res = await POST(request("https://world.nol.com/en/ticket/products/26008189"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.provider, "nolworld");
});
