import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const stub = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith(".module.css")) return stub("export default new Proxy({}, {get: (_, k) => k});");
    if (specifier === "next/navigation") return stub("export const useRouter = () => globalThis.searchHarness.router; export const useSearchParams = () => new URLSearchParams();");
    if (specifier === "@/customer/studio/research/client") return stub("export const searchEvents = q => globalThis.searchHarness.search(q);");
    if (specifier === "@/customer/studio/fixtures") return stub("export const NEATHACK = {title:'Demo'}; export const PALE_HOURS = {title:'Pale'}; export const HARBOUR_GAME = {title:'Harbour'};");
    if (specifier === "@/customer/flows/events") return stub("export const flow = (...args) => globalThis.searchHarness.flows.push(args); export const errorCode = () => 'unknown';");
    if (specifier === "../new/NewStub") return stub("export const PICK_KEY = 'pick';");
    if (specifier === "@/customer/desk/Desk") return stub("export const MarkLegend = 'legend'; export const SourceMark = 'source'; export const Tag = 'tag'; export const Tags = 'tags'; export const TearLink = 'tear';");
    if (specifier === "@/customer/pages/ui") return stub("export const LeavesMark = 'leaves';");
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith('/SearchShows.tsx')) return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText };
    return next(url, context);
  },
});
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = { event: undefined, document: { activeElement: null }, HTMLIFrameElement: class {}, setTimeout: (...a) => setTimeout(...a), clearTimeout: (...a) => clearTimeout(...a) };
const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { SearchShows } = await import('../src/app/search/SearchShows.tsx');
const nodes = (node) => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const event = (title, type = 'concert') => ({ title, type, facts: [] });

test('results belong to the current trimmed query through debounce, races, failure and selection', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests = [], paths = [], flows = [], stored = [];
  globalThis.sessionStorage = { setItem: (...args) => stored.push(args) };
  globalThis.searchHarness = { router: { push: p => paths.push(p) }, flows, search: q => new Promise((resolve, reject) => requests.push({ q, resolve, reject })) };
  let tree;
  function Probe() { tree = SearchShows(); return null; }
  const container = { nodeType: 1, namespaceURI: 'http://www.w3.org/1999/xhtml', tagName: 'DIV', ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} }, addEventListener() {}, removeEventListener() {}, appendChild() {}, removeChild() {} };
  const root = createRoot(container);
  const all = () => nodes(tree);
  const get = type => all().find(n => n.type === type);
  const rows = () => all().filter(n => n.type === 'button');
  const status = () => all().find(n => n.props?.['data-announce'] === '').props.children;
  const change = value => act(() => get('input').props.onChange({ target: { value } }));
  const enter = () => act(() => get('form').props.onSubmit({ preventDefault() {} }));
  const tick = ms => act(async () => { t.mock.timers.tick(ms); });
  const resolve = (request, value) => act(async () => { request.resolve(value); await Promise.resolve(); });
  try {
    await act(() => root.render(h(Probe)));
    await tick(0);
    await resolve(requests[0], [event('Old')]);
    const oldClick = rows()[0].props.onClick;
    await change('new');
    assert.equal(status(), 'Searching…');
    assert.equal(rows().length, 0);
    await enter();
    await act(() => oldClick());
    assert.deepEqual(paths, []);
    assert.equal(flows.filter(x => x[0] === 'select_item').length, 0);
    await change('newer');
    await tick(249);
    assert.equal(requests.length, 1);
    await tick(1);
    assert.equal(requests[1].q, 'newer');
    await change('latest');
    await tick(250);
    await resolve(requests[2], [event('Current'), event('Game', 'game')]);
    await resolve(requests[1], [event('Late')]);
    assert.equal(rows().length, 2);
    await change(' latest ');
    assert.equal(rows().length, 2, 'whitespace does not change ownership');
    await tick(250);
    assert.equal(requests.length, 3);
    await act(() => all().find(n => n.type === 'tag' && n.props.children === 'Games').props.onClick());
    await enter();
    assert.equal(paths[0], '/new?q=Game&pick=1');
    assert.equal(JSON.parse(stored[0][1]).title, 'Game');
    assert.equal(flows.find(x => x[0] === 'select_item')[1].index, 1);
    await change('fail');
    await tick(250);
    await act(async () => { requests[3].reject(new Error('Search failed')); await Promise.resolve(); });
    assert.equal(status(), 'Search failed');
    assert.equal(rows().length, 0);
    await enter();
    assert.equal(paths.length, 1);
    await change('');
    assert.equal(rows().length, 0);
    assert.equal(status(), 'Searching…');
    await tick(0);
    await resolve(requests[4], []);
    assert.equal(status(), '');
    await change('empty');
    await tick(250);
    await resolve(requests[5], []);
    assert.match(status(), /No shows found/);
    assert.equal(flows.filter(x => x[0] === 'search_results').length, 5);
    await change('demo');
    await tick(250);
    await resolve(requests[6], [event('Demo', 'game')]);
    await act(() => rows()[0].props.onClick());
    assert.equal(paths[1], '/new?demo=neathack');
    await change('in flight');
    await tick(250);
    await change('');
    await resolve(requests[7], [event('Too late')]);
    assert.equal(status(), 'Searching…');
    assert.equal(rows().length, 0);
    await enter();
    assert.equal(paths.length, 2);
    await tick(0);
    await resolve(requests[8], []);
  } finally {
    await act(() => root.unmount());
    t.mock.timers.reset();
    delete globalThis.searchHarness;
    delete globalThis.sessionStorage;
  }
});
