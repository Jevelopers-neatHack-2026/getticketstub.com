import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { beforeEach, test } from "node:test";
import "./analytics-hooks.mjs";
const { applyResolvedArtifacts, forgetArtifactRefs, resolveStubVersionArtifacts } = await import("../src/customer/studio/versions/retention.ts");

const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAHhgCAh6X4CYAAAAASUVORK5CYII=", "base64");
const ref = `/api/files/${createHash("sha256").update(bytes).digest("hex")}.png`;
const otherRef = `/api/files/${"a".repeat(64)}.png`;
const data = `data:image/png;base64,${bytes.toString("base64")}`;
const version = (id) => ({ id, edition: "researched", createdAt: "2026-01-01", art: { kind: "procedural", provenance: "live", seed: id, unavailable: true } });
const stub = () => ({ id: "project", versions: [version("v1"), version("v2")], currentVersionId: "v2" });
const remoteVersion = (v, src) => ({ ...v, art: { ...v.art, kind: "image", unavailable: false, src } });
const item = (id, uri) => ({ project_id: "project", design_version_id: id, artifact: { uri } });
const fetches = [];
const fetchImpl = async (url) => {
  fetches.push(url);
  assert.equal(url, ref);
  return new Response(bytes, { headers: { "content-type": "image/png" } });
};
beforeEach(() => { forgetArtifactRefs(); fetches.length = 0; });

test("malformed wall entries and missing art do not block valid siblings", async () => {
  const s = stub();
  const before = structuredClone(s);
  const results = await resolveStubVersionArtifacts(s, {
    wallLookup: async () => ({ status: 200, stubs: [null, { id: "project", versions: [null, { ...s.versions[0], art: undefined }, remoteVersion(s.versions[1], ref)] }] }),
    creativeLookup: async () => ({ status: 200, items: [null, item("v1", ref)] }), fetchImpl,
  });
  assert.equal(results.v1.status, "resolved");
  assert.equal(results.v2.status, "resolved");
  assert.deepEqual(s, before);
  assert.equal(applyResolvedArtifacts(s, results).currentVersionId, "v2");
});

test("rejected lookup promises fall back and preserve unrelated local artwork", async () => {
  const s = stub();
  s.versions[1] = remoteVersion(s.versions[1], data);
  const result = await resolveStubVersionArtifacts(s, { wallLookup: async () => { throw Error("wall"); }, creativeLookup: async () => { throw Error("creative"); }, fetchImpl });
  assert.equal(result.v1.status, "unavailable");
  assert.equal(result.v2.status, "inline");
  assert.deepEqual(fetches, []);
  const recovered = await resolveStubVersionArtifacts(s, { wallLookup: async () => { throw Error("wall"); }, creativeLookup: async () => ({ status: 200, items: [item("v1", ref)] }), fetchImpl });
  assert.equal(recovered.v1.status, "resolved");
});

for (const order of [false, true]) {
  test(`inherited MIME names do not conflict with valid artwork in order ${order}`, async () => {
    for (const mediaType of ["constructor", "toString", "__proto__"]) {
      forgetArtifactRefs();
      fetches.length = 0;
      const entries = [item("v1", ref), {
        project_id: "project", design_version_id: "v1",
        artifact: { content_hash: `sha256:${"a".repeat(64)}`, media_type: mediaType },
      }];
      if (order) entries.reverse();
      const result = await resolveStubVersionArtifacts(stub(), {
        creativeLookup: async () => ({ status: 200, items: entries }), fetchImpl,
      });
      assert.equal(result.v1.status, "resolved", mediaType);
      assert.deepEqual(fetches, [ref]);
    }
  });
  test(`conflicting creative results are refused in order ${order}`, async () => {
    const s = stub();
    const conflicts = [item("v1", ref), item("v1", otherRef)];
    if (order) conflicts.reverse();
    const result = await resolveStubVersionArtifacts(s, { creativeLookup: async () => ({ status: 200, items: [null, ...conflicts, item("v2", ref)] }), fetchImpl });
    assert.ok(["invalid", "unavailable"].includes(result.v1.status));
    assert.equal(result.v2.status, "resolved");
    assert.deepEqual(fetches, [ref]);
  });
  test(`conflicting wall results are refused in order ${order}`, async () => {
    const s = stub();
    const conflicts = [remoteVersion(s.versions[0], ref), remoteVersion(s.versions[0], otherRef)];
    if (order) conflicts.reverse();
    const result = await resolveStubVersionArtifacts(s, { wallLookup: async () => ({ status: 200, stubs: [{ id: s.id, versions: [...conflicts, remoteVersion(s.versions[1], ref)] }] }), fetchImpl });
    assert.ok(["invalid", "unavailable"].includes(result.v1.status));
    assert.equal(result.v2.status, "resolved");
    assert.deepEqual(fetches, [ref]);
  });
}

test("result application requires both stub and version identities for success and refusal", () => {
  const s = stub();
  const before = structuredClone(s);
  for (const result of [
    { stubId: "project", versionId: "v2", status: "resolved", src: data },
    { stubId: "other", versionId: "v1", status: "resolved", src: data },
    { stubId: "project", versionId: "v2", status: "invalid" },
  ]) assert.strictEqual(applyResolvedArtifacts(s, { v1: result }), s);
  const view = applyResolvedArtifacts(s, { v1: { stubId: "project", versionId: "v1", status: "resolved", src: data } });
  assert.equal(view.versions[0].art.src, data);
  assert.deepEqual(s, before);
});
