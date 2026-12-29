import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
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

const { parseEventCreateUrl, eventCreateEvent } = await import("../src/customer/studio/research/eventcreate.ts");
const { parseTicketSpiceUrl, ticketSpiceEvent } = await import("../src/customer/studio/research/ticketspice.ts");
const { parseSimpleTixUrl, simpleTixEvent } = await import("../src/customer/studio/research/simpletix.ts");
const { parseTryBookingUrl, tryBookingEvent } = await import("../src/customer/studio/research/trybooking.ts");

const providers = [
  { name: "EventCreate", parse: parseEventCreateUrl, extract: eventCreateEvent, input: "https://springgala.eventcreate.com/register?ref=ad", canonical: "https://springgala.eventcreate.com/", marketing: "EventCreate - Event Websites" },
  { name: "TicketSpice", parse: parseTicketSpiceUrl, extract: ticketSpiceEvent, input: "http://loudoun.ticketspice.com/harvest-fair?ref=ad", canonical: "https://loudoun.ticketspice.com/harvest-fair", marketing: "TicketSpice | Event Ticketing" },
  { name: "SimpleTix", parse: parseSimpleTixUrl, extract: simpleTixEvent, input: "https://gardens.simpletix.com/event/lantern-walk?ref=ad", canonical: "https://gardens.simpletix.com/e/lantern-walk", marketing: "SimpleTix" },
];

const { resolveTailNodeTimeZone, mapTailSchemaEvent, resolveTailTimeZone } = await import("../src/customer/studio/research/adapters/tail.ts");

const node = (address, extra = {}) => ({
  "@type": "Event", name: "Synthetic concert", startDate: "2026-07-02T05:00:00Z",
  endDate: "2026-07-04T05:00:00Z", location: { "@type": "Place", name: "Hall", address }, ...extra,
});
const cases = [
  [{ addressLocality: "Oakland", addressRegion: "CA", addressCountry: "US" }, "America/Los_Angeles", "2026-07-01"],
  [{ addressLocality: "Boston", addressRegion: "MA", addressCountry: "US" }, "America/New_York", "2026-07-02"],
  [{ addressLocality: "Vancouver", addressRegion: "BC", addressCountry: "CA" }, "America/Vancouver", "2026-07-01"],
  [{ addressLocality: "Calgary", addressRegion: "AB", addressCountry: "CA" }, "America/Edmonton", "2026-07-01"],
  [{ addressLocality: "Toronto", addressRegion: "ON", addressCountry: "Canada" }, "America/Toronto", "2026-07-02"],
  [{ addressLocality: "London", addressRegion: "CA", addressCountry: "US" }, "America/Los_Angeles", "2026-07-01"],
];
for (const provider of providers) {
  test(`${provider.name}: structured venue dates use regional evidence`, () => {
    const link = provider.parse(provider.input);
    for (const [address, zone, date] of cases) {
      const eventNode = node(address);
      assert.equal(resolveTailNodeTimeZone(eventNode), zone);
      const direct = mapTailSchemaEvent(eventNode, { sourceName: provider.name, canonicalUrl: link.url });
      const html = `<script type="application/ld+json">${JSON.stringify(eventNode)}</script>`;
      const result = provider.extract(html, link);
      assert.equal(result.kind, "ok");
      assert.equal(result.event.dateISO, date);
      assert.equal(direct.dateISO, date);
      assert.equal(result.event.facts.find(f => f.id === "date").confidence, 0.9);
      assert.equal(result.event.facts.find(f => f.id === "date_range").value, `${date} – ${date === "2026-07-01" ? "2026-07-03" : "2026-07-04"}`);
    }
  });
}

test("country aliases resolve city, region and single-zone evidence", () => {
  const link = parseTicketSpiceUrl("https://loudoun.ticketspice.com/harvest-fair");
  for (const [address, zone, day] of [
    [{ addressLocality: "Los Angeles", addressRegion: "CA", addressCountry: " United States of America " }, "America/Los_Angeles", "2026-07-01"],
    [{ addressLocality: "Oakland", addressRegion: "CA", addressCountry: "USA" }, "America/Los_Angeles", "2026-07-01"],
    [{ addressLocality: "Vancouver", addressRegion: "BC", addressCountry: "CAN" }, "America/Vancouver", "2026-07-01"],
    [{ addressLocality: "Sydney", addressRegion: "NSW", addressCountry: "AUS" }, "Australia/Sydney", "2026-07-02"],
    [{ addressLocality: "Auckland", addressCountry: "NZL" }, "Pacific/Auckland", "2026-07-02"],
    [{ addressLocality: "Tokyo", addressCountry: "JPN" }, "Asia/Tokyo", "2026-07-02"],
    [{ addressCountry: "GBR" }, "Europe/London", "2026-07-02"],
  ]) {
    const eventNode = node(address);
    assert.equal(resolveTailNodeTimeZone(eventNode), zone);
    const html = `<script type="application/ld+json">${JSON.stringify(eventNode)}</script>`;
    const result = ticketSpiceEvent(html, link);
    assert.equal(result.kind, "ok");
    assert.equal(result.event.dateISO, day);
    assert.equal(result.event.facts.find(f => f.id === "date").confidence, 0.9);
    assert.equal(result.event.facts.find(f => f.id === "date_range").confidence, 0.9);
  }
  for (const country of ["JPN", "unrecognized country"]) {
    assert.equal(resolveTailTimeZone({ city: "Los Angeles", region: "CA", country, fallback: "Europe/London" }), undefined);
  }
});

