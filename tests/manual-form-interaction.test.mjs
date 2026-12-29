import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import ts from 'typescript';

const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://example.com/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.HTMLInputElement = dom.window.HTMLInputElement;
globalThis.FormData = dom.window.FormData;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@/customer/desk/Desk') return { url: 'data:text/javascript,export const PaperButton="button",Stamp="button";', shortCircuit: true };
    if (specifier === '@/customer/studio/research/client') return { url: 'data:text/javascript,export const createManualEvent=()=>Promise.resolve({}),failureCopy=()=>"Save failed.";', shortCircuit: true };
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
const React = await import('react');
const { createRoot } = await import('react-dom/client');
const { ManualEvent } = await import('../src/customer/start/ManualEvent.tsx');

async function renderForm(t) {
  const root = createRoot(document.getElementById('root'));
  t.after(async () => { await React.act(() => root.unmount()); });
  const fallback = { provider: 'ticketmaster', url: 'https://example.com/event', title: '' };
  await React.act(() => root.render(React.createElement(ManualEvent, { fallback, onDone() {}, onCancel() {} })));
  const form = document.querySelector('form');
  const field = name => form.elements.namedItem(name);
  const submit = () => React.act(() => form.querySelector('button[type="submit"]').click());
  const edit = (name, value) => React.act(() => {
    const input = field(name);
    // Use the native setter so React observes the edit on the input event.
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  const status = () => form.querySelector('[role="status"]').textContent;
  return { field, submit, edit, status };
}

function linkedError(input) {
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  const message = document.getElementById(input.getAttribute('aria-describedby'));
  assert.ok(message?.textContent, input.name + ' has associated guidance');
  return message;
}

function assertCorrected(input, message) {
  assert.equal(input.getAttribute('aria-invalid'), 'false');
  assert.equal(input.hasAttribute('aria-describedby'), false);
  assert.equal(message.isConnected, false);
}

test('correcting a blank form clears each error before resubmission', async t => {
  const { field, submit, edit, status } = await renderForm(t);
  await submit();
  assert.equal(document.activeElement, field('title'));
  const titleError = linkedError(field('title'));
  const dateError = linkedError(field('dateISO'));

  await edit('title', '  ');
  assert.match(linkedError(field('title')).textContent, /enter an event name/i);
  await edit('title', 'Our night');
  assertCorrected(field('title'), titleError);
  assert.equal(linkedError(field('dateISO')), dateError);
  assert.match(status(), /check the highlighted details/i);

  await edit('dateISO', '2024-02-29');
  assertCorrected(field('dateISO'), dateError);
  assert.match(status(), /check the details before continuing/i);
});

test('optional fields update their guidance as the validation problem changes', async t => {
  const { field, submit, edit, status } = await renderForm(t);
  await edit('title', 'Our night');
  await edit('dateISO', '2024-02-29');
  await edit('venue', 'x'.repeat(201));
  await edit('city', 'x'.repeat(101));
  await submit();
  const venueError = linkedError(field('venue'));
  const cityError = linkedError(field('city'));
  assert.match(venueError.textContent, /200 characters or fewer/i);

  await edit('venue', 'Hall\t');
  assert.match(linkedError(field('venue')).textContent, /control characters/i);
  await edit('venue', 'Hall');
  assertCorrected(field('venue'), venueError);
  assert.equal(linkedError(field('city')), cityError);
  await edit('city', '');
  assertCorrected(field('city'), cityError);
  assert.match(status(), /check the details before continuing/i);
});
