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
    if (url.endsWith(".ts")) {
      return {
        format: "module", shortCircuit: true,
        source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      };
    }
    return nextLoad(url, context);
  },
});

const { analyzeJsonLdEvents } = await import("../src/customer/studio/research/jsonLd.ts");
const { parseTicketbudUrl, ticketbudEvent } = await import("../src/customer/studio/research/ticketbud.ts");
const page = "https://example.ticketbud.com/show";
const night = { "@type": "Event", name: "The Show", startDate: "2027-05-01T19:00:00", url: page, location: { name: "The Venue" } };
const block = (value) => `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
const graph = (events) => block({ "@graph": events });

for (const [description, other] of [
  ["different nights", { ...night, startDate: "2027-05-02T19:00:00" }],
  ["different times", { ...night, startDate: "2027-05-01T21:00:00" }],
  ["different names", { ...night, name: "Another Show" }],
]) {
  test(`shared URL with ${description} is ambiguous in either order`, () => {
    for (const events of [[night, other], [other, night]]) {
      for (const html of [events.map(block).join(""), graph(events)]) {
        assert.equal(analyzeJsonLdEvents(html, page).kind, "multi_event");
        assert.equal(ticketbudEvent(html, parseTicketbudUrl(page)).kind, "not_event");
      }
    }
  });
}

test("identical event copies are deduplicated across blocks and graph", () => {
  const result = analyzeJsonLdEvents(block(night) + graph([{ ...night }]), page);
  assert.equal(result.kind, "event");
  assert.equal(result.node.name, night.name);
});

test("unique page match wins over unrelated recommendations in either order", () => {
  const recommendation = { ...night, name: "Other", url: "https://example.ticketbud.com/other" };
  for (const events of [[night, recommendation], [recommendation, night]]) {
    const result = analyzeJsonLdEvents(graph(events), page);
    assert.equal(result.kind, "event");
    assert.equal(result.node.name, night.name);
  }
});

test("ItemList alone is refused and a standalone event remains usable", () => {
  const listing = block({ "@type": "ItemList", itemListElement: [night] });
  assert.equal(analyzeJsonLdEvents(listing, page).kind, "multi_event");
  assert.equal(analyzeJsonLdEvents(listing + block(night), page).kind, "event");
});

test("generic page selection preserves distinct IDs despite a shared expanded URL", () => {
  const show = (venue) => ({
    ...night, url: undefined, "@id": "/" + venue.toLowerCase(),
    "https://schema.org/url": "/tour", location: { name: venue },
  });
  const east = show("East");
  const west = show("West");
  for (const events of [[west, east], [east, west]]) {
    const result = analyzeJsonLdEvents(graph(events), "https://example.org/east");
    assert.equal(result.kind, "event");
    assert.equal(result.node.location.name, "East");
  }
});
