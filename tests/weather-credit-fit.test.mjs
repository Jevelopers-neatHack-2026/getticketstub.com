import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import "./analytics-hooks.mjs";

registerHooks({ resolve(specifier, context, next) {
  if (specifier.endsWith(".module.css")) return { url: "data:text/javascript,export default new Proxy({},{get:(_,k)=>String(k)})", shortCircuit: true };
  return next(specifier, context);
} });
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { StubView } = await import("../src/customer/studio/stub/StubView.tsx");
const { newStub } = await import("../src/customer/studio/fixtures.ts");
const { applyCorrection } = await import("../src/customer/studio/facts/corrections.ts");
const { factKey } = await import("../src/customer/studio/facts/identity.ts");
const { measureFactFit, measureContentClipping, combineStubFactFit, planBackFacts, summarizeFactFitWarnings } = await import("../src/customer/studio/facts/fit.ts");

const weather = { id: "weather", label: "14°C", value: "14°C", source: "Open-Meteo", provenance: "live", confidence: 0.95, kept: true };
const makeStub = (facts = [weather]) => newStub({ type: "generic", title: "Fixture", facts }, "credit-fit");
const rect = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });

// Model browser text fragments and clipping ancestors, including a multi-line inline credit.
function face(stub, side, creditRects) {
  const html = renderToStaticMarkup(createElement(StubView, { stub, still: side }));
  const segment = html.split(`class="face ${side}"`)[1].split(side === "front" ? 'class="face back"' : "</figure>")[0];
  const bounds = rect(0, 0, 100, 100);
  const root = { parentElement: null, dataset: {}, style: {}, getBoundingClientRect: () => bounds, hasAttribute: () => false };
  const element = (dataset, fragments, parent = root) => ({ dataset, parentElement: parent, style: { display: "inline" }, textContent: "Weather data by Open-Meteo.com", fragments, getClientRects: () => fragments, getBoundingClientRect: () => fragments[0], hasAttribute: () => false });
  const copies = [];
  const credits = [];
  for (const faceSide of ["front", "back"]) {
    const content = html.split(`class="face ${faceSide}"`)[1].split(faceSide === "front" ? 'class="face back"' : "</figure>")[0];
    const parent = { ...root, parentElement: root, style: { display: faceSide === side ? "block" : "none" } };
    for (const match of content.matchAll(/data-fact-id="([^"]+)"/g)) copies.push(element({ factId: match[1] }, [rect(5, 5, 25, 15)], parent));
    const creditCount = [...content.matchAll(/data-clip-guard="weather_credit"/g)].length;
    for (let i = 0; i < creditCount; i++) credits.push(element({ clipGuard: "weather_credit" }, creditRects, parent));
  }
  root.querySelectorAll = (selector) => selector === "[data-fact-id]" ? copies : selector === "[data-clip-guard]" ? credits : [];
  root.querySelector = () => null;
  return { root, segment };
}
globalThis.getComputedStyle = (el) => ({ display: "block", visibility: "visible", overflowX: "visible", overflowY: "visible", ...el.style });
globalThis.document = { createRange: () => ({ selectNodeContents(el) { this.el = el; }, getClientRects() { return this.el.fragments; } }) };

function proof(stub, frontRects, backRects) {
  const plan = planBackFacts(stub);
  const front = face(stub, "front", frontRects);
  const back = face(stub, "back", backRects);
  const requested = plan.listed.concat(plan.excluded.map((e) => stub.event.facts.find((f) => factKey(f) === e.id)));
  const fit = combineStubFactFit(requested, measureFactFit(front.root, requested, { stub, face: "front", backPlan: plan }), measureFactFit(back.root, requested, { stub, face: "back", backPlan: plan }), plan);
  const clips = [...measureContentClipping(front.root), ...measureContentClipping(back.root)];
  return { plan, front, back, fit, clips, summary: summarizeFactFitWarnings(fit, plan, clips) };
}
const fits = [rect(5, 20, 95, 30)];
const clipped = [rect(5, 20, 120, 30)];

test("a fitting weather label cannot conceal a clipped credit on either face", () => {
  for (const [front, back] of [[clipped, fits], [fits, clipped]]) {
    const result = proof(makeStub(), front, back);
    assert.match(result.front.segment, /data-clip-guard="weather_credit"/);
    assert.match(result.back.segment, /data-clip-guard="weather_credit"/);
    assert.equal(result.fit[0].state, "blocked");
    assert.match(result.summary.blockingMessage, /weather credit/i);
    assert.equal(result.summary.movedToBack.length, 0);
    assert.equal(result.clips.filter((c) => c.field === "weather_credit").length, 1);
  }
});

