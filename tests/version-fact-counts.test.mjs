import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";
const { compareFactRevisions, compareVersions } = await import("../src/customer/studio/versions/versions.ts");

const personal = { titleFont: 0, titleColor: "", foilTitle: false, hiddenFields: [] };
const context = (keptFacts) => ({ material: "card", finish: "matte", keptFacts, personal });
const version = (id, keptFacts, createdAt) => ({
  id, edition: "minimal", art: { kind: "procedural", seed: 1 }, createdAt,
  ...(keptFacts === null ? {} : { context: context(keptFacts) }),
});
const makeStub = (before, after, live = after) => ({
  versions: [version("a", before, "2026-01-01"), version("b", after, "2026-01-03")],
  currentVersionId: "b", material: "card", finish: "matte", personal,
  event: { facts: live.map((label) => ({ label, kept: true })) }, corrections: [],
});

function check(stub, added, removed, text, entriesDelta = 0) {
  const changes = compareVersions(stub, "a", "b");
  assert.equal(changes.find((change) => change.field === "facts")?.text, text);
  const diff = compareFactRevisions(stub, "a", "b");
  assert.deepEqual(diff.addedKeptFacts, added);
  assert.deepEqual(diff.removedKeptFacts, removed);
  assert.equal(diff.entriesDelta, entriesDelta);
  assert.equal(diff.totalChanges, added.length + removed.length + Math.abs(entriesDelta));
  return diff;
}

test("two identical labels to one reports one removal", () => {
  const diff = check(makeStub(["Seat", "Seat"], ["Seat"]), [], ["Seat"], "Kept facts: removed Seat.");
  assert.equal(diff.summary, "removed Seat.");
});

test("one to three retains repeated additions in order", () => {
  const diff = check(makeStub(["Seat"], ["Seat", "Seat", "Gate", "Seat", "Gate"]), ["Seat", "Gate", "Seat", "Gate"], [], "Kept facts: added Seat, Gate, Seat, Gate.");
  assert.equal(diff.summary, "added Seat, Gate, Seat, Gate.");
});

test("reordered duplicates match without changes and unmatched removals retain order", () => {
  const same = makeStub(["A", "B", "A"], ["A", "A", "B"]);
  assert.equal(check(same, [], [], undefined).summary, "Fact package and kept facts are unchanged.");
  check(makeStub(["A", "B", "A", "C", "B", "C"], ["C", "A", "B"]), [], ["A", "B", "C"], "Kept facts: removed A, B, C.");
});

test("correction and duplicate removal both contribute to the revision", () => {
  const stub = makeStub(["Seat", "Seat"], ["Seat"]);
  stub.corrections = [{ id: "c1", kind: "correct", at: "2026-01-02" }];
  const diff = check(stub, [], ["Seat"], "Kept facts: removed Seat.", 1);
  assert.equal(diff.summary, "removed Seat; 1 new fact correction recorded.");
});

test("selected settings use live facts while historical settings stay saved", () => {
  const stub = makeStub(["A", "A"], ["old saved value"], ["A"]);
  check(stub, [], ["A"], "Kept facts: removed A.");
  stub.currentVersionId = "a";
  stub.event.facts = [{ label: "A", kept: true }, { label: "A", kept: true }, { label: "A", kept: false }];
  check(stub, ["old saved value"], ["A", "A"], "Kept facts: added old saved value; removed A, A.");
});

test("missing historical context never invents a kept-fact diff", () => {
  const stub = makeStub(null, ["A"], ["A", "A"]);
  const changes = compareVersions(stub, "a", "b");
  assert.ok(changes.some((change) => change.text.includes("not recorded for the older version")));
  assert.equal(changes.some((change) => change.field === "facts"), false);
  const diff = compareFactRevisions(stub, "a", "b");
  assert.deepEqual(diff.addedKeptFacts, []);
  assert.deepEqual(diff.removedKeptFacts, []);
  assert.equal(diff.totalChanges, 0);
  assert.match(diff.summary, /^Kept facts were not recorded for an older version\./);
});
