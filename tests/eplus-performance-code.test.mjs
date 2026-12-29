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

const { eplusEvent, parseEplusUrl } = await import("../src/customer/studio/research/eplus.ts");
const link = (suffix = "-P0030001") => parseEplusUrl(`https://eplus.jp/sf/detail/1234567890${suffix}`);
const node = (url, date, name = "Selected show") => ({
  "@type": "Event", name, startDate: `${date}T13:00:00`,
  location: { "@type": "Place", name: `${name} venue` },
  ...(url === undefined ? {} : { url }),
});
const html = (...nodes) => `<script type="application/ld+json">${JSON.stringify(nodes)}</script>`;
const path = (suffix) => `/sf/detail/1234567890-${suffix}`;

test("aliased detail properties select the exact event and respect literals and conflicts", () => {
  const child = node(path("P0030001P021001"), "2028-01-02", "Child");
  const context = { n: "name", d: "startDate", place: "https://schema.org/location", desc: "description" };
  const exact = { "@type": "Event", url: path("P0030001"), n: "Exact", d: "2028-01-03", place: "Exact venue", desc: "concert" };
  const result = eplusEvent(html({ "@context": context, "@graph": [exact, child] }), link())?.event;
  assert.equal(result?.title, "Exact");
  assert.equal(result.dateISO, "2028-01-03");
  assert.equal(result.venue, "Exact venue");
  assert.equal(result.type, "concert");

  const literalContext = { ...context, ignored: { "@id": "startDate", "@type": "@json" } };
  assert.equal(eplusEvent(html({ "@context": literalContext, "@graph": [{ ...exact, ignored: "2028-01-04" }, child] }), link())?.event.dateISO, "2028-01-03");
  assert.equal(eplusEvent(html({ "@context": context, "@graph": [{ ...exact, startDate: "2028-01-04" }, child] }), link())?.event.title, "Child");
  assert.equal(eplusEvent(html({ "@context": { ...context, d: { "@id": "startDate", "@type": "@json" } }, "@graph": [exact, child] }), link())?.event.title, "Child");
});

test("event type aliases use their active context for matching and fallback", () => {
  const recommendation = node(undefined, "2028-01-01", "Recommendation");
  const event = (url) => ({ kind: "MusicEvent", name: "Alias", startDate: "2028-01-03", url });
  for (const context of [{ kind: "@type" }, { kind: { "@id": "@type" } }, { kind: "alias", alias: "@type" }]) {
    const page = (url) => ({ "@context": context, "@graph": [event(url), recommendation] });
    assert.equal(eplusEvent(html(page(path("P0030002"))), link()), undefined);
    const exact = eplusEvent(html(page(path("P0030001"))), link());
    assert.equal(exact?.event.title, "Alias");
    assert.equal(exact?.event.type, "concert");
    assert.equal(eplusEvent(html({ "@context": context, "@graph": [event(undefined)] }), link())?.event.title, "Alias");
  }
  const scoped = { "@context": { mainEntity: { "@id": "mainEntity", "@context": { kind: "@type" } } }, mainEntity: event(path("P0030002")), subEvent: recommendation };
  assert.equal(eplusEvent(html(scoped), link()), undefined);
  const shadowed = { "@context": { kind: "@type" }, "@graph": [{ ...event(path("P0030002")), "@context": { kind: null } }, recommendation] };
  assert.equal(eplusEvent(html(shadowed), link())?.event.title, "Recommendation");
});

test("event type values expand in their active JSON-LD context", () => {
  const recommendation = node(undefined, "2028-01-01", "Recommendation");
  const event = (type, url) => ({ "@type": type, name: "Alias", startDate: "2028-01-03", url });
  for (const [context, type] of [
    [{ Gig: "https://schema.org/Event" }, "Gig"],
    [{ Gig: { "@id": "https://schema.org/MusicEvent" } }, "Gig"],
    [{ schema: "https://schema.org/", Gig: "schema:MusicEvent" }, "Gig"],
    [{ schema: "https://schema.org/" }, "schema:MusicEvent"],
    [{ "@vocab": "https://schema.org/", Gig: "MusicEvent" }, ["Other", "Gig"]],
  ]) {
    const page = (url) => ({ "@context": context, "@graph": [event(type, url), recommendation] });
    assert.equal(eplusEvent(html(page(path("P0030002"))), link()), undefined);
    const exact = eplusEvent(html(page(path("P0030001"))), link());
    assert.equal(exact?.event.title, "Alias");
    if (JSON.stringify(context).includes("MusicEvent") || type === "schema:MusicEvent") assert.equal(exact.event.type, "concert");
  }
  const scoped = { "@context": { mainEntity: { "@id": "mainEntity", "@context": { Gig: "https://schema.org/Event" } } }, mainEntity: event("Gig", path("P0030002")), subEvent: recommendation };
  assert.equal(eplusEvent(html(scoped), link()), undefined);
  const shadowed = { "@context": { Gig: "https://schema.org/Event" }, "@graph": [{ ...event("Gig", path("P0030002")), "@context": { Gig: null } }, recommendation] };
  assert.equal(eplusEvent(html(shadowed), link())?.event.title, "Recommendation");
});

