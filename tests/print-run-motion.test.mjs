import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

const code = ts.transpileModule(readFileSync(new URL("../src/app/organizer/PrintRun.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

// Run the component's real hooks and event handlers with deterministic effects and timers.
function setup(reduced = false, size = 500) {
  let index = 0, tree, dirty = false, now = 0, nextId = 0, stopped = 0;
  const slots = [], timers = new Map(), listeners = new Set(), cues = [], vibrations = [], exits = [];
  const media = { matches: reduced, addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn) };
  const react = {
    useState(initial) { const i = index++; if (!slots[i]) slots[i] = { value: typeof initial === "function" ? initial() : initial }; return [slots[i].value, v => { const next = typeof v === "function" ? v(slots[i].value) : v; if (!Object.is(next, slots[i].value)) { slots[i].value = next; dirty = true; } }]; },
    useRef(initial) { const i = index++; return slots[i] ??= { current: initial }; },
    useEffect(fn, deps) { const i = index++; const old = slots[i]; if (!old || deps.some((v, j) => !Object.is(v, old.deps[j]))) slots[i] = { deps, fn, cleanup: old?.cleanup, pending: true }; },
  };
  const jsx = (type, props) => ({ type, props: props || {} });
  const exports = {};
  vm.runInNewContext(code, { exports, window: { matchMedia: () => media }, setTimeout(fn, ms) { const id = ++nextId; timers.set(id, { fn, at: now + ms }); return id; }, clearTimeout: id => timers.delete(id), require(id) {
    if (id === "react") return react;
    if (id === "react/jsx-runtime") return { jsx, jsxs: jsx };
    if (id === "@/customer/a11y/focus") return { useDialogFocus() {} };
    if (id === "@/customer/studio/feedback") return { play: cue => cues.push(cue), stopPrint: () => stopped++, haptic: value => vibrations.push(value) };
    if (id.endsWith(".css")) return { default: new Proxy({}, { get: (_, key) => key }) };
    return new Proxy({}, { get: (_, key) => String(key) });
  } });
  const props = { stubs: Array.from({ length: size }, (_, i) => ({ id: String(i) })), names: Array.from({ length: size }, (_, i) => `Guest ${i}`), orderId: "ORDER-1", problem: "order_problem", onClose: () => exits.push("close"), onClaim: () => exits.push("claim") };
  function render() {
    do {
      dirty = false; index = 0; tree = exports.PrintRun(props);
      for (const slot of slots) if (slot?.pending) { slot.pending = false; slot.cleanup?.(); slot.cleanup = slot.fn(); }
    } while (dirty);
  }
  function advance(ms) {
    const end = now + ms;
    while (true) {
      const entry = [...timers].sort((a,b) => a[1].at-b[1].at)[0];
      if (!entry || entry[1].at > end) break;
      now = entry[1].at; timers.delete(entry[0]); entry[1].fn(); render();
    }
    now = end; render();
  }
  function nodes(node = tree) { return node == null || typeof node !== "object" ? [] : [node, ...[].concat(node.props?.children ?? []).flatMap(nodes)]; }
  function text(node = tree) { return node == null || typeof node === "boolean" ? "" : typeof node !== "object" ? String(node) : [].concat(node.props?.children ?? []).map(text).join(""); }
  function button(label) { const found = nodes().find(n => text(n).includes(label) && (n.type === "PaperButton" || n.type === "TearLink")); assert.ok(found, label); return found; }
  render();
  return { render, advance, text, nodes, button, timers, cues, vibrations, exits, stopped: () => stopped, preference(value) { media.matches = value; for (const fn of listeners) fn({ matches: value }); render(); }, unmount() { for (const slot of slots) slot?.cleanup?.(); }, listeners };
}

test("large reduced-motion run completes promptly without per-guest feedback", () => {
  const env = setup(true);
  assert.match(env.text(), /Run complete/); assert.match(env.text(), /500 stubs, one for every guest/);
  assert.match(env.text(), /Sandbox order ORDER-1/); assert.match(env.text(), /no real charge/);
  assert.ok(env.nodes().some(n => n.type === "FeedbackNote" && n.props.code === "order_problem"));
  assert.equal(env.nodes().filter(n => n.type === "StubView").length, 6);
  assert.equal(env.timers.size, 0); assert.equal(env.vibrations.length, 0); assert.equal(env.cues.includes("print"), false);
  env.unmount();
});

test("switching to reduced motion settles once and never restarts when switched back", () => {
  const env = setup(); env.advance(610); assert.match(env.text(), /stub 2 of 500/);
  env.preference(true); assert.match(env.text(), /Run complete/); assert.equal(env.timers.size, 0);
  const before = env.vibrations.length; env.preference(false); env.advance(10000);
  assert.equal(env.vibrations.length, before); assert.equal(env.cues.filter(c => c === "print").length, 1);
  env.unmount(); assert.equal(env.listeners.size, 0);
});

test("animated run keeps the pile and keyboard-activated skip completes it", () => {
  const env = setup(); env.advance(610); const skip = env.button("Skip to the end");
  assert.equal(skip.props.type, "button"); skip.props.onClick(); env.render(); env.advance(510);
  assert.match(env.text(), /Run complete/); assert.equal(env.nodes().filter(n => n.type === "StubView").length, 6); assert.ok(env.stopped() > 0);
  env.unmount();
});

test("ordinary completion stops printer feedback and leaves no run timers", () => {
  const env = setup(false, 2); env.advance(2500);
  assert.match(env.text(), /Run complete/); assert.match(env.text(), /2 stubs, one for every guest/);
  assert.equal(env.timers.size, 0); assert.ok(env.stopped() > 0);
  const stopped = env.stopped(); env.unmount(); assert.ok(env.stopped() > stopped);
});

for (const first of ["Back to the organizer", "Share a claim link too"]) test(`only the first exit wins: ${first}`, () => {
  const env = setup(true); const back = env.button("Back to the organizer"), claim = env.button("Share a claim link too");
  (first.startsWith("Back") ? back : claim).props.onClick(); back.props.onClick(); claim.props.onClick(); env.render();
  assert.equal(env.cues.filter(c => c === "close").length, 1); assert.equal(env.timers.size, 1);
  env.advance(600); assert.deepEqual(env.exits, [first.startsWith("Back") ? "close" : "claim"]); env.unmount();
});

test("unmount during exit fade cancels navigation and removes preference listener", () => {
  const env = setup(true); env.button("Back to the organizer").props.onClick(); env.render(); env.unmount();
  assert.equal(env.timers.size, 0); assert.equal(env.listeners.size, 0); env.advance(1000); assert.deepEqual(env.exits, []);
});
