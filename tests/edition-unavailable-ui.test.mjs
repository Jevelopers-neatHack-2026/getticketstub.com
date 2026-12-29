import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import "./analytics-hooks.mjs";

registerHooks({ load(url, context, next) {
  return url.endsWith(".css") ? { format: "module", shortCircuit: true, source: "export default {}" } : next(url, context);
} });
const { RemixPanel } = await import("../src/customer/studio/editor/RemixSheet.tsx");
const { setEdition, addArtVersion } = await import("../src/customer/studio/editor/ops.ts");
const { reportVersionChange } = await import("../src/customer/studio/editor/version-events.ts");
const { VersionsPanel } = await import("../src/customer/studio/versions/VersionsPanel.tsx");
const { detectCrossTabSelectionConflict, adoptCrossTabSelection, versionHash } = await import("../src/customer/studio/versions/versions.ts");
const art = { kind: "procedural", seed: 1, vibe: "photo", unavailable: true };
const current = { id: "current", edition: "classic", art, createdAt: "2026-01-01T00:00:00.000Z" };
const stub = { id: "project", versions: [current], currentVersionId: current.id, material: "card", finish: "matte", event: { title: "Show", dateISO: "2026-01-01", venue: "Hall", facts: [] }, personal: { titleFont: 0, titleColor: "", foilTitle: false, hiddenFields: [], friends: [] } };

test("Remix skips unavailable artwork after a style change while Versions offers the earlier version", () => {
  const generation = { get: () => null, version: () => 0, subscribe: () => () => {} };
  const render = (s) => renderToStaticMarkup(React.createElement(RemixPanel, { stub: s, generation, onChange() {}, onDescribe() {} }));
  assert.doesNotMatch(render(stub), /Go back to/);
  const styled = structuredClone(setEdition(stub, "minimal"));
  assert.doesNotMatch(render(styled), /Go back to/);
  const history = renderToStaticMarkup(React.createElement(VersionsPanel, {
    stub: styled, layout: "side", resolutions: {}, retryArtifacts() {}, onChange() {},
  }));
  assert.match(history, new RegExp(`aria-label="Select version ${versionHash(current)}"`));
});

test("Remix skips server artwork after a failed lookup and keeps available earlier art", () => {
  const generation = { get: () => null, version: () => 0, subscribe: () => () => {} };
  const photo = { ...current, art: { kind: "image", seed: 1, vibe: "photo", src: `/api/files/${"a".repeat(64)}.png` } };
  const demo = { ...photo, id: "demo", art: { kind: "procedural", seed: 2, vibe: "Neon", provenance: "simulated" } };
  const remixed = addArtVersion({ ...stub, versions: [demo, photo] }, { kind: "procedural", seed: 3 });
  const render = (resolutions) => renderToStaticMarkup(React.createElement(RemixPanel, {
    stub: remixed, resolutions, generation, onChange() {}, onDescribe() {},
  }));
  assert.doesNotMatch(render({}), /Go back to Your photo/);
  assert.match(render({}), /Go back to Neon/);
  assert.doesNotMatch(render({ [photo.id]: { stubId: "other", versionId: photo.id, status: "resolved", src: "data:image/png;base64,AAAA", serverRef: photo.art.src } }), /Go back to Your photo/);
  assert.match(render({ [photo.id]: { stubId: stub.id, versionId: photo.id, status: "resolved", src: "data:image/png;base64,AAAA", serverRef: photo.art.src } }), /Go back to Your photo/);
  const html = render({ [photo.id]: { stubId: stub.id, versionId: photo.id, status: "missing" } });
  assert.doesNotMatch(html, /Go back to Your photo/);
  assert.match(html, /Go back to Neon/);
});

test("a style change with unavailable art emits a version selection; new art still emits art applied", () => {
  const events = [];
  const report = (...args) => events.push(args);
  const styled = setEdition(stub, "minimal");
  reportVersionChange(stub, styled, "visit", 1, report);
  assert.deepEqual(events, [["version_selected", { version: styled.currentVersionId, versions: 2 }, "project", { idempotencyKey: `vs:project:${styled.currentVersionId}:visit:1` }]]);
  events.length = 0;
  const remixed = addArtVersion(stub, { ...art, unavailable: false, kind: "image", src: "data:image/png;base64,AAAA" });
  reportVersionChange(stub, remixed, "visit", 2, report);
  assert.equal(events[0][0], "art_applied");
  assert.equal(events[0][1].via, "photo");
  events.length = 0;
  reportVersionChange(stub, stub, "visit", 3, report);
  assert.equal(events.length, 0);
});

