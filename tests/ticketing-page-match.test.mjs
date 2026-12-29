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
  { name: "TicketSpice", parse: parseTicketSpiceUrl, extract: ticketSpiceEvent,
    requested: "https://alpha.ticketspice.com/summer", otherTenant: "https://beta.ticketspice.com/summer",
    otherEvent: "/winter", matching: "/summer/register?ref=ad", alias: "http://alpha.ticketspice.com/SUMMER?utm_source=test" },
  { name: "SimpleTix", parse: parseSimpleTixUrl, extract: simpleTixEvent,
    requested: "https://alpha.simpletix.com/e/summer", otherTenant: "https://beta.simpletix.com/e/summer",
    otherEvent: "/e/winter", matching: "/event/summer/register?ref=ad", alias: "http://alpha.simpletix.com/event/SUMMER?utm_source=test" },
  { name: "EventCreate", parse: parseEventCreateUrl, extract: eventCreateEvent,
    requested: "https://summer.eventcreate.com/", otherTenant: "https://winter.eventcreate.com/",
    otherEvent: "//winter.eventcreate.com/register", matching: "/register?ref=ad", alias: "http://summer.eventcreate.com/checkout?utm_source=test" },
];

const preview = '<meta property="og:title" content="Summer Festival"><meta property="og:description" content="July 13, 2026">';
function page(properties) {
  return `${preview}<script type="application/ld+json">${JSON.stringify({
    "@type": "Event", name: "Structured Event", startDate: "2026-10-03", ...properties,
  })}</script>`;
}

for (const provider of providers) {
  for (const name of ["Structured Event", ""]) {
    test(`${provider.name}: checks every Schema.org URL before ${name ? "mapping" : "dated preview"}`, () => {
      const link = provider.parse(provider.requested);
      for (const key of ["http://schema.org/url", "https://schema.org/url"]) {
        const properties = { "@type": "https://schema.org/Event", name };
        assert.equal(provider.extract(page({ ...properties, [key]: provider.otherTenant }), link).kind, "not_event");
        const matching = {
          ...properties, url: provider.matching,
          "http://schema.org/url": provider.alias, "https://schema.org/url": provider.requested,
        };
        const conflict = { ...matching, [key]: [provider.matching, { "@id": provider.otherEvent }] };
        assert.equal(provider.extract(page(conflict), link).kind, "not_event");
        const result = provider.extract(page(matching), link);
        assert.equal(result.kind, "ok");
        assert.equal(result.event.title, name || "Summer Festival");
      }
    });
  }

  test(`${provider.name}: rejects recognizable conflicting event declarations without OG recovery`, () => {
    const link = provider.parse(provider.requested);
    assert.equal(link.kind, "event");
    for (const properties of [
      { url: provider.otherTenant }, { "@id": provider.otherTenant },
      { url: provider.otherEvent }, { "@id": provider.otherEvent },
      { url: provider.matching, "@id": provider.otherTenant },
      { url: provider.otherTenant, "@id": provider.matching },
      { url: provider.otherTenant, name: "" },
      { url: [provider.matching, provider.otherTenant] },
      { url: [{ "@id": provider.otherTenant }] },
      { url: [provider.otherTenant], name: "" },
    ]) {
      assert.equal(provider.extract(page(properties), link).kind, "not_event", JSON.stringify(properties));
    }
  });

  test(`${provider.name}: preserves matching aliases, fragments and missing identities`, () => {
    const link = provider.parse(provider.requested);
    for (const properties of [
      {}, { "@id": "#event" }, { url: provider.matching }, { "@id": provider.alias },
      { url: provider.matching, "@id": "#event" },
      { url: "https://example.org/unrecognized" },
      { url: [provider.matching, { "@id": provider.alias }, "#event"] },
    ]) {
      const result = provider.extract(page(properties), link);
      assert.equal(result.kind, "ok", JSON.stringify(properties));
      assert.equal(result.event.title, "Structured Event");
    }
  });
}

function listing(events) {
  return `${preview}<script type="application/ld+json">${JSON.stringify(events.map((event) => ({
    "@type": "Event", name: "Structured Event", startDate: "2026-10-03", ...event,
  })))}</script>`;
}

test("full Schema.org URLs distinguish and select same-name events", async () => {
  const { analyzeJsonLdEvents } = await import("../src/customer/studio/research/jsonLd.ts");
  const html = listing([{ "http://schema.org/url": "/winter" }, { "https://schema.org/url": "/summer" }]);
  for (const path of ["/summer", "/winter"]) {
    const result = analyzeJsonLdEvents(html, "https://example.org" + path);
    assert.equal(result.kind, "event");
    assert.equal(result.declarations.length, 1);
    assert.equal(result.node["https://schema.org/url"] ?? result.node["http://schema.org/url"], path);
  }
});

test("a large unrelated array leaves a named event readable", async () => {
  const { analyzeJsonLdEvents } = await import("../src/customer/studio/research/jsonLd.ts");
  const html = page({ unrelated: Array(200_000).fill(0) });
  const result = analyzeJsonLdEvents(html, "https://example.org/summer");
  assert.equal(result.kind, "event");
  assert.equal(result.node.name, "Structured Event");
});

test("a large mainEntity array still blocks a conflicting preview", () => {
  const link = parseTicketSpiceUrl("https://alpha.ticketspice.com/summer");
  const mainEntity = Array(200_000).fill(0);
  mainEntity[0] = { "@type": "Event", url: "/winter" };
  const html = preview + `<script type="application/ld+json">${JSON.stringify({ "@type": "WebPage", mainEntity })}</script>`;
  assert.equal(ticketSpiceEvent(html, link).kind, "not_event");
});

for (const provider of providers) {
  test(`${provider.name}: selects the requested event after a redirect`, () => {
    const link = provider.parse(provider.requested);
    const result = provider.extract(listing([
      { url: provider.requested, name: "Summer" },
      { url: provider.otherTenant, name: "Winter" },
    ]), link, new URL(provider.matching, provider.requested).href);
    assert.equal(result.kind, "ok");
    assert.equal(result.event.title, "Summer");
  });

  test(`${provider.name}: checks value-object identities before mapping or preview`, () => {
    const link = provider.parse(provider.requested);
    for (const name of ["Structured Event", ""]) {
      for (const url of [{ "@value": provider.otherTenant }, [provider.matching, { "@value": provider.otherTenant }]]) {
        assert.equal(provider.extract(page({ url, name }), link).kind, "not_event");
      }
      const matching = provider.extract(page({ url: [{ "@value": provider.matching }], name }), link);
      assert.equal(matching.kind, "ok");
      assert.equal(matching.event.title, name || "Summer Festival");
    }
  });

  test(`${provider.name}: validates every duplicate of the selected event in either order`, () => {
    const link = provider.parse(provider.requested);
    for (const name of ["Structured Event", ""]) {
      const copies = [
        { url: provider.requested, name },
        { url: provider.requested, "@id": provider.otherTenant, name },
      ];
      for (const ordered of [copies, [...copies].reverse()]) {
        assert.equal(provider.extract(listing([...ordered, { url: provider.otherEvent, name: "Winter" }]), link).kind, "not_event");
      }
      const unrelated = [
        { url: provider.requested, name: "Summer" },
        { url: provider.otherEvent, "@id": provider.otherTenant, name: "Winter" },
      ];
      const result = provider.extract(listing(unrelated), link);
      assert.equal(result.kind, "ok");
      assert.equal(result.event.title, "Summer");
    }
  });
}

