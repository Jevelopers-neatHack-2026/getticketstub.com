// Pure offline foundation for organizer uncut ticket sheets (issue #68).
// Safe on both browser and server (no "use client", no DOM/storage/Node-only APIs, never imports live fulfillment SDKs).
//
// STRICT HONESTY & FAIL-CLOSED POLICY:
// - Vendor availability, supported uncut-sheet SKUs, and like-for-like cost savings are currently UNVERIFIED.
// - VENDOR_SUPPORT_STATUS defaults to "unverified" and VERIFIED_UNCUT_SHEET_VENDORS is intentionally empty.
// - Customer ordering and supplier submission stay refused (isUncutSheetOrderingEnabled() === false) until:
//   (1) a dated primary-source vendor research record confirms intact uncut delivery, specs, limits, order path, and sample acceptance, AND
//   (2) a current, unexpired like-for-like quote comparison proves a lower all-in delivered cost vs individually cut tickets.
import { sha256Hex } from "@/customer/studio/generation/art-identity";
import type { Finish } from "@/customer/studio/types";
import {
  SUPPORTED_SHIPPING_COUNTRIES,
  validateShippingAddress,
  type DeliveryMode,
  type ShippingAddress,
  type SupportedCountry,
} from "./bulk-orders";

export const UNCUT_SHEETS_SPEC_VERSION = "2026-12-25.1";

/** Verification status of supplier support for intact uncut ticket sheets. */
export type UncutSheetVendorStatus = "unverified" | "verified" | "rejected";

/** Global rollout status. Stays "unverified" until live vendor research + savings proof are checked in. */
export const VENDOR_SUPPORT_STATUS: UncutSheetVendorStatus = "unverified";

/** Confirmed uncut-sheet vendor records. Intentionally empty while VENDOR_SUPPORT_STATUS is "unverified". */
export const VERIFIED_UNCUT_SHEET_VENDORS: readonly UncutSheetVendorSpec[] = Object.freeze([]);

/** Mandatory customer disclosure whenever uncut sheets are previewed, quoted, or ordered. */
export const SELF_SEPARATION_DISCLOSURE =
  "Tickets are printed together on intact uncut sheets. You will cut or separate the individual tickets after delivery.";

export type UncutSheetOrderMethod = "api" | "portal" | "manual-quote" | "unknown";
export type DuplexFlipAxis = "long-edge" | "short-edge";

export interface SheetDimensionsIn {
  widthIn: number;
  heightIn: number;
}

export interface SheetMarginsIn {
  topIn: number;
  rightIn: number;
  bottomIn: number;
  leftIn: number;
}

export interface CutGuideSpec {
  /** Whether printed crop/cut marks are permitted by the supplier on intact sheets. */
  permitted: boolean;
  /** Minimum spacing between adjacent ticket trim edges in inches. Must be >= 2 * bleedIn when bleedIn > 0. */
  gutterIn: number;
  /** Crop mark length in inches when permitted. */
  markLengthIn?: number;
  /** Crop mark offset outside the trim edge in inches when permitted (must be >= bleedIn). */
  markOffsetIn?: number;
}

export interface DuplexSpec {
  /** True ONLY when the supplier confirms front/back aligned printing on intact uncut sheets. */
  supported: boolean;
  /** Guaranteed front/back registration tolerance in inches (required positive finite value when supported). */
  registrationToleranceIn: number | null;
  /** Sheet flip axis for double-sided imposition when supported. */
  flipAxis: DuplexFlipAxis | null;
}

export interface UncutSheetVendorSpec {
  vendorId: string;
  vendorName: string;
  /** Confirmed supplier SKU for intact uncut sheets. Null while unverified. Never guessed. */
  sku: string | null;
  status: UncutSheetVendorStatus;
  /** ISO YYYY-MM-DD research verification date, or null while unverified. */
  researchedAt: string | null;
  /** Primary HTTPS evidence links (supplier spec page, quote/sample documentation). */
  sourceUrls: readonly string[];
  /** Explicit confirmation that the supplier ships intact sheets without cutting individual tickets. */
  confirmsIntactUncutDelivery: boolean;
  /** Finished sheet dimensions in canonical inches. */
  sheet: SheetDimensionsIn;
  /** Non-printable edge/gripper margins around the sheet perimeter in inches. */
  margins: SheetMarginsIn;
  /** Required outer bleed per side in inches. */
  bleedIn: number;
  /** Required interior safe-area inset from trim edge in inches. */
  safeAreaIn: number;
  /** Minimum effective resolution required in DPI. */
  minDpi: number;
  cutGuides: CutGuideSpec;
  duplex: DuplexSpec;
  /** Paper stock description (weight/caliper/type). Null if unverified. */
  stock: string | null;
  /** Verified printed finishes (never includes screen-only effects such as "holo"). */
  supportedFinishes: readonly Finish[];
  /** Minimum sheets required per supplier order / delivery group. */
  minSheetsPerOrder: number;
  /** Maximum sheets allowed per supplier order / delivery group, or null if unbounded. */
  maxSheetsPerOrder: number | null;
  /** Supported destination countries (ISO-2 uppercase). */
  supportedCountries: readonly SupportedCountry[];
  orderMethod: UncutSheetOrderMethod;
  /** True only after a physical sample or equivalent supplier acceptance evidence is recorded. */
  sampleAccepted: boolean;
  notes?: string;
}

export interface TicketPersonalization {
  attendeeName: string;
  seat?: string;
  extra?: string;
  fields?: Readonly<Record<string, string>>;
}

export interface UncutSheetTicketItem {
  /** Stable participant / roster row identifier (from #67 organizer bulk orders). */
  rowId: string;
  /** Approved stub / ticket artifact identifier. */
  stubId: string;
  /** Immutable approved artwork/composition hash bound to this ticket. */
  artworkHash: string;
  /** Exact number of copies requested for this ticket (positive integer >= 1). */
  quantity: number;
  /** Personalized attendee details preserved verbatim on every copy. */
  personalization: TicketPersonalization;
  /** Requested finished ticket trim dimensions in canonical inches. */
  trimIn: SheetDimensionsIn;
  /** Bleed provided by the ticket artwork on each edge in inches. */
  bleedIn: number;
  /** Safe-area inset respected by ticket text and critical artwork in inches. */
  safeAreaIn: number;
  /** Effective artwork resolution at final trim size in DPI. */
  effectiveDpi: number;
  /** Whether the ticket requires double-sided (front/back) printing. */
  duplexRequested: boolean;
  /** Optional explicit delivery group ID (must share one identical destination address). */
  deliveryGroupId?: string;
  /** Destination postal address used in participant delivery mode. */
  destination?: ShippingAddress;
}

export interface SheetBoxIn {
  xIn: number;
  yIn: number;
  widthIn: number;
  heightIn: number;
}

export interface OccupiedSlotTicket {
  rowId: string;
  stubId: string;
  artworkHash: string;
  /** 1-indexed copy number within this item's requested quantity. */
  copyIndex: number;
  quantityOfItem: number;
  personalization: TicketPersonalization;
  duplexRequested: boolean;
}

export type SheetSlotAssignment =
  | {
      status: "occupied";
      slotIndex: number;
      row: number;
      col: number;
      rotationDeg: 0 | 90;
      trimBoxIn: SheetBoxIn;
      bleedBoxIn: SheetBoxIn;
      safeAreaBoxIn: SheetBoxIn;
      backTrimBoxIn: SheetBoxIn | null;
      ticket: OccupiedSlotTicket;
    }
  | {
      status: "unused";
      slotIndex: number;
      row: number;
      col: number;
      rotationDeg: 0 | 90;
      trimBoxIn: SheetBoxIn;
      bleedBoxIn: SheetBoxIn;
      safeAreaBoxIn: SheetBoxIn;
      backTrimBoxIn: null;
      ticket: null;
    };

export interface SheetCutGuideSummary {
  enabled: boolean;
  gutterIn: number;
  markLengthIn: number;
  markOffsetIn: number;
}

export interface ImposedSheet {
  sheetId: string;
  /** 1-indexed sheet number within its delivery group. */
  sheetNumber: number;
  deliveryGroupId: string;
  destinationKey: string;
  trimIn: SheetDimensionsIn;
  rotationDeg: 0 | 90;
  cols: number;
  rows: number;
  ticketsPerSheet: number;
  occupiedSlots: number;
  unusedSlots: number;
  duplexEnabled: boolean;
  duplexFlipAxis: DuplexFlipAxis | null;
  cutGuides: SheetCutGuideSummary;
  slots: SheetSlotAssignment[];
  contentHash: string;
}

export interface SheetToOrderMappingEntry {
  sheetId: string;
  orderId: string;
  deliveryGroupId: string;
  sheetNumber: number;
  destinationCountry: SupportedCountry;
  occupiedSlots: number;
  unusedSlots: number;
  contentHash: string;
  ticketRefs: {
    slotIndex: number;
    rowId: string;
    stubId: string;
    artworkHash: string;
    copyIndex: number;
  }[];
}

export interface DeliveryGroupSheetPlan {
  deliveryGroupId: string;
  destinationKey: string;
  destination: ShippingAddress;
  country: SupportedCountry;
  totalTickets: number;
  sheetCount: number;
  /** Uniform tickets-per-sheet when all sheets in the group share one trim size; null if multiple trim sizes exist. */
  ticketsPerSheet: number | null;
  ticketsPerSheetByTrim: Record<string, number>;
  occupiedSlots: number;
  unusedSlots: number;
  minSheetsRequired: number;
  meetsMinSheets: boolean;
  sheets: ImposedSheet[];
  groupIdempotencyKey: string;
}

export interface UncutSheetImpositionPlan {
  ok: boolean;
  errors: string[];
  deliveryMode: DeliveryMode;
  vendorId: string;
  sku: string | null;
  vendorStatus: UncutSheetVendorStatus;
  totalTickets: number;
  sheetCount: number;
  /** Uniform tickets-per-sheet across the order when all sheets share one trim size; null if mixed trim sizes exist. */
  ticketsPerSheet: number | null;
  occupiedSlots: number;
  unusedSlots: number;
  groups: DeliveryGroupSheetPlan[];
  sheets: ImposedSheet[];
  sheetToOrderMap: SheetToOrderMappingEntry[];
  orderIdempotencyKey: string;
  selectionFingerprint: string;
  disclosure: string;
}

export interface SheetGridComputation {
  fits: boolean;
  cols: number;
  rows: number;
  ticketsPerSheet: number;
  rotationDeg: 0 | 90;
  cellWidthIn: number;
  cellHeightIn: number;
  effectiveGutterIn: number;
  originXIn: number;
  originYIn: number;
  printableWidthIn: number;
  printableHeightIn: number;
}

export type UncutSheetGateBlockReason =
  | "global_support_unverified"
  | "missing_vendor_spec"
  | "vendor_not_verified"
  | "invalid_vendor_spec"
  | "missing_supplier_sample_evidence"
  | "missing_savings_comparison"
  | "savings_comparison_stale"
  | "savings_not_verified";

export type UncutSheetAvailabilityGate =
  | {
      enabled: true;
      status: "verified";
      vendorId: string;
      sku: string;
      researchedAt: string;
      disclosure: string;
      savingsMinor: number;
      savingsPerTicketMinor: number;
    }
  | {
      enabled: false;
      status: UncutSheetVendorStatus;
      reasons: UncutSheetGateBlockReason[];
      message: string;
    };

export interface UncutSheetAvailabilityInput {
  /** Catalog-level rollout status; defaults to VENDOR_SUPPORT_STATUS ("unverified"). */
  supportStatus?: UncutSheetVendorStatus;
  vendor?: UncutSheetVendorSpec | null;
  savingsComparison?: LikeForLikeSavingsComparison | null;
  nowMs?: number;
}

export interface VendorSpecValidationResult {
  ok: boolean;
  errors: string[];
  missingSampleEvidence: boolean;
}

