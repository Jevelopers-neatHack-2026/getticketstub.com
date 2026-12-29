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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-onthestage-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { onTheStageEvent, parseOnTheStageUrl } = await import("../src/customer/studio/research/onthestage.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { INTAKE_LIMITS, setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/onthestage/${name}`, import.meta.url), "utf8");
let testClient = 0;
const request = (url) =>
  new Request("http://localhost/api/research", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": `192.0.2.${testClient}` },
    body: JSON.stringify({ url }),
  });

const oldFetch = globalThis.fetch;
let pageCalls;

beforeEach(() => {
  // Independent route tests each represent a separate client.
  testClient++;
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

test("canonicalizes .tickets -> .com locally and refuses organisation/home/lookalike URLs", () => {
  const legacy = parseOnTheStageUrl("https://www.onthestage.tickets/show/civic-theatre/hadestown-teen-edition");
  assert.equal(legacy?.kind, "event");
  assert.equal(legacy.canonicalUrl, "https://www.onthestage.com/show/civic-theatre/hadestown-teen-edition");

  for (const nonEvent of [
    "https://www.onthestage.com/",
    "https://www.onthestage.tickets/",
    "https://www.onthestage.com/show/civic-theatre",
    "https://www.onthestage.com/pricing",
  ]) {
    assert.equal(parseOnTheStageUrl(nonEvent)?.kind, "not_event", nonEvent);
  }
  assert.equal(parseOnTheStageUrl("https://onthestage.evil.example/show/a/b"), undefined);
});

test("deduplicates .tickets and .com show URLs in bulk paste (#141)", () => {
  const pasted = parseBatchPaste([
    "https://www.onthestage.tickets/show/civic-theatre/hadestown-teen-edition",
    "https://www.onthestage.com/show/civic-theatre/hadestown-teen-edition?ref=ig",
  ].join("\n"));
  assert.equal(pasted.validCount, 1);
  assert.equal(pasted.duplicateCount, 1);
});

test("asks to choose a performance on multi-performance shows and extracts the selected performance date", async () => {
  assert.equal(INTAKE_LIMITS.redirects, 3);
  setTransport(async () => new Response(fixture("multi-performance.synthetic.html"), { status: 200 }));
  const promptRes = await POST(request("https://www.onthestage.tickets/show/civic-theatre/hadestown-teen-edition"));
  assert.equal(promptRes.status, 422);
  const promptBody = await promptRes.json();
  assert.match(promptBody.error.message, /multiple performances/i);
  assert.match(promptBody.error.message, /2026-11-12/);
  assert.match(promptBody.error.message, /2026-11-14/);

  const selectedRes = await POST(request("https://www.onthestage.com/show/civic-theatre/hadestown-teen-edition?date=2026-11-14"));
  assert.equal(selectedRes.status, 200);
  const event = await selectedRes.json();
  assert.equal(event.title, "Hadestown Teen Edition");
  assert.equal(event.type, "show");
  assert.equal(event.venue, "Civic Theatre");
  assert.equal(event.city, "Chicago");
  assert.equal(event.dateISO, "2026-11-14");
  assert.equal(event.facts.find((f) => f.id === "date")?.source, "On The Stage");
});

test("resolves venue timezone consistently for UTC Z multi-performance shows in both prompting and ?date= selection", async () => {
  const chicagoSubEventUtcHtml = `<!DOCTYPE html><html><head><title>Hadestown | On The Stage</title>
    <script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org",
      "@type": "TheaterEvent",
      name: "Hadestown Teen Edition",
      startDate: "2026-11-13T01:30:00Z",
      location: {
        "@type": "Place",
        name: "Civic Theatre",
        address: { "@type": "PostalAddress", addressLocality: "Chicago", addressRegion: "IL", addressCountry: "US" },
      },
      subEvent: [
        { "@type": "TheaterEvent", name: "Opening Night", startDate: "2026-11-13T01:30:00Z" },
        { "@type": "TheaterEvent", name: "Friday Show", startDate: "2026-11-14T01:30:00Z" },
      ],
    })}</script></head><body></body></html>`;

  const chicagoMultiEventUtcHtml = `<!DOCTYPE html><html><head><title>Hadestown | On The Stage</title>
    <script type="application/ld+json">${JSON.stringify([
      {
        "@context": "https://schema.org",
        "@type": "TheaterEvent",
        name: "Hadestown Teen Edition",
        startDate: "2026-11-13T01:30:00Z",
        location: {
          "@type": "Place",
          name: "Civic Theatre",
          address: { "@type": "PostalAddress", addressLocality: "Chicago", addressRegion: "IL", addressCountry: "US" },
        },
      },
      {
        "@context": "https://schema.org",
        "@type": "TheaterEvent",
        name: "Hadestown Teen Edition",
        startDate: "2026-11-14T01:30:00Z",
        location: {
          "@type": "Place",
          name: "Civic Theatre",
          address: { "@type": "PostalAddress", addressLocality: "Chicago", addressRegion: "IL", addressCountry: "US" },
        },
      },
    ])}</script></head><body></body></html>`;

  for (const [label, html] of [["subEvent", chicagoSubEventUtcHtml], ["multi_event", chicagoMultiEventUtcHtml]]) {
    setTransport(async () => new Response(html, { status: 200 }));

    // Prompt must offer local Chicago dates (2026-11-12, 2026-11-13), NOT UTC dates (2026-11-13, 2026-11-14).
    const promptRes = await POST(request("https://www.onthestage.com/show/civic-theatre/hadestown-teen-edition"));
    assert.equal(promptRes.status, 422, label);
    const promptMsg = (await promptRes.json()).error.message;
    assert.match(promptMsg, /2026-11-12/, label);
    assert.match(promptMsg, /2026-11-13/, label);
    assert.doesNotMatch(promptMsg, /2026-11-14/, label);

    // Selecting ?date=2026-11-12 must match the 2026-11-13T01:30:00Z performance and output dateISO 2026-11-12.
    const pickedRes = await POST(request("https://www.onthestage.com/show/civic-theatre/hadestown-teen-edition?date=2026-11-12"));
    assert.equal(pickedRes.status, 200, label);
    const picked = await pickedRes.json();
    assert.equal(picked.dateISO, "2026-11-12", label);
    assert.equal(picked.city, "Chicago", label);

    // Selecting the UTC date 2026-11-14 must NOT match any Chicago performance.
    const wrongDateRes = await POST(request("https://www.onthestage.com/show/civic-theatre/hadestown-teen-edition?date=2026-11-14"));
    assert.equal(wrongDateRes.status, 422, label);
  }
});

test("asks again for stale date and performance selectors without falling back to Open Graph", async () => {
  const location = {
    "@type": "Place",
    name: "Civic Theatre",
    address: { "@type": "PostalAddress", addressLocality: "Chicago", addressRegion: "IL", addressCountry: "US" },
  };
  // These UTC times fall on the preceding calendar day in Chicago. Two performances
  // share the first local date, followed by four more distinct dates.
  const starts = ["13", "13", "14", "15", "16", "17"].map((day, index) =>
    `2026-11-${day}T0${index === 1 ? 2 : 1}:30:00Z`,
  );
  const performances = starts.map((startDate) => ({ "@type": "TheaterEvent", name: "Performance", startDate }));
  const parent = {
    "@context": "https://schema.org",
    "@type": "TheaterEvent",
    name: "Hadestown Teen Edition",
    startDate: starts[0],
    location,
  };
  const schedules = [
    ["subEvent", { ...parent, subEvent: performances }],
    ["separate records", performances.map((performance, index) => ({
      ...performance,
      name: parent.name,
      ...(index === 0 ? { location } : {}),
    }))],
  ];
  const baseUrl = "https://www.onthestage.com/show/civic-theatre/hadestown-teen-edition";
  const metadata = `<meta property="og:title" content="Fallback Open Graph Title">
    <meta property="og:description" content="Performance on 2026-11-21">`;
  setTransport(async () => new Response(`<!DOCTYPE html><html><head>${metadata}</head></html>`, { status: 200 }));
  const fallbackResponse = await POST(request(`${baseUrl}?date=2026-11-20`));
  assert.equal(fallbackResponse.status, 200);
  const fallback = await fallbackResponse.json();
  assert.equal(fallback.title, "Fallback Open Graph Title");
  assert.equal(fallback.dateISO, "2026-11-21");

  for (const [label, schedule] of schedules) {
    const html = `<!DOCTYPE html><html><head>${metadata}
      <script type="application/ld+json">${JSON.stringify(schedule)}</script></head><body></body></html>`;
    setTransport(async () => new Response(html, { status: 200 }));

    for (const selector of ["date", "performance"]) {
      const context = `${label}, ${selector}`;
      const response = await POST(request(`${baseUrl}?${selector}=2026-11-20`));
      assert.equal(response.status, 422, context);
      const body = await response.json();
      assert.match(body.error.message, /multiple performances/i, context);
      assert.match(body.error.message, /pick the performance/i, context);
      assert.deepEqual(body.error.message.match(/\d{4}-\d{2}-\d{2}/g), [
        "2026-11-12", "2026-11-13", "2026-11-14", "2026-11-15",
      ], context);
      assert.equal(body.title, undefined, context);
      assert.equal(body.dateISO, undefined, context);
      assert.doesNotMatch(JSON.stringify(body), /Fallback Open Graph Title/, context);
    }

    const response = await POST(request(`${baseUrl}?performance=2026-11-16`));
    assert.equal(response.status, 200, label);
    const event = await response.json();
    assert.equal(event.title, parent.name, label);
    assert.equal(event.dateISO, "2026-11-16", label);
    assert.equal(event.venue, "Civic Theatre", label);
    assert.equal(event.city, "Chicago", label);
    assert.equal(event.facts.find((fact) => fact.id === "date")?.source, "On The Stage", label);
  }
});

test("normalizes trailing-dot On The Stage FQDNs so non-event roots are refused pre-fetch", async () => {
  assert.equal(
    parseOnTheStageUrl("https://www.onthestage.tickets./show/civic-theatre/hadestown-teen-edition")?.kind,
    "event",
  );
  for (const trailingDotNonEvent of [
    "https://www.onthestage.com./",
    "https://www.onthestage.tickets./",
    "https://www.onthestage.com./show/civic-theatre",
  ]) {
    assert.equal(parseOnTheStageUrl(trailingDotNonEvent)?.kind, "not_event", trailingDotNonEvent);
    pageCalls = [];
    const res = await POST(request(trailingDotNonEvent));
    assert.equal(res.status, 422, trailingDotNonEvent);
    assert.equal((await res.json()).error.code, "unsupported_url", trailingDotNonEvent);
    assert.deepEqual(pageCalls, []);
  }
});

for (const nested of [true, false]) {
  test(`inherits the explicit show zone through selection and mapping (${nested ? "subEvent" : "separate records"})`, async () => {
    const children = ["02", "03"].map(day => ({
      "@type": "TheaterEvent", name: "Summer Show", startDate: `2026-07-${day}T05:00:00Z`,
    }));
    const parent = {
      ...children[0], timeZone: "America/New_York",
      location: { name: "Civic Theatre", address: { addressRegion: "CA", addressCountry: "US" } },
    };
    const url = "https://www.onthestage.com/show/civic-theatre/summer-show";
    const schedule = nested ? { ...parent, url, subEvent: children } : [parent, children[1]];
    setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(schedule)}</script>`));
    const prompt = await POST(request(url));
    assert.equal(prompt.status, 422);
    assert.match((await prompt.json()).error.message, /2026-07-02, 2026-07-03/);
    const picked = await POST(request(url + "?date=2026-07-03"));
    assert.equal(picked.status, 200);
    const event = await picked.json();
    assert.equal(event.dateISO, "2026-07-03");
    assert.equal(event.venue, "Civic Theatre");
  });
}

test("inherits an explicit show zone for compatible partial child venues", async () => {
  const url = "https://www.onthestage.com/show/civic-theatre/summer-show";
  const location = { name: "Civic Theatre", address: { addressLocality: "Chicago", addressRegion: "IL", addressCountry: "US" } };
  const partial = { name: "Civic Theatre", address: { addressLocality: "Chicago" } };
  const schedule = { "@type": "TheaterEvent", name: "Summer Show", url, timeZone: "America/Chicago", location,
    subEvent: ["13", "14"].map(day => ({ "@type": "TheaterEvent", startDate: `2026-11-${day}T01:30:00Z`, location: partial })) };
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(schedule)}</script>`));
  const prompt = await POST(request(url));
  assert.equal(prompt.status, 422);
  const message = (await prompt.json()).error.message;
  assert.match(message, /2026-11-12, 2026-11-13/);
  const selected = await POST(request(`${url}?date=2026-11-12`));
  assert.equal(selected.status, 200);
  assert.equal((await selected.json()).dateISO, "2026-11-12");
  assert.equal((await POST(request(`${url}?date=2026-11-14`))).status, 422);
});

