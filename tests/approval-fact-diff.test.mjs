import assert from "node:assert/strict";
import { test } from "node:test";
import { changesSince, printedSummary, matchesPrintedSummary, parseSummary } from "../src/customer/studio/approval/printed.ts";

const composition = { edition: "classic", material: "print", finish: "matte", size: "classic" };
const drift = { version: false, art: false, design: false, facts: false, composition: false };
const line = (label, value, provenance = "source") => ({ key: "fact:shared", label, value, provenance });
const diff = (old, current, facts = false) => changesSince({ id: "apr_abcdef", status: "active", binding: { versionId: "v1", composition }, summary: old === null ? null : { printed: old }, drift: { ...drift, facts } }, { printed: current, composition });

test("matches unchanged repeated lines before reporting a change to the first", () => {
  assert.deepEqual(diff([line("First", "1"), line("Second", "2")], [line("First", "new"), line("Second", "2")], true).items, ["Facts: First changed"]);
});
test("counts additions and removals of identical copies", () => {
  const a = line("Entry", "1");
  assert.deepEqual(diff([a, a], [a], true).items, ["Facts: Entry removed"]);
  assert.deepEqual(diff([a], [a, a, a], true).items, ["Facts: Entry added (2 occurrences)"]);
});
test("reordering repeated lines does not invent changes", () => {
  const a = line("A", "1"), b = line("B", "2");
  assert.deepEqual(diff([a, b, a], [b, a, a]).items, []);
  assert.equal(diff([a, b], [b, a]).same, true);
  assert.deepEqual(diff([a, b], [b, a], true).items, ["Facts: a source or detail changed"]);
});
test("provenance and label participate in matching", () => {
  const a = line("A", "1"), b = line("B", "2");
  assert.deepEqual(diff([a, b], [{ ...a, provenance: "other" }, b], true).items, ["Facts: A changed"]);
  assert.deepEqual(diff([a], [{ ...a, label: "Renamed" }], true).items, ["Facts: Renamed changed"]);
});
test("ambiguous unmatched groups are described collectively with counts", () => {
  const old = [line("A", "1"), line("B", "2")];
  const now = [line("C", "3"), line("D", "4"), line("E", "5")];
  assert.deepEqual(diff(old, now, true).items, ["Facts: shared source: 2 changed, 1 added"]);
  assert.deepEqual(diff(now, old, true).items, ["Facts: shared source: 2 changed, 1 removed"]);
});
test("ordinary keys and older summaries retain their behavior", () => {
  const title = { key: "title", label: "Title", value: "Old" };
  const seat = { key: "seat", label: "Seat", value: "1" };
  const city = { key: "city", label: "City", value: "Here" };
  assert.deepEqual(diff([title, seat], [{ ...title, value: "New" }, city], true).items, ["Facts: Title changed", "Facts: City added", "Facts: Seat removed"]);
  assert.deepEqual(diff(null, [title], true).items, ["Facts changed"]);
  assert.deepEqual(diff([title], [title], true).items, ["Facts: a source or detail changed"]);
  assert.equal(changesSince(undefined, { printed: [], composition }).first, true);
});

test("review does not report a legacy unanswered row as removed when the binding matches", () => {
  const pending = line("Weather", "Pending", "pending");
  const stub = { event: { facts: [{ ...pending, id: "shared", kept: true }] }, personal: { hiddenFields: [] } };
  const prev = { id: "apr_abcdef", status: "active", binding: { versionId: "v1", composition }, summary: { printed: [pending] }, drift };
  const now = { stub, printed: [], composition };
  assert.equal(changesSince(prev, now).same, true);
  assert.equal(changesSince({ ...prev, drift: { ...drift, facts: true } }, now).same, false);
});

test("a local change to a hidden kept source needs fresh approval without naming it on the sheet", () => {
  const fact = { id: "shared", label: "Balcony", source: "original", value: "B", provenance: "live", kept: true };
  const stub = { event: { facts: [fact] }, personal: { hiddenFields: ["facts"] } };
  const summary = parseSummary(JSON.stringify(printedSummary(stub)));
  assert.deepEqual(summary.printed, []);
  assert.equal(matchesPrintedSummary(stub, summary), true);
  const edited = { ...stub, event: { facts: [{ ...fact, source: "updated" }] } };
  assert.equal(matchesPrintedSummary(edited, summary), false);
  const prev = { id: "apr_abcdef", status: "active", binding: { versionId: "v1", composition }, summary, drift };
  const diff = changesSince(prev, { stub: edited, printed: [], composition });
  assert.equal(diff.same, false);
  assert.deepEqual(diff.items, ["Facts: a source or detail changed"]);
});

test("legacy review isolates a title edit from hidden and unanswered rows and detects a new answer", () => {
  const weather = { id: "weather", label: "Weather", value: "Sunny", provenance: "pending", kept: true };
  const balcony = { id: "seat-note", label: "Balcony", value: "B", provenance: "live", kept: true };
  const stub = { event: { title: "New", facts: [weather, balcony] }, personal: { hiddenFields: [balcony.id] } };
  const printed = [
    { key: "title", label: "Title", value: "Old" },
    ...[balcony, weather].map(({ id, label, value, provenance }) => ({ key: `fact:${id}`, label, value, provenance })),
  ];
  const prev = { id: "apr_abcdef", status: "active", binding: { versionId: "v1", composition }, summary: { printed }, drift };
  const review = () => changesSince(prev, { stub, printed: printedSummary(stub).printed, composition }).items;
  assert.deepEqual(review(), ["Facts: Title changed"]);
  stub.corrections = [{ factId: "weather", kind: "correct", corrected: { value: "Sunny" } }];
  assert.deepEqual(review(), ["Facts: Title changed", "Facts: Weather changed"]);
});
