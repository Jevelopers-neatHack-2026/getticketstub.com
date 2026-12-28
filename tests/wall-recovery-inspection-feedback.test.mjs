import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

// Execute the component with deterministic hooks, storage events and interval callbacks.
function mount(initial) {
  let state = initial, calls = [], writes = 0, reloads = 0, timer, cleanup, index = 0, values = [], effect;
  const listeners = new Map();
  const window = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
    location: { reload() { reloads++; } },
  };
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const exports = {};
  const code = ts.transpileModule(readFileSync(new URL("../src/customer/account/WallRecovery.tsx", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(code, {
    exports, window,
    setInterval(fn) { timer = fn; return 1; }, clearInterval() { timer = undefined; },
    require(name) {
      if (name === "react") return {
        useState(value) { const n = index++; if (!(n in values)) values[n] = value; return [values[n], next => { values[n] = typeof next === "function" ? next(values[n]) : next; }]; },
        useEffect(fn) { effect ??= fn; },
        useRef(value) { const n = index++; return values[n] ??= { current: value }; },
        useCallback(fn) { return fn; },
      };
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name === "@/customer/studio/store") return {
        inspectWallRecoveryState() { return state; },
        restoreInterruptedWall(snapshot, confirmed) { calls.push({ snapshot, confirmed }); writes++; return false; },
      };
      if (name === "@/customer/desk/Desk") return { TearLink: "button" };
      if (name.endsWith(".css")) return { default: {} };
      throw Error(name);
    },
  });
  function render() { index = 0; return exports.WallRecovery(); }
  render(); cleanup = effect();
  const nodes = () => {
    const all = [];
    function visit(node) { if (!node || typeof node !== "object") return; all.push(node); const children = node.props?.children; for (const child of Array.isArray(children) ? children : [children]) visit(child); }
    visit(render()); return all;
  };
  return {
    nodes, set(next) { state = next; }, event(type) { listeners.get(type)?.(); }, tick() { timer?.(); },
    unmount() { cleanup(); }, get timer() { return timer; }, get listeners() { return listeners.size; },
    get calls() { return calls; }, get writes() { return writes; }, get reloads() { return reloads; },
  };
}
const snapshot = journal => ({ journal, wall: "[]", deleted: "[]" });
const recoverable = journal => ({ status: "recoverable", snapshot: snapshot(journal) });
const text = h => JSON.stringify(h.nodes());
const button = (h, label) => h.nodes().find(n => n.type === "button" && n.props.children === label);
const checkbox = h => h.nodes().find(n => n.type === "input");

test("unknown can be checked again without writes and becomes none", () => {
  const h = mount({ status: "unknown" });
  assert.match(text(h), /could not|unable|cannot/i);
  assert.equal(checkbox(h), undefined);
  assert.equal(button(h, "Restore previous saved wall"), undefined);
  h.set({ status: "none" });
  button(h, "Check again").props.onClick();
  assert.equal(h.nodes().length, 0);
  assert.equal(h.writes, 0);
  h.unmount();
});

test("unknown to recoverable requires fresh confirmation and keeps raw bytes private", () => {
  const h = mount({ status: "unknown" });
  h.set(recoverable("private journal contents")); h.event("storage");
  assert.doesNotMatch(text(h), /private journal contents/);
  assert.equal(button(h, "Restore previous saved wall").props.disabled, true);
  checkbox(h).props.onChange({ target: { checked: true } });
  assert.equal(button(h, "Restore previous saved wall").props.disabled, false);
  button(h, "Restore previous saved wall").props.onClick();
  assert.equal(h.calls.length, 1); assert.equal(h.calls[0].confirmed, true);
  assert.equal(h.calls[0].snapshot.journal, "private journal contents");
  assert.equal(h.reloads, 0);
  h.unmount();
});

test("failure persists for an unchanged snapshot but resets with a changed journal", () => {
  const h = mount(recoverable("first"));
  checkbox(h).props.onChange({ target: { checked: true } });
  button(h, "Restore previous saved wall").props.onClick();
  assert.match(text(h), /could not restore safely/i);
  h.tick(); assert.match(text(h), /could not restore safely/i);
  h.set(recoverable("second")); h.event("storage");
  assert.doesNotMatch(text(h), /could not restore safely/i);
  assert.equal(checkbox(h).props.checked, false);
  assert.equal(button(h, "Restore previous saved wall").props.disabled, true);
  assert.equal(h.calls.length, 1);
  h.unmount();
});

test("divergence removes restore, resets confirmation and failure, and unmount clears listeners and timer", () => {
  const h = mount(recoverable("first"));
  checkbox(h).props.onChange({ target: { checked: true } });
  button(h, "Restore previous saved wall").props.onClick();
  h.set({ status: "diverged" }); h.tick();
  assert.match(text(h), /differs/i);
  assert.equal(button(h, "Restore previous saved wall"), undefined);
  h.set(recoverable("first")); h.event("focus");
  assert.equal(checkbox(h).props.checked, false);
  assert.doesNotMatch(text(h), /could not restore safely/i);
  h.unmount(); assert.equal(h.timer, undefined); assert.equal(h.listeners, 0);
});

test("dismiss clears the overlay while storage stays unreadable and inspection continues", () => {
  for (const next of [recoverable("first"), { status: "diverged" }]) {
    const h = mount({ status: "unknown" });
    button(h, "Dismiss").props.onClick();
    assert.deepEqual(h.nodes(), []);
    h.tick(); h.event("focus"); h.event("storage");
    assert.deepEqual(h.nodes(), []);
    h.set(next); h.tick();
    assert.equal(button(h, "Dismiss"), undefined);
    if (next.status === "recoverable") {
      assert.equal(button(h, "Restore previous saved wall").props.disabled, true);
    } else {
      assert.match(text(h), /differs/i);
    }
    h.set({ status: "unknown" }); h.event("storage");
    assert.ok(button(h, "Check again"));
    assert.equal(h.writes, 0);
    h.unmount();
  }
});
