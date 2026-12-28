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

const providers = [
  { name: "EventCreate", parse: parseEventCreateUrl, extract: eventCreateEvent, input: "https://springgala.eventcreate.com/register?ref=ad", canonical: "https://springgala.eventcreate.com/", marketing: "EventCreate - Event Websites" },
  { name: "TicketSpice", parse: parseTicketSpiceUrl, extract: ticketSpiceEvent, input: "http://loudoun.ticketspice.com/harvest-fair?ref=ad", canonical: "https://loudoun.ticketspice.com/harvest-fair", marketing: "TicketSpice | Event Ticketing" },
  { name: "SimpleTix", parse: parseSimpleTixUrl, extract: simpleTixEvent, input: "https://gardens.simpletix.com/event/lantern-walk?ref=ad", canonical: "https://gardens.simpletix.com/e/lantern-walk", marketing: "SimpleTix" },
];

const preview = `<meta property="og:title" content="Summer Lantern Festival">
<meta property="og:description" content="Join us July 13–19, 2026 for the festival.">`;
const structured = `<script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org", "@type": "Event", name: "Autumn Concert",
  startDate: "2026-10-03", endDate: "2026-10-04",
})}</script>`;
const listing = `<script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org", "@type": "ItemList", itemListElement: [
    { "@type": "ListItem", position: 1, item: { "@type": "Event", name: "First", startDate: "2026-08-01" } },
    { "@type": "ListItem", position: 2, item: { "@type": "Event", name: "Second", startDate: "2026-08-02" } },
  ],
})}</script>`;

for (const provider of providers) {
  test(`${provider.name}: preview range confidence and structured precedence`, () => {
    const link = provider.parse(provider.input);
    assert.equal(link?.kind, "event");
    assert.equal(link.url, provider.canonical);
    const result = provider.extract(preview, link);
    assert.equal(result.kind, "ok");
    assert.equal(result.dateConfidence, 0.75);
    assert.equal(result.event.title, "Summer Lantern Festival");
    assert.equal(result.event.dateISO, "2026-07-13");
    assert.equal(result.event.sourceUrl, provider.canonical);
    for (const [id, value] of [["date", "2026-07-13"], ["date_range", "2026-07-13 – 2026-07-19"]]) {
      const fact = result.event.facts.find((entry) => entry.id === id);
      assert.equal(fact?.value, value);
      assert.equal(fact.confidence, 0.75);
      assert.equal(fact.source, provider.name);
      assert.equal(fact.sourceUrl, provider.canonical);
    }

    const fromSchema = provider.extract(`${preview}${structured}`, link);
    assert.equal(fromSchema.kind, "ok");
    assert.equal(fromSchema.event.title, "Autumn Concert");
    assert.equal(fromSchema.event.dateISO, "2026-10-03");
    assert.equal(fromSchema.event.sourceUrl, provider.canonical);
    for (const [id, value] of [["date", "2026-10-03"], ["date_range", "2026-10-03 – 2026-10-04"]]) {
      const fact = fromSchema.event.facts.find((entry) => entry.id === id);
      assert.equal(fact?.value, value);
      assert.equal(fact.confidence, 0.9);
      assert.equal(fact.source, provider.name);
      assert.equal(fact.sourceUrl, provider.canonical);
    }
  });

  test(`${provider.name}: dateless, marketing and ambiguous listings do not yield events`, () => {
    const link = provider.parse(provider.input);
    assert.equal(link?.kind, "event");
    const cases = [
      ["dateless", `<meta property="og:title" content="Summer Lantern Festival">`],
      ["marketing", `<title>${provider.marketing}</title><meta property="og:title" content="${provider.marketing}"><meta property="og:description" content="July 13–19, 2026">`],
      ["ItemList", `${preview}${listing}`],
    ];
    for (const [label, html] of cases) {
      const result = provider.extract(html, link);
      assert.notEqual(result?.kind, "ok", label);
      if (label === "ItemList") assert.equal(result?.kind, "not_event");
    }
  });
}