test("an unlocated show zone conflicting with a child venue stays reviewable", async () => {
  const url = "https://www.onthestage.com/show/civic-theatre/summer-show";
  const location = { name: "West Theatre", address: { addressRegion: "CA", addressCountry: "US" } };
  const schedule = { "@type": "TheaterEvent", name: "Summer Show", timeZone: "America/New_York", subEvent:
    ["02", "04"].map(day => ({ "@type": "TheaterEvent", startDate: `2026-07-${day}T05:00:00Z`, location })) };
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(schedule)}</script>`));
  const prompt = await POST(request(url));
  assert.equal(prompt.status, 422);
  assert.deepEqual((await prompt.json()).error.message.match(/\d{4}-\d{2}-\d{2}/g), ["2026-07-02", "2026-07-04"]);
  const selected = await POST(request(`${url}?date=2026-07-02`));
  const event = await selected.json();
  assert.equal(selected.status, 200);
  assert.equal(event.dateISO, "2026-07-02");
  assert.equal(event.facts.find(f => f.id === "date").confidence, 0.5);
  assert.notEqual(event.facts.find(f => f.id === "date").kept, true);
  schedule.subEvent[0].timeZone = "America/Los_Angeles";
  const explicit = await POST(request(`${url}?date=2026-07-01`));
  assert.equal(explicit.status, 200);
  const resolved = await explicit.json();
  assert.equal(resolved.dateISO, "2026-07-01");
  assert.equal(resolved.facts.find(f => f.id === "date").confidence, 0.9);
});

test("nested conflicts resolve with a new matching venue or an intermediate explicit zone", async () => {
  const child = { "@type": "Event", startDate: "2026-07-02T05:00:00Z" };
  const group = { "@type": "Event", location: civic, subEvent: { "@type": "Event", subEvent: child } };
  const schedule = { "@type": "TheaterEvent", name: "Summer Show", timeZone: "America/New_York", subEvent: group };
  child.location = { name: "East Theatre", address: { addressLocality: "New York", addressRegion: "NY", addressCountry: "US" } };
  serveShow(schedule);
  let response = await POST(request(civicUrl));
  let event = await response.json();
  assert.equal(response.status, 200);
  assert.equal(event.dateISO, "2026-07-02");
  assert.equal(event.facts.find(f => f.id === "date").confidence, 0.9);
  delete child.location;
  group.subEvent.timeZone = "America/Los_Angeles";
  serveShow(schedule);
  response = await POST(request(civicUrl));
  event = await response.json();
  assert.equal(response.status, 200);
  assert.equal(event.dateISO, "2026-07-01");
  assert.equal(event.facts.find(f => f.id === "date").confidence, 0.9);
});

test("does not inherit conflicting sibling venues or zones for a missing venue", async () => {
  const url = "https://www.onthestage.com/show/civic-theatre/summer-show";
  const venue = (name, city, region) => ({ name, address: { addressLocality: city, addressRegion: region, addressCountry: "US" } });
  const schedule = { "@type": "TheaterEvent", name: "Summer Show", url, subEvent: [
    { "@type": "TheaterEvent", startDate: "2026-07-02T05:00:00Z", location: venue("Oakland Theatre", "Oakland", "CA") },
    { "@type": "TheaterEvent", startDate: "2026-07-03T05:00:00Z", location: venue("Boston Theatre", "Boston", "MA") },
    { "@type": "TheaterEvent", startDate: "2026-07-04T05:00:00Z" },
  ] };
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(schedule)}</script>`));
  const prompt = await POST(request(url));
  assert.equal(prompt.status, 422);
  assert.match((await prompt.json()).error.message, /2026-07-04/);
  const selected = await POST(request(`${url}?date=2026-07-04`));
  assert.equal(selected.status, 200);
  const event = await selected.json();
  assert.equal(event.venue, undefined);
  assert.equal(event.city, undefined);
  assert.equal(event.dateISO, "2026-07-04");
  const date = event.facts.find(f => f.id === "date");
  assert.equal(date.confidence, 0.5);
  assert.notEqual(date.kept, true);
});

