import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const compile = (file) => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const jsx = (type, props) => ({ type, props });
const nodes = (x) => Array.isArray(x) ? x.flatMap(nodes) : !x || typeof x !== 'object' ? [] : [x, ...nodes(x.props?.children)];
const find = (tree, type) => nodes(tree).find((x) => x.type === type);
const titles = ['Print it with the seat number only', 'Gift it by name', 'Drop it and get a refund'];

function host() {
  const cells = [], paths = [], writes = [], sounds = [], events = [], focused = [];
  let cursor = 0, dirty = false, stored = [{ id: 'cart-1', stubId: 'stub-1', title: 'Show', unitMinor: 500, seats: [{ name: 'Guest', seat: 'A1', claimed: false }] }];
  const localStorage = { getItem: () => JSON.stringify(stored), setItem: (_key, value) => { stored = JSON.parse(value); } };
  const commerce = {};
  const deps = new Proxy({}, { get: (_, name) => name === 'sizeLabel' || name === 'storageFailure' ? () => {} : {} });
  vm.runInNewContext(compile('../src/customer/pages/commerce.ts'), { exports: commerce, localStorage, require: () => deps });
  const modules = {
    react: {
      useState(init) { const i = cursor++; if (!(i in cells)) cells[i] = init; return [cells[i], (v) => { cells[i] = v; dirty = true; }]; },
      useRef(init) { const i = cursor++; if (!(i in cells)) cells[i] = { current: init }; return cells[i]; },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'next/navigation': { useRouter: () => ({ push: (path) => paths.push(path) }) },
    '@/customer/pages/useMounted': { useMounted: () => true },
    '@/customer/pages/commerce': { loadCart: commerce.loadCart, updateSeat: (...args) => { writes.push(args); return commerce.updateSeat(...args); } },
    '@/customer/studio/feedback': { play: (sound) => sounds.push(sound) },
    '@/customer/studio/types': { formatMoney: (n) => `$${n / 100}` },
    '@/customer/flows/events': { flow: (...args) => events.push(args) },
  };
  const primitives = new Proxy({}, { get: (_, name) => name === 'ui' ? {} : name });
  const exports = {};
  vm.runInNewContext(compile('../src/app/cart/unclaimed/[id]/UnclaimedClient.tsx'), { exports, require: (name) => modules[name] ?? (name.endsWith('.css') ? { default: {} } : primitives) });
  const render = () => {
    let tree;
    do { dirty = false; cursor = 0; tree = exports.default({ id: 'cart-1', seatIndex: 0 }); } while (dirty);
    return tree;
  };
  const radios = () => nodes(render()).filter((node) => node.props?.role === 'radio');
  const click = (title) => radios().find((radio) => radio.props.children.some((child) => child?.props?.children === title)).props.onClick();
  const key = (index, key, modifiers = {}) => {
    const group = radios();
    let defaultPrevented = false;
    group[index].props.onKeyDown({
      key,
      ...modifiers,
      preventDefault() { defaultPrevented = true; },
      currentTarget: { parentElement: { querySelectorAll: () => group.map((_radio, i) => ({ focus: () => focused.push(i) })) } },
    });
    return defaultPrevented;
  };
  return { render, radios, click, key, paths, writes, sounds, events, focused, stored: () => stored };
}

test('only the selected radio is tabbable and forward arrows move focus and checked state, wrapping', () => {
  const h = host();
  let radio = h.radios();
  assert.deepEqual(radio.map((item) => item.props.tabIndex), [0, -1, -1]);
  h.key(0, 'ArrowRight');
  radio = h.radios();
  assert.deepEqual(radio.map((item) => item.props['aria-checked']), [false, true, false]);
  assert.deepEqual(radio.map((item) => item.props.tabIndex), [-1, 0, -1]);
  assert.deepEqual(h.focused, [1]);
  h.key(2, 'ArrowRight');
  assert.deepEqual(h.radios().map((item) => item.props['aria-checked']), [true, false, false]);
  assert.equal(h.paths.length + h.writes.length, 0);
});

for (const modifier of ['altKey', 'ctrlKey', 'metaKey']) {
  test(`arrow shortcuts with ${modifier} keep their default action and leave Print focused and selected`, () => {
    const h = host();
    for (const arrow of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
      assert.equal(h.key(0, arrow, { [modifier]: true }), false, arrow);
      assert.deepEqual(h.focused, []);
      const radios = h.radios();
      assert.deepEqual(radios.map((item) => item.props['aria-checked']), [true, false, false]);
      assert.deepEqual(radios.map((item) => item.props.tabIndex), [0, -1, -1]);
    }
  });
}

test('reverse arrows move focus and checked state, wrapping to the final choice', () => {
  const h = host();
  assert.equal(h.key(0, 'ArrowLeft'), true);
  const radio = h.radios();
  assert.deepEqual(radio.map((item) => item.props['aria-checked']), [false, false, true]);
  assert.deepEqual(radio.map((item) => item.props.tabIndex), [-1, -1, 0]);
  assert.equal(h.paths.length + h.writes.length, 0);
});

test('mouse selection updates the single tab stop before keyboard navigation', () => {
  const h = host();
  h.click(titles[1]);
  assert.deepEqual(h.radios().map((item) => item.props.tabIndex), [-1, 0, -1]);
  h.key(1, 'ArrowRight');
  assert.deepEqual(h.radios().map((item) => item.props['aria-checked']), [false, false, true]);
  assert.equal(h.paths.length + h.writes.length, 0);
});

test('Space does not trigger a decision and confirmation commits the selected choice exactly once', () => {
  const h = host();
  h.key(0, ' ');
  assert.equal(h.writes.length, 0);
  h.radios()[0].props.onClick();
  assert.equal(h.radios()[0].props['aria-checked'], true, 'native Space activation leaves the selected radio checked');
  h.click(titles[2]);
  assert.equal(h.writes.length, 0);
  const stamp = find(h.render(), 'Stamp');
  stamp.props.onClick();
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0][2].decision, 'drop');
  assert.deepEqual(h.paths, ['/cart']);
  assert.equal(h.events.length, 1);
  stamp.props.onClick();
  assert.equal(h.writes.length, 1);
  assert.equal(h.events.length, 1);
});