test("exact suffix takes precedence over grouped children and URL-less recommendations", () => {
  const result = eplusEvent(html(
    node(undefined, "2028-01-01", "Recommendation"),
    node(path("P0030001P021001"), "2028-01-02", "Child"),
    node(path("P0030001"), "2028-01-03"),
  ), link());
  assert.equal(result?.kind, "ok");
  assert.equal(result.event.title, "Selected show");
  assert.equal(result.event.dateISO, "2028-01-03");
  assert.equal(result.event.venue, "Selected show venue");
  assert.equal(result.event.facts.find((f) => f.id === "date").alternatives, undefined);
});

test("grouped P021 children resolve relative URLs against the requested page", () => {
  const result = eplusEvent(html(
    node("1234567890-P0030001P021001", "2028-02-01"),
    node("/sf/detail/1234567890-P0030001P021002", "2028-02-02"),
    node(undefined, "2028-02-03", "Recommendation"),
  ), link());
  assert.equal(result?.kind, "ok");
  assert.deepEqual(result.event.facts.find((f) => f.id === "date").alternatives, ["2028-02-01", "2028-02-02"]);
});

test("the first active document base resolves query references for URLs and IDs", () => {
  const children = [node(path("P0030001P021001"), "2028-02-01"), node(path("P0030001P021002"), "2028-02-02")];
  for (const field of ["url", "@id"]) {
    const other = { ...node(undefined, "2028-02-03", "Wrong"), [field]: "?ref=detail" };
    const document = `<!-- <base href="${path("P0030001")}"> --><template><base href="${path("P0030001")}"></template><base href="${path("P0030002")}"><base href="${path("P0030001")}">${html(other, ...children)}`;
    const result = eplusEvent(document, link(), link().url);
    assert.deepEqual(result?.event.facts.find((f) => f.id === "date").alternatives, ["2028-02-01", "2028-02-02"], field);
  }
});

test("slash-prefixed host-like IDs remain paths and cannot outrank children", () => {
  const recommendation = { ...node(undefined, "2028-02-03", "Wrong"), "@id": `/eplus.jp${path("P0030001")}` };
  const result = eplusEvent(html(recommendation, node(path("P0030001P021001"), "2028-02-01")), link());
  assert.equal(result?.event.title, "Selected show");
  assert.equal(result.event.dateISO, "2028-02-01");
});

test("a child with a parent reference remains grouped with its siblings", () => {
  const parent = path("P0030001");
  const child = path("P0030001P021001");
  for (const first of [
    { ...node(child, "2028-02-01"), "@id": `${parent}#first` },
    { ...node(parent, "2028-02-01"), "@id": child },
    node([parent, child], "2028-02-01"),
  ]) {
    const result = eplusEvent(html(first, node(path("P0030001P021002"), "2028-02-02")), link());
    const date = result?.event.facts.find((f) => f.id === "date");
    assert.deepEqual(date?.alternatives, ["2028-02-01", "2028-02-02"]);
    assert.equal(date.kept, undefined);
  }
});

test("undated or invalid exact events do not hide dated group children", () => {
  for (const startDate of [undefined, "invalid", "2028-02-30"]) {
    const parent = { ...node(path("P0030001"), "2028-02-03", "Parent"), startDate };
    const result = eplusEvent(html(parent,
      node(path("P0030001P021001"), "2028-02-01"),
      node(path("P0030001P021002"), "2028-02-02"),
    ), link());
    assert.deepEqual(result?.event.facts.find((f) => f.id === "date")?.alternatives, ["2028-02-01", "2028-02-02"]);
  }
});

test("a later named exact match takes priority over grouped children", () => {
  const parent = path("P0030001");
  const result = eplusEvent(html(
    node(parent, "2028-02-01", "&nbsp;"),
    node(path("P0030001P021001"), "2028-02-02", "Child"),
    node(parent, "2028-02-03"),
  ), link());
  assert.equal(result?.event.title, "Selected show");
  assert.equal(result.event.dateISO, "2028-02-03");
  assert.equal(result.event.venue, "Selected show venue");
  assert.deepEqual(result.event.facts.find((f) => f.id === "date").alternatives, ["2028-02-01", "2028-02-03"]);
});

