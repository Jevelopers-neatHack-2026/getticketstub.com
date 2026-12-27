import assert from "node:assert/strict";
import { test } from "node:test";
import { loadServerModule } from "./lib/load-server.mjs";

const { fieldTextFor, inspectStubTypography, checkBatchTypography } = await loadServerModule("src/customer/studio/stub/fonts.ts");

const fact = (id, label, overrides = {}) => ({ id, label, value: "present", source: "fixture", confidence: 0.9, provenance: "simulated", kept: true, ...overrides });
const makeStub = (facts, hiddenFields = []) => ({
  id: "fixture",
  event: { title: "Concert", dateISO: "2026-10-12", facts },
  versions: [{ id: "v1", edition: "researched" }],
  currentVersionId: "v1",
  personal: { hiddenFields, titleFont: 0, friends: [] },
});
const factCodes = (stub) => inspectStubTypography(stub).findings.filter((f) => f.field === "facts").map((f) => f.code);

test("fact text follows inclusion, preserving order and repeated labels", () => {
  const stub = makeStub([
    fact("first", "Encore"),
    fact("hidden", "東京", { clientEntityKey: "ce_hidden" }),
    fact("excluded", "x".repeat(200), { kept: false }),
    fact("date", "日付"),
    fact("pending", "未確認", { provenance: "pending" }),
    fact("second", "Encore"),
    fact("empty", "空", { value: "  " }),
  ], ["ce_hidden"]);
  assert.equal(fieldTextFor(stub, "facts"), "Encore · Encore");
  assert.deepEqual(factCodes(stub), []);
  assert.equal(inspectStubTypography(stub).approvalBlocked, false);
  assert.equal(fieldTextFor({ ...stub, personal: { ...stub.personal, hiddenFields: ["facts"] } }, "facts"), "");
});

test("included and restored optional facts produce their relevant findings", () => {
  const hidden = fact("hidden", "東京");
  const long = fact("long", "x".repeat(200), { kept: false });
  const stub = makeStub([hidden, long], ["hidden"]);
  assert.deepEqual(factCodes(stub), []);
  const restored = { ...stub, personal: { ...stub.personal, hiddenFields: [] } };
  assert.deepEqual(factCodes(restored), ["unsupported_glyph"]);
  const includedLong = { ...stub, event: { ...stub.event, facts: [hidden, { ...long, kept: true }] } };
  assert.deepEqual(factCodes(includedLong), ["overflow"]);
  const included = makeStub([fact("included", "東京")]);
  assert.deepEqual(factCodes(included), ["unsupported_glyph"]);
  assert.equal(inspectStubTypography(included).approvalBlocked, true);
});

test("batch inspection reports only rows with included problematic facts", () => {
  const hidden = makeStub([fact("hidden", "東京")], ["hidden"]);
  const included = makeStub([fact("included", "東京")]);
  const batch = checkBatchTypography([hidden, included]);
  assert.equal(batch.ok, false);
  assert.deepEqual(batch.findings.map(({ rowIndex, field, code }) => ({ rowIndex, field, code })), [
    { rowIndex: 1, field: "facts", code: "unsupported_glyph" },
  ]);
  assert.equal(checkBatchTypography([hidden]).ok, true);
});
