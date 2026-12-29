import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".ts")) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    };
    return nextLoad(url, context);
  },
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { analyzeJsonLdEvents } = await import("../src/customer/studio/research/jsonLd.ts");
const { parseTicketbudUrl, ticketbudEvent } = await import("../src/customer/studio/research/ticketbud.ts");
const page = "https://example.ticketbud.com/show";
const event = { "@type": "Event", name: "The Show", startDate: "2027-05-01T19:00:00", url: page,
  location: { "@type": "Place", name: "Grand Hall", address: { "@type": "PostalAddress", addressLocality: "Boston" } } };
const block = (value) => `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
const graph = (events) => block({ "@graph": events });

for (const [description, location] of [
  ["different venues", { ...event.location, name: "Other Hall" }],
  ["the same venue name in different cities", { ...event.location, address: { addressLocality: "Portland" } }],
]) {
  test(`${description} are ambiguous in either order and Ticketbud refuses them`, () => {
    const other = { ...event, location };
    for (const events of [[event, other], [other, event]]) {
      for (const html of [events.map(block).join(""), graph(events), block(events[0]) + graph([events[1]])]) {
        assert.equal(analyzeJsonLdEvents(html, page).kind, "multi_event");
        assert.equal(ticketbudEvent(html, parseTicketbudUrl(page)).kind, "not_event");
      }
    }
  });
}

test("equivalent reordered venue objects in graph and standalone blocks remain one event", () => {
  const copy = { ...event, location: { address: { addressLocality: "Boston", "@type": "PostalAddress" }, name: "Grand Hall", "@type": "Place" } };
  for (const events of [[event, copy], [copy, event]]) {
    assert.equal(analyzeJsonLdEvents(block(events[0]) + graph([events[1]]), page).kind, "event");
  }
});

test("missing venue details do not hide a conflict or create one", () => {
  const sparse = { ...event, location: undefined };
  const other = { ...event, location: { name: "Other Hall" } };
  assert.equal(analyzeJsonLdEvents(graph([event, sparse]), page).kind, "event");
  for (const events of [[sparse, event, other], [other, sparse, event]]) {
    assert.equal(analyzeJsonLdEvents(graph(events), page).kind, "multi_event");
  }
});

test("a unique page match wins over an unrelated recommendation", () => {
  const other = { ...event, url: "https://example.ticketbud.com/other", location: { name: "Other Hall" } };
  for (const events of [[event, other], [other, event]]) {
    const result = analyzeJsonLdEvents(graph(events), page);
    assert.equal(result.kind, "event");
    assert.equal(result.node.url, page);
  }
});