test("a credit wrapped into fitting text fragments does not block", () => {
  const result = proof(makeStub(), [rect(5, 20, 95, 30), rect(5, 30, 70, 40)], fits);
  assert.equal(result.fit[0].state, "visible");
  assert.equal(result.summary.blockingMessage, null);
  assert.deepEqual(result.clips, []);
});

test("back row reservation remains in effect and the credit is measured", () => {
  const others = Array.from({ length: 9 }, (_, i) => ({ ...weather, id: `extra-${i}`, label: `Fact ${i}`, source: "fixture", provenance: "simulated" }));
  const result = proof(makeStub([weather, ...others]), fits, clipped);
  assert.equal(result.plan.listed.length, result.plan.capacity - 1);
  assert.equal(result.plan.excluded[0].reason, "open_meteo_credit");
  assert.equal(result.fit[0].state, "blocked");
  assert.match(result.summary.blockingMessage, /weather credit/i);
});

test("a clipped back credit does not block weather excluded from that face", () => {
  const others = Array.from({ length: 7 }, (_, i) => ({ ...weather, id: `extra-${i}`, label: `Fact ${i}`, source: "fixture", provenance: "simulated" }));
  const ninth = { ...weather, label: "20°C", value: "20°C" };
  const stub = makeStub([weather, ...others, ninth]);
  const firstId = factKey(stub.event.facts[0]);
  const ninthId = factKey(stub.event.facts[8]);
  const result = proof(stub, fits, clipped);
  const firstFit = result.fit.find((f) => f.id === firstId);
  const ninthFit = result.fit.find((f) => f.id === ninthId);
  assert.equal(result.plan.orientation, "portrait");
  assert.equal(result.plan.excluded.find((e) => e.id === ninthId).reason, "open_meteo_credit");
  assert.equal(firstFit.state, "blocked");
  assert.ok(firstFit.reasons.includes("weather_credit_overflow"));
  assert.equal(ninthFit.state, "visible");
  assert.equal(ninthFit.visibleOn, "front");
  assert.deepEqual(ninthFit.reasons, ["open_meteo_credit"]);
  assert.doesNotMatch(result.summary.blockingMessage, /20°C/);
});

test("simulated, removed and corrected weather do not add a credit warning", () => {
  const original = makeStub();
  const corrected = applyCorrection(original, { factId: factKey(original.event.facts[0]), value: "Sunny" });
  for (const stub of [makeStub([{ ...weather, provenance: "simulated" }]), makeStub([{ ...weather, kept: false }]), corrected]) {
    const result = proof(stub, clipped, clipped);
    assert.doesNotMatch(result.front.segment + result.back.segment, /data-clip-guard="weather_credit"/);
    assert.ok(!result.fit.some((f) => f.reasons.includes("weather_credit_overflow")));
    assert.ok(!result.clips.some((c) => c.field === "weather_credit"));
    assert.equal(result.summary.blockingMessage, null);
  }
});


test("clipped credit blocks only the credited row when corrected weather is also visible", () => {
  const original = makeStub([weather, { ...weather, label: "20°C", value: "20°C" }]);
  const [live, other] = original.event.facts;
  assert.notEqual(factKey(live), factKey(other));
  const stub = applyCorrection(original, { factId: factKey(other), value: "Sunny" });
  for (const [front, back] of [[clipped, fits], [fits, clipped]]) {
    const result = proof(stub, front, back);
    const liveFit = result.fit.find((f) => f.id === factKey(live));
    const correctedFit = result.fit.find((f) => f.id === factKey(other));
    assert.equal(liveFit.state, "blocked");
    assert.ok(liveFit.reasons.includes("weather_credit_overflow"));
    assert.equal(correctedFit.label, "Sunny");
    assert.equal(correctedFit.state, "visible");
    assert.equal(correctedFit.visibleOn, "both");
    assert.deepEqual(correctedFit.reasons, []);
    assert.match(result.summary.blockingMessage, /14°C/);
    assert.doesNotMatch(result.summary.blockingMessage, /Sunny/);
  }
});
