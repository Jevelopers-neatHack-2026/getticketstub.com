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

function mounted(raw, { denied = false, versionId, onDone, onApplied } = {}) {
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
    render: () => React.act(async () => root.render(React.createElement(DesignControlsPanel, { stub, resolutions: {}, generation, onChange() {}, onDone, onApplied }))),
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

test("mounted panel reports unavailable session storage and offers a retry", async (t) => {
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

test("rejects unsupported draft properties in saved drafts and baselines", () => {
  const extra = { ...draft, extra: true };
  assert.equal(readStoredDraft(memoryStorage(stored(extra)), "key").kind, "invalid");
  assert.equal(readStoredDraft(memoryStorage(stored(draft, { baselineJson: JSON.stringify(extra) })), "key").kind, "invalid");
});

test("reports failed writes and removals", () => {
  const storage = { setItem() { throw new Error("full"); }, removeItem() { throw new Error("denied"); } };
  assert.equal(writeStoredDraft(storage, "key", { versionId: "v1", draft }), false);
  assert.equal(writeStoredDraft(storage, "key", null), false);
  assert.equal(writeStoredDraft(null, "key", null), false);
  assert.equal(writeStoredDraft(memoryStorage(null), "key", { versionId: "v1", draft }), true);
});

test("damaged records must be reset before controls can be edited", async (t) => {
  const ui = mounted("{");
  t.after(() => ui.close());
  await ui.render();
  const controls = [...ui.container.querySelectorAll("[data-control-id] select, [data-control-id] input")];
  assert.ok(controls.length > 0);
  assert.ok(controls.every((control) => control.disabled || control.closest("fieldset:disabled")));
  assert.ok([...ui.container.querySelectorAll("button")].find((b) => b.textContent.trim() === "Apply design changes").disabled);
  await ui.click("Reset saved draft");
  assert.ok(ui.container.querySelector('[data-control-id] select:not([disabled]), [data-control-id] input:not([disabled])'));
  assert.equal(ui.container.querySelector('[data-testid="design-controls-draft-recovery"]'), null);
});

test("stale review exposes all saved values even when they are not in the current schema", async (t) => {
  const oldDraft = { selections: { removed_control: ["old choice", "other"] }, answers: { old_question: "my answer" } };
  const raw = saved("older-design", oldDraft);
  const ui = mounted(raw);
  t.after(() => ui.close());
  await ui.render();
  const notice = ui.container.querySelector('[data-testid="design-controls-stale-notice"]');
  assert.match(notice.textContent, /removed_control/);
  assert.match(notice.textContent, /old choice/);
  assert.match(notice.textContent, /old_question/);
  assert.match(notice.textContent, /my answer/);
  assert.equal(ui.dom.window.sessionStorage.getItem(ui.key), raw);
  assert.ok([...ui.container.querySelectorAll("button")].find((b) => b.textContent.trim() === "Apply design changes").disabled);
});

test("failed removal keeps recovery visible until retry succeeds", async (t) => {
  const ui = mounted("{");
  t.after(() => ui.close());
  const storage = ui.dom.window.sessionStorage;
  let fail = true;
  Object.defineProperty(ui.dom.window, "sessionStorage", { configurable: true, value: {
    getItem: storage.getItem.bind(storage), setItem: storage.setItem.bind(storage),
    removeItem(key) { if (fail) throw new Error("denied"); storage.removeItem(key); },
  } });
  await ui.render();
  await ui.click("Reset saved draft");
  assert.ok(ui.container.querySelector('[data-testid="design-controls-draft-recovery"]'));
  assert.match(ui.container.textContent, /could not be removed/i);
  assert.equal(storage.getItem(ui.key), "{");
  fail = false;
  await ui.click("Retry removing saved draft");
  assert.equal(storage.getItem(ui.key), null);
  assert.equal(ui.container.querySelector('[data-testid="design-controls-draft-recovery"]'), null);
  assert.doesNotMatch(ui.container.textContent, /could not be removed/i);
});

test("failed edits warn until a later save succeeds", async (t) => {
  const ui = mounted();
  t.after(() => ui.close());
  const storage = ui.dom.window.sessionStorage;
  let fail = true;
  Object.defineProperty(ui.dom.window, "sessionStorage", { configurable: true, value: {
    getItem: storage.getItem.bind(storage), removeItem: storage.removeItem.bind(storage),
    setItem(key, value) { if (fail) throw new Error("full"); storage.setItem(key, value); },
  } });
  await ui.render();
  const toggle = ui.container.querySelector('[data-control-id] input[type="checkbox"]:not([disabled])');
  assert.ok(toggle);
  await React.act(async () => toggle.click());
  assert.match(ui.container.textContent, /could not be saved/i);
  assert.equal(storage.getItem(ui.key), null);
  fail = false;
  await React.act(async () => toggle.click());
  assert.doesNotMatch(ui.container.textContent, /could not be saved/i);
  assert.ok(storage.getItem(ui.key));
});

test("reset clears current edits even when storage is denied", async (t) => {
  const ui = mounted();
  t.after(() => ui.close());
  const storage = ui.dom.window.sessionStorage;
  Object.defineProperty(ui.dom.window, "sessionStorage", { configurable: true, value: {
    getItem: storage.getItem.bind(storage), setItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); },
  } });
  await ui.render();
  const toggle = ui.container.querySelector('[data-control-id] input[type="checkbox"]:not([disabled])');
  const original = toggle.checked;
  await React.act(async () => toggle.click());
  assert.notEqual(toggle.checked, original);
  await ui.click("Reset draft");
  assert.equal(toggle.checked, original);
  assert.match(ui.container.textContent, /could not be removed/i);
  assert.ok([...ui.container.querySelectorAll("button")].some((b) => b.textContent.trim() === "Retry removing saved draft"));
});

test("successful apply completes and passes the removal warning to its caller", async (t) => {
  let warning;
  let applied;
  let done = 0;
  const ui = mounted(undefined, { onDone: (message) => { done++; warning = message; }, onApplied: (message) => { applied = message; } });
  t.after(() => ui.close());
  const storage = ui.dom.window.sessionStorage;
  Object.defineProperty(ui.dom.window, "sessionStorage", { configurable: true, value: {
    getItem: storage.getItem.bind(storage), setItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); },
  } });
  await ui.render();
  const toggle = ui.container.querySelector('[data-control-id] input[type="checkbox"]:not([disabled])');
  await React.act(async () => toggle.click());
  assert.equal([...ui.container.querySelectorAll("button")].find((b) => b.textContent.trim() === "Apply design changes").disabled, false);
  await ui.click("Apply design changes");
  await React.act(async () => {
    for (let i = 0; i < 100 && !done; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  });
  assert.equal(done, 1, ui.container.textContent);
  assert.match(warning, /could not be removed/i);
  assert.match(applied, /could not be removed/i);
  assert.match(ui.container.textContent, /could not be removed/i);
});

