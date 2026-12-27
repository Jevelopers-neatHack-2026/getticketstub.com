import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";
const { addOrder, addOrderStored, loadOrders, OrderBlocked, ORDERS_KEY } = await import("../src/customer/pages/commerce.ts");
const { placeOrder } = await import("../src/customer/account/orders.ts");
const { api } = await import("../src/customer/account/api.ts");
const { markSavingOff } = await import("../src/customer/account/saving.ts");

const line = (material, finish, size) => ({ title: "Event", material, finish, size, totalMinor: 900 });
const draft = (...lines) => ({ stubIds: ["stub"], lines, totalMinor: 900, method: "card" });
const digital = line("digital", "matte", "file");
const preview = line("print", "foil", "classic");
const holo = line("framed", "holo", "framed");
const unknown = line("print", "matte", "file");
const historical = { id: "old", mode: "sandbox", lines: [holo], totalMinor: 900 };

test("both creation helpers enforce each line in demo and live while preserving receipts", () => {
  const originalStorage = globalThis.localStorage;
  const originalDocument = globalThis.document;
  const values = new Map([[ORDERS_KEY, JSON.stringify([historical])]]);
  let writes = 0;
  globalThis.localStorage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { writes++; values.set(key, value); } };
  try {
    for (const mode of ["demo", "live"]) {
      globalThis.document = { documentElement: { dataset: { runtimeMode: mode } } };
      for (const create of [addOrder, addOrderStored]) {
        for (const refused of mode === "live" ? [holo, unknown, preview] : [holo, unknown]) {
          const before = values.get(ORDERS_KEY);
          const beforeWrites = writes;
          assert.throws(() => create(draft(digital, refused)), OrderBlocked);
          assert.equal(writes, beforeWrites);
          assert.equal(values.get(ORDERS_KEY), before);
        }
        const result = create(draft(digital));
        assert.equal((result.order ?? result).lines[0].variantStatus, "orderable");
        if (mode === "demo") {
          const result = create(draft(preview));
          assert.equal((result.order ?? result).lines[0].variantStatus, "preview");
        }
      }
    }
    assert.deepEqual(loadOrders().at(-1), historical);
  } finally {
    if (originalStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = originalStorage;
    if (originalDocument === undefined) delete globalThis.document; else globalThis.document = originalDocument;
  }
});

test("refused placement never writes or calls the orders API, including with saving off", async () => {
  const originalStorage = globalThis.localStorage;
  const originalDocument = globalThis.document;
  const originalOrder = api.order;
  let writes = 0;
  let calls = 0;
  globalThis.document = { documentElement: { dataset: { runtimeMode: "demo" } } };
  globalThis.localStorage = { getItem: () => null, setItem: () => { writes++; } };
  api.order = async () => { calls++; throw new Error("unexpected order API call"); };
  try {
    for (const savingOff of [false, true]) {
      if (savingOff) markSavingOff();
      for (const refused of [holo, unknown]) {
        await assert.rejects(placeOrder(draft(digital, refused), "attempt-12345678"), OrderBlocked);
        assert.equal(writes, 0);
        assert.equal(calls, 0);
      }
    }
  } finally {
    api.order = originalOrder;
    if (originalStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = originalStorage;
    if (originalDocument === undefined) delete globalThis.document; else globalThis.document = originalDocument;
  }
});
