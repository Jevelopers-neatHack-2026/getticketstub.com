import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'react' && context.parentURL?.endsWith('/ManualEvent.tsx')) return { url: 'data:text/javascript,export const useId=()=>"id",useRef=(v)=>globalThis.manualHooks.ref(v),useState=(v)=>globalThis.manualHooks.state(v),useEffect=()=>{};', shortCircuit: true };
    if (specifier === 'react-dom' && context.parentURL?.endsWith('/ManualEvent.tsx')) return { url: 'data:text/javascript,export const flushSync=(fn)=>fn();', shortCircuit: true };
    if (specifier === '@/customer/desk/Desk') return { url: 'data:text/javascript,export const PaperButton="button",Stamp="button";', shortCircuit: true };
    if (specifier === '@/customer/studio/research/client') return { url: 'data:text/javascript,export const createManualEvent=(...args)=>globalThis.manualCreate(...args),failureCopy=()=>"Save failed. Try again.";', shortCircuit: true };
    if (specifier.endsWith('.css')) return { url: 'data:text/javascript,export default {};', shortCircuit: true };
    if (specifier.startsWith('@/')) {
      const path = fileURLToPath(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url));
      if (existsSync(path)) return { url: pathToFileURL(path).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (/\.tsx?$/.test(url)) return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText };
    return next(url, context);
  },
});
const { readManualDetails, validateManualDetails, eventFromManual } = await import('../src/customer/studio/research/manual.ts');
const { ManualEvent } = await import('../src/customer/start/ManualEvent.tsx');
const valid = { title: 'Our night', dateISO: '2024-02-29', venue: 'Hall', city: 'Town' };

test('shared validation reports every field and retains its public result', () => {
  const bad = { title: '  ', dateISO: '2024-02-30', venue: 'x'.repeat(201), city: 'x'.repeat(101) };
  assert.deepEqual(Object.keys(validateManualDetails(bad).errors).sort(), ['city', 'dateISO', 'title', 'venue']);
  assert.equal(readManualDetails(bad), undefined);
  assert.deepEqual(readManualDetails({ ...valid, title: ' Our night ' }), valid);
  assert.equal(readManualDetails({ ...valid, extra: true }), undefined);
  assert.equal(readManualDetails({ ...valid, city: 'x\n' }), undefined);
  const event = eventFromManual(valid, 'https://example.com/event');
  assert.equal(event.sourceUrl, 'https://example.com/event');
  assert.ok(event.facts.every(fact => fact.source === 'Entered by you' && fact.provenance === 'customer'));
});

function harness(provider = 'ticketmaster') {
  const slots = []; let index = 0;
  globalThis.manualHooks = {
    ref(value) { const i = index++; return slots[i] ??= { current: value }; },
    state(value) { const i = index++; slots[i] ??= value; return [slots[i], v => { slots[i] = v; }]; },
  };
  const fallback = { provider, url: 'https://example.com/event', title: 'Prefilled' };
  const done = [];
  const render = (guidance) => { index = 0; return ManualEvent({ fallback, guidance, onDone: e => done.push(e), onCancel() {} }); };
  function walk(node, predicate) {
    if (!node || typeof node !== 'object') return;
    if (predicate(node)) return node;
    for (const child of [node.props?.children].flat(Infinity)) { const found = walk(child, predicate); if (found) return found; }
  }
  return { render, walk, done, fallback };
}

test('form gives linked field feedback, focuses first issue, retries and preserves values during failure', async () => {
  const h = harness(); let tree = h.render();
  const text = JSON.stringify(tree);
  assert.doesNotMatch(text, /blocks automated page reads/i);
  assert.match(text, /details/i);
  const fields = { title: '  ', dateISO: '2024-02-30', venue: 'x'.repeat(201), city: 'x'.repeat(101) };
  let focused = '';
  const inputs = Object.fromEntries(Object.keys(fields).map(key => [key, { focus() { focused = key; } }]));
  const form = { elements: { namedItem: key => inputs[key] } };
  const original = globalThis.FormData;
  globalThis.FormData = class { get(key) { return fields[key]; } };
  let calls = [];
  let reject;
  globalThis.manualCreate = (...args) => { calls.push(args); return new Promise((_, r) => { reject = r; }); };
  try {
    const submit = () => h.walk(tree, n => n.type === 'form').props.onSubmit({ preventDefault() {}, currentTarget: form });
    await submit();
    tree = h.render();
    assert.equal(focused, 'title'); assert.equal(calls.length, 0);
    for (const key of Object.keys(fields)) {
      const input = h.walk(tree, n => n.type === 'input' && n.props.name === key);
      assert.equal(input.props['aria-invalid'], true);
      const message = h.walk(tree, n => n.props?.id === input.props['aria-describedby']);
      assert.ok(message?.props.children, `${key} has associated guidance`);
    }
    Object.assign(fields, valid);
    const pending = submit();
    tree = h.render();
    assert.equal(h.walk(tree, n => n.type === 'form').props['aria-busy'], true);
    assert.ok(h.walk(tree, n => n.type === 'input' && n.props.name === 'title').props.disabled);
    assert.equal(h.walk(tree, n => n.type === 'input' && n.props.name === 'title').props['aria-invalid'], false);
    await submit();
    assert.equal(calls.length, 1, 'busy form does not submit again');
    assert.deepEqual(calls[0], [valid, h.fallback.url]);
    reject(new Error('offline')); await pending;
    tree = h.render();
    assert.match(JSON.stringify(tree), /Save failed/);
    assert.deepEqual(fields, valid);
    globalThis.manualCreate = async () => ({ title: 'Saved' });
    await submit();
    assert.deepEqual(h.done, [{ title: 'Saved' }]);
  } finally { globalThis.FormData = original; }
});

test('AXS form explains manual entry, suggests the slug and submits the customer’s edits', async () => {
  const { manualFallback } = await import('../src/customer/studio/research/access.ts');
  const h = harness('axs');
  Object.assign(h.fallback, manualFallback(new URL('https://www.axs.com/uk/events/42/our-night?ref=test')));
  const tree = h.render();
  const message = "AXS doesn't let us read its event pages automatically. Check these details and we'll make your stub.";
  assert.ok(h.walk(tree, n => n.type === 'p' && n.props.children === message));
  assert.equal(h.walk(tree, n => n.props?.name === 'title').props.defaultValue, 'our night');

  const { FormData, manualCreate } = globalThis;
  globalThis.FormData = class { get(key) { return valid[key]; } };
  globalThis.manualCreate = eventFromManual;
  try {
    await h.walk(tree, n => n.type === 'form').props.onSubmit({ preventDefault() {} });
    const [event] = h.done;
    assert.equal(event.title, valid.title);
    assert.equal(event.sourceUrl, 'https://www.axs.com/uk/events/42/our-night');
    assert.ok(event.facts.every(f => f.provenance === 'customer' && f.source === 'Entered by you'));
  } finally {
    globalThis.FormData = FormData;
    globalThis.manualCreate = manualCreate;
  }
});

test('KKday fallback asks for the event or visit date', () => {
  const h = harness('kkday');
  assert.match(JSON.stringify(h.render()), /event or visit date/i);
});


test('manual guidance remains available alongside provider-specific fallback copy', () => {
  const h = harness('axs');
  assert.match(JSON.stringify(h.render()), /AXS doesn't let us read/);
  assert.match(JSON.stringify(h.render('Choose a performance manually.')), /Choose a performance manually/);
});
