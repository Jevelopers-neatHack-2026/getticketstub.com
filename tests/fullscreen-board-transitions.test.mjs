import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

// Exercise the component's hooks and handlers with a deterministic fullscreen API.
function board({ enabled = true } = {}) {
  const slots = [], effects = [], listeners = new Map(), windowListeners = new Map(), notifications = [];
  let cursor = 0, tree, dirty = false, mounted = true, request, exits = 0, requests = 0, dialog = false;
  const stage = { querySelector: () => dialog ? {} : null, requestFullscreen: () => { requests++; return new Promise((resolve, reject) => { request = { resolve, reject }; }); } };
  const root = { style: { overflow: "scroll" }, attrs: new Set(), setAttribute(k) { this.attrs.add(k); }, removeAttribute(k) { this.attrs.delete(k); } };
  const document = { fullscreenEnabled: enabled, fullscreenElement: null, documentElement: root,
    addEventListener(k, f) { listeners.set(k, f); }, removeEventListener(k, f) { if (listeners.get(k) === f) listeners.delete(k); },
    exitFullscreen() { exits++; document.fullscreenElement = null; listeners.get("fullscreenchange")?.(); return Promise.resolve(); } };
  const window = { setTimeout: () => 1, addEventListener(k, f) { windowListeners.set(k, f); }, removeEventListener(k, f) { if (windowListeners.get(k) === f) windowListeners.delete(k); } };
  const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const React = {
    useRef(value) { const i = cursor++; return slots[i] ??= { current: value }; },
    useState(value) { const i = cursor++; if (!(i in slots)) slots[i] = value; return [slots[i], v => { slots[i] = v; dirty = true; }]; },
    useCallback(fn, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { fn, deps }; return slots[i].fn; },
    useEffect(fn, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) effects.push(() => { slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; }); },
  };
  React.useLayoutEffect = React.useEffect;
  const cam = { scale: () => 1, panning: { current: false }, measure() {}, fitNow() {}, fit() {}, zoomBy() {}, touched: { current: false } };
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const source = ts.transpileModule(readFileSync(new URL("../src/app/wall/Canvas.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const exports = {};
  const modules = { react: React, "react/jsx-runtime": { jsx, jsxs: jsx }, "@/customer/studio/feedback": { play() {}, useMuted: () => [false, () => {}] }, "@/customer/desk/icons": { SoundIcon() {} }, "@/customer/a11y/announce": { setLiveRegionTarget() {} }, "./chrome": { chrome: {} }, "./useBoardCamera": { useBoardCamera: () => cam }, "./canvas.module.css": { __esModule: true, default: {} } };
  vm.runInNewContext(source, { exports, require: name => { if (!(name in modules)) throw Error(name); return modules[name]; }, document, window, requestAnimationFrame: () => 1, cancelAnimationFrame() {}, clearTimeout() {} });
  function render() { do { dirty = false; cursor = 0; tree = exports.Canvas({ label: "board", layoutKey: "", onFullscreen: on => notifications.push(on), children: null }); tree.props.ref.current = stage; while (effects.length) effects.shift()(); } while (dirty); }
  render();
  function children(node) { return [node, ...([node?.props?.children].flat(Infinity).filter(x => x && typeof x === "object").flatMap(children))]; }
  function button(name) { return children(tree).find(x => x.type === "button" && x.props["aria-label"] === name); }
  function key(key, extra = {}) { let prevented = false; const e = { key, target: { closest: () => null }, preventDefault() { prevented = true; }, ...extra }; tree.props.onKeyDown(e); render(); return prevented; }
  return { document, root, stage, notifications, get requests() { return requests; }, get exits() { return exits; }, get mode() { return tree.props["data-fs"]; }, get request() { return request; },
    click() { button(this.mode === "off" ? "Fullscreen" : "Exit fullscreen").props.onClick(); render(); }, key,
    change(el) { document.fullscreenElement = el; listeners.get("fullscreenchange")?.(); render(); },
    async settle(kind) { request[kind](); await Promise.resolve(); if (mounted) render(); },
    escape(extra = {}) { windowListeners.get("keydown")?.({ key: "Escape", ...extra }); render(); },
    setDialog(value) { dialog = value; }, hasSound() { return !!button("Sound on. Press to turn it off"); },
    unmount() { mounted = false; for (const s of slots) s?.cleanup?.(); },
  };
}

test("delayed entry tracks fullscreenchange and never resurrects after browser exit", async () => {
  const b = board(); b.click(); assert.equal(b.requests, 1); assert.equal(b.mode, "off");
  b.change(b.stage); assert.equal(b.mode, "native"); assert.deepEqual(b.notifications, [true]);
  b.change(null); assert.equal(b.mode, "off"); await b.settle("resolve");
  assert.equal(b.mode, "off"); assert.deepEqual(b.notifications, [true, false]);
});

test("successful entry and button exit notify once each", async () => {
  const b = board(); b.click(); b.change(b.stage); await b.settle("resolve");
  assert.equal(b.mode, "native"); assert.equal(b.hasSound(), true); b.click();
  assert.equal(b.mode, "off"); assert.equal(b.exits, 1); assert.deepEqual(b.notifications, [true, false]);
});

test("cancelled pending entry ignores rejection and cleans up a late owned success", async () => {
  const b = board(); b.click(); b.click(); await b.settle("reject");
  assert.equal(b.mode, "off"); assert.deepEqual(b.notifications, []);
  const c = board(); c.click(); c.click(); c.change(c.stage); await c.settle("resolve");
  assert.equal(c.mode, "off"); assert.equal(c.exits, 1); assert.deepEqual(c.notifications, []);
});

test("fallback restores scrolling, offers sound, and respects dialog and consumed Escape", async () => {
  const b = board(); b.click(); await b.settle("reject"); assert.equal(b.mode, "css");
  assert.equal(b.root.style.overflow, "hidden"); assert.equal(b.hasSound(), true);
  b.setDialog(true); b.escape(); assert.equal(b.mode, "css"); b.setDialog(false);
  b.escape({ defaultPrevented: true }); assert.equal(b.mode, "css"); b.escape();
  assert.equal(b.mode, "off"); assert.equal(b.root.style.overflow, "scroll"); assert.deepEqual(b.notifications, [true, false]);
  const unavailable = board({ enabled: false }); unavailable.click(); assert.equal(unavailable.mode, "css"); unavailable.unmount(); assert.equal(unavailable.root.style.overflow, "scroll");
});

test("unmount only exits the stage and handles pending completion", async () => {
  const b = board(); b.click(); b.change(b.stage); b.change({}); b.unmount(); assert.equal(b.exits, 0); await b.settle("resolve"); assert.equal(b.exits, 0);
  const c = board(); c.click(); c.unmount(); c.document.fullscreenElement = c.stage; await c.settle("resolve"); assert.equal(c.exits, 1); assert.deepEqual(c.notifications, []);
  const d = board(); d.click(); d.change(d.stage); await d.settle("resolve"); d.unmount(); assert.equal(d.exits, 1);
});

test("held, consumed and dialog shortcuts do not toggle", () => {
  const b = board(); b.key("f", { repeat: true }); b.key("f", { defaultPrevented: true }); b.setDialog(true); b.key("f"); assert.equal(b.requests, 0);
  b.setDialog(false); assert.equal(b.key("f"), true); b.key("f", { repeat: true }); assert.equal(b.requests, 1);
});