export type UncutSheetPreflightCode =
  | "unknown_vendor_spec"
  | "invalid_sheet_dimensions"
  | "invalid_sheet_margins"
  | "invalid_vendor_geometry"
  | "invalid_cut_guide_gutter"
  | "invalid_cut_guide_marks"
  | "invalid_vendor_quantity_limits"
  | "incomplete_vendor_spec"
  | "unsupported_finish"
  | "empty_ticket_batch"
  | "invalid_ticket_identity"
  | "invalid_ticket_quantity"
  | "invalid_ticket_dimensions"
  | "ticket_exceeds_sheet_printable_area"
  | "insufficient_bleed"
  | "insufficient_safe_area"
  | "insufficient_resolution"
  | "unsupported_duplex"
  | "unknown_duplex_tolerance"
  | "unknown_duplex_flip_axis"
  | "duplex_registration_risk"
  | "duplex_back_margin_clip"
  | "invalid_destination"
  | "unsupported_destination_country"
  | "delivery_group_destination_conflict"
  | "below_minimum_sheet_quantity"
  | "exceeds_maximum_sheet_quantity";

export interface UncutSheetPreflightIssue {
  code: UncutSheetPreflightCode;
  severity: "error";
  message: string;
  rowId?: string;
  deliveryGroupId?: string;
  field?: string;
}

export interface UncutSheetPreflightResult {
  ok: boolean;
  issues: UncutSheetPreflightIssue[];
  checkedGroups: number;
  checkedSheets: number;
  checkedTickets: number;
}

export interface CostBreakdownMinor {
  printingMinor: number;
  setupAndFinishingMinor: number;
  packagingMinor: number;
  shippingMinor: number;
  /** Taxes / duties in minor currency units, or null when unknown/unquoted. */
  taxesMinor: number | null;
  /** Platform, supplier, or payment fees in minor currency units, or null when unknown/unquoted. */
  feesMinor: number | null;
}

export interface ComparableOrderQuote {
  quoteId: string;
  productKind: "cut_tickets" | "uncut_sheets";
  supplier: string;
  sku: string | null;
  currency: string;
  ticketCount: number;
  sheetCount?: number | null;
  stock: string;
  finish: Finish;
  destinationCountry: SupportedCountry;
  destinationPostalCode: string;
  deliveryService: string;
  costs: CostBreakdownMinor;
  quotedAtMs: number;
  expiresAtMs: number;
  /** Optional selection fingerprint binding the quote to a specific product, quantity, artwork, and destination set. */
  selectionFingerprint?: string;
}

export type FairComparisonGapCode =
  | "currency_mismatch"
  | "ticket_count_mismatch"
  | "destination_country_mismatch"
  | "destination_postal_mismatch"
  | "stock_mismatch"
  | "finish_mismatch"
  | "delivery_service_mismatch"
  | "selection_fingerprint_mismatch"
  | "unknown_taxes"
  | "unknown_fees";

export interface FairComparisonGap {
  code: FairComparisonGapCode;
  message: string;
  blocksSavingClaim: boolean;
}

export type SavingsComparisonStatus =
  | "verified_saving"
  | "no_saving"
  | "missing_quote"
  | "stale_quote"
  | "mismatched_comparison"
  | "incomplete_costs"
  | "invalid_quote";

export interface LikeForLikeSavingsComparison {
  status: SavingsComparisonStatus;
  hasVerifiedSaving: boolean;
  currency: string | null;
  ticketCount: number | null;
  /** Quoted uncut-sheet count carried from the uncut quote for submission binding (null if absent). */
  uncutSheetCount: number | null;
  /** All-in cut-ticket total (null if quotes missing/invalid/incomplete). */
  cutTotalMinor: number | null;
  /** All-in uncut-sheet total (null if quotes missing/invalid/incomplete). */
  uncutTotalMinor: number | null;
  /** Sum of known cost lines (printing + setup/finishing + packaging + shipping + known taxes/fees). */
  cutKnownSubtotalMinor: number | null;
  uncutKnownSubtotalMinor: number | null;
  cutPerTicketMinor: number | null;
  uncutPerTicketMinor: number | null;
  /** Raw signed delta: cutTotalMinor - uncutTotalMinor (negative means uncut is more expensive). */
  deltaMinor: number | null;
  /** Verified positive saving in minor units; strictly 0 unless status === "verified_saving". */
  savingsMinor: number;
  /** Verified positive per-ticket saving in minor units (rounded to 2 decimal places); strictly 0 unless status === "verified_saving". */
  savingsPerTicketMinor: number;
  /** Verified saving percentage (0..100, rounded to 2 decimal places); strictly 0 unless status === "verified_saving". */
  savingsPercent: number;
  /** Customer-facing saving badge text; strictly null unless status === "verified_saving". */
  displaySavingBadge: string | null;
  comparisonGaps: FairComparisonGap[];
  expiresAtMs: number | null;
  selectionFingerprint: string | null;
  selfSeparationNote: string;
  message: string;
}

export interface UncutSheetFulfillmentRequest {
  specVersion: string;
  productKind: "uncut_ticket_sheet";
  cutByOrganizer: true;
  disclosure: string;
  orderId: string;
  vendorId: string;
  sku: string;
  finish: Finish;
  deliveryMode: DeliveryMode;
  idempotencyKey: string;
  selectionFingerprint: string;
  totalTickets: number;
  sheetCount: number;
  unusedSlots: number;
  sheetToOrderMap: SheetToOrderMappingEntry[];
  groups: {
    deliveryGroupId: string;
    groupIdempotencyKey: string;
    destination: ShippingAddress;
    country: SupportedCountry;
    sheetCount: number;
    totalTickets: number;
    unusedSlots: number;
    sheetIds: string[];
  }[];
}

export type UncutSheetSubmissionGateResult =
  | {
      ok: true;
      request: UncutSheetFulfillmentRequest;
      plan: UncutSheetImpositionPlan;
      preflight: UncutSheetPreflightResult;
      availability: Extract<UncutSheetAvailabilityGate, { enabled: true }>;
    }
  | {
      ok: false;
      stage: "order_id" | "availability" | "preflight" | "imposition" | "quote_binding";
      message: string;
      availability?: UncutSheetAvailabilityGate;
      preflight?: UncutSheetPreflightResult;
      plan?: UncutSheetImpositionPlan;
    };

// ---- Internal numeric, date, URL, and deterministic hashing helpers ----

const UNIT_SCALE = 10_000; // 0.0001 in precision to eliminate floating-point boundary drift
const MIN_REASONABLE_DPI = 150;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SUPPORTED_COUNTRY_SET = new Set<string>(SUPPORTED_SHIPPING_COUNTRIES);
const PRINTABLE_FINISH_SET = new Set<string>(["matte", "foil"]);

const toUnits = (inches: number): number => Math.round(inches * UNIT_SCALE);
const fromUnits = (units: number): number => Math.round(units) / UNIT_SCALE;
const isPosFinite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
const isNonNegFinite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
const isNonNegInt = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;

