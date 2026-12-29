import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import "./analytics-hooks.mjs";
import ts from "typescript";

class Storage {
  rows = new Map();
  getItem(key) { return this.rows.get(key) ?? null; }
  setItem(key, value) { this.rows.set(key, String(value)); }
  removeItem(key) { this.rows.delete(key); }
  clear() { this.rows.clear(); }
}

const storage = new Storage();
globalThis.localStorage = storage;
globalThis.window = Object.assign(new EventTarget(), {
  localStorage: storage,
  location: { origin: "https://example.test", hostname: "example.test", pathname: "/", search: "", assign() {} },
  matchMedia: () => ({ matches: false }),
});

const commerce = await import("../src/customer/pages/commerce.ts");
const { readOrderReply } = await import("../src/customer/account/order-reply.ts");
const orders = await import("../src/customer/account/orders.ts");

const draft = () => ({
  stubIds: ["stub-reply-test"],
  lines: [{ title: "Ticket", material: "digital", finish: "matte", size: "file", totalMinor: 900 }],
  totalMinor: 900,
  currency: "USD",
  quoteId: "quote-reply-test",
  method: "card",
  email: "buyer@example.test",
});
const serverOrder = (overrides = {}) => ({
  ...draft(), id: "order-reply-test", mode: "sandbox", createdAt: "2026-01-01T00:00:00.000Z", ...overrides,
});

function authorizedFlowHarness(fetchImpl) {
  const assigned = [];
  let cursor = 0;
  const cells = [];
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in cells)) cells[index] = typeof initial === "function" ? initial() : initial;
      return [cells[index], (next) => { cells[index] = typeof next === "function" ? next(cells[index]) : next; }];
    },
    useRef(initial) {
      const index = cursor++;
      return cells[index] ??= { current: initial };
    },
  };
  class ApiError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }
  const modules = {
    react,
    "@/customer/feedback-messages/messages": {
      codeOf: (error) => error?.code ?? "unavailable",
      messageFor: (code) => ({ message: code }),
    },
    "@/customer/feedback-messages/progress": { useProgress: () => ({ state: {}, run: (operation) => Promise.resolve().then(operation) }) },
    "@/customer/pages/commerce": {
      ...commerce,
      boundAuthorizationMatches: () => true,
      handoffSummaryFor: (_material, values) => ({ channel: "physical_fulfillment", provider: values.provider, destinationRef: values.destinationRef, destinationDigest: values.destinationDigest, authorizationId: values.authorizationId, actionId: values.actionId, orderRef: values.orderRef, authorizedAt: values.authorizedAt, expiresAt: values.expiresAt }),
    },
    "@/customer/flows/events": { count: (value) => value, errorCode: (error) => error?.code ?? "unknown", flow() {} },
    "./api": { ApiError },
    "./order-reply": { readOrderReply },
    "./orders": {
      isPayable: () => true,
      newAttemptId: () => "attempt_authorized_reply_1234",
      goToCheckout: (placed) => {
        if (!placed.checkoutUrl) return false;
        assigned.push(placed.checkoutUrl);
        return true;
      },
      reportOrder() {},
    },
    "./saving": { SAVING_OFF_CODE: "storage_unavailable", isSavingOff: () => false, markSavingOff() {} },
  };
  const source = readFileSync(new URL("../src/customer/account/useOrderFlow.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    require: (name) => modules[name],
    fetch: fetchImpl,
    crypto: { randomUUID: () => "attempt_authorized_reply_1234" },
  });
  const render = () => { cursor = 0; return exports.useOrderFlow(); };
  const flow = render();
  const auth = { authorizationId: "auth-reply-test", actionId: "action-reply-test", token: "token", orderRef: "order-ref", provider: "sandbox", material: "digital", destination: { ref: "destination-ref", digest: "digest" }, issuedAt: "2026-01-01T00:00:00.000Z", expiresAt: "2027-01-01T00:00:00.000Z" };
  const authInput = { requireAuthorization: true, isCurrent: () => true, stubId: "stub-reply-test", expectedVersionId: "version-reply-test", material: "digital", finish: "matte", size: "file", quantity: 1, provider: "sandbox", quote: { id: "quote-reply-test", amountMinor: 900, currency: "USD" }, destination: { ref: "destination-ref", digest: "digest" }, capabilityVersion: "capability-reply-test", existing: auth };
  return { flow, render, authInput, assigned };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("order reply reader accepts a complete matching sandbox reply and hosted checkout", () => {
  const expected = draft();
  const url = "https://checkout.example.test/session";
  assert.deepEqual(readOrderReply({ order: serverOrder(), checkoutUrl: url }, expected), { order: serverOrder(), checkoutUrl: url });
});

test("order reply reader rejects absent orders and inconsistent submitted terms", () => {
  const expected = draft();
  for (const reply of [
    {},
    { order: {} },
    { order: serverOrder({ id: "" }) },
    { order: serverOrder({ lines: [] }) },
    { order: serverOrder({ totalMinor: 901 }) },
    { order: serverOrder({ currency: "EUR" }) },
    { order: serverOrder({ method: "gift-print" }) },
    { order: serverOrder({ quoteId: "other-quote" }) },
    { order: serverOrder({ lines: [{ ...expected.lines[0], totalMinor: 901 }] }) },
  ]) assert.throws(() => readOrderReply(reply, expected));
});

