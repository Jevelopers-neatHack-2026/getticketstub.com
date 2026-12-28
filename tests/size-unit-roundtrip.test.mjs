import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith("/SizePicker.tsx")) {
      const mocks = {
        react: "export const useId = () => 'test'; export const useState = (...args) => globalThis.sizeTestUseState(...args)",
        "@/customer/desk/Desk": "export function PaperButton() {} export function PunchTabs() {} export function SourceMark() {} export function TearLink() {}",
        "@/customer/pages/capabilities": "export const sizeCapabilityStatus = () => ({message: ''})",
        "../types": "export const currentVersion = () => ({edition: 'test'})",
        "../stub/editions": "export const EDITION_META = {test: {orientation: 'landscape'}}",
        "./ops": "export const setStubSize = (stub, size) => ({...stub, personal: {...stub.personal, stubSize: size}})",
        "./SizePicker.module.css": "export default {}",
      };
      if (specifier in mocks) return { url: `data:text/javascript,${encodeURIComponent(mocks[specifier])}`, shortCircuit: true };
    }
    if (specifier.startsWith(".") && context.parentURL) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts") || url.endsWith(".tsx")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText };
    return nextLoad(url, context);
  },
});

const { axisFromInches, editAxis, displayAxis, validateSizeDraft } = await import("../src/customer/studio/editor/size-draft.ts");
const { exportPixelSize, validateCustomSize } = await import("../src/customer/studio/stub/sizes.ts");
const check = (width, height, orientation = "landscape") => validateSizeDraft(width, height, orientation, "none", "in");

test("saved metric dimensions survive rounded inch display and repeated switches", () => {
  const saved = validateCustomSize({ width: 140, height: 50.8, unit: "mm", orientation: "landscape" }).spec;
  let width = axisFromInches(saved.widthIn, "in");
  let height = axisFromInches(saved.heightIn, "in");
  assert.equal(width.text, "5.51");
  for (let i = 0; i < 20; i++) {
    width = displayAxis(displayAxis(width, "mm"), "in");
    height = displayAxis(displayAxis(height, "mm"), "in");
  }
  const preview = check(width, height);
  assert.equal(preview.ok, true);
  assert.equal(preview.spec.widthIn, saved.widthIn);
  assert.equal(preview.spec.heightIn, saved.heightIn);
  assert.deepEqual(exportPixelSize(preview.spec.widthIn, preview.spec.heightIn), exportPixelSize(saved.widthIn, saved.heightIn));
});

test("editing one axis converts only that axis and preview matches applied pixels", () => {
  const original = validateCustomSize({ width: 140, height: 50.8, unit: "mm", orientation: "landscape" }).spec;
  let width = axisFromInches(original.widthIn, "in");
  let height = axisFromInches(original.heightIn, "in");
  width = displayAxis(width, "mm"); height = displayAxis(height, "mm");
  assert.equal(height.text, "50.8");
  width = editAxis("150", "mm");
  width = displayAxis(width, "in"); height = displayAxis(height, "in");
  const preview = check(width, height);
  assert.equal(preview.ok, true);
  assert.equal(preview.spec.widthIn, 5.9055);
  assert.equal(preview.spec.heightIn, original.heightIn);
  const applied = preview.spec;
  assert.deepEqual(exportPixelSize(preview.spec.widthIn, preview.spec.heightIn), exportPixelSize(applied.widthIn, applied.heightIn));
  assert.equal(original.widthIn, 5.5118); // cancellation leaves saved geometry untouched
});

test("empty and incomplete fields remain invalid through unit and orientation changes", () => {
  for (const text of ["", "-", "1e", "1.", "."]) {
    const invalid = editAxis(text, "in");
    const switched = displayAxis(invalid, "mm");
    assert.equal(switched.text, text);
    assert.equal(check(axisFromInches(5.5, "mm"), switched).ok, false);
    assert.equal(check(switched, axisFromInches(5.5, "mm"), "portrait").ok, false);
    assert.equal(check(axisFromInches(5.5, "in"), displayAxis(switched, "in")).ok, false);
  }
});

