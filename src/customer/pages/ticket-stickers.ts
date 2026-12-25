// Pure offline foundation for organizer ticket stickers (issue #69).
// Safe on both browser and server (no "use client", no DOM/storage/Node-only APIs, never imports live fulfillment SDKs).
//
// STRICT HONESTY & FAIL-CLOSED POLICY:
// - Vendor availability, verified sticker combinations, personalization minimums, and savings are currently UNVERIFIED.
// - VENDOR_SUPPORT_STATUS defaults to "unverified" and VERIFIED_TICKET_STICKER_VENDORS is intentionally empty.
// - Customer ordering and supplier submission stay refused (isTicketStickerOrderingEnabled() === false) until:
//   (1) dated primary-source vendor research confirms a viable adhesive-ticket product, verified combinations,
//       print/cut-line specs, per-design & order minimums, destinations, order path, and sample acceptance, AND
//   (2) a current, unexpired like-for-like quote comparison proves lower all-in delivered cost vs paper tickets.
import { sha256Hex } from "@/customer/studio/generation/art-identity";
import {
  SUPPORTED_SHIPPING_COUNTRIES,
  validateShippingAddress,
  type DeliveryMode,
  type ShippingAddress,
  type SupportedCountry,
} from "./bulk-orders";

export const TICKET_STICKERS_SPEC_VERSION = "2026-12-25.1";

/** Verification status of supplier support for organizer ticket stickers. */
export type TicketStickerVendorStatus = "unverified" | "verified" | "rejected";

/** Global rollout status. Stays "unverified" until live vendor research + savings proof are checked in. */
export const VENDOR_SUPPORT_STATUS: TicketStickerVendorStatus = "unverified";

/** Confirmed ticket-sticker vendor records. Intentionally empty while VENDOR_SUPPORT_STATUS is "unverified". */
export const VERIFIED_TICKET_STICKER_VENDORS: readonly TicketStickerVendorSpec[] = Object.freeze([]);

/** Mandatory customer disclosure explaining the product difference between stickers and paper ticket stock. */
export const STICKER_PRODUCT_DISCLOSURE =
  "Artwork is printed as adhesive stickers rather than heavyweight paper ticket stock. Review the physical size, material, adhesive, finish, delivery format, and counts before approving.";

export type StickerDeliveryFormat = "die_cut_individual" | "kiss_cut_sheet" | "roll";
export type StickerMaterial = "vinyl" | "bopp" | "matte_paper" | "clear_vinyl" | "kraft_paper";
export type StickerAdhesive = "permanent" | "removable" | "repositionable";
export type StickerFinish = "matte" | "gloss" | "satin" | "uncoated" | "foil";
export type StickerOrderMethod = "api" | "portal" | "manual-quote" | "unknown";
export type StickerContourType = "rectangle" | "rounded_rectangle" | "custom_die_cut";
export type RollUnwindDirection = "top" | "bottom" | "left" | "right";

export interface StickerDimensionsIn {
  widthIn: number;
  heightIn: number;
}

export interface StickerVerifiedOption {
  optionId: string;
  /** Confirmed supplier SKU for this exact combination of format, size, material, adhesive, and finish. */
  sku: string;
  format: StickerDeliveryFormat;
  sizeIn: StickerDimensionsIn;
  material: StickerMaterial;
  adhesive: StickerAdhesive;
  finish: StickerFinish;
  /** Stickers per sheet (for kiss_cut_sheet), stickers per roll (for roll, or null if variable roll count), or null for die_cut_individual. */
  unitsPerContainer: number | null;
  /** Minimum total stickers required per supplier order / delivery group. */
  minStickersPerOrder: number;
  /** Minimum stickers required per distinct design / personalized ticket variant. */
  minStickersPerDesign: number;
  /** Maximum stickers per supplier order / delivery group, or null if unbounded. */
  maxStickersPerOrder: number | null;
  /** Whether a single batch order may contain multiple distinct designs or participant personalizations. */
  supportsMultiDesignBatch: boolean;
  /** Optional per-design setup cost in minor currency units (>= 0). */
  setupCostPerDesignMinor?: number;
}

export interface StickerCutLineSpec {
  /** Minimum outer bleed past the cut line on every side in inches (>= 0). */
  bleedIn: number;
  /** Minimum interior safe-area inset inside the cut line in inches (> 0). */
  safeAreaIn: number;
  /** Minimum gutter between adjacent sticker cut lines on sheets/rolls in inches (>= 2 * bleedIn). */
  minGutterIn: number;
  /** Minimum corner radius in inches for die-cut/kiss-cut contours (>= 0). */
  minCornerRadiusIn: number;
  /** Maximum permitted die-cut contour anchor points (null if unspecified, integer >= 4 when set). */
  maxContourPoints: number | null;
  /** True only when supplier accepts custom non-rectangular die-cut contour paths. */
  supportsCustomContour: boolean;
}

export interface StickerSheetLayoutSpec {
  sheetWidthIn: number;
  sheetHeightIn: number;
  marginTopIn: number;
  marginRightIn: number;
  marginBottomIn: number;
  marginLeftIn: number;
}

export interface StickerRollLayoutSpec {
  coreDiameterIn: number;
  maxOuterDiameterIn: number;
  supportedUnwindDirections: readonly RollUnwindDirection[];
  gapBetweenStickersIn: number;
}

export interface StickerSpecialtyInkSpec {
  /** True only when supplier supports opaque white underbase ink (e.g. on clear vinyl or kraft). */
  whiteInkSupported: boolean;
  /** True only when supplier supports printing on the sticker back/liner. */
  backPrintSupported: boolean;
}

export interface TicketStickerVendorSpec {
  vendorId: string;
  vendorName: string;
  status: TicketStickerVendorStatus;
  /** ISO YYYY-MM-DD primary-source research verification date, or null while unverified. */
  researchedAt: string | null;
  /** Primary HTTPS evidence links (product spec page, template docs, quote/sample record). */
  sourceUrls: readonly string[];
  /** Explicit verified combinations of format, size, material, adhesive, finish, and quantity limits. */
  verifiedCombinations: readonly StickerVerifiedOption[];
  /** Minimum effective artwork resolution in DPI at final sticker size. */
  minDpi: number;
  /** Minimum legible text height in points (pt) at final printed sticker size. */
  minTextSizePt: number;
  cutLine: StickerCutLineSpec;
  specialtyInk: StickerSpecialtyInkSpec;
  /** Physical kiss-cut sheet geometry (required if any verified option uses "kiss_cut_sheet"). */
  sheetLayout: StickerSheetLayoutSpec | null;
  /** Roll geometry and unwind rules (required if any verified option uses "roll"). */
  rollLayout: StickerRollLayoutSpec | null;
  supportedCountries: readonly SupportedCountry[];
  deliveryEstimateDays: { minDays: number; maxDays: number } | null;
  orderMethod: StickerOrderMethod;
  /** True only after a physical sample or equivalent supplier acceptance evidence is recorded. */
  sampleAccepted: boolean;
  notes?: string;
}

export interface StickerOptionSelection {
  format: StickerDeliveryFormat;
  sizeIn: StickerDimensionsIn;
  material: StickerMaterial;
  adhesive: StickerAdhesive;
  /** Typed as string so runtime preflight can cleanly reject screen-only "holo" or unknown finishes. */
  finish: StickerFinish | "holo";
  /** Required when format === "roll". */
  unwindDirection?: RollUnwindDirection;
}

export interface StickerPersonalization {
  attendeeName: string;
  seat?: string;
  extra?: string;
  fields?: Readonly<Record<string, string>>;
}

export interface TicketStickerItem {
  /** Stable participant / roster row identifier (from #67 organizer bulk orders). */
  rowId: string;
  /** Approved stub / ticket artifact identifier. */
  stubId: string;
  /** Immutable approved artwork/composition hash bound to this sticker design. */
  artworkHash: string;
  /** Exact sticker quantity requested for this row (positive integer >= 1). */
  quantity: number;
  /** Attendee personalization preserved verbatim on every copy. */
  personalization: StickerPersonalization;
  /** Artwork bleed provided beyond the cut line in inches. */
  bleedIn: number;
  /** Interior safe-area inset respected by ticket details in inches. */
  safeAreaIn: number;
  /** Effective artwork resolution at final sticker size in DPI. */
  effectiveDpi: number;
  /** Smallest rendered ticket text size in points (pt) at final sticker size. */
  minTextSizePt: number;
  /** Requested cut-line / die-cut contour shape. */
  contourType: StickerContourType;
  /** Corner radius in inches for rounded/die-cut contours (>= 0). */
  cornerRadiusIn: number;
  /** Anchor point count when contourType === "custom_die_cut". */
  contourPointCount?: number;
  /** Whether the artwork requires opaque white underbase ink. */
  requiresWhiteInk: boolean;
  /** Whether the artwork requests back/liner printing. */
  backPrintRequested: boolean;
  /** Optional explicit delivery group ID (must share one identical destination address). */
  deliveryGroupId?: string;
  /** Destination postal address used in participant delivery mode. */
  destination?: ShippingAddress;
}

export interface StickerDesignCountSummary {
  designKey: string;
  stubId: string;
  artworkHash: string;
  stickerCount: number;
  minRequired: number;
  meetsMinPerDesign: boolean;
}

export interface OccupiedStickerSlot {
  rowId: string;
  stubId: string;
  artworkHash: string;
  designKey: string;
  /** 1-indexed copy number within this item's requested quantity. */
  copyIndex: number;
  quantityOfItem: number;
  personalization: StickerPersonalization;
}

export type StickerContainerSlot =
  | { status: "occupied"; slotIndex: number; sticker: OccupiedStickerSlot }
  | { status: "unused"; slotIndex: number; sticker: null };

export interface StickerContainerUnit {
  containerId: string;
  /** 1-indexed unit number within its delivery group. */
  unitNumber: number;
  containerKind: "individual_pack" | "sheet" | "roll";
  deliveryGroupId: string;
  destinationKey: string;
  capacity: number;
  occupiedStickers: number;
  unusedSlots: number;
  slots: StickerContainerSlot[];
  contentHash: string;
}

export interface ContainerToOrderMappingEntry {
  containerId: string;
  orderId: string;
  deliveryGroupId: string;
  unitNumber: number;
  containerKind: "individual_pack" | "sheet" | "roll";
  destinationCountry: SupportedCountry;
  occupiedStickers: number;
  unusedSlots: number;
  contentHash: string;
  stickerRefs: {
    slotIndex: number;
    rowId: string;
    stubId: string;
    artworkHash: string;
    copyIndex: number;
  }[];
}

export interface DeliveryGroupStickerPlan {
  deliveryGroupId: string;
  destinationKey: string;
  destination: ShippingAddress;
  country: SupportedCountry;
  totalStickers: number;
  distinctDesignCount: number;
  designCounts: StickerDesignCountSummary[];
  /** Explicit counts separating individual stickers from sheets and rolls (#69 AC 2). */
  sheetCount: number;
  rollCount: number;
  individualPackCount: number;
  unitsPerContainer: number | null;
  unusedContainerSlots: number;
  minStickersRequired: number;
  meetsMinOrder: boolean;
  meetsAllPerDesignMinimums: boolean;
  containers: StickerContainerUnit[];
  groupIdempotencyKey: string;
}

