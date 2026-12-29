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

function syntheticTicket(overrides = {}) {
  return {
    rowId: "row_1",
    stubId: "stub_gala_1",
    artworkHash: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    quantity: 1,
    personalization: { attendeeName: "Ada Lovelace", seat: "A1" },
    trimIn: { widthIn: 5.5, heightIn: 2 },
    bleedIn: 0.125,
    safeAreaIn: 0.125,
    effectiveDpi: 300,
    duplexRequested: false,
    destination: ADDR_AUSTIN,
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

test("defaults to unverified vendor support and fails closed on ordering and fulfillment submission", () => {
  assert.equal(uncut.VENDOR_SUPPORT_STATUS, "unverified");
  assert.deepEqual(uncut.VERIFIED_UNCUT_SHEET_VENDORS, []);
  assert.equal(uncut.isUncutSheetOrderingEnabled(), false);

  const defaultGate = uncut.evaluateUncutSheetAvailability();
  assert.equal(defaultGate.enabled, false);
  assert.equal(defaultGate.status, "unverified");
  assert.ok(defaultGate.reasons.includes("global_support_unverified"));
  assert.ok(defaultGate.reasons.includes("missing_vendor_spec"));
  assert.ok(defaultGate.reasons.includes("missing_savings_comparison"));

  const vendor = syntheticVerifiedVendor();
  const { cutQuote, uncutQuote } = syntheticQuotes();
  const savings = uncut.compareCutVsUncutQuotes({ cutQuote, uncutQuote, nowMs: NOW_MS });
  assert.equal(savings.status, "verified_saving");

  // Even with a verified test vendor + verified saving, default global VENDOR_SUPPORT_STATUS stays fail-closed.
  assert.equal(
    uncut.isUncutSheetOrderingEnabled({ vendor, savingsComparison: savings, nowMs: NOW_MS }),
    false,
  );

  // Explicit verified rollout status + unverified vendor still blocks.
  const unverifiedVendorGate = uncut.evaluateUncutSheetAvailability({
    supportStatus: "verified",
    vendor: syntheticVerifiedVendor({ status: "unverified" }),
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(unverifiedVendorGate.enabled, false);
  assert.ok(unverifiedVendorGate.reasons.includes("vendor_not_verified"));

  // Missing supplier sample evidence blocks enablement.
  const noSampleGate = uncut.evaluateUncutSheetAvailability({
    supportStatus: "verified",
    vendor: syntheticVerifiedVendor({ sampleAccepted: false }),
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(noSampleGate.enabled, false);
  assert.ok(noSampleGate.reasons.includes("missing_supplier_sample_evidence"));

  // Missing dated research or invalid calendar date blocks enablement.
  const badDateGate = uncut.evaluateUncutSheetAvailability({
    supportStatus: "verified",
    vendor: syntheticVerifiedVendor({ researchedAt: "2026-02-31" }),
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(badDateGate.enabled, false);
  assert.ok(badDateGate.reasons.includes("invalid_vendor_spec"));

  // Verified vendor WITHOUT verified saving blocks enablement.
  const noSavingGate = uncut.evaluateUncutSheetAvailability({
    supportStatus: "verified",
    vendor,
    savingsComparison: null,
    nowMs: NOW_MS,
  });
  assert.equal(noSavingGate.enabled, false);
  assert.ok(noSavingGate.reasons.includes("missing_savings_comparison"));

  // Verified vendor + expired saving blocks enablement.
  const expiredGate = uncut.evaluateUncutSheetAvailability({
    supportStatus: "verified",
    vendor,
    savingsComparison: savings,
    nowMs: NOW_MS + 30 * 60_000,
  });
  assert.equal(expiredGate.enabled, false);
  assert.ok(expiredGate.reasons.includes("savings_comparison_stale"));

  // Only when supportStatus, dated verified vendor + sample, and unexpired verified saving all hold does gate open.
  const openGate = uncut.evaluateUncutSheetAvailability({
    supportStatus: "verified",
    vendor,
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(openGate.enabled, true);
  assert.equal(openGate.sku, vendor.sku);
  assert.equal(openGate.disclosure, uncut.SELF_SEPARATION_DISCLOSURE);
  assert.equal(openGate.savingsMinor, savings.savingsMinor);

  // Fulfillment submission refuses by default when global status is unverified.
  const blockedSubmit = uncut.prepareUncutSheetFulfillmentSubmission({
    orderId: "ord_100",
    vendor,
    items: [syntheticTicket({ quantity: 5 })],
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(blockedSubmit.ok, false);
  assert.equal(blockedSubmit.stage, "availability");
});

test("preserves exact ticket counts and personalization across full and partial final sheets with zero omitted or duplicate tickets", () => {
  // 12x18 sheet with 0.25 margins, 0.125 bleed, 0.25 gutter -> 5.5x2 tickets fit 5x3 = 15/sheet rotated (vs 2x7 = 14 unrotated).
  const vendor = syntheticVerifiedVendor();
  const gridDefault = uncut.computeSheetGrid(vendor, { widthIn: 5.5, heightIn: 2 });
  assert.equal(gridDefault.fits, true);
  assert.equal(gridDefault.rotationDeg, 90);
  assert.equal(gridDefault.cols, 5);
  assert.equal(gridDefault.rows, 3);
  assert.equal(gridDefault.ticketsPerSheet, 15);

  const gridUnrotated = uncut.computeSheetGrid(vendor, { widthIn: 5.5, heightIn: 2 }, { allowUniformRotation: false });
  assert.equal(gridUnrotated.rotationDeg, 0);
  assert.equal(gridUnrotated.cols, 2);
  assert.equal(gridUnrotated.rows, 7);
  assert.equal(gridUnrotated.ticketsPerSheet, 14);

  // Request 19 tickets total across 3 distinct personalized rows (including two rows sharing the same attendee name).
  const items = [
    syntheticTicket({
      rowId: "row_1",
      stubId: "stub_1",
      quantity: 11,
      personalization: { attendeeName: "Alex Rivera", seat: "Sec 101 Row A" },
    }),
    syntheticTicket({
      rowId: "row_2",
      stubId: "stub_2",
      quantity: 5,
      personalization: { attendeeName: "Alex Rivera", seat: "Sec 101 Row B", extra: "VIP" },
    }),
    syntheticTicket({
      rowId: "row_3",
      stubId: "stub_3",
      quantity: 3,
      personalization: { attendeeName: "Samira Chen", seat: "Floor 4", fields: { tier: "Backstage" } },
    }),
  ];

  const plan = uncut.imposeUncutSheetOrder({
    orderId: "ord_partial_19",
    vendor,
    items,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });

  assert.equal(plan.ok, true);
  assert.equal(plan.ticketsPerSheet, 15);
  assert.equal(plan.sheetCount, 2);
  assert.equal(plan.totalTickets, 19);
  assert.equal(plan.occupiedSlots, 19);
  assert.equal(plan.unusedSlots, 11); // 2 * 15 - 19 = 11 unused slots on final partial sheet
  assert.equal(plan.sheets[0].occupiedSlots, 15);
  assert.equal(plan.sheets[0].unusedSlots, 0);
  assert.equal(plan.sheets[1].occupiedSlots, 4);
  assert.equal(plan.sheets[1].unusedSlots, 11);

  // Every unused slot on the partial final sheet MUST be explicitly unused with ticket === null (never duplicated).
  const finalUnused = plan.sheets[1].slots.slice(4);
  assert.equal(finalUnused.length, 11);
  for (const slot of finalUnused) {
    assert.equal(slot.status, "unused");
    assert.equal(slot.ticket, null);
  }

  // Verify exact counts and personalization per row across both sheets.
  const placedByRow = new Map();
  for (const sheet of plan.sheets) {
    for (const slot of sheet.slots) {
      if (slot.status !== "occupied") continue;
      const list = placedByRow.get(slot.ticket.rowId) ?? [];
      list.push(slot.ticket);
      placedByRow.set(slot.ticket.rowId, list);
    }
  }
  assert.equal(placedByRow.get("row_1").length, 11);
  assert.equal(placedByRow.get("row_2").length, 5);
  assert.equal(placedByRow.get("row_3").length, 3);
  assert.deepEqual(
    placedByRow.get("row_3").map((t) => t.copyIndex),
    [1, 2, 3],
  );
  assert.equal(placedByRow.get("row_2")[0].personalization.seat, "Sec 101 Row B");
  assert.equal(placedByRow.get("row_2")[0].personalization.extra, "VIP");
  assert.equal(placedByRow.get("row_3")[0].personalization.fields.tier, "Backstage");

  // Independent integrity check passes.
  const integrity = uncut.verifyImpositionIntegrity(plan, items);
  assert.equal(integrity.ok, true);
  assert.deepEqual(integrity.errors, []);

  // Deterministic idempotency: repeated imposition produces identical keys and sheet-to-order mappings.
  const planRepeat = uncut.imposeUncutSheetOrder({
    orderId: "ord_partial_19",
    vendor,
    items,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(planRepeat.orderIdempotencyKey, plan.orderIdempotencyKey);
  assert.deepEqual(planRepeat.sheetToOrderMap, plan.sheetToOrderMap);
  assert.equal(planRepeat.selectionFingerprint, plan.selectionFingerprint);

  // Mutating any personalization or quantity changes fingerprint and idempotency key.
  const mutatedItems = items.map((it) => (it.rowId === "row_3" ? { ...it, quantity: 4 } : it));
  const planMutated = uncut.imposeUncutSheetOrder({
    orderId: "ord_partial_19",
    vendor,
    items: mutatedItems,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.notEqual(planMutated.selectionFingerprint, plan.selectionFingerprint);
  assert.notEqual(planMutated.orderIdempotencyKey, plan.orderIdempotencyKey);

  // PII-safe log projection strips names, streets, and postal codes.
  const log = JSON.stringify(uncut.sanitizeUncutSheetPlanForLog(plan));
  assert.doesNotMatch(log, /Alex Rivera/);
  assert.doesNotMatch(log, /Samira Chen/);
  assert.doesNotMatch(log, /100 Market St/);
  assert.doesNotMatch(log, /94105/);
});

test("enforces strict delivery-group isolation so different destinations never share a sheet", () => {
  const vendor = syntheticVerifiedVendor();
  const items = [
    syntheticTicket({
      rowId: "row_us_1",
      quantity: 2,
      personalization: { attendeeName: "Priya Patel", seat: "A1" },
      destination: ADDR_AUSTIN,
    }),
    syntheticTicket({
      rowId: "row_us_2",
      quantity: 3,
      personalization: { attendeeName: "Priya Patel", seat: "A2" },
      destination: ADDR_AUSTIN,
    }),
    syntheticTicket({
      rowId: "row_gb_1",
      quantity: 2,
      personalization: { attendeeName: "Liam O'Connor", seat: "B1" },
      destination: ADDR_LONDON,
    }),
  ];

  const plan = uncut.imposeUncutSheetOrder({
    orderId: "ord_multi_dest",
    vendor,
    items,
    deliveryMode: "participant",
  });

  assert.equal(plan.ok, true);
  assert.equal(plan.groups.length, 2);
  // Even though 7 tickets total would fit on 1 sheet in shared mode, participant mode MUST emit 2 separate sheets (1 per destination).
  assert.equal(plan.sheetCount, 2);
  assert.equal(plan.totalTickets, 7);
  assert.equal(plan.unusedSlots, 2 * 15 - 7);

  const usGroup = plan.groups.find((g) => g.country === "US");
  const gbGroup = plan.groups.find((g) => g.country === "GB");
  assert.ok(usGroup && gbGroup);
  assert.equal(usGroup.totalTickets, 5);
  assert.equal(usGroup.sheetCount, 1);
  assert.equal(gbGroup.totalTickets, 2);
  assert.equal(gbGroup.sheetCount, 1);

  // Assert zero cross-destination mixing on every sheet.
  for (const sheet of usGroup.sheets) {
    const rowIds = sheet.slots.filter((s) => s.status === "occupied").map((s) => s.ticket.rowId);
    assert.ok(rowIds.every((id) => id.startsWith("row_us_")));
  }
  for (const sheet of gbGroup.sheets) {
    const rowIds = sheet.slots.filter((s) => s.status === "occupied").map((s) => s.ticket.rowId);
    assert.ok(rowIds.every((id) => id === "row_gb_1"));
  }

  // Conflicting explicit deliveryGroupId across different destinations is rejected fail-closed.
  const conflicting = uncut.imposeUncutSheetOrder({
    orderId: "ord_conflict",
    vendor,
    deliveryMode: "participant",
    items: [
      syntheticTicket({ rowId: "r1", deliveryGroupId: "grp_mixed", destination: ADDR_AUSTIN }),
      syntheticTicket({ rowId: "r2", deliveryGroupId: "grp_mixed", destination: ADDR_LONDON }),
    ],
  });
  assert.equal(conflicting.ok, false);
  assert.match(conflicting.errors[0], /different delivery destinations/i);

  const conflictPreflight = uncut.runUncutSheetPreflight({
    vendor,
    finish: "matte",
    deliveryMode: "participant",
    items: [
      syntheticTicket({ rowId: "r1", deliveryGroupId: "grp_mixed", destination: ADDR_AUSTIN }),
      syntheticTicket({ rowId: "r2", deliveryGroupId: "grp_mixed", destination: ADDR_LONDON }),
    ],
  });
  assert.equal(conflictPreflight.ok, false);
  assert.ok(conflictPreflight.issues.some((i) => i.code === "delivery_group_destination_conflict"));
});

test("preflight rejects unknown specs, invalid bleed/safe-area/DPI, unsupported duplex, back-margin clipping, and unmet minimums", () => {
  const vendor = syntheticVerifiedVendor();

  // 1. Unknown/missing vendor spec.
  const unknownVendor = uncut.runUncutSheetPreflight({
    vendor: null,
    items: [syntheticTicket()],
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(unknownVendor.ok, false);
  assert.ok(unknownVendor.issues.some((i) => i.code === "unknown_vendor_spec"));

  // 2. Insufficient bleed, safe area, and resolution.
  const badArtwork = uncut.runUncutSheetPreflight({
    vendor,
    items: [
      syntheticTicket({
        rowId: "row_bad_art",
        bleedIn: 0.05,
        safeAreaIn: 0.05,
        effectiveDpi: 144,
      }),
    ],
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(badArtwork.ok, false);
  const badCodes = new Set(badArtwork.issues.map((i) => i.code));
  assert.ok(badCodes.has("insufficient_bleed"));
  assert.ok(badCodes.has("insufficient_safe_area"));
  assert.ok(badCodes.has("insufficient_resolution"));

  // 3. Ticket larger than sheet printable area.
  const oversized = uncut.runUncutSheetPreflight({
    vendor,
    items: [syntheticTicket({ trimIn: { widthIn: 20, heightIn: 4 } })],
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(oversized.ok, false);
  assert.ok(oversized.issues.some((i) => i.code === "ticket_exceeds_sheet_printable_area"));

  // 4. Unsupported duplex on simplex-only vendor.
  const simplexVendor = syntheticVerifiedVendor({
    duplex: { supported: false, registrationToleranceIn: null, flipAxis: null },
  });
  const badDuplex = uncut.runUncutSheetPreflight({
    vendor: simplexVendor,
    items: [syntheticTicket({ duplexRequested: true })],
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(badDuplex.ok, false);
  assert.ok(badDuplex.issues.some((i) => i.code === "unsupported_duplex"));

  // 5. Duplex requested when vendor has asymmetric margins that clip mirrored back-side bleed.
  const asymmetricShortEdgeVendor = syntheticVerifiedVendor({
    sheet: { widthIn: 12, heightIn: 18 },
    margins: { topIn: 0.25, rightIn: 0.25, bottomIn: 1.0, leftIn: 0.25 },
    duplex: { supported: true, registrationToleranceIn: 0.0625, flipAxis: "short-edge" },
  });
  // Unrotated 5.5x2 -> height fits 7 rows (7*2 + 6*0.25 = 15.5 in, plus 0.25 bleed = 15.75 <= 16.75 printable),
  // shifted upward due to 1.0 bottom margin; short-edge flip mirrors Y to bottom where bleed clips 1.0 bottom margin!
  // Let's use 5.5x2.2 -> 6 rows = 6*2.2 + 5*0.25 = 14.45? Check exact fill: 1 row of 16.4 in height fits [0.375..16.775] on front,
  // mirrored Y = [18-16.775..18-0.375] = [1.225..17.625] -> back bleed extends to 17.75 > 17.0 (clips bottom 1.0 margin!).
  const clippedDuplex = uncut.runUncutSheetPreflight({
    vendor: asymmetricShortEdgeVendor,
    items: [syntheticTicket({ trimIn: { widthIn: 5, heightIn: 16.4 }, duplexRequested: true })],
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    allowUniformRotation: false,
  });
  assert.equal(clippedDuplex.ok, false);
  assert.ok(clippedDuplex.issues.some((i) => i.code === "duplex_back_margin_clip"));

  // 6. Gutter smaller than 2x bleed rejected (bleeds would collide).
  const collidingGutterVendor = syntheticVerifiedVendor({
    bleedIn: 0.125,
    cutGuides: { permitted: true, gutterIn: 0.1, markLengthIn: 0.125, markOffsetIn: 0.125 },
  });
  const gutterFail = uncut.runUncutSheetPreflight({
    vendor: collidingGutterVendor,
    items: [syntheticTicket()],
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(gutterFail.ok, false);
  assert.ok(gutterFail.issues.some((i) => i.code === "invalid_cut_guide_gutter"));

  // 7. Screen-only "holo" finish rejected.
  const holoFail = uncut.runUncutSheetPreflight({
    vendor,
    items: [syntheticTicket()],
    finish: "holo",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(holoFail.ok, false);
  assert.ok(holoFail.issues.some((i) => i.code === "unsupported_finish"));

  // 8. Per-delivery-group sheet minimum quantity check.
  const min5Vendor = syntheticVerifiedVendor({ minSheetsPerOrder: 5 });
  const belowMin = uncut.runUncutSheetPreflight({
    vendor: min5Vendor,
    items: [syntheticTicket({ quantity: 20 })], // 20 / 15 = 2 sheets < 5 minimum
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(belowMin.ok, false);
  assert.ok(belowMin.issues.some((i) => i.code === "below_minimum_sheet_quantity"));

  // 9. Unsupported destination country for vendor.
  const usOnlyVendor = syntheticVerifiedVendor({ supportedCountries: ["US"] });
  const unsupportedCountry = uncut.runUncutSheetPreflight({
    vendor: usOnlyVendor,
    items: [syntheticTicket({ destination: ADDR_LONDON })],
    finish: "matte",
    deliveryMode: "participant",
  });
  assert.equal(unsupportedCountry.ok, false);
  assert.ok(unsupportedCountry.issues.some((i) => i.code === "unsupported_destination_country"));

  // 10. Valid duplex order passes preflight and produces mirrored backTrimBoxIn coordinates.
  const validDuplexPreflight = uncut.runUncutSheetPreflight({
    vendor,
    items: [syntheticTicket({ quantity: 4, duplexRequested: true })],
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(validDuplexPreflight.ok, true);
  assert.equal(validDuplexPreflight.checkedSheets, 1);
  assert.equal(validDuplexPreflight.checkedTickets, 4);

  const duplexPlan = uncut.imposeUncutSheetOrder({
    orderId: "ord_duplex_ok",
    vendor,
    items: [syntheticTicket({ quantity: 4, duplexRequested: true })],
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(duplexPlan.ok, true);
  assert.equal(duplexPlan.sheets[0].duplexEnabled, true);
  assert.equal(duplexPlan.sheets[0].duplexFlipAxis, "long-edge");
  const slot0 = duplexPlan.sheets[0].slots[0];
  assert.equal(slot0.status, "occupied");
  assert.ok(slot0.backTrimBoxIn !== null);
  // Portrait 12x18 sheet long-edge flip mirrors X across width=12 while preserving Y.
  assert.equal(
    Math.round((slot0.trimBoxIn.xIn + slot0.trimBoxIn.widthIn + slot0.backTrimBoxIn.xIn) * 10000) / 10000,
    12,
  );
  assert.equal(slot0.backTrimBoxIn.yIn, slot0.trimBoxIn.yIn);
});

for (const { orientation, sheet, flipAxis, mirrorCoordinate } of [
  { orientation: "portrait", sheet: { widthIn: 12, heightIn: 18 }, flipAxis: "long-edge", mirrorCoordinate: "x" },
  { orientation: "portrait", sheet: { widthIn: 12, heightIn: 18 }, flipAxis: "short-edge", mirrorCoordinate: "y" },
  { orientation: "landscape", sheet: { widthIn: 18, heightIn: 12 }, flipAxis: "long-edge", mirrorCoordinate: "y" },
  { orientation: "landscape", sheet: { widthIn: 18, heightIn: 12 }, flipAxis: "short-edge", mirrorCoordinate: "x" },
]) {
  for (const duplexRequested of [true, false]) {
    test(`${orientation} ${flipAxis} ${duplexRequested ? "duplex" : "simplex"} preserves every ticket and slot`, () => {
      const vendor = syntheticVerifiedVendor({
        sheet,
        margins: { topIn: 0.25, rightIn: 0.25, bottomIn: 0.25, leftIn: 0.25 },
        duplex: { supported: true, registrationToleranceIn: 0.0625, flipAxis },
      });
      const items = [
        syntheticTicket({ rowId: "row_a", stubId: "stub_a", quantity: 11, duplexRequested,
          personalization: { attendeeName: "Alex", seat: "A1" } }),
        syntheticTicket({ rowId: "row_b", stubId: "stub_b", quantity: 8, duplexRequested,
          personalization: { attendeeName: "Sam", seat: "B2" } }),
      ];
      const input = { vendor, items, finish: "matte", deliveryMode: "shared", sharedAddress: ADDR_SF };
      const preflight = uncut.runUncutSheetPreflight(input);
      const plan = uncut.imposeUncutSheetOrder({ ...input, orderId: "ord_mirror_19" });
      assert.equal(preflight.ok, true, JSON.stringify(preflight.issues));
      assert.equal(plan.ok, true, JSON.stringify(plan.errors));
      assert.equal(plan.totalTickets, 19);
      assert.equal(plan.occupiedSlots, 19);
      assert.equal(plan.sheetCount, 2);
      assert.equal(preflight.checkedGroups, plan.groups.length);
      assert.equal(preflight.checkedSheets, plan.sheetCount);
      assert.equal(preflight.checkedTickets, plan.totalTickets);
      assert.ok(plan.sheets[1].occupiedSlots > 0);
      assert.ok(plan.sheets[1].unusedSlots > 0);
      assert.equal(plan.unusedSlots, plan.sheets.reduce((sum, s) => sum + s.unusedSlots, 0));

      const expectedTickets = items.flatMap((item) =>
        Array.from({ length: item.quantity }, (_, index) => ({
          rowId: item.rowId,
          stubId: item.stubId,
          artworkHash: item.artworkHash,
          copyIndex: index + 1,
          quantityOfItem: item.quantity,
          personalization: item.personalization,
          duplexRequested,
        })),
      );
      let placed = 0;
      let unused = 0;
      let offCenter = 0;
      for (const imposedSheet of plan.sheets) {
        assert.equal(imposedSheet.duplexEnabled, duplexRequested);
        assert.equal(imposedSheet.duplexFlipAxis, duplexRequested ? flipAxis : null);
        for (const slot of imposedSheet.slots) {
          if (slot.status === "unused") {
            unused += 1;
            assert.equal(slot.ticket, null);
            assert.equal(slot.backTrimBoxIn, null);
            continue;
          }
          assert.equal(slot.status, "occupied");
          assert.deepEqual(slot.ticket, expectedTickets[placed]);
          placed += 1;
          if (!duplexRequested) {
            assert.equal(slot.backTrimBoxIn, null);
            continue;
          }
          const front = slot.trimBoxIn;
          const expectedBack = {
            xIn: mirrorCoordinate === "x" ? sheet.widthIn - front.xIn - front.widthIn : front.xIn,
            yIn: mirrorCoordinate === "y" ? sheet.heightIn - front.yIn - front.heightIn : front.yIn,
            widthIn: front.widthIn,
            heightIn: front.heightIn,
          };
          assert.deepEqual(slot.backTrimBoxIn, expectedBack);
          if (mirrorCoordinate === "x" ? expectedBack.xIn !== front.xIn : expectedBack.yIn !== front.yIn) {
            offCenter += 1;
          }
        }
      }
      assert.equal(placed, expectedTickets.length);
      assert.equal(unused, plan.unusedSlots);
      if (duplexRequested) assert.ok(offCenter > 1, "exercise multiple off-center mirrored positions");
    });
  }
}

test("like-for-like savings comparator verifies true all-in savings and rejects missing, stale, mismatched, incomplete, or more-expensive quotes", () => {
  const { cutQuote, uncutQuote } = syntheticQuotes();

  // 1. Valid like-for-like lower-cost comparison.
  const verified = uncut.compareCutVsUncutQuotes({ cutQuote, uncutQuote, nowMs: NOW_MS });
  assert.equal(verified.status, "verified_saving");
  assert.equal(verified.hasVerifiedSaving, true);
  assert.equal(verified.cutTotalMinor, 13400);
  assert.equal(verified.uncutTotalMinor, 7800);
  assert.equal(verified.deltaMinor, 5600);
  assert.equal(verified.savingsMinor, 5600);
  assert.equal(verified.savingsPerTicketMinor, Math.round((5600 / 30) * 100) / 100);
  assert.ok(verified.displaySavingBadge && verified.displaySavingBadge.includes("$56.00"));
  assert.equal(verified.selfSeparationNote, uncut.SELF_SEPARATION_DISCLOSURE);
  assert.deepEqual(verified.comparisonGaps, []);

  // 2. Missing quote never reports savings.
  const missing = uncut.compareCutVsUncutQuotes({ cutQuote, uncutQuote: null, nowMs: NOW_MS });
  assert.equal(missing.status, "missing_quote");
  assert.equal(missing.hasVerifiedSaving, false);
  assert.equal(missing.savingsMinor, 0);
  assert.equal(missing.displaySavingBadge, null);

  // 3. Stale/expired quote never reports savings even when uncut looks cheaper.
  const stale = uncut.compareCutVsUncutQuotes({
    cutQuote,
    uncutQuote: { ...uncutQuote, expiresAtMs: NOW_MS - 1 },
    nowMs: NOW_MS,
  });
  assert.equal(stale.status, "stale_quote");
  assert.equal(stale.hasVerifiedSaving, false);
  assert.equal(stale.savingsMinor, 0);
  assert.equal(stale.displaySavingBadge, null);

  // 4. More expensive uncut quote (or equal price) never reports savings.
  const moreExpensive = uncut.compareCutVsUncutQuotes({
    cutQuote,
    uncutQuote: {
      ...uncutQuote,
      costs: { ...uncutQuote.costs, printingMinor: 12000 }, // total = 14600 > 13400
    },
    nowMs: NOW_MS,
  });
  assert.equal(moreExpensive.status, "no_saving");
  assert.equal(moreExpensive.hasVerifiedSaving, false);
  assert.equal(moreExpensive.deltaMinor, -1200);
  assert.equal(moreExpensive.savingsMinor, 0);
  assert.equal(moreExpensive.displaySavingBadge, null);

  const equalCost = uncut.compareCutVsUncutQuotes({
    cutQuote,
    uncutQuote: { ...uncutQuote, costs: { ...cutQuote.costs } },
    nowMs: NOW_MS,
  });
  assert.equal(equalCost.status, "no_saving");
  assert.equal(equalCost.hasVerifiedSaving, false);
  assert.equal(equalCost.deltaMinor, 0);
  assert.equal(equalCost.savingsMinor, 0);
  assert.equal(equalCost.displaySavingBadge, null);

  // 5. Mismatched destination, stock, delivery service, and ticket count disclose all gaps and block saving claims.
  const mismatched = uncut.compareCutVsUncutQuotes({
    cutQuote,
    uncutQuote: {
      ...uncutQuote,
      destinationCountry: "GB",
      destinationPostalCode: "EC1R 0DP",
      stock: "12pt economy paper",
      deliveryService: "economy",
      ticketCount: 45,
    },
    nowMs: NOW_MS,
  });
  assert.equal(mismatched.status, "mismatched_comparison");
  assert.equal(mismatched.hasVerifiedSaving, false);
  assert.equal(mismatched.savingsMinor, 0);
  assert.equal(mismatched.displaySavingBadge, null);
  const gapCodes = new Set(mismatched.comparisonGaps.map((g) => g.code));
  assert.ok(gapCodes.has("destination_country_mismatch"));
  assert.ok(gapCodes.has("destination_postal_mismatch"));
  assert.ok(gapCodes.has("stock_mismatch"));
  assert.ok(gapCodes.has("delivery_service_mismatch"));
  assert.ok(gapCodes.has("ticket_count_mismatch"));

  // 6. Unknown taxes or fees block verified-saving claims and disclose partial subtotals honestly.
  const unknownTax = uncut.compareCutVsUncutQuotes({
    cutQuote,
    uncutQuote: {
      ...uncutQuote,
      costs: { ...uncutQuote.costs, taxesMinor: null, feesMinor: null },
    },
    nowMs: NOW_MS,
  });
  assert.equal(unknownTax.status, "incomplete_costs");
  assert.equal(unknownTax.hasVerifiedSaving, false);
  assert.equal(unknownTax.cutTotalMinor, null);
  assert.equal(unknownTax.uncutTotalMinor, null);
  assert.equal(unknownTax.uncutKnownSubtotalMinor, 7000);
  assert.equal(unknownTax.savingsMinor, 0);
  assert.equal(unknownTax.displaySavingBadge, null);
  assert.ok(unknownTax.comparisonGaps.some((g) => g.code === "unknown_taxes"));
  assert.ok(unknownTax.comparisonGaps.some((g) => g.code === "unknown_fees"));

  // 7. Selection fingerprint change invalidates previously computed quotes.
  const fpA = uncut.buildUncutSheetSelectionFingerprint({
    vendorId: "synthetic-sheet-printer",
    sku: "SYNTH-UNCUT-12X18-16PT-MATTE",
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items: [syntheticTicket({ quantity: 30 })],
  });
  const fpB = uncut.buildUncutSheetSelectionFingerprint({
    vendorId: "synthetic-sheet-printer",
    sku: "SYNTH-UNCUT-12X18-16PT-MATTE",
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_AUSTIN,
    items: [syntheticTicket({ quantity: 30 })],
  });
  assert.notEqual(fpA, fpB);

  const staleSelection = uncut.compareCutVsUncutQuotes({
    cutQuote: { ...cutQuote, selectionFingerprint: fpA },
    uncutQuote: { ...uncutQuote, selectionFingerprint: fpA },
    expectedSelectionFingerprint: fpB,
    nowMs: NOW_MS,
  });
  assert.equal(staleSelection.status, "mismatched_comparison");
  assert.equal(staleSelection.hasVerifiedSaving, false);
  assert.ok(staleSelection.comparisonGaps.some((g) => g.code === "selection_fingerprint_mismatch"));
});

test("end-to-end fulfillment submission produces idempotent uncut-sheet order payloads only when all gates pass", () => {
  const vendor = syntheticVerifiedVendor();
  const items = [
    syntheticTicket({ rowId: "row_1", quantity: 18, personalization: { attendeeName: "Priya", seat: "A1" } }),
    syntheticTicket({ rowId: "row_2", quantity: 12, personalization: { attendeeName: "Liam", seat: "B2" } }),
  ];
  const fp = uncut.buildUncutSheetSelectionFingerprint({
    vendorId: vendor.vendorId,
    sku: vendor.sku,
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items,
  });
  const { cutQuote, uncutQuote } = syntheticQuotes({
    cut: { selectionFingerprint: fp },
    uncut: { selectionFingerprint: fp },
  });
  const savings = uncut.compareCutVsUncutQuotes({
    cutQuote,
    uncutQuote,
    expectedSelectionFingerprint: fp,
    nowMs: NOW_MS,
  });
  assert.equal(savings.status, "verified_saving");

  const first = uncut.prepareUncutSheetFulfillmentSubmission({
    orderId: "ord_verified_30",
    supportStatus: "verified",
    vendor,
    items,
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(first.ok, true);
  assert.equal(first.request.productKind, "uncut_ticket_sheet");
  assert.equal(first.request.cutByOrganizer, true);
  assert.equal(first.request.totalTickets, 30);
  assert.equal(first.request.sheetCount, 2);
  assert.equal(first.request.unusedSlots, 0);
  assert.equal(first.request.sheetToOrderMap.length, 2);

  // Retrying submission with identical inputs yields the exact same idempotency key and sheet IDs (no duplicate supplier orders).
  const retry = uncut.prepareUncutSheetFulfillmentSubmission({
    orderId: "ord_verified_30",
    supportStatus: "verified",
    vendor,
    items,
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(retry.ok, true);
  assert.equal(retry.request.idempotencyKey, first.request.idempotencyKey);
  assert.deepEqual(retry.request.sheetToOrderMap, first.request.sheetToOrderMap);

  // Changing destination after quoting is blocked at quote_binding until re-quoted.
  const changedDest = uncut.prepareUncutSheetFulfillmentSubmission({
    orderId: "ord_verified_30",
    supportStatus: "verified",
    vendor,
    items,
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_AUSTIN,
    savingsComparison: savings,
    nowMs: NOW_MS,
  });
  assert.equal(changedDest.ok, false);
  assert.equal(changedDest.stage, "quote_binding");

  // Unbound quote comparison (missing selectionFingerprint) is also rejected fail-closed at quote_binding.
  const unboundQuotes = syntheticQuotes();
  const unboundSavings = uncut.compareCutVsUncutQuotes({
    cutQuote: unboundQuotes.cutQuote,
    uncutQuote: unboundQuotes.uncutQuote,
    nowMs: NOW_MS,
  });
  assert.equal(unboundSavings.status, "verified_saving");
  const unboundSubmit = uncut.prepareUncutSheetFulfillmentSubmission({
    orderId: "ord_verified_30",
    supportStatus: "verified",
    vendor,
    items,
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    savingsComparison: unboundSavings,
    nowMs: NOW_MS,
  });
  assert.equal(unboundSubmit.ok, false);
  assert.equal(unboundSubmit.stage, "quote_binding");
});

test("handles mixed trim sizes, forbidden cut guides, tampered imposition detection, and invalid quote edge cases", () => {
  // 1. Mixed trim sizes in one delivery group stay on separate sheets at exact finished dimensions; cut guides disabled when forbidden.
  const noMarksVendor = syntheticVerifiedVendor({
    cutGuides: { permitted: false, gutterIn: 0.25 },
  });
  const mixedItems = [
    syntheticTicket({ rowId: "row_classic", stubId: "stub_c", quantity: 3, trimIn: { widthIn: 5.5, heightIn: 2 } }),
    syntheticTicket({ rowId: "row_stamp", stubId: "stub_s", quantity: 4, trimIn: { widthIn: 2, heightIn: 3 } }),
  ];
  const mixedPlan = uncut.imposeUncutSheetOrder({
    orderId: "ord_mixed_trim",
    vendor: noMarksVendor,
    items: mixedItems,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(mixedPlan.ok, true);
  assert.equal(mixedPlan.sheetCount, 2);
  assert.equal(mixedPlan.totalTickets, 7);
  assert.equal(mixedPlan.ticketsPerSheet, null);
  assert.equal(mixedPlan.groups[0].ticketsPerSheetByTrim["5.5x2"], 15);
  assert.equal(mixedPlan.groups[0].ticketsPerSheetByTrim["2x3"], 25);
  assert.equal(mixedPlan.sheets.every((s) => s.cutGuides.enabled === false && s.cutGuides.markLengthIn === 0), true);
  assert.equal(uncut.verifyImpositionIntegrity(mixedPlan, mixedItems).ok, true);

  // 2. Integrity checker catches tampered plans (unintended duplicate placed in an unused slot, or omitted ticket).
  const duplicatedPlan = structuredClone(mixedPlan);
  const firstOccupied = duplicatedPlan.sheets[0].slots[0];
  duplicatedPlan.sheets[0].slots[3] = {
    ...duplicatedPlan.sheets[0].slots[3],
    status: "occupied",
    ticket: structuredClone(firstOccupied.ticket),
  };
  const dupCheck = uncut.verifyImpositionIntegrity(duplicatedPlan, mixedItems);
  assert.equal(dupCheck.ok, false);
  assert.ok(dupCheck.errors.some((e) => /duplicate/i.test(e)));

  // 3. Tampered savings object with blocking comparisonGaps is still rejected by evaluateUncutSheetAvailability.
  const { cutQuote, uncutQuote } = syntheticQuotes();
  const baseSavings = uncut.compareCutVsUncutQuotes({ cutQuote, uncutQuote, nowMs: NOW_MS });
  const tamperedSavings = {
    ...baseSavings,
    comparisonGaps: [{ code: "stock_mismatch", message: "Tampered gap", blocksSavingClaim: true }],
  };
  const tamperedGate = uncut.evaluateUncutSheetAvailability({
    supportStatus: "verified",
    vendor: syntheticVerifiedVendor(),
    savingsComparison: tamperedSavings,
    nowMs: NOW_MS,
  });
  assert.equal(tamperedGate.enabled, false);
  assert.ok(tamperedGate.reasons.includes("savings_not_verified"));

  // 4. Invalid quotes (wrong productKind, negative cost, invalid timestamps) are rejected as invalid_quote.
  const swapped = uncut.compareCutVsUncutQuotes({
    cutQuote: uncutQuote,
    uncutQuote: cutQuote,
    nowMs: NOW_MS,
  });
  assert.equal(swapped.status, "invalid_quote");
  assert.equal(swapped.hasVerifiedSaving, false);

  const negativeCost = uncut.compareCutVsUncutQuotes({
    cutQuote,
    uncutQuote: { ...uncutQuote, costs: { ...uncutQuote.costs, shippingMinor: -100 } },
    nowMs: NOW_MS,
  });
  assert.equal(negativeCost.status, "invalid_quote");
  assert.equal(negativeCost.hasVerifiedSaving, false);
});

test("regression: finish affects idempotency keys, explicit group IDs never collide with generated IDs, maxQuoteAgeMs caps expiry, sheet count & rotation bind quotes, and missing trimIn fails cleanly", () => {
  const vendor = syntheticVerifiedVendor();
  const items = [
    syntheticTicket({ rowId: "row_1", quantity: 18, personalization: { attendeeName: "Priya", seat: "A1" } }),
    syntheticTicket({ rowId: "row_2", quantity: 12, personalization: { attendeeName: "Liam", seat: "B2" } }),
  ];

  // 1. Changing finish (matte -> foil) changes contentHash, sheetId, groupIdempotencyKey, and orderIdempotencyKey.
  const mattePlan = uncut.imposeUncutSheetOrder({
    orderId: "ord_finish_check",
    vendor,
    items,
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  const foilPlan = uncut.imposeUncutSheetOrder({
    orderId: "ord_finish_check",
    vendor,
    items,
    finish: "foil",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(mattePlan.ok, true);
  assert.equal(foilPlan.ok, true);
  assert.notEqual(mattePlan.orderIdempotencyKey, foilPlan.orderIdempotencyKey);
  assert.notEqual(mattePlan.groups[0].groupIdempotencyKey, foilPlan.groups[0].groupIdempotencyKey);
  assert.notEqual(mattePlan.sheets[0].sheetId, foilPlan.sheets[0].sheetId);
  assert.notEqual(mattePlan.sheets[0].contentHash, foilPlan.sheets[0].contentHash);

  // 2. Explicit deliveryGroupId "grp_dest_1" does not collide with generated IDs in participant mode.
  const noCollisionItems = [
    syntheticTicket({ rowId: "auto_row", quantity: 2, destination: ADDR_AUSTIN }),
    syntheticTicket({ rowId: "explicit_row", quantity: 2, deliveryGroupId: "grp_dest_1", destination: ADDR_LONDON }),
  ];
  const noCollisionPlan = uncut.imposeUncutSheetOrder({
    orderId: "ord_group_id_collision",
    vendor,
    items: noCollisionItems,
    deliveryMode: "participant",
  });
  assert.equal(noCollisionPlan.ok, true);
  assert.equal(noCollisionPlan.groups.length, 2);
  const groupIds = noCollisionPlan.groups.map((g) => g.deliveryGroupId);
  assert.equal(new Set(groupIds).size, 2);
  assert.ok(groupIds.includes("grp_dest_1"));
  assert.ok(groupIds.includes("grp_dest_2"));
  assert.equal(uncut.verifyImpositionIntegrity(noCollisionPlan, noCollisionItems).ok, true);

  // 3. maxQuoteAgeMs caps comparison.expiresAtMs so cached comparisons expire on schedule.
  const { cutQuote, uncutQuote } = syntheticQuotes();
  const capped = uncut.compareCutVsUncutQuotes({
    cutQuote,
    uncutQuote,
    nowMs: NOW_MS,
    maxQuoteAgeMs: 120_000, // quotedAtMs = NOW_MS - 60_000 -> effective expiry = NOW_MS + 60_000
  });
  assert.equal(capped.status, "verified_saving");
  assert.equal(capped.expiresAtMs, NOW_MS + 60_000);
  assert.equal(
    uncut.evaluateUncutSheetAvailability({
      supportStatus: "verified",
      vendor,
      savingsComparison: capped,
      nowMs: NOW_MS + 30_000,
    }).enabled,
    true,
  );
  const expiredAfterAge = uncut.evaluateUncutSheetAvailability({
    supportStatus: "verified",
    vendor,
    savingsComparison: capped,
    nowMs: NOW_MS + 61_000,
  });
  assert.equal(expiredAfterAge.enabled, false);
  assert.ok(expiredAfterAge.reasons.includes("savings_comparison_stale"));

  // 4. Changing allowUniformRotation or quoting wrong/missing sheetCount is rejected at quote_binding.
  const fpRot = uncut.buildUncutSheetSelectionFingerprint({
    vendorId: vendor.vendorId,
    sku: vendor.sku,
    finish: "matte",
    allowUniformRotation: true,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items,
  });
  const fpNoRot = uncut.buildUncutSheetSelectionFingerprint({
    vendorId: vendor.vendorId,
    sku: vendor.sku,
    finish: "matte",
    allowUniformRotation: false,
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    items,
  });
  assert.notEqual(fpRot, fpNoRot);

  const boundQuotes = syntheticQuotes({
    cut: { selectionFingerprint: fpRot },
    uncut: { selectionFingerprint: fpRot, sheetCount: 2 },
  });
  const boundSavings = uncut.compareCutVsUncutQuotes({
    cutQuote: boundQuotes.cutQuote,
    uncutQuote: boundQuotes.uncutQuote,
    expectedSelectionFingerprint: fpRot,
    nowMs: NOW_MS,
  });
  assert.equal(boundSavings.uncutSheetCount, 2);

  // Turning off rotation increases 30 tickets from 2 sheets (15/sheet) to 3 sheets (14/sheet) -> blocked at quote_binding!
  const rotMismatch = uncut.prepareUncutSheetFulfillmentSubmission({
    orderId: "ord_rot_mismatch",
    supportStatus: "verified",
    vendor,
    items,
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    allowUniformRotation: false,
    savingsComparison: boundSavings,
    nowMs: NOW_MS,
  });
  assert.equal(rotMismatch.ok, false);
  assert.equal(rotMismatch.stage, "quote_binding");

  // Matching fingerprint but wrong quoted sheetCount (3 vs imposed 2) -> blocked at quote_binding!
  const wrongSheetQuotes = syntheticQuotes({
    cut: { selectionFingerprint: fpRot },
    uncut: { selectionFingerprint: fpRot, sheetCount: 3 },
  });
  const wrongSheetSavings = uncut.compareCutVsUncutQuotes({
    cutQuote: wrongSheetQuotes.cutQuote,
    uncutQuote: wrongSheetQuotes.uncutQuote,
    expectedSelectionFingerprint: fpRot,
    nowMs: NOW_MS,
  });
  const sheetCountMismatch = uncut.prepareUncutSheetFulfillmentSubmission({
    orderId: "ord_sheet_mismatch",
    supportStatus: "verified",
    vendor,
    items,
    finish: "matte",
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
    allowUniformRotation: true,
    savingsComparison: wrongSheetSavings,
    nowMs: NOW_MS,
  });
  assert.equal(sheetCountMismatch.ok, false);
  assert.equal(sheetCountMismatch.stage, "quote_binding");

  // 5. Missing trimIn fails cleanly without throwing TypeError in fingerprint generation.
  const missingTrimPlan = uncut.imposeUncutSheetOrder({
    orderId: "ord_missing_trim",
    vendor,
    items: [syntheticTicket({ trimIn: undefined })],
    deliveryMode: "shared",
    sharedAddress: ADDR_SF,
  });
  assert.equal(missingTrimPlan.ok, false);
  assert.ok(missingTrimPlan.errors.length > 0);
});
