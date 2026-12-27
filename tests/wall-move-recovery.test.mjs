import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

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
  vm.runInNewContext(source, { exports: exported, require: name => name.endsWith('.css') ? { default: {} } : modules[name] ?? primitive, window: { addEventListener() {}, removeEventListener() {}, setTimeout: timeout }, localStorage: { getItem: () => null }, setTimeout: timeout, clearTimeout: id => timers.delete(id), Date, Math, structuredClone });
  function render() { do { dirty = false; index = 0; tree = exported.default({ emailSent: false }); } while (dirty); return tree; }
  function nodes(node) { if (Array.isArray(node)) return node.flatMap(nodes); if (!node || typeof node !== 'object') return []; return [node, ...nodes(node.props?.children)]; }
  function button() { return nodes(render()).find(n => n.props?.['data-stub-id'] === 'one'); }
  function area() { return nodes(render()).find(n => n.props?.['data-stub-area'] !== undefined); }
  function message() { return nodes(render()).map(n => typeof n.props?.children === 'string' ? n.props.children : '').join(' '); }
  const style = { values: {}, setProperty(k, v) { this.values[k] = v; } };
  const element = { style, dataset: {}, closest() { return this; }, setPointerCapture() {}, releasePointerCapture() {}, focus() { this.focused = true; }, focused: true };
  function key(key, shiftKey = false) { button().props.onKeyDown({ key, shiftKey, preventDefault() {} }); render(); }
  function drag(dx, dy) { const b = button(); const event = (x, y) => ({ button: 0, pointerId: 1, clientX: x, clientY: y, currentTarget: element }); b.props.onPointerDown(event(0, 0)); b.props.onPointerMove(event(dx, dy)); b.props.onPointerUp(event(dx, dy)); render(); }
  return { key, drag, area, message, element, events, sounds, announcements, saved: () => saved, refuse: () => writable = false, allow: () => writable = true, flush: () => { const pending = [...timers.values()]; timers.clear(); pending.forEach(fn => fn()); }, unmount: () => cells.forEach(c => c?.cleanup?.()) };
}

test('drag restores the last saved position and angle on repeated refusals and recovers', () => {
  const h = harness();
  h.drag(20, 15); assert.equal(h.saved().wallX, 30); assert.equal(h.saved().wallAngle, 9);
  h.refuse(); h.drag(40, 30); h.drag(50, 40);
  assert.equal(h.area().props.style['--x'], '30px'); assert.equal(h.area().props.style['--y'], '35px'); assert.equal(h.area().props.style['--angle'], '9deg');
  assert.equal(h.element.style.values['--x'], '30px'); assert.equal(h.element.style.values['--y'], '35px'); assert.equal(h.element.style.values['--angle'], '9deg');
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
