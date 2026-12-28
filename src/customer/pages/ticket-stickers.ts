// Pure offline foundation for organizer adhesive ticket stickers (issue #69).
// Safe on both browser and server (no "use client", no DOM/storage/Node-only APIs, never imports live fulfillment SDKs).
//
// STRICT HONESTY & FAIL-CLOSED POLICY:
// - Vendor availability, supported sticker SKUs (die-cut, sheet, roll), per-design minimums, and cost savings vs paper
//   tickets are currently UNVERIFIED.
// - VENDOR_SUPPORT_STATUS defaults to "unverified" and VERIFIED_STICKER_VENDORS is intentionally empty ([]).
// - Customer ordering and supplier submission stay refused (isTicketStickerOrderingEnabled() === false) until:
//   (1) a dated primary-source vendor research record confirms sticker specs, material, adhesive, finishes, per-design
//       minimums, supported formats, order path, and physical sample acceptance, AND
//   (2) a current, unexpired 6-line like-for-like quote comparison proves a lower all-in delivered cost vs paper tickets.
import { sha256Hex } from "@/customer/studio/generation/art-identity";
import type { Finish } from "@/customer/studio/types";
import {
  SUPPORTED_SHIPPING_COUNTRIES,
  validateShippingAddress,
  type DeliveryMode,
  type ShippingAddress,
  type SupportedCountry,
} from "./bulk-orders";

export const TICKET_STICKERS_SPEC_VERSION = "2026-12-25.1";

/** Verification status of supplier support for adhesive ticket stickers. */
export type StickerVendorStatus = "unverified" | "verified" | "rejected";

/** Global rollout status. Stays "unverified" until live vendor research + savings proof are checked in. */
export const VENDOR_SUPPORT_STATUS: StickerVendorStatus = "unverified";

/** Confirmed sticker vendor records. Intentionally empty while VENDOR_SUPPORT_STATUS is "unverified". */
export const VERIFIED_STICKER_VENDORS: readonly StickerVendorSpec[] = Object.freeze([]);

export type StickerFormat = "die-cut" | "sheet" | "roll";
export const STICKER_FORMATS: readonly StickerFormat[] = Object.freeze(["die-cut", "sheet", "roll"]);

export type StickerOrderMethod = "api" | "portal" | "manual-quote" | "unknown";
export type RollUnwindDirection = "top-first" | "bottom-first" | "right-first" | "left-first";

/** Mandatory disclosure whenever adhesive ticket stickers are previewed, estimated, quoted, or ordered. */
export const STICKER_PRODUCT_DISCLOSURE =
  "Adhesive ticket stickers are printed on sticker stock (not paper cardstock). Review sticker format (die-cut, sheet, or roll), adhesive, finish, and per-design minimums before ordering.";

export interface StickerDimensionsIn {
  widthIn: number;
  heightIn: number;
}

export interface StickerMarginsIn {
  topIn: number;
  rightIn: number;
  bottomIn: number;
  leftIn: number;
}

export interface StickerCutGuideSpec {
  /** Whether printed kiss-cut / crop marks are permitted by the supplier on sheets. */
  permitted: boolean;
  /** Minimum spacing between adjacent sticker trim edges in inches. Must be >= 2 * bleedIn when bleedIn > 0. */
  gutterIn: number;
  markLengthIn?: number;
  markOffsetIn?: number;
}

export interface DieCutFormatSpec {
  minWidthIn: number;
  minHeightIn: number;
  maxWidthIn: number;
  maxHeightIn: number;
  /** Border / cutline clearance around finished trim edge in inches (>= bleedIn). */
  cutlineMarginIn: number;
  minStickersPerOrder: number;
  maxStickersPerOrder: number | null;
}

export interface StickerSheetFormatSpec {
  sheet: StickerDimensionsIn;
  margins: StickerMarginsIn;
  cutGuides: StickerCutGuideSpec;
  minSheetsPerOrder: number;
  maxSheetsPerOrder: number | null;
}

export interface StickerRollFormatSpec {
  /** Fixed or standard number of stickers wound per roll (positive integer >= 1). */
  stickersPerRoll: number;
  maxStickerWidthIn: number;
  maxStickerLengthIn: number;
  /** Inner cardboard core diameter in inches (e.g., 3 in). */
  coreDiameterIn: number;
  maxRollOuterDiameterIn?: number | null;
  /** Web gap between consecutive stickers along the roll in inches (must be >= 2 * bleedIn). */
  gapIn: number;
  supportedUnwindDirections: readonly RollUnwindDirection[];
  minRollsPerOrder: number;
  maxRollsPerOrder: number | null;
}

export interface StickerVendorSpec {
  vendorId: string;
  vendorName: string;
  /** Confirmed supplier SKU for sticker orders. Null while unverified. Never guessed. */
  sku: string | null;
  /** Optional per-format SKUs when a vendor uses distinct SKUs for die-cut, sheet, and roll. */
  skuByFormat?: Partial<Record<StickerFormat, string | null>>;
  status: StickerVendorStatus;
  /** ISO YYYY-MM-DD research verification date, or null while unverified. */
  researchedAt: string | null;
  /** Primary HTTPS evidence links (supplier spec page, quote/sample documentation). */
  sourceUrls: readonly string[];
  /** Delivery formats confirmed for this vendor record. */
  supportedFormats: readonly StickerFormat[];
  /** Sticker face stock (e.g., "3.5mil matte white vinyl", "BOPP"). Null while unverified. */
  material: string | null;
  /** Adhesive specification (e.g., "permanent acrylic", "removable"). Null while unverified. */
  adhesive: string | null;
  /** Verified printed finishes (never includes screen-only effects such as "holo"). */
  supportedFinishes: readonly Finish[];
  /** Required outer bleed per side in inches. */
  bleedIn: number;
  /** Required interior safe-area inset from trim/cutline edge in inches. */
  safeAreaIn: number;
  /** Minimum effective artwork resolution required in DPI. */
  minDpi: number;
  /** Minimum sticker quantity required per distinct design within an order/delivery group. */
  minStickersPerDesign: number;
  /** Whether one order/delivery group can combine multiple distinct artwork designs. */
  multiDesignSupported: boolean;
  /** Whether personalized attendee details (name/seat/extra) are supported on stickers. */
  personalizationSupported: boolean;
  /** True when each unique personalization requires its own design setup & per-design minimum. */
  personalizationCountsAsSeparateDesign: boolean;
  /** Setup/plate fee per design in minor currency units, or null if unknown. */
  setupFeePerDesignMinor: number | null;
  dieCutSpec?: DieCutFormatSpec | null;
  sheetSpec?: StickerSheetFormatSpec | null;
  rollSpec?: StickerRollFormatSpec | null;
  /** Supported destination countries (ISO-2 uppercase). */
  supportedCountries: readonly SupportedCountry[];
  orderMethod: StickerOrderMethod;
  estimatedProductionDays: { min: number; max: number } | null;
  /** True only after a physical sample or equivalent supplier acceptance evidence is recorded. */
  sampleAccepted: boolean;
  notes?: string;
}

export interface StickerPersonalization {
  attendeeName: string;
  seat?: string;
  extra?: string;
  fields?: Readonly<Record<string, string>>;
}

export interface StickerTicketItem {
  /** Stable participant / roster row identifier (from #67 organizer bulk orders). */
  rowId: string;
  /** Approved stub / ticket artifact identifier. */
  stubId: string;
  /** Immutable approved artwork/composition hash bound to this ticket sticker. */
  artworkHash: string;
  /** Exact number of sticker copies requested for this row (positive integer >= 1). */
  quantity: number;
  /** Personalized details preserved verbatim on every copy when supported. */
  personalization: StickerPersonalization;
  /** Finished sticker trim dimensions in canonical inches. */
  trimIn: StickerDimensionsIn;
  /** Bleed provided by the sticker artwork on each edge in inches. */
  bleedIn: number;
  /** Safe-area inset respected by text and critical artwork in inches. */
  safeAreaIn: number;
  /** Effective artwork resolution at final sticker trim size in DPI. */
  effectiveDpi: number;
  /** Optional explicit delivery group ID (must share one identical destination address). */
  deliveryGroupId?: string;
  /** Destination postal address used in participant delivery mode. */
  destination?: ShippingAddress;
}

export interface StickerBoxIn {
  xIn: number;
  yIn: number;
  widthIn: number;
  heightIn: number;
}

export interface OccupiedStickerSlot {
  rowId: string;
  stubId: string;
  artworkHash: string;
  designKey: string;
  copyIndex: number;
  quantityOfItem: number;
  personalization: StickerPersonalization;
}

export type StickerUnitSlotAssignment =
  | {
      status: "occupied";
      slotIndex: number;
      row: number;
      col: number;
      rotationDeg: 0 | 90;
      trimBoxIn: StickerBoxIn;
      bleedBoxIn: StickerBoxIn;
      safeAreaBoxIn: StickerBoxIn;
      sticker: OccupiedStickerSlot;
    }
  | {
      status: "unused";
      slotIndex: number;
      row: number;
      col: number;
      rotationDeg: 0 | 90;
      trimBoxIn: StickerBoxIn;
      bleedBoxIn: StickerBoxIn;
      safeAreaBoxIn: StickerBoxIn;
      sticker: null;
    };

export interface StickerProductionUnit {
  unitId: string;
  unitKind: "individual" | "sheet" | "roll";
  /** 1-indexed unit number within its delivery group. */
  unitNumber: number;
  deliveryGroupId: string;
  destinationKey: string;
  trimIn: StickerDimensionsIn;
  rotationDeg: 0 | 90;
  cols: number;
  rows: number;
  capacityPerUnit: number;
  occupiedSlots: number;
  unusedSlots: number;
  rollUnwindDirection: RollUnwindDirection | null;
  slots: StickerUnitSlotAssignment[];
  contentHash: string;
}

export interface DesignStickerBreakdown {
  designKey: string;
  stubId: string;
  artworkHash: string;
  stickerCount: number;
  minStickersRequired: number;
  meetsMinPerDesign: boolean;
}

export interface StickerUnitToOrderMappingEntry {
  unitId: string;
  unitKind: "individual" | "sheet" | "roll";
  orderId: string;
  deliveryGroupId: string;
  unitNumber: number;
  destinationCountry: SupportedCountry;
  occupiedSlots: number;
  unusedSlots: number;
  contentHash: string;
  stickerRefs: {
    slotIndex: number;
    rowId: string;
    stubId: string;
    artworkHash: string;
    designKey: string;
    copyIndex: number;
  }[];
}

export interface DeliveryGroupStickerPlan {
  deliveryGroupId: string;
  destinationKey: string;
  destination: ShippingAddress;
  country: SupportedCountry;
  format: StickerFormat;
  totalStickers: number;
  unitKind: "individual" | "sheet" | "roll";
  unitCount: number;
  dieCutCount: number;
  sheetCount: number;
  rollCount: number;
  stickersPerSheet: number | null;
  stickersPerRoll: number | null;
  occupiedSlots: number;
  unusedSlots: number;
  designCount: number;
  designBreakdown: DesignStickerBreakdown[];
  meetsMinPerDesign: boolean;
  minUnitsRequired: number;
  maxUnitsAllowed: number | null;
  meetsMinOrderUnits: boolean;
  withinMaxOrderUnits: boolean;
  units: StickerProductionUnit[];
  groupIdempotencyKey: string;
}

export interface TicketStickerPlan {
  ok: boolean;
  errors: string[];
  format: StickerFormat;
  deliveryMode: DeliveryMode;
  vendorId: string;
  sku: string | null;
  vendorStatus: StickerVendorStatus;
  material: string | null;
  adhesive: string | null;
  finish: Finish;
  totalStickers: number;
  unitKind: "individual" | "sheet" | "roll";
  unitCount: number;
  dieCutCount: number;
  sheetCount: number;
  rollCount: number;
  stickersPerSheet: number | null;
  stickersPerRoll: number | null;
  occupiedSlots: number;
  unusedSlots: number;
  designCount: number;
  groups: DeliveryGroupStickerPlan[];
  units: StickerProductionUnit[];
  unitToOrderMap: StickerUnitToOrderMappingEntry[];
  orderIdempotencyKey: string;
  selectionFingerprint: string;
  disclosure: string;
}

export interface StickerSheetGridComputation {
  fits: boolean;
  cols: number;
  rows: number;
  stickersPerSheet: number;
  rotationDeg: 0 | 90;
  cellWidthIn: number;
  cellHeightIn: number;
  effectiveGutterIn: number;
  originXIn: number;
  originYIn: number;
  printableWidthIn: number;
  printableHeightIn: number;
}

export interface StickerRollCapacityComputation {
  fits: boolean;
  rotationDeg: 0 | 90;
  stickersPerRoll: number;
  cellWidthIn: number;
  cellHeightIn: number;
  effectiveGapIn: number;
  maxStickerWidthIn: number;
  maxStickerLengthIn: number;
}

export interface DieCutFitComputation {
  fits: boolean;
  rotationDeg: 0 | 90;
  cellWidthIn: number;
  cellHeightIn: number;
  cutlineMarginIn: number;
}

export type StickerGateBlockReason =
  | "global_support_unverified"
  | "missing_vendor_spec"
  | "vendor_not_verified"
  | "format_not_supported"
  | "invalid_vendor_spec"
  | "missing_supplier_sample_evidence"
  | "missing_savings_comparison"
  | "savings_comparison_stale"
  | "savings_not_verified";

export type TicketStickerAvailabilityGate =
  | {
      enabled: true;
      status: "verified";
      vendorId: string;
      sku: string;
      researchedAt: string;
      disclosure: string;
      savingsMinor: number;
      savingsPerStickerMinor: number;
    }
  | {
      enabled: false;
      status: StickerVendorStatus;
      reasons: StickerGateBlockReason[];
      message: string;
    };

export interface TicketStickerAvailabilityInput {
  supportStatus?: StickerVendorStatus;
  vendor?: StickerVendorSpec | null;
  format?: StickerFormat;
  savingsComparison?: LikeForLikeStickerComparison | null;
  nowMs?: number;
}

export interface StickerVendorSpecValidationResult {
  ok: boolean;
  errors: string[];
  missingSampleEvidence: boolean;
}

export type TicketStickerPreflightCode =
  | "unknown_vendor_spec"
  | "unsupported_format"
  | "invalid_vendor_geometry"
  | "invalid_sheet_dimensions"
  | "invalid_sheet_margins"
  | "invalid_cut_guide_gutter"
  | "invalid_cut_guide_marks"
  | "invalid_roll_gap"
  | "unsupported_unwind_direction"
  | "invalid_vendor_quantity_limits"
  | "incomplete_vendor_spec"
  | "unsupported_finish"
  | "empty_ticket_batch"
  | "invalid_ticket_identity"
  | "invalid_ticket_quantity"
  | "invalid_ticket_dimensions"
  | "ticket_exceeds_format_bounds"
  | "insufficient_bleed"
  | "insufficient_safe_area"
  | "insufficient_resolution"
  | "personalization_unsupported"
  | "multiple_designs_unsupported"
  | "below_minimum_per_design"
  | "invalid_destination"
  | "unsupported_destination_country"
  | "delivery_group_destination_conflict"
  | "below_minimum_order_units"
  | "exceeds_maximum_order_units";

