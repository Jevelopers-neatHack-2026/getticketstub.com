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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-district-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseDistrictUrl } = await import("../src/customer/studio/research/district.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/district/${name}`, import.meta.url), "utf8");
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

test("recognizes District -buy-tickets URLs on .in and .ae and refuses home/listings/categories/venue-guide/movies/dining", () => {
  const inEv = parseDistrictUrl("https://district.in/events/shreya-ghoshal-the-unstoppable-india-tour-delhi-buy-tickets?ref=app");
  assert.equal(inEv?.kind, "event");
  assert.equal(inEv.url, "https://www.district.in/events/shreya-ghoshal-the-unstoppable-india-tour-delhi-buy-tickets");

  const aeEv = parseDistrictUrl("https://www.district.ae/events/al-rafaelo-live-at-troy-dubai-buy-tickets");
  assert.equal(aeEv?.kind, "event");
  assert.equal(aeEv.region, "ae");

  for (const nonEvent of [
    "https://www.district.in/",
    "https://www.district.ae/events/",
    "https://www.district.in/events/comedy",
    "https://www.district.in/events/indira-gandhi-arena/venue-guide",
    "https://www.district.in/movies/some-film-tickets",
    "https://www.district.in/dining/restaurant-name",
  ]) {
    assert.equal(parseDistrictUrl(nonEvent)?.kind, "not_event", nonEvent);
  }
  assert.equal(parseDistrictUrl("https://district.evil.example/events/show-buy-tickets"), undefined);
});

test("deduplicates bare and www district.in links in bulk paste (#141)", () => {
  const pasted = parseBatchPaste([
    "https://district.in/events/shreya-ghoshal-the-unstoppable-india-tour-delhi-buy-tickets",
    "https://www.district.in/events/shreya-ghoshal-the-unstoppable-india-tour-delhi-buy-tickets?src=web",
  ].join("\n"));
  assert.equal(pasted.validCount, 1);
  assert.equal(pasted.duplicateCount, 1);
});

test("batch paste keeps the same event slug in both regions while collapsing host aliases", () => {
  const path = "/events/shared-show-buy-tickets";
  const pasted = parseBatchPaste([
    `https://district.in${path}`,
    `https://www.district.in${path}?src=web`,
    `https://district.ae${path}`,
    `https://www.district.ae${path}?src=web`,
  ].join("\n"), () => undefined);

  assert.equal(pasted.validCount, 2);
  assert.equal(pasted.invalidCount, 0);
  assert.equal(pasted.duplicateCount, 2);
  assert.deepEqual(pasted.rows.map((row) => row.originalText), [
    `https://district.in${path}`,
    `https://district.ae${path}`,
  ]);
  assert.notEqual(pasted.rows[0].dedupeKey, pasted.rows[1].dedupeKey);
});

test("the same UTC instant maps to different regional dates and canonical fact sources", async () => {
  const event = {
    "@context": "https://schema.org",
    "@type": "Event",
    name: "Shared Show",
    startDate: "2026-11-01T19:00:00.000Z",
    location: { "@type": "Place", name: "The Hall" },
  };
  const html = `<script type="application/ld+json">${JSON.stringify(event)}</script>`;
  setTransport(async () => new Response(html, { status: 200 }));

  for (const [region, date] of [["in", "2026-11-02"], ["ae", "2026-11-01"]]) {
    const canonical = `https://www.district.${region}/events/shared-show-buy-tickets`;
    const res = await POST(request(`https://district.${region}/events/shared-show-buy-tickets?ref=test`));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.dateISO, date);
    const dateFact = body.facts.find((fact) => fact.id === "date");
    assert.equal(dateFact?.value, date);
    assert.equal(dateFact?.source, "District");
    assert.equal(dateFact?.sourceUrl, canonical);
  }
});

