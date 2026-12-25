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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-dice-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseDiceUrl } = await import("../src/customer/studio/research/dice.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { INTAKE_LIMITS, setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/dice/${name}`, import.meta.url), "utf8");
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

test("recognizes DICE event paths, short links, and rejects browse/artist/venue/lookalikes", () => {
  const hex = parseDiceUrl("https://www.dice.fm/event/6b249f71c26bea00019dd01a?cid=123");
  assert.equal(hex?.kind, "event");
  assert.equal(hex.id, "6b249f71c26bea00019dd01a");
  assert.equal(hex.url, "https://dice.fm/event/6b249f71c26bea00019dd01a");

  const slug = parseDiceUrl("dice.fm/event/2ow7bp-fat-evil-children-solo-acoustic-set-8th-jan-the-elephants-head-london-tickets");
  assert.equal(slug?.kind, "event");
  assert.equal(slug.id, "2ow7bp");
  assert.equal(slug.canonicalId, "dice:event:2ow7bp");

  const short = parseDiceUrl("https://link.dice.fm/abcXYZ");
  assert.equal(short?.kind, "event");
  assert.equal(short.shortLink, true);
  assert.equal(short.url, "https://link.dice.fm/abcXYZ");

  for (const path of ["/", "/browse/london-54d8a23438fe5d27d500001c", "/artist/fat-evil-children-ll2gr", "/venue/the-elephants-head-6dd93", "/search?query=london"]) {
    assert.equal(parseDiceUrl(`https://dice.fm${path}`)?.kind, "not_event", path);
  }
  for (const bad of ["https://dice.com/event/123", "https://notdice.fm/event/123", "https://dice.fm.evil.example/event/123"]) {
    assert.equal(parseDiceUrl(bad), undefined, bad);
  }
});

test("deduplicates www.dice.fm and dice.fm event links with query strings in bulk paste (#141)", () => {
  const parsed = parseBatchPaste("www.dice.fm/event/2ow7bp-show?utm_campaign=x\nhttps://dice.fm/event/2ow7bp-show");
  assert.equal(parsed.duplicateCount, 1);
  assert.equal(parsed.validCount, 1);
});

test("resolves dice.fm id redirect and link.dice.fm short links within INTAKE_LIMITS.redirects and blocks non-event targets", async () => {
  assert.equal(INTAKE_LIMITS.redirects, 3);
  setTransport(async (url) => {
    pageCalls.push(url.href);
    if (url.hostname === "link.dice.fm") {
      return new Response(null, { status: 307, headers: { location: "https://dice.fm/event/6b249f71c26bea00019dd01a" } });
    }
    if (url.pathname === "/event/6b249f71c26bea00019dd01a") {
      return new Response(null, {
        status: 308,
        headers: { location: "https://dice.fm/event/2ow7bp-fat-evil-children-solo-acoustic-set-8th-jan-the-elephants-head-london-tickets" },
      });
    }
    return new Response(fixture("free-single-artist.html"));
  });

  const res = await POST(request("https://link.dice.fm/AbCd12"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Fat, Evil Children (solo acoustic set)");
  assert.equal(event.sourceUrl, "https://dice.fm/event/2ow7bp-fat-evil-children-solo-acoustic-set-8th-jan-the-elephants-head-london-tickets");
  assert.equal(pageCalls.length, 3);

  // Short link redirecting to browse directory stops before fetching browse page
  pageCalls = [];
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(null, { status: 307, headers: { location: "https://dice.fm/browse/london-54d8a23438fe5d27d500001c" } });
  });
  const browseRedirect = await POST(request("https://link.dice.fm/browse"));
  assert.equal(browseRedirect.status, 422);
  assert.equal((await browseRedirect.json()).error.code, "unsupported_url");
  assert.equal(pageCalls.length, 1);
});

test("maps live single-artist capture and synthetic multi-artist, sold-out, and cancelled DICE fixtures", async () => {
  setTransport(async () => new Response(fixture("free-single-artist.html")));
  const liveRes = await POST(request("https://dice.fm/event/2ow7bp-fat-evil-children-solo-acoustic-set-8th-jan-the-elephants-head-london-tickets"));
  assert.equal(liveRes.status, 200);
  const single = await liveRes.json();
  assert.equal(single.type, "concert");
  assert.equal(single.venue, "The Elephants Head");
  assert.equal(single.city, "London");
  assert.equal(single.dateISO, "2027-01-08");
  assert.equal(single.facts.find((f) => f.id === "lineup")?.label, "Fat, Evil Children");
  assert.equal(single.facts.find((f) => f.id === "doors")?.label, "Doors 19:30");
  assert.equal(single.facts.find((f) => f.id === "price")?.label, "Free");
  assert.equal(single.facts.find((f) => f.id === "date")?.source, "DICE");

  // Multi-artist + paid GBP range
  setTransport(async () => new Response(fixture("multi-artist-paid.synthetic.html")));
  const multi = await (await POST(request("https://dice.fm/event/9xy4kp-glass-harbour-london-tickets"))).json();
  assert.equal(multi.facts.find((f) => f.id === "lineup")?.label, "Glass Harbour · Velvet Static · DJ Echo");
  assert.equal(multi.facts.find((f) => f.id === "price")?.label, "£18–£32");
  assert.equal(multi.facts.find((f) => f.id === "doors")?.label, "Doors 19:00");

  // Sold out
  setTransport(async () => new Response(fixture("sold-out.synthetic.html")));
  const soldOut = await (await POST(request("https://dice.fm/event/4ab9cd-late-basement-set-tickets"))).json();
  assert.equal(soldOut.facts.find((f) => f.id === "status")?.label, "Sold out");
  assert.equal(soldOut.facts.find((f) => f.id === "price")?.label, "$24 · Sold out");

  // Cancelled
  setTransport(async () => new Response(fixture("cancelled.synthetic.html")));
  const cancelled = await (await POST(request("https://dice.fm/event/8zz1ab-cancelled-club-night-tickets"))).json();
  assert.equal(cancelled.facts.find((f) => f.id === "status")?.label, "Cancelled");
});

test("refuses non-event DICE pages with 0 fetch and never falls back to title-only stubs on missing JSON-LD", async () => {
  for (const url of [
    "https://dice.fm/browse/london-54d8a23438fe5d27d500001c",
    "https://dice.fm/artist/fat-evil-children-ll2gr",
    "https://dice.fm/venue/the-elephants-head-6dd93",
  ]) {
    const res = await POST(request(url));
    assert.equal(res.status, 422, url);
    assert.equal((await res.json()).error.code, "unsupported_url");
  }
  assert.equal(pageCalls.length, 0);

  // Page missing JSON-LD must not become a title-only stub
  setTransport(async () => new Response("<title>Popular Events & Gigs in London | DICE</title>"));
  const bad = await POST(request("https://dice.fm/event/1234ab-broken-event"));
  assert.equal(bad.status, 422);
  assert.equal((await bad.json()).error.code, "unreadable_link");
});
