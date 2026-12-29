// Pure organizer bulk-order, roster delivery, address validation, and mock per-shipment quote helpers.
// Safe on both browser and server (no "use client", no DOM/storage APIs, never imports live fulfillment SDKs).
import type { Finish, Material } from "@/customer/studio/types";
import { SHIPPING_ESTIMATE_MINOR, unitPriceMinor } from "./prices";

export type DeliveryMode = "shared" | "participant";

export const SUPPORTED_SHIPPING_COUNTRIES = ["US", "CA", "GB", "DE", "FR", "NL", "AU"] as const;
export type SupportedCountry = (typeof SUPPORTED_SHIPPING_COUNTRIES)[number];

export const MAX_PARCEL_UNITS = 50;
export const MAX_PARTICIPANT_QUANTITY = 50;
export const MAX_BULK_TICKETS = 200;

export interface ShippingAddress {
  recipient?: string;
  line1: string;
  line2?: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
}

export const SANDBOX_SHARED_ADDRESS: ShippingAddress = {
  recipient: "Organizer Desk",
  line1: "100 Market St",
  city: "San Francisco",
  region: "CA",
  postalCode: "94105",
  country: "US",
};

export interface RosterParticipant {
  rowId: string;
  name: string;
  seat?: string;
  extra?: string;
  quantity: number;
  included: boolean;
  /** Whether the organizer explicitly chose inclusion for this row. */
  inclusionOverride?: boolean;
  address: ShippingAddress;
}

export interface BulkColumnMap {
  name: number;
  seat: number;
  extra: number;
  quantity: number;
  recipient: number;
  line1: number;
  line2: number;
  city: number;
  region: number;
  postalCode: number;
  country: number;
}

export type AddressFailureReason = "missing_fields" | "unsupported_destination" | "invalid_postal" | "invalid_field";

export type AddressValidationResult =
  | { ok: true; normalized: ShippingAddress; country: SupportedCountry }
  | { ok: false; reason: AddressFailureReason; fields: string[]; message: string };

export interface RowValidationError {
  rowId: string;
  name: string;
  reason: AddressFailureReason | "invalid_name" | "invalid_quantity";
  fields: string[];
  message: string;
}

export interface BulkShipmentQuote {
  shipmentId: string;
  participantRowIds: string[];
  participantNames: string[];
  recipientLabel: string;
  destination: ShippingAddress;
  ticketCount: number;
  parcelCount: number;
  parcelBreakdown: number[];
  productionMinor: number;
  shippingMinor: number;
  totalMinor: number;
  estimateLabel: string;
}

export interface BulkOrderQuote {
  valid: boolean;
  deliveryMode: DeliveryMode;
  includedCount: number;
  excludedCount: number;
  totalTickets: number;
  productionMinor: number;
  shippingMinor: number;
  totalMinor: number;
  taxesNote: string;
  sharedAddressError: AddressValidationResult | null;
  rowErrors: RowValidationError[];
  batchError: string | null;
  shipments: BulkShipmentQuote[];
}

export interface OrderShipment {
  shipmentId: string;
  participantRowIds: string[];
  recipientLabel: string;
  destination: ShippingAddress;
  ticketCount: number;
  parcelCount: number;
  productionMinor: number;
  shippingMinor: number;
  totalMinor: number;
  estimateLabel: string;
  status: "queued" | "sent" | "failed" | "sandbox_mock";
  mockTrackingCode?: string;
  lastError?: string;
}

export interface BulkOrderSummary {
  deliveryMode: DeliveryMode;
  totalParticipants: number;
  excludedParticipants: number;
  totalTickets: number;
  productionMinor: number;
  shippingMinor: number;
  totalMinor: number;
  shipments: OrderShipment[];
}

const COUNTRY_ALIASES: Record<string, SupportedCountry> = {
  US: "US",
  USA: "US",
  "UNITED STATES": "US",
  CA: "CA",
  CAN: "CA",
  CANADA: "CA",
  GB: "GB",
  GBR: "GB",
  UK: "GB",
  "UNITED KINGDOM": "GB",
  DE: "DE",
  DEU: "DE",
  GERMANY: "DE",
  FR: "FR",
  FRA: "FR",
  FRANCE: "FR",
  NL: "NL",
  NLD: "NL",
  NETHERLANDS: "NL",
  AU: "AU",
  AUS: "AU",
  AUSTRALIA: "AU",
};

