import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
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
    if (url.endsWith(".ts")) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    };
    return nextLoad(url, context);
  },
});

const { parseSongkickUrl, songkickEvent } = await import("../src/customer/studio/research/songkick.ts");
const { resolveEventTimeZone } = await import("../src/customer/studio/research/adapters/timezones.ts");
const link = parseSongkickUrl("https://www.songkick.com/concerts/123-example");
const venue = (address) => ({ "@type": "Place", name: "Example Hall", address });
const eventFor = (overrides) => {
  const node = {
    "@context": "https://schema.org", "@type": "MusicEvent", name: "Example Show",
    startDate: "2026-09-19T03:30:00Z",
    location: venue({ addressLocality: "Brooklyn", addressRegion: "NY", addressCountry: "US" }),
    performer: [{ name: "First Act" }, { name: "Second Act" }],
    eventStatus: "https://schema.org/EventCancelled",
    offers: { url: "https://www.eventbrite.com/e/example-123?aff=songkick" },
    ...overrides,
  };
  const result = songkickEvent(`<script type="application/ld+json">${JSON.stringify(node)}</script>`, link);
  assert.equal(result?.kind, "ok");
  return result.event;
};
const fact = (event, id) => event.facts.find((item) => item.id === id);
const dateIs = (event, expected) => {
  assert.equal(event.dateISO, expected);
  assert.equal(fact(event, "date")?.value, expected);
  assert.equal(fact(event, "date")?.source, "Songkick");
};

test("late US concert uses venue local day and retains evidence", () => {
  const event = eventFor({});
  dateIs(event, "2026-09-18");
  assert.equal(fact(event, "date").confidence, 0.9);
  assert.equal(fact(event, "doors")?.value, "23:30");
  assert.equal(fact(event, "doors")?.label, "Doors 23:30");
  assert.equal(fact(event, "lineup")?.value, "First Act, Second Act");
  assert.equal(fact(event, "status")?.value, "Cancelled");
  const ticketer = fact(event, "ticketer");
  assert.equal(ticketer?.value, "https://www.eventbrite.com/e/example-123");
  assert.equal(ticketer?.source, "Songkick");
  assert.equal(ticketer?.sourceUrl, ticketer.value);
  assert.equal(ticketer?.provenance, "live");
});

test("Brooklyn uses the explicit UTC door time before the concert start", () => {
  for (const suffix of ["Z", "+00:00", "-0000"]) {
    const event = eventFor({ doorTime: `2026-09-19T02:15:00${suffix}` });
    dateIs(event, "2026-09-18");
    assert.equal(fact(event, "doors")?.value, "22:15");
    assert.equal(fact(event, "doors")?.label, "Doors 22:15");
  }
});

test("Brooklyn doors use the winter offset at midnight and preserve written local times", () => {
  const startDate = "2026-01-19T05:00:00+0000";
  assert.equal(fact(eventFor({ startDate }), "doors")?.value, "00:00");
  for (const doorTime of ["2026-01-18T21:30:00", "2026-01-18T21:30:00+02:00"]) {
    assert.equal(fact(eventFor({ startDate, doorTime }), "doors")?.value, "21:30");
  }
});

test("festival converts both UTC range endpoints using object country and region", () => {
  const event = eventFor({
    "@type": "Festival", startDate: "2026-07-18T04:00:00Z", endDate: "2026-07-20T04:00:00+00:00",
    location: venue({ addressRegion: "IL", addressCountry: { "@type": "Country", name: "US" } }),
  });
  dateIs(event, "2026-07-17");
  assert.equal(fact(event, "date_range")?.value, "2026-07-17 – 2026-07-19");
});

test("unknown venue UTC date requires confirmation", () => {
  const event = eventFor({ location: venue({ addressLocality: "Unknown City", addressCountry: "ZZ" }) });
  dateIs(event, "2026-09-19");
  assert.equal(fact(event, "date").confidence, 0.5);
  assert.deepEqual(fact(event, "date").alternatives, ["2026-09-18", "2026-09-19", "2026-09-20"]);
  assert.notEqual(fact(event, "date").kept, true);
});

