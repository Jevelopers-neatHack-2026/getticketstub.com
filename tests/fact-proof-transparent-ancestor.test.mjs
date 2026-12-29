import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const { newStub } = await import("../src/customer/studio/fixtures.ts");
const { factKey, normalizeStubFacts } = await import("../src/customer/studio/facts/identity.ts");
const { includedExtraFacts } = await import("../src/customer/studio/facts/inclusion.ts");
const { measureFactFit, planBackFacts, combineStubFactFit, summarizeFactFitWarnings } = await import("../src/customer/studio/facts/fit.ts");

const rect = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
const bounds = rect(0, 0, 100, 100);
const inside = rect(10, 10, 70, 20);
const clipped = rect(10, 30, 120, 40);

function fixture() {
  return normalizeStubFacts(newStub({
    type: "generic", title: "Opacity proof", facts: [
      { id: "note", label: "Detail", value: "Detail", source: "fixture", confidence: 0.95, provenance: "simulated", kept: true },
    ],
  }, "transparent-fact-proof"));
}

function face(copies) {
  const root = { style: { display: "block", visibility: "visible", opacity: "1", overflowX: "visible", overflowY: "visible" }, parentElement: null,
    hasAttribute: () => false, getBoundingClientRect: () => bounds };
  const elements = copies.map(({ id, fragment, opacity = "1", ancestorOpacity }) => {
    const ancestor = { style: { display: "block", visibility: "visible", opacity: ancestorOpacity ?? "1", overflowX: "visible", overflowY: "visible" }, parentElement: root,
      hasAttribute: () => false, getBoundingClientRect: () => bounds };
    return { dataset: { factId: id }, fragments: [fragment], style: { display: "block", visibility: "visible", opacity, overflowX: "visible", overflowY: "visible" }, parentElement: ancestor,
      hasAttribute: () => false, getBoundingClientRect: () => bounds };
  });
  root.querySelectorAll = (selector) => {
    if (selector === "[data-clip-guard]") return [];
    assert.equal(selector, "[data-fact-id]");
    return elements;
  };
  root.querySelector = () => null;
  return root;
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

test("fact proof ignores zero-opacity facts and ancestors but accepts partially opaque copies", () => withRanges(() => {
  const stub = fixture();
  const [fact] = includedExtraFacts(stub);
  const plan = planBackFacts(stub);
  const transparentFact = measureFactFit(face([{ id: factKey(fact), fragment: inside, opacity: "0" }]), [fact], { stub, backPlan: plan });
  const transparentAncestor = measureFactFit(face([{ id: factKey(fact), fragment: inside, ancestorOpacity: "0" }]), [fact], { stub, backPlan: plan });
  const partial = measureFactFit(face([{ id: factKey(fact), fragment: inside, opacity: "0.4" }]), [fact], { stub, backPlan: plan });
  assert.equal(transparentFact[0].state, "blocked");
  assert.equal(transparentAncestor[0].state, "blocked");
  assert.equal(partial[0].state, "visible");
}));

test("another visible copy rescues the same fact and combined proof warns when back is transparent", () => withRanges(() => {
  const stub = fixture();
  const requested = includedExtraFacts(stub);
  const [fact] = requested;
  const id = factKey(fact);
  const plan = planBackFacts(stub);
  const front = measureFactFit(face([{ id, fragment: clipped }]), requested, { stub, face: "front", backPlan: plan });
  const transparentBack = measureFactFit(face([{ id, fragment: inside, ancestorOpacity: "0" }]), requested, { stub, face: "back", backPlan: plan });
  const blocked = combineStubFactFit(requested, front, transparentBack, plan);
  assert.equal(blocked[0].visibleOn, "none");
  assert.match(summarizeFactFitWarnings(blocked, plan).blockingMessage, /Detail.*overflows the front and overflows the back/);

  const rescuedBack = measureFactFit(face([
    { id, fragment: inside, opacity: "0" },
    { id, fragment: inside, opacity: "0.5" },
  ]), requested, { stub, face: "back", backPlan: plan });
  const rescued = combineStubFactFit(requested, front, rescuedBack, plan);
  assert.equal(rescued[0].state, "visible");
  assert.equal(rescued[0].visibleOn, "back");
}));