for (const provider of providers) {
  test(`${provider.name}: checks shared event IDs across different URL groups before mapping or preview`, () => {
    const link = provider.parse(provider.requested);
    for (const name of ["Structured Event", ""]) {
      const copies = [
        { url: provider.requested, "@id": "urn:example:festival", name },
        { url: provider.otherTenant, "@id": "urn:example:festival", name },
      ];
      for (const ordered of [copies, [...copies].reverse()]) {
        assert.equal(provider.extract(listing(ordered), link).kind, "not_event");
      }
    }
  });
}

test("shared IDs resolve against the final document and preserve distinct fragments", () => {
  const link = parseTicketSpiceUrl("https://alpha.ticketspice.com/summer");
  const documentUrl = link.url + "/register/";
  const selected = { url: link.url, "@id": "../entity#summer" };
  const other = { url: "/winter", "@id": "https://alpha.ticketspice.com/summer/entity#summer" };
  assert.equal(ticketSpiceEvent(listing([selected, other]), link, documentUrl).kind, "not_event");
  other["@id"] = "https://alpha.ticketspice.com/summer/entity#winter";
  assert.equal(ticketSpiceEvent(listing([selected, other]), link, documentUrl).kind, "ok");
});

test("generic pages cannot select Winter through a later duplicate's Summer ID", async () => {
  const { analyzeJsonLdEvents } = await import("../src/customer/studio/research/jsonLd.ts");
  const html = listing([
    { name: "Winter", url: "/winter" },
    { name: "Winter", url: "/winter", "@id": "/summer" },
    { name: "Spring", url: "/spring" },
  ]);
  assert.equal(analyzeJsonLdEvents(html, "https://example.org/summer").kind, "multi_event");
});

test("a matching ID links supplemental and listed declarations without selecting listing entries", () => {
  const link = parseTicketSpiceUrl("https://alpha.ticketspice.com/summer");
  const id = "urn:example:festival";
  const conflict = { "@id": id, url: "/winter" };
  const selected = page({ url: link.url, "@id": id });
  for (const extra of [
    conflict,
    { "@type": "ItemList", itemListElement: [{ item: { "@type": "Event", ...conflict } }] },
  ]) {
    const html = selected + `<script type="application/ld+json">${JSON.stringify(extra)}</script>`;
    assert.equal(ticketSpiceEvent(html, link).kind, "not_event");
  }
});

for (const provider of providers) {
  test(`${provider.name}: checks JSON-LD sets before mapping or preview`, () => {
    const link = provider.parse(provider.requested);
    for (const name of ["Structured Event", ""]) {
      for (const url of [
        { "@set": [provider.matching, provider.otherEvent] },
        { "@set": [{ "@value": provider.matching }, { "@id": provider.otherTenant }] },
      ]) {
        assert.equal(provider.extract(page({ url, name }), link).kind, "not_event");
      }
      const result = provider.extract(page({ url: { "@set": [provider.matching, { "@id": provider.alias }] }, name }), link);
      assert.equal(result.kind, "ok");
      assert.equal(result.event.title, name || "Summer Festival");
    }
  });

  test(`${provider.name}: validates nested declarations sharing the selected ID without selecting them`, () => {
    const link = provider.parse(provider.requested);
    for (const name of ["Structured Event", ""]) {
      const selected = page({ url: provider.requested, "@id": "#festival", name });
      const nested = (id) => `<script type="application/ld+json">${JSON.stringify({
        "@type": "WebPage", mainEntity: { "@type": "Event", "@id": id, url: provider.otherEvent },
      })}</script>`;
      assert.equal(provider.extract(selected + nested("#festival"), link).kind, "not_event");
      assert.equal(provider.extract(selected + nested("#other"), link).kind, "not_event");
    }
  });
}

test("nested events alone are not eligible for selection", async () => {
  const { analyzeJsonLdEvents } = await import("../src/customer/studio/research/jsonLd.ts");
  const html = `<script type="application/ld+json">${JSON.stringify({
    "@type": "WebPage", mainEntity: { "@type": "Event", "@id": "#festival", url: "/summer" },
  })}</script>`;
  assert.equal(analyzeJsonLdEvents(html, "https://example.org/summer").kind, "none");
});

for (const provider of providers) {
  test(`${provider.name}: checks URL lists before mapping or preview`, () => {
    const link = provider.parse(provider.requested);
    for (const name of ["Structured Event", ""]) {
      const listed = (id) => page({ name, url: { "@list": [provider.matching, { "@id": id }] } });
      assert.equal(provider.extract(listed(provider.otherEvent), link).kind, "not_event");
      const result = provider.extract(listed(provider.alias), link);
      assert.equal(result.kind, "ok");
      assert.equal(result.event.title, name || "Summer Festival");
    }
  });

  test(`${provider.name}: validates a WebPage's primary event before using dated preview metadata`, () => {
    const link = provider.parse(provider.requested);
    const extract = (mainEntity, ...extra) => {
      const nodes = [{ "@type": "WebPage", mainEntity }, ...extra];
      return provider.extract(`${preview}<script type="application/ld+json">${JSON.stringify(nodes)}</script>`, link);
    };
    const event = { "@type": "MusicEvent", name: "Nested Event", "@id": "#festival" };
    const conflict = { ...event, url: provider.otherEvent };
    assert.equal(extract(conflict).kind, "not_event");
    assert.equal(extract([event], { "@id": "#festival", url: provider.otherTenant }).kind, "not_event");
    assert.equal(extract({ "@list": [conflict] }).kind, "not_event");
    for (const primary of [event, { ...event, url: provider.matching }, { ...conflict, "@type": "Organization" }]) {
      const result = extract(primary);
      assert.equal(result.kind, "ok");
      assert.equal(result.event.title, "Summer Festival");
    }
  });

  test(`${provider.name}: only an explicit empty ID links a supplement to the document`, () => {
    const link = provider.parse(provider.requested);
    const selected = page({ "@id": link.url });
    const extract = (id) => provider.extract(selected +
      `<script type="application/ld+json">${JSON.stringify({ "@id": id, url: provider.otherEvent })}</script>`, link);
    assert.equal(extract("").kind, "not_event");
    assert.equal(extract(undefined).kind, "ok");
  });
}

test("a WebPage can declare its primary event separately under the same ID", () => {
  const link = parseSimpleTixUrl("https://alpha.simpletix.com/e/summer");
  const extract = (id) => simpleTixEvent(preview + `<script type="application/ld+json">${JSON.stringify([
    { "@type": "WebPage", "@id": link.url },
    { "@id": id, mainEntity: { "@type": "Event", url: "/e/winter" } },
  ])}</script>`, link);
  assert.equal(extract("").kind, "not_event");
  assert.equal(extract("#other").kind, "ok");
});

for (const provider of providers) {
  test(`${provider.name}: validates a primary event before returning a matching standalone event`, () => {
    const link = provider.parse(provider.requested);
    const extract = (url) => provider.extract(preview + `<script type="application/ld+json">${JSON.stringify([
      { "@type": "Event", name: "Summer", startDate: "2026-10-03", url: provider.requested },
      { "@type": "WebPage", mainEntity: { "@type": "Event", url } },
    ])}</script>`, link);
    for (const url of [provider.otherEvent, provider.otherTenant]) {
      assert.equal(extract(url).kind, "not_event");
    }
    for (const url of [provider.matching, undefined]) {
      const result = extract(url);
      assert.equal(result.kind, "ok");
      assert.equal(result.event.title, "Summer");
    }
  });
}