test("checks sibling venue and zone agreement independently", async () => {
  const url = "https://www.onthestage.com/show/civic-theatre/summer-show";
  const place = (name, city, region) => ({ name, address: { addressLocality: city, addressRegion: region, addressCountry: "US" } });
  const cases = [
    { label: "different venues in one zone", locations: [place("First", "Oakland", "CA"), place("Second", "Los Angeles", "CA")], zones: [], date: "2026-07-03", venue: undefined, confidence: 0.9 },
    { label: "same venue with conflicting explicit zones", locations: [place("First", "Oakland", "CA"), place("First", "Oakland", "CA")], zones: ["America/Los_Angeles", "America/New_York"], date: "2026-07-04", venue: "First", confidence: 0.5 },
  ];
  for (const item of cases) {
    const children = item.locations.map((location, index) => ({ "@type": "TheaterEvent", name: "Summer Show", startDate: `2026-07-0${index + 1}T05:00:00Z`, location, ...(item.zones[index] ? { timeZone: item.zones[index] } : {}) }));
    children.push({ "@type": "TheaterEvent", name: "Summer Show", startDate: "2026-07-04T05:00:00Z" });
    for (const nested of [true, false]) {
      const schedule = nested ? { "@type": "TheaterEvent", name: "Summer Show", url, subEvent: children } : children;
      setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(schedule)}</script>`));
      const response = await POST(request(`${url}?date=${item.date}`));
      assert.equal(response.status, 200, item.label);
      const event = await response.json();
      assert.equal(event.dateISO, item.date, item.label);
      assert.equal(event.venue, item.venue, item.label);
      assert.equal(event.facts.find(f => f.id === "date").confidence, item.confidence, item.label);
    }
  }
});

test("only offers child dates when the show starts on a different local day", async () => {
  const url = "https://www.onthestage.com/show/civic-theatre/summer-show";
  const schedule = {
    "@type": "TheaterEvent", name: "Summer Show", timeZone: "America/New_York",
    startDate: "2026-07-02T05:00:00Z",
    subEvent: ["02", "04"].map(day => ({
      "@type": "TheaterEvent", name: "Summer Show", timeZone: "America/Los_Angeles",
      startDate: `2026-07-${day}T05:00:00Z`,
    })),
  };
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(schedule)}</script>`));
  for (const suffix of ["", "?date=2026-07-02"]) {
    const response = await POST(request(url + suffix));
    assert.equal(response.status, 422);
    assert.deepEqual((await response.json()).error.message.match(/\d{4}-\d{2}-\d{2}/g), ["2026-07-01", "2026-07-03"]);
  }
});

test("maps the performance venue and date when all children share one local day", async () => {
  const url = "https://www.onthestage.com/show/civic-theatre/summer-show";
  for (const canonical of [true, false]) {
    const schedule = {
      "@type": "TheaterEvent", name: "Summer Show", url: canonical ? url : undefined,
      subEvent: ["2026-07-01T21:00:00Z", "2026-07-02T03:00:00Z"].map(startDate => ({
        "@type": "TheaterEvent", name: "Performance", startDate, timeZone: "America/Los_Angeles",
        location: { name: "West Theatre" },
      })),
    };
    setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(schedule)}</script>`));
    for (const suffix of ["?date=2026-07-01", ""]) {
      const response = await POST(request(url + suffix));
      assert.equal(response.status, 200);
      const event = await response.json();
      assert.equal(event.dateISO, "2026-07-01");
      assert.equal(event.venue, "West Theatre");
      assert.equal(event.title, schedule.name);
    }
    assert.equal((await POST(request(url + "?performance=2026-07-02"))).status, 422);
  }
});

test("does not select ambiguous unknown-zone UTC performances by their UTC day", async () => {
  const url = "https://www.onthestage.com/show/civic-theatre/summer-show";
  for (const separate of [false, true]) {
    const children = ["2026-07-02T01:00:00Z", "2026-07-02T23:00:00+00:00"].map((startDate, i) => ({
      "@type": "TheaterEvent", name: "Summer Show", startDate, description: `Performance ${i}`,
    }));
    const data = separate ? children : { "@type": "TheaterEvent", name: "Summer Show", subEvent: children };
    setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(data)}</script>`));
    for (const suffix of ["", "?date=2026-07-01", "?date=2026-07-02", "?performance=2026-07-03"]) {
      const response = await POST(request(url + suffix));
      assert.equal(response.status, 422, `${separate}, ${suffix}`);
      assert.match((await response.json()).error.message, /enter.*manually/i);
    }
  }
});

