import assert from "node:assert/strict";
import { test, after } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/server/receipt") return { url: "data:text/javascript,export async function sendReceipt(){globalThis.receipts++}", shortCircuit: true };
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      for (const ext of [".ts", ".tsx"]) {
        const file = fileURLToPath(new URL(`../src/${specifier.slice(2)}${ext}`, import.meta.url));
        if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
      }
    }
    if (specifier.startsWith(".") && context.parentURL) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    return nextLoad(url, context);
  },
});
const dir = mkdtempSync(join(tmpdir(), "order-replay-"));
after(() => rmSync(dir, { recursive: true, force: true }));
Object.assign(process.env, { TICKETSTUB_DB: join(dir, "db.sqlite"), TICKETSTUB_FILES: join(dir, "files"), APP_URL: "https://getticketstub.test", TICKETSTUB_RUNTIME_MODE: "sandbox", DODO_PAYMENTS_API_KEY: "fixture", DODO_PAYMENTS_WEBHOOK_KEY: "fixture", DODO_PAYMENTS_PRODUCT_ID: "fixture", DODO_PAYMENTS_ENVIRONMENT: "test_mode" });
delete process.env.STRIPE_SECRET_KEY;
globalThis.receipts = 0;
let providerCalls = 0;
globalThis.fetch = async () => { providerCalls++; return Response.json({ checkout_url: "https://checkout.example.test/session", session_id: "session_1" }); };
const { POST } = await import("../src/app/api/orders/route.ts");
const { getStorage } = await import("../src/server/index.ts");
const store = getStorage();
const digital = (attemptId) => ({ attemptId, order: { stubIds: ["stub_1"], lines: [{ title: "Show", material: "digital", finish: "matte", size: "file", totalMinor: 900 }], totalMinor: 900, method: "card", email: "buyer@example.test" } });
async function post(body, headers = {}) {
  const res = await POST(new Request("https://getticketstub.test/api/orders", { method: "POST", headers: { ...headers, origin: "https://getticketstub.test", "content-type": "application/json" }, body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
}
const conflict = (r) => { assert.equal(r.status, 409); assert.equal(r.body.error.code, "checkout_closed"); };

test("paid checkout retries compare all normalized terms before returning the order", async () => {
  const input = digital("attempt-digital-replay-01");
  const first = await post(input);
  assert.equal(first.status, 200);
  assert.equal(providerCalls, 1);
  assert.equal((await post(input)).body.order.id, first.body.order.id);
  for (const change of [
    (o) => { o.lines[0].finish = "foil"; },
    (o) => { o.lines[0].title = "Other"; },
    (o) => { o.quoteId = "another-quote"; },
    (o) => { o.handoff = { channel: "digital_delivery", provider: "direct_digital", destinationRef: "destination-1" }; },
  ]) {
    const other = structuredClone(input); change(other.order);
    conflict(await post(other));
  }
  assert.equal(providerCalls, 1);
  assert.equal(globalThis.receipts, 0);
  await store.updateOrderPayment(first.body.order.id, (o) => ({ ...o.payment, status: "paid", updatedAt: "later" }));
  const paid = await post(input);
  assert.equal(paid.status, 200);
  assert.equal(paid.body.order.payment.status, "paid");
  assert.equal(paid.body.checkoutUrl, undefined);
  assert.equal(providerCalls, 1);
  assert.equal(globalThis.receipts, 0);
});

function bulk(attemptId) {
  return { attemptId, order: { stubIds: ["stub_bulk"], lines: [{ title: "Batch", material: "card", finish: "matte", size: "classic", totalMinor: 2900 }], totalMinor: 3500, method: "organizer-print", email: "buyer@example.test", bulk: { deliveryMode: "shared", totalParticipants: 1, excludedParticipants: 0, totalTickets: 1, productionMinor: 2900, shippingMinor: 600, totalMinor: 3500, shipments: [{ shipmentId: "s1", participantRowIds: ["p1"], recipientLabel: "Buyer", destination: { line1: "10 Main St", city: "Austin", region: "TX", postalCode: "78701", country: "US" }, ticketCount: 1, productionMinor: 2900, shippingMinor: 600, totalMinor: 3500, status: "failed" }] } } };
}

test("bulk retry accepts normalized address and ignores recovery status but refuses changed delivery", async () => {
  const input = bulk("attempt-bulk-replay-0001");
  const first = await post(input);
  assert.equal(first.status, 200);
  const receiptCount = globalThis.receipts;
  const normalized = structuredClone(input);
  normalized.order.bulk.shipments[0].destination.country = "United States";
  normalized.order.bulk.shipments[0].status = "queued";
  assert.equal((await post(normalized)).body.order.id, first.body.order.id);
  const changed = structuredClone(input);
  changed.order.bulk.shipments[0].destination.line1 = "20 Main St";
  conflict(await post(changed));
  const resized = structuredClone(input);
  resized.order.lines[0].size = "stamp";
  conflict(await post(resized));
  assert.equal(globalThis.receipts, receiptCount);
  assert.equal(providerCalls, 1);
});

test("create collision returns only matching stored terms without a second receipt", async () => {
  const input = bulk("attempt-bulk-collision-01");
  const first = await post(input);
  assert.equal(first.status, 200);
  const receiptCount = globalThis.receipts;
  const originalGet = store.getOrder;
  async function collide(body) {
    let firstLookup = true;
    store.getOrder = async function (...args) { if (firstLookup) { firstLookup = false; return null; } return originalGet.apply(this, args); };
    try { return await post(body); } finally { store.getOrder = originalGet; }
  }
  assert.equal((await collide(input)).body.order.id, first.body.order.id);
  const changed = structuredClone(input);
  changed.order.bulk.shipments[0].destination.city = "Dallas";
  conflict(await collide(changed));
  assert.equal(globalThis.receipts, receiptCount);
  assert.equal(providerCalls, 1);
});

test("signed-in retries keep the original checkout email after an account email change", async () => {
  const { hashToken } = await import("../src/server/crypto.ts");
  const now = Date.now();
  const account = await store.findOrCreateAccount("original@example.test", now);
  const token = crypto.randomUUID();
  await store.createSession(hashToken(token), account.id, now, now + 3600_000);
  const headers = { cookie: `ts_session=${token}` };
  const input = digital("attempt-account-replay-01");
  const first = await post(input, headers);
  assert.equal(first.status, 200);
  assert.equal(first.body.order.email, account.email);
  assert.ok(first.body.checkoutUrl);
  const calls = providerCalls;
  const receipts = globalThis.receipts;

  assert.equal(await store.changeEmail(account.id, "changed@example.test"), "changed");
  const pending = await post(input, headers);
  assert.equal(pending.status, 200);
  assert.deepEqual(pending.body, first.body);

  const { id } = first.body.order;
  await store.updateOrderPayment(id, (o) => ({ ...o.payment, status: "paid", updatedAt: "later" }));
  const paid = await post(input, headers);
  assert.equal(paid.status, 200);
  assert.equal(paid.body.order.id, id);
  assert.equal(paid.body.order.email, account.email);
  assert.equal(paid.body.order.payment.status, "paid");
  assert.equal(paid.body.checkoutUrl, undefined);
  input.order.lines[0].finish = "foil";
  conflict(await post(input, headers));
  assert.equal(providerCalls, calls);
  assert.equal(globalThis.receipts, receipts);
});

test("retries preserve paid orders when server-derived catalog metadata changes", async () => {
  const input = digital("attempt-old-catalog-0001");
  const first = await post(input);
  assert.equal(first.status, 200);
  await store.updateOrderPayment(first.body.order.id, (o) => ({ ...o.payment, status: "paid", updatedAt: "later" }));
  const calls = providerCalls;
  const receipts = globalThis.receipts;
  const originalGet = store.getOrder;
  let skipFirst = false;
  let oldField = "version";
  store.getOrder = async function (...args) {
    if (skipFirst) { skipFirst = false; return null; }
    const found = await originalGet.apply(this, args);
    if (found) {
      if (oldField === "version") found.order.capabilityVersion = "previous-version";
      else found.order.lines[0].variantStatus = "previous-status";
    }
    return found;
  };
  try {
    for (oldField of ["version", "status"]) {
      for (const collision of [false, true]) {
        skipFirst = collision;
        const replay = await post(input);
        assert.equal(replay.status, 200);
        assert.equal(replay.body.order.id, first.body.order.id);
        if (oldField === "version") assert.equal(replay.body.order.capabilityVersion, "previous-version");
        else assert.equal(replay.body.order.lines[0].variantStatus, "previous-status");
        assert.equal(replay.body.order.payment.status, "paid");
        assert.equal(replay.body.checkoutUrl, undefined);
      }
    }
    const changed = structuredClone(input);
    changed.order.lines[0].finish = "foil";
    conflict(await post(changed));
  } finally { store.getOrder = originalGet; }
  // A collision can reach the provider before detecting the stored order.
  assert.equal(providerCalls, calls + 2);
  assert.equal(globalThis.receipts, receipts);
});

test("bulk replay ignores historical delivery estimate text", async () => {
  const input = bulk("attempt-old-estimate-0001");
  const first = await post(input);
  assert.equal(first.status, 200);
  const originalGet = store.getOrder;
  store.getOrder = async function (...args) {
    const found = await originalGet.apply(this, args);
    if (found) found.order.bulk.shipments[0].estimateLabel = "previous estimate";
    return found;
  };
  try {
    const replay = await post(input);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.order.bulk.shipments[0].estimateLabel, "previous estimate");
    const changed = structuredClone(input);
    changed.order.bulk.shipments[0].destination.city = "Dallas";
    conflict(await post(changed));
  } finally { store.getOrder = originalGet; }
});
