import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const { newStub, PALE_HOURS, HARBOUR_GAME } = await import("../src/customer/studio/fixtures.ts");
const { planDemo } = await import("../src/customer/studio/agent/planner.ts");
const { AGENT_SCHEMA, summarize } = await import("../src/customer/studio/agent/protocol.ts");
const { withArt } = await import("../src/customer/studio/agent/apply.ts");
const { setEdition, previewEdition } = await import("../src/customer/studio/editor/ops.ts");
const { encodeStub, decodeStub } = await import("../src/customer/studio/store.ts");
const { artLabel, selectedSummary, sameArt, howMade, compareVersions, versionStatusBadges } = await import("../src/customer/studio/versions/versions.ts");

const art = { kind: "image", src: "data:image/png;base64,AAAA", seed: 7, vibe: "own-asset", provenance: "customer", assetId: "asset-a", assetVersion: 1 };
const version = (id, edition, layer, parentId) => ({ id, edition, art: layer, createdAt: "2026-01-01T00:00:00.000Z", ...(parentId ? { parentId } : {}) });
const stub = (currentArt, candidateArt) => ({
  versions: [version("candidate", "minimal", candidateArt, "current"), version("current", "classic", currentArt)],
  currentVersionId: "current", material: "card", finish: "matte", event: { facts: [] },
  personal: { titleFont: 0, titleColor: "", foilTitle: false, hiddenFields: [] },
});

for (const [name, candidate] of [
  ["upload revision", { ...art, assetVersion: 2 }],
  ["asset ID", { ...art, assetId: "asset-b" }],
  ["provenance", { ...art, provenance: "live" }],
]) {
  test(`${name} prevents edition reuse and is reflected in history`, () => {
    const input = stub(art, candidate);
    const snapshot = structuredClone(input);
    assert.equal(sameArt(art, candidate), false);
    assert.notEqual(howMade(input, input.versions[0]).kind, "edition");
    assert.notEqual(compareVersions(input, "current", "candidate")[0].text, "Art: the same.");
    const preview = previewEdition(input, "minimal");
    assert.equal(preview.currentVersionId, "preview-minimal");
    assert.deepEqual(preview.versions.at(-1).art, art);
    const selected = setEdition(input, "minimal");
    assert.equal(selected.versions.length, 3);
    assert.equal(selected.versions.at(-1).parentId, "current");
    assert.deepEqual(selected.versions.at(-1).art, art);
    assert.equal(selected.currentVersionId, selected.versions.at(-1).id);
    assert.deepEqual(selected.versions.slice(0, 2), input.versions);
    assert.deepEqual(input, snapshot);
  });
}

test("unavailable or missing pictures cannot establish identity", () => {
  for (const missing of [
    { kind: "procedural", seed: 7, vibe: "photo", unavailable: true },
    { ...art, kind: "procedural", src: undefined, unavailable: true },
    { kind: "procedural", seed: 7, provenance: "customer" },
    { kind: "procedural", seed: 7, vibe: "own-asset", provenance: "simulated" },
    { ...art, src: undefined },
    { ...art, src: "" },
    { ...art, unavailable: true },
  ]) {
    const input = stub(missing, { ...missing });
    assert.equal(sameArt(missing, { ...missing }), false);
    assert.match(howMade(input, input.versions[0]).text, /New style: minimal.*cannot be compared/);
    assert.match(compareVersions(input, "current", "candidate")[0].text, /cannot be compared/);
    assert.equal(previewEdition(input, "minimal").currentVersionId, "preview-minimal");
    const selected = setEdition(input, "minimal");
    assert.equal(selected.versions.length, 3);
    assert.equal(selected.versions.at(-1).parentId, "current");
    assert.equal(selected.currentVersionId, selected.versions.at(-1).id);
    assert.match(howMade(selected, selected.versions.at(-1)).text, /New style: minimal.*cannot be compared/);
    assert.match(compareVersions(selected, "current", selected.currentVersionId)[0].text, /cannot be compared/);
    assert.match(howMade(selected, { ...selected.versions.at(-1), edition: "classic" }).text, /cannot be compared/);
  }
});