for (const provider of providers) {
  test(`${provider.name}: checks the primary event when an unnamed standalone event falls back`, () => {
    const link = provider.parse(provider.requested);
    const html = (url) => preview + `<script type="application/ld+json">${JSON.stringify([
      { "@type": "Event", startDate: "2026-10-03" },
      { "@type": "WebPage", mainEntity: { "@type": "Event", url } },
    ])}</script>`;
    assert.equal(provider.extract(html(provider.otherEvent), link).kind, "not_event");
    assert.equal(provider.extract(html(provider.matching), link).kind, "ok");
  });
}

test("local JSON-LD bases apply to IDs in selection, linking and validation", async () => {
  const link = parseSimpleTixUrl("https://alpha.simpletix.com/e/summer");
  const html = (base, nodes) => preview + `<script type="application/ld+json">${JSON.stringify({
    "@context": [{ "@vocab": "https://schema.org/" }, { "@base": base }], "@graph": nodes,
  })}</script>`;
  const selected = { "@type": "Event", "@id": "/e/summer", name: "Summer", startDate: "2026-10-03" };
  assert.equal(simpleTixEvent(html("https://beta.simpletix.com/", [selected]), link).kind, "not_event");
  assert.equal(simpleTixEvent(html("https://alpha.simpletix.com/", [selected]), link).kind, "ok");
  const fragment = { ...selected, "@id": "#event" };
  assert.equal(simpleTixEvent(html("https://beta.simpletix.com/e/summer", [fragment]), link).kind, "not_event");
  assert.equal(simpleTixEvent(html("https://alpha.simpletix.com/e/summer", [fragment]), link).kind, "ok");
  assert.equal(simpleTixEvent(html(null, [selected]), link).kind, "ok");
  const other = { "@type": "Event", "@id": "/e/winter", name: "Winter" };
  const result = simpleTixEvent(html("https://alpha.simpletix.com/", [selected, other]), link);
  assert.equal(result.kind, "ok");
  assert.equal(result.event.title, "Summer");
  const supplement = { "@context": { "@base": "https://alpha.simpletix.com/" }, "@id": "/e/summer", url: "/e/winter" };
  assert.equal(simpleTixEvent(html("https://alpha.simpletix.com/", [selected, supplement]), link).kind, "not_event");
  supplement["@context"]["@base"] = "https://beta.simpletix.com/";
  assert.equal(simpleTixEvent(html("https://alpha.simpletix.com/", [selected, supplement]), link).kind, "ok");
});

test("requested event wins over redirect destination in a listing", () => {
  const link = parseTicketSpiceUrl("https://alpha.ticketspice.com/summer");
  const result = ticketSpiceEvent(listing([
    { url: "/summer", name: "Summer" }, { url: "/winter", name: "Winter" },
  ]), link, "https://alpha.ticketspice.com/winter");
  assert.equal(result.kind, "ok");
  assert.equal(result.event.title, "Summer");
});

test("empty IDs identify the effective base before mapping or preview", () => {
  const link = parseSimpleTixUrl("https://alpha.simpletix.com/e/summer");
  const context = { "@base": "https://beta.simpletix.com/e/winter" };
  for (const name of ["Summer", undefined]) {
    assert.equal(simpleTixEvent(page({ "@context": context, "@id": "", name }), link).kind, "not_event");
  }
  assert.equal(simpleTixEvent(page({ "@context": context }), link).kind, "ok");
  assert.equal(simpleTixEvent(page({ "@context": { "@base": link.url }, "@id": "" }), link).kind, "ok");
});

const iriTerm = { "@id": "https://schema.org/url", "@type": "@id" };

test("the local base applies only to the URL property declared as an ID", () => {
  const link = parseSimpleTixUrl("https://alpha.simpletix.com/e/summer");
  const key = "https://schema.org/url";
  const context = { "@base": "https://beta.simpletix.com/", [key]: iriTerm };
  assert.equal(simpleTixEvent(page({ "@context": context, [key]: "/e/summer" }), link).kind, "not_event");
  assert.equal(simpleTixEvent(page({ "@context": context, url: "/e/summer" }), link).kind, "ok");
});

test("only IRI-valued relative URLs use the local base", () => {
  const link = parseSimpleTixUrl("https://alpha.simpletix.com/e/summer");
  const context = { "@base": "https://beta.simpletix.com/e/winter", url: iriTerm };
  for (const url of ["/e/summer", "#event", "", { "@set": ["/e/summer"] }]) {
    assert.equal(simpleTixEvent(page({ "@context": context, url }), link).kind, "not_event");
  }
  for (const override of [{ "@base": link.url }, { url: "https://schema.org/url" }, null]) {
    assert.equal(simpleTixEvent(page({ "@context": [context, override], url: "/e/summer" }), link).kind, "ok");
  }
});

test("selection and deduplication distinguish inherited IRI bases", () => {
  const link = parseSimpleTixUrl("https://alpha.simpletix.com/e/summer");
  const event = { "@type": "Event", url: "/e/summer", startDate: "2026-10-03" };
  const html = `<script type="application/ld+json">${JSON.stringify({
    "@context": { url: iriTerm, "@base": "https://beta.simpletix.com/" },
    "@graph": [
      { ...event, name: "Other tenant" },
      { ...event, "@context": { "@base": link.url }, name: "Summer" },
    ],
  })}</script>`;
  const result = simpleTixEvent(html, link);
  assert.equal(result.kind, "ok");
  assert.equal(result.event.title, "Summer");
});

test("generic pages retain conflicting canonical and Open Graph matches", async () => {
  const { analyzeJsonLdEvents } = await import("../src/customer/studio/research/jsonLd.ts");
  const url = "https://example.org/summer";
  for (const metadata of ['<link rel="canonical" href="/winter">', '<meta property="og:url" content="/winter">']) {
    const html = metadata + listing([{ url: "/summer" }, { url: "/winter" }]);
    assert.equal(analyzeJsonLdEvents(html, url).kind, "multi_event");
    assert.equal(analyzeJsonLdEvents(html, url, url).kind, "multi_event");
  }
});

test("empty IDs distinguish events with the same name under different bases", async () => {
  const { analyzeJsonLdEvents } = await import("../src/customer/studio/research/jsonLd.ts");
  const url = "https://alpha.simpletix.com/e/summer";
  const html = listing(["https://beta.simpletix.com/e/summer", url].map((base) => ({
    "@context": { "@base": base }, "@id": "",
  })));
  const result = analyzeJsonLdEvents(html, url);
  assert.equal(result.kind, "event");
  assert.equal(result.node["@context"]["@base"], url);
  assert.equal(result.declarations.length, 1);
});

