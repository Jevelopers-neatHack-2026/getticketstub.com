import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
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

const { nolworldEvent, parseNolWorldUrl } = await import("../src/customer/studio/research/nolworld.ts");
const id = "900719925474099312345";
const link = parseNolWorldUrl(`https://world.nol.com/en/ticket/places/123/products/${id}`);
const html = (identity) => `<script type="application/ld+json">${JSON.stringify({
  "@type": "MusicEvent", name: "Example concert", startDate: "2028-01-01", ...identity,
})}</script>`;

test("accepts supported product aliases and events without recognizable product identities", () => {
  for (const identity of [
    {},
    { url: `/en/ticket/products/${id}?ref=1#event` },
    { "@id": `https://world.nol.com/en/ticket/places/999/products/${id}#event` },
    { url: `./${id}`, "@id": "#event" },
    { url: "https://example.com/event" },
  ]) assert.equal(nolworldEvent(html(identity), link)?.kind, "ok", JSON.stringify(identity));
});

test("refuses any conflicting recognizable product identity on the selected event", () => {
  for (const identity of [
    { url: "/en/ticket/products/900719925474099312346" },
    { "@id": "https://world.nol.com/en/ticket/places/123/products/42#event" },
    { url: `/en/ticket/products/${id}`, "@id": "/en/ticket/products/42" },
    { url: "/en/ticket/products/42", "@id": `#event` },
    { url: "/en/ticket/products/42", "@id": `/en/ticket/products/${id}` },
    { url: "./42" },
  ]) assert.equal(nolworldEvent(html(identity), link)?.kind, "not_event", JSON.stringify(identity));
});

test("saved concert without an event product URL remains usable", () => {
  const fixture = readFileSync(new URL("../fixtures/research/nolworld/plave-incheon.html", import.meta.url), "utf8");
  const savedLink = parseNolWorldUrl("https://world.nol.com/en/ticket/places/26000643/products/26008189");
  const result = nolworldEvent(fixture, savedLink);
  assert.equal(result?.kind, "ok");
  assert.equal(result.event.title, "2026 PLAVE World Tour [KEEP IT MANIC] in Incheon");
  assert.equal(result.event.dateISO, "2026-09-12");
});
