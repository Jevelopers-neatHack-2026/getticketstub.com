import assert from 'node:assert/strict';
import { test, beforeEach, afterEach } from 'node:test';
import { registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const src = new URL('../src/', import.meta.url);
const stub = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
const tsFile = (url) => ['.ts', '.tsx'].map((ext) => new URL(`${url.href}${ext}`)).find((u) => existsSync(fileURLToPath(u)));
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.module.css')) return stub('export default {};');
    if (specifier === 'next/navigation') return stub('export const useRouter = () => ({push: (...a) => globalThis.claimTest.pushes.push(a)});');
    if (specifier === '@/customer/account/useAccount') return stub('export const useAccount = () => globalThis.claimTest.account;');
    if (specifier === '@/customer/account/api') return stub('export const api = { claimInfo: (...a) => globalThis.claimTest.info(...a), claim: (...a) => globalThis.claimTest.claim(...a) }; export class ApiError extends Error {}');
    if (specifier === '@/customer/studio/store') return stub('export const upsertStub = (...a) => globalThis.claimTest.save(...a);');
    if (specifier === '@/customer/flows/events') return stub("export const flow = (...a) => globalThis.claimTest.events.push(a); export const errorCode = () => 'unavailable';");
    if (specifier === '@/customer/studio/feedback') return stub('export const haptic = () => {};');
    if (specifier === '@/customer/pages/useMounted') return stub('export const useMounted = () => true;');
    if (specifier === '@/customer/pages/share') return stub("export const formatDate = () => '';");
    if (specifier === '@/customer/account/signin') return stub('export const openSignIn = () => {};');
    if (specifier === '@/customer/feedback-messages/messages') return stub("export const messageFor = () => ({message:'error'}); export const codeOf = () => 'unavailable';");
    if (specifier === '@/customer/a11y/announce') return stub('export const useAnnounce = () => {};');
    if (specifier === '@/customer/desk/Desk') return stub('export const MarkLegend = () => null, PaperButton = () => null, Stamp = () => null, Stamped = () => null, TearLink = () => null;');
    if (specifier === '@/customer/pages/ui') return stub('export const PageShell = (p) => { globalThis.claimTest.tree = p.children; return null; }; export const LeavesMark = () => null, FriendlyError = () => null, OnDesk = () => null; export const ui = {};');
    if (specifier === '@/customer/studio/stub/StubView') return stub('export const StubView = () => null;');
    if (specifier.startsWith('@/')) { const u = tsFile(new URL(specifier.slice(2), src)); if (u) return { url: u.href, shortCircuit: true }; }
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:') && !/\.[cm]?[jt]sx?$/.test(specifier)) { const u = tsFile(new URL(specifier, context.parentURL)); if (u) return { url: u.href, shortCircuit: true }; }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith('file:') && /\.tsx?$/.test(new URL(url).pathname)) return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }, fileName: fileURLToPath(url) }).outputText };
    return next(url, context);
  },
});
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = { event: undefined, document: { activeElement: null }, HTMLIFrameElement: class {} };
const React = await import('react');
const { createRoot } = await import('react-dom/client');
const { default: Client } = await import('../src/app/claim/g/[token]/GuestClaimClient.tsx');
const { act, createElement: h } = React;
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const stubData = { id: 'stub-id', event: { title: 'Show' } };
const roots = [];
function mount() {
  const requests = [], saves = [], events = [], pushes = [];
  const state = globalThis.claimTest = { account: { status: 'in', account: { id: 'a', email: 'a@example.test' }, savingOff: false }, info: async () => ({ stub: stubData, guestName: 'Guest', expired: false, claimed: false }), claim: () => { const d = deferred(); requests.push(d); return d.promise; }, save: (s) => { saves.push(s); return state.saveResult; }, saveResult: false, events, pushes };
  const container = { nodeType: 1, namespaceURI: 'http://www.w3.org/1999/xhtml', tagName: 'DIV', ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} }, addEventListener() {}, removeEventListener() {}, appendChild() {}, removeChild() {} };
  const root = createRoot(container); roots.push(root);
  const render = (token = 'token-a') => act(async () => { root.render(h(Client, { token })); await Promise.resolve(); });
  const walk = (node, out = []) => { if (Array.isArray(node)) node.forEach((n) => walk(n, out)); else if (React.isValidElement(node)) { out.push(node); walk(node.props.children, out); } return out; };
  const text = () => { const read = (n) => Array.isArray(n) ? n.map(read).join(' ') : React.isValidElement(n) ? read(n.props.children) : typeof n === 'string' ? n : ''; return read(state.tree); };
  const click = (label) => act(() => { const el = walk(state.tree).find((n) => n.props.onClick && textOf(n).includes(label)); assert.ok(el, `missing button ${label}; text: ${text()}`); el.props.onClick(); });
  const textOf = (n) => { const read = (x) => Array.isArray(x) ? x.map(read).join(' ') : React.isValidElement(x) ? read(x.props.children) : typeof x === 'string' ? x : ''; return read(n); };
  return { state, requests, saves, events, pushes, render, click, text, unmount: () => act(() => root.unmount()) };
}
const settle = (fn) => act(async () => { fn(); await Promise.resolve(); });
beforeEach((t) => t.mock.timers.enable({ apis: ['setTimeout'] }));
afterEach(async (t) => { for (const r of roots.splice(0)) await act(() => r.unmount()); t.mock.timers.reset(); });

