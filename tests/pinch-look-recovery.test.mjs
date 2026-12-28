import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const code = ts.transpileModule(readFileSync(new URL('../src/customer/studio/editor/usePinchLook.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function harness(reduced = false) {
  const target = () => {
    const listeners = new Map();
    return {
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
      dispatch(type, event = {}) { for (const fn of listeners.get(type) ?? []) fn(event); },
    };
  };
  const deck = { style: { transition: '', transform: '', transformOrigin: '' }, getBoundingClientRect: () => ({ left: 0, top: 0 }) };
  const captured = new Set();
  const area = { ...target(), querySelector: () => deck, hasPointerCapture: id => captured.has(id) };
  let now = 1000, nextTimer = 1, starts = 0;
  const timers = new Map();
  const window = { ...target(), getComputedStyle: el => ({ transform: el.style.transform }), matchMedia: () => ({ matches: reduced }),
    setTimeout(fn) { const id = nextTimer++; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); } };
  const effects = [], refs = [];
  let refIndex = 0;
  const react = { useRef(value) { return refs[refIndex++] ?? (refs[refIndex - 1] = { current: value }); }, useEffect(fn) { effects.push(fn); } };
  const exports = {};
  vm.runInNewContext(code, { exports, require: () => react, window, performance: { now: () => now } });
  let cleanup;
  const areaRef = { current: area };
  function render(enabled) {
    cleanup?.(); effects.length = 0; refIndex = 0;
    const result = exports.usePinchLook({ enabled, areaRef, onStart: () => starts++ });
    const cleanups = effects.map(fn => fn()).filter(Boolean);
    cleanup = () => cleanups.forEach(fn => fn());
    return result.active;
  }
  let active = render(true);
  function pointer(type, id, x = 0, y = 0, destination = area) { destination.dispatch(type, { pointerType: 'touch', pointerId: id, clientX: x, clientY: y }); }
  function pinch() { pointer('pointerdown', 1, 0); pointer('pointerdown', 2, 100); pointer('pointermove', 2, 200); }
  function click(detail, pointerType) { const e = { detail, pointerType, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } }; area.dispatch('click', e); return e; }
  return { area, deck, window, captured, pointer, pinch, click, render, get active() { return active.current; }, get starts() { return starts; },
    disable() { active = render(false); }, unmount() { cleanup(); }, tick() { now += 1000; for (const fn of [...timers.values()]) fn(); timers.clear(); }, get timers() { return timers.size; } };
}
function restored(h) { assert.equal(h.active, false); assert.equal(h.deck.style.transform, ''); assert.equal(h.deck.style.transformOrigin, ''); assert.equal(h.deck.style.transition, ''); assert.equal(h.timers, 0); }

test('disable and teardown restore immediately during a pinch or a spring', () => {
  for (const returning of [false, true]) for (const teardown of [false, true]) {
    const h = harness(); h.pinch(); assert.match(h.deck.style.transform, /scale\(2\)/);
    if (returning) { h.pointer('pointerup', 1); assert.match(h.deck.style.transition, /560ms/); }
    if (teardown) h.unmount(); else h.disable();
    restored(h); h.tick(); restored(h);
  }
});

test('blur and pointer cancellation restore and allow a fresh gesture', () => {
  for (const interrupt of ['blur', 'pointercancel', 'lostpointercapture']) {
    const h = harness(); h.pinch();
    if (interrupt === 'blur') h.window.dispatch('blur'); else h.pointer(interrupt, 1);
    restored(h);
    h.pointer('pointerup', 2); h.pinch(); assert.equal(h.active, true); assert.equal(h.starts, 2);
  }
  for (const interruption of ['blur', 'pointercancel']) {
    const h = harness(); h.pinch(); h.pointer('pointerup', 1, 0, 0, h.window);
    if (interruption === 'blur') h.window.dispatch('blur'); else h.pointer('pointercancel', 2);
    restored(h);
  }
});

test('third contact never substitutes for a member of the pinch pair', () => {
  const h = harness(); h.pinch(); h.pointer('pointerdown', 3, 300); h.pointer('pointermove', 3, 500);
  assert.match(h.deck.style.transform, /scale\(2\)/);
  h.pointer('pointerup', 1); assert.equal(h.active, false); assert.match(h.deck.style.transition, /560ms/);
  h.pointer('pointermove', 3, 800); assert.equal(h.deck.style.transform, '');
  h.tick(); restored(h); h.pointer('pointerup', 2); h.pointer('pointerup', 3); h.pinch(); assert.equal(h.active, true);
});

test('normal return and click suppression preserve keyboard activation', () => {
  const h = harness(); h.pinch();
  assert.equal(h.click(1).prevented, true); assert.equal(h.click(0).prevented, false);
  h.pointer('pointerup', 1); assert.equal(h.active, false); assert.match(h.deck.style.transition, /560ms/);
  assert.equal(h.click(1).stopped, true); assert.equal(h.click(0).prevented, false);
  h.pointer('pointerup', 2);
  h.tick(); restored(h); assert.equal(h.click(1).prevented, false);
});