test("a named child supplies the primary event while all compatible child dates remain choices", () => {
  const result = eplusEvent(html(
    node(path("P0030001"), "2028-02-03", " "),
    node(path("P0030001P021001"), "2028-02-01", null),
    node(path("P0030001P021002"), "2028-02-02"),
    node(undefined, "2028-02-04", "Recommendation"),
  ), link());
  assert.equal(result?.event.title, "Selected show");
  assert.equal(result.event.dateISO, "2028-02-02");
  assert.deepEqual(result.event.facts.find((f) => f.id === "date").alternatives, ["2028-02-01", "2028-02-02"]);
});

test("bare eplus hostnames identify the advertised performance", () => {
  for (const host of ["eplus.jp", "www.eplus.jp"]) {
    const result = eplusEvent(html(node(`${host}${path("P0030001")}`, "2028-02-04")), link());
    assert.equal(result?.kind, "ok", host);
    assert.equal(result.event.dateISO, "2028-02-04");
  }
});

test("explicit conflicting event IDs cannot select a performance or use the URL-less fallback", () => {
  for (const url of [path("P0030001"), "?ref=event", undefined]) {
    for (const id of [path("P0030002"), "/sf/detail/9999999999-P0030001"]) {
      const result = eplusEvent(html({ ...node(url, "2028-02-05"), "@id": id }), link());
      assert.equal(result, undefined, `${url} ${id}`);
    }
  }
});

test("event IDs identify exact and grouped performances and prevent unrelated fallback", () => {
  for (const id of [path("P0030002"), "/sf/detail/9999999999-P0030001"]) {
    for (const nodes of [
      [{ ...node(undefined, "2028-06-01", "Wrong"), "@id": id }, node(undefined, "2028-06-02", "Recommendation")],
      [node(undefined, "2028-06-02", "Recommendation"), { ...node(undefined, "2028-06-01", "Wrong"), "@id": id }],
    ]) assert.equal(eplusEvent(html(...nodes), link()), undefined, id);
  }
  const exact = eplusEvent(html(
    { ...node(undefined, "2028-06-03", "Child"), "@id": path("P0030001P021001") },
    { ...node(undefined, "2028-06-04", "Exact"), "@id": path("P0030001") },
    node(undefined, "2028-06-05", "Recommendation"),
  ), link());
  assert.equal(exact?.event.title, "Exact");
  const grouped = eplusEvent(html(
    { ...node(undefined, "2028-06-03"), "@id": path("P0030001P021001") },
    { ...node(undefined, "2028-06-04"), "@id": path("P0030001P021002") },
    node(undefined, "2028-06-05", "Recommendation"),
  ), link());
  assert.deepEqual(grouped?.event.facts.find((f) => f.id === "date").alternatives, ["2028-06-03", "2028-06-04"]);
});

test("fragment-only URLs do not inherit the requested performance", () => {
  const result = eplusEvent(html(
    node("#related", "2028-02-05", "Recommendation"),
    node(path("P0030001P021001"), "2028-02-06"),
  ), link());
  assert.equal(result?.kind, "ok");
  assert.equal(result.event.dateISO, "2028-02-06");
});

test("conflicting advertised performance or show identifiers do not supply another venue or date", () => {
  for (const url of [path("P0030002"), "/sf/detail/9999999999-P0030001", path("P00300010"), path("P0030001P022001")]) {
    const result = eplusEvent(html(node(url, "2028-03-01", "Wrong show"), node(undefined, "2028-03-02", "Recommendation")), link());
    assert.ok(!result || result.kind === "not_event", url);
  }
});

test("without a suffix the adapter retains matching show performances", () => {
  const result = eplusEvent(html(node(path("P0030001"), "2028-04-01"), node(path("P0030002"), "2028-04-02")), link(""));
  assert.equal(result?.kind, "ok");
  assert.deepEqual(result.event.facts.find((f) => f.id === "date").alternatives, ["2028-04-01", "2028-04-02"]);
});

test("when no event URL is advertised the existing URL-less fallback remains available", () => {
  const result = eplusEvent(html(node(undefined, "2028-05-01")), link());
  assert.equal(result?.kind, "ok");
  assert.equal(result.event.dateISO, "2028-05-01");
});

