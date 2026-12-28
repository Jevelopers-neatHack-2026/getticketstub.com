import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const { compareVersions, reconcileVersions } = await import("../src/customer/studio/generation/reconcile.ts");
const { releaseArt } = await import("../src/customer/studio/versions/retention.ts");

const version = () => ({
  id: "v1", parentId: "v0", edition: "researched", createdAt: "2026-01-01",
  art: { kind: "image", src: "/art/example.webp", seed: 3, provenance: "live" },
  context: {
    material: "card", finish: "matte", keptFacts: ["Venue", "Date", "Venue"],
    personal: { titleFont: 1, titleColor: "red", foilTitle: false, hiddenFields: ["a", "b"],
      typography: { catalogVersion: "1", fields: { title: { familyId: "font", sizePt: 12 } } } },
  },
});

for (const [name, change] of [
  ["material", (c) => { c.material = "metal"; }],
  ["finish", (c) => { c.finish = "gloss"; }],
  ["personal settings", (c) => { c.personal.typography.fields.title.sizePt = 14; }],
  ["kept facts", (c) => { c.keptFacts[0] = "Other"; }],
  ["fact order", (c) => { c.keptFacts = ["Date", "Venue", "Venue"]; }],
  ["repeated facts", (c) => { c.keptFacts = ["Venue", "Date"]; }],
  ["personal array order", (c) => { c.personal.hiddenFields.reverse(); }],
]) {
  test(`conflicting ${name} blocks reconciliation without changing either history`, () => {
    const a = version();
    const b = structuredClone(a);
    change(b.context);
    const draft = [a];
    const stored = [b];
    const before = structuredClone({ draft, stored });
    assert.equal(compareVersions(a, b), "different");
    assert.equal(compareVersions(b, a), "different");
    assert.deepEqual(reconcileVersions(draft, stored), { status: "conflict", versionId: "v1" });
    assert.deepEqual({ draft, stored }, before);
  });
}

test("property order at every level does not change context identity", () => {
  const a = version();
  const b = structuredClone(a);
  b.context = { personal: { typography: { fields: { title: { sizePt: 12, familyId: "font" } }, catalogVersion: "1" }, hiddenFields: ["a", "b"], foilTitle: false, titleColor: "red", titleFont: 1 }, keptFacts: ["Venue", "Date", "Venue"], finish: "matte", material: "card" };
  assert.equal(compareVersions(a, b), "same");
  assert.equal(reconcileVersions([a], [b]).status, "ok");
});

test("released pictures do not mask context conflicts", () => {
  const a = version();
  const b = releaseArt(structuredClone(a));
  assert.equal(compareVersions(a, b), "same");
  b.context.material = "metal";
  assert.equal(compareVersions(a, b), "different");
  assert.equal(compareVersions(b, a), "different");
  assert.deepEqual(reconcileVersions([a], [b]), { status: "conflict", versionId: "v1" });
});

test("older versions missing context remain compatible in either direction", () => {
  const a = version();
  const old = structuredClone(a);
  delete old.context;
  for (const [left, right] of [[a, old], [old, a], [old, structuredClone(old)]]) {
    assert.equal(compareVersions(left, right), "same");
    assert.equal(reconcileVersions([left], [right]).status, "ok");
  }
});