export interface TicketStickerOrderPlan {
  ok: boolean;
  errors: string[];
  deliveryMode: DeliveryMode;
  vendorId: string;
  vendorStatus: TicketStickerVendorStatus;
  optionId: string | null;
  sku: string | null;
  selection: StickerOptionSelection;
  totalStickers: number;
  distinctDesignCount: number;
  sheetCount: number;
  rollCount: number;
  individualPackCount: number;
  unusedContainerSlots: number;
  groups: DeliveryGroupStickerPlan[];
  containers: StickerContainerUnit[];
  containerToOrderMap: ContainerToOrderMappingEntry[];
  orderIdempotencyKey: string;
  selectionFingerprint: string;
  disclosure: string;
}

export type TicketStickerGateBlockReason =
  | "global_support_unverified"
  | "missing_vendor_spec"
  | "vendor_not_verified"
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
      researchedAt: string;
      verifiedOptionCount: number;
      disclosure: string;
      savingsMinor: number;
      savingsPerStickerMinor: number;
    }
  | {
      enabled: false;
      status: TicketStickerVendorStatus;
      reasons: TicketStickerGateBlockReason[];
      message: string;
    };

export interface TicketStickerAvailabilityInput {
  /** Catalog-level rollout status; defaults to VENDOR_SUPPORT_STATUS ("unverified"). */
  supportStatus?: TicketStickerVendorStatus;
  vendor?: TicketStickerVendorSpec | null;
  savingsComparison?: StickerSavingsComparison | null;
  nowMs?: number;
}

export interface StickerVendorValidationResult {
  ok: boolean;
  errors: string[];
  missingSampleEvidence: boolean;
}

export type TicketStickerPreflightCode =
  | "unknown_vendor_spec"
  | "incomplete_vendor_spec"
  | "invalid_vendor_geometry"
  | "invalid_sheet_layout"
  | "invalid_roll_layout"
  | "unsupported_finish"
  | "unsupported_option_combination"
  | "unsupported_roll_unwind_direction"
  | "empty_sticker_batch"
  | "invalid_sticker_identity"
  | "invalid_sticker_quantity"
  | "insufficient_bleed"
  | "insufficient_safe_area"
  | "insufficient_resolution"
  | "illegible_text_size"
  | "unsupported_custom_contour"
  | "invalid_contour_corner_radius"
  | "contour_complexity_exceeded"
  | "unsupported_white_ink"
  | "unsupported_back_print"
  | "invalid_destination"
  | "unsupported_destination_country"
  | "delivery_group_destination_conflict"
  | "unsupported_multi_design_batch"
  | "below_minimum_order_quantity"
  | "exceeds_maximum_order_quantity"
  | "below_minimum_per_design_quantity";

export interface TicketStickerPreflightIssue {
  code: TicketStickerPreflightCode;
  severity: "error";
  message: string;
  rowId?: string;
  deliveryGroupId?: string;
  designKey?: string;
  field?: string;
}

export interface TicketStickerPreflightResult {
  ok: boolean;
  matchedOption: StickerVerifiedOption | null;
  issues: TicketStickerPreflightIssue[];
  checkedGroups: number;
  checkedDesigns: number;
  checkedStickers: number;
}

export interface StickerCostBreakdownMinor {
  printingMinor: number;
  /** Includes per-design setup, die/kiss-cut tooling, and finishing charges. */
  setupAndFinishingMinor: number;
  packagingMinor: number;
  shippingMinor: number;
  /** Taxes / duties in minor currency units, or null when unknown/unquoted. */
  taxesMinor: number | null;
  /** Platform, supplier, or payment fees in minor currency units, or null when unknown/unquoted. */
  feesMinor: number | null;
}

export interface ComparableStickerVsPaperQuote {
  quoteId: string;
  productKind: "paper_tickets" | "ticket_stickers";
  supplier: string;
  sku: string | null;
  currency: string;
  /** Exact ticket/sticker quantity covered by this quote. */
  ticketCount: number;
  /** Exact count of distinct artwork/personalized designs included in this quote. */
  distinctDesignCount: number;
  /** Optional quoted sheet count (for kiss_cut_sheet quotes) and roll count (for roll quotes). */
  sheetCount?: number | null;
  rollCount?: number | null;
  /** Finished physical dimensions in canonical inches. */
  dimensionsIn: StickerDimensionsIn;
  /** Descriptive material/stock label (e.g. "16pt matte cardstock" vs "4mil matte vinyl"). */
  materialDescription: string;
  /** Delivery format label (e.g. "cut_paper_tickets" vs "kiss_cut_sheet"). */
  deliveryFormat: string;
  destinationCountry: SupportedCountry;
  destinationPostalCode: string;
  deliveryService: string;
  costs: StickerCostBreakdownMinor;
  quotedAtMs: number;
  expiresAtMs: number;
  /** Optional selection fingerprint binding the quote to exact format/size/material/finish/quantities/designs/destination. */
  selectionFingerprint?: string;
}

export type StickerComparisonGapCode =
  | "currency_mismatch"
  | "ticket_count_mismatch"
  | "design_count_mismatch"
  | "dimensions_mismatch"
  | "destination_country_mismatch"
  | "destination_postal_mismatch"
  | "delivery_service_mismatch"
  | "selection_fingerprint_mismatch"
  | "unknown_taxes"
  | "unknown_fees";

export interface StickerComparisonGap {
  code: StickerComparisonGapCode;
  message: string;
  blocksSavingClaim: boolean;
}

export type StickerSavingsStatus =
  | "verified_saving"
  | "no_saving"
  | "missing_quote"
  | "stale_quote"
  | "mismatched_comparison"
  | "incomplete_costs"
  | "invalid_quote";

export interface StickerSavingsComparison {
  status: StickerSavingsStatus;
  hasVerifiedSaving: boolean;
  currency: string | null;
  ticketCount: number | null;
  distinctDesignCount: number | null;
  quotedSheetCount: number | null;
  quotedRollCount: number | null;
  paperTotalMinor: number | null;
  stickerTotalMinor: number | null;
  paperKnownSubtotalMinor: number | null;
  stickerKnownSubtotalMinor: number | null;
  paperPerTicketMinor: number | null;
  stickerPerStickerMinor: number | null;
  /** Signed delta: paperTotalMinor - stickerTotalMinor (negative means stickers are more expensive). */
  deltaMinor: number | null;
  /** Verified saving in minor units; strictly 0 unless status === "verified_saving". */
  savingsMinor: number;
  /** Verified per-sticker saving in minor units (rounded to 2 decimals); strictly 0 unless status === "verified_saving". */
  savingsPerStickerMinor: number;
  /** Verified saving percentage (0..100, rounded to 2 decimals); strictly 0 unless status === "verified_saving". */
  savingsPercent: number;
  /** Customer-facing saving badge text; strictly null unless status === "verified_saving". */
  displaySavingBadge: string | null;
  comparisonGaps: StickerComparisonGap[];
  expiresAtMs: number | null;
  selectionFingerprint: string | null;
  productDifferenceNote: string;
  message: string;
}

export interface TicketStickerFulfillmentRequest {
  specVersion: string;
  productKind: "ticket_sticker";
  disclosure: string;
  orderId: string;
  vendorId: string;
  optionId: string;
  sku: string;
  format: StickerDeliveryFormat;
  sizeIn: StickerDimensionsIn;
  material: StickerMaterial;
  adhesive: StickerAdhesive;
  finish: StickerFinish;
  unwindDirection: RollUnwindDirection | null;
  deliveryMode: DeliveryMode;
  idempotencyKey: string;
  selectionFingerprint: string;
  totalStickers: number;
  distinctDesignCount: number;
  sheetCount: number;
  rollCount: number;
  individualPackCount: number;
  unusedContainerSlots: number;
  containerToOrderMap: ContainerToOrderMappingEntry[];
  groups: {
    deliveryGroupId: string;
    groupIdempotencyKey: string;
    destination: ShippingAddress;
    country: SupportedCountry;
    totalStickers: number;
    distinctDesignCount: number;
    sheetCount: number;
    rollCount: number;
    individualPackCount: number;
    unusedContainerSlots: number;
    containerIds: string[];
  }[];
}

export type TicketStickerSubmissionGateResult =
  | {
      ok: true;
      request: TicketStickerFulfillmentRequest;
      plan: TicketStickerOrderPlan;
      preflight: TicketStickerPreflightResult;
      availability: Extract<TicketStickerAvailabilityGate, { enabled: true }>;
    }
  | {
      ok: false;
      stage: "order_id" | "availability" | "preflight" | "planning" | "quote_binding";
      message: string;
      availability?: TicketStickerAvailabilityGate;
      preflight?: TicketStickerPreflightResult;
      plan?: TicketStickerOrderPlan;
    };

// ---- Internal numeric, date, URL, and canonical hashing helpers ----

const UNIT_SCALE = 10_000; // 0.0001 in precision to avoid floating-point comparison drift
const DIMENSION_COMPARISON_TOLERANCE_IN = 0.25; // Comparable size tolerance for paper vs sticker quotes
const MIN_REASONABLE_DPI = 150;
const MIN_REASONABLE_TEXT_PT = 4;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const SUPPORTED_COUNTRY_SET = new Set<string>(SUPPORTED_SHIPPING_COUNTRIES);
const STICKER_FORMATS = new Set<string>(["die_cut_individual", "kiss_cut_sheet", "roll"]);
const STICKER_MATERIALS = new Set<string>(["vinyl", "bopp", "matte_paper", "clear_vinyl", "kraft_paper"]);
const STICKER_ADHESIVES = new Set<string>(["permanent", "removable", "repositionable"]);
const STICKER_FINISHES = new Set<string>(["matte", "gloss", "satin", "uncoated", "foil"]);
const UNWIND_DIRECTIONS = new Set<string>(["top", "bottom", "left", "right"]);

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

