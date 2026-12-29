import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadServerModule } from "./lib/load-server.mjs";

const { readStub } = await loadServerModule("src/server/validate.ts");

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
function text(n) { if(n == null) return ''; if(typeof n !== 'object') return String(n); return (Array.isArray(n.props?.children)?n.props.children:[n.props?.children]).map(text).join(' '); }
function mount(assets=[], draft) {
  hooks.reset(); const calls=[], changes=[]; let response=()=>({ok:false,status:400,json:async()=>({error:{message:'whatever the server says'}})});
  globalThis.fetch=async (...args)=>{calls.push(args); return response()};
  const stub=draft ?? {personal:{},ownAssets:assets,versions:[{id:'v1',art:{}}],currentVersionId:'v1'};
  const render=()=>{hooks.begin(); return flatten(OwnAssetPanel({stub,onChange:s=>changes.push(s),scope:'personal_stub'}));};
  const get=(type, label)=>render().find(n=>n.type===type && (label===undefined || text(n).includes(label)));
  const click=async label=>{const n=get('button',label); assert.ok(n, label); await n.props.onClick(); for(let i=0;i<200 && get('button','Uploading…');i++) await new Promise(resolve=>setTimeout(resolve,5));};
  const select=async f=>{const n=render().find(n=>n.type==='input' && n.props.type==='file'); await n.props.onChange({currentTarget:{files:f?[f]:[],value:''}});};
  const check=()=>render().find(n=>n.type==='input' && n.props.type==='checkbox');
  const confirm=()=>check().props.onChange({target:{checked:true}});
  return {render,get,click,select,check,confirm,calls,changes,setResponse:r=>response=r};
}
const asset = (id, version=3) => ({id,name:id+'.png',version,status:'active',width:64,height:64,assetHash:hash,src:`/api/files/${hash}.png`,hasTransparency:true,bytes:png.byteLength,mime:'image/png',origin:'user_provided',usagePermission:{granted:true,ownerDeclaredRights:true,scope:'personal_stub',recordedAt:'2026-01-01T00:00:00.000Z',generativeRefAllowed:false},lowPrintRes:true,createdAt:'2026-01-01T00:00:00.000Z'});
const replacementButton = m => m.render().find(n=>n.type==='button' && text(n)==='Replace');
async function chooseReplacement(m, name='next.png') { await replacementButton(m).props.onClick(); await m.select(file(name)); m.confirm(); }

test('wording-independent server refusals and malformed success never apply assets', async()=>{
  for (const response of [
    () => ({ok:false,status:403,json:async()=>({error:{message:'You are not permitted to do that.'}})}),
    () => ({ok:false,status:503,json:async()=>({message:'temporarily unavailable'})}),
    () => ({ok:true,status:200,json:async()=>({asset:{id:'bad'}})}),
    () => ({ok:true,status:201,json:async()=>{throw new Error('not JSON')}}),
  ]) {
    const m=mount(); await m.select(file('create.png')); m.confirm(); m.setResponse(response);
    await m.click('Save asset'); assert.equal(m.changes.length,0); assert.match(m.render().map(text).join(' '),/Retry upload/);
  }
});

test('explicit refusals and malformed success cannot replace the existing record', async()=>{
  for (const response of [
    () => ({ok:false,status:409,json:async()=>({error:{message:'different wording'}})}),
    () => ({ok:true,status:200,json:async()=>({})}),
  ]) {
    const original=asset('existing',4), m=mount([original]); await chooseReplacement(m); m.setResponse(response);
    await m.click('Save asset'); assert.equal(m.changes.length,0); assert.match(m.render().map(text).join(' '),/Retry upload/);
    assert.equal(m.changes.some(change=>change.ownAssets[0]?.version!==original.version),false);
  }
});

test('offline creation warns about unconfirmed storage and possible draft loss', async()=>{
  const m=mount(); await m.select(file('offline.png')); m.confirm();
  m.setResponse(()=>{throw new TypeError('Failed to fetch')}); await m.click('Save asset');
  assert.equal(m.changes.length,1); const status=m.render().map(text).join(' ');
  assert.match(status,/added to this draft.*owner save is unconfirmed.*reloading may lose it/i);
  assert.doesNotMatch(status,/this tab only|saved to owner storage/i);
  const local=m.changes[0].ownAssets[0]; assert.match(local.src,/^data:/);
});

