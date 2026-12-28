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

const { extractOfferSummary, mapSchemaOrgEvent } = await import("../src/customer/studio/research/adapters/schemaOrg.ts");
const opts = { sourceName: "Synthetic", canonicalUrl: "https://example.com/event", includeStatusFact: true };
const sold = "https://schema.org/SoldOut";

function check(offers, label, soldOut = false) {
  const node = { name: "Synthetic event", offers };
  const summary = extractOfferSummary(node);
  assert.deepEqual(summary, label ? { label, value: label, soldOut } : undefined);
  const facts = mapSchemaOrgEvent(node, opts).facts;
  assert.equal(facts.find((fact) => fact.id === "price")?.value, label);
  assert.equal(facts.find((fact) => fact.id === "status")?.value, soldOut ? "Sold out" : undefined);
}

test("single and aggregate offers retain evidenced prices and free offers", () => {
  check({ price: 0 }, "Free");
  check({ "@type": "AggregateOffer", lowPrice: "12", highPrice: "30", priceCurrency: "gbp" }, "£12–£30");
  check([{ price: 0, priceCurrency: "USD" }, { price: 20, priceCurrency: "usd" }], "Free–$20");
  check([{ price: 0 }, { price: "0", priceCurrency: "EUR" }], "Free");
  check({ price: 15 }, undefined);
});

test("mixed or missing currency never creates a paid range in either order", () => {
  for (const offers of [
    [{ price: 10, priceCurrency: "USD" }, { price: 20, priceCurrency: "EUR" }],
    [{ price: 10, priceCurrency: "USD" }, { price: 20 }],
    [{ price: 0 }, { price: 20, priceCurrency: "USD" }],
  ]) {
    check(offers, undefined);
    check([...offers].reverse(), undefined);
  }
});

test("availability requires every offer for sold out and survives unquotable prices", () => {
  for (const offers of [
    [{ price: 10, priceCurrency: "USD", availability: sold }, { price: 20, priceCurrency: "EUR", availability: sold }],
    [{ price: 10, availability: sold }, { price: 20, availability: "OutOfStock" }],
  ]) {
    check(offers, "Sold out", true);
    check([...offers].reverse(), "Sold out", true);
  }
  for (const offers of [
    [{ price: 10, priceCurrency: "USD", availability: sold }, { price: 20, priceCurrency: "USD" }],
    [{ price: 10, priceCurrency: "USD", availability: sold }, { price: 20, priceCurrency: "USD", availability: "InStock" }],
  ]) {
    check(offers, "$10–$20");
    check([...offers].reverse(), "$10–$20");
  }
  check({ price: 10, availability: "LimitedAvailability" }, "Limited");
  check({ price: 10, availability: "PreOrder" }, "Pre-sale");
});

test("unresolved offer links do not establish sold out", () => {
  const offers = [{ availability: sold }, "https://example.com/tickets/general"];
  check(offers, undefined);
  check([...offers].reverse(), undefined);
});

test("availability matches complete trimmed tokens", () => {
  for (const unknown of [{ availability: "NotSoldOut" }, { availability: "OutOfStockSoon" }]) {
    const offers = [{ availability: sold }, unknown];
    check(offers, undefined);
    check([...offers].reverse(), undefined);
  }
  check([{ availability: " https://schema.org/SoldOut " }, { availability: " outofstock " }], "Sold out", true);
  check({ availability: "NotLimitedAvailability" }, undefined);
  check({ availability: "NotPreOrder" }, undefined);
});