function clonePersonalization(p: StickerPersonalization): StickerPersonalization {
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

function sameSizeIn(a: StickerDimensionsIn, b: StickerDimensionsIn): boolean {
  return toUnits(a.widthIn) === toUnits(b.widthIn) && toUnits(a.heightIn) === toUnits(b.heightIn);
}

/** Canonical design key distinguishing distinct artwork or participant personalization variants. */
export function stickerDesignKey(item: Pick<TicketStickerItem, "stubId" | "artworkHash" | "personalization">): string {
  const payload = {
    stubId: item.stubId,
    artworkHash: item.artworkHash,
    personalization: item.personalization,
  };
  return `dsn_${sha256String(stableStringify(payload)).slice(0, 16)}`;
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

/** Computes maximum stickers of sizeIn that physically fit on a kiss-cut sheet given margins, bleed, and gutter. */
export function maxStickersOnKissCutSheet(
  layout: StickerSheetLayoutSpec,
  cutLine: StickerCutLineSpec,
  sizeIn: StickerDimensionsIn,
): number {
  const sheetW = toUnits(layout.sheetWidthIn);
  const sheetH = toUnits(layout.sheetHeightIn);
  const printableW = sheetW - toUnits(layout.marginLeftIn) - toUnits(layout.marginRightIn);
  const printableH = sheetH - toUnits(layout.marginTopIn) - toUnits(layout.marginBottomIn);
  const bleed = toUnits(cutLine.bleedIn);
  const gutter = Math.max(toUnits(cutLine.minGutterIn), 2 * bleed);
  const usableW = printableW - 2 * bleed;
  const usableH = printableH - 2 * bleed;

  const fitOrientation = (wIn: number, hIn: number): number => {
    const w = toUnits(wIn);
    const h = toUnits(hIn);
    if (w <= 0 || h <= 0 || usableW < w || usableH < h) return 0;
    const cols = Math.floor((usableW + gutter) / (w + gutter));
    const rows = Math.floor((usableH + gutter) / (h + gutter));
    return cols * rows;
  };

  return Math.max(fitOrientation(sizeIn.widthIn, sizeIn.heightIn), fitOrientation(sizeIn.heightIn, sizeIn.widthIn));
}

// ---- 1. Vendor research validation & fail-closed availability gate ----

function validateVendorTechnicalSpecs(
  spec: TicketStickerVendorSpec,
): { code: TicketStickerPreflightCode; field: string; message: string }[] {
  const issues: { code: TicketStickerPreflightCode; field: string; message: string }[] = [];

  if (!isPosFinite(spec.minDpi) || spec.minDpi < MIN_REASONABLE_DPI) {
    issues.push({
      code: "invalid_vendor_geometry",
      field: "minDpi",
      message: `Vendor minimum DPI must be a finite number >= ${MIN_REASONABLE_DPI}.`,
    });
  }
  if (!isPosFinite(spec.minTextSizePt) || spec.minTextSizePt < MIN_REASONABLE_TEXT_PT) {
    issues.push({
      code: "invalid_vendor_geometry",
      field: "minTextSizePt",
      message: `Vendor minimum legible text size must be >= ${MIN_REASONABLE_TEXT_PT} pt.`,
    });
  }

  if (!spec.cutLine || typeof spec.cutLine !== "object") {
    issues.push({
      code: "invalid_vendor_geometry",
      field: "cutLine",
      message: "Vendor cut-line specification is missing.",
    });
  } else {
    if (!isNonNegFinite(spec.cutLine.bleedIn) || !isPosFinite(spec.cutLine.safeAreaIn)) {
      issues.push({
        code: "invalid_vendor_geometry",
        field: "cutLine",
        message: "Vendor cut-line bleed must be finite >= 0 and safeAreaIn must be finite > 0.",
      });
    }
    if (!isNonNegFinite(spec.cutLine.minGutterIn)) {
      issues.push({
        code: "invalid_vendor_geometry",
        field: "cutLine.minGutterIn",
        message: "Vendor minimum sticker gutter must be finite >= 0.",
      });
    } else if (isNonNegFinite(spec.cutLine.bleedIn) && toUnits(spec.cutLine.minGutterIn) < 2 * toUnits(spec.cutLine.bleedIn)) {
      issues.push({
        code: "invalid_vendor_geometry",
        field: "cutLine.minGutterIn",
        message: `Vendor sticker gutter (${spec.cutLine.minGutterIn} in) must be at least 2 × bleed (${2 * spec.cutLine.bleedIn} in).`,
      });
    }
    if (!isNonNegFinite(spec.cutLine.minCornerRadiusIn)) {
      issues.push({
        code: "invalid_vendor_geometry",
        field: "cutLine.minCornerRadiusIn",
        message: "Vendor minimum corner radius must be finite >= 0.",
      });
    }
    if (
      spec.cutLine.maxContourPoints !== null &&
      (!Number.isInteger(spec.cutLine.maxContourPoints) || spec.cutLine.maxContourPoints < 4)
    ) {
      issues.push({
        code: "invalid_vendor_geometry",
        field: "cutLine.maxContourPoints",
        message: "Vendor maxContourPoints must be null or an integer >= 4.",
      });
    }
  }

  if (!spec.specialtyInk || typeof spec.specialtyInk !== "object") {
    issues.push({
      code: "incomplete_vendor_spec",
      field: "specialtyInk",
      message: "Vendor white-ink and back-print capabilities are unknown.",
    });
  }

  if (spec.orderMethod === "unknown") {
    issues.push({
      code: "incomplete_vendor_spec",
      field: "orderMethod",
      message: "Vendor ordering path is unknown.",
    });
  }

  if (!Array.isArray(spec.supportedCountries) || spec.supportedCountries.length === 0) {
    issues.push({
      code: "incomplete_vendor_spec",
      field: "supportedCountries",
      message: "Vendor supported destinations are unknown.",
    });
  } else if (spec.supportedCountries.some((c) => !SUPPORTED_COUNTRY_SET.has(c))) {
    issues.push({
      code: "incomplete_vendor_spec",
      field: "supportedCountries",
      message: `Vendor supportedCountries contains an unrecognized destination code. Supported codes: ${SUPPORTED_SHIPPING_COUNTRIES.join(", ")}.`,
    });
  }

  if (
    !spec.deliveryEstimateDays ||
    !Number.isInteger(spec.deliveryEstimateDays.minDays) ||
    !Number.isInteger(spec.deliveryEstimateDays.maxDays) ||
    spec.deliveryEstimateDays.minDays < 1 ||
    spec.deliveryEstimateDays.maxDays < spec.deliveryEstimateDays.minDays
  ) {
    issues.push({
      code: "incomplete_vendor_spec",
      field: "deliveryEstimateDays",
      message: "Vendor delivery time estimate (minDays <= maxDays, >= 1) is missing or invalid.",
    });
  }

  if (!Array.isArray(spec.verifiedCombinations) || spec.verifiedCombinations.length === 0) {
    issues.push({
      code: "incomplete_vendor_spec",
      field: "verifiedCombinations",
      message: "Vendor must list at least one verified sticker format/size/material/finish combination.",
    });
    return issues;
  }

  let usesSheet = false;
  let usesRoll = false;
  const seenOptionIds = new Set<string>();

  for (const opt of spec.verifiedCombinations) {
    if (!opt.optionId?.trim() || seenOptionIds.has(opt.optionId)) {
      issues.push({
        code: "incomplete_vendor_spec",
        field: "verifiedCombinations",
        message: `Sticker option "${opt.optionId || "(missing)"}" has a missing or duplicate optionId.`,
      });
    } else {
      seenOptionIds.add(opt.optionId);
    }

    if (!opt.sku?.trim()) {
      issues.push({
        code: "incomplete_vendor_spec",
        field: "verifiedCombinations.sku",
        message: `Sticker option "${opt.optionId}" is missing a confirmed supplier SKU.`,
      });
    }
    if (!STICKER_FORMATS.has(opt.format)) {
      issues.push({
        code: "incomplete_vendor_spec",
        field: "verifiedCombinations.format",
        message: `Sticker option "${opt.optionId}" has an unrecognized format.`,
      });
    }
    if (!STICKER_MATERIALS.has(opt.material)) {
      issues.push({
        code: "incomplete_vendor_spec",
        field: "verifiedCombinations.material",
        message: `Sticker option "${opt.optionId}" has an unrecognized material.`,
      });
    }
    if (!STICKER_ADHESIVES.has(opt.adhesive)) {
      issues.push({
        code: "incomplete_vendor_spec",
        field: "verifiedCombinations.adhesive",
        message: `Sticker option "${opt.optionId}" has an unrecognized adhesive.`,
      });
    }
    if (!STICKER_FINISHES.has(opt.finish)) {
      issues.push({
        code: "unsupported_finish",
        field: "verifiedCombinations.finish",
        message: `Sticker option "${opt.optionId}" uses an unsupported or unprinted finish ("${String(opt.finish)}").`,
      });
    }
    if (!opt.sizeIn || !isPosFinite(opt.sizeIn.widthIn) || !isPosFinite(opt.sizeIn.heightIn)) {
      issues.push({
        code: "invalid_vendor_geometry",
        field: "verifiedCombinations.sizeIn",
        message: `Sticker option "${opt.optionId}" has invalid physical dimensions.`,
      });
    }
    if (!Number.isInteger(opt.minStickersPerOrder) || opt.minStickersPerOrder < 1) {
      issues.push({
        code: "incomplete_vendor_spec",
        field: "verifiedCombinations.minStickersPerOrder",
        message: `Sticker option "${opt.optionId}" minStickersPerOrder must be a whole number >= 1.`,
      });
    }
    if (!Number.isInteger(opt.minStickersPerDesign) || opt.minStickersPerDesign < 1) {
      issues.push({
        code: "incomplete_vendor_spec",
        field: "verifiedCombinations.minStickersPerDesign",
        message: `Sticker option "${opt.optionId}" minStickersPerDesign must be a whole number >= 1.`,
      });
    }
    if (
      opt.maxStickersPerOrder !== null &&
      (!Number.isInteger(opt.maxStickersPerOrder) || opt.maxStickersPerOrder < opt.minStickersPerOrder)
    ) {
      issues.push({
        code: "incomplete_vendor_spec",
        field: "verifiedCombinations.maxStickersPerOrder",
        message: `Sticker option "${opt.optionId}" maxStickersPerOrder must be null or >= minStickersPerOrder.`,
      });
    }
    if (opt.setupCostPerDesignMinor !== undefined && !isNonNegInt(opt.setupCostPerDesignMinor)) {
      issues.push({
        code: "incomplete_vendor_spec",
        field: "verifiedCombinations.setupCostPerDesignMinor",
        message: `Sticker option "${opt.optionId}" setupCostPerDesignMinor must be a non-negative integer.`,
      });
    }

    if (opt.format === "kiss_cut_sheet") {
      usesSheet = true;
      if (!Number.isInteger(opt.unitsPerContainer) || (opt.unitsPerContainer ?? 0) < 1) {
        issues.push({
          code: "invalid_sheet_layout",
          field: "verifiedCombinations.unitsPerContainer",
          message: `Kiss-cut sheet option "${opt.optionId}" must specify positive integer stickers per sheet.`,
        });
      }
    } else if (opt.format === "roll") {
      usesRoll = true;
      if (opt.unitsPerContainer !== null && (!Number.isInteger(opt.unitsPerContainer) || opt.unitsPerContainer < 1)) {
        issues.push({
          code: "invalid_roll_layout",
          field: "verifiedCombinations.unitsPerContainer",
          message: `Roll option "${opt.optionId}" unitsPerContainer must be null or a positive integer.`,
        });
      }
    }
  }

  if (usesSheet) {
    const sl = spec.sheetLayout;
    if (
      !sl ||
      !isPosFinite(sl.sheetWidthIn) ||
      !isPosFinite(sl.sheetHeightIn) ||
      !isNonNegFinite(sl.marginTopIn) ||
      !isNonNegFinite(sl.marginRightIn) ||
      !isNonNegFinite(sl.marginBottomIn) ||
      !isNonNegFinite(sl.marginLeftIn) ||
      toUnits(sl.sheetWidthIn) - toUnits(sl.marginLeftIn) - toUnits(sl.marginRightIn) <= 0 ||
      toUnits(sl.sheetHeightIn) - toUnits(sl.marginTopIn) - toUnits(sl.marginBottomIn) <= 0
    ) {
      issues.push({
        code: "invalid_sheet_layout",
        field: "sheetLayout",
        message: "Kiss-cut sheet vendor requires valid positive sheet dimensions and printable margins.",
      });
    } else if (spec.cutLine && isNonNegFinite(spec.cutLine.bleedIn) && isNonNegFinite(spec.cutLine.minGutterIn)) {
      for (const opt of spec.verifiedCombinations) {
        if (opt.format !== "kiss_cut_sheet" || !opt.unitsPerContainer || !isPosFinite(opt.sizeIn?.widthIn) || !isPosFinite(opt.sizeIn?.heightIn)) {
          continue;
        }
        const maxFit = maxStickersOnKissCutSheet(sl, spec.cutLine, opt.sizeIn);
        if (opt.unitsPerContainer > maxFit) {
          issues.push({
            code: "invalid_sheet_layout",
            field: "verifiedCombinations.unitsPerContainer",
            message: `Kiss-cut sheet option "${opt.optionId}" declares ${opt.unitsPerContainer} stickers/sheet, but only ${maxFit} fit within sheet margins, bleed, and gutter.`,
          });
        }
      }
    }
  }

  if (usesRoll) {
    const rl = spec.rollLayout;
    if (
      !rl ||
      !isPosFinite(rl.coreDiameterIn) ||
      !isPosFinite(rl.maxOuterDiameterIn) ||
      rl.maxOuterDiameterIn <= rl.coreDiameterIn ||
      !Array.isArray(rl.supportedUnwindDirections) ||
      rl.supportedUnwindDirections.length === 0 ||
      rl.supportedUnwindDirections.some((d) => !UNWIND_DIRECTIONS.has(d)) ||
      !isNonNegFinite(rl.gapBetweenStickersIn) ||
      (spec.cutLine && isNonNegFinite(spec.cutLine.bleedIn) && toUnits(rl.gapBetweenStickersIn) < 2 * toUnits(spec.cutLine.bleedIn))
    ) {
      issues.push({
        code: "invalid_roll_layout",
        field: "rollLayout",
        message: "Roll sticker vendor requires valid core/outer diameters, supported unwind directions, and inter-sticker gap >= 2 × bleed.",
      });
    }
  }

  return issues;
}

/** Validates whether a ticket-sticker vendor research record is complete, dated, and verified. */
export function validateStickerVendorSpec(spec: TicketStickerVendorSpec | null | undefined): StickerVendorValidationResult {
  if (!spec || typeof spec !== "object") {
    return { ok: false, errors: ["Ticket-sticker vendor specification is missing."], missingSampleEvidence: true };
  }
  const errors: string[] = [];
  if (!spec.vendorId?.trim()) errors.push("Vendor ID is required.");
  if (!spec.vendorName?.trim()) errors.push("Vendor name is required.");
  if (spec.status !== "verified") errors.push(`Vendor status is "${spec.status}", not "verified".`);
  if (!isValidIsoDate(spec.researchedAt)) errors.push("A valid YYYY-MM-DD vendor research date is required.");
  if (!Array.isArray(spec.sourceUrls) || spec.sourceUrls.length === 0 || !spec.sourceUrls.every(isValidHttpsUrl)) {
    errors.push("At least one valid HTTPS primary evidence URL is required.");
  }
  const missingSampleEvidence = spec.sampleAccepted !== true;
  if (missingSampleEvidence) {
    errors.push("Supplier sample or equivalent print/file acceptance evidence is required before enabling ordering.");
  }
  for (const issue of validateVendorTechnicalSpecs(spec)) {
    errors.push(issue.message);
  }
  return { ok: errors.length === 0, errors, missingSampleEvidence };
}

/**
 * Evaluates the fail-closed availability gate for organizer ticket stickers (#69 AC 1 & AC 4).
 * Defaults to disabled ("unverified") and refuses customer ordering unless BOTH:
 * 1. A dated, verified vendor record with verified combinations and supplier sample acceptance exists, AND
 * 2. A current, unexpired like-for-like quote comparison proves lower delivered cost vs paper tickets.
 */
export function evaluateTicketStickerAvailability(
  input: TicketStickerAvailabilityInput = {},
): TicketStickerAvailabilityGate {
  const supportStatus = input.supportStatus ?? VENDOR_SUPPORT_STATUS;
  const nowMs = input.nowMs ?? Date.now();
  const reasons: TicketStickerGateBlockReason[] = [];

  if (supportStatus !== "verified") {
    reasons.push("global_support_unverified");
  }

  const vendor = input.vendor ?? null;
  if (!vendor) {
    reasons.push("missing_vendor_spec");
  } else {
    if (vendor.status !== "verified") reasons.push("vendor_not_verified");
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

  if (reasons.length > 0 || !vendor || !vendor.researchedAt || !comparison) {
    const uniqueReasons = [...new Set(reasons)];
    return {
      enabled: false,
      status: supportStatus === "verified" ? (vendor?.status ?? "unverified") : supportStatus,
      reasons: uniqueReasons,
      message:
        "Organizer ticket stickers are unavailable until dated vendor research confirms verified sticker products and a current like-for-like quote proves lower delivered cost vs paper tickets.",
    };
  }

  return {
    enabled: true,
    status: "verified",
    vendorId: vendor.vendorId,
    researchedAt: vendor.researchedAt,
    verifiedOptionCount: vendor.verifiedCombinations.length,
    disclosure: STICKER_PRODUCT_DISCLOSURE,
    savingsMinor: comparison.savingsMinor,
    savingsPerStickerMinor: comparison.savingsPerStickerMinor,
  };
}

/** Convenience fail-closed boolean gate: defaults to false ("unverified"). */
export function isTicketStickerOrderingEnabled(input?: TicketStickerAvailabilityInput): boolean {
  return evaluateTicketStickerAvailability(input).enabled;
}

/** Finds an exact verified option combination on a vendor spec. Never guesses or coerces unverified combinations. */
export function findVerifiedStickerOption(
  vendor: TicketStickerVendorSpec | null | undefined,
  selection: StickerOptionSelection,
): StickerVerifiedOption | null {
  if (!vendor || !Array.isArray(vendor.verifiedCombinations)) return null;
  if (!STICKER_FINISHES.has(selection.finish)) return null;
  return (
    vendor.verifiedCombinations.find(
      (opt) =>
        opt.format === selection.format &&
        opt.material === selection.material &&
        opt.adhesive === selection.adhesive &&
        opt.finish === selection.finish &&
        sameSizeIn(opt.sizeIn, selection.sizeIn),
    ) ?? null
  );
}

// ---- 2. Delivery-Group Partitioning & Batch Container Planning ----

interface ResolvedDeliveryGroup {
  deliveryGroupId: string;
  destinationKey: string;
  destination: ShippingAddress;
  country: SupportedCountry;
  items: TicketStickerItem[];
}

function partitionStickerDeliveryGroups(input: {
  items: readonly TicketStickerItem[];
  deliveryMode: DeliveryMode;
  sharedAddress?: ShippingAddress;
}):
  | { ok: true; groups: ResolvedDeliveryGroup[] }
  | { ok: false; errors: { code: TicketStickerPreflightCode; message: string; rowId?: string; deliveryGroupId?: string }[] } {
  const errors: { code: TicketStickerPreflightCode; message: string; rowId?: string; deliveryGroupId?: string }[] = [];
  if (input.items.length === 0) {
    return { ok: false, errors: [{ code: "empty_sticker_batch", message: "At least one ticket sticker item is required." }] };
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

  // Participant delivery mode: strictly isolate tickets by canonical delivery destination.
  const groupsByKey = new Map<string, ResolvedDeliveryGroup>();
  const explicitGroupDest = new Map<string, string>();
  const reservedGroupIds = new Set<string>();
  for (const item of input.items) {
    const id = item.deliveryGroupId?.trim();
    if (id) reservedGroupIds.add(id);
  }
  let autoSeq = 0;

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
          message: `Delivery group "${explicitId}" mixes stickers with different delivery destinations. Different destinations must never share a sheet, roll, or shipment.`,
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
          autoSeq += 1;
          generatedId = `grp_dest_${autoSeq}`;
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

/** Deterministic fingerprint binding quotes to format, size, material, adhesive, finish, unwind, quantities, designs, and destinations. */
export function buildTicketStickerSelectionFingerprint(input: {
  vendorId: string;
  selection: StickerOptionSelection;
  deliveryMode: DeliveryMode;
  sharedAddress?: ShippingAddress;
  items: readonly TicketStickerItem[];
}): string {
  const partitioned = partitionStickerDeliveryGroups({
    items: input.items,
    deliveryMode: input.deliveryMode,
    sharedAddress: input.sharedAddress,
  });

  const sizeSafe =
    input.selection?.sizeIn && isPosFinite(input.selection.sizeIn.widthIn) && isPosFinite(input.selection.sizeIn.heightIn)
      ? {
          widthIn: fromUnits(toUnits(input.selection.sizeIn.widthIn)),
          heightIn: fromUnits(toUnits(input.selection.sizeIn.heightIn)),
        }
      : "invalid";

  const payload = {
    specVersion: TICKET_STICKERS_SPEC_VERSION,
    vendorId: input.vendorId,
    selection: {
      format: input.selection?.format ?? null,
      sizeIn: sizeSafe,
      material: input.selection?.material ?? null,
      adhesive: input.selection?.adhesive ?? null,
      finish: input.selection?.finish ?? null,
      unwindDirection: input.selection?.format === "roll" ? (input.selection.unwindDirection ?? null) : null,
    },
    deliveryMode: input.deliveryMode,
    groups: partitioned.ok
      ? partitioned.groups.map((g) => ({
          deliveryGroupId: g.deliveryGroupId,
          destinationKey: g.destinationKey,
          items: g.items.map((item) => ({
            rowId: item.rowId,
            stubId: item.stubId,
            artworkHash: item.artworkHash,
            designKey: stickerDesignKey(item),
            quantity: item.quantity,
            contourType: item.contourType,
            cornerRadiusIn: isNonNegFinite(item.cornerRadiusIn) ? fromUnits(toUnits(item.cornerRadiusIn)) : "invalid",
            requiresWhiteInk: item.requiresWhiteInk,
            backPrintRequested: item.backPrintRequested,
            personalization: item.personalization,
          })),
        }))
      : input.items.map((item) => ({
          rowId: item.rowId,
          stubId: item.stubId,
          artworkHash: item.artworkHash,
          quantity: item.quantity,
          personalization: item.personalization,
        })),
  };

  return `sfp_${sha256String(stableStringify(payload)).slice(0, 24)}`;
}

/**
 * Plans deterministic organizer ticket-sticker production partitioned strictly by delivery group.
 * - Distinguishes individual sticker counts from sheets (`sheetCount`) and rolls (`rollCount`).
 * - Tracks per-design counts against `minStickersPerDesign` and per-group counts against `minStickersPerOrder`.
 * - Preserves exact requested sticker quantities & personalization (0 omitted, 0 unintended duplicates; spare sheet/roll slots explicitly marked "unused").
 * - Tickets for different delivery destinations NEVER share a sheet, roll, or pack.
 */
export function planTicketStickerOrder(input: {
  orderId?: string;
  vendor: TicketStickerVendorSpec;
  selection: StickerOptionSelection;
  items: readonly TicketStickerItem[];
  deliveryMode: DeliveryMode;
  sharedAddress?: ShippingAddress;
}): TicketStickerOrderPlan {
  const orderId = input.orderId?.trim() || "unassigned";
  const selectionFingerprint = buildTicketStickerSelectionFingerprint({
    vendorId: input.vendor.vendorId,
    selection: input.selection,
    deliveryMode: input.deliveryMode,
    sharedAddress: input.sharedAddress,
    items: input.items,
  });

  const emptyFailure = (errors: string[], opt: StickerVerifiedOption | null = null): TicketStickerOrderPlan => ({
    ok: false,
    errors,
    deliveryMode: input.deliveryMode,
    vendorId: input.vendor.vendorId,
    vendorStatus: input.vendor.status,
    optionId: opt?.optionId ?? null,
    sku: opt?.sku ?? null,
    selection: input.selection,
    totalStickers: 0,
    distinctDesignCount: 0,
    sheetCount: 0,
    rollCount: 0,
    individualPackCount: 0,
    unusedContainerSlots: 0,
    groups: [],
    containers: [],
    containerToOrderMap: [],
    orderIdempotencyKey: "",
    selectionFingerprint,
    disclosure: STICKER_PRODUCT_DISCLOSURE,
  });

  const techIssues = validateVendorTechnicalSpecs(input.vendor);
  if (techIssues.length > 0) {
    return emptyFailure(techIssues.map((i) => i.message));
  }

  const matchedOption = findVerifiedStickerOption(input.vendor, input.selection);
  if (!matchedOption) {
    return emptyFailure([
      `Requested sticker combination (${input.selection.format}, ${input.selection.sizeIn.widthIn} × ${input.selection.sizeIn.heightIn} in, ${input.selection.material}, ${input.selection.adhesive}, ${input.selection.finish}) is not a verified combination for vendor "${input.vendor.vendorName}".`,
    ]);
  }

  const partitioned = partitionStickerDeliveryGroups({
    items: input.items,
    deliveryMode: input.deliveryMode,
    sharedAddress: input.sharedAddress,
  });
  if (!partitioned.ok) {
    return emptyFailure(
      partitioned.errors.map((e) => e.message),
      matchedOption,
    );
  }

  const errors: string[] = [];
  const groups: DeliveryGroupStickerPlan[] = [];
  const allContainers: StickerContainerUnit[] = [];
  const containerToOrderMap: ContainerToOrderMappingEntry[] = [];
  const orderDesignKeys = new Set<string>();

  for (const group of partitioned.groups) {
    const expanded: OccupiedStickerSlot[] = [];
    const designCountMap = new Map<string, { stubId: string; artworkHash: string; count: number }>();

    for (const item of group.items) {
      if (!item.rowId?.trim() || !item.stubId?.trim() || !item.artworkHash?.trim()) {
        errors.push(`Sticker row "${item.rowId || "(unknown)"}" is missing rowId, stubId, or artworkHash.`);
        continue;
      }
      if (!Number.isInteger(item.quantity) || item.quantity < 1) {
        errors.push(`Sticker row "${item.rowId}" quantity must be a positive whole number.`);
        continue;
      }
      const dKey = stickerDesignKey(item);
      orderDesignKeys.add(dKey);
      const prev = designCountMap.get(dKey);
      if (prev) prev.count += item.quantity;
      else designCountMap.set(dKey, { stubId: item.stubId, artworkHash: item.artworkHash, count: item.quantity });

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

    if (errors.length > 0) continue;

    const designCounts: StickerDesignCountSummary[] = [...designCountMap.entries()].map(([designKey, info]) => ({
      designKey,
      stubId: info.stubId,
      artworkHash: info.artworkHash,
      stickerCount: info.count,
      minRequired: matchedOption.minStickersPerDesign,
      meetsMinPerDesign: info.count >= matchedOption.minStickersPerDesign,
    }));

    const containerKind: "individual_pack" | "sheet" | "roll" =
      matchedOption.format === "kiss_cut_sheet"
        ? "sheet"
        : matchedOption.format === "roll"
          ? "roll"
          : "individual_pack";

    const capacity =
      containerKind === "individual_pack"
        ? expanded.length
        : matchedOption.unitsPerContainer ?? expanded.length;

    const groupContainers: StickerContainerUnit[] = [];
    let unitNumber = 0;

    for (let offset = 0; offset < expanded.length; offset += capacity) {
      unitNumber += 1;
      const slice = expanded.slice(offset, offset + capacity);
      const slots: StickerContainerSlot[] = [];

      for (let slotIndex = 0; slotIndex < capacity; slotIndex += 1) {
        const sticker = slice[slotIndex] ?? null;
        if (sticker) {
          slots.push({ status: "occupied", slotIndex, sticker });
        } else {
          // Spare slot on partial sheet/roll: explicitly unused, NEVER duplicated.
          slots.push({ status: "unused", slotIndex, sticker: null });
        }
      }

      const unwindDirection = matchedOption.format === "roll" ? (input.selection.unwindDirection ?? null) : null;
      const contentHash = `sha256:${sha256String(
        stableStringify({
          specVersion: TICKET_STICKERS_SPEC_VERSION,
          vendorId: input.vendor.vendorId,
          sku: matchedOption.sku,
          format: matchedOption.format,
          material: matchedOption.material,
          adhesive: matchedOption.adhesive,
          finish: matchedOption.finish,
          unwindDirection,
          deliveryGroupId: group.deliveryGroupId,
          destinationKey: group.destinationKey,
          unitNumber,
          containerKind,
          capacity,
          slots,
        }),
      )}`;

      const containerId = `stk_${sha256String(`${orderId}|${group.deliveryGroupId}|${unitNumber}|${contentHash}`).slice(0, 16)}`;

      const container: StickerContainerUnit = {
        containerId,
        unitNumber,
        containerKind,
        deliveryGroupId: group.deliveryGroupId,
        destinationKey: group.destinationKey,
        capacity,
        occupiedStickers: slice.length,
        unusedSlots: capacity - slice.length,
        slots,
        contentHash,
      };

      groupContainers.push(container);
      allContainers.push(container);
      containerToOrderMap.push({
        containerId,
        orderId,
        deliveryGroupId: group.deliveryGroupId,
        unitNumber,
        containerKind,
        destinationCountry: group.country,
        occupiedStickers: container.occupiedStickers,
        unusedSlots: container.unusedSlots,
        contentHash,
        stickerRefs: slots
          .filter((s): s is Extract<StickerContainerSlot, { status: "occupied" }> => s.status === "occupied")
          .map((s) => ({
            slotIndex: s.slotIndex,
            rowId: s.sticker.rowId,
            stubId: s.sticker.stubId,
            artworkHash: s.sticker.artworkHash,
            copyIndex: s.sticker.copyIndex,
          })),
      });
    }

    const totalStickers = expanded.length;
    const unusedContainerSlots = groupContainers.reduce((sum, c) => sum + c.unusedSlots, 0);
    const sheetCount = containerKind === "sheet" ? groupContainers.length : 0;
    const rollCount = containerKind === "roll" ? groupContainers.length : 0;
    const individualPackCount = containerKind === "individual_pack" ? groupContainers.length : 0;

    const groupUnwind = matchedOption.format === "roll" ? (input.selection.unwindDirection ?? null) : null;
    const groupIdempotencyKey = `idem_sgrp_${sha256String(
      stableStringify({
        orderId,
        vendorId: input.vendor.vendorId,
        sku: matchedOption.sku,
        finish: matchedOption.finish,
        unwindDirection: groupUnwind,
        deliveryGroupId: group.deliveryGroupId,
        destinationKey: group.destinationKey,
        containerHashes: groupContainers.map((c) => c.contentHash),
      }),
    ).slice(0, 24)}`;

    groups.push({
      deliveryGroupId: group.deliveryGroupId,
      destinationKey: group.destinationKey,
      destination: group.destination,
      country: group.country,
      totalStickers,
      distinctDesignCount: designCounts.length,
      designCounts,
      sheetCount,
      rollCount,
      individualPackCount,
      unitsPerContainer: matchedOption.unitsPerContainer,
      unusedContainerSlots,
      minStickersRequired: matchedOption.minStickersPerOrder,
      meetsMinOrder: totalStickers >= matchedOption.minStickersPerOrder,
      meetsAllPerDesignMinimums: designCounts.every((d) => d.meetsMinPerDesign),
      containers: groupContainers,
      groupIdempotencyKey,
    });
  }

  if (errors.length > 0) return emptyFailure(errors, matchedOption);

  const totalStickers = groups.reduce((sum, g) => sum + g.totalStickers, 0);
  const sheetCount = groups.reduce((sum, g) => sum + g.sheetCount, 0);
  const rollCount = groups.reduce((sum, g) => sum + g.rollCount, 0);
  const individualPackCount = groups.reduce((sum, g) => sum + g.individualPackCount, 0);
  const unusedContainerSlots = groups.reduce((sum, g) => sum + g.unusedContainerSlots, 0);

  const orderIdempotencyKey = `idem_sord_${sha256String(
    stableStringify({
      specVersion: TICKET_STICKERS_SPEC_VERSION,
      orderId,
      vendorId: input.vendor.vendorId,
      sku: matchedOption.sku,
      finish: matchedOption.finish,
      unwindDirection: matchedOption.format === "roll" ? (input.selection.unwindDirection ?? null) : null,
      deliveryMode: input.deliveryMode,
      groupKeys: groups.map((g) => g.groupIdempotencyKey),
    }),
  ).slice(0, 24)}`;

  return {
    ok: true,
    errors: [],
    deliveryMode: input.deliveryMode,
    vendorId: input.vendor.vendorId,
    vendorStatus: input.vendor.status,
    optionId: matchedOption.optionId,
    sku: matchedOption.sku,
    selection: input.selection,
    totalStickers,
    distinctDesignCount: orderDesignKeys.size,
    sheetCount,
    rollCount,
    individualPackCount,
    unusedContainerSlots,
    groups,
    containers: allContainers,
    containerToOrderMap,
    orderIdempotencyKey,
    selectionFingerprint,
    disclosure: STICKER_PRODUCT_DISCLOSURE,
  };
}

/**
 * Independently verifies ticket-sticker batch integrity:
 * - Every requested personalized ticket appears exact `item.quantity` times (0 omitted, 0 unintended duplicates).
 * - Unused container slots carry `status === "unused"` and `sticker === null`.
 * - Strict delivery-group isolation (every sheet/roll/pack belongs to one deliveryGroupId and destinationKey).
 */
export function verifyStickerBatchIntegrity(
  plan: TicketStickerOrderPlan,
  requestedItems: readonly TicketStickerItem[],
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!plan.ok) {
    return { ok: false, errors: ["Sticker batch plan itself is not ok.", ...plan.errors] };
  }

  const expectedByKey = new Map<string, number>();
  let expectedTotal = 0;
  for (const item of requestedItems) {
    const key = stableStringify({
      rowId: item.rowId,
      stubId: item.stubId,
      artworkHash: item.artworkHash,
      personalization: item.personalization,
    });
    expectedByKey.set(key, (expectedByKey.get(key) ?? 0) + item.quantity);
    expectedTotal += item.quantity;
  }

  const actualByKey = new Map<string, number>();
  const groupDestMap = new Map<string, string>();
  let totalOccupied = 0;
  let totalUnused = 0;

  for (const container of plan.containers) {
    const prevDest = groupDestMap.get(container.deliveryGroupId);
    if (prevDest && prevDest !== container.destinationKey) {
      errors.push(`Container "${container.containerId}" violates delivery-group isolation for "${container.deliveryGroupId}".`);
    }
    groupDestMap.set(container.deliveryGroupId, container.destinationKey);

    let unitOccupied = 0;
    let unitUnused = 0;
    for (const slot of container.slots) {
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
        if (!expectedByKey.has(key)) {
          errors.push(`Unexpected sticker placed in container "${container.containerId}" slot ${slot.slotIndex} (rowId=${slot.sticker.rowId}).`);
        }
      } else {
        unitUnused += 1;
        totalUnused += 1;
        const unusedSticker: unknown = slot.sticker;
        if (unusedSticker !== null) {
          errors.push(`Unused slot ${slot.slotIndex} in container "${container.containerId}" must have sticker === null.`);
        }
      }
    }

    if (unitOccupied !== container.occupiedStickers || unitUnused !== container.unusedSlots) {
      errors.push(`Container "${container.containerId}" slot counts do not reconcile.`);
    }
    if (unitOccupied + unitUnused !== container.capacity) {
      errors.push(`Container "${container.containerId}" occupied + unused does not equal capacity.`);
    }
  }

  if (totalOccupied !== expectedTotal || plan.totalStickers !== expectedTotal) {
    errors.push(`Total planned stickers (${totalOccupied}) does not match requested total (${expectedTotal}).`);
  }
  if (totalUnused !== plan.unusedContainerSlots) {
    errors.push(`Total unused slots (${totalUnused}) does not match plan.unusedContainerSlots (${plan.unusedContainerSlots}).`);
  }

  for (const [key, expected] of expectedByKey.entries()) {
    const actual = actualByKey.get(key) ?? 0;
    if (actual < expected) {
      errors.push(`Omitted sticker copies for ${key}: expected ${expected}, planned ${actual}.`);
    } else if (actual > expected) {
      errors.push(`Unintended duplicate sticker copies for ${key}: expected ${expected}, planned ${actual}.`);
    }
  }

  return { ok: errors.length === 0, errors };
}

// ---- 3. Sticker Print, Cut-Line, Format, Specialty-Ink, and Minimums Preflight ----

/**
 * Validates organizer ticket-sticker options, artwork bleed, safe area, resolution, legibility, die-cut contours,
 * white-ink/back-print support, sheet/roll layout constraints, destinations, and order/per-design minimums.
 * Rejects unsupported combinations or invalid/unknown specs before supplier submission.
 */
export function runTicketStickerPreflight(input: {
  vendor: TicketStickerVendorSpec | null | undefined;
  selection: StickerOptionSelection;
  items: readonly TicketStickerItem[];
  deliveryMode: DeliveryMode;
  sharedAddress?: ShippingAddress;
}): TicketStickerPreflightResult {
  const issues: TicketStickerPreflightIssue[] = [];
  const vendor = input.vendor;

  if (!vendor || typeof vendor !== "object") {
    issues.push({
      code: "unknown_vendor_spec",
      severity: "error",
      field: "vendor",
      message: "Ticket-sticker vendor specification is missing or unknown.",
    });
    return { ok: false, matchedOption: null, issues, checkedGroups: 0, checkedDesigns: 0, checkedStickers: 0 };
  }

  for (const tech of validateVendorTechnicalSpecs(vendor)) {
    issues.push({
      code: tech.code,
      severity: "error",
      field: tech.field,
      message: tech.message,
    });
  }

  if (input.selection.finish === "holo" || !STICKER_FINISHES.has(input.selection.finish)) {
    issues.push({
      code: "unsupported_finish",
      severity: "error",
      field: "selection.finish",
      message: `Finish "${String(input.selection.finish)}" is not a verified printed sticker finish.`,
    });
  }

  const matchedOption = findVerifiedStickerOption(vendor, input.selection);
  if (!matchedOption) {
    issues.push({
      code: "unsupported_option_combination",
      severity: "error",
      field: "selection",
      message: `Combination (${input.selection.format}, ${input.selection.sizeIn.widthIn} × ${input.selection.sizeIn.heightIn} in, ${input.selection.material}, ${input.selection.adhesive}, ${String(input.selection.finish)}) is not a verified option for vendor "${vendor.vendorName}".`,
    });
  } else if (matchedOption.format === "roll") {
    const dir = input.selection.unwindDirection;
    if (!dir || !vendor.rollLayout || !vendor.rollLayout.supportedUnwindDirections.includes(dir)) {
      issues.push({
        code: "unsupported_roll_unwind_direction",
        severity: "error",
        field: "selection.unwindDirection",
        message: `Roll unwind direction "${String(dir ?? "(unspecified)")}" is not supported by vendor "${vendor.vendorName}".`,
      });
    }
  }

  if (!Array.isArray(input.items) || input.items.length === 0) {
    issues.push({
      code: "empty_sticker_batch",
      severity: "error",
      field: "items",
      message: "At least one approved ticket sticker item is required for preflight.",
    });
    return { ok: false, matchedOption, issues, checkedGroups: 0, checkedDesigns: 0, checkedStickers: 0 };
  }

  let checkedStickers = 0;
  const allDesignKeys = new Set<string>();
  const minSideIn =
    isPosFinite(input.selection.sizeIn?.widthIn) && isPosFinite(input.selection.sizeIn?.heightIn)
      ? Math.min(input.selection.sizeIn.widthIn, input.selection.sizeIn.heightIn)
      : null;

  for (const item of input.items) {
    if (!item.rowId?.trim() || !item.stubId?.trim() || !item.artworkHash?.trim()) {
      issues.push({
        code: "invalid_sticker_identity",
        severity: "error",
        rowId: item.rowId,
        field: "identity",
        message: `Sticker row "${item.rowId || "(missing)"}" must include rowId, stubId, and artworkHash.`,
      });
    } else {
      allDesignKeys.add(stickerDesignKey(item));
    }

    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      issues.push({
        code: "invalid_sticker_quantity",
        severity: "error",
        rowId: item.rowId,
        field: "quantity",
        message: `Sticker row "${item.rowId}" quantity must be a positive whole number.`,
      });
    } else {
      checkedStickers += item.quantity;
    }

    if (
      !isNonNegFinite(item.bleedIn) ||
      (vendor.cutLine && isNonNegFinite(vendor.cutLine.bleedIn) && toUnits(item.bleedIn) < toUnits(vendor.cutLine.bleedIn))
    ) {
      issues.push({
        code: "insufficient_bleed",
        severity: "error",
        rowId: item.rowId,
        field: "bleedIn",
        message: `Sticker "${item.rowId}" bleed (${item.bleedIn} in) is below vendor requirement (${vendor.cutLine?.bleedIn} in).`,
      });
    }

    if (
      !isPosFinite(item.safeAreaIn) ||
      (vendor.cutLine && isPosFinite(vendor.cutLine.safeAreaIn) && toUnits(item.safeAreaIn) < toUnits(vendor.cutLine.safeAreaIn)) ||
      (minSideIn !== null && 2 * toUnits(item.safeAreaIn) >= toUnits(minSideIn))
    ) {
      issues.push({
        code: "insufficient_safe_area",
        severity: "error",
        rowId: item.rowId,
        field: "safeAreaIn",
        message: `Sticker "${item.rowId}" safe area (${item.safeAreaIn} in) is below vendor minimum (${vendor.cutLine?.safeAreaIn} in) or leaves no inner content region.`,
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

    if (!isPosFinite(item.minTextSizePt) || (isPosFinite(vendor.minTextSizePt) && item.minTextSizePt < vendor.minTextSizePt)) {
      issues.push({
        code: "illegible_text_size",
        severity: "error",
        rowId: item.rowId,
        field: "minTextSizePt",
        message: `Sticker "${item.rowId}" smallest text (${item.minTextSizePt} pt) is below vendor legibility minimum (${vendor.minTextSizePt} pt) at final size.`,
      });
    }

    // Cut-line & die-cut contour checks.
    if (
      !isNonNegFinite(item.cornerRadiusIn) ||
      (vendor.cutLine &&
        isNonNegFinite(vendor.cutLine.minCornerRadiusIn) &&
        toUnits(item.cornerRadiusIn) < toUnits(vendor.cutLine.minCornerRadiusIn)) ||
      (minSideIn !== null && 2 * toUnits(item.cornerRadiusIn) > toUnits(minSideIn))
    ) {
      issues.push({
        code: "invalid_contour_corner_radius",
        severity: "error",
        rowId: item.rowId,
        field: "cornerRadiusIn",
        message: `Sticker "${item.rowId}" corner radius (${item.cornerRadiusIn} in) violates vendor minimum (${vendor.cutLine?.minCornerRadiusIn} in) or exceeds half the sticker dimension.`,
      });
    }

    if (item.contourType === "custom_die_cut") {
      if (!vendor.cutLine?.supportsCustomContour) {
        issues.push({
          code: "unsupported_custom_contour",
          severity: "error",
          rowId: item.rowId,
          field: "contourType",
          message: `Sticker "${item.rowId}" requests a custom die-cut contour, which vendor "${vendor.vendorName}" does not support.`,
        });
      } else {
        const pts = item.contourPointCount;
        if (!Number.isInteger(pts) || (pts ?? 0) < 4) {
          issues.push({
            code: "contour_complexity_exceeded",
            severity: "error",
            rowId: item.rowId,
            field: "contourPointCount",
            message: `Custom die-cut sticker "${item.rowId}" must specify a valid closed contour (>= 4 anchor points).`,
          });
        } else if (vendor.cutLine.maxContourPoints !== null && (pts ?? 0) > vendor.cutLine.maxContourPoints) {
          issues.push({
            code: "contour_complexity_exceeded",
            severity: "error",
            rowId: item.rowId,
            field: "contourPointCount",
            message: `Custom die-cut contour for "${item.rowId}" has ${pts} anchor points, exceeding vendor maximum (${vendor.cutLine.maxContourPoints}).`,
          });
        }
      }
    }

    // White-ink and back-print specialty checks.
    if (item.requiresWhiteInk && !vendor.specialtyInk?.whiteInkSupported) {
      issues.push({
        code: "unsupported_white_ink",
        severity: "error",
        rowId: item.rowId,
        field: "requiresWhiteInk",
        message: `Sticker "${item.rowId}" requires white underbase ink, which vendor "${vendor.vendorName}" does not support.`,
      });
    }
    if (item.backPrintRequested && !vendor.specialtyInk?.backPrintSupported) {
      issues.push({
        code: "unsupported_back_print",
        severity: "error",
        rowId: item.rowId,
        field: "backPrintRequested",
        message: `Sticker "${item.rowId}" requests liner/back-side printing, which vendor "${vendor.vendorName}" does not support.`,
      });
    }
  }

  const partitioned = partitionStickerDeliveryGroups({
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
    return {
      ok: false,
      matchedOption,
      issues,
      checkedGroups: 0,
      checkedDesigns: allDesignKeys.size,
      checkedStickers,
    };
  }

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

    if (matchedOption) {
      const designCounts = new Map<string, number>();
      let groupTotal = 0;
      let validQty = true;
      for (const item of group.items) {
        if (!Number.isInteger(item.quantity) || item.quantity < 1) {
          validQty = false;
          continue;
        }
        groupTotal += item.quantity;
        const dKey = stickerDesignKey(item);
        designCounts.set(dKey, (designCounts.get(dKey) ?? 0) + item.quantity);
      }

      if (validQty) {
        if (designCounts.size > 1 && !matchedOption.supportsMultiDesignBatch) {
          issues.push({
            code: "unsupported_multi_design_batch",
            severity: "error",
            deliveryGroupId: group.deliveryGroupId,
            field: "items",
            message: `Delivery group "${group.deliveryGroupId}" contains ${designCounts.size} distinct designs/personalizations, but SKU "${matchedOption.sku}" only supports single-design batches.`,
          });
        }

        if (groupTotal < matchedOption.minStickersPerOrder) {
          issues.push({
            code: "below_minimum_order_quantity",
            severity: "error",
            deliveryGroupId: group.deliveryGroupId,
            field: "quantity",
            message: `Delivery group "${group.deliveryGroupId}" requests ${groupTotal} sticker(s), below vendor minimum of ${matchedOption.minStickersPerOrder} sticker(s) per order.`,
          });
        }

        if (matchedOption.maxStickersPerOrder !== null && groupTotal > matchedOption.maxStickersPerOrder) {
          issues.push({
            code: "exceeds_maximum_order_quantity",
            severity: "error",
            deliveryGroupId: group.deliveryGroupId,
            field: "quantity",
            message: `Delivery group "${group.deliveryGroupId}" requests ${groupTotal} sticker(s), exceeding vendor maximum of ${matchedOption.maxStickersPerOrder} sticker(s) per order.`,
          });
        }

        for (const [dKey, count] of designCounts.entries()) {
          if (count < matchedOption.minStickersPerDesign) {
            issues.push({
              code: "below_minimum_per_design_quantity",
              severity: "error",
              deliveryGroupId: group.deliveryGroupId,
              designKey: dKey,
              field: "quantity",
              message: `Design "${dKey}" in delivery group "${group.deliveryGroupId}" has ${count} sticker(s), below per-design minimum of ${matchedOption.minStickersPerDesign}.`,
            });
          }
        }
      }
    }
  }

  return {
    ok: issues.length === 0,
    matchedOption,
    issues,
    checkedGroups: partitioned.groups.length,
    checkedDesigns: allDesignKeys.size,
    checkedStickers,
  };
}

// ---- 4. Like-for-Like 6-Component Savings Comparator (Paper Tickets vs Stickers) ----

function validateQuoteRecord(
  quote: ComparableStickerVsPaperQuote,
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
  if (!Number.isInteger(quote.distinctDesignCount) || quote.distinctDesignCount < 1) {
    errs.push("Quote distinctDesignCount must be a positive integer.");
  }
  if (!quote.dimensionsIn || !isPosFinite(quote.dimensionsIn.widthIn) || !isPosFinite(quote.dimensionsIn.heightIn)) {
    errs.push("Quote physical dimensions must be positive finite numbers.");
  }
  if (!quote.materialDescription?.trim()) errs.push("Quote materialDescription is required.");
  if (!quote.deliveryFormat?.trim()) errs.push("Quote deliveryFormat is required.");
  if (!quote.deliveryService?.trim()) errs.push("Quote deliveryService is required.");
  if (!quote.destinationPostalCode?.trim()) errs.push("Quote destinationPostalCode is required.");
  if (!Number.isFinite(quote.quotedAtMs) || !Number.isFinite(quote.expiresAtMs) || quote.expiresAtMs <= quote.quotedAtMs) {
    errs.push("Quote timestamps are invalid (expiresAtMs must be > quotedAtMs).");
  }
  if (!quote.costs || typeof quote.costs !== "object") {
    errs.push("Quote costs breakdown is missing.");
  } else {
    const { printingMinor, setupAndFinishingMinor, packagingMinor, shippingMinor, taxesMinor, feesMinor } = quote.costs;
    if (
      !isNonNegInt(printingMinor) ||
      !isNonNegInt(setupAndFinishingMinor) ||
      !isNonNegInt(packagingMinor) ||
      !isNonNegInt(shippingMinor)
    ) {
      errs.push("Printing, setup/finishing, packaging, and shipping costs must be non-negative integer minor units.");
    }
    if (taxesMinor !== null && !isNonNegInt(taxesMinor)) {
      errs.push("Taxes must be a non-negative integer in minor units or null if unknown.");
    }
    if (feesMinor !== null && !isNonNegInt(feesMinor)) {
      errs.push("Fees must be a non-negative integer in minor units or null if unknown.");
    }
  }
  return errs;
}

function sumQuoteCosts(costs: StickerCostBreakdownMinor): { knownSubtotalMinor: number; completeTotalMinor: number | null } {
  const base = costs.printingMinor + costs.setupAndFinishingMinor + costs.packagingMinor + costs.shippingMinor;
  const knownSubtotalMinor = base + (costs.taxesMinor ?? 0) + (costs.feesMinor ?? 0);
  const completeTotalMinor = costs.taxesMinor !== null && costs.feesMinor !== null ? knownSubtotalMinor : null;
  return { knownSubtotalMinor, completeTotalMinor };
}

function dimensionsComparable(a: StickerDimensionsIn, b: StickerDimensionsIn): boolean {
  const tol = toUnits(DIMENSION_COMPARISON_TOLERANCE_IN);
  const aLong = Math.max(toUnits(a.widthIn), toUnits(a.heightIn));
  const aShort = Math.min(toUnits(a.widthIn), toUnits(a.heightIn));
  const bLong = Math.max(toUnits(b.widthIn), toUnits(b.heightIn));
  const bShort = Math.min(toUnits(b.widthIn), toUnits(b.heightIn));
  return Math.abs(aLong - bLong) <= tol && Math.abs(aShort - bShort) <= tol;
}

function formatMoneySimple(minor: number, currency: string): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  const major = (abs / 100).toFixed(2);
  return currency.toUpperCase() === "USD" ? `${sign}$${major}` : `${sign}${major} ${currency.toUpperCase()}`;
}

/**
 * Compares paper-ticket and adhesive-sticker quotes on a strict like-for-like basis across all 6 cost components
 * (printing, setup/finishing, packaging, shipping, taxes, fees) for the same ticket count, distinct design count,
 * comparable physical dimensions, destination, and delivery service.
 * - Discloses product differences (paper stock vs adhesive sticker) and all fair-comparison gaps.
 * - NEVER claims savings when quotes are missing, invalid, stale, mismatched, incomplete-cost, equal, or more expensive.
 */
export function comparePaperTicketVsStickerQuotes(input: {
  paperQuote: ComparableStickerVsPaperQuote | null | undefined;
  stickerQuote: ComparableStickerVsPaperQuote | null | undefined;
  nowMs?: number;
  expectedSelectionFingerprint?: string;
  maxQuoteAgeMs?: number;
}): StickerSavingsComparison {
  const nowMs = input.nowMs ?? Date.now();
  const baseEmpty = (
    status: StickerSavingsStatus,
    message: string,
    extra: Partial<StickerSavingsComparison> = {},
  ): StickerSavingsComparison => ({
    status,
    hasVerifiedSaving: false,
    currency: null,
    ticketCount: null,
    distinctDesignCount: null,
    quotedSheetCount: null,
    quotedRollCount: null,
    paperTotalMinor: null,
    stickerTotalMinor: null,
    paperKnownSubtotalMinor: null,
    stickerKnownSubtotalMinor: null,
    paperPerTicketMinor: null,
    stickerPerStickerMinor: null,
    deltaMinor: null,
    savingsMinor: 0,
    savingsPerStickerMinor: 0,
    savingsPercent: 0,
    displaySavingBadge: null,
    comparisonGaps: [],
    expiresAtMs: null,
    selectionFingerprint: input.expectedSelectionFingerprint ?? null,
    productDifferenceNote: STICKER_PRODUCT_DISCLOSURE,
    message,
    ...extra,
  });

  if (!input.paperQuote || !input.stickerQuote) {
    return baseEmpty(
      "missing_quote",
      "Both a current paper-ticket quote and a ticket-sticker quote are required before claiming any saving.",
    );
  }

  const paper = input.paperQuote;
  const sticker = input.stickerQuote;

  const invalidErrors = [
    ...validateQuoteRecord(paper, "paper_tickets"),
    ...validateQuoteRecord(sticker, "ticket_stickers"),
  ];
  if (invalidErrors.length > 0) {
    return baseEmpty("invalid_quote", `Quote comparison rejected: ${invalidErrors.join(" ")}`);
  }

  const paperSums = sumQuoteCosts(paper.costs);
  const stickerSums = sumQuoteCosts(sticker.costs);
  const maxAgeMs =
    input.maxQuoteAgeMs !== undefined && Number.isFinite(input.maxQuoteAgeMs) && input.maxQuoteAgeMs >= 0
      ? input.maxQuoteAgeMs
      : null;
  const maxAgeExpiry =
    maxAgeMs !== null ? Math.min(paper.quotedAtMs + maxAgeMs, sticker.quotedAtMs + maxAgeMs) : Number.POSITIVE_INFINITY;
  const sharedExpiry = Math.min(paper.expiresAtMs, sticker.expiresAtMs, maxAgeExpiry);
  const quotedSheetCount = sticker.sheetCount ?? null;
  const quotedRollCount = sticker.rollCount ?? null;
  const productDifferenceNote = `Compares ${paper.materialDescription} (${paper.deliveryFormat}) vs adhesive ${sticker.materialDescription} (${sticker.deliveryFormat}). ${STICKER_PRODUCT_DISCLOSURE}`;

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
      message: `Ticket count differs (${paper.ticketCount} paper tickets vs ${sticker.ticketCount} stickers).`,
    });
  }
  if (paper.distinctDesignCount !== sticker.distinctDesignCount) {
    gaps.push({
      code: "design_count_mismatch",
      blocksSavingClaim: true,
      message: `Distinct artwork/personalization design counts differ (${paper.distinctDesignCount} paper vs ${sticker.distinctDesignCount} sticker).`,
    });
  }
  if (!dimensionsComparable(paper.dimensionsIn, sticker.dimensionsIn)) {
    gaps.push({
      code: "dimensions_mismatch",
      blocksSavingClaim: true,
      message: `Dimensions are not comparable (${paper.dimensionsIn.widthIn} × ${paper.dimensionsIn.heightIn} in paper vs ${sticker.dimensionsIn.widthIn} × ${sticker.dimensionsIn.heightIn} in sticker).`,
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
      message: "Destination postal codes differ, preventing a like-for-like delivered cost comparison.",
    });
  }
  if (normalizeToken(paper.deliveryService) !== normalizeToken(sticker.deliveryService)) {
    gaps.push({
      code: "delivery_service_mismatch",
      blocksSavingClaim: true,
      message: `Delivery service differs ("${paper.deliveryService}" vs "${sticker.deliveryService}").`,
    });
  }

  const expectedFp = input.expectedSelectionFingerprint;
  if (expectedFp) {
    if (paper.selectionFingerprint !== expectedFp || sticker.selectionFingerprint !== expectedFp) {
      gaps.push({
        code: "selection_fingerprint_mismatch",
        blocksSavingClaim: true,
        message: "Order quantity, design count, sticker format, or destination changed since these quotes were generated. Refresh both quotes.",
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
    paper.currency.trim().toUpperCase() === sticker.currency.trim().toUpperCase() ? paper.currency.trim().toUpperCase() : null;
  const ticketCount = paper.ticketCount === sticker.ticketCount ? paper.ticketCount : null;
  const distinctDesignCount =
    paper.distinctDesignCount === sticker.distinctDesignCount ? paper.distinctDesignCount : null;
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
      distinctDesignCount,
      quotedSheetCount,
      quotedRollCount,
      paperKnownSubtotalMinor: paperSums.knownSubtotalMinor,
      stickerKnownSubtotalMinor: stickerSums.knownSubtotalMinor,
      comparisonGaps: gaps,
      expiresAtMs: sharedExpiry,
      selectionFingerprint: boundFp,
      productDifferenceNote,
    });
  }

  if (hasMismatchGaps) {
    return baseEmpty(
      "mismatched_comparison",
      "Quotes are not like-for-like (quantity, design count, dimensions, destination, or delivery service differ); no saving can be claimed.",
      {
        currency,
        ticketCount,
        distinctDesignCount,
        quotedSheetCount,
        quotedRollCount,
        paperKnownSubtotalMinor: paperSums.knownSubtotalMinor,
        stickerKnownSubtotalMinor: stickerSums.knownSubtotalMinor,
        comparisonGaps: gaps,
        expiresAtMs: sharedExpiry,
        selectionFingerprint: boundFp,
        productDifferenceNote,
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
        distinctDesignCount,
        quotedSheetCount,
        quotedRollCount,
        paperKnownSubtotalMinor: paperSums.knownSubtotalMinor,
        stickerKnownSubtotalMinor: stickerSums.knownSubtotalMinor,
        comparisonGaps: gaps,
        expiresAtMs: sharedExpiry,
        selectionFingerprint: boundFp,
        productDifferenceNote,
      },
    );
  }

  const paperTotalMinor = paperSums.completeTotalMinor;
  const stickerTotalMinor = stickerSums.completeTotalMinor;
  const paperPerTicketMinor = Math.round((paperTotalMinor / paper.ticketCount) * 100) / 100;
  const stickerPerStickerMinor = Math.round((stickerTotalMinor / sticker.ticketCount) * 100) / 100;
  const deltaMinor = paperTotalMinor - stickerTotalMinor;

  if (deltaMinor <= 0) {
    return baseEmpty(
      "no_saving",
      deltaMinor === 0
        ? "Ticket stickers cost the same as comparable paper tickets; no saving applies."
        : `Ticket stickers cost ${formatMoneySimple(Math.abs(deltaMinor), currency ?? "USD")} more than comparable paper tickets; no saving applies.`,
      {
        currency,
        ticketCount,
        distinctDesignCount,
        quotedSheetCount,
        quotedRollCount,
        paperTotalMinor,
        stickerTotalMinor,
        paperKnownSubtotalMinor: paperTotalMinor,
        stickerKnownSubtotalMinor: stickerTotalMinor,
        paperPerTicketMinor,
        stickerPerStickerMinor,
        deltaMinor,
        comparisonGaps: gaps,
        expiresAtMs: sharedExpiry,
        selectionFingerprint: boundFp,
        productDifferenceNote,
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
    distinctDesignCount: sticker.distinctDesignCount,
    quotedSheetCount,
    quotedRollCount,
    paperTotalMinor,
    stickerTotalMinor,
    paperKnownSubtotalMinor: paperTotalMinor,
    stickerKnownSubtotalMinor: stickerTotalMinor,
    paperPerTicketMinor,
    stickerPerStickerMinor,
    deltaMinor,
    savingsMinor: deltaMinor,
    savingsPerStickerMinor,
    savingsPercent,
    displaySavingBadge: `Save ${formatMoneySimple(deltaMinor, curr)} (${savingsPercent}%) vs paper tickets — adhesive stickers`,
    comparisonGaps: gaps,
    expiresAtMs: sharedExpiry,
    selectionFingerprint: boundFp,
    productDifferenceNote,
    message: `Verified like-for-like saving of ${formatMoneySimple(deltaMinor, curr)} (${savingsPercent}%) across ${sticker.ticketCount} stickers (${sticker.distinctDesignCount} design${sticker.distinctDesignCount === 1 ? "" : "s"}), including setup, printing, finishing, packaging, shipping, taxes, and fees.`,
  };
}

// ---- 5. End-to-End Fail-Closed Fulfillment Submission Gate & PII-Safe Logging ----

/**
 * Prepares a deterministic, idempotent ticket-sticker fulfillment submission payload.
 * Fails closed unless:
 * - orderId is non-empty,
 * - vendor verification & verified lower-cost comparison pass evaluateTicketStickerAvailability(),
 * - print/cut-line/format/minimums preflight passes runTicketStickerPreflight(),
 * - container planning passes planTicketStickerOrder() and verifyStickerBatchIntegrity(), AND
 * - the verified quote's selectionFingerprint, ticketCount, and distinctDesignCount strictly match the current plan.
 */
export function prepareTicketStickerFulfillmentSubmission(input: {
  orderId: string;
  supportStatus?: TicketStickerVendorStatus;
  vendor: TicketStickerVendorSpec | null | undefined;
  selection: StickerOptionSelection;
  items: readonly TicketStickerItem[];
  deliveryMode: DeliveryMode;
  sharedAddress?: ShippingAddress;
  savingsComparison: StickerSavingsComparison | null | undefined;
  nowMs?: number;
}): TicketStickerSubmissionGateResult {
  const orderId = input.orderId?.trim();
  if (!orderId) {
    return {
      ok: false,
      stage: "order_id",
      message: "A non-empty orderId is required for deterministic sticker fulfillment mapping.",
    };
  }

  const availability = evaluateTicketStickerAvailability({
    supportStatus: input.supportStatus,
    vendor: input.vendor,
    savingsComparison: input.savingsComparison,
    nowMs: input.nowMs,
  });
  if (!availability.enabled || !input.vendor) {
    return {
      ok: false,
      stage: "availability",
      message: availability.enabled ? "Vendor specification missing." : availability.message,
      availability,
    };
  }

  const preflight = runTicketStickerPreflight({
    vendor: input.vendor,
    selection: input.selection,
    items: input.items,
    deliveryMode: input.deliveryMode,
    sharedAddress: input.sharedAddress,
  });
  if (!preflight.ok || !preflight.matchedOption) {
    return {
      ok: false,
      stage: "preflight",
      message: `Sticker preflight failed (${preflight.issues.length} issue${preflight.issues.length === 1 ? "" : "s"}): ${preflight.issues[0]?.message ?? "invalid spec"}`,
      availability,
      preflight,
    };
  }

  const plan = planTicketStickerOrder({
    orderId,
    vendor: input.vendor,
    selection: input.selection,
    items: input.items,
    deliveryMode: input.deliveryMode,
    sharedAddress: input.sharedAddress,
  });
  const integrity = verifyStickerBatchIntegrity(plan, input.items);
  if (!plan.ok || !integrity.ok || !plan.optionId || !plan.sku) {
    return {
      ok: false,
      stage: "planning",
      message: `Sticker batch planning failed: ${(plan.errors[0] ?? integrity.errors[0]) || "unknown planning error"}`,
      availability,
      preflight,
      plan,
    };
  }

  const sheetCountMismatch =
    preflight.matchedOption.format === "kiss_cut_sheet" &&
    input.savingsComparison?.quotedSheetCount !== plan.sheetCount;
  const rollCountMismatch =
    preflight.matchedOption.format === "roll" &&
    input.savingsComparison?.quotedRollCount !== plan.rollCount;

  if (
    !input.savingsComparison?.selectionFingerprint ||
    input.savingsComparison.selectionFingerprint !== plan.selectionFingerprint ||
    input.savingsComparison.ticketCount !== plan.totalStickers ||
    input.savingsComparison.distinctDesignCount !== plan.distinctDesignCount ||
    sheetCountMismatch ||
    rollCountMismatch
  ) {
    return {
      ok: false,
      stage: "quote_binding",
      message:
        "Quote comparison is unbound or does not match current sticker format, container count (sheets/rolls), quantity, design count, or destination. Refresh quotes and re-approve before supplier submission.",
      availability,
      preflight,
      plan,
    };
  }

  const request: TicketStickerFulfillmentRequest = {
    specVersion: TICKET_STICKERS_SPEC_VERSION,
    productKind: "ticket_sticker",
    disclosure: STICKER_PRODUCT_DISCLOSURE,
    orderId,
    vendorId: input.vendor.vendorId,
    optionId: plan.optionId,
    sku: plan.sku,
    format: preflight.matchedOption.format,
    sizeIn: preflight.matchedOption.sizeIn,
    material: preflight.matchedOption.material,
    adhesive: preflight.matchedOption.adhesive,
    finish: preflight.matchedOption.finish,
    unwindDirection: preflight.matchedOption.format === "roll" ? (input.selection.unwindDirection ?? null) : null,
    deliveryMode: input.deliveryMode,
    idempotencyKey: plan.orderIdempotencyKey,
    selectionFingerprint: plan.selectionFingerprint,
    totalStickers: plan.totalStickers,
    distinctDesignCount: plan.distinctDesignCount,
    sheetCount: plan.sheetCount,
    rollCount: plan.rollCount,
    individualPackCount: plan.individualPackCount,
    unusedContainerSlots: plan.unusedContainerSlots,
    containerToOrderMap: plan.containerToOrderMap,
    groups: plan.groups.map((g) => ({
      deliveryGroupId: g.deliveryGroupId,
      groupIdempotencyKey: g.groupIdempotencyKey,
      destination: g.destination,
      country: g.country,
      totalStickers: g.totalStickers,
      distinctDesignCount: g.distinctDesignCount,
      sheetCount: g.sheetCount,
      rollCount: g.rollCount,
      individualPackCount: g.individualPackCount,
      unusedContainerSlots: g.unusedContainerSlots,
      containerIds: g.containers.map((c) => c.containerId),
    })),
  };

  return { ok: true, request, plan, preflight, availability };
}

/** PII-safe summary for logs, telemetry, and test evidence: strips attendee names, street addresses, and postal codes. */
export function sanitizeTicketStickerPlanForLog(plan: TicketStickerOrderPlan): Record<string, unknown> {
  return {
    ok: plan.ok,
    deliveryMode: plan.deliveryMode,
    vendorId: plan.vendorId,
    vendorStatus: plan.vendorStatus,
    optionId: plan.optionId,
    format: plan.selection.format,
    material: plan.selection.material,
    adhesive: plan.selection.adhesive,
    finish: plan.selection.finish,
    totalStickers: plan.totalStickers,
    distinctDesignCount: plan.distinctDesignCount,
    sheetCount: plan.sheetCount,
    rollCount: plan.rollCount,
    individualPackCount: plan.individualPackCount,
    unusedContainerSlots: plan.unusedContainerSlots,
    orderIdempotencyKey: plan.orderIdempotencyKey,
    groups: plan.groups.map((g) => ({
      deliveryGroupId: g.deliveryGroupId,
      country: g.country,
      totalStickers: g.totalStickers,
      distinctDesignCount: g.distinctDesignCount,
      sheetCount: g.sheetCount,
      rollCount: g.rollCount,
      individualPackCount: g.individualPackCount,
      unusedContainerSlots: g.unusedContainerSlots,
      meetsMinOrder: g.meetsMinOrder,
      meetsAllPerDesignMinimums: g.meetsAllPerDesignMinimums,
      containerIds: g.containers.map((c) => c.containerId),
    })),
  };
}
