import assert from "node:assert/strict";
import { test } from "node:test";
import { loadServerModule } from "./lib/load-server.mjs";

const { readStub } = await loadServerModule("src/server/validate.ts");
const { CUSTOM_SIZE_POLICY, STUB_SIZE_PRESETS, isValidStubSizeSpec, presetSizeSpec } = await loadServerModule("src/customer/studio/stub/sizes.ts");

const stub = (stubSize) => ({
  id: "stored-size",
  event: { title: "Example" },
  versions: [],
  personal: { ...(stubSize === undefined ? {} : { stubSize }) },
});

test("server reader accepts each reviewed preset in both orientations and keeps perforation", () => {
  for (const preset of STUB_SIZE_PRESETS) {
    for (const orientation of ["landscape", "portrait"]) {
      const input = presetSizeSpec(preset.id, orientation, "stub-right");
      assert.equal(isValidStubSizeSpec(input), true, `${preset.id} ${orientation}`);
      const saved = readStub(stub(input), 0).personal.stubSize;
      assert.deepEqual(saved, { ...input });
    }
  }
});

test("server reader accepts policy-backed custom dimensions and canonicalizes them", () => {
  const input = {
    kind: "custom",
    widthIn: 6,
    heightIn: 2.5,
    orientation: "landscape",
    templateId: CUSTOM_SIZE_POLICY.templateId,
    templateRevision: CUSTOM_SIZE_POLICY.templateRevision,
    perforation: "stub-bottom",
    ignored: "untrusted extra",
  };
  assert.equal(isValidStubSizeSpec(input), true);
  assert.deepEqual(readStub(stub(input), 0).personal.stubSize, {
    kind: "custom",
    widthIn: 6,
    heightIn: 2.5,
    orientation: "landscape",
    templateId: CUSTOM_SIZE_POLICY.templateId,
    templateRevision: CUSTOM_SIZE_POLICY.templateRevision,
    perforation: "stub-bottom",
  });
});

test("server reader rejects inconsistent preset identity and geometry", () => {
  const preset = presetSizeSpec("classic_5_5x2");
  const invalid = [
    { ...preset, presetId: "unknown_preset" },
    { ...preset, widthIn: 2, heightIn: 5.5 },
    { ...preset, templateRevision: "stale" },
    { ...preset, templateId: "other-template" },
  ];
  for (const value of invalid) {
    assert.equal(isValidStubSizeSpec(value), false);
    assert.throws(() => readStub(stub(value), 0), /invalid size settings/);
  }
});

test("server reader rejects invalid custom policy metadata, swapped dimensions, and malformed numbers", () => {
  const valid = {
    kind: "custom",
    widthIn: 6,
    heightIn: 2.5,
    orientation: "landscape",
    templateId: CUSTOM_SIZE_POLICY.templateId,
    templateRevision: CUSTOM_SIZE_POLICY.templateRevision,
  };
  for (const value of [
    { ...valid, widthIn: 2.5, heightIn: 6 },
    { ...valid, templateId: "unknown-template" },
    { ...valid, templateRevision: "stale" },
    { ...valid, widthIn: Number.NaN },
    { ...valid, heightIn: Number.POSITIVE_INFINITY },
    { ...valid, widthIn: "6" },
    { ...valid, heightIn: null },
  ]) {
    assert.equal(isValidStubSizeSpec(value), false);
    assert.throws(() => readStub(stub(value), 0), /invalid size settings/);
  }
});

test("omitted legacy sizes stay absent", () => {
  const saved = readStub(stub(undefined), 0);
  assert.equal(Object.hasOwn(saved.personal, "stubSize"), false);
});