test("unknown UTC location stays reviewable", () => {
  const conflict = { addressLocality: "Vancouver", addressRegion: "BC", addressCountry: "JP" };
  assert.equal(resolveTailNodeTimeZone(node(conflict, { timeZone: "America/Vancouver" })), "America/Vancouver");
  for (const address of [conflict, { addressCountry: "US" }, { addressCountry: "CA" }, { addressRegion: "WA" }, { addressLocality: "Toronto", addressRegion: "BC", addressCountry: "CA" }, {}]) {
    const eventNode = node(address);
    assert.equal(resolveTailNodeTimeZone(eventNode), undefined);
    const event = mapTailSchemaEvent(eventNode, { sourceName: "Synthetic", canonicalUrl: "https://example.com/" });
    const date = event.facts.find(f => f.id === "date");
    assert.equal(date.confidence, 0.5);
    assert.equal(date.kept, undefined);
    assert.deepEqual(date.alternatives, ["2026-07-01", "2026-07-02", "2026-07-03"]);
    assert.equal(event.facts.find(f => f.id === "date_range").confidence, 0.5);
  }
});

test("recognized cities cannot be overridden by conflicting countries or regions", () => {
  for (const address of [
    { addressLocality: "Vancouver", addressCountry: "JP" },
    { addressLocality: "Vancouver", addressRegion: "MA", addressCountry: "US" },
    { addressLocality: "Sydney", addressRegion: "ON", addressCountry: "CA" },
    { addressLocality: "Tokyo", addressCountry: "GB" },
  ]) {
    const eventNode = node(address);
    assert.equal(resolveTailNodeTimeZone(eventNode, "Europe/London"), undefined);
    const event = mapTailSchemaEvent(eventNode, { sourceName: "Synthetic", canonicalUrl: "https://example.com/" });
    assert.equal(event.facts.find(f => f.id === "date").confidence, 0.5);
    assert.equal(event.facts.find(f => f.id === "date_range").confidence, 0.5);
    assert.equal(resolveTailNodeTimeZone(node(address, { timeZone: "America/Vancouver" })), "America/Vancouver");
  }
});

test("explicit zones, offsets, local dates and fallback", () => {
  const address = { addressRegion: "CA", addressCountry: "US" };
  const explicit = node(address, { timeZone: "America/New_York" });
  assert.equal(resolveTailNodeTimeZone(explicit), "America/New_York");
  assert.equal(mapTailSchemaEvent(explicit, { sourceName: "Synthetic", canonicalUrl: "https://example.com/" }).dateISO, "2026-07-02");
  assert.equal(resolveTailTimeZone({ explicit: "invalid/zone", country: "US", region: "CA" }), "America/Los_Angeles");
  assert.equal(resolveTailNodeTimeZone(node({}), "America/Chicago"), "America/Chicago");
  for (const startDate of ["2026-07-02T05:00:00-07:00", "2026-07-02T05:00:00", "2026-07-02"]) {
    const event = mapTailSchemaEvent(node(address, { startDate, endDate: "2026-07-04" }), { sourceName: "Synthetic", canonicalUrl: "https://example.com/" });
    assert.equal(event.dateISO, "2026-07-02");
    assert.equal(event.facts.find(f => f.id === "date").confidence, 0.9);
    assert.equal(event.facts.find(f => f.id === "date_range").value, "2026-07-02 – 2026-07-04");
  }
});

test("an unknown UTC range end is marked for review", () => {
  const event = mapTailSchemaEvent(node({}, { startDate: "2026-07-01", endDate: "2026-07-04T05:00:00+00:00" }), {
    sourceName: "Synthetic", canonicalUrl: "https://example.com/",
  });
  assert.equal(event.facts.find(f => f.id === "date").confidence, 0.9);
  assert.equal(event.facts.find(f => f.id === "date_range").confidence, 0.5);
});

