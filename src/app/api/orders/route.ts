import { createHash, randomBytes } from "node:crypto";
import type { BulkOrderSummary, Order, OrderHandoffSummary, OrderShipment } from "@/customer/pages/commerce";
import {
  MAX_BULK_TICKETS,
  estimateLabelFor,
  quoteBulkShipmentShipping,
  splitParcels,
  validateShippingAddress,
  type DeliveryMode,
} from "@/customer/pages/bulk-orders";
import { unitPriceMinor } from "@/customer/pages/prices";
import { CAPABILITY_VERSION, orderGate, runtimeMode, variantFor } from "@/customer/pages/capabilities";
import { accountOf, getRequestContext, requireCapability } from "@/server/context";
import { recordEvent } from "@/server/event-log";
import { HttpError, appOrigin, checkOrigin, configuredOrigin, clientIp, isObject, json, limit, notFound, readJson, route } from "@/server/http";
import { getStorage, requireStorage } from "@/server/index";
import { refOf } from "@/server/events";
import { ORDER_AUTH_REASON_STATUS, verifyOrderAuthorizationLive } from "@/server/order-authorization";
import { HEX64, orderAuthIdOf, type OrderAuthRecord } from "@/server/order-auth-token";
import { sendReceipt } from "@/server/receipt";
import { parseEmail, parseText } from "@/server/validate";
import { PaymentError } from "@/server/payments/fetch";
import { verifiedTotalMinor } from "@/server/payments/pricing";
import { providerFor } from "@/server/payments/provider";

const MATERIALS = ["digital", "card", "print", "framed"];
const FINISHES = ["matte", "foil", "holo"];
const SIZES = ["classic", "stamp", "framed", "file"];
const METHODS = ["apple-pay", "google-pay", "card", "gift-print", "organizer-print"];
const bad = (m: string) => new HttpError(400, "bad_request", m);
const minor = (v: unknown, what: string) => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 100_000_000) throw bad(`${what} is not a valid amount.`);
  return v;
};

/** Rebuilds the order from the fields we know, so nothing else the client sent is stored. */
function parseOrder(v: unknown): Omit<Order, "id" | "mode" | "createdAt"> {
  if (!isObject(v)) throw bad("Send { order }.");
  if (!Array.isArray(v.stubIds) || v.stubIds.length > 200 || !v.stubIds.every((s) => typeof s === "string" && s.length > 0 && s.length <= 128)) throw bad("The order's stubs are not valid.");
  if (!Array.isArray(v.lines) || v.lines.length < 1 || v.lines.length > 200) throw bad("The order has no lines.");
  const lines = v.lines.map((l: unknown) => {
    if (!isObject(l)) throw bad("An order line is not valid.");
    if (!MATERIALS.includes(l.material as string) || !FINISHES.includes(l.finish as string) || !SIZES.includes(l.size as string)) throw bad("An order line has an unknown material, finish or size.");
    const material = l.material as Order["lines"][number]["material"];
    const finish = l.finish as Order["lines"][number]["finish"];
    const size = l.size as Order["lines"][number]["size"];
    // The status is derived here from the capability map. A variantStatus the browser sent is read by nobody.
    const variant = variantFor(material, size, finish);
    const gate = orderGate(variant, runtimeMode({ TICKETSTUB_RUNTIME_MODE: process.env.TICKETSTUB_RUNTIME_MODE }));
    if (!gate.ok || !variant) throw new HttpError(422, "variant_not_orderable", gate.ok ? "That combination isn't on our list." : gate.message);
    return {
      title: parseText(l.title, 200, "A line title"),
      material,
      finish,
      size,
      totalMinor: minor(l.totalMinor, "A line total"),
      variantStatus: variant.status,
    };
  });
  if (!METHODS.includes(v.method as string)) throw bad("The payment method is not valid.");
  const out: Omit<Order, "id" | "mode" | "createdAt"> = {
    stubIds: v.stubIds as string[],
    lines,
    capabilityVersion: CAPABILITY_VERSION,
    totalMinor: minor(v.totalMinor, "The total"),
    currency: "USD",
    method: v.method as Order["method"],
  };
  if (typeof v.quoteId === "string" && v.quoteId.length <= 200) out.quoteId = v.quoteId;
  if (v.email !== undefined && v.email !== "") out.email = parseEmail(v.email);
  if (v.handoff !== undefined) {
    out.handoff = parseHandoff(v.handoff, out.lines);
  }
  if (v.bulk !== undefined) {
    out.bulk = parseBulkSummary(v.bulk, out.lines, out.totalMinor, out.method);
  }
  return out;
}

