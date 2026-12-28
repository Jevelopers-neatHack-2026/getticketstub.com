import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      for (const ext of [".ts", ".tsx"]) {
        const file = fileURLToPath(new URL(`../src/${specifier.slice(2)}${ext}`, import.meta.url));
        if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
      }
    }
    if (specifier.startsWith(".") && context.parentURL) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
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

const uncut = await import("../src/customer/pages/uncut-sheets.ts");


const NOW_MS = 1_800_000_000_000;

function syntheticVerifiedVendor(overrides = {}) {
  return {
    vendorId: "synthetic-sheet-printer",
    vendorName: "Synthetic Sheet Press (Test Fixture)",
    sku: "SYNTH-UNCUT-12X18-16PT-MATTE",
    status: "verified",
    researchedAt: "2026-12-25",
    sourceUrls: ["https://printer.example.test/specs/uncut-12x18"],
    confirmsIntactUncutDelivery: true,
    sheet: { widthIn: 12, heightIn: 18 },
    margins: { topIn: 0.25, rightIn: 0.25, bottomIn: 0.25, leftIn: 0.25 },
    bleedIn: 0.125,
    safeAreaIn: 0.125,
    minDpi: 300,
    cutGuides: {
      permitted: true,
      gutterIn: 0.25,
      markLengthIn: 0.125,
      markOffsetIn: 0.125,
    },
    duplex: {
      supported: true,
      registrationToleranceIn: 0.0625,
      flipAxis: "long-edge",
    },
    stock: "16pt matte cardstock",
    supportedFinishes: ["matte", "foil"],
    minSheetsPerOrder: 1,
    maxSheetsPerOrder: 500,
    supportedCountries: ["US", "CA", "GB"],
    orderMethod: "api",
    sampleAccepted: true,
    ...overrides,
  };
}

function syntheticQuotes(overrides = {}) {
  const cutQuote = {
    quoteId: "qt_cut_1",
    productKind: "cut_tickets",
    supplier: "Synthetic Cut Press",
    sku: "SYNTH-CUT-CLASSIC-MATTE",
    currency: "USD",
    ticketCount: 30,
    stock: "16pt matte cardstock",
    finish: "matte",
    destinationCountry: "US",
    destinationPostalCode: "94105",
    deliveryService: "standard",
    costs: {
      printingMinor: 9000,
      setupAndFinishingMinor: 1500,
      packagingMinor: 400,
      shippingMinor: 1200,
      taxesMinor: 950,
      feesMinor: 350,
    },
    quotedAtMs: NOW_MS - 60_000,
    expiresAtMs: NOW_MS + 15 * 60_000,
    ...(overrides.cut ?? {}),
  };

  const uncutQuote = {
    quoteId: "qt_uncut_1",
    productKind: "uncut_sheets",
    supplier: "Synthetic Sheet Press (Test Fixture)",
    sku: "SYNTH-UNCUT-12X18-16PT-MATTE",
    currency: "USD",
    ticketCount: 30,
    sheetCount: 2,
    stock: "16pt matte cardstock",
    finish: "matte",
    destinationCountry: "US",
    destinationPostalCode: "94105",
    deliveryService: "standard",
    costs: {
      printingMinor: 5200,
      setupAndFinishingMinor: 600,
      packagingMinor: 300,
      shippingMinor: 900,
      taxesMinor: 560,
      feesMinor: 240,
    },
    quotedAtMs: NOW_MS - 60_000,
    expiresAtMs: NOW_MS + 15 * 60_000,
    ...(overrides.uncut ?? {}),
  };

  return { cutQuote, uncutQuote };
}

function compare(pair, extra = {}) {
  return uncut.compareCutVsUncutQuotes({ ...pair, nowMs: NOW_MS, ...extra });
}

function rejected(result, status = "invalid_quote") {
  assert.equal(result.status, status);
  assert.equal(result.hasVerifiedSaving, false);
  assert.equal(result.savingsMinor, 0);
  assert.equal(result.displaySavingBadge, null);
}

test("each quote must be issued by a finite comparison time and expire after it", () => {
  for (const side of ["cutQuote", "uncutQuote"]) {
    const pair = syntheticQuotes();
    pair[side].quotedAtMs = NOW_MS + 1;
    const result = compare(pair);
    rejected(result);
    const gate = uncut.evaluateUncutSheetAvailability({ supportStatus: "verified", vendor: syntheticVerifiedVendor(), savingsComparison: result, nowMs: NOW_MS });
    assert.equal(gate.enabled, false);
    assert.ok(gate.reasons.includes("savings_comparison_stale") || gate.reasons.includes("savings_not_verified"));

    pair[side].quotedAtMs = NOW_MS;
    assert.equal(compare(pair).status, "verified_saving");
    pair[side].quotedAtMs = NOW_MS - 1;
    pair[side].expiresAtMs = NOW_MS;
    rejected(compare(pair), "stale_quote");
  }
  for (const nowMs of [NaN, Infinity, -Infinity]) rejected(compare(syntheticQuotes(), { nowMs }));
});

test("unsafe individual cost lines and unsafe known subtotals are rejected on either side", () => {
  for (const side of ["cutQuote", "uncutQuote"]) {
    for (const field of ["printingMinor", "setupAndFinishingMinor", "packagingMinor", "shippingMinor", "taxesMinor", "feesMinor"]) {
      const pair = syntheticQuotes();
      pair[side].costs[field] = Number.MAX_SAFE_INTEGER + 1;
      rejected(compare(pair));
    }
    for (const unknown of [false, true]) {
      const pair = syntheticQuotes();
      pair[side].costs = { printingMinor: Number.MAX_SAFE_INTEGER, setupAndFinishingMinor: 1, packagingMinor: 0, shippingMinor: 0, taxesMinor: 0, feesMinor: unknown ? null : 0 };
      rejected(compare(pair));
    }
  }
});

test("safe partial costs disclose unknown fees and a genuine lower total remains verifiable", () => {
  const pair = syntheticQuotes();
  const verified = compare(pair);
  assert.equal(verified.status, "verified_saving");
  assert.equal(verified.savingsMinor, 5600);
  assert.ok(verified.displaySavingBadge);
  for (const side of ["cutQuote", "uncutQuote"]) {
    const partial = syntheticQuotes();
    partial[side].costs.feesMinor = null;
    const result = compare(partial);
    rejected(result, "incomplete_costs");
    assert.ok(result.comparisonGaps.some(gap => gap.code === "unknown_fees"));
    assert.equal(result.cutKnownSubtotalMinor, side === "cutQuote" ? 13050 : 13400);
    assert.equal(result.uncutKnownSubtotalMinor, side === "uncutQuote" ? 7560 : 7800);
  }
});