test("Indian comma addresses and structured locality yield one consistent city fact", async () => {
  const canonical = "https://www.district.in/events/shared-show-buy-tickets";
  for (const address of [
    "The Hall, Bengaluru, Karnataka 560001, India",
    { "@type": "PostalAddress", streetAddress: "The Hall, Bengaluru, Karnataka 560001, India", addressLocality: "Bengaluru", addressRegion: "Karnataka", postalCode: "560001", addressCountry: "India" },
  ]) {
    const event = {
      "@context": "https://schema.org",
      "@type": "Event",
      name: "Shared Show",
      startDate: "2026-11-01T19:00:00.000Z",
      location: { "@type": "Place", name: "The Hall", address },
    };
    setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(event)}</script>`, { status: 200 }));
    const res = await POST(request(canonical));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.city, "Bengaluru");
    const cityFacts = body.facts.filter((fact) => fact.id === "city");
    assert.equal(cityFacts.length, 1);
    assert.equal(cityFacts[0].label, body.city);
    assert.equal(cityFacts[0].value, body.city);
    assert.equal(cityFacts[0].source, "District");
    assert.equal(cityFacts[0].sourceUrl, canonical);
  }
});

test("maps India and UAE 2026-12-24 captures plus late-night GST local date crossing, stripping '| City' suffix", async () => {
  setTransport(async () => new Response(fixture("shreya-ghoshal.capture.html"), { status: 200 }));
  const inRes = await POST(request("https://www.district.in/events/shreya-ghoshal-the-unstoppable-india-tour-delhi-buy-tickets"));
  assert.equal(inRes.status, 200);
  const shreya = await inRes.json();
  assert.equal(shreya.title, "Shreya Ghoshal - The Unstoppable India Tour");
  assert.equal(shreya.dateISO, "2027-02-14");
  assert.equal(shreya.venue, "Indira Gandhi Arena");
  assert.equal(shreya.city, "New Delhi");
  assert.equal(shreya.facts.find((f) => f.id === "date")?.source, "District");

  setTransport(async () => new Response(fixture("al-rafaelo-dubai.capture.html"), { status: 200 }));
  const aeRes = await POST(request("https://www.district.ae/events/al-rafaelo-live-at-troy-dubai-buy-tickets"));
  assert.equal(aeRes.status, 200);
  const dubai = await aeRes.json();
  assert.equal(dubai.title, "Al Rafaelo - Live at Troy Dubai");
  assert.equal(dubai.dateISO, "2026-10-17");
  assert.equal(dubai.venue, "TROY Dubai");
  assert.equal(dubai.city, "Dubai");

  setTransport(async () => new Response(fixture("late-night-gst.synthetic.html"), { status: 200 }));
  const gstRes = await POST(request("https://www.district.ae/events/late-set-dubai-buy-tickets"));
  assert.equal(gstRes.status, 200);
  const late = await gstRes.json();
  assert.equal(late.dateISO, "2026-11-02", "21:30Z is 01:30 GST next morning");
});

test("refuses movies/dining/listings pre-fetch, rejects non-event HTML, and returns 404 not_found on missing event", async () => {
  for (const blocked of [
    "https://www.district.in/movies/some-movie",
    "https://www.district.in/dining/some-bistro",
    "https://www.district.ae/events/",
  ]) {
    const res = await POST(request(blocked));
    assert.equal(res.status, 422, blocked);
  }
  assert.deepEqual(pageCalls, []);

  setTransport(async () => new Response(fixture("events-listing.capture-shape.html"), { status: 200 }));
  const listingRes = await POST(request("https://www.district.ae/events/listing-only-buy-tickets"));
  assert.equal(listingRes.status, 422);

  for (const nonEventFixture of ["home.synthetic.html", "movie.synthetic.html", "dining.synthetic.html"]) {
    setTransport(async () => new Response(fixture(nonEventFixture), { status: 200 }));
    const res = await POST(request("https://www.district.in/events/non-event-fallback-buy-tickets"));
    assert.equal(res.status, 422, nonEventFixture);
    assert.equal((await res.json()).error.code, "unreadable_link", nonEventFixture);
  }

  setTransport(async () => new Response(fixture("not-found-404.synthetic.html"), { status: 404 }));
  const res404 = await POST(request("https://www.district.ae/events/missing-show-buy-tickets"));
  assert.equal(res404.status, 404);
  const body404 = await res404.json();
  assert.equal(body404.error.code, "not_found");

  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response("<title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge" } });
  });
  const cfRes = await POST(request("https://www.district.in/events/shreya-ghoshal-the-unstoppable-india-tour-delhi-buy-tickets"));
  assert.equal(cfRes.status, 422);
  const cfBody = await cfRes.json();
  assert.equal(cfBody.error.code, "access_restricted");
  assert.equal(cfBody.fallback.provider, "district");
  assert.equal(pageCalls.length, 1);
});
