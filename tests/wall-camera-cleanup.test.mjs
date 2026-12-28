import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source = ts.transpileModule(readFileSync(new URL("../src/app/wall/useBoardCamera.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function board(grabStubs) {
  const effects = [];
  const react = {
    useRef: (current) => ({ current }),
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useEffect: (fn) => effects.push(fn),
  };
  class Target {
    listeners = new Map();
    addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) || []), fn]); }
    removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) || []).filter((item) => item !== fn)); }
    send(type, props = {}) {
      const e = { type, target: this, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...props };
      for (const fn of this.listeners.get(type) || []) fn(e);
      return e;
    }
  }
  const win = new Target();
  win.matchMedia = () => ({ matches: true });
  win.clearTimeout = () => {};
  win.setTimeout = () => 1;
  const area = new Target();
  area.dataset = {};
  area.style = {};
  area.clientWidth = 800;
  area.clientHeight = 600;
  area.getBoundingClientRect = () => ({ left: 0, top: 0 });
  area.closest = () => null;
  area.contains = () => false;
  const captures = new Set();
  area.setPointerCapture = (id) => captures.add(id);
  area.releasePointerCapture = (id) => { captures.delete(id); area.send("lostpointercapture", { pointerId: id }); };
  area.hasPointerCapture = (id) => captures.has(id);
  const world = { style: {} };
  area.querySelector = () => world;
  const link = { closest: (selector) => selector === "[data-stub-area]" ? link : null };
  const rafs = [];
  const body = { closest: () => null };
  const sandbox = { exports: {}, require: () => react, window: win, document: { body }, navigator: { platform: "" }, performance,
    requestAnimationFrame: (fn) => (rafs.push(fn), rafs.length), cancelAnimationFrame() {} };
  vm.runInNewContext(source, sandbox);
  let cancels = 0;
  const camera = sandbox.exports.useBoardCamera({ areaRef: { current: area }, grabStubs, onCancelGesture: () => cancels++ });
  const cleanups = effects.map((fn) => fn()).filter(Boolean);
  const pointer = (type, id, x, y, pointerType = "touch", target = area) => area.send(type, { pointerId: id, pointerType, button: 0, clientX: x, clientY: y, target });
  const paint = () => { while (rafs.length) rafs.shift()(100); return world.style.transform; };
  return { area, win, body, link, captures, camera, pointer, paint, cancels: () => cancels, cleanup: () => cleanups.reverse().forEach((fn) => fn()) };
}

test("Space-drag pans over a personal stub after focus returns without pointer re-entry", () => {
  const b = board(false);
  b.area.send("pointerenter");
  b.win.send("keydown", { code: "Space", target: b.body });
  b.win.send("blur");
  assert.equal(b.area.dataset.space, undefined);
  b.win.send("focus");
  assert.equal(b.win.send("keydown", { code: "Space", target: b.body }).defaultPrevented, true);
  assert.equal(b.area.dataset.space, "true");
  b.pointer("pointerdown", 1, 0, 0, "mouse", b.link);
  assert.equal(b.camera.panning.current, true);
  const before = b.paint();
  b.pointer("pointermove", 1, 12, 0, "mouse");
  assert.notEqual(b.paint(), before);
  b.pointer("pointerup", 1, 12, 0, "mouse");
  b.win.send("keyup", { code: "Space", target: b.body });
  b.area.send("pointerleave");
  assert.equal(b.win.send("keydown", { code: "Space", target: b.body }).defaultPrevented, undefined);
  b.cleanup();
});

test("losing personal stub capture before an outside lift leaves the next touch free to pan", () => {
  const b = board(false);
  b.pointer("pointerdown", 1, 0, 0, "touch", b.link);
  assert.equal(b.area.hasPointerCapture(1), false);
  b.pointer("lostpointercapture", 1, 0, 0, "touch", b.link);
  // The first finger lifts outside the board, so no pointerup reaches it.
  b.pointer("pointerdown", 2, 20, 0);
  assert.equal(b.cancels(), 0);
  assert.equal(b.area.hasPointerCapture(2), true);
  const before = b.paint();
  b.pointer("pointermove", 2, 30, 0);
  assert.notEqual(b.paint(), before);
  b.pointer("pointerup", 2, 30, 0);
  assert.equal(b.camera.panning.current, false);
  b.cleanup();
});