test("unidentified venue events cannot add dates to the main concert", () => {
  const concert = node(undefined, "2028-05-01");
  concert.location.event = [node(undefined, "2028-05-08", "Other concert")];
  const result = eplusEvent(html(concert), link());
  assert.equal(result?.event.dateISO, "2028-05-01");
  assert.equal(result.event.facts.find((f) => f.id === "date").kept, true);
  assert.equal(result.event.facts.some((f) => f.id === "performance"), false);
});

test("an undated concert cannot borrow a venue event or its subevents", () => {
  const other = node(undefined, "2028-05-08", "Other concert");
  other.subEvent = [node(undefined, "2028-05-09")];
  const concert = { "@type": "MusicEvent", name: "Concert", location: { "@type": "Place", event: other } };
  assert.equal(eplusEvent(html(concert), link()), undefined);
});

test("fallback follows graph, mainEntity and subEvent arrays but still checks nested identifiers", () => {
  const concert = node(undefined, "2028-05-01");
  concert.location.event = node(undefined, "2028-05-08", "Other concert");
  const page = (prefix) => ({ "@graph": [{ [prefix + "mainEntity"]: [{ [prefix + "subEvent"]: [concert] }] }] });
  for (const prefix of ["", "http://schema.org/", "https://schema.org/"]) {
    const result = eplusEvent(html(page(prefix)), link());
    assert.equal(result?.event.dateISO, "2028-05-01");
    assert.equal(result.event.facts.find((f) => f.id === "date").alternatives, undefined);
  }
  concert.location.event.url = path("P0030002");
  assert.equal(eplusEvent(html(page("")), link()), undefined);
  concert.location.event.url = path("P0030001");
  assert.equal(eplusEvent(html(page("")), link())?.event.title, "Other concert");
});

test("full Schema.org URL properties can contradict an exact ID even alongside a matching url", () => {
  const child = node(path("P0030001P021001"), "2028-07-02", "Child");
  for (const field of ["http://schema.org/url", "https://schema.org/url"]) {
    for (const url of [undefined, path("P0030001")]) {
      const parent = {
        ...node(url, "2028-07-01"), "@context": "https://schema.org",
        "@id": path("P0030001") + "#event", [field]: link("-P0030002").url,
      };
      assert.equal(eplusEvent(html(parent, child), link())?.event.title, "Child", field);
    }
  }
});

test("full Schema.org URL values identify events and prevent unrelated fallback", () => {
  const related = node(undefined, "2028-07-01", "Related");
  const event = node(undefined, "2028-07-02");
  const ref = { "@id": "1234567890-P0030001" };
  event["https://schema.org/url"] = [ref];
  assert.equal(eplusEvent(html(related, event), link())?.event.dateISO, "2028-07-02");
  event["http://schema.org/url"] = path("P0030002");
  assert.equal(eplusEvent(html(related, event), link()), undefined);
});

test("locally expanded URL properties can contradict an exact url", () => {
  const child = node(path("P0030001P021001"), "2028-01-02", "Child");
  const exact = node(path("P0030001"), "2028-01-03");
  const conflict = [path("P0030001"), { "@id": path("P0030002") }];
  for (const [field, context] of [
    ["schema:url", { schema: "https://schema.org/" }],
    ["s:url", { s: { "@id": "http://schema.org/", "@prefix": true } }],
    ["eventLink", { eventLink: "https://schema.org/url" }],
    ["eventLink", { eventLink: { "@id": "s:url" }, s: "http://schema.org/" }],
    ["eventLink", [{ s: "https://schema.org/" }, { eventLink: "s:url" }]],
    ["eventLink", { "@vocab": "https://schema.org/", eventLink: "url" }],
  ]) {
    const result = eplusEvent(html({
      "@context": context,
      "@graph": [{ ...exact, [field]: conflict }, child],
    }), link());
    assert.equal(result?.event.dateISO, "2028-01-02", field);
  }
});

test("URL aliases identify performances and apply in their definition's context", () => {
  const child = node(path("P0030001P021001"), "2028-01-02", "Child");
  const exact = { ...node(undefined, "2028-01-03"), "@id": "#exact" };
  const alias = { "@id": "#exact", eventLink: "?ref=detail" };
  const context = { eventLink: "https://schema.org/url" };
  const extract = (...entries) => eplusEvent(html(...entries, child), link())?.event.dateISO;
  assert.equal(extract(exact, { ...alias, "@context": context }), "2028-01-03");
  assert.equal(extract(exact, {
    ...alias, "@context": [context, { "@base": link("-P0030002").url }],
  }), "2028-01-02");

  const matching = { ...exact, url: path("P0030001") };
  const wrong = { ...alias, eventLink: path("P0030002") };
  for (const override of [null, { eventLink: null }, { eventLink: "https://example.org/url" }]) {
    const graph = { "@context": context, "@graph": [{ ...wrong, "@context": override }, matching] };
    assert.equal(extract(graph), "2028-01-03");
  }
  assert.equal(extract({ ...matching, "@context": context }, wrong), "2028-01-03");
});

