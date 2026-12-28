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

function syntheticStickerItem(overrides = {}) {
  return {
    rowId: "row_1",
    stubId: "stub_gala_1",
    artworkHash: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    quantity: 10,
    personalization: { attendeeName: "Ada Lovelace", seat: "A1" },
    trimIn: { widthIn: 5.5, heightIn: 2 },
    bleedIn: 0.125,
    safeAreaIn: 0.125,
    effectiveDpi: 300,
    destination: ADDR_AUSTIN,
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

test("defaults to unverified vendor support and fails closed on availability and fulfillment submission", () => {
  assert.equal(stickers.VENDOR_SUPPORT_STATUS, "unverified");
  assert.deepEqual(stickers.VERIFIED_STICKER_VENDORS, []);
  assert.equal(stickers.isTicketStickerOrderingEnabled(), false);

  const defaultGate = stickers.evaluateTicketStickerAvailability();
  assert.equal(defaultGate.enabled, false);
  assert.equal(defaultGate.status, "unverified");
  assert.ok(defaultGate.reasons.includes("global_support_unverified"));
  assert.ok(defaultGate.reasons.includes("missing_vendor_spec"));
  assert.ok(defaultGate.reasons.includes("missing_savings_comparison"));

  const vendor = syntheticVerifiedVendor();
  const { paperQuote, stickerQuote } = syntheticQuotes();
  const savings = stickers.comparePaperVsStickerQuotes({ paperQuote, stickerQuote, nowMs: NOW_MS });
  assert.equal(savings.status, "verified_saving");

  // Even with verified test fixtures, default global VENDOR_SUPPORT_STATUS keeps ordering disabled.
  assert.equal(
    stickers.isTicketStickerOrderingEnabled({ vendor, format: "sheet", savingsComparison: savings, nowMs: NOW_MS }),
    false,
  );

  // Unverified vendor, missing sample, invalid date, unsupported format, and expired comparison each fail closed.
  const unverifiedVendorGate = stickers.evaluateTicketStickerAvailability({
    supportStatus: "verified",
    vendor: syntheticVerifiedVendor({ status: "unverified" }),
    format: "sheet",
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(unverifiedVendorGate.enabled, false);
  assert.ok(unverifiedVendorGate.reasons.includes("vendor_not_verified"));

  const noSampleGate = stickers.evaluateTicketStickerAvailability({
    supportStatus: "verified",
    vendor: syntheticVerifiedVendor({ sampleAccepted: false }),
    format: "sheet",
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(noSampleGate.enabled, false);
  assert.ok(noSampleGate.reasons.includes("missing_supplier_sample_evidence"));

  const badDateGate = stickers.evaluateTicketStickerAvailability({
    supportStatus: "verified",
    vendor: syntheticVerifiedVendor({ researchedAt: "2026-02-31" }),
    format: "sheet",
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(badDateGate.enabled, false);
  assert.ok(badDateGate.reasons.includes("invalid_vendor_spec"));

  const unsupportedFmtGate = stickers.evaluateTicketStickerAvailability({
    supportStatus: "verified",
    vendor: syntheticVerifiedVendor({ supportedFormats: ["die-cut"] }),
    format: "roll",
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(unsupportedFmtGate.enabled, false);
  assert.ok(unsupportedFmtGate.reasons.includes("format_not_supported"));

  const expiredGate = stickers.evaluateTicketStickerAvailability({
    supportStatus: "verified",
    vendor,
    format: "sheet",
    savingsComparison: savings,
    nowMs: NOW_MS + 30 * 60_000,
  });
  assert.equal(expiredGate.enabled, false);
  assert.ok(expiredGate.reasons.includes("savings_comparison_stale"));

  // Only when rollout status, dated verified vendor + sample, format, and unexpired verified saving all hold does gate open.
  const openGate = stickers.evaluateTicketStickerAvailability({
    supportStatus: "verified",
    vendor,
    format: "sheet",
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(openGate.enabled, true);
  assert.equal(openGate.sku, "SYNTH-STK-SHEET-12X18");
  assert.equal(openGate.disclosure, stickers.STICKER_PRODUCT_DISCLOSURE);
  assert.equal(openGate.savingsMinor, savings.savingsMinor);

  // Submission fails closed when default global status is unverified.
  const blockedSubmit = stickers.prepareTicketStickerFulfillmentSubmission({
    orderId: "ord_stk_blocked",
    vendor,
    format: "sheet",
    items: [syntheticStickerItem({ quantity: 10 })],
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(blockedSubmit.ok, false);
  assert.equal(blockedSubmit.stage, "availability");

  // Unverified UI estimator marks itself verified: false and distinguishes stickers from sheets/rolls/die-cut units.
  const estDie = stickers.estimateUnverifiedStickerUnits({ format: "die-cut", stickerCount: 12 });
  const estSheet = stickers.estimateUnverifiedStickerUnits({ format: "sheet", stickerCount: 12 });
  const estRoll = stickers.estimateUnverifiedStickerUnits({ format: "roll", stickerCount: 12 });
  assert.equal(estDie.verified, false);
  assert.equal(estDie.estimatedUnits, 12);
  assert.equal(estSheet.unitKind, "sheet");
  assert.equal(estSheet.estimatedUnits, 2);
  assert.equal(estRoll.unitKind, "roll");
  assert.equal(estRoll.estimatedUnits, 1);
});

test("supports die-cut, sheet, and roll sticker formats, distinguishes sticker vs unit counts, and preserves exact copies with unused slots null", () => {
  const vendor = syntheticVerifiedVendor();
  const items = [
    syntheticStickerItem({
      rowId: "row_1",
      stubId: "stub_gala",
      quantity: 19,
      personalization: { attendeeName: "Alex Rivera", seat: "Sec 101 Row A" },
    }),
    syntheticStickerItem({
      rowId: "row_2",
      stubId: "stub_gala",
      quantity: 10,
      personalization: { attendeeName: "Samira Chen", seat: "Floor 4", extra: "VIP" },
    }),
  ];

  // 1. Sheet format: 12x18 sheet fits 15 stickers/sheet rotated (90 deg) -> 29 stickers = 2 sheets (30 slots, 1 unused).
  const sheetPlan = stickers.planTicketStickerOrder({
    orderId: "ord_sheet_29",
    vendor,
    format: "sheet",
    items,
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(sheetPlan.ok, true);
  assert.equal(sheetPlan.unitKind, "sheet");
  assert.equal(sheetPlan.totalStickers, 29);
  assert.equal(sheetPlan.unitCount, 2);
  assert.equal(sheetPlan.sheetCount, 2);
  assert.equal(sheetPlan.rollCount, 0);
  assert.equal(sheetPlan.dieCutCount, 0);
  assert.equal(sheetPlan.stickersPerSheet, 15);
  assert.equal(sheetPlan.occupiedSlots, 29);
  assert.equal(sheetPlan.unusedSlots, 1);
  assert.equal(sheetPlan.units[1].slots[14].status, "unused");
  assert.equal(sheetPlan.units[1].slots[14].sticker, null);
  assert.equal(stickers.verifyStickerPlanIntegrity(sheetPlan, items).ok, true);

  // 2. Roll format: 25 stickers/roll -> 29 stickers = 2 rolls (50 slots, 21 unused).
  const rollPlan = stickers.planTicketStickerOrder({
    orderId: "ord_roll_29",
    vendor,
    format: "roll",
    items,
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    rollUnwindDirection: "bottom-first",
  });
  assert.equal(rollPlan.ok, true);
  assert.equal(rollPlan.unitKind, "roll");
  assert.equal(rollPlan.totalStickers, 29);
  assert.equal(rollPlan.unitCount, 2);
  assert.equal(rollPlan.rollCount, 2);
  assert.equal(rollPlan.sheetCount, 0);
  assert.equal(rollPlan.dieCutCount, 0);
  assert.equal(rollPlan.stickersPerRoll, 25);
  assert.equal(rollPlan.occupiedSlots, 29);
  assert.equal(rollPlan.unusedSlots, 21);
  assert.equal(rollPlan.units[0].rollUnwindDirection, "bottom-first");
  assert.equal(rollPlan.units[1].slots[4].status, "unused");
  assert.equal(rollPlan.units[1].slots[4].sticker, null);
  assert.equal(stickers.verifyStickerPlanIntegrity(rollPlan, items).ok, true);

  // 3. Die-cut format: 29 stickers = 29 individual die-cut units, 0 unused slots.
  const diePlan = stickers.planTicketStickerOrder({
    orderId: "ord_die_29",
    vendor,
    format: "die-cut",
    items,
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(diePlan.ok, true);
  assert.equal(diePlan.unitKind, "individual");
  assert.equal(diePlan.totalStickers, 29);
  assert.equal(diePlan.unitCount, 29);
  assert.equal(diePlan.dieCutCount, 29);
  assert.equal(diePlan.sheetCount, 0);
  assert.equal(diePlan.rollCount, 0);
  assert.equal(diePlan.unusedSlots, 0);
  assert.equal(stickers.verifyStickerPlanIntegrity(diePlan, items).ok, true);

  // 4. Integrity check catches tampered duplicate sticker in an unused slot.
  const tampered = structuredClone(sheetPlan);
  tampered.units[1].slots[14] = {
    ...tampered.units[1].slots[14],
    status: "occupied",
    sticker: structuredClone(tampered.units[0].slots[0].sticker),
  };
  const dupCheck = stickers.verifyStickerPlanIntegrity(tampered, items);
  assert.equal(dupCheck.ok, false);
  assert.ok(dupCheck.errors.some((e) => /duplicate/i.test(e)));

  // 5. PII-safe log sanitization strips attendee names, seats, streets, and postal codes.
  const log = JSON.stringify(stickers.sanitizeTicketStickerPlanForLog(sheetPlan));
  assert.doesNotMatch(log, /Alex Rivera/);
  assert.doesNotMatch(log, /Samira Chen/);
  assert.doesNotMatch(log, /100 Market St/);
  assert.doesNotMatch(log, /94105/);
});

test("enforces per-design minimums, multi-design support, and personalization support in preflight", () => {
  // 1. Shared base design (personalizationCountsAsSeparateDesign: false): 3 + 2 = 5 >= minStickersPerDesign(5) passes; 2 + 2 = 4 fails.
  const varDataVendor = syntheticVerifiedVendor({
    minStickersPerDesign: 5,
    personalizationSupported: true,
    personalizationCountsAsSeparateDesign: false,
    dieCutSpec: { ...syntheticVerifiedVendor().dieCutSpec, minStickersPerOrder: 1 },
  });
  const sharedDesignPass = stickers.runTicketStickerPreflight({
    vendor: varDataVendor,
    format: "die-cut",
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items: [
      syntheticStickerItem({ rowId: "r1", stubId: "stub_a", quantity: 3, personalization: { attendeeName: "A" } }),
      syntheticStickerItem({ rowId: "r2", stubId: "stub_a", quantity: 2, personalization: { attendeeName: "B" } }),
    ],
  });
  assert.equal(sharedDesignPass.ok, true);

  const sharedDesignFail = stickers.runTicketStickerPreflight({
    vendor: varDataVendor,
    format: "die-cut",
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items: [
      syntheticStickerItem({ rowId: "r1", stubId: "stub_a", quantity: 2, personalization: { attendeeName: "A" } }),
      syntheticStickerItem({ rowId: "r2", stubId: "stub_a", quantity: 2, personalization: { attendeeName: "B" } }),
    ],
  });
  assert.equal(sharedDesignFail.ok, false);
  assert.ok(sharedDesignFail.issues.some((i) => i.code === "below_minimum_per_design"));

  // 2. Static per-design vendor (personalizationCountsAsSeparateDesign: true): each unique attendee counts as a separate design!
  const separateDesignVendor = syntheticVerifiedVendor({
    minStickersPerDesign: 5,
    personalizationSupported: true,
    personalizationCountsAsSeparateDesign: true,
  });
  const separateFail = stickers.runTicketStickerPreflight({
    vendor: separateDesignVendor,
    format: "sheet",
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items: [
      syntheticStickerItem({ rowId: "r1", stubId: "stub_a", quantity: 6, personalization: { attendeeName: "A" } }),
      syntheticStickerItem({ rowId: "r2", stubId: "stub_a", quantity: 3, personalization: { attendeeName: "B" } }),
    ],
  });
  assert.equal(separateFail.ok, false);
  assert.ok(separateFail.issues.some((i) => i.code === "below_minimum_per_design"));

  // 3. multiDesignSupported: false rejects > 1 design.
  const singleDesignVendor = syntheticVerifiedVendor({ multiDesignSupported: false });
  const multiFail = stickers.runTicketStickerPreflight({
    vendor: singleDesignVendor,
    format: "sheet",
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items: [
      syntheticStickerItem({ rowId: "r1", stubId: "stub_1", quantity: 5 }),
      syntheticStickerItem({ rowId: "r2", stubId: "stub_2", quantity: 5 }),
    ],
  });
  assert.equal(multiFail.ok, false);
  assert.ok(multiFail.issues.some((i) => i.code === "multiple_designs_unsupported"));

  // 4. personalizationSupported: false rejects attendee personalization.
  const noPersVendor = syntheticVerifiedVendor({ personalizationSupported: false });
  const persFail = stickers.runTicketStickerPreflight({
    vendor: noPersVendor,
    format: "sheet",
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items: [syntheticStickerItem({ quantity: 5, personalization: { attendeeName: "Ada Lovelace", seat: "A1" } })],
  });
  assert.equal(persFail.ok, false);
  assert.ok(persFail.issues.some((i) => i.code === "personalization_unsupported"));

  // 5. Screen-only "holo" finish, bad bleed/DPI, invalid unwind, colliding roll gap, and below minimum rolls are rejected.
  const holoFail = stickers.runTicketStickerPreflight({
    vendor: syntheticVerifiedVendor(),
    format: "sheet",
    finish: "holo",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items: [syntheticStickerItem({ quantity: 10 })],
  });
  assert.equal(holoFail.ok, false);
  assert.ok(holoFail.issues.some((i) => i.code === "unsupported_finish"));

  const badRollGapVendor = syntheticVerifiedVendor({
    bleedIn: 0.125,
    rollSpec: { ...syntheticVerifiedVendor().rollSpec, gapIn: 0.1 },
  });
  const rollGapFail = stickers.runTicketStickerPreflight({
    vendor: badRollGapVendor,
    format: "roll",
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items: [syntheticStickerItem({ quantity: 10 })],
  });
  assert.equal(rollGapFail.ok, false);
  assert.ok(rollGapFail.issues.some((i) => i.code === "invalid_roll_gap"));

  const badUnwind = stickers.runTicketStickerPreflight({
    vendor: syntheticVerifiedVendor(),
    format: "roll",
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    rollUnwindDirection: "left-first",
    items: [syntheticStickerItem({ quantity: 10 })],
  });
  assert.equal(badUnwind.ok, false);
  assert.ok(badUnwind.issues.some((i) => i.code === "unsupported_unwind_direction"));

  const minRollVendor = syntheticVerifiedVendor({
    rollSpec: { ...syntheticVerifiedVendor().rollSpec, minRollsPerOrder: 3 },
  });
  const belowMinRoll = stickers.runTicketStickerPreflight({
    vendor: minRollVendor,
    format: "roll",
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items: [syntheticStickerItem({ quantity: 10 })],
  });
  assert.equal(belowMinRoll.ok, false);
  assert.ok(belowMinRoll.issues.some((i) => i.code === "below_minimum_order_units"));
});

test("enforces #67 delivery-group isolation and reserves explicit deliveryGroupIds before auto-allocating", () => {
  const vendor = syntheticVerifiedVendor();
  const items = [
    syntheticStickerItem({ rowId: "row_us", quantity: 6, destination: ADDR_AUSTIN }),
    syntheticStickerItem({ rowId: "row_gb", quantity: 5, deliveryGroupId: "grp_dest_1", destination: ADDR_LONDON }),
  ];

  const plan = stickers.planTicketStickerOrder({
    orderId: "ord_stk_groups",
    vendor,
    format: "sheet",
    finish: "matte",
    deliveryMode: "participant",
    items,
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.groups.length, 2);
  assert.equal(plan.sheetCount, 2);
  const groupIds = plan.groups.map((g) => g.deliveryGroupId);
  assert.equal(new Set(groupIds).size, 2);
  assert.ok(groupIds.includes("grp_dest_1"));
  assert.ok(groupIds.includes("grp_dest_2"));
  assert.equal(stickers.verifyStickerPlanIntegrity(plan, items).ok, true);

  // Conflicting explicit deliveryGroupId across different destinations is rejected.
  const conflict = stickers.runTicketStickerPreflight({
    vendor,
    format: "sheet",
    finish: "matte",
    deliveryMode: "participant",
    items: [
      syntheticStickerItem({ rowId: "r1", quantity: 5, deliveryGroupId: "grp_mixed", destination: ADDR_AUSTIN }),
      syntheticStickerItem({ rowId: "r2", quantity: 5, deliveryGroupId: "grp_mixed", destination: ADDR_LONDON }),
    ],
  });
  assert.equal(conflict.ok, false);
  assert.ok(conflict.issues.some((i) => i.code === "delivery_group_destination_conflict"));
});

test("6-line like-for-like comparison vs paper tickets verifies real savings and rejects stale, mismatched, incomplete, or costlier quotes", () => {
  const { paperQuote, stickerQuote } = syntheticQuotes();

  // 1. Valid 6-line verified saving.
  const verified = stickers.comparePaperVsStickerQuotes({ paperQuote, stickerQuote, nowMs: NOW_MS });
  assert.equal(verified.status, "verified_saving");
  assert.equal(verified.hasVerifiedSaving, true);
  assert.equal(verified.paperTotalMinor, 13400);
  assert.equal(verified.stickerTotalMinor, 7200);
  assert.equal(verified.deltaMinor, 6200);
  assert.equal(verified.savingsMinor, 6200);
  assert.ok(verified.displaySavingBadge && verified.displaySavingBadge.includes("$62.00"));
  assert.match(verified.productDifferenceNote, /vinyl/i);
  assert.equal(verified.disclosure, stickers.STICKER_PRODUCT_DISCLOSURE);

  // 2. maxQuoteAgeMs caps expiry and expires older quotes cleanly.
  const aged = stickers.comparePaperVsStickerQuotes({
    paperQuote,
    stickerQuote,
    nowMs: NOW_MS,
    maxQuoteAgeMs: 120_000, // quotedAtMs = NOW_MS - 60_000 -> capped at NOW_MS + 60_000
  });
  assert.equal(aged.status, "verified_saving");
  assert.equal(aged.expiresAtMs, NOW_MS + 60_000);

  const tooOld = stickers.comparePaperVsStickerQuotes({
    paperQuote,
    stickerQuote,
    nowMs: NOW_MS + 70_000,
    maxQuoteAgeMs: 120_000,
  });
  assert.equal(tooOld.status, "stale_quote");
  assert.equal(tooOld.hasVerifiedSaving, false);
  assert.equal(tooOld.savingsMinor, 0);

  // 3. Unknown taxes or fees block verified saving claims.
  const noTax = stickers.comparePaperVsStickerQuotes({
    paperQuote,
    stickerQuote: { ...stickerQuote, costs: { ...stickerQuote.costs, taxesMinor: null, feesMinor: null } },
    nowMs: NOW_MS,
  });
  assert.equal(noTax.status, "incomplete_costs");
  assert.equal(noTax.hasVerifiedSaving, false);
  assert.equal(noTax.stickerKnownSubtotalMinor, 6450);
  assert.ok(noTax.comparisonGaps.some((g) => g.code === "unknown_taxes"));
  assert.ok(noTax.comparisonGaps.some((g) => g.code === "unknown_fees"));

  // 4. Higher or equal sticker cost reports no_saving.
  const higher = stickers.comparePaperVsStickerQuotes({
    paperQuote,
    stickerQuote: { ...stickerQuote, costs: { ...stickerQuote.costs, printingMinor: 12000 } },
    nowMs: NOW_MS,
  });
  assert.equal(higher.status, "no_saving");
  assert.equal(higher.hasVerifiedSaving, false);
  assert.equal(higher.savingsMinor, 0);

  // 5. Mismatched dimensions, design count, postal code, finish, or delivery service fail as mismatched_comparison.
  const mismatched = stickers.comparePaperVsStickerQuotes({
    paperQuote,
    stickerQuote: {
      ...stickerQuote,
      trimIn: { widthIn: 2, heightIn: 3 },
      designCount: 3,
      destinationPostalCode: "78701",
      finish: "foil",
      deliveryService: "express",
    },
    nowMs: NOW_MS,
  });
  assert.equal(mismatched.status, "mismatched_comparison");
  const codes = new Set(mismatched.comparisonGaps.map((g) => g.code));
  assert.ok(codes.has("dimension_mismatch"));
  assert.ok(codes.has("design_count_mismatch"));
  assert.ok(codes.has("destination_postal_mismatch"));
  assert.ok(codes.has("finish_mismatch"));
  assert.ok(codes.has("delivery_service_mismatch"));

  // 6. Invalid trimIn on quote returns invalid_quote without throwing.
  const badTrim = stickers.comparePaperVsStickerQuotes({
    paperQuote,
    stickerQuote: { ...stickerQuote, trimIn: { widthIn: -2, heightIn: 3 } },
    nowMs: NOW_MS,
  });
  assert.equal(badTrim.status, "invalid_quote");
});

test("strict quote-to-submission binding enforces format, finish, layout options, sheet/roll counts, and deterministic idempotency", () => {
  const vendor = syntheticVerifiedVendor();
  const items = [
    syntheticStickerItem({ rowId: "row_1", quantity: 18, personalization: { attendeeName: "Priya", seat: "A1" } }),
    syntheticStickerItem({ rowId: "row_2", quantity: 12, personalization: { attendeeName: "Liam", seat: "B2" } }),
  ];

  // Fingerprints differ when finish, format, allowUniformRotation, or rollUnwindDirection change.
  const fpSheetMatte = stickers.buildTicketStickerSelectionFingerprint({
    vendorId: vendor.vendorId,
    sku: vendor.skuByFormat.sheet,
    format: "sheet",
    finish: "matte",
    allowUniformRotation: true,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items,
  });
  const fpSheetFoil = stickers.buildTicketStickerSelectionFingerprint({
    vendorId: vendor.vendorId,
    sku: vendor.skuByFormat.sheet,
    format: "sheet",
    finish: "foil",
    allowUniformRotation: true,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items,
  });
  const fpSheetNoRot = stickers.buildTicketStickerSelectionFingerprint({
    vendorId: vendor.vendorId,
    sku: vendor.skuByFormat.sheet,
    format: "sheet",
    finish: "matte",
    allowUniformRotation: false,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items,
  });
  const fpRollTop = stickers.buildTicketStickerSelectionFingerprint({
    vendorId: vendor.vendorId,
    sku: vendor.skuByFormat.roll,
    format: "roll",
    finish: "matte",
    rollUnwindDirection: "top-first",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items,
  });
  const fpRollBottom = stickers.buildTicketStickerSelectionFingerprint({
    vendorId: vendor.vendorId,
    sku: vendor.skuByFormat.roll,
    format: "roll",
    finish: "matte",
    rollUnwindDirection: "bottom-first",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items,
  });
  assert.equal(new Set([fpSheetMatte, fpSheetFoil, fpSheetNoRot, fpRollTop, fpRollBottom]).size, 5);

  const { paperQuote, stickerQuote } = syntheticQuotes({
    paper: { selectionFingerprint: fpSheetMatte },
    sticker: { selectionFingerprint: fpSheetMatte, stickerFormat: "sheet", sheetCount: 2, designCount: 1 },
  });
  const savings = stickers.comparePaperVsStickerQuotes({
    paperQuote,
    stickerQuote,
    expectedSelectionFingerprint: fpSheetMatte,
    nowMs: NOW_MS,
  });
  assert.equal(savings.status, "verified_saving");

  // 1. Valid submission succeeds deterministically.
  const first = stickers.prepareTicketStickerFulfillmentSubmission({
    orderId: "ord_stk_30",
    supportStatus: "verified",
    vendor,
    format: "sheet",
    items,
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(first.ok, true);
  assert.equal(first.request.productKind, "ticket_sticker");
  assert.equal(first.request.format, "sheet");
  assert.equal(first.request.totalStickers, 30);
  assert.equal(first.request.sheetCount, 2);
  assert.equal(first.request.rollCount, 0);
  assert.equal(first.request.dieCutCount, 0);
  assert.equal(first.request.unitToOrderMap.length, 2);

  const retry = stickers.prepareTicketStickerFulfillmentSubmission({
    orderId: "ord_stk_30",
    supportStatus: "verified",
    vendor,
    format: "sheet",
    items,
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(retry.ok, true);
  assert.equal(retry.request.idempotencyKey, first.request.idempotencyKey);
  assert.deepEqual(retry.request.unitToOrderMap, first.request.unitToOrderMap);

  // 2. Changing allowUniformRotation (2 sheets -> 3 sheets) or finish fails at quote_binding.
  const rotChanged = stickers.prepareTicketStickerFulfillmentSubmission({
    orderId: "ord_stk_30",
    supportStatus: "verified",
    vendor,
    format: "sheet",
    items,
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    allowUniformRotation: false,
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(rotChanged.ok, false);
  assert.equal(rotChanged.stage, "quote_binding");

  // 3. Matching fingerprint with wrong sheetCount fails at quote_binding.
  const wrongSheetQuotes = syntheticQuotes({
    paper: { selectionFingerprint: fpSheetMatte },
    sticker: { selectionFingerprint: fpSheetMatte, stickerFormat: "sheet", sheetCount: 3, designCount: 1 },
  });
  const wrongSheetSavings = stickers.comparePaperVsStickerQuotes({
    paperQuote: wrongSheetQuotes.paperQuote,
    stickerQuote: wrongSheetQuotes.stickerQuote,
    expectedSelectionFingerprint: fpSheetMatte,
    nowMs: NOW_MS,
  });
  const wrongSheetSubmit = stickers.prepareTicketStickerFulfillmentSubmission({
    orderId: "ord_stk_30",
    supportStatus: "verified",
    vendor,
    format: "sheet",
    items,
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    savingsComparison: wrongSheetSavings,
    nowMs: NOW_MS,
  });
  assert.equal(wrongSheetSubmit.ok, false);
  assert.equal(wrongSheetSubmit.stage, "quote_binding");

  // 4. Roll submission binds to rollCount & rollUnwindDirection.
  const rollQuotes = syntheticQuotes({
    paper: { selectionFingerprint: fpRollTop },
    sticker: { selectionFingerprint: fpRollTop, stickerFormat: "roll", sheetCount: null, rollCount: 2, designCount: 1 },
  });
  const rollSavings = stickers.comparePaperVsStickerQuotes({
    paperQuote: rollQuotes.paperQuote,
    stickerQuote: rollQuotes.stickerQuote,
    expectedSelectionFingerprint: fpRollTop,
    nowMs: NOW_MS,
  });
  const rollSubmitOk = stickers.prepareTicketStickerFulfillmentSubmission({
    orderId: "ord_stk_roll_30",
    supportStatus: "verified",
    vendor,
    format: "roll",
    items,
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    rollUnwindDirection: "top-first",
    savingsComparison: rollSavings,
    nowMs: NOW_MS,
  });
  assert.equal(rollSubmitOk.ok, true);
  assert.equal(rollSubmitOk.request.rollCount, 2);

  const rollUnwindMismatch = stickers.prepareTicketStickerFulfillmentSubmission({
    orderId: "ord_stk_roll_30",
    supportStatus: "verified",
    vendor,
    format: "roll",
    items,
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    rollUnwindDirection: "bottom-first",
    savingsComparison: rollSavings,
    nowMs: NOW_MS,
  });
  assert.equal(rollUnwindMismatch.ok, false);
  assert.equal(rollUnwindMismatch.stage, "quote_binding");

  // 5. Missing trimIn fails cleanly without throwing TypeError.
  const missingTrim = stickers.planTicketStickerOrder({
    orderId: "ord_missing_trim",
    vendor,
    format: "die-cut",
    items: [syntheticStickerItem({ trimIn: undefined })],
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(missingTrim.ok, false);
  assert.ok(missingTrim.errors.length > 0);
});

test("roll capacity rotates rectangular trims and preflight enforces roll limits", () => {
  const vendor = syntheticVerifiedVendor({
    rollSpec: { ...syntheticVerifiedVendor().rollSpec, maxRollsPerOrder: 2 },
  });
  const trimIn = { widthIn: 2, heightIn: 5 };
  const capacity = stickers.computeStickerRollCapacity(vendor, trimIn, { allowUniformRotation: true });
  assert.equal(capacity.fits, true);
  assert.equal(capacity.rotationDeg, 90);
  assert.equal(capacity.cellWidthIn, 5);
  assert.equal(capacity.cellHeightIn, 2);
  assert.equal(capacity.stickersPerRoll, 25);
  assert.equal(capacity.effectiveGapIn, 0.25);
  assert.equal(stickers.computeStickerRollCapacity(vendor, trimIn, { allowUniformRotation: false }).fits, false);

  const exact = stickers.computeStickerRollCapacity(vendor, { widthIn: 6, heightIn: 3 });
  assert.equal(exact.fits, true);
  assert.equal(exact.rotationDeg, 0);
  assert.equal(exact.cellWidthIn, 6);
  assert.equal(exact.cellHeightIn, 3);
  assert.equal(exact.stickersPerRoll, 25);
  assert.equal(stickers.computeStickerRollCapacity(vendor, { widthIn: 6.01, heightIn: 3.01 }).fits, false);

  const input = {
    orderId: "ord_roll_rotation",
    vendor,
    format: "roll",
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    allowUniformRotation: true,
  };
  for (const [quantity, rolls, spare] of [[25, 1, 0], [26, 2, 24], [50, 2, 0]]) {
    const items = [syntheticStickerItem({ quantity, trimIn })];
    const preflight = stickers.runTicketStickerPreflight({ ...input, items });
    assert.equal(preflight.ok, true);
    assert.equal(preflight.checkedStickers, quantity);
    assert.equal(preflight.checkedUnits, rolls);
    const plan = stickers.planTicketStickerOrder({ ...input, items });
    assert.equal(plan.ok, true);
    assert.equal(plan.totalStickers, quantity);
    assert.equal(plan.rollCount, rolls);
    assert.equal(plan.unitCount, rolls);
    assert.equal(plan.stickersPerRoll, 25);
    assert.equal(plan.occupiedSlots, quantity);
    assert.equal(plan.unusedSlots, spare);
    assert.equal(plan.units.at(-1).rotationDeg, 90);
    assert.equal(plan.units.flatMap((unit) => unit.slots).filter((slot) => slot.status === "occupied").length, quantity);
    assert.equal(plan.units.flatMap((unit) => unit.slots).filter((slot) => slot.status === "unused" && slot.sticker === null).length, spare);
    assert.equal(stickers.verifyStickerPlanIntegrity(plan, items).ok, true);
  }

  const noRotation = stickers.runTicketStickerPreflight({
    ...input, allowUniformRotation: false, items: [syntheticStickerItem({ quantity: 25, trimIn })],
  });
  assert.equal(noRotation.ok, false);
  assert.ok(noRotation.issues.some((issue) => issue.code === "ticket_exceeds_format_bounds"));

  const tooMany = stickers.runTicketStickerPreflight({
    ...input, items: [syntheticStickerItem({ quantity: 51, trimIn })],
  });
  assert.equal(tooMany.ok, false);
  assert.equal(tooMany.checkedStickers, 51);
  assert.equal(tooMany.checkedUnits, 3);
  assert.ok(tooMany.issues.some((issue) => issue.code === "exceeds_maximum_order_units" && issue.field === "unitCount"));

  const narrowGapVendor = syntheticVerifiedVendor({
    rollSpec: { ...vendor.rollSpec, gapIn: 0.24 },
  });
  const narrowGap = stickers.runTicketStickerPreflight({
    ...input, vendor: narrowGapVendor, items: [syntheticStickerItem({ quantity: 25, trimIn })],
  });
  assert.equal(narrowGap.ok, false);
  assert.ok(narrowGap.issues.some((issue) => issue.code === "invalid_roll_gap"));
});
