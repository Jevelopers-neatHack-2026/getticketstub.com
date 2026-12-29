import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import vm from "node:vm";
import ts from "typescript";
import "./analytics-hooks.mjs";

const history = await import("../src/customer/studio/editor/remix-history.ts");
const versions = await import("../src/customer/studio/versions/versions.ts");
const types = await import("../src/customer/studio/types.ts");
const make = (id, vibe, edition = "classic", artId = id, parentId = "parent") => ({
  id, edition, parentId, createdAt: "2026-01-01T00:00:00Z",
  art: { kind: "image", src: artId?.startsWith("data:") ? artId : `data:image/png;base64,${Buffer.from(String(artId)).toString("base64")}`, seed: 1, ...(vibe ? { vibe } : {}) },
});
const stub = (items, current = "current") => ({ id: "stub", versions: items, currentVersionId: current, event: { title: "Concert", facts: [] } });

test("reserves literal names while allocating unique suffixes across all choices", () => {
  const items = [make("a", "Neon"), make("b", "Neon"), make("c", "Neon 2"), make("d", "Neon 3"),
    make("e", "photo"), make("f", "photo"), make("g", "Your photo 2"),
    make("h"), make("i"), make("j", "Remix 2"), make("k", null, "classic", "k", null), make("l", "First art")];
  const choices = history.earlierArtChoices(stub([make("current", "current"), ...items]));
  const labels = choices.map((c) => c.label);
  assert.equal(new Set(labels).size, items.length);
  assert.deepEqual(choices, history.earlierArtChoices(stub([make("current", "current"), ...items])));
  for (const base of ["Neon 2", "Neon 3", "Your photo 2", "Remix 2"]) assert.ok(labels.includes(base));
  assert.ok(labels.includes("Neon 4"));
});

test("treats composed and decomposed accents alike in literal and numbered names", () => {
  const choices = history.earlierArtChoices(stub([
    make("another", "Cafe\u0301"), make("literal", "Cafe\u0301 2"), make("duplicate", "Café"),
    make("first", "Café"), make("current", "current"),
  ]));
  assert.deepEqual(choices.map(({ version, label }) => [version.id, label]), [
    ["first", "Café"], ["duplicate", "Café 3"], ["literal", "Café 2"], ["another", "Café 4"],
  ]);
});

test("reserves names as displayed when HTML whitespace collapses", () => {
  const choices = history.earlierArtChoices(stub([
    make("literal", "dusk  2"), make("duplicate", "dusk"), make("first", "dusk"), make("current", "current"),
  ]));
  assert.deepEqual(choices.map(({ version, label }) => [version.id, label]), [
    ["first", "dusk"], ["duplicate", "dusk 3"], ["literal", "dusk 2"],
  ]);
});

test("reserves nonbreaking spaces like ordinary spaces in literal names", () => {
  const choices = history.earlierArtChoices(stub([
    make("literal", "dusk\u00a02"), make("duplicate", "dusk"), make("first", "dusk"), make("current", "current"),
  ]));
  assert.deepEqual(choices.map(({ version, label }) => [version.id, label]), [
    ["first", "dusk"], ["duplicate", "dusk 3"], ["literal", "dusk 2"],
  ]);
});

for (const [name, invisible] of [
  ["zero-width spaces", "\u200B"],
  ["word joiners", "\u2060"],
  ["zero-width no-break spaces", "\uFEFF"],
]) {
  test(`removes ${name} before composing accents, reserving names and choosing fallbacks`, () => {
    const choices = history.earlierArtChoices(stub([
      make("original", `${invisible} ${invisible}`, "classic", "original", null), make("blank", invisible),
      make("accent", `Cafe${invisible}\u0301`), make("literal", `dusk${invisible} 2`),
      make("duplicate", "dusk\u200B"), make("first", "dusk"), make("current", "current"),
    ]));
    assert.deepEqual(choices.map(({ version, label }) => [version.id, label]), [
      ["first", "dusk"], ["duplicate", "dusk 3"], ["literal", "dusk 2"],
      ["accent", "Café"], ["blank", "Remix"], ["original", "First art"],
    ]);
  });
}

