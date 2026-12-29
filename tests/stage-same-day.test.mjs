import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { registerHooks } from "node:module";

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

const { onTheStageEvent } = await import("../src/customer/studio/research/onthestage.ts");
const link = {
  kind: "event",
  org: "civic-theatre",
  show: "hadestown",
  canonicalId: "onthestage:civic-theatre:hadestown",
  canonicalUrl: "https://www.onthestage.com/show/civic-theatre/hadestown",
  url: "https://www.onthestage.com/show/civic-theatre/hadestown",
  fallbackTitle: "Hadestown",
};
const place = {
  "@type": "Place",
  name: "Civic Theatre",
  address: { "@type": "PostalAddress", addressLocality: "Chicago", addressRegion: "IL", addressCountry: "US" },
};
const event = (startDate, name = "Performance", extra = {}) => ({ "@type": "TheaterEvent", name, startDate, ...extra });
const html = (data) => `<!doctype html><html><head><title>Hadestown | On The Stage</title>
  <script type="application/ld+json">${JSON.stringify(data)}</script></head><body></body></html>`;
const outcome = (data, selectedDate) => onTheStageEvent(html(data), {
  ...link,
  ...(selectedDate ? { selectedDate } : {}),
});

test("same-day matinee and evening remain ambiguous in either standalone order", () => {
  const matinee = event("2026-11-13T19:00:00-06:00", "Matinee", { location: place });
  const evening = event("2026-11-14T02:00:00Z", "Evening", { name: "Evening Show" });
  for (const performances of [[matinee, evening], [evening, matinee]]) {
    const result = outcome(performances);
    assert.equal(result.kind, "not_event");
    assert.match(result.message, /multiple performances/i);
    assert.match(result.message, /pick the performance you attended/i);
    assert.match(result.message, /2026-11-13/);
  }
});

test("equivalent timestamps collapse while a later local date remains selectable", () => {
  const parent = {
    "@context": "https://schema.org",
    "@type": "TheaterEvent",
    name: "Hadestown Teen Edition",
    startDate: "2026-11-14T01:30:00Z",
    location: place,
    subEvent: [
      event("2026-11-14T01:30:00Z", "Description A"),
      event("2026-11-13T20:30:00-05:00", "Description B"),
      event("2026-11-15T01:30:00Z", "Next Date"),
    ],
  };

  const ambiguous = outcome(parent);
  assert.equal(ambiguous.kind, "not_event");
  assert.deepEqual(ambiguous.message.match(/2026-11-\d\d/g), ["2026-11-13", "2026-11-14"]);

  const selected = outcome(parent, "2026-11-14");
  assert.equal(selected.kind, "ok");
  assert.equal(selected.event.title, "Hadestown Teen Edition");
  assert.equal(selected.event.dateISO, "2026-11-14");
  assert.equal(selected.event.venue, "Civic Theatre");
  assert.equal(selected.event.city, "Chicago");
});

test("same-day subEvent performances use inherited show and venue details", () => {
  const parent = {
    "@context": "https://schema.org",
    "@type": "TheaterEvent",
    name: "Hadestown Teen Edition",
    startDate: "2026-11-14T15:00:00-06:00",
    location: place,
    subEvent: [
      event("2026-11-14T15:00:00-06:00", "Matinee"),
      event("2026-11-14T20:00:00-06:00", "Evening"),
      event("2026-11-15T15:00:00-06:00", "Next day"),
    ],
  };

  const ambiguous = outcome(parent);
  assert.equal(ambiguous.kind, "not_event");
  assert.match(ambiguous.message, /2026-11-14/);
  assert.match(ambiguous.message, /2026-11-15/);

  const selected = outcome(parent, "2026-11-15");
  assert.equal(selected.kind, "ok");
  assert.equal(selected.event.title, "Hadestown Teen Edition");
  assert.equal(selected.event.dateISO, "2026-11-15");
  assert.equal(selected.event.venue, "Civic Theatre");
  assert.equal(selected.event.city, "Chicago");
});

test("a show summary supplies details without adding an opening performance", () => {
  const show = event("2026-11-12", "Hadestown", {
    location: place,
    subEvent: [event("2026-11-12T19:30"), event("2026-11-13T19:30")],
  });
  const selected = outcome(show, "2026-11-12");
  assert.equal(selected.kind, "ok");
  assert.equal(selected.event.title, show.name);
  assert.equal(selected.event.venue, place.name);
  assert.equal(selected.event.dateISO, "2026-11-12");
});

