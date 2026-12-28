import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".module.css")) return { url: "data:text/javascript,export default new Proxy({},{get:(_,k)=>String(k)})", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      for (const ext of [".ts", ".tsx"]) {
        const url = new URL(`../src/${specifier.slice(2)}${ext}`, import.meta.url);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    if (specifier.startsWith(".") && context.parentURL) {
      for (const ext of [".ts", ".tsx"]) {
        const url = new URL(`${specifier}${ext}`, context.parentURL);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts") || url.endsWith(".tsx")) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        fileName: fileURLToPath(url),
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
      }).outputText,
    };
    return nextLoad(url, context);
  },
});

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { FactsReview } = await import("../src/customer/studio/facts/FactsReview.tsx");
const { reviewAssets, assetExplanation } = await import("../src/customer/studio/facts/corrections.ts");
const { newStub } = await import("../src/customer/studio/fixtures.ts");

function stub(assets, facts = []) {
  return newStub({ type: "concert", title: "Gig", dateISO: "2026-10-08", city: "Berlin", venue: "Hall", facts, assets }, "review");
}
function render(s) {
  return renderToStaticMarkup(createElement(FactsReview, { stub: s, onChange() {}, onToggleFact() {} }));
}

test("mixed image evidence has an accurate accessible name and distinct outcomes", () => {
  const assets = [
    { id: "a", label: "First image", status: "allowed" },
    { id: "b", label: "Second image", status: "blocked" },
    { id: "c", label: "Third image", status: "unknown" },
    { id: "d", label: "Fourth image" },
    { id: "e", label: "Fifth image", status: "unexpected" },
  ];
  const input = stub(assets);
  const before = JSON.stringify(input);
  const html = render(input);
  assert.match(html, /<section[^>]*aria-label="Images"/);
  assert.doesNotMatch(html, /Images we can&#x27;t use/);
  assert.match(html, /First image<span[^>]*data-status="allowed">Allowed<\/span>/);
  assert.match(html, /Second image<span[^>]*data-status="blocked">Blocked<\/span>/);
  for (const label of ["Third image", "Fourth image", "Fifth image"]) assert.match(html, new RegExp(`${label}<span[^>]*data-status="unknown">Not confirmed<\\/span>`));
  assert.deepEqual(reviewAssets(input).map(a => a.status), ["allowed", "blocked", "unknown", "unknown", "unknown"]);
  assert.equal(JSON.stringify(input), before);
});

test("fallback explanations reflect each status without claiming customer photo rights", () => {
  const [allowed, blocked, unknown, missing, invalid] = reviewAssets(stub([
    { id: "a", status: "allowed" }, { id: "b", status: "blocked" },
    { id: "c", status: "unknown" }, { id: "d" }, { id: "e", status: "unexpected" },
  ])).map(assetExplanation);
  assert.match(allowed, /source.*allow/i);
  assert.doesNotMatch(allowed, /can't confirm|stays off/i);
  assert.match(blocked, /can't reuse/i);
  for (const explanation of [unknown, missing, invalid]) assert.match(explanation, /can't confirm/i);
  for (const explanation of [allowed, blocked, unknown, missing, invalid]) assert.doesNotMatch(explanation, /own photo.*always/i);
});

test("supplied explanations are preserved for all outcomes", () => {
  const assets = ["allowed", "blocked", "unknown", "unexpected"].map((status, i) => ({ id: String(i), label: `Image ${i}`, status, reason: `Evidence reason ${i}` }));
  assert.deepEqual(reviewAssets(stub(assets)).map(assetExplanation), assets.map(a => a.reason));
  const html = render(stub(assets));
  for (const asset of assets) assert.ok(html.includes(asset.reason));
});

test("empty image collection has no image section, with or without facts", () => {
  assert.doesNotMatch(render(stub([])), /aria-label="Images"/);
  const fact = { id: "run", label: "Night 1", value: "Night 1", source: "page", confidence: 0.9, provenance: "live" };
  assert.doesNotMatch(render(stub([], [fact])), /aria-label="Images"/);
});