for (const [name, invisible] of [["left-to-right marks", "\u200E"], ["soft hyphens", "\u00AD"]]) {
  test(`ignores ${name} for comparisons and blank names while preserving display shaping`, () => {
    const choices = history.earlierArtChoices(stub([
      make("original", invisible, "classic", "original", null), make("blank", ` ${invisible} `),
      make("literal3", `dusk${invisible} 3`), make("literal2", `dusk${invisible} 2`),
      make("duplicate", `dusk${invisible}`), make("first", "dusk"), make("current", "current"),
    ]));
    assert.deepEqual(choices.map(({ version, label }) => [version.id, label]), [
      ["first", "dusk"], ["duplicate", `dusk${invisible} 4`],
      ["literal2", `dusk${invisible} 2`], ["literal3", `dusk${invisible} 3`],
      ["blank", "Remix"], ["original", "First art"],
    ]);
  });
}

test("strips bidi overrides before displaying literal names alongside generated suffixes", () => {
  const choices = history.earlierArtChoices(stub([
    make("reversed", "\u202E3 ksud\u202C"), make("literal", "\u202Ddusk 2\u202C"),
    make("duplicate", "dusk"), make("first", "dusk"), make("current", "current"),
  ]));
  assert.deepEqual(choices.map(({ version, label }) => [version.id, label]), [
    ["first", "dusk"], ["duplicate", "dusk 3"], ["literal", "dusk 2"], ["reversed", "3 ksud"],
  ]);
});

test("removes bidi embeddings and isolates before composing accents and collapsing spaces", () => {
  const choices = history.earlierArtChoices(stub([
    make("accent", "\u2068Cafe\u202A\u202C\u0301 \u2069 \u2066\u202B2\u202C\u2069"),
    make("shaped", "\u2067می\u200Cروم\u2069"), make("current", "current"),
  ]));
  assert.deepEqual(choices.map(({ label }) => label), ["می\u200Cروم", "Café 2"]);
});

test("preserves shaping characters in labels while comparing normalized keys", () => {
  const choices = history.earlierArtChoices(stub([
    make("literal", "Caf\u200De\u0301 2"), make("duplicate", "Café"),
    make("first", "Café"), make("current", "current"),
  ]));
  assert.deepEqual(choices.map(({ version, label }) => [version.id, label]), [
    ["first", "Café"], ["duplicate", "Café 3"], ["literal", "Caf\u200Dé 2"],
  ]);
});

test("trims and collapses whitespace before checking used names and fallback labels", () => {
  const choices = history.earlierArtChoices(stub([
    make("blank", "  "), make("fallback"), make("duplicate", " blue\t\r\n hour "), make("first", "blue hour"),
    make("current", "current"),
  ]));
  assert.deepEqual(choices.map((choice) => choice.label), ["blue hour", "blue hour 2", "Remix", "Remix 2"]);
});

test("equal timestamps keep history order, exclude current art and prefer current edition", () => {
  const current = make("current", "current", "classic", "same-current");
  const sameCurrent = make("same-current-other", "current", "other", "same-current");
  const oldPreferred = make("preferred", "Neon", "classic", "shared");
  const newerOther = make("other", "Neon", "other", "shared");
  const newestPreferred = make("preferred-new", "Neon", "classic", "shared");
  const later = make("later", "photo");
  const s = stub([oldPreferred, newestPreferred, newerOther, sameCurrent, later, current]);
  const choices = history.earlierArtChoices(s);
  assert.deepEqual(choices.map((c) => c.version.id), ["later", "preferred-new"]);
  assert.equal(choices[1].version, newestPreferred);
});