test("adopting a serialized cross-tab style selection reports selection even when artwork is unavailable", () => {
  const remote = setEdition(stub, "minimal");
  const conflict = detectCrossTabSelectionConflict(stub, JSON.stringify([remote]));
  assert.ok(conflict);
  const adopted = adoptCrossTabSelection(stub, conflict);
  assert.equal(adopted.currentVersionId, remote.currentVersionId);
  assert.equal(adopted.versions.length, 2);
  assert.notEqual(adopted.versions[1].art, art);
  const events = [];
  reportVersionChange(stub, adopted, "visit", 1, (...args) => events.push(args), "selection");
  assert.deepEqual(events, [["version_selected", { version: adopted.currentVersionId, versions: 2 }, "project", { idempotencyKey: `vs:project:${adopted.currentVersionId}:visit:1` }]]);

  // Both panel placements must carry the intent all the way to event reporting.
  const panel = readFileSync(new URL("../src/customer/studio/versions/VersionsPanel.tsx", import.meta.url), "utf8");
  const editor = readFileSync(new URL("../src/customer/studio/editor/Editor.tsx", import.meta.url), "utf8");
  const inspector = readFileSync(new URL("../src/customer/studio/editor/Inspector.tsx", import.meta.url), "utf8");
  assert.match(panel, /onChange\(next, \{ intent: "selection" \}\)/);
  assert.match(editor, /reportVersionChange\(prev, s, visitId, revisionRef\.current, reportEvent, opts\?\.intent\)/);
  assert.match(editor, /<VersionsPanel stub=\{stub\} onChange=\{update\}/);
  assert.match(editor, /<Inspector stub=\{stub\} selected=\{selected\} onChange=\{update\}/);
  assert.match(inspector, /<VersionsPanel stub=\{stub\} onChange=\{onChange\}/);
});

test("editor shares artwork resolution with style controls and both history layouts", () => {
  const editor = readFileSync(new URL("../src/customer/studio/editor/Editor.tsx", import.meta.url), "utf8");
  const inspector = readFileSync(new URL("../src/customer/studio/editor/Inspector.tsx", import.meta.url), "utf8");
  const grid = readFileSync(new URL("../src/customer/studio/editor/StyleGrid.tsx", import.meta.url), "utf8");
  assert.match(editor, /useArtifactResolutions\(stub\)/);
  assert.match(editor, /stepEdition\(stub, dir, resolutions\)/);
  assert.match(editor, /setEdition\(stub, ed, resolutions\)/);
  assert.match(editor, /<StyleGrid resolutions=\{resolutions\}/);
  assert.match(editor, /<StyleGridItems resolutions=\{resolutions\}/);
  assert.match(editor, /<RemixSheet .* resolutions=\{resolutions\}/);
  assert.match(grid, /previewEdition\(stub, ed, resolutions\)/);
  assert.match(editor, /<VersionsPanel stub=\{stub\} onChange=\{update\} resolutions=\{resolutions\}/);
  assert.match(editor, /<Inspector stub=\{stub\} selected=\{selected\} onChange=\{update\} resolutions=\{resolutions\}/);
  assert.match(inspector, /<VersionsPanel stub=\{stub\} onChange=\{onChange\} resolutions=\{resolutions\}/);
});

test("the remix panel groups legacy procedural styles as a single look", () => {
  const generation = { get: () => null, version: () => 0, subscribe: () => () => {} };
  const upload = { ...current, art: { kind: "image", src: "data:image/png;base64,AAAA", seed: 1, vibe: "own-asset", provenance: "customer" } };
  const remix = addArtVersion({ ...stub, versions: [upload] }, { kind: "procedural", seed: 2, vibe: "own-asset", provenance: "simulated" });
  const changed = structuredClone(setEdition(remix, "minimal"));
  const events = [];
  reportVersionChange(remix, changed, "visit", 1, (name) => events.push(name));
  assert.deepEqual(events, ["version_selected"]);
  const html = renderToStaticMarkup(React.createElement(RemixPanel, { stub: changed, generation, onChange() {}, onDescribe() {} }));
  assert.equal((html.match(/aria-label="Go back to /g) ?? []).length, 1);
});
