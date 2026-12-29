"use client";
// Sandbox commerce for the hackathon build. Nothing here calls a payment, print or shipping API.
// A quote is not a purchase: quotes expire, and an "order" is a local sandbox record only.
import { EDITION_META } from "@/customer/studio/stub/editions";
import { currentVersion, formatMoney, type Finish, type Material, type Stub } from "@/customer/studio/types";
import {
  CAPABILITY_VERSION,
  TIER_SIZES,
  orderGate,
  quoteIdFor,
  resolveSelection,
  runtimeMode,
  sizeCapabilityStatus,
  sizeLabel,
  statusMark,
  variantFor,
  type PrintSize,
  type SelectionState,
  type VariantStatus,
} from "@/customer/pages/capabilities";
import { storageFailure } from "@/customer/flows/events";
import type { BulkOrderSummary, OrderShipment } from "./bulk-orders";

export { CAPABILITY_VERSION, type PrintSize, type VariantStatus, type BulkOrderSummary, type OrderShipment };

export const ORDERS_KEY = "ticketstub.orders.v1";
export const CART_KEY = "ticketstub.cart.v1";
/** Fired on window after every cart write in this tab (the storage event only reaches other tabs). */
export const CART_EVENT = "ticketstub:cart";
export const SANDBOX_LABEL = "Sandbox · no real charge";

/** "Name · what it measures", from the capability map ("Frame 8 × 10 in" for framed, "2 × 5.5 in trim" for a stub). */
export const SIZE_LABEL: Record<PrintSize, string> = {
  classic: sizeLabel("classic"),
  stamp: sizeLabel("stamp"),
  framed: sizeLabel("framed"),
  file: sizeLabel("file"),
};

/** Which sizes a material can be printed at. */
export function sizesFor(material: Material): PrintSize[] {
  return TIER_SIZES[material];
}

/** The size a stub prints at by default: a portrait edition is a 2 x 3 stamp, a landscape one a classic stub. */
export function defaultSize(stub: Stub, material: Material = stub.material): PrintSize {
  const sizes = sizesFor(material);
  const portrait = EDITION_META[currentVersion(stub).edition]?.orientation === "portrait";
  return portrait && sizes.includes("stamp") ? "stamp" : sizes[0];
}

/** Sandbox retail fixtures, not supplier quotes. */
import { FINISHES, SHIPPING_ESTIMATE_MINOR, materialPrice } from "./prices";
export { FINISHES, SHIPPING_ESTIMATE_MINOR, materialPrice };

/** What each finish costs on this material, as the swatches say it. Holo is never printed, so it has no print price. */
export function finishPrices(material: Material): Record<Finish, string> {
  const physical = material !== "digital";
  const word = (f: (typeof FINISHES)[number]) => (f.id === "holo" && physical ? "Screen only" : !physical || f.upchargeMinor === 0 ? "Included" : `+${formatMoney(f.upchargeMinor)}`);
  return Object.fromEntries(FINISHES.map((f) => [f.id, word(f)])) as Record<Finish, string>;
}

/** The printer's mark each finish wears on this material and size. */
export function finishMarks(material: Material, size: PrintSize): Partial<Record<Finish, "preview" | "blocked">> {
  const out: Partial<Record<Finish, "preview" | "blocked">> = {};
  for (const f of FINISHES) {
    const v = variantFor(material, size, f.id);
    const mark = v ? statusMark(v.status) : "blocked";
    if (mark) out[f.id] = mark;
  }
  return out;
}

/** The gate for a choice, in this runtime's mode. */
export function gateFor(material: Material, finish: Finish, size: PrintSize) {
  return orderGate(variantFor(material, size, finish), runtimeMode());
}

/** Effective gate for a stub carrying an optional researched/custom size: physical orders stay blocked/preview when physical SKU status is unknown. */
export function sizeOrderGate(stub: Stub, material: Material = stub.material, finish: Finish = stub.finish, size: PrintSize = defaultSize(stub, material)) {
  const baseGate = gateFor(material, finish, size);
  if (!baseGate.ok || !stub.personal.stubSize || material === "digital") return baseGate;
  const cap = sizeCapabilityStatus(stub.personal.stubSize);
  if (runtimeMode() === "live") {
    return { ok: false as const, reason: "preview-in-live" as const, message: cap.message };
  }
  return { ok: true as const, sandbox: true };
}

