import test from "node:test";
import assert from "node:assert/strict";
import { loadServerModule } from "./lib/load-server.mjs";

const { validatePointSize, stepPointSize } = await loadServerModule("src/customer/studio/editor/point-size-draft.ts");
const bounds = { minPt: 8, maxPt: 36, stepPt: 1 };

test("a cleared title draft accepts two digits without committing a partial value", () => {
  assert.equal(validatePointSize("", bounds), null);
  assert.equal(validatePointSize("1", bounds), null);
  assert.equal(validatePointSize("12", bounds), 12);
});

test("rejects empty, non-numeric, out-of-range and off-step drafts", () => {
  for (const value of [" ", "abc", "7", "37", "12.5", "Infinity"]) assert.equal(validatePointSize(value, bounds), null, value);
  assert.equal(validatePointSize("8", bounds), 8);
  assert.equal(validatePointSize("36", bounds), 36);
  assert.equal(validatePointSize("10", { minPt: 8, maxPt: 36, stepPt: 3 }), null);
  assert.equal(validatePointSize("11", { minPt: 8, maxPt: 36, stepPt: 3 }), 11);
});

test("step buttons remain at bounds and move inward by one step", () => {
  assert.equal(stepPointSize(8, -1, bounds), 8);
  assert.equal(stepPointSize(8, 1, bounds), 9);
  assert.equal(stepPointSize(36, 1, bounds), 36);
  assert.equal(stepPointSize(36, -1, bounds), 35);
});

test("the size control commits, reports errors, cancels and steps through its handlers", async () => {
  const { readFile } = await import("node:fs/promises");
  const vm = await import("node:vm");
  const ts = await import("typescript");
  const source = await readFile(new URL("../src/customer/studio/editor/TypographyPanel.tsx", import.meta.url), "utf8");
  // Run the real component handlers with a small hook/element harness; no browser is simulated.
  const component = source.slice(source.indexOf("function PointSizeInput("));
  const js = ts.transpileModule(component + "\nglobalThis.PointSizeInput = PointSizeInput;", {
    compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  let state = null;
  const changes = [];
  const ctx = { useState: () => [state, (next) => { state = next; }], validatePointSize, stepPointSize,
    styles: {}, React: { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }) } };
  vm.runInNewContext(js, ctx);
  const props = { id: "size", label: "Title", value: 18, bounds, dims: { widthIn: 5.5, heightIn: 2 }, readOnly: false, onCommit: (v) => changes.push(v) };
  const tree = () => ctx.PointSizeInput(props);
  const find = (node, type) => node.type === type ? node : node.children.flat(Infinity).filter(Boolean).map((child) => typeof child === "object" ? find(child, type) : null).find(Boolean);
  const input = () => find(tree(), "input");
  const enter = () => input().props.onKeyDown({ key: "Enter", preventDefault() {} });
  input().props.onChange({ target: { value: "" } });
  assert.equal(input().props.value, "");
  input().props.onChange({ target: { value: "1" } });
  assert.equal(input().props.value, "1");
  input().props.onChange({ target: { value: "12" } });
  assert.deepEqual(changes, []);
  enter();
  assert.deepEqual(changes, [12]);
  input().props.onChange({ target: { value: "12.5" } });
  input().props.onBlur();
  assert.equal(input().props["aria-invalid"], true);
  assert.deepEqual(changes, [12]);
  input().props.onKeyDown({ key: "Escape", preventDefault() {} });
  input().props.onBlur();
  assert.equal(input().props.value, "18");
  assert.deepEqual(changes, [12]);
  input().props.onChange({ target: { value: "20" } });
  input().props.onBlur();
  assert.deepEqual(changes, [12, 20]);
  const buttons = tree().children.flat(Infinity).find((n) => n?.type === "div").children.filter((n) => n?.type === "button");
  buttons[0].props.onClick();
  buttons[1].props.onClick();
  assert.deepEqual(changes, [12, 20, 17, 19]);
  props.value = 8;
  let stepButtons = tree().children.flat(Infinity).find((n) => n?.type === "div").children.filter((n) => n?.type === "button");
  assert.equal(stepButtons[0].props.disabled, true);
  assert.equal(stepButtons[1].props.disabled, false);
  props.value = 36;
  stepButtons = tree().children.flat(Infinity).find((n) => n?.type === "div").children.filter((n) => n?.type === "button");
  assert.equal(stepButtons[0].props.disabled, false);
  assert.equal(stepButtons[1].props.disabled, true);
  props.readOnly = true;
  assert.equal(input().props.disabled, true);
  // The keyed child is remounted whenever project, field, availability or bounds change.
  assert.match(source, /key=\{`\$\{stub\.id\}:\$\{activeField\}:\$\{locked\}:\$\{readOnly\}:\$\{bounds\.minPt\}:\$\{bounds\.maxPt\}:\$\{bounds\.stepPt\}`\}/);
});
