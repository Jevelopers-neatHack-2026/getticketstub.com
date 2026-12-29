import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = ts.transpileModule(readFileSync(new URL('../src/customer/studio/editor/useCamera.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

class Element {
  constructor() { this.listeners = new Map(); this.dataset = {}; this.style = { setProperty() {} }; this.clientWidth = 800; this.clientHeight = 600; this.captures = new Set(); }
  addEventListener(type, fn, capture = false) { const a = this.listeners.get(type) ?? []; a.push({ fn, capture: capture === true || capture?.capture === true }); this.listeners.set(type, a); }
  removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter(f => f.fn !== fn)); }
  emit(type, props = {}) {
    const e = { type, target: this, pointerId: 1, pointerType: 'mouse', button: 0, clientX: 0, clientY: 0, detail: 1, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...props };
    if (type === 'lostpointercapture') this.captures.delete(e.pointerId);
    const path = [this]; while (path.at(-1).parent) path.push(path.at(-1).parent);
    for (const node of [...path].reverse()) {
      for (const listener of node.listeners.get(type) ?? []) if (listener.capture) listener.fn(e);
    }
    for (const node of path) {
      for (const listener of node.listeners.get(type) ?? []) if (!listener.capture) listener.fn(e);
      if (e.stopped) break;
    }
    return e;
  }
  closest() { return null; }
  contains(t) { for (let node = t; node; node = node.parent) if (node === this) return true; return false; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; }
  setPointerCapture(id) { this.captures.add(id); }
  releasePointerCapture(id) { this.captures.delete(id); }
  hasPointerCapture(id) { return this.captures.has(id); }
  querySelectorAll() { return []; }
}

function setup(onCancel = () => {}) {
  const area = new Element(), body = new Element(), world = new Element(), mini = new Element(), win = new Element();
  const doc = new Element();
  doc.body = new Element();
  doc.querySelector = () => null;
  area.parent = doc;
  mini.parent = area;
  const fig = new Element(); fig.dataset.edition = 'test'; fig.getBoundingClientRect = () => ({ left: 200, top: 150, width: 400, height: 300 });
  body.querySelector = () => fig;
  const mat = new Element();
  mat.querySelector = s => ({ '[data-cam-body]': body, '[data-cam-world]': world, '[data-cam-mini]': mini }[s] ?? null);
  win.dispatchEvent = () => {}; win.matchMedia = () => ({ matches: true }); win.setTimeout = () => 1; win.clearTimeout = () => {};
  const effects = []; let nextFrame = 0; const frames = new Map();
  const react = { useRef: value => ({ current: value }), useCallback: fn => fn, useEffect: fn => effects.push(fn) };
  const context = { exports: {}, require: () => react, window: win, document: doc, navigator: { platform: '' }, performance: { now: () => 2000 }, Event: class {}, ResizeObserver: class { constructor(fn) { this.fn = fn; } observe() { this.fn(); } disconnect() {} }, requestAnimationFrame: fn => { frames.set(++nextFrame, fn); return nextFrame; }, cancelAnimationFrame: id => frames.delete(id) };
  vm.runInNewContext(source, context);
  let cancels = 0;
  const api = context.exports.useCamera({ enabled: true, matRef: { current: mat }, areaRef: { current: area }, layoutKey: '', inchesWide: () => 2, numClass: '', onCancelGesture: id => { cancels++; return onCancel(id); } });
  const cleanups = effects.map(fn => fn()).filter(Boolean);
  const flush = () => { const work = [...frames.values()]; frames.clear(); work.forEach(fn => fn(2016)); };
  return { area, mini, win, doc, world, api, flush, cancels: () => cancels, cleanup: () => cleanups.reverse().forEach(fn => fn()) };
}
const pointer = (id, x, y, pointerType = 'mouse') => ({ pointerId: id, clientX: x, clientY: y, pointerType });

test('blur abandons mouse drag and allows keyboard click and a new pan', () => {
  const h = setup();
  h.area.emit('pointerenter'); h.win.emit('keydown', { code: 'Space', target: h.area });
  h.area.emit('pointerdown', pointer(1, 100, 100)); h.area.emit('pointermove', pointer(1, 140, 100));
  assert.equal(h.api.panning.current, true);
  h.win.emit('blur');
  assert.equal(h.api.panning.current, false); assert.equal(h.area.dataset.panning, undefined); assert.equal(h.area.dataset.space, undefined);
  assert.equal(h.area.captures.size, 0);
  assert.equal(h.area.emit('click', { detail: 0 }).prevented, undefined);
  h.area.emit('pointerdown', pointer(2, 100, 100)); h.area.emit('pointermove', pointer(2, 120, 100));
  assert.equal(h.api.panning.current, true); h.area.emit('pointerup', pointer(2, 120, 100));
  assert.equal(h.area.emit('click', { pointerId: 2 }).prevented, true);
  h.cleanup();
});

test('capture loss ignores unrelated pointers and interrupts the active pan', () => {
  const h = setup(); h.area.emit('pointerdown', pointer(1, 0, 0));
  h.area.emit('lostpointercapture', pointer(9, 0, 0)); assert.equal(h.api.panning.current, true);
  h.area.emit('lostpointercapture', pointer(1, 0, 0)); assert.equal(h.api.panning.current, false);
  h.area.emit('pointerdown', pointer(2, 0, 0)); assert.equal(h.api.panning.current, true); h.cleanup();
});

test('pinch transitions to pan after normal lift but recovers from interruption', () => {
  const h = setup();
  h.area.emit('pointerdown', pointer(1, 100, 100, 'touch')); h.area.emit('pointerdown', pointer(2, 200, 100, 'touch'));
  assert.equal(h.cancels(), 1); h.area.emit('pointermove', pointer(2, 250, 100, 'touch')); assert.equal(h.api.read().s, 1.5);
  h.area.emit('pointerup', pointer(1, 100, 100, 'touch')); h.area.emit('lostpointercapture', pointer(1, 100, 100, 'touch'));
  assert.equal(h.api.panning.current, true); h.flush(); const before = h.world.style.transform;
  h.area.emit('pointermove', pointer(2, 270, 100, 'touch')); h.flush(); assert.notEqual(h.world.style.transform, before);
  h.area.emit('lostpointercapture', pointer(2, 270, 100, 'touch')); assert.equal(h.api.panning.current, false);
  h.area.emit('pointerdown', pointer(3, 100, 100, 'touch')); assert.equal(h.api.panning.current, true);
  h.win.emit('blur'); h.area.emit('pointerdown', pointer(4, 100, 100, 'touch')); assert.equal(h.cancels(), 1); h.cleanup();
});

test('minimap capture loss and cleanup clear dragging and permit the next drag', () => {
  const h = setup(); h.mini.emit('pointerdown', pointer(5, 20, 20)); assert.equal(h.mini.dataset.dragging, 'true');
  h.mini.emit('lostpointercapture', pointer(9, 0, 0)); assert.equal(h.mini.dataset.dragging, 'true');
  h.mini.emit('lostpointercapture', pointer(5, 0, 0)); assert.equal(h.mini.dataset.dragging, undefined);
  h.mini.emit('pointerdown', pointer(6, 20, 20)); h.win.emit('blur'); assert.equal(h.mini.dataset.dragging, undefined); assert.equal(h.mini.captures.size, 0);
  h.mini.emit('pointerdown', pointer(7, 20, 20)); h.area.emit('pointerdown', pointer(8, 0, 0)); h.cleanup();
  assert.equal(h.mini.dataset.dragging, undefined); assert.equal(h.api.panning.current, false); assert.equal(h.mini.captures.size, 0); assert.equal(h.area.captures.size, 0);
});

test('keyboard zoom and bounded pan still jump under reduced motion', () => {
  const h = setup(); h.area.emit('keydown', { key: '+' }); assert.equal(h.api.read().s, 1.25);
  for (let i = 0; i < 30; i++) h.area.emit('keydown', { key: 'ArrowRight', shiftKey: true });
  h.flush(); assert.match(h.world.style.transform, /translate\(-686px, /);
  h.area.emit('keydown', { key: '0' }); assert.equal(h.api.read().s, 1); h.cleanup();
});

test('capture loss or cancellation during a pinch clears all fingers', () => {
  for (const interruption of ['lostpointercapture', 'pointercancel', 'blur']) {
    const h = setup();
    h.area.emit('pointerdown', pointer(1, 100, 100, 'touch'));
    h.area.emit('pointerdown', pointer(2, 200, 100, 'touch'));
    if (interruption === 'blur') h.win.emit('blur');
    else h.area.emit(interruption, pointer(1, 100, 100, 'touch'));
    assert.equal(h.api.panning.current, false);
    const scale = h.api.read().s;
    h.area.emit('pointermove', pointer(2, 300, 100, 'touch'));
    assert.equal(h.api.read().s, scale);
    h.area.emit('pointerdown', pointer(3, 100, 100, 'touch'));
    assert.equal(h.cancels(), 1);
    h.cleanup();
  }
});

test('keyboard click is not swallowed after a completed drag', () => {
  const h = setup();
  h.area.emit('pointerdown', pointer(1, 100, 100)); h.area.emit('pointermove', pointer(1, 150, 100)); h.area.emit('pointerup', pointer(1, 150, 100));
  assert.equal(h.area.emit('click', { detail: 0 }).prevented, undefined);
  h.cleanup();
});


test('capture transfer from stub to area preserves the first touch for pinch zoom', () => {
  const h = setup();
  const stub = new Element(); stub.parent = h.area;
  stub.closest = selector => selector === '[data-stub-area]' ? stub : null;
  stub.emit('pointerdown', pointer(1, 100, 100, 'touch'));
  h.area.setPointerCapture(1);
  stub.emit('lostpointercapture', pointer(1, 110, 100, 'touch'));
  h.area.emit('pointerdown', pointer(2, 200, 100, 'touch'));
  assert.equal(h.cancels(), 1);
  h.area.emit('pointermove', pointer(2, 250, 100, 'touch'));
  assert.equal(h.api.read().s, 1.5);
  h.cleanup();
});

test('nested minimap touch capture loss leaves the next mat touch free to pan', () => {
  const h = setup();
  const miniChild = new Element(); miniChild.parent = h.mini;
  miniChild.emit('pointerdown', pointer(1, 20, 20, 'touch'));
  assert.equal(h.mini.dataset.dragging, 'true');
  h.mini.emit('lostpointercapture', pointer(1, 20, 20, 'touch'));
  assert.equal(h.mini.dataset.dragging, undefined);
  h.area.emit('pointerdown', pointer(2, 100, 100, 'touch'));
  assert.equal(h.cancels(), 0);
  h.flush(); const before = h.world.style.transform;
  h.area.emit('pointermove', pointer(2, 150, 100, 'touch'));
  h.flush();
  assert.notEqual(h.world.style.transform, before);
  assert.equal(h.api.read().s, 1);
  h.cleanup();
});

function checkSwipeBlur(withPan) {
  let h;
  const swipe = { dragging: true, transform: 'translateX(30px)' };
  h = setup(() => {
    assert.equal(h.area.hasPointerCapture(1), true);
    if (withPan) assert.equal(h.area.hasPointerCapture(3), true);
    swipe.dragging = false;
    swipe.transform = '';
  });
  const stub = new Element(); stub.parent = h.area;
  stub.closest = selector => selector === '[data-stub-area]' ? stub : null;
  stub.emit('pointerdown', pointer(1, 100, 100, 'touch'));
  h.area.setPointerCapture(1);
  stub.emit('lostpointercapture', pointer(1, 130, 100, 'touch'));
  if (withPan) h.area.emit('pointerdown', { ...pointer(3, 200, 100), button: 1 });
  h.win.emit('blur');
  assert.equal(h.cancels(), 1);
  assert.equal(h.api.panning.current, false);
  assert.deepEqual(swipe, { dragging: false, transform: '' });
  assert.equal(h.area.captures.size, 0);
  new Element().emit('pointerup', pointer(1, 130, 100, 'touch'));
  stub.emit('pointerdown', pointer(2, 100, 100, 'touch'));
  assert.equal(swipe.transform, '');
  stub.emit('pointerup', pointer(2, 100, 100, 'touch'));
  h.cleanup();
}

test('blur cancels a transferred stub swipe before releasing its capture', () => checkSwipeBlur(false));
test('blur cancels a transferred swipe before releasing touch and middle mouse captures', () => checkSwipeBlur(true));

test('capture loss preserves pan click suppression until a fresh press', () => {
  const h = setup();
  h.area.emit('pointerdown', pointer(1, 0, 0));
  h.area.emit('pointermove', pointer(1, 20, 0));
  h.area.emit('lostpointercapture', pointer(1, 20, 0));
  assert.equal(h.area.emit('click', { detail: 0 }).prevented, undefined);
  h.area.emit('pointerup', pointer(1, 20, 0));
  assert.equal(h.area.emit('click').prevented, true);
  h.area.emit('pointerdown', pointer(2, 0, 0));
  h.area.emit('pointerup', pointer(2, 0, 0));
  assert.equal(h.area.emit('click').prevented, undefined);
  h.area.emit('pointerdown', pointer(3, 0, 0));
  h.area.emit('pointermove', pointer(3, 20, 0));
  h.area.emit('lostpointercapture', pointer(3, 20, 0));
  h.area.emit('pointerdown', pointer(4, 0, 0));
  h.area.emit('pointerup', pointer(4, 0, 0));
  assert.equal(h.area.emit('click').prevented, undefined);
  h.cleanup();
});

test('a moved touch pan keeps its click guard across a mouse tap after capture loss', () => {
  const h = setup();
  const touch = pointer(7, 130, 100, 'touch');
  const mouse = pointer(1, 100, 100);
  h.area.emit('pointerdown', pointer(7, 100, 100, 'touch'));
  h.area.emit('pointermove', touch);
  h.area.emit('lostpointercapture', touch);
  h.area.emit('pointerdown', mouse);
  h.area.emit('pointerup', mouse);
  assert.equal(h.area.emit('click', mouse).prevented, undefined);
  h.area.emit('pointerup', touch);
  // Older browsers deliver a MouseEvent without a pointer ID.
  assert.equal(h.area.emit('click', { pointerId: undefined }).prevented, true);
  h.cleanup();
});

test('a keyboard click during a live pan does not consume pointer click suppression', () => {
  const h = setup();
  h.area.emit('pointerdown', pointer(1, 0, 0));
  h.area.emit('pointermove', pointer(1, 20, 0));
  assert.equal(h.area.emit('click', { detail: 0 }).prevented, undefined);
  h.area.emit('pointerup', pointer(1, 20, 0));
  assert.equal(h.area.emit('click').prevented, true);
  h.cleanup();
});

test('middle-button drag over a minimap child pans the area', () => {
  const h = setup();
  h.area.emit('keydown', { key: '+' });
  const child = new Element(); child.parent = h.mini;
  const down = child.emit('pointerdown', { ...pointer(1, 20, 20), button: 1 });
  assert.equal(down.prevented, true);
  assert.equal(h.area.hasPointerCapture(1), true);
  assert.equal(h.mini.dataset.dragging, undefined);
  h.flush(); const before = h.world.style.transform;
  h.area.emit('pointermove', pointer(1, 60, 20));
  h.flush();
  assert.notEqual(h.world.style.transform, before);
  h.area.emit('pointerup', pointer(1, 60, 20));
  assert.equal(h.api.panning.current, false);
  h.cleanup();
});

// Run the stage handlers and their camera callback together, with native listeners first.
const editor = readFileSync(new URL('../src/customer/studio/editor/Editor.tsx', import.meta.url), 'utf8');
const gestures = editor.slice(editor.indexOf('const g = useRef('), editor.indexOf('const frameCam = camera.frame'));
const stageSource = ts.transpileModule(gestures + '\nstageHandlers;', {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

function setupStage() {
  let cancelGesture;
  const h = setup(id => cancelGesture(id));
  const stub = new Element();
  stub.parent = h.area;
  stub.closest = selector => selector === '[data-stub-area]' ? stub : null;
  const handlers = vm.runInNewContext(stageSource, {
    window: h.win, areaRef: { current: h.area }, dragRef: { current: stub },
    useRef: current => ({ current }), setPressing() {}, LONG_PRESS_MS: 450,
    pinch: { active: { current: false } }, desktop: true, matRef: {}, stub: null,
    inchesWide: () => 2, styles: {},
    useCamera(options) { cancelGesture = options.onCancelGesture; return h.api; },
  });
  for (const name of ['Down', 'Move', 'Up', 'Cancel']) {
    h.area.addEventListener('pointer' + name.toLowerCase(), handlers['onPointer' + name]);
  }
  h.doc.addEventListener('click', handlers.onClickCapture, true);
  return { ...h, stub };
}

function startSwipe(type) {
  const h = setupStage();
  const { stub } = h;
  stub.emit('pointerdown', pointer(1, 100, 100, type));
  stub.emit('pointermove', pointer(1, 120, 100, type));
  assert.equal(h.area.hasPointerCapture(1), true);
  if (type === 'touch') stub.emit('lostpointercapture', pointer(1, 120, 100, type));
  assert.match(stub.style.transform, /^translateX\(20px\)/);
  return h;
}

for (const interruption of ['blur', 'lostpointercapture']) {
  test(`interrupted swipe by ${interruption} suppresses only its release click`, () => {
    const h = startSwipe('touch');
    if (interruption === 'blur') h.win.emit('blur');
    else h.area.emit(interruption, pointer(1, 120, 100, 'touch'));
    assert.equal(h.stub.style.transform, '');
    assert.equal(h.stub.emit('click', { detail: 0 }).prevented, undefined);
    assert.equal(h.stub.emit('click', { pointerId: 9 }).prevented, undefined);
    h.stub.emit('pointerup', pointer(1, 120, 100, 'touch'));
    assert.equal(h.stub.emit('click', { pointerId: 1 }).prevented, true);
    h.stub.emit('pointerdown', pointer(1, 100, 100, 'touch'));
    h.stub.emit('pointerup', pointer(1, 100, 100, 'touch'));
    assert.equal(h.stub.emit('click', { pointerId: 1 }).prevented, undefined);
    h.cleanup();
  });
}

test('interrupting a touch without a swipe does not guard its click', () => {
  const h = setupStage();
  h.stub.emit('pointerdown', pointer(1, 100, 100, 'touch'));
  h.win.emit('blur');
  h.stub.emit('pointerup', pointer(1, 100, 100, 'touch'));
  assert.equal(h.stub.emit('click', { pointerId: 1 }).prevented, undefined);
  h.cleanup();
});

test('document capture loss after toolbar removal and an outside lift leaves a fresh one-finger pan', () => {
  const h = setup();
  const button = new Element();
  button.parent = h.area;
  button.closest = selector => selector.includes("[role='toolbar']") ? button : null;
  const touch = pointer(7, 100, 100, 'touch');
  button.emit('pointerdown', touch);
  button.setPointerCapture(7);
  button.parent = null;
  button.releasePointerCapture(7);
  h.doc.emit('lostpointercapture', touch);
  h.doc.emit('pointerup', touch);

  h.area.emit('pointerdown', pointer(8, 200, 100, 'touch'));
  assert.equal(h.area.hasPointerCapture(8), true);
  h.doc.emit('lostpointercapture', pointer(9, 200, 100, 'touch'));
  h.flush();
  const before = h.world.style.transform;
  h.area.emit('pointermove', pointer(8, 250, 100, 'touch'));
  h.flush();
  assert.notEqual(h.world.style.transform, before);
  assert.equal(h.api.read().s, 1);
  h.cleanup();
  for (const type of ['lostpointercapture', 'pointerup', 'pointercancel']) {
    assert.equal(h.doc.listeners.get(type).length, 0);
  }
});

test('document capture loss clears a removed minimap drag independently of the mat', () => {
  const h = setup();
  h.area.emit('pointerdown', { ...pointer(10, 50, 50), button: 1 });
  const touch = pointer(7, 20, 20, 'touch');
  h.mini.emit('pointerdown', touch);
  h.mini.parent = null;
  h.mini.releasePointerCapture(7);
  h.doc.emit('lostpointercapture', touch);
  assert.equal(h.mini.dataset.dragging, undefined);
  assert.equal(h.area.hasPointerCapture(10), true);
  assert.equal(h.api.panning.current, true);
  h.cleanup();
});

for (const interruption of ['pointercancel', 'lostpointercapture', 'blur']) {
  test(`a mouse and keyboard click after pinch ${interruption} leave the primary touch click suppressed`, () => {
    const h = setupStage();
    const primary = pointer(7, 100, 100, 'touch');
    const second = pointer(8, 250, 100, 'touch');
    const mouse = pointer(1, 180, 100);
    h.stub.emit('pointerdown', primary);
    h.stub.emit('pointerdown', pointer(8, 200, 100, 'touch'));
    h.stub.emit('pointermove', second);
    assert.equal(h.api.read().s, 1.5);
    if (interruption === 'blur') h.win.emit('blur');
    else h.stub.emit(interruption, second);

    h.stub.emit('pointerdown', mouse);
    h.stub.emit('pointerup', mouse);
    assert.equal(h.stub.emit('click', mouse).prevented, undefined);
    assert.equal(h.stub.emit('click', { detail: 0 }).prevented, undefined);
    h.stub.emit('pointerup', primary);
    // Both fingers can lift before the browser dispatches the primary click.
    if (interruption === 'blur') h.stub.emit('pointerup', second);
    const click = h.stub.emit('click', primary);
    assert.equal(click.prevented, true);
    assert.equal(click.stopped, true);

    h.stub.emit('pointerdown', primary);
    h.stub.emit('pointerup', primary);
    assert.equal(h.stub.emit('click', primary).prevented, undefined);
    h.cleanup();
  });
}

for (const end of ['blur', 'cleanup']) {
  test(`${end} leaves no capture after a held mouse pan gives way to a one-finger pan`, () => {
    const h = setup();
    h.area.emit('pointerdown', { ...pointer(10, 50, 50), button: 1 });
    h.area.emit('pointerdown', pointer(1, 100, 100, 'touch'));
    h.area.setPointerCapture(1);
    h.area.emit('pointerdown', pointer(2, 200, 100, 'touch'));
    h.area.emit('pointerup', pointer(2, 200, 100, 'touch'));
    assert.equal(h.area.hasPointerCapture(1), true);
    h.flush();
    const before = h.world.style.transform;
    h.area.emit('pointermove', pointer(1, 140, 100, 'touch'));
    h.flush();
    assert.notEqual(h.world.style.transform, before);
    if (end === 'blur') h.win.emit('blur');
    else h.cleanup();
    assert.equal(h.area.captures.size, 0);
    assert.equal(h.api.panning.current, false);
    if (end === 'blur') h.cleanup();
  });
}

test('a normal mouse release during a pinch keeps the camera panning', () => {
  const h = setup();
  h.area.emit('pointerdown', { ...pointer(10, 50, 50), button: 1 });
  h.area.emit('pointerdown', pointer(1, 100, 100, 'touch'));
  h.area.emit('pointerdown', pointer(2, 200, 100, 'touch'));
  h.area.emit('pointerup', { ...pointer(10, 50, 50), button: 1 });
  assert.equal(h.area.hasPointerCapture(10), false);
  assert.equal(h.api.panning.current, true);
  h.area.emit('pointermove', pointer(2, 250, 100, 'touch'));
  assert.equal(h.api.read().s, 1.5);
  h.cleanup();
});

for (const interruption of ['pointercancel', 'lostpointercapture']) {
  for (const finger of [1, 2]) {
    test(`pinch finger ${finger} ${interruption} leaves a held mouse pan active`, () => {
      const h = setup();
      h.area.emit('pointerdown', { ...pointer(10, 50, 50), button: 1 });
      for (const id of [1, 2]) {
        h.area.emit('pointerdown', pointer(id, id * 100, 100, 'touch'));
        h.area.setPointerCapture(id);
      }
      h.area.emit(interruption, pointer(finger, finger * 100, 100, 'touch'));
      assert.deepEqual([...h.area.captures], [10]);
      assert.equal(h.api.panning.current, true);
      assert.equal(h.area.dataset.panning, 'true');
      h.area.emit('pointermove', pointer(3 - finger, 350, 100, 'touch'));
      assert.equal(h.api.read().s, 1);
      h.flush();
      const before = h.world.style.transform;
      h.area.emit('pointermove', pointer(10, 90, 50));
      h.flush();
      assert.notEqual(h.world.style.transform, before);
      h.area.emit('pointerup', pointer(10, 90, 50));
      assert.equal(h.api.panning.current, false);
      h.area.emit('pointerdown', pointer(3, 300, 100, 'touch'));
      assert.equal(h.cancels(), 1);
      h.cleanup();
    });
  }

  test(`mouse ${interruption} preserves a pinch and its transition to pan`, () => {
    const h = setup();
    h.area.emit('pointerdown', { ...pointer(10, 50, 50), button: 1 });
    h.area.emit('pointerdown', pointer(1, 100, 100, 'touch'));
    h.area.emit('pointerdown', pointer(2, 200, 100, 'touch'));
    h.area.emit(interruption, pointer(10, 50, 50));
    assert.equal(h.area.hasPointerCapture(10), false);
    assert.equal(h.api.panning.current, true);
    assert.equal(h.area.dataset.panning, 'true');
    h.area.emit('pointermove', pointer(2, 250, 100, 'touch'));
    assert.equal(h.api.read().s, 1.5);
    h.area.emit('pointerup', pointer(1, 100, 100, 'touch'));
    h.flush(); const before = h.world.style.transform;
    h.area.emit('pointermove', pointer(2, 280, 100, 'touch'));
    h.flush(); assert.notEqual(h.world.style.transform, before);
    h.area.emit('pointerup', pointer(2, 280, 100, 'touch'));
    assert.equal(h.api.panning.current, false);
    h.cleanup();
  });

  test(`toolbar touch ${interruption} preserves a mouse swipe`, () => {
    const h = startSwipe('mouse');
    const toolbar = new Element();
    toolbar.parent = h.area;
    toolbar.closest = selector => selector.includes("[role='toolbar']") ? toolbar : null;
    const touch = pointer(2, 200, 100, 'touch');
    toolbar.emit('pointerdown', touch);
    toolbar.emit(interruption, touch);
    assert.equal(h.stub.dataset.dragging, 'true');
    h.area.emit('pointermove', pointer(1, 140, 100));
    assert.match(h.stub.style.transform, /^translateX\(40px\)/);
    h.area.emit('pointercancel', pointer(1, 140, 100));
    assert.equal(h.stub.style.transform, '');
    h.cleanup();
  });

  test(`mouse ${interruption} preserves a transferred touch swipe`, () => {
    const h = startSwipe('touch');
    h.area.emit('pointerdown', { ...pointer(10, 50, 50), button: 1 });
    assert.equal(h.api.panning.current, true);
    h.area.emit(interruption, pointer(10, 50, 50));
    assert.equal(h.api.panning.current, false);
    assert.equal(h.area.hasPointerCapture(1), true);
    h.area.emit('pointermove', pointer(1, 140, 100, 'touch'));
    assert.match(h.stub.style.transform, /^translateX\(40px\)/);
    h.area.emit('pointerdown', pointer(2, 240, 100, 'touch'));
    assert.equal(h.stub.style.transform, '');
    h.area.emit('pointermove', pointer(2, 290, 100, 'touch'));
    assert.equal(h.api.read().s, 1.5);
    h.cleanup();
  });

  test(`own touch ${interruption} resets a transferred swipe`, () => {
    const h = startSwipe('touch');
    h.area.emit(interruption, pointer(1, 120, 100, 'touch'));
    assert.equal(h.stub.dataset.dragging, undefined);
    h.area.emit('pointermove', pointer(1, 140, 100, 'touch'));
    assert.equal(h.stub.style.transform, '');
    h.cleanup();
  });

  test(`extra touch ${interruption} preserves the original pinch`, () => {
    const h = setup();
    h.area.emit('pointerdown', pointer(1, 100, 100, 'touch'));
    h.area.emit('pointerdown', pointer(2, 200, 100, 'touch'));
    h.area.emit('pointerdown', pointer(3, 300, 100, 'touch'));
    h.area.setPointerCapture(3);
    h.area.emit(interruption, pointer(3, 300, 100, 'touch'));
    assert.equal(h.area.hasPointerCapture(3), false);
    assert.equal(h.api.panning.current, true);
    h.area.emit('pointermove', pointer(2, 250, 100, 'touch'));
    assert.equal(h.api.read().s, 1.5);
    h.cleanup();
  });

  test(`touch ${interruption} leaves a simultaneous mouse pan active`, () => {
    const h = setup();
    h.area.emit('pointerdown', { ...pointer(1, 100, 100), button: 1 });
    const touch = pointer(2, 200, 100, 'touch');
    h.area.emit('pointerdown', touch);
    h.area.setPointerCapture(2);
    h.area.emit(interruption, touch);
    assert.equal(h.area.hasPointerCapture(1), true);
    assert.equal(h.area.hasPointerCapture(2), false);
    assert.equal(h.api.panning.current, true);
    assert.equal(h.cancels(), 1);
    h.flush(); const before = h.world.style.transform;
    h.area.emit('pointermove', pointer(1, 140, 100));
    h.flush();
    assert.notEqual(h.world.style.transform, before);
    h.area.emit('pointerup', pointer(1, 140, 100));
    h.area.emit('pointerdown', pointer(3, 300, 100, 'touch'));
    assert.equal(h.cancels(), 1);
    h.cleanup();
  });
}
