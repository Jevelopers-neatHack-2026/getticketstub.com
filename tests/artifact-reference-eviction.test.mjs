import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import "./analytics-hooks.mjs";

const retention = await import("../src/customer/studio/versions/retention.ts");
const ref = (n, ext = "png") => `/api/files/${n.toString(16).padStart(64, "0")}.${ext}`;

beforeEach(() => retention.forgetArtifactRefs());

describe("bounded artifact reference index", () => {
  test("keys references by project and version, even when IDs overlap", () => {
    assert.equal(retention.rememberArtifactRef("project-a", "v1", ref(1)), true);
    assert.equal(retention.rememberArtifactRef("project-b", "v1", ref(2)), true);
    assert.equal(retention.knownArtifactRef("project-a", "v1"), ref(1));
    assert.equal(retention.knownArtifactRef("project-b", "v1"), ref(2));
    assert.equal(retention.knownArtifactRef("project-a", "missing"), undefined);
  });

  test("evicts the oldest remaining entry at capacity and refreshes an updated entry", () => {
    for (let i = 0; i < 500; i++) assert.equal(retention.rememberArtifactRef("p", `v${i}`, ref(i + 1)), true);
    assert.equal(retention.rememberArtifactRef("p", "v0", ref(900)), true);
    assert.equal(retention.rememberArtifactRef("p", "v500", ref(501)), true);
    assert.equal(retention.knownArtifactRef("p", "v0"), ref(900));
    assert.equal(retention.knownArtifactRef("p", "v1"), undefined);
    assert.equal(retention.knownArtifactRef("p", "v2"), ref(3));
    assert.equal(retention.knownArtifactRef("p", "v500"), ref(501));
  });

  test("rejects invalid replacements without replacing or evicting a usable reference", () => {
    assert.equal(retention.rememberArtifactRef("p", "v0", ref(1)), true);
    for (let i = 1; i < 500; i++) assert.equal(retention.rememberArtifactRef("p", `v${i}`, ref(i + 1)), true);
    for (const invalid of ["https://example.test/a.png", "/api/files/bad.png", ref(7) + "?q=1"]) {
      assert.equal(retention.rememberArtifactRef("p", "v0", invalid), false);
    }
    assert.equal(retention.knownArtifactRef("p", "v0"), ref(1));
    assert.equal(retention.rememberArtifactRef("p", "v500", ref(501)), true);
    assert.equal(retention.knownArtifactRef("p", "v0"), undefined);
    assert.equal(retention.knownArtifactRef("p", "v1"), ref(2));
  });

  test("clears one exact project and clear-all resets lookup", () => {
    retention.rememberArtifactRef("project", "v", ref(1));
    retention.rememberArtifactRef("project-extra", "v", ref(2));
    retention.rememberArtifactRef("other", "v", ref(3));
    retention.forgetArtifactRefs("project");
    assert.equal(retention.knownArtifactRef("project", "v"), undefined);
    assert.equal(retention.knownArtifactRef("project-extra", "v"), ref(2));
    assert.equal(retention.knownArtifactRef("other", "v"), ref(3));
    retention.forgetArtifactRefs();
    assert.equal(retention.knownArtifactRef("project-extra", "v"), undefined);
    assert.equal(retention.knownArtifactRef("other", "v"), undefined);
  });
});