test("sharing strips inline uploads so matching edition placeholders cannot be reused", () => {
  const shared = decodeStub(encodeStub(stub(art, { ...art })));
  const [candidate, current] = shared.versions;
  assert.equal(current.art.kind, "procedural");
  assert.equal(current.art.src, undefined);
  assert.deepEqual(candidate.art, current.art);
  assert.equal(previewEdition(shared, "minimal").currentVersionId, "preview-minimal");
  const selected = setEdition(shared, "minimal");
  assert.equal(selected.versions.length, 3);
  assert.deepEqual(selected.versions.slice(0, 2), shared.versions);
  assert.equal(selected.versions[2].parentId, current.id);
  assert.equal(selected.currentVersionId, selected.versions[2].id);
  assert.match(howMade(shared, candidate).text, /New style: minimal.*cannot be compared/);
  assert.match(compareVersions(shared, current.id, candidate.id)[0].text, /cannot be compared/);
  assert.equal(artLabel(current.art).sample, true);
});

test("an exact available image reuses the existing edition", () => {
  const input = stub(art, { ...art });
  assert.equal(sameArt(art, { ...art }), true);
  assert.equal(howMade(input, input.versions[0]).kind, "edition");
  assert.equal(compareVersions(input, "current", "candidate")[0].text, "Art: the same.");
  for (const result of [previewEdition(input, "minimal"), setEdition(input, "minimal")]) {
    assert.equal(result.currentVersionId, "candidate");
    assert.deepEqual(result.versions, input.versions);
  }
});

test("a verified server image cannot replace matching inline artwork during an edition change", () => {
  const serverArt = { ...art, src: `/api/files/${"a".repeat(64)}.png` };
  const input = { ...stub(art, serverArt), id: "project" };
  const resolutions = { candidate: { stubId: input.id, versionId: "candidate", status: "resolved", src: art.src } };
  const inline = version("inline", "minimal", { ...art }, "current");
  const withInline = { ...input, versions: [...input.versions, inline] };
  const snapshot = structuredClone(withInline);

  for (const change of [previewEdition, setEdition]) {
    const result = change(input, "minimal", resolutions);
    const selected = result.versions.at(-1);
    assert.equal(result.currentVersionId, selected.id);
    assert.equal(selected.edition, "minimal");
    assert.deepEqual(selected.art, art);
    assert.deepEqual(result.versions.slice(0, -1), snapshot.versions.slice(0, 2));

    const reused = change(withInline, "minimal", resolutions);
    assert.equal(reused.currentVersionId, inline.id);
    assert.equal(reused.versions, withInline.versions);
  }
  assert.deepEqual(withInline, snapshot);
});

test("matching procedural art remains reusable", () => {
  const procedural = { kind: "procedural", seed: 7, provenance: "simulated" };
  const input = stub(procedural, { ...procedural });
  assert.equal(sameArt(procedural, { ...procedural }), true);
  assert.equal(setEdition(input, "minimal").currentVersionId, "candidate");
  assert.equal(previewEdition(input, "minimal").currentVersionId, "candidate");
  assert.equal(howMade(input, input.versions[0]).kind, "edition");
  assert.equal(compareVersions(input, "current", "candidate")[0].text, "Art: the same.");
});

test("a missing server image prevents reuse in history, previews and selection without changing saved versions", async () => {
  const { resolveStubVersionArtifacts, applyResolvedArtifacts } = await import("../src/customer/studio/versions/retention.ts");
  const ref = `/api/files/${"a".repeat(64)}.png`;
  const layer = { ...art, src: ref };
  const input = { ...stub(layer, { ...layer }), id: "project" };
  const snapshot = structuredClone(input);
  const resolutions = await resolveStubVersionArtifacts(input, { fetchImpl: async () => new Response(null, { status: 404 }) });
  assert.equal(resolutions.current.status, "missing");
  assert.equal(resolutions.candidate.status, "missing");
  assert.match(compareVersions(applyResolvedArtifacts(input, resolutions), "current", "candidate")[0].text, /cannot be compared/);
  assert.equal(previewEdition(input, "minimal", resolutions).currentVersionId, "preview-minimal");
  const selected = setEdition(input, "minimal", resolutions);
  assert.equal(selected.versions.length, 3);
  assert.equal(selected.versions[2].parentId, "current");
  assert.deepEqual(selected.versions.slice(0, 2), snapshot.versions);
  assert.deepEqual(input, snapshot);
  for (const id of ["current", "candidate"]) {
    assert.equal(setEdition(input, "minimal", { [id]: resolutions[id] }).versions.length, 3);
  }
});