test("failed stale draft removal keeps it available and editing blocked until retry", async (t) => {
  const raw = saved("older-design", { selections: { old: "choice" }, answers: {} });
  const ui = mounted(raw);
  t.after(() => ui.close());
  const storage = ui.dom.window.sessionStorage;
  let fail = true;
  Object.defineProperty(ui.dom.window, "sessionStorage", { configurable: true, value: {
    getItem: storage.getItem.bind(storage), setItem: storage.setItem.bind(storage),
    removeItem(key) { if (fail) throw new Error("denied"); storage.removeItem(key); },
  } });
  await ui.render();
  await ui.click("Discard stale draft");
  assert.equal(storage.getItem(ui.key), raw);
  assert.match(ui.container.querySelector('[data-testid="design-controls-stale-notice"]').textContent, /old/);
  assert.ok([...ui.container.querySelectorAll("button")].find((b) => b.textContent.trim() === "Apply design changes").disabled);
  fail = false;
  await ui.click("Retry removing saved draft");
  assert.equal(storage.getItem(ui.key), null);
  assert.equal(ui.container.querySelector('[data-testid="design-controls-stale-notice"]'), null);
});


test("unread drafts are protected until a successful retry checks their contents", async () => {
  for (const raw of [saved("older-design", { selections: { old: "keep" }, answers: {} }), "{", null]) {
    const ui = mounted(raw === null ? undefined : raw);
    const storage = ui.dom.window.sessionStorage;
    let denied = true;
    let writes = 0;
    Object.defineProperty(ui.dom.window, "sessionStorage", { configurable: true, value: {
      getItem(key) { if (denied) throw new Error("temporarily denied"); return storage.getItem(key); },
      setItem(key, value) { writes++; storage.setItem(key, value); },
      removeItem(key) { writes++; storage.removeItem(key); },
    } });
    try {
      await ui.render();
      const controls = [...ui.container.querySelectorAll("[data-control-id] select, [data-control-id] input")];
      assert.ok(controls.length && controls.every((c) => c.disabled || c.closest("fieldset:disabled")));
      assert.ok([...ui.container.querySelectorAll("button")].find((b) => b.textContent.trim() === "Apply design changes").disabled);
      await ui.click("Retry reading saved draft");
      assert.ok(ui.container.querySelector('[data-testid="design-controls-draft-recovery"]'));
      assert.equal(writes, 0);
      denied = false;
      await ui.click("Retry reading saved draft");
      assert.equal(storage.getItem(ui.key), raw);
      assert.equal(writes, 0);
      if (raw === null) {
        assert.ok(ui.container.querySelector('[data-control-id] input[type="checkbox"]:not([disabled])'));
      } else if (raw === "{") {
        assert.match(ui.container.textContent, /damaged/i);
        assert.ok([...ui.container.querySelectorAll("button")].some((b) => b.textContent.trim() === "Reset saved draft"));
      } else {
        assert.match(ui.container.querySelector('[data-testid="design-controls-stale-notice"]').textContent, /keep/);
      }
    } finally { await ui.close(); }
  }
});


test("retry restores a same-version saved draft before edits are enabled", async (t) => {
  const ui = mounted();
  t.after(() => ui.close());
  const storage = ui.dom.window.sessionStorage;
  const raw = saved(ui.stub.currentVersionId, { selections: { layout: "unlisted-option" }, answers: {} });
  storage.setItem(ui.key, raw);
  let denied = true;
  Object.defineProperty(ui.dom.window, "sessionStorage", { configurable: true, value: {
    getItem(key) { if (denied) throw new Error("denied"); return storage.getItem(key); },
    setItem: storage.setItem.bind(storage), removeItem: storage.removeItem.bind(storage),
  } });
  await ui.render();
  denied = false;
  await ui.click("Retry reading saved draft");
  assert.equal(storage.getItem(ui.key), raw);
  assert.equal(ui.container.querySelector('[data-testid="design-controls-draft-recovery"]'), null);
  assert.match(ui.container.textContent, /Draft edits pending/);
});
