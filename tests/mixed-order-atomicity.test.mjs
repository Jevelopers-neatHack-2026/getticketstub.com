import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";

const src = fileURLToPath(new URL("../src/", import.meta.url));
registerHooks({
  resolve(specifier, context, next) {
    const target = specifier.startsWith("@/") ? pathToFileURL(join(src, specifier.slice(2))).href : specifier;
    try { return next(target, context); } catch (error) {
      if (!/^(\.|file:)/.test(target)) throw error;
      for (const extension of [".ts", "/index.ts"]) {
        try { return next(target + extension, context); } catch { /* try the next extension */ }
      }
      throw error;
    }
  },
});

const commerce = await import("../src/customer/pages/commerce.ts");
const capabilities = await import("../src/customer/pages/capabilities.ts");

class MemoryStorage {
  values = new Map();
  writes = 0;
  refuseWrites = false;

  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) {
    this.writes++;
    if (this.refuseWrites) throw Object.assign(new Error("storage full"), { name: "QuotaExceededError" });
    this.values.set(key, String(value));
  }
}

const legacy = {
  id: "sbx_legacy", mode: "sandbox", createdAt: "2026-10-09T10:00:00.000Z",
  stubIds: ["old"], lines: [{ title: "Old receipt", material: "framed", size: "framed", finish: "holo", totalMinor: 9500 }],
  totalMinor: 9500, currency: "USD", method: "card", quoteId: "old-quote",
};
const rawLegacy = JSON.stringify([legacy], null, 2);
const digital = { title: "Digital", material: "digital", size: "file", finish: "matte", totalMinor: 900, variantStatus: "unavailable" };
const foil = { title: "Digital foil", material: "digital", size: "file", finish: "foil", totalMinor: 900, variantStatus: "preview" };
const preview = { title: "Print preview", material: "print", size: "classic", finish: "matte", totalMinor: 4900, variantStatus: "orderable" };
const unavailable = { title: "Print holo", material: "print", size: "classic", finish: "holo", totalMinor: 4900, variantStatus: "orderable" };
const unknown = { title: "Unknown pairing", material: "framed", size: "classic", finish: "matte", totalMinor: 8900, variantStatus: "orderable" };
const draft = (lines) => ({ stubIds: ["new"], lines, totalMinor: lines.reduce((sum, line) => sum + line.totalMinor, 0), method: "card" });

let storage;
let originals;
beforeEach(() => {
  originals = {
    storage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
    document: Object.getOwnPropertyDescriptor(globalThis, "document"),
    fetch: Object.getOwnPropertyDescriptor(globalThis, "fetch"),
    mode: process.env.TICKETSTUB_RUNTIME_MODE,
    publicMode: process.env.NEXT_PUBLIC_TICKETSTUB_RUNTIME_MODE,
  };
  storage = new MemoryStorage();
  storage.values.set(commerce.ORDERS_KEY, rawLegacy);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: storage });
  Object.defineProperty(globalThis, "document", { configurable: true, writable: true, value: undefined });
  Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: () => { throw new Error("network forbidden"); } });
  delete process.env.NEXT_PUBLIC_TICKETSTUB_RUNTIME_MODE;
  process.env.TICKETSTUB_RUNTIME_MODE = "live";
});
afterEach(() => {
  for (const [name, descriptor] of [["localStorage", originals.storage], ["document", originals.document], ["fetch", originals.fetch]]) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  }
  for (const [key, value] of [["TICKETSTUB_RUNTIME_MODE", originals.mode], ["NEXT_PUBLIC_TICKETSTUB_RUNTIME_MODE", originals.publicMode]]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

for (const [label, line, expectedStatus] of [["preview print", preview, "preview"], ["unavailable finish", unavailable, "unavailable"], ["unknown pairing", unknown, undefined]]) {
  for (const blockedFirst of [false, true]) {
    test(`live mixed order blocks ${label} ${blockedFirst ? "before" : "after"} digital without writing`, () => {
      assert.equal(capabilities.variantFor(digital.material, digital.size, digital.finish)?.status, "orderable");
      assert.equal(capabilities.variantFor(line.material, line.size, line.finish)?.status, expectedStatus);
      assert.throws(() => commerce.addOrderStored(draft(blockedFirst ? [line, digital] : [digital, line])), commerce.OrderBlocked);
      assert.equal(storage.writes, 0);
      assert.equal(storage.getItem(commerce.ORDERS_KEY), rawLegacy);
      assert.deepEqual(commerce.loadOrders(), [legacy]);
    });
  }
}

function assertPersisted(lines) {
  const expectedLines = lines.map((line) => ({
    ...line,
    variantStatus: capabilities.variantFor(line.material, line.size, line.finish).status,
  }));
  const result = commerce.addOrderStored(draft(lines));
  assert.equal(result.stored, true);
  assert.equal(storage.writes, 1);
  assert.equal(result.order.mode, "sandbox");
  assert.equal(result.order.capabilityVersion, capabilities.CAPABILITY_VERSION);
  const reloaded = commerce.loadOrders();
  assert.deepEqual(reloaded[0].lines, expectedLines);
  assert.deepEqual(reloaded, [result.order, legacy]);
}

test("live digital pair persists with current per-line statuses and retains the legacy receipt", () => {
  const lines = [digital, foil];
  assertPersisted(lines);
});

test("demo mixed order persists a preview with current per-line statuses and retains the legacy receipt", () => {
  process.env.TICKETSTUB_RUNTIME_MODE = "demo";
  const lines = [digital, preview];
  assertPersisted(lines);
});

test("a refused storage write reports stored false and leaves the legacy receipt intact", () => {
  storage.refuseWrites = true;
  const result = commerce.addOrderStored(draft([digital, foil]));
  assert.equal(result.stored, false);
  assert.equal(storage.writes, 1);
  assert.equal(storage.getItem(commerce.ORDERS_KEY), rawLegacy);
  assert.deepEqual(commerce.loadOrders(), [legacy]);
});
