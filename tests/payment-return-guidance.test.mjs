import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import vm from "node:vm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

// Render the actual page offline, with its presentation components reduced to HTML.
const source = readFileSync(new URL("../src/app/payment/return/page.tsx", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const require = createRequire(import.meta.url);
const exports = {};
let requests = 0;
vm.runInNewContext(code, {
  exports,
  fetch: () => { requests++; throw new Error("Unexpected network request"); },
  require(id) {
    if (id === "@/customer/pages/ui") return {
      EmptyState: ({ title, body, children }) => React.createElement("section", null, React.createElement("h1", null, title), React.createElement("p", null, body), children),
      StampLink: ({ href, children }) => React.createElement("a", { href }, children),
      PaperLink: ({ href, children }) => React.createElement("a", { href }, children),
    };
    if (id === "react/jsx-runtime") return require(id);
    throw new Error(`Unexpected import: ${id}`);
  },
});

for (const [name, params] of [
  ["success", { status: "succeeded" }],
  ["failed", { status: "failed" }],
  ["cancelled", { status: "cancelled" }],
  ["missing", {}],
  ["repeated", { status: ["failed", "succeeded"], order: ["arbitrary-marker", "second-marker"] }],
  ["unknown", { status: "arbitrary-marker", order: "second-marker" }],
]) {
  test(`return guidance is cautious and passive for ${name} parameters`, async () => {
    const html = renderToStaticMarkup(await exports.default({ searchParams: Promise.resolve(params) }));
    assert.match(html, /payment status.*not confirmed/i);
    assert.match(html, /order can appear in your account before payment clears/i);
    assert.doesNotMatch(html, /check your orders/i);
    assert.match(html, /before paying again, check your email for a receipt or contact your payment provider/i);
    assert.match(html, /href="\/wall"/);
    assert.match(html, /href="\/cart"/);
    assert.match(html, /href="\/account"/);
    assert.doesNotMatch(html, /nothing was charged|payment (?:didn't go through|failed|succeeded)|within a minute|arbitrary-marker|second-marker/i);
    assert.doesNotMatch(html, /<(?:form|button|script)\b/i);
    assert.equal(requests, 0);
  });
}