test("aliased event IDs reject conflicts and prevent unidentified fallback", () => {
  const child = node(path("P0030001P021001"), "2028-01-02", "Child");
  const related = node(undefined, "2028-01-04", "Related");
  const context = { id: "@id" };
  const wrong = { ...node(path("P0030001"), "2028-01-03", "Wrong"), id: path("P0030002") };
  assert.equal(eplusEvent(html({ "@context": context, "@graph": [wrong, child] }), link())?.event.title, "Child");
  assert.equal(eplusEvent(html({ ...wrong, "@context": context, url: undefined }, related), link()), undefined);
  const exact = { ...node(undefined, "2028-01-03", "Exact"), id: path("P0030001") };
  assert.equal(eplusEvent(html({ "@context": context, "@graph": [child, exact] }), link())?.event.title, "Exact");
  assert.equal(eplusEvent(html({ "@context": context, "@graph": [{ ...wrong, "@context": null }, child] }), link())?.event.title, "Wrong");
  assert.equal(eplusEvent(html({ ...wrong, "@context": context, "@id": path("P0030001") }, child), link())?.event.title, "Child");
});

test("aliased IDs join split definitions using their own bases", () => {
  const id = path("P0030001") + "#event";
  const exact = { "@type": "Event", "@id": id, name: "Exact" };
  const child = node(path("P0030001P021001"), "2028-01-02", "Child");
  const split = {
    "@context": [{ identifier: { "@id": "@id" } }, { "@base": "/sf/detail/" }],
    identifier: "1234567890-P0030001#event", startDate: "2028-01-03",
  };
  for (const [first, second] of [[exact, split], [split, exact]]) {
    const extract = (extra) => eplusEvent(html(first, child) + html(second, extra), link())?.event.title;
    assert.equal(extract(), "Exact");
    assert.equal(extract({ "@context": { id: "@id" }, id, url: path("P0030002") }), "Child");
  }
});

test("event detail keys used as ID aliases cannot also supply details", () => {
  const exact = {
    ...node(path("P0030001"), "2028-01-03"), name: path("P0030001"), "@context": { name: "@id" },
  };
  const child = node(path("P0030001P021001"), "2028-01-02", "Child");
  assert.equal(eplusEvent(html(exact, child), link())?.event.title, "Child");
});

test("URL reference objects resolve scoped ID aliases and reject mixed URL evidence", () => {
  const child = node(path("P0030001P021001"), "2028-01-02", "Child");
  const context = { url: { "@context": { id: "@id" } } };
  const exact = path("P0030001");
  const wrong = path("P0030002");
  const select = (url) => eplusEvent(html({ ...node(url, "2028-01-03", "Exact"), "@context": context }, child), link())?.event.title;
  assert.equal(select({ id: exact }), "Exact");
  assert.equal(select([exact, { id: wrong }]), "Child");
  assert.equal(select({ id: wrong, "@value": exact }), "Child");
  assert.equal(select({ "@id": exact, id: wrong }), "Child");
});

test("compact event-bearing paths and property-scoped URL aliases use the local context", () => {
  const page = {
    "@context": {
      s: "https://schema.org/",
      primary: { "@id": "s:mainEntity", "@context": { eventLink: "s:url" } },
      payload: "@value",
    },
    primary: [node(undefined, "2028-01-02")],
  };
  assert.equal(eplusEvent(html(page), link())?.event.dateISO, "2028-01-02");
  page.primary[0].eventLink = { payload: path("P0030001") };
  page["s:subEvent"] = node(path("P0030001P021001"), "2028-01-03");
  assert.equal(eplusEvent(html(page), link())?.event.dateISO, "2028-01-02");
});

test("JSON literal payloads cannot supply exact events", () => {
  const child = node(path("P0030001P021001"), "2028-01-02", "Child");
  const saved = node(path("P0030001"), "2028-01-03", "Saved event");
  for (const [context, additionalProperty] of [
    [undefined, { "@type": "@json", "@value": saved }],
    [undefined, { "@type": "@json", "@value": [{ "@graph": [saved] }] }],
    [{ payload: "@value" }, { "@type": "@json", payload: saved }],
    [{ additionalProperty: { "@id": "https://schema.org/additionalProperty", "@type": "@json" } }, saved],
  ]) {
    const page = { "@context": context, "@type": "WebPage", mainEntity: child, additionalProperty };
    assert.equal(eplusEvent(html(page), link())?.event.dateISO, "2028-01-02");
    assert.equal(eplusEvent(html({ ...page, mainEntity: node(undefined, "2028-01-02") }), link())?.event.dateISO, "2028-01-02");
  }
});

