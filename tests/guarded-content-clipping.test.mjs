import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const { measureContentClipping } = await import("../src/customer/studio/facts/fit.ts");

const rect = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
const bounds = rect(0, 0, 100, 100);

function element({ box = bounds, fragments = [box], display = "block", visibility = "visible", overflowX = "visible", overflowY = "visible", parent = null, guard, safe = false, programme, rendered = true, scrollHeight = 20 } = {}) {
  return {
    parentElement: parent,
    dataset: { clipGuard: guard, programmeOverflow: programme },
    textContent: "Example text",
    style: { display, visibility, overflowX, overflowY },
    scrollHeight, clientHeight: 20, scrollWidth: 40, clientWidth: 40,
    fragments,
    hasAttribute: (name) => name === "data-safe-area" && safe,
    getClientRects: () => rendered ? [box] : [],
    getBoundingClientRect: () => box,
  };
}

function measure({ parentOptions = {}, guardOptions = {}, programmeOptions } = {}) {
  const root = element();
  const parent = element({ parent: root, ...parentOptions });
  const guard = element({ parent, guard: "meta", ...guardOptions });
  const programme = programmeOptions && element({ parent: root, programme: "2", ...programmeOptions });
  root.querySelectorAll = () => [guard];
  root.querySelector = () => programme;
  globalThis.getComputedStyle = (el) => el.style;
  globalThis.document = { createRange: () => ({ selectNodeContents(el) { this.el = el; }, getClientRects() { return this.el.fragments; } }) };
  return measureContentClipping(root);
}

const warning = [{ field: "meta", text: "Example text" }];

test("inline text with a clipped second line is reported even when its own sizes match", () => {
  assert.deepEqual(measure({ parentOptions: { box: rect(0, 0, 100, 20), overflowY: "hidden" }, guardOptions: { display: "inline", box: rect(0, 0, 80, 20), fragments: [rect(0, 0, 80, 10), rect(0, 20, 70, 30)] } }), warning);
});

test("intermediate horizontal overflow clips independently of the vertical axis", () => {
  assert.deepEqual(measure({ parentOptions: { box: rect(0, 0, 50, 10), overflowX: "clip" }, guardOptions: { display: "inline", box: rect(0, 0, 70, 20), fragments: [rect(0, 0, 70, 20)] } }), warning);
  assert.deepEqual(measure({ parentOptions: { box: rect(0, 0, 50, 20), overflowX: "auto" }, guardOptions: { box: rect(0, 0, 70, 20) } }), warning);
  assert.deepEqual(measure({ parentOptions: { box: rect(0, 0, 50, 10), overflowY: "hidden" }, guardOptions: { display: "inline", box: rect(0, 0, 70, 10) } }), []);
});

test("visible overflow and exact or rounded fits do not warn", () => {
  assert.deepEqual(measure({ parentOptions: { box: rect(0, 0, 20, 20) }, guardOptions: { display: "inline", box: rect(0, 0, 40, 40) } }), []);
  for (const right of [50, 51]) {
    assert.deepEqual(measure({ parentOptions: { box: rect(0, 0, 50, 20), overflowX: "hidden" }, guardOptions: { display: "inline", box: rect(0, 0, right, 20) } }), []);
  }
});

test("safe areas clip even with visible overflow", () => {
  assert.deepEqual(measure({ parentOptions: { safe: true, box: rect(0, 0, 40, 40) }, guardOptions: { box: rect(0, 0, 50, 40) } }), warning);
});

test("hidden ancestors and absent content do not warn", () => {
  assert.deepEqual(measure({ parentOptions: { display: "none", overflowX: "hidden", box: rect(0, 0, 10, 10) }, guardOptions: { display: "inline" }, programmeOptions: { visibility: "hidden" } }), []);
  assert.deepEqual(measure({ guardOptions: { rendered: false }, programmeOptions: { rendered: false } }), []);
});

test("existing box and programme warnings remain available", () => {
  assert.deepEqual(measure({ guardOptions: { scrollHeight: 22 } }), []);
  assert.deepEqual(measure({ guardOptions: { scrollHeight: 24 } }), warning);
  assert.deepEqual(measure({ guardOptions: { rendered: false }, programmeOptions: {} }), [{ field: "back_item", text: "2 programme item(s) omitted" }]);
});