test('a successful retry after refusal uses the validated server record and version', async()=>{
  const m=mount(); await m.select(file('retry.png')); m.confirm();
  m.setResponse(()=>({ok:false,status:403,json:async()=>({error:{message:'No access today'}})}));
  await m.click('Save asset'); assert.equal(m.changes.length,0);
  const stored=asset('server-id',8); stored.name='server-record.png';
  m.setResponse(()=>({ok:true,status:201,json:async()=>({asset:stored})}));
  await m.click('Retry upload');
  assert.equal(m.changes.length,1); assert.equal(m.changes[0].ownAssets[0].version,8);
  assert.equal(m.changes[0].ownAssets[0].src,stored.src);
  assert.match(m.render().map(text).join(' '),/v8/);
});

test('offline replacement never overwrites owner record; successful retry applies server version', async()=>{
  const original=asset('existing',4), m=mount([original]); await chooseReplacement(m);
  m.setResponse(()=>{throw new TypeError('Failed to fetch')}); await m.click('Save asset');
  assert.equal(m.changes.length,0); assert.match(m.render().map(text).join(' '),/Retry upload/);
  m.confirm(); const stored=asset('existing',6); stored.name='replacement.png';
  m.setResponse(()=>({ok:true,status:200,json:async()=>({asset:stored})})); await m.click('Retry upload');
  assert.equal(m.changes.length,1); assert.equal(m.changes[0].ownAssets[0].version,6);
  assert.equal(m.changes[0].personal.assetOverlay.assetVersion,6);
  assert.equal(m.changes[0].ownAssets[0].src,stored.src); assert.match(m.render().map(text).join(' '),/v6/);
});


test('stale replacement responses leave the draft unchanged and report an unconfirmed save', async()=>{
  const m=mount([asset('existing',4)]); await chooseReplacement(m);
  m.setResponse(()=>({ok:true,status:200,json:async()=>({asset:asset('existing',4)})}));
  await m.click('Save asset');
  assert.equal(m.changes.length,0);
  assert.match(m.render().map(text).join(' '),/save could not be confirmed/i);
});

test('malformed success reports an unconfirmed save', async()=>{
  const m=mount(); await m.select(file('create.png')); m.confirm();
  m.setResponse(()=>({ok:true,status:200,json:async()=>({})})); await m.click('Save asset');
  assert.equal(m.changes.length,0); assert.match(m.render().map(text).join(' '),/save could not be confirmed/i);
});

test('a newer replacement must match the selected image and its storage path', async()=>{
  const otherHash = 'b'.repeat(64);
  for (const patch of [
    {assetHash:otherHash}, {src:`/api/files/${otherHash}.png`}, {src:`/api/files/${hash}.jpg`},
    {draftOnly:true}, {bytes:128}, {mime:'image/jpeg'}, {width:1}, {width:65}, {height:65},
    {hasTransparency:false}, {lowPrintRes:false},
  ]) {
    const m=mount([asset('existing',4)]);
    await chooseReplacement(m);
    m.setResponse(()=>({ok:true,status:200,json:async()=>({asset:{...asset('existing',5),...patch}})}));
    await m.click('Save asset');
    assert.equal(m.changes.length,0,JSON.stringify(patch));
    assert.ok(m.get('button','Retry upload'));
  }
});

test('creation rejects an existing ID and retry preserves the original asset', async()=>{
  const original=asset('existing',4), m=mount([original]);
  await m.click('Upload image asset');
  await m.select(file('new.png'));
  m.confirm();
  m.setResponse(()=>({ok:true,status:201,json:async()=>({asset:asset('existing',1)})}));
  await m.click('Save asset');
  assert.equal(m.changes.length,0);
  m.setResponse(()=>({ok:true,status:201,json:async()=>({asset:asset('new-id',1)})}));
  await m.click('Retry upload');
  assert.deepEqual(m.changes[0].ownAssets,[original,asset('new-id',1)]);
});

test('invalid owner IDs leave the draft unchanged and allow retry', async () => {
  const m = mount();
  await m.select(file('create.png'));
  m.confirm();
  for (const id of ['abc', 'a/bc', 'x'.repeat(65)]) {
    m.setResponse(() => ({ok:true, status:201, json:async () => ({asset:asset(id, 1)})}));
    await m.click(m.calls.length ? 'Retry upload' : 'Save asset');
    assert.equal(m.changes.length, 0);
    assert.ok(m.get('button', 'Retry upload'));
  }
  const stored = asset('A_1-', 1);
  m.setResponse(() => ({ok:true, status:201, json:async () => ({asset:stored})}));
  await m.click('Retry upload');
  assert.deepEqual(m.changes[0].ownAssets, [stored]);
});

