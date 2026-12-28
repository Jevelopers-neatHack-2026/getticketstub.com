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
    if (url.endsWith(".ts")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    return nextLoad(url, context);
  },
});

const { lumaEvent, parseLumaUrl, LUMA_NOT_EVENT_MESSAGE } = await import("../src/customer/studio/research/luma.ts");
const html = (node) => `<title>Fallback title</title><script type="application/ld+json">${JSON.stringify({ "@type": "Event", name: "Correct event", startDate: "2026-12-31", ...node })}</script>`;
const extract = (path, node) => lumaEvent(html(node), parseLumaUrl(path));

test("accepts equivalent stable identities across aliases, embeds, relative URLs and fragments", () => {
  for (const [path, node] of [
    ["https://lu.ma/e/evt-Abcd1234", { url: "https://www.luma.com/event/evt-Abcd1234" }],
    ["https://luma.com/event/evt-Abcd1234", { "@id": "https://lu.ma/embed/event/evt-Abcd1234/simple#event" }],
    ["https://luma.com/embed/event/evt-Abcd1234/simple", { url: "/e/evt-Abcd1234", "@id": "#event" }],
    ["https://luma.com/event/evt-Abcd1234", { url: "#event" }],
    ["https://luma.com/custom-slug", { url: "https://lu.ma/event/evt-Abcd1234", "@id": "#event" }],
    ["https://luma.com/event/evt-Abcd1234", { url: "https://example.com/event/evt-Other123" }],
  ]) assert.equal(extract(path, node)?.kind, "ok", JSON.stringify([path, node]));
});

test("refuses any contradictory recognized stable IDs without falling back to title", () => {
  for (const [path, node] of [
    ["https://lu.ma/e/evt-Abcd1234", { url: "https://luma.com/event/evt-Other123" }],
    ["https://luma.com/embed/event/evt-Abcd1234/simple", { "@id": "/e/evt-Other123#event" }],
    ["https://luma.com/e/evt-Abcd1234", { url: "/e/evt-Abcd1234", "@id": "https://lu.ma/event/evt-Other123" }],
    ["https://luma.com/custom-slug", { url: "/e/evt-Abcd1234", "@id": "/event/evt-Other123" }],
  ]) assert.deepEqual(extract(path, node), { kind: "not_event", message: LUMA_NOT_EVENT_MESSAGE }, JSON.stringify([path, node]));
});

test("retains calendar, locked-page and personal-link behavior", () => {
  const link = parseLumaUrl("https://luma.com/custom-slug");
  assert.equal(lumaEvent('<title>Upcoming Events Calendar</title>', link)?.kind, "not_event");
  assert.equal(lumaEvent('<title>Private Event</title>', link), undefined);
  assert.equal(parseLumaUrl("https://lu.ma/join/guest")?.kind, "private");
});
