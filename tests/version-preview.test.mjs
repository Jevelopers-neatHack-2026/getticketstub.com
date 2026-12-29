import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";
const { previewStubForVersion } = await import("../src/customer/studio/versions/preview.ts");

const options = {
  stubSize: { kind: "custom", widthIn: 7, heightIn: 2, orientation: "landscape", templateId: "ticket", templateRevision: "1" },
  typography: { catalogVersion: "1", fields: { title: { familyId: "serif", sizePt: 18 } } },
  assetOverlay: { assetId: "asset", assetVersion: 1, assetHash: "hash", role: "overlay", xPct: 20, yPct: 30, scalePct: 100, crop: { mode: "contain", x: 0, y: 0, zoom: 1 } },
};
const personal = { titleFont: 0, titleColor: "black", foilTitle: false, hiddenFields: [], friends: [{ name: "Guest", claimed: false }] };
const context = (extra = {}) => ({ material: "paper", finish: "matte", keptFacts: [], personal: { titleFont: 1, titleColor: "red", foilTitle: true, hiddenFields: ["venue"], note: "Past note", ...extra } });
const makeStub = (currentExtra, pastExtra) => {
  const old = { id: "old", edition: "classic", art: { kind: "procedural", seed: 1 }, createdAt: "2026-01-01", context: context(pastExtra) };
  const current = { id: "current", edition: "classic", art: { kind: "procedural", seed: 2 }, createdAt: "2026-01-02", context: context() };
  return { id: "stub", currentVersionId: current.id, versions: [old, current], personal: { ...personal, ...currentExtra }, material: "card", finish: "foil" };
};

for (const [field, value] of Object.entries(options)) {
  test(`historical preview restores absence of ${field}`, () => {
    const stub = makeStub({ [field]: value }, {});
    assert.equal(previewStubForVersion(stub, stub.versions[0]).personal[field], undefined);
  });
  test(`historical preview restores recorded ${field}`, () => {
    const stub = makeStub({}, { [field]: value });
    assert.deepEqual(previewStubForVersion(stub, stub.versions[0]).personal[field], value);
  });
}

test("historical settings project without changing the stub or version records", () => {
  const stub = makeStub(options, {});
  const before = structuredClone(stub);
  const preview = previewStubForVersion(stub, stub.versions[0]);
  assert.equal(preview.currentVersionId, "old");
  assert.equal(preview.material, "paper");
  assert.equal(preview.finish, "matte");
  assert.equal(preview.personal.titleFont, 1);
  assert.equal(preview.personal.titleColor, "red");
  assert.equal(preview.personal.foilTitle, true);
  assert.equal(preview.personal.note, "Past note");
  assert.deepEqual(preview.personal.hiddenFields, ["venue"]);
  assert.notEqual(preview.personal.hiddenFields, stub.versions[0].context.personal.hiddenFields);
  assert.deepEqual(preview.personal.friends, personal.friends);
  assert.deepEqual(stub, before);
});

test("selected version and older versions without context keep current settings", () => {
  const stub = makeStub(options, {});
  const selected = previewStubForVersion(stub, stub.versions[1]);
  assert.deepEqual(selected.personal, stub.personal);
  assert.equal(selected.material, stub.material);
  assert.equal(selected.finish, stub.finish);
  const legacy = { ...stub.versions[0], context: undefined };
  const preview = previewStubForVersion(stub, legacy);
  assert.equal(preview.currentVersionId, legacy.id);
  assert.deepEqual(preview.personal, stub.personal);
  assert.equal(preview.material, stub.material);
  assert.equal(preview.finish, stub.finish);
});
