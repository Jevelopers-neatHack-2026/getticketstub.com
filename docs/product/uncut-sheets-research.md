# Uncut Ticket Sheets — Vendor Research Gate & Comparison Rubric

- **Feature issue:** `getticketstub.com #68` (Post-deployment P2)
- **Current status:** `VENDOR_SUPPORT_STATUS = "unverified"` (**ordering disabled / fail-closed**)
- **Last reviewed:** `2026-12-25`
- **Offline foundation module:** [`src/customer/pages/uncut-sheets.ts`](../../src/customer/pages/uncut-sheets.ts)
- **Offline verification suite:** [`tests/uncut-sheets.test.mjs`](../../tests/uncut-sheets.test.mjs)

> **Honesty notice:** No live vendor research, authenticated supplier quote, or physical sample order has been performed as of `2026-12-25`. `VERIFIED_UNCUT_SHEET_VENDORS` is intentionally empty (`[]`), `isUncutSheetOrderingEnabled()` returns `false` by default, and no supplier SKU or cost saving is claimed.

---

## 1. Fail-Closed Enablement Gate

Uncut ticket sheets may **not** be offered to organizers or submitted to a fulfillment supplier until **all** of the following conditions are satisfied and checked into this repository:

1. **Dated, verified vendor record (`#68` AC 1):** At least one supplier confirms it produces and ships **intact uncut sheets** without cutting individual tickets, with every physical, artwork, quantity, region, and order-path field documented from primary sources (`status: "verified"`, ISO `researchedAt`, HTTPS `sourceUrls`, `confirmsIntactUncutDelivery: true`).
2. **Physical sample or equivalent supplier acceptance evidence (`#68` Validation Plan):** A sample sheet order or written supplier file-acceptance verification confirms intact delivery and print accuracy (`sampleAccepted: true`).
3. **Current like-for-like lower-cost comparison (`#68` AC 2 & AC 6):** An unexpired comparison against individually cut tickets proves a strictly lower all-in delivered price (`status: "verified_saving"`, `uncutTotalMinor < cutTotalMinor`) across the exact same ticket count, stock, finish, destination, and delivery service, including printing, setup/finishing, packaging, shipping, taxes, and fees.
4. **Print preflight & imposition integrity (`#68` AC 4 & AC 5):** Every sheet passes `runUncutSheetPreflight()` (dimensions, margins, bleed, safe area, gutter `>= 2 × bleed`, resolution, optional duplex alignment/registration tolerance, and per-group sheet minimums/maximums) and `verifyImpositionIntegrity()`.
5. **Explicit customer self-separation disclosure (`#68` AC 3):** Organizers must see and acknowledge `SELF_SEPARATION_DISCLOSURE` stating that they will cut or separate the individual tickets after delivery.
6. **Explicit code & documentation promotion:** Flipping `VENDOR_SUPPORT_STATUS` from `"unverified"` to `"verified"` and adding the verified record to `VERIFIED_UNCUT_SHEET_VENDORS` in `src/customer/pages/uncut-sheets.ts`, updated alongside this document.

If live vendor research finds **no** viable supplier or **no** lower-cost option after fees and shipping, record the findings in Section 5 with `status: "rejected"` and keep `VENDOR_SUPPORT_STATUS = "unverified"`.

---

## 2. Required Vendor Research Checklist

Every candidate supplier must have **primary-source evidence** recorded for every field in `UncutSheetVendorSpec` before promotion from `"unverified"` to `"verified"`:

| Category | Required Field (`UncutSheetVendorSpec`) | Acceptance Requirement |
| --- | --- | --- |
| Identity & Provenance | `vendorId`, `vendorName`, `sku`, `researchedAt`, `sourceUrls` | Confirmed supplier product/SKU (never guessed), valid `YYYY-MM-DD` date, >= 1 primary HTTPS URL |
| Product Delivery | `confirmsIntactUncutDelivery`, `sampleAccepted` | Explicit confirmation that sheets ship intact without individual ticket cutting + supplier sample/acceptance evidence |
| Sheet Geometry | `sheet.widthIn`, `sheet.heightIn`, `margins.{top,right,bottom,left}In` | Positive canonical inches (converted at exact `25.4 mm/in` for display), non-printable gripper/edge margins leave positive printable area |
| Bleed & Safe Area | `bleedIn`, `safeAreaIn`, `minDpi` | Explicit supplier bleed (`>= 0`), positive interior safe-area inset, minimum DPI (`>= 150`, typically `300`) |
| Cut Guides & Gutter | `cutGuides.permitted`, `cutGuides.gutterIn`, `markLengthIn`, `markOffsetIn` | Confirm whether printed crop/cut marks are allowed; gutter must be `>= 2 × bleedIn` so adjacent bleeds never overlap; mark offset `>= bleedIn` |
| Duplex / Front-Back | `duplex.supported`, `duplex.registrationToleranceIn`, `duplex.flipAxis` | Only `true` when supplier confirms aligned front/back sheet printing; requires positive registration tolerance and explicit `"long-edge"` or `"short-edge"` flip axis |
| Stock & Finishes | `stock`, `supportedFinishes` | Explicit paper stock/weight/caliper; only verified printed finishes (screen-only `"holo"` is never allowed) |
| Order Limits | `minSheetsPerOrder`, `maxSheetsPerOrder` | Integer minimum (`>= 1`) applied per supplier order / delivery group; explicit cap or `null` if unbounded |
| Fulfillment Path | `supportedCountries`, `orderMethod` | Explicit ISO-2 destination country list; order path must be `"api"`, `"portal"`, or `"manual-quote"` (never `"unknown"`) |