test("checks uncertain neighboring days against otherwise certain performances", async () => {
  const url = "https://www.onthestage.com/show/civic-theatre/summer-show";
  const schedule = { "@type": "TheaterEvent", name: "Summer Show", subEvent: [
    { "@type": "Event", startDate: "2026-07-02T23:00:00Z" },
    { "@type": "Event", startDate: "2026-07-03" },
    { "@type": "Event", startDate: "2026-07-06" },
  ] };
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(schedule)}</script>`));
  const ambiguous = await POST(request(url + "?date=2026-07-03"));
  assert.equal(ambiguous.status, 422);
  assert.match((await ambiguous.json()).error.message, /enter.*manually/i);
  const unambiguous = await POST(request(url + "?date=2026-07-06"));
  assert.equal(unambiguous.status, 200);
  assert.equal((await unambiguous.json()).dateISO, "2026-07-06");
});

test("keeps separately listed performances alongside nested dates", async () => {
  const url = "https://www.onthestage.com/show/civic-theatre/summer-show";
  const show = { "@type": "TheaterEvent", name: "Summer Show", startDate: "2026-07-01" };
  const schedule = [
    { ...show, subEvent: { ...show, startDate: "2026-07-02" } },
    { ...show, startDate: "2026-07-03" },
  ];
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(schedule)}</script>`));
  const prompt = await POST(request(url));
  assert.equal(prompt.status, 422);
  assert.deepEqual((await prompt.json()).error.message.match(/\d{4}-\d{2}-\d{2}/g), ["2026-07-02", "2026-07-03"]);
  const selected = await POST(request(url + "?date=2026-07-03"));
  assert.equal((await selected.json()).dateISO, "2026-07-03");
});

test("a sibling zone must agree with the inherited show venue in the prompt and selection", async () => {
  const url = "https://www.onthestage.com/show/civic-theatre/summer-show";
  const location = { name: "Civic Theatre", address: { addressLocality: "London", addressRegion: "Ontario", addressCountry: "Canada" } };
  const oakland = { name: "Civic Theatre", address: { addressLocality: "Oakland", addressRegion: "CA", addressCountry: "US" } };
  const schedule = { "@type": "TheaterEvent", name: "Summer Show", url, location, subEvent: [
    { "@type": "TheaterEvent", startDate: "2026-06-30", location: oakland },
    { "@type": "TheaterEvent", startDate: "2026-07-02T05:00:00Z" },
  ] };
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(schedule)}</script>`));
  const prompt = await POST(request(url));
  assert.equal(prompt.status, 422);
  assert.match((await prompt.json()).error.message, /2026-06-30, 2026-07-02/);
  const selected = await POST(request(url + "?date=2026-07-02"));
  assert.equal(selected.status, 200);
  const event = await selected.json();
  assert.equal(event.city, "London");
  assert.equal(event.dateISO, "2026-07-02");
  const date = event.facts.find(f => f.id === "date");
  assert.equal(date.confidence, 0.5);
  assert.notEqual(date.kept, true);
});

test("standalone performances share only an unambiguous missing title", async () => {
  const url = "https://www.onthestage.com/show/civic-theatre/summer-show";
  const show = { "@type": "TheaterEvent", location: { name: "Civic Theatre" } };
  const records = [
    { ...show, name: "Summer Show", startDate: "2026-07-01" },
    { ...show, startDate: "2026-07-03" },
  ];
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(records)}</script>`));
  const selected = await POST(request(url + "?date=2026-07-03"));
  assert.equal(selected.status, 200);
  const event = await selected.json();
  assert.equal(event.title, "Summer Show");
  assert.equal(event.dateISO, "2026-07-03");
  records.push({ ...show, name: "Other Show", startDate: "2026-07-04" });
  assert.equal((await POST(request(url + "?date=2026-07-03"))).status, 422);
  const other = await POST(request(url + "?date=2026-07-04"));
  assert.equal((await other.json()).title, "Other Show");
});

test("a single performance inherits online attendance with the host address and skips weather", async () => {
  const url = "https://www.onthestage.com/show/civic-theatre/summer-show";
  const schedule = {
    "@type": "TheaterEvent", name: "Summer Show", url,
    eventAttendanceMode: "https://schema.org/OnlineEventAttendanceMode",
    location: { name: "Civic Theatre", address: { addressLocality: "Oakland", addressRegion: "CA", addressCountry: "US" } },
    subEvent: { "@type": "TheaterEvent", startDate: new Date().toISOString().slice(0, 10) },
  };
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(schedule)}</script>`));
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    return Response.json({ results: [] });
  };
  const response = await POST(request(url));
  assert.equal(response.status, 200);
  const event = await response.json();
  assert.equal(event.facts.find(f => f.id === "attendance")?.value, "Online");
  assert.equal(event.venue, undefined);
  assert.equal(event.city, undefined);
  assert.equal(event.facts.some(f => f.id === "weather"), false);
  assert.deepEqual(calls, []);
});

test("inherited sibling venue conflicts with an unlocated show zone in prompt and selection", async () => {
  const url = "https://www.onthestage.com/show/civic-theatre/summer-show";
  const location = { name: "West Theatre", address: { addressLocality: "Oakland", addressRegion: "CA", addressCountry: "US" } };
  const schedule = { "@type": "TheaterEvent", name: "Summer Show", url, timeZone: "America/New_York", subEvent: [
    { "@type": "TheaterEvent", startDate: "2026-06-30", location },
    { "@type": "TheaterEvent", startDate: "2026-07-02T05:00:00Z" },
  ] };
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(schedule)}</script>`));
  const prompt = await POST(request(url));
  assert.deepEqual((await prompt.json()).error.message.match(/\d{4}-\d{2}-\d{2}/g), ["2026-06-30", "2026-07-02"]);
  const selected = await POST(request(`${url}?date=2026-07-02`));
  assert.equal(selected.status, 200);
  const event = await selected.json();
  assert.equal(event.city, "Oakland");
  assert.equal(event.dateISO, "2026-07-02");
  assert.equal(event.facts.find(f => f.id === "date").confidence, 0.5);
  assert.notEqual(event.facts.find(f => f.id === "date").kept, true);
  schedule.subEvent[1].timeZone = "America/Los_Angeles";
  const explicitPrompt = await POST(request(url));
  assert.deepEqual((await explicitPrompt.json()).error.message.match(/\d{4}-\d{2}-\d{2}/g), ["2026-06-30", "2026-07-01"]);
  const explicit = await POST(request(`${url}?date=2026-07-01`));
  assert.equal(explicit.status, 200);
  assert.equal((await explicit.json()).facts.find(f => f.id === "date").confidence, 0.9);
});

