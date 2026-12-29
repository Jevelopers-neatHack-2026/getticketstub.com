import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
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
    if (url.endsWith(".ts")) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    };
    return nextLoad(url, context);
  },
});

const { parseTicketLeapUrl, ticketLeapEvent } = await import("../src/customer/studio/research/ticketleap.ts");
const place = (address) => ({ "@type": "Place", name: "Example Hall", address });
const cases = [
  { name: "summer midnight crossing from region and object country", start: "2027-06-13T03:30:00Z", location: place({ addressRegion: "NY", addressCountry: { "@type": "Country", name: "US" } }), date: "2027-06-12" },
  { name: "winter offset", start: "2027-01-13T04:30:00+00:00", location: place({ addressLocality: "New York", addressCountry: "US" }), date: "2027-01-12" },
  { name: "summer offset at same winter boundary", start: "2027-06-13T04:30:00Z", location: place({ addressRegion: "NY", addressCountry: "US" }), date: "2027-06-13" },
  { name: "virtual location before physical place", start: "2027-06-13T03:30:00Z", location: [{ "@type": "VirtualLocation", address: { addressLocality: "Tokyo" } }, place({ addressLocality: "New York" })], date: "2027-06-12" },
  { name: "explicit local date", start: "2027-06-13T00:30:00-04:00", location: place({ addressRegion: "NY", addressCountry: "US" }), date: "2027-06-13" },
  { name: "date only", start: "2027-06-13", location: place({ addressRegion: "NY", addressCountry: "US" }), date: "2027-06-13" },
  { name: "unknown venue", start: "2027-06-13T03:30:00Z", location: place({ addressLocality: "Unknownville" }), date: "2027-06-13", uncertain: true },
];

for (const host of ["events.ticketleap.com", "www.ticketleap.events"]) {
  for (const example of cases) {
    test(`${host}: ${example.name}`, () => {
      const link = parseTicketLeapUrl(`https://${host}/tickets/synthetic-show?ref=test`);
      assert.equal(link?.kind, "event");
      const node = { "@context": "https://schema.org", "@type": "MusicEvent", name: "Example Concert", startDate: example.start, location: example.location };
      const html = `<script type="application/ld+json">${JSON.stringify(node)}</script>`;
      const result = ticketLeapEvent(html, link);
      assert.equal(result?.kind, "ok");
      const { event } = result;
      const fact = event.facts.find((item) => item.id === "date");
      assert.equal(event.dateISO, example.date);
      assert.equal(fact?.value, event.dateISO);
      assert.equal(event.sourceUrl, "https://events.ticketleap.com/tickets/synthetic-show");
      assert.equal(fact?.sourceUrl, event.sourceUrl);
      assert.equal(fact?.confidence, example.uncertain ? 0.5 : 0.9);
      assert.equal(fact?.kept, example.uncertain ? undefined : true);
      assert.deepEqual(fact?.alternatives, example.uncertain ? ["2027-06-12", "2027-06-13", "2027-06-14"] : undefined);
    });
  }
}