test("generic selection keeps different event IDs sharing a ticket URL in either order", async () => {
  const { analyzeJsonLdEvents } = await import("../src/customer/studio/research/jsonLd.ts");
  for (const key of ["url", "http://schema.org/url", "https://schema.org/url"]) {
    const events = [
      { name: "Winter", "@id": "/winter", [key]: "/tickets" },
      { name: "Summer", "@id": "/summer", [key]: "/tickets" },
    ];
    for (const ordered of [events, [...events].reverse()]) {
      const result = analyzeJsonLdEvents(listing(ordered), "https://example.org/summer");
      assert.equal(result.kind, "event");
      assert.equal(result.node.name, "Summer");
      assert.deepEqual(result.declarations, [result.node]);
      assert.equal(analyzeJsonLdEvents(listing(ordered), "https://example.org/tickets").kind, "multi_event");
    }
  }
});

test("expanded mainEntity properties are all checked before a dated preview", () => {
  const link = parseTicketSpiceUrl("https://alpha.ticketspice.com/summer");
  const primary = (path) => ({ "@type": "https://schema.org/Event", "https://schema.org/url": path });
  const extract = (props) => ticketSpiceEvent(preview + `<script type="application/ld+json">${JSON.stringify({
    "@type": "https://schema.org/WebPage", ...props,
  })}</script>`, link);
  const matching = {
    mainEntity: primary("/summer"),
    "http://schema.org/mainEntity": primary("/summer"),
    "https://schema.org/mainEntity": primary("/summer"),
  };
  assert.equal(extract(matching).kind, "ok");
  for (const key of Object.keys(matching)) {
    assert.equal(extract({ [key]: primary("/winter") }).kind, "not_event");
    assert.equal(extract({ ...matching, [key]: { "@set": [primary("/winter")] } }).kind, "not_event");
  }
});

for (const provider of providers) {
  test(`${provider.name}: local Schema.org prefixes and terms identify events before mapping or preview`, () => {
    const link = provider.parse(provider.requested);
    const context = {
      "@vocab": "https://schema.org/", tickets: "schema:url",
      booking: { "@id": "http://schema.org/url" }, schema: "https://schema.org/",
      other: "https://example.org/",
    };
    for (const name of ["Summer", ""]) {
      const event = { "@context": context, "@type": "schema:Event", name, url: provider.matching };
      for (const key of ["schema:url", "tickets", "booking"]) {
        assert.equal(provider.extract(page({ ...event, [key]: provider.otherTenant }), link).kind, "not_event", key);
        const result = provider.extract(page({ ...event, [key]: provider.alias, "other:url": provider.otherTenant }), link);
        assert.equal(result.kind, "ok");
        assert.equal(result.event.title, name || "Summer Festival");
      }
    }
  });
}

test("compact primary declarations inherit aliases and honor local ID coercion and overrides", () => {
  const link = parseSimpleTixUrl("https://alpha.simpletix.com/e/summer");
  const extract = (override) => simpleTixEvent(preview + `<script type="application/ld+json">${JSON.stringify({
    "@context": [
      { s: { "@id": "http://schema.org/", "@prefix": true }, "@base": "https://beta.simpletix.com/" },
      { primary: "s:mainEntity", tickets: { "@id": "s:url", "@type": "@id" } },
    ],
    "@type": "s:WebPage", primary: { "@context": override, "@type": "s:Event", tickets: "/e/summer" },
  })}</script>`, link);
  assert.equal(extract(undefined).kind, "not_event");
  for (const override of [null, { tickets: "https://example.org/url" }, { tickets: "s:url" }, { "@base": link.url }]) {
    assert.equal(extract(override).kind, "ok");
  }
});

test("selection distinguishes events by inherited compact URL properties", async () => {
  const { analyzeJsonLdEvents } = await import("../src/customer/studio/research/jsonLd.ts");
  const html = `<script type="application/ld+json">${JSON.stringify({
    "@context": { s: "https://schema.org/", tickets: "s:url" },
    "@graph": ["/winter", "/summer"].map((tickets) => ({ "@type": "s:Event", name: "Festival", tickets })),
  })}</script>`;
  const result = analyzeJsonLdEvents(html, "https://example.org/summer");
  assert.equal(result.kind, "event");
  assert.equal(result.node.tickets, "/summer");
});

test("the first active HTML base sets the document base for embedded identities", () => {
  const link = parseSimpleTixUrl("https://alpha.simpletix.com/e/summer");
  const beta = '<BASE data-href="/" HREF=//beta.simpletix.com/e/&#115;ummer>';
  const alpha = '<base href="https://alpha.simpletix.com/">';
  const inactive = `<!--${alpha}--><script>const tag = '${alpha}'</script><template>${alpha}</template><base target="_blank">`;
  for (const name of ["Summer", ""]) {
    for (const identity of [{ "@id": "/e/summer" }, { "@id": "#festival" }, { url: "/e/summer" }, { url: { "@id": "/e/summer" } }]) {
      const html = page({ name, ...identity });
      assert.equal(simpleTixEvent(inactive + beta + alpha + html, link).kind, "not_event");
      assert.equal(simpleTixEvent(alpha + beta + html, link).kind, "ok");
    }
    const event = { name, "@id": "/e/summer" };
    assert.equal(simpleTixEvent(beta + page({ ...event, "@context": { "@base": link.url } }), link).kind, "ok");
    assert.equal(simpleTixEvent(beta + page({ ...event, "@context": [{ "@base": link.url }, null] }), link).kind, "not_event");
  }
});

test("Schema.org aliases can refer to other local terms regardless of order", () => {
  const link = parseSimpleTixUrl("https://alpha.simpletix.com/e/summer");
  const context = { booking: "tickets", tickets: { "@id": "s:url" }, s: "https://schema.org/" };
  for (const definitions of [context, [context, { second: "booking" }]]) {
    const key = Array.isArray(definitions) ? "second" : "booking";
    assert.equal(simpleTixEvent(page({ "@context": definitions, [key]: "/e/winter" }), link).kind, "not_event");
    assert.equal(simpleTixEvent(page({ "@context": definitions, [key]: "/e/summer" }), link).kind, "ok");
  }
});

test("a shared expanded ticket URL cannot mask distinct short URLs", async () => {
  const { analyzeJsonLdEvents } = await import("../src/customer/studio/research/jsonLd.ts");
  const events = ["/winter", "/summer"].map((url) => ({ "https://schema.org/url": "/tickets", url }));
  for (const ordered of [events, [...events].reverse()]) {
    const result = analyzeJsonLdEvents(listing(ordered), "https://example.org/summer");
    assert.equal(result.kind, "event");
    assert.equal(result.node.url, "/summer");
    assert.deepEqual(result.declarations, [result.node]);
  }
});

test("shared ticket URLs do not merge conflicting event names or dates without a common ID", async () => {
  const { analyzeJsonLdEvents } = await import("../src/customer/studio/research/jsonLd.ts");
  const target = "https://example.org/tickets";
  for (const shared of [
    { "https://schema.org/url": "/tickets" },
    { "@context": { booking: "http://schema.org/url" }, booking: "/tickets" },
    { url: "/tickets" },
  ]) {
    const summer = { ...shared, name: "Summer", startDate: "2026-07-01", endDate: "2026-07-02" };
    for (const different of [
      { name: "Winter" }, { startDate: "2026-06-30" }, { endDate: "2026-07-03" },
      { name: "Winter", startDate: "2026-12-01", endDate: "2026-12-02" },
    ]) {
      for (const id of [undefined, "#winter"]) {
        const other = { ...summer, ...different, "@id": id };
        for (const events of [[summer, other], [other, summer]]) {
          assert.equal(analyzeJsonLdEvents(listing(events), target).kind, "multi_event");
        }
      }
    }
    const partial = { ...summer, name: undefined };
    assert.equal(analyzeJsonLdEvents(listing([summer, partial]), target).kind, "event");
    const identified = { ...summer, "@id": "#event" };
    for (const copy of [summer, { ...identified, name: "Updated Summer" }]) {
      const result = analyzeJsonLdEvents(listing([identified, copy]), target);
      assert.equal(result.kind, "event");
      assert.equal(result.declarations.length, 2);
    }
  }
});

