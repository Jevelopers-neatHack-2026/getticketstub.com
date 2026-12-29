import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Exercise the component's event handlers with a small hook/element harness. Native checkbox
// keyboard behavior belongs to the browser; its resulting change event is exercised here.
const harness = `export let slots=[], index=0; export function reset(){slots=[]} export function begin(){index=0}
export function useState(initial){const i=index++; if(!(i in slots)) slots[i]=initial; return [slots[i], v=>{slots[i]=typeof v==='function'?v(slots[i]):v}];}
export function useRef(initial){const i=index++; if(!(i in slots)) slots[i]={current:initial}; return slots[i]}
export function useId(){index++; return 'test-id'}`;
const moduleUrl = code => `data:text/javascript,${encodeURIComponent(code)}`;
const hookUrl = moduleUrl(harness);
const src = new URL('../src/', import.meta.url);
const tsFile = url => ['.ts','.tsx'].map(ext => new URL(url.href+ext)).find(u => existsSync(fileURLToPath(u)));
registerHooks({
  resolve(s,c,next) {
    if(s === 'react') return {url:hookUrl,shortCircuit:true};
    if(s === 'react/jsx-runtime') return {url:moduleUrl('export const Fragment="fragment"; export function jsx(type,props){return {type,props:props||{}}} export const jsxs=jsx;'),shortCircuit:true};
    if(s.endsWith('.module.css')) return {url:moduleUrl('export default new Proxy({}, {get:(_,k)=>k})'),shortCircuit:true};
    if(s === '@/customer/desk/Desk') return {url:moduleUrl('export const PaperButton="button", TearLink="button", PunchTabs="tabs"'),shortCircuit:true};
    const u = s.startsWith('@/') ? tsFile(new URL(s.slice(2),src)) : s.startsWith('.') && c.parentURL?.startsWith('file:') && !/\.[cm]?[jt]sx?$/.test(s) ? tsFile(new URL(s,c.parentURL)) : null;
    return u ? {url:u.href,shortCircuit:true} : next(s,c);
  },
  load(url,c,next) { if(url.startsWith('file:') && /\.tsx?$/.test(new URL(url).pathname)) return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(fileURLToPath(url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText}; return next(url,c); }
});
const hooks = await import(hookUrl);
const { OwnAssetPanel } = await import('../src/customer/studio/editor/OwnAssetPanel.tsx');
globalThis.FileReader = class { readAsDataURL() { this.result='data:image/png;base64,' + Buffer.from(png).toString('base64'); queueMicrotask(()=>this.onload()); } };
const png = new Uint8Array(26); png.set([137,80,78,71,13,10,26,10]); png.set([73,72,68,82],12); png[19]=64; png[23]=64; png[25]=6;
const hash = createHash('sha256').update(png).digest('hex');
const file = name => new File([png],name,{type:'image/png'});
function flatten(n) { if(!n || typeof n !== 'object') return []; return [n,...(Array.isArray(n.props?.children)?n.props.children:[n.props?.children]).flatMap(flatten)]; }
function text(n) { if(n == null) return ''; if(typeof n !== 'object') return String(n); return (Array.isArray(n.props?.children)?n.props.children:[n.props?.children]).map(text).join(''); }
function mount(assets=[]) {
  hooks.reset(); const calls=[], changes=[]; let response=()=>({ok:false,status:400,json:async()=>({error:{message:'Server rejected uploaded asset.'}})});
  globalThis.fetch=async (...args)=>{calls.push(args); return response()};
  const stub={personal:{},ownAssets:assets,versions:[{id:'v',art:{}}],currentVersionId:'v'};
  const render=()=>{hooks.begin(); return flatten(OwnAssetPanel({stub,onChange:s=>changes.push(s),scope:'personal_stub'}));};
  const get=(type, label)=>render().find(n=>n.type===type && (label===undefined || text(n).includes(label)));
  const click=async label=>{const n=get('button',label); assert.ok(n, label); await n.props.onClick(); for(let i=0;i<200 && get('button','Uploading…');i++) await new Promise(resolve=>setTimeout(resolve,5));};
  const select=async f=>{const n=render().find(n=>n.type==='input' && n.props.type==='file'); await n.props.onChange({currentTarget:{files:f?[f]:[],value:''}});};
  const check=()=>render().find(n=>n.type==='input' && n.props.type==='checkbox');
  return {render,get,click,select,check,calls,changes,setResponse:r=>response=r};
}
const asset = id => ({id,name:id+'.png',version:1,status:'active',width:64,height:64,assetHash:'abcd',src:'data:',hasTransparency:false});

test('selection requires explicit confirmation, then saves and resets', async()=>{
  const m=mount(); assert.equal(m.check()?.props.checked,false);
  await m.select(file('first.png')); assert.equal(m.calls.length,0); assert.equal(m.changes.length,0);
  assert.match(m.render().map(text).join(' '),/first\.png/);
  await m.click('Save asset'); assert.equal(m.calls.length,0); assert.equal(m.changes.length,0);
  m.check().props.onChange({target:{checked:true}}); // native Space on the focused checkbox fires change
  m.setResponse(()=>{throw new TypeError('offline')}); await m.click('Save asset');
  assert.equal(m.calls.length,1); assert.equal(JSON.parse(m.calls[0][1].body).ownerDeclaredRights,true);
  assert.equal(m.changes.length,1); assert.equal(m.changes[0].ownAssets[0].usagePermission.generativeRefAllowed,false);
  assert.equal(m.check()?.props.checked,false);
});

test('failed file retries only for its selected replacement; target changes and cancellation clear consent',async()=>{
  const m=mount([asset('asset-a'),asset('asset-b')]);
  const replacements=()=>m.render().filter(n=>n.type==='button' && text(n)==='Replace');
  await replacements()[0].props.onClick(); await m.select(file('replacement.png'));
  assert.match(m.render().map(text).join(' '),/a\.png/); m.check().props.onChange({target:{checked:true}});
  await m.click('Save asset'); assert.equal(m.calls.length,1); assert.equal(JSON.parse(m.calls[0][1].body).replaceAssetId,'asset-a'); assert.equal(m.changes.length,0);
  m.check().props.onChange({target:{checked:false}}); await m.click('Retry upload'); assert.equal(m.calls.length,1);
  m.check().props.onChange({target:{checked:true}}); await m.click('Retry upload'); assert.equal(m.calls.length,2);
  await replacements()[1].props.onClick(); await m.select(file('other.png'));
  assert.equal(m.check().props.checked,false); await m.click('Save asset'); assert.equal(m.calls.length,2); assert.equal(m.changes.length,0);
  await m.click('Cancel'); assert.equal(m.check().props.checked,false); assert.equal(m.calls.length,2);
});


test('replacement success records the selected file and a new choice is required after cancellation',async()=>{
  const m=mount([asset('asset-a')]);
  await m.render().find(n=>n.type==='button' && text(n)==='Replace').props.onClick();
  await m.select(file('new.png')); assert.equal(m.calls.length,0); assert.equal(m.changes.length,0);
  m.check().props.onChange({target:{checked:true}});
  m.setResponse(()=>({ok:true,status:200,json:async()=>({asset:{...asset('asset-a'),name:'new.png',version:2,assetHash:hash,src:`/api/files/${hash}.png`,hasTransparency:true,bytes:png.byteLength,mime:'image/png',origin:'user_provided',usagePermission:{granted:true,ownerDeclaredRights:true,scope:'personal_stub',recordedAt:'2026-01-01',generativeRefAllowed:false},lowPrintRes:true,createdAt:'2026-01-01'}})})); await m.click('Save asset');
  assert.equal(m.calls.length,1); assert.equal(JSON.parse(m.calls[0][1].body).replaceAssetId,'asset-a');
  assert.equal(m.changes[0].ownAssets[0].version,2);
  assert.equal(m.changes[0].ownAssets[0].usagePermission.generativeRefAllowed,false);
  assert.equal(m.check().props.checked,false);
  await m.select(file('next.png')); m.check().props.onChange({target:{checked:true}});
  await m.click('Cancel'); await m.select(file('next.png'));
  assert.equal(m.check().props.checked,false); await m.click('Save asset');
  assert.equal(m.calls.length,1); assert.equal(m.changes.length,1);
});