test("legacy remix labels share the same numbering as explicit Remix names", () => {
  const upload = make("upload", "photo", "classic", "photo", null);
  const legacy = {
    ...make("legacy", "photo", "classic", null, upload.id),
    art: { kind: "procedural", seed: 2, vibe: "photo", provenance: "simulated" },
  };
  const alternate = { ...legacy, id: "alternate", edition: "minimal", parentId: legacy.id };
  const choices = history.earlierArtChoices(stub([
    upload, legacy, alternate, make("literal", "Remix 2"), make("named", "Remix"), make("current", "current"),
  ]));
  assert.deepEqual(choices.map(({ version, label }) => [version.id, label]), [
    ["named", "Remix"], ["literal", "Remix 2"], ["legacy", "Remix 3"], ["upload", "Your photo"],
  ]);
});

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) return { url: "data:text/javascript,export default {}", shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const { RemixPanel } = await import("../src/customer/studio/editor/RemixSheet.tsx");

function earlierButtons(items) {
  const generation = { subscribe() {}, version: () => 0, get: () => null };
  const html = renderToStaticMarkup(createElement(RemixPanel, {
    stub: stub([...items, make("current", "current")]), generation, onChange() {}, onDescribe() {},
  }));
  return [...html.matchAll(/<button[^>]*aria-label="Go back to ([^"]+)"[^>]*>(.*?)<\/button>/g)]
    .map(([, name, content]) => [name, content]);
}

test("Hebrew names with a literal or generated number have separate visible version references", () => {
  const first = make("first", "שלום");
  const duplicate = make("duplicate", "שלום\u200B");
  const literal = make("literal", "2 שלום");
  const buttons = earlierButtons([literal, duplicate, first]);
  assert.deepEqual(buttons, [[first, "שלום"], [duplicate, "שלום 2"], [literal, "2 שלום"]].map(([version, label]) => {
    const hash = versions.versionHash(version);
    return [`${label}, version ${hash}`, `<bdi>${label}</bdi> <bdi dir="ltr">version ${hash}</bdi>`];
  }));
});

test("repeated short version references stay distinct on screen and in accessible names", () => {
  // The short reference joins fields with pipes and samples only the length and end of inline images.
  const first = make("a|b", "Neon", "classic", "data:Xabcdefghijklmnopqrstuvwxyz", "c");
  const second = make("a", "Neon", "classic", "data:Yabcdefghijklmnopqrstuvwxyz", "b|c");
  const hash = versions.versionHash(first);
  assert.equal(versions.versionHash(second), hash);
  assert.deepEqual(earlierButtons([second, first]), [
    [`Neon, version ${hash}`, `<bdi>Neon</bdi> <bdi dir="ltr">version ${hash}</bdi>`],
    [`Neon 2, version ${hash} (2)`, `<bdi>Neon 2</bdi> <bdi dir="ltr">version ${hash} (2)</bdi>`],
  ]);
});

const jsx = (type, props) => ({ type, props });
const descendants = (node) => Array.isArray(node) ? node.flatMap(descendants) : !node || typeof node !== "object" ? [] : [node, ...descendants(node.props?.children)];
test("each rendered chip names and selects its exact existing version without generation", () => {
  const items = [make("a", "Neon"), make("b", "Neon"), make("c", "Neon 2"), make("current", "current")];
  const s = stub(items), changes = [], starts = [];
  const react = { useState: (v) => [v, () => {}], useRef: (v) => ({ current: v }), useEffect() {}, useLayoutEffect() {} };
  const modules = {
    react, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "../types": types, "../versions/versions": versions, "./remix-history": history,
    "@/customer/desk/Desk": new Proxy({}, { get: (_, key) => key }),
    "../generation/useGeneration": { useGenerationOp: () => null },
    "../generation/focus-handoff": {}, "../generation/producers": {},
    "@/customer/studio/feedback": { play() {} },
    "../facts/corrections": { requiredBlockers: () => [], blockerMessage: () => null },
    "@/customer/flows/events": {}, "./overlays.module.css": { default: {} },
  };
  const source = readFileSync(new URL("../src/customer/studio/editor/RemixSheet.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: (name) => { if (!(name in modules)) throw new Error(name); return modules[name]; } });
  const tree = exports.RemixPanel({ stub: s, onChange: (value) => changes.push(value), generation: { start: (...args) => starts.push(args) }, onDescribe() {} });
  const chips = descendants(tree).filter((n) => n.type === "Tag" && n.props["aria-label"]?.startsWith("Go back to "));
  const choices = history.earlierArtChoices(s);
  assert.equal(choices.length, 3);
  assert.equal(chips.length, choices.length);
  chips.forEach((chip, i) => {
    const { version, label } = choices[i];
    const [name, , reference] = chip.props.children;
    assert.equal(name.props.children, label);
    assert.equal(reference.props.children.join(""), `version ${versions.versionHash(version)}`);
    assert.equal(chip.props["aria-label"], `Go back to ${label}, version ${versions.versionHash(version)}`);
    chip.props.onClick();
    assert.equal(changes[i].currentVersionId, version.id);
    assert.equal(changes[i].versions, s.versions);
    assert.equal(changes[i].versions.length, items.length);
  });
  assert.equal(starts.length, 0);
  assert.equal(s.currentVersionId, "current");
});