/** A stored cart line resolved through the current capability map. */
export function cartItemState(item: CartItem): SelectionState {
  return resolveSelection(item);
}

/** The order marks a set of cart lines needs in its legend: a line to choose again or a preview wears "preview", an unavailable one "blocked". */
export function cartMarks(items: CartItem[]): ("preview" | "blocked")[] {
  const marks = new Set<"preview" | "blocked">();
  for (const i of items) {
    const res = cartItemState(i);
    if (res.state === "choose-again") marks.add("blocked");
    else {
      const mark = statusMark(res.variant.status);
      if (mark) marks.add(mark);
    }
  }
  return [...marks];
}

export interface Quote {
  /** Stable for the same choice (capability version, material, finish, size, quantity), so every screen can name the quote it priced. Reference only: the platform's FulfillmentQuote is not wired in. */
  quoteId: string;
  /** The capability map this quote was priced under. A new version is a new quote. */
  capabilityVersion: string;
  /** The variant's status when quoted. A preview is a sandbox fixture, not a supplier quote. */
  variantStatus: VariantStatus;
  /** The confirmed supplier SKU. Null until one is confirmed. */
  sku: string | null;
  currency: "USD";
  material: Material;
  finish: Finish;
  size: PrintSize;
  itemMinor: number;
  finishMinor: number;
  shippingMinor: number; // estimated
  totalMinor: number;
  expiresAt: number; // quotes expire after 15 min; a quote is not an authorization
}

export function quote(material: Material, finish: Finish, size: PrintSize, qty = 1): Quote {
  const physical = material !== "digital";
  const itemMinor = materialPrice(material) * qty;
  const finishMinor = physical && finish !== "holo" ? (FINISHES.find((f) => f.id === finish)?.upchargeMinor ?? 0) * qty : 0;
  const shippingMinor = physical ? SHIPPING_ESTIMATE_MINOR : 0;
  const variant = variantFor(material, size, finish);
  const quoteId = quoteIdFor(material, finish, size, qty);
  return { quoteId, capabilityVersion: CAPABILITY_VERSION, variantStatus: variant?.status ?? "unavailable", sku: variant?.sku ?? null, currency: "USD", material, finish, size, itemMinor, finishMinor, shippingMinor, totalMinor: itemMinor + finishMinor + shippingMinor, expiresAt: Date.now() + 15 * 60_000 };
}

export type OrderHandoffChannel = "digital_delivery" | "physical_fulfillment";

export interface OrderHandoffSummary {
  channel: OrderHandoffChannel;
  provider: "sandbox" | "prodigi" | "direct_digital";
  summary: string;
  destinationRef?: string;
  destinationDigest?: string;
  authorizationId?: string;
  actionId?: string;
  orderRef?: string;
  authorizedAt?: string;
  expiresAt?: string;
}

export interface Order {
  id: string;
  mode: "sandbox";
  createdAt: string;
  stubIds: string[];
  lines: { title: string; material: Material; finish: Finish; size: PrintSize; totalMinor: number; /** The variant's status when ordered. Absent on receipts from before the capability map. */ variantStatus?: VariantStatus }[];
  /** The capability map the order was placed under. Absent on historical sandbox receipts, which are kept as they were. */
  capabilityVersion?: string;
  totalMinor: number;
  currency?: "USD"; // filled by addOrder
  quoteId?: string; // the quote the order was priced from, when there is one
  method: "apple-pay" | "google-pay" | "card" | "gift-print" | "organizer-print";
  email?: string;
  /** Explicit digital vs physical handoff summary and optional bound order-authorization reference. */
  handoff?: OrderHandoffSummary;
  /** Sandbox/mock bulk shipment breakdown when placed as an organizer batch order (#67). */
  bulk?: BulkOrderSummary;
  /** Set by the server when the order is paid through a provider. Absent on sandbox orders, which charge nothing. */
  payment?: OrderPayment;
}

