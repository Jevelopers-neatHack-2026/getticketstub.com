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

const { parseTicketSpiceUrl, ticketSpiceEvent } = await import("../src/customer/studio/research/ticketspice.ts");
const { parseEventCreateUrl, eventCreateEvent } = await import("../src/customer/studio/research/eventcreate.ts");
const { parseSimpleTixUrl, simpleTixEvent } = await import("../src/customer/studio/research/simpletix.ts");
const providers = [
  ["TicketSpice", parseTicketSpiceUrl("http://festival.ticketspice.com/night?ref=ad"), ticketSpiceEvent],
  ["EventCreate", parseEventCreateUrl("https://festival.eventcreate.com/registration"), eventCreateEvent],
  ["SimpleTix", parseSimpleTixUrl("https://festival.simpletix.com/event/night?ref=ad"), simpleTixEvent],
];

for (const [name, link, extract] of providers) {
  test(`${name}: quoted metadata keeps punctuation, date and canonical provenance`, () => {
    const html = `<!-- <meta property="og:title" content="Wrong"> -->
      <div data-content="not metadata"></div>
      <meta PROPERTY = "og:title" content = "Founders' Night &amp; Friends">
      <meta content = 'A "special" gathering on October 17, 2026' name = 'og:description'>`;
    const result = extract(html, link);
    assert.equal(result.kind, "ok");
    assert.equal(result.event.title, "Founders' Night & Friends");
    assert.equal(result.event.dateISO, "2026-10-17");
    assert.equal(result.dateConfidence, 0.75);
    assert.equal(result.event.sourceUrl, link.url);
    assert.equal(result.event.facts[0].sourceUrl, link.url);
    assert.equal(result.event.facts[0].source, name);
    assert.equal(result.event.facts[0].confidence, 0.75);
  });

  test(`${name}: opposite quotes and apostrophe before date are preserved`, () => {
    const html = `<meta content='The "Founders" Night' property='og:title'>
      <meta name="og:description" content="It's on October 17, 2026">`;
    const result = extract(html, link);
    assert.equal(result.kind, "ok");
    assert.equal(result.event.title, 'The "Founders" Night');
    assert.equal(result.event.dateISO, "2026-10-17");
  });

  test(`${name}: missing date and misleading attributes or adjacent tags do not supply evidence`, () => {
    for (const html of [
      `<meta property="og:title" content="Founders' Night">`,
      `<meta data-property="og:title" content="Founders Night"><meta property="og:description" content="October 17, 2026">`,
      `<meta property="og:title" data-content="Founders Night"><meta property="og:description" content="October 17, 2026">`,
      `<meta property="og:title"><div content="Founders Night"></div><meta property="og:description" content="October 17, 2026">`,
      `<!-- <meta property="og:title" content="Founders Night"><meta property="og:description" content="October 17, 2026"> -->`,
    ]) assert.notEqual(extract(html, link).kind, "ok", html);
  });

  test(`${name}: marketing metadata does not make an event`, () => {
    const html = `<meta property="og:title" content="${name} Pricing"><meta property="og:description" content="October 17, 2026">`;
    assert.notEqual(extract(html, link).kind, "ok");
  });
}
