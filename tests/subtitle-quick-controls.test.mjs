import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, next) {
    const unrelated = { "./TypographyPanel": "TypographyPanel", "../facts/FactsReview": "FactsReview,openCount", "../versions/VersionsPanel": "VersionsPanel", "./MaterialPicker": "MaterialPicker", "./SizePicker": "SizePicker", "./OwnAssetPanel": "OwnAssetPanel", "./Memories": "Memories" };
    if (unrelated[specifier] && context.parentURL?.endsWith("/Inspector.tsx")) return { url: `data:text/javascript,${unrelated[specifier].split(",").map((name) => `export const ${name} = () => null;`).join("")}`, shortCircuit: true };
    if (specifier.endsWith(".module.css")) return { url: "data:text/javascript,export default {}", shortCircuit: true };
    if (specifier.startsWith("@/") || specifier.startsWith(".")) {
      const base = specifier.startsWith("@/") ? new URL(`../src/${specifier.slice(2)}`, import.meta.url) : new URL(specifier, context.parentURL);
      for (const ext of [".ts", ".tsx"]) if (existsSync(fileURLToPath(new URL(base.href + ext)))) return { url: base.href + ext, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (/\.tsx?$/.test(url)) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText };
    return next(url, context);
  },
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = { event: undefined, document: { activeElement: null }, HTMLIFrameElement: class {} };
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { FloatingToolbar } = await import("../src/customer/studio/editor/FloatingToolbar.tsx");
const { TitleStyleControls, Inspector } = await import("../src/customer/studio/editor/Inspector.tsx");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const { typographyBoundsFor } = await import("../src/customer/studio/stub/fonts.ts");
const { act, createElement: h } = React;

function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
function named(tree, name) { return nodes(tree).find((n) => n.props?.children === name); }
function mount(Component, initial) {
  let props = initial, tree, changes = 0, done = 0;
  function Probe() { tree = Component({ ...props, onChange: (s) => { changes++; props = { ...props, stub: s }; }, onDone: () => done++, onHide: () => done++ }); return null; }
  const container = { nodeType: 1, namespaceURI: "http://www.w3.org/1999/xhtml", tagName: "DIV", ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} }, addEventListener() {}, removeEventListener() {}, appendChild() {}, removeChild() {} };
  const root = createRoot(container);
  return {
    render: async (next = {}) => { props = { ...props, ...next }; await act(() => root.render(h(Probe))); },
    click: async (node) => { assert.ok(node); assert.notEqual(node.props.disabled, true); await act(() => node.props.onClick()); await act(() => root.render(h(Probe))); },
    tree: () => tree, stub: () => props.stub, changes: () => changes, done: () => done,
    close: () => act(() => root.unmount()),
  };
}
const fresh = () => newStub(PALE_HOURS, "controls");
const titleSettings = (stub) => [stub.personal.titleFont, stub.personal.titleColor, stub.personal.foilTitle, stub.personal.typography?.fields?.title];

test("floating picker closes on leaving title and subtitle edits never alter title", async () => {
  const m = mount(FloatingToolbar, { stub: fresh(), selected: "title" }); await m.render();
  for (const picker of ["Font", "Colour"]) {
    for (const selected of ["subtitle", "facts", "art"]) {
      await m.click(named(m.tree(), picker));
      assert.ok(nodes(m.tree()).some((n) => n.props?.role === "radiogroup"));
      await m.render({ selected });
      assert.equal(nodes(m.tree()).some((n) => n.props?.role === "radiogroup"), false);
      for (const label of ["Font", "Colour", "Foil"]) assert.equal(Boolean(named(m.tree(), label)), false);
      await m.render({ selected: "title" });
      assert.equal(nodes(m.tree()).some((n) => n.props?.role === "radiogroup"), false);
    }
  }
  await m.render({ selected: "subtitle" });
  const before = titleSettings(m.stub());
  await m.click(named(m.tree(), "+ pt"));
  assert.deepEqual(titleSettings(m.stub()), before);
  await m.click(named(m.tree(), "Hide"));
  assert.ok(m.stub().personal.hiddenFields.includes("subtitle")); assert.equal(m.done(), 1);
  assert.deepEqual(titleSettings(m.stub()), before);
  await m.close();
});