for (const grab of [false, true]) {
  for (const reason of ["blur", "pointercancel"]) {
    test(`${reason} releases the second finger's implicit board capture (grabStubs=${grab})`, () => {
      const b = board(grab);
      b.pointer("pointerdown", 1, 0, 0);
      b.captures.add(2);
      b.pointer("pointerdown", 2, 20, 0);
      assert.equal(b.captures.size, 2);
      if (reason === "blur") b.win.send("blur");
      else b.pointer("pointercancel", 1, 0, 0);
      assert.equal(b.captures.size, 0);
      assert.equal(b.camera.panning.current, false);
      b.cleanup();
    });
  }

  test(`implicit capture loss interrupts a pinch and allows a fresh gesture (grabStubs=${grab})`, () => {
    const b = board(grab);
    b.pointer("pointerdown", 1, 0, 0);
    b.pointer("pointerdown", 2, 20, 0);
    // The browser implicitly captures the second touch on the board.
    b.captures.add(2);
    b.pointer("pointermove", 2, 30, 0);
    const before = b.paint();
    // A bubbling transfer event must not interrupt while the board has capture.
    b.pointer("lostpointercapture", 2, 30, 0);
    assert.equal(b.camera.panning.current, true);
    b.captures.delete(2);
    b.pointer("lostpointercapture", 2, 30, 0);
    assert.equal(b.camera.panning.current, false);
    assert.equal(b.area.dataset.panning, undefined);
    assert.equal(b.captures.size, 0);
    b.pointer("pointermove", 1, 10, 0);
    b.pointer("pointerup", 1, 10, 0);
    assert.equal(b.paint(), before);
    assert.equal(b.area.send("click", { detail: 0, target: b.link }).defaultPrevented, undefined);
    b.pointer("pointerdown", 3, 0, 0);
    b.pointer("pointermove", 3, 10, 0);
    assert.notEqual(b.paint(), before);
    b.pointer("pointerup", 3, 10, 0);
    b.cleanup();
  });

  test(`loss after a pinch pointer is released preserves handoff (grabStubs=${grab})`, () => {
    const b = board(grab);
    b.pointer("pointerdown", 1, 0, 0);
    b.pointer("pointerdown", 2, 20, 0);
    b.pointer("pointerup", 2, 20, 0);
    b.pointer("lostpointercapture", 2, 20, 0);
    assert.equal(b.camera.panning.current, true);
    const before = b.paint();
    b.pointer("pointermove", 1, 10, 0);
    assert.notEqual(b.paint(), before);
    b.pointer("pointerup", 1, 10, 0);
    assert.equal(b.area.send("click", { detail: 1 }).defaultPrevented, true);
    b.cleanup();
  });

  test(`blur resets mouse pan and permits a clean pan (grabStubs=${grab})`, () => {
    const b = board(grab);
    b.area.send("pointerenter");
    b.win.send("keydown", { code: "Space", target: b.area });
    b.pointer("pointerdown", 1, 0, 0, "mouse");
    b.pointer("pointermove", 1, 15, 0, "mouse");
    const before = b.paint();
    b.win.send("blur");
    assert.equal(b.camera.panning.current, false);
    assert.equal(b.area.dataset.panning, undefined);
    assert.equal(b.area.dataset.space, undefined);
    assert.equal(b.captures.size, 0);
    b.pointer("pointermove", 1, 30, 0, "mouse");
    assert.equal(b.paint(), before);
    assert.equal(b.area.send("click", { detail: 0, target: b.link }).defaultPrevented, undefined);
    b.pointer("pointerdown", 2, 0, 0, "mouse");
    b.pointer("pointermove", 2, 8, 0, "mouse");
    b.pointer("pointerup", 2, 8, 0, "mouse");
    assert.notEqual(b.paint(), before);
    assert.equal(b.area.send("click", { detail: 1 }).defaultPrevented, true);
    b.cleanup();
  });

  test(`cancelled pinch and lost capture clear stale input (grabStubs=${grab})`, () => {
    const b = board(grab);
    b.pointer("pointerdown", 1, 0, 0);
    b.pointer("pointerdown", 2, 20, 0);
    b.pointer("pointermove", 2, 30, 0);
    const before = b.paint();
    assert.equal(b.cancels(), 1);
    b.pointer("pointercancel", 2, 30, 0);
    assert.equal(b.camera.panning.current, false);
    assert.equal(b.captures.size, 0);
    b.pointer("pointermove", 1, 10, 0);
    assert.equal(b.paint(), before);
    assert.equal(b.area.send("click", { detail: 0, target: b.link }).defaultPrevented, undefined);
    b.pointer("pointerdown", 3, 0, 0);
    b.pointer("pointermove", 3, 6, 0);
    assert.notEqual(b.paint(), before);
    assert.equal(b.cancels(), 1);
    b.captures.delete(3);
    b.area.send("lostpointercapture", { pointerId: 3 });
    assert.equal(b.camera.panning.current, false);
    const lost = b.paint();
    b.pointer("pointermove", 3, 20, 0);
    assert.equal(b.paint(), lost);
    b.cleanup();
  });

  test(`pinch handoff survives capture transfer from a stub (grabStubs=${grab})`, () => {
    const b = board(grab);
    b.pointer("pointerdown", 1, 0, 0);
    b.pointer("pointerdown", 2, 20, 0, "touch", b.link);
    b.pointer("pointermove", 2, 30, 0, "touch", b.link);
    assert.equal(b.area.hasPointerCapture(2), false);
    b.pointer("pointerup", 1, 0, 0);
    assert.equal(b.area.hasPointerCapture(2), true);
    const before = b.paint();
    b.pointer("lostpointercapture", 2, 30, 0, "touch", b.link);
    b.pointer("pointermove", 2, 40, 0);
    assert.notEqual(b.paint(), before);
    b.pointer("pointerup", 2, 40, 0);
    assert.equal(b.area.send("click", { detail: 1, target: b.link }).defaultPrevented, true);
    b.cleanup();
  });

  test(`normal pinch hands off to one finger and suppresses the click (grabStubs=${grab})`, () => {
    const b = board(grab);
    b.pointer("pointerdown", 1, 0, 0);
    b.pointer("pointerdown", 2, 20, 0);
    b.pointer("pointermove", 2, 30, 0);
    b.pointer("pointerup", 1, 0, 0);
    const before = b.paint();
    assert.equal(b.camera.panning.current, true);
    b.pointer("pointermove", 2, 40, 0);
    assert.notEqual(b.paint(), before);
    b.pointer("pointerup", 2, 40, 0);
    assert.equal(b.camera.panning.current, false);
    assert.equal(b.area.send("click", { detail: 1 }).defaultPrevented, true);
    b.cleanup();
  });
}
