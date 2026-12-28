import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const fake = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
const modules = {
  "next/navigation": "export const useRouter = () => ({push: (...a) => globalThis.claimTest.push(...a)});",
  "@/customer/desk/Desk": "export const Field='Field', MarkLegend='MarkLegend', PunchTabs='PunchTabs', Rule='Rule', Stamp='Stamp', TearLink='TearLink';",
  "@/customer/studio/stub/StubView": "export const StubView='StubView';",
  "@/customer/studio/stub/fonts": "export const FIELD_LABELS={};",
  "@/customer/studio/editor/TypographyPanel": "export const TypographyPanel='TypographyPanel';",
  "@/customer/studio/feedback": "export const haptic=(...a)=>globalThis.claimTest.haptic(...a), play=()=>{};",
  "@/customer/studio/store": "export const upsertStub=(...a)=>globalThis.claimTest.save(...a), encodeStub=(s)=>s.id;",
  "@/customer/studio/types": "export const withGuestName=(s,n)=>({...s, personal:{...s.personal, name:n}});",
  "@/customer/pages/ui": "export const PageShell='PageShell', FriendlyError='FriendlyError', OnDesk='OnDesk', ui={};",
  "@/customer/pages/organizer": "export const decodeDesign=()=>({allowed:['classic','minimal'],locks:{}}), designEvent=()=>({title:'Event'}), designStub=(_d,o)=>({id:o.id, edition:o.edition, personal:{}});",
  "@/customer/pages/storyImage": "export const photoToDataUrl=async()=> 'data:image/test';",
  "@/customer/pages/useMounted": "export const useMounted=()=>true;",
  "../LockSwitch": "export const Padlock='Padlock';",
  "@/customer/flows/events": "export const flow=(...a)=>globalThis.claimTest.flow(...a);",
};
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.module.css')) return fake('export default {};');
    if (modules[specifier]) return fake(modules[specifier]);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith('OrganizerClaimClient.tsx')) return { format:'module', shortCircuit:true, source:ts.transpileModule(readFileSync(fileURLToPath(url),'utf8'), {compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText };
    return next(url, context);
  },
});
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = { event: undefined, document: { activeElement: null }, HTMLIFrameElement: class {} };
const React = await import('react');
const { createRoot } = await import('react-dom/client');
const { default: Claim } = await import('../src/app/organizer/claim/OrganizerClaimClient.tsx');
const { act, createElement } = React;
const roots = [];
afterEach(async () => { for (const root of roots.splice(0)) await act(() => root.unmount()); });
function walk(node, predicate, found = []) {
  if (!node || typeof node !== 'object') return found;
  if (Array.isArray(node)) { for (const child of node) walk(child, predicate, found); return found; }
  if (predicate(node)) found.push(node);
  walk(node.props?.children, predicate, found);
  return found;
}
async function mount() {
  const out = {}, saved = [], events = [], paths = [], haptics = [];
  let allow = false;
  globalThis.claimTest = { save: (s) => { saved.push(s); return allow; }, flow: (...a) => events.push(a), push: (p) => paths.push(p), haptic: (...a) => haptics.push(a) };
  function Probe() { out.tree = Claim({token:'design'}); return null; }
  const container = { nodeType:1, namespaceURI:'http://www.w3.org/1999/xhtml', tagName:'DIV', ownerDocument:{nodeType:9,addEventListener(){},removeEventListener(){}}, addEventListener(){},removeEventListener(){},appendChild(){},removeChild(){} };
  const root = createRoot(container); roots.push(root);
  await act(() => root.render(createElement(Probe)));
  const get = (type) => walk(out.tree, n => n.type === type)[0];
  const submit = () => get('form').props.onSubmit({preventDefault(){}});
  return {out, saved, events, paths, haptics, get, submit, allow: () => { allow = true; }};
}

test('refused device write retains the form, reports error, and permits one successful retry', async () => {
  const m = await mount();
  await act(() => { m.get('Field').props.onChange({target:{value:'Ada'}}); m.get('PunchTabs').props.onChange('minimal'); });
  await act(() => m.get('TearLink').props.onClick());
  await act(() => m.get('TypographyPanel').props.onChange({personal:{typography:{font:'custom'}}}));
  await act(async () => { await m.get('input').props.onChange({currentTarget:{files:[{}]}}); });
  await act(() => m.get('textarea').props.onChange({target:{value:'A memory'}}));
  await act(() => m.submit());
  assert.equal(m.saved.length, 1); assert.deepEqual(m.paths, []); assert.deepEqual(m.haptics, []);
  assert.deepEqual(m.events.at(-1), ['claim_complete', {flow:'organizer',result:'error',storage:'failed'}]);
  assert.equal(m.get('Field').props.value, 'Ada'); assert.equal(m.get('Field').props['aria-invalid'], false);
  assert.equal(m.get('PunchTabs').props.value, 'minimal'); assert.equal(m.get('textarea').props.value, 'A memory');
  assert.equal(m.get('img').props.src, 'data:image/test'); assert.deepEqual(m.get('StubView').props.stub.personal.typography, {font:'custom'});
  assert.ok(walk(m.out.tree, n => n.props?.role === 'alert').length); assert.equal(m.get('Stamp').props.disabled, false);
  m.allow();
  await act(() => { m.submit(); m.submit(); });
  assert.equal(m.saved.length, 2); assert.equal(m.saved[1].id, m.saved[0].id); assert.equal(m.paths.length, 1); assert.equal(m.haptics.length, 1);
  assert.deepEqual(m.events.at(-1), ['claim_complete', {flow:'organizer',result:'claimed',storage:'ok'}]);
  assert.deepEqual(m.saved[1].photos, ['data:image/test']); assert.equal(m.saved[1].personal.note, 'A memory');
  assert.deepEqual(m.saved[1].personal.typography, {font:'custom'}); assert.equal(m.saved[1].edition, 'minimal');
});

test('missing name is validation only and does not write', async () => {
  const m = await mount(); await act(() => m.submit());
  assert.equal(m.saved.length, 0); assert.deepEqual(m.paths, []); assert.deepEqual(m.haptics, []);
  assert.deepEqual(m.events.at(-1), ['claim_invalid', {flow:'organizer',reason:'name_missing'}]);
  assert.equal(m.get('Field').props['aria-invalid'], true); assert.match(m.get('Field').props.hint, /name/i);
  assert.equal(walk(m.out.tree, n => n.props?.role === 'alert').length, 0);
});
