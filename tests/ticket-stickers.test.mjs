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

// Strictly synthetic test-only fixtures (no real live supplier SKUs or real customer addresses).
const NOW_MS = Date.parse("2026-12-25T12:00:00Z");

const ADDR_SF = {
  recipient: "Organizer Desk",
  line1: "100 Market St",
  city: "San Francisco",
  region: "CA",
  postalCode: "94105",
  country: "US",
};

const ADDR_AUSTIN = {
  recipient: "Priya Patel",
  line1: "250 Congress Ave",
  city: "Austin",
  region: "TX",
  postalCode: "78701",
  country: "US",
};

const ADDR_LONDON = {
  recipient: "Liam O'Connor",
  line1: "14 Clerkenwell Green",
  city: "London",
  region: "",
  postalCode: "EC1R 0DP",
  country: "GB",
};

function syntheticVerifiedStickerVendor(overrides = {}) {
  return {
    vendorId: "synthetic-sticker-press",
    vendorName: "Synthetic Sticker Press (Test Fixture)",
    status: "verified",
    researchedAt: "2026-12-25",
    sourceUrls: ["https://stickers.example.test/specs/organizer-bulk"],
    verifiedCombinations: [
      {
        optionId: "opt_sheet_55x2_vinyl_matte",
        sku: "SYNTH-STK-SHEET-55X2-VINYL-MATTE",
        format: "kiss_cut_sheet",
        sizeIn: { widthIn: 5.5, heightIn: 2 },
        material: "vinyl",
        adhesive: "permanent",
        finish: "matte",
        // 8.5x11 letter sheet (0.25 margins, 0.125 bleed, 0.25 gutter) physically fits 4 x 5.5x2 stickers per sheet.
        unitsPerContainer: 4,
        minStickersPerOrder: 6,
        minStickersPerDesign: 2,
        maxStickersPerOrder: 5000,
        supportsMultiDesignBatch: true,
        setupCostPerDesignMinor: 150,
      },
      {
        optionId: "opt_diecut_55x2_vinyl_gloss",
        sku: "SYNTH-STK-DIE-55X2-VINYL-GLOSS",
        format: "die_cut_individual",
        sizeIn: { widthIn: 5.5, heightIn: 2 },
        material: "vinyl",
        adhesive: "removable",
        finish: "gloss",
        unitsPerContainer: null,
        minStickersPerOrder: 10,
        minStickersPerDesign: 5,
        maxStickersPerOrder: 10000,
        supportsMultiDesignBatch: false,
        setupCostPerDesignMinor: 500,
      },
      {
        optionId: "opt_roll_2x3_bopp_satin",
        sku: "SYNTH-STK-ROLL-2X3-BOPP-SATIN",
        format: "roll",
        sizeIn: { widthIn: 2, heightIn: 3 },
        material: "bopp",
        adhesive: "permanent",
        finish: "satin",
        unitsPerContainer: 25,
        minStickersPerOrder: 25,
        minStickersPerDesign: 1,
        maxStickersPerOrder: 20000,
        supportsMultiDesignBatch: true,
        setupCostPerDesignMinor: 0,
      },
    ],
    minDpi: 300,
    minTextSizePt: 6,
    cutLine: {
      bleedIn: 0.125,
      safeAreaIn: 0.125,
      minGutterIn: 0.25,
      minCornerRadiusIn: 0.0625,
      maxContourPoints: 64,
      supportsCustomContour: true,
    },
    specialtyInk: {
      whiteInkSupported: false,
      backPrintSupported: false,
    },
    sheetLayout: {
      sheetWidthIn: 8.5,
      sheetHeightIn: 11,
      marginTopIn: 0.25,
      marginRightIn: 0.25,
      marginBottomIn: 0.25,
      marginLeftIn: 0.25,
    },
    rollLayout: {
      coreDiameterIn: 3,
      maxOuterDiameterIn: 8,
      supportedUnwindDirections: ["top", "right"],
      gapBetweenStickersIn: 0.25,
    },
    supportedCountries: ["US", "CA", "GB"],
    deliveryEstimateDays: { minDays: 5, maxDays: 8 },
    orderMethod: "api",
    sampleAccepted: true,
    ...overrides,
  };
}

function sheetSelection(overrides = {}) {
  return {
    format: "kiss_cut_sheet",
    sizeIn: { widthIn: 5.5, heightIn: 2 },
    material: "vinyl",
    adhesive: "permanent",
    finish: "matte",
    ...overrides,
  };
}

function rollSelection(overrides = {}) {
  return {
    format: "roll",
    sizeIn: { widthIn: 2, heightIn: 3 },
    material: "bopp",
    adhesive: "permanent",
    finish: "satin",
    unwindDirection: "top",
    ...overrides,
  };
}

