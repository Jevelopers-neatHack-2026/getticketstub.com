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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-generic-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { cleanEventName, cleanTitleFallback } = await import("../src/customer/studio/research/names.ts");
const { guessDateRangeFromText, localCalendarDate, localDateInTimeZone } = await import("../src/customer/studio/research/dates.ts");
const { PROVIDERS, restrictedNonEventRefusal } = await import("../src/customer/studio/research/access.ts");
const { RESTRICTED_PROVIDER_IDS, RESEARCH_PROVIDER_IDS } = await import("../src/customer/studio/research/providerIds.ts");
const { EVENT_SPEC } = await import("../src/server/events.ts");
const { OPS_SPEC } = await import("../src/server/observability/schema.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/generic/${name}`, import.meta.url), "utf8");
const request = (url) => new Request("http://localhost/api/research", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ url }),
});
const oldFetch = globalThis.fetch;

beforeEach(() => {
  process.env.TICKETSTUB_RUNTIME_MODE = "live";
  setTransport(async () => { throw new Error("Unexpected page request"); });
  globalThis.fetch = async (url) => {
    assert.match(String(url), /^https:\/\/(?:customer-)?geocoding-api\.open-meteo\.com\//);
    return Response.json({ results: [] });
  };
});

afterEach(() => {
  globalThis.fetch = oldFetch;
  setTransport();
});

test("multi-event homepage and ItemList listing pages are refused without falling back to title", async () => {
  for (const [name, url] of [
    ["meetup-home.html", "https://www.meetup.com/"],
    ["luma-city-itemlist.synthetic.html", "https://luma.com/sf"],
    ["ticketco-listing.html", "https://example.com/no/en"],
  ]) {
    setTransport(async () => new Response(fixture(name)));
    const res = await POST(request(url));
    assert.equal(res.status, 422, name);
    const body = await res.json();
    assert.equal(body.error.code, "unsupported_url", name);
    assert.match(body.error.message, /lists several events/i, name);
  }
});

test("single-event page with embedded related events selects the event matching canonical URL", async () => {
  setTransport(async () => new Response(fixture("related-events-canonical.synthetic.html")));
  const res = await POST(request("https://example.com/events/main-show"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Main Show");
  assert.equal(event.dateISO, "2026-12-05");
  assert.equal(event.venue, "Metro");
  assert.equal(event.city, "Chicago");
});

test("researchEvent imports the page and valid enrichment despite out-of-range model confidence", async (t) => {
  const { researchEvent } = await import("../src/customer/studio/research/client.ts");
  const url = "https://example.com/events/main-show";
  setTransport(async () => new Response(fixture("related-events-canonical.synthetic.html")));
  process.env.ANTHROPIC_API_KEY = "test-only";
  t.after(() => { delete process.env.ANTHROPIC_API_KEY; });
  const weatherFetch = globalThis.fetch;
  globalThis.fetch = async (path, init) => {
    if (path === "/api/research") return POST(new Request(new URL(path, "http://localhost"), init));
    if (path !== "https://api.anthropic.com/v1/messages") return weatherFetch(path, init);
    const items = [-0.1, 1.1, 0, 1].map(confidence => ({
      id: "other", label: `Note ${confidence}`, value: `Value ${confidence}`, confidence,
    }));
    return Response.json({ content: [{ type: "text", text: JSON.stringify(items) }] });
  };

  const event = await researchEvent({ url });
  assert.equal(event.title, "Main Show");
  assert.deepEqual(event.facts.filter(f => f.label.startsWith("Note ")).map(f => [f.label, f.confidence]), [
    ["Note 0", 0], ["Note 1", 0.5],
  ]);
});

test("Festival schema.org @type is recognized as a multi-day concert event", async () => {
  setTransport(async () => new Response(fixture("festival.synthetic.html")));
  const res = await POST(request("https://example.com/events/auckland-folk"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.type, "concert");
  assert.equal(event.title, "Auckland Folk Festival 2027");
  assert.equal(event.dateISO, "2027-01-29");
  assert.equal(event.facts.find((f) => f.id === "date_range")?.value, "2027-01-29 – 2027-02-01");
});

test("name cleanup strips ticketer boilerplate without damaging legitimate titles", () => {
  assert.equal(cleanEventName("Tickets for Indie Night"), "Indie Night");
  assert.equal(cleanEventName("neatHack · Luma"), "neatHack");
  assert.equal(cleanEventName("Midnight Echo | TicketWeb – The Fillmore"), "Midnight Echo");
  assert.equal(cleanEventName("Select tickets – Minety Music Festival 2027"), "Minety Music Festival 2027");
  assert.equal(cleanTitleFallback("Select tickets – Minety Music Festival 2027 – Salud's Field"), "Minety Music Festival 2027");
  assert.equal(cleanTitleFallback("neatHack · San Francisco"), "neatHack");

  // Legitimate titles containing "Tickets" or "|" stay intact.
  assert.equal(cleanEventName("Two Tickets to Paradise"), "Two Tickets to Paradise");
  assert.equal(cleanEventName("Tickets Please Live"), "Tickets Please Live");
  assert.equal(cleanEventName("Bass | Drum Night"), "Bass | Drum Night");
  assert.equal(cleanEventName("Luma Light Show"), "Luma Light Show");
  assert.equal(cleanEventName("Select Tickets Tour"), "Select Tickets Tour");
});

test("localCalendarDate and localDateInTimeZone preserve event-local dates and reject invalid zones", () => {
  assert.equal(localDateInTimeZone("2026-10-15T01:00:00Z", "America/New_York"), "2026-10-14");
  assert.equal(localDateInTimeZone("2026-10-15T23:00:00Z", "Europe/Berlin"), "2026-10-16");
  assert.equal(localDateInTimeZone("2026-10-15T01:00:00Z", "Invalid/Zone"), undefined);
  assert.equal(localCalendarDate("2026-10-15T01:00:00Z", "America/New_York"), "2026-10-14");
  assert.equal(localCalendarDate("2026-10-15T23:00:00+0000", "Europe/Berlin"), "2026-10-16");
  assert.equal(localCalendarDate("2026-10-15T18:00:00-05:00", "America/New_York"), "2026-10-15");
});

test("date-range guessing handles English, European dotted, and ISO ranges and rejects impossible dates", () => {
  assert.deepEqual(guessDateRangeFromText("SciPy · July 13–19, 2026"), { startISO: "2026-07-13", endISO: "2026-07-19" });
  assert.deepEqual(guessDateRangeFromText("13–19 July 2026"), { startISO: "2026-07-13", endISO: "2026-07-19" });
  assert.deepEqual(guessDateRangeFromText("July 28 – August 2, 2026"), { startISO: "2026-07-28", endISO: "2026-08-02" });
  assert.deepEqual(guessDateRangeFromText("Festival 15. - 18.10.2026"), { startISO: "2026-10-15", endISO: "2026-10-18" });
  assert.deepEqual(guessDateRangeFromText("15.10.2026"), { startISO: "2026-10-15" });
  assert.equal(guessDateRangeFromText("30.02.2026"), undefined);
  assert.equal(guessDateRangeFromText("February 30, 2026"), undefined);
});

test("title fallback parses middot separator and European date range", async () => {
  setTransport(async () => new Response("<title>Alpine Fest · 15. - 18.10.2026 · Bern</title>"));
  const res = await POST(request("https://example.com/alpine-fest"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Alpine Fest");
  assert.equal(event.dateISO, "2026-10-15");
  assert.equal(event.facts.find((f) => f.id === "date_range")?.value, "2026-10-15 – 2026-10-18");
});

test("2xx challenge pages never become a title stub", async () => {
  for (const body of [
    "<title>Just a moment...</title><script src=\"https://challenges.cloudflare.com/turnstile/v0/api.js\"></script>",
    "<title>Attention Required! | Cloudflare</title><p>Checking your browser before accessing</p>",
  ]) {
    setTransport(async () => new Response(body, { status: 200 }));
    const res = await POST(request("https://example.com/event"));
    assert.equal(res.status, 422);
    const json = await res.json();
    assert.equal(json.error.code, "access_restricted");
  }
});

for (const [file, url, expected] of [
  ["humanitix.html", "https://events.humanitix.com/ernest-aines-slow-roll-chicago", { title: "Ernest Aines (Chicago)", dateISO: "2027-02-02", venue: "Wicker Park Lutheran Church", city: "Chicago" }],
  ["tickettailor.html", "https://www.tickettailor.com/events/minetymusicfestival/2297455", { title: "Minety Music Festival 2027", dateISO: "2027-07-01", venue: "Salud's Field, Mile Straight Corner, The Common, Minety, Wiltshire.", city: undefined }],
  ["fever.synthetic.html", "https://feverup.com/m/123456", { title: "Candlelight: A Tribute to Coldplay", dateISO: "2026-11-14", venue: "St. Ann & the Holy Trinity Church", city: "Brooklyn" }],
  ["vividseats.synthetic.html", "https://www.vividseats.com/arsenal-tickets/production/12345", { title: "Arsenal vs Chelsea", dateISO: "2026-11-22", venue: "Emirates Stadium", city: "London" }],
  ["songkick.synthetic.html", "https://www.songkick.com/concerts/12345-fontaines-dc", { title: "Fontaines D.C.", dateISO: "2026-11-23", venue: "Alexandra Palace", city: "London" }],
  ["../fatsoma/manchester-halloween.capture.html", "https://www.fatsoma.com/e/7724m810/project-halloween", { title: "PROJECT HALLOWEEN presents SEBS SOLD OUT Manchester's Biggest Halloween Event! 10,000 People!", dateISO: "2026-10-29", venue: "Mayfield Depot Home Of The Warehouse Project", city: "Manchester" }],
  ["../weezevent/reims2026.capture.html", "https://my.weezevent.com/REIMS2026", { title: "BROC' LAND GEEK - REIMS 2026", dateISO: "2026-09-27", venue: "HALLE DU BOULINGRIN", city: "Reims" }],
  ["../ticketino/ch.synthetic.html", "https://www.ticketino.com/de/Event/Zurich-Wine-Festival/217466", { title: "Zurich Wine Festival 2026", dateISO: "2026-10-15", venue: "Papiersaal Zürich", city: "Zurich" }],
  ["../district/shreya-ghoshal.capture.html", "https://www.district.in/events/shreya-ghoshal-the-unstoppable-india-tour-delhi-buy-tickets", { title: "Shreya Ghoshal - The Unstoppable India Tour", dateISO: "2027-02-14", venue: "Indira Gandhi Arena", city: "New Delhi" }],
  ["../fienta/boston.synthetic.html", "https://fienta.com/boston-arimissioon", { title: "Health3-2-1 Business Mission to Boston", dateISO: "2026-10-18", venue: undefined, city: "Boston" }],
  ["../puntoticket/santander-arena.synthetic.html", "https://www.puntoticket.com/the-gathering-2026", { title: "The Gathering en Santander Arena", dateISO: "2026-10-17", venue: "Santander Arena", city: "Santiago" }],
  ["../ticketbud/milwaukee-krampusnacht.synthetic.html", "https://milwaukeekrampusnacht.ticketbud.com/milwaukee-krampusnacht-2026", { title: "Milwaukee Krampusnacht 2026", dateISO: "2026-12-05", venue: "Brewery District", city: "Milwaukee" }],
  ["../eventbee/blood-bite.html", "https://www.eventbee.com/v/blood-bite-a-vampire-masquerade/event?eid=279423392", { title: "Blood & Bite: A Vampire Masquerade", dateISO: "2026-10-17", venue: "The Mothership", city: "Troy" }],
  ["../moshtix/au-folk-awards.html", "https://www.moshtix.com.au/v2/event/australian-folk-music-awards-2026/196961", { title: "AUSTRALIAN FOLK MUSIC AWARDS 2026", dateISO: "2026-10-21", venue: "Brunswick Ballroom", city: "Melbourne" }],
  ["../nolworld/plave-incheon.html", "https://world.nol.com/en/ticket/places/26000643/products/26008189", { title: "2026 PLAVE World Tour [KEEP IT MANIC] in Incheon", dateISO: "2026-09-12", venue: "Incheon Munhak Main Stadium", city: "Incheon" }],
  ["../eplus/four-performances.synthetic.html", "https://eplus.jp/sf/detail/0228060001", { title: "米村でんじろう でんじろう先生のドキドキわくわくサイエンスショーPart2", dateISO: "2026-10-25", venue: "ザ･ヒロサワ･シティ会館 大ホール", city: "筑西市" }],
  ["../thaiticketmajor/bigbang-bangkok.synthetic.html", "https://www.thaiticketmajor.com/concert/bigbang-2026-2027-world-tour-xx-cosmos-in-bangkok.html", { title: "BIGBANG 2026-2027 WORLD TOUR < XX : COSMOS > IN BANGKOK", dateISO: "2026-11-07", venue: "ราชมังคลากีฬาสถาน", city: "Bangkok" }],
]) test(`platform regression fixture ${file} parses offline`, async () => {
  setTransport(async () => new Response(fixture(file)));
  const res = await POST(request(url));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, expected.title);
  assert.equal(event.dateISO, expected.dateISO);
  assert.equal(event.venue, expected.venue);
  assert.equal(event.city, expected.city);
});

test("entity-encoded JSON-LD script type parses on generic page path (#151 / #180)", async () => {
  setTransport(async () => new Response(fixture("../ticketino/ch.synthetic.html")));
  const res = await POST(request("https://example.com/entity-encoded-event"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Zurich Wine Festival 2026");
  assert.equal(event.dateISO, "2026-10-15");
  assert.equal(event.venue, "Papiersaal Zürich");
  assert.equal(event.city, "Zurich");
});

test("saved platform home-page fixtures never yield stubs (#151 / #185 / #190 / #193)", async () => {
  for (const [file, url] of [
    ["../moshtix/au-home.html", "https://www.moshtix.com.au/v2/event/home-only/999"],
    ["../fatsoma/home.capture-shape.html", "https://www.fatsoma.com/e/00000000/home-only"],
    ["../weezevent/corporate-home.capture-shape.html", "https://my.weezevent.com/corporate-home"],
  ]) {
    setTransport(async () => new Response(fixture(file)));
    const res = await POST(request(url));
    assert.equal(res.status, 422, file);
  }
});

test("shared providerIds list drives access registry and telemetry schemas", () => {
  assert.deepEqual(PROVIDERS.map((p) => p.id), [...RESTRICTED_PROVIDER_IDS]);
  assert.equal(EVENT_SPEC.intake_rejected.provider, RESEARCH_PROVIDER_IDS);
  assert.equal(OPS_SPEC.api_request.provider, RESEARCH_PROVIDER_IDS);
  assert.ok(restrictedNonEventRefusal(new URL("https://ra.co/events/us/newyork")));
  assert.equal(restrictedNonEventRefusal(new URL("https://ra.co/events/2200000")), undefined);
});

test("Help/FAQ keeps generic wording and does not advertise regression platforms as dedicated integrations", () => {
  const faq = readFileSync(new URL("../src/app/help/faq.tsx", import.meta.url), "utf8");
  assert.match(faq, /any event page with event data/);
  for (const name of ["Vivid Seats", "Humanitix", "Ticket Tailor", "Fever", "Songkick"]) {
    assert.ok(!faq.includes(name), `FAQ should not advertise ${name}`);
  }
});

test("a typed mainEntity reference preserves concert classification in either graph order", async () => {
  const page = { "@type": "WebPage", mainEntity: { "@type": "Event", "@id": "#show" } };
  const event = { "@type": "MusicEvent", "@id": "#show", name: "Winter", startDate: "2026-12-25" };
  for (const graph of [[page, event], [event, page]]) {
    const data = { "@context": "https://schema.org", "@graph": graph };
    setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(data)}</script>`));
    const response = await POST(request("https://example.com/events/winter"));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).type, "concert");
  }
});

test("generic research ignores surrounding date whitespace in repeated events", async () => {
  const url = "https://example.com/events/winter";
  const event = { "@type": "Event", name: "Winter", startDate: "2026-12-25", endDate: "2026-12-26", url };
  const copy = { ...event, startDate: " 2026-12-25 ", endDate: " 2026-12-26 " };
  for (const other of [copy, { ...copy, startDate: " 2026-12-25T20:00:00 " }, { ...copy, endDate: " 2026-12-27 " }]) {
    for (const events of [[event, other], [other, event]]) {
      setTransport(async () => new Response(events.map((entry) =>
        `<script type="application/ld+json">${JSON.stringify(entry)}</script>`).join("")));
      const response = await POST(request(url));
      const body = await response.json();
      if (other === copy) {
        assert.equal(response.status, 200);
        assert.equal(body.dateISO, event.startDate);
      } else {
        assert.equal(response.status, 422);
      }
    }
  }
});

test("generic event IDs resolve a relative HTML base against the final redirect URL", async () => {
  const requested = "https://example.com/start";
  setTransport(async (url) => {
    if (url.href === requested) return new Response(null, { status: 302, headers: { location: "/2026/landing" } });
    return new Response(`<base href="shows/"><link rel="canonical" href="https://example.com/2026/shows/summer">
      <script type="application/ld+json">${JSON.stringify([
        { "@type": "Event", "@id": "winter", name: "Winter", startDate: "2026-12-01" },
        { "@type": "Event", "@id": "summer", name: "Summer", startDate: "2026-07-01" },
      ])}</script>`);
  });
  const res = await POST(request(requested));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Summer");
  assert.equal(event.sourceUrl, requested);
});

test("a nested requested URL wins over the redirect destination in a generic listing", async () => {
  const requested = "https://example.com/summer";
  setTransport(async (url) => {
    if (url.href === requested) return new Response(null, { status: 302, headers: { location: "/winter" } });
    return new Response(`<script type="application/ld+json">${JSON.stringify([
      { "@type": "Event", url: [{ "@id": "/summer" }], name: "Summer", startDate: "2026-07-01" },
      { "@type": "Event", url: "/winter", name: "Winter", startDate: "2026-12-01" },
    ])}</script>`);
  });
  const res = await POST(request(requested));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Summer");
  assert.equal(event.sourceUrl, requested);
});

test("redirect selection preserves the type supplied by a separate event description", async () => {
  const requested = "https://example.com/summer";
  const event = { "@id": "#show", "@type": "MusicEvent", name: "Summer", startDate: "2026-07-01", url: "/summer" };
  const page = { "@type": "WebPage", mainEntity: { "@id": "#show", "@type": "Event" } };
  const other = { "@type": "Event", name: "Winter", startDate: "2026-12-01", url: "/winter" };
  for (const graph of [[page, event, other], [other, event, page]]) {
    setTransport(async (url) => url.href === requested
      ? new Response(null, { status: 302, headers: { location: "/winter" } })
      : new Response(`<script type="application/ld+json">${JSON.stringify({ "@graph": graph })}</script>`));
    const response = await POST(request(requested));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.title, "Summer");
    assert.equal(body.type, "concert");
  }
});
