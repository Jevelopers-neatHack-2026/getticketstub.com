import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source = ts.transpileModule(readFileSync(new URL("../src/app/wall/useBoardCamera.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function board(grabStubs, gesture) {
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
  // Capture belongs to one element at a time, including during a pinch transfer.
  const captures = new Map();
  function captureTarget(el) {
    el.setPointerCapture = (id) => captures.set(id, el);
    el.hasPointerCapture = (id) => captures.get(id) === el;
    el.releasePointerCapture = (id) => {
      if (!el.hasPointerCapture(id)) return;
      captures.delete(id);
      area.send("lostpointercapture", { pointerId: id, target: el });
    };
    return el;
  }
  captureTarget(area);
  const world = { style: {} };
  area.querySelector = () => world;
  const link = { closest: (selector) => selector === "[data-stub-area]" ? link : null };
  const rafs = [];
  const body = { closest: () => null };
  const doc = Object.assign(new Target(), { body });
  const sandbox = { exports: {}, require: () => react, window: win, document: doc, navigator: { platform: "" }, performance,
    requestAnimationFrame: (fn) => (rafs.push(fn), rafs.length), cancelAnimationFrame() {} };
  vm.runInNewContext(source, sandbox);
  let cancels = 0;
  const camera = sandbox.exports.useBoardCamera({
    areaRef: { current: area }, grabStubs, stubDragRef: gesture?.drag,
    onCancelGesture: (interrupted) => { if (!interrupted) cancels++; return gesture?.cancelDrag(interrupted); },
  });
  if (gesture) gesture.canvasApi.current.panning = camera.panning;
  const cleanups = effects.map((fn) => fn()).filter(Boolean);
  const pointer = (type, id, x, y, pointerType = "touch", target = area) => area.send(type, { pointerId: id, pointerType, button: 0, clientX: x, clientY: y, target });
  const paint = () => { while (rafs.length) rafs.shift()(100); return world.style.transform; };
  return { area, win, doc, body, link, captures, captureTarget, camera, pointer, paint, cancels: () => cancels, cleanup: () => cleanups.reverse().forEach((fn) => fn()) };
}


// Exercise the actual personal stub handlers alongside the camera's native listeners.
function personalGestures(overrides = {}) {
  const text = readFileSync(new URL("../src/app/wall/WallClient.tsx", import.meta.url), "utf8");
  const file = ts.createSourceFile("WallClient.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let component, stubCancel;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "WallClient") component = node;
    if (ts.isJsxAttribute(node) && node.name.getText(file) === "onPointerCancel" && node.parent.properties.some(
      (attr) => attr.name?.getText(file) === "data-stub-id",
    )) stubCancel = node.initializer.expression;
    ts.forEachChild(node, visit);
  }
  visit(file);
  const statements = component.body.statements;
  const cancel = statements.find((node) => ts.isVariableStatement(node) && node.declarationList.declarations.some((d) => d.name.getText(file) === "cancelDrag"));
  const handlers = statements.filter((node) => ts.isFunctionDeclaration(node) && ["stubDown", "stubMove", "stubUp", "stubKey", "clearDragPreview"].includes(node.name?.text));
  const snippet = `function make() { ${cancel.getText(file)} ${handlers.map((n) => n.getText(file)).join("\n")} return { cancelDrag, stubDown, stubMove, stubUp, stubKey, stubCancel: ${stubCancel.getText(file)} }; }`;
  const compiled = ts.transpileModule(snippet, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const drag = { current: null };
  const context = { drag, canvasApi: { current: { panning: { current: false }, scale: () => 1 } }, useCallback: (fn) => fn, play() {}, haptic() {}, setMoveFailures() {}, ...overrides };
  vm.runInNewContext(compiled, context);
  return { ...context.make(), drag, canvasApi: context.canvasApi };
}

function makeStub(b, x = 0, y = 0) {
  const values = { "--x": x + "px", "--y": y + "px" };
  const li = { dataset: {}, style: {
    setProperty(key, value) { values[key] = value; },
    removeProperty(key) { delete values[key]; },
  } };
  const el = b.captureTarget({
    closest: (selector) => selector === "[data-stub-area]" ? li : null,
  });
  return { li, el, values, get x() { return values["--drag-x"] ?? values["--x"]; } };
}
const event = (stub, id, x) => ({ currentTarget: stub.el, pointerId: id, clientX: x, clientY: 0, button: 0 });

test("reframing moves and scales about the focused point in one paint", () => {
  const b = board(false);
  b.camera.reframe(160, 90, 160, 95, 0.4);
  assert.equal(b.camera.scale(), 0.4);
  assert.equal(b.paint(), "translate(96px, 59px) scale(0.4)");
  b.camera.reframe(160, 95, 120, 85, 1);
  assert.equal(b.paint(), "translate(56px, 49px) scale(0.4)");
  b.cleanup();
});

test("lifting a rejected pen lets the mouse finish its drop and clear the preview", () => {
  let saved;
  const gesture = personalGestures({
    suppressClick: { current: false }, window: { setTimeout() {} },
    freshAngle: () => 1, flow() {}, setStubs() {},
    upsertStub(next) { saved = next; return true; },
  });
  const b = board(false, gesture);
  const stub = makeStub(b);
  const initial = { id: "first" };
  b.pointer("pointerdown", 1, 0, 0, "mouse", stub.el);
  gesture.stubDown(event(stub, 1, 0), initial);
  b.area.setPointerCapture(2);
  b.pointer("pointerdown", 2, 30, 0, "pen");
  b.pointer("pointerup", 2, 30, 0, "pen");
  assert.equal(b.area.hasPointerCapture(2), false);
  assert.equal(stub.el.hasPointerCapture(1), true);
  gesture.stubMove(event(stub, 1, 12.4));
  b.pointer("pointerup", 1, 12.4, 0, "mouse", stub.el);
  gesture.stubUp(event(stub, 1, 12.4), initial);
  assert.equal(saved.wallX, 12);
  assert.equal(stub.values["--drag-x"], undefined);
  assert.equal(stub.values["--drag-y"], undefined);
  assert.equal(b.captures.size, 0);
  b.cleanup();
});

for (const moved of [false, true]) {
  test(`blur keeps the arrow-key position during a held press (moved=${moved})`, () => {
    const initial = { id: "first", wallX: 10, wallY: 20 };
    let saved;
    const gesture = personalGestures({
      keyMove: { current: null }, setTimeout() {}, announce() {},
      upsertStub(next) { saved = next; return true; },
      setStubs(update) {
        const [next] = update([initial]);
        stub.values["--x"] = next.wallX + "px";
        stub.values["--y"] = next.wallY + "px";
      },
    });
    const b = board(false, gesture);
    const stub = makeStub(b, 10, 20);
    b.pointer("pointerdown", 1, 0, 0, "mouse", stub.el);
    gesture.stubDown(event(stub, 1, 0), initial);
    gesture.stubKey({ key: "ArrowRight", preventDefault() {} }, initial);
    assert.equal(saved.wallX, 22);
    if (moved) gesture.stubMove({ ...event(stub, 1, 30), clientY: 15 });
    b.win.send("blur");
    assert.equal(stub.x, "22px");
    assert.equal(stub.values["--drag-y"] ?? stub.values["--y"], "20px");
    assert.equal(b.captures.size, 0);
    b.cleanup();
  });
}

for (const reason of ["blur", "pointercancel", "lostpointercapture"]) {
  test(`${reason} of a mouse stub drag releases a held pen on the cork`, () => {
    const gesture = personalGestures();
    const b = board(false, gesture);
    const stub = makeStub(b);
    b.pointer("pointerdown", 1, 0, 0, "mouse", stub.el);
    gesture.stubDown(event(stub, 1, 0), { id: "first" });
    gesture.stubMove(event(stub, 1, 10));
    b.area.setPointerCapture(2);
    b.pointer("pointerdown", 2, 30, 0, "pen");
    assert.equal(stub.el.hasPointerCapture(1), true);
    if (reason === "blur") b.win.send("blur");
    else if (reason === "lostpointercapture") stub.el.releasePointerCapture(1);
    else b.pointer(reason, 1, 10, 0, "mouse", stub.el);
    assert.equal(b.captures.size, 0);
    b.cleanup();
  });
}

for (const grab of [false, true]) {
  for (const reason of ["blur", "pointercancel", "lostpointercapture"]) {
    test(`${reason} during a mouse pan releases a touch on a stub child (grabStubs=${grab})`, () => {
      const gesture = grab ? undefined : personalGestures();
      const b = board(grab, gesture);
      const stub = makeStub(b);
      const child = b.captureTarget({ closest: stub.el.closest });
      b.pointer("pointerdown", 1, 0, 0, "mouse");
      child.setPointerCapture(2);
      b.pointer("pointerdown", 2, 30, 0, "touch", child);
      gesture?.stubDown(event(stub, 2, 30), { id: "second" });
      b.pointer("pointermove", 2, 35, 0, "touch", child);
      assert.equal(b.area.hasPointerCapture(1), true);
      if (reason === "blur") b.win.send("blur");
      else if (reason === "lostpointercapture") b.area.releasePointerCapture(1);
      else b.pointer("pointercancel", 1, 0, 0, "mouse");
      assert.equal(b.captures.size, 0);
      assert.equal(b.camera.panning.current, false);
      b.cleanup();
    });
  }
}

for (const reason of ["pointercancel", "lostpointercapture"]) {
  for (const pointerType of ["touch", "pen"]) {
    test(`${reason} on empty cork preserves a mouse stub drag (${pointerType})`, () => {
      const gesture = personalGestures();
      const b = board(false, gesture);
      const stub = makeStub(b);
      b.pointer("pointerdown", 1, 0, 0, "mouse", stub.el);
      gesture.stubDown(event(stub, 1, 0), { id: "first" });
      gesture.stubMove(event(stub, 1, 10));
      // Direct input can have implicit capture on the cork before the listener runs.
      b.area.setPointerCapture(2);
      b.pointer("pointerdown", 2, 30, 0, pointerType);
      b.pointer("pointermove", 2, 40, 0, pointerType);
      if (reason === "lostpointercapture") b.area.releasePointerCapture(2);
      else b.pointer(reason, 2, 40, 0, pointerType);
      assert.equal(b.area.hasPointerCapture(2), false);
      assert.equal(b.camera.panning.current, false);
      assert.equal(stub.el.hasPointerCapture(1), true);
      assert.equal(stub.x, "10px");
      gesture.stubMove(event(stub, 1, 20));
      assert.equal(stub.x, "20px");
      assert.equal(b.cancels(), 0);
      b.cleanup();
    });
  }

  for (const action of ["personal pan", "public pan", "stub drag"]) {
    test(`${reason} for a rejected touch preserves the mouse ${action}`, () => {
      const gesture = action === "public pan" ? undefined : personalGestures();
      const b = board(!gesture, gesture);
      const first = makeStub(b);
      const second = makeStub(b);
      const dragging = action === "stub drag";
      const owner = dragging ? first.el : b.area;
      b.pointer("pointerdown", 1, 0, 0, "mouse", owner);
      if (dragging) {
        gesture.stubDown(event(first, 1, 0), { id: "first" });
        gesture.stubMove(event(first, 1, 10));
      }
      second.el.setPointerCapture(2);
      b.pointer("pointerdown", 2, 30, 0, "touch", second.el);
      gesture?.stubDown(event(second, 2, 30), { id: "second" });
      if (reason === "lostpointercapture") second.el.releasePointerCapture(2);
      else {
        b.pointer(reason, 2, 30, 0, "touch", second.el);
        gesture?.stubCancel(event(second, 2, 30));
      }
      assert.equal(second.el.hasPointerCapture(2), false);
      assert.equal(owner.hasPointerCapture(1), true);
      if (dragging) {
        assert.equal(first.x, "10px");
        gesture.stubMove(event(first, 1, 20));
        assert.equal(first.x, "20px");
      } else {
        assert.equal(b.camera.panning.current, true);
        const before = b.paint();
        b.pointer("pointermove", 1, 20, 0, "mouse");
        assert.notEqual(b.paint(), before);
      }
      // A fresh touch must not pair with the discarded one.
      b.pointer("pointerdown", 3, 50, 0, "touch", second.el);
      assert.equal(b.cancels(), 0);
      b.cleanup();
    });
  }

  test(`${reason} for a third finger preserves the two fingers controlling zoom`, () => {
    const b = board(true);
    b.pointer("pointerdown", 1, 0, 0);
    b.pointer("pointerdown", 2, 30, 0);
    b.pointer("pointerdown", 3, 60, 0);
    if (reason === "lostpointercapture") b.area.releasePointerCapture(3);
    else b.pointer(reason, 3, 60, 0);
    assert.equal(b.area.hasPointerCapture(3), false);
    const scale = b.camera.scale();
    b.pointer("pointermove", 2, 60, 0);
    assert.equal(b.camera.scale(), scale * 2);
    b.cleanup();
  });

  test(`${reason} for an ignored pen on a personal stub leaves the pinch zooming`, () => {
    const gesture = personalGestures();
    const b = board(false, gesture);
    const stub = makeStub(b);
    b.pointer("pointerdown", 1, 0, 0);
    b.pointer("pointerdown", 2, 30, 0);
    b.pointer("pointerdown", 3, 60, 0, "pen", stub.el);
    gesture.stubDown(event(stub, 3, 60), { id: "ignored" });
    assert.equal(gesture.drag.current, null);
    b.pointer(reason, 3, 60, 0, "pen", stub.el);
    if (reason === "pointercancel") gesture.stubCancel(event(stub, 3, 60));
    assert.equal(b.area.hasPointerCapture(1), true);
    assert.equal(b.area.hasPointerCapture(2), true);
    const scale = b.camera.scale();
    b.pointer("pointermove", 2, 60, 0);
    assert.equal(b.camera.scale(), scale * 2);
    b.cleanup();
  });

  test(`${reason} for a second stub press preserves the accepted mouse drag`, () => {
    const gesture = personalGestures();
    const b = board(false, gesture);
    const first = makeStub(b);
    const second = makeStub(b);
    b.pointer("pointerdown", 1, 0, 0, "mouse", first.el);
    gesture.stubDown(event(first, 1, 0), { id: "first" });
    b.pointer("pointerdown", 2, 30, 0, "pen", second.el);
    gesture.stubDown(event(second, 2, 30), { id: "second" });
    b.pointer(reason, 2, 30, 0, "pen", second.el);
    if (reason === "pointercancel") gesture.stubCancel(event(second, 2, 30));
    assert.equal(first.el.hasPointerCapture(1), true);
    gesture.stubMove(event(first, 1, 20));
    assert.equal(first.x, "20px");
    b.cleanup();
  });
}

for (const reason of ["blur", "pointercancel"]) {
  test(`${reason} releases a personal stub button's capture after pinch takeover`, () => {
    const gesture = personalGestures();
    const b = board(false, gesture);
    const stub = makeStub(b);
    b.pointer("pointerdown", 1, 0, 0, "touch", stub.el);
    gesture.stubDown(event(stub, 1, 0), { id: "first" });
    gesture.stubMove(event(stub, 1, 12));
    assert.equal(stub.el.hasPointerCapture(1), true);
    b.pointer("pointerdown", 2, 30, 0);
    assert.equal(stub.li.dataset.drag, undefined);
    if (reason === "blur") b.win.send("blur");
    else b.pointer("pointercancel", 2, 30, 0);
    assert.equal(b.captures.size, 0);
    b.cleanup();
  });

  test(`${reason} releases implicit capture on a public stub child`, () => {
    const b = board(true);
    b.pointer("pointerdown", 1, 0, 0);
    const child = b.captureTarget({ closest: b.link.closest });
    child.setPointerCapture(2);
    b.pointer("pointerdown", 2, 30, 0, "touch", child);
    if (reason === "blur") b.win.send("blur");
    else b.pointer("pointercancel", 1, 0, 0);
    assert.equal(b.captures.size, 0);
    b.cleanup();
  });
}

test("a late stub cancellation leaves a new drag captured and moving", () => {
  const gesture = personalGestures();
  const b = board(false, gesture);
  const old = makeStub(b);
  b.pointer("pointerdown", 1, 0, 0, "touch", old.el);
  gesture.stubDown(event(old, 1, 0), { id: "old" });
  b.pointer("pointerdown", 2, 30, 0);
  b.win.send("blur");
  const fresh = makeStub(b, 10);
  b.pointer("pointerdown", 3, 0, 0, "touch", fresh.el);
  gesture.stubDown(event(fresh, 3, 0), { id: "fresh", wallX: 10 });
  gesture.stubMove(event(fresh, 3, 12));
  b.pointer("pointercancel", 1, 0, 0, "touch", old.el);
  gesture.stubCancel(event(old, 1, 0));
  assert.equal(fresh.el.hasPointerCapture(3), true);
  gesture.stubMove(event(fresh, 3, 20));
  assert.equal(fresh.x, "30px");
  gesture.stubCancel(event(fresh, 3, 20));
  assert.equal(fresh.x, "10px");
  assert.equal(b.captures.size, 0);
  b.cleanup();
});

for (const [reason, pointerType] of [["lostpointercapture", "touch"], ["blur", "touch"], ["pointercancel", "touch"], ["lostpointercapture", "mouse"], ["pointercancel", "mouse"]]) {
  test(`personal ${pointerType} stub drag recovers after ${reason}`, () => {
    const gesture = personalGestures();
    const b = board(false, gesture);
    const first = makeStub(b, 10, 20);
    b.pointer("pointerdown", 1, 0, 0, pointerType, first.el);
    gesture.stubDown(event(first, 1, 0), { id: "first", wallX: 10, wallY: 20 });
    gesture.stubMove(event(first, 1, 15));
    assert.equal(first.x, "25px");
    assert.equal(first.li.dataset.drag, "true");
    if (reason === "blur") b.win.send("blur");
    else {
      if (reason === "lostpointercapture") b.captures.delete(1);
      b.pointer(reason, 1, 15, 0, pointerType, first.el);
    }
    assert.equal(first.x, "10px");
    assert.equal(first.values["--y"], "20px");
    assert.equal(first.li.dataset.drag, undefined);
    assert.equal(b.captures.size, 0);
    const second = makeStub(b);
    b.pointer("pointerdown", 2, 0, 0, "touch", second.el);
    gesture.stubDown(event(second, 2, 0), { id: "second", wallX: 30, wallY: 40 });
    gesture.stubMove(event(second, 2, 12));
    assert.equal(second.x, "42px");
    assert.equal(second.li.dataset.drag, "true");
    b.cleanup();
  });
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
  test(`capture loss releases a third finger on a stub (grabStubs=${grab})`, () => {
    const b = board(grab);
    b.pointer("pointerdown", 1, 0, 0);
    b.pointer("pointerdown", 2, 20, 0);
    const stub = b.captureTarget(b.link);
    stub.setPointerCapture(3);
    b.pointer("pointerdown", 3, 40, 0, "touch", stub);
    b.area.releasePointerCapture(1);
    assert.equal(b.camera.panning.current, false);
    assert.equal(b.captures.size, 0);
    b.cleanup();
  });

  for (const reason of ["blur", "pointercancel"]) {
    test(`${reason} releases the second finger's implicit board capture (grabStubs=${grab})`, () => {
      const b = board(grab);
      b.pointer("pointerdown", 1, 0, 0);
      b.area.setPointerCapture(2);
      b.pointer("pointerdown", 2, 20, 0);
      assert.equal(b.captures.size, 2);
      if (reason === "blur") b.win.send("blur");
      else b.pointer("pointercancel", 1, 0, 0);
      assert.equal(b.captures.size, 0);
      assert.equal(b.camera.panning.current, false);
      b.cleanup();
    });
  }

  test(`capture loss interrupts a pinch and allows a fresh gesture (grabStubs=${grab})`, () => {
    const b = board(grab);
    b.pointer("pointerdown", 1, 0, 0);
    b.pointer("pointerdown", 2, 20, 0);
    assert.equal(b.area.hasPointerCapture(2), true);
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
    assert.equal(b.area.hasPointerCapture(2), true);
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

test("document capture loss after removing a stub frees the remaining stub", () => {
  const gesture = personalGestures();
  const b = board(false, gesture);
  const removed = makeStub(b);
  const remaining = makeStub(b);
  b.pointer("pointerdown", 1, 0, 0, "touch", removed.el);
  gesture.stubDown(event(removed, 1, 0), { id: "removed" });
  assert.equal(b.captures.get(1), removed.el);
  // Removing the button drops capture. Only the document sees the loss.
  b.captures.delete(1);
  b.doc.send("lostpointercapture", { pointerId: 1 });
  b.pointer("pointerdown", 2, 0, 0, "touch", remaining.el);
  gesture.stubDown(event(remaining, 2, 0), { id: "remaining" });
  b.doc.send("lostpointercapture", { pointerId: 9 });
  gesture.stubMove(event(remaining, 2, 12));
  assert.equal(remaining.x, "12px");
  assert.equal(b.cancels(), 0);
  b.cleanup();
  assert.equal(b.doc.listeners.get("lostpointercapture")?.length ?? 0, 0);
});

test("clicks without pointer IDs follow the released pointer after capture loss", () => {
  const b = board(true);
  b.pointer("pointerdown", 1, 0, 0, "mouse");
  b.pointer("pointermove", 1, 10, 0, "mouse");
  b.area.releasePointerCapture(1);
  b.pointer("pointerdown", 2, 20, 0);
  b.pointer("pointerup", 2, 20, 0);
  assert.equal(b.area.send("click", { detail: 1 }).defaultPrevented, undefined);
  b.pointer("pointerup", 1, 10, 0, "mouse");
  assert.equal(b.area.send("click", { detail: 1 }).defaultPrevented, true);
  b.cleanup();
});

for (const personal of [false, true]) {
  test(`capture loss blocks only the moved pointer's trailing click (personal=${personal})`, () => {
    const gesture = personalGestures();
    const b = board(!personal, gesture);
    const stub = makeStub(b);
    const target = personal ? stub.el : b.link;
    const click = (pointerId, detail = 1) => b.area.send("click", { target, pointerId, detail }).defaultPrevented;
    function loseCapture() {
      b.pointer("pointerdown", 1, 0, 0, "mouse", target);
      if (personal) {
        gesture.stubDown(event(stub, 1, 0), { id: "first" });
        gesture.stubMove(event(stub, 1, 10));
      }
      b.pointer("pointermove", 1, 10, 0, "mouse", target);
      b.captures.get(1).releasePointerCapture(1);
    }
    loseCapture();
    b.pointer("pointerdown", 2, 20, 0);
    b.pointer("pointerup", 2, 20, 0);
    assert.equal(click(2), undefined);
    b.pointer("pointerup", 1, 10, 0, "mouse", target);
    assert.equal(click(-1, 0), undefined);
    assert.equal(click(1), true);
    assert.equal(click(1), undefined);
    loseCapture();
    b.pointer("pointerup", 1, 10, 0, "mouse", target);
    b.pointer("pointerdown", 1, 10, 0, "mouse", target);
    b.pointer("pointerup", 1, 10, 0, "mouse", target);
    assert.equal(click(1), undefined);
    b.cleanup();
  });
}

for (const pointerType of ["mouse", "pen"]) {
  for (const grab of [false, true]) {
    test(`pinch survives loss and cancellation of a superseded ${pointerType} pan (grabStubs=${grab})`, () => {
      const b = board(grab);
      b.pointer("pointerdown", 1, 0, 0, pointerType);
      b.pointer("pointermove", 1, 10, 0, pointerType);
      assert.equal(b.area.hasPointerCapture(1), true);
      b.pointer("pointerdown", 2, 0, 0);
      b.pointer("pointerdown", 3, 30, 0);
      assert.equal(b.area.hasPointerCapture(1), false);
      b.pointer("lostpointercapture", 1, 10, 0, pointerType);
      b.pointer("pointercancel", 1, 10, 0, pointerType);
      assert.equal(b.area.hasPointerCapture(2), true);
      assert.equal(b.area.hasPointerCapture(3), true);
      const before = b.paint();
      b.pointer("pointermove", 3, 50, 0);
      assert.notEqual(b.paint(), before);
      b.cleanup();
    });
  }

  test(`pinch releases a ${pointerType} stub drag and keeps both touches until cancellation`, () => {
    const gesture = personalGestures();
    const b = board(false, gesture);
    const stub = makeStub(b);
    if (pointerType === "pen") stub.el.setPointerCapture(1);
    b.pointer("pointerdown", 1, 0, 0, pointerType, stub.el);
    gesture.stubDown(event(stub, 1, 0), { id: "first" });
    gesture.stubMove(event(stub, 1, 12));
    b.pointer("pointerdown", 2, 0, 0);
    assert.equal(b.camera.panning.current, false);
    assert.equal(stub.el.hasPointerCapture(1), true);
    b.pointer("pointerdown", 3, 30, 0);
    assert.equal(stub.el.hasPointerCapture(1), false);
    assert.equal(b.area.hasPointerCapture(2), true);
    assert.equal(b.area.hasPointerCapture(3), true);
    b.pointer("pointercancel", 3, 30, 0);
    assert.equal(b.captures.size, 0);
    assert.equal(b.camera.panning.current, false);
    b.cleanup();
  });
}
