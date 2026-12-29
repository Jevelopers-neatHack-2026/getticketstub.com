import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const compile = (file) => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const jsx = (type, props) => ({ type, props });
const nodes = (x) => Array.isArray(x) ? x.flatMap(nodes) : !x || typeof x !== 'object' ? [] : [x, ...nodes(x.props?.children)];
const find = (tree, type) => nodes(tree).find((x) => x.type === type);
const base = () => ({ id: 'cart-1', stubId: 'stub-1', title: 'Show', unitMinor: 500, seats: [{ name: 'Guest', seat: 'A1', claimed: false }, { name: 'Other', claimed: false }] });
function host(index) {
  let stored = [base()], fail = false, dirty = false, cursor = 0;
  const cells = [], paths = [], events = [], sounds = [], writes = [];
  const commerce = {};
  const localStorage = {
    getItem: () => JSON.stringify(stored),
    setItem: (_key, value) => { if (fail) throw new Error('storage unavailable'); stored = JSON.parse(value); },
  };
  const commerceDependencies = new Proxy({}, { get: (_, name) => name === 'sizeLabel' ? () => '' : name === 'storageFailure' ? () => {} : {} });
  vm.runInNewContext(compile('../src/customer/pages/commerce.ts'), { exports: commerce, localStorage, require: () => commerceDependencies });
  const modules = {
    react: { useState(init) { const i = cursor++; if (!(i in cells)) cells[i] = init; return [cells[i], (v) => { cells[i] = v; dirty = true; }]; } },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'next/navigation': { useRouter: () => ({ push: (p) => paths.push(p) }) },
    '@/customer/pages/useMounted': { useMounted: () => true },
    '@/customer/pages/commerce': { loadCart: commerce.loadCart, updateSeat: (id, idx, patch) => { writes.push({ id, idx, patch }); return commerce.updateSeat(id, idx, patch); } },
    '@/customer/studio/feedback': { play: (s) => sounds.push(s) },
    '@/customer/studio/types': { formatMoney: (n) => `$${n / 100}` },
    '@/customer/flows/events': { flow: (...x) => events.push(x) },
  };
  const primitives = new Proxy({}, { get: (_, name) => name === 'ui' ? {} : name });
  const exports = {};
  vm.runInNewContext(compile('../src/app/cart/unclaimed/[id]/UnclaimedClient.tsx'), { exports, require: (n) => modules[n] ?? (n.endsWith('.css') ? { default: {} } : primitives) });
  function render() { let tree; do { dirty = false; cursor = 0; tree = exports.default({ id: 'cart-1', seatIndex: index }); } while (dirty); return tree; }
  return { render, paths, events, sounds, writes, change: (fn) => fn(stored), replace: (value) => { stored = value; }, fail: (v) => { fail = v; }, stored: () => stored };
}
const clickChoice = (h, value) => nodes(h.render()).find((x) => x.props?.role === 'radio' && x.props.children?.some?.((y) => y?.props?.children === value)).props.onClick();
const confirm = (h) => find(h.render(), 'Stamp').props.onClick();

test('page preserves omission and rejects malformed or repeated query values', async () => {
  const exports = {};
  vm.runInNewContext(compile('../src/app/cart/unclaimed/[id]/page.tsx'), { exports, require: (n) => n === 'react/jsx-runtime' ? { jsx } : { default: 'client' } });
  for (const [query, expected] of [[undefined, undefined], ['0', 0], ['2', 2], ['', null], ['-1', null], ['1.5', null], ['1e2', null], [' 1', null], [['1', '2'], null], ['9007199254740992', null]]) {
    const result = await exports.default({ params: Promise.resolve({ id: 'cart-1' }), searchParams: Promise.resolve({ seat: query }) });
    assert.equal(result.props.seatIndex, expected, String(query));
  }
});
for (const index of [null, -1, 1.5, 9]) test(`invalid index ${index} cannot select or save a seat`, () => {
  const h = host(index), tree = h.render(); assert.ok(find(tree, 'EmptyState')); assert.equal(find(tree, 'StampLink').props.href, '/cart'); assert.equal(h.writes.length, 0);
});
for (const mutate of [s => { s[0].seats[0].claimed = true; }, s => { s[0].seats[0].decision = 'drop'; }, s => { s[0].seats.shift(); }, s => { s[0].unitMinor = 900; }, s => { s.splice(0); }, s => { s[0].seats[0].name = 'Changed'; }]) test('changed cart or seat prevents all confirmation side effects', () => {
  const h = host(0); h.render(); h.change(mutate); confirm(h); assert.equal(h.writes.length, 0); assert.equal(h.paths.length, 0); assert.equal(h.events.length, 0); assert.equal(h.sounds.length, 0); assert.ok(find(h.render(), 'EmptyState'));
});
test('claimed and decided targets are rejected at initial load', () => {
  for (const field of ['claimed', 'decision']) { const h = host(0); h.change(s => { s[0].seats[0][field] = field === 'claimed' ? true : 'drop'; }); assert.ok(find(h.render(), 'EmptyState')); }
});
test('failed save keeps selection and announces retry; successful retry navigates and reports once', () => {
  const h = host(0); clickChoice(h, 'Drop it and get a refund'); h.fail(true); confirm(h); assert.equal(h.paths.length, 0); assert.equal(h.events.length, 0); assert.equal(h.sounds.filter((x) => x === 'tear').length, 0); assert.ok(nodes(h.render()).some((x) => x.props?.role === 'alert')); assert.equal(nodes(h.render()).find((x) => x.props?.role === 'radio' && x.props['aria-checked']).props.children[1].props.children, 'Drop it and get a refund'); h.fail(false); confirm(h); assert.deepEqual(h.paths, ['/cart']); assert.equal(h.events.length, 1); assert.equal(h.sounds.filter((x) => x === 'tear').length, 1); assert.equal(h.stored()[0].seats[0].decision, 'drop');
});
test('omission selects first open seat and gift rechecks before handoff without writing', () => {
  const h = host(undefined); h.change(s => { s[0].seats[0].claimed = true; }); clickChoice(h, 'Gift it by name'); confirm(h); assert.match(h.paths[0], /\/gift\/stub-1\?.*seat=1/); assert.equal(h.writes.length, 0);
  const stale = host(0); clickChoice(stale, 'Gift it by name'); stale.change(s => { s[0].seats[0].claimed = true; }); confirm(stale); assert.equal(stale.paths.length, 0);
});