test("missing country does not interpret a region as a country or an ambiguous US state", () => {
  for (const address of [
    { addressLocality: "Indianapolis", addressRegion: "IN" },
    { addressRegion: "WA" },
    { addressLocality: "Birmingham", addressRegion: "AL" },
    { addressLocality: "Birmingham" },
    { addressRegion: "London" },
  ]) {
    const event = eventFor({ startDate: "2026-07-18T23:30:00Z", location: venue(address) });
    dateIs(event, "2026-07-18");
    assert.equal(fact(event, "date").confidence, 0.5);
    assert.deepEqual(fact(event, "date").alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"]);
    assert.notEqual(fact(event, "date").kept, true);
  }
});

test("Tennessee dates use city evidence and otherwise require confirmation", () => {
  for (const [city, expected] of [["Knoxville", "2026-07-18"], ["Nashville", "2026-07-17"]]) {
    const event = eventFor({ startDate: "2026-07-18T04:30:00Z", location: venue({ addressLocality: city, addressRegion: "TN", addressCountry: "US" }) });
    dateIs(event, expected);
    assert.equal(fact(event, "date").confidence, 0.9);
    assert.equal(fact(event, "date").alternatives, undefined);
  }
  const event = eventFor({ startDate: "2026-07-18T04:30:00Z", location: venue({ addressRegion: "TN", addressCountry: "US" }) });
  dateIs(event, "2026-07-18");
  assert.equal(fact(event, "date").confidence, 0.5);
  assert.deepEqual(fact(event, "date").alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"]);
  assert.notEqual(fact(event, "date").kept, true);
});

test("US city names cannot override missing or conflicting state evidence", () => {
  for (const [city, region] of [
    ["Nashville", "IN"], ["Nashville", "Indiana"], ["Nashville", undefined],
    ["Memphis", "MI"], ["Knoxville", "IA"], ["Chattanooga", "OK"],
    ["Brooklyn", "MI"], ["Austin", "IN"], ["Brooklyn", undefined], ["Denver", undefined],
  ]) {
    const event = eventFor({
      startDate: "2026-07-18T04:30:00Z",
      location: venue({ addressLocality: city, addressRegion: region, addressCountry: "US" }),
    });
    dateIs(event, "2026-07-18");
    assert.equal(fact(event, "date").confidence, 0.5);
    assert.deepEqual(fact(event, "date").alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"]);
    assert.notEqual(fact(event, "date").kept, true);
  }
  for (const [city, region, zone] of [
    ["Memphis", "Tennessee", "America/Chicago"],
    ["Chattanooga", "TN", "America/New_York"],
    ["Austin", "TX", "America/Chicago"],
  ]) {
    assert.equal(resolveEventTimeZone({ city, region, country: "USA" }), zone);
  }
});

test("Austin needs state evidence across the midnight boundary", () => {
  for (const [region, day, confidence] of [
    [undefined, "2026-07-18", 0.5], ["TX", "2026-07-17", 0.9], ["IN", "2026-07-18", 0.5],
  ]) {
    const event = eventFor({
      startDate: "2026-07-18T04:30:00Z",
      location: venue({ addressLocality: "Austin", addressRegion: region, addressCountry: "United States" }),
    });
    dateIs(event, day);
    assert.equal(fact(event, "date").confidence, confidence);
  }
});

test("Songkick requires state or explicit zone evidence even for familiar US city names", () => {
  for (const addressLocality of ["Los Angeles", "San Francisco", "Seattle", "New York", "Chicago", "Minneapolis"]) {
    const event = eventFor({
      startDate: "2026-07-18T06:00:00Z",
      location: venue({ addressLocality, addressCountry: " US " }),
    });
    dateIs(event, "2026-07-18");
    const date = fact(event, "date");
    assert.equal(date.confidence, 0.5, addressLocality);
    assert.deepEqual(date.alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"]);
    assert.notEqual(date.kept, true);
  }
  for (const [addressRegion, timeZone, day] of [
    ["US-CA", undefined, "2026-07-17"],
    [undefined, "America/Chicago", "2026-07-18"],
  ]) {
    const event = eventFor({
      startDate: "2026-07-18T06:00:00Z", timeZone,
      location: venue({ addressLocality: "Los Angeles", addressRegion, addressCountry: "US" }),
    });
    dateIs(event, day);
    assert.equal(fact(event, "date").kept, true);
  }
});

test("split Australian regions use known localities at the Sydney midnight boundary", () => {
  for (const [city, day] of [["Broken Hill", "2026-07-18"], ["Sydney", "2026-07-19"]]) {
    const event = eventFor({
      startDate: "2026-07-18T14:15:00Z",
      location: venue({ addressLocality: city, addressRegion: "NSW", addressCountry: "AU" }),
    });
    dateIs(event, day);
    assert.equal(fact(event, "date").confidence, 0.9);
  }
  assert.equal(resolveEventTimeZone({ city: "Broken Hill", region: "AU-NSW", country: "AU" }), "Australia/Broken_Hill");
  assert.equal(resolveEventTimeZone({ city: "Eucla", region: "AU-WA", country: "AU" }), "Australia/Eucla");
  assert.equal(resolveEventTimeZone({ city: "Unknown", region: "AU-NSW", country: "AU" }), undefined);
  assert.equal(resolveEventTimeZone({ region: "AU-VIC", country: "AU" }), "Australia/Melbourne");
  assert.equal(resolveEventTimeZone({ city: "Broken Hill", country: "AU" }), "Australia/Broken_Hill");
  assert.equal(resolveEventTimeZone({ city: "Lord Howe Island", region: "New South Wales", country: "AUS" }), "Australia/Lord_Howe");
  assert.equal(resolveEventTimeZone({ city: "Eucla", region: "WA", country: "AU" }), "Australia/Eucla");
  assert.equal(resolveEventTimeZone({ city: "Perth", region: "WA", country: "AU" }), "Australia/Perth");
});

test("unresolved split Australian regions require date confirmation", () => {
  for (const region of ["NSW", "New South Wales", "WA", "Western Australia"]) {
    for (const city of [undefined, "Unknown"]) {
      const event = eventFor({
        startDate: "2026-07-18T14:15:00Z",
        location: venue({ addressLocality: city, addressRegion: region, addressCountry: "Australia" }),
      });
      dateIs(event, "2026-07-18");
      assert.equal(fact(event, "date").confidence, 0.5);
      assert.notEqual(fact(event, "date").kept, true);
    }
  }
});

test("multi-zone US states do not provide a region-only zone", () => {
  for (const region of ["OR", "OREGON", "NV", "NEVADA", "AZ", "ARIZONA", "TX", "TEXAS", "TN", "TENNESSEE", "FL", "FLORIDA", "MI", "MICHIGAN", "AK", "ALASKA"]) {
    assert.equal(resolveEventTimeZone({ country: "US", region }), undefined, region);
  }
});

test("country keys only resolve country fields, and multi-zone countries need local evidence", () => {
  for (const key of ["IN", "INDIA", "GB", "UK", "FR", "JP", "AE"]) {
    assert.equal(resolveEventTimeZone({ city: key }), undefined, key);
    assert.equal(resolveEventTimeZone({ region: key }), undefined, key);
  }
  for (const country of ["BR", "NZ", "NEW ZEALAND"]) {
    assert.equal(resolveEventTimeZone({ country }), undefined, country);
  }
  assert.equal(resolveEventTimeZone({ country: "BR", city: "Rio" }), "America/Sao_Paulo");
  assert.equal(resolveEventTimeZone({ country: "NZ", city: "Auckland" }), "Pacific/Auckland");
  assert.equal(resolveEventTimeZone({ country: "IN" }), "Asia/Kolkata");
});

test("date-only and nonzero offset dates remain their written calendar day", () => {
  for (const startDate of ["2026-09-19", "2026-09-19T00:30:00+02:00"]) {
    const event = eventFor({ startDate });
    dateIs(event, "2026-09-19");
    assert.equal(fact(event, "date").confidence, 0.9);
    assert.equal(fact(event, "date").alternatives, undefined);
  }
});

test("conflicting city or region and country do not supply a venue zone", () => {
  for (const address of [
    { addressLocality: "Birmingham", addressRegion: "AL", addressCountry: "US" },
    { addressRegion: "London", addressCountry: "USA" },
    { addressLocality: "Paris", addressCountry: "ZZ" },
    { addressLocality: "London", addressCountry: "France" },
    { addressCountry: "FR" },
    { addressRegion: "Unknown", addressCountry: "FRA" },
    { addressLocality: "Birmingham", addressCountry: "Australia" },
  ]) {
    const event = eventFor({ startDate: "2026-07-18T23:30:00Z", location: venue(address) });
    dateIs(event, "2026-07-18");
    assert.equal(fact(event, "date").confidence, 0.5);
    assert.deepEqual(fact(event, "date").alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"]);
    assert.notEqual(fact(event, "date").kept, true);
  }
});

test("compatible country aliases, reliable country fallback and explicit zones still resolve", () => {
  for (const [address, timeZone, expected] of [
    [{ addressLocality: "Birmingham", addressCountry: "United Kingdom" }, undefined, "2026-07-19"],
    [{ addressLocality: "Paris", addressCountry: "France" }, undefined, "2026-07-19"],
    [{ addressLocality: "Birmingham", addressRegion: "AL", addressCountry: "US" }, "America/Chicago", "2026-07-18"],
  ]) {
    const event = eventFor({ startDate: "2026-07-18T23:30:00Z", location: venue(address), timeZone });
    dateIs(event, expected);
    assert.equal(fact(event, "date").confidence, 0.9);
    assert.equal(fact(event, "date").alternatives, undefined);
  }
});

test("Perth needs a region to distinguish Western Australia from Tasmania", () => {
  for (const [region, day, confidence] of [
    [undefined, "2026-07-18", 0.5],
    ["WA", "2026-07-18", 0.9],
    ["TAS", "2026-07-19", 0.9],
    ["Tasmania", "2026-07-19", 0.9],
  ]) {
    const event = eventFor({
      startDate: "2026-07-18T14:30:00Z",
      location: venue({ addressLocality: "Perth", addressRegion: region, addressCountry: "AU" }),
    });
    dateIs(event, day);
    const date = fact(event, "date");
    assert.equal(date.confidence, confidence);
    if (!region) {
      assert.notEqual(date.kept, true);
      assert.ok(date.alternatives.includes("2026-07-19"));
    }
  }
  assert.equal(resolveEventTimeZone({ postalCity: "Perth", country: "AU" }), undefined);
});

test("a festival keeps its written start but withholds an unresolved UTC end", () => {
  const festival = {
    "@type": "Festival", startDate: "2026-07-17",
    location: venue({ addressLocality: "Miami", addressCountry: "US" }),
  };
  for (const suffix of ["Z", "+00:00", "-0000"]) {
    const event = eventFor({ ...festival, endDate: `2026-07-20T02:00:00${suffix}` });
    dateIs(event, "2026-07-17");
    assert.equal(fact(event, "date").confidence, 0.9);
    assert.equal(fact(event, "date").kept, true);
    assert.equal(fact(event, "date_range"), undefined);
  }
  for (const endDate of ["2026-07-20", "2026-07-20T02:00:00+03:00"]) {
    const event = eventFor({ ...festival, endDate });
    assert.equal(fact(event, "date_range")?.value, "2026-07-17 – 2026-07-20");
  }
});

test("a festival with a written end withholds its range while the UTC start needs confirmation", () => {
  for (const endDate of ["2026-07-20", "2026-07-20T02:00:00+03:00"]) {
    const event = eventFor({
      "@type": "Festival", startDate: "2026-07-18T02:00:00Z", endDate,
      location: venue({ addressLocality: "Miami", addressCountry: "US" }),
    });
    dateIs(event, "2026-07-18");
    assert.deepEqual(fact(event, "date").alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"]);
    assert.equal(fact(event, "date_range"), undefined);
  }
});

test("Miami in Florida resolves a UTC festival end independently of its written start", () => {
  for (const region of ["FL", "Florida"]) {
    const event = eventFor({
      "@type": "Festival", startDate: "2026-07-17", endDate: "2026-07-20T02:00:00Z",
      location: venue({ addressLocality: "Miami", addressRegion: region, addressCountry: "US" }),
    });
    dateIs(event, "2026-07-17");
    assert.equal(fact(event, "date_range")?.value, "2026-07-17 – 2026-07-19");
  }
});

test("French overseas regions take precedence over mainland time", () => {
  const parse = (addressRegion, addressLocality) => eventFor({
    startDate: "2026-07-18T22:30:00Z",
    location: venue({ addressLocality, addressRegion, addressCountry: "France" }),
  });
  for (const region of ["Guadeloupe", undefined]) {
    const event = parse(region, "Pointe-à-Pitre");
    dateIs(event, "2026-07-18");
    assert.equal(fact(event, "date").confidence, 0.9);
  }
  assert.equal(resolveEventTimeZone({ country: "FRA", postalCity: "Pointe a Pitre" }), "America/Guadeloupe");
  assert.equal(resolveEventTimeZone({ country: "FR", city: "Paris", region: "Guadeloupe" }), undefined);
  for (const region of ["Polynésie française", "FR-PF", "Outre-mer"]) {
    const uncertain = parse(region);
    dateIs(uncertain, "2026-07-18");
    assert.equal(fact(uncertain, "date").confidence, 0.5);
    assert.notEqual(fact(uncertain, "date").kept, true);
  }
});

test("French cities without a region need an unambiguous zone", () => {
  for (const [city, zone] of [
    ["Fort-de-France", "America/Martinique"],
    ["Cayenne", "America/Cayenne"],
    ["Mamoudzou", "Indian/Mayotte"],
    ["Saint-Denis", undefined],
  ]) {
    assert.equal(resolveEventTimeZone({ country: "FR", city }), zone);
  }
});

test("French department codes and names resolve their own zones", () => {
  for (const [region, expected] of [
    ["FR-971", "America/Guadeloupe"],
    ["Martinique", "America/Martinique"],
    ["Guyane française", "America/Cayenne"],
    ["La Réunion", "Indian/Reunion"],
    ["Mayotte", "Indian/Mayotte"],
    ["Île-de-France", "Europe/Paris"],
  ]) {
    assert.equal(resolveEventTimeZone({ country: "FR", region }), expected);
  }
});
