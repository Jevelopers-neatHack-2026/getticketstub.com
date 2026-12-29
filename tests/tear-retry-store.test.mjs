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

test("a missing revision refuses the write without declaring a conflict", () => {
  storage.data.clear();
  assert.ok(store.upsertStub(stub()));
  assert.equal(store.saveStubIfRevision({ ...stub(), torn: true }, null), "failed");
  assert.equal(store.getStub("one").torn, false);
});

for (const recreate of [false, true]) test(`saved revision reflects quota releases and incarnation on ${recreate ? "recreation" : "update"}`, t => {
  storage.data.clear();
  const draft = stub();
  draft.versions.push({ ...draft.versions[0], id: "v1" });
  draft.currentVersionId = "v1";
  assert.ok(store.upsertStub(draft));
  if (recreate) assert.ok(store.removeStub("one"));
  const write = storage.setItem.bind(storage);
  t.mock.method(storage, "setItem", (key, value) => {
    if (key === store.WALL_STORAGE_KEY && JSON.parse(value)[0].versions[0].art.src) {
      throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
    }
    write(key, value);
  });
  const result = store.saveStubWithRevision(draft);
  assert.equal(result.status, "ok");
  const saved = store.readStubWithRevision("one");
  assert.equal(saved.stub.versions[0].art.unavailable, true);
  assert.equal(result.revision, saved.revision);
  assert.equal(store.saveStubIfRevision({ ...draft, torn: true }, result.revision), "ok");
});

for (const change of ["edit", "delete", "recreate", "none"]) test(`tear retry handles intervening ${change}`, () => {
  storage.data.clear();
  assert.equal(store.upsertStub(stub()), true);
  const { stub: loaded, revision } = store.readStubWithRevision("one");
  const draft = { ...loaded, material: "print", torn: true };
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
  const { stub: loaded, revision } = store.readStubWithRevision("one");
  const draft = { ...loaded, material: "print" };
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

async function mountEditor(t, beforeMount) {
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
  beforeMount?.();
  const source = readFileSync(new URL("../src/customer/studio/editor/Editor.tsx", import.meta.url), "utf8");
  const initial = source.slice(source.indexOf("const router = useRouter();") + "const router = useRouter();".length, source.indexOf("useRegisterWebMcpProject(stub)"));
  const update = source.slice(source.indexOf("const stubRef = useRef(stub)"), source.indexOf("\n\n  const toggleFact"));
  const save = source.slice(source.indexOf('            const result = saveConflict.current ?'), source.indexOf('\n          }}', source.indexOf('            const result = saveConflict.current ?')));
  assert.ok(update.includes("setStub(s)") && save.includes("return result"));
  const noticeSource = readFileSync(new URL("../src/customer/studio/editor/EditSaveNotice.tsx", import.meta.url), "utf8");
  const noticeExports = {};
  vm.runInNewContext(ts.transpileModule(noticeSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText, { exports: noticeExports, require: name => ({ react: React, "react/jsx-runtime": runtime, "./EditSaveNotice.module.css": { default: {} } })[name] ?? {} });
  const code = ts.transpileModule(`export function Fixture() {
    const id = 'one', dealMethod = useRef(null);
    const [stage, setStage] = useState(true);
    ${initial}
    ${update}
    const tear = (tornStub) => { ${save} };
    return <><button onClick={() => tear({...stub, torn:true})}>Tear</button><button onClick={() => setStage(false)}>Back to styling</button>{!stage && <button onClick={() => update({...stub, material:'print'})}>Edit</button>}<output>{stub.material}:{String(saveUnavailable)}:{String(conflictVisible)}</output><EditSaveNotice show={saveUnavailable} conflict={conflictVisible}/></>;
  }`, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: name => ({ react: React, 'react/jsx-runtime': runtime })[name] ?? {}, ...React, ...noticeExports, ...store, editChanges: () => [], getAccountState: () => ({ status: 'out' }) });
  await React.act(() => root.render(React.createElement(exports.Fixture)));
  const click = async text => React.act(() => [...dom.window.document.querySelectorAll('button')].find(b => b.textContent === text).click());
  return { click, dom };
}

for (const change of ["edit", "delete", "recreate", "none"]) test(`styling after failed tear handles intervening ${change}`, async t => {
  const { click, dom } = await mountEditor(t);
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

test("an unreadable second wall read on open does not block tearing the loaded stub", async t => {
  let loaded = false;
  const { click } = await mountEditor(t, () => {
    t.mock.method(storage, "getItem", function (key) {
      if (loaded && key === store.WALL_META_KEY) throw new Error("metadata unavailable");
      if (key === store.WALL_STORAGE_KEY) loaded = true;
      return this.data.get(key) ?? null;
    });
  });
  assert.ok(loaded);
  storage.getItem.mock.restore();
  await click("Tear");
  assert.equal(store.getStub("one").torn, true);
});

for (const guarded of [false, true]) test(`tear recovers from unreadable metadata after a successful ${guarded ? "guarded" : "ordinary"} edit`, async t => {
  const { click, dom } = await mountEditor(t);
  if (guarded) {
    storage.blocked = true;
    await click("Tear");
    storage.blocked = false;
  }
  await click("Back to styling");
  const write = storage.setItem.bind(storage);
  let saved = false;
  t.mock.method(storage, "setItem", (key, value) => {
    write(key, value);
    if (key === store.WALL_META_KEY) saved = true;
  });
  t.mock.method(storage, "getItem", function (key) {
    if (saved && key === store.WALL_META_KEY) throw new Error("metadata unavailable");
    return this.data.get(key) ?? null;
  });
  await click("Edit");
  assert.ok(saved);
  assert.equal(dom.window.document.querySelector("output").textContent, "print:false:false");
  assert.equal(store.readWallMeta().status, "unknown");
  if (guarded) {
    await click("Tear");
    assert.equal(dom.window.document.querySelector("output").textContent, "print:true:false");
  }
  storage.getItem.mock.restore();
  assert.equal(store.getStub("one").material, "print");
  if (guarded) {
    await click("Edit");
    assert.equal(dom.window.document.querySelector("output").textContent, "print:false:false");
  }
  await click("Tear");
  assert.equal(store.getStub("one").torn, true);
  assert.equal(dom.window.document.querySelector("output").textContent, "print:false:false");
});

test("an intervening edit just after the write is not adopted as the editor revision", async t => {
  const { click, dom } = await mountEditor(t);
  await click("Back to styling");
  const write = storage.setItem.bind(storage);
  t.mock.method(storage, "setItem", (key, value) => {
    write(key, value);
    if (key === store.WALL_META_KEY) {
      storage.setItem.mock.restore();
      assert.ok(store.upsertStub({ ...store.getStub("one"), finish: "foil" }));
    }
  });
  await click("Edit");
  await click("Tear");
  assert.equal(store.getStub("one").finish, "foil");
  assert.equal(dom.window.document.querySelector("output").textContent, "print:true:true");
});