test("child host address inherits an unlocated online show's attendance and skips weather", async () => {
  const url = "https://www.onthestage.com/show/civic-theatre/summer-show";
  const schedule = { "@type": "TheaterEvent", name: "Summer Show", url,
    eventAttendanceMode: "https://schema.org/OnlineEventAttendanceMode",
    subEvent: { "@type": "TheaterEvent", startDate: new Date().toISOString().slice(0, 10),
      location: { name: "Host", address: { addressLocality: "Oakland", addressRegion: "CA", addressCountry: "US" } } } };
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(schedule)}</script>`));
  let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({ results: [] }); };
  const response = await POST(request(url));
  assert.equal(response.status, 200);
  const event = await response.json();
  assert.equal(event.facts.find(f => f.id === "attendance")?.value, "Online");
  assert.equal(event.venue, undefined);
  assert.equal(event.city, undefined);
  assert.equal(event.facts.some(f => f.id === "weather"), false);
  assert.equal(calls, 0);
  schedule.subEvent.eventAttendanceMode = "https://schema.org/OfflineEventAttendanceMode";
  const offline = await POST(request(url));
  const physical = await offline.json();
  assert.equal(physical.venue, "Host");
  assert.equal(physical.city, "Oakland");
  assert.ok(calls > 0);
});

test("single performance inherits organizer and image while allowing child overrides", async () => {
  const url = "https://www.onthestage.com/show/civic-theatre/summer-show";
  const schedule = { "@type": "TheaterEvent", name: "Summer Show", url, startDate: "2026-07-01",
    organizer: { name: "Parent Organizer" }, image: "https://example.com/parent.jpg",
    subEvent: { "@type": "TheaterEvent", startDate: "2026-07-01" } };
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(schedule)}</script>`));
  for (const [organizer, image] of [["Parent Organizer", "https://example.com/parent.jpg"], ["Child Organizer", "https://example.com/child.jpg"]]) {
    const response = await POST(request(url));
    assert.equal(response.status, 200);
    const event = await response.json();
    assert.equal(event.facts.find(f => f.id === "organizer")?.value, organizer);
    assert.equal(event.assets?.find(a => a.id === "cover")?.sourceUrl, image);
    schedule.subEvent.organizer = { name: "Child Organizer" };
    schedule.subEvent.image = "https://example.com/child.jpg";
  }
});

test("padded explicit child time zone overrides the show across midnight", async () => {
  const url = "https://www.onthestage.com/show/civic-theatre/summer-show";
  const schedule = { "@type": "TheaterEvent", name: "Summer Show", url, timeZone: "America/New_York", subEvent: [
    { "@type": "TheaterEvent", startDate: "2026-07-02T05:00:00Z", timeZone: " America/Los_Angeles " },
    { "@type": "TheaterEvent", startDate: "2026-07-04T05:00:00Z" },
  ] };
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(schedule)}</script>`));
  const prompt = await POST(request(url));
  assert.deepEqual((await prompt.json()).error.message.match(/\d{4}-\d{2}-\d{2}/g), ["2026-07-01", "2026-07-04"]);
  const selected = await POST(request(`${url}?date=2026-07-01`));
  assert.equal(selected.status, 200);
  const event = await selected.json();
  assert.equal(event.dateISO, "2026-07-01");
  assert.equal(event.facts.find(f => f.id === "date").confidence, 0.9);
});

const civicUrl = "https://www.onthestage.com/show/civic-theatre/summer-nights";
const civic = { name: "Civic", address: { addressLocality: "Oakland", addressRegion: "CA", addressCountry: "US" } };
const midnightShow = { "@type": "MusicEvent", name: "Summer Nights", url: civicUrl, location: civic, startDate: "2026-07-02T05:00:00Z" };

function serveShow(schedule) {
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(schedule)}</script>`));
}

test("a separately listed performance uses venue evidence from its schedule root", async () => {
  const show = { "@type": "TheaterEvent", name: "Summer Show" };
  const root = { ...show, startDate: "2026-07-02", location: civic,
    subEvent: { "@type": "TheaterEvent", startDate: "2026-07-01" } };
  const separate = { ...show, startDate: "2026-07-04T05:00:00Z" };
  serveShow([root, separate]);
  const prompt = await POST(request(civicUrl));
  assert.equal(prompt.status, 422);
  assert.deepEqual((await prompt.json()).error.message.match(/\d{4}-\d{2}-\d{2}/g), ["2026-07-01", "2026-07-03"]);
  const selected = await POST(request(civicUrl + "?date=2026-07-03"));
  assert.equal(selected.status, 200);
  const event = await selected.json();
  assert.equal(event.dateISO, "2026-07-03");
  assert.equal(event.venue, civic.name);
  assert.equal(event.city, "Oakland");
  assert.equal(event.facts.find(f => f.id === "date").confidence, 0.9);
  for (const date of ["2026-07-02", "2026-07-04"]) {
    assert.equal((await POST(request(`${civicUrl}?date=${date}`))).status, 422);
  }
});

test("schedule-root evidence respects separate performances' title, venue and zone agreement", async () => {
  const show = { "@type": "TheaterEvent", name: "Summer Show" };
  const root = { ...show, location: civic, subEvent: { "@type": "TheaterEvent", startDate: "2026-06-29" } };
  const donor = { ...show, startDate: "2026-06-30", location: civic, timeZone: "America/New_York" };
  const separate = { ...show, startDate: "2026-07-04T05:00:00Z" };
  const equivalentVenue = { ...civic, address: { ...civic.address, addressRegion: "California", addressCountry: "United States" } };
  for (const [scheduleRoot, sibling, date, venue, confidence] of [
    [root, donor, "2026-07-04", civic.name, 0.5],
    [root, { ...donor, location: { ...civic, name: "West Theatre" }, timeZone: undefined }, "2026-07-03", undefined, 0.9],
    [root, { ...donor, location: equivalentVenue, timeZone: undefined }, "2026-07-03", civic.name, 0.9],
    [{ ...root, name: "Other Show" }, undefined, "2026-07-04", undefined, 0.5],
    [{ ...root, location: undefined, timeZone: "America/Los_Angeles" }, undefined, "2026-07-03", undefined, 0.9],
  ]) {
    serveShow([scheduleRoot, ...(sibling ? [sibling] : []), separate]);
    const response = await POST(request(`${civicUrl}?date=${date}`));
    assert.equal(response.status, 200);
    const event = await response.json();
    assert.equal(event.title, show.name);
    assert.equal(event.dateISO, date);
    assert.equal(event.venue, venue);
    assert.equal(event.facts.find(f => f.id === "date").confidence, confidence);
  }
});