test("local ID aliases are checked on events and URL references before mapping or preview", () => {
  const link = parseTicketSpiceUrl("https://alpha.ticketspice.com/summer");
  const context = { "@vocab": "https://schema.org/", id: "@id", ref: { "@id": "@id" } };
  const beta = "https://beta.ticketspice.com/summer";
  for (const name of ["Summer", ""]) {
    const event = { "@context": context, name, "https://schema.org/url": link.url };
    for (const props of [
      { id: beta }, { "@id": "#event", id: beta }, { url: { ref: beta } },
      { url: { "@set": [{ id: beta }] } },
    ]) {
      assert.equal(ticketSpiceEvent(page({ ...event, ...props }), link).kind, "not_event");
    }
    assert.equal(ticketSpiceEvent(page({ ...event, id: link.url, url: { ref: "#event" } }), link).kind, "ok");
  }
});

test("aliased IDs distinguish events and link supplemental and primary declarations", () => {
  const link = parseTicketSpiceUrl("https://alpha.ticketspice.com/summer");
  const context = { "@vocab": "https://schema.org/", id: "@id" };
  const graph = (...nodes) => preview + `<script type="application/ld+json">${JSON.stringify({
    "@context": context, "@graph": nodes,
  })}</script>`;
  const summer = { "@type": "Event", id: "/summer", name: "Summer", url: "https://example.org/tickets" };
  const winter = { ...summer, id: "/winter", name: "Winter" };
  for (const nodes of [[winter, summer], [summer, winter]]) {
    const result = ticketSpiceEvent(graph(...nodes), link);
    assert.equal(result.kind, "ok");
    assert.equal(result.event.title, "Summer");
  }
  const conflict = { id: "/summer", url: "/winter" };
  assert.equal(ticketSpiceEvent(graph({ ...summer, url: link.url }, conflict), link).kind, "not_event");
  const webPage = { "@type": "WebPage", id: "#page" };
  const primary = { "@id": "#page", mainEntity: { "@type": "Event", id: "/summer" } };
  assert.equal(ticketSpiceEvent(graph(webPage, primary, conflict), link).kind, "not_event");
});

test("local keyword aliases cannot hide a conflict inside a graph or URL container", () => {
  const link = parseTicketSpiceUrl("https://alpha.ticketspice.com/summer");
  const context = { "@vocab": "https://schema.org/", graph: "@graph", type: "@type", values: "@list", text: "@value" };
  const extract = (url) => ticketSpiceEvent(preview + `<script type="application/ld+json">${JSON.stringify({
    "@context": context, graph: [{ type: "Event", name: "Summer", url: { values: [{ text: url }] } }],
  })}</script>`, link);
  assert.equal(extract("/winter").kind, "not_event");
  assert.equal(extract("/summer").event.title, "Summer");
});

test("compact IRIs expand on IDs and ID-coerced URLs only", () => {
  const link = parseSimpleTixUrl("https://alpha.simpletix.com/e/summer");
  const context = { beta: "https://beta.simpletix.com/e/", tickets: iriTerm };
  for (const name of ["Summer", ""]) {
    const event = { "@context": context, name };
    for (const props of [
      { "@id": "beta:summer" }, { tickets: "beta:summer" }, { url: { "@id": "beta:summer" } },
    ]) {
      assert.equal(simpleTixEvent(page({ ...event, ...props }), link).kind, "not_event");
    }
    assert.equal(simpleTixEvent(page({ ...event, url: "beta:summer" }), link).kind, "ok");
    assert.equal(simpleTixEvent(page({ ...event, "@context": [context, { beta: null }], tickets: "beta:summer" }), link).kind, "ok");
  }
});

test("compact IDs select matching events and link expanded IDs", () => {
  const link = parseSimpleTixUrl("https://alpha.simpletix.com/e/summer");
  const context = { alpha: { "@prefix": true, "@id": "https://alpha.simpletix.com/e/" } };
  const summer = { "@context": context, "@id": "alpha:summer", name: "Summer" };
  const other = { "@context": context, "@id": "alpha:winter", name: "Winter" };
  const result = simpleTixEvent(listing([other, summer]), link);
  assert.equal(result.kind, "ok");
  assert.equal(result.event.title, "Summer");
  const supplement = { "@id": link.url, url: "/e/winter" };
  assert.equal(simpleTixEvent(page(summer) + `<script type="application/ld+json">${JSON.stringify(supplement)}</script>`, link).kind, "not_event");
});

test("a compact mainEntity reference links the primary event only when coerced to an ID", () => {
  const link = parseSimpleTixUrl("https://alpha.simpletix.com/e/summer");
  const extract = (type) => simpleTixEvent(preview + `<script type="application/ld+json">${JSON.stringify({
    "@context": {
      alpha: "https://alpha.simpletix.com/e/",
      primary: { "@id": "https://schema.org/mainEntity", "@type": type },
    },
    "@type": "WebPage", primary: { "@set": ["alpha:summer"] },
    about: { "@type": "Event", "@id": link.url, url: "/e/winter" },
  })}</script>`, link);
  assert.equal(extract("@id").kind, "not_event");
  assert.equal(extract(undefined).kind, "ok");
});

test("short URL and mainEntity terms respect local overrides, disablement and inheritance", () => {
  const link = parseTicketSpiceUrl("https://alpha.ticketspice.com/summer");
  const context = { "@vocab": "https://schema.org/", url: "https://schema.org/url", mainEntity: "https://schema.org/mainEntity" };
  for (const definition of ["https://schema.org/sameAs", null, { "@id": null }]) {
    const contexts = [context, { url: definition }];
    for (const name of ["Summer", ""]) {
      const event = { "@context": contexts, name, url: "/winter" };
      assert.equal(ticketSpiceEvent(page(event), link).kind, "ok");
      assert.equal(ticketSpiceEvent(page({ ...event, "https://schema.org/url": "/winter" }), link).kind, "not_event");
    }
    const html = preview + `<script type="application/ld+json">${JSON.stringify({
      "@context": [context, { mainEntity: definition }], "@type": "WebPage",
      mainEntity: { "@type": "Event", url: "/winter" },
    })}</script>`;
    assert.equal(ticketSpiceEvent(html, link).kind, "ok");
  }
  assert.equal(ticketSpiceEvent(page({ "@context": { id: "@id" }, url: "/winter" }), link).kind, "not_event");
});