test("matching server URLs cannot establish identity while a delayed 404 is pending", async () => {
  const { resolveStubVersionArtifacts, applyResolvedArtifacts } = await import("../src/customer/studio/versions/retention.ts");
  const layer = { ...art, src: `/api/files/${"b".repeat(64)}.png` };
  const input = { ...stub(layer, { ...layer }), id: "pending" };
  const gate = Promise.withResolvers();
  const lookup = resolveStubVersionArtifacts(input, { fetchImpl: async () => {
    await gate.promise;
    return new Response(null, { status: 404 });
  } });
  const selected = setEdition(input, "minimal", {});
  const preview = previewEdition(input, "minimal", {});
  const comparison = compareVersions(applyResolvedArtifacts(input, {}), "current", "candidate");
  gate.resolve();
  assert.equal((await lookup).candidate.status, "missing");
  assert.equal(selected.versions.length, 3);
  assert.equal(preview.currentVersionId, "preview-minimal");
  assert.match(comparison[0].text, /cannot be compared/);
});

test("reopening a legacy demo remix of an upload preserves its identity across styles", () => {
  const remix = { kind: "procedural", seed: 8, vibe: "own-asset", provenance: "simulated" };
  const saved = JSON.stringify({
    ...stub(art, art),
    versions: [version("upload", "classic", art), version("current", "classic", remix, "upload")],
  });
  const draft = JSON.parse(saved);
  const changed = JSON.parse(JSON.stringify(setEdition(draft, "minimal")));
  assert.equal(previewEdition(changed, "classic").currentVersionId, "current");
  const restored = setEdition(changed, "classic");
  assert.equal(restored.currentVersionId, "current");
  assert.deepEqual(restored.versions, changed.versions);
  assert.equal(JSON.stringify(draft), saved);
  assert.equal(howMade(draft, draft.versions[1]).kind, "procedural");
  assert.equal(howMade(changed, changed.versions[2]).kind, "edition");
  assert.equal(compareVersions(changed, "current", changed.currentVersionId)[0].text, "Art: the same.");
  assert.match(selectedSummary(changed).text, /procedural art/);
  assert.match(selectedSummary(restored).text, /procedural art/);
});

const generated = { kind: "image", src: "data:image/png;base64,AAAA", seed: 7, vibe: "neon", provenance: "live" };

for (const [event, marker, parentArt] of [
  [PALE_HOURS, "own-asset"],
  [PALE_HOURS, "photo"],
  [HARBOUR_GAME, "own-asset"],
  [PALE_HOURS, "own-asset", generated],
  [PALE_HOURS, "photo", generated],
]) {
  test(`reopening a legacy Ask fallback for ${marker} on ${parentArt ? "a live generated image" : event.title} reuses the procedural remix`, () => {
    const base = newStub(event, "legacy-ask");
    const initial = parentArt ? withArt(base, parentArt) : base;
    const request = { schema: AGENT_SCHEMA, state: summarize(initial) };
    const [action] = planDemo({ ...request, message: `make it look like ${marker}` }).actions;
    const [fallback] = planDemo({ ...request, results: [{ action, status: "failed", code: "network" }] }).actions;
    assert.deepEqual(fallback, { type: "remix_art", procedural: true, vibe: marker });
    // The old fallback copied the action's vibe verbatim into the procedural layer.
    const remix = withArt(initial, { kind: "procedural", seed: 8, vibe: fallback.vibe, provenance: "simulated" });
    const saved = JSON.stringify(setEdition(remix, "classic"));
    const draft = JSON.parse(saved);
    assert.equal(draft.versions.length, initial.versions.length + 2);
    const [original, copy] = draft.versions.slice(-2);
    assert.equal(original.art.vibe, marker);
    for (const result of [previewEdition(draft, "researched"), setEdition(draft, "researched")]) {
      assert.equal(result.currentVersionId, original.id);
      assert.deepEqual(result.versions, draft.versions);
      assert.match(selectedSummary(result).text, /procedural art/);
    }
    assert.equal(howMade(draft, original).kind, "procedural");
    assert.equal(howMade(draft, copy).kind, "edition");
    assert.equal(compareVersions(draft, original.id, copy.id)[0].text, "Art: the same.");
    assert.equal(JSON.stringify(draft), saved);
  });
}