test('replacing synced offline artwork creates an owner record before switching references', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asset-sync-'));
  const previous = process.env.TICKETSTUB_FILES;
  process.env.TICKETSTUB_FILES = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.TICKETSTUB_FILES;
    else process.env.TICKETSTUB_FILES = previous;
    rmSync(dir, {recursive:true, force:true});
  });
  const create = mount();
  create.get('tabs').props.onChange('artwork');
  await create.select(file('offline.png'));
  create.confirm();
  create.setResponse(() => { throw new TypeError('offline'); });
  await create.click('Save asset');
  const stub = {...create.changes[0], id:'stub1', event:{title:'Show'}};
  assert.equal(stub.ownAssets[0].draftOnly, true);
  const legacy = structuredClone(stub);
  delete legacy.ownAssets[0].draftOnly;
  assert.equal(readStub(legacy, Date.now()).ownAssets[0].draftOnly, true);
  const draft = JSON.parse(JSON.stringify(readStub(stub, Date.now())));
  assert.equal(draft.ownAssets[0].src, `/api/files/${hash}.png`);
  const local = draft.ownAssets[0];
  assert.equal(local.draftOnly, true);
  draft.personal.assetOverlay.xPct = 37;
  const before = structuredClone(draft);
  const m = mount([], draft);
  await chooseReplacement(m);
  const stored = asset('owner-id', 1);
  for (const response of [
    () => { throw new TypeError('offline'); },
    () => ({ok:false, status:403}),
    () => ({ok:true, json:async () => ({asset:asset(local.id, 2)})}),
    () => ({ok:true, json:async () => ({asset:{...stored, bytes:0}})}),
  ]) {
    m.setResponse(response);
    await m.click(m.calls.length ? 'Retry upload' : 'Save asset');
    assert.equal(m.changes.length, 0);
    assert.deepEqual(draft, before);
  }
  m.setResponse(() => ({ok:true, status:201, json:async () => ({asset:stored})}));
  await m.click('Retry upload');
  for (const [, request] of m.calls) {
    assert.equal(Object.hasOwn(JSON.parse(request.body), 'replaceAssetId'), false);
  }
  assert.equal(m.changes.length, 1);
  const [saved] = m.changes;
  assert.deepEqual(saved.ownAssets, [stored]);
  assert.deepEqual(saved.personal.assetOverlay, {
    ...before.personal.assetOverlay, assetId:stored.id, assetVersion:stored.version, assetHash:stored.assetHash,
  });
  assert.deepEqual(saved.versions.slice(0, -1), before.versions);
  const {art} = saved.versions.find(v => v.id === saved.currentVersionId);
  assert.equal(art.assetId, stored.id);
  assert.equal(art.assetVersion, stored.version);
  assert.equal(art.src, stored.src);

  const again = mount([], saved);
  await chooseReplacement(again);
  await again.click('Save asset');
  assert.equal(JSON.parse(again.calls[0][1].body).replaceAssetId, stored.id);
});

test('saving local artwork preserves a separate overlay and its placement', async () => {
  const local = {...asset('local', 1), src:'data:image/png;base64,' + Buffer.from(png).toString('base64')};
  const logo = asset('logo');
  const {applyOwnAsset} = await import('../src/customer/studio/assets/assets.ts');
  const base = {personal:{}, versions:[{id:'v1', art:{}}], currentVersionId:'v1'};
  const draft = applyOwnAsset(applyOwnAsset(base, local, 'artwork'), logo, 'overlay', {xPct:23});
  const m = mount([], draft);
  await chooseReplacement(m);
  const stored = asset('new-art', 1);
  m.setResponse(() => ({ok:true, status:201, json:async () => ({asset:stored})}));
  await m.click('Save asset');
  const [saved] = m.changes;
  assert.deepEqual(saved.ownAssets, [logo, stored]);
  assert.deepEqual(saved.personal.assetOverlay, draft.personal.assetOverlay);
  assert.equal(saved.versions.at(-1).art.assetId, stored.id);
});
