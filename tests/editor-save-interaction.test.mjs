import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { JSDOM } from "jsdom";
import * as React from "react";
import * as runtime from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import axe from "axe-core";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const editor = read("src/customer/studio/editor/Editor.tsx");
const css = read("src/customer/studio/editor/EditSaveNotice.module.css");
function compile(source) {
  return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
}
function load(source, dependencies, globals = {}) {
  const exports = {};
  vm.runInNewContext(compile(source), { exports, require: name => dependencies[name] ?? {}, ...globals });
  return exports;
}

for (const layout of ["phone", "desktop"]) test(`${layout} refused sheet edits announce inside the dialog and recover`, async t => {
  const dom = new JSDOM('<!doctype html><html lang="en"><body><div id="content"></div></body></html>', { url: "https://example.test", runScripts: "outside-only" });
  const { window } = dom;
  const previous = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT };
  Object.defineProperty(globalThis, "window", { value: window, configurable: true });
  Object.defineProperty(globalThis, "document", { value: window.document, configurable: true });
  Object.defineProperty(globalThis, "navigator", { value: window.navigator, configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(window.document.getElementById("content"));
  t.after(async () => {
    await React.act(() => root.unmount());
    for (const [key, value] of Object.entries(previous)) Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
    dom.window.close();
  });
  const common = { react: React, "react/jsx-runtime": runtime };
  const { PaperSheet, SheetNoticeContext } = load(read("src/customer/desk/Desk.tsx"), {
    ...common, "react-dom": { createPortal }, "@/customer/a11y/focus": { useDialogFocus() {} },
    "@/customer/studio/feedback": { play() {} }, "./icons": { CloseIcon: () => null },
    "./Desk.module.css": { default: {} },
  }, { document: window.document, window });
  const { EditSaveNotice } = load(read("src/customer/studio/editor/EditSaveNotice.tsx"), {
    ...common, "./EditSaveNotice.module.css": { default: { sticky: "sticky", notice: "notice" } },
  });
  // Run the real Editor update callback, with storage and unrelated telemetry isolated.
  const start = editor.indexOf("const update = useCallback(");
  const end = editor.indexOf("\n\n  const toggleFact", start);
  assert.ok(start >= 0 && end > start);
  const callback = editor.slice(start, end);
  let stored = false;
  const fixture = load(`export function Fixture() {
    const [saveUnavailable, setSaveUnavailable] = useState(false);
    const [stub, setStub] = useState({id: 'one'});
    const stubRef = useRef(stub), revisionRef = useRef(0), storedRevision = useRef(null), saveConflict = useRef(false), guardStyling = useRef(false), dealMethod = useRef(null), visitId = 'visit';
    const setConflictVisible = () => {};
    ${callback}
    return <><EditSaveNotice show={saveUnavailable} sticky={layout === 'phone'} />
      <SheetNoticeContext.Provider value={<EditSaveNotice show={saveUnavailable} sticky />}>
        <PaperSheet title="Facts" open={true} onClose={() => {}}><button onClick={() => update({id:'one'})}>Edit fact</button></PaperSheet>
      </SheetNoticeContext.Provider></>;
  }`, common, { ...React, EditSaveNotice, SheetNoticeContext, PaperSheet, layout, saveStubWithRevision: () => stored ? { status: "ok", revision: "revision" } : { status: "failed" },
    editChanges: () => [], getAccountState: () => ({ status: "out" }) });
  await React.act(() => root.render(React.createElement(fixture.Fixture)));
  const dialog = window.document.querySelector('[role="dialog"]');
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  const status = dialog.querySelector('[role="status"]');
  assert.ok(status, "live region is mounted in the active dialog before editing");
  assert.equal(status.getAttribute("aria-live"), "polite");
  assert.equal(status.textContent.trim(), "");
  await React.act(() => dialog.querySelector("button:not([data-close])").click());
  assert.match(status.textContent, /couldn't be saved/);
  assert.match(window.document.querySelector("#content > [role=status]").textContent, /couldn't be saved/);
  window.eval(axe.source);
  const accessibility = await window.axe.run(dialog, { runOnly: { type: "rule", values: ["aria-valid-attr", "aria-valid-attr-value", "aria-roles", "aria-dialog-name"] } });
  assert.equal(accessibility.violations.length, 0, JSON.stringify(accessibility.violations));
  stored = true;
  await React.act(() => dialog.querySelector("button:not([data-close])").click());
  assert.equal(status.textContent.trim(), "");
});

test("phone and sheet notices use sticky positioning within the editor and dialog", () => {
  assert.match(editor, /<div ref=\{phoneHeader\} className=\{styles\.phoneSticky\}>\s*<EditSaveNotice show=\{saveUnavailable\} conflict=\{conflictVisible\} \/>\s*<header/);
  assert.match(editor, /<SheetNoticeContext\.Provider value=\{<EditSaveNotice show=\{saveUnavailable\} conflict=\{conflictVisible\} sticky \/>\}>/);
  assert.match(css, /\.sticky\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0;[^}]*z-index:\s*20/s);
  const desk = read("src/customer/desk/Desk.tsx");
  assert.match(desk, /aria-modal="true"[\s\S]*?\{notice\}[\s\S]*?\{children\}/);
});

for (const initiallyUnavailable of [true, false]) test(`tear dialog handles a refused save with prior warning ${initiallyUnavailable}`, async t => {
  const dom = new JSDOM('<!doctype html><div id="content"></div>', { url: 'https://example.test' });
  const previous = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT };
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true })) Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  const root = createRoot(dom.window.document.getElementById('content'));
  t.after(async () => { await React.act(() => root.unmount()); for (const [key, value] of Object.entries(previous)) Object.defineProperty(globalThis, key, { value, writable: true, configurable: true }); dom.window.close(); });
  const common = { react: React, 'react/jsx-runtime': runtime };
  const { EditSaveNotice } = load(read('src/customer/studio/editor/EditSaveNotice.tsx'), { ...common, './EditSaveNotice.module.css': { default: {} } });
  const paths = [], announcements = [], saves = [], events = [];
  let allow = false;
  const { TearStage } = load(read('src/customer/studio/editor/TearFlow.tsx'), {
    ...common, 'next/navigation': { useRouter: () => ({ prefetch() {}, push: path => paths.push(path) }) },
    '@/customer/studio/stub/TearGesture': { TearGesture: ({ onTorn }) => React.createElement('button', { onClick: () => onTorn('keyboard') }, 'Tear') },
    '@/customer/flows/events': { flow: (name, data) => events.push({ name, ...data }) }, '@/customer/wayfinding/PathTrack': { PathTrack: () => null },
    '@/customer/desk/Desk': { PaperButton: ({ children, ...props }) => React.createElement('button', props, children) },
    '@/customer/a11y/announce': { announce: text => announcements.push(text) }, '@/customer/a11y/focus': { useDialogFocus() {} },
    './EditSaveNotice': { EditSaveNotice }, './TearFlow.module.css': { default: {} },
  }, { window: dom.window, setTimeout, clearTimeout });
  function Fixture() {
    const [warning, setWarning] = React.useState(initiallyUnavailable);
    return React.createElement(TearStage, { stub: { id: 'one', title: 'unsaved' }, saveUnavailable: warning, onCancel() {}, onSave: stub => { saves.push(stub); setWarning(!allow); return allow ? "ok" : "failed"; } });
  }
  await React.act(() => root.render(React.createElement(Fixture)));
  const dialog = dom.window.document.querySelector('[role=dialog]');
  assert.equal(dialog.querySelector('[role=status]').textContent.includes("couldn't be saved"), initiallyUnavailable);
  await React.act(() => [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Tear').click());
  assert.deepEqual(paths, []);
  assert.deepEqual(announcements, []);
  const failure = { name: 'tear_save_failed', method: 'keyboard', reason: 'storage' };
  const completion = [failure];
  assert.deepEqual(events, completion);
  assert.equal(saves[0].torn, true);
  assert.match(dialog.querySelector('[role=status]').textContent, /couldn't be saved/);
  const retry = [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Try saving again');
  assert.ok(retry);
  await React.act(() => retry.click());
  assert.equal(saves.length, 2);
  assert.deepEqual(paths, []);
  allow = true;
  await React.act(() => retry.click());
  assert.equal(saves.length, 3);
  assert.deepEqual(events, [failure, failure, { name: 'tear_complete', method: 'keyboard', storage: 'ok' }]);
  assert.equal(dialog.querySelector('[role=status]').textContent, '');
  assert.deepEqual(paths, ['/wall?pinned=one']);
  assert.deepEqual(announcements, ['Torn off. Pinning it to your wall.']);
});

test("after a tear conflict further styling stays in the draft", async t => {
  const dom = new JSDOM('<!doctype html><div id="content"></div>', { url: "https://example.test" });
  const keys = ["window", "document", "navigator", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true })) Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  const root = createRoot(dom.window.document.getElementById("content"));
  t.after(async () => { await React.act(() => root.unmount()); for (const [key, descriptor] of Object.entries(previous)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; } dom.window.close(); });
  const start = editor.indexOf("const update = useCallback(");
  const end = editor.indexOf("\n\n  const toggleFact", start);
  let writes = 0;
  const fixture = load(`export function Fixture() {
    const [saveUnavailable, setSaveUnavailable] = useState(false);
    const [stub, setStub] = useState({id: 'one', title: 'before'});
    const stubRef = useRef(stub), revisionRef = useRef(0), storedRevision = useRef('old'), saveConflict = useRef(true), guardStyling = useRef(true), dealMethod = useRef(null), visitId = 'visit';
    const setConflictVisible = () => {};
    ${editor.slice(start, end)}
    return <button onClick={() => update({id:'one', title:'draft'})}>{stub.title}:{String(saveUnavailable)}</button>;
  }`, { react: React, "react/jsx-runtime": runtime }, { ...React, saveStubWithRevision: () => { writes++; return { status: "ok", revision: "new" }; }, editChanges: () => [], getAccountState: () => ({ status: "out" }) });
  await React.act(() => root.render(React.createElement(fixture.Fixture)));
  await React.act(() => dom.window.document.querySelector("button").click());
  assert.equal(writes, 0);
  assert.equal(dom.window.document.querySelector("button").textContent, "draft:true");
});