test("Western Australia needs city evidence near midnight", () => {
  const address = { addressCountry: "AU", addressRegion: "WA" };
  for (const [addressLocality, day, confidence] of [
    ["Eucla", "2026-07-02", 0.9], ["Perth", "2026-07-01", 0.9], [undefined, "2026-07-01", 0.5],
  ]) {
    const event = mapTailSchemaEvent(node({ ...address, addressLocality }, { startDate: "2026-07-01T15:30:00Z" }), {
      sourceName: "Synthetic", canonicalUrl: "https://example.com/", defaultTimeZone: "Australia/Sydney",
    });
    assert.equal(event.dateISO, day);
    assert.equal(event.facts.find(f => f.id === "date").confidence, confidence);
  }
});

test("city evidence beats weak defaults only for consistent addresses", () => {
  const fallback = "Europe/London";
  assert.equal(resolveTailTimeZone({ city: "Singapore", fallback }), "Asia/Singapore");
  assert.equal(resolveTailTimeZone({ city: "London", fallback }), undefined);
  assert.equal(resolveTailTimeZone({ city: "Sydney", country: "Australia", fallback }), "Australia/Sydney");
  assert.equal(resolveTailTimeZone({ city: "Los Angeles", country: "US", fallback }), undefined);
  assert.equal(resolveTailTimeZone({ city: "Vancouver", country: "Canada", region: "ON", fallback }), undefined);
  assert.equal(resolveTailTimeZone({ city: "Vancouver", fallback }), undefined);
  assert.equal(resolveTailTimeZone({ city: "Auckland", fallback }), "Pacific/Auckland");
});

test("known foreign regions prevent country-only conversion unless a zone is explicit", () => {
  const opts = { sourceName: "Synthetic", canonicalUrl: "https://example.com/" };
  for (const address of [
    { addressRegion: "California", addressCountry: "JP" },
    { addressRegion: "Tennessee", addressCountry: "Japan" },
    { addressLocality: "Oakland", addressRegion: "CA", addressCountry: "Japan" },
    { addressRegion: "Ontario", addressCountry: "SG" },
    { addressRegion: "ACT", addressCountry: "GB" },
    { addressRegion: "Alberta", addressCountry: "ZA" },
  ]) {
    const input = node(address, { startDate: "2026-07-01T16:00:00Z", endDate: "2026-07-03T16:00:00Z" });
    const event = mapTailSchemaEvent(input, opts);
    assert.equal(event.dateISO, "2026-07-01");
    assert.equal(event.facts.find(f => f.id === "date").kept, undefined);
    for (const id of ["date", "date_range"]) {
      assert.equal(event.facts.find(f => f.id === id).confidence, 0.5);
    }
    const explicit = mapTailSchemaEvent({ ...input, timeZone: "Asia/Tokyo" }, opts);
    assert.equal(explicit.dateISO, "2026-07-02");
    assert.equal(explicit.facts.find(f => f.id === "date_range").confidence, 0.9);
  }
  assert.equal(resolveTailTimeZone({ country: "JP", region: "Tokyo" }), "Asia/Tokyo");
});

test("US city namesakes require a matching region before keeping UTC dates", () => {
  const opts = { sourceName: "Synthetic", canonicalUrl: "https://example.com/" };
  for (const city of ["Denver", "Austin", "Chicago", "Seattle", "Brooklyn", "New York", "Los Angeles", "San Francisco"]) {
    const address = { addressLocality: city, addressCountry: "US" };
    const event = mapTailSchemaEvent(node(address), opts);
    assert.equal(resolveTailNodeTimeZone(node(address)), undefined, city);
    assert.equal(event.facts.find(f => f.id === "date").confidence, 0.5, city);
    assert.equal(event.facts.find(f => f.id === "date").kept, undefined, city);
  }
  const denver = node({ addressLocality: "Denver", addressRegion: "CO", addressCountry: "US" });
  assert.equal(resolveTailNodeTimeZone(denver), "America/Denver");
  const event = mapTailSchemaEvent(denver, opts);
  assert.equal(event.dateISO, "2026-07-01");
  assert.equal(event.facts.find(f => f.id === "date").confidence, 0.9);
});

test("weak provider defaults leave UTC dates and range ends reviewable", () => {
  const opts = { sourceName: "Synthetic", canonicalUrl: "https://example.com/", defaultTimeZone: "Australia/Sydney" };
  for (const location of [undefined, { "@type": "Place", name: "Perth venue" }, { "@type": "VirtualLocation" }]) {
    const input = node({}, { location, startDate: "2026-07-01T15:00:00Z", endDate: "2026-07-03T15:00:00Z" });
    const event = mapTailSchemaEvent(input, opts);
    const date = event.facts.find(f => f.id === "date");
    assert.equal(date.confidence, 0.5);
    assert.equal(date.kept, undefined);
    assert.ok(date.alternatives.includes("2026-07-01"));
    assert.ok(date.alternatives.includes("2026-06-30"));
    assert.equal(event.facts.find(f => f.id === "date_range").confidence, 0.5);
    const explicit = mapTailSchemaEvent({ ...input, timeZone: "Australia/Perth" }, opts);
    assert.equal(explicit.dateISO, "2026-07-01");
    assert.equal(explicit.facts.find(f => f.id === "date").confidence, 0.9);
  }
  const endOnly = mapTailSchemaEvent(node({}, { location: undefined, startDate: "2026-07-01", endDate: "2026-07-03T15:00:00+00:00" }), opts);
  assert.equal(endOnly.facts.find(f => f.id === "date").confidence, 0.9);
  assert.equal(endOnly.facts.find(f => f.id === "date_range").confidence, 0.5);
});

