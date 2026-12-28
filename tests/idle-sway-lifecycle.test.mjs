import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const code = ts.transpileModule(readFileSync(new URL('../src/customer/start/useIdleSway.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function setup({ observer = true, pointer = true, observeThrows = false } = {}) {
  let reduced = false, effect, deps, cleanup, clock = 0, next = 0, disconnected = 0, observerCallback;
  const frames = new Map(), listeners = new Map(), moves = [];
  const host = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
    querySelector: () => figure,
  };
  const figure = {
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 200 }),
    dispatchEvent(event) { moves.push(event); listeners.get('pointermove')?.(event); },
  };
  const context = {
    exports: {}, document: { hidden: false }, performance: { now: () => clock },
    requestAnimationFrame(fn) { frames.set(++next, fn); return next; },
    cancelAnimationFrame(id) { frames.delete(id); },
    IntersectionObserver: observer ? class {
      constructor(fn) { observerCallback = fn; }
      observe() { if (observeThrows) throw new Error('observer unavailable'); }
      disconnect() { disconnected++; }
    } : undefined,
    PointerEvent: pointer ? class { constructor(type, options) { Object.assign(this, options, { type, isTrusted: false }); } } : undefined,
    require(name) { return name === 'react' ? { useEffect(fn, nextDeps) {
      if (!deps || nextDeps.some((value, i) => value !== deps[i])) { cleanup?.(); deps = nextDeps; effect = fn; }
    } } : { useReducedMotion: () => reduced }; },
  };
  vm.runInNewContext(code, context);
  const ref = { current: host };
  return {
    context, frames, listeners, moves,
    render(value) { reduced = value; context.exports.useIdleSway(ref); if (effect) { const fn = effect; effect = undefined; cleanup = fn(); } },
    tick(now) { clock = now; for (const [id, fn] of [...frames]) { frames.delete(id); fn(now); } },
    real(type, now) { clock = now; listeners.get(type)?.({ isTrusted: true }); },
    visible(value) { observerCallback([{ isIntersecting: value }]); },
    unmount() { cleanup?.(); cleanup = undefined; },
    disconnected: () => disconnected,
  };
}

test('reduced motion at mount and during sway leaves no activity', () => {
  const e = setup(); e.render(true);
  assert.equal(e.frames.size, 0); assert.equal(e.listeners.size, 0);
  e.render(false); e.tick(100); assert.equal(e.moves.length, 1);
  const queued = [...e.frames.values()][0];
  e.render(true); assert.equal(e.frames.size, 0); assert.equal(e.listeners.size, 0); assert.equal(e.disconnected(), 1);
  queued(200); assert.equal(e.frames.size, 0); assert.equal(e.moves.length, 1);
  e.render(false); e.tick(300); assert.equal(e.moves.length, 2);
  e.unmount(); assert.equal(e.frames.size, 0); assert.equal(e.listeners.size, 0); assert.equal(e.disconnected(), 2);
});

test('visibility, real input and synthetic input control the sway', () => {
  const e = setup(); e.render(false); e.tick(100);
  assert.equal(e.moves.length, 1);
  assert.equal(e.moves[0].pointerType, 'touch');
  assert.ok(Math.abs(e.moves[0].clientX - (10 + (0.5 + 0.3 * Math.sin(0.1 * 0.62)) * 100)) < 1e-9);
  e.tick(140); assert.equal(e.moves.length, 2, 'synthetic movement does not postpone the next frame');
  e.visible(false); e.tick(200); assert.equal(e.moves.length, 2);
  e.visible(true); e.context.document.hidden = true; e.tick(300); assert.equal(e.moves.length, 2);
  e.context.document.hidden = false; e.tick(400); assert.equal(e.moves.length, 3);
  e.real('pointerenter', 500); e.tick(2299); assert.equal(e.moves.length, 3);
  e.tick(2300); assert.equal(e.moves.length, 4);
  e.real('pointermove', 2400); e.tick(4199); assert.equal(e.moves.length, 4);
  e.tick(4200); assert.equal(e.moves.length, 5);
  e.unmount(); assert.equal(e.frames.size, 0); assert.equal(e.listeners.size, 0);
});

for (const options of [{ observer: false }, { pointer: false }, { observeThrows: true }]) {
  test(`unavailable capability stays still and cleans up: ${JSON.stringify(options)}`, () => {
    const e = setup(options); assert.doesNotThrow(() => e.render(false));
    assert.equal(e.frames.size, 0); assert.equal(e.listeners.size, 0); assert.equal(e.moves.length, 0);
    if (options.observeThrows) assert.equal(e.disconnected(), 1);
    e.unmount();
  });
}

test('a PointerEvent capability removed during sway stops and cleans up', () => {
  const e = setup(); e.render(false); e.tick(100); e.context.PointerEvent = undefined;
  assert.doesNotThrow(() => e.tick(200));
  assert.equal(e.frames.size, 0); assert.equal(e.listeners.size, 0); assert.equal(e.disconnected(), 1);
  e.unmount();
});
