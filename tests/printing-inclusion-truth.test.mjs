import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const stub = code => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/Printing.tsx') && specifier === 'react') return stub('export const useState=(...a)=>globalThis.printHarness.useState(...a), useRef=(...a)=>globalThis.printHarness.useRef(...a), useMemo=(f)=>f(), useEffect=(f)=>globalThis.printHarness.useEffect(f), useLayoutEffect=(f)=>globalThis.printHarness.useLayoutEffect(f);');
    if (specifier.endsWith('.module.css')) return stub('export default new Proxy({}, {get:(_,k)=>String(k)})');
    if (specifier === '@/customer/studio/stub/StubView') return stub('export function StubView({stub}) { globalThis.printHarness.preview=stub; return null; }');
    if (specifier === '@/customer/landing/MotionContext') return stub('export const useReducedMotion=()=>true;');
    if (specifier === '@/customer/studio/feedback') return stub('export const play=()=>{}, stopPrint=()=>{}, haptic=()=>{};');
    if (specifier === '@/customer/flows/events') return stub('export const clock=()=>0, since=()=>0, errorCode=()=>"error", flow=(...a)=>globalThis.printHarness.flows.push(a);');
    if (specifier === '@/customer/desk/Desk') return stub('export const SourceMark=()=>null, MarkLegend=()=>null, Stamped=({children})=>children, TearLink=({children,onClick})=>globalThis.ReactForPrint.createElement("button",{onClick},children);');
    if (specifier === '@/customer/wayfinding/PathTrack') return stub('export const PathTrack=()=>null;');
    if (specifier === '@/customer/start/make') return stub('export const inputSource=()=>"demo";');
    if (specifier === '../facts/FactsReview') return stub('export const GROUP_TITLE={source:"Source",unsure:"Unsure",missing:"Missing"}, whenLabel=()=>"";');
    if (specifier === './client' && context.parentURL?.endsWith('/Printing.tsx')) return stub('export const researchEvent=()=>Promise.reject(new Error("unexpected"));');
    let url;
    if (specifier.startsWith('@/')) url = new URL(`../src/${specifier.slice(2)}`, import.meta.url);
    else if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) url = new URL(specifier, context.parentURL);
    if (url) for (const ext of ['.ts', '.tsx']) { const u = new URL(url.href + ext); if (existsSync(fileURLToPath(u))) return {url:u.href,shortCircuit:true}; }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith('file:') && /\.tsx?$/.test(url)) return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(fileURLToPath(url),'utf8'),{fileName:fileURLToPath(url),compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText};
    return next(url, context);
  },
});
const React = await import('react');
globalThis.ReactForPrint = React;
const { renderToStaticMarkup } = await import('react-dom/server');
const { Printing } = await import('../src/customer/studio/research/Printing.tsx');
const { isFactIncluded } = await import('../src/customer/studio/facts/inclusion.ts');
const { newStub } = await import('../src/customer/studio/fixtures.ts');

function harness(event) {
  const slots=[], effects=[], flows=[], intervals=[], timers=[]; let cursor=0, first=true, done;
  const h = globalThis.printHarness = {
    flows, preview:null,
    useState(initial) { const i=cursor++; if (!(i in slots)) slots[i]=typeof initial==='function'?initial():initial; return [slots[i], value => {slots[i]=typeof value==='function'?value(slots[i]):value;}]; },
    useRef(initial) { const i=cursor++; return slots[i] ??= {current:initial}; },
    useEffect(fn) { if (first) effects.push(fn); },
    useLayoutEffect(fn) { fn(); },
  };
  globalThis.document={activeElement:null}; globalThis.HTMLElement=class {};
  globalThis.window={setTimeout(fn,ms){timers.push({fn,ms});return timers.length;},clearTimeout(){},setInterval(fn){intervals.push(fn);return intervals.length;},clearInterval(){}};
  function render() { cursor=0; const tree=Printing({input:{event},stubId:'test',onDone:e=>{done=e;},onError:e=>{throw Error(e);}}); first=false; renderToStaticMarkup(tree); return tree; }
  let tree=render(); effects.forEach(f=>f());
  return {h, render(){return tree=render();}, tree:()=>tree, finish(){ const now=Date.now; try { let time=now()+10000; Date.now=()=>time; intervals[0](); time+=10000; intervals[0](); timers.find(t=>t.ms===0).fn(); return done; } finally { Date.now=now; }}};
}
function nodes(node, predicate, out=[]) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { node.forEach(n=>nodes(n,predicate,out)); return out; }
  if (predicate(node)) out.push(node);
  nodes(node.props?.children,predicate,out); return out;
}
const fact = (id,label,value,kept=false,extra={}) => ({id,label,value,kept,source:'ticket',provenance:'simulated',confidence:0.95,...extra});
const event = {title:'Show',dateISO:'2024-10-12',venue:'Hall',city:'Town',type:'concert',facts:[
  fact('title','Show','Show'),fact('date','12 October','2024-10-12'),fact('venue','Hall','Hall'),
  fact('repeat','First extra','First',false,{confidence:0.4}),fact('repeat','Second extra','Second',true),
  fact('missing','Missing extra','',true),fact('pending','Pending extra','something',true,{provenance:'pending'}),
]};
const row = (tree, label) => nodes(tree,n=>n.type==='li' && renderToStaticMarkup(n).includes(label))[0];
const buttons = node => nodes(node,n=>n.type==='button');

