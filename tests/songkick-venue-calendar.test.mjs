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
  assert.equal(fact(event, "lineup")?.value, "First Act, Second Act");
  assert.equal(fact(event, "status")?.value, "Cancelled");
  const ticketer = fact(event, "ticketer");
  assert.equal(ticketer?.value, "https://www.eventbrite.com/e/example-123");
  assert.equal(ticketer?.source, "Songkick");
  assert.equal(ticketer?.sourceUrl, ticketer.value);
  assert.equal(ticketer?.provenance, "live");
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
    [{ addressLocality: "London", addressCountry: "France" }, undefined, "2026-07-19"],
    [{ addressLocality: "Birmingham", addressRegion: "AL", addressCountry: "US" }, "America/Chicago", "2026-07-18"],
  ]) {
    const event = eventFor({ startDate: "2026-07-18T23:30:00Z", location: venue(address), timeZone });
    dateIs(event, expected);
    assert.equal(fact(event, "date").confidence, 0.9);
    assert.equal(fact(event, "date").alternatives, undefined);
  }
});