test("JSON literal payloads cannot add or contradict split event definitions", () => {
  const child = { ...node(path("P0030001P021001"), "2028-01-02"), "@id": "#child" };
  const exact = { "@type": "Event", "@id": "#exact", name: "Undated" };
  const saved = [
    { "@id": "#child", url: path("P0030002") },
    { "@id": "#exact", url: path("P0030001"), startDate: "2028-01-03" },
  ];
  const page = { "@graph": [child, exact], additionalProperty: { "@type": "@json", "@value": saved } };
  assert.equal(eplusEvent(html(page), link())?.event.dateISO, "2028-01-02");
});

test("JSON literal dates cannot supply or contradict a split event date", () => {
  const id = path("P0030001") + "#event";
  const child = node(path("P0030001P021001"), "2028-01-02", "Child");
  const exact = { "@type": "Event", "@id": id, name: "Exact" };
  const literals = [
    { "@id": id, "@context": { startDate: { "@type": "@json" } }, startDate: "2028-01-03" },
    { "@id": id, startDate: { "@type": "@json", "@value": "2028-01-03" } },
  ];
  for (const split of literals) {
    assert.equal(eplusEvent(html(exact, split, child), link())?.event.dateISO, "2028-01-02");
    assert.equal(eplusEvent(html(split, { ...exact, startDate: "2028-01-04" }, child), link())?.event.dateISO, "2028-01-04");
  }
});

test("JSON literal titles, locations and descriptions cannot supply split event details", () => {
  const id = path("P0030001") + "#event";
  const child = node(path("P0030001P021001"), "2028-01-02", "Child");
  const exact = { "@type": "Event", "@id": id, startDate: "2028-01-03" };
  const json = { "@type": "@json" };
  const split = { "@id": id, name: "Saved title", location: { name: "Saved venue" }, description: "concert" };
  const page = { "@context": { name: json, location: json, description: json }, "@graph": [split] };
  assert.equal(eplusEvent(html(exact, page, child), link())?.event.title, "Child");
  const result = eplusEvent(html({ ...exact, name: "Exact" }, page, child), link())?.event;
  assert.equal(result?.title, "Exact");
  assert.equal(result.venue, undefined);
  assert.equal(result.type, "generic");
});

test("JSON literals containing URL strings cannot identify a performance", () => {
  const child = node(path("P0030001P021001"), "2028-01-02", "Child");
  const exact = path("P0030001");
  for (const parent of [
    node({ "@type": "@json", "@value": exact }, "2028-01-03"),
    { ...node(exact, "2028-01-03"), "@context": { url: { "@type": "@json" } } },
  ]) {
    assert.equal(eplusEvent(html(parent, child), link())?.event.dateISO, "2028-01-02");
  }
});

test("conflicting URL arrays and references block fallback and matching IDs", () => {
  const wrong = path("P0030002");
  const exact = path("P0030001");
  for (const url of [[wrong], { "@id": wrong }, [exact, { "@id": wrong }], [wrong, exact], { unknown: wrong }]) {
    for (const id of [undefined, exact]) {
      const event = { ...node(url, "2028-07-01"), "@id": id };
      assert.equal(eplusEvent(html(event), link()), undefined);
      assert.equal(eplusEvent(html(event, node(undefined, "2028-07-02")), link()), undefined);
    }
  }
});

test("matching URL references beat grouped children and recommendations", () => {
  for (const url of [[path("P0030001")], { "@id": "1234567890-P0030001" }, [{ "@value": path("P0030001") }]]) {
    const result = eplusEvent(html(
      node(path("P0030001P021001"), "2028-07-01", "Child"),
      node(url, "2028-07-02"),
      node(undefined, "2028-07-03", "Recommendation"),
    ), link());
    assert.equal(result?.event.dateISO, "2028-07-02");
  }
});