test('seat-only save reports success and returns to cart without a drop sound', () => {
  const h = host(0); h.render(); confirm(h); assert.equal(h.stored()[0].seats[0].decision, 'seat-only'); assert.deepEqual(h.paths, ['/cart']); assert.equal(h.events.length, 1); assert.equal(h.sounds.length, 0);
});

const malformedSeats = [
  null, 42, true, 'Guest', [], {},
  { claimed: false },
  { name: 12, claimed: false },
  { name: 'Guest' },
  { name: 'Guest', claimed: 0 },
  { name: 'Guest', claimed: false, decision: '' },
  { name: 'Guest', claimed: false, decision: null },
  { name: 'Guest', claimed: false, seat: 0 },
  { name: 'Guest', claimed: false, seat: null },
];

test('omission skips malformed entries and saves only the first open seat', () => {
  const h = host(undefined);
  const guest = base().seats[0];
  h.change(([item]) => { item.seats = [...malformedSeats, guest]; });
  confirm(h);
  assert.deepEqual(h.writes.map(write => write.idx), [malformedSeats.length]);
  assert.deepEqual(h.stored()[0].seats, [...malformedSeats, { ...guest, decision: 'seat-only' }]);
});

test('an explicit malformed seat cannot be confirmed or replaced', () => {
  for (const value of malformedSeats) {
    const h = host(1);
    h.change(([item]) => { item.seats = [null, value, base().seats[0]]; });
    const tree = h.render();
    assert.ok(find(tree, 'EmptyState'));
    assert.equal(find(tree, 'Stamp'), undefined);
    assert.equal(h.writes.length, 0);
  }
});

test('a duplicate ID added after review cannot change either line', () => {
  const h = host(0);
  clickChoice(h, 'Drop it and get a refund');
  h.change(s => { const duplicate = base(); duplicate.seats[0].claimed = true; s.push(duplicate); });
  const before = structuredClone(h.stored());
  confirm(h);
  assert.deepEqual(h.stored(), before);
  assert.equal(h.writes.length, 0);
  assert.equal(h.paths.length, 0);
  assert.equal(h.events.length, 0);
  assert.ok(find(h.render(), 'EmptyState'));
});

test('malformed carts are unavailable at initial load', () => {
  for (const value of [[null], [42], [[]], [{}], [{ id: '' }], {}, null]) {
    const initial = host(0);
    initial.replace(value);
    assert.ok(find(initial.render(), 'EmptyState'));
  }
});

test('a malformed cart introduced after review is unavailable', () => {
  for (const value of [[null], [42], [[]], [{}], [{ id: '' }], {}, null]) {
    const changed = host(0);
    changed.render();
    changed.replace(value);
    confirm(changed);
    assert.ok(find(changed.render(), 'EmptyState'));
    assert.equal(changed.writes.length, 0);
    assert.equal(changed.paths.length, 0);
  }
});

test('duplicate and invalid IDs are unavailable at initial load', () => {
  for (const lines of [[base(), base()], [{ ...base(), id: '' }], [{ ...base(), id: null }]]) {
    const h = host(0);
    h.replace(lines);
    assert.ok(find(h.render(), 'EmptyState'));
  }
});
