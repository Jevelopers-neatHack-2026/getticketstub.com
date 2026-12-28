import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = ts.transpileModule(readFileSync(new URL('../src/customer/studio/editor/Dock.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText;

function setup({ clip = false } = {}) {
  let state = null, effect, observer, mutations, raf = 0, cancelled = 0;
  const listeners = new Map();
  const viewportListeners = new Map();
  const viewport = { width: 320, height: 600, offsetLeft: 0, offsetTop: 0,
    addEventListener: (name, fn) => viewportListeners.set(name, fn),
    removeEventListener: name => viewportListeners.delete(name) };
  const win = { innerWidth: 320, innerHeight: 600, visualViewport: viewport,
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: name => listeners.delete(name) };
  const dock = { offsetWidth: 180, offsetHeight: 100 };
  let target = { left: 120, top: 20, bottom: 50, width: 80 };
  let boxRect = { left: 0, top: 0, width: 320, height: 600, right: 320, bottom: 600 };
  const box = { getBoundingClientRect: () => boxRect, querySelector: () => target && { getBoundingClientRect: () => target } };
  const container = { current: box };
  const react = { useRef: () => ({ current: dock }), useState: () => [state, fn => { state = typeof fn === 'function' ? fn(state) : fn; }], useLayoutEffect: fn => { effect = fn; } };
  const exports = {};
  vm.runInNewContext(source, { exports, require: name => name === 'react' ? react : { jsx: (type, props) => ({ type, props }) }, window: win,
    ResizeObserver: class { constructor(fn) { observer = { fn, nodes: [], observe(node) { this.nodes.push(node); }, disconnect() { this.disconnected = true; } }; return observer; } },
    MutationObserver: class { constructor(fn) { mutations = { fn, observe() {}, disconnect() { this.disconnected = true; } }; return mutations; } },
    performance: { now: () => 0 }, requestAnimationFrame: () => ++raf, cancelAnimationFrame: id => { cancelled = id; } });
  const render = () => exports.DockedToolbar({ container, active: true, track: 'a', clip, children: null });
  render();
  const cleanup = effect();
  return { render, cleanup, listeners, viewportListeners, viewport, dock, get observer() { return observer; }, get mutations() { return mutations; }, get cancelled() { return cancelled; }, setTarget: value => { target = value; }, setBox: value => { boxRect = value; } };
}

function position(h) { return h.render().props; }
function edges(p, height) { const bottom = p['data-dock'] === 'above' ? p.style.top : p.style.top + height; return [bottom - height, bottom]; }

test('chooses a fitting side near either edge and follows picker and viewport sizes', () => {
  const h = setup();
  let p = position(h);
  assert.equal(p['data-dock'], 'below');
  assert.deepEqual(edges(p, 100), [60, 160]);
  h.setTarget({ left: 120, top: 550, bottom: 580, width: 80 });
  h.listeners.get('ts-camera')();
  p = position(h);
  assert.equal(p['data-dock'], 'above');
  assert.deepEqual(edges(p, 100), [440, 540]);
  h.setTarget({ left: 120, top: 180, bottom: 210, width: 80 });
  h.dock.offsetHeight = 200;
  h.observer.fn();
  assert.equal(position(h)['data-dock'], 'below');
  h.viewport.height = 300;
  h.viewportListeners.get('resize')();
  p = position(h);
  assert.equal(p['data-dock'], 'above');
  assert.deepEqual(edges(p, 200), [8, 208]);
  h.cleanup();
});

test('constrains to visible viewport and clipped stage, preserving arrow alignment', () => {
  const h = setup({ clip: true });
  h.setBox({ left: 30, top: 100, right: 290, bottom: 400, width: 260, height: 300 });
  h.setTarget({ left: 35, top: 120, bottom: 150, width: 20 });
  h.listeners.get('resize')();
  let p = position(h);
  assert.equal(p['data-dock'], 'below');
  assert.equal(p.style.left, 98);
  assert.equal(p.style['--arrow'], '18px');
  assert.equal(p.style.overflow, 'visible');
  assert.deepEqual(edges(p, 100), [60, 160]);
  h.dock.offsetHeight = 500;
  h.dock.firstElementChild = { offsetHeight: 500, offsetWidth: 180 };
  h.observer.fn();
  p = position(h);
  assert.equal(p.style.maxHeight, 284);
  assert.equal(p.style.overflow, 'auto');
  h.cleanup();
});

test('keeps a phone toolbar inside the offset stage while using viewport height', () => {
  const h = setup();
  h.viewport.width = 390;
  h.setBox({ left: 56, top: 200, right: 390, bottom: 400, width: 334, height: 200 });
  h.setTarget({ left: 170, top: 210, bottom: 240, width: 20 });
  h.dock.offsetWidth = 318;
  // Six title controls extend beyond the CSS width cap, through Back to stub.
  h.dock.firstElementChild = { offsetWidth: 318, offsetHeight: 100, scrollWidth: 6 * 58 + 5 * 4 + 4 };
  h.listeners.get('resize')();
  const p = position(h);
  assert.equal(p.style.maxWidth, 318);
  assert.equal(p.style.overflow, 'auto');
  h.dock.firstElementChild.scrollWidth = 318;
  h.mutations.fn();
  assert.equal(position(h).style.overflow, 'visible');
  assert.equal(p.style.left - 318 / 2 + 56, 64);
  assert.equal(p.style.maxHeight, 584);
  assert.equal(p['data-dock'], 'above');
  assert.deepEqual(edges(p, 100), [-100, 0]);
  h.cleanup();
});

test('hides a missing selection, recovers on mutation, and cleans up observers and listeners', () => {
  const h = setup();
  assert.equal(position(h).style.visibility, 'visible');
  h.setTarget(null);
  h.mutations.fn();
  assert.equal(position(h).style.visibility, 'hidden');
  h.setTarget({ left: 200, top: 400, bottom: 430, width: 60 });
  h.mutations.fn();
  assert.equal(position(h).style.visibility, 'visible');
  assert.equal(position(h).style.left, 222);
  h.cleanup();
  assert.equal(h.observer.disconnected, true);
  assert.equal(h.mutations.disconnected, true);
  assert.equal(h.listeners.size, 0);
  assert.equal(h.viewportListeners.size, 0);
  assert.ok(h.cancelled);
});

test('wheel over a scrolling toolbar leaves native scrolling available and the camera at fit', () => {
  const h = setup({ clip: true });
  h.dock.firstElementChild = { offsetWidth: 500, offsetHeight: 100 };
  h.observer.fn();
  const dock = position(h);
  assert.equal(dock.style.overflow, 'auto');

  const camera = ts.transpileModule(readFileSync(new URL('../src/customer/studio/editor/useCamera.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  const react = { useRef: current => ({ current }), useCallback: fn => fn, useEffect: fn => fn() };
  vm.runInNewContext(camera, { exports, require: () => react, performance, requestAnimationFrame: () => 1, window: { addEventListener() {} } });
  let wheel;
  const area = {
    clientWidth: 320, clientHeight: 600,
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    addEventListener(name, fn) { if (name === 'wheel') wheel = fn; },
  };
  const api = exports.useCamera({ enabled: true, areaRef: { current: area }, matRef: { current: null } });
  const button = { closest: selector => selector === '[data-dock]' ? dock : null };
  let prevented = false;
  const event = { target: button, deltaMode: 0, deltaX: -80, deltaY: 0, preventDefault() { prevented = true; } };
  wheel(event);
  assert.equal(prevented, false);
  assert.equal(api.read().away, false);
  wheel({ ...event, target: area });
  assert.equal(prevented, true);
  assert.equal(api.read().away, true);
  h.cleanup();
});
