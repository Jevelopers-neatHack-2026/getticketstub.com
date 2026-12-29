import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function harness() {
  const state = [], deps = [], effects = [];
  let cursor = 0, tree;
  const saves = [], navigation = [], prints = [], removed = [];
  const jsx = (type, props) => typeof type === 'function' ? type(props || {}) : ({ type, props: props || {} });
  const named = new Proxy({}, { get: (_, key) => key });
  const event = { title: 'Second Day', dateISO: '2026-08-15', facts: [] };
  const modules = {
    react: {
      useState(initial) {
        const index = cursor++;
        if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
        return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
      },
      useRef(initial) { const index = cursor++; return state[index] ??= { current: initial }; },
      useMemo(fn) { cursor++; return fn(); },
      useEffect(fn, nextDeps) {
        const index = cursor++;
        if (!nextDeps || !deps[index] || nextDeps.some((value, i) => value !== deps[index][i])) {
          deps[index] = nextDeps;
          effects.push(fn);
        }
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    'next/navigation': {
      useSearchParams: () => new URLSearchParams('url=https%3A%2F%2Ffestival.example%2Fseason'),
      useRouter: () => ({ push: path => navigation.push(['push', path]), replace: path => navigation.push(['replace', path]) }),
    },
    '@/customer/desk/Desk': { PaperButton: 'PaperButton', Stamp: 'Stamp' },
    '@/customer/pages/ui': { LeavesMark: 'LeavesMark' },
    '@/customer/studio/editor/useClient': { useIsClient: () => true },
    '@/customer/studio/fixtures': { DEMO_EVENTS: {}, demoStubId: () => 'demo-stub' },
    '@/customer/studio/research/Printing': { Printing: props => { prints.push(props); return jsx('Printing', props); } },
    '@/customer/start/make': {
      existingStub: () => undefined,
      inputSource: () => 'url',
      isDemoKey: () => false,
      keepStubResult: (value, id) => { saves.push([value, id]); return { id, created: true, stored: true }; },
    },
    '@/customer/flows/events': { errorCode: () => 'multiple_events', flow: () => {} },
    '@/customer/start/ManualEvent': { ManualEvent: 'ManualEvent' },
    '@/customer/studio/research/access': { readManualFallback: value => value?.kind === 'manual_event' ? value : undefined },
    './new.module.css': named,
  };
  const source = readFileSync(new URL('../src/app/new/NewStub.tsx', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  const sessionStorage = { removeItem: key => removed.push(key), getItem: () => null };
  vm.runInNewContext(code, { exports, require: id => modules[id] ?? named, sessionStorage, URL, structuredClone, Math, console });
  const component = exports.NewStub;
  function render() {
    cursor = 0;
    tree = component();
    while (effects.length) effects.shift()();
    return tree;
  }
  function nodes(node) {
    if (node == null) return [];
    if (Array.isArray(node)) return node.flatMap(nodes);
    if (typeof node !== 'object') return [node];
    return [node, ...nodes(node.props?.children)];
  }
  const all = () => nodes(tree);
  const byType = type => all().filter(node => node.type === type);
  const clickLabel = (type, label) => byType(type).find(node => nodes(node.props.children).some(child => typeof child === 'string' && child.includes(label)));
  render();
  return { render, all, byType, clickLabel, prints, saves, navigation, removed, event };
}

const ambiguity = (choices = [
  { id: 'day-one', name: 'Festival · Day One', dateISO: '2026-08-14', url: 'https://festival.example/day-one' },
  { id: 'day-two', name: 'Festival · Day Two', dateISO: '2026-08-15', url: 'https://festival.example/day-two' },
]) => Object.assign(new Error('This festival link lists several days. Pick one day to make your stub.'), { code: 'multiple_events', choices });

test('direct URL shows labelled festival choices with supplied dates and selects only the second URL', () => {
  const h = harness();
  assert.equal(h.prints.length, 1);
  assert.equal(JSON.stringify(h.prints[0].input), JSON.stringify({ url: 'https://festival.example/season' }));
  h.prints[0].onError('ambiguous', ambiguity());
  h.render();
  const buttons = h.byType('Stamp');
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].props.children[0].props.children, 'Festival · Day One');
  assert.equal(buttons[0].props.children[1].props.dateTime, '2026-08-14');
  assert.equal(buttons[1].props.children[0].props.children, 'Festival · Day Two');
  buttons[1].props.onClick();
  h.render();
  assert.equal(h.byType('Stamp').length, 0, 'old choices clear before retry');
  assert.equal(JSON.stringify(h.prints.at(-1).input), JSON.stringify({ url: 'https://festival.example/day-two' }));
});

test('the live region gets the festival prompt on both initial and repeated ambiguity', () => {
  const h = harness();
  for (const attempt of ['initial', 'retry']) {
    h.prints.at(-1).onError('ambiguous', ambiguity());
    h.render();
    const [heading] = h.byType('h1');
    assert.equal(heading.props.children, 'Choose your festival day');
    assert.equal(heading.props['data-announce'], true, attempt);
    if (attempt === 'initial') {
      h.byType('Stamp')[0].props.onClick();
      h.render();
      assert.equal(h.prints.length, 2);
    }
  }
});

test('retry can show another choice list and a later failure falls back to the general error', () => {
  const h = harness();
  h.prints[0].onError('ambiguous', ambiguity());
  h.render();
  h.byType('Stamp')[1].props.onClick();
  h.render();
  h.prints.at(-1).onError('ambiguous again', ambiguity([
    { name: 'Replacement Day', dateISO: '2026-08-16', url: 'https://festival.example/day-three' },
  ]));
  h.render();
  assert.equal(h.byType('Stamp').length, 1);
  assert.equal(h.byType('Stamp')[0].props.children[0].props.children, 'Replacement Day');
  h.byType('Stamp')[0].props.onClick();
  h.render();
  h.prints.at(-1).onError('Could not read that day', new Error('failed'));
  h.render();
  assert.equal(h.byType('Stamp').length, 1, 'only the generic recovery action remains');
  assert.ok(h.all().some(node => node.type === 'h1' && node.props.children === "We couldn't read that link."));
});

test('cancel returns to intake and a successful selected-day save happens once', () => {
  const h = harness();
  h.prints[0].onError('ambiguous', ambiguity());
  h.render();
  h.clickLabel('PaperButton', 'Back to intake').props.onClick();
  assert.deepEqual(h.navigation, [['push', '/make']]);

  const success = harness();
  success.prints[0].onError('ambiguous', ambiguity());
  success.render();
  success.byType('Stamp')[1].props.onClick();
  success.render();
  const done = success.prints.at(-1).onDone;
  done(success.event);
  done(success.event);
  success.render();
  assert.equal(success.saves.length, 1);
  assert.deepEqual(success.navigation, [['replace', '/studio/' + success.saves[0][1]]]);
  assert.deepEqual(success.removed, ['ticketstub.pick.v1']);
});

test('empty and invalid choice lists offer actionable recovery on initial and retry paths', () => {
  const invalid = [
    { name: 'Unsafe', url: 'javascript:alert(1)' },
    { name: '', url: 'https://festival.example/empty-name' },
  ];
  for (const choices of [[], invalid]) {
    for (const retry of [false, true]) {
      const h = harness();
      if (retry) {
        h.prints[0].onError(ambiguity().message, ambiguity());
        h.render();
        h.byType('Stamp')[0].props.onClick();
        h.render();
      }
      const error = ambiguity(choices);
      h.prints.at(-1).onError(error.message, error);
      h.render();
      assert.equal(h.byType('p')[0].props.children, 'Try a different link, or search for the show instead.');
      assert.ok(h.clickLabel('Stamp', 'Paste another link'));
      assert.ok(h.clickLabel('PaperButton', 'Search for your show'));
    }
  }
});

test('a later manual fallback replaces the festival list and can return to intake', () => {
  const h = harness();
  h.prints[0].onError('ambiguous', ambiguity());
  h.render();
  h.byType('Stamp')[1].props.onClick();
  h.render();
  h.prints.at(-1).onError('Enter the event details', Object.assign(new Error('restricted'), {
    fallback: { kind: 'manual_event', provider: 'facebook', url: 'https://facebook.com/events/123', title: 'Festival' },
  }));
  h.render();
  assert.equal(h.byType('Stamp').length, 0);
  const manual = h.byType('ManualEvent')[0];
  assert.ok(manual);
  manual.props.onCancel();
  assert.deepEqual(h.navigation, [['push', '/make']]);
});