test("equivalent country and region spellings preserve the explicit show zone", async () => {
  for (const [parentAddress, childAddress] of [
    [{ addressRegion: "CA", addressCountry: "US" }, { addressRegion: "CA", addressCountry: "US" }],
    [{ addressRegion: "CA", addressCountry: "US" }, { addressRegion: "California", addressCountry: "US" }],
    [{ addressRegion: "CA", addressCountry: "US" }, { addressRegion: "CA", addressCountry: { name: "United States" } }],
    [{ addressRegion: "WA", addressCountry: "US" }, { addressRegion: "Washington" }],
    [{ addressRegion: "WA", addressCountry: "AU" }, { addressRegion: "Western Australia" }],
    [{ addressRegion: "BC", addressCountry: "CA" }, { addressRegion: "British Columbia", addressCountry: "Canada" }],
    [{ addressRegion: "CA" }, { addressRegion: "California" }],
  ]) {
    serveShow({ ...midnightShow, timeZone: "America/New_York", location: { name: civic.name, address: parentAddress },
      subEvent: [
        { "@type": "Event", startDate: "2026-06-30" },
        { "@type": "Event", startDate: midnightShow.startDate, location: { name: civic.name, address: childAddress } },
      ],
    });
    const prompt = await POST(request(civicUrl));
    assert.equal(prompt.status, 422);
    assert.deepEqual((await prompt.json()).error.message.match(/\d{4}-\d{2}-\d{2}/g), ["2026-06-30", "2026-07-02"]);
    const response = await POST(request(civicUrl + "?date=2026-07-02"));
    assert.equal(response.status, 200);
    const event = await response.json();
    assert.equal(event.dateISO, "2026-07-02");
    assert.equal(event.venue, civic.name);
    assert.equal(event.facts.find(f => f.id === "date").confidence, 0.9);
  }
});

test("conflicting, ambiguous and unknown venue regions constrain show-zone inheritance", async () => {
  for (const [parentRegion, childRegion, addressCountry, date, confidence] of [
    ["California", "Washington", "US", "2026-07-01", 0.9],
    ["Washington", "Western Australia", undefined, "2026-07-02", 0.5],
    ["Washington", "WA", undefined, "2026-07-02", 0.5],
    ["Unknown District", "Other District", "US", "2026-07-02", 0.5],
    ["Unknown District", "unknown district", "US", "2026-07-02", 0.9],
  ]) {
    const location = addressRegion => ({ name: civic.name, address: { addressRegion, addressCountry } });
    serveShow({ ...midnightShow, timeZone: "America/New_York", location: location(parentRegion), subEvent: {
      "@type": "Event", startDate: midnightShow.startDate, location: location(childRegion),
    } });
    const response = await POST(request(`${civicUrl}?date=${date}`));
    assert.equal(response.status, 200);
    const event = await response.json();
    assert.equal(event.dateISO, date);
    assert.equal(event.facts.find(f => f.id === "date").confidence, confidence);
  }
});

for (const source of ["show", "sibling"]) {
  for (const online of [true, false]) {
    test(`uses the performance's ${online ? "online" : "offline"} mode with a venue from the ${source}`, async () => {
      const mode = value => `https://schema.org/${value ? "Online" : "Offline"}EventAttendanceMode`;
      const date = online ? "2026-07-02" : "2026-07-01";
      serveShow({
        ...midnightShow, location: source === "show" ? civic : undefined, eventAttendanceMode: mode(!online),
        subEvent: [
          { "@type": "Event", startDate: "2026-06-30", location: source === "sibling" ? civic : undefined, eventAttendanceMode: mode(!online) },
          { "@type": "Event", startDate: midnightShow.startDate, eventAttendanceMode: mode(online) },
        ],
      });
      const prompt = await POST(request(civicUrl));
      assert.equal(prompt.status, 422);
      assert.deepEqual((await prompt.json()).error.message.match(/\d{4}-\d{2}-\d{2}/g), ["2026-06-30", date]);
      const selected = await POST(request(`${civicUrl}?date=${date}`));
      assert.equal(selected.status, 200);
      const event = await selected.json();
      assert.equal(event.dateISO, date);
      assert.equal(event.city, online ? undefined : "Oakland");
      assert.equal(event.facts.find(f => f.id === "date").confidence, online ? 0.5 : 0.9);
    });
  }
}

test("a differently named host keeps online attendance and skips weather", async () => {
  const startDate = new Date().toISOString().slice(0, 10);
  serveShow({ ...midnightShow, startDate, eventAttendanceMode: "https://schema.org/OnlineEventAttendanceMode",
    subEvent: { "@type": "Event", startDate, location: { ...civic, name: "Other" } } });
  let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({ results: [] }); };
  const event = await (await POST(request(civicUrl))).json();
  assert.equal(calls, 0);
  assert.equal(event.facts.find(f => f.id === "attendance")?.value, "Online");
  assert.equal(event.city, undefined);
  assert.equal(event.venue, undefined);
});

for (const location of [{ name: "Civic" }, { name: "Civic", address: { addressLocality: "OAKLAND" } }]) {
  test(`fills missing show address fields for ${JSON.stringify(location)}`, async () => {
    serveShow({ ...midnightShow, subEvent: { "@type": "Event", startDate: midnightShow.startDate, location } });
    const event = await (await POST(request(civicUrl))).json();
    assert.equal(event.venue, "Civic");
    assert.equal(event.city, location.address?.addressLocality ?? "Oakland");
    assert.equal(event.facts.find(f => f.id === "country")?.value, "US");
    assert.equal(event.dateISO, "2026-07-01");
  });
}

for (const type of ["TheaterEvent", "Event"]) {
  test(`keeps the MusicEvent classification for a single ${type} performance`, async () => {
    serveShow({ ...midnightShow, subEvent: { "@type": type, startDate: midnightShow.startDate } });
    const event = await (await POST(request(civicUrl))).json();
    assert.equal(event.title, "Summer Nights");
    assert.equal(event.type, "concert");
  });
}

test("standalone shows share venues and zones only within the same title", async () => {
  const show = { "@type": "Event", name: "Summer Nights" };
  const other = { ...show, name: "Other Show", startDate: "2026-07-04T05:00:00Z" };
  for (const evidence of [
    { location: { ...civic, address: { ...civic.address, addressRegion: "California" } } },
    { timeZone: "America/Los_Angeles" },
  ]) {
    serveShow([
      { ...show, ...evidence, startDate: "2026-06-30" },
      other,
      { ...show, startDate: midnightShow.startDate },
    ]);
    const prompt = await POST(request(civicUrl));
    assert.equal(prompt.status, 422);
    assert.deepEqual((await prompt.json()).error.message.match(/\d{4}-\d{2}-\d{2}/g),
      ["2026-06-30", "2026-07-04", "2026-07-01"]);
    const selected = await POST(request(civicUrl + "?date=2026-07-04"));
    assert.equal(selected.status, 200);
    const event = await selected.json();
    assert.equal(event.title, other.name);
    assert.equal(event.dateISO, "2026-07-04");
    const date = event.facts.find(f => f.id === "date");
    assert.equal(date.confidence, 0.5);
    assert.notEqual(date.kept, true);
    assert.equal(event.venue, undefined);
    assert.equal(event.city, undefined);
    assert.equal(event.facts.some(f => ["venue", "city", "country"].includes(f.id)), false);
    assert.equal((await POST(request(civicUrl + "?date=2026-07-03"))).status, 422);
    const sameShow = await (await POST(request(civicUrl + "?date=2026-07-01"))).json();
    assert.equal(sameShow.title, show.name);
    assert.equal(sameShow.venue, evidence.location?.name);
    assert.equal(sameShow.facts.find(f => f.id === "date").confidence, 0.9);
  }
});

