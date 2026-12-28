import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

// Execute the component with local consent and DOM doubles; effects run after refs commit.
function fixture(initial = "denied") {
  const slots = [], effects = [], listeners = new Map(), announcements = [], frames = new Map();
  let cursor = 0, tree, consent = initial, dirty = false, frameId = 0, tag, card;
  class Element {
    isConnected = true;
    focus() { if (this.isConnected) document.activeElement = this; }
  }
  const document = { activeElement: new Element() };
  const opener = new Element();
  const window = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
  };
  const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const React = {
    useId: () => "title",
    useRef(value) { const i = cursor++; return slots[i] ??= { current: value }; },
    useState(value) { const i = cursor++; if (!(i in slots)) slots[i] = value; return [slots[i], v => { slots[i] = v; dirty = true; }]; },
    useSyncExternalStore() { return consent; },
    useEffect(fn, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) { const old = slots[i]; slots[i] = { deps }; effects.push(() => { old?.cleanup?.(); slots[i].cleanup = fn(); }); } },
  };
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const modules = {
    react: React, "react/jsx-runtime": { jsx, jsxs: jsx }, "next/link": { __esModule: true, default: "a" },
    "@/customer/a11y/announce": { announce: message => announcements.push(message) },
    "@/customer/desk/Desk": { PaperButton: "button" }, "@/customer/pages/useMounted": { useMounted: () => true },
    "./consent": { CONSENT_OPEN_EVENT: "open", readConsent: () => consent, subscribeConsent: () => () => {}, setConsent: value => { consent = value; dirty = true; } },
    "./consent.module.css": { __esModule: true, default: {} },
  };
  const source = ts.transpileModule(readFileSync(new URL("../src/customer/analytics/ConsentControls.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const exports = {};
  vm.runInNewContext(source, { exports, require: name => { if (!(name in modules)) throw Error(name); return modules[name]; }, document, window, HTMLElement: Element,
    requestAnimationFrame: fn => { frames.set(++frameId, fn); return frameId; }, cancelAnimationFrame: id => frames.delete(id) });
  const children = node => node && typeof node === "object" ? [node, ...[node.props?.children].flat(Infinity).flatMap(children)] : [];
  function commit() {
    cursor = 0; dirty = false; const next = exports.ConsentControls();
    const nodes = children(next), section = nodes.find(n => n.type === "section"), tagNode = nodes.find(n => n.type === "button" && n.props["aria-label"]);
    if (tag && !tagNode) { tag.isConnected = false; if (document.activeElement === tag) document.activeElement = new Element(); tag = null; }
    if (card && !section) { card.isConnected = false; if (document.activeElement === card.first) document.activeElement = new Element(); card = null; }
    if (tagNode) { tag ??= new Element(); tagNode.props.ref.current = tag; }
    if (section) { card ??= Object.assign(new Element(), { first: new Element(), querySelector() { return this.first; } }); section.props.ref.current = card; }
    tree = next;
  }
  function flushEffects() { while (effects.length) effects.shift()(); if (dirty) { commit(); flushEffects(); } }
  function render() { commit(); flushEffects(); }
  function button(label) { return children(tree).find(n => n.type === "button" && n.props.children === label); }
  function click(label) { const node = button(label); assert.ok(node, label); node.props.onClick(); render(); }
  function runFrames() { for (const [id, fn] of [...frames]) { frames.delete(id); fn(); } }
  render();
  return { document, opener, announcements, get tag() { return tag; }, get card() { return card; },
    click, runFrames, commit, flushEffects,
    closeWithoutEffects() { button("Keep it off").props.onClick(); commit(); },
    reopenWithoutEffects() { opener.focus(); listeners.get("open")(); commit(); },
    openExternal() { opener.focus(); listeners.get("open")(); render(); },
    openTag() { tag.focus(); click("Analytics"); },
    escape() { let stopped = false; children(tree).find(n => n.type === "section").props.onKeyDown({ key: "Escape", stopPropagation() { stopped = true; } }); render(); return stopped; },
    unmount() { if (tag) tag.isConnected = false; if (card) card.isConnected = false; for (const slot of slots) slot?.cleanup?.(); effects.length = 0; },
  };
}

test("first visit is passive and first decision announces without a focus handoff", () => {
  const f = fixture("unset"), initial = f.document.activeElement;
  assert.ok(f.card); assert.equal(f.document.activeElement, initial);
  assert.equal(f.escape(), false); f.click("No thanks"); f.runFrames();
  assert.equal(f.document.activeElement, initial); assert.deepEqual(f.announcements, ["Analytics is off."]);
});
for (const action of ["Escape", "Keep it off", "Allow analytics"]) test(`tag opener returns to remounted tag after ${action}`, () => {
  const f = fixture(); f.openTag(); assert.equal(f.document.activeElement, f.card.first);
  if (action === "Escape") assert.equal(f.escape(), true); else f.click(action);
  f.runFrames(); assert.equal(f.document.activeElement, f.tag);
  assert.deepEqual(f.announcements, action === "Allow analytics" ? ["Analytics is on. Thank you."] : []);
});
for (const action of ["Escape", "Keep it on", "Turn off analytics"]) test(`connected external opener regains focus after ${action}`, () => {
  const f = fixture("granted"); f.openExternal(); assert.equal(f.document.activeElement, f.card.first);
  if (action === "Escape") f.escape(); else f.click(action);
  f.runFrames(); assert.equal(f.document.activeElement, f.opener);
  assert.deepEqual(f.announcements, action === "Turn off analytics" ? ["Analytics is off."] : []);
});
test("removed external opener falls back to the new tag", () => {
  const f = fixture(); f.openExternal(); f.opener.isConnected = false; f.click("Keep it off"); f.runFrames(); assert.equal(f.document.activeElement, f.tag);
});
test("reopening before a deferred focus cannot steal focus from the card", () => {
  const f = fixture(); f.openTag(); f.closeWithoutEffects(); f.reopenWithoutEffects(); f.flushEffects(); f.runFrames(); assert.equal(f.document.activeElement, f.card.first);
});
test("unmount cancels any delayed restoration", () => {
  const f = fixture(); f.openExternal(); f.closeWithoutEffects(); f.unmount(); const elsewhere = {}; f.document.activeElement = elsewhere; f.runFrames(); assert.equal(f.document.activeElement, elsewhere);
});
