import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) return { url: "data:text/javascript,export default {}", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      for (const ext of [".ts", ".tsx"]) {
        const file = fileURLToPath(new URL(`../src/${specifier.slice(2)}${ext}`, import.meta.url));
        if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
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
    if (/\.tsx?$/.test(url)) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText };
    return nextLoad(url, context);
  },
});

const { OrderHistory } = await import("../src/app/account/OrderHistory.tsx");
const order = (id, payment, extra = {}) => ({ id, mode: "sandbox", createdAt: "2026-01-01T00:00:00Z", lines: [{ title: id, material: "framed", finish: "matte", size: "framed", totalMinor: 900 }], totalMinor: 900, currency: "USD", payment, ...extra });
const payment = (status, environment = "live_mode", extra = {}) => ({ status, environment, provider: "stripe", amountMinor: 900, currency: "USD", checkoutUrl: "https://example.test/secret-checkout", checkoutSessionId: "secret-session", paymentId: "secret-payment", updatedAt: "x", ...extra });
const render = (orders) => renderToStaticMarkup(React.createElement(OrderHistory, { orders }));

test("mixed history describes each payment and uses confirmed charges only for paid orders", () => {
  const html = render([order("legacy"), order("paid", payment("paid", "live_mode", { chargedMinor: 1050 })), order("test", payment("paid", "test_mode", { chargedMinor: 0 })), ...["pending", "failed", "cancelled", "needs_review"].map((status) => order(status, payment(status, "live_mode", { chargedMinor: 1234 })))]);
  for (const text of ["Sandbox receipt", "Paid", "Test payment", "Pending", "Failed", "Cancelled", "Needs review", "$10.50", "$0", "$9", "glazing", "image window depends on the mat"]) assert.ok(html.includes(text), text);
  assert.ok(!html.includes("$12.34"));
  for (const secret of ["secret-checkout", "secret-session", "secret-payment"]) assert.ok(!html.includes(secret));
  assert.ok(html.includes("Estimate"));
});

test("paid payment without a confirmed amount is described as an estimate, and sandbox legend is conditional", () => {
  const html = render([order("unconfirmed", payment("paid"))]);
  assert.match(html, /Paid/);
  assert.match(html, /Estimate/);
  assert.doesNotMatch(html, /Sandbox receipt|data-p="sandbox"/);
});
