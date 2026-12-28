import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { createRoot } from "react-dom/client";

function loadPaperSheet(react, runtime, document, window, useDialogFocus) {
  const source = ts.transpileModule(readFileSync(new URL("../src/customer/desk/Desk.tsx", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(source, { exports, document, window, require(name) {
    if (name === "react") return react;
    if (name === "@/customer/studio/feedback") return { play() {} };
    if (name === "react/jsx-runtime") return runtime;
    if (name === "@/customer/a11y/focus") return { useDialogFocus };
    if (name === "./icons") return { CloseIcon: () => null };
    if (name.endsWith(".css")) return { default: {} };
    return {};
  } });
  return exports.PaperSheet;
}

// Execute the real component with a small effect/DOM fixture; this is not a browser or React lifecycle test.
function fixture() {
  const listeners = new Set(), focusCalls = [];
  const document = { activeElement: null, modals: [], querySelectorAll: () => document.modals };
  const window = { addEventListener: (_name, fn) => listeners.add(fn), removeEventListener: (_name, fn) => listeners.delete(fn) };
  let current;
  const react = {
    useRef(value) { const i = current.index++; return current.hooks[i] ??= { current: value }; },
    useId() { current.index++; return "title"; },
    useEffect(fn, deps) {
      const i = current.index++, prev = current.hooks[i];
      if (!prev || deps.some((v, j) => v !== prev.deps[j])) current.pending.push(() => {
        prev?.cleanup?.(); current.hooks[i] = { deps, cleanup: fn() };
      });
    },
  };
  const jsx = (type, props) => ({ type, props });
  const PaperSheet = loadPaperSheet(react, { jsx, jsxs: jsx, Fragment: "fragment" }, document, window,
    (ref, open) => focusCalls.push({ ref, open }));
  function sheet(name) {
    const state = { hooks: [], index: 0, pending: [] }, node = { name, closest: () => node, contains: (other) => other === node };
    let closes = 0;
    const onClose = () => { closes++; };
    function render(open = true, close = onClose) {
      current = state; state.index = 0; state.pending = [];
      const tree = PaperSheet({ open, onClose: close, title: name, children: null });
      if (tree) tree.props.children[1].props.ref.current = node;
      for (const effect of state.pending) { current = state; effect(); }
      return tree;
    }
    function unmount() { for (const hook of state.hooks) hook?.cleanup?.(); }
    return { node, render, unmount, get closes() { return closes; } };
  }
  function key(opts = {}, childHandler = () => {}) {
    const event = { key: "Escape", defaultPrevented: false, repeat: false, isComposing: false,
      preventDefault() { this.defaultPrevented = true; }, ...opts };
    childHandler(event);
    for (const listener of [...listeners]) listener(event);
    return event;
  }
  return { sheet, key, document, focusCalls };
}

test("last opened sheet owns Escape regardless of DOM order and callback changes", () => {
  const f = fixture(), top = f.sheet("top"), bottom = f.sheet("bottom");
  bottom.render(); top.render(); f.document.modals = [top.node, bottom.node]; f.document.activeElement = { closest: () => bottom.node };
  bottom.render(true, () => assert.fail("older sheet closed"));
  f.key(); assert.equal(top.closes, 1); assert.equal(bottom.closes, 0);
  top.render(false); f.document.modals = [bottom.node]; f.document.activeElement = { closest: () => bottom.node };
  let closed = 0; bottom.render(true, () => closed++); f.key({ repeat: true }); assert.equal(closed, 0);
  f.key(); assert.equal(closed, 1);
  top.unmount(); bottom.unmount();
});

test("handled, composing and repeated Escape have no close side effects", () => {
  const f = fixture(), s = f.sheet("sheet"); s.render(); f.document.modals = [s.node]; f.document.activeElement = { closest: () => s.node };
  f.key({}, (event) => event.preventDefault());
  for (const event of [{ isComposing: true }, { repeat: true }, { key: "Enter" }]) f.key(event);
  assert.equal(s.closes, 0); f.key(); assert.equal(s.closes, 1); s.unmount();
});

test("a different active modal receives Escape instead", () => {
  const f = fixture(), s = f.sheet("sheet"), other = {};
  s.render(); f.document.modals = [s.node, other]; f.document.activeElement = { closest: () => other };
  f.key(); assert.equal(s.closes, 0);
  f.document.activeElement = { closest: () => s.node }; f.key(); assert.equal(s.closes, 1); s.unmount();
});

test("close button, scrim, and focus hook remain connected", () => {
  const f = fixture(), s = f.sheet("sheet"), tree = s.render();
  const [scrim, section] = tree.props.children;
  scrim.props.onClick(); section.props.children[1].props.children[1].props.onClick();
  assert.equal(s.closes, 2); assert.equal(f.focusCalls[0].ref.current, s.node); assert.equal(f.focusCalls[0].open, true);
  s.render(false); assert.equal(f.focusCalls.at(-1).open, false); s.unmount();
});

// React DOM mounts the real sheets and runs their effects. The host nodes below
// implement the DOM operations needed for this tree, including containment.
class HostElement extends EventTarget {
  constructor(tag, document) {
    super();
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.namespaceURI = "http://www.w3.org/1999/xhtml";
    this.ownerDocument = document;
    this.parentNode = null;
    this.attributes = new Map();
  }

  appendChild(child) { child.parentNode = this; }
  removeChild(child) { child.parentNode = null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  contains(node) {
    for (; node; node = node.parentNode) {
      if (node === this) return true;
    }
    return false;
  }
  closest(selector) {
    assert.equal(selector, '[aria-modal="true"]');
    if (this.attributes.get("aria-modal") === "true") return this;
    return this.parentNode?.closest(selector) ?? null;
  }
}

for (const together of [true, false]) {
  test(`Escape closes only the nested sheet when sheets open ${together ? "together" : "in sequence"}`, async (t) => {
    const document = Object.assign(new EventTarget(), {
      nodeType: 9, activeElement: null,
      createElement(tag) { return new HostElement(tag, this); },
    });
    const window = Object.assign(new EventTarget(), { document, HTMLIFrameElement: class {} });
    globalThis.window = window;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const root = createRoot(document.createElement("div"));
    t.after(async () => {
      try { await React.act(() => root.unmount()); }
      finally { delete globalThis.window; delete globalThis.IS_REACT_ACT_ENVIRONMENT; }
    });
    const PaperSheet = loadPaperSheet(React, jsxRuntime, document, window, () => {});
    const parentButton = React.createRef();
    const childButton = React.createRef();
    const closed = [];
    function NestedSheets({ showChild }) {
      const [parentOpen, setParentOpen] = React.useState(true);
      const [childOpen, setChildOpen] = React.useState(true);
      const child = React.createElement(PaperSheet, {
        open: showChild && childOpen,
        title: "Child",
        onClose() {
          closed.push("child");
          setChildOpen(false);
        },
      }, React.createElement("button", { ref: childButton }));
      return React.createElement(PaperSheet, {
        open: parentOpen,
        title: "Parent",
        onClose() {
          closed.push("parent");
          setParentOpen(false);
        },
      }, React.createElement("button", { ref: parentButton }), child);
    }

    const render = (showChild) => React.act(() => root.render(React.createElement(NestedSheets, { showChild })));
    const escape = () => React.act(() => {
      window.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" }));
    });

    if (!together) await render(false);
    await render(true);
    assert.ok(childButton.current);
    document.activeElement = childButton.current;
    await escape();
    assert.deepEqual(closed, ["child"]);
    assert.equal(childButton.current, null);
    assert.ok(parentButton.current);
    document.activeElement = parentButton.current;
    await escape();
    assert.deepEqual(closed, ["child", "parent"]);
    assert.equal(parentButton.current, null);
  });
}
