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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-ticketbud-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { parseTicketbudUrl, ticketbudEvent } = await import("../src/customer/studio/research/ticketbud.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/ticketbud/${name}`, import.meta.url), "utf8");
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

test("recognizes Ticketbud subdomain events and root /events/{id}, refusing search, org home, and lookalikes", () => {
  const sub = parseTicketbudUrl("https://milwaukeekrampusnacht.ticketbud.com/milwaukee-krampusnacht-2026?utm=1");
  assert.equal(sub?.kind, "event");
  assert.equal(sub.url, "https://milwaukeekrampusnacht.ticketbud.com/milwaukee-krampusnacht-2026");

  const uuid = parseTicketbudUrl("https://www.ticketbud.com/events/9f0d24b6-a09e-11f1-b167-42010a717021#top");
  assert.equal(uuid?.kind, "event");
  assert.equal(uuid.url, "https://ticketbud.com/events/9f0d24b6-a09e-11f1-b167-42010a717021");

  for (const url of [
    "https://ticketbud.com/",
    "https://ticketbud.com/events/search",
    "https://ticketbud.com/pages/event-websites",
    "https://milwaukeekrampusnacht.ticketbud.com/",
    "https://milwaukeekrampusnacht.ticketbud.com/milwaukee-krampusnacht-2026/contact-organizer",
  ]) {
    assert.equal(parseTicketbudUrl(url)?.kind, "not_event", url);
  }
  for (const url of [
    "https://ticketbud.com.evil.example/events/123",
    "https://notticketbud.com/slug",
    "https://evil-ticketbud.com/slug",
    "https://api.ticketbud.com/slug",
  ]) {
    assert.equal(parseTicketbudUrl(url), undefined, url);
  }
});

test("Milwaukee synthetic fixture maps title, 2026-12-05, Brewery District, and Milwaukee", async () => {
  setTransport(async () => new Response(fixture("milwaukee-krampusnacht.synthetic.html")));
  const res = await POST(request("https://milwaukeekrampusnacht.ticketbud.com/milwaukee-krampusnacht-2026"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Milwaukee Krampusnacht 2026");
  assert.equal(event.dateISO, "2026-12-05");
  assert.equal(event.venue, "Brewery District");
  assert.equal(event.city, "Milwaukee");
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "Ticketbud" && f.provenance === "live"));
});

test("Ticketbud resolves page identities against the active HTML base and retains the requested URL", () => {
  const link = parseTicketbudUrl("https://example.ticketbud.com/show");
  const event = (url, name) => ({ "@type": "Event", name, startDate: "2026-12-25", url });
  const read = (identity, events) => ticketbudEvent(
    `<base href="/events/">${identity}<script type="application/ld+json">${JSON.stringify(events)}</script>`, link,
  );
  const events = [event("/events/show", "Selected"), event("/events/other", "Other")];
  for (const identity of ['<link rel="canonical" href="show">', '<meta property="og:url" content="show">']) {
    const result = read(identity, events);
    assert.equal(result?.kind, "ok");
    assert.equal(result.event.title, "Selected");
  }
  const requested = read("", [event("/show", "Requested"), event("/events/other", "Other")]);
  assert.equal(requested?.kind, "ok");
  assert.equal(requested.event.title, "Requested");
});

test("sanitized live Ticketbud UUID event capture parses Morrow, GA event", async () => {
  setTransport(async () => new Response(fixture("atlanta-bloc-burnaz.html")));
  const res = await POST(request("https://ticketbud.com/events/9f0d24b6-a09e-11f1-b167-42010a717021"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Atlanta Bloc Burnaz 21st Anniversary Party");
  assert.equal(event.dateISO, "2027-02-06");
  assert.equal(event.venue, "Bloc Burnaz Main Event");
  assert.equal(event.city, "Morrow");
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "Ticketbud"));
});

test("captured Morrow address converts UTC start and end across local days", async () => {
  const html = fixture("atlanta-bloc-burnaz.html")
    .replace("2027-02-06T20:00:00-05:00", "2027-02-07T02:00:00Z")
    .replace("2027-02-07T01:00:00-05:00", "2027-02-07T06:00:00Z");
  setTransport(async () => new Response(html));
  const res = await POST(request("https://ticketbud.com/events/9f0d24b6-a09e-11f1-b167-42010a717021"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.dateISO, "2027-02-06");
  assert.equal(event.facts.find((f) => f.id === "date_range")?.value, "2027-02-06 – 2027-02-07");
});

test("Birmingham Alabama does not use the London time zone", async () => {
  const node = {
    "@context": "https://schema.org", "@type": "Event", name: "Synthetic Event",
    startDate: "2026-06-06T23:30:00Z", endDate: "2026-06-07T05:30:00Z",
    location: { "@type": "Place", name: "Example Venue", address: { "@type": "PostalAddress", addressLocality: "Birmingham", addressRegion: "AL", addressCountry: "US" } },
  };
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(node)}</script>`));
  const res = await POST(request("https://example.ticketbud.com/synthetic-event"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.dateISO, "2026-06-06");
  assert.equal(event.facts.find((f) => f.id === "date_range")?.value, "2026-06-06 – 2026-06-07");
});

test("Ticketbud 404 yields not_found and search/org home URLs and saved HTML fixtures never yield stubs", async () => {
  for (const url of ["https://ticketbud.com/events/search", "https://milwaukeekrampusnacht.ticketbud.com/"]) {
    const res = await POST(request(url));
    assert.equal(res.status, 422, url);
    assert.equal((await res.json()).error.code, "unsupported_url", url);
  }
  assert.equal(pageCalls.length, 0);

  for (const name of ["events-search.html", "organizer-home.synthetic.html"]) {
    setTransport(async () => new Response(fixture(name)));
    const res = await POST(request("https://milwaukeekrampusnacht.ticketbud.com/non-event-html"));
    assert.equal(res.status, 422, name);
    assert.equal((await res.json()).error.code, "unreadable_link", name);
  }

  setTransport(async () => new Response(fixture("not-found-404.synthetic.html"), { status: 404 }));
  const res = await POST(request("https://jasperparklodge.ticketbud.com/symphony-under-the-stars-2026"));
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "not_found");
});

test("Ticketbud dates use the structured venue zone and retain local date semantics", async (t) => {
  const cases = [
    { name: "Milwaukee same local evening", address: { addressLocality: "Milwaukee", addressRegion: "WI", addressCountry: "US" }, start: "2026-12-06T01:00:00Z", end: "2026-12-06T04:00:00Z", date: "2026-12-05" },
    { name: "Milwaukee spans local days", address: { addressLocality: "Milwaukee", addressRegion: "WI", addressCountry: "US" }, start: "2026-12-06T01:00:00Z", end: "2026-12-06T07:00:00Z", date: "2026-12-05", range: "2026-12-05 – 2026-12-06" },
    { name: "Georgia country object and compact UTC offset", address: { addressLocality: "Morrow", addressRegion: "GA", addressCountry: { "@type": "Country", name: "US" } }, start: "2027-02-07T02:00:00+0000", end: "2027-02-07T04:00:00+0000", date: "2027-02-06" },
    { name: "captured Morrow address and local range", address: { addressLocality: "Morrow", addressRegion: "Georgia" }, start: "2027-02-07T02:00:00Z", end: "2027-02-07T06:00:00Z", date: "2027-02-06", range: "2027-02-06 – 2027-02-07" },
    { name: "unknown region does not use a namesake city", address: { addressLocality: "Birmingham", addressRegion: "Unknown", addressCountry: "US" }, start: "2026-06-06T23:30:00Z", end: "2026-06-07T00:30:00Z", date: "2026-06-06", range: "2026-06-06 – 2026-06-07" },
    { name: "city without context is ambiguous", address: { addressLocality: "London" }, start: "2026-06-06T23:30:00Z", end: "2026-06-07T00:30:00Z", date: "2026-06-06", range: "2026-06-06 – 2026-06-07" },
    { name: "qualified city in split zone state", address: { addressLocality: "Austin", addressRegion: "Texas", addressCountry: "US" }, start: "2026-06-07T02:00:00Z", end: "2026-06-07T03:00:00Z", date: "2026-06-06" },
    { name: "split zone state is not guessed", address: { addressLocality: "Unknown", addressRegion: "Florida", addressCountry: "US" }, start: "2026-06-07T02:00:00Z", end: "2026-06-07T03:00:00Z", date: "2026-06-07" },
    { name: "date only", address: { addressRegion: "GA", addressCountry: "US" }, start: "2027-02-07", end: "2027-02-08", date: "2027-02-07", range: "2027-02-07 – 2027-02-08" },
    { name: "nonzero offset", address: { addressRegion: "GA", addressCountry: "US" }, start: "2027-02-07T01:00:00+02:00", end: "2027-02-07T03:00:00+02:00", date: "2027-02-07" },
    { name: "unknown zone retains UTC calendar date", address: { addressLocality: "Unknown", addressCountry: "ZZ" }, start: "2026-12-06T01:00:00Z", end: "2026-12-07T01:00:00Z", date: "2026-12-06", range: "2026-12-06 – 2026-12-07" },
    { name: "Perth without a country", address: { addressLocality: "Perth", addressRegion: "WA" }, start: "2026-06-07T01:00:00Z", end: "2026-06-07T16:30:00Z", date: "2026-06-07", range: "2026-06-07 – 2026-06-08" },
    { name: "ambiguous WA without a city", address: { addressRegion: "WA" }, start: "2026-06-07T01:00:00Z", end: "2026-06-07T08:00:00Z", date: "2026-06-07" },
    { name: "Palermo PA without a country", address: { addressLocality: "Palermo", addressRegion: "PA" }, start: "2026-06-07T01:00:00Z", end: "2026-06-07T08:00:00Z", date: "2026-06-07" },
    { name: "Washington with a country", address: { addressLocality: "Seattle", addressRegion: "WA", addressCountry: "US" }, start: "2026-06-07T01:00:00Z", end: "2026-06-07T08:00:00Z", date: "2026-06-06", range: "2026-06-06 – 2026-06-07" },
    { name: "Broken Hill overnight", address: { addressLocality: "Broken Hill", addressRegion: "NSW", addressCountry: "AU" }, start: "2026-06-06T14:15:00Z", end: "2026-06-06T15:00:00Z", date: "2026-06-06", range: "2026-06-06 – 2026-06-07" },
    { name: "Broken Hill full state name", address: { addressLocality: "Broken Hill", addressRegion: "New South Wales", addressCountry: "Australia" }, start: "2026-06-06T15:00:00Z", end: "2026-06-06T16:00:00Z", date: "2026-06-07" },
    { name: "Lord Howe Island", address: { addressLocality: "Lord Howe Island", addressRegion: "NSW", addressCountry: "AU" }, start: "2026-06-06T13:45:00Z", end: "2026-06-06T14:15:00Z", date: "2026-06-07" },
    { name: "Sydney overnight", address: { addressLocality: "Sydney", addressRegion: "NSW", addressCountry: "AU" }, start: "2026-06-06T13:45:00Z", end: "2026-06-06T14:15:00Z", date: "2026-06-06", range: "2026-06-06 – 2026-06-07" },
    { name: "unqualified NSW", address: { addressRegion: "NSW", addressCountry: "AU" }, start: "2026-06-06T14:15:00Z", end: "2026-06-06T15:00:00Z", date: "2026-06-06" },
    { name: "Eucla overnight", address: { addressLocality: "Eucla", addressRegion: "WA", addressCountry: "AU" }, start: "2026-06-06T15:00:00Z", end: "2026-06-06T15:30:00Z", date: "2026-06-06", range: "2026-06-06 – 2026-06-07" },
  ];
  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      const node = {
        "@context": "https://schema.org", "@type": "Event", name: "Synthetic Event",
        startDate: scenario.start, endDate: scenario.end,
        location: { "@type": "Place", name: "Example Venue", address: { "@type": "PostalAddress", ...scenario.address } },
      };
      setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(node)}</script>`));
      const res = await POST(request("https://example.ticketbud.com/synthetic-event"));
      assert.equal(res.status, 200, scenario.name);
      const event = await res.json();
      assert.equal(event.dateISO, scenario.date, scenario.name);
      const dateFact = event.facts.find((f) => f.id === "date");
      assert.equal(dateFact?.value, scenario.date, scenario.name);
      assert.equal(dateFact?.kept, true, scenario.name);
      assert.equal(dateFact?.source, "Ticketbud", scenario.name);
      const rangeFact = event.facts.find((f) => f.id === "date_range");
      assert.equal(rangeFact?.value, scenario.range, scenario.name);
      if (rangeFact) assert.equal(rangeFact.source, "Ticketbud", scenario.name);
    });
  }
});
