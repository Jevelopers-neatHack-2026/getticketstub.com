import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import "./analytics-hooks.mjs";
const { addOrderStored, addToCart, CART_KEY, dropOrder, loadCart, loadOrders, ORDERS_KEY, restoreCartItem, saveCart, updateSeat } = await import("../src/customer/pages/commerce.ts");

const originalStorage = globalThis.localStorage;
afterEach(() => { if (originalStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = originalStorage; });
const item = { id: "one", stubId: "stub-one", title: "Event", material: "digital", finish: "matte", size: "file", unitMinor: 900, seats: [{ name: "Guest", claimed: false }], addedAt: "2026-01-01" };
const draft = { stubIds: ["stub-one"], lines: [{ title: "Event", material: "digital", finish: "matte", size: "file", totalMinor: 900 }], totalMinor: 900, method: "card" };
function storage(key, raw, throws = false) {
  const values = new Map([[key, raw]]); let writes = 0; let failRead = throws;
  globalThis.localStorage = { getItem(k) { if (failRead) throw new DOMException("private record", "SecurityError"); return values.get(k) ?? null; }, setItem(k, v) { writes++; values.set(k, v); } };
  return { values, get writes() { return writes; }, recover() { failRead = false; } };
}

for (const raw of ['[{"id":"old"}]', '{broken', '', 'null', '{}', '42', '"text"']) {
  for (const throwing of [false, true]) {
    if (!throwing && raw.startsWith('[{')) continue;
    test(`cart refuses unreadable root ${JSON.stringify(raw)} (throw=${throwing})`, () => {
      const s = storage(CART_KEY, raw, throwing);
      assert.deepEqual(loadCart(), []);
      assert.equal(saveCart([item]), false);
      assert.equal(addToCart(item), false);
      assert.equal(restoreCartItem(item, 0), false);
      assert.equal(updateSeat("one", 0, { decision: "drop" }), false);
      assert.equal(s.writes, 0);
      assert.equal(s.values.get(CART_KEY), raw);
    });
    test(`orders refuse unreadable root ${JSON.stringify(raw)} (throw=${throwing})`, () => {
      const s = storage(ORDERS_KEY, raw, throwing);
      assert.deepEqual(loadOrders(), []);
      assert.equal(addOrderStored(draft).stored, false);
      assert.equal(dropOrder("old"), undefined);
      assert.equal(s.writes, 0);
      assert.equal(s.values.get(ORDERS_KEY), raw);
    });
  }
}

test("recovery retries against existing cart and receipts", () => {
  const s = storage(CART_KEY, JSON.stringify([item]), true);
  assert.equal(addToCart({ ...item, id: "two", stubId: "two" }), false);
  s.recover();
  assert.equal(addToCart({ ...item, id: "two", stubId: "two" }), true);
  assert.deepEqual(loadCart().map((x) => x.id), ["one", "two"]);
  s.values.set(ORDERS_KEY, JSON.stringify([{ id: "old", lines: [] }]));
  assert.equal(addOrderStored(draft).stored, true);
  assert.equal(loadOrders()[1].id, "old");
  dropOrder("old");
  assert.equal(loadOrders().length, 1);
});

test("missing cart and receipt keys allow new records", () => {
  const s = storage(CART_KEY, null);
  s.values.delete(CART_KEY);
  assert.equal(addToCart(item), true);
  assert.deepEqual(loadCart(), [item]);
  assert.equal(addOrderStored(draft).stored, true);
  assert.equal(loadOrders().length, 1);
});

test("receipt read failure can recover without losing the earlier receipt", () => {
  const s = storage(ORDERS_KEY, JSON.stringify([{ id: "old", lines: [] }]), true);
  assert.equal(addOrderStored(draft).stored, false);
  dropOrder("old");
  s.recover();
  assert.equal(addOrderStored(draft).stored, true);
  assert.equal(loadOrders()[1].id, "old");
});

test("write failures keep existing cart and receipt outcomes truthful", () => {
  const s = storage(CART_KEY, JSON.stringify([item]));
  s.values.set(ORDERS_KEY, JSON.stringify([{ id: "old", lines: [] }]));
  globalThis.localStorage.setItem = () => { throw new DOMException("private record", "QuotaExceededError"); };
  assert.equal(addToCart({ ...item, stubId: "new" }), false);
  assert.equal(addOrderStored(draft).stored, false);
  assert.deepEqual(loadCart(), [item]);
  assert.equal(loadOrders()[0].id, "old");
});