test("subtitle sizing follows its own lock and bounds in both surfaces", async () => {
  for (const Component of [FloatingToolbar, TitleStyleControls]) {
    for (const locked of [["title"], ["subtitle"]]) {
      const stub = fresh(); stub.personal.typography = { catalogVersion: "v1", fields: {}, lockedFields: locked };
      const m = mount(Component, { stub, selected: "subtitle", sel: "subtitle" }); await m.render();
      const before = titleSettings(m.stub());
      assert.equal(named(m.tree(), "+ pt").props.disabled, locked.includes("subtitle"));
      if (!locked.includes("subtitle")) { await m.click(named(m.tree(), "+ pt")); assert.deepEqual(titleSettings(m.stub()), before); }
      assert.equal(named(m.tree(), "Foil"), undefined);
      assert.equal(named(m.tree(), "Foil title"), undefined);
      await m.close();
    }
    for (const edge of ["minPt", "maxPt"]) {
      const stub = fresh(); const bounds = typographyBoundsFor(stub, "subtitle");
      stub.personal.typography = { catalogVersion: "v1", fields: { subtitle: { sizePt: bounds[edge] } } };
      const m = mount(Component, { stub, selected: "subtitle", sel: "subtitle" }); await m.render();
      assert.equal(named(m.tree(), edge === "minPt" ? "− pt" : "+ pt").props.disabled, true);
      assert.equal(m.changes(), 0); await m.close();
    }
  }
});

test("inspector subtitle hide and title controls remain usable", async () => {
  const m = mount(TitleStyleControls, { stub: fresh(), sel: "subtitle" }); await m.render();
  const before = titleSettings(m.stub());
  assert.equal(nodes(m.tree()).some((n) => n.props?.["aria-label"] === "Title colour"), false);
  await m.click(named(m.tree(), "Hide the subtitle")); assert.ok(m.stub().personal.hiddenFields.includes("subtitle")); assert.equal(m.done(), 1); assert.deepEqual(titleSettings(m.stub()), before);
  await m.click(named(m.tree(), "Show the subtitle")); assert.ok(!m.stub().personal.hiddenFields.includes("subtitle"));
  await m.render({ sel: "title" });
  const tabs = nodes(m.tree()).find((n) => n.props?.label === "Font"); assert.ok(tabs);
  await act(() => tabs.props.onChange("1")); await m.render(); assert.equal(m.stub().personal.titleFont, 1);
  const colour = nodes(m.tree()).find((n) => n.props?.title === "Orange"); await m.click(colour); assert.equal(m.stub().personal.titleColor, "#E4572E");
  const foil = named(m.tree(), "Foil title"); await act(() => foil.props.onChange()); await m.render(); assert.equal(m.stub().personal.foilTitle, false);
  await m.close();
});

test("floating title actions and title font lock stay independent of subtitle lock", async () => {
  for (const locked of ["title", "subtitle"]) {
    const stub = fresh(); stub.personal.typography = { catalogVersion: "v1", fields: {}, lockedFields: [locked] };
    const m = mount(FloatingToolbar, { stub, selected: "title" }); await m.render();
    await m.click(named(m.tree(), locked === "title" ? "Locked" : "Font"));
    const radios = nodes(m.tree()).filter((n) => n.props?.role === "radio");
    if (locked === "title") { assert.equal(radios.length, 0); assert.equal(m.changes(), 0); }
    else {
      assert.ok(radios.length > 1); await m.click(radios[1]); assert.equal(m.stub().personal.titleFont, 1);
      await m.click(named(m.tree(), "Colour"));
      await m.click(nodes(m.tree()).find((n) => n.props?.role === "radio" && nodes(n).some((c) => c.props?.children === "Orange")));
      assert.equal(m.stub().personal.titleColor, "#E4572E");
      await m.click(named(m.tree(), "Foil")); assert.equal(m.stub().personal.foilTitle, false);
    }
    await m.close();
  }
});

test("inspector retains the selected subtitle typography workflow", async () => {
  const m = mount(Inspector, { stub: fresh(), selected: "subtitle" }); await m.render();
  const panel = nodes(m.tree()).find((n) => n.type?.name === "TypographyPanel");
  assert.ok(panel); assert.equal(panel.props.field, "subtitle");
  await m.close();
});