test("orientation swaps keep canonical and edited axes together", () => {
  let width = editAxis("140", "mm");
  let height = axisFromInches(2, "mm");
  [width, height] = [height, width];
  const portrait = check(width, height, "portrait");
  assert.equal(portrait.ok, true);
  assert.deepEqual([portrait.spec.widthIn, portrait.spec.heightIn], [2, 5.5118]);
  [width, height] = [height, width];
  assert.equal(check(width, height).spec.widthIn, 5.5118);
});


test("picker applies the previewed geometry and cancellation leaves the saved stub unchanged", async () => {
  const { SizePicker } = await import("../src/customer/studio/editor/SizePicker.tsx");
  const original = validateCustomSize({ width: 140, height: 50.8, unit: "mm", orientation: "landscape" }).spec;
  const stub = { personal: { stubSize: original } };
  const savedSnapshot = structuredClone(stub);
  let changed;
  const state = [];
  let cursor = 0;
  globalThis.sizeTestUseState = (initial) => {
    const index = cursor++;
    if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial;
    return [state[index], (next) => { state[index] = typeof next === "function" ? next(state[index]) : next; }];
  };
  const render = () => { cursor = 0; return SizePicker({ stub, onChange: (next) => { changed = next; } }); };
  const all = (node) => {
    if (!node || typeof node !== "object") return [];
    return [node, ...[node.props?.children].flat(Infinity).flatMap(all)];
  };
  const button = (tree, label) => all(tree).find((item) => item.props?.children === label && item.props?.onClick);
  const tabs = (tree, label) => all(tree).find((item) => item.props?.label === label && item.props?.onChange);
  try {
    let tree = render();
    button(tree, "Custom dimensions").props.onClick();
    tree = render();
    tabs(tree, "Display units").props.onChange("mm");
    tree = render();
    const inputs = all(tree).filter((item) => item.type === "input");
    assert.equal(inputs[1].props.value, "50.8");
    assert.equal(inputs[1].props.step, "any");
    inputs[0].props.onChange({ target: { value: "300" } });
    tree = render();
    const previewMessage = () => all(all(tree).find((item) => item.props?.id === "test-preview"))
      .flatMap((item) => [item.props?.children].flat(Infinity)).filter((value) => typeof value === "string").join("");
    assert.match(previewMessage(), /50\.8–279\.4 mm wide by 50\.8–215\.9 mm tall/);
    tabs(tree, "Display units").props.onChange("in");
    tree = render();
    assert.match(previewMessage(), /2–11 in wide by 2–8\.5 in tall/);
    tabs(tree, "Display units").props.onChange("mm");
    tree = render();
    assert.match(previewMessage(), /50\.8–279\.4 mm wide by 50\.8–215\.9 mm tall/);
    assert.equal(all(tree).filter((item) => item.type === "input")[0].props.value, "300");
    all(tree).filter((item) => item.type === "input")[0].props.onChange({ target: { value: "150" } });
    tree = render();
    assert.equal(changed, undefined);
    assert.deepEqual(stub, savedSnapshot);
    const preview = all(tree).find((item) => item.props?.id === "test-preview");
    const previewText = all(preview).flatMap((item) => [item.props?.children].flat(Infinity)).filter((value) => typeof value === "string" || typeof value === "number").join("");
    const form = all(tree).find((item) => item.type === "form");
    form.props.onSubmit({ preventDefault() {} });
    const pixels = exportPixelSize(changed.personal.stubSize.widthIn, changed.personal.stubSize.heightIn);
    assert.ok(previewText.includes(`${pixels.widthPx} × ${pixels.heightPx} px`));
    assert.equal(changed.personal.stubSize.heightIn, original.heightIn);
    changed = undefined;
    tree = render();
    button(tree, "Custom dimensions").props.onClick();
    tree = render();
    all(tree).find((item) => item.type === "input").props.onChange({target: {value: ""}});
    tree = render();
    assert.equal(all(tree).find((item) => item.props?.type === "submit").props.disabled, true);
    button(tree, "Cancel").props.onClick();
    assert.equal(changed, undefined);
    assert.deepEqual(stub, savedSnapshot);
  } finally {
    delete globalThis.sizeTestUseState;
  }
});
