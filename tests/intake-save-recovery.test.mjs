import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

// Run the actual components with deterministic hook state and stubbed UI/ports.
function harness(kind, { stored = false, demo = false } = {}) {
  const state = [], deps = [], cleanups = [], effects = [], timers = [], flows = [], nav = [], saves = [];
  let cursor = 0, tree, handler, wall = stored, writes = [], prints = 0, removed = 0;
  const event = { title: 'Night', dateISO: '2026-01-01', venue: 'Hall' };
  const react = {
    useState(initial) { const i = cursor++; if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial; return [state[i], v => { state[i] = typeof v === 'function' ? v(state[i]) : v; }]; },
    useRef(initial) { const i = cursor++; return state[i] ??= { current: initial }; },
    useMemo(fn) { cursor++; return fn(); },
    useId() { return `id-${cursor++}`; },
    useEffect(fn, d) { const i = cursor++; if (!d || !deps[i] || d.some((x, n) => x !== deps[i][n])) { deps[i] = d; effects.push(() => { cleanups[i]?.(); cleanups[i] = fn(); }); } },
  };
  react.useLayoutEffect = react.useEffect;
  const jsx = (type, props) => ({ type, props: props || {} });
  const components = new Proxy({}, { get: (_, key) => key });
  const make = {
    existingStub: () => wall ? { id: 'existing' } : undefined,
    keepStubResult(e, id) { saves.push([e, id]); if (wall) return { id: 'existing', created: false, stored: true }; const ok = writes.shift() ?? false; if (ok) wall = true; return { id, created: true, stored: ok }; },
    inputSource: () => 'picked', inputFromText: v => ({ url: v }), inputFromDemo: () => ({ event }),
    isDemoKey: x => x === 'demo', isMultiLinePaste: () => false, looksLikeLink: () => false, DEMO_TAGS: [],
  };
  const router = { push: p => nav.push(['push', p]), replace: p => nav.push(['replace', p]) };
  const modules = {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    'next/navigation': { useRouter: () => router, useSearchParams: () => new URLSearchParams(demo ? 'demo=demo' : 'pick=1&q=Night') },
    '@/customer/start/make': make, './make': make,
    '@/customer/studio/fixtures': { DEMO_EVENTS: { demo: event }, demoStubId: () => 'demo-id', newStub: () => ({}), PALE_HOURS: { facts: [] } },
    '@/customer/flows/events': { flow: (...x) => flows.push(x), errorCode: () => 'failed', count: x => x },
    '@/customer/studio/webmcp/context': { setWebMcpIntakeHandler: h => { handler = h; } },
    '@/customer/studio/editor/useClient': { useIsClient: () => true },
    '@/customer/landing/MotionContext': { useReducedMotion: () => true },
    './useIdleSway': { useIdleSway: () => {} },
    '@/customer/studio/research/access': { readManualFallback: () => undefined },
  };
  const file = kind === 'start' ? 'src/customer/start/StudioStart.tsx' : 'src/app/new/NewStub.tsx';
  const code = ts.transpileModule(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const exports = {};
  const sessionStorage = { getItem: () => JSON.stringify(event), removeItem: () => removed++ };
  vm.runInNewContext(code, { exports, require: id => modules[id] || (id.endsWith('.css') ? { __esModule: true, default: components } : components), sessionStorage, window: { setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {} }, requestAnimationFrame: fn => fn(), structuredClone, Math, console });
  const component = kind === 'start' ? exports.StudioStart : exports.NewStub;
  function render() { cursor = 0; tree = component({}); while (effects.length) effects.shift()(); return tree; }
  function find(type, node = tree) { if (!node || typeof node !== 'object') return undefined; if (node.type === type) return node; const children = node.props?.children; for (const child of Array.isArray(children) ? children : [children]) { if (child == null) continue; const result = find(type, child); if (result) return result; } }
  function button(label, node = tree) { if (!node || typeof node !== 'object') return undefined; const children = node.props?.children; const list = Array.isArray(children) ? children : [children]; if (node.props?.onClick && list.some(x => typeof x === 'string' && x.includes(label))) return node; for (const c of list) { const found = button(label, c); if (found) return found; } }
  function tick() { while (timers.length) timers.shift()(); }
  function complete() { const p = find('Printing'); assert.ok(p, 'printing rendered'); prints++; p.props.onDone(event); render(); }
  function start() { render(); if (kind === 'start') { const promise = handler('https://example.com/event'); render(); tick(); render(); return promise; } }
  return { event, render, find, button, tick, complete, start, nav, flows, saves, write: (...v) => { writes.push(...v); }, storeElsewhere: () => { wall = true; }, get removed() { return removed; }, get prints() { return prints; }, unmount() { cleanups.forEach(c => c?.()); } };
}

for (const kind of ['start', 'new']) {
  test(`${kind}: refused saves stay put; repeated retry only saves; success navigates once`, async () => {
    const h = harness(kind); h.write(false, false, true); const pending = h.start(); h.complete();
    assert.equal(h.nav.length, 0); assert.equal(h.removed, 0);
    let settled = false; pending?.then(() => { settled = true; }); await Promise.resolve();
    assert.equal(settled, false);
    assert.ok(h.button('Retry')); h.button('Retry').props.onClick(); h.render();
    assert.equal(h.nav.length, 0); assert.equal(h.removed, 0);
    h.button('Retry').props.onClick(); h.render();
    if (kind === 'start') assert.equal(h.find('Printing'), undefined, 'retry must not remount Printing while leaving');
    h.tick();
    assert.equal(h.nav.length, 1); assert.equal(h.prints, 1); assert.equal(h.saves.length, 3);
    assert.ok(h.saves.every(([event, id]) => event === h.event && id === h.saves[0][1]));
    assert.equal(h.removed, kind === 'new' ? 1 : 0);
    const completed = h.flows.filter(([name]) => name === 'creation_complete');
    assert.equal(completed.length, 1); assert.equal(completed[0][1].storage, 'failed');
    assert.ok(!JSON.stringify(h.flows).includes('Night'));
    assert.ok(h.flows.length <= 2);
    if (pending) { const result = await pending; assert.equal(result.ok, true); assert.equal(result.stored, true); }
    h.unmount();
  });
  test(`${kind}: abandoning failed save settles and returns to intake`, async () => {
    const h = harness(kind); h.write(false); const pending = h.start(); h.complete();
    assert.ok(h.button('Return')); h.button('Return').props.onClick(); h.render(); h.tick();
    assert.equal(h.nav.length, kind === 'new' ? 1 : 0); assert.equal(h.removed, 0);
    if (pending) assert.equal((await pending).ok, false);
    h.unmount();
  });
  test(`${kind}: already stored stub opens once`, async () => {
    const h = harness(kind, { stored: true }); const pending = h.start(); h.complete(); h.tick();
    assert.equal(h.nav.length, 1); assert.match(h.nav[0][1], /existing$/); assert.equal(h.saves.length, 1);
    if (pending) { const result = await pending; assert.equal(result.ok, true); assert.equal(result.created, false); }
    h.unmount();
  });
}

test('start: closing during recovery cancels the pending request once', async () => {
  const h = harness('start'); h.write(false); const pending = h.start(); h.complete();
  let settlements = 0; pending.then(() => settlements++);
  h.unmount();
  assert.equal((await pending).ok, false);
  await Promise.resolve();
  assert.equal(settlements, 1); assert.equal(h.nav.length, 0);
});

for (const kind of ['start', 'new']) {
  test(`${kind}: retry can reopen a stub saved elsewhere without duplicate navigation`, async () => {
    const h = harness(kind); h.write(false); const pending = h.start(); h.complete();
    h.storeElsewhere();
    const retry = h.button('Retry'); retry.props.onClick(); retry.props.onClick(); h.render();
    if (kind === 'start') assert.equal(h.find('Printing'), undefined, 'reopening must not remount Printing while leaving');
    h.tick();
    assert.equal(h.nav.length, 1); assert.match(h.nav[0][1], /existing$/);
    assert.equal(h.saves.length, 2); assert.equal(h.prints, 1);
    if (pending) { const result = await pending; assert.equal(result.ok, true); assert.equal(result.created, false); }
    h.unmount();
  });
}

test('start: first-attempt success keeps Printing mounted for the exit animation', async () => {
  const h = harness('start'); h.write(true); const pending = h.start(); h.complete();
  assert.ok(h.find('Printing'));
  h.tick(); assert.equal(h.nav.length, 1);
  assert.equal((await pending).ok, true);
  h.unmount();
});