const defaultHandoffSummary = (allDigital: boolean, provider: "sandbox" | "prodigi" | "direct_digital") =>
  allDigital
    ? "Digital PNG & wallet pass delivery (no physical shipment)"
    : provider === "prodigi"
      ? "Physical print fulfillment route (Prodigi)"
      : "Physical print fulfillment route (sandbox fixture — no supplier dispatch)";

const REF_RE = /^[\w.:-]{8,128}$/;
function parseHandoff(raw: unknown, lines: Order["lines"]): OrderHandoffSummary {
  if (!isObject(raw)) throw bad("Invalid handoff details.");
  const allDigital = lines.every((l) => l.material === "digital");
  const expectedChannel = allDigital ? "digital_delivery" : "physical_fulfillment";
  if (raw.channel !== expectedChannel) throw bad("The handoff channel does not match the ordered items.");
  const provider = raw.provider;
  if (provider !== "sandbox" && provider !== "prodigi" && provider !== "direct_digital") throw bad("Invalid handoff provider.");
  if (allDigital && provider === "prodigi") throw bad("Digital orders cannot use a physical print provider.");
  const summary = typeof raw.summary === "string" && raw.summary.trim() ? parseText(raw.summary, 200, "Handoff summary") : defaultHandoffSummary(allDigital, provider);
  const out: OrderHandoffSummary = { channel: expectedChannel, provider, summary };
  if (typeof raw.destinationRef === "string" && REF_RE.test(raw.destinationRef)) out.destinationRef = raw.destinationRef;
  if (typeof raw.destinationDigest === "string" && HEX64.test(raw.destinationDigest)) out.destinationDigest = raw.destinationDigest;
  return out;
}

const authInvalid = (status = 403) =>
  new HttpError(status, "authorization_invalid", "That order confirmation doesn't cover this purchase any more. Confirm the order again from your wall.");

async function verifyAttachedAuthorization(
  accountId: string,
  parsed: Omit<Order, "id" | "mode" | "createdAt">,
  rawAuth: unknown,
): Promise<OrderHandoffSummary> {
  if (!isObject(rawAuth) || typeof rawAuth.token !== "string" || rawAuth.token.length === 0 || rawAuth.token.length > 8192) {
    throw authInvalid(403);
  }
  const token = rawAuth.token;
  const authId = orderAuthIdOf(token);
  if (!authId) throw authInvalid(403);
  if (typeof rawAuth.authorizationId === "string" && rawAuth.authorizationId !== authId) throw authInvalid(403);
  if (parsed.stubIds.length !== 1 || parsed.lines.length !== 1) throw authInvalid(403);
  const snap = await getStorage().getOrderAuthSnapshot(authId);
  if (!snap.auth) throw authInvalid(403);
  const rec = JSON.parse(snap.auth.record) as OrderAuthRecord;
  const line = parsed.lines[0];
  const stubId = parsed.stubIds[0];
  const termsMatch =
    rec.tenant.id === accountId &&
    rec.project.kind === "stub" &&
    rec.project.id === stubId &&
    rec.terms.options.material === line.material &&
    rec.terms.options.finish === line.finish &&
    rec.terms.options.size === line.size &&
    rec.terms.quote.amountMinor === parsed.totalMinor &&
    rec.terms.quote.currency === (parsed.currency ?? "USD") &&
    (!parsed.quoteId || rec.terms.quote.id === parsed.quoteId) &&
    rec.terms.capabilityVersion === CAPABILITY_VERSION &&
    (typeof rawAuth.orderRef !== "string" || rec.terms.orderRef === rawAuth.orderRef);
  if (!termsMatch) throw authInvalid(403);
  const res = await verifyOrderAuthorizationLive(token, {
    tenant: accountId,
    project: { kind: "stub", id: stubId },
    action: rec.action,
    provider: rec.provider,
    terms: rec.terms,
  });
  if (!res.ok) throw authInvalid(ORDER_AUTH_REASON_STATUS[res.reason] ?? 403);
  const allDigital = line.material === "digital";
  return {
    channel: allDigital ? "digital_delivery" : "physical_fulfillment",
    provider: rec.provider,
    summary: defaultHandoffSummary(allDigital, rec.provider),
    destinationRef: rec.terms.destination.ref,
    destinationDigest: rec.terms.destination.digest,
    authorizationId: rec.id,
    actionId: rec.actionId,
    orderRef: rec.terms.orderRef,
    authorizedAt: rec.issuedAt,
    expiresAt: rec.expiresAt,
  };
}