test("standalone records without an unambiguous title cannot supply a zone", async () => {
  serveShow([
    { "@type": "Event", location: civic, startDate: "2026-06-29" },
    { "@type": "Event", location: { ...civic, name: "West Theatre" }, startDate: "2026-06-30" },
    { "@type": "Event", name: "Summer Nights", startDate: midnightShow.startDate },
  ]);
  const selected = await POST(request(civicUrl + "?date=2026-07-02"));
  assert.equal(selected.status, 200);
  const event = await selected.json();
  assert.equal(event.dateISO, "2026-07-02");
  assert.equal(event.facts.find(f => f.id === "date").confidence, 0.5);
});

test("partial sibling venues must agree with each other as well as the first venue", async () => {
  const name = { name: "Civic" };
  const city = { address: { addressLocality: "Oakland" } };
  const both = { ...name, ...city };
  for (const [locations, expected] of [
    [[both, name, city], undefined],
    [[name, civic, { ...name, address: { addressLocality: "Boston" } }], undefined],
    [[both, name, { name: " CIVIC ", address: { addressCountry: "US" } }], "Civic"],
  ]) {
    const subEvent = locations.map(location => ({ "@type": "Event", startDate: "2026-06-30", location }));
    subEvent.push({ "@type": "Event", startDate: "2026-07-04" });
    serveShow({ ...midnightShow, location: undefined, subEvent });
    const response = await POST(request(civicUrl + "?date=2026-07-04"));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).venue, expected);
  }
});

test("large schedules with repeated venues avoid pairwise comparisons", () => {
  const subEvent = Array.from({ length: 4000 }, () => ({
    "@type": "Event", startDate: "2026-06-30", location: civic,
  }));
  // Equivalent attendance modes must not cause a full zone scan per recipient.
  for (let i = 0; i < 2000; i++) {
    subEvent.push({ "@type": "Event", startDate: midnightShow.startDate,
      eventAttendanceMode: `https://schema.org/OfflineEventAttendanceMode#${i}` });
  }
  const html = `<script type="application/ld+json">${JSON.stringify({ ...midnightShow, location: undefined, subEvent })}</script>`;
  const link = parseOnTheStageUrl(civicUrl + "?date=2026-07-01");
  const start = process.cpuUsage();
  const result = onTheStageEvent(html, link);
  const elapsed = process.cpuUsage(start).user;
  assert.equal(result.kind, "ok");
  assert.equal(result.event.venue, civic.name);
  assert.equal(result.event.dateISO, "2026-07-01");
  // Allow ample CPU time for a linear scan without counting waits on shared runners.
  assert.ok(elapsed < 2_000_000, `venue agreement used ${elapsed} microseconds of CPU`);
});

test("a generic single performance falls back to the show description for classification", async () => {
  for (const [description, expected] of [[undefined, "concert"], ["   ", "concert"], ["Comedy play", "show"]]) {
    serveShow({
      "@type": "Event", name: "Summer Nights", url: civicUrl, description: "Live music concert",
      subEvent: { "@type": "Event", startDate: "2026-07-01", description },
    });
    const response = await POST(request(civicUrl));
    assert.equal(response.status, 200);
    const event = await response.json();
    assert.equal(event.dateISO, "2026-07-01");
    assert.equal(event.type, expected);
  }
});

for (const source of ["parent", "sibling"]) {
  test(`equivalent ${source} and venue zone spellings agree in the prompt and selection`, async () => {
    const zone = "america/los_angeles";
    const parent = source === "parent";
    serveShow({
      ...midnightShow, location: undefined, timeZone: parent ? zone : undefined,
      subEvent: [
        { "@type": "Event", startDate: "2026-06-29", location: civic },
        { "@type": "Event", startDate: "2026-06-30", timeZone: parent ? undefined : zone },
        { "@type": "Event", startDate: midnightShow.startDate, location: parent ? civic : undefined },
      ],
    });
    const prompt = await POST(request(civicUrl));
    assert.equal(prompt.status, 422);
    assert.deepEqual((await prompt.json()).error.message.match(/\d{4}-\d{2}-\d{2}/g), ["2026-06-29", "2026-06-30", "2026-07-01"]);
    const selected = await POST(request(`${civicUrl}?date=2026-07-01`));
    assert.equal(selected.status, 200);
    const event = await selected.json();
    assert.equal(event.dateISO, "2026-07-01");
    assert.equal(event.facts.find(f => f.id === "date").confidence, 0.9);
  });
}

test("a single performance at a named host inherits the show's VirtualLocation", async () => {
  const day = new Date().toISOString().slice(0, 10);
  const startDate = `${day}T05:00:00Z`;
  serveShow({
    ...midnightShow, startDate, location: { "@type": "VirtualLocation", name: "Livestream" },
    subEvent: { "@type": "Event", startDate, location: civic },
  });
  let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({ results: [] }); };
  const event = await (await POST(request(civicUrl))).json();
  assert.equal(event.facts.find(f => f.id === "attendance")?.value, "Online");
  assert.equal(event.dateISO, day);
  assert.equal(event.facts.find(f => f.id === "date").confidence, 0.5);
  assert.equal(event.city, undefined);
  assert.equal(event.venue, undefined);
  assert.equal(event.facts.some(f => ["city", "venue", "country", "weather"].includes(f.id)), false);
  assert.equal(calls, 0);
});

test("nested dated and undated groups offer only performances with outer show details", () => {
  const url = "https://www.onthestage.com/show/civic-theatre/nested";
  const html = `<script type="application/ld+json">${JSON.stringify({
    "@type": "Event", name: "Outer Show", location: civic, timeZone: "America/Los_Angeles",
    subEvent: { "@type": "Event", startDate: "2026-07-02", subEvent: {
      "@type": "Event", subEvent: ["04", "05"].map(day => ({
        "@type": "Event", startDate: `2026-07-${day}T05:00:00Z`,
      })),
    } },
  })}</script>`;
  const result = date => onTheStageEvent(html, parseOnTheStageUrl(`${url}${date ? `?date=${date}` : ""}`));
  const prompt = result();
  assert.equal(prompt.kind, "not_event");
  assert.deepEqual(prompt.message.match(/\d{4}-\d{2}-\d{2}/g), ["2026-07-03", "2026-07-04"]);
  assert.equal(result("2026-07-02").kind, "not_event");
  for (const date of ["2026-07-03", "2026-07-04"]) {
    const selected = result(date);
    assert.equal(selected.kind, "ok");
    assert.equal(selected.event.title, "Outer Show");
    assert.equal(selected.event.venue, "Civic");
    assert.equal(selected.event.city, "Oakland");
    assert.equal(selected.event.dateISO, date);
    assert.equal(selected.event.facts.find(f => f.id === "date").confidence, 0.9);
  }
});

