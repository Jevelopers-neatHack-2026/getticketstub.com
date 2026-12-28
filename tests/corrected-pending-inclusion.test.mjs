import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const { registerHooks } = await import("node:module");
registerHooks({ resolve(name, context, next) {
  if (name === "server-only") return { shortCircuit: true, url: "data:text/javascript,export {}" };
  return next(name, context);
} });

const { newStub } = await import("../src/customer/studio/fixtures.ts");
const { factKey } = await import("../src/customer/studio/facts/identity.ts");
const { applyCorrection, undoCorrection } = await import("../src/customer/studio/facts/corrections.ts");
const { isFactIncluded, includedExtraFacts } = await import("../src/customer/studio/facts/inclusion.ts");
const { planBackFacts } = await import("../src/customer/studio/facts/fit.ts");
const { toggleKept, setHidden } = await import("../src/customer/studio/editor/ops.ts");

const pending = (value = "Pending") => ({ id: "note", label: "Note", value, source: "fixture", confidence: 0, provenance: "pending", kept: true });
const makeStub = (facts) => newStub({ type: "generic", title: "Fixture", venue: "Hall", dateISO: "2026-10-10", facts }, "fixture");
const keys = (facts) => facts.map(factKey);
function expectSelected(stub, expected) {
  assert.deepEqual(keys(includedExtraFacts(stub)), expected);
  assert.deepEqual(keys(planBackFacts(stub).listed), expected);
  assert.deepEqual(planBackFacts(stub).excluded, []);
}

test("answer, remove, re-add, hide and undo preserve provenance and correction history", () => {
  const original = makeStub([pending()]);
  const key = factKey(original.event.facts[0]);
  expectSelected(original, []);
  assert.equal(toggleKept(original, key), original);
  const answered = applyCorrection(original, { factId: key, value: "Balcony" });
  assert.equal(answered.event.facts[0].provenance, "pending");
  assert.equal(answered.corrections[0].original.value, "Pending");
  assert.equal(isFactIncluded(answered, answered.event.facts[0]), true);
  expectSelected(answered, [key]);
  const removed = toggleKept(answered, key);
  assert.equal(removed.event.facts[0].kept, false);
  expectSelected(removed, []);
  const added = toggleKept(removed, key);
  expectSelected(added, [key]);
  assert.deepEqual(added.corrections, answered.corrections);
  const hidden = setHidden(added, key, true);
  expectSelected(hidden, []);
  const unhidden = toggleKept(hidden, key);
  expectSelected(unhidden, [key]);
  assert.equal(unhidden.personal.hiddenFields.includes(key), false);
  const undone = undoCorrection(unhidden, key);
  assert.equal(undone.event.facts[0].provenance, "pending");
  assert.equal(undone.event.facts[0].value, "Pending");
  assert.equal(undone.corrections.length, 2);
  expectSelected(undone, []);
  assert.equal(toggleKept(undone, key), undone);
});

test("placeholder answers and pending rows without matching active history remain ineligible", () => {
  for (const value of ["", "   ", "pending", " Not Known Yet "]) {
    const original = makeStub([pending()]);
    const key = factKey(original.event.facts[0]);
    const answered = applyCorrection(original, { factId: key, value });
    expectSelected(answered, []);
    assert.equal(toggleKept(answered, key), answered);
  }
  const original = makeStub([pending("A value without history")]);
  expectSelected(original, []);
  assert.equal(toggleKept(original, factKey(original.event.facts[0])), original);
});

test("correction belongs to one row even when source IDs match and rows reorder", () => {
  const original = makeStub([pending(), pending()]);
  const [a, b] = keys(original.event.facts);
  const answered = applyCorrection(original, { factId: b, value: "Second row" });
  const reordered = { ...answered, event: { ...answered.event, facts: [...answered.event.facts].reverse() } };
  expectSelected(reordered, [b]);
  assert.equal(toggleKept(reordered, a), reordered);
  assert.equal(toggleKept(reordered, "note"), reordered);
  const removed = toggleKept(reordered, b);
  expectSelected(removed, []);
  expectSelected(toggleKept(removed, b), [b]);
  const undone = undoCorrection(reordered, b);
  expectSelected(undone, []);
});

