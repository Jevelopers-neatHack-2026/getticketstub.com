import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

// Render the real component with a small deterministic hook and animation-frame scheduler.
// The tree is inspected after each state update; browser layout is outside this harness.
function setup(hash = "", reduced = false) {
  const faq = [{ id: "group", title: "Group", items: [
    { id: "first-link", q: "First question", a: "First answer" },
    { id: "second-link", q: "Second question", a: "Second answer" },
  ] }];
  const state = [], refs = [], effects = [], frames = new Map(), listeners = new Set(), actions = [];
  let cursor = 0, refCursor = 0, frameId = 0, mounted = false, tree;
  const React = {
    useState(initial) { const n = cursor++; if (!(n in state)) state[n] = typeof initial === "function" ? initial() : initial; return [state[n], (value) => { state[n] = typeof value === "function" ? value(state[n]) : value; }]; },
    useRef(initial) { const n = refCursor++; return refs[n] ??= { current: initial }; },
    useCallback(fn) { return fn; },
    useId() { return "test-id"; },
    useEffect(fn) { if (!mounted) effects.push(fn); },
  };
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const window = { location: { hash }, matchMedia: () => ({ matches: reduced }), addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn) };
  const document = { getElementById(id) {
    const card = all(tree).find((el) => el.type === "li" && el.props.id === id && !el.props.hidden);
    if (!card) return null;
    return { scrollIntoView: (options) => actions.push(["scroll", id, options.behavior]), querySelector: () => ({ focus: () => actions.push(["focus", id]) }) };
  } };
  const context = { window, document, requestAnimationFrame: (fn) => { const id = ++frameId; frames.set(id, fn); return id; }, cancelAnimationFrame: (id) => frames.delete(id), exports: {}, require(name) {
    if (name === "react") return React;
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
    if (name === "./faq") return { FAQ_GROUPS: faq };
    if (name === "./help.module.css") return { default: {} };
    if (name === "@/customer/studio/feedback") return { play() {}, haptic() {} };
    if (name === "@/customer/pages/Legal") return { CONTACT: "help@example.test" };
    return { Rule: "rule", PageShell: "shell", default: "map" };
  } };
  const source = ts.transpileModule(readFileSync(new URL("../src/app/help/HelpClient.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  vm.runInNewContext(source, context);
  const Component = context.exports.default;
  function expand(node) {
    if (Array.isArray(node)) return node.map(expand);
    if (!node || typeof node !== "object") return node;
    if (typeof node.type === "function") return expand(node.type(node.props));
    const props = { ...node.props, children: expand(node.props.children) };
    if (props.ref) props.ref({ textContent: String(props.children ?? "") });
    return { type: node.type, props };
  }
  function render() { cursor = 0; refCursor = 0; tree = expand(Component()); }
  render(); mounted = true; const cleanups = effects.map((fn) => fn()); render();
  function all(node) { if (Array.isArray(node)) return node.flatMap(all); if (!node || typeof node !== "object") return []; return [node, ...all(node.props.children)]; }
  const nodes = () => all(tree);
  const card = (id) => nodes().find((n) => n.type === "li" && n.props.id === id);
  const button = (id) => all(card(id)).find((n) => n.type === "button");
  return { actions, frames, listeners, render, card, button,
    search(value) { nodes().find((n) => n.type === "input").props.onChange({ target: { value } }); render(); },
    query() { return nodes().find((n) => n.type === "input").props.value; },
    hash(value) { window.location.hash = value; for (const fn of listeners) fn(); render(); },
    tick() { const pending = [...frames.values()]; frames.clear(); pending.forEach((fn) => fn()); render(); },
    unmount() { cleanups.forEach((fn) => fn?.()); },
  };
}

test("encoded link reveals a filtered answer, scrolls and focuses its question", () => {
  const h = setup(); h.search("Second"); assert.equal(h.card("first-link").props.hidden, true);
  h.hash("#first%2Dlink"); assert.equal(h.query(), ""); assert.equal(h.card("first-link").props.hidden, false); assert.equal(h.button("first-link").props["aria-expanded"], true);
  h.tick(); h.tick(); assert.deepEqual(h.actions, [["scroll", "first-link", "smooth"], ["focus", "first-link"]]);
});

test("invalid and unknown hashes preserve search and expanded answers, cancelling pending work", () => {
  for (const hash of ["#%E0%A4%A", "#missing", "#"]) {
    const h = setup(); h.button("second-link").props.onClick(); h.render(); h.hash("#first-link"); h.search("Second"); h.hash(hash);
    assert.equal(h.query(), "Second"); assert.equal(h.button("second-link").props["aria-expanded"], true); h.tick(); h.tick(); assert.deepEqual(h.actions, []);
  }
});

test("only the latest rapid link scrolls and receives focus, with reduced motion", () => {
  const h = setup("", true); h.hash("#first-link"); h.tick(); h.hash("#second-link"); h.tick(); h.tick();
  assert.deepEqual(h.actions, [["scroll", "second-link", "auto"], ["focus", "second-link"]]);
});

test("unmount removes the listener and cancels either pending frame", () => {
  for (const advance of [false, true]) { const h = setup("#first-link"); if (advance) h.tick(); h.unmount(); assert.equal(h.listeners.size, 0); h.tick(); h.tick(); assert.deepEqual(h.actions, []); }
});

test("ordinary question toggling opens and closes independently", () => {
  const h = setup(); h.button("first-link").props.onClick(); h.render(); assert.equal(h.button("first-link").props["aria-expanded"], true);
  h.button("second-link").props.onClick(); h.render(); h.button("first-link").props.onClick(); h.render();
  assert.equal(h.button("first-link").props["aria-expanded"], false); assert.equal(h.button("second-link").props["aria-expanded"], true);
});
