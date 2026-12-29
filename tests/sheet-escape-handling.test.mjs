import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";

function loadPaperSheet(react, runtime, document, window, useDialogFocus) {
  const source = ts.transpileModule(readFileSync(new URL("../src/customer/desk/Desk.tsx", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(source, { exports, document, window, require(name) {
    if (name === "react") return react;
    if (name === "react-dom") return react === React ? { createPortal } : { createPortal: (tree) => tree };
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
  const document = { getElementById: () => null, body: {}, activeElement: null, modals: [], querySelectorAll: () => document.modals };
  const window = { addEventListener: (_name, fn) => listeners.add(fn), removeEventListener: (_name, fn) => listeners.delete(fn) };
  let current;
  const react = {
    createContext: () => ({ Provider: "provider" }),
    useContext: () => null,
    useSyncExternalStore: () => true,
    useMemo(fn) { const i = current.index++; return current.hooks[i] ??= fn(); },
    useRef(value) { const i = current.index++; return current.hooks[i] ??= { current: value }; },
    useId() { current.index++; return "title"; },
    useEffect(fn, deps) {
      const i = current.index++, prev = current.hooks[i];
      if (!prev || deps.some((v, j) => v !== prev.deps[j])) current.pending.push(() => {
        prev?.cleanup?.(); current.hooks[i] = { deps, cleanup: fn() };
      });
    },
  };
  react.useLayoutEffect = react.useEffect;
  const jsx = (type, props) => ({ type, props });
  const PaperSheet = loadPaperSheet(react, { jsx, jsxs: jsx, Fragment: "fragment" }, document, window,
    (ref, open) => focusCalls.push({ ref, open }));
  function sheet(name) {
    const state = { hooks: [], index: 0, pending: [] }, node = { style: {}, name, closest: selector => selector === "[inert]" ? null : node, contains: (other) => other === node };
    let closes = 0;
    const onClose = () => { closes++; };
    function render(open = true, close = onClose) {
      current = state; state.index = 0; state.pending = [];
      const tree = PaperSheet({ open, onClose: close, title: name, children: null });
      if (tree) { tree.props.children[0].props.ref.current = { style: {} }; tree.props.children[1].props.ref.current = node; }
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
    this.style = {};
    this.children = [];
  }

  appendChild(child) { if (child.parentNode) child.parentNode.removeChild(child); child.parentNode = this; this.children.push(child); }
  insertBefore(child, before) { if (child.parentNode) child.parentNode.removeChild(child); child.parentNode = this; this.children.splice(this.children.indexOf(before), 0, child); }
  removeChild(child) {
    if (child.contains(this.ownerDocument.activeElement)) this.ownerDocument.activeElement = this.ownerDocument.body;
    this.children.splice(this.children.indexOf(child), 1);
    child.parentNode = null;
  }
  get isConnected() { return this.ownerDocument.body.contains(this); }
  get parentElement() { return this.parentNode; }
  get tabIndex() { return ["BUTTON", "INPUT"].includes(this.tagName) ? 0 : -1; }
  focus() {
    if (this.closest("[inert]")) return;
    this.ownerDocument.activeElement = this;
    const event = new Event("focusin");
    Object.defineProperty(event, "target", { value: this });
    this.ownerDocument.dispatchEvent(event);
  }
  getClientRects() { return [{}]; }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.attributes.has(name); }
  matches(selector) {
    if (selector === "*") return true;
    if (selector === ":disabled") return false;
    if (selector === "[inert]") return this.hasAttribute("inert");
    if (selector === '[aria-hidden="true"]') return this.getAttribute("aria-hidden") === "true";
    assert.equal(selector, '[aria-modal="true"]');
    return this.getAttribute("aria-modal") === "true";
  }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [
      ...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector),
    ]);
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  contains(node) {
    for (; node; node = node.parentNode) {
      if (node === this) return true;
    }
    return false;
  }
  closest(selector) {
    if (this.matches(selector)) return this;
    return this.parentNode?.closest(selector) ?? null;
  }
}

function loadFocus(document, window) {
  const frames = new Set();
  const source = ts.transpileModule(readFileSync(new URL("../src/customer/a11y/focus.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(source, {
    exports, document, window, require: () => React, setTimeout, clearTimeout, Event,
    HTMLElement: HostElement, SVGElement: class {}, HTMLAreaElement: class {}, HTMLDetailsElement: class {},
    HTMLInputElement: class {}, HTMLMediaElement: class {}, HTMLIFrameElement: window.HTMLIFrameElement,
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    getComputedStyle: () => ({ visibility: "visible" }),
    requestAnimationFrame(fn) { frames.add(fn); return fn; },
    cancelAnimationFrame(fn) { frames.delete(fn); },
  });
  return { useDialogFocus: exports.useDialogFocus, frame() {
    for (const fn of [...frames]) if (frames.delete(fn)) fn();
  } };
}

for (const portal of [false, true]) for (const mode of [
  "together", "together with autofocus", "together with refusing controls", "in sequence", "in sequence with a refusing opener",
]) {
  const together = mode.startsWith("together");
  test(`Escape closes only the ${portal ? "portaled" : "nested"} sheet when sheets open ${mode}`, async (t) => {
    const { document, window, root } = mountSheetRoot(t);
    const portalTarget = document.createElement("div");
    document.body.appendChild(portalTarget);
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    const focus = loadFocus(document, window);
    const PaperSheet = loadPaperSheet(React, jsxRuntime, document, window, focus.useDialogFocus);
    const parentButton = React.createRef();
    const childButton = React.createRef();
    const refused = mode === "together with refusing controls"
      ? React.createElement("button", { ref: el => { if (el) el.focus = () => {}; } })
      : null;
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
      }, refused, React.createElement("button", { ref: childButton, autoFocus: mode === "together with autofocus" }));
      return React.createElement(PaperSheet, {
        open: parentOpen,
        title: "Parent",
        onClose() {
          closed.push("parent");
          setParentOpen(false);
        },
      }, refused, React.createElement("button", { ref: parentButton }), portal ? createPortal(child, portalTarget) : child);
    }

    const render = (showChild) => React.act(() => root.render(React.createElement(NestedSheets, { showChild })));
    const escape = () => React.act(() => {
      window.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" }));
    });

    if (!together) {
      await render(false);
      focus.frame();
      assert.ok(document.activeElement === parentButton.current);
      parentButton.current.parentNode.querySelectorAll("*").find(el => el.hasAttribute("data-close")).focus();
    }
    const parentOpener = together ? null : document.activeElement;
    await render(true);
    assert.ok(childButton.current);
    focus.frame();
    assert.ok(document.activeElement === childButton.current, "the child owns initial focus");
    const tab = Object.assign(new Event("keydown", { cancelable: true }), { key: "Tab" });
    window.dispatchEvent(tab);
    assert.ok(tab.defaultPrevented);
    assert.ok(document.activeElement.hasAttribute("data-close"));
    assert.ok(childButton.current.parentNode.contains(document.activeElement));
    const refusesReturn = mode === "in sequence with a refusing opener";
    if (refusesReturn) parentOpener.focus = () => {};
    await escape();
    assert.deepEqual(closed, ["child"]);
    assert.equal(childButton.current, null);
    assert.ok(parentButton.current);
    focus.frame();
    assert.ok(document.activeElement === (together || refusesReturn ? parentButton.current : parentOpener), "focus returns to the remaining sheet");
    await escape();
    assert.deepEqual(closed, ["child", "parent"]);
    assert.equal(parentButton.current, null);
    assert.ok(document.activeElement === opener);
  });
}

function mountSheetRoot(t) {
  const document = Object.assign(new EventTarget(), {
    nodeType: 9, activeElement: null, getElementById: () => null,
    createElement(tag) { return new HostElement(tag, this); },
  });
  document.body = document.createElement("body");
  const window = Object.assign(new EventTarget(), { document, HTMLIFrameElement: class {} });
  globalThis.window = window;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  t.after(async () => {
    try { await React.act(() => root.unmount()); }
    finally { delete globalThis.window; delete globalThis.IS_REACT_ACT_ENVIRONMENT; }
  });
  return { document, window, root };
}

test("the phone drawer suspends sheet focus, Tab and Escape until content is active again", async (t) => {
  const { document, window, root } = mountSheetRoot(t);
  const menu = document.createElement("button");
  const content = document.createElement("div");
  document.body.appendChild(menu);
  document.body.appendChild(content);
  document.getElementById = id => id === "content" ? content : null;
  const focus = loadFocus(document, window);
  const PaperSheet = loadPaperSheet(React, jsxRuntime, document, window, focus.useDialogFocus);
  const control = React.createRef();
  let closes = 0;
  await React.act(() => root.render(React.createElement(PaperSheet, {
    open: true, title: "Facts", onClose: () => { closes++; },
  }, React.createElement("button", { ref: control }))));
  const key = (key, shiftKey = false) => window.dispatchEvent(
    Object.assign(new Event("keydown", { cancelable: true }), { key, shiftKey }),
  );

  menu.focus();
  content.setAttribute("inert", "");
  focus.frame();
  assert.ok(document.activeElement === menu, "a pending focus frame must yield to the drawer");
  assert.ok(control.current.closest("[inert]") === content);
  assert.equal(content.children.length, 2, "the scrim and dialog share the inert boundary");
  assert.equal(key("Tab"), true);
  assert.equal(key("Tab", true), true);
  assert.ok(document.activeElement === menu);
  assert.equal(key("Escape"), true);
  assert.equal(closes, 0);

  content.removeAttribute("inert");
  assert.equal(key("Tab"), false);
  assert.ok(control.current.parentNode.contains(document.activeElement));
  assert.equal(key("Escape"), false);
  assert.equal(closes, 1);
});

test("opening an earlier sibling last puts its sheet and scrim above the other", async (t) => {
  const { document, window, root } = mountSheetRoot(t);
  const focus = loadFocus(document, window);
  const PaperSheet = loadPaperSheet(React, jsxRuntime, document, window, focus.useDialogFocus);
  const closed = [];
  const first = React.createRef(), second = React.createRef();
  function Siblings({ showFirst }) {
    return React.createElement(React.Fragment, null,
      React.createElement(PaperSheet, { open: showFirst, title: "First", onClose: () => closed.push("first") }, React.createElement("button", { ref: first })),
      React.createElement(PaperSheet, { open: true, title: "Second", onClose: () => closed.push("second") }, React.createElement("button", { ref: second })));
  }
  await React.act(() => root.render(React.createElement(Siblings, { showFirst: false })));
  await React.act(() => root.render(React.createElement(Siblings, { showFirst: true })));
  focus.frame();
  assert.ok(document.activeElement === first.current, "focus follows the top sheet even when both frames were pending");
  const firstSheet = first.current.parentNode, secondSheet = second.current.parentNode;
  const firstScrim = document.body.children[document.body.children.indexOf(firstSheet) - 1];
  const secondScrim = document.body.children[document.body.children.indexOf(secondSheet) - 1];
  assert.ok(Number(firstSheet.style.zIndex) > Number(firstScrim.style.zIndex));
  assert.ok(Number(firstScrim.style.zIndex) > Number(secondSheet.style.zIndex));
  assert.ok(Number(secondSheet.style.zIndex) > Number(secondScrim.style.zIndex));
  document.activeElement = second.current;
  await React.act(() => window.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" })));
  assert.deepEqual(closed, ["first"]);
});

function loadCustomerModule(path, modules, document, window) {
  const source = readFileSync(new URL("../src/customer/" + path, import.meta.url), "utf8");
  const exports = {};
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, window, document, setTimeout, clearTimeout, require: name => modules[name] ?? { default: {} } });
  return exports;
}

test("Save your wall closes the phone drawer and focuses sign-in before Tab", async (t) => {
  const { document, window, root } = mountSheetRoot(t);
  document.documentElement = { style: { setProperty() {} } };
  document.createTextNode = () => document.createElement("text");
  document.getElementById = id => document.body.querySelectorAll("*").find(el => el.getAttribute("id") === id);
  const focus = loadFocus(document, window);
  const PaperSheet = loadPaperSheet(React, jsxRuntime, document, window, focus.useDialogFocus);
  const empty = () => null;
  const buttons = new Map();
  function jsx(type, props, key) {
    if (type === "button") buttons.set(props["aria-label"] ?? props.children, props.onClick);
    return (Array.isArray(props.children) ? jsxRuntime.jsxs : jsxRuntime.jsx)(type, props, key);
  }
  const modules = {
    react: React, "react/jsx-runtime": { ...jsxRuntime, jsx, jsxs: jsx },
    "next/link": { default: empty },
    "next/navigation": { usePathname: () => "/wall", useRouter: empty },
    "./navState": { useDesktop: () => false, useNavOpen: () => [false] },
    "./useStaff": { useStaff: () => false },
    "./routes": { NAV_FREE: [], buildTree: () => [], chainOf: () => [], useLocation: () => ({ keys: [], stubs: [{}] }) },
    "./icons": { HandleIcon: empty },
    "@/customer/desk/icons": { SoundIcon: empty },
    "@/customer/cart/CartCorner": { CartCorner: empty },
    "@/customer/account/WallRecovery": { WallRecovery: () => React.createElement("section", { id: "wall-recovery" }) },
    "@/customer/a11y/announce": { LiveRegion: empty },
    "@/customer/studio/feedback": { play() {}, useMuted: () => [false] },
    "@/customer/studio/store": { loadWall: () => [{}] },
    "@/customer/flows/events": { flow() {} },
    "@/customer/feedback-messages/progress": { ProgressNote: empty, useProgress: () => ({}) },
    "@/customer/desk/Desk": {
      PaperSheet, Stamp: empty, TearLink: empty,
      Field: ({ id, type, autoFocus }) => React.createElement("input", { id, type, autoFocus }),
    },
    "./saving": { useSavingOff: () => false },
    "./useAccount": { useAccount: () => ({ status: "out" }) },
  };
  const load = path => loadCustomerModule(path, modules, document, window);
  modules["@/customer/account/useAccount"] = modules["./useAccount"];
  modules["./signin"] = modules["@/customer/account/signin"] = load("account/signin.ts");
  modules["@/customer/account/AccountLine"] = load("account/AccountLine.tsx");
  const { SignInSheet } = load("account/SignInSheet.tsx");
  modules["@/customer/account/AccountRoot"] = {
    AccountRoot() {
      return React.createElement(SignInSheet, { request: modules["./signin"].useSignInRequest() });
    },
  };
  const { NavFrame } = load("nav/NavFrame.tsx");
  await React.act(() => root.render(React.createElement(NavFrame)));
  await React.act(() => buttons.get("Open the menu")());
  const content = document.getElementById("content");
  assert.ok(content.contains(document.getElementById("wall-recovery")), "recovery shares the drawer’s inert content");
  assert.ok(content.hasAttribute("inert"));
  await React.act(() => buttons.get("Save your wall")());
  focus.frame();
  const email = document.getElementById("signin-email");
  assert.ok(email && content.contains(email));
  assert.ok(document.activeElement === email, "email receives initial focus");
  assert.ok(!content.hasAttribute("inert"));
  await React.act(() => window.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" })));
  assert.equal(document.activeElement?.getAttribute("aria-label"), "Open the menu");
});

test("after removing the focused cart row, Escape closes the cart before Facts", async (t) => {
  const { document, window, root } = mountSheetRoot(t);
  document.createTextNode = () => document.createElement("text");
  document.getElementById = id => document.body.querySelectorAll("*").find(el => el.getAttribute("id") === id);
  document.querySelector = () => null;
  const focus = loadFocus(document, window);
  const PaperSheet = loadPaperSheet(React, jsxRuntime, document, window, focus.useDialogFocus);
  const empty = () => null;
  let open = false, factsCloses = 0, remove;
  let items = [{ id: "line", title: "Stub", seats: [{}], unitMinor: 900 }];
  const modules = {
    react: React, "react/jsx-runtime": jsxRuntime,
    "next/navigation": { usePathname: () => "/", useRouter: empty },
    "./cartStore": {
      useMiniCartOpen: () => open, useCartItems: () => items,
      closeMiniCart() { open = false; },
    },
    "@/customer/pages/commerce": {
      cartTotals: () => ({}), billableSeats: () => 1, cartMarks: () => [],
      saveCart(next) { items = next; return true; },
    },
    "@/customer/desk/Desk": {
      Stamp: empty, SandboxStrip: empty, MarkLegend: empty,
      TearLink({ children, onClick }) {
        if (children === "Remove") remove = onClick;
        return React.createElement("button", { "aria-label": children }, children);
      },
    },
    "@/customer/flows/events": { flow: empty, major: empty, variantId: empty },
    "@/customer/studio/feedback": { play: empty, haptic: empty },
    "@/customer/studio/store": { getStub: empty },
    "@/customer/studio/types": { formatMoney: empty },
    "@/customer/pages/ui": { PaperLink: empty, LeavesMark: empty },
    "@/customer/desk/icons": { CloseIcon: empty },
    "@/customer/studio/editor/MaterialPicker": { CartLineSpec: empty },
  };
  const { MiniCart } = loadCustomerModule("cart/MiniCart.tsx", modules, document, window);
  const render = () => React.act(() => root.render(React.createElement(React.Fragment, null,
    React.createElement(MiniCart),
    React.createElement(PaperSheet, { open: true, title: "Facts", onClose: () => factsCloses++ }))));
  const key = (props = {}) => window.dispatchEvent(
    Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape", ...props }),
  );
  await render();
  focus.frame();
  open = true;
  await render();
  const button = document.body.querySelectorAll("*").find(el => el.getAttribute("aria-label") === "Remove");
  button.focus();
  await React.act(() => remove());
  assert.ok(!button.isConnected && document.activeElement === document.body);
  for (const props of [{ repeat: true }, { isComposing: true }, { key: "Tab" }]) {
    assert.equal(key(props), true);
    assert.equal(open, true);
  }
  const cancelled = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
  cancelled.preventDefault();
  window.dispatchEvent(cancelled);
  assert.equal(open, true);
  assert.equal(key(), false);
  assert.equal(open, false);
  assert.equal(factsCloses, 0);
  await render();
  assert.equal(key(), false);
  assert.equal(factsCloses, 1);
});