/** A provider payment for an order. Only a verified provider webhook moves it to paid; the browser never does. */
export interface OrderPayment {
  /** Dodo for all-digital orders (it only takes digital goods); Stripe for orders with a physical line. */
  provider: "dodo" | "stripe";
  /** test_mode charges nothing real. */
  environment: "test_mode" | "live_mode";
  status: "pending" | "paid" | "failed" | "cancelled" | "needs_review";
  /** The amount the server derived and asked the provider to charge, before any provider-added tax. */
  amountMinor: number;
  currency: "USD";
  checkoutSessionId: string;
  /** The provider's hosted page, kept so a repeated attempt is sent to the same checkout instead of opening a second. */
  checkoutUrl?: string;
  paymentId?: string;
  /** What the provider actually charged (tax included), set when the payment is confirmed. The receipt prints this. */
  chargedMinor?: number;
  updatedAt: string;
}

export interface CartItem {
  id: string;
  stubId: string;
  title: string;
  material: Material;
  finish: Finish;
  size: PrintSize;
  unitMinor: number; // item + finish, per stub
  quoteId?: string; // the single-stub quote this unit price came from
  /** The capability map this line was chosen under. Absent on lines saved before the map: those are asked to choose again. */
  capabilityVersion?: string;
  variantStatus?: VariantStatus;
  seats: CartSeat[]; // matching set: one stub per seat
  addedAt: string;
}

/** Unclaimed seats get a decision after 7 days (simulated): print seat-only, gift by name, or drop for a refund. */
export type SeatDecision = "seat-only" | "gift" | "drop";
export interface CartSeat {
  name: string;
  seat?: string;
  claimed: boolean;
  decision?: SeatDecision;
}

/** Seats retained in the quote. Empty or missing legacy seat arrays never imply a one-seat purchase. */
export function billableSeats(item: CartItem): number {
  if (!Array.isArray(item.seats)) return 0;
  return item.seats.filter((x) => x && typeof x === "object" && x.decision !== "drop").length;
}

export function cartTotals(items: CartItem[]) {
  const itemsMinor = items.reduce((sum, i) => sum + i.unitMinor * billableSeats(i), 0);
  const shippingMinor = items.some((i) => i.material !== "digital" && billableSeats(i) > 0) ? SHIPPING_ESTIMATE_MINOR : 0;
  return { itemsMinor, shippingMinor, totalMinor: itemsMinor + shippingMinor };
}

export function updateSeat(itemId: string, seatIndex: number, patch: Partial<CartSeat>): boolean {
  const cart = tryLoadCart();
  if (!Array.isArray(cart) || !Number.isSafeInteger(seatIndex) || seatIndex < 0) return false;
  const item = cart.find((c) => c?.id === itemId);
  if (!item || !Array.isArray(item.seats) || !item.seats[seatIndex] || typeof item.seats[seatIndex] !== "object") return false;
  return saveSeat(cart, item, seatIndex, patch);
}

function saveSeat(cart: CartItem[], item: CartItem, seatIndex: number, patch: Partial<CartSeat>) {
  return saveCart(cart.map((c) => (c === item ? { ...c, seats: c.seats.map((x, i) => (i === seatIndex ? { ...x, ...patch } : x)) } : c)));
}

export type GiftSeat = { item: CartItem; index: number };

export function reviewGiftSeat(itemId: string, stubId: string, index: number): GiftSeat | null {
  return findGiftSeat(tryLoadCart(), itemId, stubId, index);
}

function findGiftSeat(cart: CartItem[] | null, itemId: string, stubId: string, index: number): GiftSeat | null {
  if (!Array.isArray(cart) || !Number.isSafeInteger(index) || index < 0) return null;
  const matches = cart.filter(line => line?.id === itemId);
  const item = matches[0];
  if (matches.length !== 1 || item.stubId !== stubId || !Array.isArray(item.seats)) return null;
  const seat = item.seats[index];
  if (!seat || Array.isArray(seat) || typeof seat.name !== "string" || seat.claimed !== false ||
      seat.decision !== undefined || (seat.seat !== undefined && typeof seat.seat !== "string")) return null;
  return { item, index };
}

/** Check and patch the same cart snapshot, preserving changes to unrelated lines. */
export function saveGiftSeat(reviewed: GiftSeat, name: string): boolean | "conflict" {
  const cart = tryLoadCart();
  if (cart === null) return false;
  const current = findGiftSeat(cart, reviewed.item.id, reviewed.item.stubId, reviewed.index);
  if (!current || JSON.stringify(current.item) !== JSON.stringify(reviewed.item)) return "conflict";
  return saveSeat(cart, current.item, current.index, { decision: "gift", name });
}