export interface TicketStickerPreflightIssue {
  code: TicketStickerPreflightCode;
  severity: "error";
  message: string;
  rowId?: string;
  designKey?: string;
  deliveryGroupId?: string;
  field?: string;
}

export interface TicketStickerPreflightResult {
  ok: boolean;
  issues: TicketStickerPreflightIssue[];
  checkedGroups: number;
  checkedUnits: number;
  checkedStickers: number;
  checkedDesigns: number;
}

export interface StickerCostBreakdownMinor {
  printingMinor: number;
  setupAndFinishingMinor: number;
  packagingMinor: number;
  shippingMinor: number;
  /** Taxes / duties in minor currency units, or null when unknown/unquoted. */
  taxesMinor: number | null;
  /** Platform, supplier, or payment fees in minor currency units, or null when unknown/unquoted. */
  feesMinor: number | null;
}

export interface ComparableStickerQuote {
  quoteId: string;
  productKind: "paper_tickets" | "ticket_stickers";
  stickerFormat?: StickerFormat | null;
  supplier: string;
  sku: string | null;
  currency: string;
  /** Number of individual tickets or stickers quoted. */
  ticketCount: number;
  sheetCount?: number | null;
  rollCount?: number | null;
  dieCutCount?: number | null;
  designCount?: number | null;
  trimIn?: StickerDimensionsIn | null;
  material: string;
  adhesive?: string | null;
  finish: Finish;
  destinationCountry: SupportedCountry;
  destinationPostalCode: string;
  deliveryService: string;
  costs: StickerCostBreakdownMinor;
  quotedAtMs: number;
  expiresAtMs: number;
  selectionFingerprint?: string;
}

export type StickerComparisonGapCode =
  | "currency_mismatch"
  | "ticket_count_mismatch"
  | "destination_country_mismatch"
  | "destination_postal_mismatch"
  | "finish_mismatch"
  | "delivery_service_mismatch"
  | "dimension_mismatch"
  | "design_count_mismatch"
  | "selection_fingerprint_mismatch"
  | "unknown_taxes"
  | "unknown_fees";

export interface StickerComparisonGap {
  code: StickerComparisonGapCode;
  message: string;
  blocksSavingClaim: boolean;
}

export type StickerSavingsComparisonStatus =
  | "verified_saving"
  | "no_saving"
  | "missing_quote"
  | "stale_quote"
  | "mismatched_comparison"
  | "incomplete_costs"
  | "invalid_quote";

export interface LikeForLikeStickerComparison {
  status: StickerSavingsComparisonStatus;
  hasVerifiedSaving: boolean;
  currency: string | null;
  ticketCount: number | null;
  stickerFormat: StickerFormat | null;
  sheetCount: number | null;
  rollCount: number | null;
  dieCutCount: number | null;
  designCount: number | null;
  paperTotalMinor: number | null;
  stickerTotalMinor: number | null;
  paperKnownSubtotalMinor: number | null;
  stickerKnownSubtotalMinor: number | null;
  paperPerTicketMinor: number | null;
  stickerPerTicketMinor: number | null;
  deltaMinor: number | null;
  savingsMinor: number;
  savingsPerStickerMinor: number;
  savingsPercent: number;
  displaySavingBadge: string | null;
  comparisonGaps: StickerComparisonGap[];
  productDifferenceNote: string;
  expiresAtMs: number | null;
  selectionFingerprint: string | null;
  disclosure: string;
  message: string;
}

export interface TicketStickerFulfillmentRequest {
  specVersion: string;
  productKind: "ticket_sticker";
  format: StickerFormat;
  material: string;
  adhesive: string;
  finish: Finish;
  disclosure: string;
  orderId: string;
  vendorId: string;
  sku: string;
  deliveryMode: DeliveryMode;
  idempotencyKey: string;
  selectionFingerprint: string;
  totalStickers: number;
  unitKind: "individual" | "sheet" | "roll";
  unitCount: number;
  dieCutCount: number;
  sheetCount: number;
  rollCount: number;
  unusedSlots: number;
  designCount: number;
  unitToOrderMap: StickerUnitToOrderMappingEntry[];
  groups: {
    deliveryGroupId: string;
    groupIdempotencyKey: string;
    destination: ShippingAddress;
    country: SupportedCountry;
    unitCount: number;
    dieCutCount: number;
    sheetCount: number;
    rollCount: number;
    totalStickers: number;
    unusedSlots: number;
    designCount: number;
    unitIds: string[];
  }[];
}

export type TicketStickerSubmissionGateResult =
  | {
      ok: true;
      request: TicketStickerFulfillmentRequest;
      plan: TicketStickerPlan;
      preflight: TicketStickerPreflightResult;
      availability: Extract<TicketStickerAvailabilityGate, { enabled: true }>;
    }
  | {
      ok: false;
      stage: "order_id" | "availability" | "preflight" | "planning" | "quote_binding";
      message: string;
      availability?: TicketStickerAvailabilityGate;
      preflight?: TicketStickerPreflightResult;
      plan?: TicketStickerPlan;
    };

export interface UnverifiedStickerUnitEstimate {
  verified: false;
  format: StickerFormat;
  stickerCount: number;
  unitKind: "individual" | "sheet" | "roll";
  estimatedUnits: number;
  capacityPerUnit: number | null;
  summary: string;
  note: string;
}

// ---- Internal numeric, date, URL, and deterministic hashing helpers ----

const UNIT_SCALE = 10_000;
const MIN_REASONABLE_DPI = 150;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SUPPORTED_COUNTRY_SET = new Set<string>(SUPPORTED_SHIPPING_COUNTRIES);
const PRINTABLE_FINISH_SET = new Set<string>(["matte", "foil"]);
const STICKER_FORMAT_SET = new Set<string>(STICKER_FORMATS);
const UNWIND_SET = new Set<string>(["top-first", "bottom-first", "right-first", "left-first"]);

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

function trimKeyOf(trimIn: StickerDimensionsIn | null | undefined): string {
  if (!trimIn || !isPosFinite(trimIn.widthIn) || !isPosFinite(trimIn.heightIn)) return "invalid";
  return `${fromUnits(toUnits(trimIn.widthIn))}x${fromUnits(toUnits(trimIn.heightIn))}`;
}

function clonePersonalization(p: StickerPersonalization): StickerPersonalization {
  return {
    attendeeName: p.attendeeName,
    ...(p.seat !== undefined ? { seat: p.seat } : {}),
    ...(p.extra !== undefined ? { extra: p.extra } : {}),
    ...(p.fields !== undefined ? { fields: { ...p.fields } } : {}),
  };
}

function hasPersonalizationDetails(p: StickerPersonalization | null | undefined): boolean {
  if (!p) return false;
  if (p.attendeeName && p.attendeeName.trim().length > 0) return true;
  if (p.seat && p.seat.trim().length > 0) return true;
  if (p.extra && p.extra.trim().length > 0) return true;
  if (p.fields && Object.values(p.fields).some((v) => typeof v === "string" && v.trim().length > 0)) return true;
  return false;
}

function designKeyFor(vendor: Pick<StickerVendorSpec, "personalizationCountsAsSeparateDesign">, item: StickerTicketItem): string {
  if (vendor.personalizationCountsAsSeparateDesign) {
    return `${item.stubId}::${item.artworkHash}::${sha256String(stableStringify(item.personalization)).slice(0, 12)}`;
  }
  return `${item.stubId}::${item.artworkHash}`;
}

function normalizePostalForCompare(postal: string): string {
  return postal.trim().toUpperCase().replace(/[\s-]+/g, "");
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function formatMoneySimple(minor: number, currency: string): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  const major = (abs / 100).toFixed(2);
  return currency.toUpperCase() === "USD" ? `${sign}$${major}` : `${sign}${major} ${currency.toUpperCase()}`;
}

function skuForFormat(vendor: StickerVendorSpec, format: StickerFormat): string | null {
  const byFmt = vendor.skuByFormat?.[format];
  if (typeof byFmt === "string" && byFmt.trim()) return byFmt.trim();
  return vendor.sku && vendor.sku.trim() ? vendor.sku.trim() : null;
}