function isValidIsoDate(raw: string | null | undefined): raw is string {
  if (typeof raw !== "string" || !ISO_DATE_RE.test(raw)) return false;
  const [yStr, mStr, dStr] = raw.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isValidHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries = keys.filter((k) => obj[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`);
  return `{${entries.join(",")}}`;
}

function sha256String(input: string): string {
  return sha256Hex(new TextEncoder().encode(input));
}

function trimKeyOf(trimIn: SheetDimensionsIn | null | undefined): string {
  if (!trimIn || !isPosFinite(trimIn.widthIn) || !isPosFinite(trimIn.heightIn)) return "invalid";
  return `${fromUnits(toUnits(trimIn.widthIn))}x${fromUnits(toUnits(trimIn.heightIn))}`;
}

function clonePersonalization(p: TicketPersonalization): TicketPersonalization {
  return {
    attendeeName: p.attendeeName,
    ...(p.seat !== undefined ? { seat: p.seat } : {}),
    ...(p.extra !== undefined ? { extra: p.extra } : {}),
    ...(p.fields !== undefined ? { fields: { ...p.fields } } : {}),
  };
}

function normalizePostalForCompare(postal: string): string {
  return postal.trim().toUpperCase().replace(/[\s-]+/g, "");
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Deterministic canonical key for a normalized shipping address; distinct recipients or streets produce distinct keys. */
export function canonicalDestinationKey(address: ShippingAddress): string {
  const norm = (s: string | undefined) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return [
    address.country.trim().toUpperCase(),
    normalizePostalForCompare(address.postalCode),
    norm(address.region),
    norm(address.city),
    norm(address.line1),
    norm(address.line2),
    norm(address.recipient),
  ].join("|");
}

// ---- 1. Vendor research validation & fail-closed availability gate ----

function validateVendorGeometry(spec: UncutSheetVendorSpec): { code: UncutSheetPreflightCode; field: string; message: string }[] {
  const issues: { code: UncutSheetPreflightCode; field: string; message: string }[] = [];

  if (!spec.sheet || !isPosFinite(spec.sheet.widthIn) || !isPosFinite(spec.sheet.heightIn)) {
    issues.push({
      code: "invalid_sheet_dimensions",
      field: "sheet",
      message: "Vendor sheet width and height must be positive finite numbers in inches.",
    });
  }

  if (
    !spec.margins ||
    !isNonNegFinite(spec.margins.topIn) ||
    !isNonNegFinite(spec.margins.rightIn) ||
    !isNonNegFinite(spec.margins.bottomIn) ||
    !isNonNegFinite(spec.margins.leftIn)
  ) {
    issues.push({
      code: "invalid_sheet_margins",
      field: "margins",
      message: "Vendor sheet margins must be non-negative finite numbers.",
    });
  } else if (spec.sheet && isPosFinite(spec.sheet.widthIn) && isPosFinite(spec.sheet.heightIn)) {
    const printableW = toUnits(spec.sheet.widthIn) - toUnits(spec.margins.leftIn) - toUnits(spec.margins.rightIn);
    const printableH = toUnits(spec.sheet.heightIn) - toUnits(spec.margins.topIn) - toUnits(spec.margins.bottomIn);
    if (printableW <= 0 || printableH <= 0) {
      issues.push({
        code: "invalid_sheet_margins",
        field: "margins",
        message: "Vendor sheet margins leave zero printable area.",
      });
    }
  }

  if (!isNonNegFinite(spec.bleedIn) || !isPosFinite(spec.safeAreaIn)) {
    issues.push({
      code: "invalid_vendor_geometry",
      field: "bleedIn",
      message: "Vendor bleed must be finite >= 0 and safe area must be finite > 0.",
    });
  }

  if (!isPosFinite(spec.minDpi) || spec.minDpi < MIN_REASONABLE_DPI) {
    issues.push({
      code: "invalid_vendor_geometry",
      field: "minDpi",
      message: `Vendor minimum DPI must be a finite number >= ${MIN_REASONABLE_DPI}.`,
    });
  }

  if (!spec.cutGuides || !isNonNegFinite(spec.cutGuides.gutterIn)) {
    issues.push({
      code: "invalid_cut_guide_gutter",
      field: "cutGuides.gutterIn",
      message: "Vendor inter-ticket gutter must be a non-negative finite number.",
    });
  } else if (isNonNegFinite(spec.bleedIn) && toUnits(spec.cutGuides.gutterIn) < 2 * toUnits(spec.bleedIn)) {
    issues.push({
      code: "invalid_cut_guide_gutter",
      field: "cutGuides.gutterIn",
      message: `Inter-ticket gutter (${spec.cutGuides.gutterIn} in) must be at least 2 × bleed (${2 * spec.bleedIn} in) to prevent overlapping bleed.`,
    });
  }

  if (spec.cutGuides?.permitted) {
    const markLen = spec.cutGuides.markLengthIn ?? 0;
    const markOff = spec.cutGuides.markOffsetIn ?? spec.bleedIn;
    if (!isNonNegFinite(markLen) || !isNonNegFinite(markOff)) {
      issues.push({
        code: "invalid_cut_guide_marks",
        field: "cutGuides",
        message: "Permitted cut-guide mark length and offset must be non-negative finite numbers.",
      });
    } else if (isNonNegFinite(spec.bleedIn) && toUnits(markOff) < toUnits(spec.bleedIn)) {
      issues.push({
        code: "invalid_cut_guide_marks",
        field: "cutGuides.markOffsetIn",
        message: `Cut-guide mark offset (${markOff} in) must be at least bleed (${spec.bleedIn} in) so marks do not print inside bleed artwork.`,
      });
    }
  }

  if (!Number.isInteger(spec.minSheetsPerOrder) || spec.minSheetsPerOrder < 1) {
    issues.push({
      code: "invalid_vendor_quantity_limits",
      field: "minSheetsPerOrder",
      message: "Vendor minSheetsPerOrder must be a whole number >= 1.",
    });
  }
  if (
    spec.maxSheetsPerOrder !== null &&
    (!Number.isInteger(spec.maxSheetsPerOrder) || spec.maxSheetsPerOrder < spec.minSheetsPerOrder)
  ) {
    issues.push({
      code: "invalid_vendor_quantity_limits",
      field: "maxSheetsPerOrder",
      message: "Vendor maxSheetsPerOrder must be null or a whole number >= minSheetsPerOrder.",
    });
  }

  if (!spec.stock || !spec.stock.trim()) {
    issues.push({
      code: "incomplete_vendor_spec",
      field: "stock",
      message: "Vendor stock specification is unknown.",
    });
  }
  if (spec.orderMethod === "unknown") {
    issues.push({
      code: "incomplete_vendor_spec",
      field: "orderMethod",
      message: "Vendor order path is unknown.",
    });
  }
  if (!Array.isArray(spec.supportedCountries) || spec.supportedCountries.length === 0) {
    issues.push({
      code: "incomplete_vendor_spec",
      field: "supportedCountries",
      message: "Vendor supported shipping destinations are unknown.",
    });
  } else if (spec.supportedCountries.some((c) => !SUPPORTED_COUNTRY_SET.has(c))) {
    issues.push({
      code: "incomplete_vendor_spec",
      field: "supportedCountries",
      message: `Vendor supportedCountries contains an unrecognized destination code. Supported codes: ${SUPPORTED_SHIPPING_COUNTRIES.join(", ")}.`,
    });
  }
  if (!Array.isArray(spec.supportedFinishes) || spec.supportedFinishes.length === 0) {
    issues.push({
      code: "incomplete_vendor_spec",
      field: "supportedFinishes",
      message: "Vendor supported printed finishes are unknown.",
    });
  } else if (spec.supportedFinishes.includes("holo")) {
    issues.push({
      code: "unsupported_finish",
      field: "supportedFinishes",
      message: 'Screen-only finish "holo" cannot be listed as a verified printed sheet finish.',
    });
  } else if (spec.supportedFinishes.some((f) => !PRINTABLE_FINISH_SET.has(f))) {
    issues.push({
      code: "unsupported_finish",
      field: "supportedFinishes",
      message: "Vendor supportedFinishes contains an unsupported finish value.",
    });
  }

  return issues;
}

/** Validates whether a vendor research record is complete, dated, and verified for uncut-sheet production. */
export function validateVendorSpec(spec: UncutSheetVendorSpec | null | undefined): VendorSpecValidationResult {
  if (!spec || typeof spec !== "object") {
    return { ok: false, errors: ["Vendor specification is missing."], missingSampleEvidence: true };
  }
  const errors: string[] = [];
  if (!spec.vendorId?.trim()) errors.push("Vendor ID is required.");
  if (!spec.vendorName?.trim()) errors.push("Vendor name is required.");
  if (spec.status !== "verified") errors.push(`Vendor status is "${spec.status}", not "verified".`);
  if (!spec.sku || !spec.sku.trim()) errors.push("Confirmed supplier SKU is required.");
  if (!isValidIsoDate(spec.researchedAt)) errors.push("A valid YYYY-MM-DD vendor research date is required.");
  if (!Array.isArray(spec.sourceUrls) || spec.sourceUrls.length === 0 || !spec.sourceUrls.every(isValidHttpsUrl)) {
    errors.push("At least one valid HTTPS primary evidence URL is required.");
  }
  if (spec.confirmsIntactUncutDelivery !== true) {
    errors.push("Vendor record must explicitly confirm intact uncut-sheet delivery.");
  }
  const missingSampleEvidence = spec.sampleAccepted !== true;
  if (missingSampleEvidence) {
    errors.push("Supplier sample or equivalent intact-sheet acceptance evidence is required before enabling ordering.");
  }
  for (const issue of validateVendorGeometry(spec)) {
    errors.push(issue.message);
  }
  if (spec.duplex?.supported) {
    if (!isPosFinite(spec.duplex.registrationToleranceIn)) {
      errors.push("Duplex-capable vendor must record a positive finite front/back registration tolerance.");
    }
    if (spec.duplex.flipAxis !== "long-edge" && spec.duplex.flipAxis !== "short-edge") {
      errors.push('Duplex-capable vendor must specify flipAxis ("long-edge" or "short-edge").');
    }
  }
  return { ok: errors.length === 0, errors, missingSampleEvidence };
}

/**
 * Evaluates the fail-closed availability gate for uncut ticket sheets (#68 AC 1 & AC 2).
 * Defaults to disabled ("unverified") and refuses ordering unless BOTH:
 * 1. A dated, verified vendor spec confirming intact uncut delivery and supplier acceptance exists, AND
 * 2. A current, unexpired like-for-like quote comparison proves a lower all-in cost vs individually cut tickets.
 */
export function evaluateUncutSheetAvailability(input: UncutSheetAvailabilityInput = {}): UncutSheetAvailabilityGate {
  const supportStatus = input.supportStatus ?? VENDOR_SUPPORT_STATUS;
  const nowMs = input.nowMs ?? Date.now();
  const reasons: UncutSheetGateBlockReason[] = [];

  if (supportStatus !== "verified") {
    reasons.push("global_support_unverified");
  }

  const vendor = input.vendor ?? null;
  if (!vendor) {
    reasons.push("missing_vendor_spec");
  } else {
    if (vendor.status !== "verified") reasons.push("vendor_not_verified");
    const check = validateVendorSpec(vendor);
    if (!check.ok) {
      if (check.missingSampleEvidence) reasons.push("missing_supplier_sample_evidence");
      if (check.errors.length > (check.missingSampleEvidence ? 1 : 0) || !check.missingSampleEvidence) {
        reasons.push("invalid_vendor_spec");
      }
    }
  }

  const comparison = input.savingsComparison ?? null;
  if (!comparison) {
    reasons.push("missing_savings_comparison");
  } else if (
    typeof comparison.expiresAtMs !== "number" ||
    !Number.isFinite(comparison.expiresAtMs) ||
    comparison.expiresAtMs <= nowMs
  ) {
    reasons.push("savings_comparison_stale");
  } else if (
    comparison.status !== "verified_saving" ||
    !comparison.hasVerifiedSaving ||
    !isPosFinite(comparison.savingsMinor) ||
    comparison.cutTotalMinor === null ||
    comparison.uncutTotalMinor === null ||
    comparison.uncutTotalMinor >= comparison.cutTotalMinor ||
    comparison.comparisonGaps.some((g) => g.blocksSavingClaim)
  ) {
    reasons.push("savings_not_verified");
  }

  if (reasons.length > 0 || !vendor || !vendor.sku || !vendor.researchedAt || !comparison) {
    const uniqueReasons = [...new Set(reasons)];
    return {
      enabled: false,
      status: supportStatus === "verified" ? (vendor?.status ?? "unverified") : supportStatus,
      reasons: uniqueReasons,
      message:
        "Uncut ticket sheets are unavailable until dated vendor research confirms an intact-sheet supplier and a current like-for-like quote proves lower delivered cost.",
    };
  }

  return {
    enabled: true,
    status: "verified",
    vendorId: vendor.vendorId,
    sku: vendor.sku,
    researchedAt: vendor.researchedAt,
    disclosure: SELF_SEPARATION_DISCLOSURE,
    savingsMinor: comparison.savingsMinor,
    savingsPerTicketMinor: comparison.savingsPerTicketMinor,
  };
}

/** Convenience fail-closed boolean gate: defaults to false ("unverified"). */
export function isUncutSheetOrderingEnabled(input?: UncutSheetAvailabilityInput): boolean {
  return evaluateUncutSheetAvailability(input).enabled;
}

// ---- 2. Deterministic Sheet Grid & Imposition Engine ----

function gridForOrientation(
  vendor: UncutSheetVendorSpec,
  cellWIn: number,
  cellHIn: number,
  rotationDeg: 0 | 90,
): SheetGridComputation {
  const sheetW = toUnits(vendor.sheet.widthIn);
  const sheetH = toUnits(vendor.sheet.heightIn);
  const marginL = toUnits(vendor.margins.leftIn);
  const marginR = toUnits(vendor.margins.rightIn);
  const marginT = toUnits(vendor.margins.topIn);
  const marginB = toUnits(vendor.margins.bottomIn);
  const bleed = toUnits(vendor.bleedIn);
  const gutter = Math.max(toUnits(vendor.cutGuides.gutterIn), 2 * bleed);
  const cellW = toUnits(cellWIn);
  const cellH = toUnits(cellHIn);

  const printableW = sheetW - marginL - marginR;
  const printableH = sheetH - marginT - marginB;
  const usableW = printableW - 2 * bleed;
  const usableH = printableH - 2 * bleed;

  if (cellW <= 0 || cellH <= 0 || usableW < cellW || usableH < cellH) {
    return {
      fits: false,
      cols: 0,
      rows: 0,
      ticketsPerSheet: 0,
      rotationDeg,
      cellWidthIn: fromUnits(cellW),
      cellHeightIn: fromUnits(cellH),
      effectiveGutterIn: fromUnits(gutter),
      originXIn: fromUnits(marginL + bleed),
      originYIn: fromUnits(marginT + bleed),
      printableWidthIn: fromUnits(Math.max(0, printableW)),
      printableHeightIn: fromUnits(Math.max(0, printableH)),
    };
  }

  const cols = Math.floor((usableW + gutter) / (cellW + gutter));
  const rows = Math.floor((usableH + gutter) / (cellH + gutter));
  const ticketsPerSheet = cols * rows;

  const gridW = cols * cellW + (cols - 1) * gutter;
  const gridH = rows * cellH + (rows - 1) * gutter;
  const minOriginX = marginL + bleed;
  const maxOriginX = sheetW - marginR - bleed - gridW;
  const minOriginY = marginT + bleed;
  const maxOriginY = sheetH - marginB - bleed - gridH;
  const idealOriginX = Math.round((sheetW - gridW) / 2);
  const idealOriginY = Math.round((sheetH - gridH) / 2);
  const originX = Math.min(Math.max(idealOriginX, minOriginX), maxOriginX);
  const originY = Math.min(Math.max(idealOriginY, minOriginY), maxOriginY);

  return {
    fits: ticketsPerSheet > 0,
    cols,
    rows,
    ticketsPerSheet,
    rotationDeg,
    cellWidthIn: fromUnits(cellW),
    cellHeightIn: fromUnits(cellH),
    effectiveGutterIn: fromUnits(gutter),
    originXIn: fromUnits(originX),
    originYIn: fromUnits(originY),
    printableWidthIn: fromUnits(printableW),
    printableHeightIn: fromUnits(printableH),
  };
}

/**
 * Computes the optimal uniform imposition grid on a vendor sheet for a finished ticket trim size.
 * Evaluates unrotated (0°) and, when allowUniformRotation is true (default), uniform 90° rotation,
 * selecting the higher ticket yield (breaking ties in favor of 0°).
 */
export function computeSheetGrid(
  vendor: UncutSheetVendorSpec,
  trimIn: SheetDimensionsIn,
  options: { allowUniformRotation?: boolean } = {},
): SheetGridComputation {
  const unrotated = gridForOrientation(vendor, trimIn.widthIn, trimIn.heightIn, 0);
  if (options.allowUniformRotation === false || toUnits(trimIn.widthIn) === toUnits(trimIn.heightIn)) {
    return unrotated;
  }
  const rotated = gridForOrientation(vendor, trimIn.heightIn, trimIn.widthIn, 90);
  if (rotated.ticketsPerSheet > unrotated.ticketsPerSheet) return rotated;
  return unrotated;
}

function mirrorBackTrimBox(
  vendor: UncutSheetVendorSpec,
  frontBox: SheetBoxIn,
  flipAxis: DuplexFlipAxis,
): SheetBoxIn {
  const sheetW = toUnits(vendor.sheet.widthIn);
  const sheetH = toUnits(vendor.sheet.heightIn);
  const x = toUnits(frontBox.xIn);
  const y = toUnits(frontBox.yIn);
  const w = toUnits(frontBox.widthIn);
  const h = toUnits(frontBox.heightIn);

  // Landscape sheet (width >= height): long edge is horizontal -> long-edge flip mirrors Y, short-edge mirrors X.
  // Portrait sheet (height > width): long edge is vertical -> long-edge flip mirrors X, short-edge mirrors Y.
  const isLandscapeSheet = sheetW >= sheetH;
  const mirrorX = (isLandscapeSheet && flipAxis === "short-edge") || (!isLandscapeSheet && flipAxis === "long-edge");

  return {
    xIn: fromUnits(mirrorX ? sheetW - (x + w) : x),
    yIn: fromUnits(mirrorX ? y : sheetH - (y + h)),
    widthIn: frontBox.widthIn,
    heightIn: frontBox.heightIn,
  };
}

function backBoxFitsSheetMargins(vendor: UncutSheetVendorSpec, backTrimBox: SheetBoxIn): boolean {
  const bleed = toUnits(vendor.bleedIn);
  const minX = toUnits(vendor.margins.leftIn);
  const maxX = toUnits(vendor.sheet.widthIn) - toUnits(vendor.margins.rightIn);
  const minY = toUnits(vendor.margins.topIn);
  const maxY = toUnits(vendor.sheet.heightIn) - toUnits(vendor.margins.bottomIn);

  const bx1 = toUnits(backTrimBox.xIn) - bleed;
  const bx2 = toUnits(backTrimBox.xIn) + toUnits(backTrimBox.widthIn) + bleed;
  const by1 = toUnits(backTrimBox.yIn) - bleed;
  const by2 = toUnits(backTrimBox.yIn) + toUnits(backTrimBox.heightIn) + bleed;

  return bx1 >= minX && bx2 <= maxX && by1 >= minY && by2 <= maxY;
}

interface ResolvedDeliveryGroup {
  deliveryGroupId: string;
  destinationKey: string;
  destination: ShippingAddress;
  country: SupportedCountry;
  items: UncutSheetTicketItem[];
}

function partitionDeliveryGroups(input: {
  items: readonly UncutSheetTicketItem[];
  deliveryMode: DeliveryMode;
  sharedAddress?: ShippingAddress;
}): { ok: true; groups: ResolvedDeliveryGroup[] } | { ok: false; errors: { code: UncutSheetPreflightCode; message: string; rowId?: string; deliveryGroupId?: string }[] } {
  const errors: { code: UncutSheetPreflightCode; message: string; rowId?: string; deliveryGroupId?: string }[] = [];
  if (input.items.length === 0) {
    return { ok: false, errors: [{ code: "empty_ticket_batch", message: "At least one ticket item is required." }] };
  }

  if (input.deliveryMode === "shared") {
    const check = validateShippingAddress(input.sharedAddress);
    if (!check.ok) {
      return {
        ok: false,
        errors: [{ code: "invalid_destination", message: `Shared delivery address invalid: ${check.message}` }],
      };
    }
    const destinationKey = canonicalDestinationKey(check.normalized);
    return {
      ok: true,
      groups: [
        {
          deliveryGroupId: "grp_shared_1",
          destinationKey,
          destination: check.normalized,
          country: check.country,
          items: [...input.items],
        },
      ],
    };
  }

  // Participant mode: strictly isolate tickets by delivery destination.
  const groupsByKey = new Map<string, ResolvedDeliveryGroup>();
  const explicitGroupDest = new Map<string, string>();
  const reservedGroupIds = new Set<string>();
  for (const item of input.items) {
    const id = item.deliveryGroupId?.trim();
    if (id) reservedGroupIds.add(id);
  }
  let autoGroupSeq = 0;

  for (const item of input.items) {
    const addrCheck = validateShippingAddress({
      ...item.destination,
      recipient: item.destination?.recipient?.trim() || item.personalization?.attendeeName?.trim() || undefined,
    });
    if (!addrCheck.ok) {
      errors.push({
        code: "invalid_destination",
        rowId: item.rowId,
        deliveryGroupId: item.deliveryGroupId,
        message: `Row "${item.rowId}" has an invalid delivery address: ${addrCheck.message}`,
      });
      continue;
    }

    const destKey = canonicalDestinationKey(addrCheck.normalized);
    const explicitId = item.deliveryGroupId?.trim();
    if (explicitId) {
      const existingDest = explicitGroupDest.get(explicitId);
      if (existingDest && existingDest !== destKey) {
        errors.push({
          code: "delivery_group_destination_conflict",
          rowId: item.rowId,
          deliveryGroupId: explicitId,
          message: `Delivery group "${explicitId}" mixes tickets with different delivery destinations. Tickets for different destinations must never share a sheet.`,
        });
        continue;
      }
      explicitGroupDest.set(explicitId, destKey);
      const mapKey = `explicit::${explicitId}`;
      const existing = groupsByKey.get(mapKey);
      if (existing) {
        existing.items.push(item);
      } else {
        groupsByKey.set(mapKey, {
          deliveryGroupId: explicitId,
          destinationKey: destKey,
          destination: addrCheck.normalized,
          country: addrCheck.country,
          items: [item],
        });
      }
    } else {
      const mapKey = `dest::${destKey}`;
      const existing = groupsByKey.get(mapKey);
      if (existing) {
        existing.items.push(item);
      } else {
        let generatedId: string;
        do {
          autoGroupSeq += 1;
          generatedId = `grp_dest_${autoGroupSeq}`;
        } while (reservedGroupIds.has(generatedId));
        reservedGroupIds.add(generatedId);
        groupsByKey.set(mapKey, {
          deliveryGroupId: generatedId,
          destinationKey: destKey,
          destination: addrCheck.normalized,
          country: addrCheck.country,
          items: [item],
        });
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, groups: [...groupsByKey.values()] };
}

/** Deterministic fingerprint of product, vendor, finish, layout options, delivery destinations, quantities, artwork, and personalization. */
export function buildUncutSheetSelectionFingerprint(input: {
  vendorId: string;
  sku: string | null;
  finish: Finish;
  deliveryMode: DeliveryMode;
  sharedAddress?: ShippingAddress;
  allowUniformRotation?: boolean;
  items: readonly UncutSheetTicketItem[];
}): string {
  const partitioned = partitionDeliveryGroups({
    items: input.items,
    deliveryMode: input.deliveryMode,
    sharedAddress: input.sharedAddress,
  });

  const payload = {
    specVersion: UNCUT_SHEETS_SPEC_VERSION,
    vendorId: input.vendorId,
    sku: input.sku,
    finish: input.finish,
    allowUniformRotation: input.allowUniformRotation ?? true,
    deliveryMode: input.deliveryMode,
    groups: partitioned.ok
      ? partitioned.groups.map((g) => ({
          deliveryGroupId: g.deliveryGroupId,
          destinationKey: g.destinationKey,
          items: g.items.map((item) => ({
            rowId: item.rowId,
            stubId: item.stubId,
            artworkHash: item.artworkHash,
            quantity: item.quantity,
            trimKey: trimKeyOf(item.trimIn),
            duplexRequested: item.duplexRequested,
            personalization: item.personalization,
          })),
        }))
      : input.items.map((item) => ({
          rowId: item.rowId,
          stubId: item.stubId,
          artworkHash: item.artworkHash,
          quantity: item.quantity,
          trimKey: trimKeyOf(item.trimIn),
          duplexRequested: item.duplexRequested,
          personalization: item.personalization,
        })),
  };

  return `fp_${sha256String(stableStringify(payload)).slice(0, 24)}`;
}

/**
 * Arranges approved tickets into deterministic uncut sheet layouts partitioned strictly by delivery group.
 * - Tickets for different delivery destinations NEVER share a sheet.
 * - Exact requested quantities & personalization are preserved across full and partial final sheets.
 * - Spare slots on partially filled final sheets are explicitly marked "unused" (0 omitted, 0 unintended duplicates).
 * - Distinct trim dimensions within a delivery group are placed on separate sheets at their exact finished dimensions.
 */
export function imposeUncutSheetOrder(input: {
  orderId?: string;
  vendor: UncutSheetVendorSpec;
  items: readonly UncutSheetTicketItem[];
  deliveryMode: DeliveryMode;
  sharedAddress?: ShippingAddress;
  finish?: Finish;
  allowUniformRotation?: boolean;
}): UncutSheetImpositionPlan {
  const orderId = input.orderId?.trim() || "unassigned";
  const finish: Finish = input.finish ?? (input.vendor.supportedFinishes[0] ?? "matte");
  const allowUniformRotation = input.allowUniformRotation ?? true;
  const selectionFingerprint = buildUncutSheetSelectionFingerprint({
    vendorId: input.vendor.vendorId,
    sku: input.vendor.sku,
    finish,
    allowUniformRotation,
    deliveryMode: input.deliveryMode,
    sharedAddress: input.sharedAddress,
    items: input.items,
  });

  const emptyFailure = (errors: string[]): UncutSheetImpositionPlan => ({
    ok: false,
    errors,
    deliveryMode: input.deliveryMode,
    vendorId: input.vendor.vendorId,
    sku: input.vendor.sku,
    vendorStatus: input.vendor.status,
    totalTickets: 0,
    sheetCount: 0,
    ticketsPerSheet: null,
    occupiedSlots: 0,
    unusedSlots: 0,
    groups: [],
    sheets: [],
    sheetToOrderMap: [],
    orderIdempotencyKey: "",
    selectionFingerprint,
    disclosure: SELF_SEPARATION_DISCLOSURE,
  });

  const vendorGeomErrors = validateVendorGeometry(input.vendor);
  if (vendorGeomErrors.length > 0) {
    return emptyFailure(vendorGeomErrors.map((e) => e.message));
  }

  const partitioned = partitionDeliveryGroups({
    items: input.items,
    deliveryMode: input.deliveryMode,
    sharedAddress: input.sharedAddress,
  });
  if (!partitioned.ok) {
    return emptyFailure(partitioned.errors.map((e) => e.message));
  }

  const errors: string[] = [];
  const groups: DeliveryGroupSheetPlan[] = [];
  const allSheets: ImposedSheet[] = [];
  const sheetToOrderMap: SheetToOrderMappingEntry[] = [];
  const distinctCapacities = new Set<number>();

  for (const group of partitioned.groups) {
    // Preserve exact finished dimensions by bucketing items in this delivery group by trim size.
    const trimBuckets = new Map<string, { trimIn: SheetDimensionsIn; items: UncutSheetTicketItem[] }>();
    for (const item of group.items) {
      if (!item.rowId?.trim() || !item.stubId?.trim() || !item.artworkHash?.trim()) {
        errors.push(`Ticket item "${item.rowId || "(unknown)"}" is missing rowId, stubId, or artworkHash.`);
        continue;
      }
      if (!Number.isInteger(item.quantity) || item.quantity < 1) {
        errors.push(`Ticket item "${item.rowId}" quantity must be a positive whole number.`);
        continue;
      }
      if (!item.trimIn || !isPosFinite(item.trimIn.widthIn) || !isPosFinite(item.trimIn.heightIn)) {
        errors.push(`Ticket item "${item.rowId}" has invalid finished trim dimensions.`);
        continue;
      }
      if (item.duplexRequested) {
        if (!input.vendor.duplex?.supported) {
          errors.push(`Ticket item "${item.rowId}" requests duplex printing, which vendor "${input.vendor.vendorName}" does not support on uncut sheets.`);
          continue;
        }
        if (
          !isPosFinite(input.vendor.duplex.registrationToleranceIn) ||
          (input.vendor.duplex.flipAxis !== "long-edge" && input.vendor.duplex.flipAxis !== "short-edge")
        ) {
          errors.push(`Ticket item "${item.rowId}" requests duplex printing, but vendor duplex registration tolerance or flip axis is unknown.`);
          continue;
        }
      }
      const key = trimKeyOf(item.trimIn);
      const bucket = trimBuckets.get(key);
      if (bucket) bucket.items.push(item);
      else {
        trimBuckets.set(key, {
          trimIn: {
            widthIn: fromUnits(toUnits(item.trimIn.widthIn)),
            heightIn: fromUnits(toUnits(item.trimIn.heightIn)),
          },
          items: [item],
        });
      }
    }

    if (errors.length > 0) continue;

    const groupSheets: ImposedSheet[] = [];
    const ticketsPerSheetByTrim: Record<string, number> = {};
    const groupDistinctCapacities = new Set<number>();
    let sheetNumber = 0;

    for (const [tKey, bucket] of trimBuckets.entries()) {
      const grid = computeSheetGrid(input.vendor, bucket.trimIn, {
        allowUniformRotation: input.allowUniformRotation,
      });
      if (!grid.fits || grid.ticketsPerSheet < 1) {
        errors.push(
          `Ticket trim size ${tKey} in does not fit inside vendor sheet printable area (${grid.printableWidthIn} × ${grid.printableHeightIn} in) with bleed (${input.vendor.bleedIn} in).`,
        );
        continue;
      }

      ticketsPerSheetByTrim[tKey] = grid.ticketsPerSheet;
      groupDistinctCapacities.add(grid.ticketsPerSheet);
      distinctCapacities.add(grid.ticketsPerSheet);

      // Expand every requested ticket into its exact copies in deterministic order.
      const expanded: OccupiedSlotTicket[] = [];
      for (const item of bucket.items) {
        for (let copyIndex = 1; copyIndex <= item.quantity; copyIndex += 1) {
          expanded.push({
            rowId: item.rowId,
            stubId: item.stubId,
            artworkHash: item.artworkHash,
            copyIndex,
            quantityOfItem: item.quantity,
            personalization: clonePersonalization(item.personalization),
            duplexRequested: item.duplexRequested,
          });
        }
      }

      const bleed = toUnits(input.vendor.bleedIn);
      const safe = toUnits(input.vendor.safeAreaIn);
      const gutter = toUnits(grid.effectiveGutterIn);
      const cellW = toUnits(grid.cellWidthIn);
      const cellH = toUnits(grid.cellHeightIn);
      const originX = toUnits(grid.originXIn);
      const originY = toUnits(grid.originYIn);

      for (let offset = 0; offset < expanded.length; offset += grid.ticketsPerSheet) {
        sheetNumber += 1;
        const slice = expanded.slice(offset, offset + grid.ticketsPerSheet);
        const sheetDuplexEnabled = slice.some((t) => t.duplexRequested);
        const flipAxis = sheetDuplexEnabled && input.vendor.duplex.supported ? input.vendor.duplex.flipAxis : null;
        const slots: SheetSlotAssignment[] = [];

        for (let slotIndex = 0; slotIndex < grid.ticketsPerSheet; slotIndex += 1) {
          const row = Math.floor(slotIndex / grid.cols);
          const col = slotIndex % grid.cols;
          const x = originX + col * (cellW + gutter);
          const y = originY + row * (cellH + gutter);

          const trimBoxIn: SheetBoxIn = {
            xIn: fromUnits(x),
            yIn: fromUnits(y),
            widthIn: fromUnits(cellW),
            heightIn: fromUnits(cellH),
          };
          const bleedBoxIn: SheetBoxIn = {
            xIn: fromUnits(x - bleed),
            yIn: fromUnits(y - bleed),
            widthIn: fromUnits(cellW + 2 * bleed),
            heightIn: fromUnits(cellH + 2 * bleed),
          };
          const safeAreaBoxIn: SheetBoxIn = {
            xIn: fromUnits(x + safe),
            yIn: fromUnits(y + safe),
            widthIn: fromUnits(Math.max(0, cellW - 2 * safe)),
            heightIn: fromUnits(Math.max(0, cellH - 2 * safe)),
          };

          const ticket = slice[slotIndex] ?? null;
          if (ticket) {
            const backTrimBoxIn =
              ticket.duplexRequested && flipAxis ? mirrorBackTrimBox(input.vendor, trimBoxIn, flipAxis) : null;
            slots.push({
              status: "occupied",
              slotIndex,
              row,
              col,
              rotationDeg: grid.rotationDeg,
              trimBoxIn,
              bleedBoxIn,
              safeAreaBoxIn,
              backTrimBoxIn,
              ticket,
            });
          } else {
            // Spare position on a partial sheet: explicitly left unused, NEVER duplicated.
            slots.push({
              status: "unused",
              slotIndex,
              row,
              col,
              rotationDeg: grid.rotationDeg,
              trimBoxIn,
              bleedBoxIn,
              safeAreaBoxIn,
              backTrimBoxIn: null,
              ticket: null,
            });
          }
        }

        const cutGuides: SheetCutGuideSummary = {
          enabled: input.vendor.cutGuides.permitted,
          gutterIn: grid.effectiveGutterIn,
          markLengthIn: input.vendor.cutGuides.permitted ? (input.vendor.cutGuides.markLengthIn ?? 0) : 0,
          markOffsetIn: input.vendor.cutGuides.permitted ? (input.vendor.cutGuides.markOffsetIn ?? input.vendor.bleedIn) : 0,
        };

        const contentHash = `sha256:${sha256String(
          stableStringify({
            specVersion: UNCUT_SHEETS_SPEC_VERSION,
            vendorId: input.vendor.vendorId,
            sku: input.vendor.sku,
            finish,
            allowUniformRotation,
            deliveryGroupId: group.deliveryGroupId,
            destinationKey: group.destinationKey,
            sheetNumber,
            trimIn: bucket.trimIn,
            rotationDeg: grid.rotationDeg,
            duplexEnabled: sheetDuplexEnabled,
            duplexFlipAxis: flipAxis,
            cutGuides,
            slots,
          }),
        )}`;

        const sheetId = `sht_${sha256String(`${orderId}|${group.deliveryGroupId}|${sheetNumber}|${contentHash}`).slice(0, 16)}`;

        const sheet: ImposedSheet = {
          sheetId,
          sheetNumber,
          deliveryGroupId: group.deliveryGroupId,
          destinationKey: group.destinationKey,
          trimIn: bucket.trimIn,
          rotationDeg: grid.rotationDeg,
          cols: grid.cols,
          rows: grid.rows,
          ticketsPerSheet: grid.ticketsPerSheet,
          occupiedSlots: slice.length,
          unusedSlots: grid.ticketsPerSheet - slice.length,
          duplexEnabled: sheetDuplexEnabled,
          duplexFlipAxis: flipAxis,
          cutGuides,
          slots,
          contentHash,
        };

        groupSheets.push(sheet);
        allSheets.push(sheet);
        sheetToOrderMap.push({
          sheetId,
          orderId,
          deliveryGroupId: group.deliveryGroupId,
          sheetNumber,
          destinationCountry: group.country,
          occupiedSlots: sheet.occupiedSlots,
          unusedSlots: sheet.unusedSlots,
          contentHash,
          ticketRefs: slots
            .filter((s): s is Extract<SheetSlotAssignment, { status: "occupied" }> => s.status === "occupied")
            .map((s) => ({
              slotIndex: s.slotIndex,
              rowId: s.ticket.rowId,
              stubId: s.ticket.stubId,
              artworkHash: s.ticket.artworkHash,
              copyIndex: s.ticket.copyIndex,
            })),
        });
      }
    }

    if (errors.length > 0) continue;

    const totalTickets = groupSheets.reduce((sum, s) => sum + s.occupiedSlots, 0);
    const unusedSlots = groupSheets.reduce((sum, s) => sum + s.unusedSlots, 0);
    const groupIdempotencyKey = `idem_grp_${sha256String(
      stableStringify({
        orderId,
        vendorId: input.vendor.vendorId,
        sku: input.vendor.sku,
        finish,
        allowUniformRotation,
        deliveryGroupId: group.deliveryGroupId,
        destinationKey: group.destinationKey,
        sheetHashes: groupSheets.map((s) => s.contentHash),
      }),
    ).slice(0, 24)}`;

    groups.push({
      deliveryGroupId: group.deliveryGroupId,
      destinationKey: group.destinationKey,
      destination: group.destination,
      country: group.country,
      totalTickets,
      sheetCount: groupSheets.length,
      ticketsPerSheet: groupDistinctCapacities.size === 1 ? [...groupDistinctCapacities][0] : null,
      ticketsPerSheetByTrim,
      occupiedSlots: totalTickets,
      unusedSlots,
      minSheetsRequired: input.vendor.minSheetsPerOrder,
      meetsMinSheets: groupSheets.length >= input.vendor.minSheetsPerOrder,
      sheets: groupSheets,
      groupIdempotencyKey,
    });
  }

  if (errors.length > 0) return emptyFailure(errors);

  const totalTickets = groups.reduce((sum, g) => sum + g.totalTickets, 0);
  const sheetCount = allSheets.length;
  const unusedSlots = groups.reduce((sum, g) => sum + g.unusedSlots, 0);
  const orderIdempotencyKey = `idem_ord_${sha256String(
    stableStringify({
      specVersion: UNCUT_SHEETS_SPEC_VERSION,
      orderId,
      vendorId: input.vendor.vendorId,
      sku: input.vendor.sku,
      finish,
      allowUniformRotation,
      deliveryMode: input.deliveryMode,
      groupKeys: groups.map((g) => g.groupIdempotencyKey),
    }),
  ).slice(0, 24)}`;

  return {
    ok: true,
    errors: [],
    deliveryMode: input.deliveryMode,
    vendorId: input.vendor.vendorId,
    sku: input.vendor.sku,
    vendorStatus: input.vendor.status,
    totalTickets,
    sheetCount,
    ticketsPerSheet: distinctCapacities.size === 1 ? [...distinctCapacities][0] : null,
    occupiedSlots: totalTickets,
    unusedSlots,
    groups,
    sheets: allSheets,
    sheetToOrderMap,
    orderIdempotencyKey,
    selectionFingerprint,
    disclosure: SELF_SEPARATION_DISCLOSURE,
  };
}

/**
 * Independently verifies imposition invariants:
 * - Zero omitted tickets and zero unintended duplicates (exact per-item counts & personalization).
 * - Unused slots carry status === "unused" and ticket === null.
 * - Strict delivery-group isolation (every sheet maps to exactly one deliveryGroupId and destinationKey).
 * - Exact finished ticket trim dimensions preserved on every occupied slot.
 */
export function verifyImpositionIntegrity(
  plan: UncutSheetImpositionPlan,
  requestedItems: readonly UncutSheetTicketItem[],
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!plan.ok) {
    return { ok: false, errors: ["Imposition plan itself is not ok.", ...plan.errors] };
  }

  const expectedByKey = new Map<string, { expected: number; trimKey: string }>();
  let expectedTotal = 0;
  for (const item of requestedItems) {
    const key = stableStringify({
      rowId: item.rowId,
      stubId: item.stubId,
      artworkHash: item.artworkHash,
      personalization: item.personalization,
    });
    const prev = expectedByKey.get(key);
    expectedByKey.set(key, {
      expected: (prev?.expected ?? 0) + item.quantity,
      trimKey: trimKeyOf(item.trimIn),
    });
    expectedTotal += item.quantity;
  }

  const actualByKey = new Map<string, number>();
  const groupDestMap = new Map<string, string>();
  let totalOccupied = 0;
  let totalUnused = 0;

  for (const sheet of plan.sheets) {
    const prevDest = groupDestMap.get(sheet.deliveryGroupId);
    if (prevDest && prevDest !== sheet.destinationKey) {
      errors.push(`Sheet "${sheet.sheetId}" breaks delivery-group destination isolation for "${sheet.deliveryGroupId}".`);
    }
    groupDestMap.set(sheet.deliveryGroupId, sheet.destinationKey);

    let sheetOccupied = 0;
    let sheetUnused = 0;
    for (const slot of sheet.slots) {
      if (slot.status === "occupied") {
        sheetOccupied += 1;
        totalOccupied += 1;
        const key = stableStringify({
          rowId: slot.ticket.rowId,
          stubId: slot.ticket.stubId,
          artworkHash: slot.ticket.artworkHash,
          personalization: slot.ticket.personalization,
        });
        actualByKey.set(key, (actualByKey.get(key) ?? 0) + 1);

        const exp = expectedByKey.get(key);
        if (!exp) {
          errors.push(`Unexpected ticket placed on sheet "${sheet.sheetId}" slot ${slot.slotIndex} (rowId=${slot.ticket.rowId}).`);
        } else {
          const slotTrim =
            slot.rotationDeg === 90
              ? trimKeyOf({ widthIn: slot.trimBoxIn.heightIn, heightIn: slot.trimBoxIn.widthIn })
              : trimKeyOf({ widthIn: slot.trimBoxIn.widthIn, heightIn: slot.trimBoxIn.heightIn });
          if (slotTrim !== exp.trimKey) {
            errors.push(`Slot ${slot.slotIndex} on sheet "${sheet.sheetId}" altered trim dimensions (${slotTrim} vs ${exp.trimKey}).`);
          }
        }
      } else {
        sheetUnused += 1;
        totalUnused += 1;
        const unusedTicket: unknown = slot.ticket;
        if (unusedTicket !== null) {
          errors.push(`Unused slot ${slot.slotIndex} on sheet "${sheet.sheetId}" must have ticket === null.`);
        }
      }
    }

    if (sheetOccupied !== sheet.occupiedSlots || sheetUnused !== sheet.unusedSlots) {
      errors.push(`Sheet "${sheet.sheetId}" slot counts do not reconcile.`);
    }
    if (sheetOccupied + sheetUnused !== sheet.ticketsPerSheet) {
      errors.push(`Sheet "${sheet.sheetId}" occupied + unused does not equal ticketsPerSheet.`);
    }
  }

  if (totalOccupied !== expectedTotal || plan.totalTickets !== expectedTotal) {
    errors.push(`Total imposed tickets (${totalOccupied}) does not match requested total (${expectedTotal}).`);
  }
  if (totalUnused !== plan.unusedSlots) {
    errors.push(`Total unused slots (${totalUnused}) does not match plan.unusedSlots (${plan.unusedSlots}).`);
  }

  for (const [key, { expected }] of expectedByKey.entries()) {
    const actual = actualByKey.get(key) ?? 0;
    if (actual < expected) {
      errors.push(`Omitted ticket copies for ${key}: expected ${expected}, placed ${actual}.`);
    } else if (actual > expected) {
      errors.push(`Unintended duplicate ticket copies for ${key}: expected ${expected}, placed ${actual}.`);
    }
  }

  return { ok: errors.length === 0, errors };
}

// ---- 3. Print Preflight Validator ----

/**
 * Validates sheet, ticket, bleed, safe-area, resolution, duplex alignment, destination, and quantity minimums
 * against the selected vendor specification. Rejects invalid or unknown specifications before supplier submission.
 */
export function runUncutSheetPreflight(input: {
  vendor: UncutSheetVendorSpec | null | undefined;
  items: readonly UncutSheetTicketItem[];
  finish: Finish;
  deliveryMode: DeliveryMode;
  sharedAddress?: ShippingAddress;
  allowUniformRotation?: boolean;
}): UncutSheetPreflightResult {
  const issues: UncutSheetPreflightIssue[] = [];
  const vendor = input.vendor;

  if (!vendor || typeof vendor !== "object") {
    issues.push({
      code: "unknown_vendor_spec",
      severity: "error",
      field: "vendor",
      message: "Uncut-sheet vendor specification is missing or unknown.",
    });
    return { ok: false, issues, checkedGroups: 0, checkedSheets: 0, checkedTickets: 0 };
  }

  for (const geom of validateVendorGeometry(vendor)) {
    issues.push({
      code: geom.code,
      severity: "error",
      field: geom.field,
      message: geom.message,
    });
  }

  if (input.finish === "holo" || !vendor.supportedFinishes.includes(input.finish)) {
    issues.push({
      code: "unsupported_finish",
      severity: "error",
      field: "finish",
      message: `Finish "${input.finish}" is not supported on uncut sheets by vendor "${vendor.vendorName}".`,
    });
  }

  if (!Array.isArray(input.items) || input.items.length === 0) {
    issues.push({
      code: "empty_ticket_batch",
      severity: "error",
      field: "items",
      message: "At least one approved ticket is required for sheet preflight.",
    });
    return { ok: false, issues, checkedGroups: 0, checkedSheets: 0, checkedTickets: 0 };
  }

  const vendorGeometryValid = validateVendorGeometry(vendor).length === 0;
  let checkedTickets = 0;

  for (const item of input.items) {
    if (!item.rowId?.trim() || !item.stubId?.trim() || !item.artworkHash?.trim()) {
      issues.push({
        code: "invalid_ticket_identity",
        severity: "error",
        rowId: item.rowId,
        field: "identity",
        message: `Ticket "${item.rowId || "(missing)"}" must include rowId, stubId, and artworkHash.`,
      });
    }

    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      issues.push({
        code: "invalid_ticket_quantity",
        severity: "error",
        rowId: item.rowId,
        field: "quantity",
        message: `Ticket "${item.rowId}" quantity must be a positive whole number.`,
      });
    } else {
      checkedTickets += item.quantity;
    }

    const trimValid = item.trimIn && isPosFinite(item.trimIn.widthIn) && isPosFinite(item.trimIn.heightIn);
    if (!trimValid) {
      issues.push({
        code: "invalid_ticket_dimensions",
        severity: "error",
        rowId: item.rowId,
        field: "trimIn",
        message: `Ticket "${item.rowId}" has invalid or unknown finished trim dimensions.`,
      });
    }

    if (!isNonNegFinite(item.bleedIn) || (isNonNegFinite(vendor.bleedIn) && toUnits(item.bleedIn) < toUnits(vendor.bleedIn))) {
      issues.push({
        code: "insufficient_bleed",
        severity: "error",
        rowId: item.rowId,
        field: "bleedIn",
        message: `Ticket "${item.rowId}" bleed (${item.bleedIn} in) is below vendor requirement (${vendor.bleedIn} in).`,
      });
    }

    if (
      !isPosFinite(item.safeAreaIn) ||
      (isPosFinite(vendor.safeAreaIn) && toUnits(item.safeAreaIn) < toUnits(vendor.safeAreaIn)) ||
      (trimValid && 2 * toUnits(item.safeAreaIn) >= Math.min(toUnits(item.trimIn.widthIn), toUnits(item.trimIn.heightIn)))
    ) {
      issues.push({
        code: "insufficient_safe_area",
        severity: "error",
        rowId: item.rowId,
        field: "safeAreaIn",
        message: `Ticket "${item.rowId}" safe area (${item.safeAreaIn} in) does not satisfy vendor requirement (${vendor.safeAreaIn} in) or leaves no inner content region.`,
      });
    }

    if (!isPosFinite(item.effectiveDpi) || (isPosFinite(vendor.minDpi) && item.effectiveDpi < vendor.minDpi)) {
      issues.push({
        code: "insufficient_resolution",
        severity: "error",
        rowId: item.rowId,
        field: "effectiveDpi",
        message: `Ticket "${item.rowId}" resolution (${item.effectiveDpi} DPI) is below vendor minimum (${vendor.minDpi} DPI).`,
      });
    }

    if (item.duplexRequested) {
      if (!vendor.duplex?.supported) {
        issues.push({
          code: "unsupported_duplex",
          severity: "error",
          rowId: item.rowId,
          field: "duplex",
          message: `Ticket "${item.rowId}" requests front/back duplex printing, which vendor "${vendor.vendorName}" does not support on uncut sheets.`,
        });
      } else {
        if (!isPosFinite(vendor.duplex.registrationToleranceIn)) {
          issues.push({
            code: "unknown_duplex_tolerance",
            severity: "error",
            rowId: item.rowId,
            field: "duplex.registrationToleranceIn",
            message: "Vendor duplex registration tolerance is unknown or invalid.",
          });
        } else if (isPosFinite(item.safeAreaIn) && toUnits(item.safeAreaIn) < toUnits(vendor.duplex.registrationToleranceIn)) {
          issues.push({
            code: "duplex_registration_risk",
            severity: "error",
            rowId: item.rowId,
            field: "safeAreaIn",
            message: `Ticket "${item.rowId}" safe area (${item.safeAreaIn} in) is narrower than vendor duplex registration tolerance (${vendor.duplex.registrationToleranceIn} in).`,
          });
        }

        if (vendor.duplex.flipAxis !== "long-edge" && vendor.duplex.flipAxis !== "short-edge") {
          issues.push({
            code: "unknown_duplex_flip_axis",
            severity: "error",
            rowId: item.rowId,
            field: "duplex.flipAxis",
            message: "Vendor duplex flip axis is unknown or invalid.",
          });
        }
      }
    }

    if (vendorGeometryValid && trimValid) {
      const grid = computeSheetGrid(vendor, item.trimIn, { allowUniformRotation: input.allowUniformRotation });
      if (!grid.fits) {
        issues.push({
          code: "ticket_exceeds_sheet_printable_area",
          severity: "error",
          rowId: item.rowId,
          field: "trimIn",
          message: `Ticket "${item.rowId}" (${item.trimIn.widthIn} × ${item.trimIn.heightIn} in) does not fit within the printable sheet area (${grid.printableWidthIn} × ${grid.printableHeightIn} in) with ${vendor.bleedIn} in bleed.`,
        });
      } else if (
        item.duplexRequested &&
        vendor.duplex.supported &&
        (vendor.duplex.flipAxis === "long-edge" || vendor.duplex.flipAxis === "short-edge")
      ) {
        // Verify mirrored back-side bleed boxes for corner slots stay within sheet margins.
        const gutter = toUnits(grid.effectiveGutterIn);
        const cellW = toUnits(grid.cellWidthIn);
        const cellH = toUnits(grid.cellHeightIn);
        const originX = toUnits(grid.originXIn);
        const originY = toUnits(grid.originYIn);
        const corners = [
          { r: 0, c: 0 },
          { r: grid.rows - 1, c: grid.cols - 1 },
        ];
        const backClips = corners.some(({ r, c }) => {
          const frontBox: SheetBoxIn = {
            xIn: fromUnits(originX + c * (cellW + gutter)),
            yIn: fromUnits(originY + r * (cellH + gutter)),
            widthIn: fromUnits(cellW),
            heightIn: fromUnits(cellH),
          };
          const backBox = mirrorBackTrimBox(vendor, frontBox, vendor.duplex.flipAxis!);
          return !backBoxFitsSheetMargins(vendor, backBox);
        });
        if (backClips) {
          issues.push({
            code: "duplex_back_margin_clip",
            severity: "error",
            rowId: item.rowId,
            field: "margins",
            message: `Mirrored back-side duplex placement for "${item.rowId}" exceeds sheet margins under flip axis "${vendor.duplex.flipAxis}".`,
          });
        }
      }
    }
  }

  const partitioned = partitionDeliveryGroups({
    items: input.items,
    deliveryMode: input.deliveryMode,
    sharedAddress: input.sharedAddress,
  });

  if (!partitioned.ok) {
    for (const err of partitioned.errors) {
      issues.push({
        code: err.code,
        severity: "error",
        rowId: err.rowId,
        deliveryGroupId: err.deliveryGroupId,
        field: "destination",
        message: err.message,
      });
    }
    return { ok: false, issues, checkedGroups: 0, checkedSheets: 0, checkedTickets };
  }

  let checkedSheets = 0;
  for (const group of partitioned.groups) {
    if (!vendor.supportedCountries.includes(group.country)) {
      issues.push({
        code: "unsupported_destination_country",
        severity: "error",
        deliveryGroupId: group.deliveryGroupId,
        field: "destination.country",
        message: `Delivery group "${group.deliveryGroupId}" ships to "${group.country}", which vendor "${vendor.vendorName}" does not support.`,
      });
    }

    if (vendorGeometryValid) {
      // Count total sheets required for this delivery group across its trim sizes.
      const countsByTrim = new Map<string, { trimIn: SheetDimensionsIn; qty: number }>();
      let allItemsComputable = true;
      for (const item of group.items) {
        if (!Number.isInteger(item.quantity) || item.quantity < 1 || !item.trimIn || !isPosFinite(item.trimIn.widthIn) || !isPosFinite(item.trimIn.heightIn)) {
          allItemsComputable = false;
          continue;
        }
        const key = trimKeyOf(item.trimIn);
        const existing = countsByTrim.get(key);
        if (existing) existing.qty += item.quantity;
        else countsByTrim.set(key, { trimIn: item.trimIn, qty: item.quantity });
      }

      if (allItemsComputable) {
        let groupSheets = 0;
        let fitsAll = true;
        for (const { trimIn, qty } of countsByTrim.values()) {
          const grid = computeSheetGrid(vendor, trimIn, { allowUniformRotation: input.allowUniformRotation });
          if (!grid.fits || grid.ticketsPerSheet < 1) {
            fitsAll = false;
            break;
          }
          groupSheets += Math.ceil(qty / grid.ticketsPerSheet);
        }

        if (fitsAll) {
          checkedSheets += groupSheets;
          if (groupSheets < vendor.minSheetsPerOrder) {
            issues.push({
              code: "below_minimum_sheet_quantity",
              severity: "error",
              deliveryGroupId: group.deliveryGroupId,
              field: "sheetCount",
              message: `Delivery group "${group.deliveryGroupId}" produces ${groupSheets} sheet(s), below vendor minimum of ${vendor.minSheetsPerOrder} sheet(s) per order.`,
            });
          }
          if (vendor.maxSheetsPerOrder !== null && groupSheets > vendor.maxSheetsPerOrder) {
            issues.push({
              code: "exceeds_maximum_sheet_quantity",
              severity: "error",
              deliveryGroupId: group.deliveryGroupId,
              field: "sheetCount",
              message: `Delivery group "${group.deliveryGroupId}" produces ${groupSheets} sheet(s), exceeding vendor maximum of ${vendor.maxSheetsPerOrder} sheet(s) per order.`,
            });
          }
        }
      }
    }
  }

  return {
    ok: issues.length === 0,
    issues,
    checkedGroups: partitioned.groups.length,
    checkedSheets,
    checkedTickets,
  };
}

// ---- 4. Like-for-Like Savings Comparator ----

function validateComparableQuote(
  quote: ComparableOrderQuote,
  expectedKind: "cut_tickets" | "uncut_sheets",
): string[] {
  const errs: string[] = [];
  if (quote.productKind !== expectedKind) {
    errs.push(`Expected quote productKind "${expectedKind}", received "${quote.productKind}".`);
  }
  if (!quote.quoteId?.trim()) errs.push("Quote ID is required.");
  if (!quote.supplier?.trim()) errs.push("Quote supplier is required.");
  if (!quote.currency?.trim()) errs.push("Quote currency is required.");
  if (!Number.isInteger(quote.ticketCount) || quote.ticketCount < 1) {
    errs.push("Quote ticketCount must be a positive integer.");
  }
  if (expectedKind === "uncut_sheets" && quote.sheetCount !== undefined && quote.sheetCount !== null) {
    if (!Number.isInteger(quote.sheetCount) || quote.sheetCount < 1) {
      errs.push("Uncut-sheet quote sheetCount must be a positive integer when provided.");
    }
  }
  if (!quote.stock?.trim()) errs.push("Quote stock is required for like-for-like comparison.");
  if (!quote.deliveryService?.trim()) errs.push("Quote deliveryService is required for like-for-like comparison.");
  if (!quote.destinationPostalCode?.trim()) errs.push("Quote destinationPostalCode is required.");
  if (!Number.isFinite(quote.quotedAtMs) || !Number.isFinite(quote.expiresAtMs) || quote.expiresAtMs <= quote.quotedAtMs) {
    errs.push("Quote timestamps are invalid (expiresAtMs must be > quotedAtMs).");
  }
  if (!quote.costs || typeof quote.costs !== "object") {
    errs.push("Quote costs breakdown is missing.");
  } else {
    const { printingMinor, setupAndFinishingMinor, packagingMinor, shippingMinor, taxesMinor, feesMinor } = quote.costs;
    const isSafeCost = (value: unknown): value is number => isNonNegInt(value) && Number.isSafeInteger(value);
    if (
      !isSafeCost(printingMinor) ||
      !isSafeCost(setupAndFinishingMinor) ||
      !isSafeCost(packagingMinor) ||
      !isSafeCost(shippingMinor)
    ) {
      errs.push("Printing, setup/finishing, packaging, and shipping costs must be non-negative safe integer minor units.");
    }
    if (taxesMinor !== null && !isSafeCost(taxesMinor)) {
      errs.push("Taxes must be a non-negative safe integer in minor units or null if unknown.");
    }
    if (feesMinor !== null && !isSafeCost(feesMinor)) {
      errs.push("Fees must be a non-negative safe integer in minor units or null if unknown.");
    }
    if (errs.length === 0 && !Number.isSafeInteger(sumKnownCosts(quote.costs).knownSubtotalMinor)) {
      errs.push("Known cost subtotal must be a safe integer in minor units.");
    }
  }
  return errs;
}

function sumKnownCosts(costs: CostBreakdownMinor): { knownSubtotalMinor: number; completeTotalMinor: number | null } {
  const base = costs.printingMinor + costs.setupAndFinishingMinor + costs.packagingMinor + costs.shippingMinor;
  const knownSubtotalMinor = base + (costs.taxesMinor ?? 0) + (costs.feesMinor ?? 0);
  const completeTotalMinor = costs.taxesMinor !== null && costs.feesMinor !== null ? knownSubtotalMinor : null;
  return { knownSubtotalMinor, completeTotalMinor };
}

function formatMoneySimple(minor: number, currency: string): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  const major = (abs / 100).toFixed(2);
  return currency.toUpperCase() === "USD" ? `${sign}$${major}` : `${sign}${major} ${currency.toUpperCase()}`;
}

/**
 * Compares cut-ticket and uncut-sheet quotes on a strict like-for-like basis (including printing, setup/finishing,
 * packaging, shipping, taxes, and fees).
 * - Discloses all fair-comparison gaps.
 * - NEVER reports missing, invalid, stale/expired, mismatched-destination/stock/service/count, incomplete-cost,
 *   or equal/more-expensive uncut quotes as a verified saving.
 */
export function compareCutVsUncutQuotes(input: {
  cutQuote: ComparableOrderQuote | null | undefined;
  uncutQuote: ComparableOrderQuote | null | undefined;
  nowMs?: number;
  expectedSelectionFingerprint?: string;
  maxQuoteAgeMs?: number;
}): LikeForLikeSavingsComparison {
  const nowMs = input.nowMs ?? Date.now();
  const baseEmpty = (
    status: SavingsComparisonStatus,
    message: string,
    extra: Partial<LikeForLikeSavingsComparison> = {},
  ): LikeForLikeSavingsComparison => ({
    status,
    hasVerifiedSaving: false,
    currency: null,
    ticketCount: null,
    uncutSheetCount: null,
    cutTotalMinor: null,
    uncutTotalMinor: null,
    cutKnownSubtotalMinor: null,
    uncutKnownSubtotalMinor: null,
    cutPerTicketMinor: null,
    uncutPerTicketMinor: null,
    deltaMinor: null,
    savingsMinor: 0,
    savingsPerTicketMinor: 0,
    savingsPercent: 0,
    displaySavingBadge: null,
    comparisonGaps: [],
    expiresAtMs: null,
    selectionFingerprint: input.expectedSelectionFingerprint ?? null,
    selfSeparationNote: SELF_SEPARATION_DISCLOSURE,
    message,
    ...extra,
  });

  if (!input.cutQuote || !input.uncutQuote) {
    return baseEmpty(
      "missing_quote",
      "Both a current cut-ticket quote and an uncut-sheet quote are required before showing any saving.",
    );
  }

  const cut = input.cutQuote;
  const uncut = input.uncutQuote;

  const invalidErrors = [
    ...validateComparableQuote(cut, "cut_tickets"),
    ...validateComparableQuote(uncut, "uncut_sheets"),
  ];
  if (!Number.isFinite(nowMs)) invalidErrors.push("Comparison time must be finite.");
  if (cut.quotedAtMs > nowMs || uncut.quotedAtMs > nowMs) {
    invalidErrors.push("Quotes cannot be issued after the comparison time.");
  }
  if (invalidErrors.length > 0) {
    return baseEmpty("invalid_quote", `Quote comparison rejected: ${invalidErrors.join(" ")}`);
  }

  const cutSums = sumKnownCosts(cut.costs);
  const uncutSums = sumKnownCosts(uncut.costs);
  const maxAgeMs =
    input.maxQuoteAgeMs !== undefined && Number.isFinite(input.maxQuoteAgeMs) && input.maxQuoteAgeMs >= 0
      ? input.maxQuoteAgeMs
      : null;
  const maxAgeExpiry =
    maxAgeMs !== null ? Math.min(cut.quotedAtMs + maxAgeMs, uncut.quotedAtMs + maxAgeMs) : Number.POSITIVE_INFINITY;
  const sharedExpiry = Math.min(cut.expiresAtMs, uncut.expiresAtMs, maxAgeExpiry);
  const uncutSheetCount = uncut.sheetCount ?? null;

  // Collect every fair-comparison gap honestly so callers always see full disclosures.
  const gaps: FairComparisonGap[] = [];
  if (cut.currency.trim().toUpperCase() !== uncut.currency.trim().toUpperCase()) {
    gaps.push({
      code: "currency_mismatch",
      blocksSavingClaim: true,
      message: `Currency differs (${cut.currency.toUpperCase()} vs ${uncut.currency.toUpperCase()}).`,
    });
  }
  if (cut.ticketCount !== uncut.ticketCount) {
    gaps.push({
      code: "ticket_count_mismatch",
      blocksSavingClaim: true,
      message: `Ticket counts differ (${cut.ticketCount} cut vs ${uncut.ticketCount} uncut).`,
    });
  }
  if (cut.destinationCountry !== uncut.destinationCountry) {
    gaps.push({
      code: "destination_country_mismatch",
      blocksSavingClaim: true,
      message: `Destination countries differ (${cut.destinationCountry} vs ${uncut.destinationCountry}).`,
    });
  }
  if (normalizePostalForCompare(cut.destinationPostalCode) !== normalizePostalForCompare(uncut.destinationPostalCode)) {
    gaps.push({
      code: "destination_postal_mismatch",
      blocksSavingClaim: true,
      message: "Destination postal codes differ, preventing a like-for-like shipping comparison.",
    });
  }
  if (normalizeToken(cut.stock) !== normalizeToken(uncut.stock)) {
    gaps.push({
      code: "stock_mismatch",
      blocksSavingClaim: true,
      message: `Paper stock differs ("${cut.stock}" vs "${uncut.stock}").`,
    });
  }
  if (cut.finish !== uncut.finish) {
    gaps.push({
      code: "finish_mismatch",
      blocksSavingClaim: true,
      message: `Finish differs ("${cut.finish}" vs "${uncut.finish}").`,
    });
  }
  if (normalizeToken(cut.deliveryService) !== normalizeToken(uncut.deliveryService)) {
    gaps.push({
      code: "delivery_service_mismatch",
      blocksSavingClaim: true,
      message: `Delivery service differs ("${cut.deliveryService}" vs "${uncut.deliveryService}").`,
    });
  }

  const expectedFp = input.expectedSelectionFingerprint;
  if (expectedFp) {
    if (cut.selectionFingerprint !== expectedFp || uncut.selectionFingerprint !== expectedFp) {
      gaps.push({
        code: "selection_fingerprint_mismatch",
        blocksSavingClaim: true,
        message: "Order product, quantities, artwork, or destination changed since these quotes were generated. Refresh both quotes.",
      });
    }
  } else if (cut.selectionFingerprint && uncut.selectionFingerprint && cut.selectionFingerprint !== uncut.selectionFingerprint) {
    gaps.push({
      code: "selection_fingerprint_mismatch",
      blocksSavingClaim: true,
      message: "Cut-ticket and uncut-sheet quotes reference different order selections.",
    });
  }

  const hasMismatchGaps = gaps.length > 0;

  if (cut.costs.taxesMinor === null || uncut.costs.taxesMinor === null) {
    gaps.push({
      code: "unknown_taxes",
      blocksSavingClaim: true,
      message: "Applicable taxes/duties are unknown on at least one quote, preventing a verified all-in saving claim.",
    });
  }
  if (cut.costs.feesMinor === null || uncut.costs.feesMinor === null) {
    gaps.push({
      code: "unknown_fees",
      blocksSavingClaim: true,
      message: "Applicable supplier or order fees are unknown on at least one quote, preventing a verified all-in saving claim.",
    });
  }

  const currency = cut.currency.trim().toUpperCase() === uncut.currency.trim().toUpperCase() ? cut.currency.trim().toUpperCase() : null;
  const ticketCount = cut.ticketCount === uncut.ticketCount ? cut.ticketCount : null;
  const boundFp =
    expectedFp ??
    (cut.selectionFingerprint && cut.selectionFingerprint === uncut.selectionFingerprint ? cut.selectionFingerprint : null);

  // Stale / expired check comes before claiming savings even when prices look lower.
  const expired = cut.expiresAtMs <= nowMs || uncut.expiresAtMs <= nowMs || sharedExpiry <= nowMs;
  const tooOld = maxAgeMs !== null && (nowMs - cut.quotedAtMs > maxAgeMs || nowMs - uncut.quotedAtMs > maxAgeMs);
  if (expired || tooOld) {
    return baseEmpty("stale_quote", "One or both quotes have expired. Refresh quotes before comparing savings.", {
      currency,
      ticketCount,
      uncutSheetCount,
      cutKnownSubtotalMinor: cutSums.knownSubtotalMinor,
      uncutKnownSubtotalMinor: uncutSums.knownSubtotalMinor,
      comparisonGaps: gaps,
      expiresAtMs: sharedExpiry,
      selectionFingerprint: boundFp,
    });
  }

  if (hasMismatchGaps) {
    return baseEmpty(
      "mismatched_comparison",
      "Quotes are not like-for-like (product, quantity, destination, stock, finish, or delivery service differ); no saving can be claimed.",
      {
        currency,
        ticketCount,
        uncutSheetCount,
        cutKnownSubtotalMinor: cutSums.knownSubtotalMinor,
        uncutKnownSubtotalMinor: uncutSums.knownSubtotalMinor,
        comparisonGaps: gaps,
        expiresAtMs: sharedExpiry,
        selectionFingerprint: boundFp,
      },
    );
  }

  if (cutSums.completeTotalMinor === null || uncutSums.completeTotalMinor === null) {
    return baseEmpty(
      "incomplete_costs",
      "Taxes or fees are unknown on at least one quote; partial subtotals cannot be reported as a verified saving.",
      {
        currency,
        ticketCount,
        uncutSheetCount,
        cutKnownSubtotalMinor: cutSums.knownSubtotalMinor,
        uncutKnownSubtotalMinor: uncutSums.knownSubtotalMinor,
        comparisonGaps: gaps,
        expiresAtMs: sharedExpiry,
        selectionFingerprint: boundFp,
      },
    );
  }

  const cutTotalMinor = cutSums.completeTotalMinor;
  const uncutTotalMinor = uncutSums.completeTotalMinor;
  const cutPerTicketMinor = Math.round((cutTotalMinor / cut.ticketCount) * 100) / 100;
  const uncutPerTicketMinor = Math.round((uncutTotalMinor / uncut.ticketCount) * 100) / 100;
  const deltaMinor = cutTotalMinor - uncutTotalMinor;

  if (deltaMinor <= 0) {
    return baseEmpty(
      "no_saving",
      deltaMinor === 0
        ? "Uncut sheets cost the same as individually cut tickets; no saving applies."
        : `Uncut sheets cost ${formatMoneySimple(Math.abs(deltaMinor), currency ?? "USD")} more than individually cut tickets; no saving applies.`,
      {
        currency,
        ticketCount,
        uncutSheetCount,
        cutTotalMinor,
        uncutTotalMinor,
        cutKnownSubtotalMinor: cutTotalMinor,
        uncutKnownSubtotalMinor: uncutTotalMinor,
        cutPerTicketMinor,
        uncutPerTicketMinor,
        deltaMinor,
        comparisonGaps: gaps,
        expiresAtMs: sharedExpiry,
        selectionFingerprint: boundFp,
      },
    );
  }

  const savingsPerTicketMinor = Math.round((deltaMinor / cut.ticketCount) * 100) / 100;
  const savingsPercent = cutTotalMinor > 0 ? Math.round((deltaMinor / cutTotalMinor) * 10_000) / 100 : 0;
  const curr = currency ?? "USD";

  return {
    status: "verified_saving",
    hasVerifiedSaving: true,
    currency: curr,
    ticketCount: cut.ticketCount,
    uncutSheetCount,
    cutTotalMinor,
    uncutTotalMinor,
    cutKnownSubtotalMinor: cutTotalMinor,
    uncutKnownSubtotalMinor: uncutTotalMinor,
    cutPerTicketMinor,
    uncutPerTicketMinor,
    deltaMinor,
    savingsMinor: deltaMinor,
    savingsPerTicketMinor,
    savingsPercent,
    displaySavingBadge: `Save ${formatMoneySimple(deltaMinor, curr)} (${savingsPercent}%) vs cut tickets — self-cut after delivery`,
    comparisonGaps: gaps,
    expiresAtMs: sharedExpiry,
    selectionFingerprint: boundFp,
    selfSeparationNote: SELF_SEPARATION_DISCLOSURE,
    message: `Verified like-for-like saving of ${formatMoneySimple(deltaMinor, curr)} (${savingsPercent}%) on ${cut.ticketCount} tickets, including printing, setup/finishing, packaging, shipping, taxes, and fees.`,
  };
}

// ---- 5. End-to-End Fail-Closed Fulfillment Submission Gate & PII-Safe Logging ----

/**
 * Prepares a deterministic, idempotent uncut-sheet fulfillment submission payload.
 * Fails closed unless:
 * - orderId is non-empty,
 * - vendor verification & verified lower-cost comparison pass evaluateUncutSheetAvailability(),
 * - print preflight passes runUncutSheetPreflight(),
 * - sheet imposition passes imposeUncutSheetOrder() and verifyImpositionIntegrity(), AND
 * - the verified quote's selectionFingerprint (when present) matches the current order plan.
 */
export function prepareUncutSheetFulfillmentSubmission(input: {
  orderId: string;
  supportStatus?: UncutSheetVendorStatus;
  vendor: UncutSheetVendorSpec | null | undefined;
  items: readonly UncutSheetTicketItem[];
  finish: Finish;
  deliveryMode: DeliveryMode;
  sharedAddress?: ShippingAddress;
  savingsComparison: LikeForLikeSavingsComparison | null | undefined;
  nowMs?: number;
  allowUniformRotation?: boolean;
}): UncutSheetSubmissionGateResult {
  const orderId = input.orderId?.trim();
  if (!orderId) {
    return { ok: false, stage: "order_id", message: "A non-empty orderId is required for sheet-to-order fulfillment mapping." };
  }

  const availability = evaluateUncutSheetAvailability({
    supportStatus: input.supportStatus,
    vendor: input.vendor,
    savingsComparison: input.savingsComparison,
    nowMs: input.nowMs,
  });
  if (!availability.enabled || !input.vendor || !input.vendor.sku) {
    return {
      ok: false,
      stage: "availability",
      message: availability.enabled ? "Vendor specification missing." : availability.message,
      availability,
    };
  }

  const preflight = runUncutSheetPreflight({
    vendor: input.vendor,
    items: input.items,
    finish: input.finish,
    deliveryMode: input.deliveryMode,
    sharedAddress: input.sharedAddress,
    allowUniformRotation: input.allowUniformRotation,
  });
  if (!preflight.ok) {
    return {
      ok: false,
      stage: "preflight",
      message: `Print preflight failed (${preflight.issues.length} issue${preflight.issues.length === 1 ? "" : "s"}): ${preflight.issues[0]?.message ?? "invalid spec"}`,
      availability,
      preflight,
    };
  }

  const plan = imposeUncutSheetOrder({
    orderId,
    vendor: input.vendor,
    items: input.items,
    finish: input.finish,
    deliveryMode: input.deliveryMode,
    sharedAddress: input.sharedAddress,
    allowUniformRotation: input.allowUniformRotation,
  });
  const integrity = verifyImpositionIntegrity(plan, input.items);
  if (!plan.ok || !integrity.ok) {
    return {
      ok: false,
      stage: "imposition",
      message: `Sheet imposition integrity failed: ${(plan.errors[0] ?? integrity.errors[0]) || "unknown imposition error"}`,
      availability,
      preflight,
      plan,
    };
  }

  if (
    !input.savingsComparison?.selectionFingerprint ||
    input.savingsComparison.selectionFingerprint !== plan.selectionFingerprint ||
    input.savingsComparison.ticketCount !== plan.totalTickets ||
    input.savingsComparison.uncutSheetCount !== plan.sheetCount
  ) {
    return {
      ok: false,
      stage: "quote_binding",
      message:
        "Quote comparison is unbound or does not match the current order selection, layout options, ticket count, or imposed sheet count. Refresh quotes and re-approve before supplier submission.",
      availability,
      preflight,
      plan,
    };
  }

  const request: UncutSheetFulfillmentRequest = {
    specVersion: UNCUT_SHEETS_SPEC_VERSION,
    productKind: "uncut_ticket_sheet",
    cutByOrganizer: true,
    disclosure: SELF_SEPARATION_DISCLOSURE,
    orderId,
    vendorId: input.vendor.vendorId,
    sku: input.vendor.sku,
    finish: input.finish,
    deliveryMode: input.deliveryMode,
    idempotencyKey: plan.orderIdempotencyKey,
    selectionFingerprint: plan.selectionFingerprint,
    totalTickets: plan.totalTickets,
    sheetCount: plan.sheetCount,
    unusedSlots: plan.unusedSlots,
    sheetToOrderMap: plan.sheetToOrderMap,
    groups: plan.groups.map((g) => ({
      deliveryGroupId: g.deliveryGroupId,
      groupIdempotencyKey: g.groupIdempotencyKey,
      destination: g.destination,
      country: g.country,
      sheetCount: g.sheetCount,
      totalTickets: g.totalTickets,
      unusedSlots: g.unusedSlots,
      sheetIds: g.sheets.map((s) => s.sheetId),
    })),
  };

  return { ok: true, request, plan, preflight, availability };
}

/** PII-safe summary for logs, telemetry, and test evidence: strips attendee names, street addresses, and postal codes. */
export function sanitizeUncutSheetPlanForLog(plan: UncutSheetImpositionPlan): Record<string, unknown> {
  return {
    ok: plan.ok,
    deliveryMode: plan.deliveryMode,
    vendorId: plan.vendorId,
    vendorStatus: plan.vendorStatus,
    totalTickets: plan.totalTickets,
    sheetCount: plan.sheetCount,
    ticketsPerSheet: plan.ticketsPerSheet,
    occupiedSlots: plan.occupiedSlots,
    unusedSlots: plan.unusedSlots,
    orderIdempotencyKey: plan.orderIdempotencyKey,
    groups: plan.groups.map((g) => ({
      deliveryGroupId: g.deliveryGroupId,
      country: g.country,
      totalTickets: g.totalTickets,
      sheetCount: g.sheetCount,
      occupiedSlots: g.occupiedSlots,
      unusedSlots: g.unusedSlots,
      meetsMinSheets: g.meetsMinSheets,
      sheetIds: g.sheets.map((s) => s.sheetId),
    })),
  };
}