test('a delayed pinch contact release suppresses its click even with a third finger down', () => {
  for (const reduced of [false, true]) {
    const h = harness(reduced); h.pinch(); h.pointer('pointerdown', 3, 300);
    h.pointer('pointerup', 2); h.tick();
    assert.equal(h.click(1).prevented, true);
    assert.equal(h.click(0).prevented, false);
    h.pointer('pointerup', 1);
    assert.equal(h.click(1).prevented, true);
    assert.equal(h.click(0).prevented, false);
    h.tick(); assert.equal(h.click(1).prevented, false);
    h.pointer('pointerup', 3);
  }
});

test('mouse and pen clicks pass through without clearing delayed pinch click suppression', () => {
  for (const pointerType of ['mouse', 'pen']) {
    const h = harness();
    h.pinch();
    h.pointer('pointerup', 1);
    h.tick();
    h.pointer('pointerup', 2);

    const release = h.click(1, 'touch');
    assert.equal(release.prevented, true);
    assert.equal(release.stopped, true);

    const click = h.click(1, pointerType);
    assert.equal(click.prevented, false, pointerType);
    assert.equal(click.stopped, false, pointerType);
    assert.equal(h.click(1).prevented, true);
  }
});

test('a fresh tap works immediately after the delayed final pinch release', () => {
  for (const reduced of [false, true]) {
    const h = harness(reduced);
    h.pinch();
    h.pointer('pointerup', 1);
    h.tick();
    restored(h);
    h.pointer('pointerup', 2);
    const release = h.click(1);
    assert.equal(release.prevented, true);
    assert.equal(release.stopped, true);

    h.pointer('pointerdown', 3);
    h.pointer('pointerup', 3);
    const tap = h.click(1);
    assert.equal(tap.prevented, false);
    assert.equal(tap.stopped, false);
  }
});

test('a cancelled pinch still suppresses the remaining contact until release', () => {
  const h = harness(); h.pinch(); h.pointer('pointercancel', 2); h.tick();
  assert.equal(h.click(1).prevented, true);
  assert.equal(h.click(0).prevented, false);
  h.pointer('pointerup', 1, 0, 0, h.window);
  assert.equal(h.click(1).prevented, true);
  h.tick(); assert.equal(h.click(1).prevented, false);
});

test('blur retains delayed releases without letting missed releases block fresh taps', () => {
  for (const reduced of [false, true]) {
    const h = harness(reduced); h.pinch(); h.window.dispatch('blur'); restored(h);
    h.tick();
    assert.equal(h.click(0).prevented, false);
    h.pointer('pointerup', 1, 0, 0, h.window);
    assert.equal(h.click(1).prevented, true);
    assert.equal(h.click(0).prevented, false);
    // The other release was missed; a new contact must still be usable.
    h.pointer('pointerdown', 3); h.pointer('pointerup', 3);
    assert.equal(h.click(1).prevented, false);
    // A late release of the other original contact is still recognized.
    h.pointer('pointerup', 2);
    assert.equal(h.click(1).prevented, true);
    h.tick();
    h.pointer('pointerdown', 2); h.pointer('pointerup', 2);
    assert.equal(h.click(1).prevented, false);
  }
});

test('a reused pointer ID after blur is a fresh contact', () => {
  const h = harness(); h.pinch(); h.window.dispatch('blur'); h.tick();
  h.pointer('pointerdown', 1); h.pointer('pointerup', 1);
  assert.equal(h.click(1).prevented, false);
  h.pointer('pointerup', 2);
  assert.equal(h.click(1).prevented, true);
});

test('reduced motion returns immediately without a timer', () => {
  const h = harness(true); h.pinch(); h.pointer('pointerup', 1); restored(h);
  assert.equal(h.click(1).prevented, true); assert.equal(h.click(0).prevented, false);
});


test('child capture transfer keeps the first touch, but genuine loss resets the deck and suppresses the delayed click', () => {
  const h = harness();
  h.pointer('pointerdown', 1);
  h.captured.add(1);
  h.pointer('lostpointercapture', 1);
  h.pointer('pointerdown', 2, 100);
  assert.equal(h.active, true);
  assert.equal(h.starts, 1);
  h.captured.delete(1);
  h.pointer('lostpointercapture', 1);
  restored(h);
  h.pointer('pointerup', 2);
  h.tick();
  h.pointer('pointerup', 1);
  const pointerClick = h.click(1);
  assert.equal(pointerClick.prevented, true);
  assert.equal(pointerClick.stopped, true);
  const keyboardClick = h.click(0);
  assert.equal(keyboardClick.prevented, false);
  assert.equal(keyboardClick.stopped, false);
  h.tick();
  assert.equal(h.click(1).prevented, false);
});
