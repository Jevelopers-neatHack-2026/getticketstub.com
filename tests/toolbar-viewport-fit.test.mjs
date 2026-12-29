import { execFileSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = ts.transpileModule(readFileSync(new URL('../src/customer/studio/editor/Dock.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText;

function setup({ clip = false, headerBottom = 0 } = {}) {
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
  const header = { current: { getBoundingClientRect: () => ({ bottom: headerBottom }) } };
  const container = { current: box };
  const react = { useRef: () => ({ current: dock }), useState: () => [state, fn => { state = typeof fn === 'function' ? fn(state) : fn; }], useLayoutEffect: fn => { effect = fn; } };
  const exports = {};
  vm.runInNewContext(source, { exports, require: name => name === 'react' ? react : name.endsWith('.css') ? { default: { dock: 'dock' } } : { jsx: (type, props) => ({ type, props }) }, window: win,
    ResizeObserver: class { constructor(fn) { observer = { fn, nodes: [], observe(node) { this.nodes.push(node); }, disconnect() { this.disconnected = true; } }; return observer; } },
    MutationObserver: class { constructor(fn) { mutations = { fn, observe() {}, disconnect() { this.disconnected = true; } }; return mutations; } },
    performance: { now: () => 0 }, requestAnimationFrame: () => ++raf, cancelAnimationFrame: id => { cancelled = id; } });
  const render = () => exports.DockedToolbar({ container, header, active: true, track: 'a', clip, children: null });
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
  assert.deepEqual(edges(p, 100), [60, 160]);
  h.dock.offsetHeight = 500;
  h.observer.fn();
  p = position(h);
  assert.equal(p.style.maxHeight, 284);
  h.cleanup();
});

test('keeps a phone toolbar inside the offset stage while using viewport height', () => {
  const h = setup();
  h.viewport.width = 390;
  h.setBox({ left: 56, top: 200, right: 390, bottom: 400, width: 334, height: 200 });
  h.setTarget({ left: 170, top: 210, bottom: 240, width: 20 });
  h.dock.offsetWidth = 318;
  h.listeners.get('resize')();
  const p = position(h);
  assert.equal(p.style.maxWidth, 318);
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
  const dock = position(h);
  dock.firstElementChild = { clientWidth: 304, scrollWidth: 500, clientHeight: 100, scrollHeight: 100 };

  const camera = ts.transpileModule(readFileSync(new URL('../src/customer/studio/editor/useCamera.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  const react = { useRef: current => ({ current }), useCallback: fn => fn, useEffect: fn => fn() };
  vm.runInNewContext(camera, { exports, require: () => react, performance, requestAnimationFrame: () => 1, document: { addEventListener() {} }, window: { addEventListener() {} } });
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
  dock.firstElementChild.scrollWidth = 304;
  dock.firstElementChild.scrollHeight = 200;
  wheel(event);
  assert.equal(prevented, false);
  wheel({ ...event, target: area });
  assert.equal(prevented, true);
  assert.equal(api.read().away, true);
  h.cleanup();
});

test('phone scroll reserves the sticky header and hides the dock until the stage returns', () => {
  const h = setup({ headerBottom: 56 });
  const scroll = top => {
    h.setBox({ left: 0, right: 320, top, bottom: top + 200 });
    h.setTarget({ left: 120, width: 80, top: top + 30, bottom: top + 60 });
    h.listeners.get('scroll')();
    return position(h);
  };
  assert.equal(scroll(-144).style.visibility, 'hidden');
  const p = scroll(-80);
  assert.equal(p.style.visibility, 'visible');
  assert.equal(p.style.top - 80, 64);
  assert.equal(p.style.maxHeight, 528);
  assert.equal(scroll(600).style.visibility, 'hidden');
  assert.equal(scroll(300).style.visibility, 'visible');
  h.viewport.offsetTop = 120;
  h.viewportListeners.get('scroll')();
  assert.equal(position(h).style.maxHeight, 584);
  assert.equal(scroll(-80).style.visibility, 'hidden');
  h.cleanup();
});

test('the notch belongs to the stationary dock on both sides of the scrolling toolbar', () => {
  const h = setup();
  const css = readFileSync(new URL('../src/customer/studio/editor/overlays.module.css', import.meta.url), 'utf8');
  for (const top of [20, 500]) {
    h.setTarget({ left: 120, width: 80, top, bottom: top + 30 });
    h.listeners.get('resize')();
    const p = position(h);
    assert.equal(p.className, 'dock');
    assert.equal(p.style.overflow, undefined);
    assert.equal(p.style['--arrow'], '90px');
  }
  assert.match(css, /\.dock::after\s*\{[^}]*left: var\(--arrow[^}]*bottom: -5px/);
  assert.match(css, /\.dock\[data-dock="below"\]::after\s*\{[^}]*top: -5px/);
  assert.match(css, /\.toolbar\s*\{[^}]*max-height: inherit[^}]*overflow: auto/);
  h.cleanup();
});

// Set CHROME_BIN to run the layout check without adding a browser dependency.
test('scrolling to Back to stub leaves the painted notch over the selected field', { skip: !process.env.CHROME_BIN }, () => {
  const css = readFileSync(new URL('../src/customer/studio/editor/overlays.module.css', import.meta.url), 'utf8');
  const html = `<!doctype html><style>
    * { box-sizing: border-box; --desk-paper-raised: white; }
    .dock { position: absolute; width: 318px; left: 64px; top: 160px; --arrow: 140px; }
    [role=toolbar] { display: grid; grid-auto-flow: column; gap: 4px; height: 60px; }
    ${css}
  </style>
  <div class="dock"><div class="toolbar"><div role="toolbar">
    ${'<button></button>'.repeat(5)}<button>Back to stub</button>
  </div></div></div>
  <script>
    const dock = document.querySelector('.dock');
    const controls = dock.firstElementChild;
    const last = document.querySelector('button:last-child');
    const results = [];
    for (const side of ['above', 'below']) {
      dock.dataset.dock = side;
      for (const end of [false, true]) {
        controls.scrollLeft = end ? controls.scrollWidth : 0;
        const box = dock.getBoundingClientRect();
        const y = side === 'above' ? box.bottom + 4 : box.top - 4;
        results.push(document.elementFromPoint(204, y) === dock &&
          (last.getBoundingClientRect().right <= box.right) === end);
      }
    }
    document.body.textContent = results.join(',');
  </script>`;
  const dom = execFileSync(process.env.CHROME_BIN, ['--headless', '--dump-dom', 'data:text/html,' + encodeURIComponent(html)], { encoding: 'utf8', timeout: 30000 });
  assert.match(dom, /<body>true,true,true,true<\/body>/);
});