test("show links exclude recommendations whenever a URL or ID is advertised", () => {
  const recommendation = node(undefined, "2028-08-01", "Recommendation");
  for (const field of ["url", "@id"]) {
    for (const first of [true, false]) {
      const extract = (value) => {
        const show = { ...node(undefined, "2028-08-02"), [field]: value };
        return eplusEvent(first ? html(show, recommendation) : html(recommendation, show), link(""));
      };
      assert.equal(extract("/sf/detail/999-P0030001"), undefined);
      assert.equal(extract("#related"), undefined);
      const result = extract(path("P0030001"));
      assert.equal(result?.event.title, "Selected show");
      assert.equal(result.event.venue, "Selected show venue");
      assert.equal(result.event.facts.find((f) => f.id === "date").kept, true);
    }
  }
  assert.equal(eplusEvent(html(recommendation), link(""))?.event.dateISO, "2028-08-01");
});

test("one event cannot advertise two different children of the same group", () => {
  const children = [path("P0030001P021001"), path("P0030001P021002")];
  for (const requested of [link(), link("")]) {
    assert.equal(eplusEvent(html(node(children, "2028-09-01")), requested), undefined);
  }
});

test("inactive scripts cannot outrank a live child even after the document base", () => {
  const live = html(node(link("-P0030001P021001").url, "2028-02-01"));
  const inactive = html(node("?ref=detail", "2028-02-03", "Wrong"));
  for (const tag of ["template", "noscript", "textarea"]) {
    const page = `<base href="${link().url}">${live}<${tag}>${inactive}</${tag}>`;
    assert.equal(eplusEvent(page, link())?.event.dateISO, "2028-02-01", tag);
  }
});

test("split definitions of one resolved ID share URL conflicts in either order", () => {
  const dated = { ...node(undefined, "2028-02-03", "Wrong"), "@id": path("P0030001") + "#event" };
  const child = node(path("P0030001P021001"), "2028-02-01");
  for (const id of [dated["@id"], link().url + "#event", "#event"]) {
    const conflict = { "@type": "Event", "@id": id, url: path("P0030002") };
    for (const entries of [[dated, conflict], [conflict, dated]]) {
      const result = eplusEvent(html({ "@graph": [...entries, child] }), link());
      assert.equal(result?.event.dateISO, "2028-02-01", id);
    }
  }
});

test("untyped URL definitions across scripts affect only the same fragment", () => {
  const dated = { ...node(undefined, "2028-02-03"), "@id": "#first" };
  const other = { "@id": "#second", url: path("P0030002") };
  const definition = { "@id": link().url + "#first", url: path("P0030001P021001") };
  const sibling = node(path("P0030001P021002"), "2028-02-01");
  const result = eplusEvent(html(dated, sibling) + html(other, definition), link());
  assert.deepEqual(result?.event.facts.find((f) => f.id === "date").alternatives, ["2028-02-01", "2028-02-03"]);
});

test("nested events advertise identifiers before URL-less fallback", () => {
  for (const field of ["url", "@id"]) {
    const nested = { ...node(undefined, "2028-10-01", "Wrong"), [field]: path("P0030002") };
    for (const wrapper of [{ "@type": "WebPage", mainEntity: nested }, { nested: { item: nested } }]) {
      assert.equal(eplusEvent(html(wrapper, node(undefined, "2028-10-02", "Recommendation")), link()), undefined);
    }
  }
  const nested = node(path("P0030001"), "2028-10-03", "Exact");
  assert.equal(eplusEvent(html({ "@type": "WebPage", mainEntity: nested }), link())?.event.title, "Exact");
});

test("split event details combine by resolved ID in either order", () => {
  const id = `${path("P0030001")}#event`;
  const named = { "@type": "MusicEvent", "@id": id, name: "Exact", location: { name: "Exact venue" } };
  for (const typed of [true, false]) {
    const dated = { ...(typed ? { "@type": "Event" } : {}), "@id": `${link().url}#event`, startDate: "2028-11-01" };
    for (const entries of [[named, dated], [dated, named]]) {
      const result = eplusEvent(html(...entries, node(path("P0030001P021001"), "2028-11-02", "Child")), link());
      assert.equal(result?.event.title, "Exact");
      assert.equal(result.event.dateISO, "2028-11-01");
      assert.equal(result.event.venue, "Exact venue");
      assert.equal(result.event.type, "concert");
    }
  }
});

test("conflicting details and different fragments are not combined", () => {
  const id = `${path("P0030001")}#event`;
  const named = { "@type": "Event", "@id": id, name: "Exact" };
  const child = node(path("P0030001P021001"), "2028-11-02", "Child");
  for (const extra of [
    [{ "@id": id, startDate: "2028-11-01" }, { "@id": id, startDate: "2028-11-03" }],
    [{ "@id": id, startDate: "2028-11-01", name: "Other" }],
    [{ "@id": `${path("P0030001")}#other`, startDate: "2028-11-01" }],
  ]) {
    for (const entries of [[named, ...extra], [...extra, named]]) {
      assert.equal(eplusEvent(html(...entries, child), link())?.event.dateISO, "2028-11-02");
    }
  }
});