function unitKindForFormat(format: StickerFormat): "individual" | "sheet" | "roll" {
  return format === "die-cut" ? "individual" : format;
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

function validateVendorFormatSpecs(
  spec: StickerVendorSpec,
): { code: TicketStickerPreflightCode; field: string; message: string }[] {
  const issues: { code: TicketStickerPreflightCode; field: string; message: string }[] = [];

  if (!Array.isArray(spec.supportedFormats) || spec.supportedFormats.length === 0) {
    issues.push({
      code: "incomplete_vendor_spec",
      field: "supportedFormats",
      message: "Vendor supported sticker formats are unknown.",
    });
  } else if (spec.supportedFormats.some((f) => !STICKER_FORMAT_SET.has(f))) {
    issues.push({
      code: "unsupported_format",
      field: "supportedFormats",
      message: "Vendor supportedFormats contains an unrecognized sticker format.",
    });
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

  if (!Number.isInteger(spec.minStickersPerDesign) || spec.minStickersPerDesign < 1) {
    issues.push({
      code: "invalid_vendor_quantity_limits",
      field: "minStickersPerDesign",
      message: "Vendor minStickersPerDesign must be a whole number >= 1.",
    });
  }

  if (spec.setupFeePerDesignMinor !== null && !isNonNegInt(spec.setupFeePerDesignMinor)) {
    issues.push({
      code: "incomplete_vendor_spec",
      field: "setupFeePerDesignMinor",
      message: "Vendor setupFeePerDesignMinor must be a non-negative integer or null.",
    });
  }

  if (!spec.material || !spec.material.trim()) {
    issues.push({
      code: "incomplete_vendor_spec",
      field: "material",
      message: "Vendor sticker face stock material is unknown.",
    });
  }
  if (!spec.adhesive || !spec.adhesive.trim()) {
    issues.push({
      code: "incomplete_vendor_spec",
      field: "adhesive",
      message: "Vendor sticker adhesive specification is unknown.",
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
      message: `Vendor supportedCountries contains an unrecognized country code. Supported: ${SUPPORTED_SHIPPING_COUNTRIES.join(", ")}.`,
    });
  }

  if (!Array.isArray(spec.supportedFinishes) || spec.supportedFinishes.length === 0) {
    issues.push({
      code: "incomplete_vendor_spec",
      field: "supportedFinishes",
      message: "Vendor supported sticker finishes are unknown.",
    });
  } else if (spec.supportedFinishes.includes("holo")) {
    issues.push({
      code: "unsupported_finish",
      field: "supportedFinishes",
      message: 'Screen-only finish "holo" cannot be listed as a verified printed sticker finish.',
    });
  } else if (spec.supportedFinishes.some((f) => !PRINTABLE_FINISH_SET.has(f))) {
    issues.push({
      code: "unsupported_finish",
      field: "supportedFinishes",
      message: "Vendor supportedFinishes contains an unsupported finish value.",
    });
  }

  if (spec.supportedFormats?.includes("die-cut")) {
    const dc = spec.dieCutSpec;
    if (!dc) {
      issues.push({
        code: "incomplete_vendor_spec",
        field: "dieCutSpec",
        message: "Vendor supports die-cut stickers but dieCutSpec is missing.",
      });
    } else {
      if (
        !isPosFinite(dc.minWidthIn) ||
        !isPosFinite(dc.minHeightIn) ||
        !isPosFinite(dc.maxWidthIn) ||
        !isPosFinite(dc.maxHeightIn) ||
        toUnits(dc.maxWidthIn) < toUnits(dc.minWidthIn) ||
        toUnits(dc.maxHeightIn) < toUnits(dc.minHeightIn)
      ) {
        issues.push({
          code: "invalid_vendor_geometry",
          field: "dieCutSpec",
          message: "Die-cut sticker dimension bounds are invalid.",
        });
      }
      if (!isNonNegFinite(dc.cutlineMarginIn) || (isNonNegFinite(spec.bleedIn) && toUnits(dc.cutlineMarginIn) < toUnits(spec.bleedIn))) {
        issues.push({
          code: "invalid_vendor_geometry",
          field: "dieCutSpec.cutlineMarginIn",
          message: "Die-cut cutline margin must be finite and >= bleedIn.",
        });
      }
      if (!Number.isInteger(dc.minStickersPerOrder) || dc.minStickersPerOrder < 1) {
        issues.push({
          code: "invalid_vendor_quantity_limits",
          field: "dieCutSpec.minStickersPerOrder",
          message: "Die-cut minStickersPerOrder must be a whole number >= 1.",
        });
      }
      if (dc.maxStickersPerOrder !== null && (!Number.isInteger(dc.maxStickersPerOrder) || dc.maxStickersPerOrder < dc.minStickersPerOrder)) {
        issues.push({
          code: "invalid_vendor_quantity_limits",
          field: "dieCutSpec.maxStickersPerOrder",
          message: "Die-cut maxStickersPerOrder must be null or >= minStickersPerOrder.",
        });
      }
    }
  }

  if (spec.supportedFormats?.includes("sheet")) {
    const sh = spec.sheetSpec;
    if (!sh) {
      issues.push({
        code: "incomplete_vendor_spec",
        field: "sheetSpec",
        message: "Vendor supports sticker sheets but sheetSpec is missing.",
      });
    } else {
      if (!sh.sheet || !isPosFinite(sh.sheet.widthIn) || !isPosFinite(sh.sheet.heightIn)) {
        issues.push({
          code: "invalid_sheet_dimensions",
          field: "sheetSpec.sheet",
          message: "Sticker sheet width and height must be positive finite numbers in inches.",
        });
      }
      if (
        !sh.margins ||
        !isNonNegFinite(sh.margins.topIn) ||
        !isNonNegFinite(sh.margins.rightIn) ||
        !isNonNegFinite(sh.margins.bottomIn) ||
        !isNonNegFinite(sh.margins.leftIn)
      ) {
        issues.push({
          code: "invalid_sheet_margins",
          field: "sheetSpec.margins",
          message: "Sticker sheet margins must be non-negative finite numbers.",
        });
      } else if (sh.sheet && isPosFinite(sh.sheet.widthIn) && isPosFinite(sh.sheet.heightIn)) {
        const printableW = toUnits(sh.sheet.widthIn) - toUnits(sh.margins.leftIn) - toUnits(sh.margins.rightIn);
        const printableH = toUnits(sh.sheet.heightIn) - toUnits(sh.margins.topIn) - toUnits(sh.margins.bottomIn);
        if (printableW <= 0 || printableH <= 0) {
          issues.push({
            code: "invalid_sheet_margins",
            field: "sheetSpec.margins",
            message: "Sticker sheet margins leave zero printable area.",
          });
        }
      }
      if (!sh.cutGuides || !isNonNegFinite(sh.cutGuides.gutterIn)) {
        issues.push({
          code: "invalid_cut_guide_gutter",
          field: "sheetSpec.cutGuides.gutterIn",
          message: "Sticker sheet gutter must be a non-negative finite number.",
        });
      } else if (isNonNegFinite(spec.bleedIn) && toUnits(sh.cutGuides.gutterIn) < 2 * toUnits(spec.bleedIn)) {
        issues.push({
          code: "invalid_cut_guide_gutter",
          field: "sheetSpec.cutGuides.gutterIn",
          message: `Sticker sheet gutter (${sh.cutGuides.gutterIn} in) must be at least 2 × bleed (${2 * spec.bleedIn} in).`,
        });
      }
      if (sh.cutGuides?.permitted) {
        const markLen = sh.cutGuides.markLengthIn ?? 0;
        const markOff = sh.cutGuides.markOffsetIn ?? spec.bleedIn;
        if (!isNonNegFinite(markLen) || !isNonNegFinite(markOff)) {
          issues.push({
            code: "invalid_cut_guide_marks",
            field: "sheetSpec.cutGuides",
            message: "Permitted sheet cut-guide mark length and offset must be non-negative finite numbers.",
          });
        } else if (isNonNegFinite(spec.bleedIn) && toUnits(markOff) < toUnits(spec.bleedIn)) {
          issues.push({
            code: "invalid_cut_guide_marks",
            field: "sheetSpec.cutGuides.markOffsetIn",
            message: `Cut-guide mark offset (${markOff} in) must be at least bleed (${spec.bleedIn} in).`,
          });
        }
      }
      if (!Number.isInteger(sh.minSheetsPerOrder) || sh.minSheetsPerOrder < 1) {
        issues.push({
          code: "invalid_vendor_quantity_limits",
          field: "sheetSpec.minSheetsPerOrder",
          message: "Sticker sheet minSheetsPerOrder must be a whole number >= 1.",
        });
      }
      if (sh.maxSheetsPerOrder !== null && (!Number.isInteger(sh.maxSheetsPerOrder) || sh.maxSheetsPerOrder < sh.minSheetsPerOrder)) {
        issues.push({
          code: "invalid_vendor_quantity_limits",
          field: "sheetSpec.maxSheetsPerOrder",
          message: "Sticker sheet maxSheetsPerOrder must be null or >= minSheetsPerOrder.",
        });
      }
    }
  }

  if (spec.supportedFormats?.includes("roll")) {
    const rl = spec.rollSpec;
    if (!rl) {
      issues.push({
        code: "incomplete_vendor_spec",
        field: "rollSpec",
        message: "Vendor supports roll stickers but rollSpec is missing.",
      });
    } else {
      if (!Number.isInteger(rl.stickersPerRoll) || rl.stickersPerRoll < 1) {
        issues.push({
          code: "invalid_vendor_quantity_limits",
          field: "rollSpec.stickersPerRoll",
          message: "Roll stickersPerRoll must be a whole number >= 1.",
        });
      }
      if (!isPosFinite(rl.maxStickerWidthIn) || !isPosFinite(rl.maxStickerLengthIn) || !isPosFinite(rl.coreDiameterIn)) {
        issues.push({
          code: "invalid_vendor_geometry",
          field: "rollSpec",
          message: "Roll sticker maximum dimensions and coreDiameterIn must be positive finite numbers.",
        });
      }
      if (!isNonNegFinite(rl.gapIn) || (isNonNegFinite(spec.bleedIn) && toUnits(rl.gapIn) < 2 * toUnits(spec.bleedIn))) {
        issues.push({
          code: "invalid_roll_gap",
          field: "rollSpec.gapIn",
          message: `Roll web gap (${rl.gapIn} in) must be at least 2 × bleed (${2 * spec.bleedIn} in).`,
        });
      }
      if (!Array.isArray(rl.supportedUnwindDirections) || rl.supportedUnwindDirections.length === 0 || rl.supportedUnwindDirections.some((d) => !UNWIND_SET.has(d))) {
        issues.push({
          code: "unsupported_unwind_direction",
          field: "rollSpec.supportedUnwindDirections",
          message: "Roll supportedUnwindDirections must list at least one valid unwind orientation.",
        });
      }
      if (!Number.isInteger(rl.minRollsPerOrder) || rl.minRollsPerOrder < 1) {
        issues.push({
          code: "invalid_vendor_quantity_limits",
          field: "rollSpec.minRollsPerOrder",
          message: "Roll minRollsPerOrder must be a whole number >= 1.",
        });
      }
      if (rl.maxRollsPerOrder !== null && (!Number.isInteger(rl.maxRollsPerOrder) || rl.maxRollsPerOrder < rl.minRollsPerOrder)) {
        issues.push({
          code: "invalid_vendor_quantity_limits",
          field: "rollSpec.maxRollsPerOrder",
          message: "Roll maxRollsPerOrder must be null or >= minRollsPerOrder.",
        });
      }
    }
  }

  return issues;
}

/** Validates whether a sticker vendor research record is complete, dated, and verified for production. */
export function validateStickerVendorSpec(spec: StickerVendorSpec | null | undefined): StickerVendorSpecValidationResult {
  if (!spec || typeof spec !== "object") {
    return { ok: false, errors: ["Sticker vendor specification is missing."], missingSampleEvidence: true };
  }
  const errors: string[] = [];
  if (!spec.vendorId?.trim()) errors.push("Vendor ID is required.");
  if (!spec.vendorName?.trim()) errors.push("Vendor name is required.");
  if (spec.status !== "verified") errors.push(`Vendor status is "${spec.status}", not "verified".`);
  const hasAnySku = Boolean(spec.sku?.trim()) || Boolean(spec.skuByFormat && Object.values(spec.skuByFormat).some((s) => typeof s === "string" && s.trim()));
  if (!hasAnySku) errors.push("Confirmed supplier SKU is required.");
  if (!isValidIsoDate(spec.researchedAt)) errors.push("A valid YYYY-MM-DD vendor research date is required.");
  if (!Array.isArray(spec.sourceUrls) || spec.sourceUrls.length === 0 || !spec.sourceUrls.every(isValidHttpsUrl)) {
    errors.push("At least one valid HTTPS primary evidence URL is required.");
  }
  const missingSampleEvidence = spec.sampleAccepted !== true;
  if (missingSampleEvidence) {
    errors.push("Supplier sample or equivalent acceptance evidence is required before enabling sticker ordering.");
  }
  for (const issue of validateVendorFormatSpecs(spec)) {
    errors.push(issue.message);
  }
  return { ok: errors.length === 0, errors, missingSampleEvidence };
}

/**
 * Evaluates the fail-closed availability gate for adhesive ticket stickers (#69 AC 1 & AC 4).
 * Defaults to disabled ("unverified") and refuses ordering unless ALL of:
 * 1. Rollout supportStatus is "verified",
 * 2. A dated, verified vendor spec with material, adhesive, format specs, and sample acceptance exists, AND
 * 3. An unexpired 6-line like-for-like quote comparison proves lower all-in delivered cost vs paper tickets.
 */
export function evaluateTicketStickerAvailability(
  input: TicketStickerAvailabilityInput = {},
): TicketStickerAvailabilityGate {
  const supportStatus = input.supportStatus ?? VENDOR_SUPPORT_STATUS;
  const nowMs = input.nowMs ?? Date.now();
  const reasons: StickerGateBlockReason[] = [];

  if (supportStatus !== "verified") {
    reasons.push("global_support_unverified");
  }

  const vendor = input.vendor ?? null;
  if (!vendor) {
    reasons.push("missing_vendor_spec");
  } else {
    if (vendor.status !== "verified") reasons.push("vendor_not_verified");
    if (input.format && !vendor.supportedFormats?.includes(input.format)) {
      reasons.push("format_not_supported");
    }
    const check = validateStickerVendorSpec(vendor);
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
    comparison.paperTotalMinor === null ||
    comparison.stickerTotalMinor === null ||
    comparison.stickerTotalMinor >= comparison.paperTotalMinor ||
    comparison.comparisonGaps.some((g) => g.blocksSavingClaim)
  ) {
    reasons.push("savings_not_verified");
  }

  const resolvedSku = vendor ? (input.format ? skuForFormat(vendor, input.format) : vendor.sku) : null;
  if (reasons.length > 0 || !vendor || !resolvedSku || !vendor.researchedAt || !comparison) {
    const uniqueReasons = [...new Set(reasons)];
    return {
      enabled: false,
      status: supportStatus === "verified" ? (vendor?.status ?? "unverified") : supportStatus,
      reasons: uniqueReasons,
      message:
        "Adhesive ticket stickers are unavailable until dated vendor research confirms an adhesive sticker SKU and a current like-for-like quote proves lower delivered cost vs paper tickets.",
    };
  }

  return {
    enabled: true,
    status: "verified",
    vendorId: vendor.vendorId,
    sku: resolvedSku,
    researchedAt: vendor.researchedAt,
    disclosure: STICKER_PRODUCT_DISCLOSURE,
    savingsMinor: comparison.savingsMinor,
    savingsPerStickerMinor: comparison.savingsPerStickerMinor,
  };
}

/** Convenience fail-closed boolean gate: defaults to false ("unverified"). */
export function isTicketStickerOrderingEnabled(input?: TicketStickerAvailabilityInput): boolean {
  return evaluateTicketStickerAvailability(input).enabled;
}

// ---- 2. Deterministic Sticker Format Geometry (Die-Cut, Sheet, Roll) ----

function sheetGridForOrientation(
  vendor: StickerVendorSpec,
  sheetSpec: StickerSheetFormatSpec,
  cellWIn: number,
  cellHIn: number,
  rotationDeg: 0 | 90,
): StickerSheetGridComputation {
  const sheetW = toUnits(sheetSpec.sheet.widthIn);
  const sheetH = toUnits(sheetSpec.sheet.heightIn);
  const marginL = toUnits(sheetSpec.margins.leftIn);
  const marginR = toUnits(sheetSpec.margins.rightIn);
  const marginT = toUnits(sheetSpec.margins.topIn);
  const marginB = toUnits(sheetSpec.margins.bottomIn);
  const bleed = toUnits(vendor.bleedIn);
  const gutter = Math.max(toUnits(sheetSpec.cutGuides.gutterIn), 2 * bleed);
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
      stickersPerSheet: 0,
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
  const stickersPerSheet = cols * rows;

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
    fits: stickersPerSheet > 0,
    cols,
    rows,
    stickersPerSheet,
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

/** Computes the optimal uniform sticker imposition grid on a vendor's sticker sheet. */
export function computeStickerSheetGrid(
  vendor: StickerVendorSpec,
  trimIn: StickerDimensionsIn,
  options: { allowUniformRotation?: boolean } = {},
): StickerSheetGridComputation {
  const sh = vendor.sheetSpec;
  if (!sh || !isPosFinite(trimIn.widthIn) || !isPosFinite(trimIn.heightIn)) {
    return {
      fits: false,
      cols: 0,
      rows: 0,
      stickersPerSheet: 0,
      rotationDeg: 0,
      cellWidthIn: 0,
      cellHeightIn: 0,
      effectiveGutterIn: 0,
      originXIn: 0,
      originYIn: 0,
      printableWidthIn: 0,
      printableHeightIn: 0,
    };
  }
  const unrotated = sheetGridForOrientation(vendor, sh, trimIn.widthIn, trimIn.heightIn, 0);
  if (options.allowUniformRotation === false || toUnits(trimIn.widthIn) === toUnits(trimIn.heightIn)) {
    return unrotated;
  }
  const rotated = sheetGridForOrientation(vendor, sh, trimIn.heightIn, trimIn.widthIn, 90);
  if (rotated.stickersPerSheet > unrotated.stickersPerSheet) return rotated;
  return unrotated;
}

/** Evaluates whether a sticker trim size fits on the vendor's roll web specification. */
export function computeStickerRollCapacity(
  vendor: StickerVendorSpec,
  trimIn: StickerDimensionsIn,
  options: { allowUniformRotation?: boolean } = {},
): StickerRollCapacityComputation {
  const rl = vendor.rollSpec;
  if (!rl || !isPosFinite(trimIn.widthIn) || !isPosFinite(trimIn.heightIn)) {
    return {
      fits: false,
      rotationDeg: 0,
      stickersPerRoll: 0,
      cellWidthIn: 0,
      cellHeightIn: 0,
      effectiveGapIn: 0,
      maxStickerWidthIn: rl?.maxStickerWidthIn ?? 0,
      maxStickerLengthIn: rl?.maxStickerLengthIn ?? 0,
    };
  }
  const maxW = toUnits(rl.maxStickerWidthIn);
  const maxL = toUnits(rl.maxStickerLengthIn);
  const w = toUnits(trimIn.widthIn);
  const h = toUnits(trimIn.heightIn);
  const gap = Math.max(toUnits(rl.gapIn), 2 * toUnits(vendor.bleedIn));

  const fitsUnrotated = w <= maxW && h <= maxL;
  const fitsRotated = options.allowUniformRotation !== false && h <= maxW && w <= maxL;
  if (fitsUnrotated) {
    return {
      fits: true,
      rotationDeg: 0,
      stickersPerRoll: rl.stickersPerRoll,
      cellWidthIn: fromUnits(w),
      cellHeightIn: fromUnits(h),
      effectiveGapIn: fromUnits(gap),
      maxStickerWidthIn: rl.maxStickerWidthIn,
      maxStickerLengthIn: rl.maxStickerLengthIn,
    };
  }
  if (fitsRotated) {
    return {
      fits: true,
      rotationDeg: 90,
      stickersPerRoll: rl.stickersPerRoll,
      cellWidthIn: fromUnits(h),
      cellHeightIn: fromUnits(w),
      effectiveGapIn: fromUnits(gap),
      maxStickerWidthIn: rl.maxStickerWidthIn,
      maxStickerLengthIn: rl.maxStickerLengthIn,
    };
  }
  return {
    fits: false,
    rotationDeg: 0,
    stickersPerRoll: 0,
    cellWidthIn: fromUnits(w),
    cellHeightIn: fromUnits(h),
    effectiveGapIn: fromUnits(gap),
    maxStickerWidthIn: rl.maxStickerWidthIn,
    maxStickerLengthIn: rl.maxStickerLengthIn,
  };
}

/** Evaluates whether a sticker trim size fits within the vendor's die-cut bounds. */
export function computeDieCutFit(
  vendor: StickerVendorSpec,
  trimIn: StickerDimensionsIn,
  options: { allowUniformRotation?: boolean } = {},
): DieCutFitComputation {
  const dc = vendor.dieCutSpec;
  if (!dc || !isPosFinite(trimIn.widthIn) || !isPosFinite(trimIn.heightIn)) {
    return { fits: false, rotationDeg: 0, cellWidthIn: 0, cellHeightIn: 0, cutlineMarginIn: 0 };
  }
  const minW = toUnits(dc.minWidthIn);
  const minH = toUnits(dc.minHeightIn);
  const maxW = toUnits(dc.maxWidthIn);
  const maxH = toUnits(dc.maxHeightIn);
  const w = toUnits(trimIn.widthIn);
  const h = toUnits(trimIn.heightIn);

  if (w >= minW && w <= maxW && h >= minH && h <= maxH) {
    return {
      fits: true,
      rotationDeg: 0,
      cellWidthIn: fromUnits(w),
      cellHeightIn: fromUnits(h),
      cutlineMarginIn: dc.cutlineMarginIn,
    };
  }
  if (options.allowUniformRotation !== false && h >= minW && h <= maxW && w >= minH && w <= maxH) {
    return {
      fits: true,
      rotationDeg: 90,
      cellWidthIn: fromUnits(h),
      cellHeightIn: fromUnits(w),
      cutlineMarginIn: dc.cutlineMarginIn,
    };
  }
  return {
    fits: false,
    rotationDeg: 0,
    cellWidthIn: fromUnits(w),
    cellHeightIn: fromUnits(h),
    cutlineMarginIn: dc.cutlineMarginIn,
  };
}

// ---- 3. Delivery-Group Partitioning & Selection Fingerprint ----

interface ResolvedStickerDeliveryGroup {
  deliveryGroupId: string;
  destinationKey: string;
  destination: ShippingAddress;
  country: SupportedCountry;
  items: StickerTicketItem[];
}

function partitionDeliveryGroups(input: {
  items: readonly StickerTicketItem[];
  deliveryMode: DeliveryMode;
  sharedAddress?: ShippingAddress;
}):
  | { ok: true; groups: ResolvedStickerDeliveryGroup[] }
  | {
      ok: false;
      errors: { code: TicketStickerPreflightCode; message: string; rowId?: string; deliveryGroupId?: string }[];
    } {
  const errors: { code: TicketStickerPreflightCode; message: string; rowId?: string; deliveryGroupId?: string }[] = [];
  if (input.items.length === 0) {
    return { ok: false, errors: [{ code: "empty_ticket_batch", message: "At least one sticker item is required." }] };
  }

  if (input.deliveryMode === "shared") {
    const check = validateShippingAddress(input.sharedAddress);
    if (!check.ok) {
      return {
        ok: false,
        errors: [{ code: "invalid_destination", message: `Shared delivery address invalid: ${check.message}` }],
      };
    }
    return {
      ok: true,
      groups: [
        {
          deliveryGroupId: "grp_shared_1",
          destinationKey: canonicalDestinationKey(check.normalized),
          destination: check.normalized,
          country: check.country,
          items: [...input.items],
        },
      ],
    };
  }

  // Participant mode: strictly isolate stickers by delivery destination.
  // Reserve all explicit deliveryGroupIds BEFORE auto-allocating grp_dest_N IDs to prevent collisions.
  const reservedGroupIds = new Set<string>();
  for (const item of input.items) {
    const explicit = item.deliveryGroupId?.trim();
    if (explicit) reservedGroupIds.add(explicit);
  }

  const groupsByKey = new Map<string, ResolvedStickerDeliveryGroup>();
  const explicitGroupDest = new Map<string, string>();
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
          message: `Delivery group "${explicitId}" mixes stickers with different delivery destinations. Stickers for different destinations must never share a sheet, roll, or shipment.`,
        });
        continue;
      }
      explicitGroupDest.set(explicitId, destKey);
      const mapKey = `explicit::${explicitId}`;
      const existing = groupsByKey.get(mapKey);
      if (existing) existing.items.push(item);
      else {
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
      if (existing) existing.items.push(item);
      else {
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

/** Deterministic fingerprint binding vendor, SKU, format, finish, layout options, destinations, quantities, artwork, and personalization. */
export function buildTicketStickerSelectionFingerprint(input: {
  vendorId: string;
  sku: string | null;
  format: StickerFormat;
  finish: Finish;
  deliveryMode: DeliveryMode;
  sharedAddress?: ShippingAddress;
  allowUniformRotation?: boolean;
  rollUnwindDirection?: RollUnwindDirection | null;
  items: readonly StickerTicketItem[];
}): string {
  const partitioned = partitionDeliveryGroups({
    items: input.items,
    deliveryMode: input.deliveryMode,
    sharedAddress: input.sharedAddress,
  });

  const payload = {
    specVersion: TICKET_STICKERS_SPEC_VERSION,
    vendorId: input.vendorId,
    sku: input.sku,
    format: input.format,
    finish: input.finish,
    allowUniformRotation: input.allowUniformRotation ?? true,
    rollUnwindDirection: input.format === "roll" ? (input.rollUnwindDirection ?? null) : null,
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
            personalization: item.personalization,
          })),
        }))
      : input.items.map((item) => ({
          rowId: item.rowId,
          stubId: item.stubId,
          artworkHash: item.artworkHash,
          quantity: item.quantity,
          trimKey: trimKeyOf(item.trimIn),
          personalization: item.personalization,
        })),
  };

  return `stk_fp_${sha256String(stableStringify(payload)).slice(0, 24)}`;
}