const POSTAL_PATTERNS: Record<SupportedCountry, RegExp> = {
  US: /^\d{5}(?:-\d{4})?$/,
  CA: /^[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d$/,
  GB: /^[A-Za-z]{1,2}\d[A-Za-z\d]?\s?\d[A-Za-z]{2}$/,
  DE: /^\d{5}$/,
  FR: /^\d{5}$/,
  NL: /^\d{4}\s?[A-Za-z]{2}$/,
  AU: /^\d{4}$/,
};

const REGION_REQUIRED = new Set<SupportedCountry>(["US", "CA", "AU"]);

const COUNTRY_SHIPPING_BASE_MINOR: Record<SupportedCountry, number> = {
  US: SHIPPING_ESTIMATE_MINOR,
  CA: 1100,
  GB: 1400,
  DE: 1400,
  FR: 1400,
  NL: 1400,
  AU: 1600,
};

const COUNTRY_ESTIMATE_LABEL: Record<SupportedCountry, string> = {
  US: "5–7 business days (mock estimate)",
  CA: "7–10 business days (mock estimate)",
  GB: "8–12 business days (mock estimate)",
  DE: "8–12 business days (mock estimate)",
  FR: "8–12 business days (mock estimate)",
  NL: "8–12 business days (mock estimate)",
  AU: "10–14 business days (mock estimate)",
};

const hasControlChars = (s: string) => /[\u0000-\u001f\u007f]/.test(s);

export function emptyShippingAddress(): ShippingAddress {
  return { recipient: "", line1: "", line2: "", city: "", region: "", postalCode: "", country: "US" };
}

export function normalizeCountryCode(raw: string | undefined): SupportedCountry | null {
  const clean = (raw ?? "").trim().toUpperCase().replace(/\./g, "");
  return COUNTRY_ALIASES[clean] ?? null;
}

export function validateShippingAddress(addr: Partial<ShippingAddress> | null | undefined): AddressValidationResult {
  if (!addr || typeof addr !== "object") {
    return {
      ok: false,
      reason: "missing_fields",
      fields: ["line1", "city", "postalCode", "country"],
      message: "Enter a street address, city, postal code, and supported country.",
    };
  }
  const clean = (v: unknown, max: number) => (typeof v === "string" ? v.trim() : "").slice(0, max + 1);
  const recipient = clean(addr.recipient, 120);
  const line1 = clean(addr.line1, 120);
  const line2 = clean(addr.line2, 120);
  const city = clean(addr.city, 80);
  const region = clean(addr.region, 40);
  const postalCode = clean(addr.postalCode, 20);
  const rawCountry = clean(addr.country, 60);

  for (const [key, val, max] of [
    ["recipient", recipient, 120],
    ["line1", line1, 120],
    ["line2", line2, 120],
    ["city", city, 80],
    ["region", region, 40],
    ["postalCode", postalCode, 20],
  ] as const) {
    if (val.length > max || hasControlChars(val)) {
      return { ok: false, reason: "invalid_field", fields: [key], message: `Check the ${key} field formatting.` };
    }
  }

  const missing: string[] = [];
  if (!line1 || line1.length < 3) missing.push("line1");
  if (!city || city.length < 2) missing.push("city");
  if (!postalCode) missing.push("postalCode");
  if (!rawCountry) missing.push("country");

  const country = normalizeCountryCode(rawCountry);
  if (rawCountry && !country) {
    return {
      ok: false,
      reason: "unsupported_destination",
      fields: ["country"],
      message: `Destination "${rawCountry}" isn't supported yet. Supported countries: ${SUPPORTED_SHIPPING_COUNTRIES.join(", ")}.`,
    };
  }
  if (country && REGION_REQUIRED.has(country) && !region) {
    missing.push("region");
  }
  if (missing.length > 0 || !country) {
    return {
      ok: false,
      reason: "missing_fields",
      fields: missing.length ? missing : ["country"],
      message: `Missing required address details: ${(missing.length ? missing : ["country"]).join(", ")}.`,
    };
  }
  if (!POSTAL_PATTERNS[country].test(postalCode)) {
    return {
      ok: false,
      reason: "invalid_postal",
      fields: ["postalCode"],
      message: `Postal code "${postalCode}" doesn't match ${country} formatting.`,
    };
  }
  return {
    ok: true,
    country,
    normalized: {
      ...(recipient ? { recipient } : {}),
      line1,
      ...(line2 ? { line2 } : {}),
      city,
      region: country === "US" || country === "CA" || country === "AU" ? region.toUpperCase() : region,
      postalCode: postalCode.toUpperCase(),
      country,
    },
  };
}

export function splitParcels(ticketCount: number, maxPerParcel = MAX_PARCEL_UNITS): number[] {
  if (!Number.isInteger(ticketCount) || ticketCount <= 0) return [];
  const cap = Math.max(1, maxPerParcel);
  const parcels: number[] = [];
  let remaining = ticketCount;
  while (remaining > 0) {
    const chunk = Math.min(cap, remaining);
    parcels.push(chunk);
    remaining -= chunk;
  }
  return parcels;
}

export function quoteBulkShipmentShipping(material: Material, country: SupportedCountry, parcelCount: number): number {
  if (material === "digital") return 0;
  if (!Number.isInteger(parcelCount) || parcelCount <= 0) return 0;
  return COUNTRY_SHIPPING_BASE_MINOR[country] * parcelCount;
}

export function estimateLabelFor(material: Material, country: SupportedCountry): string {
  return material === "digital" ? "Instant digital delivery" : COUNTRY_ESTIMATE_LABEL[country];
}

const colIndex = (norm: string[], keys: string[]) => norm.findIndex((h) => keys.includes(h));

export function autoMatchBulkColumns(headers: string[]): BulkColumnMap {
  const norm = headers.map((h) => h.toLowerCase().trim());
  const name = Math.max(0, colIndex(norm, ["name", "full_name", "fullname", "full name", "attendee", "guest"]));
  const seat = colIndex(norm, ["seat", "bib", "seat_number", "table", "badge"]);
  const quantity = colIndex(norm, ["quantity", "qty", "tickets", "count"]);
  const recipient = colIndex(norm, ["recipient", "ship_to", "attn"]);
  const line1 = colIndex(norm, ["address_line1", "address1", "address", "street", "line1", "shipping_address"]);
  const line2 = colIndex(norm, ["address_line2", "address2", "apt", "suite", "line2"]);
  const city = colIndex(norm, ["city", "town"]);
  const region = colIndex(norm, ["state", "region", "province", "county"]);
  const postalCode = colIndex(norm, ["postal_code", "postal", "zip", "zipcode", "postcode"]);
  const country = colIndex(norm, ["country", "country_code", "nation"]);
  const used = new Set([name, seat, quantity, recipient, line1, line2, city, region, postalCode, country].filter((x) => x >= 0));
  const extra = norm.findIndex((_, i) => !used.has(i));
  return { name, seat, extra, quantity, recipient, line1, line2, city, region, postalCode, country };
}

export function extractRosterParticipants(rows: string[][], map: BulkColumnMap): RosterParticipant[] {
  const read = (r: string[], idx: number) => (idx >= 0 ? (r[idx] ?? "").trim() : "");
  return rows.map((r, index) => {
    const rawQty = read(r, map.quantity);
    const parsedQty = rawQty === "" ? 1 : Number(rawQty);
    const quantity = Number.isFinite(parsedQty) ? parsedQty : 0;
    const name = read(r, map.name);
    return {
      rowId: `row_${index + 1}`,
      name,
      seat: read(r, map.seat) || undefined,
      extra: read(r, map.extra) || undefined,
      quantity,
      included: name.length > 0,
      address: {
        recipient: read(r, map.recipient) || undefined,
        line1: read(r, map.line1),
        line2: read(r, map.line2) || undefined,
        city: read(r, map.city),
        region: read(r, map.region),
        postalCode: read(r, map.postalCode),
        country: read(r, map.country),
      },
    };
  });
}

export function initialRosterMapping(headers: string[], rows: string[][]) {
  const bulkMap = autoMatchBulkColumns(headers);
  const { name, seat, extra } = bulkMap;
  return { map: { name, seat, extra }, bulkMap, participants: extractRosterParticipants(rows, bulkMap) };
}

export function remapRosterParticipants(
  participants: RosterParticipant[], rows: string[][], previous: Pick<BulkColumnMap, "name" | "seat" | "extra">, next: BulkColumnMap,
): RosterParticipant[] {
  const extracted = extractRosterParticipants(rows, next);
  return participants.map((p, i) => ({
    ...p,
    ...(next.name !== previous.name ? { name: extracted[i].name, included: p.inclusionOverride ?? extracted[i].included } : {}),
    ...(next.seat !== previous.seat ? { seat: extracted[i].seat } : {}),
    ...(next.extra !== previous.extra ? { extra: extracted[i].extra } : {}),
  }));
}

export function patchRosterParticipant(participant: RosterParticipant, patch: Partial<RosterParticipant>): RosterParticipant {
  return { ...participant, ...patch, ...(patch.included !== undefined ? { inclusionOverride: patch.included } : {}) };
}

export function buildBulkOrderQuote(input: {
  participants: RosterParticipant[];
  deliveryMode: DeliveryMode;
  sharedAddress: ShippingAddress;
  material: Material;
  finish: Finish;
}): BulkOrderQuote {
  const { participants, deliveryMode, sharedAddress, material, finish } = input;
  const physical = material !== "digital";
  const unitMinor = unitPriceMinor(material, finish);

  const included = participants.filter((p) => p.included);
  const excludedCount = participants.length - included.length;
  const rowErrors: RowValidationError[] = [];

  let sharedAddressError: AddressValidationResult | null = null;
  let validShared: { normalized: ShippingAddress; country: SupportedCountry } | null = null;

  if (physical && deliveryMode === "shared") {
    const res = validateShippingAddress(sharedAddress);
    if (!res.ok) sharedAddressError = res;
    else validShared = { normalized: res.normalized, country: res.country };
  }

  let totalTickets = 0;
  const validParticipants: { participant: RosterParticipant; address: ShippingAddress; country: SupportedCountry }[] = [];

  for (const p of included) {
    let rowInvalid = false;
    if (!p.name.trim()) {
      rowErrors.push({
        rowId: p.rowId,
        name: "(missing name)",
        reason: "invalid_name",
        fields: ["name"],
        message: "Participant name is required, or exclude this row.",
      });
      rowInvalid = true;
    }
    if (!Number.isInteger(p.quantity) || p.quantity < 1 || p.quantity > MAX_PARTICIPANT_QUANTITY) {
      rowErrors.push({
        rowId: p.rowId,
        name: p.name.trim(),
        reason: "invalid_quantity",
        fields: ["quantity"],
        message: `Quantity must be a whole number between 1 and ${MAX_PARTICIPANT_QUANTITY}.`,
      });
      rowInvalid = true;
    }
    if (rowInvalid) {
      continue;
    }
    totalTickets += p.quantity;

    if (physical && deliveryMode === "participant") {
      const addrCheck = validateShippingAddress({
        ...p.address,
        recipient: p.address.recipient?.trim() || p.name.trim(),
      });
      if (!addrCheck.ok) {
        rowErrors.push({
          rowId: p.rowId,
          name: p.name.trim(),
          reason: addrCheck.reason,
          fields: addrCheck.fields,
          message: addrCheck.message,
        });
        continue;
      }
      validParticipants.push({ participant: p, address: addrCheck.normalized, country: addrCheck.country });
    } else {
      const fallbackCountry: SupportedCountry = validShared?.country ?? "US";
      const fallbackAddress: ShippingAddress = validShared?.normalized ?? {
        ...sharedAddress,
        country: normalizeCountryCode(sharedAddress.country) ?? "US",
      };
      validParticipants.push({ participant: p, address: fallbackAddress, country: fallbackCountry });
    }
  }

  let batchError: string | null = null;
  if (included.length === 0) {
    batchError = "Include at least one participant row before placing a bulk order.";
  } else if (totalTickets > MAX_BULK_TICKETS) {
    batchError = `Batch exceeds the ${MAX_BULK_TICKETS}-ticket sandbox limit (${totalTickets} requested). Exclude rows or reduce quantities.`;
  }

  const shipments: BulkShipmentQuote[] = [];
  if (included.length > 0 && rowErrors.length === 0 && !sharedAddressError && !batchError) {
    if (deliveryMode === "shared" || !physical) {
      const dest = validShared?.normalized ?? { recipient: "Shared batch", line1: "Digital delivery", city: "Online", region: "", postalCode: "00000", country: "US" };
      const country: SupportedCountry = validShared?.country ?? "US";
      const parcelBreakdown = physical ? splitParcels(totalTickets) : [totalTickets];
      const parcelCount = physical ? parcelBreakdown.length : 0;
      const productionMinor = unitMinor * totalTickets;
      const shippingMinor = quoteBulkShipmentShipping(material, country, parcelCount);
      shipments.push({
        shipmentId: "shp_shared_1",
        participantRowIds: validParticipants.map((v) => v.participant.rowId),
        participantNames: validParticipants.map((v) => v.participant.name.trim()),
        recipientLabel: dest.recipient || `${validParticipants.length} participants`,
        destination: dest,
        ticketCount: totalTickets,
        parcelCount,
        parcelBreakdown,
        productionMinor,
        shippingMinor,
        totalMinor: productionMinor + shippingMinor,
        estimateLabel: estimateLabelFor(material, country),
      });
    } else {
      for (let i = 0; i < validParticipants.length; i++) {
        const { participant, address, country } = validParticipants[i];
        const parcelBreakdown = splitParcels(participant.quantity);
        const parcelCount = parcelBreakdown.length;
        const productionMinor = unitMinor * participant.quantity;
        const shippingMinor = quoteBulkShipmentShipping(material, country, parcelCount);
        shipments.push({
          shipmentId: `shp_${i + 1}_${participant.rowId}`,
          participantRowIds: [participant.rowId],
          participantNames: [participant.name.trim()],
          recipientLabel: address.recipient || participant.name.trim(),
          destination: address,
          ticketCount: participant.quantity,
          parcelCount,
          parcelBreakdown,
          productionMinor,
          shippingMinor,
          totalMinor: productionMinor + shippingMinor,
          estimateLabel: estimateLabelFor(material, country),
        });
      }
    }
  }

  const productionMinor = shipments.reduce((sum, s) => sum + s.productionMinor, 0);
  const shippingMinor = shipments.reduce((sum, s) => sum + s.shippingMinor, 0);
  const totalMinor = productionMinor + shippingMinor;
  const valid =
    included.length > 0 &&
    rowErrors.length === 0 &&
    sharedAddressError === null &&
    batchError === null &&
    shipments.length > 0;

  return {
    valid,
    deliveryMode,
    includedCount: included.length,
    excludedCount,
    totalTickets,
    productionMinor,
    shippingMinor,
    totalMinor,
    taxesNote: physical ? "Taxes and duties unknown in sandbox mock" : "No shipping or duties for digital stubs",
    sharedAddressError,
    rowErrors,
    batchError,
    shipments,
  };
}

/** PII-safe projection for logs, analytics, or test artifacts: strips names, street lines, and postal codes. */
export function sanitizeBulkSummaryForLog(bulk: BulkOrderSummary): Record<string, unknown> {
  return {
    deliveryMode: bulk.deliveryMode,
    totalParticipants: bulk.totalParticipants,
    excludedParticipants: bulk.excludedParticipants,
    totalTickets: bulk.totalTickets,
    productionMinor: bulk.productionMinor,
    shippingMinor: bulk.shippingMinor,
    totalMinor: bulk.totalMinor,
    shipments: bulk.shipments.map((s) => ({
      shipmentId: s.shipmentId,
      country: s.destination.country,
      ticketCount: s.ticketCount,
      parcelCount: s.parcelCount,
      productionMinor: s.productionMinor,
      shippingMinor: s.shippingMinor,
      totalMinor: s.totalMinor,
      status: s.status,
    })),
  };
}
