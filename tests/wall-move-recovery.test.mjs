import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import postcss from 'postcss';
import { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';

function harness() {
  let index = 0, dirty = false, tree, nextTimer = 0, writable = true;
  const cells = [], timers = new Map(), events = [], sounds = [], announcements = [];
  let saved = { id: 'one', event: { title: 'Show', city: '', type: 'show' }, wallX: 10, wallY: 20, wallAngle: 3, material: 'digital' };
  const react = {
    useState(initial) { const i = index++; if (!(i in cells)) cells[i] = typeof initial === 'function' ? initial() : initial; return [cells[i], value => { cells[i] = typeof value === 'function' ? value(cells[i]) : value; dirty = true; }]; },
    useRef(initial) { const i = index++; return cells[i] ??= { current: initial }; },
    useMemo(fn) { index++; return fn(); },
    useCallback(fn) { index++; return fn; },
    useEffect(fn, deps) { const i = index++; const prev = cells[i]; if (!prev || !deps || deps.some((v, j) => v !== prev.deps?.[j])) { prev?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; } },
  };
  const jsx = (type, props) => ({ type, props });
  const primitive = new Proxy({}, { get: (_, key) => key === 'chrome' ? {} : key });
  const timeout = fn => { const id = ++nextTimer; timers.set(id, fn); return id; };
  const modules = {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'next/navigation': { useRouter: () => ({}) },
    '@/customer/pages/useMounted': { useMounted: () => true },
    '@/customer/account/useAccount': { useAccount: () => ({ status: 'out' }) },
    '@/customer/studio/store': { loadWall: () => [saved], saveWall: () => true, upsertStub: s => { if (!writable) return false; saved = structuredClone(s); return true; } },
    '@/customer/studio/feedback': { play: name => sounds.push(name), haptic() {} },
    '@/customer/a11y/announce': { announce: text => announcements.push(text) },
    '@/customer/flows/events': { flow: (name, data) => events.push({ name, ...data }) },
    './placement': { dealMissing: stubs => ({ stubs, placed: [] }), freshAngle: () => 9 },
    '@/customer/studio/types': { MATERIALS: [] }, '@/customer/pages/commerce': { FINISHES: [] },
  };
  const exported = {};
  const source = ts.transpileModule(readFileSync(new URL('../src/app/wall/WallClient.tsx', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  vm.runInNewContext(source, { exports: exported, require: name => name.endsWith('.css') ? { default: {} } : modules[name] ?? primitive, document: { querySelector: () => element }, CSS: { escape: id => id }, window: { addEventListener() {}, removeEventListener() {}, setTimeout: timeout }, localStorage: { getItem: () => null }, setTimeout: timeout, clearTimeout: id => timers.delete(id), Date, Math, structuredClone });
  function render() { do { dirty = false; index = 0; tree = exported.default({ emailSent: false }); } while (dirty); return tree; }
  function nodes(node) { if (Array.isArray(node)) return node.flatMap(nodes); if (!node || typeof node !== 'object') return []; return [node, ...nodes(node.props?.children)]; }
  function button() { return nodes(render()).find(n => n.props?.['data-stub-id'] === 'one'); }
  function area() { return nodes(render()).find(n => n.props?.['data-stub-area'] !== undefined); }
  function canvas() { return nodes(render()).find(n => n.props?.layoutKey !== undefined).props; }
  function message() { return canvas().notice ?? ''; }
  const style = { values: {}, setProperty(k, v) { this.values[k] = v; }, removeProperty(k) { delete this.values[k]; } };
  const element = { style, dataset: {}, closest() { return this; }, setPointerCapture() {}, releasePointerCapture() {}, focus() { this.focused = true; }, focused: true };
  function key(key, shiftKey = false) { button().props.onKeyDown({ key, shiftKey, preventDefault() {} }); render(); }
  function drag(dx, dy) { const b = button(); const event = (x, y) => ({ button: 0, pointerId: 1, clientX: x, clientY: y, currentTarget: element }); b.props.onPointerDown(event(0, 0)); b.props.onPointerMove(event(dx, dy)); b.props.onPointerUp(event(dx, dy)); render(); }
  return { key, drag, area, button, canvas, message, element, events, sounds, announcements, saved: () => saved, refuse: () => writable = false, allow: () => writable = true, flush: () => { const pending = [...timers.values()]; timers.clear(); pending.forEach(fn => fn()); }, unmount: () => cells.forEach(c => c?.cleanup?.()) };
}

test('drag restores the last saved position and angle on repeated refusals and recovers', () => {
  const h = harness();
  h.drag(20, 15); assert.equal(h.saved().wallX, 30); assert.equal(h.saved().wallAngle, 9);
  h.refuse(); h.drag(40, 30); h.drag(50, 40);
  assert.equal(h.area().props.style['--x'], '30px'); assert.equal(h.area().props.style['--y'], '35px'); assert.equal(h.area().props.style['--angle'], '9deg');
  assert.equal(h.element.style.values['--x'], '30px'); assert.equal(h.element.style.values['--y'], '35px'); assert.equal(h.element.style.values['--angle'], '9deg');
  assert.equal(h.element.style.values['--drag-x'], undefined);
  assert.equal(h.element.style.values['--drag-y'], undefined);
  assert.equal(h.element.dataset.drag, undefined);
  assert.match(h.message(), /couldn.t save/i); assert.match(h.announcements.at(-1), /try again/i); assert.equal(h.element.focused, true);
  assert.equal(h.sounds.filter(x => x === 'pin').length, 1);
  h.allow(); h.drag(12, 0); assert.equal(h.saved().wallX, 42); assert.doesNotMatch(h.message(), /couldn.t save/i);
  assert.deepEqual(h.events.filter(e => e.name === 'wall_reorder').map(e => e.storage), ['ok', 'failed', 'failed', 'ok']);
});

test('keyboard refusals retain saved position, announce each failure, aggregate and recover', () => {
  const h = harness(); h.key('ArrowRight'); assert.equal(h.saved().wallX, 22);
  h.refuse(); h.key('ArrowDown', true); h.key('ArrowDown');
  assert.equal(h.area().props.style['--x'], '22px'); assert.equal(h.area().props.style['--y'], '20px');
  assert.equal(h.announcements.filter(x => /couldn.t save/i.test(x)).length, 2); assert.match(h.message(), /try again/i);
  h.allow(); h.key('ArrowDown', true); assert.equal(h.saved().wallY, 68); assert.doesNotMatch(h.message(), /couldn.t save/i);
  h.flush(); assert.deepEqual(h.events.filter(e => e.name === 'wall_reorder').map(e => e.storage), ['failed']);
  h.key('ArrowLeft'); h.flush(); assert.equal(h.events.filter(e => e.name === 'wall_reorder').at(-1).storage, 'ok');
});

test('unmount flushes a pending keyboard telemetry timer once', () => {
  const h = harness(); h.key('ArrowRight'); h.unmount(); h.flush();
  assert.equal(h.events.filter(e => e.name === 'wall_reorder').length, 1);
  assert.equal(h.events.filter(e => e.name === 'wall_reorder')[0].storage, 'ok');
});

function canvasHarness(native, board) {
  let index = 0, dirty = false, tree, effects = [], target = null;
  const cells = [], listeners = new Map();
  const root = { style: {}, setAttribute() {}, removeAttribute() {} };
  const stage = { style: {}, querySelector: () => null, requestFullscreen: () => { document.fullscreenElement = stage; return Promise.resolve(); } };
  const document = { fullscreenEnabled: native, fullscreenElement: null, documentElement: root, addEventListener: (n, f) => listeners.set(n, f), removeEventListener: n => listeners.delete(n), exitFullscreen: () => { document.fullscreenElement = null; listeners.get('fullscreenchange')?.(); return Promise.resolve(); } };
  document.querySelector = selector => board?.navigation?.[selector] ?? null;
  const cam = { scale: () => 1, panning: { current: false }, touched: { current: false }, measure() {}, fitNow() {}, fit() {}, zoomBy() {} };
  const react = {
    useState(initial) { const i = index++; if (!(i in cells)) cells[i] = initial; return [cells[i], v => { cells[i] = v; dirty = true; }]; },
    useRef(initial) { const i = index++; return cells[i] ??= { current: initial }; },
    useCallback(fn) { index++; return fn; },
    useEffect(fn, deps) { const i = index++; const prev = cells[i]; if (!prev || !deps || deps.some((v, j) => v !== prev.deps?.[j])) effects.push(() => { prev?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; }); },
  };
  const jsx = (type, props) => ({ type, props });
  react.useLayoutEffect = react.useEffect;
  const modules = { react, 'react/jsx-runtime': { jsx, jsxs: jsx }, '@/customer/studio/feedback': { play() {}, useMuted: () => [false, () => {}] }, '@/customer/desk/icons': {}, '@/customer/a11y/announce': { setLiveRegionTarget: value => { target = value; } }, './chrome': { chrome: {} }, './useBoardCamera': { MIN_SCALE: 0.2, useBoardCamera: () => cam } };
  if (board) board.message.dataset ??= {};
  const exported = {};
  const source = ts.transpileModule(readFileSync(new URL('../src/app/wall/Canvas.tsx', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  class Observer {
    constructor(callback) { this.callback = callback; this.native = board?.nativeObserver && new board.nativeObserver(callback); }
    targets = [];
    observe(el, options) {
      if (this.native && el instanceof board.domNode) this.native.observe(el, options);
      else { el.changed = this.callback; this.targets.push(el); }
    }
    disconnect() {
      this.native?.disconnect();
      for (const el of this.targets) if (el.changed === this.callback) delete el.changed;
    }
  }
  const window = Object.assign(new EventTarget(), { innerWidth: 800, innerHeight: 600, setTimeout: () => 1 });
  vm.runInNewContext(source, { ResizeObserver: Observer, MutationObserver: Observer, exports: exported, require: name => name.endsWith('.css') ? { default: {} } : modules[name], document, window, requestAnimationFrame: () => 1, cancelAnimationFrame() {}, clearTimeout() {} });
  let messageRef;
  function render(notice, overlay, noticeRevision) {
    do {
      index = 0;
      dirty = false;
      effects = [];
      tree = exported.Canvas({ label: 'wall', layoutKey: '', notice, overlay, noticeRevision, children: 'stub' });
      tree.props.ref.current = stage;
      if (board) {
        if (messageRef) messageRef.current = null;
        for (const { props } of nodes(tree)) {
          if (props?.['data-lost'] !== undefined) props.ref.current = board.area;
          if (props?.children === 'Back to your stubs' && props.ref) props.ref.current = board.back;
          if (notice && props?.children === notice && props.ref) {
            messageRef = props.ref;
            messageRef.current = board.message;
          }
        }
      }
      const pending = effects;
      effects = [];
      pending.forEach(fn => fn());
    } while (dirty);
    return tree;
  }
  function nodes(node) { if (Array.isArray(node)) return node.flatMap(nodes); if (!node || typeof node !== 'object') return []; return [node, ...nodes(node.props?.children)]; }
  return { render, stage, window, cam, target: () => target, async enter() { const t = render(); t.props.onKeyDown({ key: 'F', target: { closest: () => null }, preventDefault() {} }); await Promise.resolve(); render(); }, exit() { const t = render(); nodes(t).find(n => n.props?.['aria-label'] === 'Exit fullscreen').props.onClick(); render(); }, unmount() { cells.forEach(c => c?.cleanup?.()); }, nodes };
}

function shortWall(narrowHeight, stubY, toolbarBottom = 68, wall, popovers = false) {
  const headerHeight = 500;
  let scroll = headerHeight, cap = 340;
  const header = {};
  const parent = { children: [header] };
  const areaTop = () => headerHeight + (parseFloat(h.stage.style.marginTop) || 0) - scroll;
  const stub = { getBoundingClientRect: () => ({ left: 140, right: 200, top: areaTop() + stubY, bottom: areaTop() + stubY + 20 }) };
  const area = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => ({ left: 0, right: 340, top: areaTop(), bottom: areaTop() + 440 }),
    querySelector: () => stub,
  });
  const message = { style: { setProperty(_, value) { cap = parseFloat(value); } }, offsetLeft: 18, get offsetWidth() { return Math.min(340, cap); }, get offsetHeight() { return cap < 200 ? narrowHeight : 63; }, get offsetTop() { return (this.open ? 160 : 440) - 18 - this.offsetHeight; } };
  if (popovers) {
    message.showPopover = () => { message.open = true; };
    message.hidePopover = () => { message.open = false; };
  }
  const h = canvasHarness(false, { area, message });
  parent.children.push(h.stage);
  h.stage.parentElement = parent;
  h.stage.querySelector = () => ({ getBoundingClientRect: () => ({ left: 230, bottom: areaTop() + toolbarBottom }) });
  h.cam.reframe = (_fromX, fromY, _toX, toY) => { stubY += toY - fromY; };
  h.cam.scale = () => 0.2;
  h.window.innerWidth = 340; h.window.innerHeight = 160;
  h.window.visualViewport = Object.assign(new EventTarget(), { width: 340, height: 160, offsetLeft: 0, offsetTop: 0 });
  h.window.scrollBy = ({ top }) => { scroll = Math.max(0, scroll + top); };
  function show() {
    const { notice, overlay, noticeRevision } = wall?.canvas() ?? { notice: 'Could not save. Try again.' };
    h.render(notice, overlay, noticeRevision);
  }
  show();
  const bounds = () => { const [dx, dy] = message.style.translate.split(' ').map(parseFloat); return { left: 18 + dx, right: 18 + dx + message.offsetWidth, top: areaTop() + message.offsetTop + dy, bottom: areaTop() + message.offsetTop + dy + message.offsetHeight }; };
  return { h, header, area, stub, bounds, areaTop, show };
}

test('short viewport wraps beside the focused stub at the actual camera scale', () => {
  const wall = shortWall(80, 105);
  const box = wall.bounds(), focus = wall.stub.getBoundingClientRect();
  assert.ok(box.top >= 0 && box.bottom <= 160);
  assert.ok(box.right <= focus.left - 1.2 || box.left >= focus.right + 1.2);
});

for (const popovers of [false, true]) {
  test(`a refused arrow reveals focus between toolbar and notice when neither column fits (popover ${popovers})`, () => {
    const wall = harness();
    wall.refuse();
    wall.key('ArrowDown');
    const { area, stub, bounds } = shortWall(180, 105, 68, wall, popovers);
    const focus = stub.getBoundingClientRect();
    area.changed(); // The camera transform triggers placement again.
    assert.deepEqual(stub.getBoundingClientRect(), focus);
    assert.ok(focus.top - 1.2 >= 68);
    assert.ok(focus.bottom + 1.2 <= bounds().top);
    assert.ok(bounds().bottom <= 160);
  });
}

test('short viewport reserves space and scrolls notice and focus together when columns cannot fit', () => {
  const wall = shortWall(180, 65, 125);
  const box = wall.bounds(), focus = wall.stub.getBoundingClientRect();
  assert.ok(box.top >= 0 && box.bottom <= 160);
  assert.ok(focus.top >= 1.2 && focus.bottom <= 158.8);
  assert.ok(box.bottom <= focus.top - 1.2);
  assert.ok(parseFloat(wall.h.stage.style.marginTop) > 0);
});

for (const method of ['arrow', 'drag']) {
  test(`a second refused ${method} move reveals the scrolled-away notice without a focus change`, () => {
    const wall = harness();
    const move = () => method === 'arrow' ? wall.key('ArrowDown') : wall.drag(30, 0);
    wall.refuse();
    move();
    const { h, stub, bounds, show } = shortWall(180, 65, 125, wall);
    assert.ok(bounds().top >= 0);
    h.window.scrollBy({ top: 75 });
    h.window.dispatchEvent(new Event('scroll'));
    show();
    assert.ok(bounds().bottom < 0, 'ordinary scrolling and rendering leave the notice offscreen');
    assert.ok(stub.getBoundingClientRect().top > 0);
    move();
    show();
    const focus = stub.getBoundingClientRect();
    assert.ok(bounds().top >= 0 && bounds().bottom <= focus.top - 1.2, 'the refusal reveals the error above focus');
    assert.ok(focus.bottom <= 158.8);

    for (const top of [-500, 600]) {
      h.window.scrollBy({ top });
      h.window.dispatchEvent(new Event('scroll'));
      show();
      const away = stub.getBoundingClientRect();
      assert.ok(top < 0 ? away.top > 160 : away.bottom < 0);
      move();
      show();
      const restored = stub.getBoundingClientRect();
      assert.ok(bounds().top >= 0 && bounds().bottom <= restored.top - 1.2);
      assert.ok(restored.bottom <= 158.8);
    }
  });
}

for (const [side, stubY, step] of [['above', 65, 1], ['below', 355, -1]]) {
  test(`small scrolls keep moving the page with the save error ${side} the focused stub`, () => {
    const { h, area, areaTop, bounds } = shortWall(180, stubY, 125);
    const initial = areaTop();
    for (let i = 1; i <= 15; i++) {
      h.window.scrollBy({ top: step });
      h.window.dispatchEvent(new Event('scroll'));
      h.window.visualViewport.dispatchEvent(new Event('scroll'));
      area.changed();
      assert.equal(areaTop(), initial - i * step);
      const box = bounds();
      if (i <= 10) assert.ok(box.top >= 0 && box.bottom <= 160);
      assert.ok(side === 'above' ? box.bottom <= areaTop() : box.top >= areaTop() + 440);
    }
    area.dispatchEvent(new Event('focusin'));
    assert.equal(areaTop(), initial, 'a new focus can reveal the notice and stub together');
  });
}

test('a header growing above the board repositions a visible error without scrolling', () => {
  const wall = clippedWall(0, 0, 340, 340);
  const header = {}, parent = { children: [header] };
  parent.children.push(wall.stage);
  wall.stage.parentElement = parent;
  wall.retry();
  wall.show();
  wall.shift(52);
  header.changed?.();
  assert.ok(wall.bounds().bottom <= wall.viewport.height);
});

function checkShortFullscreen(native, initialScale, width, targetHeight, resizeSource) {
  const mode = native ? 'native' : 'CSS';
  const name = resizeSource
    ? `${mode} fullscreen ${resizeSource} resize clears the focus ring with the save notice already open`
    : `${width}x${targetHeight} ${mode} fullscreen at ${initialScale * 100}% keeps the whole stub and focus ring visible`;
  test(name, async () => {
    let height = resizeSource ? 300 : targetHeight;
    let centerX = width / 2, centerY = resizeSource ? 144.5 : initialScale === 1 ? height / 2 : 120;
    let cap = width - 36, scale = initialScale;
    const stub = { getBoundingClientRect: () => ({
      left: centerX - 115 * scale, right: centerX + 115 * scale,
      top: centerY - 48 * scale, bottom: centerY + 48 * scale,
    }) };
    const area = Object.assign(new EventTarget(), {
      getBoundingClientRect: () => ({ left: 0, right: width, top: 0, bottom: height }),
      querySelector: () => stub,
    });
    const message = {
      style: { setProperty(_, value) { cap = parseFloat(value); } },
      offsetLeft: 18,
      get offsetWidth() { return Math.min(width - 36, cap); },
      get offsetHeight() { return cap < 200 ? 170 : this.dataset.compact ? 43 : 63; },
      get offsetTop() { return height - 18 - this.offsetHeight; },
    };
    const h = canvasHarness(native, { area, message });
    const toolbar = { left: width - 270, right: width - 18, bottom: 72 };
    h.stage.querySelector = selector => selector === '[role="toolbar"]' ? { getBoundingClientRect: () => toolbar } : null;
    Object.assign(h.window, { innerWidth: width, innerHeight: height });
    if (resizeSource === 'visual viewport') {
      h.window.visualViewport = Object.assign(new EventTarget(), { offsetLeft: 0, offsetTop: 0, width, height });
    }
    h.cam.scale = () => scale;
    h.cam.reframe = (fromX, fromY, toX, toY, factor) => {
      centerX = toX + (centerX - fromX) * factor;
      centerY = toY + (centerY - fromY) * factor;
      scale = Math.max(0.2, scale * factor);
    };
    await h.enter();
    assert.equal(h.render().props['data-fs'], native ? 'native' : 'css');
    h.render('Couldn’t save that move. Check your browser storage and try again.');
    if (resizeSource) {
      assert.equal(centerY, 144.5, 'the notice initially fits without moving the stub');
      height = targetHeight;
      h.window.innerHeight = height;
      const viewport = h.window.visualViewport;
      if (viewport) viewport.height = height;
      (viewport ?? h.window).dispatchEvent(new Event('resize'));
    }
    area.changed();
    const [dx, dy] = message.style.translate.split(' ').map(parseFloat);
    const y = message.offsetTop + dy;
    assert.ok(message.offsetLeft + dx >= 0 && message.offsetLeft + dx + message.offsetWidth <= width);
    assert.ok(y >= toolbar.bottom && y + message.offsetHeight <= height);
    const focus = stub.getBoundingClientRect();
    const ring = 6 * scale;
    assert.ok(focus.left - ring >= 0 && focus.right + ring <= width);
    assert.ok(focus.top - ring >= toolbar.bottom && focus.bottom + ring <= y);
    assert.ok(initialScale === 1 ? scale < 1 : scale === initialScale);
    assert.ok(scale >= 0.2);
    assert.equal(message.dataset.compact, height === 150 ? 'true' : undefined);
    if (resizeSource) {
      centerY = 144.5;
      area.changed();
      assert.equal(centerY, 144.5, 'a camera transform for an ordinary pan stays passive');
    }
  });
}

for (const native of [true, false]) {
  checkShortFullscreen(native, 0.2, 320, 180);
  checkShortFullscreen(native, 1, 320, 180);
  checkShortFullscreen(native, 1, 280, 150);
  for (const source of ['window', 'visual viewport']) checkShortFullscreen(native, 0.35, 320, 180, source);

  for (const focus of ['stub', 'cork']) {
    test(`lost board in short ${native ? 'native' : 'CSS'} fullscreen clears both controls with ${focus} focus`, async () => {
      const wall = harness();
      wall.refuse();
      wall.key('ArrowRight');
      let left = 137, top = 110, focused = true, cap = 284;
      const stub = { getBoundingClientRect: () => ({ left, right: left + 46, top, bottom: top + 19 }) };
      const area = Object.assign(new EventTarget(), {
        dataset: { lost: 'false' },
        getBoundingClientRect: () => ({ left: 0, right: 320, top: 0, bottom: h.window.innerHeight }),
        querySelector: () => focused ? stub : null,
      });
      const toolbar = { left: 50, right: 302, top: 22, bottom: 72 };
      const back = {
        dataset: {},
        height: 44,
        get offsetTop() { return h.window.innerHeight - (this.dataset.compact ? 12 : 26) - this.height; },
        getBoundingClientRect() {
          const x = this.dataset.compact ? 228 : 80;
          return { top: this.offsetTop, bottom: this.offsetTop + this.height, left: x, right: x + (this.dataset.compact ? 80 : 160) };
        },
      };
      const message = {
        style: { setProperty(_, value) { cap = parseFloat(value); } },
        offsetLeft: 18,
        get offsetWidth() { return Math.min(284, cap); },
        get offsetHeight() { return back.dataset.compact ? 70 : cap < 200 ? 170 : 63; },
        get offsetTop() {
          const inset = back.dataset.compact ? 12 : area.dataset.lost === 'true' ? 80 : 18;
          return h.window.innerHeight - inset - this.offsetHeight;
        },
      };
      const h = canvasHarness(native, { area, message, back });
      h.stage.querySelector = selector => selector === '[role="toolbar"]' ? { getBoundingClientRect: () => toolbar } : null;
      Object.assign(h.window, { innerWidth: 320, innerHeight: 180 });
      h.cam.scale = () => 0.2;
      h.cam.reframe = (fromX, fromY, toX, toY) => { left += toX - fromX; top += toY - fromY; };
      await h.enter();
      h.render(wall.message());
      focused = focus === 'stub';
      if (!focused) area.dispatchEvent(new Event('focusin'));
      left = 360;
      area.dataset.lost = 'true';
      area.changed();

      function checkBounds() {
        const [dx, dy] = message.style.translate.split(' ').map(parseFloat);
        const x = message.offsetLeft + dx, y = message.offsetTop + dy;
        const right = x + message.offsetWidth, bottom = y + message.offsetHeight;
        const button = back.getBoundingClientRect();
        assert.ok(x >= 0 && right <= 320 && bottom <= h.window.innerHeight);
        assert.ok(y >= toolbar.bottom, 'notice clears toolbar');
        assert.ok(bottom <= button.top - 5 || right <= button.left - 5, 'notice clears Back and its ring');
        assert.ok(button.top - 5 >= toolbar.bottom && button.bottom + 5 <= h.window.innerHeight);
        assert.equal(left, 360, 'placement leaves the camera where the user panned');
      }
      checkBounds();
      h.window.innerHeight = 320;
      h.window.dispatchEvent(new Event('resize'));
      checkBounds();
      assert.equal(back.dataset.compact, undefined, 'stack again when there is room');
      back.height = 65;
      back.changed();
      checkBounds();
      back.height = 44;
      h.window.innerHeight = 180;
      h.window.dispatchEvent(new Event('resize'));
      checkBounds();
      h.render(null);
      assert.equal(back.dataset.compact, undefined, 'retry restores the ordinary Back button');
      assert.equal(back.changed, undefined);
    });
  }

  test(`fullscreen ${native ? 'native' : 'fallback'} keeps the notice and live region in the stage through retry`, async () => {
    const h = canvasHarness(native);
    await h.enter();
    assert.equal(h.target(), h.stage);
    const failed = h.render('Could not save. Try again.');
    assert.equal(failed.props['data-fs'], native ? 'native' : 'css');
    const notice = h.nodes(failed).find(n => n.props?.children === 'Could not save. Try again.');
    assert.ok(notice);
    const world = h.nodes(failed).find(n => n.props?.['data-cam-world'] !== undefined);
    assert.ok(!h.nodes(world).includes(notice));
    assert.ok(!h.nodes(h.render(null)).some(n => n.props?.children === 'Could not save. Try again.'));
    h.exit();
    assert.equal(h.target(), null);
    await h.enter();
    h.unmount();
    assert.equal(h.target(), null);
  });
}

test('a floating notice clears the measured wrapped Back button on an ordinary lost board', () => {
  const width = 192, height = 440, left = 72;
  let cap = width, floating = false;
  const area = Object.assign(new EventTarget(), {
    dataset: { lost: 'true' },
    getBoundingClientRect: () => ({ left, right: left + width, top: 0, bottom: height }),
    querySelector: () => null,
  });
  const back = { dataset: {}, get offsetTop() { return height - 26 - 65; } };
  const message = {
    style: { setProperty(_, value) { cap = parseFloat(value); } },
    offsetLeft: 18,
    get offsetWidth() { return cap; },
    get offsetHeight() { return cap <= width ? 83 : 63; },
    get offsetTop() { return (floating ? h.window.innerHeight : height) - 80 - this.offsetHeight; },
    showPopover() { floating = true; },
    hidePopover() { floating = false; },
  };
  const h = canvasHarness(false, { area, back, message });
  Object.assign(h.window, { innerWidth: 280, innerHeight: 600 });
  h.stage.querySelector = () => ({ getBoundingClientRect: () => ({ left: 72, bottom: 64 }) });
  h.render('Couldn’t save that move. Check your browser storage and try again.');
  assert.ok(floating);
  const top = message.offsetTop + parseFloat(message.style.translate.split(' ')[1]);
  assert.ok(top >= 64 && top + message.offsetHeight <= back.offsetTop - 10);
});

for (const [offsetLeft, viewportWidth] of [[380, 180], [450, 150]]) {
  test(`a lost board clipped on both axes keeps the save notice readable at x=${offsetLeft}`, () => {
    const wall = harness();
    wall.refuse();
    wall.key('ArrowRight');
    let boardTop = 0, cap = 480;
    const area = Object.assign(new EventTarget(), {
      dataset: { lost: 'false' },
      getBoundingClientRect: () => ({ left: 72, right: 556, top: boardTop, bottom: boardTop + 440 }),
      querySelector: () => null,
    });
    const back = {
      dataset: {},
      get offsetTop() { return this.dataset.compact ? 384 : 370; },
      getBoundingClientRect() {
        const left = this.dataset.compact ? 444 : 242;
        return { left, right: left + (this.dataset.compact ? 100 : 144), top: boardTop + this.offsetTop, bottom: boardTop + this.offsetTop + 44 };
      },
    };
    const message = {
      style: { setProperty(_, value) { cap = parseFloat(value); } },
      offsetLeft: 18,
      get offsetWidth() { return Math.max(back.dataset.compact ? 16 : 28, Math.min(280, cap)); },
      get offsetHeight() { return cap >= 150 ? 83 : 180; },
      get offsetTop() {
        const inset = back.dataset.compact ? 12 : area.dataset.lost === 'true' ? 80 : 18;
        return (this.open ? 600 : 440) - inset - this.offsetHeight;
      },
      showPopover() { this.open = true; },
      hidePopover() { this.open = false; },
    };
    const h = canvasHarness(false, { area, back, message });
    const viewport = h.window.visualViewport = Object.assign(new EventTarget(), {
      offsetLeft: 0, offsetTop: 0, width: 800, height: 250,
    });
    h.stage.querySelector = () => ({ getBoundingClientRect: () => ({ left: 282, right: 538, top: boardTop + 18, bottom: boardTop + 60 }) });
    h.render(wall.message());
    area.dataset.lost = 'true';
    area.changed();
    boardTop = -390;
    Object.assign(viewport, { offsetLeft, width: viewportWidth });
    viewport.dispatchEvent(new Event('scroll'));

    assert.ok(message.open);
    assert.equal(message.offsetWidth, viewport.width, 'the notice uses the available text width');
    assert.equal(back.dataset.compact, undefined);
    const [dx, dy] = message.style.translate.split(' ').map(parseFloat);
    assert.equal(message.offsetLeft + dx, offsetLeft);
    const top = message.offsetTop + dy;
    assert.ok(top >= area.getBoundingClientRect().bottom, 'the notice fits in its own row below the board');
    assert.ok(top >= back.getBoundingClientRect().bottom + 5, 'the notice clears Back and its outline');
    assert.ok(top + message.offsetHeight <= viewport.height);
  });
}

test('CSS fullscreen hides the Demo pill that shares the wall’s page container', () => {
  const css = postcss.parse(readFileSync(new URL('../src/customer/nav/DemoPill.module.css', import.meta.url), 'utf8'));
  let visibility;
  css.walkRules(':global(html[data-board-fs]) .pill', rule => {
    rule.walkDecls('visibility', declaration => { visibility = declaration.value; });
  });
  assert.equal(visibility, 'hidden');
});

test('the single live region follows the fullscreen target and returns after exit', () => {
  const react = { useEffect() {}, useRef: value => ({ current: value }), useSyncExternalStore: (_subscribe, snapshot) => snapshot() };
  const jsx = (type, props) => ({ type, props });
  const modules = { react, 'react/jsx-runtime': { jsx, jsxs: jsx }, 'react-dom': { createPortal: (child, target) => ({ child, target }) } };
  const exported = {};
  const source = ts.transpileModule(readFileSync(new URL('../src/customer/a11y/announce.tsx', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  vm.runInNewContext(source, { exports: exported, require: name => name.endsWith('.css') ? { default: {} } : modules[name], setTimeout: () => 1, clearTimeout() {} });
  const stage = {};
  assert.equal(exported.LiveRegion().props['data-live-region'], true);
  exported.setLiveRegionTarget(stage);
  exported.announce('Could not save. Try again.');
  const portal = exported.LiveRegion();
  assert.equal(portal.target, stage);
  assert.equal(portal.child.props.role, 'status');
  assert.equal(portal.child.props.children.props.children, 'Could not save. Try again.');
  exported.setLiveRegionTarget(null);
  assert.equal(exported.LiveRegion().props.role, 'status');
});


test('lost board styles reserve space above or beside Back and its focus ring', () => {
  const h = canvasHarness(false);
  const stage = h.render('Could not save. Try again.');
  const siblings = stage.props.children;
  const area = siblings.findIndex(n => n?.props?.['data-lost'] === 'false');
  const back = siblings.findIndex(n => n?.props?.children === 'Back to your stubs');
  const notice = siblings.findIndex(n => n?.props?.children === 'Could not save. Try again.');
  assert.ok(area >= 0 && back > area && notice > area, 'area, button and notice must be siblings');

  const css = postcss.parse(readFileSync(new URL('../src/app/wall/canvas.module.css', import.meta.url), 'utf8'));
  const declarations = selector => {
    const values = {};
    css.walkRules(selector, rule => rule.walkDecls(d => { values[d.prop] = d.value; }));
    return values;
  };
  assert.equal(declarations('.back').bottom, 'max(26px, env(safe-area-inset-bottom))');
  assert.equal(declarations('.back')['min-height'], '44px');
  assert.equal(declarations('.back:focus-visible').outline, '2px solid var(--desk-ink)');
  assert.equal(declarations('.back:focus-visible')['outline-offset'], '3px');
  assert.equal(declarations('.area[data-lost="true"] ~ .notice').bottom,
    'calc(max(26px, env(safe-area-inset-bottom)) + 54px)');

  const compact = declarations('.area[data-lost="true"] ~ .back[data-compact]');
  assert.equal(compact.left, 'auto');
  assert.equal(compact.right, 'max(12px, env(safe-area-inset-right))');
  assert.equal(compact.width, 'min(25%, 9rem)');
  assert.equal(compact.transform, 'none');
  assert.equal(compact.bottom, 'max(12px, env(safe-area-inset-bottom))');
  assert.equal(declarations('.back[data-compact] ~ .notice').bottom, compact.bottom);
});

test('a failed move and subsequent Tab keep the focused stub clear of the notice at 20% zoom', () => {
  const height = 440;
  let center = height - 40;
  const stub = { getBoundingClientRect: () => ({ left: 37, right: 83, top: center - 9.6, bottom: center + 9.6 }) };
  const area = {
    getBoundingClientRect: () => ({ top: 0, bottom: height, left: 0, right: 800 }),
    querySelector: selector => selector === '[data-stub-id]:focus' ? stub : null,
    addEventListener(name, handler) { this[name] = handler; },
    removeEventListener(name) { delete this[name]; },
  };
  const message = { style: { setProperty() {} }, offsetLeft: 18, offsetWidth: 480, offsetTop: height - 18 - 42, offsetHeight: 42 };
  const h = canvasHarness(false, { area, message });
  h.stage.querySelector = () => ({ getBoundingClientRect: () => ({ bottom: 68 }) });
  const checkClear = () => {
    const top = message.offsetTop + parseFloat(message.style.translate?.split(' ')[1] ?? '0');
    const rect = stub.getBoundingClientRect();
    assert.ok(top >= 78 && top + message.offsetHeight <= height - 18);
    assert.ok(top + message.offsetHeight <= rect.top - 1.2 || top >= rect.bottom + 1.2);
  };
  h.render();
  h.render('Could not save. Try again.');
  checkClear();
  center = 98;
  area.focusin();
  checkClear();
  center = height - 40;
  area.changed();
  checkClear();
  h.render();
  assert.equal(area.focusin, undefined);
});

test('a refused arrow move stays visible as the page and visual viewport move over the wall', () => {
  const wall = harness();
  wall.refuse();
  wall.key('ArrowRight');
  let y = 0, focused = true;
  const stub = { getBoundingClientRect: () => ({ left: 300, right: 500, top: y + 100, bottom: y + 200 }) };
  const area = {
    getBoundingClientRect: () => ({ top: y, bottom: y + 440, left: 0, right: 800 }),
    querySelector: () => focused ? stub : null,
    addEventListener() {}, removeEventListener() {},
  };
  const message = { style: { setProperty() {} }, offsetLeft: 18, offsetWidth: 480, offsetTop: 362, offsetHeight: 60 };
  const h = canvasHarness(false, { area, message });
  h.stage.querySelector = () => ({ getBoundingClientRect: () => ({ bottom: y + 68, left: 510 }) });
  h.window.innerHeight = 320;
  const viewport = h.window.visualViewport = Object.assign(new EventTarget(), {
    offsetTop: 0, offsetLeft: 0, width: 800, height: 320,
  });
  function check() {
    const [dx, dy] = (message.style.translate || '0 0').split(' ').map(parseFloat);
    const top = y + message.offsetTop + dy, left = message.offsetLeft + dx;
    assert.ok(top >= viewport.offsetTop && top + 60 <= viewport.offsetTop + viewport.height, 'visible vertically');
    assert.ok(left >= viewport.offsetLeft && left + 480 <= viewport.offsetLeft + viewport.width, 'visible horizontally');
    assert.ok(top >= y + 78 || left + 480 <= 500, 'clear of toolbar');
    assert.ok(!focused || top >= y + 206 || top + 60 <= y + 94, 'clear of focus ring');
  }
  h.render(wall.message());
  check();
  y = 105;
  h.window.dispatchEvent(new Event('scroll'));
  check();
  y = -60;
  viewport.width = 600;
  viewport.height = 230;
  viewport.dispatchEvent(new Event('resize'));
  check();
  viewport.offsetLeft = 160;
  viewport.offsetTop = 80;
  viewport.dispatchEvent(new Event('scroll'));
  check();
  viewport.offsetTop = 0;
  viewport.height = 160;
  viewport.width = 800;
  viewport.offsetLeft = 0;
  stub.getBoundingClientRect = () => ({ left: 30, right: 295, top: 10, bottom: 150 });
  viewport.dispatchEvent(new Event('resize'));
  assert.ok(message.offsetLeft + parseFloat(message.style.translate) >= 301, 'fits beside the ring');

  h.render();
  message.style.translate = '';
  viewport.dispatchEvent(new Event('scroll'));
  h.window.dispatchEvent(new Event('resize'));
  assert.equal(message.style.translate, '', 'retry removed placement listeners');
  focused = false;
  delete h.window.visualViewport;
  Object.assign(viewport, { offsetLeft: 0, offsetTop: 0, width: 800, height: 320 });
  h.render(wall.message());
  h.window.innerHeight = viewport.height = 240;
  h.window.dispatchEvent(new Event('resize'));
  check();
});

function clippedWall(x, y, width, viewportWidth, navigation, popovers = true, dom) {
  const wall = harness();
  wall.refuse();
  wall.key('ArrowRight');
  let scroll = 0;
  const boardTop = () => y + (parseFloat(h.stage.style.marginTop) || 0) - scroll;
  const stub = { getBoundingClientRect: () => ({ left: x + 25, right: x + 85, top: boardTop() + 18, bottom: boardTop() + 48 }) };
  const area = {
    getBoundingClientRect: () => ({ left: x, right: x + width, top: boardTop(), bottom: boardTop() + 440 }),
    querySelector: () => stub,
    addEventListener() {}, removeEventListener() {},
  };
  let cap = 480;
  const message = {
    style: { setProperty(name, value) { if (name === '--viewport-width') cap = parseFloat(value); } },
    popover: null,
    open: false,
    showPopover() { assert.equal(this.popover, 'manual'); this.open = true; },
    hidePopover() { this.open = false; },
    offsetLeft: 18,
    get offsetWidth() { return Math.max(28, Math.min(480, cap)); },
    get offsetHeight() { return this.offsetWidth < 250 ? 100 : 60; },
    get offsetTop() { return (this.open ? h.window.innerHeight : 440) - 18 - this.offsetHeight; },
  };
  if (!popovers) {
    delete message.showPopover;
    delete message.hidePopover;
  }
  const h = canvasHarness(false, { area, message, navigation, ...dom });
  h.window.scrollBy = options => { scroll += options.top; };
  h.stage.querySelector = () => ({ getBoundingClientRect: () => ({ left: x + width - 290, bottom: boardTop() + 60 }) });
  const viewport = h.window.visualViewport = Object.assign(new EventTarget(), {
    offsetTop: 0, offsetLeft: 0, width: viewportWidth, height: 320,
  });
  function show() {
    const { notice, overlay, noticeRevision } = wall.canvas();
    h.render(notice, overlay, noticeRevision);
    return overlay;
  }
  show();
  function bounds() {
    const [dx, dy] = message.style.translate.split(' ').map(parseFloat);
    const left = (message.open ? 0 : x) + message.offsetLeft + dx;
    const top = (message.open ? 0 : boardTop()) + message.offsetTop + dy;
    return { left, top, right: left + message.offsetWidth, bottom: top + message.offsetHeight };
  }
  return {
    bounds, viewport, stub, boardTop, message, stage: h.stage,
    wall, show,
    shift: amount => { y += amount; },
    scrollTo(top) { y = top; h.window.dispatchEvent(new Event('scroll')); },
    controlsBottom: () => y - scroll - 20,
    hintTop: () => boardTop() + 440 + (parseFloat(h.stage.style.marginBottom) || 0) + 12,
    retry: () => h.render(null),
  };
}

test('without popovers a narrow viewport keeps the notice inside the clipped content beside the rail', () => {
  const rail = { getBoundingClientRect: () => ({ left: 0, right: 56 }) };
  const content = { getBoundingClientRect: () => ({ left: 56, right: 800 }) };
  const wall = clippedWall(180, 0, 620, 192, {
    '#content': content,
    'aside[aria-label="TicketStub"]': rail,
  }, false);
  for (const offset of [0, 4]) {
    wall.viewport.offsetLeft = offset;
    wall.viewport.dispatchEvent(new Event('scroll'));
    const box = wall.bounds();
    assert.ok(box.left >= 56, 'notice clears the rail and content clip');
    assert.ok(box.right <= offset + 192, 'notice stays in the visual viewport');
    assert.ok(box.right - box.left >= 132, 'notice has usable width');
  }
});

function phoneWall() {
  const cart = { left: 256, right: 328, top: 6, bottom: 50 };
  const demo = { left: 68, right: 128, top: 281, bottom: 308 };
  const navigation = {
    '[data-cart-button]': { getBoundingClientRect: () => cart },
    '[data-demo-pill]': { getBoundingClientRect: () => demo },
  };
  const wall = clippedWall(72, 0, 252, 340, navigation);
  return { ...wall, cart, demo, pill: navigation['[data-demo-pill]'] };
}

test('scrolling a focused stub to the bottom keeps the save error below the fixed cart', () => {
  const wall = phoneWall();
  wall.stub.getBoundingClientRect = () => ({
    left: 105, right: 285, top: wall.boardTop() + 330, bottom: wall.boardTop() + 415,
  });
  for (const top of [-120, -135, -105]) {
    wall.scrollTo(top);
    const rect = wall.bounds();
    assert.ok(rect.right > wall.cart.left && rect.top >= wall.cart.bottom, 'clear of cart');
    assert.ok(rect.bottom <= wall.stub.getBoundingClientRect().top - 6, 'clear of focus');
  }
});

test('the save error clears the fixed Demo pill on preview as the page scrolls', () => {
  const wall = phoneWall();
  for (const top of [0, 25, -15]) {
    wall.scrollTo(top);
    const rect = wall.bounds();
    assert.ok(rect.left < wall.demo.right && rect.bottom <= wall.demo.top, 'clear of Demo');
    assert.ok(rect.top >= top + 70, 'clear of toolbar and focus');
  }
  wall.demo.right = 85;
  wall.pill.changed();
  assert.equal(wall.bounds().bottom, 320, 'no inset when the pill is beside the notice');
});

test('a wrapped error uses the viewport to clear focus even without fixed controls', () => {
  const { wall, stub, boardTop, viewport, bounds, show } = clippedWall(0, 0, 275, 275);
  stub.getBoundingClientRect = () => ({
    left: 110, right: 170, top: boardTop() + 60, bottom: boardTop() + 80,
  });
  viewport.height = 160;
  wall.key('ArrowDown');
  show();
  const box = bounds(), focus = stub.getBoundingClientRect();
  assert.ok(box.top >= focus.bottom + 6 && box.bottom <= viewport.height);
  assert.equal(box.right - box.left, viewport.width);

  // The browser's default fit-content width subtracts the left inset before translation.
  const css = postcss.parse(readFileSync(new URL('../src/app/wall/canvas.module.css', import.meta.url), 'utf8'));
  let width;
  css.walkRules('.notice[popover]', rule => rule.walkDecls('width', d => { width = d.value; }));
  assert.equal(width, 'max-content');
});

test('the notice can wrap to fewer lines when the focus ring and Demo leave too little height', () => {
  const wall = phoneWall();
  wall.stub.getBoundingClientRect = () => ({
    left: 105, right: 285, top: wall.boardTop() + 85, bottom: wall.boardTop() + 170,
  });
  wall.scrollTo(25);
  const rect = wall.bounds();
  assert.ok(rect.top >= wall.stub.getBoundingClientRect().bottom + 6, 'clear of focus');
  assert.ok(rect.bottom <= wall.demo.top, 'clear of Demo');
  wall.scrollTo(-25);
  assert.equal(wall.message.open, false, 'returns to the board once there is room');
});

test('placements outside either end of the board also clear the fixed corners', () => {
  const wall = phoneWall();
  wall.scrollTo(155);
  const above = wall.bounds();
  assert.ok(above.top >= wall.cart.bottom && above.bottom <= wall.boardTop());
  assert.ok(wall.controlsBottom() <= above.top);

  wall.stub.getBoundingClientRect = () => ({ left: 105, right: 285, top: 45, bottom: 135 });
  wall.scrollTo(-265);
  const below = wall.bounds();
  assert.ok(below.top >= wall.boardTop() + 440 && below.bottom <= wall.demo.top);
  assert.ok(below.bottom <= wall.hintTop());
});

for (const [control, height] of [['Public page switch', 48], ['event filters', 96]]) {
  test(`the notice reserves space after the ${control} with only 60px of board visible`, () => {
    const wall = clippedWall(16, 260, 328, 360);
    const notice = wall.bounds();
    const bottom = wall.controlsBottom();
    assert.ok(notice.bottom <= wall.boardTop() && notice.top >= 0);
    assert.ok(notice.top >= bottom || notice.bottom <= bottom - height, 'controls remain clear');
    assert.equal(wall.boardTop(), 260, 'focused stub stays in place');
    const resize = height => {
      wall.viewport.height = height;
      wall.viewport.dispatchEvent(new Event('resize'));
    };
    resize(250);
    assert.equal(wall.controlsBottom(), bottom, 'no scroll jump as the board leaves view');
    resize(600);
    assert.equal(wall.controlsBottom(), 240, 'space released when the notice fits inside');
    assert.ok(wall.bounds().top >= wall.boardTop());
    resize(320);
    assert.ok(wall.controlsBottom() <= wall.bounds().top);
    wall.retry();
    assert.equal(wall.controlsBottom(), 240, 'retry releases the space');
    assert.equal(wall.boardTop(), 260);
  });
}

test('a refused move with only the top 60px of the wall visible leaves the notice and focus in view', () => {
  const { bounds, viewport, stub } = clippedWall(0, 260, 560, 560);
  const notice = bounds();
  assert.ok(notice.top >= 0 && notice.bottom <= viewport.height);
  assert.ok(notice.bottom <= 260 || notice.top >= 330, 'clear of toolbar');
  const focus = stub.getBoundingClientRect();
  assert.ok(focus.top >= 6 && focus.bottom + 6 <= viewport.height);
  assert.ok(notice.bottom <= focus.top - 6 || notice.top >= focus.bottom + 6);
});

test('a zoomed viewport limits the notice to the inset wall before measuring wrapped height', () => {
  const { bounds, viewport } = clippedWall(100, 0, 800, 320);
  assert.deepEqual(bounds(), { left: 118, right: 320, top: 220, bottom: 320 });
  viewport.offsetLeft = 680;
  viewport.dispatchEvent(new Event('scroll'));
  assert.deepEqual(bounds(), { left: 680, right: 882, top: 220, bottom: 320 });
});

test('the notice clears the frame when only the bottom 60px of the wall remains visible', () => {
  const { bounds, viewport, hintTop, retry } = clippedWall(0, 0, 560, 560);
  viewport.offsetTop = 380;
  viewport.dispatchEvent(new Event('scroll'));
  const notice = bounds();
  assert.ok(notice.top >= 440 && notice.bottom <= viewport.offsetTop + viewport.height);
  assert.ok(notice.bottom <= hintTop(), 'notice clears the drag hint');
  retry();
  assert.equal(hintTop(), 452);
});

test('a 20px strip of either board edge puts the save error above the sidebar until the pan reverses', () => {
  const { bounds, viewport, message } = clippedWall(276, 0, 800, 160);
  for (const offset of [136, 1056]) {
    viewport.offsetLeft = offset;
    viewport.dispatchEvent(new Event('scroll'));
    const rect = bounds();
    assert.equal(rect.left, offset);
    assert.equal(rect.right, offset + viewport.width);
    assert.ok(rect.top >= 0 && rect.bottom <= viewport.height);
    assert.ok(message.open, 'top layer escapes page clipping and sidebar stacking');

    viewport.offsetLeft = 400;
    viewport.dispatchEvent(new Event('scroll'));
    assert.equal(message.open, false);
    assert.equal(message.popover, null);
    assert.equal(bounds().left, 400);
  }
});

test('a floating error stays hidden through mini cart closing and returns at the current viewport', () => {
  let sheet = null;
  const frame = { querySelector: selector => selector === '[aria-modal="true"]' ? sheet : null };
  const content = { parentElement: frame };
  const rail = { getBoundingClientRect: () => ({ left: 0, right: 56, top: 0, bottom: 320 }) };
  const { viewport, message, bounds, retry } = clippedWall(72, 0, 192, 280, {
    '#content': content,
    'aside[aria-label="TicketStub"]': rail,
  });
  function checkSound() {
    const sound = { right: 52, top: viewport.height - 60 };
    assert.ok(bounds().left >= sound.right || bounds().bottom <= sound.top, 'Sound remains visible');
    assert.ok(bounds().right <= viewport.width);
  }
  assert.ok(message.open);
  checkSound();
  sheet = { phase: 'open' };
  frame.changed?.();
  assert.equal(message.open, false);
  assert.ok(message.hidden);

  sheet.phase = 'closing';
  viewport.height = 250;
  viewport.dispatchEvent(new Event('resize'));
  assert.equal(message.open, false);
  sheet = null;
  frame.changed();
  assert.ok(message.open && !message.hidden);
  checkSound();
  assert.equal(bounds().bottom, viewport.height);
  retry();
  assert.equal(frame.changed, undefined);
});

test('an inert wall waits for the navigation drawer to close before floating an error', () => {
  const content = { parentElement: { querySelector: () => null }, inert: true };
  const { message } = clippedWall(72, 0, 192, 280, { '#content': content });
  assert.equal(message.open, false);
  content.inert = false;
  content.changed();
  assert.ok(message.open);
});

test('lifting a stub hides the floating error until the lamp finishes closing', () => {
  const { wall, show, viewport, message, bounds } = clippedWall(276, 0, 800, 160);
  viewport.offsetLeft = 136;
  viewport.dispatchEvent(new Event('scroll'));
  assert.ok(message.open);
  const error = wall.message();

  wall.button().props.onClick({ detail: 0 });
  const lamp = show();
  assert.equal(lamp.props.lift.id, 'one');
  assert.equal(message.open, false);
  assert.equal(message.popover, null);
  lamp.props.onPutBack();
  assert.ok(show().props.lift.leaving);
  viewport.offsetLeft = 1056;
  viewport.dispatchEvent(new Event('scroll'));
  assert.equal(message.open, false);

  wall.flush();
  assert.equal(show(), null);
  assert.equal(wall.message(), error);
  assert.ok(message.open);
  assert.equal(bounds().left, viewport.offsetLeft);
});

// Use the real portal and MutationObserver: adding the sheet changes a descendant
// of the frame, rather than notifying the observer directly as the mock does.
test('a PaperSheet portal hides a floating save error until the sheet closes', async () => {
  const dom = new JSDOM('<!doctype html><div id="frame"><main id="content"><div id="app"></div></main></div>');
  globalThis.window = dom.window; globalThis.document = dom.window.document;
  const require = createRequire(import.meta.url);
  const React = require('react');
  const { createRoot } = require('react-dom/client');
  const { flushSync } = require('react-dom');
  const modules = {
    react: React, 'react/jsx-runtime': require('react/jsx-runtime'), 'react-dom': require('react-dom'),
    '@/customer/a11y/focus': { useDialogFocus() {} },
    '@/customer/studio/feedback': { play() {}, haptic() {} },
    '@/customer/landing/MotionContext': { useReducedMotion: () => false },
    './icons': { CloseIcon: () => null, RegistrationIcon: () => null },
    './Desk.module.css': { default: {} },
  };
  const exported = {};
  const source = ts.transpileModule(readFileSync(new URL('../src/customer/desk/Desk.tsx', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  vm.runInNewContext(source, { exports: exported, require: name => modules[name], document: dom.window.document, window: dom.window });
  const content = dom.window.document.getElementById('content');
  const root = createRoot(dom.window.document.getElementById('app'));
  const wall = clippedWall(72, 0, 192, 280, { '#content': content }, true, { nativeObserver: dom.window.MutationObserver, domNode: dom.window.Node });
  const renderSheet = open => flushSync(() => root.render(React.createElement(exported.PaperSheet, { open, onClose() {}, title: 'Sign in' }, 'Sign in content')));
  try {
    assert.ok(wall.message.open && !wall.message.hidden);
    renderSheet(true);
    await Promise.resolve();
    assert.ok(content.querySelector('[aria-modal="true"]'), 'real sheet is portaled into content');
    assert.ok(wall.message.hidden);
    assert.equal(wall.message.open, false);
    renderSheet(false);
    await Promise.resolve();
    assert.equal(content.querySelector('[aria-modal="true"]'), null);
    assert.ok(wall.message.open && !wall.message.hidden);
  } finally {
    wall.retry();
    flushSync(() => root.unmount());
  }
});