test("TryBooking currency and region defaults cannot establish a venue zone", () => {
  const link = parseTryBookingUrl("https://www.trybooking.com/ABCD");
  for (const offers of [undefined, { priceCurrency: "AUD" }, { priceCurrency: "GBP" }]) {
    const input = node({}, { location: { "@type": "Place", name: "Perth venue" }, offers, startDate: "2026-07-01T15:00:00Z" });
    const result = tryBookingEvent(`<script type="application/ld+json">${JSON.stringify(input)}</script>`, link);
    assert.equal(result.kind, "ok");
    const date = result.event.facts.find(f => f.id === "date");
    assert.equal(date.confidence, 0.5);
    assert.equal(date.kept, undefined);
    assert.ok(date.alternatives.includes("2026-07-01"));
  }
});

test("Australian city namesakes require a matching region", () => {
  const opts = { sourceName: "Synthetic", canonicalUrl: "https://example.com/", defaultTimeZone: "Australia/Sydney" };
  const input = node({ addressLocality: "Perth", addressCountry: "AU" }, { startDate: "2026-07-01T15:00:00Z", endDate: "2026-07-03T15:00:00Z" });
  for (const address of [input.location.address, { ...input.location.address, addressRegion: "TAS" }]) {
    const event = mapTailSchemaEvent({ ...input, location: { ...input.location, address } }, opts);
    assert.equal(event.facts.find(f => f.id === "date").confidence, 0.5);
    assert.equal(event.facts.find(f => f.id === "date").kept, undefined);
    assert.equal(event.facts.find(f => f.id === "date_range").confidence, 0.5);
  }
  const western = { ...input, location: { ...input.location, address: { ...input.location.address, addressRegion: "WA" } } };
  const event = mapTailSchemaEvent(western, opts);
  assert.equal(event.dateISO, "2026-07-01");
  assert.equal(event.facts.find(f => f.id === "date").confidence, 0.9);
  assert.equal(event.facts.find(f => f.id === "date").kept, true);
});


test("Los Angeles needs California evidence to keep the local day", () => {
  const opts = { sourceName: "Synthetic", canonicalUrl: "https://example.com/" };
  const input = node({ addressLocality: "Los Angeles", addressCountry: "US" }, { startDate: "2026-07-02T06:00:00Z" });
  const event = mapTailSchemaEvent(input, opts);
  assert.equal(event.dateISO, "2026-07-02");
  assert.equal(event.facts.find(f => f.id === "date").confidence, 0.5);
  assert.equal(event.facts.find(f => f.id === "date").kept, undefined);
  for (const region of ["CA", "California"]) {
    const located = { ...input, location: { ...input.location, address: { ...input.location.address, addressRegion: region } } };
    assert.equal(mapTailSchemaEvent(located, opts).dateISO, "2026-07-01");
    assert.equal(mapTailSchemaEvent(located, opts).facts.find(f => f.id === "date").kept, true);
  }
  assert.equal(resolveTailTimeZone({ city: "Los Angeles", country: "US", region: "TX" }), undefined);
});

test("uncertain UTC range ends remain reviewable on or before the start day", () => {
  const opts = { sourceName: "Synthetic", canonicalUrl: "https://example.com/" };
  for (const endDate of ["2026-07-01T23:30:00Z", "2026-06-30T23:30:00+00:00"]) {
    const event = mapTailSchemaEvent(node({}, { startDate: "2026-07-01", endDate }), opts);
    const range = event.facts.find(f => f.id === "date_range");
    assert.equal(range.value, `2026-07-01 – ${endDate.slice(0, 10)}`);
    assert.equal(range.confidence, 0.5);
    assert.equal(range.kept, undefined);
  }
  for (const endDate of ["2026-07-01", "2026-06-30", "2026-07-01T23:30:00Z"]) {
    const input = node({}, { startDate: "2026-07-01", endDate, timeZone: "UTC" });
    assert.equal(mapTailSchemaEvent(input, opts).facts.find(f => f.id === "date_range"), undefined);
  }
});
