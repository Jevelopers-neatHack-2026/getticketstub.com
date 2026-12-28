import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";
import "./analytics-hooks.mjs";
const { validatePointSize, stepPointSize } = await import("../src/customer/studio/editor/point-size-draft.ts");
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

const dom = new JSDOM("<!doctype html><div id='root'></div>");
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");

// Keep the panel, font resolution and edit operations real.
const mocks = new Map([
  ["@/customer/desk/Desk", 'export const PaperButton = "button", TearLink = "button", PunchTabs = () => null;'],
  ["@/customer/studio/feedback", "export const play = () => {};"],
  ["../facts/fitProof", 'export const useTypographyProof = () => ({ status: "pending" });'],
  ["./TypographyPanel.module.css", "export default {};"],
]);
registerHooks({
  resolve(specifier, context, next) {
    if (mocks.has(specifier)) return { url: "data:text/javascript," + encodeURIComponent(mocks.get(specifier)), shortCircuit: true };
    return next(specifier, context);
  },
});
const { TypographyPanel } = await import("../src/customer/studio/editor/TypographyPanel.tsx");

async function renderPanel(t) {
  const root = createRoot(document.getElementById("root"));
  t.after(async () => { await act(() => root.unmount()); });
  let stub = { id: "project", personal: { stubSize: { widthIn: 5.5, heightIn: 2 } } };
  const changes = [];
  const render = (field = "title") => root.render(createElement(TypographyPanel, {
    stub, field, onChange(next) {
      stub = next;
      changes.push(next.personal.typography?.fields.title?.sizePt);
      render(field);
    },
  }));
  await act(() => render());
  const input = () => document.querySelector("input");
  const edit = (value) => act(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(input(), value);
    input().dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  const key = (key) => act(() => {
    const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    input().dispatchEvent(event);
    assert.ok(event.defaultPrevented);
  });
  const update = (patch) => act(() => {
    stub = { ...stub, ...patch };
    render();
  });
  return { input, edit, key, changes, render, update };
}

test("drafts commit on Enter or blur, cancel on Escape and clear on field change", async (t) => {
  const { input, edit, key, changes, render } = await renderPanel(t);
  for (const value of ["", "1", "12"]) {
    await edit(value);
    assert.equal(input().value, value);
  }
  assert.deepEqual(changes, []);
  await key("Enter");
  assert.deepEqual(changes, [12]);
  input().focus();
  await edit("12.5");
  await act(() => input().blur());
  assert.equal(input().getAttribute("aria-invalid"), "true");
  await key("Escape");
  assert.equal(input().value, "12");
  input().focus();
  await edit("20");
  await act(() => input().blur());
  assert.deepEqual(changes, [12, 20]);
  await edit("99");
  await act(() => render("subtitle"));
  assert.equal(input().value, "9");
});

test("Escape cancels a draft before an unhandled Escape reaches the sheet", async (t) => {
  const { input, edit, changes } = await renderPanel(t);
  let closes = 0;
  const sheetKey = (event) => {
    if (event.key === "Escape" && !event.defaultPrevented) closes++;
  };
  window.addEventListener("keydown", sheetKey);
  t.after(() => window.removeEventListener("keydown", sheetKey));
  const escape = () => act(() => {
    input().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  input().focus();
  await escape();
  assert.equal(closes, 1);
  await edit("99");
  await escape();
  assert.equal(input().value, "18");
  assert.deepEqual(changes, []);
  assert.equal(closes, 1);
  await escape();
  assert.equal(closes, 2);
});

test("project, bounds and lock changes discard drafts even at the same saved size", async (t) => {
  const { input, edit, update } = await renderPanel(t);
  const typography = { fields: { title: { sizePt: 18 } } };
  await edit("12");
  await update({ id: "another" });
  assert.equal(input().value, "18");
  await edit("12");
  await update({ personal: { typography, stubSize: { widthIn: 3, heightIn: 2 } } });
  assert.equal(input().value, "18");
  assert.equal(input().getAttribute("aria-valuemax"), "24");
  await edit("12");
  await update({ personal: { typography: { ...typography, lockedFields: ["title"] }, stubSize: { widthIn: 3, heightIn: 2 } } });
  assert.equal(input().value, "18");
  assert.ok(input().disabled);
});

test("title spinbutton steps with arrows and buttons within its announced bounds", async (t) => {
  const { input, edit, key, changes } = await renderPanel(t);
  const decrease = document.querySelector('[aria-label^="Decrease"]');
  const increase = document.querySelector('[aria-label^="Increase"]');
  await key("ArrowUp");
  assert.equal(input().value, "19");
  assert.equal(input().getAttribute("role"), "spinbutton");
  assert.equal(input().getAttribute("aria-valuemin"), "8");
  assert.equal(input().getAttribute("aria-valuemax"), "36");
  assert.equal(input().getAttribute("aria-valuenow"), "19");
  await key("ArrowDown");
  await edit("8");
  await key("Enter");
  assert.ok(decrease.disabled && !increase.disabled);
  await key("ArrowDown");
  await key("ArrowUp");
  await edit("36");
  await key("Enter");
  assert.ok(!decrease.disabled && increase.disabled);
  await key("ArrowUp");
  await key("ArrowDown");
  await edit("12");
  assert.equal(input().getAttribute("aria-valuenow"), "12");
  await key("ArrowDown");
  await edit("20");
  await act(() => decrease.click());
  await act(() => increase.click());
  assert.deepEqual(changes, [19, 18, 8, 9, 36, 35, 11, 10, 11]);
});

for (const label of ["Reset title", "Reset unlocked overrides"]) {
  test(`${label} clears an invalid draft even when only the font changes`, async (t) => {
    const { input, edit, key } = await renderPanel(t);
    await act(() => document.querySelector('[role="radio"][aria-checked="false"]').click());
    assert.equal(input().value, "18");
    await edit("99");
    await key("Enter");
    assert.ok(document.querySelector('[role="alert"]'));
    const reset = [...document.querySelectorAll("button")].find((button) => button.textContent === label);
    await act(() => reset.click());
    assert.equal(input().value, "18");
    assert.equal(input().hasAttribute("aria-invalid"), false);
    assert.equal(document.querySelector('[role="alert"]'), null);
  });
}
