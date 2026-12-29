import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const { newStub } = await import("../src/customer/studio/fixtures.ts");
const { factKey, normalizeStubFacts } = await import("../src/customer/studio/facts/identity.ts");
const { includedExtraFacts } = await import("../src/customer/studio/facts/inclusion.ts");
const { toggleKept } = await import("../src/customer/studio/editor/ops.ts");
const { measureFactFit, planBackFacts, combineStubFactFit, summarizeFactFitWarnings } = await import("../src/customer/studio/facts/fit.ts");

const rect = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
const bounds = rect(0, 0, 100, 100);
const inside = rect(10, 10, 70, 20);
const clipped = rect(10, 30, 120, 40);

function fixture(occupied = false) {
  const row = { id: "note", label: "Same detail", value: "Same detail", source: "fixture", confidence: 0.95, provenance: "simulated", kept: true };
  return normalizeStubFacts(newStub({
    type: "generic", title: "Repeated facts", facts: [
      { ...row, clientEntityKey: "ce_first" },
      { ...row, clientEntityKey: "ce_second" },
    ], ...(occupied ? { programme: ["Talk"] } : {}),
  }, "repeated-fact-proof"));
}

// Match the controlled Range and clipping-ancestor conventions of guarded-content-clipping.test.mjs.
function face(copies) {
  const style = { display: "block", visibility: "visible", overflowX: "visible", overflowY: "visible" };
  const root = { style, parentElement: null, hasAttribute: () => false, getBoundingClientRect: () => bounds };
  const elements = copies.map(([id, fragment]) => ({
    dataset: { factId: id }, fragments: [fragment], parentElement: root, style,
    hasAttribute: () => false, getBoundingClientRect: () => bounds,
  }));
  root.querySelectorAll = (selector) => {
    if (selector === "[data-clip-guard]") return [];
    assert.equal(selector, "[data-fact-id]");
    return elements;
  };
  root.querySelector = (selector) => {
    assert.equal(selector, "[data-programme-overflow]");
    return null;
  };
  return root;
}

test("the repeated-fact face exposes both copies and no clip guards", () => {
  const root = face([["first", inside], ["first", clipped]]);
  assert.deepEqual(root.querySelectorAll("[data-fact-id]").map((el) => el.fragments), [[inside], [clipped]]);
  assert.deepEqual(root.querySelectorAll("[data-clip-guard]"), []);
  assert.equal(root.querySelector("[data-programme-overflow]"), null);
});

function proof(stub, frontCopies, backCopies) {
  const requested = includedExtraFacts(stub);
  const plan = planBackFacts(stub);
  const front = measureFactFit(face(frontCopies), requested, { stub, face: "front", backPlan: plan });
  const back = measureFactFit(face(backCopies), requested, { stub, face: "back", backPlan: plan });
  const combined = combineStubFactFit(requested, front, back, plan);
  return { requested, plan, front, back, combined, summary: summarizeFactFitWarnings(combined, plan) };
}

function withRanges(run) {
  const oldDocument = globalThis.document;
  const oldStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = (el) => el.style;
  globalThis.document = { createRange: () => ({ selectNodeContents(el) { this.el = el; }, getClientRects() { return this.el.fragments; } }) };
  try { run(); } finally {
    if (oldDocument === undefined) delete globalThis.document; else globalThis.document = oldDocument;
    if (oldStyle === undefined) delete globalThis.getComputedStyle; else globalThis.getComputedStyle = oldStyle;
  }
}

for (const reverse of [false, true]) {
  test(`repeated rows retain independent measured proof with DOM order ${reverse ? "reversed" : "normal"}`, () => withRanges(() => {
    const stub = fixture();
    const [first, second] = stub.event.facts.map(factKey);
    assert.notEqual(first, second);
    assert.deepEqual(stub.event.facts.map((f) => [f.id, f.label, f.kept]), [["note", "Same detail", true], ["note", "Same detail", true]]);
    // Both copies of the first row fit; the second row is clipped on front and rescued on back.
    const order = (copies) => reverse ? [...copies].reverse() : copies;
    const front = order([[first, inside], [first, inside], [second, clipped]]);
    const back = order([[first, inside], [second, inside]]);
    const result = proof(stub, front, back);
    assert.deepEqual(result.requested.map(factKey), [first, second]);
    assert.deepEqual(result.plan.listed.map(factKey), [first, second]);
    assert.deepEqual(result.front.map((f) => [f.id, f.state, f.visibleOn, f.reasons]), [
      [first, "visible", "front", []], [second, "blocked", "none", ["front_overflow"]],
    ]);
    assert.deepEqual(result.back.map((f) => [f.id, f.state, f.visibleOn]), [[first, "visible", "back"], [second, "visible", "back"]]);
    assert.deepEqual(result.combined.map((f) => [f.id, f.state, f.visibleOn, f.reasons]), [
      [first, "visible", "both", []], [second, "visible", "back", ["front_overflow"]],
    ]);
    assert.deepEqual(result.summary.blockedOrExcluded, []);
    assert.deepEqual(result.summary.movedToBack.map((f) => f.id), [second]);
    assert.equal(result.summary.blockingMessage, null);
    assert.match(result.summary.advisoryMessages.join(" "), /Shown on the back.*Same detail/);

    const removed = toggleKept(stub, second);
    const remaining = proof(removed, front, back);
    assert.deepEqual(remaining.requested.map(factKey), [first]);
    assert.deepEqual(remaining.front, [result.front[0]]);
    assert.deepEqual(remaining.back, [result.back[0]]);
    assert.deepEqual(remaining.combined, [result.combined[0]]);
    assert.equal(remaining.summary.blockingMessage, null);
    assert.deepEqual(remaining.summary.movedToBack, []);
  }));

  test(`occupied back excludes only the clipped repeated row with DOM order ${reverse ? "reversed" : "normal"}`, () => withRanges(() => {
    const stub = fixture(true);
    const [first, second] = stub.event.facts.map(factKey);
    const copies = [[first, inside], [first, inside], [second, clipped]];
    const result = proof(stub, reverse ? copies.reverse() : copies, []);
    assert.deepEqual(result.plan.excluded.map((f) => [f.id, f.reason]), [[first, "back_occupied"], [second, "back_occupied"]]);
    assert.deepEqual(result.back.map((f) => [f.id, f.state, f.reasons]), [[first, "excluded", ["back_occupied"]], [second, "excluded", ["back_occupied"]]]);
    assert.deepEqual(result.combined.map((f) => [f.id, f.state, f.visibleOn, f.reasons]), [
      [first, "visible", "front", ["back_occupied"]], [second, "excluded", "none", ["front_overflow", "back_occupied"]],
    ]);
    assert.deepEqual(result.summary.blockedOrExcluded.map((f) => f.id), [second]);
    assert.deepEqual(result.summary.backExcludedOnly.map((f) => f.id), [first]);
    assert.deepEqual(result.summary.movedToBack, []);
    assert.match(result.summary.blockingMessage, /Same detail \(overflows the front and back occupied by programme\)/);
    assert.match(result.summary.advisoryMessages.join(" "), /Excluded from the back.*Same detail.*visible on front/);
  }));
}