test("a dated show survives an unresolved subEvent reference", async () => {
  serveShow({ ...midnightShow, subEvent: { "@id": "#performance" } });
  const response = await POST(request(civicUrl));
  assert.equal(response.status, 200);
  const event = await response.json();
  assert.equal(event.title, midnightShow.name);
  assert.equal(event.dateISO, "2026-07-01");
});

test("an undated show with an unresolved performance retains its pending date", async () => {
  serveShow({ "@type": "TheaterEvent", name: "Summer Show", location: civic, subEvent: { "@id": "#performance" } });
  const response = await POST(request(civicUrl));
  assert.equal(response.status, 200);
  const event = await response.json();
  assert.equal(event.title, "Summer Show");
  assert.equal(event.venue, "Civic");
  assert.equal(event.dateISO, undefined);
  assert.equal(event.facts.find(f => f.id === "date").provenance, "pending");
  assert.equal((await POST(request(`${civicUrl}?date=2026-07-02`))).status, 422);
});

test("nested venue and show zone conflicts remain reviewable until explicitly resolved", async () => {
  const schedule = { "@type": "TheaterEvent", name: "Summer Show", timeZone: "America/New_York",
    subEvent: { "@type": "Event", location: civic, subEvent: { "@type": "Event", subEvent:
      ["02", "04"].map(day => ({ "@type": "Event", startDate: `2026-07-${day}T05:00:00Z` })) } } };
  serveShow(schedule);
  const prompt = await POST(request(civicUrl));
  assert.equal(prompt.status, 422);
  assert.deepEqual((await prompt.json()).error.message.match(/\d{4}-\d{2}-\d{2}/g), ["2026-07-02", "2026-07-04"]);
  const selected = await POST(request(`${civicUrl}?date=2026-07-02`));
  assert.equal(selected.status, 200);
  const event = await selected.json();
  assert.equal(event.dateISO, "2026-07-02");
  assert.equal(event.facts.find(f => f.id === "date").confidence, 0.5);
  assert.notEqual(event.facts.find(f => f.id === "date").kept, true);
  schedule.subEvent.subEvent.subEvent[0].timeZone = "America/Los_Angeles";
  serveShow(schedule);
  const explicit = await POST(request(`${civicUrl}?date=2026-07-01`));
  assert.equal(explicit.status, 200);
  const resolved = await explicit.json();
  assert.equal(resolved.dateISO, "2026-07-01");
  assert.equal(resolved.facts.find(f => f.id === "date").confidence, 0.9);
});

test("nested online performances inherit only an explicit show zone", async () => {
  for (const timeZone of [undefined, "America/Los_Angeles"]) {
    serveShow({
      ...midnightShow, timeZone,
      subEvent: { "@type": "Event", subEvent: {
        "@type": "Event", startDate: midnightShow.startDate,
        eventAttendanceMode: "https://schema.org/OnlineEventAttendanceMode",
      } },
    });
    const response = await POST(request(civicUrl));
    assert.equal(response.status, 200);
    const event = await response.json();
    assert.equal(event.dateISO, timeZone ? "2026-07-01" : "2026-07-02");
    assert.equal(event.facts.find(f => f.id === "date").confidence, timeZone ? 0.9 : 0.5);
  }
});

for (const [label, firstZone, child, date, confidence] of [
  ["conflicting zones", "America/Los_Angeles", {}, "2026-07-04", 0.5],
  ["a partial venue", "America/Los_Angeles", { location: { name: civic.name } }, "2026-07-04", 0.5],
  ["an agreed explicit zone", "America/New_York", {}, "2026-07-04", 0.9],
  ["a performance zone", "America/Los_Angeles", { timeZone: "America/Los_Angeles" }, "2026-07-03", 0.9],
  ["a performance venue", "America/Los_Angeles", { location: civic }, "2026-07-03", 0.9],
]) {
  test(`nested sibling evidence with ${label} in prompt and selection`, async () => {
    serveShow({
      ...midnightShow, location: undefined, startDate: undefined,
      subEvent: [
        { "@type": "Event", startDate: "2026-07-01", location: civic,
          timeZone: firstZone },
        { "@type": "Event", startDate: "2026-07-02", location: civic, timeZone: "America/New_York" },
        { "@type": "Event", subEvent: { "@type": "Event", subEvent: {
          "@type": "Event", startDate: "2026-07-04T05:00:00Z", ...child,
        } } },
      ],
    });
    const prompt = await POST(request(civicUrl));
    assert.equal(prompt.status, 422);
    assert.deepEqual((await prompt.json()).error.message.match(/\d{4}-\d{2}-\d{2}/g), ["2026-07-01", "2026-07-02", date]);
    const selected = await POST(request(`${civicUrl}?date=${date}`));
    assert.equal(selected.status, 200);
    const event = await selected.json();
    assert.equal(event.dateISO, date);
    assert.equal(event.city, "Oakland");
    assert.equal(event.facts.find(f => f.id === "date").confidence, confidence);
  });
}

test("an unlocated show zone remains provisional through name-only groups", async () => {
  const performance = { "@type": "Event", startDate: "2026-07-02T05:00:00Z", location: civic };
  const schedule = { "@type": "Event", name: "Show", timeZone: "America/New_York", subEvent: {
    "@type": "Event", location: { name: civic.name }, subEvent: { "@type": "Event", location: { name: civic.name }, subEvent: performance },
  } };
  serveShow(schedule);
  const event = await (await POST(request(civicUrl))).json();
  assert.equal(event.dateISO, "2026-07-02");
  assert.equal(event.facts.find(f => f.id === "date").confidence, 0.5);
  performance.timeZone = "America/Los_Angeles";
  serveShow(schedule);
  const explicit = await (await POST(request(civicUrl))).json();
  assert.equal(explicit.dateISO, "2026-07-01");
  assert.equal(explicit.facts.find(f => f.id === "date").confidence, 0.9);
});

for (const nested of [false, true]) {
  test(`an offline physical child replaces a matching virtual venue marker (${nested ? "inherited" : "direct"} mode)`, async () => {
    const startDate = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10) + "T05:00:00Z";
    const expectedDate = new Date(Date.parse(startDate) - 86400000).toISOString().slice(0, 10);
    const eventAttendanceMode = "https://schema.org/OfflineEventAttendanceMode";
    const performance = { "@type": "Event", startDate, location: civic };
    const subEvent = nested ? { "@type": "Event", eventAttendanceMode, subEvent: performance }
      : { ...performance, eventAttendanceMode };
    serveShow({ "@type": "Event", name: "Show", location: { "@type": "VirtualLocation", name: civic.name }, subEvent });
    let calls = 0;
    globalThis.fetch = async () => { calls++; return Response.json({ results: [] }); };
    const response = await POST(request(civicUrl));
    assert.equal(response.status, 200);
    const event = await response.json();
    assert.equal(event.dateISO, expectedDate);
    assert.equal(event.venue, "Civic");
    assert.equal(event.city, "Oakland");
    assert.ok(event.facts.some(f => f.id === "weather"));
    assert.equal(calls, 1);
  });
}
