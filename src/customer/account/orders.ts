"use client";
// Placing a sandbox order: the local record always lands first (it is the offline copy), then the server
// is told so it can keep the order and email the receipt. A failed request never undoes the order.
import { OrderBlocked, addOrderStored, dropOrder, type Order } from "@/customer/pages/commerce";
import { variantFor } from "@/customer/pages/capabilities";
import { codeOf } from "@/customer/feedback-messages/messages";
import { count, errorCode, flow, major } from "@/customer/flows/events";
import { ApiError, api } from "./api";
import { readOrderReply } from "./order-reply";
import { isSavingOff } from "./saving";

export interface Placed {
  order: Order;
  /** True when the server took the order, so the receipt is on its way to order.email. */
  receipt: boolean;
  /** Set when the server refused or its response could not be confirmed. A lost response does not prove no server order exists. Catalog code, never shown raw. */
  code?: string;
  /** The id of this checkout attempt. A retry sends it again, so the server answers with the order it already made. */
  attemptId: string;
  /** Original request terms, retained in memory for reconciliation after a lost response. */
  request?: Draft;
  /** The provider's hosted checkout, when the server is taking payment for this order. The browser goes there next. */
  checkoutUrl?: string;
}

type Draft = Omit<Order, "id" | "mode" | "createdAt" | "payment">;
const METHOD = { "apple-pay": "apple_pay", "google-pay": "google_pay", card: "card", "gift-print": "gift_print", "organizer-print": "organizer_print" } as const satisfies Record<Order["method"], string>;

/** Only request fields cross the boundary; local receipt and payment state never do. */
function requestTerms(order: Draft): Draft {
  const { stubIds, lines, capabilityVersion, totalMinor, currency, quoteId, method, email, handoff, bulk } = order;
  return { stubIds, lines, capabilityVersion, totalMinor, currency, quoteId, method, email, handoff, bulk };
}

/**
 * One `sandbox_order` per order attempt, once it is known where the receipt lives. Never a purchase and never revenue:
 * nothing was charged. `placed` means the order is kept somewhere: by the server (whatever happened locally) or in this
 * device's storage. With no server receipt and a local write that failed, nothing kept it: that is `not_persisted`,
 * with no value, so a funnel filtered on `placed` never counts an order that exists only in memory.
 */
export function reportOrder(draft: Draft, receipt: "server" | "local", stored: boolean, err?: unknown): void {
  const kept = receipt === "server" || stored;
  flow("sandbox_order", {
    method: METHOD[draft.method],
    result: kept ? "placed" : "not_persisted",
    receipt,
    line_count: count(draft.lines.length),
    value: kept ? major(draft.totalMinor) : undefined,
    currency: kept ? "USD" : undefined,
    capability: "sandbox",
    storage: stored ? "ok" : "failed",
    // why the server didn't keep it, when it was asked (or saving is off); storage says what this device did
    error_code: err === undefined ? undefined : errorCode(err),
  });
}

/** A draft the server may charge for: a card or wallet method and every line orderable. Anything else stays a sandbox order. */
export function isPayable(draft: Pick<Draft, "method" | "lines">): boolean {
  return (draft.method === "card" || draft.method === "apple-pay" || draft.method === "google-pay") && draft.lines.every((l) => variantFor(l.material, l.size, l.finish)?.status === "orderable");
}

/** True when the order was handed to the provider's hosted checkout, so the browser is leaving for it. */
export function goToCheckout(p: Placed): boolean {
  if (!p.checkoutUrl) return false;
  let destination: URL;
  try {
    destination = new URL(p.checkoutUrl);
  } catch {
    return false;
  }
  if (destination.protocol !== "https:" || !destination.hostname || destination.username || destination.password) return false;
  window.location.assign(destination.href);
  return true;
}

function readOrderResponse(reply: unknown, expected: Draft): { order: Order; checkoutUrl?: string } {
  try {
    return readOrderReply(reply, expected);
  } catch {
    // A malformed 2xx response leaves the server outcome uncertain and follows the same recovery path as a lost reply.
    throw new ApiError("order_unconfirmed", "The server sent something we didn't expect.");
  }
}

async function sendOrderRequest(request: Draft, attemptId: string): Promise<{ order: Order; checkoutUrl?: string }> {
  try {
    return readOrderResponse(await api.order(request, attemptId), request);
  } catch (e) {
    // api.order rejects unreadable 2xx bodies before the shared reader sees them.
    if (e instanceof ApiError && e.code === "unavailable") {
      throw new ApiError("order_unconfirmed", e.message, e.status);
    }
    throw e;
  }
}

/** A fresh id for one checkout attempt (16 to 64 URL-safe characters, as the server requires). */
export const newAttemptId = () => crypto.randomUUID().replaceAll("-", "");

export async function placeOrder(draft: Draft, attemptId = newAttemptId()): Promise<Placed> {
  const request = structuredClone(requestTerms(draft));
  let made: { order: Order; stored: boolean };
  try {
    made = addOrderStored(draft);
  } catch (e) {
    // live mode refuses a variant no supplier has confirmed: no record was made
    if (e instanceof OrderBlocked) flow("sandbox_order", { method: METHOD[draft.method], result: "blocked", line_count: count(draft.lines.length), capability: "sandbox", error_code: "variant_not_orderable" });
    throw e;
  }
  const local = made.order;
  // Signed out with no email there is nobody to send a receipt to, and with saving off nobody to keep it: the order stays on this device.
  if (isSavingOff()) {
    reportOrder(draft, "local", made.stored, "storage_unavailable");
    return { order: local, receipt: false, attemptId, request };
  }
  try {
    const { order, checkoutUrl } = await sendOrderRequest(request, attemptId);
    if (checkoutUrl) {
      // Not an order until the provider confirms the payment: no sandbox_order (the server counted a checkout_started),
      // no local record, and a receipt only once it is paid.
      dropOrder(local.id);
      return { order, receipt: false, checkoutUrl, attemptId, request };
    }
    reportOrder(draft, "server", made.stored);
    return { order, receipt: !!draft.email, attemptId, request };
  } catch (e) {
    const code = codeOf(e);
    // An unconfirmed payable checkout keeps no local order; the same attempt must be reconciled on retry.
    const unpaid = isPayable(draft);
    if (unpaid) dropOrder(local.id);
    reportOrder(draft, "local", made.stored && !unpaid, e);
    return { order: local, receipt: false, code, attemptId, request };
  }
}

/** Reconciles the same attempt after an unsuccessful response. It does not make a second local record. */
export async function resendOrder(placed: Placed): Promise<Placed> {
  if (isSavingOff()) return placed;
  const { order } = placed;
  const request = placed.request ?? requestTerms(order);
  try {
    const { order: sent, checkoutUrl } = await sendOrderRequest(request, placed.attemptId);
    flow("sandbox_order_retry", { result: "server" });
    return checkoutUrl ? { order: sent, receipt: false, checkoutUrl, attemptId: placed.attemptId, request } : { order: sent, receipt: !!order.email, attemptId: placed.attemptId, request };
  } catch (e) {
    flow("sandbox_order_retry", { result: "local", error_code: errorCode(e) });
    return { order, receipt: false, code: codeOf(e), attemptId: placed.attemptId, request };
  }
}
