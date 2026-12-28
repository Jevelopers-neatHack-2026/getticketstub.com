import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      const base = fileURLToPath(new URL(`../src/${specifier.slice(2)}`, import.meta.url));
      for (const candidate of [`${base}.ts`, `${base}/index.ts`, `${base}.mjs`, base]) {
        if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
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

const { fatsomaEvent, parseFatsomaUrl } = await import("../src/customer/studio/research/fatsoma.ts");
const link = parseFatsomaUrl("https://www.fatsoma.com/e/7724m810/original-slug");
const html = (fields) => `<script type="application/ld+json">${JSON.stringify({
  "@type": "Event", name: "Example Show", startDate: "2026-10-29", ...fields,
})}</script>`;

test("refuses every recognizable conflicting event identity", () => {
  for (const fields of [
    { url: "https://www.fatsoma.com/e/b2he728o/other" },
    { "@id": "https://fatsoma.com/e/b2he728o#event" },
    { url: "https://fatsoma.com/e/7724m810/new-slug", "@id": "/e/b2he728o#event" },
    { url: "/e/b2he728o", "@id": "https://www.fatsoma.com/e/7724m810#event" },
  ]) {
    assert.equal(fatsomaEvent(html(fields), link)?.kind, "not_event", JSON.stringify(fields));
  }
});

test("refuses conflicting URL nodes and mixed URL arrays", () => {
  for (const url of [
    { "@id": "/e/b2he728o" },
    ["/e/7724m810", "/e/b2he728o"],
    ["/e/7724m810", { "@id": "/e/b2he728o" }],
  ]) {
    assert.equal(fatsomaEvent(html({ url }), link)?.kind, "not_event", JSON.stringify(url));
  }
});

for (const url of [
    { "@set": [{ "@id": "/e/7724m810" }, { "@id": "/e/b2he728o" }] },
    { "@value": "https://www.fatsoma.com/e/b2he728o", "@type": "http://www.w3.org/2001/XMLSchema#anyURI" },
    [{ "@set": [{ "@set": ["/e/7724m810", { "@value": "/e/b2he728o" }] }] }],
]) {
  test(`refuses conflicting URL set or value: ${JSON.stringify(url)}`, () => {
    assert.equal(fatsomaEvent(html({ url }), link)?.kind, "not_event", JSON.stringify(url));
  });
}

test("accepts matching URL sets and value objects", () => {
  for (const url of [
    { "@set": [{ "@id": "/e/7724m810" }, { "@id": "/e/7724M810#event" }] },
    { "@value": "https://www.fatsoma.com/e/7724m810", "@type": "http://www.w3.org/2001/XMLSchema#anyURI" },
    { "@set": [{ "@set": [{ "@value": "/e/7724m810" }, "https://example.com/e/b2he728o"] }] },
  ]) {
    assert.equal(fatsomaEvent(html({ url }), link)?.kind, "ok", JSON.stringify(url));
  }
});

test("accepts same code across relative links, aliases, slugs and fragments", () => {
  for (const fields of [
    { url: "/e/7724m810/changed-slug#details", "@id": "https://fatsoma.com/e/7724M810#event" },
    { url: "../7724m810/changed" },
    { url: ["/e/7724m810", { "@id": "/e/7724m810#event" }] },
    {},
    { url: "https://example.com/e/b2he728o", "@id": "urn:example:other" },
    { url: "https://fatsoma.com/discover", "@id": "not a url" },
  ]) {
    const result = fatsomaEvent(html(fields), link);
    assert.equal(result?.kind, "ok", JSON.stringify(fields));
    assert.equal(result.event.title, "Example Show");
  }
});

test("retains the UK and US fixture dates and venues", () => {
  for (const [file, url, date, venue] of [
    ["manchester-halloween.capture.html", "https://www.fatsoma.com/e/7724m810/project-halloween", "2026-10-29", "Mayfield Depot Home Of The Warehouse Project"],
    ["nj-candlelight-utc-crossing.synthetic.html", "https://www.fatsoma.com/e/b2he728o/concert", "2026-11-20", "United Methodist Church of Summit"],
  ]) {
    const capture = readFileSync(new URL(`../fixtures/research/fatsoma/${file}`, import.meta.url), "utf8");
    const result = fatsomaEvent(capture, parseFatsomaUrl(url));
    assert.equal(result?.kind, "ok", file);
    assert.equal(result.event.dateISO, date);
    assert.equal(result.event.venue, venue);
  }
});

test("checks every URL in JSON-LD lists, including lists inside sets", () => {
  const matching = { "@id": "/e/7724m810" };
  for (const [code, expected] of [["b2he728o", "not_event"], ["7724M810", "ok"]]) {
    const list = { "@list": [matching, { "@id": `/e/${code}` }] };
    for (const url of [list, { "@set": [list] }]) {
      assert.equal(fatsomaEvent(html({ url }), link)?.kind, expected, JSON.stringify(url));
    }
  }
});

test("resolves event IDs and URLs against the local JSON-LD base", () => {
  const context = ["https://schema.org", { "@base": "https://www.fatsoma.com/e/" }];
  for (const [code, expected] of [["b2he728o", "not_event"], ["7724m810", "ok"]]) {
    for (const fields of [{ "@id": code }, { url: code }, { url: { "@id": code } }]) {
      assert.equal(fatsomaEvent(html({ "@context": context, ...fields }), link)?.kind, expected);
    }
  }
});

test("inherits graph bases and scopes relative overrides to their URL node", () => {
  const graph = (url) => html({
    "@type": "WebPage",
    "@context": { "@base": "/e/" },
    "@graph": [{ "@type": "Event", name: "Graph Show", url }],
  });
  const local = { "@context": { "@base": "7724m810/" }, "@id": "b2he728o" };
  assert.equal(fatsomaEvent(graph([local, "7724m810"]), link)?.kind, "ok");
  assert.equal(fatsomaEvent(graph(["b2he728o", local]), link)?.kind, "not_event");
});

test("a cleared base leaves relative IDs unresolved but still checks absolute URLs", () => {
  const context = { "@base": null };
  assert.equal(fatsomaEvent(html({ "@context": context, "@id": "/e/b2he728o" }), link)?.kind, "ok");
  assert.equal(fatsomaEvent(html({ "@context": context, url: "https://fatsoma.com/e/b2he728o" }), link)?.kind, "not_event");
});

test("uses local bases to distinguish events and select the final page match", () => {
  const event = (code, name) => html({
    "@context": { "@base": `/e/${code}/` }, "@id": "original-slug", name,
  });
  const result = fatsomaEvent(event("b2he728o", "Other Show") + event("7724m810", "Requested Show"), link);
  assert.equal(result?.kind, "ok");
  assert.equal(result.event.title, "Requested Show");
});

test("applies ordered base changes and resets contexts to the final URL", () => {
  const context = [{ "@base": "https://example.com/" }, null, { "@base": "../" }];
  assert.equal(fatsomaEvent(html({ "@context": context, "@id": "b2he728o" }), link)?.kind, "not_event");
  const external = [{ "@base": "/e/" }, { "@base": "https://example.com/" }];
  assert.equal(fatsomaEvent(html({ "@context": external, url: "/e/b2he728o" }), link)?.kind, "ok");
});

test("distinguishes performances sharing a locally resolved Fatsoma URL", () => {
  const show = (startDate) => html({
    "@context": { "@base": "/e/7724m810/" }, url: "original-slug", startDate,
  });
  const early = show("2026-10-29T18:00:00");
  const late = show("2026-10-29T21:00:00");
  assert.equal(fatsomaEvent(early + early, link)?.kind, "ok");
  assert.equal(fatsomaEvent(early + late, link)?.kind, "not_event");
});