function syntheticStickerItem(overrides = {}) {
  return {
    rowId: "row_1",
    stubId: "stub_fest_1",
    artworkHash: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    quantity: 4,
    personalization: { attendeeName: "Ada Lovelace", seat: "A1" },
    bleedIn: 0.125,
    safeAreaIn: 0.125,
    effectiveDpi: 300,
    minTextSizePt: 8,
    contourType: "rounded_rectangle",
    cornerRadiusIn: 0.125,
    requiresWhiteInk: false,
    backPrintRequested: false,
    destination: ADDR_AUSTIN,
    ...overrides,
  };
}

function syntheticQuotes(overrides = {}) {
  const paperQuote = {
    quoteId: "qt_paper_1",
    productKind: "paper_tickets",
    supplier: "Synthetic Paper Press",
    sku: "SYNTH-PAPER-CLASSIC-MATTE",
    currency: "USD",
    ticketCount: 20,
    distinctDesignCount: 2,
    dimensionsIn: { widthIn: 5.5, heightIn: 2 },
    materialDescription: "16pt matte cardstock",
    deliveryFormat: "cut_paper_tickets",
    destinationCountry: "US",
    destinationPostalCode: "94105",
    deliveryService: "standard",
    costs: {
      printingMinor: 7600,
      setupAndFinishingMinor: 1000,
      packagingMinor: 350,
      shippingMinor: 1100,
      taxesMinor: 820,
      feesMinor: 330,
    },
    quotedAtMs: NOW_MS - 60_000,
    expiresAtMs: NOW_MS + 15 * 60_000,
    ...(overrides.paper ?? {}),
  };

  const stickerQuote = {
    quoteId: "qt_sticker_1",
    productKind: "ticket_stickers",
    supplier: "Synthetic Sticker Press (Test Fixture)",
    sku: "SYNTH-STK-SHEET-55X2-VINYL-MATTE",
    currency: "USD",
    ticketCount: 20,
    distinctDesignCount: 2,
    dimensionsIn: { widthIn: 5.5, heightIn: 2 },
    materialDescription: "4mil matte vinyl permanent adhesive",
    deliveryFormat: "kiss_cut_sheet",
    sheetCount: 5,
    destinationCountry: "US",
    destinationPostalCode: "94105",
    deliveryService: "standard",
    costs: {
      printingMinor: 4200,
      setupAndFinishingMinor: 600,
      packagingMinor: 250,
      shippingMinor: 800,
      taxesMinor: 470,
      feesMinor: 180,
    },
    quotedAtMs: NOW_MS - 60_000,
    expiresAtMs: NOW_MS + 15 * 60_000,
    ...(overrides.sticker ?? {}),
  };

  return { paperQuote, stickerQuote };
}

