# Ticket Stickers — Vendor Research Gate & Comparison Rubric

- **Feature issue:** `getticketstub.com #69` (Post-deployment P2)
- **Current status:** `VENDOR_SUPPORT_STATUS = "unverified"` (**ordering disabled / fail-closed**)
- **Last reviewed:** `2026-12-25`
- **Offline foundation module:** [`src/customer/pages/ticket-stickers.ts`](../../src/customer/pages/ticket-stickers.ts)
- **Offline verification suite:** [`tests/ticket-stickers.test.mjs`](../../tests/ticket-stickers.test.mjs)

> **Honesty notice:** No live vendor research, authenticated supplier quote, or physical sample order has been performed as of `2026-12-25`. `VERIFIED_STICKER_VENDORS` is intentionally empty (`[]`), `isTicketStickerOrderingEnabled()` returns `false` by default, and no supplier SKU, adhesive stock, or cost saving vs paper tickets is claimed.

---

## 1. Fail-Closed Enablement Gate

Adhesive ticket stickers may **not** be offered as an orderable option or submitted to a fulfillment supplier until **all** of the following conditions are satisfied and checked into this repository:

1. **Dated, verified vendor record (`#69` AC 1):** At least one supplier confirms an adhesive ticket-sticker product with every physical, material, adhesive, finish, format (`die-cut`, `sheet`, `roll`), per-design minimum, personalization, region, and order-path field documented from primary sources (`status: "verified"`, ISO `researchedAt`, HTTPS `sourceUrls`).
2. **Physical sample or equivalent supplier acceptance evidence (`#69` Validation Plan):** A physical sticker sample order or written supplier file-acceptance verification confirms print legibility, cutline accuracy, adhesive quality, and finish (`sampleAccepted: true`).
3. **Current 6-line like-for-like lower-cost comparison (`#69` AC 1 & AC 4):** An unexpired comparison against comparable paper tickets proves a strictly lower all-in delivered price (`status: "verified_saving"`, `stickerTotalMinor < paperTotalMinor`) for the same ticket count, comparable dimensions, design count, finish, destination, and delivery service, across all six cost lines (printing, setup/finishing, packaging, shipping, taxes, and fees).
4. **Print preflight & planning integrity (`#69` AC 2 & AC 3):** Every batch passes `runTicketStickerPreflight()` (format bounds, bleed, safe area, resolution, personalization support, per-design minimums, sheet gutter / roll gap `>= 2 × bleed`, and per-group unit minimums/maximums) and `verifyStickerPlanIntegrity()`.
5. **Explicit product & material disclosure (`#69` AC 2):** Organizers must see `STICKER_PRODUCT_DISCLOSURE`, distinguishing adhesive sticker stock from paper cardstock and distinguishing sticker count from sheet, roll, or die-cut unit count.
6. **Explicit code & documentation promotion:** Flipping `VENDOR_SUPPORT_STATUS` from `"unverified"` to `"verified"` and adding the verified record to `VERIFIED_STICKER_VENDORS` in `src/customer/pages/ticket-stickers.ts`, updated alongside this document.

If live vendor research finds **no** viable sticker supplier or **no** lower-cost option after setup fees and shipping, record the findings in Section 5 with `status: "rejected"` and keep `VENDOR_SUPPORT_STATUS = "unverified"`.

---

## 2. Required Vendor Research Checklist

Every candidate supplier must have **primary-source evidence** recorded for every field in `StickerVendorSpec` before promotion from `"unverified"` to `"verified"`:

| Category | Required Field (`StickerVendorSpec`) | Acceptance Requirement |
| --- | --- | --- |
| Identity & Provenance | `vendorId`, `vendorName`, `sku` / `skuByFormat`, `researchedAt`, `sourceUrls` | Confirmed supplier product/SKU (never guessed), valid `YYYY-MM-DD` date, >= 1 primary HTTPS URL |
| Material & Adhesive | `material`, `adhesive`, `supportedFinishes` | Explicit face stock (e.g., matte vinyl / BOPP) and adhesive type; only printed finishes (`"matte"` / `"foil"`, never screen-only `"holo"`) |
| Formats & Delivery | `supportedFormats`, `dieCutSpec`, `sheetSpec`, `rollSpec` | Confirmed specs for `"die-cut"`, `"sheet"` (sheet size, margins, gutter `>= 2 × bleed`), and/or `"roll"` (`stickersPerRoll`, max dimensions, `coreDiameterIn`, `gapIn >= 2 × bleed`, `supportedUnwindDirections`) |
| Print & Artwork Rules | `bleedIn`, `safeAreaIn`, `minDpi`, `sampleAccepted` | Explicit bleed (`>= 0`), positive safe area, `minDpi >= 150` (typically `300`), and confirmed physical sample / supplier file acceptance |
| Designs & Personalization | `minStickersPerDesign`, `multiDesignSupported`, `personalizationSupported`, `personalizationCountsAsSeparateDesign`, `setupFeePerDesignMinor` | Clarify whether variable attendee names/seats are supported, whether each unique design incurs its own minimum & setup fee |
| Order & Shipping Limits | `supportedCountries`, `orderMethod`, `estimatedProductionDays` | Explicit ISO-2 destinations, order method (`"api"`, `"portal"`, `"manual-quote"`, never `"unknown"`), and production lead time range |

---

## 3. 6-Line Like-for-Like Cost Comparison Rubric

