import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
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

const { parseTicketCoUrl, ticketcoEvent } = await import("../src/customer/studio/research/ticketco.ts");
const link = parseTicketCoUrl("https://example.ticketco.events/no/en/e/show");
const heading = (date) => `<h3><span>Friday</span> <strong>${date}</strong></h3>`;
const title = '<meta property="og:title" content="Real show @TicketCo">';
const extract = (body) => ticketcoEvent(body, link);

for (const wrapper of [
  (s) => `<script>const example = '${s}';</script>`,
  (s) => `<template><template>${s}</template></template>`,
  (s) => `<!-- ${s} -->`,
]) {
  test(`ignores inactive heading and metadata in ${wrapper("example").slice(0, 20)}`, () => {
    const result = extract(`${wrapper(`${title.replace("Real show", "Wrong show")}${heading("1 Jan 2025")}`)}${title}${heading("25 Dec 2026")}`);
    assert.equal(result.kind, "ok");
    assert.equal(result.event.title, "Real show");
    assert.equal(result.event.dateISO, "2026-12-25");
  });
}

test("ignores inactive end dates and location metadata", () => {
  const result = extract(`${title}<template>Ends <strong>30 Dec 2026</strong><meta property="og:description" content="📍 Wrong, Bergen🎟️ Tickets"></template>
    <meta property="og:description" content="📍 Hall, Oslo🎟️ Tickets">${heading("25 Dec 2026")}
    Ends Saturday <strong>26 Dec 2026</strong>`);
  assert.equal(result.kind, "ok");
  assert.equal(result.event.city, "Oslo");
  assert.equal(result.event.facts.find((f) => f.id === "date_range")?.value, "2026-12-25 – 2026-12-26");
});

test("uses the active map in either attribute order and retains apostrophes", () => {
  for (const map of [
    `<div data-location-name="King's Hall" class="map js-google-map"></div>`,
    `<div class='js-google-map' data-location-name="King's Hall"></div>`,
  ]) {
    const result = extract(`${title}${heading("25 Dec 2026")}<!-- <div class="js-google-map" data-location-name="Wrong"></div> -->${map}`);
    assert.equal(result.kind, "ok");
    assert.equal(result.event.venue, "King's Hall");
  }
});

test("an entirely inactive widget produces the manual outcome", () => {
  const result = extract(`${title}<script>${heading("25 Dec 2026")}</script><template>Ends <strong>26 Dec 2026</strong></template>`);
  assert.equal(result.kind, "access_restricted");
  assert.equal(result.suggestedTitle, "Real show");
});

test("finds a genuine date after unrelated headings", () => {
  const result = extract(`${title}<h3><strong>Sold out</strong></h3><h3>Details</h3>${heading("25 Dec 2026")}`);
  assert.equal(result.kind, "ok");
  assert.equal(result.event.dateISO, "2026-12-25");
});
