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