test('failed device save allows local retry and explicit continue without another claim event', async (t) => {
  const m = mount(); await m.render(); await m.click('Claim my stub'); await settle(() => m.requests[0].resolve({ stub: stubData }));
  assert.match(m.text(), /account/i); assert.match(m.text(), /device/i); await act(() => t.mock.timers.tick(1000)); assert.equal(m.pushes.length, 0);
  await m.click('Try again'); assert.equal(m.saves.length, 2); assert.equal(m.requests.length, 1);
  assert.deepEqual(m.events.filter(([name]) => name === 'claim_complete'), [['claim_complete', { flow: 'guest', result: 'claimed', storage: 'failed' }]]);
  assert.deepEqual(m.saves[0], { ...stubData, torn: true });
  m.state.saveResult = true; await m.click('Try again'); assert.equal(m.saves.length, 3); await act(() => t.mock.timers.tick(900)); assert.equal(m.pushes.length, 1);
  assert.doesNotMatch(JSON.stringify(m.events), /Guest|stub-id|token-a|example/);
});

test('continue after failure navigates explicitly', async () => {
  const m = mount(); await m.render(); await m.click('Claim my stub'); await settle(() => m.requests[0].resolve({ stub: stubData })); await m.click('Continue'); assert.equal(m.pushes.length, 1);
});

test('successful save redirects after delay', async (t) => {
  const m = mount(); m.state.saveResult = true; await m.render(); await m.click('Claim my stub'); await settle(() => m.requests[0].resolve({ stub: stubData })); assert.equal(m.pushes.length, 0); await act(() => t.mock.timers.tick(900)); assert.equal(m.pushes[0][0], '/wall?pinned=stub-id');
});

test('account or token change discards pending replies and cancels redirects', async (t) => {
  const m = mount(); await m.render(); await m.click('Claim my stub'); m.state.account = { status: 'in', account: { id: 'b', email: 'b@example.test' }, savingOff: false }; await m.render(); await settle(() => m.requests[0].resolve({ stub: stubData })); assert.equal(m.saves.length, 0); assert.equal(m.events.filter(([n]) => n === 'claim_complete').length, 0);
  m.state.saveResult = true; await m.click('Claim my stub'); await settle(() => m.requests[1].resolve({ stub: stubData })); await m.render('token-b'); await act(() => t.mock.timers.tick(1000)); assert.equal(m.pushes.length, 0);
});

test('unmount discards pending reply and cancels redirect', async (t) => {
  const m = mount(); await m.render(); await m.click('Claim my stub'); await m.unmount(); await settle(() => m.requests[0].resolve({ stub: stubData })); assert.equal(m.saves.length, 0); assert.equal(m.events.filter(([n]) => n === 'claim_complete').length, 0);
  const n = mount(); n.state.saveResult = true; await n.render(); await n.click('Claim my stub'); await settle(() => n.requests[0].resolve({ stub: stubData })); await n.unmount(); await act(() => t.mock.timers.tick(1000)); assert.equal(n.pushes.length, 0);
});

test('a changed token drops a pending failure and account change cancels a scheduled redirect', async (t) => {
  const m = mount(); await m.render(); await m.click('Claim my stub'); await m.render('token-b'); await settle(() => m.requests[0].reject(new Error('private details')));
  assert.equal(m.events.filter(([n]) => n === 'claim_complete').length, 0); assert.equal(m.saves.length, 0);
  m.state.saveResult = true; await m.click('Claim my stub'); await settle(() => m.requests[1].resolve({ stub: stubData }));
  m.state.account = { status: 'out', account: null, savingOff: false }; await m.render('token-b'); await act(() => t.mock.timers.tick(1000)); assert.equal(m.pushes.length, 0);
});

test('changing account removes an unsaved confirmed copy', async () => {
  const m = mount(); await m.render(); await m.click('Claim my stub'); await settle(() => m.requests[0].resolve({ stub: stubData }));
  m.state.account = { status: 'in', account: { id: 'b', email: 'b@example.test' }, savingOff: false }; await m.render();
  assert.doesNotMatch(m.text(), /couldn.t save/i); assert.equal(m.saves.length, 1); assert.match(m.text(), /Claim my stub/);
});

test('server failure does not save or navigate and reports only a safe error', async (t) => {
  const m = mount(); await m.render(); await m.click('Claim my stub'); await settle(() => m.requests[0].reject(new Error('private details')));
  await act(() => t.mock.timers.tick(1000)); assert.equal(m.saves.length, 0); assert.equal(m.pushes.length, 0);
  assert.deepEqual(m.events.filter(([n]) => n === 'claim_complete'), [['claim_complete', { flow: 'guest', result: 'error', error_code: 'unavailable' }]]);
});
