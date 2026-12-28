import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

// Run the real component with a small deterministic hook and event harness. It exercises the
// component handlers and timers, but does not substitute for browser layout or native Tab tests.
const source = ts.transpileModule(readFileSync(new URL('../src/customer/nav/NavFrame.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText;

function setup(desktop = true) {
  const hooks = [], effects = [], timers = new Map();
  let index = 0, timerId = 0, open = false, tree, drawerKey;
  const doc = { activeElement: null, documentElement: { style: { setProperty() {} } } };
  const win = { innerHeight: 900, addEventListener(type, cb) { if (type === 'keydown') drawerKey = cb; }, removeEventListener() { drawerKey = null; } };
  const react = {
    Fragment: 'Fragment',
    useRef(value) { const i = index++; return hooks[i] ??= { current: value }; },
    useState(value) { const i = index++; if (!(i in hooks)) hooks[i] = value; return [hooks[i], (v) => { hooks[i] = typeof v === 'function' ? v(hooks[i]) : v; }]; },
    useMemo(fn) { index++; return fn(); },
    useEffect(fn, deps) { const i = index++; const prev = hooks[i]; if (!prev || deps.some((x, n) => x !== prev.deps[n])) effects.push(() => { prev?.cleanup?.(); hooks[i] = { deps, cleanup: fn() }; }); },
  };
  const nodes = [
    { key: 'a', label: 'A', href: '/a', children: [{ key: 'a1', label: 'A child', href: '/a1' }] },
    { key: 'b', label: 'B', href: '/b', children: [{ key: 'b1', label: 'B child', href: '/b1' }] },
  ];
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const imports = {
    'react': react, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'next/link': { default: 'Link', __esModule: true },
    'next/navigation': { usePathname: () => '/make', useRouter: () => ({}) },
    './navState': { useDesktop: () => desktop, useNavOpen: () => [open, () => { open = !open; }] },
    './routes': { NAV_FREE: [], useLocation: () => ({ keys: [], stubs: [] }), buildTree: () => nodes, chainOf: () => [], navItem: x => x },
    '@/customer/account/useAccount': { useAccount: () => ({ status: 'in' }) },
    './useStaff': { useStaff: () => false },
    '@/customer/studio/feedback': { play() {}, useMuted: () => [true, () => {}] },
    './NavFrame.module.css': { __esModule: true, default: new Proxy({}, { get: (_, k) => k }) },
    '@/customer/a11y/a11y.module.css': { __esModule: true, default: {} },
  };
  const component = { exports: {} };
  vm.runInNewContext(source, { exports: component.exports, require: (id) => imports[id] ?? {}, document: doc, window: win,
    setTimeout: (fn) => { const id = ++timerId; timers.set(id, fn); return id; }, clearTimeout: id => timers.delete(id) });
  const render = () => { index = 0; tree = component.exports.NavFrame({ children: null }); while (effects.length) effects.shift()(); return tree; };
  const walk = (node, predicate) => { if (!node || typeof node !== 'object') return null; if (predicate(node)) return node; for (const child of [node.props?.children].flat(Infinity)) { const found = walk(child, predicate); if (found) return found; } return null; };
  const group = key => walk(tree, n => n.type === 'li' && n.props.className === 'top' && walk(n, x => x.type === 'Link' && x.props.href === `/${key}`));
  const fly = label => walk(tree, n => n.props.role === 'group' && n.props['aria-label'] === label);
  const aside = () => walk(tree, n => n.type === 'aside');
  const elements = new Map();
  const dom = key => { if (!elements.has(key)) elements.set(key, { key, contains: el => el?.group === key, getBoundingClientRect: () => ({ top: 100 }), querySelector: () => parent(key) }); return elements.get(key); };
  const parent = key => ({ group: key, focus() { doc.activeElement = this; group(key).props.onFocus({ currentTarget: dom(key) }); }, closest: () => null });
  const child = key => ({ group: key, closest: () => null });
  const event = key => ({ currentTarget: dom(key), pointerType: 'mouse' });
  const flush = () => { for (const [id, fn] of [...timers]) { timers.delete(id); fn(); } render(); };
  render();
  return { render, group, fly, aside, dom, parent, child, event, flush, doc, timers, toggle: () => { open = !open; render(); }, drawerKey: () => drawerKey, unmount: () => hooks.forEach(h => h?.cleanup?.()) };
}

test('focused flyout survives pointer departure and Escape returns focus without reopening', () => {
  const h = setup(); const a = h.parent('a'); a.focus(); h.render();
  assert.ok(h.fly('A')); h.doc.activeElement = h.child('a'); h.group('a').props.onFocus(h.event('a')); h.render();
  h.group('a').props.onPointerLeave(h.event('a')); h.flush();
  assert.ok(h.fly('A'), 'mouse leaving must not remove the focused child');
  h.group('b').props.onPointerEnter(h.event('b')); h.render(); assert.ok(h.fly('A'), 'hovering another group must not remove the focused child');
  h.aside().props.onKeyDown({ key: 'Escape', target: h.doc.activeElement }); h.render();
  assert.equal(h.doc.activeElement.group, 'a'); assert.equal(h.fly('A'), null);
  h.flush(); assert.equal(h.fly('A'), null);
});

test('moving focus out dismisses the old flyout and focus can open another group', () => {
  const h = setup(); h.parent('a').focus(); h.render();
  h.doc.activeElement = null;
  h.group('a').props.onBlur({ currentTarget: h.dom('a'), relatedTarget: null }); h.flush();
  assert.equal(h.fly('A'), null);
  h.parent('a').focus(); h.render();
  h.group('a').props.onBlur({ currentTarget: h.dom('a'), relatedTarget: h.parent('b') });
  h.parent('b').focus(); h.render(); h.flush(); assert.ok(h.fly('B'));
});

test('hovered group opens when focus leaves, unless the pointer has left', () => {
  const h = setup(); h.parent('a').focus(); h.render();
  h.doc.activeElement = h.child('a');
  h.group('b').props.onPointerEnter(h.event('b')); h.render();
  assert.ok(h.fly('A'));
  h.doc.activeElement = null;
  h.group('a').props.onBlur({ currentTarget: h.dom('a'), relatedTarget: null }); h.flush();
  assert.equal(h.fly('A'), null); assert.ok(h.fly('B'));
  h.group('b').props.onPointerLeave(h.event('b')); h.flush(); assert.equal(h.fly('B'), null);

  h.parent('a').focus(); h.render(); h.group('b').props.onPointerEnter(h.event('b'));
  h.group('b').props.onPointerLeave(h.event('b'));
  h.doc.activeElement = null;
  h.group('a').props.onBlur({ currentTarget: h.dom('a'), relatedTarget: null }); h.flush();
  assert.equal(h.fly('A'), null); assert.equal(h.fly('B'), null);
});

test('focus leaving a still-hovered group keeps its flyout until the pointer leaves', () => {
  const h = setup(); h.group('a').props.onPointerEnter(h.event('a')); h.parent('a').focus(); h.render();
  h.doc.activeElement = null;
  h.group('a').props.onBlur({ currentTarget: h.dom('a'), relatedTarget: null }); h.flush();
  assert.ok(h.fly('A'));
  h.group('a').props.onPointerLeave(h.event('a')); h.flush(); assert.equal(h.fly('A'), null);
});

test('obsolete timers cannot close another group or revive a flyout after expansion', () => {
  const h = setup(); h.group('a').props.onPointerEnter(h.event('a')); h.render();
  h.group('a').props.onPointerLeave(h.event('a'));
  h.group('b').props.onPointerEnter(h.event('b')); h.render(); h.flush(); assert.ok(h.fly('B'));
  h.group('b').props.onPointerLeave(h.event('b')); h.toggle(); h.flush(); h.toggle();
  assert.equal(h.fly('B'), null); h.group('a').props.onPointerEnter(h.event('a')); h.render();
  h.group('a').props.onPointerLeave(h.event('a')); h.unmount(); assert.equal(h.timers.size, 0);
});

test('arrow shortcuts and phone drawer Escape still operate', () => {
  const h = setup(); let clicked = 0, prevented = 0;
  const chev = { getAttribute: () => 'false', click: () => clicked++ };
  h.aside().props.onKeyDown({ key: 'ArrowRight', target: { closest: () => ({ querySelector: () => chev }) }, preventDefault: () => prevented++ });
  assert.equal(clicked, 1); assert.equal(prevented, 1);
  let focused = false;
  const first = { offsetParent: {}, focus() {} }, second = { offsetParent: {}, focus() { focused = true; } };
  const nav = h.aside().props.children.flat(Infinity).find(n => n?.type === 'nav');
  nav.props.ref.current = { querySelectorAll: () => [first, second] };
  h.aside().props.onKeyDown({ key: 'ArrowDown', target: first, preventDefault: () => prevented++ });
  assert.equal(focused, true); assert.equal(prevented, 2);
  const phone = setup(false); const handle = (() => { const walk = n => !n || typeof n !== 'object' ? null : n.type === 'button' && n.props['aria-label'] === 'Open the menu' ? n : [n.props?.children].flat(Infinity).map(walk).find(Boolean); return walk(phone.render()); })();
  handle.props.onClick(); phone.render(); assert.ok(phone.drawerKey()); phone.drawerKey()({ key: 'Escape' }); phone.render(); assert.equal(phone.drawerKey(), null);
});
