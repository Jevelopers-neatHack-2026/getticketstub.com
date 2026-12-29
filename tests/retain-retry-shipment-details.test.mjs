import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

class Storage {
  data = new Map();
  getItem(key) { return this.data.get(key) ?? null; }
  setItem(key, value) { this.data.set(key, String(value)); }
  removeItem(key) { this.data.delete(key); }
}
globalThis.localStorage = new Storage();
globalThis.sessionStorage = new Storage();
globalThis.window = Object.assign(new EventTarget(), {
  localStorage, sessionStorage,
  location: { origin: "https://example.test", hostname: "example.test", pathname: "/", search: "" },
  matchMedia: () => ({ matches: false }),
});
const runtime = await import("../src/customer/analytics/runtime.ts");
const commerce = await import("../src/customer/pages/commerce.ts");
const orders = await import("../src/customer/account/orders.ts");
const events = [];
const rejected = [];
runtime.configureAnalytics({
  config: { measurementId: "G-TEST000000", environment: "preview", runtimeMode: "demo", debug: false },
  origin: "https://example.test", referrer: "",
  transport: () => ({ load: async () => {}, send: (name, params) => events.push([name, structuredClone(params)]), pause() {}, resume() {} }),
});
runtime.setRejectHandler((name, reason) => rejected.push([name, reason]));
runtime.recordPageView("/wall", "");
runtime.updateConsent("granted");
await new Promise((resolve) => setImmediate(resolve));

const address = (recipient) => ({ recipient, line1: "SEED private street", city: "SEED city", region: "CA", postalCode: "90001", country: "US" });
const shipment = (id, rows, recipient, tickets) => ({ shipmentId: id, participantRowIds: rows, recipientLabel: recipient, destination: address(recipient), ticketCount: tickets, parcelCount: 1, productionMinor: 1000, shippingMinor: 200, totalMinor: 1200, estimateLabel: "estimate", status: "queued" });
const bulk = (mode) => ({ deliveryMode: mode, totalParticipants: 3, excludedParticipants: 1, totalTickets: 3, productionMinor: 2000, shippingMinor: 400, totalMinor: 2400, shipments: mode === "participant" ? [shipment("s1", ["r1"], "SEED recipient one", 1), shipment("s2", ["r2"], "SEED recipient two", 2)] : [shipment("s1", ["r1", "r2"], "SEED organizer", 3)] });
const draft = (extra) => ({ stubIds: ["stub-1"], lines: [{ title: "SEED private title", material: "print", finish: "foil", size: "classic", totalMinor: 2400 }], capabilityVersion: "original-version", totalMinor: 2400, currency: "USD", quoteId: "quote-1", method: "organizer-print", email: "seed@example.test", ...extra });

for (const [name, extra] of [
  ["participant shipping", { bulk: bulk("participant") }],
  ["shared shipping", { bulk: bulk("shared") }],
  ["digital handoff", { lines: [{ title: "SEED private title", material: "digital", finish: "matte", size: "file", totalMinor: 2400 }], handoff: { channel: "digital_delivery", provider: "direct_digital", summary: "SEED delivery", destinationRef: "destination", destinationDigest: "digest", authorizationId: "auth", actionId: "action", orderRef: "ref", authorizedAt: "2026-01-01", expiresAt: "2027-01-01" } }],
]) {
  test(`retry retains original request for ${name}`, async () => {
    localStorage.data.clear();
    events.length = 0;
    const bodies = [];
    globalThis.fetch = async (path, init) => {
      assert.equal(path, "/api/orders");
      assert.equal(init.method, "POST");
      bodies.push(JSON.parse(init.body));
      if (bodies.length < 3) throw new TypeError("SEED private failure");
      return Response.json({ order: { ...draft(extra), id: "server-id", mode: "sandbox", createdAt: "server-time" } });
    };
    const original = draft(extra);
    let placed = await orders.placeOrder(original, "attempt_1234567890");
    assert.equal(placed.receipt, false);
    assert.equal(commerce.loadOrders().length, 1);
    placed = await orders.resendOrder(placed);
    assert.equal(placed.receipt, false);
    assert.equal(commerce.loadOrders().length, 1);
    placed = await orders.resendOrder(placed);
    assert.equal(placed.receipt, true);
    assert.equal(commerce.loadOrders().length, 1);
    assert.deepEqual(bodies, Array(3).fill({ order: original, attemptId: "attempt_1234567890" }));
    for (const { order } of bodies) for (const key of ["id", "mode", "createdAt", "payment"]) assert.equal(Object.hasOwn(order, key), false);
    const retry = events.filter(([event]) => event === "sandbox_order_retry").map(([, fields]) => ({ result: fields.result, error_code: fields.error_code, capability: fields.capability }));
    assert.deepEqual(retry, [{ result: "local", error_code: "network", capability: "sandbox" }, { result: "server", error_code: undefined, capability: "sandbox" }]);
    assert.deepEqual(rejected, []);
    assert.doesNotMatch(JSON.stringify(events), /SEED|seed@example\.test/);
  });
}

test("legacy retry objects exclude receipt and payment state", async () => {
  localStorage.data.clear();
  let body;
  globalThis.fetch = async (_path, init) => {
    body = JSON.parse(init.body);
    throw new TypeError("offline");
  };
  const order = { ...draft({ bulk: bulk("participant") }), id: "local-id", mode: "sandbox", createdAt: "local-time", payment: { status: "paid" } };
  await orders.resendOrder({ order, receipt: false, attemptId: "attempt_1234567890" });
  assert.deepEqual(body, { order: draft({ bulk: bulk("participant") }), attemptId: "attempt_1234567890" });
  assert.deepEqual(commerce.loadOrders(), []);
});