test("malformed hosted destinations are rejected before the order can settle", async () => {
  storage.clear();
  const payable = draft();
  const priorFetch = globalThis.fetch;
  for (const checkoutUrl of ["/checkout", "http://checkout.example.test/session", "https://user:pass@checkout.example.test/session", "not a url"]) {
    globalThis.fetch = async () => Response.json({ order: serverOrder(), checkoutUrl });
    const placed = await orders.placeOrder(payable, "attempt_reply_test_1234");
    assert.equal(placed.checkoutUrl, undefined);
    assert.ok(placed.code);
    assert.deepEqual(commerce.loadOrders(), [], "an unconfirmed payable order is removed from local storage");
  }
  globalThis.fetch = priorFetch;
});

test("matching hosted checkout and matching sandbox order are accepted on first submission and retry", async () => {
  storage.clear();
  const priorFetch = globalThis.fetch;
  let response = { order: serverOrder(), checkoutUrl: "https://checkout.example.test/session" };
  globalThis.fetch = async () => Response.json(response);
  const hosted = await orders.placeOrder(draft(), "attempt_reply_hosted_1234");
  assert.equal(hosted.checkoutUrl, response.checkoutUrl);
  assert.equal(hosted.receipt, false);

  response = {};
  const uncertain = await orders.placeOrder(draft(), "attempt_reply_retry_1234");
  assert.ok(uncertain.code);
  assert.equal(uncertain.attemptId, "attempt_reply_retry_1234");
  const attempts = [];
  globalThis.fetch = async (_path, init) => {
    attempts.push(JSON.parse(init.body).attemptId);
    return Response.json({ order: serverOrder({ id: "order-recovered-test" }) });
  };
  const recovered = await orders.resendOrder(uncertain);
  assert.equal(recovered.order.id, "order-recovered-test");
  assert.deepEqual(attempts, [uncertain.attemptId]);
  globalThis.fetch = priorFetch;
});

test("authorized placement validates replies before success or hosted navigation", async () => {
  storage.clear();
  const invalid = authorizedFlowHarness(async (_path, init) => {
    const body = JSON.parse(init.body);
    return Response.json({ order: { ...body.order, totalMinor: body.order.totalMinor + 1 } });
  });
  let successes = 0;
  invalid.flow.place(draft(), () => successes++, invalid.authInput);
  await tick();
  await tick();
  assert.equal(successes, 0);
  assert.deepEqual(invalid.assigned, []);

  const valid = authorizedFlowHarness(async (_path, init) => {
    const body = JSON.parse(init.body);
    return Response.json({ order: { ...body.order, id: "authorized-order-reply-test", mode: "sandbox", createdAt: "2026-01-01T00:00:00.000Z" }, checkoutUrl: "https://checkout.example.test/authorized" });
  });
  valid.flow.place(draft(), () => successes++, valid.authInput);
  await tick();
  await tick();
  assert.deepEqual(valid.assigned, ["https://checkout.example.test/authorized"]);
  assert.equal(successes, 0, "a hosted checkout does not run the success callback");
});

test("authorized retries retain the attempt and validate sandbox or hosted replies", async () => {
  storage.clear();
  const attempts = [];
  let reply = {};
  const sandbox = authorizedFlowHarness(async (_path, init) => {
    const body = JSON.parse(init.body);
    attempts.push(body.attemptId);
    if (reply === "sandbox") return Response.json({ order: { ...body.order, id: "authorized-recovered-sandbox", mode: "sandbox", createdAt: "2026-01-01T00:00:00.000Z" } });
    if (reply === "hosted") return Response.json({ order: { ...body.order, id: "authorized-recovered-hosted", mode: "sandbox", createdAt: "2026-01-01T00:00:00.000Z" }, checkoutUrl: "https://checkout.example.test/recovered" });
    return Response.json({ order: { ...body.order, totalMinor: body.order.totalMinor + 1 } });
  });
  sandbox.flow.place(draft(), undefined, sandbox.authInput);
  await tick();
  await tick();
  sandbox.render().retry();
  reply = "sandbox";
  await tick();
  await tick();
  assert.deepEqual(attempts, ["attempt_authorized_reply_1234", "attempt_authorized_reply_1234"]);
  assert.deepEqual(sandbox.assigned, []);

  storage.clear();
  const hostedAttempts = [];
  let hostedReply = false;
  const hosted = authorizedFlowHarness(async (_path, init) => {
    const body = JSON.parse(init.body);
    hostedAttempts.push(body.attemptId);
    if (!hostedReply) return Response.json({});
    return Response.json({ order: { ...body.order, id: "authorized-recovered-hosted", mode: "sandbox", createdAt: "2026-01-01T00:00:00.000Z" }, checkoutUrl: "https://checkout.example.test/recovered" });
  });
  hosted.flow.place(draft(), undefined, hosted.authInput);
  await tick();
  await tick();
  hosted.render().retry();
  hostedReply = true;
  await tick();
  await tick();
  assert.deepEqual(hostedAttempts, ["attempt_authorized_reply_1234", "attempt_authorized_reply_1234"]);
  assert.deepEqual(hosted.assigned, ["https://checkout.example.test/recovered"]);
});
