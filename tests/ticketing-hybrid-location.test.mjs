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

const { resolveTailNodeTimeZone, mapTailSchemaEvent } = await import("../src/customer/studio/research/adapters/tail.ts");
const { parseTicketSpiceUrl, ticketSpiceEvent } = await import("../src/customer/studio/research/ticketspice.ts");
const { parseSimpleTixUrl, simpleTixEvent } = await import("../src/customer/studio/research/simpletix.ts");
const { parseEventCreateUrl, eventCreateEvent } = await import("../src/customer/studio/research/eventcreate.ts");

const physical = {
  "@type": "Place",
  name: "Fox Theater",
  address: { "@type": "PostalAddress", addressLocality: "Oakland", addressRegion: "CA", addressCountry: "US" },
};
const virtual = { "@type": "VirtualLocation", url: "https://example.com/live" };
const base = {
  "@type": "MusicEvent",
  name: "Hybrid concert",
  startDate: "2026-07-02T05:00:00Z",
  endDate: "2026-07-02T07:00:00Z",
};
const opts = { sourceName: "Synthetic", canonicalUrl: "https://example.com/event" };
const providers = [
  { name: "TicketSpice", parse: parseTicketSpiceUrl, extract: ticketSpiceEvent, href: "https://loudoun.ticketspice.com/harvest-fair" },
  { name: "SimpleTix", parse: parseSimpleTixUrl, extract: simpleTixEvent, href: "https://gardens.simpletix.com/event/lantern-walk" },
  { name: "EventCreate", parse: parseEventCreateUrl, extract: eventCreateEvent, href: "https://springgala.eventcreate.com/register" },
];

function node(location, extra = {}) {
  return { ...base, location, ...extra };
}

function assertPhysicalVenue(event, expectedDay = "2026-07-01") {
  assert.equal(event.venue, "Fox Theater");
  assert.equal(event.city, "Oakland");
  assert.equal(event.dateISO, expectedDay);
  assert.equal(event.facts.find(f => f.id === "date").confidence, 0.9);
}

for (const provider of providers) {
  test(`${provider.name}: hybrid locations keep physical venue regardless of array order`, () => {
    const link = provider.parse(provider.href);
    for (const locations of [[virtual, physical], [physical, virtual]]) {
      const input = node(locations, { eventAttendanceMode: "https://schema.org/MixedEventAttendanceMode" });
      assert.equal(resolveTailNodeTimeZone(input), "America/Los_Angeles");
      assertPhysicalVenue(mapTailSchemaEvent(input, opts));
      const html = `<script type="application/ld+json">${JSON.stringify(input)}</script>`;
      const result = provider.extract(html, link);
      assert.equal(result.kind, "ok");
      assertPhysicalVenue(result.event);
    }
  });

  test(`${provider.name}: online-only and conflicting venues do not invent a physical location`, () => {
    const link = provider.parse(provider.href);
    const online = node([virtual], { eventAttendanceMode: "https://schema.org/OnlineEventAttendanceMode" });
    const onlineMapped = mapTailSchemaEvent(online, opts);
    assert.equal(resolveTailNodeTimeZone(online), undefined);
    assert.equal(onlineMapped.venue, undefined);
    assert.equal(onlineMapped.city, undefined);
    assert.equal(onlineMapped.facts.some(f => f.id === "attendance"), true);

    const otherPlace = { ...physical, name: "Paramount Theatre", address: { ...physical.address, addressLocality: "Berkeley" } };
    const conflicts = [
      node([virtual, physical, otherPlace], { eventAttendanceMode: "https://schema.org/MixedEventAttendanceMode" }),
      node([otherPlace, physical, virtual], { eventAttendanceMode: "https://schema.org/MixedEventAttendanceMode" }),
    ];
    for (const conflict of conflicts) {
      assert.equal(resolveTailNodeTimeZone(conflict), undefined);
      const mapped = mapTailSchemaEvent(conflict, opts);
      assert.equal(mapped.venue, undefined);
      assert.equal(mapped.city, undefined);
    }

    const onlineModeWithPlace = node(physical, { eventAttendanceMode: "https://schema.org/OnlineEventAttendanceMode" });
    assert.equal(resolveTailNodeTimeZone(onlineModeWithPlace), undefined);
    const onlinePhysicalMapped = mapTailSchemaEvent(onlineModeWithPlace, opts);
    assert.equal(onlinePhysicalMapped.venue, undefined);
    assert.equal(onlinePhysicalMapped.city, undefined);
    assert.equal(onlinePhysicalMapped.facts.some(f => f.id === "attendance"), true);

    for (const input of [online, ...conflicts, onlineModeWithPlace]) {
      const html = `<script type="application/ld+json">${JSON.stringify(input)}</script>`;
      const result = provider.extract(html, link);
      assert.equal(result.kind, "ok");
      assert.equal(result.event.venue, undefined);
      assert.equal(result.event.city, undefined);
    }
  });

  test(`${provider.name}: an ordinary single Place retains its location`, () => {
    const input = node(physical);
    assert.equal(resolveTailNodeTimeZone(input), "America/Los_Angeles");
    assertPhysicalVenue(mapTailSchemaEvent(input, opts));
  });
}
