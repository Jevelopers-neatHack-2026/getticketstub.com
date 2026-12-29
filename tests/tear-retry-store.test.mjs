import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

class Storage {
  data = new Map();
  blocked = false;
  getItem(key) { return this.data.get(key) ?? null; }
  setItem(key, value) {
    if (this.blocked) throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
    this.data.set(key, String(value));
  }
  removeItem(key) { this.data.delete(key); }
}
const storage = new Storage();
globalThis.localStorage = storage;
globalThis.window = Object.assign(new EventTarget(), { localStorage: storage });
const store = await import("../src/customer/studio/store.ts");
const stub = () => ({ id: "one", createdAt: "2026-10-01T00:00:00.000Z", event: { type: "concert", title: "T", facts: [] }, versions: [{ id: "v0", edition: "minimal", art: { kind: "image", src: "data:image/png;base64,AAAA", seed: 0, provenance: "live" }, createdAt: "2026-10-01T00:00:00.000Z" }], currentVersionId: "v0", personal: { titleFont: 0, titleColor: "", foilTitle: false, hiddenFields: [], friends: [] }, material: "card", finish: "matte", torn: false, wallAngle: 0, photos: [] });

for (const change of ["edit", "delete", "recreate", "none"]) test(`tear retry handles intervening ${change}`, () => {
  storage.data.clear();
  assert.equal(store.upsertStub(stub()), true);
  const draft = { ...store.getStub("one"), material: "print", torn: true };
  const revision = store.readStubRevision("one");
  storage.blocked = true;
  assert.equal(store.saveStubIfRevision(draft, revision), "failed");
  storage.blocked = false;
  if (change === "edit") assert.equal(store.upsertStub({ ...store.getStub("one"), finish: "foil" }), true);
  if (change === "delete" || change === "recreate") assert.equal(store.removeStub("one"), true);
  if (change === "recreate") assert.equal(store.upsertStub(stub()), true);
  const before = store.readStoredStub("one");
  assert.equal(store.saveStubIfRevision(draft, revision), change === "none" ? "ok" : "conflict");
  if (change === "none") assert.equal(store.getStub("one").torn, true);
  else assert.deepEqual(store.readStoredStub("one"), before);
  assert.equal(draft.material, "print");
});

for (const change of ["edit", "delete"]) test(`tear dialog keeps draft when retry sees ${change} in real store`, async t => {
  const { JSDOM } = await import("jsdom");
  const React = await import("react");
  const runtime = await import("react/jsx-runtime");
  const { createRoot } = await import("react-dom/client");
  const { readFileSync } = await import("node:fs");
  const vm = await import("node:vm");
  const ts = await import("typescript");
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: "https://example.test" });
  const old = Object.fromEntries(["window", "document", "navigator", "IS_REACT_ACT_ENVIRONMENT"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true })) Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  const root = createRoot(dom.window.document.getElementById("root"));
  t.after(async () => { await React.act(() => root.unmount()); for (const [key, descriptor] of Object.entries(old)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; } dom.window.close(); });
  storage.data.clear(); storage.blocked = false;
  assert.equal(store.upsertStub(stub()), true);
  const draft = { ...store.getStub("one"), material: "print" }, revision = store.readStubRevision("one");
  const events = [], paths = [];
  const dependencies = {
    react: React, "react/jsx-runtime": runtime,
    "next/navigation": { useRouter: () => ({ prefetch() {}, push: path => paths.push(path) }) },
    "@/customer/studio/stub/TearGesture": { TearGesture: ({ onTorn }) => React.createElement("button", { onClick: () => onTorn("keyboard") }, "Tear") },
    "@/customer/flows/events": { flow: (name, data) => events.push({ name, ...data }) },
    "@/customer/wayfinding/PathTrack": { PathTrack: () => null },
    "@/customer/desk/Desk": { PaperButton: ({ children, ...props }) => React.createElement("button", props, children) },
    "@/customer/a11y/announce": { announce() {} }, "@/customer/a11y/focus": { useDialogFocus() {} },
    "./EditSaveNotice": { EditSaveNotice: () => null }, "./TearFlow.module.css": { default: {} },
  };
  const source = readFileSync(new URL("../src/customer/studio/editor/TearFlow.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: name => dependencies[name] ?? {}, window: dom.window, setTimeout, clearTimeout });
  await React.act(() => root.render(React.createElement(exports.TearStage, { stub: draft, onSave: s => store.saveStubIfRevision(s, revision), onCancel() {}, saveUnavailable: false })));
  storage.blocked = true;
  await React.act(() => [...dom.window.document.querySelectorAll("button")].find(b => b.textContent === "Tear").click());
  storage.blocked = false;
  if (change === "edit") assert.equal(store.upsertStub({ ...store.getStub("one"), finish: "foil" }), true);
  else assert.equal(store.removeStub("one"), true);
  const before = store.readStoredStub("one");
  await React.act(() => [...dom.window.document.querySelectorAll("button")].find(b => b.textContent === "Try saving again").click());
  assert.deepEqual(store.readStoredStub("one"), before);
  assert.equal(draft.material, "print");
  assert.match(dom.window.document.querySelector('[role="alert"]').textContent, /changed or was deleted/);
  assert.deepEqual(paths, []);
  assert.deepEqual(events, [{ name: "tear_save_failed", method: "keyboard", reason: "storage" }, { name: "tear_save_failed", method: "keyboard", reason: "conflict" }]);
});