// ---- 4. Sticker Planning Engine (Die-Cut, Sheet, Roll) & Integrity Verification ----

/**
 * Arranges approved ticket stickers into deterministic die-cut, sheet, or roll production units
 * partitioned strictly by delivery group.
 * - Stickers for different delivery destinations NEVER share a sheet, roll, or shipment group.
 * - Exact sticker quantities and personalization are preserved; spare slots on partial sheets/rolls
 *   are marked "unused" with sticker === null (never omitted, never duplicated).
 * - Tracks per-design totals against vendor.minStickersPerDesign and clearly separates sticker count
 *   from sheet/roll/die-cut unit count.
 */
export function planTicketStickerOrder(input: {
  orderId?: string;
  vendor: StickerVendorSpec;
  format: StickerFormat;
  items: readonly StickerTicketItem[];
  deliveryMode: DeliveryMode;
  sharedAddress?: ShippingAddress;
  finish?: Finish;
  allowUniformRotation?: boolean;
  rollUnwindDirection?: RollUnwindDirection;
}): TicketStickerPlan {
  const orderId = input.orderId?.trim() || "unassigned";
  const finish: Finish = input.finish ?? (input.vendor.supportedFinishes[0] ?? "matte");
  const allowUniformRotation = input.allowUniformRotation ?? true;
  const resolvedSku = skuForFormat(input.vendor, input.format);
  const unitKind = unitKindForFormat(input.format);
  const unwindDirection: RollUnwindDirection | null =
    input.format === "roll"
      ? (input.rollUnwindDirection ?? input.vendor.rollSpec?.supportedUnwindDirections[0] ?? null)
      : null;

  const selectionFingerprint = buildTicketStickerSelectionFingerprint({
    vendorId: input.vendor.vendorId,
    sku: resolvedSku,
    format: input.format,
    finish,
    allowUniformRotation,
    rollUnwindDirection: unwindDirection,
    deliveryMode: input.deliveryMode,
    sharedAddress: input.sharedAddress,
    items: input.items,
  });

  const emptyFailure = (errors: string[]): TicketStickerPlan => ({
    ok: false,
    errors,
    format: input.format,
    deliveryMode: input.deliveryMode,
    vendorId: input.vendor.vendorId,
    sku: resolvedSku,
    vendorStatus: input.vendor.status,
    material: input.vendor.material,
    adhesive: input.vendor.adhesive,
    finish,
    totalStickers: 0,
    unitKind,
    unitCount: 0,
    dieCutCount: 0,
    sheetCount: 0,
    rollCount: 0,
    stickersPerSheet: null,
    stickersPerRoll: null,
    occupiedSlots: 0,
    unusedSlots: 0,
    designCount: 0,
    groups: [],
    units: [],
    unitToOrderMap: [],
    orderIdempotencyKey: "",
    selectionFingerprint,
    disclosure: STICKER_PRODUCT_DISCLOSURE,
  });

  const vendorErrors = validateVendorFormatSpecs(input.vendor);
  if (vendorErrors.length > 0) {
    return emptyFailure(vendorErrors.map((e) => e.message));
  }
  if (!input.vendor.supportedFormats.includes(input.format)) {
    return emptyFailure([`Vendor "${input.vendor.vendorName}" does not support "${input.format}" sticker format.`]);
  }
  if (finish === "holo" || !input.vendor.supportedFinishes.includes(finish)) {
    return emptyFailure([`Finish "${finish}" is not supported on stickers by vendor "${input.vendor.vendorName}".`]);
  }
  if (
    input.format === "roll" &&
    (!unwindDirection || !input.vendor.rollSpec?.supportedUnwindDirections.includes(unwindDirection))
  ) {
    return emptyFailure([`Roll unwind direction "${unwindDirection ?? "none"}" is not supported by vendor.`]);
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
  const groups: DeliveryGroupStickerPlan[] = [];
  const allUnits: StickerProductionUnit[] = [];
  const unitToOrderMap: StickerUnitToOrderMappingEntry[] = [];
  const orderDesignKeys = new Set<string>();
  const distinctSheetCapacities = new Set<number>();
  const distinctRollCapacities = new Set<number>();

  for (const group of partitioned.groups) {
    const trimBuckets = new Map<string, { trimIn: StickerDimensionsIn; items: StickerTicketItem[] }>();
    const designTotals = new Map<string, { stubId: string; artworkHash: string; count: number }>();

    for (const item of group.items) {
      if (!item.rowId?.trim() || !item.stubId?.trim() || !item.artworkHash?.trim()) {
        errors.push(`Sticker item "${item.rowId || "(unknown)"}" is missing rowId, stubId, or artworkHash.`);
        continue;
      }
      if (!Number.isInteger(item.quantity) || item.quantity < 1) {
        errors.push(`Sticker item "${item.rowId}" quantity must be a positive whole number.`);
        continue;
      }
      if (!item.trimIn || !isPosFinite(item.trimIn.widthIn) || !isPosFinite(item.trimIn.heightIn)) {
        errors.push(`Sticker item "${item.rowId}" has invalid finished trim dimensions.`);
        continue;
      }
      if (!input.vendor.personalizationSupported && hasPersonalizationDetails(item.personalization)) {
        errors.push(`Sticker item "${item.rowId}" includes attendee personalization, which vendor "${input.vendor.vendorName}" does not support.`);
        continue;
      }

      const dKey = designKeyFor(input.vendor, item);
      orderDesignKeys.add(dKey);
      const prevDesign = designTotals.get(dKey);
      designTotals.set(dKey, {
        stubId: item.stubId,
        artworkHash: item.artworkHash,
        count: (prevDesign?.count ?? 0) + item.quantity,
      });

      const tKey = trimKeyOf(item.trimIn);
      const bucket = trimBuckets.get(tKey);
      if (bucket) bucket.items.push(item);
      else {
        trimBuckets.set(tKey, {
          trimIn: {
            widthIn: fromUnits(toUnits(item.trimIn.widthIn)),
            heightIn: fromUnits(toUnits(item.trimIn.heightIn)),
          },
          items: [item],
        });
      }
    }

    if (errors.length > 0) continue;

    if (!input.vendor.multiDesignSupported && designTotals.size > 1) {
      errors.push(`Delivery group "${group.deliveryGroupId}" contains ${designTotals.size} distinct designs, but vendor supports only 1 design per order.`);
      continue;
    }

    const designBreakdown: DesignStickerBreakdown[] = [...designTotals.entries()].map(([designKey, info]) => ({
      designKey,
      stubId: info.stubId,
      artworkHash: info.artworkHash,
      stickerCount: info.count,
      minStickersRequired: input.vendor.minStickersPerDesign,
      meetsMinPerDesign: info.count >= input.vendor.minStickersPerDesign,
    }));

    const groupUnits: StickerProductionUnit[] = [];
    let unitNumber = 0;

    for (const [tKey, bucket] of trimBuckets.entries()) {
      const expanded: OccupiedStickerSlot[] = [];
      for (const item of bucket.items) {
        const dKey = designKeyFor(input.vendor, item);
        for (let copyIndex = 1; copyIndex <= item.quantity; copyIndex += 1) {
          expanded.push({
            rowId: item.rowId,
            stubId: item.stubId,
            artworkHash: item.artworkHash,
            designKey: dKey,
            copyIndex,
            quantityOfItem: item.quantity,
            personalization: clonePersonalization(item.personalization),
          });
        }
      }

      const bleed = toUnits(input.vendor.bleedIn);
      const safe = toUnits(input.vendor.safeAreaIn);

      if (input.format === "die-cut") {
        const fit = computeDieCutFit(input.vendor, bucket.trimIn, { allowUniformRotation });
        if (!fit.fits) {
          errors.push(`Sticker trim size ${tKey} in is outside die-cut bounds for vendor "${input.vendor.vendorName}".`);
          continue;
        }
        const cellW = toUnits(fit.cellWidthIn);
        const cellH = toUnits(fit.cellHeightIn);
        const margin = toUnits(fit.cutlineMarginIn);

        for (const sticker of expanded) {
          unitNumber += 1;
          const trimBoxIn: StickerBoxIn = {
            xIn: fromUnits(margin),
            yIn: fromUnits(margin),
            widthIn: fromUnits(cellW),
            heightIn: fromUnits(cellH),
          };
          const bleedBoxIn: StickerBoxIn = {
            xIn: fromUnits(margin - bleed),
            yIn: fromUnits(margin - bleed),
            widthIn: fromUnits(cellW + 2 * bleed),
            heightIn: fromUnits(cellH + 2 * bleed),
          };
          const safeAreaBoxIn: StickerBoxIn = {
            xIn: fromUnits(margin + safe),
            yIn: fromUnits(margin + safe),
            widthIn: fromUnits(Math.max(0, cellW - 2 * safe)),
            heightIn: fromUnits(Math.max(0, cellH - 2 * safe)),
          };
          const slots: StickerUnitSlotAssignment[] = [
            {
              status: "occupied",
              slotIndex: 0,
              row: 0,
              col: 0,
              rotationDeg: fit.rotationDeg,
              trimBoxIn,
              bleedBoxIn,
              safeAreaBoxIn,
              sticker,
            },
          ];
          const contentHash = `sha256:${sha256String(
            stableStringify({
              specVersion: TICKET_STICKERS_SPEC_VERSION,
              vendorId: input.vendor.vendorId,
              sku: resolvedSku,
              format: input.format,
              finish,
              allowUniformRotation,
              deliveryGroupId: group.deliveryGroupId,
              destinationKey: group.destinationKey,
              unitNumber,
              trimIn: bucket.trimIn,
              rotationDeg: fit.rotationDeg,
              slots,
            }),
          )}`;
          const unitId = `stk_die_${sha256String(`${orderId}|${group.deliveryGroupId}|${unitNumber}|${contentHash}`).slice(0, 16)}`;
          const unit: StickerProductionUnit = {
            unitId,
            unitKind: "individual",
            unitNumber,
            deliveryGroupId: group.deliveryGroupId,
            destinationKey: group.destinationKey,
            trimIn: bucket.trimIn,
            rotationDeg: fit.rotationDeg,
            cols: 1,
            rows: 1,
            capacityPerUnit: 1,
            occupiedSlots: 1,
            unusedSlots: 0,
            rollUnwindDirection: null,
            slots,
            contentHash,
          };
          groupUnits.push(unit);
          allUnits.push(unit);
          unitToOrderMap.push({
            unitId,
            unitKind: "individual",
            orderId,
            deliveryGroupId: group.deliveryGroupId,
            unitNumber,
            destinationCountry: group.country,
            occupiedSlots: 1,
            unusedSlots: 0,
            contentHash,
            stickerRefs: [
              {
                slotIndex: 0,
                rowId: sticker.rowId,
                stubId: sticker.stubId,
                artworkHash: sticker.artworkHash,
                designKey: sticker.designKey,
                copyIndex: sticker.copyIndex,
              },
            ],
          });
        }
      } else if (input.format === "sheet") {
        const grid = computeStickerSheetGrid(input.vendor, bucket.trimIn, { allowUniformRotation });
        if (!grid.fits || grid.stickersPerSheet < 1) {
          errors.push(`Sticker trim size ${tKey} in does not fit on sticker sheet printable area (${grid.printableWidthIn} × ${grid.printableHeightIn} in).`);
          continue;
        }
        distinctSheetCapacities.add(grid.stickersPerSheet);

        const gutter = toUnits(grid.effectiveGutterIn);
        const cellW = toUnits(grid.cellWidthIn);
        const cellH = toUnits(grid.cellHeightIn);
        const originX = toUnits(grid.originXIn);
        const originY = toUnits(grid.originYIn);

        for (let offset = 0; offset < expanded.length; offset += grid.stickersPerSheet) {
          unitNumber += 1;
          const slice = expanded.slice(offset, offset + grid.stickersPerSheet);
          const slots: StickerUnitSlotAssignment[] = [];

          for (let slotIndex = 0; slotIndex < grid.stickersPerSheet; slotIndex += 1) {
            const row = Math.floor(slotIndex / grid.cols);
            const col = slotIndex % grid.cols;
            const x = originX + col * (cellW + gutter);
            const y = originY + row * (cellH + gutter);
            const trimBoxIn: StickerBoxIn = { xIn: fromUnits(x), yIn: fromUnits(y), widthIn: fromUnits(cellW), heightIn: fromUnits(cellH) };
            const bleedBoxIn: StickerBoxIn = { xIn: fromUnits(x - bleed), yIn: fromUnits(y - bleed), widthIn: fromUnits(cellW + 2 * bleed), heightIn: fromUnits(cellH + 2 * bleed) };
            const safeAreaBoxIn: StickerBoxIn = { xIn: fromUnits(x + safe), yIn: fromUnits(y + safe), widthIn: fromUnits(Math.max(0, cellW - 2 * safe)), heightIn: fromUnits(Math.max(0, cellH - 2 * safe)) };

            const sticker = slice[slotIndex] ?? null;
            if (sticker) {
              slots.push({
                status: "occupied",
                slotIndex,
                row,
                col,
                rotationDeg: grid.rotationDeg,
                trimBoxIn,
                bleedBoxIn,
                safeAreaBoxIn,
                sticker,
              });
            } else {
              slots.push({
                status: "unused",
                slotIndex,
                row,
                col,
                rotationDeg: grid.rotationDeg,
                trimBoxIn,
                bleedBoxIn,
                safeAreaBoxIn,
                sticker: null,
              });
            }
          }

          const contentHash = `sha256:${sha256String(
            stableStringify({
              specVersion: TICKET_STICKERS_SPEC_VERSION,
              vendorId: input.vendor.vendorId,
              sku: resolvedSku,
              format: input.format,
              finish,
              allowUniformRotation,
              deliveryGroupId: group.deliveryGroupId,
              destinationKey: group.destinationKey,
              unitNumber,
              trimIn: bucket.trimIn,
              rotationDeg: grid.rotationDeg,
              slots,
            }),
          )}`;
          const unitId = `stk_sht_${sha256String(`${orderId}|${group.deliveryGroupId}|${unitNumber}|${contentHash}`).slice(0, 16)}`;
          const unit: StickerProductionUnit = {
            unitId,
            unitKind: "sheet",
            unitNumber,
            deliveryGroupId: group.deliveryGroupId,
            destinationKey: group.destinationKey,
            trimIn: bucket.trimIn,
            rotationDeg: grid.rotationDeg,
            cols: grid.cols,
            rows: grid.rows,
            capacityPerUnit: grid.stickersPerSheet,
            occupiedSlots: slice.length,
            unusedSlots: grid.stickersPerSheet - slice.length,
            rollUnwindDirection: null,
            slots,
            contentHash,
          };
          groupUnits.push(unit);
          allUnits.push(unit);
          unitToOrderMap.push({
            unitId,
            unitKind: "sheet",
            orderId,
            deliveryGroupId: group.deliveryGroupId,
            unitNumber,
            destinationCountry: group.country,
            occupiedSlots: unit.occupiedSlots,
            unusedSlots: unit.unusedSlots,
            contentHash,
            stickerRefs: slots
              .filter((s): s is Extract<StickerUnitSlotAssignment, { status: "occupied" }> => s.status === "occupied")
              .map((s) => ({
                slotIndex: s.slotIndex,
                rowId: s.sticker.rowId,
                stubId: s.sticker.stubId,
                artworkHash: s.sticker.artworkHash,
                designKey: s.sticker.designKey,
                copyIndex: s.sticker.copyIndex,
              })),
          });
        }
      } else {
        // format === "roll"
        const rollCap = computeStickerRollCapacity(input.vendor, bucket.trimIn, { allowUniformRotation });
        if (!rollCap.fits || rollCap.stickersPerRoll < 1) {
          errors.push(`Sticker trim size ${tKey} in exceeds roll dimensions (${rollCap.maxStickerWidthIn} × ${rollCap.maxStickerLengthIn} in).`);
          continue;
        }
        distinctRollCapacities.add(rollCap.stickersPerRoll);

        const gap = toUnits(rollCap.effectiveGapIn);
        const cellW = toUnits(rollCap.cellWidthIn);
        const cellH = toUnits(rollCap.cellHeightIn);

        for (let offset = 0; offset < expanded.length; offset += rollCap.stickersPerRoll) {
          unitNumber += 1;
          const slice = expanded.slice(offset, offset + rollCap.stickersPerRoll);
          const slots: StickerUnitSlotAssignment[] = [];

          for (let slotIndex = 0; slotIndex < rollCap.stickersPerRoll; slotIndex += 1) {
            const x = bleed;
            const y = bleed + slotIndex * (cellH + gap);
            const trimBoxIn: StickerBoxIn = { xIn: fromUnits(x), yIn: fromUnits(y), widthIn: fromUnits(cellW), heightIn: fromUnits(cellH) };
            const bleedBoxIn: StickerBoxIn = { xIn: fromUnits(x - bleed), yIn: fromUnits(y - bleed), widthIn: fromUnits(cellW + 2 * bleed), heightIn: fromUnits(cellH + 2 * bleed) };
            const safeAreaBoxIn: StickerBoxIn = { xIn: fromUnits(x + safe), yIn: fromUnits(y + safe), widthIn: fromUnits(Math.max(0, cellW - 2 * safe)), heightIn: fromUnits(Math.max(0, cellH - 2 * safe)) };

            const sticker = slice[slotIndex] ?? null;
            if (sticker) {
              slots.push({
                status: "occupied",
                slotIndex,
                row: slotIndex,
                col: 0,
                rotationDeg: rollCap.rotationDeg,
                trimBoxIn,
                bleedBoxIn,
                safeAreaBoxIn,
                sticker,
              });
            } else {
              slots.push({
                status: "unused",
                slotIndex,
                row: slotIndex,
                col: 0,
                rotationDeg: rollCap.rotationDeg,
                trimBoxIn,
                bleedBoxIn,
                safeAreaBoxIn,
                sticker: null,
              });
            }
          }

          const contentHash = `sha256:${sha256String(
            stableStringify({
              specVersion: TICKET_STICKERS_SPEC_VERSION,
              vendorId: input.vendor.vendorId,
              sku: resolvedSku,
              format: input.format,
              finish,
              allowUniformRotation,
              rollUnwindDirection: unwindDirection,
              deliveryGroupId: group.deliveryGroupId,
              destinationKey: group.destinationKey,
              unitNumber,
              trimIn: bucket.trimIn,
              rotationDeg: rollCap.rotationDeg,
              slots,
            }),
          )}`;
          const unitId = `stk_rol_${sha256String(`${orderId}|${group.deliveryGroupId}|${unitNumber}|${contentHash}`).slice(0, 16)}`;
          const unit: StickerProductionUnit = {
            unitId,
            unitKind: "roll",
            unitNumber,
            deliveryGroupId: group.deliveryGroupId,
            destinationKey: group.destinationKey,
            trimIn: bucket.trimIn,
            rotationDeg: rollCap.rotationDeg,
            cols: 1,
            rows: rollCap.stickersPerRoll,
            capacityPerUnit: rollCap.stickersPerRoll,
            occupiedSlots: slice.length,
            unusedSlots: rollCap.stickersPerRoll - slice.length,
            rollUnwindDirection: unwindDirection,
            slots,
            contentHash,
          };
          groupUnits.push(unit);
          allUnits.push(unit);
          unitToOrderMap.push({
            unitId,
            unitKind: "roll",
            orderId,
            deliveryGroupId: group.deliveryGroupId,
            unitNumber,
            destinationCountry: group.country,
            occupiedSlots: unit.occupiedSlots,
            unusedSlots: unit.unusedSlots,
            contentHash,
            stickerRefs: slots
              .filter((s): s is Extract<StickerUnitSlotAssignment, { status: "occupied" }> => s.status === "occupied")
              .map((s) => ({
                slotIndex: s.slotIndex,
                rowId: s.sticker.rowId,
                stubId: s.sticker.stubId,
                artworkHash: s.sticker.artworkHash,
                designKey: s.sticker.designKey,
                copyIndex: s.sticker.copyIndex,
              })),
          });
        }
      }
    }

    if (errors.length > 0) continue;

    const totalStickers = groupUnits.reduce((sum, u) => sum + u.occupiedSlots, 0);
    const unusedSlots = groupUnits.reduce((sum, u) => sum + u.unusedSlots, 0);
    const unitCount = groupUnits.length;
    const minUnitsRequired =
      input.format === "die-cut"
        ? (input.vendor.dieCutSpec?.minStickersPerOrder ?? 1)
        : input.format === "sheet"
          ? (input.vendor.sheetSpec?.minSheetsPerOrder ?? 1)
          : (input.vendor.rollSpec?.minRollsPerOrder ?? 1);
    const maxUnitsAllowed =
      input.format === "die-cut"
        ? (input.vendor.dieCutSpec?.maxStickersPerOrder ?? null)
        : input.format === "sheet"
          ? (input.vendor.sheetSpec?.maxSheetsPerOrder ?? null)
          : (input.vendor.rollSpec?.maxRollsPerOrder ?? null);

    const groupIdempotencyKey = `idem_stk_grp_${sha256String(
      stableStringify({
        orderId,
        vendorId: input.vendor.vendorId,
        sku: resolvedSku,
        format: input.format,
        finish,
        allowUniformRotation,
        rollUnwindDirection: unwindDirection,
        deliveryGroupId: group.deliveryGroupId,
        destinationKey: group.destinationKey,
        unitHashes: groupUnits.map((u) => u.contentHash),
      }),
    ).slice(0, 24)}`;

    const groupSheetCaps = new Set(groupUnits.filter((u) => u.unitKind === "sheet").map((u) => u.capacityPerUnit));
    const groupRollCaps = new Set(groupUnits.filter((u) => u.unitKind === "roll").map((u) => u.capacityPerUnit));

    groups.push({
      deliveryGroupId: group.deliveryGroupId,
      destinationKey: group.destinationKey,
      destination: group.destination,
      country: group.country,
      format: input.format,
      totalStickers,
      unitKind,
      unitCount,
      dieCutCount: input.format === "die-cut" ? unitCount : 0,
      sheetCount: input.format === "sheet" ? unitCount : 0,
      rollCount: input.format === "roll" ? unitCount : 0,
      stickersPerSheet: input.format === "sheet" && groupSheetCaps.size === 1 ? [...groupSheetCaps][0] : null,
      stickersPerRoll: input.format === "roll" && groupRollCaps.size === 1 ? [...groupRollCaps][0] : null,
      occupiedSlots: totalStickers,
      unusedSlots,
      designCount: designBreakdown.length,
      designBreakdown,
      meetsMinPerDesign: designBreakdown.every((d) => d.meetsMinPerDesign),
      minUnitsRequired,
      maxUnitsAllowed,
      meetsMinOrderUnits: unitCount >= minUnitsRequired,
      withinMaxOrderUnits: maxUnitsAllowed === null || unitCount <= maxUnitsAllowed,
      units: groupUnits,
      groupIdempotencyKey,
    });
  }

  if (errors.length > 0) return emptyFailure(errors);

  const totalStickers = groups.reduce((sum, g) => sum + g.totalStickers, 0);
  const unusedSlots = groups.reduce((sum, g) => sum + g.unusedSlots, 0);
  const unitCount = allUnits.length;

  const orderIdempotencyKey = `idem_stk_ord_${sha256String(
    stableStringify({
      specVersion: TICKET_STICKERS_SPEC_VERSION,
      orderId,
      vendorId: input.vendor.vendorId,
      sku: resolvedSku,
      format: input.format,
      finish,
      allowUniformRotation,
      rollUnwindDirection: unwindDirection,
      deliveryMode: input.deliveryMode,
      groupKeys: groups.map((g) => g.groupIdempotencyKey),
    }),
  ).slice(0, 24)}`;

  return {
    ok: true,
    errors: [],
    format: input.format,
    deliveryMode: input.deliveryMode,
    vendorId: input.vendor.vendorId,
    sku: resolvedSku,
    vendorStatus: input.vendor.status,
    material: input.vendor.material,
    adhesive: input.vendor.adhesive,
    finish,
    totalStickers,
    unitKind,
    unitCount,
    dieCutCount: input.format === "die-cut" ? unitCount : 0,
    sheetCount: input.format === "sheet" ? unitCount : 0,
    rollCount: input.format === "roll" ? unitCount : 0,
    stickersPerSheet: input.format === "sheet" && distinctSheetCapacities.size === 1 ? [...distinctSheetCapacities][0] : null,
    stickersPerRoll: input.format === "roll" && distinctRollCapacities.size === 1 ? [...distinctRollCapacities][0] : null,
    occupiedSlots: totalStickers,
    unusedSlots,
    designCount: orderDesignKeys.size,
    groups,
    units: allUnits,
    unitToOrderMap,
    orderIdempotencyKey,
    selectionFingerprint,
    disclosure: STICKER_PRODUCT_DISCLOSURE,
  };
}

/**
 * Independently verifies sticker plan integrity:
 * - Zero omitted stickers and zero unintended duplicates across die-cut/sheet/roll units.
 * - Unused slots carry status === "unused" and sticker === null.
 * - Strict delivery-group destination isolation (one deliveryGroupId -> one destinationKey).
 * - Exact finished sticker trim dimensions preserved on every occupied slot.
 * - Sticker count vs sheet/roll/die-cut unit count reconcile exactly.
 */
export function verifyStickerPlanIntegrity(
  plan: TicketStickerPlan,
  requestedItems: readonly StickerTicketItem[],
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!plan.ok) {
    return { ok: false, errors: ["Sticker plan itself is not ok.", ...plan.errors] };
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

  for (const unit of plan.units) {
    const prevDest = groupDestMap.get(unit.deliveryGroupId);
    if (prevDest && prevDest !== unit.destinationKey) {
      errors.push(`Unit "${unit.unitId}" breaks delivery-group destination isolation for "${unit.deliveryGroupId}".`);
    }
    groupDestMap.set(unit.deliveryGroupId, unit.destinationKey);

    let unitOccupied = 0;
    let unitUnused = 0;
    for (const slot of unit.slots) {
      if (slot.status === "occupied") {
        unitOccupied += 1;
        totalOccupied += 1;
        const key = stableStringify({
          rowId: slot.sticker.rowId,
          stubId: slot.sticker.stubId,
          artworkHash: slot.sticker.artworkHash,
          personalization: slot.sticker.personalization,
        });
        actualByKey.set(key, (actualByKey.get(key) ?? 0) + 1);

        const exp = expectedByKey.get(key);
        if (!exp) {
          errors.push(`Unexpected sticker placed on unit "${unit.unitId}" slot ${slot.slotIndex} (rowId=${slot.sticker.rowId}).`);
        } else {
          const slotTrim =
            slot.rotationDeg === 90
              ? trimKeyOf({ widthIn: slot.trimBoxIn.heightIn, heightIn: slot.trimBoxIn.widthIn })
              : trimKeyOf({ widthIn: slot.trimBoxIn.widthIn, heightIn: slot.trimBoxIn.heightIn });
          if (slotTrim !== exp.trimKey) {
            errors.push(`Slot ${slot.slotIndex} on unit "${unit.unitId}" altered trim dimensions (${slotTrim} vs ${exp.trimKey}).`);
          }
        }
      } else {
        unitUnused += 1;
        totalUnused += 1;
        const unusedSticker: unknown = slot.sticker;
        if (unusedSticker !== null) {
          errors.push(`Unused slot ${slot.slotIndex} on unit "${unit.unitId}" must have sticker === null.`);
        }
      }
    }

    if (unitOccupied !== unit.occupiedSlots || unitUnused !== unit.unusedSlots) {
      errors.push(`Unit "${unit.unitId}" slot counts do not reconcile.`);
    }
    if (unitOccupied + unitUnused !== unit.capacityPerUnit) {
      errors.push(`Unit "${unit.unitId}" occupied + unused does not equal capacityPerUnit.`);
    }
  }

  if (totalOccupied !== expectedTotal || plan.totalStickers !== expectedTotal) {
    errors.push(`Total planned stickers (${totalOccupied}) does not match requested total (${expectedTotal}).`);
  }
  if (totalUnused !== plan.unusedSlots) {
    errors.push(`Total unused slots (${totalUnused}) does not match plan.unusedSlots (${plan.unusedSlots}).`);
  }
  if (plan.dieCutCount + plan.sheetCount + plan.rollCount !== plan.unitCount) {
    errors.push("Format-specific unit counts do not sum to plan.unitCount.");
  }
  if (plan.unitToOrderMap.length !== plan.units.length) {
    errors.push("unitToOrderMap length does not match plan.units length.");
  } else {
    for (let i = 0; i < plan.units.length; i += 1) {
      const u = plan.units[i];
      const m = plan.unitToOrderMap[i];
      if (
        m.unitId !== u.unitId ||
        m.deliveryGroupId !== u.deliveryGroupId ||
        m.occupiedSlots !== u.occupiedSlots ||
        m.unusedSlots !== u.unusedSlots ||
        m.contentHash !== u.contentHash
      ) {
        errors.push(`unitToOrderMap entry ${i} does not reconcile with unit "${u.unitId}".`);
      }
    }
  }

  for (const [key, { expected }] of expectedByKey.entries()) {
    const actual = actualByKey.get(key) ?? 0;
    if (actual < expected) errors.push(`Omitted sticker copies for ${key}: expected ${expected}, placed ${actual}.`);
    else if (actual > expected) errors.push(`Unintended duplicate sticker copies for ${key}: expected ${expected}, placed ${actual}.`);
  }

  return { ok: errors.length === 0, errors };
}

// ---- 5. Print Preflight Validator ----

/**
 * Validates sticker format, material/finish, dimensions, bleed, safe area, resolution,
 * personalization support, per-design minimums, destinations, and order minimums.
 */
export function runTicketStickerPreflight(input: {
  vendor: StickerVendorSpec | null | undefined;
  format: StickerFormat;
  items: readonly StickerTicketItem[];
  finish: Finish;
  deliveryMode: DeliveryMode;
  sharedAddress?: ShippingAddress;
  allowUniformRotation?: boolean;
  rollUnwindDirection?: RollUnwindDirection;
}): TicketStickerPreflightResult {
  const issues: TicketStickerPreflightIssue[] = [];
  const vendor = input.vendor;

  if (!vendor || typeof vendor !== "object") {
    issues.push({
      code: "unknown_vendor_spec",
      severity: "error",
      field: "vendor",
      message: "Sticker vendor specification is missing or unknown.",
    });
    return { ok: false, issues, checkedGroups: 0, checkedUnits: 0, checkedStickers: 0, checkedDesigns: 0 };
  }

  const vendorSpecIssues = validateVendorFormatSpecs(vendor);
  for (const vi of vendorSpecIssues) {
    issues.push({ code: vi.code, severity: "error", field: vi.field, message: vi.message });
  }

  if (!STICKER_FORMAT_SET.has(input.format) || !vendor.supportedFormats?.includes(input.format)) {
    issues.push({
      code: "unsupported_format",
      severity: "error",
      field: "format",
      message: `Format "${input.format}" is not supported by vendor "${vendor.vendorName}".`,
    });
  }

  if (
    input.format === "roll" &&
    input.rollUnwindDirection &&
    vendor.rollSpec &&
    !vendor.rollSpec.supportedUnwindDirections.includes(input.rollUnwindDirection)
  ) {
    issues.push({
      code: "unsupported_unwind_direction",
      severity: "error",
      field: "rollUnwindDirection",
      message: `Roll unwind direction "${input.rollUnwindDirection}" is not supported by vendor "${vendor.vendorName}".`,
    });
  }

  if (input.finish === "holo" || !vendor.supportedFinishes?.includes(input.finish)) {
    issues.push({
      code: "unsupported_finish",
      severity: "error",
      field: "finish",
      message: `Finish "${input.finish}" is not supported on stickers by vendor "${vendor.vendorName}".`,
    });
  }

  if (!Array.isArray(input.items) || input.items.length === 0) {
    issues.push({
      code: "empty_ticket_batch",
      severity: "error",
      field: "items",
      message: "At least one approved ticket sticker is required for preflight.",
    });
    return { ok: false, issues, checkedGroups: 0, checkedUnits: 0, checkedStickers: 0, checkedDesigns: 0 };
  }

  const vendorGeomOk = vendorSpecIssues.length === 0 && vendor.supportedFormats?.includes(input.format);
  let checkedStickers = 0;
  const allDesigns = new Set<string>();

  for (const item of input.items) {
    if (!item.rowId?.trim() || !item.stubId?.trim() || !item.artworkHash?.trim()) {
      issues.push({
        code: "invalid_ticket_identity",
        severity: "error",
        rowId: item.rowId,
        field: "identity",
        message: `Sticker "${item.rowId || "(missing)"}" must include rowId, stubId, and artworkHash.`,
      });
    } else {
      allDesigns.add(designKeyFor(vendor, item));
    }

    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      issues.push({
        code: "invalid_ticket_quantity",
        severity: "error",
        rowId: item.rowId,
        field: "quantity",
        message: `Sticker "${item.rowId}" quantity must be a positive whole number.`,
      });
    } else {
      checkedStickers += item.quantity;
    }

    if (!vendor.personalizationSupported && hasPersonalizationDetails(item.personalization)) {
      issues.push({
        code: "personalization_unsupported",
        severity: "error",
        rowId: item.rowId,
        field: "personalization",
        message: `Sticker "${item.rowId}" includes personalization, which vendor "${vendor.vendorName}" does not support.`,
      });
    }

    const trimValid = item.trimIn && isPosFinite(item.trimIn.widthIn) && isPosFinite(item.trimIn.heightIn);
    if (!trimValid) {
      issues.push({
        code: "invalid_ticket_dimensions",
        severity: "error",
        rowId: item.rowId,
        field: "trimIn",
        message: `Sticker "${item.rowId}" has invalid finished trim dimensions.`,
      });
    }

    if (!isNonNegFinite(item.bleedIn) || (isNonNegFinite(vendor.bleedIn) && toUnits(item.bleedIn) < toUnits(vendor.bleedIn))) {
      issues.push({
        code: "insufficient_bleed",
        severity: "error",
        rowId: item.rowId,
        field: "bleedIn",
        message: `Sticker "${item.rowId}" bleed (${item.bleedIn} in) is below vendor requirement (${vendor.bleedIn} in).`,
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
        message: `Sticker "${item.rowId}" safe area (${item.safeAreaIn} in) does not satisfy vendor requirement (${vendor.safeAreaIn} in) or leaves no inner content region.`,
      });
    }

    if (!isPosFinite(item.effectiveDpi) || (isPosFinite(vendor.minDpi) && item.effectiveDpi < vendor.minDpi)) {
      issues.push({
        code: "insufficient_resolution",
        severity: "error",
        rowId: item.rowId,
        field: "effectiveDpi",
        message: `Sticker "${item.rowId}" resolution (${item.effectiveDpi} DPI) is below vendor minimum (${vendor.minDpi} DPI).`,
      });
    }

    if (vendorGeomOk && trimValid) {
      const fits =
        input.format === "die-cut"
          ? computeDieCutFit(vendor, item.trimIn, { allowUniformRotation: input.allowUniformRotation }).fits
          : input.format === "sheet"
            ? computeStickerSheetGrid(vendor, item.trimIn, { allowUniformRotation: input.allowUniformRotation }).fits
            : computeStickerRollCapacity(vendor, item.trimIn, { allowUniformRotation: input.allowUniformRotation }).fits;
      if (!fits) {
        issues.push({
          code: "ticket_exceeds_format_bounds",
          severity: "error",
          rowId: item.rowId,
          field: "trimIn",
          message: `Sticker "${item.rowId}" (${item.trimIn.widthIn} × ${item.trimIn.heightIn} in) does not fit ${input.format} format bounds for vendor "${vendor.vendorName}".`,
        });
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
    return { ok: false, issues, checkedGroups: 0, checkedUnits: 0, checkedStickers, checkedDesigns: allDesigns.size };
  }

  let checkedUnits = 0;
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

    const groupDesignCounts = new Map<string, number>();
    for (const item of group.items) {
      if (!item.stubId?.trim() || !item.artworkHash?.trim() || !Number.isInteger(item.quantity) || item.quantity < 1) continue;
      const dKey = designKeyFor(vendor, item);
      groupDesignCounts.set(dKey, (groupDesignCounts.get(dKey) ?? 0) + item.quantity);
    }

    if (!vendor.multiDesignSupported && groupDesignCounts.size > 1) {
      issues.push({
        code: "multiple_designs_unsupported",
        severity: "error",
        deliveryGroupId: group.deliveryGroupId,
        field: "designs",
        message: `Delivery group "${group.deliveryGroupId}" has ${groupDesignCounts.size} designs, but vendor supports only 1 design per order.`,
      });
    }

    if (Number.isInteger(vendor.minStickersPerDesign) && vendor.minStickersPerDesign >= 1) {
      for (const [dKey, count] of groupDesignCounts.entries()) {
        if (count < vendor.minStickersPerDesign) {
          issues.push({
            code: "below_minimum_per_design",
            severity: "error",
            deliveryGroupId: group.deliveryGroupId,
            designKey: dKey,
            field: "quantity",
            message: `Design "${dKey}" in delivery group "${group.deliveryGroupId}" has ${count} sticker(s), below per-design minimum of ${vendor.minStickersPerDesign}.`,
          });
        }
      }
    }

    if (vendorGeomOk) {
      const countsByTrim = new Map<string, { trimIn: StickerDimensionsIn; qty: number }>();
      let allComputable = true;
      for (const item of group.items) {
        if (!Number.isInteger(item.quantity) || item.quantity < 1 || !item.trimIn || !isPosFinite(item.trimIn.widthIn) || !isPosFinite(item.trimIn.heightIn)) {
          allComputable = false;
          continue;
        }
        const tKey = trimKeyOf(item.trimIn);
        const existing = countsByTrim.get(tKey);
        if (existing) existing.qty += item.quantity;
        else countsByTrim.set(tKey, { trimIn: item.trimIn, qty: item.quantity });
      }

      if (allComputable) {
        let groupUnits = 0;
        let fitsAll = true;
        for (const { trimIn, qty } of countsByTrim.values()) {
          if (input.format === "die-cut") {
            const fit = computeDieCutFit(vendor, trimIn, { allowUniformRotation: input.allowUniformRotation });
            if (!fit.fits) {
              fitsAll = false;
              break;
            }
            groupUnits += qty;
          } else if (input.format === "sheet") {
            const grid = computeStickerSheetGrid(vendor, trimIn, { allowUniformRotation: input.allowUniformRotation });
            if (!grid.fits || grid.stickersPerSheet < 1) {
              fitsAll = false;
              break;
            }
            groupUnits += Math.ceil(qty / grid.stickersPerSheet);
          } else {
            const rollCap = computeStickerRollCapacity(vendor, trimIn, { allowUniformRotation: input.allowUniformRotation });
            if (!rollCap.fits || rollCap.stickersPerRoll < 1) {
              fitsAll = false;
              break;
            }
            groupUnits += Math.ceil(qty / rollCap.stickersPerRoll);
          }
        }

        if (fitsAll) {
          checkedUnits += groupUnits;
          const minUnits =
            input.format === "die-cut"
              ? (vendor.dieCutSpec?.minStickersPerOrder ?? 1)
              : input.format === "sheet"
                ? (vendor.sheetSpec?.minSheetsPerOrder ?? 1)
                : (vendor.rollSpec?.minRollsPerOrder ?? 1);
          const maxUnits =
            input.format === "die-cut"
              ? (vendor.dieCutSpec?.maxStickersPerOrder ?? null)
              : input.format === "sheet"
                ? (vendor.sheetSpec?.maxSheetsPerOrder ?? null)
                : (vendor.rollSpec?.maxRollsPerOrder ?? null);

          if (groupUnits < minUnits) {
            issues.push({
              code: "below_minimum_order_units",
              severity: "error",
              deliveryGroupId: group.deliveryGroupId,
              field: "unitCount",
              message: `Delivery group "${group.deliveryGroupId}" produces ${groupUnits} ${unitKindForFormat(input.format)} unit(s), below vendor minimum of ${minUnits}.`,
            });
          }
          if (maxUnits !== null && groupUnits > maxUnits) {
            issues.push({
              code: "exceeds_maximum_order_units",
              severity: "error",
              deliveryGroupId: group.deliveryGroupId,
              field: "unitCount",
              message: `Delivery group "${group.deliveryGroupId}" produces ${groupUnits} ${unitKindForFormat(input.format)} unit(s), exceeding vendor maximum of ${maxUnits}.`,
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
    checkedUnits,
    checkedStickers,
    checkedDesigns: allDesigns.size,
  };
}

// ---- 6. 6-Line Like-for-Like Comparison vs Paper Tickets ----

function validateComparableStickerQuote(
  quote: ComparableStickerQuote,
  expectedKind: "paper_tickets" | "ticket_stickers",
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
  if (!quote.material?.trim()) errs.push("Quote material is required.");
  if (!quote.deliveryService?.trim()) errs.push("Quote deliveryService is required.");
  if (!quote.destinationPostalCode?.trim()) errs.push("Quote destinationPostalCode is required.");
  if (expectedKind === "ticket_stickers") {
    if (!quote.stickerFormat || !STICKER_FORMAT_SET.has(quote.stickerFormat)) {
      errs.push('Sticker quote must specify stickerFormat ("die-cut", "sheet", or "roll").');
    }
    if (quote.stickerFormat === "sheet" && quote.sheetCount !== undefined && quote.sheetCount !== null && (!Number.isInteger(quote.sheetCount) || quote.sheetCount < 1)) {
      errs.push("Sheet sticker quote sheetCount must be a positive integer when provided.");
    }
    if (quote.stickerFormat === "roll" && quote.rollCount !== undefined && quote.rollCount !== null && (!Number.isInteger(quote.rollCount) || quote.rollCount < 1)) {
      errs.push("Roll sticker quote rollCount must be a positive integer when provided.");
    }
    if (quote.stickerFormat === "die-cut" && quote.dieCutCount !== undefined && quote.dieCutCount !== null && (!Number.isInteger(quote.dieCutCount) || quote.dieCutCount < 1)) {
      errs.push("Die-cut sticker quote dieCutCount must be a positive integer when provided.");
    }
  }
  if (quote.designCount !== undefined && quote.designCount !== null && (!Number.isInteger(quote.designCount) || quote.designCount < 1)) {
    errs.push("Quote designCount must be a positive integer when provided.");
  }
  if (quote.trimIn !== undefined && quote.trimIn !== null && (!isPosFinite(quote.trimIn.widthIn) || !isPosFinite(quote.trimIn.heightIn))) {
    errs.push("Quote trimIn dimensions must be positive finite numbers when provided.");
  }
  if (!Number.isFinite(quote.quotedAtMs) || !Number.isFinite(quote.expiresAtMs) || quote.expiresAtMs <= quote.quotedAtMs) {
    errs.push("Quote timestamps are invalid (expiresAtMs must be > quotedAtMs).");
  }
  if (!quote.costs || typeof quote.costs !== "object") {
    errs.push("Quote costs breakdown is missing.");
  } else {
    const { printingMinor, setupAndFinishingMinor, packagingMinor, shippingMinor, taxesMinor, feesMinor } = quote.costs;
    const required = [printingMinor, setupAndFinishingMinor, packagingMinor, shippingMinor];
    const known = [...required, ...(taxesMinor === null ? [] : [taxesMinor]), ...(feesMinor === null ? [] : [feesMinor])];
    if (known.some((cost) => !Number.isSafeInteger(cost) || cost < 0)) {
      errs.push("Quote costs must be non-negative safe integer minor units, or null for unknown taxes and fees.");
    } else if (!Number.isSafeInteger(known.reduce((sum, cost) => sum + cost, 0))) {
      errs.push("Quote known cost total must be a safe integer in minor units.");
    }
  }
  return errs;
}

function sumKnownCosts(costs: StickerCostBreakdownMinor): { knownSubtotalMinor: number; completeTotalMinor: number | null } {
  const base = costs.printingMinor + costs.setupAndFinishingMinor + costs.packagingMinor + costs.shippingMinor;
  const knownSubtotalMinor = base + (costs.taxesMinor ?? 0) + (costs.feesMinor ?? 0);
  const completeTotalMinor = costs.taxesMinor !== null && costs.feesMinor !== null ? knownSubtotalMinor : null;
  return { knownSubtotalMinor, completeTotalMinor };
}

/**
 * Compares paper-ticket and adhesive-sticker quotes on a strict 6-line like-for-like basis
 * (printing, setup/finishing, packaging, shipping, taxes, and fees).
 * - Discloses product differences (adhesive sticker stock vs paper cardstock) and all comparison gaps.
 * - Never reports missing, invalid, stale/expired, mismatched, incomplete-cost, or higher/equal quotes as savings.
 */
export function comparePaperVsStickerQuotes(input: {
  paperQuote: ComparableStickerQuote | null | undefined;
  stickerQuote: ComparableStickerQuote | null | undefined;
  nowMs?: number;
  expectedSelectionFingerprint?: string;
  maxQuoteAgeMs?: number;
}): LikeForLikeStickerComparison {
  const nowMs = input.nowMs === undefined ? Date.now() : input.nowMs;
  const baseEmpty = (
    status: StickerSavingsComparisonStatus,
    message: string,
    extra: Partial<LikeForLikeStickerComparison> = {},
  ): LikeForLikeStickerComparison => ({
    status,
    hasVerifiedSaving: false,
    currency: null,
    ticketCount: null,
    stickerFormat: null,
    sheetCount: null,
    rollCount: null,
    dieCutCount: null,
    designCount: null,
    paperTotalMinor: null,
    stickerTotalMinor: null,
    paperKnownSubtotalMinor: null,
    stickerKnownSubtotalMinor: null,
    paperPerTicketMinor: null,
    stickerPerTicketMinor: null,
    deltaMinor: null,
    savingsMinor: 0,
    savingsPerStickerMinor: 0,
    savingsPercent: 0,
    displaySavingBadge: null,
    comparisonGaps: [],
    productDifferenceNote:
      "Comparison contrasts adhesive sticker stock against paper ticket stock; surface durability and adhesive differ from paper keepsakes.",
    expiresAtMs: null,
    selectionFingerprint: input.expectedSelectionFingerprint ?? null,
    disclosure: STICKER_PRODUCT_DISCLOSURE,
    message,
    ...extra,
  });

  if (!input.paperQuote || !input.stickerQuote) {
    return baseEmpty(
      "missing_quote",
      "Both a current paper-ticket quote and a ticket-sticker quote are required before showing any saving.",
    );
  }

  const paper = input.paperQuote;
  const sticker = input.stickerQuote;

  const invalidErrors = [
    ...(!Number.isFinite(nowMs) ? ["Comparison time must be finite."] : []),
    ...(paper.quotedAtMs > nowMs || sticker.quotedAtMs > nowMs ? ["Quote issuance cannot be in the future."] : []),
    ...validateComparableStickerQuote(paper, "paper_tickets"),
    ...validateComparableStickerQuote(sticker, "ticket_stickers"),
  ];
  if (invalidErrors.length > 0) {
    return baseEmpty("invalid_quote", `Quote comparison rejected: ${invalidErrors.join(" ")}`);
  }

  const paperSums = sumKnownCosts(paper.costs);
  const stickerSums = sumKnownCosts(sticker.costs);
  const maxAgeMs =
    input.maxQuoteAgeMs !== undefined && Number.isFinite(input.maxQuoteAgeMs) && input.maxQuoteAgeMs >= 0
      ? input.maxQuoteAgeMs
      : null;
  const maxAgeExpiry =
    maxAgeMs !== null ? Math.min(paper.quotedAtMs + maxAgeMs, sticker.quotedAtMs + maxAgeMs) : Number.POSITIVE_INFINITY;
  const sharedExpiry = Math.min(paper.expiresAtMs, sticker.expiresAtMs, maxAgeExpiry);

  const stickerFormat = sticker.stickerFormat ?? null;
  const sheetCount = sticker.sheetCount ?? null;
  const rollCount = sticker.rollCount ?? null;
  const dieCutCount = sticker.dieCutCount ?? (stickerFormat === "die-cut" ? sticker.ticketCount : null);
  const designCount = sticker.designCount ?? paper.designCount ?? null;
  const productDifferenceNote = `Adhesive sticker (${sticker.material}${sticker.adhesive ? `, ${sticker.adhesive}` : ""}) vs paper ticket (${paper.material}).`;

  const gaps: StickerComparisonGap[] = [];
  if (paper.currency.trim().toUpperCase() !== sticker.currency.trim().toUpperCase()) {
    gaps.push({
      code: "currency_mismatch",
      blocksSavingClaim: true,
      message: `Currency differs (${paper.currency.toUpperCase()} vs ${sticker.currency.toUpperCase()}).`,
    });
  }
  if (paper.ticketCount !== sticker.ticketCount) {
    gaps.push({
      code: "ticket_count_mismatch",
      blocksSavingClaim: true,
      message: `Unit counts differ (${paper.ticketCount} paper tickets vs ${sticker.ticketCount} stickers).`,
    });
  }
  if (paper.destinationCountry !== sticker.destinationCountry) {
    gaps.push({
      code: "destination_country_mismatch",
      blocksSavingClaim: true,
      message: `Destination countries differ (${paper.destinationCountry} vs ${sticker.destinationCountry}).`,
    });
  }
  if (normalizePostalForCompare(paper.destinationPostalCode) !== normalizePostalForCompare(sticker.destinationPostalCode)) {
    gaps.push({
      code: "destination_postal_mismatch",
      blocksSavingClaim: true,
      message: "Destination postal codes differ, preventing a like-for-like shipping comparison.",
    });
  }
  if (paper.finish !== sticker.finish) {
    gaps.push({
      code: "finish_mismatch",
      blocksSavingClaim: true,
      message: `Finish differs ("${paper.finish}" vs "${sticker.finish}").`,
    });
  }
  if (normalizeToken(paper.deliveryService) !== normalizeToken(sticker.deliveryService)) {
    gaps.push({
      code: "delivery_service_mismatch",
      blocksSavingClaim: true,
      message: `Delivery service differs ("${paper.deliveryService}" vs "${sticker.deliveryService}").`,
    });
  }
  if (paper.trimIn && sticker.trimIn && trimKeyOf(paper.trimIn) !== trimKeyOf(sticker.trimIn)) {
    gaps.push({
      code: "dimension_mismatch",
      blocksSavingClaim: true,
      message: `Dimensions differ (${trimKeyOf(paper.trimIn)} in vs ${trimKeyOf(sticker.trimIn)} in).`,
    });
  }
  if (
    paper.designCount !== undefined &&
    paper.designCount !== null &&
    sticker.designCount !== undefined &&
    sticker.designCount !== null &&
    paper.designCount !== sticker.designCount
  ) {
    gaps.push({
      code: "design_count_mismatch",
      blocksSavingClaim: true,
      message: `Design counts differ (${paper.designCount} vs ${sticker.designCount}).`,
    });
  }

  const expectedFp = input.expectedSelectionFingerprint;
  if (expectedFp) {
    if (paper.selectionFingerprint !== expectedFp || sticker.selectionFingerprint !== expectedFp) {
      gaps.push({
        code: "selection_fingerprint_mismatch",
        blocksSavingClaim: true,
        message: "Order format, finish, layout, quantities, artwork, or destination changed since quoting. Refresh both quotes.",
      });
    }
  } else if (paper.selectionFingerprint && sticker.selectionFingerprint && paper.selectionFingerprint !== sticker.selectionFingerprint) {
    gaps.push({
      code: "selection_fingerprint_mismatch",
      blocksSavingClaim: true,
      message: "Paper-ticket and sticker quotes reference different order selections.",
    });
  }

  const hasMismatchGaps = gaps.length > 0;

  if (paper.costs.taxesMinor === null || sticker.costs.taxesMinor === null) {
    gaps.push({
      code: "unknown_taxes",
      blocksSavingClaim: true,
      message: "Applicable taxes/duties are unknown on at least one quote, preventing a verified all-in saving claim.",
    });
  }
  if (paper.costs.feesMinor === null || sticker.costs.feesMinor === null) {
    gaps.push({
      code: "unknown_fees",
      blocksSavingClaim: true,
      message: "Applicable supplier or order fees are unknown on at least one quote, preventing a verified all-in saving claim.",
    });
  }

  const currency =
    paper.currency.trim().toUpperCase() === sticker.currency.trim().toUpperCase()
      ? paper.currency.trim().toUpperCase()
      : null;
  const ticketCount = paper.ticketCount === sticker.ticketCount ? paper.ticketCount : null;
  const boundFp =
    expectedFp ??
    (paper.selectionFingerprint && paper.selectionFingerprint === sticker.selectionFingerprint
      ? paper.selectionFingerprint
      : null);

  const expired = paper.expiresAtMs <= nowMs || sticker.expiresAtMs <= nowMs || sharedExpiry <= nowMs;
  const tooOld = maxAgeMs !== null && (nowMs - paper.quotedAtMs > maxAgeMs || nowMs - sticker.quotedAtMs > maxAgeMs);
  if (expired || tooOld) {
    return baseEmpty("stale_quote", "One or both quotes have expired. Refresh quotes before comparing savings.", {
      currency,
      ticketCount,
      stickerFormat,
      sheetCount,
      rollCount,
      dieCutCount,
      designCount,
      paperKnownSubtotalMinor: paperSums.knownSubtotalMinor,
      stickerKnownSubtotalMinor: stickerSums.knownSubtotalMinor,
      comparisonGaps: gaps,
      productDifferenceNote,
      expiresAtMs: sharedExpiry,
      selectionFingerprint: boundFp,
    });
  }

  if (hasMismatchGaps) {
    return baseEmpty(
      "mismatched_comparison",
      "Quotes are not like-for-like (count, dimensions, designs, destination, finish, or delivery service differ); no saving can be claimed.",
      {
        currency,
        ticketCount,
        stickerFormat,
        sheetCount,
        rollCount,
        dieCutCount,
        designCount,
        paperKnownSubtotalMinor: paperSums.knownSubtotalMinor,
        stickerKnownSubtotalMinor: stickerSums.knownSubtotalMinor,
        comparisonGaps: gaps,
        productDifferenceNote,
        expiresAtMs: sharedExpiry,
        selectionFingerprint: boundFp,
      },
    );
  }

  if (paperSums.completeTotalMinor === null || stickerSums.completeTotalMinor === null) {
    return baseEmpty(
      "incomplete_costs",
      "Taxes or fees are unknown on at least one quote; partial subtotals cannot be reported as a verified saving.",
      {
        currency,
        ticketCount,
        stickerFormat,
        sheetCount,
        rollCount,
        dieCutCount,
        designCount,
        paperKnownSubtotalMinor: paperSums.knownSubtotalMinor,
        stickerKnownSubtotalMinor: stickerSums.knownSubtotalMinor,
        comparisonGaps: gaps,
        productDifferenceNote,
        expiresAtMs: sharedExpiry,
        selectionFingerprint: boundFp,
      },
    );
  }

  const paperTotalMinor = paperSums.completeTotalMinor;
  const stickerTotalMinor = stickerSums.completeTotalMinor;
  const paperPerTicketMinor = Math.round((paperTotalMinor / paper.ticketCount) * 100) / 100;
  const stickerPerTicketMinor = Math.round((stickerTotalMinor / sticker.ticketCount) * 100) / 100;
  const deltaMinor = paperTotalMinor - stickerTotalMinor;

  if (deltaMinor <= 0) {
    return baseEmpty(
      "no_saving",
      deltaMinor === 0
        ? "Ticket stickers cost the same as paper tickets; no saving applies."
        : `Ticket stickers cost ${formatMoneySimple(Math.abs(deltaMinor), currency ?? "USD")} more than paper tickets; no saving applies.`,
      {
        currency,
        ticketCount,
        stickerFormat,
        sheetCount,
        rollCount,
        dieCutCount,
        designCount,
        paperTotalMinor,
        stickerTotalMinor,
        paperKnownSubtotalMinor: paperTotalMinor,
        stickerKnownSubtotalMinor: stickerTotalMinor,
        paperPerTicketMinor,
        stickerPerTicketMinor,
        deltaMinor,
        comparisonGaps: gaps,
        productDifferenceNote,
        expiresAtMs: sharedExpiry,
        selectionFingerprint: boundFp,
      },
    );
  }

  const savingsPerStickerMinor = Math.round((deltaMinor / sticker.ticketCount) * 100) / 100;
  const savingsPercent = paperTotalMinor > 0 ? Math.round((deltaMinor / paperTotalMinor) * 10_000) / 100 : 0;
  const curr = currency ?? "USD";

  return {
    status: "verified_saving",
    hasVerifiedSaving: true,
    currency: curr,
    ticketCount: sticker.ticketCount,
    stickerFormat,
    sheetCount,
    rollCount,
    dieCutCount,
    designCount,
    paperTotalMinor,
    stickerTotalMinor,
    paperKnownSubtotalMinor: paperTotalMinor,
    stickerKnownSubtotalMinor: stickerTotalMinor,
    paperPerTicketMinor,
    stickerPerTicketMinor,
    deltaMinor,
    savingsMinor: deltaMinor,
    savingsPerStickerMinor,
    savingsPercent,
    displaySavingBadge: `Save ${formatMoneySimple(deltaMinor, curr)} (${savingsPercent}%) vs paper tickets (${stickerFormat} stickers)`,
    comparisonGaps: gaps,
    productDifferenceNote,
    expiresAtMs: sharedExpiry,
    selectionFingerprint: boundFp,
    disclosure: STICKER_PRODUCT_DISCLOSURE,
    message: `Verified like-for-like saving of ${formatMoneySimple(deltaMinor, curr)} (${savingsPercent}%) on ${sticker.ticketCount} ${stickerFormat} stickers, including printing, setup/finishing, packaging, shipping, taxes, and fees.`,
  };
}

// ---- 7. End-to-End Fail-Closed Fulfillment Submission Gate & PII-Safe Logging ----

/**
 * Prepares a deterministic, idempotent ticket-sticker fulfillment submission payload.
 * Fails closed unless:
 * - orderId is non-empty,
 * - vendor verification & verified lower-cost comparison pass evaluateTicketStickerAvailability(),
 * - print preflight passes runTicketStickerPreflight(),
 * - planning passes planTicketStickerOrder() and verifyStickerPlanIntegrity(), AND
 * - the verified quote's selectionFingerprint, format, sticker count, and imposed sheet/roll/die-cut counts match the plan.
 */
export function prepareTicketStickerFulfillmentSubmission(input: {
  orderId: string;
  supportStatus?: StickerVendorStatus;
  vendor: StickerVendorSpec | null | undefined;
  format: StickerFormat;
  items: readonly StickerTicketItem[];
  finish: Finish;
  deliveryMode: DeliveryMode;
  sharedAddress?: ShippingAddress;
  savingsComparison: LikeForLikeStickerComparison | null | undefined;
  nowMs?: number;
  allowUniformRotation?: boolean;
  rollUnwindDirection?: RollUnwindDirection;
}): TicketStickerSubmissionGateResult {
  const orderId = input.orderId?.trim();
  if (!orderId) {
    return {
      ok: false,
      stage: "order_id",
      message: "A non-empty orderId is required for sticker unit-to-order fulfillment mapping.",
    };
  }

  const availability = evaluateTicketStickerAvailability({
    supportStatus: input.supportStatus,
    vendor: input.vendor,
    format: input.format,
    savingsComparison: input.savingsComparison,
    nowMs: input.nowMs,
  });
  if (!availability.enabled || !input.vendor || !input.vendor.material || !input.vendor.adhesive) {
    return {
      ok: false,
      stage: "availability",
      message: availability.enabled ? "Sticker vendor specification is incomplete." : availability.message,
      availability,
    };
  }

  const preflight = runTicketStickerPreflight({
    vendor: input.vendor,
    format: input.format,
    items: input.items,
    finish: input.finish,
    deliveryMode: input.deliveryMode,
    sharedAddress: input.sharedAddress,
    allowUniformRotation: input.allowUniformRotation,
    rollUnwindDirection: input.rollUnwindDirection,
  });
  if (!preflight.ok) {
    return {
      ok: false,
      stage: "preflight",
      message: `Sticker print preflight failed (${preflight.issues.length} issue${preflight.issues.length === 1 ? "" : "s"}): ${preflight.issues[0]?.message ?? "invalid spec"}`,
      availability,
      preflight,
    };
  }

  const plan = planTicketStickerOrder({
    orderId,
    vendor: input.vendor,
    format: input.format,
    items: input.items,
    finish: input.finish,
    deliveryMode: input.deliveryMode,
    sharedAddress: input.sharedAddress,
    allowUniformRotation: input.allowUniformRotation,
    rollUnwindDirection: input.rollUnwindDirection,
  });
  const integrity = verifyStickerPlanIntegrity(plan, input.items);
  if (!plan.ok || !integrity.ok || !plan.sku || !plan.material || !plan.adhesive) {
    return {
      ok: false,
      stage: "planning",
      message: `Sticker plan integrity failed: ${(plan.errors[0] ?? integrity.errors[0]) || "unknown planning error"}`,
      availability,
      preflight,
      plan,
    };
  }

  const cmp = input.savingsComparison;
  const formatUnitCountMatches =
    (plan.format === "sheet" && cmp?.sheetCount === plan.sheetCount) ||
    (plan.format === "roll" && cmp?.rollCount === plan.rollCount) ||
    (plan.format === "die-cut" && (cmp?.dieCutCount ?? cmp?.ticketCount) === plan.dieCutCount);
  const designCountMatches =
    cmp?.designCount === null || cmp?.designCount === undefined || cmp.designCount === plan.designCount;

  if (
    !cmp?.selectionFingerprint ||
    cmp.selectionFingerprint !== plan.selectionFingerprint ||
    cmp.stickerFormat !== plan.format ||
    cmp.ticketCount !== plan.totalStickers ||
    !formatUnitCountMatches ||
    !designCountMatches
  ) {
    return {
      ok: false,
      stage: "quote_binding",
      message:
        "Quote comparison is unbound or does not match the current sticker format, layout options, design count, sticker count, or imposed sheet/roll count. Refresh quotes and re-approve before supplier submission.",
      availability,
      preflight,
      plan,
    };
  }

  const request: TicketStickerFulfillmentRequest = {
    specVersion: TICKET_STICKERS_SPEC_VERSION,
    productKind: "ticket_sticker",
    format: plan.format,
    material: plan.material,
    adhesive: plan.adhesive,
    finish: plan.finish,
    disclosure: STICKER_PRODUCT_DISCLOSURE,
    orderId,
    vendorId: plan.vendorId,
    sku: plan.sku,
    deliveryMode: plan.deliveryMode,
    idempotencyKey: plan.orderIdempotencyKey,
    selectionFingerprint: plan.selectionFingerprint,
    totalStickers: plan.totalStickers,
    unitKind: plan.unitKind,
    unitCount: plan.unitCount,
    dieCutCount: plan.dieCutCount,
    sheetCount: plan.sheetCount,
    rollCount: plan.rollCount,
    unusedSlots: plan.unusedSlots,
    designCount: plan.designCount,
    unitToOrderMap: plan.unitToOrderMap,
    groups: plan.groups.map((g) => ({
      deliveryGroupId: g.deliveryGroupId,
      groupIdempotencyKey: g.groupIdempotencyKey,
      destination: g.destination,
      country: g.country,
      unitCount: g.unitCount,
      dieCutCount: g.dieCutCount,
      sheetCount: g.sheetCount,
      rollCount: g.rollCount,
      totalStickers: g.totalStickers,
      unusedSlots: g.unusedSlots,
      designCount: g.designCount,
      unitIds: g.units.map((u) => u.unitId),
    })),
  };

  return { ok: true, request, plan, preflight, availability };
}

/** PII-safe summary for logs, telemetry, and test evidence: strips attendee names, personalization, street addresses, and postal codes. */
export function sanitizeTicketStickerPlanForLog(plan: TicketStickerPlan): Record<string, unknown> {
  return {
    ok: plan.ok,
    format: plan.format,
    deliveryMode: plan.deliveryMode,
    vendorId: plan.vendorId,
    vendorStatus: plan.vendorStatus,
    finish: plan.finish,
    totalStickers: plan.totalStickers,
    unitKind: plan.unitKind,
    unitCount: plan.unitCount,
    dieCutCount: plan.dieCutCount,
    sheetCount: plan.sheetCount,
    rollCount: plan.rollCount,
    stickersPerSheet: plan.stickersPerSheet,
    stickersPerRoll: plan.stickersPerRoll,
    occupiedSlots: plan.occupiedSlots,
    unusedSlots: plan.unusedSlots,
    designCount: plan.designCount,
    orderIdempotencyKey: plan.orderIdempotencyKey,
    groups: plan.groups.map((g) => ({
      deliveryGroupId: g.deliveryGroupId,
      country: g.country,
      totalStickers: g.totalStickers,
      unitKind: g.unitKind,
      unitCount: g.unitCount,
      dieCutCount: g.dieCutCount,
      sheetCount: g.sheetCount,
      rollCount: g.rollCount,
      occupiedSlots: g.occupiedSlots,
      unusedSlots: g.unusedSlots,
      designCount: g.designCount,
      meetsMinPerDesign: g.meetsMinPerDesign,
      meetsMinOrderUnits: g.meetsMinOrderUnits,
      withinMaxOrderUnits: g.withinMaxOrderUnits,
      unitIds: g.units.map((u) => u.unitId),
    })),
  };
}

/**
 * Unverified reference-only unit estimator for the organizer UI while VENDOR_SUPPORT_STATUS is "unverified".
 * Clearly distinguishes sticker count from sheet/roll/die-cut unit counts without fabricating a vendor SKU or price.
 */
export function estimateUnverifiedStickerUnits(input: {
  format: StickerFormat;
  stickerCount: number;
}): UnverifiedStickerUnitEstimate {
  const count = Math.max(0, Math.floor(Number.isFinite(input.stickerCount) ? input.stickerCount : 0));
  if (input.format === "die-cut") {
    return {
      verified: false,
      format: "die-cut",
      stickerCount: count,
      unitKind: "individual",
      estimatedUnits: count,
      capacityPerUnit: 1,
      summary: `${count} ${count === 1 ? "sticker" : "stickers"} = ${count} individual die-cut ${count === 1 ? "unit" : "units"}`,
      note: "Unverified reference count only — per-design minimums and supplier SKUs are not yet confirmed.",
    };
  }
  if (input.format === "sheet") {
    const assumedPerSheet = 10;
    const sheets = count > 0 ? Math.ceil(count / assumedPerSheet) : 0;
    return {
      verified: false,
      format: "sheet",
      stickerCount: count,
      unitKind: "sheet",
      estimatedUnits: sheets,
      capacityPerUnit: assumedPerSheet,
      summary: `${count} ${count === 1 ? "sticker" : "stickers"} across ~${sheets} ${sheets === 1 ? "sheet" : "sheets"} (assuming ${assumedPerSheet}/sheet)`,
      note: "Unverified reference layout only — actual sheet size, bleed, and gutter depend on verified vendor research.",
    };
  }
  const assumedPerRoll = 50;
  const rolls = count > 0 ? Math.ceil(count / assumedPerRoll) : 0;
  return {
    verified: false,
    format: "roll",
    stickerCount: count,
    unitKind: "roll",
    estimatedUnits: rolls,
    capacityPerUnit: assumedPerRoll,
    summary: `${count} ${count === 1 ? "sticker" : "stickers"} across ~${rolls} ${rolls === 1 ? "roll" : "rolls"} (assuming ${assumedPerRoll}/roll)`,
    note: "Unverified reference count only — roll core, unwind direction, and minimum roll count depend on verified vendor research.",
  };
}
