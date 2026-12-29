"use client";
// Placing an order with honest progress: the local record lands first, then the server is told. `placed` is
// null while the request is out (see `progress` for sending, "Still working..." and unknown), and carries a
// `code` when the response could not confirm it; `retry` sends the same attempt again (no second local copy).
// When an order requires explicit /api/order-authorizations confirmation (GT-07.4–GT-07.5), authorization is
// confirmed and verified against the current quote, design version, and handoff terms before any order is placed.
import { useRef, useState } from "react";
import { codeOf, messageFor } from "@/customer/feedback-messages/messages";
import { useProgress } from "@/customer/feedback-messages/progress";
import {
  OrderBlocked,
  addOrderStored,
  boundAuthorizationMatches,
  dropOrder,
  handoffSummaryFor,
  type BoundOrderAuthorization,
  type Order,
} from "@/customer/pages/commerce";
import { type PrintSize } from "@/customer/pages/capabilities";
import { count, errorCode, flow } from "@/customer/flows/events";
import type { Finish, Material } from "@/customer/studio/types";
import { ApiError, type ApprovalInfo } from "./api";
import { readOrderReply } from "./order-reply";
import { goToCheckout, isPayable, newAttemptId, placeOrder, reportOrder, resendOrder, type Placed } from "./orders";
import { SAVING_OFF_CODE, isSavingOff, markSavingOff } from "./saving";

type Draft = Omit<Order, "id" | "mode" | "createdAt">;

export interface ServerOrderAuthView {
  authorization: {
    id: string;
    actionId: string;
    project?: { kind: string; id: string };
    provider: "sandbox" | "prodigi";
    issuedAt: string;
    expiresAt: string;
    terms: {
      orderRef: string;
      sku: string | null;
      options: { variantId: string; material: string; finish: string; size: string; quantity: number };
      quote: { id: string; amountMinor: number; currency: string };
      destination: { ref: string; digest: string };
      design: { versionId: string };
      approvalId: string;
      capabilityVersion: string;
    };
  };
  status: "active" | "claimed" | "revoked" | "expired" | "stale";
  revokedAt: string | null;
  claimedAt: string | null;
  token: string;
}

export interface OrderAuthFlowInput {
  requireAuthorization: boolean;
  isCurrent: () => boolean;
  stubId: string;
  approvalId?: string;
  expectedVersionId: string;
  material: Material;
  finish: Finish;
  size: PrintSize;
  quantity: number;
  provider: "sandbox" | "prodigi";
  quote: { id: string; amountMinor: number; currency: "USD" };
  destination: { ref: string; digest: string };
  capabilityVersion: string;
  existing?: BoundOrderAuthorization | null;
  onAuthorized?: (auth: BoundOrderAuthorization) => void;
  onDenied?: (code: string, message: string) => void;
}

type ConfirmationInput = Omit<OrderAuthFlowInput, "requireAuthorization" | "isCurrent" | "existing" | "onAuthorized" | "onDenied">;

const HARD_AUTH_DENIALS = new Set([
  "authorization_invalid",
  "authorization_conflict",
  "approval_invalid",
  "approval_required",
  "variant_not_orderable",
  "signing_unavailable",
  "unauthorized",
  "forbidden",
  "not_found",
  "bad_origin",
  "bad_request",
]);
const ORDER_REPLY_UNCONFIRMED = "order_unconfirmed";

async function callJson<T>(method: "GET" | "POST", path: string, body?: unknown, allowUnshapedReply = false): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("network", messageFor("network").message);
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON response */
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    if (err?.code === SAVING_OFF_CODE) markSavingOff();
    throw new ApiError(err?.code ?? "unavailable", err?.message ?? messageFor(err?.code ?? "unavailable").message, res.status);
  }
  if (!allowUnshapedReply && (!data || typeof data !== "object")) {
    throw new ApiError("unavailable", messageFor("unavailable").message, res.status);
  }
  return data as T;
}

export function toBoundAuthorization(view: ServerOrderAuthView): BoundOrderAuthorization | null {
  if (view.status !== "active" || typeof view.token !== "string" || !view.token) return null;
  const a = view.authorization;
  if (!a || !a.terms) return null;
  return {
    authorizationId: a.id,
    actionId: a.actionId,
    orderRef: a.terms.orderRef,
    provider: a.provider,
    token: view.token,
    issuedAt: a.issuedAt,
    expiresAt: a.expiresAt,
    stubId: a.project?.id ?? "",
    versionId: a.terms.design.versionId,
    material: a.terms.options.material as Material,
    finish: a.terms.options.finish as Finish,
    size: a.terms.options.size as PrintSize,
    quantity: a.terms.options.quantity,
    quoteId: a.terms.quote.id,
    amountMinor: a.terms.quote.amountMinor,
    currency: "USD",
    capabilityVersion: a.terms.capabilityVersion,
    destination: { ref: a.terms.destination.ref, digest: a.terms.destination.digest },
    designGrantId: a.terms.approvalId,
  };
}

