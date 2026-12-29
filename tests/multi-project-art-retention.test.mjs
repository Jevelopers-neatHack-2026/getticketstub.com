import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import "./analytics-hooks.mjs";

const retention = await import("../src/customer/studio/versions/retention.ts");
const inline = (tag) => `data:image/png;base64,synthetic-${tag}`;
const version = (id, createdAt, src = inline(id)) => ({
  id,
  parentId: null,
  edition: "researched",
  art: { kind: "image", src, seed: 7, provenance: "live" },
  createdAt,
});
const project = (id, versions, currentVersionId) => ({
  id, createdAt: "2026-01-01T00:00:00.000Z", event: { type: "concert", title: id, facts: [] },
  versions, currentVersionId, personal: { titleFont: 0, titleColor: "", foilTitle: false, hiddenFields: [], friends: [] },
  material: "card", finish: "matte", torn: false, wallAngle: 0, photos: [],
});
const at = (day) => `2026-02-${String(day).padStart(2, "0")}T00:00:00.000Z`;
const fixture = () => [
  project("alpha", [version("shared", at(3)), version("a-selected", at(8)), version("a-file", at(1), "/art/a.png")], "a-selected"),
  project("beta", [version("shared", at(2)), version("b-selected", at(9)), version("b-old", at(5))], "b-selected"),
];
const key = (s, v) => `${s.id}:${v.id}`;
const released = (stubs) => stubs.flatMap((s) => s.versions.filter((v) => v.art.unavailable).map((v) => key(s, v)));
const expectedAfterRelease = (input, keys) => input.map((s) => ({
  ...s,
  versions: s.versions.map((v) => keys.includes(key(s, v))
    ? { ...v, art: { ...v.art, kind: "procedural", src: undefined, unavailable: true } }
    : v),
}));

beforeEach(() => retention.forgetArtifactRefs());

test("releasable orders unselected inline art across projects and distinguishes repeated version IDs", () => {
  assert.deepEqual(retention.releasable(fixture()), [
    { stubId: "beta", versionId: "shared", at: at(2) },
    { stubId: "alpha", versionId: "shared", at: at(3) },
    { stubId: "beta", versionId: "b-old", at: at(5) },
  ]);
});

test("releaseOldest incrementally releases the exact oldest images and preserves selections and non-inline art", () => {
  const input = fixture();
  const first = retention.releaseOldest(input, 1);
  assert.deepEqual(released(first), ["beta:shared"]);
  assert.deepEqual(first, expectedAfterRelease(input, ["beta:shared"]));
  assert.equal(first[0].versions.find((v) => v.id === "shared").art.src, inline("shared"));
  assert.equal(first[1].versions.find((v) => v.id === "shared").art.unavailable, true);
  assert.equal(first[0].versions.find((v) => v.id === "a-selected").art.src, inline("a-selected"));
  assert.equal(first[0].versions.find((v) => v.id === "a-file").art.src, "/art/a.png");
  const second = retention.releaseOldest(first, 1);
  assert.deepEqual(released(second), ["alpha:shared", "beta:shared"]);
  assert.deepEqual(second, expectedAfterRelease(input, ["alpha:shared", "beta:shared"]));
  assert.equal(second[0].versions.find((v) => v.id === "shared").art.unavailable, true);
  assert.equal(second[1].versions.find((v) => v.id === "shared").art.unavailable, true);
  assert.equal(second[1].versions.find((v) => v.id === "b-selected").art.src, inline("b-selected"));
  assert.equal(second[1].versions.find((v) => v.id === "b-old").art.src, inline("b-old"));
});

test("frozen inputs stay unchanged; oversized counts release every candidate while preserving history", () => {
  const input = fixture();
  const before = structuredClone(input);
  for (const s of input) { for (const v of s.versions) { Object.freeze(v.art); Object.freeze(v); } Object.freeze(s.versions); Object.freeze(s); }
  Object.freeze(input);
  const result = retention.releaseOldest(input, 99);
  assert.deepEqual(released(result), ["alpha:shared", "beta:shared", "beta:b-old"]);
  assert.deepEqual(input, before);
  assert.deepEqual(result, expectedAfterRelease(before, ["alpha:shared", "beta:shared", "beta:b-old"]));
});

test("zero count returns the original wall unchanged", () => {
  const input = fixture();
  assert.strictEqual(retention.releaseOldest(input, 0), input);
  assert.deepEqual(released(input), []);
});
