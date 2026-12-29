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

const { districtEvent, parseDistrictUrl } = await import("../src/customer/studio/research/district.ts");
const extract = (name, address, region = "ae") => {
  const link = parseDistrictUrl(`https://www.district.${region}/events/example-buy-tickets`);
  const node = {
    "@context": "https://schema.org",
    "@type": "Event",
    name,
    startDate: "2026-11-01T21:30:00Z",
    location: { "@type": "Place", name: "Example Hall", ...(address === undefined ? {} : { address }) },
  };
  const result = districtEvent(`<script type="application/ld+json">${JSON.stringify(node)}</script>`, link);
  assert.equal(result?.kind, "ok");
  return result.event;
};

function assertCity(event, city) {
  assert.equal(event.city, city);
  const fact = event.facts.find((item) => item.id === "city");
  if (city === undefined) assert.equal(fact, undefined);
  else {
    assert.equal(fact?.label, city);
    assert.equal(fact?.value, city);
    assert.equal(fact?.source, "District");
    assert.equal(fact?.sourceUrl, "https://www.district.ae/events/example-buy-tickets");
  }
}

test("removes a city suffix only when the address supports it", () => {
  const event = extract("Concert | dUbAi", { addressLocality: "Dubai" });
  assert.equal(event.title, "Concert");
  assertCity(event, "Dubai");
});

test("retains a non-city subtitle even when a city is known", () => {
  const event = extract("Concert | The World Tour", "Main Road - Dubai - United Arab Emirates");
  assert.equal(event.title, "Concert | The World Tour");
  assertCity(event, "Dubai");
});

test("uses another UAE locality instead of assuming Dubai", () => {
  const event = extract("Concert | Abu Dhabi", { addressLocality: "Abu Dhabi" });
  assert.equal(event.title, "Concert");
  assertCity(event, "Abu Dhabi");
});

test("does not infer Dubai or remove a subtitle without location evidence", () => {
  const event = extract("Concert | Dubai", undefined);
  assert.equal(event.title, "Concert | Dubai");
  assertCity(event, undefined);
  assert.equal(event.dateISO, "2026-11-02");
});

test("uses both New Delhi and Delhi in the captured address as evidence", () => {
  const link = parseDistrictUrl("https://www.district.in/events/shreya-ghoshal-the-unstoppable-india-tour-delhi-buy-tickets");
  const html = readFileSync(new URL("../fixtures/research/district/shreya-ghoshal.capture.html", import.meta.url), "utf8");
  const result = districtEvent(html, link);
  assert.equal(result?.kind, "ok");
  assert.equal(result.event.title, "Shreya Ghoshal - The Unstoppable India Tour");
  assert.equal(result.event.city, "New Delhi");
  const fact = result.event.facts.find((item) => item.id === "city");
  assert.equal(fact?.label, "New Delhi");
  assert.equal(fact?.value, "New Delhi");
  assert.equal(fact?.source, "District");
  assert.equal(fact?.sourceUrl, link.url);
});

test("does not infer a Delhi region from New Delhi alone", () => {
  const event = extract("Concert | Delhi", { addressLocality: "New Delhi" }, "in");
  assert.equal(event.title, "Concert | Delhi");
  assert.equal(event.city, "New Delhi");
  assert.equal(event.facts.find((item) => item.id === "city")?.value, "New Delhi");
});