`comparePaperVsStickerQuotes()` enforces strict comparability between a `paper_tickets` quote and a `ticket_stickers` quote:

### Mandatory All-In Cost Lines

Every quote must report integer minor units (e.g., USD cents) for all six categories:

1. **Printing / production** (`printingMinor`)
2. **Setup, plate, die-cut, or finishing** (`setupAndFinishingMinor`)
3. **Packaging / handling** (`packagingMinor`)
4. **Shipping** (`shippingMinor`)
5. **Taxes / duties** (`taxesMinor` — `null` if unknown)
6. **Platform / supplier / payment fees** (`feesMinor` — `null` if unknown)

If `taxesMinor` or `feesMinor` is `null` on either quote, the comparator returns `status: "incomplete_costs"`, `hasVerifiedSaving: false`, `savingsMinor: 0`, and `displaySavingBadge: null`, disclosing missing lines in `comparisonGaps`.

### Mandatory Like-for-Like Parity & Freshness Rules

A saving badge is **never** shown when any of the following hold:

- **Missing or invalid quote** (`missing_quote`, `invalid_quote`)
- **Stale / expired quote** (`stale_quote`: `expiresAtMs <= nowMs` or age exceeds `maxQuoteAgeMs`)
- **Mismatched comparison** (`mismatched_comparison`):
  - Currency mismatch (`currency_mismatch`)
  - Different ticket/sticker count (`ticket_count_mismatch`)
  - Different destination country or postal code (`destination_country_mismatch`, `destination_postal_mismatch`)
  - Different finish (`finish_mismatch`)
  - Different delivery service tier (`delivery_service_mismatch`)
  - Different dimensions (`dimension_mismatch`) or design count (`design_count_mismatch`)
  - Order selection changed after quoting (`selection_fingerprint_mismatch` — triggered by changes to vendor/SKU, format, finish, rotation/unwind layout, quantities, artwork, personalization, or delivery destination)
- **Equal or more expensive** (`no_saving`: `stickerTotalMinor >= paperTotalMinor`)

Comparisons always carry `productDifferenceNote` (contrasting adhesive sticker stock against paper cardstock) and `STICKER_PRODUCT_DISCLOSURE`.

---

## 4. Offline Foundation Behavior (`src/customer/pages/ticket-stickers.ts`)

Implemented and covered by offline synthetic unit tests without claiming live vendor support:

- **Fail-closed availability & submission gates:** `isTicketStickerOrderingEnabled()`, `evaluateTicketStickerAvailability()`, and `prepareTicketStickerFulfillmentSubmission()` all refuse ordering by default (`VENDOR_SUPPORT_STATUS = "unverified"`).
- **Three delivery formats (`die-cut`, `sheet`, `roll`):** `planTicketStickerOrder()` distinguishes `totalStickers` from `dieCutCount`, `sheetCount`, and `rollCount`, marking unused slots on partial final sheets/rolls explicitly as `status: "unused"` (`sticker: null`).
- **Per-design minimums & personalization guards:** Tracks `designCount` and `designBreakdown` per delivery group (respecting `personalizationCountsAsSeparateDesign` and `multiDesignSupported`), rejecting batches below `minStickersPerDesign` or with unsupported personalization.
- **Strict `#67` delivery-group isolation:** Reuses `validateShippingAddress` and `DeliveryMode = "shared" | "participant"`. Reserves explicit `deliveryGroupId`s before auto-allocating `grp_dest_<n>`, rejects conflicting destinations under one `deliveryGroupId`, and ensures different destinations never share a sheet, roll, or order group.
- **Strict quote-to-submission binding & idempotency:** Binds `prepareTicketStickerFulfillmentSubmission()` to `selectionFingerprint`, `format`, `totalStickers`, `designCount`, and format-specific `sheetCount`/`rollCount`/`dieCutCount`. Includes `finish`, `format`, `allowUniformRotation`, and `rollUnwindDirection` in fingerprints and idempotency keys.
- **PII-safe log projection:** `sanitizeTicketStickerPlanForLog()` strips attendee names, personalization fields, street addresses, and postal codes.

---

## 5. Vendor Research Log

| Date | Vendor | Candidate SKU | Formats | Material / Adhesive | Sample Accepted? | Like-for-Like Saving? | Status | Evidence / Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `2026-12-25` | *(none verified yet)* | `null` | *(unverified)* | *(unverified)* | No | Unverified | `unverified` | Offline foundation & research gate landed (`Refs #69`). Live vendor research, authenticated quotes, and sample acceptance remain open. |

---

## 6. Cross-Repo Dependencies & Remaining External Gates

Closing `#69` requires external/cross-repo deliverables beyond this offline foundation:

- **Live vendor research & sample evidence:** Dated primary-source supplier specs for die-cut/sheet/roll stickers, 6-line like-for-like quotes vs paper tickets, and physical sample acceptance.
- **`getticketstub.com #67`:** Organizer bulk-order checkout integration once a verified sticker supplier exists.
- **`print-production #6`, `#11`:** Sticker templates (cutlines/kiss-cut layers, sheet/roll imposition exports) and commercial preflight validation.
- **`fulfillment-connectors #8`, `#9`, `#10`:** Authenticated supplier capability snapshots, destination-specific sticker quotes, and fulfillment submission/package validation.

### Offline Check Command

```bash
ct-ci run -- node --test tests/ticket-stickers.test.mjs
```