test('receipt truthfully distinguishes core, unavailable and selectable lines and completion matches preview', () => {
  const x=harness(event); let tree=x.tree();
  for (const label of ['Show','12 October','Hall']) { const r=row(tree,label); assert.match(renderToStaticMarkup(r),/Included by default/); assert.equal(buttons(r).length,0); }
  for (const label of ['Missing extra','Pending extra']) { const r=row(tree,label); assert.match(renderToStaticMarkup(r),/Unavailable/); assert.equal(buttons(r).length,0); }
  let first=row(tree,'First extra'), second=row(tree,'Second extra');
  assert.match(renderToStaticMarkup(first),/unsure/); assert.match(renderToStaticMarkup(first),/Not selected/); assert.match(renderToStaticMarkup(second),/Selected for stub/);
  assert.equal(buttons(first)[0].props['aria-label'],'Add to stub: First extra');
  assert.equal(buttons(second)[0].props['aria-label'],'Remove from stub: Second extra');
  assert.equal(buttons(first)[0].props['aria-describedby'], nodes(first,n=>n.props?.id?.startsWith('receipt-status-'))[0].props.id);
  buttons(first)[0].props.onClick(); tree=x.render();
  assert.equal(buttons(row(tree,'First extra'))[0].props['aria-label'],'Remove from stub: First extra');
  assert.match(renderToStaticMarkup(row(tree,'First extra')),/Selected for stub/);
  buttons(row(tree,'Second extra'))[0].props.onClick(); tree=x.render();
  assert.equal(buttons(row(tree,'Second extra'))[0].props['aria-label'],'Add to stub: Second extra');
  assert.match(renderToStaticMarkup(row(tree,'Second extra')),/Not selected/);
  assert.deepEqual(x.h.flows.filter(([name])=>name==='reveal_fact_toggle').map(([,p])=>p.kept),[true,false]);
  const preview=x.h.preview; const result=x.finish(); const final=newStub(result,'test');
  for (const f of result.facts) { const p=preview.event.facts.find(v=>v.clientEntityKey===f.clientEntityKey); assert.equal(isFactIncluded(preview,p),isFactIncluded(final,f)); }
  assert.deepEqual(result.facts.filter(f=>f.id==='repeat').map(f=>f.kept),[true,false]);
  assert.deepEqual(result.facts.slice(0,3).map(f=>f.kept),[false,false,false]);
});

test('core status follows event fields even when the fact and event disagree', () => {
  const x=harness({...event,dateISO:'',venue:'',facts:[fact('date','Date present in fact','2024-10-12',true),fact('venue','Venue present in fact','Hall',true),fact('title','Missing fact value','',false)]});
  for (const label of ['Date present in fact','Venue present in fact']) { const r=row(x.tree(),label); assert.match(renderToStaticMarkup(r),/Core detail hidden or missing/); assert.equal(buttons(r).length,0); }
  assert.match(renderToStaticMarkup(row(x.tree(),'Missing fact value')),/Included by default/);
});
