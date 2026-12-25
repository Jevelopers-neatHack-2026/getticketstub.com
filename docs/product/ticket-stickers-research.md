# Organizer Ticket Stickers — Vendor Research Gate & Comparison Rubric

- **Feature issue:** `getticketstub.com #69` (Post-deployment P2)
- **Current status:** `VENDOR_SUPPORT_STATUS = "unverified"` (**ordering disabled / fail-closed**)
- **Last reviewed:** `2026-12-25`
- **Offline foundation module:** [`src/customer/pages/ticket-stickers.ts`](../../src/customer/pages/ticket-stickers.ts)
- **Offline verification suite:** [`tests/ticket-stickers.test.mjs`](../../tests/ticket-stickers.test.mjs)

> **Honesty notice:** No live vendor research, authenticated supplier quote, or physical sample order has been performed as of `2026-12-25`. `VERIFIED_TICKET_STICKER_VENDORS` is intentionally empty (`[]`), `isTicketStickerOrderingEnabled()` returns `false` by default, and no supplier SKU, sticker format combination, or cost saving is claimed.

---

## 1. Fail-Closed Enablement Gate

Organizer ticket stickers may **not** be offered to organizers or submitted to a fulfillment supplier until **all** of the following conditions are satisfied and checked into this repository:

1. **Dated, verified vendor record (`#69` AC 1):** At least one supplier confirms a viable adhesive-ticket product with primary-source specs (`status: "verified"`, ISO `researchedAt`, HTTPS `sourceUrls`), explicit verified combinations of `(format, sizeIn, material, adhesive, finish)`, order & per-design minimums, personalization/multi-design support, destinations, delivery estimates, and ordering method.
2. **Physical sample or equivalent supplier acceptance evidence (`#69` Validation Plan):** A physical sample order or written supplier file-acceptance check confirms print legibility, cut-line accuracy, and product quality (`sampleAccepted: true`).
3. **Current like-for-like lower-cost comparison (`#69` AC 1 & AC 4):** An unexpired comparison against paper tickets proves a strictly lower all-in delivered price (`status: "verified_saving"`, `stickerTotalMinor < paperTotalMinor`) across the exact same ticket count, distinct design count (personalization), comparable physical dimensions, destination, and delivery service — including setup, printing, finishing, packaging, shipping, taxes, and fees.
4. **Print, cut-line, specialty-ink & minimums preflight (`#69` AC 2 & AC 3):** Every batch passes `runTicketStickerPreflight()` (verified option combination, bleed, safe area, resolution, minimum legible text size, die-cut contour constraints, white-ink/back-print capability, sheet/roll layout constraints, destination support, order minimums, and per-design minimums) and `verifyStickerBatchIntegrity()`.
5. **Explicit product disclosure (`#69` AC 2 & AC 4):** Organizers must see `STICKER_PRODUCT_DISCLOSURE` clarifying physical size, material, adhesive, finish, delivery format (individual stickers vs sheets vs rolls), and the difference from heavyweight paper tickets.
6. **Explicit code & documentation promotion:** Updating `VENDOR_SUPPORT_STATUS` and `VERIFIED_TICKET_STICKER_VENDORS` in `src/customer/pages/ticket-stickers.ts` together with this document.

If live vendor research finds **no** viable lower-cost sticker supplier (for example, if per-design setup charges for personalized participant batches make stickers more expensive than paper tickets), record the findings in Section 5 with `status: "rejected"` and keep `VENDOR_SUPPORT_STATUS = "unverified"`.

---

## 2. Required Vendor Research Checklist

Every candidate supplier must have **primary-source evidence** recorded for every field in `TicketStickerVendorSpec` before promotion from `"unverified"` to `"verified"`:

| Category | Required Field (`TicketStickerVendorSpec`) | Acceptance Requirement |
| --- | --- | --- |
| Identity & Provenance | `vendorId`, `vendorName`, `researchedAt`, `sourceUrls`, `sampleAccepted` | Valid `YYYY-MM-DD` date, >= 1 primary HTTPS URL, physical sample or supplier file-acceptance evidence |
| Verified Option Matrix | `verifiedCombinations[]` (`optionId`, `sku`, `format`, `sizeIn`, `material`, `adhesive`, `finish`) | Explicit confirmed SKUs only — never offer unverified combinations of format (`die_cut_individual`, `kiss_cut_sheet`, `roll`), size, material, adhesive, and printed finish (screen-only `"holo"` is rejected) |
| Personalization & Minimums | `supportsMultiDesignBatch`, `minStickersPerOrder`, `minStickersPerDesign`, `maxStickersPerOrder`, `setupCostPerDesignMinor` | Explicit verification of whether personalized/multi-design batches are permitted, minimum stickers per order/group, minimum per distinct design, and per-design setup fees |
| Print & Cut-Line Rules | `minDpi`, `minTextSizePt`, `cutLine.{bleedIn,safeAreaIn,minGutterIn,minCornerRadiusIn,maxContourPoints,supportsCustomContour}` | Minimum DPI (`>= 150`, typically `300`), legible text height (`>= 4 pt`), bleed (`>= 0`), safe area (`> 0`), gutter `>= 2 × bleedIn`, corner radius, and custom die-cut contour support/complexity limits |
| Specialty Inks | `specialtyInk.{whiteInkSupported,backPrintSupported}` | Explicit confirmation before permitting opaque white underbase ink (e.g. clear vinyl/kraft) or back/liner printing |
| Sheet / Roll Geometry | `sheetLayout` (for `kiss_cut_sheet`), `rollLayout` (for `roll`), `unitsPerContainer` | Sheet dimensions & margins must physically fit `unitsPerContainer` with bleed and gutter; roll layout requires core/outer diameters, supported unwind directions, and gap `>= 2 × bleedIn` |
| Fulfillment Path | `supportedCountries`, `deliveryEstimateDays`, `orderMethod` | Explicit ISO-2 destination list, integer delivery estimate range, and order path (`"api"`, `"portal"`, or `"manual-quote"` — never `"unknown"`) |