test("defaults to unverified vendor support and fails closed on ordering and fulfillment submission", () => {
  assert.equal(stickers.VENDOR_SUPPORT_STATUS, "unverified");
  assert.deepEqual(stickers.VERIFIED_TICKET_STICKER_VENDORS, []);
  assert.equal(stickers.isTicketStickerOrderingEnabled(), false);

  const defaultGate = stickers.evaluateTicketStickerAvailability();
  assert.equal(defaultGate.enabled, false);
  assert.equal(defaultGate.status, "unverified");
  assert.ok(defaultGate.reasons.includes("global_support_unverified"));
  assert.ok(defaultGate.reasons.includes("missing_vendor_spec"));
  assert.ok(defaultGate.reasons.includes("missing_savings_comparison"));

  const vendor = syntheticVerifiedStickerVendor();
  const { paperQuote, stickerQuote } = syntheticQuotes();
  const savings = stickers.comparePaperTicketVsStickerQuotes({ paperQuote, stickerQuote, nowMs: NOW_MS });
  assert.equal(savings.status, "verified_saving");

  // Default global VENDOR_SUPPORT_STATUS stays fail-closed even with verified fixture vendor + saving.
  assert.equal(
    stickers.isTicketStickerOrderingEnabled({ vendor, savingsComparison: savings, nowMs: NOW_MS }),
    false,
  );

  // Unverified vendor status blocks enablement.
  const unverifiedVendor = stickers.evaluateTicketStickerAvailability({
    supportStatus: "verified",
    vendor: syntheticVerifiedStickerVendor({ status: "unverified" }),
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(unverifiedVendor.enabled, false);
  assert.ok(unverifiedVendor.reasons.includes("vendor_not_verified"));

  // Missing physical sample acceptance blocks enablement.
  const noSample = stickers.evaluateTicketStickerAvailability({
    supportStatus: "verified",
    vendor: syntheticVerifiedStickerVendor({ sampleAccepted: false }),
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(noSample.enabled, false);
  assert.ok(noSample.reasons.includes("missing_supplier_sample_evidence"));

  // Invalid research date blocks enablement.
  const badDate = stickers.evaluateTicketStickerAvailability({
    supportStatus: "verified",
    vendor: syntheticVerifiedStickerVendor({ researchedAt: "2026-02-30" }),
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(badDate.enabled, false);
  assert.ok(badDate.reasons.includes("invalid_vendor_spec"));

  // Missing or stale savings comparison blocks enablement.
  const noSavings = stickers.evaluateTicketStickerAvailability({
    supportStatus: "verified",
    vendor,
    savingsComparison: null,
    nowMs: NOW_MS,
  });
  assert.equal(noSavings.enabled, false);
  assert.ok(noSavings.reasons.includes("missing_savings_comparison"));

  const staleSavings = stickers.evaluateTicketStickerAvailability({
    supportStatus: "verified",
    vendor,
    savingsComparison: savings,
    nowMs: NOW_MS + 30 * 60_000,
  });
  assert.equal(staleSavings.enabled, false);
  assert.ok(staleSavings.reasons.includes("savings_comparison_stale"));

  // Gate opens ONLY when rollout status, dated verified vendor + sample, and current verified savings all pass.
  const openGate = stickers.evaluateTicketStickerAvailability({
    supportStatus: "verified",
    vendor,
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(openGate.enabled, true);
  assert.equal(openGate.verifiedOptionCount, 3);
  assert.equal(openGate.disclosure, stickers.STICKER_PRODUCT_DISCLOSURE);
  assert.equal(openGate.savingsMinor, savings.savingsMinor);

  // Fulfillment submission refuses by default while global status is unverified.
  const blockedSubmit = stickers.prepareTicketStickerFulfillmentSubmission({
    orderId: "ord_stk_blocked",
    vendor,
    selection: sheetSelection(),
    items: [syntheticStickerItem({ quantity: 6 })],
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(blockedSubmit.ok, false);
  assert.equal(blockedSubmit.stage, "availability");
});

test("distinguishes sticker counts from sheets/rolls, preserves exact personalized quantities, and isolates delivery groups", () => {
  const vendor = syntheticVerifiedStickerVendor();

  // Verify sheet physics calculation: 8.5x11 sheet (0.25 margins, 0.125 bleed, 0.25 gutter) fits exact 4x 5.5x2 stickers.
  assert.equal(
    stickers.maxStickersOnKissCutSheet(vendor.sheetLayout, vendor.cutLine, { widthIn: 5.5, heightIn: 2 }),
    4,
  );

  // 1. Kiss-cut sheet batch: 10 stickers across 2 distinct designs on 4-per-sheet -> 3 sheets, 2 unused slots (never duplicated!).
  const itemsShared = [
    syntheticStickerItem({
      rowId: "row_1",
      stubId: "stub_a",
      quantity: 7,
      personalization: { attendeeName: "Alex Rivera", seat: "Sec 101" },
    }),
    syntheticStickerItem({
      rowId: "row_2",
      stubId: "stub_b",
      quantity: 3,
      personalization: { attendeeName: "Samira Chen", seat: "VIP 4", fields: { badge: "Gold" } },
    }),
  ];
  const sheetPlan = stickers.planTicketStickerOrder({
    orderId: "ord_stk_sheet_10",
    vendor,
    selection: sheetSelection(),
    items: itemsShared,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(sheetPlan.ok, true);
  assert.equal(sheetPlan.totalStickers, 10);
  assert.equal(sheetPlan.distinctDesignCount, 2);
  assert.equal(sheetPlan.sheetCount, 3);
  assert.equal(sheetPlan.rollCount, 0);
  assert.equal(sheetPlan.individualPackCount, 0);
  assert.equal(sheetPlan.unusedContainerSlots, 2);
  assert.equal(sheetPlan.containers[0].occupiedStickers, 4);
  assert.equal(sheetPlan.containers[0].unusedSlots, 0);
  assert.equal(sheetPlan.containers[1].occupiedStickers, 4);
  assert.equal(sheetPlan.containers[1].unusedSlots, 0);
  assert.equal(sheetPlan.containers[2].occupiedStickers, 2);
  assert.equal(sheetPlan.containers[2].unusedSlots, 2);
  assert.equal(sheetPlan.containers[2].slots[2].status, "unused");
  assert.equal(sheetPlan.containers[2].slots[2].sticker, null);
  assert.equal(sheetPlan.containers[2].slots[3].status, "unused");
  assert.equal(sheetPlan.containers[2].slots[3].sticker, null);
  assert.equal(stickers.verifyStickerBatchIntegrity(sheetPlan, itemsShared).ok, true);

  // 2. Roll format batch: 30 stickers on 25-per-roll -> 2 rolls, 0 sheets, 20 unused roll positions (explicitly unused).
  const rollItems = [syntheticStickerItem({ rowId: "row_r1", quantity: 30 })];
  const rollPlan = stickers.planTicketStickerOrder({
    orderId: "ord_stk_roll_30",
    vendor,
    selection: rollSelection(),
    items: rollItems,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(rollPlan.ok, true);
  assert.equal(rollPlan.totalStickers, 30);
  assert.equal(rollPlan.rollCount, 2);
  assert.equal(rollPlan.sheetCount, 0);
  assert.equal(rollPlan.unusedContainerSlots, 20);
  assert.equal(stickers.verifyStickerBatchIntegrity(rollPlan, rollItems).ok, true);

  // 3. Participant delivery mode isolates destinations: Austin (6) and London (4) NEVER share a sheet.
  const multiDestItems = [
    syntheticStickerItem({
      rowId: "row_us_1",
      quantity: 4,
      personalization: { attendeeName: "Priya Patel", seat: "A1" },
      destination: ADDR_AUSTIN,
    }),
    syntheticStickerItem({
      rowId: "row_us_2",
      quantity: 2,
      personalization: { attendeeName: "Priya Patel", seat: "A2" },
      destination: ADDR_AUSTIN,
    }),
    syntheticStickerItem({
      rowId: "row_gb_1",
      quantity: 4,
      personalization: { attendeeName: "Liam O'Connor", seat: "B1" },
      destination: ADDR_LONDON,
    }),
  ];
  const partPlan = stickers.planTicketStickerOrder({
    orderId: "ord_stk_multi",
    vendor,
    selection: sheetSelection(),
    items: multiDestItems,
    deliveryMode: "participant",
  });
  assert.equal(partPlan.ok, true);
  assert.equal(partPlan.groups.length, 2);
  assert.equal(partPlan.sheetCount, 3); // 2 sheets (4 + 2 + 2 unused) for US + 1 full sheet (4) for GB
  assert.equal(partPlan.totalStickers, 10);
  assert.equal(partPlan.unusedContainerSlots, 2);

  const usGroup = partPlan.groups.find((g) => g.country === "US");
  const gbGroup = partPlan.groups.find((g) => g.country === "GB");
  assert.ok(usGroup && gbGroup);
  assert.equal(usGroup.meetsMinOrder, true);
  assert.equal(gbGroup.meetsMinOrder, false); // 4 < minStickersPerOrder (6)
  for (const c of usGroup.containers) {
    const ids = c.slots.filter((s) => s.status === "occupied").map((s) => s.sticker.rowId);
    assert.ok(ids.every((id) => id.startsWith("row_us_")));
  }
  for (const c of gbGroup.containers) {
    const ids = c.slots.filter((s) => s.status === "occupied").map((s) => s.sticker.rowId);
    assert.ok(ids.every((id) => id === "row_gb_1"));
  }

  // Conflicting explicit deliveryGroupId across different addresses is rejected.
  const conflictPlan = stickers.planTicketStickerOrder({
    orderId: "ord_stk_conflict",
    vendor,
    selection: sheetSelection(),
    deliveryMode: "participant",
    items: [
      syntheticStickerItem({ rowId: "r1", deliveryGroupId: "grp_mix", destination: ADDR_AUSTIN }),
      syntheticStickerItem({ rowId: "r2", deliveryGroupId: "grp_mix", destination: ADDR_LONDON }),
    ],
  });
  assert.equal(conflictPlan.ok, false);
  assert.match(conflictPlan.errors[0], /different delivery destinations/i);

  // PII-safe log projection strips names, street addresses, and postal codes.
  const log = JSON.stringify(stickers.sanitizeTicketStickerPlanForLog(partPlan));
  assert.doesNotMatch(log, /Priya Patel/);
  assert.doesNotMatch(log, /250 Congress Ave/);
  assert.doesNotMatch(log, /78701/);
  assert.doesNotMatch(log, /EC1R 0DP/);
});

test("preflight rejects unsupported combinations, holo finish, bad cut-lines/bleed/safe-area/text/DPI, unsupported white-ink/back-print, and unmet order/per-design minimums", () => {
  const vendor = syntheticVerifiedStickerVendor();

  // 1. Unknown/missing vendor spec.
  const noVendor = stickers.runTicketStickerPreflight({
    vendor: null,
    selection: sheetSelection(),
    items: [syntheticStickerItem({ quantity: 6 })],
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(noVendor.ok, false);
  assert.ok(noVendor.issues.some((i) => i.code === "unknown_vendor_spec"));

  // 2. Unverified combination & screen-only "holo" finish.
  const unverifiedCombo = stickers.runTicketStickerPreflight({
    vendor,
    selection: sheetSelection({ material: "clear_vinyl", finish: "holo" }),
    items: [syntheticStickerItem({ quantity: 6 })],
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(unverifiedCombo.ok, false);
  assert.ok(unverifiedCombo.issues.some((i) => i.code === "unsupported_finish"));
  assert.ok(unverifiedCombo.issues.some((i) => i.code === "unsupported_option_combination"));

  // 3. Unsupported roll unwind direction.
  const badUnwind = stickers.runTicketStickerPreflight({
    vendor,
    selection: rollSelection({ unwindDirection: "left" }),
    items: [syntheticStickerItem({ quantity: 25 })],
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(badUnwind.ok, false);
  assert.ok(badUnwind.issues.some((i) => i.code === "unsupported_roll_unwind_direction"));

  // 4. Artwork bleed, safe-area, resolution, legibility, corner radius, contour complexity, white ink, and back print failures.
  const badArt = stickers.runTicketStickerPreflight({
    vendor,
    selection: sheetSelection(),
    items: [
      syntheticStickerItem({
        rowId: "row_bad_spec",
        quantity: 6,
        bleedIn: 0.05,
        safeAreaIn: 0.05,
        effectiveDpi: 150,
        minTextSizePt: 4.5,
        contourType: "custom_die_cut",
        cornerRadiusIn: 0.01,
        contourPointCount: 120,
        requiresWhiteInk: true,
        backPrintRequested: true,
      }),
    ],
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(badArt.ok, false);
  const artCodes = new Set(badArt.issues.map((i) => i.code));
  assert.ok(artCodes.has("insufficient_bleed"));
  assert.ok(artCodes.has("insufficient_safe_area"));
  assert.ok(artCodes.has("insufficient_resolution"));
  assert.ok(artCodes.has("illegible_text_size"));
  assert.ok(artCodes.has("invalid_contour_corner_radius"));
  assert.ok(artCodes.has("contour_complexity_exceeded"));
  assert.ok(artCodes.has("unsupported_white_ink"));
  assert.ok(artCodes.has("unsupported_back_print"));

  // 5. Custom die-cut rejected when vendor forbids custom contours.
  const rectOnlyVendor = syntheticVerifiedStickerVendor({
    cutLine: { ...vendor.cutLine, supportsCustomContour: false },
  });
  const noCustomContour = stickers.runTicketStickerPreflight({
    vendor: rectOnlyVendor,
    selection: sheetSelection(),
    items: [syntheticStickerItem({ quantity: 6, contourType: "custom_die_cut", contourPointCount: 12 })],
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(noCustomContour.ok, false);
  assert.ok(noCustomContour.issues.some((i) => i.code === "unsupported_custom_contour"));

  // 6. Multi-design batch rejected on single-design-only SKU (die_cut_individual gloss option).
  const singleDesignOnlyFail = stickers.runTicketStickerPreflight({
    vendor,
    selection: {
      format: "die_cut_individual",
      sizeIn: { widthIn: 5.5, heightIn: 2 },
      material: "vinyl",
      adhesive: "removable",
      finish: "gloss",
    },
    items: [
      syntheticStickerItem({ rowId: "r1", quantity: 5, personalization: { attendeeName: "Ada" } }),
      syntheticStickerItem({ rowId: "r2", quantity: 5, personalization: { attendeeName: "Grace" } }),
    ],
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(singleDesignOnlyFail.ok, false);
  assert.ok(singleDesignOnlyFail.issues.some((i) => i.code === "unsupported_multi_design_batch"));

  // 7. Order minimum & per-design minimum rejections.
  const belowMins = stickers.runTicketStickerPreflight({
    vendor,
    selection: sheetSelection(), // minStickersPerOrder=6, minStickersPerDesign=2
    items: [
      syntheticStickerItem({ rowId: "r1", quantity: 4, personalization: { attendeeName: "Ada" } }),
      syntheticStickerItem({ rowId: "r2", quantity: 1, personalization: { attendeeName: "Grace" } }),
    ],
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(belowMins.ok, false);
  assert.ok(belowMins.issues.some((i) => i.code === "below_minimum_order_quantity"));
  assert.ok(belowMins.issues.some((i) => i.code === "below_minimum_per_design_quantity"));

  // 8. Vendor claiming impossible sheet yield (> physical max fit) rejected by sheet layout check.
  const impossibleSheetVendor = syntheticVerifiedStickerVendor({
    verifiedCombinations: [
      { ...vendor.verifiedCombinations[0], unitsPerContainer: 40 }, // 40 x 5.5x2 cannot fit on 8.5x11
    ],
  });
  const badSheetLayout = stickers.runTicketStickerPreflight({
    vendor: impossibleSheetVendor,
    selection: sheetSelection(),
    items: [syntheticStickerItem({ quantity: 6 })],
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(badSheetLayout.ok, false);
  assert.ok(badSheetLayout.issues.some((i) => i.code === "invalid_sheet_layout"));

  // 9. Unsupported destination country rejected.
  const usOnlyVendor = syntheticVerifiedStickerVendor({ supportedCountries: ["US"] });
  const badCountry = stickers.runTicketStickerPreflight({
    vendor: usOnlyVendor,
    selection: sheetSelection(),
    items: [syntheticStickerItem({ quantity: 6, destination: ADDR_LONDON })],
    deliveryMode: "participant",
  });
  assert.equal(badCountry.ok, false);
  assert.ok(badCountry.issues.some((i) => i.code === "unsupported_destination_country"));

  // 10. Valid batch passes preflight cleanly.
  const valid = stickers.runTicketStickerPreflight({
    vendor,
    selection: sheetSelection(),
    items: [
      syntheticStickerItem({ rowId: "r1", quantity: 4, personalization: { attendeeName: "Ada" } }),
      syntheticStickerItem({ rowId: "r2", quantity: 2, personalization: { attendeeName: "Grace" } }),
    ],
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.checkedGroups, 1);
  assert.equal(valid.checkedDesigns, 2);
  assert.equal(valid.checkedStickers, 6);
});

test("like-for-like savings comparator verifies all-in paper-vs-sticker savings and rejects missing, stale, mismatched, incomplete, or more-expensive quotes", () => {
  const { paperQuote, stickerQuote } = syntheticQuotes();

  // 1. Valid verified saving.
  const verified = stickers.comparePaperTicketVsStickerQuotes({ paperQuote, stickerQuote, nowMs: NOW_MS });
  assert.equal(verified.status, "verified_saving");
  assert.equal(verified.hasVerifiedSaving, true);
  assert.equal(verified.paperTotalMinor, 11200);
  assert.equal(verified.stickerTotalMinor, 6500);
  assert.equal(verified.deltaMinor, 4700);
  assert.equal(verified.savingsMinor, 4700);
  assert.equal(verified.savingsPerStickerMinor, 235);
  assert.ok(verified.displaySavingBadge && verified.displaySavingBadge.includes("$47.00"));
  assert.match(verified.productDifferenceNote, /16pt matte cardstock/);
  assert.match(verified.productDifferenceNote, /4mil matte vinyl/);
  assert.deepEqual(verified.comparisonGaps, []);

  // 2. Missing quote never reports savings.
  const missing = stickers.comparePaperTicketVsStickerQuotes({ paperQuote, stickerQuote: null, nowMs: NOW_MS });
  assert.equal(missing.status, "missing_quote");
  assert.equal(missing.hasVerifiedSaving, false);
  assert.equal(missing.savingsMinor, 0);
  assert.equal(missing.displaySavingBadge, null);

  // 3. Stale/expired quote never reports savings.
  const stale = stickers.comparePaperTicketVsStickerQuotes({
    paperQuote,
    stickerQuote: { ...stickerQuote, expiresAtMs: NOW_MS - 1 },
    nowMs: NOW_MS,
  });
  assert.equal(stale.status, "stale_quote");
  assert.equal(stale.hasVerifiedSaving, false);
  assert.equal(stale.savingsMinor, 0);
  assert.equal(stale.displaySavingBadge, null);

  // 4. More expensive or equal sticker quote never reports savings.
  const moreExpensive = stickers.comparePaperTicketVsStickerQuotes({
    paperQuote,
    stickerQuote: {
      ...stickerQuote,
      costs: { ...stickerQuote.costs, setupAndFinishingMinor: 6000 }, // total 11900 > 11200
    },
    nowMs: NOW_MS,
  });
  assert.equal(moreExpensive.status, "no_saving");
  assert.equal(moreExpensive.hasVerifiedSaving, false);
  assert.equal(moreExpensive.deltaMinor, -700);
  assert.equal(moreExpensive.savingsMinor, 0);
  assert.equal(moreExpensive.displaySavingBadge, null);

  // 5. Mismatched design count, dimensions, destination, delivery service, and ticket count all disclosed & blocked.
  const mismatched = stickers.comparePaperTicketVsStickerQuotes({
    paperQuote,
    stickerQuote: {
      ...stickerQuote,
      ticketCount: 50,
      distinctDesignCount: 1,
      dimensionsIn: { widthIn: 2, heightIn: 2 },
      destinationCountry: "GB",
      destinationPostalCode: "EC1R 0DP",
      deliveryService: "economy",
    },
    nowMs: NOW_MS,
  });
  assert.equal(mismatched.status, "mismatched_comparison");
  assert.equal(mismatched.hasVerifiedSaving, false);
  assert.equal(mismatched.savingsMinor, 0);
  assert.equal(mismatched.displaySavingBadge, null);
  const gapCodes = new Set(mismatched.comparisonGaps.map((g) => g.code));
  assert.ok(gapCodes.has("ticket_count_mismatch"));
  assert.ok(gapCodes.has("design_count_mismatch"));
  assert.ok(gapCodes.has("dimensions_mismatch"));
  assert.ok(gapCodes.has("destination_country_mismatch"));
  assert.ok(gapCodes.has("destination_postal_mismatch"));
  assert.ok(gapCodes.has("delivery_service_mismatch"));

  // 6. Unknown taxes or fees block verified saving and keep all-in totals null.
  const incomplete = stickers.comparePaperTicketVsStickerQuotes({
    paperQuote,
    stickerQuote: {
      ...stickerQuote,
      costs: { ...stickerQuote.costs, taxesMinor: null, feesMinor: null },
    },
    nowMs: NOW_MS,
  });
  assert.equal(incomplete.status, "incomplete_costs");
  assert.equal(incomplete.hasVerifiedSaving, false);
  assert.equal(incomplete.paperTotalMinor, null);
  assert.equal(incomplete.stickerTotalMinor, null);
  assert.equal(incomplete.stickerKnownSubtotalMinor, 5850);
  assert.equal(incomplete.savingsMinor, 0);
  assert.equal(incomplete.displaySavingBadge, null);
  assert.ok(incomplete.comparisonGaps.some((g) => g.code === "unknown_taxes"));
  assert.ok(incomplete.comparisonGaps.some((g) => g.code === "unknown_fees"));

  // 7. Invalid quote (swapped productKind or negative cost) rejected as invalid_quote.
  const swapped = stickers.comparePaperTicketVsStickerQuotes({
    paperQuote: stickerQuote,
    stickerQuote: paperQuote,
    nowMs: NOW_MS,
  });
  assert.equal(swapped.status, "invalid_quote");
  assert.equal(swapped.hasVerifiedSaving, false);
});

test("end-to-end fulfillment submission binds quote fingerprint, stays idempotent on retry, and catches tampered containers", () => {
  const vendor = syntheticVerifiedStickerVendor();
  const selection = sheetSelection();
  const items = [
    syntheticStickerItem({ rowId: "row_1", quantity: 12, personalization: { attendeeName: "Priya", seat: "A1" } }),
    syntheticStickerItem({ rowId: "row_2", quantity: 8, personalization: { attendeeName: "Liam", seat: "B2" } }),
  ];

  const fp = stickers.buildTicketStickerSelectionFingerprint({
    vendorId: vendor.vendorId,
    selection,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items,
  });
  const { paperQuote, stickerQuote } = syntheticQuotes({
    paper: { selectionFingerprint: fp },
    sticker: { selectionFingerprint: fp },
  });
  const savings = stickers.comparePaperTicketVsStickerQuotes({
    paperQuote,
    stickerQuote,
    expectedSelectionFingerprint: fp,
    nowMs: NOW_MS,
  });
  assert.equal(savings.status, "verified_saving");

  const first = stickers.prepareTicketStickerFulfillmentSubmission({
    orderId: "ord_stk_verified_20",
    supportStatus: "verified",
    vendor,
    selection,
    items,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(first.ok, true);
  assert.equal(first.request.productKind, "ticket_sticker");
  assert.equal(first.request.sku, "SYNTH-STK-SHEET-55X2-VINYL-MATTE");
  assert.equal(first.request.totalStickers, 20);
  assert.equal(first.request.distinctDesignCount, 2);
  assert.equal(first.request.sheetCount, 5); // ceil(20/4) = 5 sheets
  assert.equal(first.request.rollCount, 0);
  assert.equal(first.request.unusedContainerSlots, 0); // 5 * 4 - 20 = 0 spare positions

  // Identical retry produces exact same idempotencyKey and container-to-order mapping.
  const retry = stickers.prepareTicketStickerFulfillmentSubmission({
    orderId: "ord_stk_verified_20",
    supportStatus: "verified",
    vendor,
    selection,
    items,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(retry.ok, true);
  assert.equal(retry.request.idempotencyKey, first.request.idempotencyKey);
  assert.deepEqual(retry.request.containerToOrderMap, first.request.containerToOrderMap);

  // Changing destination or design count invalidates quote binding before supplier submission.
  const changedDest = stickers.prepareTicketStickerFulfillmentSubmission({
    orderId: "ord_stk_verified_20",
    supportStatus: "verified",
    vendor,
    selection,
    items,
    deliveryMode: "shared",
    sharedAddress: ADDR_AUSTIN,
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(changedDest.ok, false);
  assert.equal(changedDest.stage, "quote_binding");

  // Unbound quote comparison (missing selectionFingerprint) is rejected at quote_binding.
  const unboundRaw = syntheticQuotes();
  const unboundSavings = stickers.comparePaperTicketVsStickerQuotes({
    paperQuote: unboundRaw.paperQuote,
    stickerQuote: unboundRaw.stickerQuote,
    nowMs: NOW_MS,
  });
  const unboundSubmit = stickers.prepareTicketStickerFulfillmentSubmission({
    orderId: "ord_stk_verified_20",
    supportStatus: "verified",
    vendor,
    selection,
    items,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    savingsComparison: unboundSavings,
    nowMs: NOW_MS,
  });
  assert.equal(unboundSubmit.ok, false);
  assert.equal(unboundSubmit.stage, "quote_binding");

  // Integrity check catches tampered unused slot containing an unintended duplicate sticker.
  const partialPlan = stickers.planTicketStickerOrder({
    orderId: "ord_stk_partial_tamper",
    vendor,
    selection,
    items: [syntheticStickerItem({ rowId: "row_1", quantity: 6 })],
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  const tamperedPlan = structuredClone(partialPlan);
  const dupSticker = structuredClone(tamperedPlan.containers[0].slots[0].sticker);
  tamperedPlan.containers[1].slots[3] = { status: "occupied", slotIndex: 3, sticker: dupSticker };
  const integrityCheck = stickers.verifyStickerBatchIntegrity(tamperedPlan, [syntheticStickerItem({ rowId: "row_1", quantity: 6 })]);
  assert.equal(integrityCheck.ok, false);
  assert.ok(integrityCheck.errors.some((e) => /duplicate/i.test(e)));
});

test("hardening: roll unwind affects idempotency keys, explicit group IDs never collide, maxQuoteAgeMs caps expiry, and sheetCount binds quotes", () => {
  const vendor = syntheticVerifiedStickerVendor();

  // 1. Changing roll unwindDirection ("top" -> "right") changes container contentHash, groupIdempotencyKey, and orderIdempotencyKey.
  const rollItems = [syntheticStickerItem({ rowId: "r1", quantity: 25 })];
  const topRoll = stickers.planTicketStickerOrder({
    orderId: "ord_unwind",
    vendor,
    selection: rollSelection({ unwindDirection: "top" }),
    items: rollItems,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  const rightRoll = stickers.planTicketStickerOrder({
    orderId: "ord_unwind",
    vendor,
    selection: rollSelection({ unwindDirection: "right" }),
    items: rollItems,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(topRoll.ok, true);
  assert.equal(rightRoll.ok, true);
  assert.notEqual(topRoll.orderIdempotencyKey, rightRoll.orderIdempotencyKey);
  assert.notEqual(topRoll.groups[0].groupIdempotencyKey, rightRoll.groups[0].groupIdempotencyKey);
  assert.notEqual(topRoll.containers[0].contentHash, rightRoll.containers[0].contentHash);

  // 2. Explicit deliveryGroupId "grp_dest_1" does not collide with auto-generated IDs in participant mode.
  const collisionItems = [
    syntheticStickerItem({ rowId: "auto_us", quantity: 6, destination: ADDR_AUSTIN }),
    syntheticStickerItem({ rowId: "explicit_gb", quantity: 6, deliveryGroupId: "grp_dest_1", destination: ADDR_LONDON }),
  ];
  const collisionPlan = stickers.planTicketStickerOrder({
    orderId: "ord_stk_no_collide",
    vendor,
    selection: sheetSelection(),
    items: collisionItems,
    deliveryMode: "participant",
  });
  assert.equal(collisionPlan.ok, true);
  const gIds = collisionPlan.groups.map((g) => g.deliveryGroupId);
  assert.equal(new Set(gIds).size, 2);
  assert.ok(gIds.includes("grp_dest_1"));
  assert.ok(gIds.includes("grp_dest_2"));
  assert.equal(stickers.verifyStickerBatchIntegrity(collisionPlan, collisionItems).ok, true);

  // 3. maxQuoteAgeMs caps comparison.expiresAtMs so cached comparisons expire on schedule.
  const { paperQuote, stickerQuote } = syntheticQuotes();
  const capped = stickers.comparePaperTicketVsStickerQuotes({
    paperQuote,
    stickerQuote,
    nowMs: NOW_MS,
    maxQuoteAgeMs: 120_000, // quotedAtMs = NOW_MS - 60_000 -> effective expiry = NOW_MS + 60_000
  });
  assert.equal(capped.status, "verified_saving");
  assert.equal(capped.expiresAtMs, NOW_MS + 60_000);
  const expiredAfterAge = stickers.evaluateTicketStickerAvailability({
    supportStatus: "verified",
    vendor,
    savingsComparison: capped,
    nowMs: NOW_MS + 61_000,
  });
  assert.equal(expiredAfterAge.enabled, false);
  assert.ok(expiredAfterAge.reasons.includes("savings_comparison_stale"));

  // 4. Mismatched quoted sheetCount (4 vs planned 5) is blocked at quote_binding even if fingerprint matches.
  const items = [
    syntheticStickerItem({ rowId: "row_1", quantity: 12, personalization: { attendeeName: "Priya", seat: "A1" } }),
    syntheticStickerItem({ rowId: "row_2", quantity: 8, personalization: { attendeeName: "Liam", seat: "B2" } }),
  ];
  const fp = stickers.buildTicketStickerSelectionFingerprint({
    vendorId: vendor.vendorId,
    selection: sheetSelection(),
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items,
  });
  const wrongSheets = syntheticQuotes({
    paper: { selectionFingerprint: fp },
    sticker: { selectionFingerprint: fp, sheetCount: 4 }, // 20 stickers / 4 per sheet = 5 sheets!
  });
  const wrongSheetSavings = stickers.comparePaperTicketVsStickerQuotes({
    paperQuote: wrongSheets.paperQuote,
    stickerQuote: wrongSheets.stickerQuote,
    expectedSelectionFingerprint: fp,
    nowMs: NOW_MS,
  });
  const blocked = stickers.prepareTicketStickerFulfillmentSubmission({
    orderId: "ord_stk_wrong_sheet_count",
    supportStatus: "verified",
    vendor,
    selection: sheetSelection(),
    items,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    savingsComparison: wrongSheetSavings,
    nowMs: NOW_MS,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.stage, "quote_binding");
});