const storeOf = (key: string) => (key === CART_KEY ? "cart" : "orders");
function read<T>(key: string): T[] | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T[]) : [];
  } catch (e) {
    storageFailure(storeOf(key), "read", e);
    return null;
  }
}
/** True when stored. A failure is reported (store and reason only, never the records). */
function write<T>(key: string, value: T[]): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (e) {
    /* storage unavailable */
    storageFailure(storeOf(key), "write", e);
    return false;
  }
}

/** Thrown when an order names a variant the gate won't let through (live mode and a preview, or an unavailable finish). */
export class OrderBlocked extends Error {}

export const loadOrders = () => read<Order>(ORDERS_KEY) ?? [];
/** The sandbox record, as addOrder() returns it, and whether it reached this device's storage. */
export function addOrderStored(order: Omit<Order, "id" | "mode" | "createdAt">): { order: Order; stored: boolean } {
  const mode = runtimeMode();
  const lines = order.lines.map((l) => {
    const v = variantFor(l.material, l.size, l.finish);
    // Enforce the same availability decision for every caller and runtime mode.
    const gate = orderGate(v, mode);
    if (!gate.ok) throw new OrderBlocked(gate.message);
    return { ...l, variantStatus: v?.status };
  });
  const full: Order = { currency: "USD", ...order, lines, capabilityVersion: CAPABILITY_VERSION, id: `sbx_${Math.random().toString(36).slice(2, 10)}`, mode: "sandbox", createdAt: new Date().toISOString() };
  const stored = write(ORDERS_KEY, [full, ...loadOrders()]);
  return { order: full, stored };
}
/** Forgets a local order record: used when a checkout turns out to be the provider's to settle, not a sandbox order. */
export function dropOrder(id: string): void {
  write(ORDERS_KEY, loadOrders().filter((o) => o.id !== id));
}
export function addOrder(order: Omit<Order, "id" | "mode" | "createdAt">): Order {
  return addOrderStored(order).order;
}

/** A failed refresh must be distinguishable from a genuinely empty cart. */
export const tryLoadCart = () => read<CartItem>(CART_KEY);
export const loadCart = () => tryLoadCart() ?? [];
/** True when the cart was stored. */
export function saveCart(items: CartItem[]): boolean {
  const ok = write(CART_KEY, items);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CART_EVENT));
  return ok;
}

/** Put a removed line back where it was (the mini cart's undo). */
export function restoreCartItem(item: CartItem, index: number): boolean {
  const cart = loadCart().filter((c) => c.id !== item.id);
  cart.splice(Math.min(index, cart.length), 0, item);
  return saveCart(cart);
}

export function cartItemFromStub(stub: Stub, material: Material, finish: Finish, size: PrintSize): CartItem {
  const q = quote(material, finish, size);
  const seats = [{ name: "You", claimed: true }, ...stub.personal.friends.map((f) => ({ name: f.name, seat: f.seat, claimed: f.claimed }))];
  return {
    id: `c_${Math.random().toString(36).slice(2, 10)}`,
    stubId: stub.id,
    title: stub.event.title,
    material,
    finish,
    size,
    unitMinor: q.itemMinor + q.finishMinor,
    quoteId: q.quoteId,
    capabilityVersion: q.capabilityVersion,
    variantStatus: q.variantStatus,
    seats,
    addedAt: new Date().toISOString(),
  };
}

/** True when the cart was stored. */
export function addToCart(item: CartItem): boolean {
  return saveCart([...loadCart().filter((c) => c.stubId !== item.stubId), item]);
}

// ---- Order handoff & order-authorization binding helpers (GT-07) ----

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Synchronous UTF-8 SHA-256 hex digest for browser & isomorphic client contexts (zero Node dependencies). */
export function sha256HexUtf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, "0")).join("");
}

export function handoffChannelFor(material: Material): OrderHandoffChannel {
  return material === "digital" ? "digital_delivery" : "physical_fulfillment";
}

