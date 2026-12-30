import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = ts.transpileModule(readFileSync(new URL('../src/customer/studio/editor/useCamera.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

class Element {
  constructor(rect = { left: 0, top: 0, width: 800, height: 600 }) {
    this.rect = rect; this.listeners = new Map(); this.dataset = {};
    this.style = { setProperty() {} }; this.clientWidth = rect.width; this.clientHeight = rect.height;
  }
  addEventListener(type, fn) { const listeners = this.listeners.get(type) ?? []; listeners.push(fn); this.listeners.set(type, listeners); }
  removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter(listener => listener !== fn)); }
  emit(type, props = {}) { const event = { target: this, pointerType: 'mouse', clientX: 0, clientY: 0, preventDefault() {}, ...props }; for (const fn of this.listeners.get(type) ?? []) fn(event); }
  closest() { return null; }
  getBoundingClientRect() { return this.rect; }
  querySelectorAll() { return this.children ?? []; }
  appendChild(child) { child.parent = this; (this.children ??= []).push(child); }
  remove() { if (this.parent?.children) this.parent.children = this.parent.children.filter(child => child !== this); }
}

function setup({ edition = 'portrait', editionWidth = 2, selectedWidth, figureWidth = 400, figureHeight = 200 } = {}) {
  const area = new Element(), body = new Element(), world = new Element(), top = new Element(), left = new Element();
  const readout = new Element(); readout.offsetWidth = 100; readout.offsetHeight = 20;
  const fig = new Element({ left: 200, top: 150, width: figureWidth, height: figureHeight });
  fig.dataset.edition = edition;
  body.querySelector = () => fig;
  const bySelector = {
    '[data-cam-body]': body, '[data-cam-world]': world, '[data-cam-top]': top,
    '[data-cam-left]': left, '[data-cam-read]': readout,
  };
  const mat = new Element(); mat.querySelector = selector => bySelector[selector] ?? null;
  const doc = new Element(); doc.querySelector = () => null; doc.createElement = () => new Element();
  const win = new Element(); win.dispatchEvent = () => {}; win.matchMedia = () => ({ matches: true }); win.setTimeout = () => 1; win.clearTimeout = () => {};
  const frames = new Map(); let nextFrame = 0;
  const slots = []; let hookIndex = 0; const pendingEffects = [];
  const sameDeps = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const react = {
    useRef(value) { const i = hookIndex++; return slots[i] ??= { current: value }; },
    useCallback(fn, deps) { const i = hookIndex++; const prior = slots[i]; if (!prior || !sameDeps(prior.deps, deps)) slots[i] = { deps, fn }; return slots[i].fn; },
    useEffect(fn, deps) { const i = hookIndex++; const prior = slots[i]; if (deps === undefined || !prior || !sameDeps(prior.deps, deps)) { slots[i] = { deps, cleanup: prior?.cleanup }; pendingEffects.push({ i, fn }); } },
  };
  const observers = new Set();
  const context = { exports: {}, require: () => react, window: win, document: doc, navigator: { platform: '' }, performance: { now: () => 2000 }, Event: class {},
    ResizeObserver: class { constructor(fn) { this.fn = fn; } observe() { observers.add(this); this.fn(); } disconnect() { observers.delete(this); } },
    requestAnimationFrame: fn => { frames.set(++nextFrame, fn); return nextFrame; }, cancelAnimationFrame: id => frames.delete(id) };
  vm.runInNewContext(source, context);
  const refs = { matRef: { current: mat }, areaRef: { current: area } };
  const render = inputs => {
    hookIndex = 0;
    const api = context.exports.useCamera({ enabled: true, ...refs, ...inputs, numClass: '', onCancelGesture: () => undefined });
    for (const effect of pendingEffects.splice(0)) {
      slots[effect.i].cleanup?.();
      slots[effect.i].cleanup = effect.fn();
    }
    return api;
  };
  const inputs = (version, sizeWidth) => ({ layoutKey: `${version}|mat|${sizeWidth ?? editionWidth}x2`, inchesWide: () => sizeWidth ?? editionWidth });
  const api = render(inputs('v1', selectedWidth));
  const flush = () => { const pending = [...frames.values()]; frames.clear(); pending.forEach(fn => fn(2016)); };
  flush();
  return { area, body, fig, world, top, left, readout, api, render, inputs, flush, resize: () => [...observers].forEach(observer => observer.fn()), cleanup: () => slots.toReversed().forEach(slot => slot?.cleanup?.()) };
}

function assertCalibration(h, expectedPixelsPerInch, xInches = 1, yInches = 0.5) {
  const step = [0.25, 0.5, 1, 2, 5, 10].find(value => value * expectedPixelsPerInch >= 100) ?? 10;
  assert.match(h.body.style.backgroundSize, new RegExp(`^${step * expectedPixelsPerInch}px`));
  assert.ok([...h.top.querySelectorAll()].some(label => label.textContent === '1'), 'top ruler labels use the calibrated inch step');
  h.area.emit('pointermove', { clientX: 200 + xInches * expectedPixelsPerInch, clientY: 150 + yInches * expectedPixelsPerInch });
  h.flush();
  assert.equal(h.readout.textContent, `${xInches.toFixed(2)} × ${yInches.toFixed(2)} in`);
}

test('portrait, landscape and custom selected widths calibrate ruler and cursor together', () => {
  for (const config of [
    { edition: 'portrait', editionWidth: 2, figureWidth: 400, figureHeight: 600 },
    { edition: 'landscape', editionWidth: 3, figureWidth: 450, figureHeight: 300 },
    { edition: 'portrait', editionWidth: 2, selectedWidth: 3.5, figureWidth: 420, figureHeight: 240 },
  ]) {
    const h = setup(config);
    assertCalibration(h, config.figureWidth / (config.selectedWidth ?? config.editionWidth));
    h.cleanup();
  }
});

test('same camera recalibrates selected sizes and same-aspect bounds changes without a version change, then clears to edition width', () => {
  const h = setup({ edition: 'portrait', editionWidth: 2, figureWidth: 400, figureHeight: 600 });
  assertCalibration(h, 200);

  // The editor key includes the selected dimensions; changing only the selection restarts measurement.
  h.fig.rect = { ...h.fig.rect, width: 500, height: 750 };
  h.api = h.render(h.inputs('v1', 2.5));
  assertCalibration(h, 200);

  // Keep the version and selected width, but resize the figure at the same aspect ratio.
  h.fig.rect = { ...h.fig.rect, width: 600, height: 900 };
  h.api = h.render(h.inputs('v1', 2.5));
  h.resize();
  assertCalibration(h, 240);

  // Clearing the selection falls back to the selected edition's 2-inch measurement.
  h.api = h.render(h.inputs('v1', undefined));
  assertCalibration(h, 300);
  h.cleanup();
});

test('Editor passes selected width and dimensions in the camera layout key', () => {
  const editor = readFileSync(new URL('../src/customer/studio/editor/Editor.tsx', import.meta.url), 'utf8');
  assert.match(editor, /const printWidth = selectedSize\?\.widthIn \?\? inchesWide\(legacyEdition \?\? ""\)/);
  assert.match(editor, /layoutKey: `\$\{stub\?\.currentVersionId\}\|\$\{stub\?\.material\}\|\$\{printWidth\}x\$\{printHeight\}`/);
  assert.match(editor, /inchesWide: \(measuredEdition\) => selectedSize\?\.widthIn \?\? inchesWide\(measuredEdition\)/);
});

test('clearing the selected size keeps edition inches and zoom scales the ruler and readout together', () => {
  const legacy = setup({ edition: 'landscape', editionWidth: 3, figureWidth: 450, figureHeight: 300 });
  assertCalibration(legacy, 150);
  legacy.api.zoomBy(2);
  const [, camX, camY, scale] = legacy.world.style.transform.match(/translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/);
  legacy.fig.rect = { left: Number(camX) + 200 * Number(scale), top: Number(camY) + 150 * Number(scale), width: 450 * Number(scale), height: 300 * Number(scale) };
  legacy.flush();
  assert.match(legacy.body.style.backgroundSize, /^150px/);
  assert.equal(legacy.api.read().s, 2);
  legacy.area.emit('pointermove', { clientX: Number(camX) + 350 * Number(scale), clientY: Number(camY) + 225 * Number(scale) }); legacy.flush();
  assert.equal(legacy.readout.textContent, '1.00 × 0.50 in');
  legacy.cleanup();
});

test('a temporary zero-width figure does not replace the last finite ruler calibration', () => {
  const h = setup({ edition: 'portrait', editionWidth: 2, figureWidth: 400, figureHeight: 200 });
  const prior = h.body.style.backgroundSize;
  h.fig.rect = { ...h.fig.rect, width: 0 };
  h.fig.dataset.edition = 'landscape';
  h.flush();
  assert.equal(h.body.style.backgroundSize, prior);
  assert.doesNotMatch(h.body.style.backgroundSize, /NaN|Infinity/);
  h.cleanup();
});

test('folding a panel away from fit preserves resize compensation across rerenders', () => {
  const h = setup({ selectedWidth: 2.5 });
  h.api.zoomBy(2); // reduced motion makes this immediate
  h.flush();
  const before = h.world.style.transform;
  // The fold changes the available area before the new observer notification.
  h.area.clientWidth = 1000;
  h.api = h.render(h.inputs('v1', 2.5)); // editor creates a fresh width callback
  h.resize();
  const parse = transform => transform.match(/translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/).slice(1).map(Number);
  const [x, y, scale] = parse(before);
  const [afterX, afterY, afterScale] = parse(h.world.style.transform);
  assert.equal(afterX, x - 100 * scale);
  assert.equal(afterY, y);
  assert.equal(afterScale, scale);
  h.cleanup();
});

test('measurements use the latest width callback without restarting the observer', () => {
  const h = setup({ selectedWidth: 2 });
  assertCalibration(h, 200);
  const inputs = h.inputs('v1', 2);
  h.api = h.render({ ...inputs, inchesWide: () => 4 });
  h.resize();
  assertCalibration(h, 100);
  h.cleanup();
});
