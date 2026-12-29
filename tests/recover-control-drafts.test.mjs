import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) return { url: "data:text/javascript,export default {}", shortCircuit: true };
    const candidates = specifier.startsWith("@/") ? [new URL(`../src/${specifier.slice(2)}`, import.meta.url)] : specifier.startsWith(".") && context.parentURL?.startsWith("file:") ? [new URL(specifier, context.parentURL)] : [];
    for (const base of candidates) for (const ext of ["", ".ts", ".tsx", ".mjs", "/index.ts"]) {
      const url = new URL(`${base.href}${ext}`);
      if (statSync(fileURLToPath(url), { throwIfNoEntry: false })?.isFile()) return { url: url.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText,
    };
    return nextLoad(url, context);
  },
});

const { readStoredDraft, writeStoredDraft } = await import("../src/customer/studio/creative/storedDraft.ts");
function memoryStorage(value) { return { getItem() { return value; }, setItem(_key, next) { value = next; }, removeItem() { value = null; } }; }
const draft = { selections: { layout: "unlisted-option" }, answers: { note: "unfinished" } };
const stored = (value = draft, extra = {}) => JSON.stringify({ versionId: "design-v1", draft: value, ...extra });

test("rejects null and array maps and invalid nested control values", () => {
  for (const value of [{ selections: null, answers: {} }, { selections: [], answers: {} }, { selections: {}, answers: [] }, { selections: { layout: {} }, answers: {} }, { selections: {}, answers: { note: ["bad"] } }]) {
    assert.equal(readStoredDraft(memoryStorage(stored(value)), "key").kind, "invalid");
  }
});

test("rejects malformed wrappers and baseline JSON", () => {
  for (const raw of ["", "{", "null", "[]", JSON.stringify({ versionId: 8, draft }), stored(draft, { baselineJson: "{" }), stored(draft, { baselineJson: "{}" }), stored(draft, { baselineJson: {} })]) {
    assert.equal(readStoredDraft(memoryStorage(raw), "key").kind, "invalid");
  }
});

test("reports denied storage without throwing", () => {
  assert.equal(readStoredDraft(null, "key").kind, "unavailable");
  assert.equal(readStoredDraft({ getItem() { throw new Error("denied"); } }, "key").kind, "unavailable");
  assert.doesNotThrow(() => writeStoredDraft(null, "key", null));
});

test("restores unfinished choices and preserves a stale version for review", () => {
  const baselineJson = JSON.stringify({ selections: {}, answers: {} });
  const result = readStoredDraft(memoryStorage(stored(draft, { baselineJson })), "key");
  assert.equal(result.kind, "valid");
  assert.deepEqual(result.state, { versionId: "design-v1", draft, baselineJson });
  const stale = readStoredDraft(memoryStorage(stored(draft)), "key");
  assert.equal(stale.kind, "valid");
  assert.equal(stale.state.versionId, "design-v1");
  assert.deepEqual(stale.state.draft, draft);
});

test("reset removes a bad record", () => {
  const storage = memoryStorage("not-json");
  writeStoredDraft(storage, "key", null);
  assert.equal(readStoredDraft(storage, "key").kind, "empty");
});

// Mounted panel coverage exercises the user-visible recovery and review paths.
const React = await import("react");
const { JSDOM } = await import("jsdom");
const { createRoot } = await import("react-dom/client");
const { DesignControlsPanel } = await import("../src/customer/studio/creative/DesignControlsPanel.tsx");
const { PALE_HOURS, newStub } = await import("../src/customer/studio/fixtures.ts");

function mounted(raw, { denied = false, versionId } = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://example.test" });
  const originals = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const stub = newStub(structuredClone(PALE_HOURS), "draft-recovery-test");
  if (versionId) stub.currentVersionId = versionId;
  const key = `ticketstub.design-controls.draft.v1.${stub.id}`;
  if (denied) Object.defineProperty(dom.window, "sessionStorage", { configurable: true, get() { throw new Error("denied"); } });
  else if (raw !== undefined) dom.window.sessionStorage.setItem(key, raw);
  const container = dom.window.document.getElementById("root");
  const root = createRoot(container);
  const generation = { subscribe: () => () => {}, version: () => 0, get: () => null };
  return {
    dom, container, root, stub, key,
    render: () => React.act(async () => root.render(React.createElement(DesignControlsPanel, { stub, resolutions: {}, generation, onChange() {} }))),
    click: (label) => React.act(async () => [...container.querySelectorAll("button")].find((button) => button.textContent.trim() === label)?.click()),
    close: async () => { await React.act(async () => root.unmount()); dom.window.close(); for (const name of ["window", "document", "IS_REACT_ACT_ENVIRONMENT"]) { if (originals[name]) Object.defineProperty(globalThis, name, originals[name]); else delete globalThis[name]; } },
  };
}

const saved = (versionId, controlDraft, extras = {}) => JSON.stringify({ versionId, draft: controlDraft, ...extras });

test("mounted panel explains malformed saved data and reset removes it", async (t) => {
  const ui = mounted("{");
  t.after(() => ui.close());
  await ui.render();
  assert.match(ui.container.querySelector('[data-testid="design-controls-draft-recovery"]')?.textContent ?? "", /could not be read|invalid|reset/i);
  assert.ok([...ui.container.querySelectorAll("button")].some((button) => button.textContent.trim() === "Reset saved draft"));
  await ui.click("Reset saved draft");
  assert.equal(ui.dom.window.sessionStorage.getItem(ui.key), null);
  assert.equal(ui.container.querySelector('[data-testid="design-controls-draft-recovery"]'), null);
});

test("mounted panel reports unavailable session storage without losing access to controls", async (t) => {
  const ui = mounted(undefined, { denied: true });
  t.after(() => ui.close());
  await ui.render();
  assert.ok(ui.container.querySelector('[data-testid="design-controls-draft-recovery"]'));
  assert.ok(ui.container.querySelector("[data-control-id]"));
  assert.equal([...ui.container.querySelectorAll("button")].some((button) => button.textContent.trim() === "Reset saved draft"), false);
});

test("mounted panel keeps valid unfinished edits and stale drafts available for review", async (t) => {
  const unfinished = { selections: { layout: "unlisted-option" }, answers: {} };
  const sameVersion = mounted(saved("design-v1", unfinished));
  await sameVersion.render();
  assert.equal(sameVersion.container.querySelector('[data-testid="design-controls-draft-recovery"]'), null);
  assert.equal(sameVersion.dom.window.sessionStorage.getItem(sameVersion.key), saved("design-v1", unfinished));
  await sameVersion.close();

  const stale = mounted(saved("older-design", unfinished));
  t.after(() => stale.close());
  await stale.render();
  assert.match(stale.container.querySelector('[data-testid="design-controls-stale-notice"]')?.textContent ?? "", /older-design/);
  assert.equal(stale.dom.window.sessionStorage.getItem(stale.key), saved("older-design", unfinished));
  assert.ok([...stale.container.querySelectorAll("button")].some((button) => button.textContent.trim() === "Discard stale draft"));
  assert.ok([...stale.container.querySelectorAll("button")].find((button) => button.textContent.trim() === "Apply design changes")?.disabled);
});