function parseBulkSummary(
  raw: unknown,
  lines: Order["lines"],
  orderTotalMinor: number,
  method: Order["method"],
): BulkOrderSummary {
  if (method !== "organizer-print") throw bad("Bulk shipments are only supported for organizer orders.");
  if (!isObject(raw)) throw bad("Invalid bulk order details.");
  if (raw.deliveryMode !== "shared" && raw.deliveryMode !== "participant") throw bad("Invalid delivery mode.");
  const deliveryMode = raw.deliveryMode as DeliveryMode;
  if (!Array.isArray(raw.shipments) || raw.shipments.length < 1 || raw.shipments.length > 200) {
    throw bad("Bulk orders require between 1 and 200 shipments.");
  }
  if (lines.length !== 1) throw bad("Organizer bulk orders expect a single batch line.");
  const line = lines[0];
  const physical = line.material !== "digital";
  const unitMinor = unitPriceMinor(line.material, line.finish);
  const live = runtimeMode({ TICKETSTUB_RUNTIME_MODE: process.env.TICKETSTUB_RUNTIME_MODE }) === "live";
  const shipments: OrderShipment[] = [];
  const shipmentIds = new Set<string>();
  const participantRowIds = new Set<string>();
  let sumTickets = 0;
  let sumProd = 0;
  let sumShip = 0;

  for (const item of raw.shipments) {
    if (!isObject(item)) throw bad("Invalid shipment entry.");
    if (typeof item.shipmentId !== "string" || !/^[\w-]{1,64}$/.test(item.shipmentId)) throw bad("Invalid shipment id.");
    if (shipmentIds.has(item.shipmentId)) throw bad("Shipment ids must be unique.");
    shipmentIds.add(item.shipmentId);
    if (!Array.isArray(item.participantRowIds) || item.participantRowIds.length < 1 || item.participantRowIds.length > 200 || !item.participantRowIds.every((id) => typeof id === "string" && id.length > 0 && id.length <= 64)) {
      throw bad("Shipment participant rows are not valid.");
    }
    for (const rowId of item.participantRowIds as string[]) {
      if (!rowId.trim() || participantRowIds.has(rowId)) throw bad("Participant row ids must be nonempty and unique.");
      participantRowIds.add(rowId);
    }
    const ticketCount = minor(item.ticketCount, "Shipment ticket count");
    if (ticketCount < 1 || ticketCount > MAX_BULK_TICKETS) throw bad("Shipment ticket count is out of bounds.");
    sumTickets += ticketCount;

    let destination = { line1: "Digital delivery", city: "Online", region: "", postalCode: "00000", country: "US" };
    let country: "US" | "CA" | "GB" | "DE" | "FR" | "NL" | "AU" = "US";
    if (physical) {
      const checked = validateShippingAddress(item.destination as Record<string, unknown>);
      if (!checked.ok) throw new HttpError(422, "invalid_address", checked.message);
      destination = checked.normalized;
      country = checked.country;
    }

    const parcelBreakdown = physical ? splitParcels(ticketCount) : [];
    const parcelCount = physical ? parcelBreakdown.length : 0;
    const productionMinor = unitMinor * ticketCount;
    const shippingMinor = quoteBulkShipmentShipping(line.material, country, parcelCount);
    const totalMinor = productionMinor + shippingMinor;

    if (item.productionMinor !== productionMinor || item.shippingMinor !== shippingMinor || item.totalMinor !== totalMinor) {
      throw new HttpError(422, "amount_mismatch", "The shipment quote changed. Refresh to see the current breakdown.");
    }
    sumProd += productionMinor;
    sumShip += shippingMinor;

    const failedSim = !live && item.status === "failed";
    shipments.push({
      shipmentId: item.shipmentId,
      participantRowIds: item.participantRowIds as string[],
      recipientLabel: parseText(item.recipientLabel, 120, "Recipient label"),
      destination,
      ticketCount,
      parcelCount,
      productionMinor,
      shippingMinor,
      totalMinor,
      estimateLabel: estimateLabelFor(line.material, country),
      status: failedSim ? "failed" : "sandbox_mock",
      ...(failedSim
        ? { lastError: typeof item.lastError === "string" && item.lastError.trim() ? item.lastError.trim().slice(0, 200) : "Mock carrier failure (retry available)" }
        : { mockTrackingCode: `SBX-${createHash("sha256").update(item.shipmentId).digest("hex").slice(0, 8).toUpperCase()}` }),
    });
  }

  if (sumTickets > MAX_BULK_TICKETS) throw bad(`Batch exceeds the ${MAX_BULK_TICKETS}-ticket limit.`);
  if ((deliveryMode === "shared" || !physical) && shipments.length !== 1) {
    throw bad("Shared and digital bulk orders require one shipment group.");
  }
  if (physical && deliveryMode === "participant" && shipments.some((shipment) => shipment.participantRowIds.length !== 1)) {
    throw bad("Participant delivery requires one recipient row per shipment.");
  }
  if (line.totalMinor !== sumProd || raw.totalTickets !== sumTickets || raw.productionMinor !== sumProd || raw.shippingMinor !== sumShip || raw.totalMinor !== sumProd + sumShip || sumProd + sumShip !== orderTotalMinor) {
    throw new HttpError(422, "amount_mismatch", "The batch total does not reconcile with its shipments.");
  }
  const totalParticipants = minor(raw.totalParticipants, "Participant count");
  const excludedParticipants = raw.excludedParticipants === undefined ? 0 : minor(raw.excludedParticipants, "Excluded count");
  if (totalParticipants < 1 || totalParticipants > 200 || excludedParticipants > 200) throw bad("Participant counts are out of bounds.");
  if (totalParticipants !== participantRowIds.size) throw bad("Participant count does not match the included shipment rows.");

  return {
    deliveryMode,
    totalParticipants,
    excludedParticipants,
    totalTickets: sumTickets,
    productionMinor: sumProd,
    shippingMinor: sumShip,
    totalMinor: sumProd + sumShip,
    shipments,
  };
}

