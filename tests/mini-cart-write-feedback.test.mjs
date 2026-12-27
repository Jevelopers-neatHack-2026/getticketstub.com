import assert from "node:assert/strict";
import { test } from "node:test";
import { createMiniCartMutations } from "../src/customer/cart/mini-cart-mutations.ts";

function harness(initial) {
  let cart = initial.slice();
  let refuse = false;
  let view = { removed: null, error: null };
  const notices = [], effects = [], timers = [];
  const controller = createMiniCartMutations({
    load: () => cart.slice(),
    save: (next) => { if (refuse) return false; cart = next; return true; },
    publish: (next) => { view = next; },
    announce: (message) => notices.push(message),
    onRemove: (item) => effects.push(`remove:${item.id}`),
    onRestore: () => effects.push("restore"),
    schedule: (fn) => { const timer = { fn, cancelled: false }; timers.push(timer); return timer; },
    cancel: (timer) => { timer.cancelled = true; },
  });
  return { controller, notices, effects, timers, get cart() { return cart; }, set cart(value) { cart = value; }, get view() { return view; }, set refuse(value) { refuse = value; } };
}
const a = { id: "a", title: "First" }, b = { id: "b", title: "Second" }, c = { id: "c", title: "Third" };

test("refused removal keeps the line and reports failure without success effects", () => {
  const h = harness([a, b]); h.refuse = true;
  h.controller.remove(a);
  assert.deepEqual(h.cart, [a, b]);
  assert.equal(h.view.removed, null);
  assert.match(h.view.error, /could not remove/i);
  assert.match(h.notices.at(-1), /could not remove/i);
  assert.deepEqual(h.effects, []);
});

test("refused undo remains retryable even if its old timer fires", () => {
  const h = harness([a, b]); h.controller.remove(a);
  const oldTimer = h.timers[0]; h.refuse = true; h.controller.undo();
  assert.deepEqual(h.cart, [b]);
  assert.equal(h.view.removed.item, a);
  assert.match(h.view.error, /could not restore/i);
  assert.match(h.notices.at(-1), /could not restore/i);
  assert.deepEqual(h.effects, ["remove:a"]);
  oldTimer.fn();
  assert.equal(h.view.removed.item, a);
  h.refuse = false; h.controller.undo();
  assert.deepEqual(h.cart, [a, b]);
  assert.equal(h.view.removed, null);
  assert.deepEqual(h.effects, ["remove:a", "restore"]);
});

test("a second removal gets its own dismissal timer", () => {
  const h = harness([a, b, c]); h.controller.remove(a);
  const first = h.timers[0]; h.controller.remove(b);
  assert.equal(first.cancelled, true);
  first.fn();
  assert.equal(h.view.removed.item, b);
  h.timers[1].fn();
  assert.equal(h.view.removed, null);
});

test("undo restores the original position and preserves a newer line with the same ID", () => {
  const h = harness([a, b, c]); h.controller.remove(b); h.controller.undo();
  assert.deepEqual(h.cart, [a, b, c]);
  h.controller.remove(b);
  const newer = { ...b, title: "Newer" }; h.cart = [a, c, newer];
  h.controller.undo();
  assert.deepEqual(h.cart, [a, c, newer]);
  assert.equal(h.view.removed, null);
});

test("a refused second removal leaves the first undo available", () => {
  const h = harness([a, b]); h.controller.remove(a); h.refuse = true;
  h.controller.remove(b);
  assert.deepEqual(h.cart, [b]);
  assert.equal(h.view.removed.item, a);
  assert.deepEqual(h.effects, ["remove:a"]);
  assert.match(h.view.error, /could not remove/i);
});

test("closing the sheet retains a failed restore retry", () => {
  const h = harness([a]); h.controller.remove(a); h.refuse = true; h.controller.undo();
  h.controller.dismiss();
  assert.equal(h.view.removed.item, a);
  assert.match(h.view.error, /could not restore/i);
});
