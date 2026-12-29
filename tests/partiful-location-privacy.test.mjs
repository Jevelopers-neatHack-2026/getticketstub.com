import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { registerHooks } from "node:module";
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

const { partifulEvent, parsePartifulUrl } = await import("../src/customer/studio/research/partiful.ts");
const link = parsePartifulUrl("https://partiful.com/e/synthetic123");

function parse(address) {
  const html = `<script type="application/ld+json">${JSON.stringify({
    "@type": "Event", name: "Synthetic Neighborhood Gathering", startDate: "2027-06-15T18:00:00-07:00",
    location: { "@type": "Place", name: "Friends' Garden", ...(address ? { address: { "@type": "PostalAddress", ...address } } : {}) },
  })}</script>`;
  const result = partifulEvent(html, link);
  assert.equal(result?.kind, "ok");
  return result.event;
}

test("Partiful locality and region redaction removes private address fragments", () => {
  const cases = [
    { address: { streetAddress: "742 Evergreen Terrace", addressLocality: "742 Evergreen Terrace", addressRegion: "California" }, private: ["742 Evergreen", "Terrace"] },
    { address: { streetAddress: "19 Lantern Road", addressLocality: "San Francisco", addressRegion: "Unit 4B" }, private: ["19 Lantern", "Unit 4B"] },
    { address: { streetAddress: "6 Cedar Lane", addressLocality: "New York City", addressRegion: "New York" }, private: ["6 Cedar Lane"] },
    { address: undefined, private: [] },
  ];
  for (const item of cases) {
    const event = parse(item.address);
    const serialized = JSON.stringify({ event, facts: event.facts });
    for (const fragment of item.private) assert.ok(!serialized.includes(fragment), `leaked ${fragment}`);
    if (item.address?.addressLocality === "New York City") assert.match(serialized, /New York City/);
  }
});

test("online and hidden Partiful venue handling stays intact", () => {
  const eventFor = (location, eventAttendanceMode) => partifulEvent(
    `<script type="application/ld+json">${JSON.stringify({
      "@type": "Event", name: "Synthetic Neighborhood Gathering", startDate: "2027-06-15T18:00:00-07:00",
      location, eventAttendanceMode,
    })}</script>`,
    link,
  ).event;

  const online = eventFor({
    "@type": "Place", name: "Online", address: {
      "@type": "PostalAddress", streetAddress: "742 Evergreen Terrace", addressLocality: "Los Angeles",
    },
  }, "https://schema.org/OnlineEventAttendanceMode");
  assert.equal(online.venue, undefined);
  assert.equal(online.city, undefined);
  assert.equal(online.facts.find((fact) => fact.id === "attendance")?.value, "Online");

  const hidden = eventFor({
    "@type": "Place", name: "RSVP to see address", address: {
      "@type": "PostalAddress", streetAddress: "742 Evergreen Terrace", addressLocality: "Los Angeles",
    },
  });
  assert.equal(hidden.venue, undefined);
  assert.equal(hidden.city, undefined);
  assert.equal(hidden.facts.find((fact) => fact.id === "venue")?.value, "Location shown after registration");
});