---

## 3. Like-for-Like Cost Comparison Rubric (Paper Tickets vs Stickers)

`comparePaperTicketVsStickerQuotes()` compares a `paper_tickets` quote against a `ticket_stickers` quote across all six mandatory cost lines:

1. **Printing / production** (`printingMinor`)
2. **Setup, tooling, per-design setup & finishing** (`setupAndFinishingMinor`)
3. **Packaging / handling** (`packagingMinor`)
4. **Shipping** (`shippingMinor`)
5. **Taxes / duties** (`taxesMinor` — `null` if unknown)
6. **Platform / supplier / payment fees** (`feesMinor` — `null` if unknown)

### Strict Rejection & Honesty Rules

No saving badge is ever displayed (`hasVerifiedSaving: false`, `savingsMinor: 0`, `displaySavingBadge: null`) when:

- **Missing or invalid quote** (`missing_quote`, `invalid_quote`)
- **Stale / expired quote** (`stale_quote`: `expiresAtMs <= nowMs` or age exceeds `maxQuoteAgeMs`)
- **Mismatched comparison** (`mismatched_comparison`):
  - Currency mismatch (`currency_mismatch`)
  - Different ticket/sticker count (`ticket_count_mismatch`)
  - Different distinct artwork/personalization design count (`design_count_mismatch` — prevents quoting 1 generic sticker against N personalized paper tickets)
  - Non-comparable physical dimensions (`dimensions_mismatch`, differing by more than `0.25 in`)
  - Different destination country or postal code (`destination_country_mismatch`, `destination_postal_mismatch`)
  - Different delivery service tier (`delivery_service_mismatch`)
  - Selection changed after quoting (`selection_fingerprint_mismatch` — triggered by any change to format, size, material, adhesive, finish, unwind direction, quantities, designs, or destinations)
- **Incomplete costs** (`incomplete_costs`: `taxesMinor === null` or `feesMinor === null` on either quote)
- **Equal or more expensive** (`no_saving`: `stickerTotalMinor >= paperTotalMinor`)

Even when `status === "verified_saving"`, `productDifferenceNote` explicitly explains the material and format difference between heavyweight paper tickets and adhesive stickers.

---

## 4. Offline Foundation Behavior (`src/customer/pages/ticket-stickers.ts`)

- **Fail-closed gates:** `isTicketStickerOrderingEnabled()`, `evaluateTicketStickerAvailability()`, and `prepareTicketStickerFulfillmentSubmission()` refuse ordering by default (`VENDOR_SUPPORT_STATUS = "unverified"`).
- **Explicit container accounting:** `planTicketStickerOrder()` separates individual `totalStickers` from `sheetCount`, `rollCount`, `individualPackCount`, `distinctDesignCount`, and `unusedContainerSlots`, marking spare positions on partial sheets/rolls explicitly as `status: "unused"` (`sticker: null`) — **0 omitted stickers and 0 unintended duplicates**, verified by `verifyStickerBatchIntegrity()`.
- **Strict delivery-group isolation (`#67`):** Tickets for different delivery destinations never share a sheet, roll, or pack, and conflicting explicit `deliveryGroupId` assignments are rejected.
- **Deterministic idempotency:** SHA-256 `contentHash`, `containerId`, `groupIdempotencyKey`, `orderIdempotencyKey`, `selectionFingerprint`, and `containerToOrderMap` keep retries idempotent so repeated submissions never duplicate supplier orders.
- **PII-safe log projection:** `sanitizeTicketStickerPlanForLog()` strips attendee names, street lines, and postal codes.

---

## 5. Vendor Research Log

| Date | Vendor | Candidate SKUs / Formats | Multi-Design Personalized? | Sample Accepted? | Like-for-Like Saving? | Status | Evidence / Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `2026-12-25` | *(none verified yet)* | `[]` | Unverified | No | Unverified | `unverified` | Offline foundation & research gate landed (`Refs #69`). Live vendor research, personalized-batch quotes, and sample acceptance remain open. |

---

## 6. Cross-Repo Dependencies & Remaining External Gates

Closing `#69` requires external/cross-repo deliverables beyond this offline foundation:

- **Live vendor research & sample evidence:** Dated primary-source supplier specs, verified option combinations, like-for-like delivered quotes (including per-design setup charges), and physical sample acceptance.
- **`getticketstub.com #67`:** Organizer bulk-order checkout & delivery-group UI integration once a verified lower-cost sticker supplier exists.
- **`print-production #6`, `#11`:** Production sticker templates (cut-line spot layer, bleed, safe area, sheet/roll imposition) and commercial press preflight.
- **`fulfillment-connectors #8`, `#9`, `#10`:** Authenticated supplier SKU capability snapshots, live quotes, and order submission/tracking integration.

### Offline Check Command

```bash
ct-ci run -- node --test tests/ticket-stickers.test.mjs
```