function viewToBound(view: ServerOrderAuthView, stubId: string): BoundOrderAuthorization | null {
  const b = toBoundAuthorization(view);
  return b ? { ...b, stubId } : null;
}

/** Reads the owner's current approvals and order authorizations for one stub (fails soft when signed out or unsynced). */
export async function fetchOrderStanding(stubId: string): Promise<{ approvals: ApprovalInfo[] | null; authorizations: ServerOrderAuthView[] | null }> {
  if (isSavingOff()) return { approvals: null, authorizations: null };
  const [aprRes, authRes] = await Promise.allSettled([
    callJson<{ approvals: ApprovalInfo[] }>("GET", `/api/approvals?project=stub:${encodeURIComponent(stubId)}`),
    callJson<{ authorizations: ServerOrderAuthView[] }>("GET", `/api/order-authorizations?project=stub:${encodeURIComponent(stubId)}`),
  ]);
  return {
    approvals: aprRes.status === "fulfilled" && Array.isArray(aprRes.value.approvals) ? aprRes.value.approvals : null,
    authorizations: authRes.status === "fulfilled" && Array.isArray(authRes.value.authorizations) ? authRes.value.authorizations : null,
  };
}

/** Issues an explicit order authorization via POST /api/order-authorizations (confirm: true) and verifies every bound term. */
export async function issueOrderConfirmation(input: ConfirmationInput, attemptId: string): Promise<BoundOrderAuthorization> {
  if (isSavingOff()) {
    throw new ApiError(SAVING_OFF_CODE, messageFor(SAVING_OFF_CODE).message, 503);
  }
  if (!input.approvalId) {
    throw new ApiError("approval_invalid", messageFor("approval_invalid").message, 409);
  }
  const orderRef = `ord_${attemptId.slice(0, 24)}`;
  const idemKey = `issue_${attemptId.slice(0, 24)}_${input.material}_${input.finish}_${input.size}`.slice(0, 128);
  const view = await callJson<ServerOrderAuthView & { created?: boolean }>("POST", "/api/order-authorizations", {
    stubId: input.stubId,
    approvalId: input.approvalId,
    expectedVersionId: input.expectedVersionId,
    orderRef,
    quantity: input.quantity,
    provider: input.provider,
    quote: input.quote,
    destination: input.destination,
    idempotencyKey: idemKey,
    confirm: true,
  });
  const bound = viewToBound(view, input.stubId);
  if (
    !bound ||
    !boundAuthorizationMatches(bound, {
      stubId: input.stubId,
      versionId: input.expectedVersionId,
      material: input.material,
      finish: input.finish,
      size: input.size,
      quantity: input.quantity,
      quoteId: input.quote.id,
      amountMinor: input.quote.amountMinor,
      currency: input.quote.currency,
      capabilityVersion: input.capabilityVersion,
      provider: input.provider,
      destination: input.destination,
      designGrantId: input.approvalId,
    })
  ) {
    throw new ApiError("authorization_invalid", messageFor("authorization_invalid").message, 403);
  }
  return bound;
}

/** Revokes an existing order authorization so it can no longer be used for dispatch or checkout. */
export async function revokeOrderConfirmation(stubId: string, authorizationId: string): Promise<{ ok: true; already: boolean }> {
  return callJson<{ ok: true; revoked: true; already: boolean }>("POST", "/api/order-authorizations/revoke", {
    stubId,
    authorizationId,
  });
}

