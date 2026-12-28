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

const stickers = await import("../src/customer/pages/ticket-stickers.ts");

const NOW_MS = Date.parse("2026-12-25T12:00:00Z");

function syntheticVerifiedVendor(overrides = {}) {
  return {
    vendorId: "synthetic-sticker-press",
    vendorName: "Synthetic Sticker Press (Test Fixture)",
    sku: "SYNTH-STK-VINYL-MATTE",
    skuByFormat: {
      "die-cut": "SYNTH-STK-DIECUT-MATTE",
      sheet: "SYNTH-STK-SHEET-12X18",
      roll: "SYNTH-STK-ROLL-25",
    },
    status: "verified",
    researchedAt: "2026-12-25",
    sourceUrls: ["https://stickers.example.test/specs/vinyl-tickets"],
    supportedFormats: ["die-cut", "sheet", "roll"],
    material: "3.5mil matte white vinyl",
    adhesive: "permanent acrylic",
    supportedFinishes: ["matte", "foil"],
    bleedIn: 0.125,
    safeAreaIn: 0.125,
    minDpi: 300,
    minStickersPerDesign: 5,
    multiDesignSupported: true,
    personalizationSupported: true,
    personalizationCountsAsSeparateDesign: false,
    setupFeePerDesignMinor: 500,
    dieCutSpec: {
      minWidthIn: 1.5,
      minHeightIn: 1.5,
      maxWidthIn: 8,
      maxHeightIn: 8,
      cutlineMarginIn: 0.125,
      minStickersPerOrder: 5,
      maxStickersPerOrder: 2000,
    },
    sheetSpec: {
      sheet: { widthIn: 12, heightIn: 18 },
      margins: { topIn: 0.25, rightIn: 0.25, bottomIn: 0.25, leftIn: 0.25 },
      cutGuides: {
        permitted: true,
        gutterIn: 0.25,
        markLengthIn: 0.125,
        markOffsetIn: 0.125,
      },
      minSheetsPerOrder: 1,
      maxSheetsPerOrder: 500,
    },
    rollSpec: {
      stickersPerRoll: 25,
      maxStickerWidthIn: 6,
      maxStickerLengthIn: 3,
      coreDiameterIn: 3,
      maxRollOuterDiameterIn: 6,
      gapIn: 0.25,
      supportedUnwindDirections: ["top-first", "bottom-first"],
      minRollsPerOrder: 1,
      maxRollsPerOrder: 200,
    },
    supportedCountries: ["US", "CA", "GB"],
    orderMethod: "api",
    estimatedProductionDays: { min: 4, max: 6 },
    sampleAccepted: true,
    ...overrides,
  };
}

function syntheticQuotes(overrides = {}) {
  const paperQuote = {
    quoteId: "qt_paper_1",
    productKind: "paper_tickets",
    supplier: "Synthetic Paper Press",
    sku: "SYNTH-PAPER-5_5X2-MATTE",
    currency: "USD",
    ticketCount: 30,
    designCount: 1,
    trimIn: { widthIn: 5.5, heightIn: 2 },
    material: "16pt matte cardstock",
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
    ...(overrides.paper ?? {}),
  };

  const stickerQuote = {
    quoteId: "qt_sticker_1",
    productKind: "ticket_stickers",
    stickerFormat: "sheet",
    supplier: "Synthetic Sticker Press (Test Fixture)",
    sku: "SYNTH-STK-SHEET-12X18",
    currency: "USD",
    ticketCount: 30,
    sheetCount: 2,
    designCount: 1,
    trimIn: { widthIn: 5.5, heightIn: 2 },
    material: "3.5mil matte white vinyl",
    adhesive: "permanent acrylic",
    finish: "matte",
    destinationCountry: "US",
    destinationPostalCode: "94105",
    deliveryService: "standard",
    costs: {
      printingMinor: 4800,
      setupAndFinishingMinor: 500,
      packagingMinor: 300,
      shippingMinor: 850,
      taxesMinor: 520,
      feesMinor: 230,
    },
    quotedAtMs: NOW_MS - 60_000,
    expiresAtMs: NOW_MS + 15 * 60_000,
    ...(overrides.sticker ?? {}),
  };

  return { paperQuote, stickerQuote };
}

const formats = ["sheet", "roll", "die-cut"];
const fields = ["printingMinor", "setupAndFinishingMinor", "packagingMinor", "shippingMinor", "taxesMinor", "feesMinor"];

function compare(format, overrides = {}, nowMs = NOW_MS) {
  const { paperQuote, stickerQuote } = syntheticQuotes();
  return stickers.comparePaperVsStickerQuotes({
    paperQuote: { ...paperQuote, ...overrides.paper },
    stickerQuote: { ...stickerQuote, stickerFormat: format, ...overrides.sticker },
    nowMs,
  });
}

function assertBlocked(result, format, status = "invalid_quote") {
  assert.equal(result.status, status);
  assert.equal(result.hasVerifiedSaving, false);
  assert.equal(result.displaySavingBadge, null);
  assert.equal(result.savingsMinor, 0);
  const gate = stickers.evaluateTicketStickerAvailability({
    supportStatus: "verified", vendor: syntheticVerifiedVendor(), format,
    savingsComparison: result, nowMs: NOW_MS,
  });
  assert.equal(gate.enabled, false);
}

for (const format of formats) {
  test(`${format}: valid quotes and exact time boundaries`, () => {
    const normal = compare(format);
    assert.equal(normal.status, "verified_saving");
    assert.equal(normal.deltaMinor, 6200);
    assert.ok(normal.displaySavingBadge);
    assert.equal(stickers.evaluateTicketStickerAvailability({ supportStatus: "verified", vendor: syntheticVerifiedVendor(), format, savingsComparison: normal, nowMs: NOW_MS }).enabled, true);
    for (const side of ["paper", "sticker"]) {
      assert.equal(compare(format, { [side]: { quotedAtMs: NOW_MS } }).status, "verified_saving");
      assertBlocked(compare(format, { [side]: { quotedAtMs: NOW_MS + 1 } }), format);
      assertBlocked(compare(format, { [side]: { expiresAtMs: NOW_MS } }), format, "stale_quote");
    }
    for (const now of [NaN, Infinity, -Infinity, null, "invalid"]) assertBlocked(compare(format, {}, now), format);
  });

  test(`${format}: costs must be safe on each quote`, () => {
    const quotes = syntheticQuotes();
    for (const side of ["paper", "sticker"]) {
      const original = quotes[`${side}Quote`].costs;
      for (const field of fields) {
        for (const value of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
          assertBlocked(compare(format, { [side]: { costs: { ...original, [field]: value } } }), format);
        }
      }
      const costs = { printingMinor: Number.MAX_SAFE_INTEGER, setupAndFinishingMinor: 0, packagingMinor: 0, shippingMinor: 0, taxesMinor: 0, feesMinor: 1 };
      assertBlocked(compare(format, { [side]: { costs } }), format);
      assertBlocked(compare(format, { [side]: { costs: { ...costs, taxesMinor: null } } }), format);
    }
    const base = { printingMinor: Number.MAX_SAFE_INTEGER - 1, setupAndFinishingMinor: 0, packagingMinor: 0, shippingMinor: 0, taxesMinor: 0, feesMinor: 0 };
    const nearLimit = compare(format, { paper: { costs: { ...base, feesMinor: 1 } }, sticker: { costs: base } });
    assert.equal(nearLimit.status, "verified_saving");
    assert.equal(nearLimit.deltaMinor, 1);
    assert.equal(nearLimit.savingsMinor, 1);
  });
}