/** Where the provider sends the buyer back. A live charge is only ever sent to APP_URL, never to a host the request names. */
function returnOrigin(req: Request, environment: "test_mode" | "live_mode"): string {
  if (environment === "live_mode" && !configuredOrigin()) {
    console.error("[payments] live payments need APP_URL; checkout refused");
    throw unavailable();
  }
  return appOrigin(req);
}

const unavailable = () => new HttpError(502, "payment_unavailable", "We couldn't start the payment. Nothing was charged. Try again in a moment.");

/** The browser's id for one checkout attempt: generated once, resent on every retry. Bounded so it is safe to hash and log. */
function parseAttemptId(v: unknown): string | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(v)) throw bad("The checkout attempt id is not valid.");
  return v;
}

/**
 * The order id follows from who is ordering, the attempt and what is in it, so a double submit or a retry of the same
 * attempt lands on the same order (and the same provider idempotency key) instead of creating a second one.
 */
const orderIdFor = (attemptId: string, owner: string, order: Pick<Order, "stubIds" | "totalMinor">) =>
  `ord_${createHash("sha256").update(JSON.stringify([attemptId, owner, order.stubIds, order.totalMinor])).digest("base64url").slice(0, 12)}`;

// Compare only the immutable, normalized terms. Payment and shipment recovery can change after creation.
function replayTerms(order: Omit<Order, "id" | "mode" | "createdAt">) {
  const h = order.handoff;
  const b = order.bulk;
  return JSON.stringify({
    stubIds: order.stubIds,
    lines: order.lines.map(({ title, material, finish, size, totalMinor }) => ({ title, material, finish, size, totalMinor })),
    totalMinor: order.totalMinor,
    currency: order.currency,
    method: order.method,
    email: order.email,
    quoteId: order.quoteId,
    handoff: h && { channel: h.channel, provider: h.provider, summary: h.summary, destinationRef: h.destinationRef, destinationDigest: h.destinationDigest, authorizationId: h.authorizationId, actionId: h.actionId, orderRef: h.orderRef },
    bulk: b && {
      deliveryMode: b.deliveryMode, totalParticipants: b.totalParticipants, excludedParticipants: b.excludedParticipants,
      totalTickets: b.totalTickets, productionMinor: b.productionMinor, shippingMinor: b.shippingMinor, totalMinor: b.totalMinor,
      shipments: b.shipments.map((s) => ({
        shipmentId: s.shipmentId, participantRowIds: s.participantRowIds, recipientLabel: s.recipientLabel,
        destination: { recipient: s.destination.recipient, line1: s.destination.line1, line2: s.destination.line2, city: s.destination.city, region: s.destination.region, postalCode: s.destination.postalCode, country: s.destination.country },
        ticketCount: s.ticketCount, parcelCount: s.parcelCount, productionMinor: s.productionMinor,
        shippingMinor: s.shippingMinor, totalMinor: s.totalMinor,
      })),
    },
  });
}

