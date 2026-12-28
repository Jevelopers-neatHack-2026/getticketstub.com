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
    if (url.endsWith(".ts")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    return nextLoad(url, context);
  },
});

const { ticketmelonEvent, parseTicketmelonUrl } = await import("../src/customer/studio/research/ticketmelon.ts");
const link = parseTicketmelonUrl("https://www.ticketmelon.com/example/show");
const payload = (name, date, venue) => JSON.stringify({ props: { pageProps: { event: { name, startDate: date, venueName: venue } } } });
const stale = payload("Old Example", "2024-01-02", "Old Hall");
const active = payload("Real Concert", "2027-03-04", "Real Hall");
const script = (attrs, data = stale) => `<script ${attrs}>${data}</script>`;
const decoys = [
  `<!-- ${script('id="__NEXT_DATA__"')} -->`,
  `<template><div>${script('id="__NEXT_DATA__"')}</div></template>`,
  script('data-id="__NEXT_DATA__"'),
  script(`data-example='id="__NEXT_DATA__"'`),
  `<div title='<script id="__NEXT_DATA__">${stale}</script>'></div>`,
  `<textarea>${script('id="__NEXT_DATA__"')}</textarea>`,
  `<noscript>${script('id=__NEXT_DATA__')}</noscript>`,
  script('id=" __NEXT_DATA__ "'),
  script('id="&#32;__NEXT_DATA__&#32;"'),
];

function expectReal(html) {
  const result = ticketmelonEvent(html, link);
  assert.equal(result.kind, "ok");
  assert.equal(result.event.title, "Real Concert");
  assert.equal(result.event.dateISO, "2027-03-04");
  assert.equal(result.event.venue, "Real Hall");
}

test("inactive examples before a reordered active script cannot supply event fields", () => {
  expectReal(`${decoys.join("\n")}<script type="application/json" data-other="a > b" id = '__NEXT_DATA__'>${active}</script>`);
});

test("only decoys return the existing manual entry outcome", () => {
  for (const decoy of decoys) {
    const result = ticketmelonEvent(`<title>Manual Title - Ticketmelon</title>${decoy}`, link);
    assert.equal(result.kind, "access_restricted", decoy);
    assert.equal(result.suggestedTitle, "Manual Title");
  }
});

test("padded IDs cannot shadow an exact ID or supply data alone", () => {
  for (const id of ['" __NEXT_DATA__ "', '"&#32;__NEXT_DATA__&#32;"']) {
    const decoy = script(`id=${id}`);
    assert.equal(ticketmelonEvent(decoy, link).kind, "access_restricted");
    expectReal(`${decoy}${script('id="__NEXT_DATA__"', active)}`);
  }
});

test("a dated active page without JSON-LD maps one event", () => {
  expectReal(script('id=__NEXT_DATA__ type="application/json"', active));
});

test("the first page data script wins after 150,000 sibling elements", () => {
  const siblings = "<br>".repeat(150_000);
  expectReal(`<body>${siblings}${script('id="__NEXT_DATA__"', active)}${script('id="__NEXT_DATA__"')}</body>`);
});

test("foreign self-closing elements do not swallow the active script", () => {
  expectReal(`<svg><title/></svg>${script('id="__NEXT_DATA__"', active)}`);
  expectReal(`<math><mtext><svg><title/></svg></mtext></math>${script('id="__NEXT_DATA__"', active)}`);
});

test("HTML attribute references and duplicate IDs follow browser rules", () => {
  expectReal(`${script('id="other" id="__NEXT_DATA__"')}${script('id="&#95;&#95;NEXT_DATA__"', active)}`);
});

test("malformed data and events without dates fall back safely", () => {
  for (const data of ["{bad", "null", payload("Undated", undefined, "A Hall")]) {
    assert.equal(ticketmelonEvent(script('id="__NEXT_DATA__"', data), link).kind, "access_restricted");
  }
});

test("structured events and listing refusal take precedence over embedded data", () => {
  const ld = JSON.stringify({ "@context": "https://schema.org", "@type": "Event", name: "Structured Concert", startDate: "2028-06-01", location: { "@type": "Place", name: "Structured Hall" } });
  const html = `<script type="application/ld+json">${ld}</script>${script('id="__NEXT_DATA__"', active)}`;
  const result = ticketmelonEvent(html, link);
  assert.equal(result.kind, "ok");
  assert.equal(result.event.title, "Structured Concert");
  assert.equal(result.event.dateISO, "2028-06-01");
  assert.equal(result.event.venue, "Structured Hall");
  assert.equal(ticketmelonEvent(`<meta property="og:url" content="https://www.ticketmelon.com/discover">${html}`, link).kind, "not_event");
});
