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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-quicket-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseQuicketUrl } = await import("../src/customer/studio/research/quicket.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/quicket/${name}`, import.meta.url), "utf8");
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

test("recognizes Quicket .co.za, .com, and qkt.io short links and refuses organiser/listing/lookalike URLs", () => {
  const za = parseQuicketUrl("https://quicket.com/events/284910-cape-town-indie-night?utm_source=ig");
  assert.equal(za?.kind, "event");
  assert.equal(za.canonicalUrl, "https://www.quicket.co.za/events/284910");
  assert.equal(za.fallbackTitle, "Cape Town Indie Night");

  const short = parseQuicketUrl("https://qkt.io/abc123");
  assert.equal(short?.kind, "event");
  assert.equal(short.shortLink, true);

  for (const nonEvent of [
    "https://www.quicket.co.za/organisers/7361-quicket",
    "https://www.quicket.co.za/events/",
    "https://www.quicket.co.za/",
    "https://www.quicket.com/",
  ]) {
    assert.equal(parseQuicketUrl(nonEvent)?.kind, "not_event", nonEvent);
  }
  assert.equal(parseQuicketUrl("https://quicket.evil.example/events/123"), undefined);
});

test("deduplicates quicket.com and quicket.co.za links on canonical ID in bulk paste (#141)", () => {
  const pasted = parseBatchPaste([
    "https://www.quicket.com/events/284910-cape-town-indie-night",
    "https://www.quicket.co.za/events/284910",
  ].join("\n"));
  assert.equal(pasted.validCount, 1);
  assert.equal(pasted.duplicateCount, 1);
});

test("maps readable SAST fixture, resolves qkt.io safely, refuses organisers without fetch, and handles CF 403 block without retries", async () => {
  setTransport(async () => new Response(fixture("cape-town.synthetic.html"), { status: 200 }));
  const res = await POST(request("https://www.quicket.com/events/284910-cape-town-indie-night"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Cape Town Indie Night");
  assert.equal(event.city, "Cape Town");
  assert.equal(event.dateISO, "2026-11-21", "22:30Z is 00:30 SAST next day");
  assert.equal(event.facts.find((f) => f.id === "date")?.source, "Quicket");

  // Short link redirecting to CF 403 event page stops cleanly on challenge without retrying.
  pageCalls = [];
  setTransport(async (url) => {
    pageCalls.push(url.href);
    if (url.hostname === "qkt.io") {
      return new Response(null, { status: 302, headers: { location: "https://www.quicket.co.za/events/284910-cape-town-indie-night" } });
    }
    return new Response(fixture("cf-challenge.capture-shape.html"), { status: 403, headers: { "cf-mitigated": "challenge" } });
  });
  const cfRes = await POST(request("https://qkt.io/capetown1"));
  assert.equal(cfRes.status, 422);
  assert.equal(pageCalls.length, 2, "qkt.io redirect hop + 1 challenged GET, zero retries");
  const cfBody = await cfRes.json();
  assert.equal(cfBody.error.code, "access_restricted");
  assert.equal(cfBody.fallback.provider, "quicket");
  assert.doesNotMatch(cfBody.fallback?.title ?? "", /Just a moment/i);

  pageCalls = [];
  const orgRes = await POST(request("https://www.quicket.co.za/organisers/7361-quicket"));
  assert.equal(orgRes.status, 422);
  assert.deepEqual(pageCalls, []);

  setTransport(async () => new Response(fixture("organiser-7361.synthetic.html"), { status: 200 }));
  const orgHtmlRes = await POST(request("https://www.quicket.co.za/events/7361-quicket"));
  assert.equal(orgHtmlRes.status, 422);
  assert.equal((await orgHtmlRes.json()).error.code, "unsupported_url");
});

test("normalizes trailing-dot Quicket FQDNs so organiser and listing URLs are refused pre-fetch", async () => {
  const ev = parseQuicketUrl("https://www.quicket.co.za./events/284910-cape-town-indie-night");
  assert.equal(ev?.kind, "event");
  assert.equal(ev.canonicalUrl, "https://www.quicket.co.za/events/284910");

  for (const trailingDotNonEvent of [
    "https://www.quicket.co.za./organisers/7361-quicket",
    "https://www.quicket.com./",
    "https://qkt.io./",
  ]) {
    assert.equal(parseQuicketUrl(trailingDotNonEvent)?.kind, "not_event", trailingDotNonEvent);
    pageCalls = [];
    const res = await POST(request(trailingDotNonEvent));
    assert.equal(res.status, 422, trailingDotNonEvent);
    assert.equal((await res.json()).error.code, "unsupported_url", trailingDotNonEvent);
    assert.deepEqual(pageCalls, []);
  }
});

test("post-fetch non-event og:url takes precedence over event data on both long domains", async () => {
  const event = {
    "@context": "https://schema.org",
    "@type": "MusicEvent",
    name: "Harbour Music Night",
    startDate: "2027-11-20T20:00:00+02:00",
    location: { "@type": "Place", name: "Harbour Hall", address: { "@type": "PostalAddress", addressLocality: "Cape Town", addressCountry: "ZA" } },
  };
  const preview = '<meta property="og:title" content="Harbour Music Night"><meta property="og:description" content="Join us on 20 November 2027 for live music.">';
  const structured = `<script type="application/ld+json">${JSON.stringify(event)}</script>`;

  for (const host of ["www.quicket.co.za", "www.quicket.com"]) {
    const requested = `https://${host}/events/284910-harbour-music-night`;
    for (const identity of ["https://www.quicket.co.za/organisers/7361-quicket", "https://www.quicket.com/events/"]) {
      for (const body of [structured, preview]) {
        pageCalls = [];
        setTransport(async (url) => {
          pageCalls.push(url.href);
          return new Response(`<html><head><meta property="og:url" content="${identity}">${body}</head></html>`);
        });
        const res = await POST(request(requested));
        assert.equal(res.status, 422, `${host} ${identity}`);
        const result = await res.json();
        assert.equal(result.error.code, "unsupported_url");
        assert.equal(result.title, undefined);
        assert.equal(result.facts, undefined);
        assert.deepEqual(pageCalls, ["https://www.quicket.co.za/events/284910-harbour-music-night"]);
      }
    }

    for (const body of [structured, preview]) {
      pageCalls = [];
      setTransport(async (url) => {
        pageCalls.push(url.href);
        return new Response(`<html><head><meta property="og:url" content="${requested}">${body}</head></html>`);
      });
      const res = await POST(request(requested));
      assert.equal(res.status, 200, host);
      const result = await res.json();
      assert.equal(result.title, "Harbour Music Night");
      assert.equal(result.dateISO, "2027-11-20");
      assert.equal(result.sourceUrl, "https://www.quicket.co.za/events/284910");
      const date = result.facts.find((fact) => fact.id === "date");
      assert.equal(date?.source, "Quicket");
      assert.equal(date?.sourceUrl, "https://www.quicket.co.za/events/284910");
      assert.deepEqual(pageCalls, ["https://www.quicket.co.za/events/284910-harbour-music-night"]);
    }
  }
});

test("an ItemList of events remains a listing despite dated preview metadata", async () => {
  const requested = "https://www.quicket.co.za/events/284910-harbour-music-night";
  const listing = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    itemListElement: [
      { "@type": "ListItem", position: 1, item: { "@type": "Event", name: "Harbour Music Night", startDate: "2027-11-20" } },
      { "@type": "ListItem", position: 2, item: { "@type": "Event", name: "Garden Music Night", startDate: "2027-11-21" } },
    ],
  };
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(`<html><head><meta property="og:title" content="Harbour Music Night"><meta property="og:description" content="Join us on 20 November 2027 for live music."><script type="application/ld+json">${JSON.stringify(listing)}</script></head></html>`);
  });
  const res = await POST(request(requested));
  assert.equal(res.status, 422);
  const result = await res.json();
  assert.equal(result.error.code, "unsupported_url");
  assert.equal(result.title, undefined);
  assert.equal(result.facts, undefined);
  assert.deepEqual(pageCalls, [requested]);
});
