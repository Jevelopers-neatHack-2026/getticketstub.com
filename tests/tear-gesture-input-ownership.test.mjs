import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

// Execute the actual component with a deterministic hook renderer and animation clock.
const code = ts.transpileModule(readFileSync(new URL("../src/customer/studio/stub/TearGesture.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

function setup(reduced = false) {
  let index = 0, clock = 0, nextId = 0, tree;
  const cells = [], effects = [], frames = new Map(), timers = new Map(), calls = [], captures = [];
  const track = { getBoundingClientRect: () => ({ width: 100 }) };
  const react = {
    useId: () => "heading",
    useRef(initial) { const i = index++; return cells[i] ??= { current: initial }; },
    useState(initial) { const i = index++; cells[i] ??= { value: initial }; return [cells[i].value, v => { cells[i].value = typeof v === "function" ? v(cells[i].value) : v; }]; },
    useCallback(fn, deps) { const i = index++; if (!cells[i] || deps.some((v, j) => v !== cells[i].deps[j])) cells[i] = { fn, deps }; return cells[i].fn; },
    useEffect(fn, deps) { const i = index++, old = cells[i]; if (!old || deps.some((v, j) => v !== old.deps[j])) effects.push(() => { old?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; }); },
  };
  const jsx = (type, props) => ({ type, props });
  const exports = {};
  vm.runInNewContext(code, {
    exports, performance: { now: () => clock }, window: { matchMedia: () => ({ matches: reduced }) },
    requestAnimationFrame(fn) { const id = ++nextId; frames.set(id, fn); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout(fn, delay) { const id = ++nextId; timers.set(id, { fn, at: clock + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name.endsWith(".css")) return { default: {} };
      return { play() {}, haptic() {}, TearLink: "button", StubView: "stub" };
    },
  });
  function render() {
    index = 0; tree = exports.TearGesture({ stub: {}, onTorn: method => calls.push(method) });
    const visit = node => {
      if (!node || typeof node !== "object") return;
      if (node.props?.ref) node.props.ref.current = track;
      for (const child of [node.props?.children].flat()) visit(child);
    };
    visit(tree); effects.splice(0).forEach(run => run());
  }
  function find(predicate, node) {
    if (!node || typeof node !== "object") return;
    if (predicate(node)) return node;
    for (const child of [node.props?.children].flat()) { const found = child && find(predicate, child); if (found) return found; }
  }
  function event(name, values = {}) {
    const slider = find(n => n.props?.role === "slider", tree);
    const event = { preventDefault() {}, currentTarget: { setPointerCapture(id) { captures.push(id); } }, ...values };
    slider.props[name](event); render();
  }
  function auto() { find(n => n.type === "button", tree).props.onClick(); render(); }
  function tick(now) { clock = now; for (const [id, fn] of [...frames]) { frames.delete(id); fn(now); } render(); }
  function finishTimers() { for (const [id, timer] of [...timers]) { timers.delete(id); clock = timer.at; timer.fn(); } render(); }
  function cleanup() { for (const cell of cells) cell?.cleanup?.(); }
  render();
  return { auto, event, tick, finishTimers, cleanup, frames, timers, calls, captures, value: () => find(n => n.props?.role === "slider", tree).props["aria-valuenow"] };
}

test("double auto activation and unrelated or competing input keep one auto tear", () => {
  const h = setup(); h.auto(); h.auto();
  assert.equal(h.frames.size, 1);
  h.event("onKeyDown", { key: "Tab" }); h.event("onKeyDown", { key: "Enter" });
  h.event("onPointerDown", { pointerId: 1, clientX: 0 });
  assert.deepEqual(h.captures, []); assert.equal(h.frames.size, 1);
  h.tick(900); assert.equal(h.frames.size, 0); h.finishTimers();
  assert.deepEqual(h.calls, ["auto"]); h.cleanup(); assert.equal(h.timers.size, 0);
});

test("Tab during an automatic tear does not change its completion method", () => {
  const h = setup(); h.auto(); h.tick(400); h.event("onKeyDown", { key: "Tab" });
  assert.equal(h.frames.size, 1); h.tick(900); h.finishTimers();
  assert.deepEqual(h.calls, ["auto"]); h.cleanup(); assert.equal(h.frames.size + h.timers.size, 0);
});

test("the first pointer owns the drag and cancellation releases ownership", () => {
  const h = setup(); h.event("onPointerDown", { pointerId: 1, clientX: 0 });
  h.event("onPointerDown", { pointerId: 2, clientX: 0 }); h.auto();
  h.event("onKeyDown", { key: "Enter" }); h.event("onPointerMove", { pointerId: 2, clientX: 100 });
  assert.deepEqual(h.captures, [1]); assert.equal(h.value(), 0); assert.equal(h.frames.size, 0);
  h.event("onPointerMove", { pointerId: 1, clientX: 30 }); assert.ok(h.value() > 0);
  h.event("onPointerCancel", { pointerId: 1 }); assert.equal(h.value(), 0);
  h.event("onPointerDown", { pointerId: 2, clientX: 0 }); h.event("onPointerMove", { pointerId: 2, clientX: 100 });
  h.finishTimers(); assert.deepEqual(h.calls, ["drag"]); h.cleanup(); assert.equal(h.frames.size + h.timers.size, 0);
});

test("lost capture resets a partial drag and permits keyboard completion", () => {
  const h = setup(); h.event("onPointerDown", { pointerId: 1, clientX: 0 }); h.event("onPointerMove", { pointerId: 1, clientX: 30 });
  h.event("onLostPointerCapture", { pointerId: 1 }); assert.equal(h.value(), 0);
  h.event("onKeyDown", { key: "Enter" }); h.finishTimers(); assert.deepEqual(h.calls, ["keyboard"]); h.cleanup();
  assert.equal(h.frames.size + h.timers.size, 0);
});

test("keyboard steps and direct completion retain their method", () => {
  const h = setup(); h.event("onKeyDown", { key: "ArrowRight" }); assert.equal(h.value(), 8);
  h.event("onKeyDown", { key: "ArrowLeft" }); assert.equal(h.value(), 0);
  for (let i = 0; i < 8; i++) h.event("onKeyDown", { key: "ArrowUp" });
  h.finishTimers(); assert.deepEqual(h.calls, ["keyboard"]); h.cleanup(); assert.equal(h.frames.size + h.timers.size, 0);
});

test("reduced motion completes auto without frames", () => {
  const h = setup(true); h.auto(); h.auto(); assert.equal(h.frames.size, 0); assert.equal(h.timers.size, 1);
  h.finishTimers(); assert.deepEqual(h.calls, ["auto"]); h.cleanup(); assert.equal(h.timers.size, 0);
});

test("unmount cancels the automatic frame and delayed completion", () => {
  const h = setup(); h.auto(); h.cleanup(); assert.equal(h.frames.size + h.timers.size, 0); assert.deepEqual(h.calls, []);
  const finished = setup(); finished.auto(); finished.tick(900); assert.equal(finished.timers.size, 1);
  finished.cleanup(); assert.equal(finished.frames.size + finished.timers.size, 0); assert.deepEqual(finished.calls, []);
});