test("kept controls change a hidden answer without changing visibility", async () => {
  const { localStudioControlSchema, buildDefaultControlDraft, applyControlDraftToStub } = await import("../src/customer/studio/creative/controls.ts");
  const original = makeStub([pending()]);
  const key = factKey(original.event.facts[0]);
  original.versions[0].art.seed = 42;
  let stub = setHidden(applyCorrection(original, { factId: key, value: "Balcony" }), key, true);
  for (const kept of [false, true]) {
    const schema = localStudioControlSchema({ tenantId: "tenant", projectId: stub.id }, "brief",
      { brief: "v1", design: stub.currentVersionId, composition: "v1" }, stub);
    const draft = buildDefaultControlDraft(schema);
    draft.selections.kept_facts = kept ? [key] : [];
    const result = applyControlDraftToStub(stub, schema, draft);
    assert.equal(result.ok, true, result.message);
    stub = result.stub;
    assert.equal(stub.event.facts[0].kept, kept);
    assert.deepEqual(stub.personal.hiddenFields, [key]);
    expectSelected(stub, []);
  }
});

test("sharing twice preserves only eligible answers for display without their history", async () => {
  const { publicStub } = await import("../src/server/project.ts");
  const share = stub => publicStub(JSON.parse(JSON.stringify(publicStub(stub))));
  const original = makeStub([pending(), pending("Unverified")]);
  const key = factKey(original.event.facts[0]);
  const answered = applyCorrection(original, { factId: key, value: "Balcony", reason: "Private detail" });
  const shared = share(answered);
  assert.equal("corrections" in shared, false);
  assert.doesNotMatch(JSON.stringify(shared), /Private detail/);
  assert.equal(answered.event.facts[0].provenance, "pending");
  expectSelected(shared, [key]);
  expectSelected(share(setHidden(answered, key, true)), []);
  expectSelected(share(undoCorrection(answered, key)), []);
  expectSelected(share({ ...answered, corrections: [] }), []);
});


test("sharing long answers checks original correction before truncating", async () => {
  const { publicStub } = await import("../src/server/project.ts");
  const share = stub => publicStub(JSON.parse(JSON.stringify(publicStub(stub))));
  const original = makeStub([pending(), pending()]);
  const [first, second] = keys(original.event.facts);
  const answer = "A".repeat(500) + " customer answer";
  const answered = applyCorrection(original, { factId: second, value: answer, reason: "Private detail" });
  const shared = share(answered);
  assert.equal(shared.event.facts[1].value, answer.slice(0, 500));
  assert.equal(shared.event.facts[1].provenance, "customer");
  assert.equal(shared.event.facts[1].source, "Customer");
  assert.equal(shared.event.facts[0].provenance, "pending");
  assert.equal("corrections" in shared, false);
  assert.doesNotMatch(JSON.stringify(shared), /Private detail/);
  expectSelected(shared, [second]);
  expectSelected(share(setHidden(answered, second, true)), []);
  expectSelected(share(undoCorrection(answered, second)), []);
  const mismatched = { ...answered, event: { ...answered.event, facts: answered.event.facts.map(f =>
    factKey(f) === second ? { ...f, value: "A".repeat(500) + " different" } : f) } };
  expectSelected(share(mismatched), []);
  assert.notEqual(first, second);
});

test("adding one answer leaves siblings under group or legacy source hides hidden", () => {
  for (const hide of ["facts", "teams"]) {
    let stub = makeStub([{ ...pending(), id: "teams" }, { ...pending(), id: hide === "facts" ? "winners" : "teams" }]);
    const [a, b] = keys(stub.event.facts);
    stub = applyCorrection(stub, { factId: a, value: "Teams" });
    stub = applyCorrection(stub, { factId: b, value: "Winners" });
    stub = toggleKept(setHidden(stub, hide, true), a);
    expectSelected(stub, [a]);
    assert.deepEqual(stub.personal.hiddenFields, [b]);
    expectSelected(toggleKept(stub, b), [a, b]);
  }
});

test("both public projections retain row and group hides past 50 references", async () => {
  const { publicStub } = await import("../src/server/project.ts");
  const { hideSelection } = await import("../src/customer/studio/editor/ops.ts");
  const stub = makeStub(Array.from({ length: 51 }, () => pending()));
  const key = factKey(stub.event.facts.at(-1));
  const answered = applyCorrection(stub, { factId: key, value: "Balcony" });
  const hidden = hideSelection(answered, "facts");
  for (let copy of [hidden, setHidden(setHidden(hidden, key, false), "facts", true)]) {
    for (let i = 0; i < 2; i++) {
      copy = publicStub(JSON.parse(JSON.stringify(copy)));
      expectSelected(copy, []);
    }
  }
});

test("sharing maps a hidden long source ID to the projected row", async () => {
  const { publicStub } = await import("../src/server/project.ts");
  const id = "a".repeat(150);
  const stub = makeStub([{ ...pending(), id }]);
  const answered = applyCorrection(stub, { factId: factKey(stub.event.facts[0]), value: "Balcony" });
  expectSelected(publicStub(publicStub(setHidden(answered, id, true))), []);
});