test("sharing drops the generated image but keeps its legacy Ask remix reusable", () => {
  const initial = withArt(newStub(PALE_HOURS, "legacy-shared"), generated);
  const remix = withArt(initial, { kind: "procedural", seed: 8, vibe: "own-asset", provenance: "simulated" });
  const shared = decodeStub(encodeStub(setEdition(remix, "classic")));
  const [, parent, original, copy] = shared.versions;
  assert.match(compareVersions(shared, parent.id, original.id)[0].text, /cannot be compared/);
  assert.equal(compareVersions(shared, original.id, copy.id)[0].text, "Art: the same.");
  assert.equal(previewEdition(shared, "researched").currentVersionId, original.id);
  assert.equal(setEdition(shared, "researched").currentVersionId, original.id);
});

test("a bundled parent does not make ambiguous or stripped uploads reusable", () => {
  const initial = newStub(PALE_HOURS, "legacy-upload");
  const layer = { kind: "procedural", seed: 8, vibe: "own-asset", provenance: "simulated" };
  for (const child of [
    { ...layer, seed: initial.versions[0].art.seed },
    { ...layer, src: "" },
    { ...layer, assetId: "asset-a" },
    { ...layer, assetVersion: 1 },
    { ...layer, unavailable: true },
    { ...layer, provenance: "customer" },
    art,
  ]) {
    const shared = decodeStub(encodeStub(setEdition(withArt(initial, child), "classic")));
    const [, original, copy] = shared.versions;
    assert.match(selectedSummary(shared).text, /image not kept/);
    assert.match(compareVersions(shared, original.id, copy.id)[0].text, /cannot be compared/);
    assert.equal(previewEdition(shared, "researched").currentVersionId, "preview-researched");
    assert.equal(setEdition(shared, "researched").versions.length, 4);
  }
});

test("an unknown or released demo image cannot establish an Ask fallback", () => {
  const initial = newStub(PALE_HOURS, "legacy-unknown");
  const [parent] = initial.versions;
  for (const fields of [{ src: "/brand/unknown.webp" }, { src: undefined }, { unavailable: true }]) {
    const draft = { ...initial, versions: [{ ...parent, art: { ...parent.art, ...fields } }] };
    const child = withArt(draft, { kind: "procedural", seed: 8, vibe: "own-asset", provenance: "simulated" });
    assert.match(selectedSummary(child).text, /image not kept/);
    assert.equal(previewEdition(setEdition(child, "classic"), "researched").currentVersionId, "preview-researched");
  }
});

for (const parent of [art, generated]) {
  test(`a ${parent.provenance} parent alone cannot establish a procedural remix`, () => {
    for (const fields of [{ seed: parent.seed }, { assetId: "asset-a" }, { assetVersion: 1 }, { unavailable: true }]) {
      const child = { kind: "procedural", seed: 8, vibe: "own-asset", provenance: "simulated", ...fields };
      const input = { ...stub(parent, parent), versions: [version("parent", "classic", parent), version("current", "classic", child, "parent")] };
      assert.match(selectedSummary(input).text, /image not kept/);
      assert.equal(setEdition(setEdition(input, "minimal"), "classic").versions.length, 4);
    }
  });
}