test("child contexts share a vocabulary and isolate their overrides", async (t) => {
  const { analyzeJsonLdEvents } = await import("../src/customer/studio/research/jsonLd.ts");
  const vocab = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`shared${i}`, "https://schema.org/url"]));
  const graph = Array.from({ length: 64 }, (_, i) => ({
    "@context": { [`shared${i}`]: null }, "@type": "Event", name: "Festival",
    [`shared${i}`]: "/ignore", [`shared${(i + 1) % 64}`]: `/show-${i}`,
  }));
  const html = `<script type="application/ld+json">${JSON.stringify({ "@context": vocab, "@graph": graph })}</script>`;
  // Count term writes instead of relying on timing or garbage collection.
  const set = Map.prototype.set;
  let writes = 0;
  t.mock.method(Map.prototype, "set", function (key, value) {
    if (typeof key === "string" && key.startsWith("shared")) writes++;
    return set.call(this, key, value);
  });
  const result = analyzeJsonLdEvents(html, "https://example.org/show-5");
  t.mock.restoreAll();
  assert.equal(result.kind, "event");
  assert.equal(result.node.shared6, "/show-5");
  assert.ok(writes <= Object.keys(vocab).length + graph.length, `wrote ${writes} terms`);
});

for (const provider of providers) {
  test(`${provider.name}: local type aliases cannot hide conflicts behind a dated preview`, () => {
    const link = provider.parse(provider.requested);
    const context = {
      "@vocab": "https://schema.org/", Show: "https://schema.org/Event",
      s: "http://schema.org/", Page: { "@id": "s:WebPage" }, Listing: "ItemList",
    };
    const conflict = { "@type": ["Thing", "Show"], url: provider.otherEvent };
    for (const node of [
      conflict,
      { "@type": "Page", mainEntity: conflict },
      { "@type": "Listing", itemListElement: [{ item: conflict }] },
    ]) {
      assert.equal(provider.extract(page({ "@context": context, ...node }), link).kind, "not_event");
    }
    const matched = provider.extract(page({ "@context": context, "@type": "Show", url: provider.requested }), link);
    assert.equal(matched.event.title, "Structured Event");
  });
}

test("nested URL values select and deduplicate the requested event with their own bases", () => {
  const link = parseTicketSpiceUrl("https://alpha.ticketspice.com/summer");
  const destination = "https://alpha.ticketspice.com/winter";
  for (const properties of [
    { url: [{ "@id": "/summer" }] },
    { url: { "@context": { "@base": link.url, ref: "@id" }, ref: "" } },
    { "@context": { tickets: iriTerm, "@base": link.url }, tickets: { "@list": [""] } },
    { "@context": { tickets: iriTerm, "@base": "https://beta.ticketspice.com/" },
      tickets: { "@set": [{ "@value": "/summer" }] } },
  ]) {
    for (const copies of [[], [{ url: link.url, name: "Summer" }]]) {
      const result = ticketSpiceEvent(listing([
        { ...properties, name: "Summer" }, ...copies, { url: "/winter", name: "Winter" },
      ]), link, destination);
      assert.equal(result.kind, "ok");
      assert.equal(result.event.title, "Summer");
    }
  }
});

for (const provider of providers) {
  test(`${provider.name}: checks nested event identities for mapping and preview`, () => {
    const link = provider.parse(provider.requested);
    for (const name of ["Structured Event", ""]) {
      for (const nested of [
        { "@nest": { url: provider.otherTenant } },
        { groups: [{ target: provider.matching }, { target: provider.otherEvent }] },
        { groups: { "@context": { target: "https://schema.org/url" }, target: provider.otherTenant } },
      ]) {
        const context = { "@vocab": "https://schema.org/", groups: "@nest", target: "https://schema.org/url" };
        assert.equal(provider.extract(page({ "@context": context, name, ...nested }), link).kind, "not_event");
      }
      const result = provider.extract(page({ "@context": { "@vocab": "https://schema.org/", groups: "@nest" }, name, groups: { url: provider.matching } }), link);
      assert.equal(result.kind, "ok");
      assert.equal(result.event.title, name || "Summer Festival");
    }
  });

  test(`${provider.name}: prefers a unique canonical listing match after redirect`, () => {
    const link = provider.parse(provider.requested);
    const result = provider.extract(listing([
      { url: provider.alias, name: "Summer" },
      { url: provider.otherTenant, name: "Winter" },
    ]), link, new URL(provider.otherTenant, provider.requested).href);
    assert.equal(result.kind, "ok");
    assert.equal(result.event.title, "Summer");
    const ambiguous = provider.extract(listing([
      { url: provider.alias, name: "Summer" },
      { url: new URL(provider.matching, provider.requested).href, name: "Another summer" },
      { url: provider.otherTenant, name: "Winter" },
    ]), link, new URL(provider.otherTenant, provider.requested).href);
    assert.equal(ambiguous.kind, "not_event");
    const linkedConflict = provider.extract(listing([
      { url: provider.alias, "@id": "urn:example:summer", name: "Summer" },
      { url: provider.otherTenant, "@id": "urn:example:summer", name: "Supplement" },
      { url: provider.otherTenant, name: "Winter" },
    ]), link, new URL(provider.otherTenant, provider.requested).href);
    assert.equal(linkedConflict.kind, "not_event");
  });
}

test("expanded and aliased ItemList properties refuse dated listing previews", () => {
  const link = parseSimpleTixUrl("https://alpha.simpletix.com/e/summer");
  const event = { "@type": "Event", url: "/e/winter" };
  for (const property of ["https://schema.org/itemListElement", "entries"]) {
    for (const item of [event, { "@type": "ListItem", "http://schema.org/item": event }, { "@type": "ListItem", entry: event }]) {
      const list = { "@context": { entries: "https://schema.org/itemListElement", entry: "http://schema.org/item" }, "@type": "ItemList", [property]: [item] };
      const html = preview + `<script type="application/ld+json">${JSON.stringify(list)}</script>`;
      assert.equal(simpleTixEvent(html, link).kind, "not_event");
    }
  }
});