test("local JSON-LD bases keep other performances from outranking a dated child", () => {
  const context = [{ "@vocab": "https://schema.org/" }, { "@base": link("-P0030002").url }];
  const wrong = node(undefined, "2028-11-01", "Wrong");
  const child = node(link("-P0030001P021001").url, "2028-11-02", "Child");
  for (const other of [
    { ...wrong, "@context": context, "@id": "?ref=detail" },
    { "@context": context, "@graph": [{ ...wrong, url: "?ref=detail" }] },
    { ...wrong, url: [{ "@context": context, "@id": "?ref=detail" }] },
  ]) {
    assert.equal(eplusEvent(html(other, child), link())?.event.title, "Child");
  }
});

test("split definitions use the inherited and local bases for identity", () => {
  const graph = {
    "@context": { "@base": "https://eplus.jp/sf/" },
    "@graph": [{
      "@context": { "@base": "detail/" },
      "@id": "1234567890-P0030001#event", "@type": "Event", name: "Exact",
    }],
  };
  const date = { "@id": link().url + "#event", startDate: "2028-11-01" };
  const other = { "@context": { "@base": path("P0030002") }, "@id": "#event", name: "Other" };
  const document = '<base href="https://example.org/">' + html(graph, date, other);
  assert.equal(eplusEvent(document, link())?.event.title, "Exact");
  assert.equal(eplusEvent(html(date, { ...date, "@type": "Event", name: "Exact" }, other), link())?.event.title, "Exact");
});

test("disabled or invalid bases cannot turn relative IDs into matches or allow fallback", () => {
  for (const base of [null, "https://["]) {
    const event = { ...node(undefined, "2028-11-01"), "@context": { "@base": base }, "@id": "?ref=detail" };
    assert.equal(eplusEvent(html(event, node(undefined, "2028-11-02")), link()), undefined);
    assert.equal(eplusEvent(html({ ...event, "@id": link().url }), link())?.event.dateISO, "2028-11-01");
  }
});

test("split locations ignore nested key order but preserve values and array order", () => {
  const exact = { ...node(undefined, "2028-11-01"), "@id": path("P0030001") + "#event" };
  const child = node(path("P0030001P021001"), "2028-11-02", "Child");
  const place = { "@type": "Place", name: "Hall", address: { addressLocality: "Tokyo", addressCountry: "JP" } };
  const same = { address: { addressCountry: "JP", addressLocality: "Tokyo" }, name: "Hall", "@type": "Place" };
  const select = (a, b) => eplusEvent(html({ ...exact, location: a }, { ...exact, location: b }, child), link())?.event;
  assert.equal(select(place, same)?.dateISO, "2028-11-01");
  assert.equal(select([place, "B"], [same, "B"])?.venue, "Hall");
  assert.equal(select([place, "B"], ["B", same])?.dateISO, "2028-11-02");
  assert.equal(select(place, { ...same, name: "B" })?.dateISO, "2028-11-02");
});

test("unidentified list recommendations never enter fallback, but identified entries remain searchable", () => {
  const related = node(undefined, "2028-10-01", "Related");
  const list = { "@type": "ItemList", itemListElement: [{ "@type": "ListItem", item: related }] };
  const concert = node(undefined, "2028-10-02", "Concert");
  assert.equal(eplusEvent(html(list), link()), undefined);
  const result = eplusEvent(html(list, concert), link());
  assert.equal(result?.event.title, "Concert");
  assert.equal(result.event.dateISO, "2028-10-02");
  assert.equal(result.event.facts.find((f) => f.id === "date").alternatives, undefined);
  related.url = path("P0030001");
  assert.equal(eplusEvent(html(list), link())?.event.title, "Related");
});

test("empty IDs join definitions at the effective base without identifying recommendations", () => {
  const parent = { ...node(undefined, "2028-11-01", "Wrong"), "@id": link().url };
  const conflict = { "@id": "", url: path("P0030002") };
  const child = node(path("P0030001P021001"), "2028-11-02", "Child");
  for (const pair of [[parent, conflict], [conflict, parent]]) {
    const result = eplusEvent(html(...pair, child), link());
    assert.equal(result?.event.title, "Child");
    assert.equal(result.event.dateISO, "2028-11-02");
  }
  const recommendation = { ...node(undefined, "2028-11-03", "Recommendation"), "@id": "" };
  assert.equal(eplusEvent(html(recommendation, child), link())?.event.title, "Child");
});