test("sharing strips the live photo but preserves edition reuse for its legacy procedural remix", async () => {
  const { resolveStubVersionArtifacts } = await import("../src/customer/studio/versions/retention.ts");
  const photo = { kind: "image", src: "data:image/png;base64,AAAA", seed: 7, vibe: "photo", provenance: "live" };
  const remix = { kind: "procedural", seed: 8, vibe: "photo", provenance: "simulated" };
  const draft = {
    ...stub(photo, photo), id: "shared",
    versions: [version("photo", "classic", photo), version("current", "classic", remix, "photo")],
  };
  const shared = decodeStub(encodeStub(setEdition(draft, "minimal")));
  const savedVersions = structuredClone(shared.versions);
  const [parent, original, copy] = shared.versions;
  assert.deepEqual(parent.art, { kind: "procedural", seed: 7, vibe: "photo", provenance: "live" });
  assert.match(compareVersions(shared, parent.id, original.id)[0].text, /cannot be compared/);
  assert.equal(compareVersions(shared, original.id, copy.id)[0].text, "Art: the same.");
  assert.equal(howMade(shared, copy).kind, "edition");

  const resolutions = await resolveStubVersionArtifacts(shared);
  assert.equal(resolutions[parent.id].status, "unavailable");
  assert.equal(resolutions[original.id].status, "inline");
  assert.equal(resolutions[copy.id].status, "inline");
  for (const result of [previewEdition(shared, "classic"), setEdition(shared, "classic", resolutions)]) {
    assert.equal(result.currentVersionId, original.id);
    assert.deepEqual(result.versions, savedVersions);
  }
});

test("reopened legacy photo remixes and style copies remain available without changing saved artwork", async () => {
  const { resolveStubVersionArtifacts, releaseArt } = await import("../src/customer/studio/versions/retention.ts");
  const photo = { kind: "image", src: "data:image/png;base64,AAAA", seed: 7, vibe: "photo" };
  const remix = { kind: "procedural", seed: 8, vibe: "photo", provenance: "simulated" };
  const saved = { ...stub(photo, photo), id: "draft", versions: [version("photo", "classic", photo), version("current", "classic", remix, "photo")] };
  const draft = JSON.parse(JSON.stringify(saved));
  const changed = JSON.parse(JSON.stringify(setEdition(draft, "minimal")));
  assert.equal(previewEdition(changed, "classic").currentVersionId, "current");
  const restored = setEdition(changed, "classic");
  assert.equal(restored.currentVersionId, "current");
  assert.deepEqual(restored.versions, changed.versions);
  assert.deepEqual(draft, saved);
  assert.equal(compareVersions(changed, "current", changed.currentVersionId)[0].text, "Art: the same.");
  assert.equal(howMade(changed, changed.versions.at(-1)).kind, "edition");
  assert.match(selectedSummary(changed).text, /procedural art/);
  const resolutions = await resolveStubVersionArtifacts(changed);
  assert.equal(resolutions.current.status, "inline");
  assert.equal(resolutions[changed.currentVersionId].status, "inline");
  assert.ok(!versionStatusBadges(changed, changed.versions.at(-1), null).some((b) => b.kind === "unavailable"));

  const released = releaseArt(version("released", "classic", photo));
  const missing = { ...draft, currentVersionId: "released", versions: [released, version("copy", "minimal", released.art, "released")] };
  assert.match(compareVersions(missing, "released", "copy")[0].text, /cannot be compared/);
  assert.equal(previewEdition(missing, "minimal").currentVersionId, "preview-minimal");
  assert.equal((await resolveStubVersionArtifacts(missing)).released.status, "unavailable");
  for (const ambiguous of [
    { ...remix, seed: photo.seed },
    { ...remix, unavailable: true },
    { ...remix, assetId: "asset-a" },
  ]) {
    const input = { ...draft, versions: [draft.versions[0], version("current", "classic", ambiguous, "photo")] };
    assert.match(selectedSummary(input).text, /image not kept/);
    assert.notEqual((await resolveStubVersionArtifacts(input)).current.status, "inline");
  }
  const orphan = { ...draft, versions: [version("current", "classic", remix, "missing")] };
  assert.match(selectedSummary(orphan).text, /image not kept/);
});