for (const provider of providers) {
  for (const name of ["Structured Event", ""]) {
    test(`${provider.name}: links nested IDs to their owning declarations before ${name ? "mapping" : "preview"}`, () => {
      const link = provider.parse(provider.requested);
      const nested = {
        "@context": { details: "@nest" },
        details: [{ "@nest": { "@context": { "@base": "https://example.org/events/", ref: "@id" }, ref: "festival" } }],
      };
      for (const [identity, reference] of [
        [{ "@nest": { "@id": "#festival" } }, { "@id": "#festival" }],
        [nested, { "@id": "https://example.org/events/festival" }],
        [{ "@id": "https://example.org/events/festival" }, nested],
      ]) {
        const selected = page({ name, url: provider.requested, ...identity });
        const extract = (url) => provider.extract(selected +
          `<script type="application/ld+json">${JSON.stringify({ ...reference, url })}</script>`, link);
        assert.equal(extract(provider.otherEvent).kind, "not_event");
        assert.equal(extract(provider.matching).event.title, name || "Summer Festival");
      }
    });
  }

  test(`${provider.name}: checks nested primary events before a dated preview`, () => {
    const link = provider.parse(provider.requested);
    const extract = (properties) => provider.extract(page({ "@type": "WebPage", ...properties }), link);
    for (const [url, kind] of [[provider.otherEvent, "not_event"], [provider.matching, "ok"]]) {
      const primary = { "@type": "Event", url, name: "Nested event" };
      for (const properties of [
        { "@nest": { mainEntity: primary } },
        { "@context": { groups: "@nest" }, groups: [
          { mainEntity: { "@type": "Event", url: provider.requested } },
          { "@context": { focus: "https://schema.org/mainEntity" }, focus: { "@set": [primary] } },
        ] },
        { "@nest": {
          "@context": { "@base": "https://example.org/events/", focus: { "@id": "https://schema.org/mainEntity", "@type": "@id" } },
          focus: "festival",
        }, about: { ...primary, "@id": "https://example.org/events/festival" } },
      ]) {
        const result = extract(properties);
        assert.equal(result.kind, kind);
        if (kind === "ok") assert.equal(result.event.title, "Summer Festival");
      }
    }
  });

  test(`${provider.name}: matching URLs for one resolved ID select a single event in either order`, () => {
    const link = provider.parse(provider.requested);
    const id = "urn:example:summer";
    const exact = { url: provider.requested, "@id": id };
    const alias = { url: provider.matching, "@id": id };
    const supplement = `<script type="application/ld+json">${JSON.stringify({ "@id": id, url: provider.otherEvent })}</script>`;
    for (const ordered of [[exact, alias], [alias, exact]]) {
      const html = listing(ordered);
      assert.equal(provider.extract(html, link).kind, "ok");
      assert.equal(provider.extract(html + supplement, link).kind, "not_event");
    }
    const partial = { ...alias, name: "" };
    const result = provider.extract(listing([partial, exact]), link);
    assert.equal(result.event.title, "Structured Event");
    const anonymous = { url: [provider.matching, provider.otherEvent] };
    assert.equal(provider.extract(listing([exact, alias, anonymous]), link).kind, "not_event");
    const nested = (ref) => ({ "@context": { group: "@nest", ex: "urn:example:" }, group: { "@id": ref } });
    assert.equal(provider.extract(listing([exact, { url: provider.matching, ...nested("ex:summer") }]), link).kind, "ok");
    for (const url of [provider.requested, provider.matching]) {
      assert.equal(provider.extract(listing([exact, { url, ...nested("ex:winter") }]), link).kind, "not_event");
    }
  });
}

test("nested types, graph entries, list properties and URL references retain their owner's context", () => {
  const link = parseTicketSpiceUrl("https://alpha.ticketspice.com/summer");
  const conflict = { "@type": "Event", url: "/winter" };
  for (const properties of [
    { "@type": undefined, "@nest": { "@context": { show: "https://schema.org/Event" }, "@type": "show" }, url: "/winter" },
    { "@type": "WebPage", "@nest": { "@graph": [conflict] } },
    { "@type": "ItemList", "@nest": { itemListElement: [{ "@nest": { item: conflict } }] } },
    { url: { "@nest": { "@context": { ref: "@id" }, ref: "/winter" } } },
  ]) {
    assert.equal(ticketSpiceEvent(page(properties), link).kind, "not_event", JSON.stringify(properties));
  }
});

for (const provider of providers) {
  for (const name of ["Structured Event", ""]) {
    test(`${provider.name}: type-scoped URL aliases are checked before ${name ? "mapping" : "preview"}`, () => {
      const link = provider.parse(provider.requested);
      const context = {
        kind: "@type", s: "https://schema.org/",
        Show: { "@id": "s:Event", "@context": { booking: "s:url" } },
      };
      for (const type of [{ "@type": "Show" }, { "@type": undefined, kind: ["Show", "Thing"] }]) {
        const extract = (booking) => provider.extract(page({ "@context": context, ...type, name, booking }), link);
        assert.equal(extract(provider.otherTenant).kind, "not_event");
        assert.equal(extract([provider.matching, provider.otherEvent]).kind, "not_event");
        assert.equal(extract(provider.alias).event.title, name || "Summer Festival");
      }
    });
  }

  test(`${provider.name}: list and set containers in ItemList block dated previews`, () => {
    const link = provider.parse(provider.requested);
    const event = { "@type": "Event", url: provider.otherEvent };
    for (const key of ["@list", "@set", "ordered", "entries"]) {
      const wrapped = { [key]: [event] };
      for (const itemListElement of [
        wrapped,
        { [key]: [{ "@type": "ListItem", item: event }] },
        { "@type": "ListItem", item: wrapped },
      ]) {
        const html = page({ "@context": { ordered: "@list", entries: "@set" }, "@type": "ItemList", itemListElement });
        assert.equal(provider.extract(html, link).kind, "not_event", JSON.stringify(itemListElement));
      }
    }
  });

  test(`${provider.name}: included events participate in standalone selection before preview`, () => {
    const link = provider.parse(provider.requested);
    const winter = { "@type": "Event", url: provider.otherTenant, name: "Winter" };
    const summer = { "@type": "Event", url: provider.matching, name: "Summer" };
    for (const key of ["@included", "included"]) {
      const extract = (entries) => provider.extract(page({
        "@context": { included: "@included" }, "@type": "WebPage", [key]: entries,
      }), link);
      assert.equal(extract([winter]).kind, "not_event");
      assert.equal(extract(summer).event.title, "Summer");
      assert.equal(extract([winter, summer]).event.title, "Summer");
    }
  });
}

test("type scopes follow type name order and keep the original type definitions", () => {
  const link = parseSimpleTixUrl("https://alpha.simpletix.com/e/summer");
  const context = {
    Show: { "@id": "https://schema.org/Event", "@context": { booking: null } },
    Ticketed: {
      "@id": "https://example.org/Ticketed",
      "@context": [{ Show: null, booking: "https://schema.org/url" }, { ref: "@id" }],
    },
  };
  for (const types of [["Ticketed", "Show"], ["Show", "Ticketed"]]) {
    const html = page({ "@context": context, "@type": types, "@nest": { booking: { ref: "/e/winter" } } });
    assert.equal(simpleTixEvent(html, link).kind, "not_event");
  }
});

test("a page's type scope applies to its primary property and stays local to the page", () => {
  const link = parseTicketSpiceUrl("https://alpha.ticketspice.com/summer");
  const context = {
    booking: "https://schema.org/url",
    Page: { "@id": "https://schema.org/WebPage", "@context": { focus: "https://schema.org/mainEntity", booking: null } },
  };
  const html = page({ "@context": context, "@type": "Page", focus: { "@type": "Event", booking: "/winter" } });
  assert.equal(ticketSpiceEvent(html, link).kind, "not_event");
});

test("included sets and nested listing containers stay on their own selection paths", () => {
  const link = parseSimpleTixUrl("https://alpha.simpletix.com/e/summer");
  const context = { collection: "@set", extra: "@included", ordered: "@list" };
  const summer = { "@type": "Event", url: link.url, name: "Summer" };
  const listing = {
    "@context": context, "@type": "ItemList",
    itemListElement: { collection: [{ "@type": "ListItem", item: { ordered: [summer] } }] },
  };
  assert.equal(simpleTixEvent(page(listing), link).kind, "not_event");
  const included = { ...listing, "@nest": { extra: { collection: [summer] } } };
  assert.equal(simpleTixEvent(page(included), link).event.title, "Summer");
});

test("an explicit propagating type scope reaches child events", () => {
  const link = parseSimpleTixUrl("https://alpha.simpletix.com/e/summer");
  const context = {
    Page: { "@id": "https://schema.org/WebPage", "@context": { "@propagate": true, booking: "https://schema.org/url" } },
  };
  const html = page({ "@context": context, "@type": "Page", mainEntity: { "@type": "Event", booking: "/e/winter" } });
  assert.equal(simpleTixEvent(html, link).kind, "not_event");
});

