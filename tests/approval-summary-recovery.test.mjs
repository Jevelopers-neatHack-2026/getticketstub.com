import assert from "node:assert/strict";
import { test } from "node:test";
import { changesSince, parseSummary } from "../src/customer/studio/approval/printed.ts";

const composition = { edition: "classic", material: "print", finish: "matte", size: "classic" };
const drift = { version: false, art: false, design: false, facts: true, composition: true };
const title = { key: "title", label: "Title", value: "Old" };
const current = [{ ...title, value: "New" }];
const compare = (json, printed = current, overrides = {}) => changesSince({
  id: "apr_abcdef", status: "active", binding: { versionId: "v1", composition },
  summary: parseSummary(json), drift: { ...drift, ...overrides },
}, { printed, composition: { ...composition, finish: "foil" } });

test("unreadable summaries use factual drift and still show composition changes", () => {
  for (const json of [null, "", "{", "null", "[]", "{}", '{"printed":null}', '{"printed":{}}']) {
    assert.equal(parseSummary(json), null, String(json));
    assert.deepEqual(compare(json).items, ["Finish: Matte → Foil", "Facts changed"]);
    assert.deepEqual(compare(json, current, { facts: false }).items, ["Finish: Matte → Foil"]);
  }
});

test("one invalid row makes the whole historical summary unavailable", () => {
  const invalid = [null, [], "row", 1, {},
    { ...title, key: null }, { ...title, key: 1 },
    { ...title, label: null }, { ...title, label: 1 },
    { ...title, value: null }, { ...title, value: false },
    { ...title, provenance: null }, { ...title, provenance: 1 }, { ...title, provenance: {} }];
  for (const row of invalid) {
    for (const rows of [[title, row], [row, title]]) {
      const json = JSON.stringify({ printed: rows });
      assert.equal(parseSummary(json), null, json);
      assert.deepEqual(compare(json).items, ["Finish: Matte → Foil", "Facts changed"], json);
    }
  }
});

test("valid rows are projected to documented fields and compared", () => {
  const fact = { key: "fact:a", label: "Guest", value: "A", provenance: "source", extra: "discard" };
  const json = JSON.stringify({ printed: [{ ...title, extra: 4 }, fact], extra: true });
  assert.deepEqual(parseSummary(json), { printed: [title, { key: "fact:a", label: "Guest", value: "A", provenance: "source" }] });
  assert.deepEqual(compare(json, [current[0], { ...fact, value: "B" }]).items,
    ["Finish: Matte → Foil", "Facts: Title changed", "Facts: Guest changed"]);
});

test("repeated keys survive parsing and missing provenance is valid", () => {
  const a = { key: "fact:shared", label: "A", value: "1" };
  const b = { key: "fact:shared", label: "B", value: "2", provenance: "source" };
  const json = JSON.stringify({ printed: [a, b, a] });
  assert.deepEqual(parseSummary(json), { printed: [a, b, a] });
  assert.deepEqual(compare(json, [b, { ...a, value: "new" }, a]).items,
    ["Finish: Matte → Foil", "Facts: A changed"]);
});

test("an empty array is available and exposes additions and factual drift", () => {
  const json = '{"printed":[]}';
  assert.deepEqual(parseSummary(json), { printed: [] });
  assert.deepEqual(compare(json).items, ["Finish: Matte → Foil", "Facts: Title added"]);
  assert.deepEqual(compare(json, []).items, ["Finish: Matte → Foil", "Facts: a source or detail changed"]);
});

test("bound rows retain only binding fields and malformed snapshots cannot become legacy summaries", () => {
  const fact = { id: "teams", label: "Teams", value: "Blue", source: "fixture", provenance: "pending", printedAnswer: true };
  const read = boundFacts => parseSummary(JSON.stringify({ printed: [title], boundFacts }));
  assert.deepEqual(read([{ ...fact, clientEntityKey: "ce_private" }]), { printed: [title], boundFacts: [fact] });
  for (const bad of [null, {}, [null], [{ ...fact, source: 0 }], [{ ...fact, printedAnswer: "yes" }]]) {
    assert.equal(read(bad), null);
  }
});