export const POST = route(async (req: Request) => {
  requireStorage();
  checkOrigin(req);
  limit(`orders:ip:${clientIp(req)}`, 30, 15 * 60_000);
  const body = await readJson(req, 128 * 1024);
  if (!isObject(body)) throw bad("Send { order }.");
  let parsed: ReturnType<typeof parseOrder>;
  try {
    parsed = parseOrder(body.order);
  } catch (e) {
    if (e instanceof HttpError && e.code === "variant_not_orderable") await recordEvent(req, "order_blocked", { code: e.code });
    throw e;
  }
  const attemptId = parseAttemptId(body.attemptId);
  const ctx = await getRequestContext(req);
  requireCapability(ctx, "order.create");
  const account = ctx.actor.kind === "account" ? await accountOf(ctx) : null;
  // A guest order needs an email for the receipt. A signed-in order always uses the account's email.
  if (!account && !parsed.email) throw new HttpError(401, "unauthorized", "Add your email or sign in to place an order.");
  const rawAuth =
    body.orderAuthorization !== undefined
      ? body.orderAuthorization
      : typeof body.authorizationToken === "string"
        ? { token: body.authorizationToken, authorizationId: body.authorizationId }
        : undefined;
  if (rawAuth !== undefined) {
    if (!account) {
      await recordEvent(req, "order_blocked", { code: "unauthorized" }, { ctx });
      throw new HttpError(401, "unauthorized", "Sign in with an emailed link to do that.");
    }
    try {
      parsed.handoff = await verifyAttachedAuthorization(account.id, parsed, rawAuth);
    } catch (e) {
      if (e instanceof HttpError && e.code === "authorization_invalid") {
        await recordEvent(req, "order_blocked", { code: e.code }, { project: parsed.stubIds[0], ctx });
      }
      throw e;
    }
  }
  const email = account?.email ?? (parsed.email as string);
  const provider = providerFor({ lines: parsed.lines, method: parsed.method });
  if (provider && !attemptId) throw bad("Send the checkout attempt id with a paid order.");
  const id = attemptId ? orderIdFor(attemptId, account?.id ?? email.toLowerCase(), parsed) : `ord_${randomBytes(9).toString("base64url")}`;
  // The same attempt again: answer with the order (and its open checkout) the first request made.
  const replay = async () => {
    const found = attemptId ? await getStorage().getOrder(id) : null;
    if (!found || found.accountId !== (account?.id ?? null)) return null;
    // The account email can change independently of the original checkout.
    const replayEmail = account ? found.order.email : email;
    if (replayTerms(found.order) !== replayTerms({ ...parsed, email: replayEmail })) throw new HttpError(409, "checkout_closed", "That checkout has closed. Nothing more was charged. Start again.");
    const status = found.order.payment?.status;
    // A checkout that failed, was cancelled or is held for review can't be paid any more: the client starts a new attempt.
    if (status === "failed" || status === "cancelled" || status === "needs_review") throw new HttpError(409, "checkout_closed", "That checkout has closed. Nothing more was charged. Start again.");
    const open = status === "pending" ? found.order.payment?.checkoutUrl : undefined;
    return json(open ? { order: found.order, checkoutUrl: open } : { order: found.order });
  };
  const again = await replay();
  if (again) return again;
  const order: Order = { ...parsed, email, id, mode: "sandbox", createdAt: new Date().toISOString() };
  // Nothing is stored when a checkout can't be started.
  let checkoutUrl: string | undefined;
  if (provider) {
    const amountMinor = verifiedTotalMinor(order);
    const returnUrl = `${returnOrigin(req, provider.environment)}/payment/return?order=${encodeURIComponent(order.id)}`;
    try {
      const c = await provider.create({ orderId: order.id, amountMinor, email, returnUrl, description: `TicketStub order · ${order.lines.length} ${order.lines.length === 1 ? "item" : "items"}` });
      order.payment = { provider: provider.name, environment: provider.environment, status: "pending", amountMinor, currency: "USD", checkoutSessionId: c.sessionId, checkoutUrl: c.checkoutUrl, updatedAt: new Date().toISOString() };
      checkoutUrl = c.checkoutUrl;
    } catch (e) {
      // A provider that answered badly, or couldn't be reached at all (a network failure or the timeout)
      if (!(e instanceof PaymentError)) throw e;
      console.error(`[payments] ${e.provider} checkout failed: ${e.status}`);
      throw unavailable();
    }
  }
  try {
    await getStorage().createOrder(order, account?.id ?? null, email);
  } catch (e) {
    // A concurrent request for the same attempt stored it first
    const won = await replay();
    if (won) return won;
    throw e;
  }
  // A paid order's receipt is sent once its payment is confirmed (see the provider webhooks), not now.
  if (!checkoutUrl) await sendReceipt(order, account?.id ?? null, email, appOrigin(req));
  // A started checkout is not an order yet: it counts as paid only when the provider's webhook says so (order_paid).
  if (provider && checkoutUrl) {
    await recordEvent(req, "checkout_started", { order: refOf(order.id), lines: order.lines.length, totalMinor: order.totalMinor, provider: provider.name }, { ctx, idempotencyKey: attemptId ? `checkout:${id}` : undefined });
    await recordEvent(req, "handoff_completed", { channel: "checkout", outcome: "created" }, { ctx, idempotencyKey: attemptId ? `handoff_checkout:${id}` : undefined });
  } else {
    await recordEvent(req, "order_placed", { order: refOf(order.id), lines: order.lines.length, totalMinor: order.totalMinor }, { ctx, idempotencyKey: attemptId ? `order:${id}` : undefined });
  }
  return json(checkoutUrl ? { order, checkoutUrl } : { order });
});

