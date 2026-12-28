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

const { parseTicketbudUrl, ticketbudEvent } = await import("../src/customer/studio/research/ticketbud.ts");
const link = parseTicketbudUrl("https://example.ticketbud.com/show");
const virtual = { "@type": ["https://schema.org/VirtualLocation"], name: "Streaming Service", address: { addressLocality: "Wrong City", addressCountry: "Wrong Country" } };
const physical = { "@type": "https://schema.org/Place", name: "Town Hall", address: { addressLocality: "Calgary", addressRegion: "Alberta", addressCountry: { name: "Canada" } } };

function extract(location) {
  const node = { "@context": "https://schema.org", "@type": "Event", name: "Synthetic Show", startDate: "2027-02-06T23:30:00-07:00", location };
  const result = ticketbudEvent(`<script type="application/ld+json">${JSON.stringify(node)}</script>`, link);
  assert.equal(result?.kind, "ok");
  assert.equal(result.event.dateISO, "2027-02-06");
  return result.event;
}

function checkLocation(location, expected) {
  const event = extract(location);
  assert.equal(event.venue, expected.venue);
  assert.equal(event.city, expected.city);
  const facts = event.facts.filter((fact) => ["venue", "city", "country"].includes(fact.id));
  assert.deepEqual(Object.fromEntries(facts.map((fact) => [fact.id, fact.value])), Object.fromEntries(Object.entries(expected).filter(([, value]) => value !== undefined)));
  for (const fact of facts) {
    assert.equal(fact.source, "Ticketbud");
    assert.equal(fact.sourceUrl, link.url);
    assert.equal(fact.provenance, "live");
  }
}

test("physical location stays together in either order and after empty entries", () => {
  for (const location of [[virtual, physical], [physical, virtual], [null, {}, physical]]) {
    checkLocation(location, { venue: "Town Hall", city: "Calgary", country: "Canada" });
  }
});

test("region is not a city and location data is not combined across entries", () => {
  checkLocation([{ name: "Hall", address: { addressRegion: "Alberta", addressCountry: "Canada" } }, physical], { venue: "Hall", city: undefined, country: "Canada" });
});

test("online-only evidence does not become a physical venue or city", () => {
  checkLocation([virtual], { venue: undefined, city: undefined, country: undefined });
});

test("plain venue strings remain supported", () => {
  checkLocation([virtual, "Local Hall"], { venue: "Local Hall", city: undefined, country: undefined });
});