for (const change of ["edit", "delete", "recreate", "none"]) test(`styling after failed tear handles intervening ${change}`, async t => {
  const { JSDOM } = await import("jsdom");
  const React = await import("react");
  const runtime = await import("react/jsx-runtime");
  const { createRoot } = await import("react-dom/client");
  const { readFileSync } = await import("node:fs");
  const vm = await import("node:vm");
  const ts = await import("typescript");
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: "https://example.test" });
  const old = Object.fromEntries(["window", "document", "navigator", "IS_REACT_ACT_ENVIRONMENT"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true })) Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  const root = createRoot(dom.window.document.getElementById("root"));
  t.after(async () => { await React.act(() => root.unmount()); for (const [key, descriptor] of Object.entries(old)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; } dom.window.close(); });
  storage.data.clear(); storage.blocked = false;
  assert.equal(store.upsertStub(stub()), true);
  const initial = store.getStub("one"), revision = store.readStubRevision("one");
  const source = readFileSync(new URL("../src/customer/studio/editor/Editor.tsx", import.meta.url), "utf8");
  const update = source.slice(source.indexOf("const update = useCallback("), source.indexOf("\n\n  const toggleFact"));
  const save = source.slice(source.indexOf('            const result = saveConflict.current ?'), source.indexOf('\n          }}', source.indexOf('            const result = saveConflict.current ?')));
  assert.ok(update.includes("setStub(s)") && save.includes("return result"));
  const noticeSource = readFileSync(new URL("../src/customer/studio/editor/EditSaveNotice.tsx", import.meta.url), "utf8");
  const noticeExports = {};
  vm.runInNewContext(ts.transpileModule(noticeSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText, { exports: noticeExports, require: name => ({ react: React, "react/jsx-runtime": runtime, "./EditSaveNotice.module.css": { default: {} } })[name] ?? {} });
  const code = ts.transpileModule(`export function Fixture() {
    const [stub, setStub] = useState(initial), [saveUnavailable, setSaveUnavailable] = useState(false), [conflictVisible, setConflictVisible] = useState(false), [stage, setStage] = useState(true);
    const stubRef = useRef(stub), revisionRef = useRef(0), storedRevision = useRef(revision), saveConflict = useRef(false), guardStyling = useRef(false), dealMethod = useRef(null), visitId = 'visit';
    ${update}
    const tear = (tornStub) => { ${save} };
    return <><button onClick={() => tear({...stub, torn:true})}>Tear</button><button onClick={() => setStage(false)}>Back to styling</button>{!stage && <button onClick={() => update({...stub, material:'print'})}>Edit</button>}<output>{stub.material}:{String(saveUnavailable)}:{String(conflictVisible)}</output><EditSaveNotice show={saveUnavailable} conflict={conflictVisible}/></>;
  }`, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: name => ({ react: React, 'react/jsx-runtime': runtime })[name] ?? {}, ...React, ...noticeExports, initial, revision, ...store, editChanges: () => [], getAccountState: () => ({ status: 'out' }) });
  await React.act(() => root.render(React.createElement(exports.Fixture)));
  const click = async text => React.act(() => [...dom.window.document.querySelectorAll('button')].find(b => b.textContent === text).click());
  storage.blocked = true;
  await click('Tear');
  storage.blocked = false;
  if (change === 'edit') assert.equal(store.upsertStub({ ...store.getStub('one'), finish: 'foil' }), true);
  if (change === 'delete' || change === 'recreate') assert.equal(store.removeStub('one'), true);
  if (change === 'recreate') assert.equal(store.upsertStub(stub()), true);
  const before = store.readStoredStub('one');
  await click('Back to styling');
  await click('Edit');
  if (change === 'none') {
    assert.equal(store.getStub('one').material, 'print');
    assert.equal(dom.window.document.querySelector('output').textContent, 'print:false:false');
    await click('Edit');
    assert.equal(dom.window.document.querySelector('output').textContent, 'print:false:false');
  } else {
    assert.deepEqual(store.readStoredStub('one'), before);
    assert.equal(dom.window.document.querySelector('output').textContent, 'print:true:true');
    assert.match(dom.window.document.querySelector('[role=status]').textContent, /changed or was deleted elsewhere/);
    await click('Edit');
    await click('Tear');
    assert.deepEqual(store.readStoredStub('one'), before);
  }
});