async function postAuthorizedOrder(
  draft: Draft,
  attemptId: string,
  auth: BoundOrderAuthorization,
): Promise<Placed> {
  const boundDraft: Draft = {
    ...draft,
    handoff: handoffSummaryFor(auth.material, {
      provider: auth.provider,
      destinationRef: auth.destination.ref,
      destinationDigest: auth.destination.digest,
      authorizationId: auth.authorizationId,
      actionId: auth.actionId,
      orderRef: auth.orderRef,
      authorizedAt: auth.issuedAt,
      expiresAt: auth.expiresAt,
    }),
  };
  let made: { order: Order; stored: boolean };
  try {
    made = addOrderStored(boundDraft);
  } catch (e) {
    if (e instanceof OrderBlocked) {
      flow("sandbox_order", { method: "card", result: "blocked", line_count: count(boundDraft.lines.length), capability: "sandbox", error_code: "variant_not_orderable" });
    }
    throw e;
  }
  const local = made.order;
  if (isSavingOff()) {
    dropOrder(local.id);
    throw new ApiError(SAVING_OFF_CODE, messageFor(SAVING_OFF_CODE).message, 503);
  }
  try {
    const reply = await callJson<unknown>("POST", "/api/orders", {
      order: boundDraft,
      attemptId,
      orderAuthorization: {
        token: auth.token,
        authorizationId: auth.authorizationId,
        orderRef: auth.orderRef,
      },
    }, true);
    let orderReply: ReturnType<typeof readOrderReply>;
    try {
      orderReply = readOrderReply(reply, boundDraft);
    } catch {
      throw new ApiError(ORDER_REPLY_UNCONFIRMED, messageFor("unavailable").message);
    }
    const { order, checkoutUrl } = orderReply;
    if (checkoutUrl) {
      dropOrder(local.id);
      return { order, receipt: false, checkoutUrl, attemptId };
    }
    reportOrder(boundDraft, "server", made.stored);
    return { order, receipt: !!boundDraft.email, attemptId };
  } catch (e) {
    const code = codeOf(e);
    const unpaid = isPayable(boundDraft);
    if (unpaid || HARD_AUTH_DENIALS.has(code)) {
      dropOrder(local.id);
    }
    if (HARD_AUTH_DENIALS.has(code)) {
      throw e;
    }
    reportOrder(boundDraft, "local", made.stored && !unpaid, e);
    return { order: local, receipt: false, code, attemptId };
  }
}

