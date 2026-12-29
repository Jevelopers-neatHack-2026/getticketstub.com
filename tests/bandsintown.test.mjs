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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-bandsintown-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { bandsintownEvent, parseBandsintownUrl } = await import("../src/customer/studio/research/bandsintown.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/bandsintown/${name}`, import.meta.url), "utf8");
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

test("recognizes Bandsintown /e/ and /z/ links, parses slug fallback titles, and refuses artist/venue/city/lookalikes", () => {
  const ev = parseBandsintownUrl("https://bandsintown.com/e/1054321-fontaines-dc-at-alexandra-palace?camefrom=257");
  assert.equal(ev?.kind, "event");
  assert.equal(ev.canonicalUrl, "https://www.bandsintown.com/e/1054321");
  assert.equal(ev.fallbackTitle, "Fontaines Dc at Alexandra Palace");

  const zEv = parseBandsintownUrl("https://www.bandsintown.com/z/past-show-at-brixton");
  assert.equal(zEv?.kind, "event");
  assert.equal(zEv.fallbackTitle, "Past Show at Brixton");

  for (const nonEvent of [
    "https://www.bandsintown.com/a/1234-fontaines-dc",
    "https://www.bandsintown.com/v/5678-alexandra-palace",
    "https://www.bandsintown.com/c/london-united-kingdom",
    "https://www.bandsintown.com/",
  ]) {
    assert.equal(parseBandsintownUrl(nonEvent)?.kind, "not_event", nonEvent);
  }
  assert.equal(parseBandsintownUrl("https://evil-bandsintown.com/e/1054321"), undefined);
});

test("deduplicates Bandsintown event IDs across bare/www and query variants in bulk paste (#141)", () => {
  const pasted = parseBatchPaste([
    "https://bandsintown.com/e/1054321-fontaines-dc?affil_code=a",
    "https://www.bandsintown.com/e/1054321?camefrom=257",
  ].join("\n"));
  assert.equal(pasted.validCount, 1);
  assert.equal(pasted.duplicateCount, 1);
});

test("extracts readable MusicEvent with Bandsintown provenance and supported ticketer hand-off", async () => {
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(fixture("readable-concert.synthetic.html"), { status: 200 });
  });
  const res = await POST(request("https://www.bandsintown.com/e/1054321-fontaines-dc-at-alexandra-palace"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Fontaines D.C. at Alexandra Palace");
  assert.equal(event.venue, "Alexandra Palace");
  assert.equal(event.city, "London");
  assert.equal(event.dateISO, "2026-11-23");
  assert.equal(event.facts.find((f) => f.id === "lineup")?.value, "Fontaines D.C., Wunderhorse");
  assert.equal(event.facts.find((f) => f.id === "date")?.source, "Bandsintown");
  const ticketer = event.facts.find((f) => f.id === "ticketer");
  assert.equal(ticketer?.label, "Tickets on Ticketmaster");
  assert.equal(ticketer?.value, "https://www.ticketmaster.co.uk/event/35006012345");
});

test("Cloudflare 403 fixture returns Bandsintown access_restricted copy + slug prefill without 'Attention Required!'", async () => {
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(fixture("cf-block.synthetic.html"), { status: 403 });
  });
  const res = await POST(request("https://www.bandsintown.com/e/1054321-fontaines-dc-at-alexandra-palace"));
  assert.equal(res.status, 422);
  assert.equal(pageCalls.length, 1, "no retry after Cloudflare challenge");
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.doesNotMatch(body.fallback.title, /Attention Required/i);
  assert.equal(body.fallback.title, "Fontaines Dc at Alexandra Palace");
});

test("refuses Bandsintown artist and city URLs pre-fetch with zero outbound requests", async () => {
  const res = await POST(request("https://www.bandsintown.com/a/1234-fontaines-dc"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "unsupported_url");
  assert.deepEqual(pageCalls, []);
});


test("refuses a lone MusicEvent for a different numeric ID before exposing its facts or offer", async () => {
  const html = fixture("readable-concert.synthetic.html")
    .replaceAll("1054321", "9876543")
    .replaceAll("Fontaines D.C. at Alexandra Palace", "Another Artist at Another Venue")
    .replaceAll("2026-11-23", "2027-04-17");
  const link = parseBandsintownUrl("https://www.bandsintown.com/e/1054321-requested-show");
  assert.notEqual(bandsintownEvent(html, link)?.kind, "ok");
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(html, { status: 200 });
  });
  const res = await POST(request(link.url));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.title, "Requested Show");
  assert.doesNotMatch(JSON.stringify(body), /Another Artist|2027-04-17|35006012345|9876543/);
  assert.equal(pageCalls.length, 1);
});

test("same numeric ID with a different slug, missing URL, and /z/ alias preserve canonical citations", async () => {
  const original = fixture("readable-concert.synthetic.html");
  for (const [input, html] of [
    ["https://bandsintown.com/e/1054321-another-slug", original],
    ["https://bandsintown.com/e/1054321-another-slug", original.replace(/\s*"url": "https:\/\/www\.bandsintown\.com\/e\/1054321-fontaines-dc-at-alexandra-palace",/, "")],
    ["https://bandsintown.com/z/past-show", original],
  ]) {
    setTransport(async (url) => {
      pageCalls.push(url.href);
      return new Response(html, { status: 200 });
    });
    const res = await POST(request(input));
    assert.equal(res.status, 200, input);
    const event = await res.json();
    assert.equal(event.title, "Fontaines D.C. at Alexandra Palace");
    const sourceFacts = event.facts.filter((f) => f.source === "Bandsintown" && f.id !== "ticketer");
    assert.ok(sourceFacts.length > 0);
    for (const fact of sourceFacts) assert.equal(fact.sourceUrl, "https://www.bandsintown.com/e/1054321");
  }
});
