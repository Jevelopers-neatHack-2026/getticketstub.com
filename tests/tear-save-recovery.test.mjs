import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

// Render the real stage with controlled hooks, gesture callbacks, timers and router.
function stage(results) {
  const slots = [], effects = [], timers = new Map(), events = [], announcements = [], pushes = [];
  let cursor = 0, nextTimer = 0, tree, keydown, saves = 0;
  const react = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }]; },
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useCallback(fn) { cursor++; return fn; },
    useEffect(fn) { cursor++; effects.push(fn); },
  };
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const router = { prefetch() {}, push(path) { pushes.push(path); } };
  const window = { addEventListener(type, fn) { if (type === 'keydown') keydown = fn; }, removeEventListener() {} };
  const modules = {
    'react': react, 'react/jsx-runtime': { jsx, jsxs: jsx }, 'next/navigation': { useRouter: () => router },
    '../store': { upsertStub() { saves++; return results.shift(); } },
    '@/customer/studio/stub/TearGesture': { TearGesture: 'TearGesture' },
    '@/customer/flows/events': { flow: (...args) => events.push(args) },
    '@/customer/wayfinding/PathTrack': { PathTrack: 'PathTrack' },
    '@/customer/desk/Desk': { PaperButton: 'PaperButton' },
    '@/customer/a11y/announce': { announce: text => announcements.push(text) },
    '@/customer/a11y/focus': { useDialogFocus() {} }, './TearFlow.module.css': { default: {} },
  };
  const source = readFileSync(new URL('../src/customer/studio/editor/TearFlow.tsx', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  const context = { exports: {}, require: name => { assert.ok(modules[name], name); return modules[name]; }, window,
    setTimeout(fn, ms) { const id = ++nextTimer; timers.set(id, { fn, ms }); return id; }, clearTimeout(id) { timers.delete(id); } };
  vm.runInNewContext(code, context);
  const props = { stub: { id: 'stub 1' }, onCancel() { events.push(['cancel']); } };
  function render() { cursor = 0; tree = context.exports.TearStage(props); return tree; }
  function nodes(node = tree) { if (!node || typeof node !== 'object') return []; return [node, ...[].concat(node.props?.children ?? []).flatMap(nodes)]; }
  function button(text) { return nodes().find(n => n.type === 'PaperButton' && n.props.children === text); }
  render(); const cleanup = effects.splice(0).map(fn => fn());
  return { render, nodes, button, gesture: () => nodes().find(n => n.type === 'TearGesture').props.onTorn,
    escape: () => keydown({ key: 'Escape' }), runTimers: () => { for (const [id, t] of [...timers]) { timers.delete(id); t.fn(); } },
    cleanup: () => cleanup.forEach(fn => fn?.()), events, announcements, pushes, saves: () => saves };
}

test('failed save offers accessible retry and preserves method until successful, once', () => {
  const s = stage([false, true]);
  const complete = s.gesture(); complete('keyboard'); s.render();
  assert.equal(s.saves(), 1); assert.deepEqual(s.pushes, []);
  assert.ok(s.announcements.some(x => /sav/i.test(x) && /retry|try again/i.test(x)));
  assert.ok(s.nodes().some(n => typeof n.props?.children === 'string' && /sav/i.test(n.props.children) && /try again/i.test(n.props.children)));
  const retry = s.button('Try again'); assert.ok(retry);
  retry.props.onClick(); retry.props.onClick(); complete('keyboard');
  assert.equal(s.saves(), 2); assert.deepEqual(s.pushes, ['/wall?pinned=stub%201']);
  assert.deepEqual(s.events.map(e => [e[0], e[1].method, e[1].storage]), [['tear_complete', 'keyboard', 'failed'], ['tear_complete', 'keyboard', 'ok']]);
  assert.equal(s.announcements.filter(x => /pinning/i.test(x)).length, 1);
});

test('Escape cancels once and blocks a queued tear callback and retry', () => {
  const s = stage([false, true]); const delayed = s.gesture();
  delayed('drag'); s.render(); const retry = s.button('Try again'); assert.ok(retry);
  s.escape(); s.escape(); delayed('drag'); retry.props.onClick(); s.runTimers();
  assert.equal(s.saves(), 1); assert.deepEqual(s.pushes, []);
  assert.equal(s.events.filter(e => e[0] === 'cancel').length, 1);
});

test('keyboard completion succeeds once and cannot be cancelled afterward', () => {
  const s = stage([true]); const complete = s.gesture();
  complete('keyboard'); complete('keyboard'); s.escape(); s.runTimers();
  assert.equal(s.saves(), 1); assert.deepEqual(s.pushes, ['/wall?pinned=stub%201']);
  assert.equal(s.events.filter(e => e[0] === 'cancel').length, 0);
});

test('back to styling before the animation ends blocks its delayed completion', () => {
  const s = stage([true]); const delayed = s.gesture();
  s.button('Back to styling').props.onClick();
  delayed('auto'); s.runTimers(); delayed('auto');
  assert.equal(s.saves(), 0); assert.deepEqual(s.pushes, []);
  assert.equal(s.events.filter(e => e[0] === 'cancel').length, 1);
});

test('unmount blocks a queued tear completion', () => {
  const s = stage([true]); const delayed = s.gesture();
  s.cleanup(); delayed('drag');
  assert.equal(s.saves(), 0); assert.deepEqual(s.pushes, []);
});
