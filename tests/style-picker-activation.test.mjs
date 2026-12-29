import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks, createRequire } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import ts from "typescript";

const dom = new JSDOM("<!doctype html><div id='root'></div>");
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.stylePreviews = [];

const mocks = new Map([
  ["@/customer/studio/stub/StubView", 'import {jsx} from "react/jsx-runtime"; export function StubView({stub}) { globalThis.stylePreviews.push(stub); return jsx("span", {"data-preview-edition": stub.versions.find(v => v.id === stub.currentVersionId).edition}); }'],
  ["@/customer/desk/Desk", 'import {jsx} from "react/jsx-runtime"; export function PaperSheet({title, open, children}) { return open ? jsx("section", {role: "dialog", "aria-label": title, children}) : null; }'],
]);
const require = createRequire(import.meta.url);
function tsFile(url) {
  for (const ext of [".ts", ".tsx"]) {
    const candidate = new URL(`${url.href}${ext}`);
    if (existsSync(fileURLToPath(candidate))) return candidate;
  }
  return null;
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith("data:text/javascript,") && specifier === "react/jsx-runtime") {
      return { url: pathToFileURL(require.resolve(specifier)).href, shortCircuit: true };
    }
    if (mocks.has(specifier)) return { url: `data:text/javascript,${encodeURIComponent(mocks.get(specifier))}`, shortCircuit: true };
    if (specifier.endsWith(".module.css")) return { url: `data:text/javascript,${encodeURIComponent("export default new Proxy({}, {get: (_, key) => String(key)});")}`, shortCircuit: true };
    if (specifier.startsWith("@/")) {
      const file = tsFile(new URL(`../src/${specifier.slice(2)}`, import.meta.url));
      if (file) return { url: file.href, shortCircuit: true };
    }
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      const file = tsFile(new URL(specifier, context.parentURL));
      if (file) return { url: file.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && /\.tsx?$/.test(new URL(url).pathname)) {
      return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
      }).outputText };
    }
    return nextLoad(url, context);
  },
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { EDITIONS, currentVersion } = await import("../src/customer/studio/types.ts");
const { EDITION_META } = await import("../src/customer/studio/stub/editions.ts");
const { previewEdition } = await import("../src/customer/studio/editor/ops.ts");
const { StyleGrid, StyleGridItems } = await import("../src/customer/studio/editor/StyleGrid.tsx");

function fixture() {
  const art = Object.freeze({ kind: "procedural", seed: "locked-art", vibe: "sample" });
  const version = Object.freeze({ id: "saved-current", edition: "classic", art });
  const previous = Object.freeze({ id: "saved-previous", edition: "risograph", art });
  return Object.freeze({
    id: "frozen-stub", currentVersionId: version.id,
    versions: Object.freeze([version, previous]),
    event: Object.freeze({ facts: Object.freeze([]) }), personal: Object.freeze({}),
  });
}

function assertChoices(group, active) {
  const buttons = [...group.querySelectorAll("button[data-edition]")];
  assert.deepEqual(buttons.map((button) => button.dataset.edition), EDITIONS);
  for (const button of buttons) {
    const edition = button.dataset.edition;
    assert.equal(button.querySelector(".name")?.textContent, EDITION_META[edition].label);
    assert.ok(EDITION_META[edition].label.trim());
    assert.equal(button.getAttribute("aria-pressed"), String(edition === active));
    assert.equal(button.querySelector("[data-preview-edition]")?.dataset.previewEdition, edition);
  }
}

test("opening and choosing a style updates the rail without changing the saved design while viewing", async (t) => {
  const container = document.getElementById("root");
  const root = createRoot(container);
  t.after(async () => { await React.act(() => root.unmount()); container.replaceChildren(); dom.window.close(); });
  const saved = fixture();
  const before = structuredClone(saved);
  const picks = [];
  globalThis.stylePreviews = [];
  function Harness() {
    const [open, setOpen] = React.useState(false);
    const [selected, setSelected] = React.useState(saved);
    return React.createElement(React.Fragment, null,
      React.createElement("button", { onClick: () => setOpen(true) }, "All styles"),
      React.createElement(StyleGrid, { open, stub: selected, onClose: () => setOpen(false), onPick: (edition) => {
        picks.push(edition);
        setSelected({ ...saved, currentVersionId: "saved-previous" });
      } }),
      React.createElement(StyleGridItems, { stub: selected, onPick: () => {}, variant: "rail" }),
    );
  }
  await React.act(() => root.render(React.createElement(Harness)));
  assert.equal(container.querySelector('[role="dialog"]'), null);
  await React.act(() => [...container.querySelectorAll("button")].find((button) => button.textContent === "All styles").click());
  const dialog = container.querySelector('[role="dialog"][aria-label="All styles"]');
  assert.ok(dialog);
  assertChoices(dialog, "classic");
  assertChoices(container.querySelector(".rail"), "classic");
  assert.deepEqual(saved, before, "viewing the choices preserves saved history and artwork");
  for (const preview of globalThis.stylePreviews) {
    const edition = currentVersion(preview).edition;
    assert.deepEqual(preview, previewEdition(saved, edition));
    assert.deepEqual(currentVersion(preview).art, currentVersion(saved).art);
  }
  assert.equal(previewEdition(saved, "risograph").currentVersionId, "saved-previous");
  await React.act(() => dialog.querySelector('button[data-edition="risograph"]').click());
  assert.deepEqual(picks, ["risograph"]);
  assert.equal(container.querySelector('[role="dialog"]'), null);
  const rail = container.querySelector(".rail");
  assert.ok(rail);
  assertChoices(rail, "risograph");
  assert.equal(rail.querySelector(".asideName")?.textContent, EDITION_META.risograph.label);
  assert.deepEqual(saved, before);
});