test("Chicago wall times match the venue offset and stay distinct from UTC clock readings", () => {
  const local = event("2026-11-13T19:00", "Hadestown", { location: place });
  const other = event("2026-11-14T19:00");
  const mixed = outcome([local, event("2026-11-13T19:00:00Z"), other], "2026-11-13");
  assert.equal(mixed.kind, "not_event");
  assert.match(mixed.message, /multiple performances/);
  assert.equal(outcome([local, event("2026-11-13T19:00:00-06:00"), other], "2026-11-13").kind, "ok");
});

test("unknown venues and repeated fall-back hours cannot prove a wall time equivalent", () => {
  for (const [location, start, offset] of [
    [undefined, "2026-11-13T19:00", "Z"],
    [place, "2026-11-01T01:30", "-05:00"],
  ]) {
    const result = outcome([event(start, "Show", { location }), event(start + offset)], start.slice(0, 10));
    assert.equal(result.kind, "not_event");
    assert.match(result.message, /multiple performances/);
  }
});

test("nonzero offsets use the Chicago date for prompts, selection and facts", () => {
  const first = event("2026-11-14T02:30:00+01:00", "Hadestown", {
    location: place, endDate: "2026-11-14T04:30:00+01:00",
  });
  const shows = [first, event("2026-11-14T01:30:00Z"), event("2026-11-15T19:30")];
  assert.deepEqual(outcome(shows).message.match(/2026-11-\d\d/g), ["2026-11-13", "2026-11-15"]);
  assert.equal(outcome(shows, "2026-11-14").kind, "not_event");
  assert.equal(outcome([...shows, event("2026-11-14T19:30")], "2026-11-14").kind, "ok");
  for (const result of [outcome(first), outcome(shows, "2026-11-13"), outcome(shows.slice(0, 2))]) {
    assert.equal(result.kind, "ok");
    assert.equal(result.event.dateISO, "2026-11-13");
    assert.equal(result.event.facts.find((fact) => fact.id === "date").value, "2026-11-13");
    assert.equal(result.event.facts.some((fact) => fact.id === "date_range"), false);
  }
});

test("a canonical show with equivalent untyped children maps the performance date", () => {
  const show = event("2026-11-12", "Hadestown", {
    url: link.canonicalUrl,
    location: place,
    subEvent: [{ startDate: "2026-11-13T19:30" }, { startDate: "2026-11-14T02:30+0100" }],
  });
  const result = outcome(show);
  assert.equal(result.kind, "ok");
  assert.equal(result.event.dateISO, "2026-11-13");
  assert.equal(result.event.title, show.name);
});

test("uncertain multi-zone venues preserve local offsets for selection and facts", () => {
  for (const address of [
    { addressLocality: "Phoenix", addressRegion: "AZ", addressCountry: "US" },
    { addressLocality: "Unknown", addressRegion: "AZ", addressCountry: "US" },
    { addressLocality: "Unknown", addressCountry: "CA" },
    { addressLocality: "Unknown", addressCountry: "AU" },
  ]) {
    const first = event("2026-11-13T22:30:00-07:00", "Show", {
      location: { name: "Theatre", address }, endDate: "2026-11-14T00:30:00-07:00",
    });
    const shows = [first, event("2026-11-15T19:00:00-07:00")];
    assert.deepEqual(outcome(shows).message.match(/2026-11-\d\d/g), ["2026-11-13", "2026-11-15"]);
    const result = outcome(shows, "2026-11-13");
    assert.equal(result.kind, "ok");
    assert.equal(result.event.dateISO, "2026-11-13");
    assert.equal(result.event.facts.find((fact) => fact.id === "date").value, "2026-11-13");
    assert.equal(result.event.facts.find((fact) => fact.id === "date_range").value, "2026-11-13 – 2026-11-14");
  }
});

test("a scheduled child inherits show metadata but not its date range", () => {
  const show = event("2026-11-12", "Hadestown", {
    url: link.canonicalUrl, location: place,
    endDate: "2026-12-30", image: "https://example.com/show.jpg",
    organizer: { name: "Theatre Company" },
    subEvent: [{ startDate: "2026-11-13T19:30" }],
  });
  const result = outcome(show, "2026-11-13");
  assert.equal(result.kind, "ok");
  assert.equal(result.event.dateISO, "2026-11-13");
  assert.equal(result.event.assets[0].sourceUrl, show.image);
  assert.equal(result.event.facts.find((fact) => fact.id === "organizer").value, "Theatre Company");
  assert.equal(result.event.facts.some((fact) => fact.id === "date_range"), false);
  const child = { startDate: "2026-11-13T19:30", image: "https://example.com/child.jpg", organizer: "Guest Company" };
  const overridden = outcome({ ...show, subEvent: [child] });
  assert.equal(overridden.event.assets[0].sourceUrl, child.image);
  assert.equal(overridden.event.facts.find((fact) => fact.id === "organizer").value, child.organizer);
});