export const GET = route(async (req: Request) => {
  requireStorage();
  const ctx = await getRequestContext(req);
  requireCapability(ctx, "order.read");
  const account = await accountOf(ctx);
  return json({ orders: await getStorage().listOrders(account.id, account.email) });
});

export const PATCH = route(async (req: Request) => {
  requireStorage();
  checkOrigin(req);
  limit(`orders-recover:ip:${clientIp(req)}`, 60, 15 * 60_000);
  const ctx = await getRequestContext(req);
  requireCapability(ctx, "order.read");
  const account = await accountOf(ctx);
  const body = await readJson(req, 2048);
  if (!isObject(body) || typeof body.orderId !== "string" || !/^[\w-]{4,64}$/.test(body.orderId) || typeof body.recoverShipmentId !== "string" || !/^[\w-]{1,64}$/.test(body.recoverShipmentId)) {
    throw bad("Send { orderId, recoverShipmentId }.");
  }
  const updated = await getStorage().recoverOrderShipment(body.orderId, account.id, body.recoverShipmentId, (sh) => {
    if (sh.status !== "failed") return null;
    const recovered: OrderShipment = {
      ...sh,
      status: "sandbox_mock",
      mockTrackingCode: `SBX-${createHash("sha256").update(`${body.orderId}:${sh.shipmentId}`).digest("hex").slice(0, 8).toUpperCase()}`,
    };
    delete recovered.lastError;
    return recovered;
  });
  if (!updated) throw notFound();
  return json({ order: updated });
});