---

## 3. Like-for-Like Cost Comparison Rubric

`compareCutVsUncutQuotes()` enforces strict comparability between a `cut_tickets` quote and an `uncut_sheets` quote:

### Mandatory All-In Cost Lines

Every quote must report integer minor units (e.g., USD cents) for all six categories:

1. **Printing / production** (`printingMinor`)
2. **Setup, plate, cutting, or finishing** (`setupAndFinishingMinor`)
3. **Packaging / handling** (`packagingMinor`)
4. **Shipping** (`shippingMinor`)
5. **Taxes / duties** (`taxesMinor` — `null` if unknown)
6. **Platform / supplier / payment fees** (`feesMinor` — `null` if unknown)

If `taxesMinor` or `feesMinor` is `null` on either quote, the comparator returns `status: "incomplete_costs"`, `hasVerifiedSaving: false`, `savingsMinor: 0`, and `displaySavingBadge: null`, disclosing the missing cost lines in `comparisonGaps`.

### Mandatory Like-for-Like Parity & Freshness Rules

A saving badge is **never** shown when any of the following hold:

- **Missing or invalid quote** (`missing_quote`, `invalid_quote`)
- **Stale / expired quote** (`stale_quote`: `expiresAtMs <= nowMs` or age exceeds `maxQuoteAgeMs`)
- **Mismatched comparison** (`mismatched_comparison`):
  - Currency mismatch (`currency_mismatch`)
  - Different ticket count (`ticket_count_mismatch`)
  - Different destination country or postal code (`destination_country_mismatch`, `destination_postal_mismatch`)
  - Different paper stock or finish (`stock_mismatch`, `finish_mismatch`)
  - Different delivery service tier (`delivery_service_mismatch`)
  - Order selection changed after quoting (`selection_fingerprint_mismatch` — triggered by any change to vendor/SKU, finish, quantities, artwork hash, personalization, or delivery destination)
- **Equal or more expensive** (`no_saving`: `uncutTotalMinor >= cutTotalMinor`)

Even when `status === "verified_saving"`, the comparison always carries `SELF_SEPARATION_DISCLOSURE` so organizers understand the labor trade-off (self-cutting after delivery).

---

## 4. Offline Foundation Behavior (`src/customer/pages/uncut-sheets.ts`)

Implemented and covered by offline unit tests without claiming live vendor support:

- **Fail-closed availability & submission gates:** `isUncutSheetOrderingEnabled()`, `evaluateUncutSheetAvailability()`, and `prepareUncutSheetFulfillmentSubmission()` all refuse ordering by default (`VENDOR_SUPPORT_STATUS = "unverified"`).
- **Strict delivery-group isolation:** Integrates with `#67` (`DeliveryMode = "shared" | "participant"` and `validateShippingAddress`). Tickets bound to different delivery destinations never share a sheet, and conflicting explicit `deliveryGroupId` assignments are rejected.
- **Exact ticket & personalization fidelity:** `imposeUncutSheetOrder()` computes `ticketsPerSheet`, `sheetCount`, `totalTickets`, `occupiedSlots`, `unusedSlots`, and per-slot coordinates (including optional uniform `90°` sheet rotation when higher yield and mirrored back-side trim boxes for vendor-supported duplex). Partially filled final sheets mark spare slots explicitly as `status: "unused"` (`ticket: null`) — **0 omitted tickets and 0 unintended duplicates**, verified independently by `verifyImpositionIntegrity()`.
- **Deterministic sheet-to-order idempotency:** SHA-256 `contentHash`, `sheetId`, `groupIdempotencyKey`, `orderIdempotencyKey`, `selectionFingerprint`, and `sheetToOrderMap` keep retries idempotent so repeated submissions never duplicate supplier orders.
- **PII-safe log projection:** `sanitizeUncutSheetPlanForLog()` strips attendee names, street addresses, and postal codes from logs and test evidence.

---

## 5. Vendor Research Log

| Date | Vendor | Candidate SKU | Intact Uncut Confirmed? | Sample Accepted? | Like-for-Like Saving? | Status | Evidence / Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `2026-12-25` | *(none verified yet)* | `null` | No | No | Unverified | `unverified` | Offline foundation & research gate landed (`Refs #68`). Live vendor research, authenticated quotes, and sample acceptance remain open. |

---

## 6. Cross-Repo Dependencies & Remaining External Gates

Closing `#68` requires external/cross-repo deliverables beyond this offline foundation:

- **Live vendor research & sample evidence:** Dated primary-source supplier specs, like-for-like delivered quotes, and intact-sheet sample acceptance.
- **`getticketstub.com #67`:** Organizer bulk-order checkout integration once a verified uncut-sheet supplier exists.
- **`print-production #6`, `#11`, `#13`:** Production PDF sheet imposition exports (TrimBox/BleedBox/crop marks), commercial press preflight, and personalized batch rendering.
- **`fulfillment-connectors #8`, `#9`, `#10`:** Authenticated supplier capability snapshots, live destination-specific quotes, and fulfillment submission/package validation.

### Offline Check Command

```bash
ct-ci run -- node --test tests/uncut-sheets.test.mjs
```