test("a scoped mainEntity property supplies the local terms of its event", () => {
  const link = parseTicketSpiceUrl("https://alpha.ticketspice.com/summer");
  const context = {
    focus: { "@id": "https://schema.org/mainEntity", "@context": {
      Show: { "@id": "https://schema.org/Event", "@context": { booking: "https://schema.org/url" } },
    } },
  };
  const extract = (booking) => ticketSpiceEvent(page({
    "@context": context, "@type": "WebPage", focus: [{ "@type": "Show", booking }],
  }), link);
  assert.equal(extract("/winter").kind, "not_event");
  assert.equal(extract("/summer").event.title, "Summer Festival");
});

test("events sharing a type reuse its scoped definitions", (t) => {
  const link = parseTicketSpiceUrl("https://alpha.ticketspice.com/summer");
  const scope = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`booking${i}`, "https://schema.org/url"]));
  const html = page({
    "@context": { Show: { "@id": "https://schema.org/Event", "@context": scope } },
    "@type": "WebPage", "@graph": Array.from({ length: 64 }, (_, i) => ({
      "@type": "Show", name: "Summer", [`booking${i}`]: i ? "/winter" : "/summer",
    })),
  });
  const set = Map.prototype.set;
  let writes = 0;
  t.mock.method(Map.prototype, "set", function (key, value) {
    if (typeof key === "string" && key.startsWith("booking")) writes++;
    return set.call(this, key, value);
  });
  const result = ticketSpiceEvent(html, link);
  t.mock.restoreAll();
  assert.equal(result.event.title, "Summer");
  assert.equal(writes, Object.keys(scope).length);
});

for (const provider of providers) {
  test(`${provider.name}: checks indexed URLs before mapping or preview`, () => {
    const link = provider.parse(provider.requested);
    for (const container of ["@index", ["@index", "@set"]]) {
      const context = { tickets: { "@id": "https://schema.org/url", "@container": container }, ref: "@id" };
      for (const name of ["Structured Event", ""]) {
        const properties = { "@context": context, name, "https://schema.org/url": provider.requested };
        const extract = (tickets) => provider.extract(page({ ...properties, tickets }), link);
        const matching = { public: [provider.matching, { ref: provider.alias }] };
        assert.equal(extract(matching).event.title, name || "Summer Festival");
        assert.equal(extract({ ...matching, reserved: provider.otherTenant }).kind, "not_event");
        assert.equal(extract({ public: { ref: provider.otherEvent } }).kind, "not_event");
        const ordinary = { ...properties, "@context": { tickets: "https://schema.org/url" } };
        assert.equal(provider.extract(page({ ...ordinary, tickets: { public: provider.otherTenant } }), link).kind, "ok");
      }
    }
  });

  test(`${provider.name}: vocabulary distinguishes short URL keys from Schema.org URLs`, () => {
    const link = provider.parse(provider.requested);
    for (const name of ["Structured Event", ""]) {
      const event = { "@type": "https://schema.org/Event", name, "https://schema.org/url": provider.matching };
      for (const vocab of ["https://example.org/", "http://schema.org/", "https://schema.org/", null]) {
        const foreign = vocab === "https://example.org/";
        const extract = (context, url) => provider.extract(page({ ...event, "@context": context, url }), link);
        const result = extract({ "@vocab": vocab }, provider.otherTenant);
        assert.equal(result.kind, foreign ? "ok" : "not_event");
        if (foreign) assert.equal(result.event.title, name || "Summer Festival");
        assert.equal(extract({ "@vocab": vocab, url: "https://schema.org/url" }, provider.otherTenant).kind, "not_event");
        assert.equal(extract({ "@vocab": vocab }, provider.requested).kind, "ok");
      }
    }
  });

  test(`${provider.name}: discovers short, expanded and aliased subevents`, () => {
    const link = provider.parse(provider.requested);
    const context = { child: "s:subEvent", s: "http://schema.org/" };
    for (const key of ["subEvent", "https://schema.org/subEvent", "s:subEvent", "child"]) {
      const series = (event) => page({ "@context": context, "@type": "EventSeries", [key]: { "@type": "Event", ...event } });
      assert.equal(provider.extract(series({ url: provider.otherEvent }), link).kind, "not_event", key);
      assert.equal(provider.extract(series({ url: provider.requested }), link).event.title, "Summer Festival", key);
      const summer = { name: "Summer", url: provider.requested, startDate: "2026-10-03" };
      assert.equal(provider.extract(series(summer), link).event.title, "Summer", key);
      const other = series({ name: "Another Summer", url: provider.matching, startDate: "2026-10-04" });
      assert.equal(provider.extract(page(summer) + other, link).kind, "not_event", key);
    }
    const foreignChild = page({
      "@context": { "@vocab": "https://example.org/" }, "@type": "https://schema.org/EventSeries",
      subEvent: { "@type": "https://schema.org/Event", "https://schema.org/url": provider.otherEvent },
    });
    assert.equal(provider.extract(foreignChild, link).event.title, "Summer Festival");
  });
}

test("indexed URL values participate in selection and deduplication", async () => {
  const { analyzeJsonLdEvents } = await import("../src/customer/studio/research/jsonLd.ts");
  const link = parseTicketSpiceUrl("https://alpha.ticketspice.com/summer");
  const context = {
    tickets: { "@id": "https://schema.org/url", "@type": "@id", "@container": "@index",
      "@context": { ref: "@id" } },
    "@base": link.url,
  };
  const destination = "https://alpha.ticketspice.com/winter";
  const indexed = { "@context": context, tickets: { public: { ref: "" } }, name: "Summer" };
  const equivalent = { url: link.url, name: "Summer" };
  const winter = { url: "/winter", name: "Winter" };
  for (const events of [[indexed, winter], [indexed, equivalent, winter]]) {
    const result = ticketSpiceEvent(listing(events), link, destination);
    assert.equal(result.kind, "ok");
    assert.equal(result.event.title, "Summer");
  }
  const analysis = analyzeJsonLdEvents(listing([indexed, equivalent, winter]), destination, link.url);
  assert.equal(analysis.kind, "event");
  assert.equal(analysis.declarations.length, 2);
});

test("shared JSON-LD selection preserves provider identities and linked declarations", async () => {
  const { analyzeJsonLdEvents } = await import("../src/customer/studio/research/jsonLd.ts");
  const requested = "https://example.org/events/summer";
  const events = [
    { "@type": "Event", "@id": "#summer", url: requested, name: "Summer", startDate: "2027-06-01" },
    { "@type": "Event", "@id": "https://example.org/events/winter#event", url: "/events/winter", name: "Winter", startDate: "2027-12-01" },
    { "@id": "#summer", description: "Additional event details" },
  ];
  const html = `<script type="application/ld+json">${JSON.stringify(events)}</script>`;
  const generic = analyzeJsonLdEvents(html, requested);
  assert.equal(generic.kind, "event");
  assert.equal(generic.node.name, "Summer");
  assert.equal(generic.declarations.length, 2);
  const resolved = analyzeJsonLdEvents(html, requested, {
    blocks: [events], documentBase: requested,
    identify: (node) => ({ subject: node["@id"], urls: new Set([new URL(node.url, requested).href]) }),
    matchesRequested: (url) => url === requested,
  });
  assert.equal(resolved.kind, "event");
  assert.equal(resolved.node.name, "Summer");
  assert.equal(resolved.declarations.length, 2);
});