export function useOrderFlow() {
  const { state, run } = useProgress();
  const [placed, setPlaced] = useState<Placed | null>(null);
  const [held, setHeld] = useState<Placed | null>(null);
  const [authorizing, setAuthorizing] = useState(false);

  // What the caller does once the order is placed (empty the cart, tear the stub). Never run for a checkout that is
  // still to be paid: the buyer may come back from the provider with nothing bought. For an order that could be paid
  // for it runs only on success, so any error keeps the cart; a sandbox-only order keeps its local record either way.
  const afterPlaced = useRef<(() => void) | undefined>(undefined);
  const payable = useRef(false);
  // One id per checkout attempt, kept until the order is placed, so a double press or a retry can't start a second checkout.
  const attempt = useRef<string | undefined>(undefined);
  // Multiple calls can share an idempotency key. Only the latest owns the pending UI.
  const request = useRef(0);
  const attemptAuthorization = useRef<string | null>(null);
  const heldAuth = useRef<BoundOrderAuthorization | null>(null);
  const heldOnDenied = useRef<((code: string, message: string) => void) | undefined>(undefined);

  function settle(p: Placed | undefined) {
    if (!p) return;
    // The server started a provider checkout: payment happens on the provider's page, which returns to /payment/return.
    if (goToCheckout(p)) return;
    if (!p.code || (p.code !== ORDER_REPLY_UNCONFIRMED && !payable.current && !heldAuth.current)) {
      afterPlaced.current?.();
      afterPlaced.current = undefined;
    }
    // A closed checkout can't be retried: the next press starts a fresh attempt.
    if (!p.code || p.code === "checkout_closed") {
      attempt.current = undefined;
      attemptAuthorization.current = null;
      heldAuth.current = null;
      heldOnDenied.current = undefined;
    }
    setHeld(p);
    setPlaced(p);
  }

  function resetAttempt(authorizationId?: string) {
    if (authorizationId !== undefined && attemptAuthorization.current !== authorizationId) return;
    attempt.current = undefined;
    attemptAuthorization.current = null;
    heldAuth.current = null;
    heldOnDenied.current = undefined;
  }

  async function authorize(input: ConfirmationInput): Promise<{ ok: true; authorization: BoundOrderAuthorization } | { ok: false; code: string; message: string }> {
    const pending = ++request.current;
    setAuthorizing(true);
    // Always allocate a fresh attempt/idempotency key for explicit confirmation so re-confirming after revoke or expiry never replays a dead row.
    const nextAttempt = newAttemptId();
    attempt.current = nextAttempt;
    attemptAuthorization.current = null;
    try {
      const authorization = await issueOrderConfirmation(input, nextAttempt);
      if (attempt.current === nextAttempt) attemptAuthorization.current = authorization.authorizationId;
      return { ok: true, authorization };
    } catch (e) {
      const code = codeOf(e);
      const message = e instanceof ApiError && e.message ? e.message : messageFor(code).message;
      if (attempt.current === nextAttempt) {
        attempt.current = undefined;
        attemptAuthorization.current = null;
      }
      return { ok: false, code, message };
    } finally {
      if (request.current === pending) setAuthorizing(false);
    }
  }

  function place(draft: Draft, onPlaced?: () => void, authInput?: OrderAuthFlowInput) {
    const pending = ++request.current;
    afterPlaced.current = onPlaced;
    payable.current = isPayable(draft);
    attempt.current ??= newAttemptId();
    const attemptId = attempt.current;
    attemptAuthorization.current = authInput?.existing?.authorizationId ?? null;
    setPlaced(null);

    if (!authInput?.requireAuthorization) {
      heldAuth.current = null;
      heldOnDenied.current = undefined;
      void run(() => placeOrder(draft, attemptId)).then(settle);
      return;
    }

    const acceptConfirmation = () => {
      if (request.current !== pending || attempt.current !== attemptId) return false;
      if (authInput.isCurrent()) return true;
      // A replacement approval must not replay the stale issuance key.
      resetAttempt();
      afterPlaced.current = undefined;
      return false;
    };
    heldOnDenied.current = authInput.onDenied;
    setAuthorizing(true);
    void run(async () => {
      let posting = false;
      try {
        let auth = authInput.existing ?? null;
        const matches = boundAuthorizationMatches(auth, {
          stubId: authInput.stubId,
          versionId: authInput.expectedVersionId,
          material: authInput.material,
          finish: authInput.finish,
          size: authInput.size,
          quantity: authInput.quantity,
          quoteId: authInput.quote.id,
          amountMinor: authInput.quote.amountMinor,
          currency: authInput.quote.currency,
          capabilityVersion: authInput.capabilityVersion,
          provider: authInput.provider,
          destination: authInput.destination,
          designGrantId: authInput.approvalId,
        });
        if (!matches) {
          auth = await issueOrderConfirmation(authInput, attemptId);
        }
        if (!acceptConfirmation()) return;
        authInput.onAuthorized?.(auth!);
        attemptAuthorization.current = auth!.authorizationId;
        heldAuth.current = auth;
        posting = true;
        return await postAuthorizedOrder(draft, attemptId, auth!);
      } catch (e) {
        // Once submitted, an order still needs its outcome even if the quote expires.
        if (!posting && !acceptConfirmation()) return;
        const code = codeOf(e);
        const message = e instanceof ApiError && e.message ? e.message : messageFor(code).message;
        attempt.current = undefined;
        heldAuth.current = null;
        heldOnDenied.current = undefined;
        afterPlaced.current = undefined;
        authInput.onDenied?.(code, message);
        throw e;
      } finally {
        if (request.current === pending) setAuthorizing(false);
      }
    }).then(settle);
  }

  const retry = held?.code
    ? () => {
        setPlaced(null);
        const auth = heldAuth.current;
        if (auth) {
          void run(async () => {
            const { order } = held;
            try {
              const reply = await callJson<unknown>("POST", "/api/orders", {
                order: {
                  stubIds: order.stubIds,
                  lines: order.lines,
                  capabilityVersion: order.capabilityVersion,
                  totalMinor: order.totalMinor,
                  currency: order.currency,
                  quoteId: order.quoteId,
                  method: order.method,
                  email: order.email,
                  handoff: order.handoff,
                },
                attemptId: held.attemptId,
                orderAuthorization: {
                  token: auth.token,
                  authorizationId: auth.authorizationId,
                  orderRef: auth.orderRef,
                },
              }, true);
              let orderReply: ReturnType<typeof readOrderReply>;
              try {
                orderReply = readOrderReply(reply, order);
              } catch {
                throw new ApiError(ORDER_REPLY_UNCONFIRMED, messageFor("unavailable").message);
              }
              const { order: sent, checkoutUrl } = orderReply;
              flow("sandbox_order_retry", { result: "server" });
              return checkoutUrl ? { order: sent, receipt: false, checkoutUrl, attemptId: held.attemptId } : { order: sent, receipt: !!order.email, attemptId: held.attemptId };
            } catch (e) {
              const code = codeOf(e);
              const message = e instanceof ApiError && e.message ? e.message : messageFor(code).message;
              flow("sandbox_order_retry", { result: "local", error_code: errorCode(e) });
              if (HARD_AUTH_DENIALS.has(code)) {
                heldAuth.current = null;
                attempt.current = undefined;
                afterPlaced.current = undefined;
                dropOrder(order.id);
                setHeld(null);
                setPlaced(null);
                const onDenied = heldOnDenied.current;
                heldOnDenied.current = undefined;
                onDenied?.(code, message);
                throw e;
              }
              return { order, receipt: false, code, attemptId: held.attemptId };
            }
          }).then(settle);
          return;
        }
        void run(() => resendOrder(held)).then(settle);
      }
    : undefined;

  return { placed, progress: state, authorizing, place, authorize, resetAttempt, retry };
}
