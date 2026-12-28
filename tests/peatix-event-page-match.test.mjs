import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = fileURLToPath(new URL(`../src/${specifier.slice(2)}`, import.meta.url));
      for (const candidate of [`${base}.ts`, `${base}/index.ts`, base]) {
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
    if (url.endsWith(".ts")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    return nextLoad(url, context);
  },
});

const { matchResearchAdapter } = await import("../src/customer/studio/research/adapters/index.ts");
const canonical = "https://peatix.com/event/12345";
const adapter = matchResearchAdapter(new URL(`${canonical}/view`)).adapter;
const schema = (identity = {}) => `<script type="application/ld+json">${JSON.stringify({ "@type": "Event", name: "Night Market", startDate: "2026-11-15T10:00:00+09:00", ...identity })}</script>`;
const og = '<meta property="og:title" content="Night Market November 15, 2026">';

test("refuses a lone Event with a conflicting Peatix identity, including before OG fallback", () => {
  for (const identity of [{ url: "https://peatix.com/event/99999" }, { "@id": "/event/99999/view#event" }]) {
    assert.equal(adapter.extract(schema(identity) + og).kind, "not_event");
  }
});

test("refuses dated group and home canonical pages and conflicting page identity", () => {
  for (const tag of [
    '<link rel="canonical" href="/group/88">',
    '<link href="https://www.peatix.com/us/" rel="canonical">',
    '<meta property="og:url" content="https://peatix.com/event/99999">',
  ]) assert.equal(adapter.extract(tag + og).kind, "not_event");
});

test("accepts a matching view alias and ignores organizer links", () => {
  const html = '<link rel="canonical" href="https://www.peatix.com/event/12345/view?lang=en">' + schema({ url: "/event/12345/view", organizer: { url: "https://peatix.com/group/88" } });
  const result = adapter.extract(html);
  assert.equal(result.kind, "ok");
  assert.equal(result.event.dateISO, "2026-11-15");
  assert.equal(result.event.facts.find((fact) => fact.id === "date").source, "Peatix");
  assert.equal(result.event.sourceUrl, canonical);
});

test("accepts a normal event without canonical metadata", () => {
  const result = adapter.extract(schema());
  assert.equal(result.kind, "ok");
  assert.equal(result.event.dateISO, "2026-11-15");
  assert.equal(result.event.facts.find((fact) => fact.id === "date").source, "Peatix");
});
