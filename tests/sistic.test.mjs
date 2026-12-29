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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-sistic-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { parseSisticUrl } = await import("../src/customer/studio/research/sistic.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/sistic/${name}`, import.meta.url), "utf8");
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

test("recognizes SISTIC /events/{code} across both hosts and refuses /, /events, and lookalikes", () => {
  for (const host of ["sistic.com.sg", "www.sistic.com.sg"]) {
    const link = parseSisticUrl(`https://${host}/events/westlife0226?utm=1`);
    assert.equal(link?.kind, "event");
    assert.equal(link.url, "https://www.sistic.com.sg/events/westlife0226");
  }
  for (const path of ["/", "/events", "/events/", "/about", "/events/a/b"]) {
    assert.equal(parseSisticUrl(`https://www.sistic.com.sg${path}`)?.kind, "not_event", path);
  }
  for (const url of [
    "https://sistic.com.sg.evil.example/events/westlife0226",
    "https://notsistic.com.sg/events/westlife0226",
  ]) {
    assert.equal(parseSisticUrl(url), undefined, url);
  }
});

test("Westlife dateless fixture keeps full title 'Westlife - A Gala Evening' in SISTIC manual fallback with no guessed date", async () => {
  setTransport(async () => new Response(fixture("westlife.synthetic.html")));
  const res = await POST(request("https://www.sistic.com.sg/events/westlife0226?utm=1"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.provider, "sistic");
  assert.equal(body.fallback.title, "Westlife - A Gala Evening");
  assert.equal(body.fallback.url, "https://www.sistic.com.sg/events/westlife0226");
});

const structuredPage = (startDate, extra = {}) => `<!doctype html>
  <title>SISTIC, Part of AXS Tickets</title>
  <meta property="og:title" content="SISTIC, Part of AXS Tickets">
  <script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "MusicEvent",
    name: "Midnight Ensemble - A New Year Concert",
    startDate,
    location: { "@type": "Place", name: "Harbour Hall", ...(extra.locality && { address: { "@type": "PostalAddress", addressLocality: extra.locality } }) },
    ...(extra.endDate && { endDate: extra.endDate }),
  })}</script>`;

test("structured SISTIC MusicEvent uses Singapore calendar dates on both sides of the new year", async () => {
  const canonical = "https://www.sistic.com.sg/events/midnight2027";
  for (const [start, date, label] of [
    ["2026-12-31T15:59:00Z", "2026-12-31", "31 Dec 2026"],
    ["2026-12-31T16:01:00Z", "2027-01-01", "1 Jan 2027"],
  ]) {
    setTransport(async (u) => {
      pageCalls.push(u.href);
      return new Response(structuredPage(start));
    });
    const res = await POST(request("https://sistic.com.sg/events/midnight2027?utm=synthetic"));
    assert.equal(res.status, 200);
    const event = await res.json();
    assert.equal(event.title, "Midnight Ensemble - A New Year Concert");
    assert.equal(event.type, "concert");
    assert.equal(event.dateISO, date);
    assert.equal(event.venue, "Harbour Hall");
    assert.equal(event.city, "Singapore");
    assert.equal(event.sourceUrl, canonical);
    const facts = event.facts.filter((f) => f.source === "SISTIC");
    assert.deepEqual(facts.map((f) => f.id), ["date", "venue", "city"]);
    assert.deepEqual(facts.map((f) => f.value), [date, "Harbour Hall", "Singapore"]);
    assert.equal(facts[0].label, label);
    assert.equal(facts[0].kept, true);
    assert.ok(facts.every((f) => f.sourceUrl === canonical && f.provenance === "live"));
  }
  assert.deepEqual(pageCalls, [canonical, canonical]);
});

test("structured SISTIC locality takes precedence and a later end creates a date range", async () => {
  const canonical = "https://www.sistic.com.sg/events/midnight2027";
  setTransport(async () => new Response(structuredPage("2026-12-31T16:01:00Z", {
    locality: "Sentosa",
    endDate: "2027-01-02T16:01:00Z",
  })));
  const res = await POST(request(`${canonical}?ref=synthetic`));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.dateISO, "2027-01-01");
  assert.equal(event.city, "Sentosa");
  assert.equal(event.venue, "Harbour Hall");
  const facts = event.facts.filter((f) => f.source === "SISTIC");
  assert.deepEqual(facts.map((f) => f.id), ["date", "date_range", "venue", "city"]);
  assert.equal(facts[0].kept, true);
  assert.equal(facts[1].value, "2027-01-01 – 2027-01-03");
  assert.equal(facts[1].label, "1 Jan 2027 – 3 Jan 2027");
  assert.equal(facts[3].value, "Sentosa");
  assert.equal(event.sourceUrl, canonical);
  assert.ok(facts.every((f) => f.sourceUrl === canonical && f.provenance === "live"));
});

test("invalid structured start with a preview title offers SISTIC manual entry", async () => {
  const html = structuredPage("not-a-date").replace('content="SISTIC, Part of AXS Tickets"', 'content="Preview Artist - Evening Show"');
  setTransport(async () => new Response(html));
  const res = await POST(request("https://sistic.com.sg/events/midnight2027?utm=synthetic"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.provider, "sistic");
  assert.equal(body.fallback.title, "Preview Artist - Evening Show");
  assert.equal(body.fallback.url, "https://www.sistic.com.sg/events/midnight2027");
});

test("homepage, /events listing, and unknown-code 200 shells never yield a stub", async () => {
  for (const url of ["https://www.sistic.com.sg/", "https://www.sistic.com.sg/events"]) {
    const res = await POST(request(url));
    assert.equal(res.status, 422, url);
    assert.equal((await res.json()).error.code, "unsupported_url", url);
  }
  assert.equal(pageCalls.length, 0);

  for (const name of ["home-shell.synthetic.html", "events-listing.synthetic.html", "unknown-code.synthetic.html"]) {
    setTransport(async () => new Response(fixture(name)));
    const res = await POST(request("https://www.sistic.com.sg/events/zzzz-not-real-9999"));
    assert.equal(res.status, 404, name);
    assert.equal((await res.json()).error.code, "not_found", name);
  }
});

test("SISTIC 403 challenge attributes manual fallback to sistic without retrying", async () => {
  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response("<title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge" } });
  });
  const res = await POST(request("https://www.sistic.com.sg/events/westlife0226"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.provider, "sistic");
  assert.equal(pageCalls.length, 1);
});