/** Opaque destination reference & digest for order authorization; never contains a street address, email or PII. */
export function buildOrderDestination(stubId: string, material: Material, finish: Finish, size: PrintSize): { ref: string; digest: string } {
  const channel = handoffChannelFor(material);
  const safeStub = stubId.replace(/[^\w.:-]/g, "_").slice(0, 48) || "stub";
  const prefix = channel === "digital_delivery" ? "dst_dig_" : "dst_phy_";
  const ref = `${prefix}${safeStub}_${material}_${finish}_${size}`.slice(0, 128);
  const digest = sha256HexUtf8(`ticketstub:handoff:${channel}:${stubId}:${material}:${finish}:${size}:${CAPABILITY_VERSION}`);
  return { ref, digest };
}

export function handoffSummaryFor(
  material: Material,
  opts?: {
    provider?: "sandbox" | "prodigi" | "direct_digital";
    destinationRef?: string;
    destinationDigest?: string;
    authorizationId?: string;
    actionId?: string;
    orderRef?: string;
    authorizedAt?: string;
    expiresAt?: string;
  },
): OrderHandoffSummary {
  const channel = handoffChannelFor(material);
  const provider = opts?.provider ?? (channel === "digital_delivery" ? "direct_digital" : "sandbox");
  const summary =
    channel === "digital_delivery"
      ? "Digital PNG & wallet pass delivery (no physical shipment)"
      : provider === "prodigi"
        ? "Physical print fulfillment route (Prodigi)"
        : "Physical print fulfillment route (sandbox fixture — no supplier dispatch)";
  return {
    channel,
    provider,
    summary,
    ...(opts?.destinationRef ? { destinationRef: opts.destinationRef } : {}),
    ...(opts?.destinationDigest ? { destinationDigest: opts.destinationDigest } : {}),
    ...(opts?.authorizationId ? { authorizationId: opts.authorizationId } : {}),
    ...(opts?.actionId ? { actionId: opts.actionId } : {}),
    ...(opts?.orderRef ? { orderRef: opts.orderRef } : {}),
    ...(opts?.authorizedAt ? { authorizedAt: opts.authorizedAt } : {}),
    ...(opts?.expiresAt ? { expiresAt: opts.expiresAt } : {}),
  };
}

export interface BoundOrderAuthorization {
  authorizationId: string;
  actionId: string;
  orderRef: string;
  provider: "sandbox" | "prodigi";
  token: string;
  issuedAt: string;
  expiresAt: string;
  stubId: string;
  versionId: string;
  material: Material;
  finish: Finish;
  size: PrintSize;
  quantity: number;
  quoteId: string;
  amountMinor: number;
  currency: "USD";
  capabilityVersion: string;
  destination: { ref: string; digest: string };
  designGrantId: string;
}

export interface OrderAuthorizationExpectation {
  stubId: string;
  versionId: string;
  material: Material;
  finish: Finish;
  size: PrintSize;
  quantity: number;
  quoteId: string;
  amountMinor: number;
  currency: "USD";
  capabilityVersion: string;
  provider: "sandbox" | "prodigi";
  destination?: { ref: string; digest: string };
  designGrantId?: string;
  nowMs?: number;
}

/** Verifies a bound order authorization matches every current term and is not expired. */
export function boundAuthorizationMatches(auth: BoundOrderAuthorization | null | undefined, expect: OrderAuthorizationExpectation): boolean {
  if (!auth) return false;
  const now = expect.nowMs ?? Date.now();
  const exp = Date.parse(auth.expiresAt);
  if (!Number.isFinite(exp) || exp <= now) return false;
  if (auth.stubId !== expect.stubId || auth.versionId !== expect.versionId) return false;
  if (auth.material !== expect.material || auth.finish !== expect.finish || auth.size !== expect.size || auth.quantity !== expect.quantity) return false;
  if (auth.quoteId !== expect.quoteId || auth.amountMinor !== expect.amountMinor || auth.currency !== expect.currency) return false;
  if (auth.capabilityVersion !== expect.capabilityVersion || auth.provider !== expect.provider) return false;
  if (expect.designGrantId && auth.designGrantId !== expect.designGrantId) return false;
  if (expect.destination && (auth.destination.ref !== expect.destination.ref || auth.destination.digest !== expect.destination.digest)) return false;
  return true;
}
